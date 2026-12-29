import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {config} from '../config.js';
import {
  deleteBackupRow,
  getBackupSettings,
  insertBackup,
  listBackups,
  listServers,
  upsertBackupSettings,
} from '../db.js';
import type {BackupRecord, ServerRecord} from '../types.js';
import {resolveSafePath} from '../utils/security.js';
import {createZipBackup, extractZipSafely} from './files.js';
import type {ContainerRuntime} from './runtime.js';

const activeBackupJobs = new Set<string>();

function moveDirectoryEntries(srcDir: string, destDir: string): string[] {
  fs.mkdirSync(destDir, {recursive: true});
  const entries = fs.readdirSync(srcDir);
  const moved: string[] = [];
  for (const name of entries) {
    const from = path.join(srcDir, name);
    const to = path.join(destDir, name);
    try {
      fs.renameSync(from, to);
      moved.push(name);
    } catch (err) {
      // Roll back entries already moved during this batch
      for (const prev of moved) {
        try {
          fs.renameSync(path.join(destDir, prev), path.join(srcDir, prev));
        } catch {
          // best effort
        }
      }
      throw err;
    }
  }
  return moved;
}

export function pruneOldBackups(serverId: string, maxBackups: number): number {
  if (!Number.isFinite(maxBackups) || maxBackups <= 0) return 0;
  const rows = listBackups(serverId); // newest first
  if (rows.length <= maxBackups) return 0;
  const toRemove = rows.slice(maxBackups);
  const serverBackupDir = path.join(config.backupsDir, serverId);
  let deleted = 0;

  for (const backup of toRemove) {
    try {
      const fullPath = resolveSafePath(serverBackupDir, backup.filename);
      if (fs.existsSync(fullPath)) {
        fs.rmSync(fullPath, {force: true});
      }
    } catch {
      // ignore missing or unsafe file
    }
    if (deleteBackupRow(backup.id)) {
      deleted++;
    }
  }
  return deleted;
}

export async function performServerBackup(
  server: ServerRecord,
  runtime: ContainerRuntime,
  options?: {excludeLogs?: boolean; saveBeforeBackup?: boolean; auto?: boolean}
): Promise<{backup: BackupRecord; pruned: number}> {
  if (activeBackupJobs.has(server.id)) {
    throw new Error('A backup is already running for this server.');
  }
  activeBackupJobs.add(server.id);
  try {
    const settings = getBackupSettings(server.id);
    const excludeLogs = options?.excludeLogs ?? settings.excludeLogs;
    const saveBeforeBackup = options?.saveBeforeBackup ?? settings.saveBeforeBackup;

    await runtime.ensureServerFiles(server);

    if (saveBeforeBackup) {
      const metrics = await runtime.getServerMetrics(server);
      if (metrics.status === 'online') {
        try {
          await runtime.executeCommand(server, 'save-all flush', true);
          await new Promise((r) => setTimeout(r, 800));
        } catch {
          // continue even if RCON save-all isn't ready
        }
      }
    }

    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const safeName =
      server.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 24) || server.id;
    const prefix = options?.auto ? 'auto-' : '';
    const filename = `${prefix}${safeName}-${stamp}.zip`;
    const {sizeBytes} = await createZipBackup(server.dataDir, server.id, filename, {excludeLogs});
    const now = new Date().toISOString();

    const backup = insertBackup({
      id: crypto.randomUUID(),
      serverId: server.id,
      filename,
      sizeBytes,
      createdAt: now,
    });

    upsertBackupSettings(server.id, {lastBackupAt: now});
    const pruned = pruneOldBackups(server.id, settings.maxBackups);
    return {backup, pruned};
  } finally {
    activeBackupJobs.delete(server.id);
  }
}

