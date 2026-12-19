import {Archive, Download, Plus, RefreshCw, Trash2} from 'lucide-react';
import {useCallback, useEffect, useState} from 'react';
import {formatBytes} from '../i18n';
import {apiRequest, ApiError} from '../lib/api';
import type {BackupRecord, ServerSummary} from '../types';
import {ConfirmModal} from './ConfirmModal';
import {useToast} from './ToastProvider';

interface BackupsViewProps {
  server: ServerSummary | null;
}

export function BackupsView({server}: BackupsViewProps) {
  const {notify} = useToast();
  const [backups, setBackups] = useState<BackupRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<BackupRecord | null>(null);

  const loadBackups = useCallback(async () => {
    if (!server) return;
    setLoading(true);
    try {
      const res = await apiRequest<{backups: BackupRecord[]}>(`/api/servers/${server.id}/backups`);
      setBackups(res.backups);
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Failed to load backups', 'error');
    } finally {
      setLoading(false);
    }
  }, [server, notify]);

  useEffect(() => {
    void loadBackups();
  }, [loadBackups]);

  if (!server) {
    return (
      <div className="rounded-2xl border border-[#2c313c] bg-[#1e2129] p-12 text-center text-sm text-slate-400">
        Select or create a server to manage zip backups.
      </div>
    );
  }

  async function handleCreate() {
    if (!server) return;
    setCreating(true);
    try {
      const res = await apiRequest<{backup: BackupRecord}>(`/api/servers/${server.id}/backups`, {
        method: 'POST',
      });
      setBackups((prev) => [res.backup, ...prev]);
      notify(`Backup created (${formatBytes(res.backup.sizeBytes)})`, 'success');
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Backup creation failed', 'error');
    } finally {
      setCreating(false);
    }
  }

  async function handleDelete() {
    if (!server || !deleteTarget) return;
    try {
      await apiRequest(`/api/servers/${server.id}/backups/${deleteTarget.id}`, {
        method: 'DELETE',
      });
      setBackups((prev) => prev.filter((b) => b.id !== deleteTarget.id));
      notify('Backup deleted', 'success');
      setDeleteTarget(null);
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Could not delete backup', 'error');
    }
  }

  const totalSize = backups.reduce((acc, b) => acc + b.sizeBytes, 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-white">Backups: {server.name}</h1>
          <p className="mt-0.5 text-xs text-slate-400">
            {backups.length} snapshot{backups.length !== 1 ? 's' : ''} · {formatBytes(totalSize)} total
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadBackups()}
            aria-label="Refresh backups"
            className="rounded-lg border border-[#2c313c] bg-[#1e2129] p-2 text-slate-300 transition-colors hover:bg-[#232732] hover:text-white"
          >
            <RefreshCw size={15} className={loading ? 'animate-spin' : ''} />
          </button>
          <button
            type="button"
            disabled={creating}
            onClick={() => void handleCreate()}
            className="inline-flex items-center gap-2 rounded-lg bg-[#22c55e] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#16a34a] disabled:opacity-50"
          >
            <Plus size={15} />
            {creating ? 'Creating Archive...' : 'Create Backup (.zip)'}
          </button>
        </div>
      </div>

      <div className="overflow-hidden rounded-2xl border border-[#2c313c] bg-[#1e2129]">
        {loading && backups.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-400">Loading backups...</div>
        ) : backups.length === 0 ? (
          <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
            <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl border border-[#2c313c] bg-[#181b22] text-slate-400">
              <Archive size={22} />
            </div>
            <h2 className="text-base font-semibold text-white">No backups yet</h2>
            <p className="mt-1.5 max-w-sm text-xs text-slate-400">
              Create a compressed zip archive of this server&apos;s world, configs, and plugins/mods anytime.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-[#2c313c] text-[11px] uppercase tracking-wider text-slate-500">
                  <th className="px-6 py-3.5 font-medium">Archive</th>
                  <th className="px-4 py-3.5 text-right font-medium">Size</th>
                  <th className="px-4 py-3.5 font-medium">Created</th>
                  <th className="px-6 py-3.5 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody>
                {backups.map((b) => (
                  <tr
                    key={b.id}
                    className="border-b border-[#2c313c]/70 transition-colors last:border-b-0 hover:bg-[#232732]/60"
                  >
                    <td className="px-6 py-4">
                      <div className="flex items-center gap-3">
                        <Archive size={17} className="shrink-0 text-[#c084fc]" />
                        <span className="font-mono text-xs font-medium text-white">{b.filename}</span>
                      </div>
                    </td>
                    <td className="px-4 py-4 text-right font-mono text-xs text-slate-300 tabular-nums">
                      {formatBytes(b.sizeBytes)}
                    </td>
                    <td className="px-4 py-4 text-xs text-slate-400 tabular-nums">
                      {new Date(b.createdAt).toLocaleString()}
                    </td>
                    <td className="px-6 py-4">
                      <div className="flex items-center justify-end gap-2">
                        <a
                          href={`/api/servers/${server.id}/backups/${b.id}/download`}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-[#2c313c] bg-[#181b22] px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:bg-[#232732]"
                        >
                          <Download size={13} /> Download
                        </a>
                        <button
                          type="button"
                          onClick={() => setDeleteTarget(b)}
                          aria-label={`Delete ${b.filename}`}
                          className="rounded-lg border border-[#ef4444]/30 bg-[#ef4444]/10 p-1.5 text-[#f87171] transition-colors hover:bg-[#ef4444]/20"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <ConfirmModal
        open={Boolean(deleteTarget)}
        title="Delete backup?"
        description={
          <span>
            Permanently remove <strong className="font-mono text-white">{deleteTarget?.filename}</strong> from disk?
          </span>
        }
        confirmLabel="Delete Backup"
        destructive
        onConfirm={() => void handleDelete()}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}
