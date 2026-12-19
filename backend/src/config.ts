import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

function ensureWritableDir(preferred: string, fallback: string): string {
  try {
    fs.mkdirSync(preferred, {recursive: true});
    fs.accessSync(preferred, fs.constants.W_OK);
    return preferred;
  } catch {
    fs.mkdirSync(fallback, {recursive: true});
    return fallback;
  }
}

const isProduction = process.env.NODE_ENV === 'production';
const demoMode = process.env.DEMO_MODE === 'true';
const workspaceDataRoot = path.resolve(process.cwd(), 'data');

const rawDataDir = process.env.DATA_DIR || (isProduction ? '/srv/minecraft/servers' : path.join(workspaceDataRoot, 'servers'));
const rawDbPath = process.env.DB_PATH || path.join(workspaceDataRoot, 'mcserverdashboard.sqlite');
const rawBackupsDir = process.env.BACKUPS_DIR || path.join(workspaceDataRoot, 'backups');
const rawSftpUsersFile = process.env.SFTP_USERS_FILE || path.join(workspaceDataRoot, 'sftp', 'users.conf');

const dataDir = ensureWritableDir(rawDataDir, path.join(workspaceDataRoot, 'servers'));
const backupsDir = ensureWritableDir(rawBackupsDir, path.join(workspaceDataRoot, 'backups'));
ensureWritableDir(path.dirname(rawDbPath), workspaceDataRoot);
ensureWritableDir(path.dirname(rawSftpUsersFile), path.join(workspaceDataRoot, 'sftp'));

// Keep session secret in env or generate ephemeral in-memory secret
const jwtSecret = process.env.JWT_SECRET && process.env.JWT_SECRET.trim().length >= 16
  ? process.env.JWT_SECRET.trim()
  : crypto.randomBytes(32).toString('hex');

export const config = {
  port: Number.parseInt(process.env.PORT || '3000', 10) || 3000,
  isProduction,
  demoMode,
  jwtSecret,
  adminUser: (process.env.ADMIN_USER || '').trim(),
  adminPassword: process.env.ADMIN_PASSWORD || '',
  dataDir,
  hostDataDir: process.env.DATA_DIR || dataDir,
  dbPath: rawDbPath,
  backupsDir,
  sftpUsersFile: rawSftpUsersFile,
  sftpPort: Number.parseInt(process.env.SFTP_PORT || '2222', 10) || 2222,
  sftpContainerName: process.env.SFTP_CONTAINER_NAME || 'mc-sftp',
  portRangeStart: Number.parseInt(process.env.PORT_RANGE_START || '25565', 10) || 25565,
  portRangeEnd: Number.parseInt(process.env.PORT_RANGE_END || '25600', 10) || 25600,
  publicHost: (process.env.PUBLIC_HOST || 'localhost').trim(),
  dockerSocket: process.env.DOCKER_SOCKET || '/var/run/docker.sock',
  dockerNetwork: process.env.DOCKER_NETWORK || 'mcnet',
  cookieName: 'mcsm_session',
  maxUploadBytes: 512 * 1024 * 1024, // 512 MB for modpacks & uploads
  panelLabel: 'mcserverdashboard',
} as const;
