import {AlertTriangle, CheckCircle2, Code2, Cpu, HardDrive, Network, RotateCw, Save, SlidersHorizontal, XCircle} from 'lucide-react';
import {useEffect, useState} from 'react';
import {formatMb} from '../i18n';
import {apiRequest, ApiError} from '../lib/api';
import type {HostResources, PortCheckResult, ServerSummary} from '../types';
import {CodeEditor} from './CodeEditor';
import {useToast} from './ToastProvider';

interface ServerConfigViewProps {
  server: ServerSummary | null;
  host: HostResources | null;
  canViewConfig?: boolean;
  canEditConfig?: boolean;
  canEditResources?: boolean;
  canPower?: boolean;
  onServerUpdated: (updated: ServerSummary) => void;
}

const KEY_FIELDS = [
  {key: 'motd', label: 'MOTD (Server Description)', type: 'text'},
  {key: 'max-players', label: 'Max Players', type: 'number'},
  {key: 'difficulty', label: 'Difficulty', type: 'select', options: ['peaceful', 'easy', 'normal', 'hard']},
  {key: 'gamemode', label: 'Game Mode', type: 'select', options: ['survival', 'creative', 'adventure', 'spectator']},
  {key: 'view-distance', label: 'View Distance (Chunks)', type: 'number'},
  {key: 'simulation-distance', label: 'Simulation Distance', type: 'number'},
  {key: 'spawn-protection', label: 'Spawn Protection Radius', type: 'number'},
  {key: 'level-seed', label: 'Level Seed', type: 'text'},
  {key: 'level-name', label: 'World Folder Name', type: 'text'},
] as const;

const TOGGLE_FIELDS = [
  {key: 'pvp', label: 'PvP Combat'},
  {key: 'online-mode', label: 'Online Mode (Mojang Auth)'},
  {key: 'white-list', label: 'Whitelist'},
  {key: 'hardcore', label: 'Hardcore Mode'},
  {key: 'allow-flight', label: 'Allow Flight'},
  {key: 'enable-command-block', label: 'Command Blocks'},
] as const;

const MANAGED_PROPERTY_KEYS = new Set(['server-port', 'rcon.port', 'rcon.password', 'enable-rcon']);

function parsePropertiesClient(raw: string): Record<string, string> {
  const entries: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('!')) continue;
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex === -1) continue;
    const key = trimmed.slice(0, eqIndex).trim();
    const val = trimmed.slice(eqIndex + 1).trim();
    if (key && key !== 'rcon.password') entries[key] = val;
  }
  return entries;
}

function updatePropertiesClient(raw: string, updates: Record<string, string>): string {
  const lines = raw.split(/\r?\n/);
  const remaining = new Map<string, string>();
  for (const [k, v] of Object.entries(updates)) {
    if (MANAGED_PROPERTY_KEYS.has(k)) continue;
    if (/[\r\n\0=:\s]/.test(k)) continue;
    const key = k.trim();
    if (!key || key.startsWith('#') || key.startsWith('!')) continue;
    remaining.set(key, String(v).replace(/[\r\n\0]/g, ' '));
  }
  const output = lines.map((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('!')) return line;
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex === -1) return line;
    const key = trimmed.slice(0, eqIndex).trim();
    if (remaining.has(key)) {
      const nextVal = remaining.get(key)!;
      remaining.delete(key);
      return `${key}=${nextVal}`;
    }
    return line;
  });
  if (remaining.size > 0) {
    if (output.length > 0 && output[output.length - 1] !== '') output.push('');
    for (const [k, v] of remaining.entries()) output.push(`${k}=${v}`);
  }
  return output.join('\n').replace(/\n*$/, '\n');
}

