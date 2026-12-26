export type ServerType = 'PAPER' | 'VANILLA' | 'FABRIC' | 'FORGE' | 'NEOFORGE';
export type ServerStatus = 'online' | 'starting' | 'stopping' | 'offline' | 'error';
export type UserRole = 'admin' | 'user';
export type NavPage = 'dashboard' | 'console' | 'files' | 'config' | 'backups' | 'settings';

export type PermissionKey =
  | 'servers.create'
  | 'servers.delete'
  | 'servers.power'
  | 'servers.edit'
  | 'servers.resources'
  | 'console.view'
  | 'console.command'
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
