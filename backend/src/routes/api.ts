import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {Router, type Request, type Response} from 'express';
import multer from 'multer';
import {z} from 'zod';
import {config} from '../config.js';
import {
  claimInitialAdmin,
  countAdmins,
  createUser,
  deleteBackupRow,
  deleteServerRow,
  deleteUser,
  findUserById,
  findUserByUsername,
  getAllocatedMemoryMb,
  getBackupById,
  getBackupSettings,
  getServerById,
  insertServer,
  listBackups,
  listServers,
  listUsers,
  mapUser,
  needsInitialSetup,
  pruneDeletedServerFromUsers,
  updateServer,
  updateUserAccess,
  updateUserPassword,
  upsertBackupSettings,
} from '../db.js';
import {
  clearSessionCookie,
  createRateLimiter,
  requireAdmin,
  requireAnyPermission,
  requireAuth,
  requirePermission,
  setSessionCookie,
  signSessionToken,
} from '../middleware/auth.js';
import {performServerBackup, pruneOldBackups, restoreServerBackup} from '../services/backups.js';
import {
  extractZipSafely,
  inspectModpackZip,
  listDirectory,
} from '../services/files.js';
import {
  buildPlayerCommand,
  getServerPlayers,
  PLAYER_ACTION_SCHEMA,
  PLAYER_TABS,
  type PlayerTab,
} from '../services/players.js';
import {checkPortAvailability, findNextFreePort} from '../services/ports.js';
import {buildHostResources, type ContainerRuntime} from '../services/runtime.js';
import {getSftpConnectionInfo, regenerateSftpPassword, syncSftpUsersFile} from '../services/sftp.js';
import {getLoaderVersions, getMinecraftVersions, resolveJavaForServer} from '../services/versions.js';
import {
  canAccessServer,
  hasPermission,
  PERMISSION_KEYS,
  type ServerRecord,
  type ServerSummary,
  type UserRecord,
} from '../types.js';
import {DEFAULT_SERVER_PROPERTIES, parseProperties, updateProperties} from '../utils/properties.js';
import {
  generateSecret,
  parseServerType,
  resolveSafePath,
  sanitizeCommand,
  sanitizeFilename,
  sanitizeId,
  verifyDummyPassword,
  verifyPassword,
} from '../utils/security.js';

const stagingDir = path.join(os.tmpdir(), 'mcsm-uploads');
fs.mkdirSync(stagingDir, {recursive: true});

const upload = multer({
  dest: stagingDir,
  limits: {fileSize: config.maxUploadBytes},
});

const MANAGED_PROPERTY_KEYS = new Set(['server-port', 'rcon.port', 'rcon.password', 'enable-rcon']);
const MODPACK_TTL_MS = 30 * 60 * 1000;

function isRootServerProperties(dataDir: string, fullPath: string): boolean {
  return path.resolve(fullPath) === path.resolve(dataDir, 'server.properties');
}

function redactServerProperties(raw: string): string {
  return raw.replace(/^(\s*rcon\.password\s*=).*$/gm, '$1[managed-by-panel]');
}

function enforceManagedServerProperties(server: ServerRecord): void {
  const propsPath = resolveSafePath(server.dataDir, 'server.properties');
  if (!fs.existsSync(propsPath) || fs.statSync(propsPath).isDirectory()) return;
  const raw = fs.readFileSync(propsPath, 'utf8');
  const nextRaw = updateProperties(raw, {
    'server-port': 25565,
    'enable-rcon': true,
    'rcon.port': 25575,
    'rcon.password': server.rconPassword,
  });
  if (nextRaw !== raw) {
    fs.writeFileSync(propsPath, nextRaw, 'utf8');
  }
  const props = parseProperties(nextRaw);
  if (typeof props.motd === 'string' && props.motd !== server.motd) {
    updateServer(server.id, {motd: props.motd});
  }
}

// Track temporary modpack zip uploads by token and auto-expire stale files
const modpackStaging = new Map<string, {filepath: string; originalName: string; name: string | null; createdAt: number}>();
const modpackCleanupTimer = setInterval(() => {
  const cutoff = Date.now() - MODPACK_TTL_MS;
  for (const [token, entry] of modpackStaging.entries()) {
    if (entry.createdAt < cutoff) {
      fs.unlink(entry.filepath, () => {});
      modpackStaging.delete(token);
    }
  }
}, 5 * 60 * 1000);
modpackCleanupTimer.unref();

const loginRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  keyFn: (req) => {
    const rawUser = typeof req.body?.username === 'string' ? req.body.username.trim().toLowerCase().slice(0, 32) : '';
    return `${req.ip || 'unknown'}:${rawUser}`;
  },
  message: 'Too many sign-in attempts. Please wait 15 minutes and try again.',
});

const setupRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 5,
  message: 'Too many setup attempts. Please try again later.',
});

const passwordChangeRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  keyFn: (req) => req.user?.sub || req.ip || 'unknown',
  message: 'Too many password change attempts. Please try again later.',
});

const permissionsShape: Record<string, z.ZodOptional<z.ZodBoolean>> = {};
for (const key of PERMISSION_KEYS) {
  permissionsShape[key] = z.boolean().optional();
}
const permissionsSchema = z.object(permissionsShape);
const allowedServerIdsSchema = z.array(z.string().trim().regex(/^[a-zA-Z0-9_-]{1,64}$/)).max(500).nullable();

function toAuthUserPayload(user: UserRecord) {
  return {
    id: user.id,
    username: user.username,
    role: user.role,
    permissions: user.permissions,
    allowedServerIds: user.allowedServerIds,
  };
}

function toServerSummary(
  server: ServerRecord,
  metrics: ServerSummary['metrics'],
  isAdmin = true
): ServerSummary {
  return {
    id: server.id,
    name: server.name,
    type: server.type,
    version: server.version,
    loaderVersion: server.loaderVersion ?? null,
    javaTag: server.javaTag,
    javaLabel: server.javaLabel,
    motd: server.motd,
    port: server.port,
    memoryMb: server.memoryMb,
    cpuCores: server.cpuCores,
    containerId: server.containerId,
    containerName: server.containerName,
    restartPolicy: server.restartPolicy,
    modpackName: server.modpackName,
    dataDir: isAdmin ? server.dataDir : '/data',
    createdAt: server.createdAt,
    updatedAt: server.updatedAt,
    metrics,
  };
}

function getParam(val: string | string[] | undefined): string {
  return Array.isArray(val) ? val[0] || '' : val || '';
}

function requireServer(req: Request, res: Response): ServerRecord | null {
  const id = sanitizeId(getParam(req.params.id));
  const server = getServerById(id);
  if (!server) {
    res.status(404).json({error: 'Server not found'});
    return null;
  }
  if (!canAccessServer(req.user, server.id)) {
    res.status(403).json({error: 'You do not have access to this server'});
    return null;
  }
  return server;
}

