import {
  AlertCircle,
  Ban,
  ChevronLeft,
  ChevronRight,
  LogOut,
  RefreshCw,
  Search,
  Shield,
  ShieldCheck,
  ShieldOff,
  UserCheck,
  UserMinus,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import {useCallback, useEffect, useRef, useState} from 'react';
import {apiRequest, ApiError} from '../lib/api';
import type {PlayerActionType, PlayerEntry, PlayersResponse, PlayerTab, ServerSummary} from '../types';
import {useToast} from './ToastProvider';

interface PlayersViewProps {
  server: ServerSummary | null;
  canManage: boolean;
}

const USERNAME_RE = /^[a-zA-Z0-9_]{1,16}$/;

const AVATAR_TONES = [
  'bg-blue-500/15 text-blue-300 border-blue-500/30',
  'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  'bg-amber-500/15 text-amber-300 border-amber-500/30',
  'bg-cyan-500/15 text-cyan-300 border-cyan-500/30',
  'bg-rose-500/15 text-rose-300 border-rose-500/30',
  'bg-indigo-500/15 text-indigo-300 border-indigo-500/30',
  'bg-teal-500/15 text-teal-300 border-teal-500/30',
  'bg-orange-500/15 text-orange-300 border-orange-500/30',
];

function getAvatarTone(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = ((hash << 5) - hash + name.charCodeAt(i)) | 0;
  }
  return AVATAR_TONES[Math.abs(hash) % AVATAR_TONES.length];
}

function getInitials(name: string): string {
  const clean = name.replace(/[^a-zA-Z0-9]/g, '');
  return (clean.slice(0, 2) || '?').toUpperCase();
}

function formatShortUuid(uuid: string | null): string {
  if (!uuid) return 'UUID unavailable';
  if (uuid.length <= 16) return uuid;
  return `${uuid.slice(0, 8)}…${uuid.slice(-4)}`;
}

