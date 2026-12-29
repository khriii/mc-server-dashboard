import {
  AlertTriangle,
  Archive,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Cpu,
  HardDrive,
  Network,
  Server,
  Sparkles,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import {useEffect, useRef, useState, type ChangeEvent} from 'react';
import {formatMb} from '../i18n';
import {apiRequest, ApiError} from '../lib/api';
import type {
  HostResources,
  LoaderVersionOption,
  PortCheckResult,
  ServerSummary,
  ServerType,
  VersionOption,
} from '../types';
import {formatServerTypeLabel} from './ServerTypeIcon';
import {useToast} from './ToastProvider';

interface CreateServerWizardProps {
  open: boolean;
  host: HostResources | null;
  onClose: () => void;
  onCreated: (server: ServerSummary) => void;
}

const SOFTWARE_OPTIONS: Array<{id: ServerType; title: string; subtitle: string; recommended?: boolean}> = [
  {id: 'PAPER', title: 'Paper', subtitle: 'Recommended · Fast + Plugins', recommended: true},
  {id: 'VANILLA', title: 'Vanilla', subtitle: 'Official Mojang release'},
  {id: 'FABRIC', title: 'Fabric', subtitle: 'Lightweight modded loader'},
  {id: 'FORGE', title: 'Forge', subtitle: 'Classic heavy modpacks'},
  {id: 'NEOFORGE', title: 'NeoForge', subtitle: 'Modern Forge successor'},
];

interface ModpackState {
  importToken: string;
  filename: string;
  detected: boolean;
  name: string | null;
  type: ServerType | null;
  version: string | null;
  loaderVersion?: string | null;
  javaLabel: string | null;
  warning?: string | null;
}

export function CreateServerWizard({open, host, onClose, onCreated}: CreateServerWizardProps) {
  const {notify} = useToast();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [name, setName] = useState('New Survival SMP');
  const [type, setType] = useState<ServerType>('PAPER');
  const [versions, setVersions] = useState<VersionOption[]>([]);
  const [versionsSource, setVersionsSource] = useState<'live' | 'fallback'>('live');
  const [loadingVersions, setLoadingVersions] = useState(false);
  const [version, setVersion] = useState('1.21.4');
  const [loaderVersions, setLoaderVersions] = useState<LoaderVersionOption[]>([]);
  const [loaderVersionsSource, setLoaderVersionsSource] = useState<'live' | 'fallback'>('live');
  const [loadingLoaderVersions, setLoadingLoaderVersions] = useState(false);
  const [loaderVersion, setLoaderVersion] = useState('');
  const [motd, setMotd] = useState('Welcome to our Minecraft server!');

  const [modpack, setModpack] = useState<ModpackState | null>(null);
  const [uploadingModpack, setUploadingModpack] = useState(false);

  const [liveHost, setLiveHost] = useState<HostResources | null>(host);
  const effectiveHost = liveHost ?? host;
  const maxRam = Math.max(1024, effectiveHost?.memoryTotalMb ?? 8192);
  const maxCpu = Math.max(0.5, effectiveHost?.cpuCoresTotal ?? 4);
  const allocatedRam = effectiveHost?.memoryAllocatedMb ?? 0;

  const [memoryMb, setMemoryMb] = useState(2048);
  const [cpuCores, setCpuCores] = useState(2.0);
  const [autoPort, setAutoPort] = useState(true);
  const [suggestedPort, setSuggestedPort] = useState(effectiveHost?.portRangeStart ?? 25565);
  const [manualPort, setManualPort] = useState(String(effectiveHost?.portRangeStart ?? 25565));
  const [portCheck, setPortCheck] = useState<PortCheckResult | null>(null);
  const [checkingPort, setCheckingPort] = useState(false);

  const [acceptEula, setAcceptEula] = useState(false);
  const [launching, setLaunching] = useState(false);

  // Sync live host specs when wizard opens so limits never stay on stale fallbacks
  useEffect(() => {
    if (!open) return;
    setStep(1);
    setAcceptEula(false);
    setModpack(null);
    setLoaderVersion('');
    setLoaderVersions([]);
    setPortCheck(null);
    setLiveHost(host);
    setMemoryMb(Math.min(2048, host?.memoryTotalMb ?? 2048));
    setCpuCores(Math.min(2, host?.cpuCoresTotal ?? 2));
    apiRequest<HostResources>('/api/host/resources')
      .then((res) => {
        setLiveHost(res);
        setMemoryMb((prev) => Math.min(prev, res.memoryTotalMb));
        setCpuCores((prev) => Math.min(prev, res.cpuCoresTotal));
      })
      .catch(() => {
        // fallback to prop
      });
    apiRequest<{port: number}>('/api/ports/next')
      .then((res) => {
        setSuggestedPort(res.port);
        setManualPort(String(res.port));
      })
      .catch(() => {
        // ignore fallback
      });
  }, [open]);

  // Fetch versions dynamically when type changes
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoadingVersions(true);
    apiRequest<{versions: VersionOption[]; source: 'live' | 'fallback'}>(`/api/versions/${type}`)
      .then((res) => {
        if (cancelled) return;
        setVersions(res.versions);
        setVersionsSource(res.source);
        if (!modpack?.detected && res.versions.length > 0) {
          setVersion((prev) => (prev && res.versions.some((v) => v.id === prev) ? prev : res.versions[0].id));
        }
      })
      .catch(() => {
        if (!cancelled) setVersionsSource('fallback');
      })
      .finally(() => {
        if (!cancelled) setLoadingVersions(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, type]);

  // Fetch specific Forge/NeoForge build versions when MC version changes
  useEffect(() => {
    if (!open || (type !== 'FORGE' && type !== 'NEOFORGE') || !version) {
      setLoaderVersions([]);
      setLoaderVersion('');
      return;
    }
    let cancelled = false;
    setLoadingLoaderVersions(true);
    apiRequest<{
      versions: LoaderVersionOption[];
      defaultVersion: string | null;
      source: 'live' | 'fallback';
    }>(`/api/versions/${type}/${encodeURIComponent(version)}/loaders`)
      .then((res) => {
        if (cancelled) return;
        setLoaderVersions(res.versions);
        setLoaderVersionsSource(res.source);
        if (modpack?.detected && modpack.type === type && modpack.version === version && modpack.loaderVersion) {
          setLoaderVersion(modpack.loaderVersion);
        } else {
          setLoaderVersion(res.defaultVersion || res.versions[0]?.id || '');
        }
      })
      .catch(() => {
        if (!cancelled) {
          setLoaderVersions([]);
          setLoaderVersionsSource('fallback');
          if (!(modpack?.detected && modpack.loaderVersion)) {
            setLoaderVersion('');
          }
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingLoaderVersions(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, type, version, modpack?.detected, modpack?.type, modpack?.version, modpack?.loaderVersion]);

  if (!open) return null;

  const selectedVersionObj = versions.find((v) => v.id === version);
  const detectedJavaLabel =
    modpack?.detected && modpack.javaLabel
      ? modpack.javaLabel
      : selectedVersionObj?.javaLabel || 'Java 21 (Eclipse Temurin)';

  const willOvercommit = memoryMb + allocatedRam > maxRam;
  const activePort = autoPort ? suggestedPort : Number.parseInt(manualPort, 10);

  async function handleModpackUpload(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingModpack(true);
    try {
      const form = new FormData();
      form.append('file', file);
      const data = await apiRequest<ModpackState>('/api/servers/import-modpack', {
        method: 'POST',
        body: form,
      });
      setModpack(data);
      if (data.detected) {
        if (data.type) setType(data.type);
        if (data.version) setVersion(data.version);
        if (data.loaderVersion) setLoaderVersion(data.loaderVersion);
        if (data.name) {
          const safeName = data.name.trim().slice(0, 48);
          if (safeName.length >= 2) setName(safeName);
        }
        if (data.warning) {
          notify(data.warning, 'warning');
        } else {
          const buildInfo = data.loaderVersion ? ` (${data.loaderVersion})` : '';
          notify(`Modpack detected: ${data.type || type} ${data.version || version}${buildInfo}`, 'success');
        }
      } else {
        notify('Modpack uploaded. No manifest.json found — select software and version manually.', 'info');
      }
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Failed to import modpack', 'error');
    } finally {
      setUploadingModpack(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  }

  async function handleCheckPort() {
    const parsed = Number.parseInt(manualPort, 10);
    if (!Number.isInteger(parsed) || parsed < 1024 || parsed > 65535) {
      setPortCheck({port: parsed || 0, available: false, reason: 'Enter a valid port between 1024 and 65535.'});
      return;
    }
    setCheckingPort(true);
    try {
      const result = await apiRequest<PortCheckResult>(`/api/ports/check?port=${parsed}`);
      setPortCheck(result);
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Port check failed', 'error');
    } finally {
      setCheckingPort(false);
    }
  }

  async function handleContinue() {
    if (step === 1) {
      if (name.trim().length < 2) {
        notify('Please enter a server name (at least 2 characters).', 'warning');
        return;
      }
      setStep(2);
      return;
    }

    if (step === 2) {
      if (!autoPort) {
        const parsed = Number.parseInt(manualPort, 10);
        if (!portCheck || portCheck.port !== parsed) {
          // Run verification automatically before advancing
          setCheckingPort(true);
          try {
            const res = await apiRequest<PortCheckResult>(`/api/ports/check?port=${parsed}`);
            setPortCheck(res);
            if (!res.available) {
              notify(res.reason || `Port ${parsed} is occupied`, 'error');
              return;
            }
          } catch (err) {
            notify(err instanceof ApiError ? err.message : 'Port check failed', 'error');
            return;
          } finally {
            setCheckingPort(false);
          }
        } else if (!portCheck.available) {
          notify(portCheck.reason || `Port ${parsed} is occupied`, 'error');
          return;
        }
      }
      setStep(3);
    }
  }

  async function handleLaunch() {
    if (!acceptEula) {
      notify('You must accept the Minecraft EULA before launching.', 'warning');
      return;
    }
    setLaunching(true);
    try {
      const res = await apiRequest<{server: ServerSummary}>('/api/servers', {
        method: 'POST',
        body: JSON.stringify({
          name: name.trim(),
          type,
          version,
          loaderVersion: (type === 'FORGE' || type === 'NEOFORGE') && loaderVersion ? loaderVersion : null,
          motd: motd.trim() || 'A Minecraft Server',
          memoryMb,
          cpuCores,
          autoPort,
          port: autoPort ? undefined : activePort,
          acceptEula: true,
          importToken: modpack?.importToken,
          launchNow: true,
        }),
      });
      notify(`Server "${res.server.name}" launched on port ${res.server.port}`, 'success');
      onCreated(res.server);
      onClose();
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Failed to create server', 'error');
    } finally {
      setLaunching(false);
    }
  }

  function discardStagedModpack(token?: string) {
    if (!token) return;
    void apiRequest(`/api/servers/import-modpack/${encodeURIComponent(token)}`, {
      method: 'DELETE',
    }).catch(() => {});
  }

  function handleDismissWizard() {
    if (modpack?.importToken) {
      discardStagedModpack(modpack.importToken);
    }
    onClose();
  }

  const publicHost = host?.publicHost || 'localhost';

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center overflow-y-auto bg-black/70 p-4 backdrop-blur-[2px]">
      <div className="animate-modal-in my-auto w-full max-w-2xl overflow-hidden rounded-2xl border border-[#2c313c] bg-[#1e2129] shadow-2xl">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-[#2c313c] px-6 py-5">
          <div className="flex items-center gap-3.5">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-[#3b82f6]/30 bg-[#3b82f6]/15 text-[#3b82f6]">
              <Server size={19} />
            </div>
            <div>
              <h2 className="text-lg font-semibold text-white">Create Minecraft Server</h2>
              <p className="text-xs text-slate-400">Deploy an isolated Docker container powered by itzg/minecraft-server</p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleDismissWizard}
            aria-label="Close wizard"
            className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-white/5 hover:text-white"
          >
            <X size={20} />
          </button>
        </div>

        {/* 3-Step Stepper */}
        <div className="px-6 pt-6 pb-2">
          <div className="flex items-center justify-between">
            {[
              {num: 1, label: 'Server Info'},
              {num: 2, label: 'Hardware Resources'},
              {num: 3, label: 'Review & Launch'},
            ].map((item, idx) => {
              const completed = step > item.num;
              const active = step === item.num;
              return (
                <div key={item.num} className="flex flex-1 items-center last:flex-none">
                  <div className="flex flex-col items-center">
                    <div
                      className={`flex h-9 w-9 items-center justify-center rounded-full border text-sm font-semibold transition-colors ${
                        completed || active
                          ? 'border-[#3b82f6] bg-[#3b82f6] text-white'
                          : 'border-[#2c313c] bg-[#14171e] text-slate-400'
                      }`}
                    >
                      {completed ? <Check size={16} strokeWidth={2.5} /> : item.num}
                    </div>
                    <span className={`mt-2 whitespace-nowrap text-xs font-medium ${active || completed ? 'text-white' : 'text-slate-400'}`}>
                      {item.label}
                    </span>
                  </div>
                  {idx < 2 && (
                    <div
                      className={`mx-3 mb-5 h-[2px] flex-1 rounded-full transition-colors ${
                        step > item.num ? 'bg-[#3b82f6]' : 'bg-[#2c313c]'
                      }`}
                    />
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Body */}
        <div className="px-6 py-5">
          {step === 1 && (
            <div className="space-y-5">
              <div>
                <label htmlFor="srv-name" className="mb-1.5 block text-xs font-medium text-slate-300">
                  Server Display Name
                </label>
                <input
                  id="srv-name"
                  type="text"
                  maxLength={48}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Survival World SMP"
                  className="w-full rounded-xl border border-[#2c313c] bg-[#14171e] px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:border-[#3b82f6] focus:outline-none"
                />
              </div>

              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <span className="text-xs font-medium text-slate-300">Server Software</span>
                  {modpack?.detected && (modpack.type || modpack.warning) && (
                    <span className="text-xs text-[#eab308]">
                      {modpack.type ? 'Locked from modpack manifest.json' : 'Unsupported loader detected'}
                    </span>
                  )}
                </div>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  {SOFTWARE_OPTIONS.map((opt) => {
                    const selected = type === opt.id;
                    const disabled = Boolean(modpack?.detected && modpack.type);
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        disabled={disabled}
                        onClick={() => setType(opt.id)}
                        className={`rounded-xl border px-4 py-3 text-left transition-colors ${
                          selected
                            ? 'border-[#3b82f6] bg-[#3b82f6]/10'
                            : 'border-[#2c313c] bg-[#14171e] hover:border-[#39404f]'
                        } ${disabled ? 'cursor-not-allowed opacity-60' : ''}`}
                      >
                        <div className="flex items-center justify-between">
                          <span className="text-sm font-semibold text-white">{opt.title}</span>
                          {opt.recommended && (
                            <span className="text-[11px] font-medium text-[#22c55e]">Recommended</span>
                          )}
                        </div>
                        <div className="mt-0.5 text-xs text-slate-400">{opt.subtitle}</div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="srv-version" className="mb-1.5 flex items-center justify-between text-xs font-medium text-slate-300">
                    <span>Minecraft Version</span>
                    <span className="text-[11px] text-slate-500">
                      {loadingVersions ? 'Loading...' : versionsSource === 'fallback' ? 'Offline list' : 'Official API'}
                    </span>
                  </label>
                  <select
                    id="srv-version"
                    value={version}
                    disabled={loadingVersions || Boolean(modpack?.detected && modpack.version)}
                    onChange={(e) => setVersion(e.target.value)}
                    className="w-full rounded-xl border border-[#2c313c] bg-[#14171e] px-3.5 py-2.5 text-sm text-white focus:border-[#3b82f6] focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {modpack?.detected && modpack.version && !versions.some((v) => v.id === modpack.version) && (
                      <option value={modpack.version}>{modpack.version} (Modpack)</option>
                    )}
                    {versions.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <div className="mb-1.5 text-xs font-medium text-slate-300">Auto-detected Java Runtime</div>
                  <div className="flex h-[42px] items-center gap-2 rounded-xl border border-[#2c313c] bg-[#14171e] px-3.5 text-sm font-medium text-[#60a5fa]">
                    <Sparkles size={15} className="shrink-0" />
                    <span className="truncate">{detectedJavaLabel}</span>
                  </div>
                </div>
              </div>

              {(type === 'FORGE' || type === 'NEOFORGE') && (
                <div>
                  <label htmlFor="srv-loader-version" className="mb-1.5 flex items-center justify-between text-xs font-medium text-slate-300">
                    <span>{type === 'FORGE' ? 'Forge Version' : 'NeoForge Version'}</span>
                    <span className="text-[11px] text-slate-500">
                      {loadingLoaderVersions
                        ? 'Loading builds...'
                        : loaderVersions.length > 0
                          ? `${loaderVersions.length} builds · ${loaderVersionsSource === 'live' ? 'Maven API' : 'Fallback'}`
                          : 'Auto-resolve'}
                    </span>
                  </label>
                  <select
                    id="srv-loader-version"
                    value={loaderVersion}
                    disabled={loadingLoaderVersions || Boolean(modpack?.detected && modpack.loaderVersion)}
                    onChange={(e) => setLoaderVersion(e.target.value)}
                    className="w-full rounded-xl border border-[#2c313c] bg-[#14171e] px-3.5 py-2.5 font-mono text-sm text-white focus:border-[#3b82f6] focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {loaderVersion && !loaderVersions.some((lv) => lv.id === loaderVersion) && (
                      <option value={loaderVersion}>{loaderVersion} (Modpack)</option>
                    )}
                    {loaderVersions.length === 0 && !loaderVersion && (
                      <option value="">
                        {loadingLoaderVersions ? 'Loading available builds...' : 'Automatic (Recommended / Latest)'}
                      </option>
                    )}
                    {loaderVersions.map((lv) => (
                      <option key={lv.id} value={lv.id}>
                        {lv.label}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label htmlFor="srv-motd" className="mb-1.5 block text-xs font-medium text-slate-300">
                  MOTD (Server Description)
                </label>
                <input
                  id="srv-motd"
                  type="text"
                  maxLength={120}
                  value={motd}
                  onChange={(e) => setMotd(e.target.value)}
                  placeholder="Welcome to our Minecraft server!"
                  className="w-full rounded-xl border border-[#2c313c] bg-[#14171e] px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:border-[#3b82f6] focus:outline-none"
                />
              </div>

              {/* Modpack Zip Import */}
              <div className="rounded-xl border border-dashed border-[#39404f] bg-[#14171e]/70 p-4">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".zip"
                  onChange={handleModpackUpload}
                  className="hidden"
                />
                {modpack ? (
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-3">
                      <Archive size={19} className="shrink-0 text-[#22c55e]" />
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-white">{modpack.filename}</p>
                        <p className={`text-xs ${modpack.warning ? 'text-amber-300' : 'text-slate-400'}`}>
                          {modpack.warning
                            ? modpack.warning
                            : modpack.detected
                              ? `Detected ${modpack.type || 'Custom'} ${modpack.version || ''} from manifest.json`
                              : 'Ready to extract into server directory'}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        discardStagedModpack(modpack.importToken);
                        setModpack(null);
                        if (fileInputRef.current) fileInputRef.current.value = '';
                      }}
                      className="rounded-lg border border-[#2c313c] px-2.5 py-1 text-xs text-slate-300 hover:text-white"
                    >
                      Remove
                    </button>
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <Upload size={18} className="shrink-0 text-slate-400" />
                      <div>
                        <p className="text-sm font-medium text-slate-200">Import Modpack (.zip)</p>
                        <p className="text-xs text-slate-400">Optional CurseForge server pack with manifest.json auto-detection</p>
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={uploadingModpack}
                      onClick={() => fileInputRef.current?.click()}
                      className="rounded-lg border border-[#2c313c] bg-[#1e2129] px-3.5 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:bg-[#232732] disabled:opacity-50"
                    >
                      {uploadingModpack ? 'Inspecting...' : 'Choose .zip'}
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="space-y-6">
              {/* RAM Slider */}
              <div>
                <div className="mb-2.5 flex items-center justify-between">
                  <div className="flex items-center gap-2 text-sm font-medium text-slate-200">
                    <HardDrive size={16} className="text-slate-400" />
                    <span>Allocated Memory (RAM Limit)</span>
                  </div>
                  <span className="font-mono text-sm font-semibold text-[#60a5fa] tabular-nums">
                    {memoryMb} MB ({(memoryMb / 1024).toFixed(1)} GB)
                  </span>
                </div>
                <input
                  type="range"
                  min={1024}
                  max={maxRam}
                  step={512}
                  value={Math.min(memoryMb, maxRam)}
                  onChange={(e) => setMemoryMb(Number.parseInt(e.target.value, 10))}
                  className="mc-slider"
                />
                <div className="mt-2 flex items-center justify-between text-xs text-slate-500 tabular-nums">
                  <span>1024 MB</span>
                  <span>Already allocated: {formatMb(allocatedRam)}</span>
                  <span>Docker max: {formatMb(maxRam)}</span>
                </div>
                {effectiveHost?.isWsl && (
                  <div className="mt-3 rounded-xl border border-[#3b82f6]/30 bg-[#3b82f6]/10 px-3.5 py-2.5 text-xs leading-relaxed text-blue-200">
                    <strong className="font-semibold text-white">Docker Desktop / WSL2 detected:</strong> WSL2 caps container RAM to 50% of Windows RAM by default (~8 GB on a 16 GB PC). To expose more RAM or CPUs to Docker, edit{' '}
                    <code className="font-mono text-white">%UserProfile%\.wslconfig</code> (e.g.{' '}
                    <code className="font-mono text-white">memory=12GB</code>,{' '}
                    <code className="font-mono text-white">processors=12</code>) and run{' '}
                    <code className="font-mono text-white">wsl --shutdown</code>.
                  </div>
                )}
                {willOvercommit && (
                  <div className="mt-3 flex items-center gap-2 rounded-xl border border-[#eab308]/35 bg-[#eab308]/10 px-3.5 py-2 text-xs text-amber-200">
                    <AlertTriangle size={15} className="shrink-0 text-[#eab308]" />
                    <span>
                      Total allocated RAM ({formatMb(allocatedRam + memoryMb)}) exceeds Docker available RAM ({formatMb(maxRam)}).
                    </span>
                  </div>
                )}
              </div>

              {/* CPU Slider */}
              <div>
                <div className="mb-2.5 flex items-center justify-between">
                  <div className="flex items-center gap-2 text-sm font-medium text-slate-200">
                    <Cpu size={16} className="text-slate-400" />
                    <span>CPU Cores Allocation</span>
                  </div>
                  <span className="font-mono text-sm font-semibold text-[#818cf8] tabular-nums">
                    {cpuCores.toFixed(1)} Cores
                  </span>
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
                <div className="mt-2 flex items-center justify-between text-xs text-slate-500 tabular-nums">
                  <span>0.5 Core</span>
                  <span>NanoCpus limit applied</span>
                  <span>Host max: {maxCpu} Cores</span>
                </div>
              </div>

              {/* Port Allocation Box */}
              <div className="rounded-xl border border-[#2c313c] bg-[#14171e] p-4">
                <div className="flex items-center justify-between gap-4">
                  <div className="flex items-center gap-3">
                    <Network size={18} className="text-[#22c55e]" />
                    <div>
                      <p className="text-sm font-medium text-white">Automatic Port Allocation</p>
                      <p className="text-xs text-slate-400">
                        {autoPort ? 'Next conflict-free port reserved automatically' : 'Specify a custom host port and verify availability'}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-3">
                    {autoPort && (
                      <span className="rounded-lg border border-[#22c55e]/35 bg-[#22c55e]/10 px-2.5 py-1 font-mono text-xs font-semibold text-[#4ade80] tabular-nums">
                        :{suggestedPort}
                      </span>
                    )}
                    <button
                      type="button"
                      role="switch"
                      aria-checked={autoPort}
                      onClick={() => {
                        setAutoPort((v) => !v);
                        setPortCheck(null);
                      }}
                      className={`relative h-6 w-11 rounded-full transition-colors ${autoPort ? 'bg-[#22c55e]' : 'bg-[#2c313c]'}`}
                    >
                      <span
                        className={`absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-white transition-transform ${
                          autoPort ? 'translate-x-5' : 'translate-x-0'
                        }`}
                      />
                    </button>
                  </div>
                </div>

                {!autoPort && (
                  <div className="mt-4 border-t border-[#2c313c] pt-4">
                    <div className="flex items-center gap-2.5">
                      <input
                        type="number"
                        min={1024}
                        max={65535}
                        value={manualPort}
                        onChange={(e) => {
                          setManualPort(e.target.value);
                          setPortCheck(null);
                        }}
                        placeholder="25565"
                        className="w-36 rounded-lg border border-[#2c313c] bg-[#1e2129] px-3 py-2 font-mono text-sm text-white tabular-nums focus:border-[#3b82f6] focus:outline-none"
                      />
                      <button
                        type="button"
                        disabled={checkingPort}
                        onClick={() => void handleCheckPort()}
                        className="rounded-lg bg-[#3b82f6] px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-[#2563eb] disabled:opacity-50"
                      >
                        {checkingPort ? 'Checking...' : 'Check'}
                      </button>

                      {portCheck && portCheck.port === Number.parseInt(manualPort, 10) && (
                        <div
                          className={`flex items-center gap-1.5 text-xs font-medium ${
                            portCheck.available ? 'text-[#22c55e]' : 'text-[#ef4444]'
                          }`}
                        >
                          {portCheck.available ? (
                            <>
                              <CheckCircle2 size={15} /> Port available
                            </>
                          ) : (
                            <>
                              <XCircle size={15} /> Port occupied
                            </>
                          )}
                        </div>
                      )}
                    </div>

                    {portCheck && !portCheck.available && (
                      <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-red-300">
                        <span>{portCheck.reason}</span>
                        {portCheck.suggestedPort && (
                          <button
                            type="button"
                            onClick={() => {
                              setManualPort(String(portCheck.suggestedPort));
                              setPortCheck({port: portCheck.suggestedPort!, available: true});
                            }}
                            className="font-medium text-[#60a5fa] underline-offset-2 hover:underline"
                          >
                            Use free port :{portCheck.suggestedPort}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}

          {step === 3 && (
            <div className="space-y-5">
              <div className="rounded-xl border border-[#2c313c] bg-[#14171e] p-5">
                <h3 className="text-sm font-semibold text-white">Configuration Summary</h3>
                <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <div className="text-xs text-slate-400">Server Name</div>
                    <div className="mt-0.5 text-sm font-medium text-white">{name}</div>
                  </div>
                  <div>
                    <div className="text-xs text-slate-400">Software & Version</div>
                    <div className="mt-0.5 text-sm font-medium text-white">
                      {formatServerTypeLabel(type)} {version}
                      {(type === 'FORGE' || type === 'NEOFORGE') && loaderVersion ? (
                        <span className="ml-1.5 font-mono text-xs text-[#60a5fa]">({loaderVersion})</span>
                      ) : null}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-slate-400">Assigned Port</div>
                    <div className="mt-0.5 font-mono text-sm font-medium text-[#4ade80] tabular-nums">
                      {publicHost}:{activePort}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-slate-400">Resources</div>
                    <div className="mt-0.5 text-sm font-medium text-white tabular-nums">
                      {(memoryMb / 1024).toFixed(1)} GB RAM · {cpuCores.toFixed(1)} CPU
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-slate-400">Java Runtime</div>
                    <div className="mt-0.5 text-sm font-medium text-white">{detectedJavaLabel}</div>
                  </div>
                  {modpack && (
                    <div>
                      <div className="text-xs text-slate-400">Modpack Archive</div>
                      <div className="mt-0.5 truncate text-sm font-medium text-white">{modpack.filename}</div>
                    </div>
                  )}
                </div>
                <div className="mt-4 border-t border-[#2c313c] pt-3.5 text-xs text-slate-400">
                  Isolated Bind Mount Directory:{' '}
                  <span className="font-mono text-[#60a5fa]">{host?.dataDir || '/srv/minecraft/servers'}/[auto-id]/</span>
                </div>
              </div>

              <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-[#2c313c] bg-[#14171e] p-4 transition-colors hover:border-[#39404f]">
                <input
                  type="checkbox"
                  checked={acceptEula}
                  onChange={(e) => setAcceptEula(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-[#39404f] bg-[#1e2129] accent-[#22c55e]"
                />
                <span className="text-sm leading-snug text-slate-300">
                  I agree to the <strong className="font-semibold text-white">Minecraft End User License Agreement (EULA)</strong>.
                  McServerDashboard will set <code className="font-mono text-[#60a5fa]">EULA=TRUE</code> automatically.
                </span>
              </label>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between border-t border-[#2c313c] bg-[#181b22]/60 px-6 py-4">
          <button
            type="button"
            onClick={() => (step === 1 ? handleDismissWizard() : setStep((s) => (s - 1) as 1 | 2 | 3))}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#2c313c] bg-[#1e2129] px-4 py-2 text-sm font-medium text-slate-200 transition-colors hover:bg-[#232732]"
          >
            <ChevronLeft size={16} />
            {step === 1 ? 'Cancel' : 'Back'}
          </button>

          {step < 3 ? (
            <button
              type="button"
              disabled={checkingPort}
              onClick={() => void handleContinue()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#3b82f6] px-5 py-2 text-sm font-medium text-white transition-colors hover:bg-[#2563eb] disabled:opacity-50"
            >
              Continue
              <ChevronRight size={16} />
            </button>
          ) : (
            <button
              type="button"
              disabled={launching || !acceptEula}
              onClick={() => void handleLaunch()}
              className="inline-flex items-center gap-2 rounded-lg bg-[#22c55e] px-5 py-2 text-sm font-semibold text-white transition-colors hover:bg-[#16a34a] disabled:opacity-50"
            >
              <Server size={16} />
              {launching ? 'Deploying...' : 'Launch Server'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
