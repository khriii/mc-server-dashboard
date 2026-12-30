import {
  AlertCircle,
  Archive,
  Check,
  ChevronDown,
  FolderOpen,
  LayoutDashboard,
  LogOut,
  Menu,
  Play,
  Plus,
  Search,
  Settings,
  Sliders,
  Terminal,
  Users,
  X,
} from 'lucide-react';
import {useCallback, useEffect, useRef, useState} from 'react';
import {io, type Socket} from 'socket.io-client';
import {AuthScreen} from './components/AuthScreen';
import {BackupsView} from './components/BackupsView';
import {ConfirmModal} from './components/ConfirmModal';
import {ConsoleView} from './components/ConsoleView';
import {CreateServerWizard} from './components/CreateServerWizard';
import {DashboardView} from './components/DashboardView';
import {FileManagerView} from './components/FileManagerView';
import {PlayersView} from './components/PlayersView';
import {ServerConfigView} from './components/ServerConfigView';
import {formatServerTypeLabel, ServerTypeIcon} from './components/ServerTypeIcon';
import {SettingsView} from './components/SettingsView';
import {useToast} from './components/ToastProvider';
import {getMessages} from './i18n';
import {apiRequest, ApiError} from './lib/api';
import {hasPermission} from './lib/permissions';
import type {AuthUser, HostResources, NavPage, ServerMetrics, ServerStatus, ServerSummary} from './types';

const NAV_SECTIONS: Array<{
  title: string;
  items: Array<{id: NavPage; label: string; icon: typeof LayoutDashboard}>;
}> = [
  {
    title: 'MAIN',
    items: [
      {id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard},
      {id: 'console', label: 'Console', icon: Terminal},
      {id: 'players', label: 'Players', icon: Users},
    ],
  },
  {
    title: 'MANAGE',
    items: [
      {id: 'files', label: 'File Manager', icon: FolderOpen},
      {id: 'config', label: 'Server Config', icon: Sliders},
      {id: 'backups', label: 'Backups', icon: Archive},
    ],
  },
  {
    title: 'ADMIN',
    items: [{id: 'settings', label: 'Panel Settings', icon: Settings}],
  },
];

