import crypto from 'crypto';
import Database from 'better-sqlite3';
import {config} from './config.js';
import type {BackupRecord, ServerRecord, ServerType, UserRecord, UserRole} from './types.js';
import {decryptValue, encryptValue, hashPassword} from './utils/security.js';

const db = new Database(config.dbPath);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'admin',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS servers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    type TEXT NOT NULL,
    version TEXT NOT NULL,
    java_tag TEXT NOT NULL,
    java_label TEXT NOT NULL,
    motd TEXT NOT NULL,
    port INTEGER NOT NULL UNIQUE,
    memory_mb INTEGER NOT NULL,
    cpu_cores REAL NOT NULL,
    rcon_password TEXT NOT NULL,
    container_id TEXT,
    container_name TEXT NOT NULL UNIQUE,
    restart_policy TEXT NOT NULL DEFAULT 'unless-stopped',
    modpack_name TEXT,
    data_dir TEXT NOT NULL,
    sftp_user TEXT NOT NULL UNIQUE,
    sftp_password TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS backups (
    id TEXT PRIMARY KEY,
    server_id TEXT NOT NULL,
    filename TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (server_id) REFERENCES servers(id) ON DELETE CASCADE
  );
`);

export interface DbUserRow {
  id: string;
  username: string;
  password_hash: string;
  role: UserRole;
  created_at: string;
}

interface DbServerRow {
  id: string;
  name: string;
  type: ServerType;
  version: string;
  java_tag: string;
  java_label: string;
  motd: string;
  port: number;
  memory_mb: number;
  cpu_cores: number;
  rcon_password: string;
  container_id: string | null;
  container_name: string;
  restart_policy: 'unless-stopped' | 'no';
  modpack_name: string | null;
  data_dir: string;
  sftp_user: string;
  sftp_password: string;
  created_at: string;
  updated_at: string;
}

interface DbBackupRow {
  id: string;
  server_id: string;
  filename: string;
  size_bytes: number;
  created_at: string;
}

function mapUser(row: DbUserRow): UserRecord {
  return {
    id: row.id,
    username: row.username,
    role: row.role,
    createdAt: row.created_at,
  };
}

function mapServer(row: DbServerRow): ServerRecord {
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    version: row.version,
    javaTag: row.java_tag,
    javaLabel: row.java_label,
    motd: row.motd,
    port: row.port,
    memoryMb: row.memory_mb,
    cpuCores: row.cpu_cores,
    rconPassword: decryptValue(row.rcon_password),
    containerId: row.container_id,
    containerName: row.container_name,
    restartPolicy: row.restart_policy,
    modpackName: row.modpack_name,
    dataDir: row.data_dir,
    sftpUser: row.sftp_user,
    sftpPassword: decryptValue(row.sftp_password),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapBackup(row: DbBackupRow): BackupRecord {
  return {
    id: row.id,
    serverId: row.server_id,
    filename: row.filename,
    sizeBytes: row.size_bytes,
    createdAt: row.created_at,
  };
}

export function seedAdminFromEnv(): void {
  if (!config.adminUser || !config.adminPassword) {
    return;
  }
  const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(config.adminUser) as {id: string} | undefined;
  const now = new Date().toISOString();
  if (!existing) {
    db.prepare(
      'INSERT INTO users (id, username, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)'
    ).run(crypto.randomUUID(), config.adminUser, hashPassword(config.adminPassword), 'admin', now);
  }
}

export function getUserCount(): number {
  const row = db.prepare('SELECT COUNT(*) as count FROM users').get() as {count: number};
  return row.count;
}

export function needsInitialSetup(): boolean {
  return getUserCount() === 0 && (!config.adminUser || !config.adminPassword);
}

export function findUserByUsername(username: string): DbUserRow | undefined {
  return db.prepare('SELECT * FROM users WHERE username = ?').get(username) as DbUserRow | undefined;
}

export function findUserById(id: string): DbUserRow | undefined {
  return db.prepare('SELECT * FROM users WHERE id = ?').get(id) as DbUserRow | undefined;
}

export function listUsers(): UserRecord[] {
  const rows = db.prepare('SELECT id, username, role, created_at FROM users ORDER BY created_at ASC').all() as DbUserRow[];
  return rows.map(mapUser);
}

export function createUser(username: string, password: string, role: UserRole = 'user'): UserRecord {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  db.prepare(
    'INSERT INTO users (id, username, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)'
  ).run(id, username, hashPassword(password), role, now);
  return {id, username, role, createdAt: now};
}

export function updateUserPassword(id: string, newPassword: string): boolean {
  const res = db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(newPassword), id);
  return res.changes > 0;
}

export function deleteUser(id: string): boolean {
  const res = db.prepare('DELETE FROM users WHERE id = ?').run(id);
  return res.changes > 0;
}

export function listServers(): ServerRecord[] {
  const rows = db.prepare('SELECT * FROM servers ORDER BY created_at ASC').all() as DbServerRow[];
  return rows.map(mapServer);
}

export function getServerById(id: string): ServerRecord | undefined {
  const row = db.prepare('SELECT * FROM servers WHERE id = ?').get(id) as DbServerRow | undefined;
  return row ? mapServer(row) : undefined;
}

export function getServerByPort(port: number): ServerRecord | undefined {
  const row = db.prepare('SELECT * FROM servers WHERE port = ?').get(port) as DbServerRow | undefined;
  return row ? mapServer(row) : undefined;
}

export function insertServer(server: ServerRecord): ServerRecord {
  db.prepare(`
    INSERT INTO servers (
      id, name, type, version, java_tag, java_label, motd, port, memory_mb, cpu_cores,
      rcon_password, container_id, container_name, restart_policy, modpack_name,
      data_dir, sftp_user, sftp_password, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    server.id,
    server.name,
    server.type,
    server.version,
    server.javaTag,
    server.javaLabel,
    server.motd,
    server.port,
    server.memoryMb,
    server.cpuCores,
    encryptValue(server.rconPassword),
    server.containerId,
    server.containerName,
    server.restartPolicy,
    server.modpackName,
    server.dataDir,
    server.sftpUser,
    encryptValue(server.sftpPassword),
    server.createdAt,
    server.updatedAt
  );
  return server;
}