export function createApiRouter(
  runtime: ContainerRuntime,
  emitStatus: (id: string, status: string) => void,
  onUserAccessChanged?: (userId: string, deleted?: boolean) => void
): Router {
  const router = Router();

  router.get('/health', (_req, res) => {
    res.json({ok: true, demoMode: runtime.isDemo});
  });

  /* ---- AUTH ---- */
  router.get('/auth/me', async (req, res) => {
    const dockerStatus = await runtime.getDockerStatus();
    if (needsInitialSetup()) {
      res.json({
        authenticated: false,
        needsSetup: true,
        demoMode: runtime.isDemo,
        dockerConnected: dockerStatus.connected,
        dockerError: dockerStatus.error,
        user: null,
      });
      return;
    }

    const token = req.cookies?.[config.cookieName] as string | undefined;
    if (!token) {
      res.json({
        authenticated: false,
        needsSetup: false,
        demoMode: runtime.isDemo,
        dockerConnected: dockerStatus.connected,
        dockerError: dockerStatus.error,
        user: null,
      });
      return;
    }

    const {verifySessionToken} = await import('../middleware/auth.js');
    const payload = verifySessionToken(token);
    const dbUser = payload ? findUserById(payload.sub) : undefined;
    if (!payload || !dbUser || dbUser.token_version !== payload.tv) {
      clearSessionCookie(req, res);
      res.json({
        authenticated: false,
        needsSetup: false,
        demoMode: runtime.isDemo,
        dockerConnected: dockerStatus.connected,
        dockerError: dockerStatus.error,
        user: null,
      });
      return;
    }

    const mappedUser = mapUser(dbUser);
    res.json({
      authenticated: true,
      needsSetup: false,
      demoMode: runtime.isDemo,
      dockerConnected: dockerStatus.connected,
      dockerError: dockerStatus.error,
      user: toAuthUserPayload(mappedUser),
    });
  });

  router.post('/auth/setup', setupRateLimiter, (req, res) => {
    const schema = z.object({
      username: z.string().trim().min(3).max(32).regex(/^[a-zA-Z0-9_-]+$/),
      password: z.string().min(8).max(128),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({error: 'Username must be 3-32 alphanumeric characters and password at least 8 characters.'});
      return;
    }
    const user = claimInitialAdmin(parsed.data.username, parsed.data.password);
    if (!user) {
      res.status(403).json({error: 'Initial admin setup is already complete'});
      return;
    }
    const token = signSessionToken({sub: user.id, username: user.username, role: user.role, tv: 0});
    setSessionCookie(req, res, token);
    res.status(201).json({user: toAuthUserPayload(user)});
  });

  router.post('/auth/login', loginRateLimiter, (req, res) => {
    const schema = z.object({
      username: z.string().trim().min(1).max(64),
      password: z.string().min(1).max(128),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({error: 'Username and password are required'});
      return;
    }
    const dbUser = findUserByUsername(parsed.data.username);
    if (!dbUser) {
      verifyDummyPassword(parsed.data.password);
      res.status(401).json({error: 'Invalid username or password'});
      return;
    }
    if (!verifyPassword(parsed.data.password, dbUser.password_hash)) {
      res.status(401).json({error: 'Invalid username or password'});
      return;
    }
    const token = signSessionToken({
      sub: dbUser.id,
      username: dbUser.username,
      role: dbUser.role,
      tv: dbUser.token_version,
    });
    setSessionCookie(req, res, token);
    res.json({user: toAuthUserPayload(mapUser(dbUser))});
  });

  router.post('/auth/logout', (req, res) => {
    clearSessionCookie(req, res);
    res.json({ok: true});
  });

  /* ---- PROTECTED ROUTES ---- */
  router.use(requireAuth);

  router.post('/auth/change-password', passwordChangeRateLimiter, (req, res) => {
    const schema = z.object({
      currentPassword: z.string().min(1).max(128),
      newPassword: z.string().min(8).max(128),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({error: 'New password must be at least 8 characters long'});
      return;
    }
    const dbUser = findUserById(req.user!.sub);
    if (!dbUser || !verifyPassword(parsed.data.currentPassword, dbUser.password_hash)) {
      res.status(400).json({error: 'Current password is incorrect'});
      return;
    }
    const nextVersion = updateUserPassword(dbUser.id, parsed.data.newPassword);
    if (nextVersion !== null) {
      const refreshedToken = signSessionToken({
        sub: dbUser.id,
        username: dbUser.username,
        role: dbUser.role,
        tv: nextVersion,
      });
      setSessionCookie(req, res, refreshedToken);
    }
    res.json({ok: true});
  });

  /* ---- USERS (ADMIN) ---- */
  router.get('/users', requireAdmin, (_req, res) => {
    res.json({users: listUsers()});
  });

  router.post('/users', requireAdmin, (req, res) => {
    const schema = z.object({
      username: z.string().trim().min(3).max(32).regex(/^[a-zA-Z0-9_-]+$/),
      password: z.string().min(8).max(128),
      role: z.enum(['admin', 'user']).default('user'),
      permissions: permissionsSchema.optional(),
      allowedServerIds: allowedServerIdsSchema.optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({error: 'Invalid username, password (min 8 chars), or permission configuration'});
      return;
    }
    if (findUserByUsername(parsed.data.username)) {
      res.status(409).json({error: 'Username already exists'});
      return;
    }
    const user = createUser(
      parsed.data.username,
      parsed.data.password,
      parsed.data.role,
      parsed.data.permissions,
      parsed.data.allowedServerIds ?? null
    );
    res.status(201).json({user});
  });

  router.patch('/users/:id', requireAdmin, (req, res) => {
    const targetId = getParam(req.params.id);
    const existing = findUserById(targetId);
    if (!existing) {
      res.status(404).json({error: 'User not found'});
      return;
    }
    const schema = z.object({
      role: z.enum(['admin', 'user']).optional(),
      permissions: permissionsSchema.optional(),
      allowedServerIds: allowedServerIdsSchema.optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({error: 'Invalid user access configuration'});
      return;
    }
    if (targetId === req.user!.sub && parsed.data.role && parsed.data.role !== 'admin') {
      res.status(400).json({error: 'You cannot remove admin privileges from your own account'});
      return;
    }
    if (existing.role === 'admin' && parsed.data.role === 'user' && countAdmins() <= 1) {
      res.status(400).json({error: 'Cannot demote the last remaining administrator'});
      return;
    }
    const updated = updateUserAccess(targetId, {
      role: parsed.data.role,
      permissions: parsed.data.permissions,
      allowedServerIds: parsed.data.allowedServerIds,
    });
    if (!updated) {
      res.status(404).json({error: 'User not found'});
      return;
    }
    onUserAccessChanged?.(targetId, false);
    res.json({user: updated});
  });

  router.delete('/users/:id', requireAdmin, (req, res) => {
    const targetId = getParam(req.params.id);
    if (targetId === req.user!.sub) {
      res.status(400).json({error: 'You cannot delete your own active account'});
      return;
    }
    const existing = findUserById(targetId);
    if (!existing) {
      res.status(404).json({error: 'User not found'});
      return;
    }
    if (existing.role === 'admin' && countAdmins() <= 1) {
      res.status(400).json({error: 'Cannot delete the last remaining administrator'});
      return;
    }
    if (!deleteUser(targetId)) {
      res.status(404).json({error: 'User not found'});
      return;
    }
    onUserAccessChanged?.(targetId, true);
    res.json({ok: true});
  });

  /* ---- HOST RESOURCES ---- */
  router.get('/host/resources', async (req, res) => {
    const isAdmin = req.user?.role === 'admin';
    const records = listServers().filter((srv) => canAccessServer(req.user, srv.id));
    const withMetrics = await Promise.all(
      records.map(async (srv) => ({
        memoryMb: srv.memoryMb,
        metrics: await runtime.getServerMetrics(srv),
      }))
    );
    const host = await buildHostResources(runtime, withMetrics, getAllocatedMemoryMb());
    res.json(isAdmin ? host : {...host, dataDir: '/data'});
  });

  /* ---- VERSIONS ---- */
  router.get('/versions/:type', async (req, res) => {
    const type = parseServerType(getParam(req.params.type));
    const result = await getMinecraftVersions(type);
    res.json({type, ...result});
  });

  router.get('/versions/:type/:mcVersion/loaders', async (req, res) => {
    const type = parseServerType(getParam(req.params.type));
    const mcVersion = getParam(req.params.mcVersion).trim();
    if (!/^[a-zA-Z0-9._-]+$/.test(mcVersion)) {
      res.status(400).json({error: 'Invalid Minecraft version'});
      return;
    }
    const result = await getLoaderVersions(type, mcVersion);
    res.json({type, mcVersion, ...result});
  });

  /* ---- PORTS ---- */
  router.get('/ports/next', requireAnyPermission(['servers.create', 'servers.resources']), async (req, res) => {
    try {
      const excludeId = typeof req.query.excludeServerId === 'string' ? sanitizeId(req.query.excludeServerId) : undefined;
      const port = await findNextFreePort(runtime, excludeId);
      res.json({port});
    } catch (err) {
      res.status(503).json({error: (err as Error).message});
    }
  });

  router.get('/ports/check', requireAnyPermission(['servers.create', 'servers.resources']), async (req, res) => {
    const portNum = Number.parseInt(String(req.query.port || ''), 10);
    const excludeId = typeof req.query.excludeServerId === 'string' ? sanitizeId(req.query.excludeServerId) : undefined;
    const result = await checkPortAvailability(portNum, runtime, excludeId);
    res.json(result);
  });

  /* ---- MODPACK IMPORT ---- */
  router.post('/servers/import-modpack', requirePermission('servers.create'), upload.single('file'), async (req, res) => {
    if (!req.file) {
      res.status(400).json({error: 'Please upload a .zip modpack archive'});
      return;
    }
    const ext = path.extname(req.file.originalname).toLowerCase();
    if (ext !== '.zip') {
      await fs.promises.unlink(req.file.path).catch(() => {});
      res.status(400).json({error: 'Only .zip modpack server packs are supported'});
      return;
    }
    try {
      const meta = await inspectModpackZip(req.file.path);
      const token = crypto.randomUUID();
      modpackStaging.set(token, {
        filepath: req.file.path,
        originalName: req.file.originalname,
        name: meta.name,
        createdAt: Date.now(),
      });
      res.json({
        importToken: token,
        filename: req.file.originalname,
        ...meta,
      });
    } catch (err) {
      await fs.promises.unlink(req.file.path).catch(() => {});
      res.status(400).json({error: `Could not read modpack archive: ${(err as Error).message}`});
    }
  });

  router.delete('/servers/import-modpack/:token', requirePermission('servers.create'), async (req, res) => {
    const token = getParam(req.params.token).trim();
    const staged = modpackStaging.get(token);
    if (staged) {
      modpackStaging.delete(token);
      await fs.promises.unlink(staged.filepath).catch(() => {});
    }
    res.json({ok: true});
  });

  /* ---- SERVERS CRUD ---- */
  router.get('/servers', async (req, res) => {
    const isAdmin = req.user?.role === 'admin';
    const records = listServers().filter((srv) => canAccessServer(req.user, srv.id));
    const servers = await Promise.all(
      records.map(async (srv) => {
        const metrics = await runtime.getServerMetrics(srv);
        return toServerSummary(srv, metrics, isAdmin);
      })
    );
    res.json({servers, demoMode: runtime.isDemo});
  });

  router.get('/servers/:id', async (req, res) => {
    const server = requireServer(req, res);
    if (!server) return;
    const metrics = await runtime.getServerMetrics(server);
    res.json({server: toServerSummary(server, metrics, req.user?.role === 'admin')});
  });

  router.post('/servers', requirePermission('servers.create'), async (req, res) => {
    const schema = z.object({
      name: z.string().trim().min(2).max(48),
      type: z.enum(['PAPER', 'VANILLA', 'FABRIC', 'FORGE', 'NEOFORGE']),
      version: z.string().trim().min(1).max(32).regex(/^[a-zA-Z0-9._-]+$/),
      loaderVersion: z.string().trim().min(1).max(48).regex(/^[a-zA-Z0-9._-]+$/).nullable().optional(),
      motd: z.string().trim().max(120).default('A Minecraft Server managed by McServerDashboard'),
      memoryMb: z.number().int().min(1024),
      cpuCores: z.number().min(0.5),
      autoPort: z.boolean().default(true),
      port: z.number().int().min(1024).max(65535).optional(),
      restartPolicy: z.enum(['unless-stopped', 'no']).default('unless-stopped'),
      acceptEula: z.literal(true),
      importToken: z.string().optional(),
      launchNow: z.boolean().default(true),
    });

    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      const detail = parsed.error.issues
        .map((issue) => `${issue.path.join('.') || 'field'}: ${issue.message}`)
        .join('; ');
      res.status(400).json({error: `Invalid server configuration (${detail})`});
      return;
    }

    const dockerStatus = await runtime.getDockerStatus();
    if (!dockerStatus.connected && !runtime.isDemo) {
      res.status(503).json({error: `Docker daemon unreachable: ${dockerStatus.error}`});
      return;
    }

    const hostSpecs = await runtime.getHostSpecs();
    if (parsed.data.memoryMb > hostSpecs.memoryTotalMb) {
      res.status(400).json({error: `Requested RAM (${parsed.data.memoryMb} MB) exceeds host capacity (${hostSpecs.memoryTotalMb} MB)`});
      return;
    }
    if (parsed.data.cpuCores > hostSpecs.cpuCoresTotal) {
      res.status(400).json({error: `Requested CPU cores (${parsed.data.cpuCores}) exceed host capacity (${hostSpecs.cpuCoresTotal})`});
      return;
    }

    let port: number;
    if (parsed.data.autoPort || !parsed.data.port) {
      try {
        port = await findNextFreePort(runtime);
      } catch (err) {
        res.status(409).json({error: (err as Error).message});
        return;
      }
    } else {
      const portCheck = await checkPortAvailability(parsed.data.port, runtime);
      if (!portCheck.available) {
        res.status(409).json({error: portCheck.reason || `Port ${parsed.data.port} is occupied`, suggestedPort: portCheck.suggestedPort});
        return;
      }
      port = parsed.data.port;
    }

    const shortId = crypto.randomBytes(4).toString('hex');
    const serverId = `srv-${shortId}`;
    const dataDir = path.join(config.dataDir, serverId);
    const java = await resolveJavaForServer(parsed.data.type, parsed.data.version);
    const now = new Date().toISOString();
    const dataDirExisted = fs.existsSync(dataDir);

    const cleanupFailedCreate = async (srv?: ServerRecord) => {
      if (srv?.containerId) {
        await runtime.removeServer(srv).catch(() => {});
      }
      if (!dataDirExisted) {
        try {
          const safeDir = resolveSafePath(config.dataDir, serverId);
          if (safeDir !== path.resolve(config.dataDir) && fs.existsSync(safeDir)) {
            await fs.promises.rm(safeDir, {recursive: true, force: true});
          }
        } catch {
          // best effort
        }
      }
    };

    let modpackName: string | null = null;
    if (parsed.data.importToken) {
      const staged = modpackStaging.get(parsed.data.importToken);
      if (!staged || !fs.existsSync(staged.filepath)) {
        modpackStaging.delete(parsed.data.importToken);
        res.status(400).json({error: 'Modpack upload expired or was not found. Please upload the .zip again.'});
        return;
      }
      try {
        await extractZipSafely(staged.filepath, dataDir, {stripSingleTopFolder: true});
        modpackName = staged.name || staged.originalName;
      } catch (err) {
        await cleanupFailedCreate();
        res.status(400).json({error: `Failed to extract modpack: ${(err as Error).message}`});
        return;
      } finally {
        await fs.promises.unlink(staged.filepath).catch(() => {});
        modpackStaging.delete(parsed.data.importToken);
      }
    }

    const newServer: ServerRecord = {
      id: serverId,
      name: parsed.data.name,
      type: parsed.data.type,
      version: parsed.data.version,
      loaderVersion:
        parsed.data.type === 'FORGE' || parsed.data.type === 'NEOFORGE'
          ? parsed.data.loaderVersion || null
          : null,
      javaTag: java.javaTag,
      javaLabel: java.javaLabel,
      motd: parsed.data.motd || 'A Minecraft Server',
      port,
      memoryMb: parsed.data.memoryMb,
      cpuCores: parsed.data.cpuCores,
      rconPassword: generateSecret(20),
      containerId: null,
      containerName: `mc-server-${serverId}`,
      restartPolicy: parsed.data.restartPolicy,
      modpackName,
      dataDir,
      sftpUser: `mc_${shortId}`,
      sftpPassword: generateSecret(18),
      createdAt: now,
      updatedAt: now,
    };

    let inserted = false;
    try {
      await runtime.ensureServerFiles(newServer);
      const containerId = await runtime.createContainer(newServer, parsed.data.launchNow);
      newServer.containerId = containerId;
      insertServer(newServer);
      inserted = true;
      await syncSftpUsersFile(runtime);

      const metrics = await runtime.getServerMetrics(newServer);
      emitStatus(newServer.id, metrics.status);
      res.status(201).json({server: toServerSummary(newServer, metrics, req.user?.role === 'admin')});
    } catch (err) {
      if (!inserted) {
        await cleanupFailedCreate(newServer);
      }
      res.status(500).json({error: `Failed to create server container: ${(err as Error).message}`});
    }
  });

  router.patch('/servers/:id', requirePermission('servers.edit'), async (req, res) => {
    const server = requireServer(req, res);
    if (!server) return;
    const schema = z.object({
      name: z.string().trim().min(2).max(48).optional(),
      motd: z.string().trim().max(120).optional(),
      restartPolicy: z.enum(['unless-stopped', 'no']).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({error: 'Invalid server update fields'});
      return;
    }

    const updated = updateServer(server.id, parsed.data);
    if (!updated) {
      res.status(404).json({error: 'Server not found'});
      return;
    }

    if (parsed.data.motd !== undefined) {
      const propsPath = path.join(updated.dataDir, 'server.properties');
      try {
        const raw = fs.existsSync(propsPath)
          ? fs.readFileSync(propsPath, 'utf8')
          : DEFAULT_SERVER_PROPERTIES(parsed.data.motd, 25565, server.rconPassword);
        fs.writeFileSync(propsPath, updateProperties(raw, {motd: parsed.data.motd}), 'utf8');
      } catch {
        // ignore write failure if dir missing
      }
    }

    const metrics = await runtime.getServerMetrics(updated);
    res.json({server: toServerSummary(updated, metrics, req.user?.role === 'admin')});
  });

  router.patch('/servers/:id/resources', requirePermission('servers.resources'), async (req, res) => {
    const server = requireServer(req, res);
    if (!server) return;
    const schema = z.object({
      memoryMb: z.number().int().min(1024),
      cpuCores: z.number().min(0.5),
      port: z.number().int().min(1024).max(65535),
      restartPolicy: z.enum(['unless-stopped', 'no']).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({error: 'Invalid hardware resource values'});
      return;
    }

    const hostSpecs = await runtime.getHostSpecs();
    if (parsed.data.memoryMb > hostSpecs.memoryTotalMb) {
      res.status(400).json({error: `RAM limit exceeds host total (${hostSpecs.memoryTotalMb} MB)`});
      return;
    }
    if (parsed.data.cpuCores > hostSpecs.cpuCoresTotal) {
      res.status(400).json({error: `CPU cores exceed host total (${hostSpecs.cpuCoresTotal})`});
      return;
    }

    if (parsed.data.port !== server.port) {
      const check = await checkPortAvailability(parsed.data.port, runtime, server.id);
      if (!check.available) {
        res.status(409).json({error: check.reason || `Port ${parsed.data.port} is occupied`, suggestedPort: check.suggestedPort});
        return;
      }
    }

    const currentMetrics = await runtime.getServerMetrics(server);
    const wasRunning = currentMetrics.status === 'online' || currentMetrics.status === 'starting';

    const java = await resolveJavaForServer(server.type, server.version);
    const candidate: ServerRecord = {
      ...server,
      memoryMb: parsed.data.memoryMb,
      cpuCores: parsed.data.cpuCores,
      port: parsed.data.port,
      restartPolicy: parsed.data.restartPolicy ?? server.restartPolicy,
      javaTag: java.javaTag,
      javaLabel: java.javaLabel,
    };

    try {
      const newContainerId = await runtime.recreateContainer(candidate, wasRunning);
      const saved =
        updateServer(server.id, {
          memoryMb: candidate.memoryMb,
          cpuCores: candidate.cpuCores,
          port: candidate.port,
          restartPolicy: candidate.restartPolicy,
          javaTag: candidate.javaTag,
          javaLabel: candidate.javaLabel,
          containerId: newContainerId,
        }) || {...candidate, containerId: newContainerId};
      const metrics = await runtime.getServerMetrics(saved);
      res.json({
        server: toServerSummary(saved, metrics, req.user?.role === 'admin'),
        warning: getAllocatedMemoryMb() > hostSpecs.memoryTotalMb ? 'Total allocated RAM exceeds host RAM.' : null,
      });
    } catch (err) {
      res.status(500).json({error: `Failed to recreate container: ${(err as Error).message}`});
    }
  });

  router.delete('/servers/:id', requirePermission('servers.delete'), async (req, res) => {
    const server = requireServer(req, res);
    if (!server) return;
    const removeData = req.query.removeData === 'true';
    try {
      await runtime.removeServer(server);
      deleteServerRow(server.id);
      const affectedUserIds = pruneDeletedServerFromUsers(server.id);
      for (const uid of affectedUserIds) {
        onUserAccessChanged?.(uid, false);
      }
      await syncSftpUsersFile(runtime);
      if (removeData) {
        const safeDataDir = resolveSafePath(config.dataDir, server.id);
        if (safeDataDir !== path.resolve(config.dataDir) && fs.existsSync(safeDataDir)) {
          fs.rmSync(safeDataDir, {recursive: true, force: true});
        }
        const safeBackupDir = resolveSafePath(config.backupsDir, server.id);
        if (safeBackupDir !== path.resolve(config.backupsDir) && fs.existsSync(safeBackupDir)) {
          fs.rmSync(safeBackupDir, {recursive: true, force: true});
        }
      }
      res.json({ok: true});
    } catch (err) {
      res.status(500).json({error: `Failed to delete server: ${(err as Error).message}`});
    }
  });

  /* ---- SERVER LIFECYCLE ---- */
  router.post('/servers/:id/start', requirePermission('servers.power'), async (req, res) => {
    const server = requireServer(req, res);
    if (!server) return;
    try {
      await runtime.startServer(server);
      const metrics = await runtime.getServerMetrics(server);
      res.json({server: toServerSummary(server, metrics, req.user?.role === 'admin')});
    } catch (err) {
      res.status(500).json({error: (err as Error).message});
    }
  });

  router.post('/servers/:id/stop', requirePermission('servers.power'), async (req, res) => {
    const server = requireServer(req, res);
    if (!server) return;
    try {
      await runtime.stopServer(server);
      const metrics = await runtime.getServerMetrics(server);
      res.json({server: toServerSummary(server, metrics, req.user?.role === 'admin')});
    } catch (err) {
      res.status(500).json({error: (err as Error).message});
    }
  });

  router.post('/servers/:id/kill', requirePermission('servers.power'), async (req, res) => {
    const server = requireServer(req, res);
    if (!server) return;
    try {
      await runtime.killServer(server);
      const metrics = await runtime.getServerMetrics(server);
      res.json({server: toServerSummary(server, metrics, req.user?.role === 'admin')});
    } catch (err) {
      res.status(500).json({error: (err as Error).message});
    }
  });

  router.post('/servers/:id/restart', requirePermission('servers.power'), async (req, res) => {
    const server = requireServer(req, res);
    if (!server) return;
    try {
      await runtime.restartServer(server);
      const metrics = await runtime.getServerMetrics(server);
      res.json({server: toServerSummary(server, metrics, req.user?.role === 'admin')});
    } catch (err) {
      res.status(500).json({error: (err as Error).message});
    }
  });

  router.post('/servers/:id/command', requirePermission('console.command'), async (req, res) => {
    const server = requireServer(req, res);
    if (!server) return;
    try {
      const cmd = sanitizeCommand(String(req.body?.command || ''));
      const output = await runtime.executeCommand(server, cmd);
      res.json({ok: true, output});
    } catch (err) {
      res.status(400).json({error: (err as Error).message});
    }
  });

  router.get('/servers/:id/logs', requirePermission('console.view'), async (req, res) => {
    const server = requireServer(req, res);
    if (!server) return;
    const tail = Math.min(500, Math.max(20, Number.parseInt(String(req.query.tail || '150'), 10) || 150));
    const logs = await runtime.getRecentLogs(server, tail);
    res.json({logs});
  });

  /* ---- PLAYERS MANAGEMENT ---- */
  router.get('/servers/:id/players', requirePermission('players.view'), async (req, res) => {
    const server = requireServer(req, res);
    if (!server) return;
    try {
      const rawTab = typeof req.query.tab === 'string' ? req.query.tab : 'online';
      const tab: PlayerTab = (PLAYER_TABS as readonly string[]).includes(rawTab)
        ? (rawTab as PlayerTab)
        : 'online';
      const search = typeof req.query.search === 'string' ? req.query.search : '';
      const page = Number.parseInt(String(req.query.page || '1'), 10) || 1;
      const pageSize = Number.parseInt(String(req.query.pageSize || '10'), 10) || 10;
      const payload = await getServerPlayers(server, runtime, {tab, search, page, pageSize});
      res.json(payload);
    } catch (err) {
      res.status(500).json({error: (err as Error).message});
    }
  });

  router.post('/servers/:id/players/action', requirePermission('players.manage'), async (req, res) => {
    const server = requireServer(req, res);
    if (!server) return;
    const parsed = PLAYER_ACTION_SCHEMA.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({error: parsed.error.issues[0]?.message || 'Invalid player action request.'});
      return;
    }
    const {action, username, reason} = parsed.data;
    try {
      const metrics = await runtime.getServerMetrics(server);
      if (metrics.status !== 'online') {
        res.status(400).json({error: 'Server must be online to run player moderation actions.'});
        return;
      }
      const command = buildPlayerCommand(action, username, reason);
      const output = await runtime.executeCommand(server, command, false);
      // Give Minecraft a brief window to flush ops.json / banned-players.json / whitelist.json to disk
      await new Promise((r) => setTimeout(r, 350));
      const usedFallback = /directly to server console/i.test(output);
      res.json({
        ok: true,
        action,
        username,
        output,
        usedFallback,
      });
    } catch (err) {
      res.status(400).json({error: (err as Error).message});
    }
  });

  router.post('/servers/:id/players/whitelist-mode', requirePermission('players.manage'), async (req, res) => {
    const server = requireServer(req, res);
    if (!server) return;
    const schema = z.object({enabled: z.boolean()});
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({error: 'Invalid whitelist mode value.'});
      return;
    }
    try {
      const metrics = await runtime.getServerMetrics(server);
      if (metrics.status !== 'online') {
        res.status(400).json({error: 'Server must be online to toggle whitelist mode.'});
        return;
      }
      const cmd = parsed.data.enabled ? 'whitelist on' : 'whitelist off';
      const output = await runtime.executeCommand(server, cmd, false);
      await new Promise((r) => setTimeout(r, 300));
      res.json({ok: true, whitelistEnabled: parsed.data.enabled, output});
    } catch (err) {
      res.status(400).json({error: (err as Error).message});
    }
  });

  /* ---- SERVER CONFIG (server.properties) ---- */
  router.get('/servers/:id/config', requirePermission('config.view'), async (req, res) => {
    const server = requireServer(req, res);
    if (!server) return;
    await runtime.ensureServerFiles(server);
    const propsPath = resolveSafePath(server.dataDir, 'server.properties');
    const raw = fs.existsSync(propsPath)
      ? fs.readFileSync(propsPath, 'utf8')
      : DEFAULT_SERVER_PROPERTIES(server.motd, 25565, server.rconPassword);
    const sanitizedProps = parseProperties(raw);
    delete sanitizedProps['rcon.password'];
    const redactedRaw = redactServerProperties(raw);
    res.json({raw: redactedRaw, properties: sanitizedProps});
  });

  router.put('/servers/:id/config', requirePermission('config.edit'), async (req, res) => {
    const server = requireServer(req, res);
    if (!server) return;
    if (req.body?.restart === true && !hasPermission(req.user, 'servers.power')) {
      res.status(403).json({error: 'Permission denied (servers.power)'});
      return;
    }
    await runtime.ensureServerFiles(server);
    const propsPath = resolveSafePath(server.dataDir, 'server.properties');
    const currentRaw = fs.existsSync(propsPath)
      ? fs.readFileSync(propsPath, 'utf8')
      : DEFAULT_SERVER_PROPERTIES(server.motd, 25565, server.rconPassword);

    let nextRaw = currentRaw;
    if (typeof req.body?.raw === 'string') {
      nextRaw = req.body.raw;
    } else if (req.body?.properties && typeof req.body.properties === 'object' && !Array.isArray(req.body.properties)) {
      const filtered: Record<string, string | number | boolean> = {};
      for (const [k, v] of Object.entries(req.body.properties as Record<string, unknown>)) {
        if (MANAGED_PROPERTY_KEYS.has(k)) continue;
        if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
          filtered[k] = v;
        }
      }
      nextRaw = updateProperties(currentRaw, filtered);
    } else {
      res.status(400).json({error: 'Provide either raw text or properties map'});
      return;
    }

    // Always preserve panel-managed networking & RCON settings
    nextRaw = updateProperties(nextRaw, {
      'server-port': 25565,
      'enable-rcon': true,
      'rcon.port': 25575,
      'rcon.password': server.rconPassword,
    });

    fs.writeFileSync(propsPath, nextRaw, 'utf8');
    const parsedProps = parseProperties(nextRaw);
    if (typeof parsedProps.motd === 'string' && parsedProps.motd !== server.motd) {
      updateServer(server.id, {motd: parsedProps.motd});
    }

    let restarted = false;
    if (req.body?.restart === true) {
      try {
        await runtime.restartServer(server);
        restarted = true;
      } catch (err) {
        res.status(500).json({error: `Saved server.properties, but restart failed: ${(err as Error).message}`});
        return;
      }
    }

    const sanitizedProps = {...parsedProps};
    delete sanitizedProps['rcon.password'];
    const redactedRaw = redactServerProperties(nextRaw);
    res.json({ok: true, restarted, raw: redactedRaw, properties: sanitizedProps});
  });

  /* ---- FILE MANAGER ---- */
  router.get('/servers/:id/files', requirePermission('files.view'), async (req, res) => {
    const server = requireServer(req, res);
    if (!server) return;
    try {
      await runtime.ensureServerFiles(server);
      const rel = typeof req.query.path === 'string' ? req.query.path : '';
      const entries = listDirectory(server.dataDir, rel);
      res.json({path: rel.replace(/\\/g, '/').replace(/^\/+|\/+$/g, ''), entries});
    } catch (err) {
      res.status(400).json({error: (err as Error).message});
    }
  });

  router.get('/servers/:id/files/content', requirePermission('files.view'), (req, res) => {
    const server = requireServer(req, res);
    if (!server) return;
    try {
      const rel = typeof req.query.path === 'string' ? req.query.path : '';
      const fullPath = resolveSafePath(server.dataDir, rel);
      if (!fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
        res.status(404).json({error: 'File not found'});
        return;
      }
      const stat = fs.statSync(fullPath);
      if (stat.size > 2 * 1024 * 1024) {
        res.status(400).json({error: 'File is too large for inline editor (max 2 MB)'});
        return;
      }
      const rawContent = fs.readFileSync(fullPath, 'utf8');
      const content = isRootServerProperties(server.dataDir, fullPath)
        ? redactServerProperties(rawContent)
        : rawContent;
      res.json({path: rel, content, size: stat.size});
    } catch (err) {
      res.status(400).json({error: (err as Error).message});
    }
  });

  router.put('/servers/:id/files/content', requirePermission('files.write'), (req, res) => {
    const server = requireServer(req, res);
    if (!server) return;
    try {
      const rel = typeof req.body?.path === 'string' ? req.body.path.trim() : '';
      if (!rel) {
        res.status(400).json({error: 'File path is required'});
        return;
      }
      const rawContent = typeof req.body?.content === 'string' ? req.body.content : '';
      const fullPath = resolveSafePath(server.dataDir, rel);
      if (fullPath === path.resolve(server.dataDir)) {
        res.status(400).json({error: 'Invalid file path'});
        return;
      }
      if (fs.existsSync(fullPath) && fs.statSync(fullPath).isDirectory()) {
        res.status(400).json({error: 'Cannot write content to a directory'});
        return;
      }
      fs.mkdirSync(path.dirname(fullPath), {recursive: true});
      const safeWritePath = resolveSafePath(server.dataDir, rel);
      const isServerProps = isRootServerProperties(server.dataDir, safeWritePath);
      const contentToWrite = isServerProps
        ? updateProperties(rawContent, {
            'server-port': 25565,
            'enable-rcon': true,
            'rcon.port': 25575,
            'rcon.password': server.rconPassword,
          })
        : rawContent;
      fs.writeFileSync(safeWritePath, contentToWrite, 'utf8');
      if (isServerProps) {
        const props = parseProperties(contentToWrite);
        if (typeof props.motd === 'string' && props.motd !== server.motd) {
          updateServer(server.id, {motd: props.motd});
        }
      }
      const stat = fs.statSync(safeWritePath);
      res.json({ok: true, path: rel, size: stat.size, modifiedAt: stat.mtime.toISOString()});
    } catch (err) {
      res.status(400).json({error: (err as Error).message});
    }
  });

  router.get('/servers/:id/files/download', requirePermission('files.view'), (req, res) => {
    const server = requireServer(req, res);
    if (!server) return;
    try {
      const rel = typeof req.query.path === 'string' ? req.query.path : '';
      const fullPath = resolveSafePath(server.dataDir, rel);
      if (!fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
        res.status(404).json({error: 'File not found'});
        return;
      }
      res.setHeader('X-Content-Type-Options', 'nosniff');
      if (isRootServerProperties(server.dataDir, fullPath)) {
        const redacted = redactServerProperties(fs.readFileSync(fullPath, 'utf8'));
        res.setHeader('Content-Disposition', 'attachment; filename="server.properties"');
        res.type('text/plain; charset=utf-8');
        res.send(redacted);
        return;
      }
      res.download(fullPath, sanitizeFilename(path.basename(fullPath)));
    } catch (err) {
      res.status(400).json({error: (err as Error).message});
    }
  });

  function sanitizeRelativeUploadPath(raw: string): string {
    const normalized = raw.replace(/\\/g, '/').replace(/^\/+/, '');
    const parts = normalized.split('/').filter((seg) => seg.length > 0);
    if (parts.length === 0 || parts.length > 32) {
      throw new Error('Invalid relative upload path');
    }
    return parts
      .map((seg) => {
        if (seg === '.' || seg === '..') {
          throw new Error('Invalid relative upload path');
        }
        return sanitizeFilename(seg);
      })
      .join('/');
  }

  async function moveUploadedFile(src: string, dest: string): Promise<void> {
    try {
      await fs.promises.rename(src, dest);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EXDEV') {
        await fs.promises.copyFile(src, dest);
        await fs.promises.unlink(src).catch(() => {});
        return;
      }
      throw err;
    }
  }

  router.post('/servers/:id/files/upload', requirePermission('files.write'), upload.array('files', 200), async (req, res) => {
    const files = (req.files as Express.Multer.File[]) || [];
    const cleanupUploaded = async () => {
      await Promise.all(files.map((file) => fs.promises.unlink(file.path).catch(() => {})));
    };
    const server = requireServer(req, res);
    if (!server) {
      await cleanupUploaded();
      return;
    }
    try {
      const targetRel = typeof req.body?.path === 'string' ? req.body.path : '';
      const targetDir = resolveSafePath(server.dataDir, targetRel);
      await fs.promises.mkdir(targetDir, {recursive: true});

      let relPaths: string[] | null = null;
      const rawManifest = req.body?.relativePathsManifest;
      if (typeof rawManifest === 'string' && rawManifest.trim().length > 0) {
        const parsed = JSON.parse(rawManifest) as unknown;
        if (!Array.isArray(parsed) || !parsed.every((v) => typeof v === 'string')) {
          throw new Error('Invalid upload manifest');
        }
        if (parsed.length !== files.length) {
          throw new Error('Upload manifest length does not match uploaded files');
        }
        relPaths = parsed;
      } else {
        const rawRelPaths = req.body?.relativePaths;
        if (Array.isArray(rawRelPaths)) {
          relPaths = rawRelPaths.filter((v): v is string => typeof v === 'string');
          if (relPaths.length !== files.length) {
            throw new Error('Uploaded relative paths do not match uploaded files');
          }
        } else if (typeof rawRelPaths === 'string') {
          if (files.length !== 1) {
            throw new Error('Uploaded relative paths do not match uploaded files');
          }
          relPaths = [rawRelPaths];
        }
      }

      const rawEmptyDirs = req.body?.emptyDirs;
      let emptyDirs: string[] = [];
      if (typeof rawEmptyDirs === 'string' && rawEmptyDirs.trim().startsWith('[')) {
        const parsed = JSON.parse(rawEmptyDirs) as unknown;
        if (Array.isArray(parsed)) {
          emptyDirs = parsed.filter((v): v is string => typeof v === 'string').slice(0, 500);
        }
      } else if (Array.isArray(rawEmptyDirs)) {
        emptyDirs = rawEmptyDirs.filter((v): v is string => typeof v === 'string').slice(0, 500);
      }

      const createdDirs: string[] = [];
      for (const rawDir of emptyDirs) {
        const safeRelDir = sanitizeRelativeUploadPath(rawDir);
        const destDir = resolveSafePath(targetDir, safeRelDir);
        await fs.promises.mkdir(destDir, {recursive: true});
        createdDirs.push(safeRelDir);
      }

      const saved: string[] = [];
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        const rawRel = relPaths ? relPaths[i] : undefined;
        const safeRel = rawRel ? sanitizeRelativeUploadPath(rawRel) : sanitizeFilename(file.originalname);
        const dest = resolveSafePath(targetDir, safeRel);
        await fs.promises.mkdir(path.dirname(dest), {recursive: true});
        await moveUploadedFile(file.path, dest);
        if (isRootServerProperties(server.dataDir, dest)) {
          enforceManagedServerProperties(server);
        }
        saved.push(safeRel);
      }
      res.json({ok: true, files: saved, directories: createdDirs});
    } catch (err) {
      await cleanupUploaded();
      res.status(400).json({error: (err as Error).message});
    }
  });

  router.post('/servers/:id/files/mkdir', requirePermission('files.write'), (req, res) => {
    const server = requireServer(req, res);
    if (!server) return;
    try {
      const parentRel = typeof req.body?.path === 'string' ? req.body.path : '';
      const folderName = sanitizeFilename(typeof req.body?.name === 'string' ? req.body.name : '');
      const parentDir = resolveSafePath(server.dataDir, parentRel);
      const target = resolveSafePath(parentDir, folderName);
      fs.mkdirSync(target, {recursive: true});
      res.json({ok: true});
    } catch (err) {
      res.status(400).json({error: (err as Error).message});
    }
  });

  router.post('/servers/:id/files/rename', requirePermission('files.write'), (req, res) => {
    const server = requireServer(req, res);
    if (!server) return;
    try {
      const rel = typeof req.body?.path === 'string' ? req.body.path : '';
      const newName = sanitizeFilename(typeof req.body?.newName === 'string' ? req.body.newName : '');
      const source = resolveSafePath(server.dataDir, rel);
      if (!fs.existsSync(source) || source === path.resolve(server.dataDir)) {
        res.status(400).json({error: 'Invalid source path'});
        return;
      }
      const dest = resolveSafePath(path.dirname(source), newName);
      fs.renameSync(source, dest);
      if (isRootServerProperties(server.dataDir, dest)) {
        enforceManagedServerProperties(server);
      }
      res.json({ok: true});
    } catch (err) {
      res.status(400).json({error: (err as Error).message});
    }
  });

  router.post('/servers/:id/files/extract', requirePermission('files.write'), async (req, res) => {
    const server = requireServer(req, res);
    if (!server) return;
    try {
      const rel = typeof req.body?.path === 'string' ? req.body.path : '';
      const zipPath = resolveSafePath(server.dataDir, rel);
      if (!fs.existsSync(zipPath) || path.extname(zipPath).toLowerCase() !== '.zip') {
        res.status(400).json({error: 'Target file is not a valid .zip archive'});
        return;
      }
      const destDir = path.dirname(zipPath);
      const count = await extractZipSafely(zipPath, destDir);
      if (path.resolve(destDir) === path.resolve(server.dataDir)) {
        enforceManagedServerProperties(server);
      }
      res.json({ok: true, extractedFiles: count});
    } catch (err) {
      res.status(400).json({error: (err as Error).message});
    }
  });

  router.delete('/servers/:id/files', requirePermission('files.delete'), (req, res) => {
    const server = requireServer(req, res);
    if (!server) return;
    try {
      const rel = typeof req.query.path === 'string'
        ? req.query.path
        : typeof req.body?.path === 'string'
          ? req.body.path
          : '';
      const target = resolveSafePath(server.dataDir, rel);
      if (target === path.resolve(server.dataDir)) {
        res.status(400).json({error: 'Cannot delete server root directory'});
        return;
      }
      if (!fs.existsSync(target)) {
        res.status(404).json({error: 'File or directory not found'});
        return;
      }
      fs.rmSync(target, {recursive: true, force: true});
      res.json({ok: true});
    } catch (err) {
      res.status(400).json({error: (err as Error).message});
    }
  });

  /* ---- SFTP CREDENTIALS ---- */
  router.get('/servers/:id/sftp', requirePermission('sftp.view'), async (req, res) => {
    const server = requireServer(req, res);
    if (!server) return;
    try {
      const info = await getSftpConnectionInfo(server, runtime);
      res.json(info);
    } catch (err) {
      res.status(500).json({error: (err as Error).message});
    }
  });

  router.post('/servers/:id/sftp', requirePermission('sftp.manage'), async (req, res) => {
    const server = requireServer(req, res);
    if (!server) return;
    try {
      const creds = await regenerateSftpPassword(server.id, runtime);
      res.json(creds);
    } catch (err) {
      res.status(500).json({error: (err as Error).message});
    }
  });

  /* ---- BACKUPS ---- */
  router.get('/servers/:id/backups', requirePermission('backups.view'), (req, res) => {
    const server = requireServer(req, res);
    if (!server) return;
    const rows = listBackups(server.id);
    const settings = getBackupSettings(server.id);
    res.json({backups: rows, settings});
  });

  router.get('/servers/:id/backups/settings', requirePermission('backups.view'), (req, res) => {
    const server = requireServer(req, res);
    if (!server) return;
    res.json({settings: getBackupSettings(server.id)});
  });

  router.put('/servers/:id/backups/settings', requirePermission('backups.create'), (req, res) => {
    const server = requireServer(req, res);
    if (!server) return;
    const schema = z.object({
      enabled: z.boolean(),
      intervalHours: z.number().int().min(1).max(720),
      maxBackups: z.number().int().min(0).max(200),
      excludeLogs: z.boolean(),
      saveBeforeBackup: z.boolean(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({error: 'Invalid backup configuration values'});
      return;
    }
    const settings = upsertBackupSettings(server.id, parsed.data);
    const pruned = settings.maxBackups > 0 ? pruneOldBackups(server.id, settings.maxBackups) : 0;
    const backups = listBackups(server.id);
    res.json({settings, pruned, backups});
  });

  router.post('/servers/:id/backups', requirePermission('backups.create'), async (req, res) => {
    const server = requireServer(req, res);
    if (!server) return;
    try {
      const {backup, pruned} = await performServerBackup(server, runtime, {auto: false});
      const backups = listBackups(server.id);
      const settings = getBackupSettings(server.id);
      res.status(201).json({backup, pruned, backups, settings});
    } catch (err) {
      res.status(500).json({error: `Backup failed: ${(err as Error).message}`});
    }
  });

  router.post('/servers/:id/backups/:backupId/restore', requirePermission('backups.restore'), async (req, res) => {
    const server = requireServer(req, res);
    if (!server) return;
    const backup = getBackupById(getParam(req.params.backupId));
    if (!backup || backup.serverId !== server.id) {
      res.status(404).json({error: 'Backup not found'});
      return;
    }
    try {
      const result = await restoreServerBackup(server, backup, runtime);
      const metrics = await runtime.getServerMetrics(server);
      res.json({ok: true, restarted: result.restarted, server: toServerSummary(server, metrics, req.user?.role === 'admin')});
    } catch (err) {
      res.status(500).json({error: `Restore failed: ${(err as Error).message}`});
    }
  });

  router.get('/servers/:id/backups/:backupId/download', requirePermission('backups.view'), (req, res) => {
    const server = requireServer(req, res);
    if (!server) return;
    const backup = getBackupById(getParam(req.params.backupId));
    if (!backup || backup.serverId !== server.id) {
      res.status(404).json({error: 'Backup not found'});
      return;
    }
    const serverBackupDir = path.join(config.backupsDir, server.id);
    const fullPath = resolveSafePath(serverBackupDir, backup.filename);
    if (!fs.existsSync(fullPath)) {
      res.status(404).json({error: 'Backup file missing on disk'});
      return;
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.download(fullPath, sanitizeFilename(backup.filename));
  });

  router.delete('/servers/:id/backups/:backupId', requirePermission('backups.delete'), (req, res) => {
    const server = requireServer(req, res);
    if (!server) return;
    const backup = getBackupById(getParam(req.params.backupId));
    if (!backup || backup.serverId !== server.id) {
      res.status(404).json({error: 'Backup not found'});
      return;
    }
    const serverBackupDir = path.join(config.backupsDir, server.id);
    const fullPath = resolveSafePath(serverBackupDir, backup.filename);
    if (fs.existsSync(fullPath)) {
      fs.rmSync(fullPath, {force: true});
    }
    deleteBackupRow(backup.id);
    res.json({ok: true});
  });

  return router;
}