export function ServerConfigView({
  server,
  host,
  canViewConfig = true,
  canEditConfig = true,
  canEditResources = true,
  canPower = true,
  onServerUpdated,
}: ServerConfigViewProps) {
  const {notify} = useToast();
  const [mode, setMode] = useState<'form' | 'raw'>('form');
  const [raw, setRaw] = useState('');
  const [props, setProps] = useState<Record<string, string>>({});
  const [dirty, setDirty] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  // Container resources state
  const maxRam = Math.max(1024, host?.memoryTotalMb ?? 8192);
  const maxCpu = Math.max(1, host?.cpuCoresTotal ?? 4);
  const [memoryMb, setMemoryMb] = useState(2048);
  const [memoryInput, setMemoryInput] = useState('2048');
  const [cpuCores, setCpuCores] = useState(2);
  const [port, setPort] = useState('25565');
  const [restartPolicy, setRestartPolicy] = useState<'unless-stopped' | 'no'>('unless-stopped');
  const [portCheck, setPortCheck] = useState<PortCheckResult | null>(null);
  const [checkingPort, setCheckingPort] = useState(false);
  const [applyingResources, setApplyingResources] = useState(false);

  useEffect(() => {
    if (!server) return;
    setMemoryMb(server.memoryMb);
    setMemoryInput(String(server.memoryMb));
    setCpuCores(server.cpuCores);
    setPort(String(server.port));
    setRestartPolicy(server.restartPolicy);
    setPortCheck(null);
    setDirty(false);

    if (!canViewConfig) {
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    apiRequest<{raw: string; properties: Record<string, string>}>(`/api/servers/${server.id}/config`)
      .then((res) => {
        if (cancelled) return;
        setRaw(res.raw);
        setProps(res.properties);
      })
      .catch((err) => {
        if (!cancelled) notify(err instanceof ApiError ? err.message : 'Failed to load config', 'error');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [server?.id, canViewConfig, notify]);

  if (!server) {
    return (
      <div className="rounded-2xl border border-[#2c313c] bg-[#1e2129] p-12 text-center text-sm text-slate-400">
        Select or create a server to edit its configuration.
      </div>
    );
  }

  async function saveConfig(restart: boolean) {
    if (!server) return;
    setSaving(true);
    try {
      const payload = mode === 'raw' ? {raw, restart} : {properties: props, restart};
      const res = await apiRequest<{raw: string; properties: Record<string, string>; restarted: boolean}>(
        `/api/servers/${server.id}/config`,
        {
          method: 'PUT',
          body: JSON.stringify(payload),
        }
      );
      setRaw(res.raw);
      setProps(res.properties);
      setDirty(false);
      if (typeof res.properties.motd === 'string') {
        onServerUpdated({...server, motd: res.properties.motd});
      }
      notify(restart ? 'Saved server.properties and restarted server' : 'Saved server.properties. Restart to apply.', 'success');
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Failed to save configuration', 'error');
    } finally {
      setSaving(false);
    }
  }

  async function handleCheckPort() {
    if (!server) return;
    const parsed = Number.parseInt(port, 10);
    if (!Number.isInteger(parsed) || parsed < 1024 || parsed > 65535) {
      setPortCheck({port: parsed || 0, available: false, reason: 'Port must be between 1024 and 65535'});
      return;
    }
    setCheckingPort(true);
    try {
      const res = await apiRequest<PortCheckResult>(
        `/api/ports/check?port=${parsed}&excludeServerId=${encodeURIComponent(server.id)}`
      );
      setPortCheck(res);
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Port check failed', 'error');
    } finally {
      setCheckingPort(false);
    }
  }

  async function handleApplyResources() {
    if (!server) return;
    const parsedRam = Number.parseInt(memoryInput, 10);
    if (!Number.isInteger(parsedRam) || parsedRam < 1024 || parsedRam > maxRam) {
      notify(`RAM must be between 1024 MB and ${maxRam} MB`, 'error');
      return;
    }
    const parsedPort = Number.parseInt(port, 10);
    if (!Number.isInteger(parsedPort) || parsedPort < 1024 || parsedPort > 65535) {
      notify('Port must be between 1024 and 65535', 'error');
      return;
    }
    if (parsedPort !== server.port && portCheck && !portCheck.available) {
      notify(portCheck.reason || `Port ${parsedPort} is occupied`, 'error');
      return;
    }
    setApplyingResources(true);
    try {
      const res = await apiRequest<{server: ServerSummary; warning: string | null}>(`/api/servers/${server.id}/resources`, {
        method: 'PATCH',
        body: JSON.stringify({
          memoryMb: parsedRam,
          cpuCores,
          port: parsedPort,
          restartPolicy,
        }),
      });
      setMemoryMb(parsedRam);
      setMemoryInput(String(parsedRam));
      onServerUpdated(res.server);
      notify(res.warning ? `Container updated (${res.warning})` : 'Container resources updated and data preserved', res.warning ? 'warning' : 'success');
      setPortCheck(null);
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Failed to update container resources', 'error');
    } finally {
      setApplyingResources(false);
    }
  }

  const otherAllocated = Math.max(0, (host?.memoryAllocatedMb ?? server.memoryMb) - server.memoryMb);
  const willOvercommit = otherAllocated + memoryMb > maxRam;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-white">Server Config: {server.name}</h1>
          <p className="mt-0.5 text-xs text-slate-400">Edit server.properties and container hardware limits</p>
        </div>

        {canViewConfig && (
          <div className="flex items-center gap-1 rounded-lg border border-[#2c313c] bg-[#1e2129] p-1">
            <button
              type="button"
              onClick={() => {
                if (mode === 'raw') {
                  setProps(parsePropertiesClient(raw));
                  setMode('form');
                }
              }}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                mode === 'form' ? 'bg-[#2c313c] text-white' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <SlidersHorizontal size={13} /> Form Editor
            </button>
            <button
              type="button"
              onClick={() => {
                if (mode === 'form') {
                  setRaw(updatePropertiesClient(raw, props));
                  setMode('raw');
                }
              }}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                mode === 'raw' ? 'bg-[#2c313c] text-white' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Code2 size={13} /> Raw Editor
            </button>
          </div>
        )}
      </div>

      {/* server.properties editor card */}
      {canViewConfig && (
      <div className="rounded-2xl border border-[#2c313c] bg-[#1e2129] p-6">
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-mono text-sm font-semibold text-white">server.properties</h2>
            <p className="text-xs text-slate-400">
              {canEditConfig
                ? 'Changes take effect after restarting the Minecraft server.'
                : 'Read-only view. You do not have permission to modify server.properties.'}
            </p>
          </div>
          {canEditConfig && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={saving || loading}
                onClick={() => void saveConfig(false)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#2c313c] bg-[#181b22] px-4 py-2 text-xs font-medium text-slate-100 transition-colors hover:bg-[#232732] disabled:opacity-50"
              >
                <Save size={14} /> {saving ? 'Saving...' : 'Save Changes'}
              </button>
              {canPower && (
                <button
                  type="button"
                  disabled={saving || loading}
                  onClick={() => void saveConfig(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#22c55e] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#16a34a] disabled:opacity-50"
                >
                  <RotateCw size={14} /> Save & Restart
                </button>
              )}
            </div>
          )}
        </div>

        {dirty && (
          <div className="mb-5 flex items-center gap-2.5 rounded-xl border border-[#eab308]/35 bg-[#eab308]/10 px-4 py-2.5 text-xs text-amber-200">
            <AlertTriangle size={15} className="shrink-0 text-[#eab308]" />
            <span>You have unsaved changes. Remember to restart the server after saving to apply them.</span>
          </div>
        )}

        {loading ? (
          <div className="py-12 text-center text-sm text-slate-400">Loading server.properties...</div>
        ) : mode === 'form' ? (
          <div className="space-y-6">
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
              {KEY_FIELDS.map((field) => (
                <div key={field.key}>
                  <label htmlFor={`prop-${field.key}`} className="mb-1.5 block text-xs font-medium text-slate-300">
                    {field.label}
                  </label>
                  {field.type === 'select' ? (
                    <select
                      id={`prop-${field.key}`}
                      disabled={!canEditConfig}
                      value={props[field.key] ?? field.options[0]}
                      onChange={(e) => {
                        setProps((prev) => ({...prev, [field.key]: e.target.value}));
                        setDirty(true);
                      }}
                      className="w-full rounded-xl border border-[#2c313c] bg-[#14171e] px-3 py-2 text-sm text-white focus:border-[#3b82f6] focus:outline-none disabled:cursor-not-allowed disabled:opacity-65"
                    >
                      {field.options.map((opt) => (
                        <option key={opt} value={opt}>
                          {opt}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      id={`prop-${field.key}`}
                      type={field.type}
                      disabled={!canEditConfig}
                      value={props[field.key] ?? ''}
                      onChange={(e) => {
                        setProps((prev) => ({...prev, [field.key]: e.target.value}));
                        setDirty(true);
                      }}
                      className="w-full rounded-xl border border-[#2c313c] bg-[#14171e] px-3 py-2 text-sm text-white focus:border-[#3b82f6] focus:outline-none disabled:cursor-not-allowed disabled:opacity-65"
                    />
                  )}
                </div>
              ))}
            </div>

            <div className="grid grid-cols-1 gap-3 border-t border-[#2c313c] pt-5 sm:grid-cols-2 lg:grid-cols-3">
              {TOGGLE_FIELDS.map((field) => {
                const enabled = props[field.key] === 'true';
                return (
                  <button
                    key={field.key}
                    type="button"
                    disabled={!canEditConfig}
                    onClick={() => {
                      setProps((prev) => ({...prev, [field.key]: enabled ? 'false' : 'true'}));
                      setDirty(true);
                    }}
                    className="flex items-center justify-between rounded-xl border border-[#2c313c] bg-[#14171e] px-4 py-3 text-left transition-colors hover:border-[#39404f] disabled:cursor-not-allowed disabled:opacity-65"
                  >
                    <span className="text-sm font-medium text-slate-200">{field.label}</span>
                    <span
                      className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${
                        enabled ? 'bg-[#22c55e]' : 'bg-[#2c313c]'
                      }`}
                    >
                      <span
                        className={`absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-white transition-transform ${
                          enabled ? 'translate-x-4' : 'translate-x-0'
                        }`}
                      />
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        ) : (
          <CodeEditor
            value={raw}
            language="properties"
            minHeight="420px"
            readOnly={!canEditConfig}
            onChange={(next) => {
              if (!canEditConfig) return;
              setRaw(next);
              setDirty(true);
            }}
          />
        )}
      </div>
      )}

      {/* Container Resources card */}
      {canEditResources && (
      <div className="rounded-2xl border border-[#2c313c] bg-[#1e2129] p-6">
        <div className="mb-5">
          <h2 className="text-sm font-semibold text-white">Container Resources & Port</h2>
          <p className="mt-0.5 text-xs text-slate-400">
            Applying changes recreates the Docker container while preserving all world files and configs.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <div>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs">
              <label htmlFor="res-ram-mb" className="inline-flex items-center gap-1.5 font-medium text-slate-300">
                <HardDrive size={14} className="text-slate-400" /> Memory Limit
              </label>
              <div className="flex items-center gap-2">
                <div className="flex items-center overflow-hidden rounded-lg border border-[#2c313c] bg-[#14171e] focus-within:border-[#3b82f6]">
                  <input
                    id="res-ram-mb"
                    type="number"
                    min={1024}
                    max={maxRam}
                    step={256}
                    value={memoryInput}
                    onChange={(e) => {
                      const rawVal = e.target.value;
                      setMemoryInput(rawVal);
                      const parsed = Number.parseInt(rawVal, 10);
                      if (Number.isInteger(parsed) && parsed > 0) {
                        setMemoryMb(parsed);
                      }
                    }}
                    onBlur={() => {
                      const parsed = Number.parseInt(memoryInput, 10);
                      if (!Number.isInteger(parsed) || parsed < 1024) {
                        setMemoryMb(1024);
                        setMemoryInput('1024');
                      } else if (parsed > maxRam) {
                        setMemoryMb(maxRam);
                        setMemoryInput(String(maxRam));
                      } else {
                        setMemoryMb(parsed);
                        setMemoryInput(String(parsed));
                      }
                    }}
                    className="w-24 bg-transparent px-2.5 py-1 text-right font-mono text-xs font-semibold text-[#60a5fa] tabular-nums focus:outline-none"
                  />
                  <span className="border-l border-[#2c313c] px-2 py-1 font-mono text-[11px] text-slate-400">MB</span>
                </div>
                <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                  ({(Math.max(0, memoryMb) / 1024).toFixed(1)} GB)
                </span>
              </div>
            </div>
            <input
              type="range"
              min={1024}
              max={maxRam}
              step={256}
              value={Math.min(Math.max(1024, memoryMb), maxRam)}
              onChange={(e) => {
                const next = Number.parseInt(e.target.value, 10);
                setMemoryMb(next);
                setMemoryInput(String(next));
              }}
              className="mc-slider"
            />
            {willOvercommit && (
              <p className="mt-2 text-xs text-[#eab308]">
                Warning: Total allocation exceeds host RAM ({formatMb(maxRam)}).
              </p>
            )}
          </div>

          <div>
            <div className="mb-2 flex items-center justify-between text-xs">
              <span className="inline-flex items-center gap-1.5 font-medium text-slate-300">
                <Cpu size={14} className="text-slate-400" /> CPU Cores
              </span>
              <span className="font-mono font-semibold text-[#818cf8] tabular-nums">{cpuCores.toFixed(1)} Cores</span>
            </div>
            <input
              type="range"
              min={0.5}
              max={maxCpu}
              step={0.5}
              value={Math.min(cpuCores, maxCpu)}
              onChange={(e) => setCpuCores(Number.parseFloat(e.target.value))}
              className="mc-slider"
            />
          </div>
        </div>

        <div className="mt-6 grid grid-cols-1 gap-4 border-t border-[#2c313c] pt-5 sm:grid-cols-2">
          <div>
            <label htmlFor="res-port" className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-slate-300">
              <Network size={14} className="text-slate-400" /> Host Port
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <input
                id="res-port"
                type="number"
                min={1024}
                max={65535}
                value={port}
                onChange={(e) => {
                  setPort(e.target.value);
                  setPortCheck(null);
                }}
                className="w-32 rounded-xl border border-[#2c313c] bg-[#14171e] px-3 py-2 font-mono text-sm text-white tabular-nums focus:border-[#3b82f6] focus:outline-none"
              />
              <button
                type="button"
                disabled={checkingPort}
                onClick={() => void handleCheckPort()}
                className="rounded-lg bg-[#3b82f6] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#2563eb] disabled:opacity-50"
              >
                {checkingPort ? 'Checking...' : 'Check Port'}
              </button>
              {portCheck && (
                <span
                  className={`inline-flex items-center gap-1 text-xs font-medium ${
                    portCheck.available ? 'text-[#22c55e]' : 'text-[#ef4444]'
                  }`}
                >
                  {portCheck.available ? (
                    <>
                      <CheckCircle2 size={14} /> Free
                    </>
                  ) : (
                    <>
                      <XCircle size={14} /> Occupied
                    </>
                  )}
                </span>
              )}
            </div>
            {portCheck && !portCheck.available && (
              <p className="mt-1.5 text-xs text-red-300">
                {portCheck.reason}
                {portCheck.suggestedPort ? ` (Try :${portCheck.suggestedPort})` : ''}
              </p>
            )}
          </div>

          <div>
            <label htmlFor="res-restart" className="mb-1.5 block text-xs font-medium text-slate-300">
              Restart Policy
            </label>
            <select
              id="res-restart"
              value={restartPolicy}
              onChange={(e) => setRestartPolicy(e.target.value as 'unless-stopped' | 'no')}
              className="w-full rounded-xl border border-[#2c313c] bg-[#14171e] px-3 py-2 text-sm text-white focus:border-[#3b82f6] focus:outline-none"
            >
              <option value="unless-stopped">unless-stopped (Recommended)</option>
              <option value="no">no (Manual start only)</option>
            </select>
          </div>
        </div>

        <div className="mt-6 flex justify-end">
          <button
            type="button"
            disabled={applyingResources}
            onClick={() => void handleApplyResources()}
            className="inline-flex items-center gap-2 rounded-lg bg-[#3b82f6] px-5 py-2.5 text-sm font-medium text-white transition-colors hover:bg-[#2563eb] disabled:opacity-50"
          >
            <RotateCw size={15} className={applyingResources ? 'animate-spin' : ''} />
            {applyingResources ? 'Saving & Applying...' : 'Save and Apply'}
          </button>
        </div>
      </div>
      )}
    </div>
  );
}