export function updateServer(id: string, patch: Partial<Omit<ServerRecord, 'id' | 'createdAt'>>): ServerRecord | undefined {
  const current = getServerById(id);
  if (!current) return undefined;
  const next: ServerRecord = {
    ...current,
    ...patch,
    updatedAt: new Date().toISOString(),
  };
  db.prepare(`
    UPDATE servers SET
      name = ?, type = ?, version = ?, java_tag = ?, java_label = ?, motd = ?,
      port = ?, memory_mb = ?, cpu_cores = ?, rcon_password = ?, container_id = ?,
      container_name = ?, restart_policy = ?, modpack_name = ?, data_dir = ?,
      sftp_user = ?, sftp_password = ?, updated_at = ?
    WHERE id = ?
  `).run(
    next.name,
    next.type,
    next.version,
    next.javaTag,
    next.javaLabel,
    next.motd,
    next.port,
    next.memoryMb,
    next.cpuCores,
    encryptValue(next.rconPassword),
    next.containerId,
    next.containerName,
    next.restartPolicy,
    next.modpackName,
    next.dataDir,
    next.sftpUser,
    encryptValue(next.sftpPassword),
    next.updatedAt,
    id
  );
  return next;
}

export function deleteServerRow(id: string): boolean {
  const res = db.prepare('DELETE FROM servers WHERE id = ?').run(id);
  return res.changes > 0;
}

export function getAllocatedMemoryMb(excludeServerId?: string): number {
  const row = excludeServerId
    ? (db.prepare('SELECT COALESCE(SUM(memory_mb), 0) as total FROM servers WHERE id != ?').get(excludeServerId) as {total: number})
    : (db.prepare('SELECT COALESCE(SUM(memory_mb), 0) as total FROM servers').get() as {total: number});
  return row.total;
}

export function listBackups(serverId: string): BackupRecord[] {
  const rows = db
    .prepare('SELECT * FROM backups WHERE server_id = ? ORDER BY created_at DESC')
    .all(serverId) as DbBackupRow[];
  return rows.map(mapBackup);
}

export function getBackupById(id: string): BackupRecord | undefined {
  const row = db.prepare('SELECT * FROM backups WHERE id = ?').get(id) as DbBackupRow | undefined;
  return row ? mapBackup(row) : undefined;
}

export function insertBackup(backup: BackupRecord): BackupRecord {
  db.prepare('INSERT INTO backups (id, server_id, filename, size_bytes, created_at) VALUES (?, ?, ?, ?, ?)').run(
    backup.id,
    backup.serverId,
    backup.filename,
    backup.sizeBytes,
    backup.createdAt
  );
  return backup;
}

export function deleteBackupRow(id: string): boolean {
  const res = db.prepare('DELETE FROM backups WHERE id = ?').run(id);
  return res.changes > 0;
}

export {db};
