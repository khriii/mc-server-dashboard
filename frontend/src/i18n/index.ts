const en = {
  brand: 'McServerDashboard',
  createServer: 'Create Server',
  nav: {
    main: 'MAIN',
    manage: 'MANAGE',
    admin: 'ADMIN',
    dashboard: 'Dashboard',
    console: 'Console',
    files: 'File Manager',
    config: 'Server Config',
    backups: 'Backups',
    settings: 'Panel Settings',
    signOut: 'Sign Out',
  },
  sections: {
    server: 'SERVER',
    host: 'HOST',
    services: 'SERVICES',
  },
  status: {
    online: 'Online',
    starting: 'Starting',
    stopping: 'Stopping',
    offline: 'Offline',
    error: 'Error',
  },
  actions: {
    start: 'Start',
    stop: 'Stop',
    restart: 'Restart',
    kill: 'Kill',
    save: 'Save Changes',
    saveAndRestart: 'Save & Restart',
    cancel: 'Cancel',
    confirm: 'Confirm',
    delete: 'Delete',
    copy: 'Copy',
    copied: 'Copied to clipboard',
    check: 'Check',
    back: 'Back',
    continue: 'Continue',
    launch: 'Launch Server',
  },
  empty: {
    noServersTitle: 'No servers yet',
    noServersDesc: 'Create your first Minecraft server container to start managing worlds, logs, files, and backups.',
  },
} as const;

export type LocaleMessages = typeof en;

export function getMessages(): LocaleMessages {
  return en;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const idx = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const val = bytes / 1024 ** idx;
  return `${idx === 0 ? Math.round(val) : val.toFixed(1)} ${units[idx]}`;
}

export function formatMb(mb: number): string {
  if (mb >= 1024) {
    return `${(mb / 1024).toFixed(1)} GB`;
  }
  return `${Math.round(mb)} MB`;
}

export function formatUptime(seconds: number): string {
  if (seconds <= 0) return '—';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}