export async function restoreServerBackup(
  server: ServerRecord,
  backup: BackupRecord,
  runtime: ContainerRuntime
): Promise<{restarted: boolean}> {
  if (activeBackupJobs.has(server.id)) {
    throw new Error('Cannot restore while a backup job is in progress.');
  }
  const serverBackupDir = path.join(config.backupsDir, server.id);
  const fullPath = resolveSafePath(serverBackupDir, backup.filename);
  if (!fs.existsSync(fullPath)) {
    throw new Error('Backup file is missing on disk.');
  }

  activeBackupJobs.add(server.id);
  const dataDir = path.resolve(server.dataDir);
  const parentDir = path.dirname(dataDir);
  const jobTag = crypto.randomUUID().slice(0, 8);
  const stagingDir = path.join(parentDir, `.${server.id}.restore-tmp-${jobTag}`);
  const rollbackDir = path.join(parentDir, `.${server.id}.rollback-${jobTag}`);

  let stoppedServer = false;
  let wasRunning = false;

  try {
    // 1. Extract and validate the archive into a sibling staging folder BEFORE stopping or wiping live data
    fs.mkdirSync(dataDir, {recursive: true});
    fs.mkdirSync(stagingDir, {recursive: true});
    await extractZipSafely(fullPath, stagingDir);

    // 2. Stop the live server only after the backup archive has been verified and extracted cleanly
    const metrics = await runtime.getServerMetrics(server);
    wasRunning = metrics.status === 'online' || metrics.status === 'starting';

    if (wasRunning) {
      await runtime.stopServer(server);
      stoppedServer = true;
    }

    // 3. Swap contents inside dataDir (preserves the bind-mount directory inode for Docker) with full rollback
    const movedOld = moveDirectoryEntries(dataDir, rollbackDir);
    let movedNew: string[] = [];
    try {
      movedNew = moveDirectoryEntries(stagingDir, dataDir);
      await runtime.ensureServerFiles(server);
    } catch (swapErr) {
      // Remove any newly placed entries and restore the original server contents
      for (const name of movedNew) {
        try {
          fs.rmSync(path.join(dataDir, name), {recursive: true, force: true});
        } catch {
          // best effort
        }
      }
      for (const name of movedOld) {
        try {
          fs.renameSync(path.join(rollbackDir, name), path.join(dataDir, name));
        } catch {
          // best effort
        }
      }
      throw swapErr;
    }

    // 4. Restart server if it was running before the restore
    if (wasRunning) {
      await runtime.startServer(server);
      stoppedServer = false;
    }

    return {restarted: wasRunning};
  } catch (err) {
    if (stoppedServer && wasRunning) {
      try {
        await runtime.startServer(server);
      } catch {
        // best effort recovery
      }
    }
    throw err;
  } finally {
    try {
      fs.rmSync(stagingDir, {recursive: true, force: true});
    } catch {
      // best effort cleanup
    }
    try {
      fs.rmSync(rollbackDir, {recursive: true, force: true});
    } catch {
      // best effort cleanup
    }
    activeBackupJobs.delete(server.id);
  }
}

export function startBackupScheduler(runtime: ContainerRuntime): NodeJS.Timeout {
  const timer = setInterval(async () => {
    try {
      const servers = listServers();
      const now = Date.now();
      for (const server of servers) {
        const settings = getBackupSettings(server.id);
        if (!settings.enabled || settings.intervalHours <= 0) continue;
        if (activeBackupJobs.has(server.id)) continue;

        const intervalMs = settings.intervalHours * 60 * 60 * 1000;
        const lastAt = settings.lastBackupAt ? Date.parse(settings.lastBackupAt) : 0;
        if (now - lastAt < intervalMs) continue;

        try {
          const {backup, pruned} = await performServerBackup(server, runtime, {auto: true});
          console.log(
            `[BackupScheduler] Auto-backup created for ${server.name}: ${backup.filename}` +
              (pruned > 0 ? ` (pruned ${pruned} old)` : '')
          );
        } catch (err) {
          console.warn(`[BackupScheduler] Auto-backup failed for ${server.name}:`, (err as Error).message);
        }
      }
    } catch {
      // keep scheduler running
    }
  }, 60_000);
  timer.unref();
  return timer;
}
