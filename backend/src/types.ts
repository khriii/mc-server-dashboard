export type ServerType = 'PAPER' | 'VANILLA' | 'FABRIC' | 'FORGE' | 'NEOFORGE';
export type ServerStatus = 'online' | 'starting' | 'stopping' | 'offline' | 'error';
export type UserRole = 'admin' | 'user';

export const PERMISSION_KEYS = [
  'servers.create',
  'servers.delete',
  'servers.power',
  'servers.edit',
  'servers.resources',
  'console.view',
  'console.command',
  'players.view',
  'players.manage',
  'files.view',
  'files.write',
  'files.delete',
  'sftp.view',
  'sftp.manage',
  'config.view',
  'config.edit',
  'backups.view',
  'backups.create',
  'backups.restore',
  'backups.delete',
] as const;

export type PermissionKey = (typeof PERMISSION_KEYS)[number];
export type UserPermissions = Record<PermissionKey, boolean>;

export const ADMIN_PERMISSIONS: UserPermissions = {
  'servers.create': true,
  'servers.delete': true,
  'servers.power': true,
  'servers.edit': true,
  'servers.resources': true,
  'console.view': true,
  'console.command': true,
  'players.view': true,
  'players.manage': true,
  'files.view': true,
  'files.write': true,
  'files.delete': true,
  'sftp.view': true,
  'sftp.manage': true,
  'config.view': true,
  'config.edit': true,
  'backups.view': true,
  'backups.create': true,
  'backups.restore': true,
  'backups.delete': true,
};

export const DEFAULT_USER_PERMISSIONS: UserPermissions = {
  'servers.create': false,
  'servers.delete': false,
  'servers.power': true,
  'servers.edit': false,
  'servers.resources': false,
  'console.view': true,
  'console.command': true,
  'players.view': true,
  'players.manage': false,
  'files.view': true,
  'files.write': false,
  'files.delete': false,
  'sftp.view': false,
  'sftp.manage': false,
  'config.view': true,
  'config.edit': false,
  'backups.view': true,
  'backups.create': false,
  'backups.restore': false,
  'backups.delete': false,
};

export function normalizePermissions(
  role: UserRole,
  input?: Partial<Record<string, unknown>> | null
): UserPermissions {
  if (role === 'admin') {
    return {...ADMIN_PERMISSIONS};
  }
  const result = {...DEFAULT_USER_PERMISSIONS};
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    for (const key of PERMISSION_KEYS) {
      if (typeof input[key] === 'boolean') {
        result[key] = input[key] as boolean;
      }
    }
  }
  return result;
}

export function normalizeAllowedServerIds(
  role: UserRole,
  input?: string[] | null
): string[] | null {
  if (role === 'admin') return null;
  if (input === null || input === undefined) return null;
  if (!Array.isArray(input)) return null;
  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const id of input) {
    if (typeof id !== 'string') continue;
    const trimmed = id.trim();
    if (!trimmed || !/^[a-zA-Z0-9_-]{1,64}$/.test(trimmed)) continue;
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      cleaned.push(trimmed);
    }
  }
  return cleaned;
}

export interface UserAccessSubject {
  role: UserRole;
  permissions: UserPermissions;
  allowedServerIds: string[] | null;
}

export function hasPermission(user: UserAccessSubject | undefined | null, perm: PermissionKey): boolean {
  if (!user) return false;
  if (user.role === 'admin') return true;
  return user.permissions[perm] === true;
}

export function canAccessServer(user: UserAccessSubject | undefined | null, serverId: string): boolean {
  if (!user) return false;
  if (user.role === 'admin') return true;
  if (user.allowedServerIds === null) return true;
  return user.allowedServerIds.includes(serverId);
}

export interface UserRecord {
  id: string;
  username: string;
  role: UserRole;
  permissions: UserPermissions;
  allowedServerIds: string[] | null;
  createdAt: string;
}

export interface ServerRecord {
  id: string;
  name: string;
  type: ServerType;
  version: string;
  loaderVersion: string | null;
  javaTag: string;
  javaLabel: string;
  motd: string;
  port: number;
  memoryMb: number;
  cpuCores: number;
  rconPassword: string;
  containerId: string | null;
  containerName: string;
  restartPolicy: 'unless-stopped' | 'no';
  modpackName: string | null;
  dataDir: string;
  sftpUser: string;
  sftpPassword: string;
  createdAt: string;
  updatedAt: string;
}

export interface ServerMetrics {
  status: ServerStatus;
  cpuPercent: number;
  memoryUsedMb: number;
  memoryLimitMb: number;
  memoryPercent: number;
  diskUsedMb: number;
  diskQuotaMb: number;
  diskPercent: number;
  playersOnline: number;
  playersMax: number;
  tps: number | null;
  uptimeSeconds: number;
}

export interface ServerSummary {
  id: string;
  name: string;
  type: ServerType;
  version: string;
  loaderVersion: string | null;
  javaTag: string;
  javaLabel: string;
  motd: string;
  port: number;
  memoryMb: number;
  cpuCores: number;
  containerId: string | null;
  containerName: string;
  restartPolicy: 'unless-stopped' | 'no';
  modpackName: string | null;
  dataDir: string;
  createdAt: string;
  updatedAt: string;
  metrics: ServerMetrics;
}

export interface HostResources {
  dockerConnected: boolean;
  dockerError: string | null;
  demoMode: boolean;
  dockerOs: string | null;
  isWsl: boolean;
  hostSpecsSource: 'docker-info' | 'os' | 'demo';
  cpuCoresTotal: number;
  memoryTotalMb: number;
  memoryAllocatedMb: number;
  memoryAvailableMb: number;
  hostCpuPercent: number;
  diskTotalMb: number;
  diskUsedMb: number;
  publicHost: string;
  sftpPort: number;
  portRangeStart: number;
  portRangeEnd: number;
  dataDir: string;
  serverCount: number;
  runningCount: number;
  totalPlayersOnline: number;
}

export interface BackupRecord {
  id: string;
  serverId: string;
  filename: string;
  sizeBytes: number;
  createdAt: string;
}

export interface BackupSettings {
  serverId: string;
  enabled: boolean;
  intervalHours: number;
  maxBackups: number;
  excludeLogs: boolean;
  saveBeforeBackup: boolean;
  lastBackupAt: string | null;
  updatedAt: string;
}

export interface FileEntry {
  name: string;
  path: string;
  isDirectory: boolean;
  size: number;
  modifiedAt: string;
  extension: string;
}

export interface VersionOption {
  id: string;
  label: string;
  latest?: boolean;
  recommended?: boolean;
  javaTag: string;
  javaLabel: string;
}

export interface LoaderVersionOption {
  id: string;
  label: string;
  latest?: boolean;
  recommended?: boolean;
  beta?: boolean;
}

export interface LogLine {
  id: string;
  timestamp: string;
  level: 'INFO' | 'WARN' | 'ERROR' | 'CHAT' | 'SYSTEM';
  message: string;
  raw: string;
}
