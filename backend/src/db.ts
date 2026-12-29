import crypto from 'crypto';
import Database from 'better-sqlite3';
import {config} from './config.js';
import {
  normalizeAllowedServerIds,
  normalizePermissions,
  type BackupRecord,
  type BackupSettings,
  type ServerRecord,
  type ServerType,
  type UserPermissions,
  type UserRecord,
  type UserRole,
} from './types.js';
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
    token_version INTEGER NOT NULL DEFAULT 0,
    permissions_json TEXT,
    allowed_server_ids_json TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS servers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    type TEXT NOT NULL,
    version TEXT NOT NULL,
    loader_version TEXT,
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

  CREATE TABLE IF NOT EXISTS backup_settings (
    server_id TEXT PRIMARY KEY,
    enabled INTEGER NOT NULL DEFAULT 0,
    interval_hours INTEGER NOT NULL DEFAULT 24,
    max_backups INTEGER NOT NULL DEFAULT 5,
    exclude_logs INTEGER NOT NULL DEFAULT 1,
    save_before_backup INTEGER NOT NULL DEFAULT 1,
    last_backup_at TEXT,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (server_id) REFERENCES servers(id) ON DELETE CASCADE
  );
`);

// Safe schema migrations for existing databases
const userColumns = db.prepare('PRAGMA table_info(users)').all() as Array<{name: string}>;
if (!userColumns.some((c) => c.name === 'token_version')) {
  db.exec('ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 0');
}
if (!userColumns.some((c) => c.name === 'permissions_json')) {
  db.exec('ALTER TABLE users ADD COLUMN permissions_json TEXT');
}
if (!userColumns.some((c) => c.name === 'allowed_server_ids_json')) {
  db.exec('ALTER TABLE users ADD COLUMN allowed_server_ids_json TEXT');
}

const serverColumns = db.prepare('PRAGMA table_info(servers)').all() as Array<{name: string}>;
if (!serverColumns.some((c) => c.name === 'loader_version')) {
  db.exec('ALTER TABLE servers ADD COLUMN loader_version TEXT');
}

export interface DbUserRow {
  id: string;
  username: string;
  password_hash: string;
  role: UserRole;
  token_version: number;
  permissions_json: string | null;
  allowed_server_ids_json: string | null;
  created_at: string;
}

interface DbServerRow {
  id: string;
  name: string;
  type: ServerType;
  version: string;
  loader_version: string | null;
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

interface DbBackupSettingsRow {
  server_id: string;
  enabled: number;
  interval_hours: number;
  max_backups: number;
  exclude_logs: number;
  save_before_backup: number;
  last_backup_at: string | null;
  updated_at: string;
}

export function parseUserPermissions(role: UserRole, raw: string | null | undefined): UserPermissions {
  if (role === 'admin') return normalizePermissions('admin');
  if (!raw) return normalizePermissions(role);
  try {
    return normalizePermissions(role, JSON.parse(raw) as Record<string, unknown>);
  } catch {
    return normalizePermissions(role);
  }
}

export function parseAllowedServerIds(role: UserRole, raw: string | null | undefined): string[] | null {
  if (role === 'admin') return null;
  if (raw === null || raw === undefined) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? normalizeAllowedServerIds(role, parsed as string[]) : null;
  } catch {
    return null;
  }
}

export function mapUser(row: DbUserRow): UserRecord {
  return {
    id: row.id,
    username: row.username,
    role: row.role,
    permissions: parseUserPermissions(row.role, row.permissions_json),
    allowedServerIds: parseAllowedServerIds(row.role, row.allowed_server_ids_json),
    createdAt: row.created_at,
  };
}

function mapServer(row: DbServerRow): ServerRecord {
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    version: row.version,
    loaderVersion: row.loader_version ?? null,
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

function mapBackupSettings(row: DbBackupSettingsRow): BackupSettings {
  return {
    serverId: row.server_id,
    enabled: Boolean(row.enabled),
    intervalHours: row.interval_hours,
    maxBackups: row.max_backups,
    excludeLogs: Boolean(row.exclude_logs),
    saveBeforeBackup: Boolean(row.save_before_backup),
    lastBackupAt: row.last_backup_at,
    updatedAt: row.updated_at,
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

export function countAdmins(): number {
  const row = db.prepare("SELECT COUNT(*) as count FROM users WHERE role = 'admin'").get() as {count: number};
  return row.count;
}

export function listUsers(): UserRecord[] {
  const rows = db
    .prepare('SELECT id, username, role, permissions_json, allowed_server_ids_json, created_at FROM users ORDER BY created_at ASC')
    .all() as DbUserRow[];
  return rows.map(mapUser);
}

export function createUser(
  username: string,
  password: string,
  role: UserRole = 'user',
  permissions?: Partial<Record<string, unknown>> | null,
  allowedServerIds?: string[] | null
): UserRecord {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const normalizedPerms = normalizePermissions(role, permissions);
  const normalizedServers = normalizeAllowedServerIds(role, allowedServerIds);
  const permsJson = role === 'admin' ? null : JSON.stringify(normalizedPerms);
  const serversJson = role === 'admin' || normalizedServers === null ? null : JSON.stringify(normalizedServers);
  db.prepare(
    'INSERT INTO users (id, username, password_hash, role, token_version, permissions_json, allowed_server_ids_json, created_at) VALUES (?, ?, ?, ?, 0, ?, ?, ?)'
  ).run(id, username, hashPassword(password), role, permsJson, serversJson, now);
  return {
    id,
    username,
    role,
    permissions: normalizedPerms,
    allowedServerIds: normalizedServers,
    createdAt: now,
  };
}

export function updateUserAccess(
  id: string,
  patch: {
    role?: UserRole;
    permissions?: Partial<Record<string, unknown>> | null;
    allowedServerIds?: string[] | null;
  }
): UserRecord | null {
  const current = findUserById(id);
  if (!current) return null;
  const nextRole: UserRole = patch.role ?? current.role;
  const currentPerms = parseUserPermissions(current.role, current.permissions_json);
  const currentServers = parseAllowedServerIds(current.role, current.allowed_server_ids_json);

  const nextPerms =
    nextRole === 'admin'
      ? normalizePermissions('admin')
      : patch.permissions !== undefined
        ? normalizePermissions(nextRole, {...currentPerms, ...patch.permissions})
        : normalizePermissions(nextRole, currentPerms);

  const nextServers =
    nextRole === 'admin'
      ? null
      : patch.allowedServerIds !== undefined
        ? normalizeAllowedServerIds(nextRole, patch.allowedServerIds)
        : normalizeAllowedServerIds(nextRole, currentServers);

  const permsJson = nextRole === 'admin' ? null : JSON.stringify(nextPerms);
  const serversJson = nextRole === 'admin' || nextServers === null ? null : JSON.stringify(nextServers);

  db.prepare(
    'UPDATE users SET role = ?, permissions_json = ?, allowed_server_ids_json = ? WHERE id = ?'
  ).run(nextRole, permsJson, serversJson, id);

  const updated = findUserById(id);
  return updated ? mapUser(updated) : null;
}

export const claimInitialAdmin = db.transaction((username: string, password: string): UserRecord | null => {
  if (!needsInitialSetup()) {
    return null;
  }
  return createUser(username, password, 'admin');
});

export function updateUserPassword(id: string, newPassword: string): number | null {
  const res = db
    .prepare('UPDATE users SET password_hash = ?, token_version = token_version + 1 WHERE id = ?')
    .run(hashPassword(newPassword), id);
  if (res.changes === 0) return null;
  const updated = findUserById(id);
  return updated ? updated.token_version : null;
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
      id, name, type, version, loader_version, java_tag, java_label, motd, port, memory_mb, cpu_cores,
      rcon_password, container_id, container_name, restart_policy, modpack_name,
      data_dir, sftp_user, sftp_password, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    server.id,
    server.name,
    server.type,
    server.version,
    server.loaderVersion,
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
      name = ?, type = ?, version = ?, loader_version = ?, java_tag = ?, java_label = ?, motd = ?,
      port = ?, memory_mb = ?, cpu_cores = ?, rcon_password = ?, container_id = ?,
      container_name = ?, restart_policy = ?, modpack_name = ?, data_dir = ?,
      sftp_user = ?, sftp_password = ?, updated_at = ?
    WHERE id = ?
  `).run(
    next.name,
    next.type,
    next.version,
    next.loaderVersion,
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

export function pruneDeletedServerFromUsers(serverId: string): string[] {
  const rows = db
    .prepare("SELECT id, allowed_server_ids_json FROM users WHERE role != 'admin' AND allowed_server_ids_json IS NOT NULL")
    .all() as Array<{id: string; allowed_server_ids_json: string}>;
  const affected: string[] = [];
  const updateStmt = db.prepare('UPDATE users SET allowed_server_ids_json = ? WHERE id = ?');
  for (const row of rows) {
    try {
      const parsed = JSON.parse(row.allowed_server_ids_json) as unknown;
      if (!Array.isArray(parsed)) continue;
      const filtered = parsed.filter((id): id is string => typeof id === 'string' && id !== serverId);
      if (filtered.length !== parsed.length) {
        updateStmt.run(JSON.stringify(filtered), row.id);
        affected.push(row.id);
      }
    } catch {
      // ignore malformed JSON
    }
  }
  return affected;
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

export function getBackupSettings(serverId: string): BackupSettings {
  const row = db
    .prepare('SELECT * FROM backup_settings WHERE server_id = ?')
    .get(serverId) as DbBackupSettingsRow | undefined;
  if (row) return mapBackupSettings(row);
  return {
    serverId,
    enabled: false,
    intervalHours: 24,
    maxBackups: 5,
    excludeLogs: true,
    saveBeforeBackup: true,
    lastBackupAt: null,
    updatedAt: new Date().toISOString(),
  };
}

export function upsertBackupSettings(
  serverId: string,
  patch: Partial<Pick<BackupSettings, 'enabled' | 'intervalHours' | 'maxBackups' | 'excludeLogs' | 'saveBeforeBackup' | 'lastBackupAt'>>
): BackupSettings {
  const current = getBackupSettings(serverId);
  const next: BackupSettings = {
    ...current,
    ...patch,
    serverId,
    updatedAt: new Date().toISOString(),
  };
  db.prepare(`
    INSERT INTO backup_settings (
      server_id, enabled, interval_hours, max_backups, exclude_logs, save_before_backup, last_backup_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(server_id) DO UPDATE SET
      enabled = excluded.enabled,
      interval_hours = excluded.interval_hours,
      max_backups = excluded.max_backups,
      exclude_logs = excluded.exclude_logs,
      save_before_backup = excluded.save_before_backup,
      last_backup_at = excluded.last_backup_at,
      updated_at = excluded.updated_at
  `).run(
    next.serverId,
    next.enabled ? 1 : 0,
    next.intervalHours,
    next.maxBackups,
    next.excludeLogs ? 1 : 0,
    next.saveBeforeBackup ? 1 : 0,
    next.lastBackupAt,
    next.updatedAt
  );
  return next;
}

export {db};
