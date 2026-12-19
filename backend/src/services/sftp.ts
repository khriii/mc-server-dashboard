import fs from 'fs';
import path from 'path';
import {config} from '../config.js';
import {listServers, updateServer} from '../db.js';
import {generateSecret} from '../utils/security.js';
import type {ContainerRuntime} from './runtime.js';

/**
 * Syncs SFTP users into the shared users.conf file read by atmoz/sftp.
 * Format: username:password:uid:gid:subdir
 */
export async function syncSftpUsersFile(runtime: ContainerRuntime): Promise<void> {
  const servers = listServers();
  fs.mkdirSync(path.dirname(config.sftpUsersFile), {recursive: true});
  const lines = servers.map((srv) => {
    const safeUser = srv.sftpUser.replace(/[^a-zA-Z0-9_-]/g, '');
    const safePass = srv.sftpPassword.replace(/[:\r\n]/g, '');
    return `${safeUser}:${safePass}:1000:100:${srv.id}`;
  });
  fs.writeFileSync(config.sftpUsersFile, `${lines.join('\n')}${lines.length > 0 ? '\n' : ''}`, {
    encoding: 'utf8',
    mode: 0o600,
  });
  if (!runtime.isDemo) {
    await runtime.restartSftpContainer();
  }
}

export async function regenerateSftpPassword(serverId: string, runtime: ContainerRuntime): Promise<{
  host: string;
  port: number;
  username: string;
  password: string;
  command: string;
}> {
  const nextPassword = generateSecret(18);
  const updated = updateServer(serverId, {sftpPassword: nextPassword});
  if (!updated) {
    throw new Error('Server not found');
  }
  await syncSftpUsersFile(runtime);
  return {
    host: config.publicHost,
    port: config.sftpPort,
    username: updated.sftpUser,
    password: updated.sftpPassword,
    command: `sftp -P ${config.sftpPort} ${updated.sftpUser}@${config.publicHost}`,
  };
}
