import http from 'http';
import path from 'path';
import {fileURLToPath} from 'url';
import cookieParser from 'cookie-parser';
import express from 'express';
import {Server as SocketIOServer} from 'socket.io';
import {config} from './config.js';
import {findUserById, getServerById, listServers, seedAdminFromEnv} from './db.js';
import {parseCookies, requireCsrfProtection, verifySessionToken} from './middleware/auth.js';
import {createApiRouter} from './routes/api.js';
import {startBackupScheduler} from './services/backups.js';
import {buildHostResources, createRuntime, type LogStreamHandle} from './services/runtime.js';
import {syncSftpUsersFile} from './services/sftp.js';
import {isOriginAllowedForHost, sanitizeCommand, sanitizeId} from './utils/security.js';

export async function startServer(): Promise<void> {
  seedAdminFromEnv();
  const runtime = createRuntime();
  await runtime.init();
  await syncSftpUsersFile(runtime);
  startBackupScheduler(runtime);

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  // Baseline HTTP security headers (iframe-compatible; omits X-Frame-Options)
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    const scriptSrc = config.isProduction ? "script-src 'self'" : "script-src 'self' 'unsafe-inline' 'unsafe-eval'";
    res.setHeader(
      'Content-Security-Policy',
      `default-src 'self'; ${scriptSrc}; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' data: https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self' ws: wss:; base-uri 'self'; object-src 'none'`
    );
    next();
  });

  app.use(express.json({limit: '4mb'}));
  app.use(cookieParser());
  app.use('/api', requireCsrfProtection);

  const httpServer = http.createServer(app);
  const io = new SocketIOServer(httpServer, {
    path: '/socket.io',
    allowRequest: (req, callback) => {
      const origin = req.headers.origin;
      if (!origin) {
        callback(null, true);
        return;
      }
      callback(null, isOriginAllowedForHost(origin, req.headers));
    },
  });

  // Authenticate Socket.IO connections via httpOnly cookie & same-origin check
  io.use((socket, next) => {
    const origin = socket.handshake.headers.origin;
    if (origin && !isOriginAllowedForHost(origin, socket.handshake.headers)) {
      next(new Error('Invalid origin'));
      return;
    }
    const cookies = parseCookies(socket.handshake.headers.cookie);
    const token = cookies[config.cookieName];
    if (!token) {
      next(new Error('Authentication required'));
      return;
    }
    const payload = verifySessionToken(token);
    const dbUser = payload ? findUserById(payload.sub) : undefined;
    if (!payload || !dbUser || dbUser.token_version !== payload.tv) {
      next(new Error('Invalid or expired session'));
      return;
    }
    socket.data.user = payload;
    next();
  });

  // Broadcast live status transitions
  runtime.onStatusChange((serverId, status) => {
    io.emit('server:status', {serverId, status});
  });

  // Active log stream per server room
  const roomStreams = new Map<string, {handle: LogStreamHandle; count: number}>();

  function retainLogStream(serverId: string): void {
    const existing = roomStreams.get(serverId);
    if (existing) {
      existing.count++;
      return;
    }
    const srv = getServerById(serverId);
    if (!srv) return;
    const handle = runtime.attachLogStream(srv, (line) => {
      io.to(`console:${serverId}`).emit('console:line', {serverId, line});
    });
    roomStreams.set(serverId, {handle, count: 1});
  }

  function releaseLogStream(serverId: string): void {
    const existing = roomStreams.get(serverId);
    if (!existing) return;
    existing.count--;
    if (existing.count <= 0) {
      existing.handle.stop();
      roomStreams.delete(serverId);
    }
  }

  io.on('connection', (socket) => {
    const joinedRooms = new Set<string>();
    const commandHits: number[] = [];

    socket.on('console:join', async (rawId: string) => {
      const serverId = sanitizeId(String(rawId || ''));
      const server = getServerById(serverId);
      if (!server) return;

      const room = `console:${serverId}`;
      if (!joinedRooms.has(serverId)) {
        joinedRooms.add(serverId);
        socket.join(room);
        retainLogStream(serverId);
      }

      const history = await runtime.getRecentLogs(server, 150);
      socket.emit('console:history', {serverId, logs: history});
    });

    socket.on('console:leave', (rawId: string) => {
      const serverId = sanitizeId(String(rawId || ''));
      if (joinedRooms.has(serverId)) {
        joinedRooms.delete(serverId);
        socket.leave(`console:${serverId}`);
        releaseLogStream(serverId);
      }
    });

    socket.on('console:command', async (payload: {serverId?: string; command?: string}, ack?: (res: {ok: boolean; error?: string; output?: string}) => void) => {
      try {
        const userPayload = socket.data.user as {sub: string; tv: number} | undefined;
        const dbUser = userPayload ? findUserById(userPayload.sub) : undefined;
        if (!userPayload || !dbUser || dbUser.token_version !== userPayload.tv) {
          ack?.({ok: false, error: 'Session expired. Please sign in again.'});
          socket.disconnect(true);
          return;
        }
        const now = Date.now();
        while (commandHits.length > 0 && now - commandHits[0] > 10_000) {
          commandHits.shift();
        }
        if (commandHits.length >= 20) {
          ack?.({ok: false, error: 'Command rate limit exceeded. Please wait a moment.'});
          return;
        }
        commandHits.push(now);

        const serverId = sanitizeId(String(payload?.serverId || ''));
        const server = getServerById(serverId);
        if (!server) {
          ack?.({ok: false, error: 'Server not found'});
          return;
        }
        const cmd = sanitizeCommand(String(payload?.command || ''));
        const output = await runtime.executeCommand(server, cmd);
        ack?.({ok: true, output});
      } catch (err) {
        ack?.({ok: false, error: (err as Error).message});
      }
    });

    socket.on('disconnect', () => {
      for (const serverId of joinedRooms) {
        releaseLogStream(serverId);
      }
      joinedRooms.clear();
    });
  });

  // Periodic live metrics broadcast when clients are connected
  const metricsTimer = setInterval(async () => {
    if (io.engine.clientsCount === 0) return;
    try {
      const records = listServers();
      const metricsMap: Record<string, Awaited<ReturnType<typeof runtime.getServerMetrics>>> = {};
      const hostInput: Array<{memoryMb: number; metrics: Awaited<ReturnType<typeof runtime.getServerMetrics>>}> = [];

      await Promise.all(
        records.map(async (srv) => {
          const metrics = await runtime.getServerMetrics(srv);
          metricsMap[srv.id] = metrics;
          hostInput.push({memoryMb: srv.memoryMb, metrics});
        })
      );

      const host = await buildHostResources(runtime, hostInput);
      io.emit('metrics:update', {metricsMap, host});
    } catch {
      // keep interval alive
    }
  }, 2500);
  metricsTimer.unref();

  app.use(
    '/api',
    createApiRouter(runtime, (id, status) => {
      io.emit('server:status', {serverId: id, status});
    })
  );

  app.use('/api', (err: Error & {status?: number; code?: string}, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const status = typeof err.status === 'number' && err.status >= 400 && err.status < 600
      ? err.status
      : err.code === 'LIMIT_FILE_SIZE'
        ? 413
        : err.code?.startsWith('LIMIT_')
          ? 400
          : 500;
    const message = err.code === 'LIMIT_FILE_SIZE'
      ? 'File exceeds maximum allowed upload size'
      : err.message || 'Internal server error';
    res.status(status).json({error: message});
  });

  // Serve frontend: Vite middleware in dev, compiled dist/public in production
  if (!config.isProduction) {
    const {createServer: createViteServer} = await import('vite');
    const vite = await createViteServer({
      server: {middlewareMode: true},
      appType: 'spa',
      configFile: path.resolve(process.cwd(), 'vite.config.ts'),
    });
    app.use(vite.middlewares);
  } else {
    const publicDir = path.resolve(process.cwd(), 'dist', 'public');
    app.use(express.static(publicDir));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/') || req.path.startsWith('/socket.io/')) {
        next();
        return;
      }
      res.sendFile(path.join(publicDir, 'index.html'));
    });
  }

  httpServer.listen(config.port, '0.0.0.0', () => {
    const modeLabel = runtime.isDemo ? 'DEMO_MODE=true (simulated containers)' : `Docker (${config.dockerSocket})`;
    console.log(`[McServerDashboard] Listening on http://0.0.0.0:${config.port} | Backend: ${modeLabel}`);
  });
}

const isDirectEntry =
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectEntry) {
  startServer().catch((err) => {
    console.error('[McServerDashboard] Failed to start server:', err);
    process.exit(1);
  });
}