function formatDateCompact(iso: string | null): string {
  if (!iso) return '';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  return new Date(ms).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

function buildPageNumbers(current: number, total: number): Array<number | 'ellipsis-left' | 'ellipsis-right'> {
  if (total <= 7) {
    return Array.from({length: total}, (_, i) => i + 1);
  }
  const pages: Array<number | 'ellipsis-left' | 'ellipsis-right'> = [1];
  const start = Math.max(2, current - 1);
  const end = Math.min(total - 1, current + 1);
  if (start > 2) pages.push('ellipsis-left');
  for (let p = start; p <= end; p++) pages.push(p);
  if (end < total - 1) pages.push('ellipsis-right');
  pages.push(total);
  return pages;
}

const ACTION_LABELS: Record<PlayerActionType, string> = {
  op: 'Make Operator (OP)',
  deop: 'Remove Operator (De-OP)',
  kick: 'Kick Player',
  ban: 'Ban Player',
  pardon: 'Unban (Pardon)',
  'whitelist-add': 'Add to Whitelist',
  'whitelist-remove': 'Remove from Whitelist',
};

const ACTION_SUCCESS_VERB: Record<PlayerActionType, string> = {
  op: 'granted OP',
  deop: 'removed from OP',
  kick: 'kicked',
  ban: 'banned',
  pardon: 'unbanned',
  'whitelist-add': 'added to whitelist',
  'whitelist-remove': 'removed from whitelist',
};

const TAB_ITEMS: Array<{id: PlayerTab; label: string; countKey: keyof PlayersResponse['counts']}> = [
  {id: 'online', label: 'Online', countKey: 'online'},
  {id: 'all', label: 'All Known', countKey: 'all'},
  {id: 'ops', label: 'Operators', countKey: 'ops'},
  {id: 'banned', label: 'Banned', countKey: 'banned'},
  {id: 'whitelist', label: 'Whitelisted', countKey: 'whitelist'},
];

export function PlayersView({server, canManage}: PlayersViewProps) {
  const {notify} = useToast();

  const [tab, setTab] = useState<PlayerTab>('online');
  const [searchInput, setSearchInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [autoRefresh, setAutoRefresh] = useState(true);

  const [data, setData] = useState<PlayersResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [whitelistBusy, setWhitelistBusy] = useState(false);

  // Reason modal (Kick / Ban)
  const [reasonModal, setReasonModal] = useState<{
    action: 'kick' | 'ban';
    username: string;
    reason: string;
  } | null>(null);

  // Quick add / action by username modal
  const [manualModal, setManualModal] = useState<{
    username: string;
    action: PlayerActionType;
    reason: string;
  } | null>(null);

  const requestSeqRef = useRef(0);
  const serverId = server?.id ?? null;
  const serverStatus = server?.metrics.status ?? 'offline';

  // Reset filters when switching server
  useEffect(() => {
    setPage(1);
    setSearchInput('');
    setSearchQuery('');
    setData(null);
    setLoadError(null);
    setReasonModal(null);
    setManualModal(null);
  }, [serverId]);

  // Debounce search input
  useEffect(() => {
    const timer = setTimeout(() => {
      setSearchQuery(searchInput.trim());
      setPage(1);
    }, 200);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const loadPlayers = useCallback(
    async (silent = false) => {
      if (!serverId) return;
      const reqId = ++requestSeqRef.current;
      if (silent) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      setLoadError(null);
      try {
        const params = new URLSearchParams({
          tab,
          search: searchQuery,
          page: String(page),
          pageSize: String(pageSize),
        });
        const res = await apiRequest<PlayersResponse>(`/api/servers/${serverId}/players?${params.toString()}`);
        if (requestSeqRef.current !== reqId) return;
        setData(res);
        if (res.page !== page) {
          setPage(res.page);
        }
      } catch (err) {
        if (requestSeqRef.current !== reqId) return;
        const msg = err instanceof ApiError ? err.message : 'Failed to load players';
        setLoadError(msg);
      } finally {
        if (requestSeqRef.current === reqId) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [serverId, tab, searchQuery, page, pageSize]
  );

  useEffect(() => {
    void loadPlayers(false);
  }, [loadPlayers]);

  // Auto-refresh online players every 12 seconds when server is online
  useEffect(() => {
    if (!serverId || !autoRefresh || serverStatus !== 'online') return;
    if (reasonModal || manualModal) return;
    const interval = setInterval(() => {
      void loadPlayers(true);
    }, 12_000);
    return () => clearInterval(interval);
  }, [serverId, autoRefresh, serverStatus, reasonModal, manualModal, loadPlayers]);

  const executeAction = async (action: PlayerActionType, username: string, reason?: string) => {
    if (!serverId) return;
    const key = `${action}:${username.toLowerCase()}`;
    setBusyKey(key);
    try {
      const res = await apiRequest<{
        ok: boolean;
        action: PlayerActionType;
        username: string;
        output: string;
        usedFallback?: boolean;
      }>(`/api/servers/${serverId}/players/action`, {
        method: 'POST',
        body: JSON.stringify({
          action,
          username: username.trim(),
          reason: reason?.trim() || undefined,
        }),
      });
      if (res.usedFallback) {
        notify(`Command sent for ${username} via console pipe (RCON unavailable). Refresh shortly if needed.`, 'warning');
      } else {
        notify(`${username} ${ACTION_SUCCESS_VERB[action]}.`, 'success');
      }
      setReasonModal(null);
      setManualModal(null);
      await loadPlayers(true);
    } catch (err) {
      notify(err instanceof ApiError ? err.message : `Failed to ${action} ${username}`, 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const toggleWhitelistMode = async () => {
    if (!serverId || !data) return;
    setWhitelistBusy(true);
    const nextEnabled = !data.whitelistEnabled;
    try {
      await apiRequest(`/api/servers/${serverId}/players/whitelist-mode`, {
        method: 'POST',
        body: JSON.stringify({enabled: nextEnabled}),
      });
      notify(`Whitelist ${nextEnabled ? 'enabled' : 'disabled'}.`, 'success');
      await loadPlayers(true);
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Failed to toggle whitelist mode', 'error');
    } finally {
      setWhitelistBusy(false);
    }
  };

  if (!server) {
    return (
      <div className="flex min-h-[360px] flex-col items-center justify-center rounded-2xl border border-[#2c313c] bg-[#1e2129] p-10 text-center">
        <Users size={32} className="mb-3 text-slate-500" />
        <h2 className="text-base font-semibold text-white">No server selected</h2>
        <p className="mt-1 text-sm text-slate-400">Select or create a Minecraft server to view and manage players.</p>
      </div>
    );
  }

  const serverOnline = data ? data.serverOnline : serverStatus === 'online';
  const rconAvailable = data ? data.rconAvailable : false;
  const counts = data?.counts ?? {online: 0, all: 0, ops: 0, banned: 0, whitelist: 0};
  const maxPlayers = data?.maxPlayers ?? server.metrics.playersMax ?? 20;
  const total = data?.total ?? 0;
  const totalPages = data?.totalPages ?? 1;
  const currentPage = data?.page ?? page;
  const players = data?.players ?? [];
  const startIndex = total === 0 ? 0 : (currentPage - 1) * pageSize + 1;
  const endIndex = total === 0 ? 0 : Math.min(total, currentPage * pageSize);
  const pageItems = buildPageNumbers(currentPage, totalPages);

  const canRunLiveCommands = canManage && serverOnline;

  const emptyMessage = (() => {
    if (searchQuery) {
      return {
        title: `No players match "${searchQuery}"`,
        subtitle: 'Try a different username or UUID, or clear the search filter.',
      };
    }
    switch (tab) {
      case 'online':
        return serverOnline
          ? rconAvailable
            ? {
                title: 'No players currently online',
                subtitle: 'Players who join this server will appear here automatically.',
              }
            : {
                title: 'Live player list unavailable',
                subtitle: 'RCON did not respond. Switch to Operators, Banned, Whitelisted, or All Known to view saved lists.',
              }
          : {
              title: 'Server is offline',
              subtitle: 'Start the server to see connected players, or switch tabs to browse Operators, Banned, and Whitelisted players.',
            };
      case 'ops':
        return {
          title: 'No operators configured',
          subtitle: 'Promote a player to OP from the Online tab or using Manage Player.',
        };
      case 'banned':
        return {
          title: 'No banned players',
          subtitle: 'Players banned from this server will be listed here with their reason.',
        };
      case 'whitelist':
        return {
          title: 'Whitelist is empty',
          subtitle: 'Add players to the whitelist before turning whitelist enforcement on.',
        };
      case 'all':
        return {
          title: 'No known players yet',
          subtitle: 'Players appear here once they connect or are added to ops, bans, or whitelist.',
        };
    }
  })();

  const renderStatusText = (p: PlayerEntry) => {
    const tokens: Array<{label: string; className: string}> = [];
    if (p.online) tokens.push({label: 'Online', className: 'text-[#4ade80]'});
    else tokens.push({label: 'Offline', className: 'text-slate-500'});
    if (p.isOp) tokens.push({label: 'OP', className: 'text-[#facc15]'});
    if (p.isBanned) tokens.push({label: 'Banned', className: 'text-[#f87171]'});
    if (p.isWhitelisted) tokens.push({label: 'Whitelisted', className: 'text-[#60a5fa]'});

    return (
      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs font-medium">
        {tokens.map((tok, idx) => (
          <span key={tok.label} className="inline-flex items-center gap-1.5">
            {idx > 0 && <span className="text-slate-600">·</span>}
            <span className={tok.className}>{tok.label}</span>
          </span>
        ))}
      </div>
    );
  };

  const renderDetails = (p: PlayerEntry) => {
    if (p.isBanned) {
      return (
        <div className="max-w-[260px] truncate text-xs text-red-300/90" title={p.banReason || 'Banned'}>
          {p.banReason || 'Banned by operator'}
          {p.bannedAt ? <span className="ml-1.5 text-slate-500 tabular-nums">({formatDateCompact(p.bannedAt)})</span> : null}
        </div>
      );
    }
    if (p.isOp) {
      return (
        <span className="text-xs text-slate-300 tabular-nums">
          Level {p.opLevel ?? 4}
          {p.lastSeen ? <span className="ml-1.5 text-slate-500">· Seen {formatDateCompact(p.lastSeen)}</span> : null}
        </span>
      );
    }
    if (p.lastSeen) {
      return <span className="text-xs text-slate-400 tabular-nums">Last seen {formatDateCompact(p.lastSeen)}</span>;
    }
    return <span className="text-xs text-slate-500">—</span>;
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 className="truncate text-2xl font-bold tracking-tight text-white">Players: {server.name}</h1>
          <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-400 tabular-nums">
            <span>
              <strong className={serverOnline ? 'font-semibold text-[#4ade80]' : 'font-semibold text-slate-300'}>
                {counts.online}
              </strong>{' '}
              / {maxPlayers} online
            </span>
            <span className="text-slate-600">·</span>
            <span>{counts.ops} ops</span>
            <span className="text-slate-600">·</span>
            <span>{counts.banned} banned</span>
            <span className="text-slate-600">·</span>
            <span>{counts.whitelist} whitelisted</span>
            {data?.whitelistEnabled ? (
              <>
                <span className="text-slate-600">·</span>
                <span className="text-[#60a5fa]">Whitelist active</span>
              </>
            ) : null}
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={() => setAutoRefresh((v) => !v)}
            className={`inline-flex h-9 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              autoRefresh
                ? 'border-[#3b82f6]/40 bg-[#3b82f6]/10 text-[#60a5fa]'
                : 'border-[#2c313c] bg-[#1e2129] text-slate-400 hover:text-white'
            }`}
            title="Automatically refresh every 12s while server is online"
          >
            Auto-refresh: {autoRefresh ? 'ON' : 'OFF'}
          </button>

          <button
            type="button"
            onClick={() => void loadPlayers(true)}
            disabled={loading || refreshing}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#2c313c] bg-[#1e2129] px-3 text-xs font-medium text-slate-200 transition-colors hover:bg-[#232732] disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <RefreshCw size={14} className={refreshing ? 'animate-spin' : ''} />
            Refresh
          </button>

          {canManage && (
            <button
              type="button"
              onClick={() => setManualModal({username: '', action: 'op', reason: ''})}
              disabled={!serverOnline}
              title={serverOnline ? 'Run action for any Minecraft username' : 'Start server to execute player actions'}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#3b82f6] px-3.5 text-xs font-medium text-white transition-colors hover:bg-[#2563eb] disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <UserPlus size={14} />
              Manage Player
            </button>
          )}
        </div>
      </div>

      {/* Notices */}
      {!serverOnline && (
        <div className="flex items-start gap-2.5 rounded-xl border border-[#eab308]/30 bg-[#eab308]/10 px-4 py-2.5 text-xs text-amber-200">
          <AlertCircle size={15} className="mt-0.5 shrink-0 text-[#eab308]" />
          <span>
            Server is currently offline. Connected players and moderation actions require a running server, while saved Operators, Banned, Whitelisted, and Known lists remain viewable.
          </span>
        </div>
      )}

      {serverOnline && data && !data.rconAvailable && (
        <div className="flex items-start gap-2.5 rounded-xl border border-[#ef4444]/35 bg-[#ef4444]/10 px-4 py-2.5 text-xs text-red-200">
          <AlertCircle size={15} className="mt-0.5 shrink-0 text-[#ef4444]" />
          <span>
            RCON is not responding right now, so the live online player list could not be read. Saved lists from disk are still shown. Restart the server (or recreate its container in Server Config) if RCON remains unavailable.
          </span>
        </div>
      )}

      {loadError && (
        <div className="flex items-start gap-2.5 rounded-xl border border-[#ef4444]/35 bg-[#ef4444]/10 px-4 py-2.5 text-xs text-red-200">
          <AlertCircle size={15} className="mt-0.5 shrink-0 text-[#ef4444]" />
          <span>{loadError}</span>
        </div>
      )}

      {/* Main Single-Elevation Table Container */}
      <div className="overflow-hidden rounded-2xl border border-[#2c313c] bg-[#1e2129]">
        {/* Toolbar: Tabs + Search + Controls */}
        <div className="flex flex-col gap-3 border-b border-[#2c313c] p-4 lg:flex-row lg:items-center lg:justify-between">
          {/* Segmented filter tabs */}
          <div className="flex flex-wrap items-center gap-1 rounded-xl border border-[#2c313c] bg-[#14171e] p-1">
            {TAB_ITEMS.map((item) => {
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setTab(item.id);
                    setPage(1);
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                    active ? 'bg-[#3b82f6] text-white' : 'text-slate-400 hover:bg-white/5 hover:text-slate-100'
                  }`}
                >
                  <span>{item.label}</span>
                  <span
                    className={`tabular-nums text-[11px] ${active ? 'text-blue-100' : 'text-slate-500'}`}
                  >
                    {counts[item.countKey]}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Search */}
            <div className="relative min-w-[200px] flex-1 sm:flex-none">
              <Search size={14} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-slate-500" />
              <input
                type="text"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Search player or UUID..."
                className="h-9 w-full rounded-lg border border-[#2c313c] bg-[#14171e] pr-8 pl-8 text-xs text-white placeholder-slate-500 focus:border-[#3b82f6] focus:outline-none sm:w-[220px]"
              />
              {searchInput && (
                <button
                  type="button"
                  onClick={() => setSearchInput('')}
                  aria-label="Clear search"
                  className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 text-slate-500 hover:text-white"
                >
                  <X size={13} />
                </button>
              )}
            </div>

            {/* Whitelist mode toggle */}
            {canManage && data && (
              <button
                type="button"
                disabled={!serverOnline || whitelistBusy}
                onClick={() => void toggleWhitelistMode()}
                className={`inline-flex h-9 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap shrink-0 ${
                  data.whitelistEnabled
                    ? 'border-[#3b82f6]/40 bg-[#3b82f6]/10 text-[#60a5fa] hover:bg-[#3b82f6]/20'
                    : 'border-[#2c313c] bg-[#14171e] text-slate-300 hover:bg-[#232732]'
                }`}
                title="Toggle server whitelist enforcement (whitelist on/off)"
              >
                <ShieldCheck size={14} />
                Whitelist: {data.whitelistEnabled ? 'ON' : 'OFF'}
              </button>
            )}

            {/* Page size selector */}
            <select
              value={pageSize}
              onChange={(e) => {
                setPageSize(Number(e.target.value));
                setPage(1);
              }}
              aria-label="Players per page"
              className="h-9 rounded-lg border border-[#2c313c] bg-[#14171e] px-2.5 text-xs text-slate-200 focus:border-[#3b82f6] focus:outline-none tabular-nums"
            >
              <option value={10}>10 / page</option>
              <option value={20}>20 / page</option>
              <option value={50}>50 / page</option>
            </select>

            {/* Compact top pagination indicator */}
            {totalPages > 1 && (
              <div className="inline-flex items-center gap-1 rounded-lg border border-[#2c313c] bg-[#14171e] p-0.5">
                <button
                  type="button"
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  disabled={currentPage <= 1 || loading}
                  aria-label="Previous page"
                  className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-300 transition-colors hover:bg-white/5 hover:text-white disabled:cursor-not-allowed disabled:opacity-35"
                >
                  <ChevronLeft size={15} />
                </button>
                <span className="px-2 text-xs text-slate-300 tabular-nums whitespace-nowrap">
                  {currentPage} / {totalPages}
                </span>
                <button
                  type="button"
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  disabled={currentPage >= totalPages || loading}
                  aria-label="Next page"
                  className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-300 transition-colors hover:bg-white/5 hover:text-white disabled:cursor-not-allowed disabled:opacity-35"
                >
                  <ChevronRight size={15} />
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Table Body */}
        <div className="overflow-x-auto">
          <table className="w-full min-w-[700px] border-collapse text-left">
            <thead>
              <tr className="border-b border-[#2c313c] bg-[#181b22]/60 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                <th className="px-4 py-3">Player</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Details</th>
                {canManage && <th className="px-4 py-3 text-right">Actions</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-[#2c313c]/70">
              {loading && !data ? (
                Array.from({length: 5}).map((_, i) => (
                  <tr key={i} className="h-[58px]">
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-3">
                        <div className="h-8 w-8 animate-pulse rounded-lg bg-[#2c313c]/60" />
                        <div className="space-y-1.5">
                          <div className="h-3.5 w-28 animate-pulse rounded bg-[#2c313c]/60" />
                          <div className="h-2.5 w-20 animate-pulse rounded bg-[#2c313c]/40" />
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="h-3.5 w-20 animate-pulse rounded bg-[#2c313c]/50" />
                    </td>
                    <td className="px-4 py-3">
                      <div className="h-3.5 w-32 animate-pulse rounded bg-[#2c313c]/40" />
                    </td>
                    {canManage && (
                      <td className="px-4 py-3 text-right">
                        <div className="ml-auto h-7 w-40 animate-pulse rounded-lg bg-[#2c313c]/40" />
                      </td>
                    )}
                  </tr>
                ))
              ) : players.length === 0 ? (
                <tr>
                  <td colSpan={canManage ? 4 : 3} className="px-4 py-14 text-center">
                    <Users size={28} className="mx-auto mb-2.5 text-slate-600" />
                    <div className="text-sm font-medium text-slate-200">{emptyMessage.title}</div>
                    <p className="mx-auto mt-1 max-w-md text-xs text-slate-400">{emptyMessage.subtitle}</p>
                    {tab === 'online' && counts.all > 0 && !searchQuery && (
                      <button
                        type="button"
                        onClick={() => {
                          setTab('all');
                          setPage(1);
                        }}
                        className="mt-4 inline-flex items-center gap-1.5 rounded-lg border border-[#2c313c] bg-[#181b22] px-3.5 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:bg-[#232732]"
                      >
                        View All Known ({counts.all})
                      </button>
                    )}
                  </td>
                </tr>
              ) : (
                players.map((p) => {
                  const lower = p.name.toLowerCase();
                  const rowBusy = busyKey !== null && busyKey.endsWith(`:${lower}`);
                  return (
                    <tr key={lower} className="h-[58px] transition-colors hover:bg-white/[0.02]">
                      <td className="px-4 py-2.5">
                        <div className="flex items-center gap-3">
                          <div
                            className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border font-mono text-xs font-bold ${getAvatarTone(p.name)}`}
                          >
                            {getInitials(p.name)}
                          </div>
                          <div className="min-w-0">
                            <div className="truncate text-sm font-medium text-white">{p.name}</div>
                            <div className="truncate font-mono text-[11px] text-slate-500">
                              {formatShortUuid(p.uuid)}
                            </div>
                          </div>
                        </div>
                      </td>

                      <td className="px-4 py-2.5">{renderStatusText(p)}</td>

                      <td className="px-4 py-2.5">{renderDetails(p)}</td>

                      {canManage && (
                        <td className="px-4 py-2.5">
                          <div className="flex items-center justify-end gap-1.5">
                            {/* OP / De-OP */}
                            <button
                              type="button"
                              disabled={!canRunLiveCommands || rowBusy}
                              onClick={() => void executeAction(p.isOp ? 'deop' : 'op', p.name)}
                              title={p.isOp ? `Remove OP from ${p.name}` : `Grant OP to ${p.name}`}
                              className={`inline-flex h-7 items-center gap-1 rounded-md border px-2 text-[11px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap ${
                                p.isOp
                                  ? 'border-[#eab308]/35 bg-[#eab308]/10 text-[#facc15] hover:bg-[#eab308]/20'
                                  : 'border-[#2c313c] bg-[#181b22] text-slate-200 hover:border-[#eab308]/40 hover:text-[#facc15]'
                              }`}
                            >
                              {p.isOp ? <ShieldOff size={12} /> : <Shield size={12} />}
                              {p.isOp ? 'De-OP' : 'OP'}
                            </button>

                            {/* Whitelist add / remove */}
                            <button
                              type="button"
                              disabled={!canRunLiveCommands || rowBusy}
                              onClick={() =>
                                void executeAction(p.isWhitelisted ? 'whitelist-remove' : 'whitelist-add', p.name)
                              }
                              title={p.isWhitelisted ? `Remove ${p.name} from whitelist` : `Add ${p.name} to whitelist`}
                              className={`inline-flex h-7 items-center gap-1 rounded-md border px-2 text-[11px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap ${
                                p.isWhitelisted
                                  ? 'border-[#3b82f6]/35 bg-[#3b82f6]/10 text-[#60a5fa] hover:bg-[#3b82f6]/20'
                                  : 'border-[#2c313c] bg-[#181b22] text-slate-200 hover:border-[#3b82f6]/40 hover:text-[#60a5fa]'
                              }`}
                            >
                              {p.isWhitelisted ? <UserMinus size={12} /> : <UserPlus size={12} />}
                              {p.isWhitelisted ? 'Unwhitelist' : 'Whitelist'}
                            </button>

                            {/* Kick (online only) */}
                            {p.online && (
                              <button
                                type="button"
                                disabled={!canRunLiveCommands || rowBusy}
                                onClick={() => setReasonModal({action: 'kick', username: p.name, reason: ''})}
                                title={`Kick ${p.name}`}
                                className="inline-flex h-7 items-center gap-1 rounded-md border border-[#2c313c] bg-[#181b22] px-2 text-[11px] font-medium text-slate-200 transition-colors hover:border-[#eab308]/40 hover:text-[#facc15] disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap"
                              >
                                <LogOut size={12} />
                                Kick
                              </button>
                            )}

                            {/* Ban / Unban */}
                            {p.isBanned ? (
                              <button
                                type="button"
                                disabled={!canRunLiveCommands || rowBusy}
                                onClick={() => void executeAction('pardon', p.name)}
                                title={`Unban ${p.name}`}
                                className="inline-flex h-7 items-center gap-1 rounded-md border border-[#22c55e]/35 bg-[#22c55e]/10 px-2 text-[11px] font-medium text-[#4ade80] transition-colors hover:bg-[#22c55e]/20 disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap"
                              >
                                <UserCheck size={12} />
                                Unban
                              </button>
                            ) : (
                              <button
                                type="button"
                                disabled={!canRunLiveCommands || rowBusy}
                                onClick={() => setReasonModal({action: 'ban', username: p.name, reason: ''})}
                                title={`Ban ${p.name}`}
                                className="inline-flex h-7 items-center gap-1 rounded-md border border-[#ef4444]/30 bg-[#ef4444]/10 px-2 text-[11px] font-medium text-[#f87171] transition-colors hover:bg-[#ef4444]/20 disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap"
                              >
                                <Ban size={12} />
                                Ban
                              </button>
                            )}
                          </div>
                        </td>
                      )}
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Footer */}
        <div className="flex flex-col items-center justify-between gap-3 border-t border-[#2c313c] bg-[#181b22]/40 px-4 py-3 sm:flex-row">
          <div className="text-xs text-slate-400 tabular-nums">
            {total === 0 ? (
              '0 players'
            ) : (
              <>
                Showing <span className="font-medium text-slate-200">{startIndex}–{endIndex}</span> of{' '}
                <span className="font-medium text-slate-200">{total}</span> player{total === 1 ? '' : 's'}
              </>
            )}
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              disabled={currentPage <= 1 || loading}
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#2c313c] bg-[#1e2129] px-2.5 text-xs font-medium text-slate-200 transition-colors hover:bg-[#232732] disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap"
            >
              <ChevronLeft size={14} />
              Prev
            </button>

            <div className="flex items-center gap-1 px-1">
              {pageItems.map((item) =>
                typeof item === 'number' ? (
                  <button
                    key={item}
                    type="button"
                    onClick={() => setPage(item)}
                    disabled={loading}
                    aria-current={item === currentPage ? 'page' : undefined}
                    className={`inline-flex h-8 min-w-[32px] items-center justify-center rounded-lg border px-2 text-xs font-medium tabular-nums transition-colors ${
                      item === currentPage
                        ? 'border-[#3b82f6] bg-[#3b82f6] text-white'
                        : 'border-[#2c313c] bg-[#1e2129] text-slate-300 hover:bg-[#232732] hover:text-white'
                    }`}
                  >
                    {item}
                  </button>
                ) : (
                  <span key={item} className="px-1 text-xs text-slate-500">
                    …
                  </span>
                )
              )}
            </div>

            <button
              type="button"
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              disabled={currentPage >= totalPages || loading}
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#2c313c] bg-[#1e2129] px-2.5 text-xs font-medium text-slate-200 transition-colors hover:bg-[#232732] disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap"
            >
              Next
              <ChevronRight size={14} />
            </button>
          </div>
        </div>
      </div>

      {/* Kick / Ban Reason Modal */}
      {reasonModal && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/65 p-4 backdrop-blur-[2px]">
          <div className="animate-modal-in w-full max-w-md rounded-2xl border border-[#2c313c] bg-[#1e2129] p-6 shadow-2xl">
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-start gap-3">
                <div
                  className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border ${
                    reasonModal.action === 'ban'
                      ? 'border-[#ef4444]/30 bg-[#ef4444]/10 text-[#ef4444]'
                      : 'border-[#eab308]/30 bg-[#eab308]/10 text-[#eab308]'
                  }`}
                >
                  {reasonModal.action === 'ban' ? <Ban size={18} /> : <LogOut size={18} />}
                </div>
                <div>
                  <h3 className="text-base font-semibold text-white">
                    {reasonModal.action === 'ban' ? 'Ban' : 'Kick'} {reasonModal.username}?
                  </h3>
                  <p className="mt-1 text-xs text-slate-400">
                    {reasonModal.action === 'ban'
                      ? 'This disconnects the player and blocks them from rejoining until unbanned.'
                      : 'This immediately disconnects the player from the server.'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setReasonModal(null)}
                aria-label="Close modal"
                className="rounded-lg p-1.5 text-slate-400 hover:bg-white/5 hover:text-white"
              >
                <X size={18} />
              </button>
            </div>

            <div className="mt-4">
              <label htmlFor="player-action-reason" className="mb-1.5 block text-xs font-medium text-slate-300">
                Reason (optional)
              </label>
              <input
                id="player-action-reason"
                type="text"
                autoFocus
                maxLength={160}
                value={reasonModal.reason}
                onChange={(e) => setReasonModal({...reasonModal, reason: e.target.value})}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !busyKey) {
                    void executeAction(reasonModal.action, reasonModal.username, reasonModal.reason);
                  }
                }}
                placeholder={
                  reasonModal.action === 'ban' ? 'e.g. Griefing or breaking rules' : 'e.g. Please rejoin after restart'
                }
                className="h-10 w-full rounded-lg border border-[#2c313c] bg-[#14171e] px-3 text-sm text-white placeholder-slate-500 focus:border-[#3b82f6] focus:outline-none"
              />
            </div>

            <div className="mt-6 flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setReasonModal(null)}
                disabled={busyKey !== null}
                className="rounded-lg border border-[#2c313c] bg-[#181b22] px-4 py-2 text-sm font-medium text-slate-200 transition-colors hover:bg-[#232732] disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busyKey !== null}
                onClick={() => void executeAction(reasonModal.action, reasonModal.username, reasonModal.reason)}
                className={`rounded-lg px-4 py-2 text-sm font-medium text-white transition-colors disabled:opacity-50 ${
                  reasonModal.action === 'ban'
                    ? 'bg-[#ef4444] hover:bg-[#dc2626]'
                    : 'bg-[#eab308] text-slate-950 hover:bg-[#ca8a04]'
                }`}
              >
                {busyKey !== null
                  ? 'Working...'
                  : reasonModal.action === 'ban'
                    ? 'Ban Player'
                    : 'Kick Player'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Manual Player Action Modal */}
      {manualModal && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/65 p-4 backdrop-blur-[2px]">
          <div className="animate-modal-in w-full max-w-md rounded-2xl border border-[#2c313c] bg-[#1e2129] p-6 shadow-2xl">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h3 className="text-base font-semibold text-white">Manage Player</h3>
                <p className="mt-1 text-xs text-slate-400">
                  Run OP, whitelist, kick, ban, or unban for any Minecraft username — even if offline.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setManualModal(null)}
                aria-label="Close modal"
                className="rounded-lg p-1.5 text-slate-400 hover:bg-white/5 hover:text-white"
              >
                <X size={18} />
              </button>
            </div>

            <div className="mt-4 space-y-3.5">
              <div>
                <label htmlFor="manual-player-name" className="mb-1.5 block text-xs font-medium text-slate-300">
                  Minecraft Username
                </label>
                <input
                  id="manual-player-name"
                  type="text"
                  autoFocus
                  maxLength={16}
                  value={manualModal.username}
                  onChange={(e) => setManualModal({...manualModal, username: e.target.value})}
                  placeholder="e.g. Buc1o"
                  className="h-10 w-full rounded-lg border border-[#2c313c] bg-[#14171e] px-3 font-mono text-sm text-white placeholder-slate-500 focus:border-[#3b82f6] focus:outline-none"
                />
                {manualModal.username.trim().length > 0 && !USERNAME_RE.test(manualModal.username.trim()) && (
                  <p className="mt-1 text-[11px] text-[#f87171]">
                    Use 1–16 characters: letters, numbers, or underscores only.
                  </p>
                )}
              </div>

              <div>
                <label htmlFor="manual-player-action" className="mb-1.5 block text-xs font-medium text-slate-300">
                  Action
                </label>
                <select
                  id="manual-player-action"
                  value={manualModal.action}
                  onChange={(e) => setManualModal({...manualModal, action: e.target.value as PlayerActionType})}
                  className="h-10 w-full rounded-lg border border-[#2c313c] bg-[#14171e] px-3 text-sm text-white focus:border-[#3b82f6] focus:outline-none"
                >
                  {(Object.keys(ACTION_LABELS) as PlayerActionType[]).map((act) => (
                    <option key={act} value={act}>
                      {ACTION_LABELS[act]}
                    </option>
                  ))}
                </select>
              </div>

              {(manualModal.action === 'kick' || manualModal.action === 'ban') && (
                <div>
                  <label htmlFor="manual-player-reason" className="mb-1.5 block text-xs font-medium text-slate-300">
                    Reason (optional)
                  </label>
                  <input
                    id="manual-player-reason"
                    type="text"
                    maxLength={160}
                    value={manualModal.reason}
                    onChange={(e) => setManualModal({...manualModal, reason: e.target.value})}
                    placeholder="Reason shown to player"
                    className="h-10 w-full rounded-lg border border-[#2c313c] bg-[#14171e] px-3 text-sm text-white placeholder-slate-500 focus:border-[#3b82f6] focus:outline-none"
                  />
                </div>
              )}
            </div>

            <div className="mt-6 flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setManualModal(null)}
                disabled={busyKey !== null}
                className="rounded-lg border border-[#2c313c] bg-[#181b22] px-4 py-2 text-sm font-medium text-slate-200 transition-colors hover:bg-[#232732] disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busyKey !== null || !USERNAME_RE.test(manualModal.username.trim())}
                onClick={() =>
                  void executeAction(manualModal.action, manualModal.username.trim(), manualModal.reason)
                }
                className="rounded-lg bg-[#3b82f6] px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-[#2563eb] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {busyKey !== null ? 'Working...' : 'Run Action'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
