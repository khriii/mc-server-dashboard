import type {AuthUser, PermissionKey, UserPermissions} from '../types';

export const ALL_PERMISSION_KEYS: PermissionKey[] = [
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
];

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

export const ALL_DISABLED_PERMISSIONS: UserPermissions = {
  'servers.create': false,
  'servers.delete': false,
  'servers.power': false,
  'servers.edit': false,
  'servers.resources': false,
  'console.view': false,
  'console.command': false,
  'players.view': false,
  'players.manage': false,
  'files.view': false,
  'files.write': false,
  'files.delete': false,
  'sftp.view': false,
  'sftp.manage': false,
  'config.view': false,
  'config.edit': false,
  'backups.view': false,
  'backups.create': false,
  'backups.restore': false,
  'backups.delete': false,
};

export interface PermissionItemMeta {
  key: PermissionKey;
  label: string;
  description: string;
}

export interface PermissionGroupMeta {
  id: string;
  title: string;
  items: PermissionItemMeta[];
}

export const PERMISSION_GROUPS: PermissionGroupMeta[] = [
  {
    id: 'servers',
    title: 'Servers',
    items: [
      {
        key: 'servers.power',
        label: 'Power controls',
        description: 'Start, stop, restart, and force kill server containers',
      },
      {
        key: 'servers.edit',
        label: 'Edit server info',
        description: 'Change server display name, MOTD, and restart policy',
      },
      {
        key: 'servers.resources',
        label: 'Hardware & port',
        description: 'Modify RAM limit, CPU cores, host port, and recreate container',
      },
      {
        key: 'servers.create',
        label: 'Create / import servers',
        description: 'Create new Minecraft servers and import modpack zips',
      },
      {
        key: 'servers.delete',
        label: 'Delete servers',
        description: 'Remove server containers and optionally wipe world data',
      },
    ],
  },
  {
    id: 'console',
    title: 'Console',
    items: [
      {
        key: 'console.view',
        label: 'View live console',
        description: 'Stream real-time container logs and history',
      },
      {
        key: 'console.command',
        label: 'Send commands',
        description: 'Run console and quick commands via RCON',
      },
    ],
  },
  {
    id: 'players',
    title: 'Players',
    items: [
      {
        key: 'players.view',
        label: 'View players',
        description: 'See connected players, operators, bans, whitelist, and known players',
      },
      {
        key: 'players.manage',
        label: 'Moderate players',
        description: 'Grant or revoke OP, kick, ban, unban, and manage whitelist',
      },
    ],
  },
  {
    id: 'files',
    title: 'Files & SFTP',
    items: [
      {
        key: 'files.view',
        label: 'Browse & download files',
        description: 'List folders, view text files, and download files',
      },
      {
        key: 'files.write',
        label: 'Upload, edit & manage files',
        description: 'Upload files/folders, save edits, rename, mkdir, and extract zips',
      },
      {
        key: 'files.delete',
        label: 'Delete files',
        description: 'Permanently remove files and folders from disk',
      },
      {
        key: 'sftp.view',
        label: 'View SFTP credentials',
        description: 'See SFTP host, port, username, and password',
      },
      {
        key: 'sftp.manage',
        label: 'Regenerate SFTP password',
        description: 'Rotate the server SFTP password and update users.conf',
      },
    ],
  },
  {
    id: 'config',
    title: 'Configuration',
    items: [
      {
        key: 'config.view',
        label: 'View server.properties',
        description: 'Read form and raw server configuration',
      },
      {
        key: 'config.edit',
        label: 'Edit server.properties',
        description: 'Modify and save server configuration values',
      },
    ],
  },
  {
    id: 'backups',
    title: 'Backups',
    items: [
      {
        key: 'backups.view',
        label: 'View & download backups',
        description: 'List snapshots, see backup settings, and download zip archives',
      },
      {
        key: 'backups.create',
        label: 'Create & schedule backups',
        description: 'Create manual zip backups and change automatic backup settings',
      },
      {
        key: 'backups.restore',
        label: 'Restore backups',
        description: 'Overwrite current server files from an existing snapshot',
      },
      {
        key: 'backups.delete',
        label: 'Delete backups',
        description: 'Permanently delete backup archives from disk',
      },
    ],
  },
];

export function hasPermission(user: AuthUser | null | undefined, perm: PermissionKey): boolean {
  if (!user) return false;
  if (user.role === 'admin') return true;
  return user.permissions?.[perm] === true;
}

export function canAccessServer(user: AuthUser | null | undefined, serverId: string): boolean {
  if (!user) return false;
  if (user.role === 'admin') return true;
  if (user.allowedServerIds === null || user.allowedServerIds === undefined) return true;
  return user.allowedServerIds.includes(serverId);
}

export function countEnabledPermissions(perms: UserPermissions | undefined | null): number {
  if (!perms) return 0;
  let count = 0;
  for (const key of ALL_PERMISSION_KEYS) {
    if (perms[key]) count += 1;
  }
  return count;
}

export function formatAllowedServersSummary(
  allowedServerIds: string[] | null | undefined,
  totalServers: number
): string {
  if (allowedServerIds === null || allowedServerIds === undefined) {
    return 'All servers';
  }
  if (allowedServerIds.length === 0) {
    return 'No servers';
  }
  return `${allowedServerIds.length} / ${totalServers} server${totalServers === 1 ? '' : 's'}`;
}
