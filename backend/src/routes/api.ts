import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {Router, type Request, type Response} from 'express';
import multer from 'multer';
import {z} from 'zod';
import {config} from '../config.js';
import {
  createUser,
  deleteBackupRow,
  deleteServerRow,
  deleteUser,
  findUserById,
  findUserByUsername,
  getAllocatedMemoryMb,
  getBackupById,
  getServerById,
  insertBackup,
  insertServer,
  listBackups,
  listServers,
  listUsers,
  needsInitialSetup,
  updateServer,
  updateUserPassword,
} from '../db.js';
import {
  clearSessionCookie,
  requireAdmin,
  requireAuth,
  setSessionCookie,
  signSessionToken,
} from '../middleware/auth.js';
import {
  createZipBackup,
  extractZipSafely,
  inspectModpackZip,
  listDirectory,
} from '../services/files.js';
import {checkPortAvailability, findNextFreePort} from '../services/ports.js';
import {buildHostResources, type ContainerRuntime} from '../services/runtime.js';
import {regenerateSftpPassword, syncSftpUsersFile} from '../services/sftp.js';
import {getMinecraftVersions} from '../services/versions.js';
import type {ServerRecord, ServerSummary} from '../types.js';
import {DEFAULT_SERVER_PROPERTIES, parseProperties, updateProperties} from '../utils/properties.js';
import {
  detectJavaRuntime,
  generateSecret,
  parseServerType,
  resolveSafePath,
  sanitizeCommand,
  sanitizeFilename,
  sanitizeId,
  verifyPassword,
} from '../utils/security.js';

const stagingDir = path.join(os.tmpdir(), 'mcsm-uploads');
fs.mkdirSync(stagingDir, {recursive: true});

const upload = multer({
  dest: stagingDir,
  limits: {fileSize: config.maxUploadBytes},
});

// Track temporary modpack zip uploads by token (expire after 1 hour)
const modpackStaging = new Map<string, {filepath: string; originalName: string; name: string | null; createdAt: number}>();