export function App() {
  const t = getMessages();
  const {notify} = useToast();

  const [authChecking, setAuthChecking] = useState(true);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [demoMode, setDemoMode] = useState(false);
  const [dockerConnected, setDockerConnected] = useState(true);
  const [dockerError, setDockerError] = useState<string | null>(null);

  const [activePage, setActivePage] = useState<NavPage>('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [serverMenuOpen, setServerMenuOpen] = useState(false);
  const [serverSearch, setServerSearch] = useState('');
  const serverComboRef = useRef<HTMLDivElement>(null);

  const [servers, setServers] = useState<ServerSummary[]>([]);
  const [selectedServerId, setSelectedServerId] = useState<string | null>(null);
  const [host, setHost] = useState<HostResources | null>(null);
  const [loadingData, setLoadingData] = useState(false);
  const [socket, setSocket] = useState<Socket | null>(null);

  const [killConfirmServer, setKillConfirmServer] = useState<ServerSummary | null>(null);
  const [deleteConfirmServer, setDeleteConfirmServer] = useState<ServerSummary | null>(null);
  const [removeDataChecked, setRemoveDataChecked] = useState(false);
  const [confirmBusy, setConfirmBusy] = useState(false);

  useEffect(() => {
    if (!serverMenuOpen) return;
    function handleOutside(e: MouseEvent) {
      if (serverComboRef.current && !serverComboRef.current.contains(e.target as Node)) {
        setServerMenuOpen(false);
      }
    }
    function handleEsc(e: KeyboardEvent) {
      if (e.key === 'Escape') setServerMenuOpen(false);
    }
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [serverMenuOpen]);

  const checkSession = useCallback(async (silent = false) => {
    if (!silent) setAuthChecking(true);
    try {
      const res = await apiRequest<{
        authenticated: boolean;
        needsSetup: boolean;
        demoMode: boolean;
        dockerConnected: boolean;
        dockerError: string | null;
        user: AuthUser | null;
      }>('/api/auth/me');
      setNeedsSetup(res.needsSetup);
      setDemoMode(res.demoMode);
      setDockerConnected(res.dockerConnected);
      setDockerError(res.dockerError);
      setUser(res.authenticated ? res.user : null);
    } catch {
      if (!silent) setUser(null);
    } finally {
      if (!silent) setAuthChecking(false);
    }
  }, []);

  useEffect(() => {
    void checkSession();
  }, [checkSession]);

  const fetchAll = useCallback(async () => {
    if (!user) return;
    setLoadingData(true);
    try {
      const [srvRes, hostRes] = await Promise.all([
        apiRequest<{servers: ServerSummary[]; demoMode: boolean}>('/api/servers'),
        apiRequest<HostResources>('/api/host/resources'),
      ]);
      setServers(srvRes.servers);
      setHost(hostRes);
      setDemoMode(hostRes.demoMode);
      setDockerConnected(hostRes.dockerConnected);
      setDockerError(hostRes.dockerError);
      setSelectedServerId((prev) => {
        if (prev && srvRes.servers.some((s) => s.id === prev)) return prev;
        return srvRes.servers[0]?.id ?? null;
      });
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setUser(null);
        return;
      }
      notify(err instanceof ApiError ? err.message : 'Failed to load servers', 'error');
    } finally {
      setLoadingData(false);
    }
  }, [user, notify]);

  const userId = user?.id ?? null;
  const checkSessionRef = useRef(checkSession);
  const fetchAllRef = useRef(fetchAll);

  useEffect(() => {
    checkSessionRef.current = checkSession;
  }, [checkSession]);

  useEffect(() => {
    fetchAllRef.current = fetchAll;
  }, [fetchAll]);

  useEffect(() => {
    if (!userId) return;
    void fetchAllRef.current();
  }, [userId]);

  // Real-time Socket.IO connection (stable across user profile/permission refreshes)
  useEffect(() => {
    if (!userId) return;
    const sock = io({
      path: '/socket.io',
      withCredentials: true,
      transports: ['websocket', 'polling'],
    });
    setSocket(sock);

    sock.on('metrics:update', (payload: {metricsMap: Record<string, ServerMetrics>; host: HostResources}) => {
      setServers((prev) =>
        prev.map((srv) => {
          const next = payload.metricsMap[srv.id];
          return next ? {...srv, metrics: next} : srv;
        })
      );
      if (payload.host) {
        setHost(payload.host);
        setDockerConnected(payload.host.dockerConnected);
        setDockerError(payload.host.dockerError);
      }
    });

    sock.on('server:status', (payload: {serverId: string; status: ServerStatus}) => {
      setServers((prev) =>
        prev.map((srv) =>
          srv.id === payload.serverId ? {...srv, metrics: {...srv.metrics, status: payload.status}} : srv
        )
      );
    });

    sock.on('auth:refresh', () => {
      void checkSessionRef.current(true);
      void fetchAllRef.current();
    });

    return () => {
      sock.disconnect();
      setSocket(null);
    };
  }, [userId]);

  const canCreateServer = hasPermission(user, 'servers.create');
  const canDeleteServer = hasPermission(user, 'servers.delete');
  const canPowerServer = hasPermission(user, 'servers.power');
  const canViewConsole = hasPermission(user, 'console.view');
  const canCommandConsole = hasPermission(user, 'console.command');
  const canViewPlayers = hasPermission(user, 'players.view');
  const canManagePlayers = hasPermission(user, 'players.manage');
  const canViewFiles = hasPermission(user, 'files.view');
  const canWriteFiles = hasPermission(user, 'files.write');
  const canDeleteFiles = hasPermission(user, 'files.delete');
  const canViewSftp = hasPermission(user, 'sftp.view');
  const canManageSftp = hasPermission(user, 'sftp.manage');
  const canViewConfig = hasPermission(user, 'config.view');
  const canEditConfig = hasPermission(user, 'config.edit');
  const canEditResources = hasPermission(user, 'servers.resources');
  const canViewBackups = hasPermission(user, 'backups.view');
  const canCreateBackups = hasPermission(user, 'backups.create');
  const canRestoreBackups = hasPermission(user, 'backups.restore');
  const canDeleteBackups = hasPermission(user, 'backups.delete');

  const isNavAllowed = useCallback(
    (page: NavPage): boolean => {
      switch (page) {
        case 'dashboard':
        case 'settings':
          return true;
        case 'console':
          return hasPermission(user, 'console.view');
        case 'players':
          return hasPermission(user, 'players.view');
        case 'files':
          return hasPermission(user, 'files.view') || hasPermission(user, 'sftp.view');
        case 'config':
          return hasPermission(user, 'config.view') || hasPermission(user, 'servers.resources');
        case 'backups':
          return hasPermission(user, 'backups.view');
      }
    },
    [user]
  );

  useEffect(() => {
    if (user && !isNavAllowed(activePage)) {
      setActivePage('dashboard');
    }
  }, [user, activePage, isNavAllowed]);

  const selectedServer = servers.find((s) => s.id === selectedServerId) ?? servers[0] ?? null;

  async function executeLifecycle(serverId: string, action: 'start' | 'stop' | 'restart' | 'kill') {
    if (action === 'kill') {
      const target = servers.find((s) => s.id === serverId);
      if (target) setKillConfirmServer(target);
      return;
    }
    try {
      const res = await apiRequest<{server: ServerSummary}>(`/api/servers/${serverId}/${action}`, {
        method: 'POST',
      });
      setServers((prev) => prev.map((s) => (s.id === serverId ? res.server : s)));
      const label = action === 'start' ? 'started' : action === 'stop' ? 'stopped' : 'restarted';
      notify(`Server "${res.server.name}" ${label}`, 'success');
    } catch (err) {
      notify(err instanceof ApiError ? err.message : `Failed to ${action} server`, 'error');
    }
  }

  async function confirmKill() {
    if (!killConfirmServer) return;
    setConfirmBusy(true);
    try {
      const res = await apiRequest<{server: ServerSummary}>(`/api/servers/${killConfirmServer.id}/kill`, {
        method: 'POST',
      });
      setServers((prev) => prev.map((s) => (s.id === killConfirmServer.id ? res.server : s)));
      notify(`Force killed "${killConfirmServer.name}"`, 'warning');
      setKillConfirmServer(null);
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Kill failed', 'error');
    } finally {
      setConfirmBusy(false);
    }
  }

  async function confirmDelete() {
    if (!deleteConfirmServer) return;
    setConfirmBusy(true);
    try {
      await apiRequest(`/api/servers/${deleteConfirmServer.id}?removeData=${removeDataChecked}`, {
        method: 'DELETE',
      });
      const removedId = deleteConfirmServer.id;
      setServers((prev) => {
        const next = prev.filter((s) => s.id !== removedId);
        if (selectedServerId === removedId) {
          setSelectedServerId(next[0]?.id ?? null);
        }
        return next;
      });
      notify(`Server "${deleteConfirmServer.name}" removed`, 'success');
      setDeleteConfirmServer(null);
      setRemoveDataChecked(false);
      void fetchAll();
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Delete failed', 'error');
    } finally {
      setConfirmBusy(false);
    }
  }

  async function handleLogout() {
    try {
      await apiRequest('/api/auth/logout', {method: 'POST'});
    } finally {
      setUser(null);
      setServers([]);
      setSelectedServerId(null);
    }
  }

  if (authChecking) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#181b22] text-sm text-slate-400">
        Loading McServerDashboard...
      </div>
    );
  }

  if (!user) {
    return (
      <AuthScreen
        needsSetup={needsSetup}
        demoMode={demoMode}
        dockerConnected={dockerConnected}
        dockerError={dockerError}
        onAuthenticated={(u) => {
          setNeedsSetup(false);
          setUser(u);
        }}
      />
    );
  }

  const visibleSections = NAV_SECTIONS.map((section) => ({
    ...section,
    title: section.title === 'ADMIN' && user.role !== 'admin' ? 'ACCOUNT' : section.title,
    items: section.items
      .filter((item) => isNavAllowed(item.id))
      .map((item) =>
        item.id === 'settings' && user.role !== 'admin' ? {...item, label: 'Account Settings'} : item
      ),
  })).filter((section) => section.items.length > 0);

  const sidebarContent = (
    <nav className="flex h-full flex-col justify-between py-6 pr-3 pl-5" aria-label="Main navigation">
      <div className="space-y-7">
        {visibleSections.map((section) => (
          <div key={section.title}>
            <div className="mb-2.5 pl-3 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              {section.title}
            </div>
            <div className="relative flex flex-col border-l border-[#2c313c]">
              {section.items.map((item) => {
                const active = activePage === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActivePage(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`relative -ml-px flex items-center gap-2.5 border-l-2 py-2 pl-4 pr-3 text-left text-[14px] font-medium transition-colors whitespace-nowrap ${
                      active
                        ? 'border-[#3b82f6] text-[#3b82f6]'
                        : 'border-transparent text-slate-300 hover:border-slate-600 hover:text-white'
                    }`}
                  >
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>

      <div className="mt-8 border-t border-[#2c313c] pt-4 pl-2">
        <div className="mb-2 truncate text-xs text-slate-400">
          {user.username} · <span className="capitalize">{user.role}</span>
        </div>
        <button
          type="button"
          onClick={() => void handleLogout()}
          className="inline-flex items-center gap-2 rounded-lg px-2 py-1.5 text-xs font-medium text-slate-400 transition-colors hover:bg-white/5 hover:text-white"
        >
          <LogOut size={14} />
          {t.nav.signOut}
        </button>
      </div>
    </nav>
  );

  return (
    <div className="flex min-h-screen flex-col bg-[#181b22] text-slate-100">
      {/* Top Bar matching hello.lets.game */}
      <header className="sticky top-0 z-40 flex h-[64px] items-center justify-between gap-4 border-b border-[#2c313c] bg-[#262b36] px-4 md:px-6">
        <div className="flex min-w-0 items-center gap-2.5 sm:gap-3">
          <button
            type="button"
            onClick={() => setMobileMenuOpen((v) => !v)}
            aria-label="Toggle navigation menu"
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[#39404f] text-slate-200 hover:bg-white/5 md:hidden"
          >
            {mobileMenuOpen ? <X size={18} /> : <Menu size={18} />}
          </button>

          {/* Custom Server Selector Combobox */}
          <div ref={serverComboRef} className="relative">
            <button
              type="button"
              onClick={() => {
                setServerMenuOpen((v) => !v);
                setServerSearch('');
              }}
              aria-haspopup="listbox"
              aria-expanded={serverMenuOpen}
              className="flex h-10 min-w-[190px] max-w-[290px] items-center justify-between gap-2.5 rounded-xl border border-[#39404f]/90 bg-[#1e2129] px-3 text-left transition-colors hover:border-[#4b5563]"
            >
              {selectedServer ? (
                <div className="flex min-w-0 items-center gap-2.5">
                  <ServerTypeIcon type={selectedServer.type} status={selectedServer.metrics.status} size="sm" showDot />
                  <div className="min-w-0 leading-tight">
                    <div className="truncate text-sm font-medium text-white">{selectedServer.name}</div>
                    <div className="truncate font-mono text-[10px] text-slate-400">
                      {formatServerTypeLabel(selectedServer.type)} · :{selectedServer.port}
                    </div>
                  </div>
                </div>
              ) : (
                <span className="text-sm text-slate-400">No servers yet</span>
              )}
              <ChevronDown
                size={15}
                className={`shrink-0 text-slate-400 transition-transform ${serverMenuOpen ? 'rotate-180' : ''}`}
              />
            </button>

            {serverMenuOpen && (
              <div
                role="listbox"
                aria-label="Select Minecraft server"
                className="absolute top-full left-0 z-50 mt-2 w-[300px] overflow-hidden rounded-2xl border border-[#2c313c] bg-[#1e2129] shadow-2xl"
              >
                {servers.length > 3 && (
                  <div className="border-b border-[#2c313c] p-2.5">
                    <div className="relative">
                      <Search size={14} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-slate-500" />
                      <input
                        type="text"
                        autoFocus
                        value={serverSearch}
                        onChange={(e) => setServerSearch(e.target.value)}
                        placeholder="Search servers..."
                        className="w-full rounded-lg border border-[#2c313c] bg-[#14171e] py-1.5 pr-3 pl-8 text-xs text-white placeholder-slate-500 focus:border-[#3b82f6] focus:outline-none"
                      />
                    </div>
                  </div>
                )}

                <div className="max-h-72 overflow-y-auto p-1.5">
                  {servers.length === 0 ? (
                    <div className="px-3 py-6 text-center text-xs text-slate-400">
                      Create a server to get started.
                    </div>
                  ) : (
                    (() => {
                      const q = serverSearch.trim().toLowerCase();
                      const matches = q
                        ? servers.filter(
                            (s) =>
                              s.name.toLowerCase().includes(q) ||
                              s.type.toLowerCase().includes(q) ||
                              String(s.port).includes(q)
                          )
                        : servers;
                      if (matches.length === 0) {
                        return <div className="px-3 py-4 text-center text-xs text-slate-400">No matching servers.</div>;
                      }
                      return matches.map((srv) => {
                        const isSelected = selectedServer?.id === srv.id;
                        return (
                          <button
                            key={srv.id}
                            type="button"
                            role="option"
                            aria-selected={isSelected}
                            onClick={() => {
                              setSelectedServerId(srv.id);
                              setServerMenuOpen(false);
                            }}
                            className={`flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left transition-colors ${
                              isSelected ? 'bg-[#3b82f6]/15 text-white' : 'text-slate-200 hover:bg-[#232732]'
                            }`}
                          >
                            <div className="flex min-w-0 items-center gap-2.5">
                              <ServerTypeIcon type={srv.type} status={srv.metrics.status} size="sm" showDot />
                              <div className="min-w-0">
                                <div className="truncate text-sm font-medium">{srv.name}</div>
                                <div className="truncate font-mono text-[11px] text-slate-400">
                                  {formatServerTypeLabel(srv.type)} {srv.version} · :{srv.port}
                                </div>
                              </div>
                            </div>
                            {isSelected && <Check size={15} className="shrink-0 text-[#3b82f6]" />}
                          </button>
                        );
                      });
                    })()
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Fast Start Button */}
          {selectedServer && canPowerServer && (
            <button
              type="button"
              disabled={
                selectedServer.metrics.status === 'online' ||
                selectedServer.metrics.status === 'starting' ||
                selectedServer.metrics.status === 'stopping'
              }
              onClick={() => void executeLifecycle(selectedServer.id, 'start')}
              title={
                selectedServer.metrics.status === 'online'
                  ? 'Server is running'
                  : selectedServer.metrics.status === 'starting'
                    ? 'Server is starting...'
                    : selectedServer.metrics.status === 'stopping'
                      ? 'Server is stopping...'
                      : `Start ${selectedServer.name}`
              }
              aria-label={`Start ${selectedServer.name}`}
              className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-xl border border-[#22c55e]/35 bg-[#22c55e]/15 px-3 text-xs font-semibold text-[#4ade80] transition-colors hover:bg-[#22c55e]/25 disabled:cursor-not-allowed disabled:border-[#39404f] disabled:bg-[#1e2129] disabled:text-slate-500 whitespace-nowrap"
            >
              <Play size={14} className="shrink-0" />
              <span className="hidden sm:inline">
                {selectedServer.metrics.status === 'online'
                  ? 'Running'
                  : selectedServer.metrics.status === 'starting'
                    ? 'Starting'
                    : selectedServer.metrics.status === 'stopping'
                      ? 'Stopping'
                      : 'Start'}
              </span>
            </button>
          )}
        </div>

        {/* Right Primary CTA */}
        {canCreateServer && (
          <button
            type="button"
            onClick={() => setWizardOpen(true)}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-[#22c55e] px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-[#16a34a] whitespace-nowrap"
          >
            <Plus size={16} strokeWidth={2.4} />
            <span>{t.createServer}</span>
          </button>
        )}
      </header>

      {/* Body layout: borderless left sidebar + main viewport */}
      <div className="relative flex flex-1">
        {/* Desktop Sidebar */}
        <aside className="hidden w-[220px] shrink-0 md:block">{sidebarContent}</aside>

        {/* Mobile Drawer Sidebar */}
        {mobileMenuOpen && (
          <div className="fixed inset-0 z-50 flex md:hidden">
            <div className="fixed inset-0 bg-black/60" onClick={() => setMobileMenuOpen(false)} />
            <aside className="relative z-10 h-full w-64 border-r border-[#2c313c] bg-[#181b22]">
              {sidebarContent}
            </aside>
          </div>
        )}

        {/* Main Content */}
        <main className="min-w-0 flex-1 px-4 py-6 sm:px-6 lg:px-8">
          <div className="mx-auto max-w-[1360px] space-y-5">

            {/* Runtime notices */}
            {!dockerConnected && !demoMode && (
              <div className="flex items-start gap-3 rounded-2xl border border-[#ef4444]/35 bg-[#ef4444]/10 px-4 py-3 text-xs text-red-200">
                <AlertCircle size={16} className="mt-0.5 shrink-0 text-[#ef4444]" />
                <span>
                  <strong className="font-semibold text-white">Docker daemon unreachable:</strong>{' '}
                  {dockerError || 'Check /var/run/docker.sock mount or enable DEMO_MODE=true for local preview.'}
                </span>
              </div>
            )}

            {demoMode && (
              <div className="flex items-center justify-between gap-3 rounded-xl border border-[#eab308]/30 bg-[#eab308]/10 px-4 py-2 text-xs text-amber-200">
                <span>
                  <strong className="font-semibold text-white">DEMO_MODE=true</strong> — Container lifecycle, logs, and metrics are simulated locally. Files and zip backups use real storage.
                </span>
              </div>
            )}

            {activePage === 'dashboard' && (
              <DashboardView
                servers={servers}
                selectedServer={selectedServer}
                host={host}
                loading={loadingData}
                isAdmin={user.role === 'admin'}
                canCreate={canCreateServer}
                canDelete={canDeleteServer}
                canPower={canPowerServer}
                canOpenConsole={canViewConsole}
                onSelectServer={(id) => setSelectedServerId(id)}
                onNavigate={setActivePage}
                onOpenCreate={() => setWizardOpen(true)}
                onLifecycle={executeLifecycle}
                onDeleteRequest={(srv) => {
                  setRemoveDataChecked(false);
                  setDeleteConfirmServer(srv);
                }}
                onRefresh={() => void fetchAll()}
              />
            )}

            {activePage === 'console' && canViewConsole && (
              <ConsoleView
                server={selectedServer}
                socket={socket}
                canCommand={canCommandConsole}
                canPower={canPowerServer}
                onLifecycle={executeLifecycle}
              />
            )}

            {activePage === 'players' && canViewPlayers && (
              <PlayersView
                server={selectedServer}
                canManage={canManagePlayers}
              />
            )}

            {activePage === 'files' && (canViewFiles || canViewSftp) && (
              <FileManagerView
                server={selectedServer}
                canViewFiles={canViewFiles}
                canWriteFiles={canWriteFiles}
                canDeleteFiles={canDeleteFiles}
                canViewSftp={canViewSftp}
                canManageSftp={canManageSftp}
              />
            )}

            {activePage === 'config' && (canViewConfig || canEditResources) && (
              <ServerConfigView
                server={selectedServer}
                host={host}
                canViewConfig={canViewConfig}
                canEditConfig={canEditConfig}
                canEditResources={canEditResources}
                canPower={canPowerServer}
                onServerUpdated={(updated) => {
                  setServers((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
                  void fetchAll();
                }}
              />
            )}

            {activePage === 'backups' && canViewBackups && (
              <BackupsView
                server={selectedServer}
                canCreate={canCreateBackups}
                canRestore={canRestoreBackups}
                canDelete={canDeleteBackups}
                onServerUpdated={(updated) => {
                  setServers((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
                  void fetchAll();
                }}
              />
            )}

            {activePage === 'settings' && (
              <SettingsView currentUser={user} host={host} servers={servers} />
            )}
          </div>
        </main>
      </div>

      {/* Create Server 3-Step Wizard */}
      <CreateServerWizard
        open={wizardOpen}
        host={host}
        onClose={() => setWizardOpen(false)}
        onCreated={(srv) => {
          setServers((prev) => [...prev, srv]);
          setSelectedServerId(srv.id);
          void fetchAll();
        }}
      />

      {/* Kill Confirmation Modal */}
      <ConfirmModal
        open={Boolean(killConfirmServer)}
        title={`Force kill "${killConfirmServer?.name}"?`}
        description="Sending SIGKILL terminates the container immediately without saving chunks. Unsaved world progress may be lost."
        confirmLabel="Kill Container"
        destructive
        loading={confirmBusy}
        onConfirm={() => void confirmKill()}
        onCancel={() => setKillConfirmServer(null)}
      />

      {/* Delete Server Confirmation Modal */}
      <ConfirmModal
        open={Boolean(deleteConfirmServer)}
        title={`Delete "${deleteConfirmServer?.name}"?`}
        description={
          <div className="space-y-3">
            <p>This removes the Docker container and unregisters the server from McServerDashboard.</p>
            <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-300">
              <input
                type="checkbox"
                checked={removeDataChecked}
                onChange={(e) => setRemoveDataChecked(e.target.checked)}
                className="h-4 w-4 rounded accent-[#ef4444]"
              />
              Also permanently delete world files and backups on disk
            </label>
          </div>
        }
        confirmLabel="Delete Server"
        destructive
        loading={confirmBusy}
        onConfirm={() => void confirmDelete()}
        onCancel={() => setDeleteConfirmServer(null)}
      />
    </div>
  );
}
