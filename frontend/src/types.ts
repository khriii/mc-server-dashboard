export type ServerType = 'PAPER' | 'VANILLA' | 'FABRIC' | 'FORGE' | 'NEOFORGE';
export type ServerStatus = 'online' | 'starting' | 'stopping' | 'offline' | 'error';
export type UserRole = 'admin' | 'user';
export type NavPage = 'dashboard' | 'console' | 'players' | 'files' | 'config' | 'backups' | 'settings';

export type PermissionKey =
  | 'servers.create'
  | 'servers.delete'
  | 'servers.power'
  | 'servers.edit'
  | 'servers.resources'
  | 'console.view'
  | 'console.command'
  | 'players.view'
  | 'players.manage'
  | 'files.view'
  | 'files.write'
  | 'files.delete'
  | 'sftp.view'
  | 'sftp.manage'
  | 'config.view'
  | 'config.edit'
  | 'backups.view'
  | 'backups.create'
  | 'backups.restore'
  | 'backups.delete';

export type UserPermissions = Record<PermissionKey, boolean>;

export interface AuthUser {
  id: string;
  username: string;
  role: UserRole;
  permissions: UserPermissions;
  allowedServerIds: string[] | null;
}

export interface UserRecord extends AuthUser {
  createdAt: string;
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

export interface PortCheckResult {
  port: number;
  available: boolean;
  reason?: string;
  suggestedPort?: number;
}

export interface LogLine {
  id: string;
  timestamp: string;
  level: 'INFO' | 'WARN' | 'ERROR' | 'CHAT' | 'SYSTEM';
  message: string;
  raw: string;
}

export interface FileEntry {
  name: string;
  path: string;
  isDirectory: boolean;
  size: number;
  modifiedAt: string;
  extension: string;
}

export interface SftpCredentials {
  host: string;
  port: number;
  username: string;
  password: string;
  command: string;
  remotePath: string;
  containerRunning: boolean;
  usersSynced: boolean;
  demoMode: boolean;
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

export type PlayerTab = 'online' | 'all' | 'ops' | 'banned' | 'whitelist';

export type PlayerActionType =
  | 'op'
  | 'deop'
  | 'kick'
  | 'ban'
  | 'pardon'
  | 'whitelist-add'
  | 'whitelist-remove';

export interface PlayerEntry {
  name: string;
  uuid: string | null;
  online: boolean;
  isOp: boolean;
  opLevel: number | null;
  isBanned: boolean;
  banReason: string | null;
  bannedAt: string | null;
  banExpires: string | null;
  isWhitelisted: boolean;
  lastSeen: string | null;
}

export interface PlayersResponse {
  serverOnline: boolean;
  rconAvailable: boolean;
  whitelistEnabled: boolean;
  maxPlayers: number;
  counts: {
    online: number;
    all: number;
    ops: number;
    banned: number;
    whitelist: number;
  };
  tab: PlayerTab;
  search: string;
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  players: PlayerEntry[];
  updatedAt: string;
}
