import {
  AlertCircle,
  Archive,
  Box,
  Copy,
  FolderOpen,
  LayoutDashboard,
  LogOut,
  Menu,
  Plus,
  Settings,
  Sliders,
  Terminal,
  X,
} from 'lucide-react';
import {useCallback, useEffect, useState} from 'react';
import {io, type Socket} from 'socket.io-client';
import {AuthScreen} from './components/AuthScreen';
import {BackupsView} from './components/BackupsView';
import {ConfirmModal} from './components/ConfirmModal';
import {ConsoleView} from './components/ConsoleView';
import {CreateServerWizard} from './components/CreateServerWizard';
import {DashboardView} from './components/DashboardView';
import {FileManagerView} from './components/FileManagerView';
import {ServerConfigView} from './components/ServerConfigView';
import {ServerTypeIcon} from './components/ServerTypeIcon';
import {SettingsView} from './components/SettingsView';
import {useToast} from './components/ToastProvider';
import {getMessages} from './i18n';
import {apiRequest, ApiError, copyToClipboard} from './lib/api';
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

  const [servers, setServers] = useState<ServerSummary[]>([]);
  const [selectedServerId, setSelectedServerId] = useState<string | null>(null);
  const [host, setHost] = useState<HostResources | null>(null);
  const [loadingData, setLoadingData] = useState(false);
  const [socket, setSocket] = useState<Socket | null>(null);

  const [killConfirmServer, setKillConfirmServer] = useState<ServerSummary | null>(null);
  const [deleteConfirmServer, setDeleteConfirmServer] = useState<ServerSummary | null>(null);
  const [removeDataChecked, setRemoveDataChecked] = useState(false);
  const [confirmBusy, setConfirmBusy] = useState(false);

  const checkSession = useCallback(async () => {
    setAuthChecking(true);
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
      setUser(null);
    } finally {
      setAuthChecking(false);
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

  useEffect(() => {
    if (!user) return;
    void fetchAll();
  }, [user, fetchAll]);

  // Real-time Socket.IO connection
  useEffect(() => {
    if (!user) return;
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

    return () => {
      sock.disconnect();
      setSocket(null);
    };
  }, [user]);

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

  async function handleUpdateMotd(serverId: string, motd: string) {
    try {
      const res = await apiRequest<{server: ServerSummary}>(`/api/servers/${serverId}`, {
        method: 'PATCH',
        body: JSON.stringify({motd}),
      });
      setServers((prev) => prev.map((s) => (s.id === serverId ? res.server : s)));
      notify('MOTD updated in server.properties', 'success');
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Failed to update MOTD', 'error');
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

  async function handleCopyBrandHost() {
    const text = selectedServer
      ? `${host?.publicHost || 'localhost'}:${selectedServer.port}`
      : host?.publicHost || 'localhost';
    const ok = await copyToClipboard(text);
    notify(ok ? `Copied ${text}` : 'Could not copy', ok ? 'success' : 'error');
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

  const sidebarContent = (
    <nav className="flex h-full flex-col justify-between py-6 pr-3 pl-5" aria-label="Main navigation">
      <div className="space-y-7">
        {NAV_SECTIONS.map((section) => (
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
        <div className="flex min-w-0 items-center gap-4">
          <button
            type="button"
            onClick={() => setMobileMenuOpen((v) => !v)}
            aria-label="Toggle navigation menu"
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[#39404f] text-slate-200 hover:bg-white/5 md:hidden"
          >
            {mobileMenuOpen ? <X size={18} /> : <Menu size={18} />}
          </button>

          {/* Brand Pill + Copy Address */}
          <div className="flex shrink-0 items-center rounded-xl border border-[#39404f]/80 bg-[#1e2129]">
            <button
              type="button"
              onClick={() => setActivePage('dashboard')}
              className="flex items-center gap-2.5 px-3 py-1.5 text-sm font-semibold text-white whitespace-nowrap"
            >
              <span className="flex h-6 w-6 items-center justify-center rounded-full bg-[#22c55e]/20 text-[#22c55e]">
                <Box size={14} strokeWidth={2.2} />
              </span>
              <span className="hidden sm:inline">{t.brand}</span>
            </button>
            <button
              type="button"
              onClick={() => void handleCopyBrandHost()}
              title="Copy active server address"
              aria-label="Copy active server address"
              className="border-l border-[#2c313c] px-2.5 py-2 text-slate-400 transition-colors hover:text-white"
            >
              <Copy size={14} />
            </button>
          </div>

          {/* Horizontal Server Tabs */}
          <div className="hidden min-w-0 items-center gap-1.5 overflow-x-auto py-1 lg:flex">
            {servers.map((srv) => {
              const active = selectedServer?.id === srv.id;
              return (
                <button
                  key={srv.id}
                  type="button"
                  onClick={() => setSelectedServerId(srv.id)}
                  className={`flex shrink-0 items-center gap-2.5 rounded-xl px-3 py-1.5 text-sm font-medium transition-colors whitespace-nowrap ${
                    active
                      ? 'bg-[#1e2129] text-white'
                      : 'text-slate-300 hover:bg-[#1e2129]/60 hover:text-white'
                  }`}
                >
                  <ServerTypeIcon type={srv.type} status={srv.metrics.status} size="sm" showDot />
                  <span className="max-w-[140px] truncate">{srv.name}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Right Primary CTA */}
        <button
          type="button"
          onClick={() => setWizardOpen(true)}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-[#22c55e] px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-[#16a34a] whitespace-nowrap"
        >
          <Plus size={16} strokeWidth={2.4} />
          <span>{t.createServer}</span>
        </button>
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
            {/* Compact mobile server selector */}
            {servers.length > 0 && (
              <div className="flex items-center gap-2 overflow-x-auto pb-1 lg:hidden">
                {servers.map((srv) => {
                  const active = selectedServer?.id === srv.id;
                  return (
                    <button
                      key={srv.id}
                      type="button"
                      onClick={() => setSelectedServerId(srv.id)}
                      className={`inline-flex shrink-0 items-center gap-2 rounded-xl border px-3 py-1.5 text-xs font-medium whitespace-nowrap ${
                        active
                          ? 'border-[#3b82f6]/50 bg-[#1e2129] text-white'
                          : 'border-[#2c313c] bg-[#1e2129]/60 text-slate-300'
                      }`}
                    >
                      <ServerTypeIcon type={srv.type} status={srv.metrics.status} size="sm" showDot />
                      <span>{srv.name}</span>
                    </button>
                  );
                })}
              </div>
            )}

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
                onSelectServer={(id) => setSelectedServerId(id)}
                onNavigate={setActivePage}
                onOpenCreate={() => setWizardOpen(true)}
                onLifecycle={executeLifecycle}
                onDeleteRequest={(srv) => {
                  setRemoveDataChecked(false);
                  setDeleteConfirmServer(srv);
                }}
                onUpdateMotd={handleUpdateMotd}
                onRefresh={() => void fetchAll()}
              />
            )}

            {activePage === 'console' && (
              <ConsoleView server={selectedServer} socket={socket} onLifecycle={executeLifecycle} />
            )}

            {activePage === 'files' && <FileManagerView server={selectedServer} />}

            {activePage === 'config' && (
              <ServerConfigView
                server={selectedServer}
                host={host}
                onServerUpdated={(updated) => {
                  setServers((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
                  void fetchAll();
                }}
              />
            )}

            {activePage === 'backups' && <BackupsView server={selectedServer} />}

            {activePage === 'settings' && <SettingsView currentUser={user} host={host} />}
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
