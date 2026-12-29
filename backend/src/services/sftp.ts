import fs from 'fs';
import path from 'path';
import {config} from '../config.js';
import {listServers, updateServer} from '../db.js';
import type {ServerRecord} from '../types.js';
import {generateSecret} from '../utils/security.js';
import type {ContainerRuntime} from './runtime.js';

export interface SftpConnectionInfo {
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

function getMountsFilePath(): string {
  return path.join(path.dirname(config.sftpUsersFile), 'mounts.conf');
}

let sftpSyncChain: Promise<void> = Promise.resolve();

function writeFileAtomicSync(targetPath: string, content: string): void {
  const tmpPath = `${targetPath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmpPath, content, {encoding: 'utf8', mode: 0o600});
  fs.renameSync(tmpPath, targetPath);
}

/**
 * Syncs SFTP users into users.conf and mounts.conf read by mc-sftp (atmoz/sftp).
 * - users.conf format: username:password:1000:1000:data (chroot /home/<user> stays root-owned)
 * - mounts.conf format: username:<serverId> (bind-mounts /mnt/servers/<serverId> -> /home/<user>/data)
 */
export async function syncSftpUsersFile(runtime: ContainerRuntime, restart = true): Promise<void> {
  const run = async () => {
    const servers = listServers();
    const sftpDir = path.dirname(config.sftpUsersFile);
    fs.mkdirSync(sftpDir, {recursive: true});

    const userLines: string[] = [];
    const mountLines: string[] = [];

    for (const srv of servers) {
      const safeUser = srv.sftpUser.replace(/[^a-zA-Z0-9_-]/g, '');
      const safePass = srv.sftpPassword.replace(/[:\r\n]/g, '');
      const safeDir = srv.id.replace(/[^a-zA-Z0-9_-]/g, '');
      if (!safeUser || !safePass || !safeDir) continue;
      userLines.push(`${safeUser}:${safePass}:1000:1000:data`);
      mountLines.push(`${safeUser}:${safeDir}`);
    }

    writeFileAtomicSync(config.sftpUsersFile, `${userLines.join('\n')}${userLines.length > 0 ? '\n' : ''}`);
    writeFileAtomicSync(getMountsFilePath(), `${mountLines.join('\n')}${mountLines.length > 0 ? '\n' : ''}`);

    if (restart && !runtime.isDemo) {
      await runtime.restartSftpContainer();
    }
  };

  const pending = sftpSyncChain.then(run, run);
  sftpSyncChain = pending.catch(() => {});
  return pending;
}

export function isUserSyncedInSftp(username: string): boolean {
  try {
    if (!fs.existsSync(config.sftpUsersFile)) return false;
    const content = fs.readFileSync(config.sftpUsersFile, 'utf8');
    const safeUser = username.replace(/[^a-zA-Z0-9_-]/g, '');
    return content.split(/\r?\n/).some((line) => line.startsWith(`${safeUser}:`));
  } catch {
    return false;
  }
}

export async function getSftpConnectionInfo(server: ServerRecord, runtime: ContainerRuntime): Promise<SftpConnectionInfo> {
  const containerRunning = await runtime.isSftpContainerRunning();
  return {
    host: config.publicHost,
    port: config.sftpPort,
    username: server.sftpUser,
    password: server.sftpPassword,
    command: `sftp -P ${config.sftpPort} ${server.sftpUser}@${config.publicHost}`,
    remotePath: '/data',
    containerRunning,
    usersSynced: isUserSyncedInSftp(server.sftpUser),
    demoMode: runtime.isDemo,
  };
}

export async function regenerateSftpPassword(serverId: string, runtime: ContainerRuntime): Promise<SftpConnectionInfo> {
  const nextPassword = generateSecret(18);
  const updated = updateServer(serverId, {sftpPassword: nextPassword});
  if (!updated) {
    throw new Error('Server not found');
  }
  await syncSftpUsersFile(runtime, true);
  return getSftpConnectionInfo(updated, runtime);
}
