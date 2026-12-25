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
import {clearDirectoryContents, createZipBackup, extractZipSafely} from './files.js';
import type {ContainerRuntime} from './runtime.js';

const activeBackupJobs = new Set<string>();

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
  try {
    const metrics = await runtime.getServerMetrics(server);
    const wasRunning = metrics.status === 'online' || metrics.status === 'starting';

    if (wasRunning) {
      await runtime.stopServer(server);
    }

    clearDirectoryContents(server.dataDir);
    await extractZipSafely(fullPath, server.dataDir);
    await runtime.ensureServerFiles(server);

    if (wasRunning) {
      await runtime.startServer(server);
    }

    return {restarted: wasRunning};
  } finally {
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