function toServerSummary(server: ServerRecord, metrics: ServerSummary['metrics']): ServerSummary {
  return {
    id: server.id,
    name: server.name,
    type: server.type,
    version: server.version,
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
    dataDir: server.dataDir,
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
  return server;
}

export function createApiRouter(runtime: ContainerRuntime, emitStatus: (id: string, status: string) => void): Router {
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
    if (!dbUser) {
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

    res.json({
      authenticated: true,
      needsSetup: false,
      demoMode: runtime.isDemo,
      dockerConnected: dockerStatus.connected,
      dockerError: dockerStatus.error,
      user: {id: dbUser.id, username: dbUser.username, role: dbUser.role},
    });
  });

  router.post('/auth/setup', (req, res) => {
    if (!needsInitialSetup()) {
      res.status(403).json({error: 'Initial admin setup is already complete'});
      return;
    }
    const schema = z.object({
      username: z.string().trim().min(3).max(32).regex(/^[a-zA-Z0-9_-]+$/),
      password: z.string().min(6).max(128),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({error: 'Username must be 3-32 alphanumeric characters and password at least 6 characters.'});
      return;
    }
    const user = createUser(parsed.data.username, parsed.data.password, 'admin');
    const token = signSessionToken({sub: user.id, username: user.username, role: user.role});
    setSessionCookie(req, res, token);
    res.status(201).json({user: {id: user.id, username: user.username, role: user.role}});
  });

  router.post('/auth/login', (req, res) => {
    const schema = z.object({
      username: z.string().trim().min(1),
      password: z.string().min(1),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({error: 'Username and password are required'});
      return;
    }
    const dbUser = findUserByUsername(parsed.data.username);
    if (!dbUser || !verifyPassword(parsed.data.password, dbUser.password_hash)) {
      res.status(401).json({error: 'Invalid username or password'});
      return;
    }
    const token = signSessionToken({sub: dbUser.id, username: dbUser.username, role: dbUser.role});
    setSessionCookie(req, res, token);
    res.json({user: {id: dbUser.id, username: dbUser.username, role: dbUser.role}});
  });

  router.post('/auth/logout', (req, res) => {
    clearSessionCookie(req, res);
    res.json({ok: true});
  });

  /* ---- PROTECTED ROUTES ---- */
  router.use(requireAuth);

  router.post('/auth/change-password', (req, res) => {
    const schema = z.object({
      currentPassword: z.string().min(1),
      newPassword: z.string().min(6).max(128),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({error: 'New password must be at least 6 characters long'});
      return;
    }
    const dbUser = findUserById(req.user!.sub);
    if (!dbUser || !verifyPassword(parsed.data.currentPassword, dbUser.password_hash)) {
      res.status(400).json({error: 'Current password is incorrect'});
      return;
    }
    updateUserPassword(dbUser.id, parsed.data.newPassword);
    res.json({ok: true});
  });

  /* ---- USERS (ADMIN) ---- */
  router.get('/users', requireAdmin, (_req, res) => {
    res.json({users: listUsers()});
  });

  router.post('/users', requireAdmin, (req, res) => {
    const schema = z.object({
      username: z.string().trim().min(3).max(32).regex(/^[a-zA-Z0-9_-]+$/),
      password: z.string().min(6).max(128),
      role: z.enum(['admin', 'user']).default('user'),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({error: 'Invalid username or password (min 6 chars)'});
      return;
    }
    if (findUserByUsername(parsed.data.username)) {
      res.status(409).json({error: 'Username already exists'});
      return;
    }
    const user = createUser(parsed.data.username, parsed.data.password, parsed.data.role);
    res.status(201).json({user});
  });

  router.delete('/users/:id', requireAdmin, (req, res) => {
    const targetId = getParam(req.params.id);
    if (targetId === req.user!.sub) {
      res.status(400).json({error: 'You cannot delete your own active account'});
      return;
    }
    if (!deleteUser(targetId)) {
      res.status(404).json({error: 'User not found'});
      return;
    }
    res.json({ok: true});
  });

  /* ---- HOST RESOURCES ---- */
  router.get('/host/resources', async (_req, res) => {
    const records = listServers();
    const withMetrics = await Promise.all(
      records.map(async (srv) => ({
        memoryMb: srv.memoryMb,
        metrics: await runtime.getServerMetrics(srv),
      }))
    );
    const host = await buildHostResources(runtime, withMetrics);
    res.json(host);
  });

  /* ---- VERSIONS ---- */
  router.get('/versions/:type', async (req, res) => {
    const type = parseServerType(getParam(req.params.type));
    const result = await getMinecraftVersions(type);
    res.json({type, ...result});
  });

  /* ---- PORTS ---- */
  router.get('/ports/next', async (req, res) => {
    try {
      const excludeId = typeof req.query.excludeServerId === 'string' ? sanitizeId(req.query.excludeServerId) : undefined;
      const port = await findNextFreePort(runtime, excludeId);
      res.json({port});
    } catch (err) {
      res.status(503).json({error: (err as Error).message});
    }
  });

  router.get('/ports/check', async (req, res) => {
    const portNum = Number.parseInt(String(req.query.port || ''), 10);
    const excludeId = typeof req.query.excludeServerId === 'string' ? sanitizeId(req.query.excludeServerId) : undefined;
    const result = await checkPortAvailability(portNum, runtime, excludeId);
    res.json(result);
  });

  /* ---- MODPACK IMPORT ---- */
  router.post('/servers/import-modpack', upload.single('file'), (req, res) => {
    if (!req.file) {
      res.status(400).json({error: 'Please upload a .zip modpack archive'});
      return;
    }
    const ext = path.extname(req.file.originalname).toLowerCase();
    if (ext !== '.zip') {
      fs.unlink(req.file.path, () => {});
      res.status(400).json({error: 'Only .zip modpack server packs are supported'});
      return;
    }
    try {
      const meta = inspectModpackZip(req.file.path);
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
      fs.unlink(req.file.path, () => {});
      res.status(400).json({error: `Could not read modpack archive: ${(err as Error).message}`});
    }
  });

  /* ---- SERVERS CRUD ---- */
  router.get('/servers', async (_req, res) => {
    const records = listServers();
    const servers = await Promise.all(
      records.map(async (srv) => {
        const metrics = await runtime.getServerMetrics(srv);
        return toServerSummary(srv, metrics);
      })
    );
    res.json({servers, demoMode: runtime.isDemo});
  });

  router.get('/servers/:id', async (req, res) => {
    const server = requireServer(req, res);
    if (!server) return;
    const metrics = await runtime.getServerMetrics(server);
    res.json({server: toServerSummary(server, metrics)});
  });

  router.post('/servers', async (req, res) => {
    const schema = z.object({
      name: z.string().trim().min(2).max(48),
      type: z.enum(['PAPER', 'VANILLA', 'FABRIC', 'FORGE']),
      version: z.string().trim().min(1).max(32),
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
      res.status(400).json({error: 'Invalid server configuration. Ensure name, resources, and EULA acceptance are provided.'});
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
    const java = detectJavaRuntime(parsed.data.version);
    const now = new Date().toISOString();

    let modpackName: string | null = null;
    if (parsed.data.importToken) {
      const staged = modpackStaging.get(parsed.data.importToken);
      if (staged && fs.existsSync(staged.filepath)) {
        try {
          extractZipSafely(staged.filepath, dataDir);
          modpackName = staged.name || staged.originalName;
        } catch (err) {
          res.status(400).json({error: `Failed to extract modpack: ${(err as Error).message}`});
          return;
        } finally {
          fs.unlink(staged.filepath, () => {});
          modpackStaging.delete(parsed.data.importToken);
        }
      }
    }

    const newServer: ServerRecord = {
      id: serverId,
      name: parsed.data.name,
      type: parsed.data.type,
      version: parsed.data.version,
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

    try {
      await runtime.ensureServerFiles(newServer);
      const containerId = await runtime.createContainer(newServer, parsed.data.launchNow);
      newServer.containerId = containerId;
      insertServer(newServer);
      await syncSftpUsersFile(runtime);

      const metrics = await runtime.getServerMetrics(newServer);
      emitStatus(newServer.id, metrics.status);
      res.status(201).json({server: toServerSummary(newServer, metrics)});
    } catch (err) {
      res.status(500).json({error: `Failed to create server container: ${(err as Error).message}`});
    }
  });

  router.patch('/servers/:id', async (req, res) => {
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
          : DEFAULT_SERVER_PROPERTIES(parsed.data.motd, 25565);
        fs.writeFileSync(propsPath, updateProperties(raw, {motd: parsed.data.motd}), 'utf8');
      } catch {
        // ignore write failure if dir missing
      }
    }

    const metrics = await runtime.getServerMetrics(updated);
    res.json({server: toServerSummary(updated, metrics)});
  });

  router.patch('/servers/:id/resources', async (req, res) => {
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

    const updated = updateServer(server.id, {
      memoryMb: parsed.data.memoryMb,
      cpuCores: parsed.data.cpuCores,
      port: parsed.data.port,
      restartPolicy: parsed.data.restartPolicy ?? server.restartPolicy,
    });
    if (!updated) {
      res.status(404).json({error: 'Server not found'});
      return;
    }

    try {
      const newContainerId = await runtime.recreateContainer(updated, wasRunning);
      const saved = updateServer(updated.id, {containerId: newContainerId}) || updated;
      const metrics = await runtime.getServerMetrics(saved);
      res.json({
        server: toServerSummary(saved, metrics),
        warning: getAllocatedMemoryMb() > hostSpecs.memoryTotalMb ? 'Total allocated RAM exceeds host RAM.' : null,
      });
    } catch (err) {
      res.status(500).json({error: `Failed to recreate container: ${(err as Error).message}`});
    }
  });

  router.delete('/servers/:id', async (req, res) => {
    const server = requireServer(req, res);
    if (!server) return;
    const removeData = req.query.removeData === 'true';
    try {
      await runtime.removeServer(server);
      deleteServerRow(server.id);
      await syncSftpUsersFile(runtime);
      if (removeData && fs.existsSync(server.dataDir)) {
        fs.rmSync(server.dataDir, {recursive: true, force: true});
      }
      const backupDir = path.join(config.backupsDir, server.id);
      if (removeData && fs.existsSync(backupDir)) {
        fs.rmSync(backupDir, {recursive: true, force: true});
      }
      res.json({ok: true});
    } catch (err) {
      res.status(500).json({error: `Failed to delete server: ${(err as Error).message}`});
    }
  });

  /* ---- SERVER LIFECYCLE ---- */
  router.post('/servers/:id/start', async (req, res) => {
    const server = requireServer(req, res);
    if (!server) return;
    try {
      await runtime.startServer(server);
      const metrics = await runtime.getServerMetrics(server);
      res.json({server: toServerSummary(server, metrics)});
    } catch (err) {
      res.status(500).json({error: (err as Error).message});
    }
  });

  router.post('/servers/:id/stop', async (req, res) => {
    const server = requireServer(req, res);
    if (!server) return;
    try {
      await runtime.stopServer(server);
      const metrics = await runtime.getServerMetrics(server);
      res.json({server: toServerSummary(server, metrics)});
    } catch (err) {
      res.status(500).json({error: (err as Error).message});
    }
  });

  router.post('/servers/:id/kill', async (req, res) => {
    const server = requireServer(req, res);
    if (!server) return;
    try {
      await runtime.killServer(server);
      const metrics = await runtime.getServerMetrics(server);
      res.json({server: toServerSummary(server, metrics)});
    } catch (err) {
      res.status(500).json({error: (err as Error).message});
    }
  });

  router.post('/servers/:id/restart', async (req, res) => {
    const server = requireServer(req, res);
    if (!server) return;
    try {
      await runtime.restartServer(server);
      const metrics = await runtime.getServerMetrics(server);
      res.json({server: toServerSummary(server, metrics)});
    } catch (err) {
      res.status(500).json({error: (err as Error).message});
    }
  });

  router.post('/servers/:id/command', async (req, res) => {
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

  router.get('/servers/:id/logs', async (req, res) => {
    const server = requireServer(req, res);
    if (!server) return;
    const tail = Math.min(500, Math.max(20, Number.parseInt(String(req.query.tail || '150'), 10) || 150));
    const logs = await runtime.getRecentLogs(server, tail);
    res.json({logs});
  });

  /* ---- SERVER CONFIG (server.properties) ---- */
  router.get('/servers/:id/config', async (req, res) => {
    const server = requireServer(req, res);
    if (!server) return;
    await runtime.ensureServerFiles(server);
    const propsPath = path.join(server.dataDir, 'server.properties');
    const raw = fs.existsSync(propsPath)
      ? fs.readFileSync(propsPath, 'utf8')
      : DEFAULT_SERVER_PROPERTIES(server.motd, 25565);
    res.json({raw, properties: parseProperties(raw)});
  });

  router.put('/servers/:id/config', async (req, res) => {
    const server = requireServer(req, res);
    if (!server) return;
    await runtime.ensureServerFiles(server);
    const propsPath = path.join(server.dataDir, 'server.properties');
    const currentRaw = fs.existsSync(propsPath)
      ? fs.readFileSync(propsPath, 'utf8')
      : DEFAULT_SERVER_PROPERTIES(server.motd, 25565);

    let nextRaw = currentRaw;
    if (typeof req.body?.raw === 'string') {
      nextRaw = req.body.raw;
    } else if (req.body?.properties && typeof req.body.properties === 'object') {
      nextRaw = updateProperties(currentRaw, req.body.properties as Record<string, string | number | boolean>);
    } else {
      res.status(400).json({error: 'Provide either raw text or properties map'});
      return;
    }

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

    res.json({ok: true, restarted, raw: nextRaw, properties: parsedProps});
  });

  /* ---- FILE MANAGER ---- */
  router.get('/servers/:id/files', async (req, res) => {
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

  router.get('/servers/:id/files/content', (req, res) => {
    const server = requireServer(req, res);
    if (!server) return;
    try {
      const rel = String(req.query.path || '');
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
      const content = fs.readFileSync(fullPath, 'utf8');
      res.json({path: rel, content, size: stat.size});
    } catch (err) {
      res.status(400).json({error: (err as Error).message});
    }
  });

  router.put('/servers/:id/files/content', (req, res) => {
    const server = requireServer(req, res);
    if (!server) return;
    try {
      const rel = String(req.body?.path || '');
      const content = typeof req.body?.content === 'string' ? req.body.content : '';
      const fullPath = resolveSafePath(server.dataDir, rel);
      fs.mkdirSync(path.dirname(fullPath), {recursive: true});
      fs.writeFileSync(fullPath, content, 'utf8');
      if (path.basename(fullPath) === 'server.properties') {
        const props = parseProperties(content);
        if (props.motd) updateServer(server.id, {motd: props.motd});
      }
      res.json({ok: true});
    } catch (err) {
      res.status(400).json({error: (err as Error).message});
    }
  });

  router.get('/servers/:id/files/download', (req, res) => {
    const server = requireServer(req, res);
    if (!server) return;
    try {
      const rel = String(req.query.path || '');
      const fullPath = resolveSafePath(server.dataDir, rel);
      if (!fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
        res.status(404).json({error: 'File not found'});
        return;
      }
      res.download(fullPath, path.basename(fullPath));
    } catch (err) {
      res.status(400).json({error: (err as Error).message});
    }
  });

  router.post('/servers/:id/files/upload', upload.array('files', 20), (req, res) => {
    const server = requireServer(req, res);
    if (!server) return;
    const files = (req.files as Express.Multer.File[]) || [];
    try {
      const targetRel = typeof req.body?.path === 'string' ? req.body.path : '';
      const targetDir = resolveSafePath(server.dataDir, targetRel);
      fs.mkdirSync(targetDir, {recursive: true});
      const saved: string[] = [];
      for (const file of files) {
        const safeName = sanitizeFilename(file.originalname);
        const dest = resolveSafePath(targetDir, safeName);
        fs.copyFileSync(file.path, dest);
        fs.unlink(file.path, () => {});
        saved.push(safeName);
      }
      res.json({ok: true, files: saved});
    } catch (err) {
      for (const file of files) fs.unlink(file.path, () => {});
      res.status(400).json({error: (err as Error).message});
    }
  });

  router.post('/servers/:id/files/mkdir', (req, res) => {
    const server = requireServer(req, res);
    if (!server) return;
    try {
      const parentRel = typeof req.body?.path === 'string' ? req.body.path : '';
      const folderName = sanitizeFilename(String(req.body?.name || ''));
      const parentDir = resolveSafePath(server.dataDir, parentRel);
      const target = resolveSafePath(parentDir, folderName);
      fs.mkdirSync(target, {recursive: true});
      res.json({ok: true});
    } catch (err) {
      res.status(400).json({error: (err as Error).message});
    }
  });

  router.post('/servers/:id/files/rename', (req, res) => {
    const server = requireServer(req, res);
    if (!server) return;
    try {
      const rel = String(req.body?.path || '');
      const newName = sanitizeFilename(String(req.body?.newName || ''));
      const source = resolveSafePath(server.dataDir, rel);
      if (!fs.existsSync(source) || source === path.resolve(server.dataDir)) {
        res.status(400).json({error: 'Invalid source path'});
        return;
      }
      const dest = resolveSafePath(path.dirname(source), newName);
      fs.renameSync(source, dest);
      res.json({ok: true});
    } catch (err) {
      res.status(400).json({error: (err as Error).message});
    }
  });

  router.post('/servers/:id/files/extract', (req, res) => {
    const server = requireServer(req, res);
    if (!server) return;
    try {
      const rel = String(req.body?.path || '');
      const zipPath = resolveSafePath(server.dataDir, rel);
      if (!fs.existsSync(zipPath) || path.extname(zipPath).toLowerCase() !== '.zip') {
        res.status(400).json({error: 'Target file is not a valid .zip archive'});
        return;
      }
      const destDir = path.dirname(zipPath);
      const count = extractZipSafely(zipPath, destDir);
      res.json({ok: true, extractedFiles: count});
    } catch (err) {
      res.status(400).json({error: (err as Error).message});
    }
  });

  router.delete('/servers/:id/files', (req, res) => {
    const server = requireServer(req, res);
    if (!server) return;
    try {
      const rel = String(req.query.path || req.body?.path || '');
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
  router.get('/servers/:id/sftp', (req, res) => {
    const server = requireServer(req, res);
    if (!server) return;
    res.json({
      host: config.publicHost,
      port: config.sftpPort,
      username: server.sftpUser,
      password: server.sftpPassword,
      command: `sftp -P ${config.sftpPort} ${server.sftpUser}@${config.publicHost}`,
    });
  });

  router.post('/servers/:id/sftp', async (req, res) => {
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
  router.get('/servers/:id/backups', (req, res) => {
    const server = requireServer(req, res);
    if (!server) return;
    const rows = listBackups(server.id);
    res.json({backups: rows});
  });

  router.post('/servers/:id/backups', async (req, res) => {
    const server = requireServer(req, res);
    if (!server) return;
    try {
      await runtime.ensureServerFiles(server);
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const safeName = server.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24) || server.id;
      const filename = `${safeName}-${stamp}.zip`;
      const {sizeBytes} = await createZipBackup(server.dataDir, server.id, filename);
      const backup = insertBackup({
        id: crypto.randomUUID(),
        serverId: server.id,
        filename,
        sizeBytes,
        createdAt: new Date().toISOString(),
      });
      res.status(201).json({backup});
    } catch (err) {
      res.status(500).json({error: `Backup failed: ${(err as Error).message}`});
    }
  });

  router.get('/servers/:id/backups/:backupId/download', (req, res) => {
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
    res.download(fullPath, backup.filename);
  });

  router.delete('/servers/:id/backups/:backupId', (req, res) => {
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
