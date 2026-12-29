import {AlertTriangle, Archive, Download, Plus, RefreshCw, RotateCcw, Save, Settings2, Trash2, X} from 'lucide-react';
import {useCallback, useEffect, useRef, useState} from 'react';
import {formatBytes} from '../i18n';
import {apiRequest, ApiError} from '../lib/api';
import type {BackupRecord, BackupSettings, ServerSummary} from '../types';
import {ConfirmModal} from './ConfirmModal';
import {useToast} from './ToastProvider';

interface BackupsViewProps {
  server: ServerSummary | null;
  canCreate?: boolean;
  canRestore?: boolean;
  canDelete?: boolean;
  onServerUpdated?: (updated: ServerSummary) => void;
}

const FREQUENCY_PRESETS = [
  {hours: 1, label: 'Every hour'},
  {hours: 6, label: 'Every 6 hours'},
  {hours: 12, label: 'Every 12 hours'},
  {hours: 24, label: 'Daily (24 hours)'},
  {hours: 168, label: 'Weekly (7 days)'},
];

function formatFrequency(hours: number): string {
  const preset = FREQUENCY_PRESETS.find((p) => p.hours === hours);
  if (preset) return preset.label.toLowerCase();
  return `every ${hours}h`;
}

export function BackupsView({
  server,
  canCreate = true,
  canRestore = true,
  canDelete = true,
  onServerUpdated,
}: BackupsViewProps) {
  const {notify} = useToast();
  const serverId = server?.id ?? null;
  const loadReqRef = useRef(0);

  const [backups, setBackups] = useState<BackupRecord[]>([]);
  const [settings, setSettings] = useState<BackupSettings | null>(null);
  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState(false);

  // Configure modal
  const [configOpen, setConfigOpen] = useState(false);
  const [draftEnabled, setDraftEnabled] = useState(false);
  const [draftInterval, setDraftInterval] = useState(24);
  const [draftMax, setDraftMax] = useState(5);
  const [draftExcludeLogs, setDraftExcludeLogs] = useState(true);
  const [draftSaveBefore, setDraftSaveBefore] = useState(true);
  const [savingConfig, setSavingConfig] = useState(false);

  // Delete modal
  const [deleteTarget, setDeleteTarget] = useState<BackupRecord | null>(null);

  // Double-confirmation restore modals
  const [restoreTarget, setRestoreTarget] = useState<BackupRecord | null>(null);
  const [restoreStep, setRestoreStep] = useState<1 | 2>(1);
  const [restoreAck, setRestoreAck] = useState(false);
  const [restoring, setRestoring] = useState(false);

  const loadBackups = useCallback(
    async (targetId = serverId) => {
      if (!targetId) return;
      const reqId = ++loadReqRef.current;
      setLoading(true);
      try {
        const res = await apiRequest<{backups: BackupRecord[]; settings: BackupSettings}>(
          `/api/servers/${targetId}/backups`
        );
        if (reqId !== loadReqRef.current) return;
        setBackups(res.backups);
        setSettings(res.settings);
      } catch (err) {
        if (reqId === loadReqRef.current) {
          notify(err instanceof ApiError ? err.message : 'Failed to load backups', 'error');
        }
      } finally {
        if (reqId === loadReqRef.current) {
          setLoading(false);
        }
      }
    },
    [serverId, notify]
  );

  useEffect(() => {
    loadReqRef.current++;
    setConfigOpen(false);
    setRestoreTarget(null);
    setDeleteTarget(null);
    if (!serverId) {
      setBackups([]);
      setSettings(null);
      return;
    }
    void loadBackups(serverId);
  }, [serverId, loadBackups]);

  if (!server) {
    return (
      <div className="rounded-2xl border border-[#2c313c] bg-[#1e2129] p-12 text-center text-sm text-slate-400">
        Select or create a server to manage zip backups.
      </div>
    );
  }

  function openConfigureModal() {
    setDraftEnabled(settings?.enabled ?? false);
    setDraftInterval(settings?.intervalHours ?? 24);
    setDraftMax(settings?.maxBackups ?? 5);
    setDraftExcludeLogs(settings?.excludeLogs ?? true);
    setDraftSaveBefore(settings?.saveBeforeBackup ?? true);
    setConfigOpen(true);
  }

  async function handleSaveSettings() {
    if (!server) return;
    const interval = Math.max(1, Math.min(720, Number.parseInt(String(draftInterval), 10) || 24));
    const max = Math.max(0, Math.min(200, Number.parseInt(String(draftMax), 10) || 0));
    setSavingConfig(true);
    try {
      const res = await apiRequest<{settings: BackupSettings; pruned: number; backups: BackupRecord[]}>(
        `/api/servers/${server.id}/backups/settings`,
        {
          method: 'PUT',
          body: JSON.stringify({
            enabled: draftEnabled,
            intervalHours: interval,
            maxBackups: max,
            excludeLogs: draftExcludeLogs,
            saveBeforeBackup: draftSaveBefore,
          }),
        }
      );
      setSettings(res.settings);
      setBackups(res.backups);
      setConfigOpen(false);
      notify(
        res.pruned > 0
          ? `Backup settings saved (removed ${res.pruned} older backup${res.pruned > 1 ? 's' : ''})`
          : 'Backup settings saved',
        'success'
      );
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Failed to save backup settings', 'error');
    } finally {
      setSavingConfig(false);
    }
  }

  async function handleCreate() {
    if (!server) return;
    setCreating(true);
    try {
      const res = await apiRequest<{
        backup: BackupRecord;
        pruned: number;
        backups: BackupRecord[];
        settings: BackupSettings;
      }>(`/api/servers/${server.id}/backups`, {
        method: 'POST',
      });
      setBackups(res.backups);
      setSettings(res.settings);
      notify(
        `Backup created (${formatBytes(res.backup.sizeBytes)})` +
          (res.pruned > 0 ? ` · Removed ${res.pruned} oldest` : ''),
        'success'
      );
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

  function startRestoreFlow(backup: BackupRecord) {
    setRestoreTarget(backup);
    setRestoreStep(1);
    setRestoreAck(false);
  }

  async function handleConfirmRestore() {
    if (!server || !restoreTarget || !restoreAck) return;
    setRestoring(true);
    try {
      const res = await apiRequest<{ok: boolean; restarted: boolean; server?: ServerSummary}>(
        `/api/servers/${server.id}/backups/${restoreTarget.id}/restore`,
        {method: 'POST'}
      );
      if (res.server && onServerUpdated) {
        onServerUpdated(res.server);
      }
      notify(
        res.restarted
          ? `Restored ${restoreTarget.filename} and restarted server`
          : `Restored ${restoreTarget.filename}`,
        'success'
      );
      setRestoreTarget(null);
      setRestoreAck(false);
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Restore failed', 'error');
    } finally {
      setRestoring(false);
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
            {settings && (
              <>
                {' · '}
                {settings.enabled
                  ? `Auto: ${formatFrequency(settings.intervalHours)}`
                  : 'Auto: off'}
                {' · '}
                {settings.maxBackups > 0 ? `Max ${settings.maxBackups} kept` : 'Unlimited'}
              </>
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void loadBackups()}
            aria-label="Refresh backups"
            className="rounded-lg border border-[#2c313c] bg-[#1e2129] p-2 text-slate-300 transition-colors hover:bg-[#232732] hover:text-white"
          >
            <RefreshCw size={15} className={loading ? 'animate-spin' : ''} />
          </button>
          {canCreate && (
            <>
              <button
                type="button"
                onClick={openConfigureModal}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#2c313c] bg-[#1e2129] px-3.5 py-2 text-xs font-medium text-slate-200 transition-colors hover:bg-[#232732] hover:text-white"
              >
                <Settings2 size={14} />
                Configure Backups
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
            </>
          )}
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
            <table className="w-full min-w-[640px] border-collapse text-left text-sm">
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
                        {canRestore && (
                          <button
                            type="button"
                            onClick={() => startRestoreFlow(b)}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-[#eab308]/35 bg-[#eab308]/10 px-3 py-1.5 text-xs font-medium text-[#facc15] transition-colors hover:bg-[#eab308]/20"
                          >
                            <RotateCcw size={13} /> Restore
                          </button>
                        )}
                        <a
                          href={`/api/servers/${server.id}/backups/${b.id}/download`}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-[#2c313c] bg-[#181b22] px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:bg-[#232732]"
                        >
                          <Download size={13} /> Download
                        </a>
                        {canDelete && (
                          <button
                            type="button"
                            onClick={() => setDeleteTarget(b)}
                            aria-label={`Delete ${b.filename}`}
                            className="rounded-lg border border-[#ef4444]/30 bg-[#ef4444]/10 p-1.5 text-[#f87171] transition-colors hover:bg-[#ef4444]/20"
                          >
                            <Trash2 size={14} />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Configure Backups Modal */}
      {configOpen && (
        <div className="fixed inset-0 z-[75] flex items-center justify-center bg-black/70 p-4 backdrop-blur-[2px]">
          <div className="animate-modal-in w-full max-w-lg rounded-2xl border border-[#2c313c] bg-[#1e2129] p-6 shadow-2xl">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h3 className="text-base font-semibold text-white">Configure Backups</h3>
                <p className="mt-0.5 text-xs text-slate-400">
                  Schedule automatic snapshots and retention limits for {server.name}.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setConfigOpen(false)}
                aria-label="Close backup configuration"
                className="rounded-lg p-1.5 text-slate-400 hover:bg-white/5 hover:text-white"
              >
                <X size={18} />
              </button>
            </div>

            <div className="mt-5 space-y-5">
              {/* Auto-backup toggle */}
              <button
                type="button"
                onClick={() => setDraftEnabled((v) => !v)}
                className="flex w-full items-center justify-between rounded-xl border border-[#2c313c] bg-[#14171e] px-4 py-3 text-left transition-colors hover:border-[#39404f]"
              >
                <div>
                  <div className="text-sm font-medium text-white">Automatic Backups</div>
                  <div className="text-xs text-slate-400">Create compressed snapshots on a schedule</div>
                </div>
                <span
                  className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${
                    draftEnabled ? 'bg-[#22c55e]' : 'bg-[#2c313c]'
                  }`}
                >
                  <span
                    className={`absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-white transition-transform ${
                      draftEnabled ? 'translate-x-4' : 'translate-x-0'
                    }`}
                  />
                </span>
              </button>

              {/* Frequency & Retention Limit */}
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="bk-freq" className="mb-1.5 block text-xs font-medium text-slate-300">
                    Backup Frequency
                  </label>
                  <select
                    id="bk-freq"
                    value={FREQUENCY_PRESETS.some((p) => p.hours === draftInterval) ? draftInterval : 'custom'}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (val !== 'custom') setDraftInterval(Number.parseInt(val, 10));
                    }}
                    className="w-full rounded-xl border border-[#2c313c] bg-[#14171e] px-3 py-2 text-sm text-white focus:border-[#3b82f6] focus:outline-none"
                  >
                    {FREQUENCY_PRESETS.map((p) => (
                      <option key={p.hours} value={p.hours}>
                        {p.label}
                      </option>
                    ))}
                    {!FREQUENCY_PRESETS.some((p) => p.hours === draftInterval) && (
                      <option value="custom">Custom (every {draftInterval} hours)</option>
                    )}
                  </select>
                </div>

                <div>
                  <label htmlFor="bk-max" className="mb-1.5 block text-xs font-medium text-slate-300">
                    Backup Limit (0 = unlimited)
                  </label>
                  <input
                    id="bk-max"
                    type="number"
                    min={0}
                    max={200}
                    value={draftMax}
                    onChange={(e) => setDraftMax(Number.parseInt(e.target.value, 10) || 0)}
                    className="w-full rounded-xl border border-[#2c313c] bg-[#14171e] px-3 py-2 font-mono text-sm text-white tabular-nums focus:border-[#3b82f6] focus:outline-none"
                  />
                  <p className="mt-1 text-[11px] text-slate-500">
                    Oldest backups are deleted automatically when exceeded.
                  </p>
                </div>
              </div>

              {/* Extra options */}
              <div className="space-y-2.5 border-t border-[#2c313c] pt-4">
                <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-[#2c313c] bg-[#14171e] px-4 py-3">
                  <input
                    type="checkbox"
                    checked={draftSaveBefore}
                    onChange={(e) => setDraftSaveBefore(e.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded accent-[#22c55e]"
                  />
                  <div>
                    <div className="text-xs font-medium text-white">Flush world before backup</div>
                    <div className="text-[11px] text-slate-400">
                      Sends <span className="font-mono">save-all flush</span> when the server is online.
                    </div>
                  </div>
                </label>

                <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-[#2c313c] bg-[#14171e] px-4 py-3">
                  <input
                    type="checkbox"
                    checked={draftExcludeLogs}
                    onChange={(e) => setDraftExcludeLogs(e.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded accent-[#22c55e]"
                  />
                  <div>
                    <div className="text-xs font-medium text-white">Exclude logs directory</div>
                    <div className="text-[11px] text-slate-400">
                      Skips <span className="font-mono">logs/</span> to keep backup archives smaller and faster.
                    </div>
                  </div>
                </label>
              </div>

              {settings?.lastBackupAt && (
                <div className="text-[11px] text-slate-400">
                  Last backup recorded: <span className="font-mono text-slate-300">{new Date(settings.lastBackupAt).toLocaleString()}</span>
                </div>
              )}
            </div>

            <div className="mt-6 flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setConfigOpen(false)}
                className="rounded-lg border border-[#2c313c] bg-[#181b22] px-4 py-2 text-xs font-medium text-slate-200 hover:bg-[#232732]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={savingConfig}
                onClick={() => void handleSaveSettings()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#22c55e] px-4 py-2 text-xs font-semibold text-white hover:bg-[#16a34a] disabled:opacity-50"
              >
                <Save size={14} /> {savingConfig ? 'Saving...' : 'Save Settings'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Restore Step 1 Confirmation */}
      <ConfirmModal
        open={Boolean(restoreTarget) && restoreStep === 1}
        title="Restore this backup?"
        description={
          <span>
            You are about to roll back <strong className="text-white">{server.name}</strong> to{' '}
            <strong className="font-mono text-white">{restoreTarget?.filename}</strong>. If the server is currently
            running, it will be stopped before files are restored and started again afterward.
          </span>
        }
        confirmLabel="Continue"
        onConfirm={() => setRestoreStep(2)}
        onCancel={() => {
          setRestoreTarget(null);
          setRestoreAck(false);
        }}
      />

      {/* Restore Step 2 Double Confirmation */}
      {restoreTarget && restoreStep === 2 && (
        <div className="fixed inset-0 z-[85] flex items-center justify-center bg-black/75 p-4 backdrop-blur-[2px]">
          <div className="animate-modal-in w-full max-w-md rounded-2xl border border-[#ef4444]/40 bg-[#1e2129] p-6 shadow-2xl">
            <div className="flex items-start gap-3">
              <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[#ef4444]/40 bg-[#ef4444]/10 text-[#ef4444]">
                <AlertTriangle size={18} />
              </div>
              <div>
                <h3 className="text-base font-semibold text-white">Final confirmation required</h3>
                <p className="mt-1.5 text-sm leading-relaxed text-slate-400">
                  All current world data, plugins, mods, and configs inside{' '}
                  <strong className="font-mono text-white">{server.name}</strong> will be replaced by{' '}
                  <strong className="font-mono text-white">{restoreTarget.filename}</strong>.
                </p>
              </div>
            </div>

            <label className="mt-5 flex cursor-pointer items-start gap-2.5 rounded-xl border border-[#2c313c] bg-[#14171e] px-3.5 py-3 text-xs text-slate-200">
              <input
                type="checkbox"
                checked={restoreAck}
                onChange={(e) => setRestoreAck(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded accent-[#ef4444]"
              />
              <span>I understand this will permanently overwrite all current server files.</span>
            </label>

            <div className="mt-6 flex items-center justify-end gap-2.5">
              <button
                type="button"
                disabled={restoring}
                onClick={() => {
                  setRestoreTarget(null);
                  setRestoreAck(false);
                }}
                className="rounded-lg border border-[#2c313c] bg-[#181b22] px-4 py-2 text-sm font-medium text-slate-200 hover:bg-[#232732] disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!restoreAck || restoring}
                onClick={() => void handleConfirmRestore()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#ef4444] px-4 py-2 text-sm font-semibold text-white hover:bg-[#dc2626] disabled:opacity-40"
              >
                <RotateCcw size={14} /> {restoring ? 'Restoring...' : 'Restore Now'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirmation */}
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
