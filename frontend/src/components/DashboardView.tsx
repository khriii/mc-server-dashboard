import {
  Check,
  ChevronDown,
  Copy,
  Cpu,
  Crosshair,
  HardDrive,
  MoreHorizontal,
  Pencil,
  Play,
  Plus,
  Power,
  RefreshCw,
  RotateCw,
  Server,
  Skull,
  Square,
  Tag,
  Terminal,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import {useState} from 'react';
import {formatMb, formatUptime} from '../i18n';
import {copyToClipboard} from '../lib/api';
import type {HostResources, NavPage, ServerSummary} from '../types';
import {formatServerTypeLabel, ServerTypeIcon} from './ServerTypeIcon';
import {useToast} from './ToastProvider';

interface DashboardViewProps {
  servers: ServerSummary[];
  selectedServer: ServerSummary | null;
  host: HostResources | null;
  loading: boolean;
  onSelectServer: (id: string) => void;
  onNavigate: (page: NavPage) => void;
  onOpenCreate: () => void;
  onLifecycle: (serverId: string, action: 'start' | 'stop' | 'restart' | 'kill') => Promise<void>;
  onDeleteRequest: (server: ServerSummary) => void;
  onUpdateMotd: (serverId: string, motd: string) => Promise<void>;
  onRefresh: () => void;
}

type FilterMode = 'all' | 'online' | 'offline';

function MiniProgressBar({label, percent}: {label: string; percent: number}) {
  const clamped = Math.min(100, Math.max(0, percent));
  const barColor =
    clamped >= 85 ? 'bg-[#ef4444]' : clamped >= 65 ? 'bg-[#eab308]' : 'bg-[#22c55e]';

  return (
    <div className="min-w-[84px] flex-1">
      <div className="mb-1.5 flex items-center justify-between text-xs">
        <span className="text-slate-400">{label}</span>
        <span className="font-medium text-slate-200 tabular-nums">{Math.round(clamped)} %</span>
      </div>
      <div className="h-[3px] w-full overflow-hidden rounded-full bg-[#2c313c]">
        <div
          className={`h-full rounded-full transition-all duration-300 ${barColor}`}
          style={{width: `${clamped}%`}}
        />
      </div>
    </div>
  );
}

export function DashboardView({
  servers,
  selectedServer,
  host,
  loading,
  onSelectServer,
  onNavigate,
  onOpenCreate,
  onLifecycle,
  onDeleteRequest,
  onUpdateMotd,
  onRefresh,
}: DashboardViewProps) {
  const {notify} = useToast();
  const [filter, setFilter] = useState<FilterMode>('all');
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [powerMenuOpen, setPowerMenuOpen] = useState(false);
  const [editingMotd, setEditingMotd] = useState(false);
  const [motdDraft, setMotdDraft] = useState('');
  const [savingMotd, setSavingMotd] = useState(false);

  const filteredServers = servers.filter((srv) => {
    if (filter === 'online') return srv.metrics.status === 'online' || srv.metrics.status === 'starting';
    if (filter === 'offline') return srv.metrics.status === 'offline' || srv.metrics.status === 'error';
    return true;
  });

  const publicHost = host?.publicHost || 'localhost';

  async function handleCopy(text: string, label: string) {
    const ok = await copyToClipboard(text);
    notify(ok ? `${label} copied` : 'Could not copy to clipboard', ok ? 'success' : 'error');
  }

  async function saveMotd() {
    if (!selectedServer) return;
    setSavingMotd(true);
    try {
      await onUpdateMotd(selectedServer.id, motdDraft.trim());
      setEditingMotd(false);
    } finally {
      setSavingMotd(false);
    }
  }

  if (loading && servers.length === 0) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-[88px] animate-pulse rounded-2xl border border-[#2c313c] bg-[#1e2129]" />
          ))}
        </div>
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          <div className="h-[248px] animate-pulse rounded-2xl border border-[#2c313c] bg-[#1e2129]" />
          <div className="h-[248px] animate-pulse rounded-2xl border border-[#2c313c] bg-[#1e2129]" />
        </div>
        <div className="h-[240px] animate-pulse rounded-2xl border border-[#2c313c] bg-[#1e2129]" />
      </div>
    );
  }

  const runningCount = host?.runningCount ?? servers.filter((s) => s.metrics.status === 'online' || s.metrics.status === 'starting').length;
  const totalPlayers = host?.totalPlayersOnline ?? servers.reduce((acc, s) => acc + s.metrics.playersOnline, 0);
  const ramAllocated = host?.memoryAllocatedMb ?? servers.reduce((acc, s) => acc + s.memoryMb, 0);
  const ramTotal = host?.memoryTotalMb ?? 0;
  const overAllocated = ramTotal > 0 && ramAllocated > ramTotal;

  return (
    <div className="space-y-7" onClick={() => { setOpenMenuId(null); setPowerMenuOpen(false); }}>
      {/* Summary KPI strip */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <div className="flex items-center justify-between rounded-2xl border border-[#2c313c] bg-[#1e2129] px-5 py-4">
          <div>
            <p className="text-xs font-medium text-slate-400">Minecraft Servers</p>
            <p className="mt-1 text-2xl font-semibold text-white tabular-nums">
              {runningCount} <span className="text-sm font-normal text-slate-400">/ {servers.length} running</span>
            </p>
          </div>
          <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-[#2c313c] bg-[#181b22] text-[#3b82f6]">
            <Server size={18} strokeWidth={1.75} />
          </div>
        </div>

        <div className="flex items-center justify-between rounded-2xl border border-[#2c313c] bg-[#1e2129] px-5 py-4">
          <div>
            <p className="text-xs font-medium text-slate-400">Players Online</p>
            <p className="mt-1 text-2xl font-semibold text-[#22c55e] tabular-nums">{totalPlayers}</p>
          </div>
          <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-[#2c313c] bg-[#181b22] text-[#22c55e]">
            <Users size={18} strokeWidth={1.75} />
          </div>
        </div>

        <div className="flex items-center justify-between rounded-2xl border border-[#2c313c] bg-[#1e2129] px-5 py-4">
          <div>
            <p className="text-xs font-medium text-slate-400">RAM Allocated</p>
            <p className={`mt-1 text-2xl font-semibold tabular-nums ${overAllocated ? 'text-[#eab308]' : 'text-white'}`}>
              {formatMb(ramAllocated)}{' '}
              <span className="text-sm font-normal text-slate-400">/ {ramTotal ? formatMb(ramTotal) : '—'}</span>
            </p>
          </div>
          <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-[#2c313c] bg-[#181b22] text-[#3b82f6]">
            <HardDrive size={18} strokeWidth={1.75} />
          </div>
        </div>

        <div className="flex items-center justify-between rounded-2xl border border-[#2c313c] bg-[#1e2129] px-5 py-4">
          <div>
            <p className="text-xs font-medium text-slate-400">Host CPU Load</p>
            <p className="mt-1 text-2xl font-semibold text-white tabular-nums">
              {host ? `${host.hostCpuPercent.toFixed(1)}%` : '—'}
            </p>
          </div>
          <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-[#2c313c] bg-[#181b22] text-[#eab308]">
            <Cpu size={18} strokeWidth={1.75} />
          </div>
        </div>
      </div>

      {/* Empty state if zero servers */}
      {servers.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-2xl border border-[#2c313c] bg-[#1e2129] px-6 py-16 text-center">
          <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl border border-[#2c313c] bg-[#181b22] text-slate-400">
            <Server size={26} strokeWidth={1.6} />
          </div>
          <h2 className="text-lg font-semibold text-white">No servers yet</h2>
          <p className="mt-2 max-w-md text-sm text-slate-400">
            Create your first Minecraft server container to manage console logs, files, server.properties, and zip backups.
          </p>
          <button
            type="button"
            onClick={onOpenCreate}
            className="mt-6 inline-flex items-center gap-2 rounded-lg bg-[#22c55e] px-5 py-2.5 text-sm font-medium text-white transition-colors hover:bg-[#16a34a]"
          >
            <Plus size={16} />
            Create Your First Server
          </button>
        </div>
      ) : (
        <>
          {/* Two-column info cards matching hello.lets.game */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            {/* SERVER CARD */}
            <div>
              <h2 className="mb-3 text-[11px] font-semibold uppercase tracking-wider text-slate-400">Server</h2>
              <div className="rounded-2xl border border-[#2c313c] bg-[#1e2129]">
                {selectedServer ? (
                  <>
                    {/* Row 1: Name & MOTD */}
                    <div className="flex items-center justify-between gap-4 border-b border-[#2c313c] px-6 py-5">
                      <div className="flex min-w-0 flex-1 items-start gap-4">
                        <Tag size={20} strokeWidth={1.6} className="mt-1 shrink-0 text-slate-400" />
                        <div className="min-w-0 flex-1">
                          <div className="text-xs text-slate-400">
                            {selectedServer.name} · {formatServerTypeLabel(selectedServer.type)} {selectedServer.version}
                          </div>
                          {editingMotd ? (
                            <div className="mt-1.5 flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
                              <input
                                type="text"
                                value={motdDraft}
                                onChange={(e) => setMotdDraft(e.target.value)}
                                maxLength={120}
                                autoFocus
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') void saveMotd();
                                  if (e.key === 'Escape') setEditingMotd(false);
                                }}
                                className="w-full rounded-lg border border-[#3b82f6] bg-[#14171e] px-2.5 py-1 text-sm text-white focus:outline-none"
                              />
                              <button
                                type="button"
                                disabled={savingMotd}
                                onClick={() => void saveMotd()}
                                className="rounded-lg bg-[#22c55e] p-1.5 text-white hover:bg-[#16a34a]"
                                aria-label="Save MOTD"
                              >
                                <Check size={14} />
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditingMotd(false)}
                                className="rounded-lg border border-[#2c313c] p-1.5 text-slate-400 hover:text-white"
                                aria-label="Cancel MOTD edit"
                              >
                                <X size={14} />
                              </button>
                            </div>
                          ) : (
                            <div className="mt-0.5 truncate text-[15px] font-medium text-white">
                              {selectedServer.motd || 'A Minecraft Server'}
                            </div>
                          )}
                        </div>
                      </div>
                      {!editingMotd && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setMotdDraft(selectedServer.motd);
                            setEditingMotd(true);
                          }}
                          title="Edit MOTD"
                          aria-label="Edit MOTD"
                          className="rounded-lg p-2 text-slate-400 transition-colors hover:bg-white/5 hover:text-white"
                        >
                          <Pencil size={17} strokeWidth={1.6} />
                        </button>
                      )}
                    </div>

                    {/* Row 2: IP Address */}
                    <div className="flex items-center justify-between gap-4 border-b border-[#2c313c] px-6 py-5">
                      <div className="flex min-w-0 items-center gap-4">
                        <Crosshair size={20} strokeWidth={1.6} className="shrink-0 text-slate-400" />
                        <div className="min-w-0">
                          <div className="text-xs text-slate-400">Address</div>
                          <div className="mt-0.5 truncate font-mono text-[15px] font-medium text-white tabular-nums">
                            {publicHost}:{selectedServer.port}
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleCopy(`${publicHost}:${selectedServer.port}`, 'Server address')}
                        title="Copy address"
                        aria-label="Copy server address"
                        className="rounded-lg p-2 text-slate-400 transition-colors hover:bg-white/5 hover:text-white"
                      >
                        <Copy size={17} strokeWidth={1.6} />
                      </button>
                    </div>

                    {/* Row 3: Power */}
                    <div className="relative flex items-center justify-between gap-4 px-6 py-5">
                      <div className="flex items-center gap-4">
                        <Power
                          size={20}
                          strokeWidth={1.6}
                          className={
                            selectedServer.metrics.status === 'online'
                              ? 'text-[#22c55e]'
                              : selectedServer.metrics.status === 'starting' || selectedServer.metrics.status === 'stopping'
                                ? 'text-[#eab308]'
                                : 'text-slate-400'
                          }
                        />
                        <div>
                          <div className="text-xs text-slate-400">Power</div>
                          <div className="mt-0.5 flex items-center gap-2 text-[15px] font-medium text-white capitalize">
                            <span>{selectedServer.metrics.status}</span>
                            {selectedServer.metrics.status === 'online' && (
                              <span className="text-xs font-normal text-slate-400 tabular-nums">
                                · Up {formatUptime(selectedServer.metrics.uptimeSeconds)}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="relative" onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          onClick={() => setPowerMenuOpen((v) => !v)}
                          aria-label="Power actions"
                          className="rounded-lg p-2 text-slate-400 transition-colors hover:bg-white/5 hover:text-white"
                        >
                          <ChevronDown size={18} strokeWidth={1.6} />
                        </button>
                        {powerMenuOpen && (
                          <div className="absolute right-0 bottom-full z-20 mb-2 w-48 rounded-xl border border-[#2c313c] bg-[#181b22] p-1.5 shadow-2xl">
                            <button
                              type="button"
                              disabled={selectedServer.metrics.status === 'online' || selectedServer.metrics.status === 'starting'}
                              onClick={() => {
                                setPowerMenuOpen(false);
                                void onLifecycle(selectedServer.id, 'start');
                              }}
                              className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm text-[#22c55e] hover:bg-white/5 disabled:opacity-40"
                            >
                              <Play size={14} /> Start Server
                            </button>
                            <button
                              type="button"
                              disabled={selectedServer.metrics.status === 'offline'}
                              onClick={() => {
                                setPowerMenuOpen(false);
                                void onLifecycle(selectedServer.id, 'restart');
                              }}
                              className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm text-slate-200 hover:bg-white/5 disabled:opacity-40"
                            >
                              <RotateCw size={14} /> Restart
                            </button>
                            <button
                              type="button"
                              disabled={selectedServer.metrics.status === 'offline'}
                              onClick={() => {
                                setPowerMenuOpen(false);
                                void onLifecycle(selectedServer.id, 'stop');
                              }}
                              className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm text-[#eab308] hover:bg-white/5 disabled:opacity-40"
                            >
                              <Square size={14} /> Stop (Graceful)
                            </button>
                            <button
                              type="button"
                              disabled={selectedServer.metrics.status === 'offline'}
                              onClick={() => {
                                setPowerMenuOpen(false);
                                void onLifecycle(selectedServer.id, 'kill');
                              }}
                              className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm text-[#ef4444] hover:bg-white/5 disabled:opacity-40"
                            >
                              <Skull size={14} /> Force Kill
                            </button>
                            <div className="my-1 border-t border-[#2c313c]" />
                            <button
                              type="button"
                              onClick={() => {
                                setPowerMenuOpen(false);
                                onNavigate('console');
                              }}
                              className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm text-slate-200 hover:bg-white/5"
                            >
                              <Terminal size={14} /> Open Console
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setPowerMenuOpen(false);
                                onDeleteRequest(selectedServer);
                              }}
                              className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm text-[#ef4444] hover:bg-white/5"
                            >
                              <Trash2 size={14} /> Delete Server
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  </>
                ) : (
                  <div className="p-8 text-center text-sm text-slate-400">Select a server from the top bar.</div>
                )}
              </div>
            </div>

            {/* HOST CARD */}
            <div>
              <h2 className="mb-3 text-[11px] font-semibold uppercase tracking-wider text-slate-400">Host</h2>
              <div className="rounded-2xl border border-[#2c313c] bg-[#1e2129]">
                <div className="flex items-center justify-between gap-4 border-b border-[#2c313c] px-6 py-5">
                  <div className="flex items-center gap-4">
                    <Cpu size={20} strokeWidth={1.6} className="shrink-0 text-slate-400" />
                    <div>
                      <div className="text-xs text-slate-400">Hardware Capacity</div>
                      <div className="mt-0.5 text-[15px] font-medium text-white tabular-nums">
                        {host ? `${formatMb(host.memoryTotalMb)} RAM · ${host.cpuCoresTotal} CPU Cores` : 'Loading...'}
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={onRefresh}
                    title="Refresh host metrics"
                    aria-label="Refresh host metrics"
                    className="rounded-lg p-2 text-slate-400 transition-colors hover:bg-white/5 hover:text-white"
                  >
                    <RefreshCw size={17} strokeWidth={1.6} />
                  </button>
                </div>

                <div className="flex items-center justify-between gap-4 border-b border-[#2c313c] px-6 py-5">
                  <div className="flex min-w-0 items-center gap-4">
                    <HardDrive size={20} strokeWidth={1.6} className="shrink-0 text-slate-400" />
                    <div className="min-w-0">
                      <div className="text-xs text-slate-400">Bind-Mount Root</div>
                      <div className="mt-0.5 truncate font-mono text-[14px] font-medium text-white">
                        {selectedServer ? `${host?.dataDir || '/srv/minecraft/servers'}/${selectedServer.id}` : host?.dataDir || '—'}
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      void handleCopy(
                        selectedServer ? `${host?.dataDir || '/srv/minecraft/servers'}/${selectedServer.id}` : host?.dataDir || '',
                        'Data directory'
                      )
                    }
                    title="Copy path"
                    aria-label="Copy data path"
                    className="rounded-lg p-2 text-slate-400 transition-colors hover:bg-white/5 hover:text-white"
                  >
                    <Copy size={17} strokeWidth={1.6} />
                  </button>
                </div>

                <div className="flex items-center justify-between gap-4 px-6 py-5">
                  <div className="flex items-center gap-4">
                    <Server size={20} strokeWidth={1.6} className="shrink-0 text-slate-400" />
                    <div>
                      <div className="text-xs text-slate-400">Container Runtime</div>
                      <div className="mt-0.5 text-[15px] font-medium text-white">
                        {host?.demoMode
                          ? 'Simulated (DEMO_MODE)'
                          : host?.dockerConnected
                            ? 'Docker Socket Connected'
                            : 'Docker Unreachable'}
                      </div>
                    </div>
                  </div>
                  <span
                    className={`rounded-md border px-2.5 py-1 text-xs font-medium ${
                      host?.demoMode
                        ? 'border-[#eab308]/40 text-[#eab308]'
                        : host?.dockerConnected
                          ? 'border-[#22c55e]/40 text-[#22c55e]'
                          : 'border-[#ef4444]/40 text-[#ef4444]'
                    }`}
                  >
                    {host?.demoMode ? 'Demo' : host?.dockerConnected ? 'Ready' : 'Offline'}
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* SERVICES LIST matching hello.lets.game */}
          <div>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Services</h2>
              <div className="flex items-center gap-1 rounded-lg border border-[#2c313c] bg-[#1e2129] p-1">
                {(['all', 'online', 'offline'] as FilterMode[]).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => setFilter(mode)}
                    className={`whitespace-nowrap rounded-md px-3 py-1 text-xs font-medium capitalize transition-colors ${
                      filter === mode ? 'bg-[#2c313c] text-white' : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {mode}
                    {mode === 'all' && ` (${servers.length})`}
                    {mode === 'online' && ` (${runningCount})`}
                    {mode === 'offline' && ` (${Math.max(0, servers.length - runningCount)})`}
                  </button>
                ))}
              </div>
            </div>

            <div className="overflow-visible rounded-2xl border border-[#2c313c] bg-[#1e2129]">
              {filteredServers.length === 0 ? (
                <div className="px-6 py-10 text-center text-sm text-slate-400">
                  No servers match the &ldquo;{filter}&rdquo; filter.
                </div>
              ) : (
                filteredServers.map((srv, idx) => {
                  const isOnline = srv.metrics.status === 'online';
                  const isStarting = srv.metrics.status === 'starting';
                  const isSelected = selectedServer?.id === srv.id;
                  const menuOpen = openMenuId === srv.id;

                  return (
                    <div
                      key={srv.id}
                      onClick={() => onSelectServer(srv.id)}
                      className={`flex cursor-pointer flex-col gap-4 px-6 py-5 transition-colors hover:bg-[#232732]/65 lg:flex-row lg:items-center lg:gap-6 ${
                        idx < filteredServers.length - 1 ? 'border-b border-[#2c313c]' : ''
                      } ${isSelected ? 'bg-[#232732]/35' : ''}`}
                    >
                      {/* Icon + Name */}
                      <div className="flex min-w-[210px] items-center gap-3.5 lg:w-[23%]">
                        <ServerTypeIcon type={srv.type} status={srv.metrics.status} size="md" showDot />
                        <div className="min-w-0">
                          <div className="truncate text-[15px] font-medium text-white">{srv.name}</div>
                          <div className="truncate text-xs text-slate-400">
                            {formatServerTypeLabel(srv.type)} {srv.version} · :{srv.port}
                          </div>
                        </div>
                      </div>

                      {/* Outlined green status/players dropdown button */}
                      <div className="relative shrink-0" onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          onClick={() => setOpenMenuId(menuOpen ? null : srv.id)}
                          className={`inline-flex min-w-[116px] items-center justify-between gap-2 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                            isOnline
                              ? 'border-[#22c55e]/60 bg-[#22c55e]/5 text-[#4ade80] hover:bg-[#22c55e]/15'
                              : isStarting
                                ? 'border-[#eab308]/60 bg-[#eab308]/5 text-[#facc15] hover:bg-[#eab308]/15'
                                : 'border-[#39404f] bg-[#181b22] text-slate-300 hover:bg-[#232732]'
                          }`}
                        >
                          <span className="tabular-nums">
                            {isOnline
                              ? srv.metrics.playersOnline > 0
                                ? `${srv.metrics.playersOnline} Players`
                                : 'Online'
                              : isStarting
                                ? 'Starting'
                                : 'Offline'}
                          </span>
                          <ChevronDown size={14} />
                        </button>

                        {menuOpen && (
                          <div className="absolute top-full left-0 z-30 mt-1.5 w-44 rounded-xl border border-[#2c313c] bg-[#181b22] p-1.5 shadow-2xl">
                            <button
                              type="button"
                              disabled={isOnline || isStarting}
                              onClick={() => {
                                setOpenMenuId(null);
                                void onLifecycle(srv.id, 'start');
                              }}
                              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-[#22c55e] hover:bg-white/5 disabled:opacity-40"
                            >
                              <Play size={13} /> Start
                            </button>
                            <button
                              type="button"
                              disabled={!isOnline && !isStarting}
                              onClick={() => {
                                setOpenMenuId(null);
                                void onLifecycle(srv.id, 'restart');
                              }}
                              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-slate-200 hover:bg-white/5 disabled:opacity-40"
                            >
                              <RotateCw size={13} /> Restart
                            </button>
                            <button
                              type="button"
                              disabled={!isOnline && !isStarting}
                              onClick={() => {
                                setOpenMenuId(null);
                                void onLifecycle(srv.id, 'stop');
                              }}
                              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-[#eab308] hover:bg-white/5 disabled:opacity-40"
                            >
                              <Square size={13} /> Stop
                            </button>
                            <button
                              type="button"
                              disabled={!isOnline && !isStarting}
                              onClick={() => {
                                setOpenMenuId(null);
                                void onLifecycle(srv.id, 'kill');
                              }}
                              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-[#ef4444] hover:bg-white/5 disabled:opacity-40"
                            >
                              <Skull size={13} /> Kill
                            </button>
                            <div className="my-1 border-t border-[#2c313c]" />
                            <button
                              type="button"
                              onClick={() => {
                                setOpenMenuId(null);
                                onSelectServer(srv.id);
                                onNavigate('console');
                              }}
                              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-slate-200 hover:bg-white/5"
                            >
                              <Terminal size={13} /> Console
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setOpenMenuId(null);
                                onDeleteRequest(srv);
                              }}
                              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-[#ef4444] hover:bg-white/5"
                            >
                              <Trash2 size={13} /> Delete
                            </button>
                          </div>
                        )}
                      </div>

                      {/* Three thin progress bars matching hello.lets.game */}
                      <div className="grid flex-1 grid-cols-3 gap-5 sm:gap-7">
                        <MiniProgressBar label="CPU" percent={srv.metrics.cpuPercent} />
                        <MiniProgressBar label="Memory" percent={srv.metrics.memoryPercent} />
                        <MiniProgressBar label="Disk" percent={srv.metrics.diskPercent} />
                      </div>

                      {/* Quick Start / Stop button */}
                      <div className="flex shrink-0 items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                        {isOnline || isStarting ? (
                          <button
                            type="button"
                            onClick={() => void onLifecycle(srv.id, 'stop')}
                            title="Stop server"
                            aria-label={`Stop ${srv.name}`}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#ef4444]/35 bg-[#ef4444]/10 text-[#ef4444] transition-colors hover:bg-[#ef4444]/20"
                          >
                            <Square size={13} />
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => void onLifecycle(srv.id, 'start')}
                            title="Start server"
                            aria-label={`Start ${srv.name}`}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#22c55e]/35 bg-[#22c55e]/10 text-[#22c55e] transition-colors hover:bg-[#22c55e]/20"
                          >
                            <Play size={13} />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            onSelectServer(srv.id);
                            onNavigate('console');
                          }}
                          title="Open console"
                          aria-label={`Open console for ${srv.name}`}
                          className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#2c313c] bg-[#181b22] text-slate-300 transition-colors hover:bg-[#232732] hover:text-white"
                        >
                          <MoreHorizontal size={15} />
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
