import {
  Check,
  Lock,
  Save,
  Search,
  Server,
  Shield,
  SlidersHorizontal,
  Trash2,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import {useCallback, useEffect, useState, type FormEvent} from 'react';
import {apiRequest, ApiError} from '../lib/api';
import {
  ADMIN_PERMISSIONS,
  ALL_DISABLED_PERMISSIONS,
  ALL_PERMISSION_KEYS,
  countEnabledPermissions,
  DEFAULT_USER_PERMISSIONS,
  formatAllowedServersSummary,
  PERMISSION_GROUPS,
} from '../lib/permissions';
import type {
  AuthUser,
  HostResources,
  PermissionKey,
  ServerSummary,
  UserPermissions,
  UserRecord,
  UserRole,
} from '../types';
import {ConfirmModal} from './ConfirmModal';
import {formatServerTypeLabel, ServerTypeIcon} from './ServerTypeIcon';
import {useToast} from './ToastProvider';

interface SettingsViewProps {
  currentUser: AuthUser;
  host: HostResources | null;
  servers: ServerSummary[];
}

function ToggleSwitch({
  checked,
  disabled,
  onChange,
  label,
  description,
}: {
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
  label: string;
  description?: string;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className="flex w-full items-center justify-between gap-4 rounded-xl border border-[#2c313c] bg-[#14171e] px-4 py-3 text-left transition-colors hover:border-[#39404f] disabled:cursor-not-allowed disabled:opacity-55"
    >
      <div className="min-w-0">
        <div className="text-xs font-medium text-white">{label}</div>
        {description && <div className="mt-0.5 text-[11px] leading-snug text-slate-400">{description}</div>}
      </div>
      <span
        className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${
          checked ? 'bg-[#22c55e]' : 'bg-[#2c313c]'
        }`}
      >
        <span
          className={`absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-white transition-transform ${
            checked ? 'translate-x-4' : 'translate-x-0'
          }`}
        />
      </span>
    </button>
  );
}

interface ServerPickerModalProps {
  open: boolean;
  title: string;
  subtitle: string;
  servers: ServerSummary[];
  allServers: boolean;
  selectedIds: string[];
  saving?: boolean;
  saveLabel?: string;
  onChangeAll: (val: boolean) => void;
  onToggleId: (id: string) => void;
  onSelectAllIds: () => void;
  onClearIds: () => void;
  onSave: () => void;
  onClose: () => void;
}

function ServerPickerModal({
  open,
  title,
  subtitle,
  servers,
  allServers,
  selectedIds,
  saving,
  saveLabel = 'Save Servers',
  onChangeAll,
  onToggleId,
  onSelectAllIds,
  onClearIds,
  onSave,
  onClose,
}: ServerPickerModalProps) {
  const [search, setSearch] = useState('');

  useEffect(() => {
    if (open) setSearch('');
  }, [open]);

  if (!open) return null;

  const q = search.trim().toLowerCase();
  const filtered = q
    ? servers.filter(
        (s) =>
          s.name.toLowerCase().includes(q) ||
          s.type.toLowerCase().includes(q) ||
          String(s.port).includes(q)
      )
    : servers;

  return (
    <div className="fixed inset-0 z-[85] flex items-center justify-center bg-black/75 p-4 backdrop-blur-[2px]">
      <div className="animate-modal-in flex max-h-[85vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-[#2c313c] bg-[#1e2129] shadow-2xl">
        <div className="flex items-start justify-between gap-4 border-b border-[#2c313c] px-6 py-4">
          <div>
            <h3 className="text-base font-semibold text-white">{title}</h3>
            <p className="mt-0.5 text-xs text-slate-400">{subtitle}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close accessible servers"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-white/5 hover:text-white"
          >
            <X size={18} />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto px-6 py-5">
          <ToggleSwitch
            checked={allServers}
            onChange={onChangeAll}
            label="All servers (current & future)"
            description="Automatically grant access to every server on this panel, including newly created ones."
          />

          {!allServers && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-slate-300">
                  Selected: <span className="font-mono text-white tabular-nums">{selectedIds.length}</span> /{' '}
                  <span className="font-mono tabular-nums">{servers.length}</span>
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={onSelectAllIds}
                    className="rounded-md border border-[#2c313c] bg-[#14171e] px-2.5 py-1 text-[11px] font-medium text-slate-300 hover:text-white"
                  >
                    Select all
                  </button>
                  <button
                    type="button"
                    onClick={onClearIds}
                    className="rounded-md border border-[#2c313c] bg-[#14171e] px-2.5 py-1 text-[11px] font-medium text-slate-300 hover:text-white"
                  >
                    Clear
                  </button>
                </div>
              </div>

              {servers.length > 4 && (
                <div className="relative">
                  <Search
                    size={14}
                    className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-slate-500"
                  />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Filter servers..."
                    className="w-full rounded-xl border border-[#2c313c] bg-[#14171e] py-2 pr-3 pl-9 text-xs text-white placeholder-slate-500 focus:border-[#3b82f6] focus:outline-none"
                  />
                </div>
              )}

              {servers.length === 0 ? (
                <div className="rounded-xl border border-[#2c313c] bg-[#14171e] px-4 py-8 text-center text-xs text-slate-400">
                  No servers exist yet. Leave &ldquo;All servers&rdquo; off to block access until you assign one.
                </div>
              ) : filtered.length === 0 ? (
                <div className="rounded-xl border border-[#2c313c] bg-[#14171e] px-4 py-6 text-center text-xs text-slate-400">
                  No servers match &ldquo;{search}&rdquo;.
                </div>
              ) : (
                <div className="space-y-2">
                  {filtered.map((srv) => {
                    const checked = selectedIds.includes(srv.id);
                    return (
                      <button
                        key={srv.id}
                        type="button"
                        onClick={() => onToggleId(srv.id)}
                        className={`flex w-full items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-left transition-colors ${
                          checked
                            ? 'border-[#3b82f6]/60 bg-[#3b82f6]/10'
                            : 'border-[#2c313c] bg-[#14171e] hover:border-[#39404f]'
                        }`}
                      >
                        <div className="flex min-w-0 items-center gap-3">
                          <ServerTypeIcon type={srv.type} status={srv.metrics.status} size="sm" showDot />
                          <div className="min-w-0">
                            <div className="truncate text-sm font-medium text-white">{srv.name}</div>
                            <div className="truncate font-mono text-[11px] text-slate-400">
                              {formatServerTypeLabel(srv.type)} {srv.version} · :{srv.port}
                            </div>
                          </div>
                        </div>
                        <span
                          className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md border transition-colors ${
                            checked
                              ? 'border-[#3b82f6] bg-[#3b82f6] text-white'
                              : 'border-[#39404f] bg-[#1e2129]'
                          }`}
                        >
                          {checked && <Check size={13} strokeWidth={2.6} />}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-[#2c313c] px-6 py-4">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-[#2c313c] bg-[#181b22] px-4 py-2 text-xs font-medium text-slate-200 hover:bg-[#232732]"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={onSave}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#22c55e] px-4 py-2 text-xs font-semibold text-white hover:bg-[#16a34a] disabled:opacity-50"
          >
            <Save size={14} /> {saving ? 'Saving...' : saveLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

interface PermissionsModalProps {
  open: boolean;
  username: string;
  role: UserRole;
  isSelf: boolean;
  permissions: UserPermissions;
  allowedServerSummary: string;
  saving?: boolean;
  saveLabel?: string;
  onChangeRole: (role: UserRole) => void;
  onTogglePermission: (key: PermissionKey, value: boolean) => void;
  onSetAllPermissions: (perms: UserPermissions) => void;
  onOpenServers: () => void;
  onSave: () => void;
  onClose: () => void;
}

function PermissionsModal({
  open,
  username,
  role,
  isSelf,
  permissions,
  allowedServerSummary,
  saving,
  saveLabel = 'Save Permissions',
  onChangeRole,
  onTogglePermission,
  onSetAllPermissions,
  onOpenServers,
  onSave,
  onClose,
}: PermissionsModalProps) {
  if (!open) return null;

  const isAdmin = role === 'admin';
  const enabledCount = isAdmin ? ALL_PERMISSION_KEYS.length : countEnabledPermissions(permissions);

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/75 p-4 backdrop-blur-[2px]">
      <div className="animate-modal-in flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-[#2c313c] bg-[#1e2129] shadow-2xl">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[#2c313c] px-6 py-4">
          <div className="flex items-center gap-2.5">
            <Shield size={18} className="text-[#3b82f6]" />
            <div>
              <h3 className="text-base font-semibold text-white">Permissions: {username}</h3>
              <p className="mt-0.5 text-xs text-slate-400">
                {enabledCount} / {ALL_PERMISSION_KEYS.length} permissions enabled · Applies to {isAdmin ? 'all servers' : allowedServerSummary.toLowerCase()}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close permissions editor"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-white/5 hover:text-white"
          >
            <X size={18} />
          </button>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto px-6 py-5">
          {/* Role + Accessible Servers row */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="perm-role" className="mb-1.5 block text-xs font-medium text-slate-300">
                Account Role
              </label>
              <select
                id="perm-role"
                disabled={isSelf}
                value={role}
                onChange={(e) => onChangeRole(e.target.value as UserRole)}
                className="w-full rounded-xl border border-[#2c313c] bg-[#14171e] px-3 py-2 text-xs text-white focus:border-[#3b82f6] focus:outline-none disabled:opacity-50"
              >
                <option value="user">Operator (custom permissions)</option>
                <option value="admin">Administrator (full access)</option>
              </select>
            </div>
            <div>
              <div className="mb-1.5 text-xs font-medium text-slate-300">Server Scope</div>
              <button
                type="button"
                disabled={isAdmin}
                onClick={onOpenServers}
                className="flex w-full items-center justify-between gap-2 rounded-xl border border-[#2c313c] bg-[#14171e] px-3.5 py-2 text-xs font-medium text-slate-200 transition-colors hover:border-[#3b82f6]/60 hover:text-white disabled:cursor-not-allowed disabled:opacity-55"
              >
                <span className="inline-flex items-center gap-2">
                  <Server size={14} className="text-[#3b82f6]" />
                  Accessible Servers
                </span>
                <span className="font-mono text-[11px] text-slate-400">
                  {isAdmin ? 'All servers' : allowedServerSummary}
                </span>
              </button>
            </div>
          </div>

          {isAdmin ? (
            <div className="rounded-xl border border-[#3b82f6]/35 bg-[#3b82f6]/10 px-4 py-4 text-xs leading-relaxed text-blue-100">
              Administrators automatically have full access to all current and future servers, every panel action, and user management. Switch the role to <strong className="text-white">Operator</strong> to customize individual toggles and server restrictions.
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#2c313c] pt-4">
                <span className="text-xs font-medium text-slate-300">Permission Toggles</span>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => onSetAllPermissions({...ADMIN_PERMISSIONS})}
                    className="rounded-md border border-[#2c313c] bg-[#14171e] px-2.5 py-1 text-[11px] font-medium text-slate-300 hover:text-white"
                  >
                    Enable all
                  </button>
                  <button
                    type="button"
                    onClick={() => onSetAllPermissions({...DEFAULT_USER_PERMISSIONS})}
                    className="rounded-md border border-[#2c313c] bg-[#14171e] px-2.5 py-1 text-[11px] font-medium text-slate-300 hover:text-white"
                  >
                    Defaults
                  </button>
                  <button
                    type="button"
                    onClick={() => onSetAllPermissions({...ALL_DISABLED_PERMISSIONS})}
                    className="rounded-md border border-[#2c313c] bg-[#14171e] px-2.5 py-1 text-[11px] font-medium text-slate-300 hover:text-white"
                  >
                    Disable all
                  </button>
                </div>
              </div>

              <div className="space-y-5">
                {PERMISSION_GROUPS.map((group) => (
                  <div key={group.id} className="space-y-2">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                      {group.title}
                    </div>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      {group.items.map((item) => (
                        <ToggleSwitch
                          key={item.key}
                          checked={permissions[item.key]}
                          label={item.label}
                          description={item.description}
                          onChange={(next) => onTogglePermission(item.key, next)}
                        />
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-[#2c313c] px-6 py-4">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-[#2c313c] bg-[#181b22] px-4 py-2 text-xs font-medium text-slate-200 hover:bg-[#232732]"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={onSave}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#22c55e] px-4 py-2 text-xs font-semibold text-white hover:bg-[#16a34a] disabled:opacity-50"
          >
            <Save size={14} /> {saving ? 'Saving...' : saveLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

export function SettingsView({currentUser, host, servers}: SettingsViewProps) {
  const {notify} = useToast();
  const isAdmin = currentUser.role === 'admin';

  const [users, setUsers] = useState<UserRecord[]>([]);
  const [loadingUsers, setLoadingUsers] = useState(false);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [changingPass, setChangingPass] = useState(false);

  // Add user form state
  const [newUsername, setNewUsername] = useState('');
  const [newUserPass, setNewUserPass] = useState('');
  const [newUserRole, setNewUserRole] = useState<UserRole>('user');
  const [newUserPerms, setNewUserPerms] = useState<UserPermissions>({...DEFAULT_USER_PERMISSIONS});
  const [newUserAllServers, setNewUserAllServers] = useState(true);
  const [newUserServerIds, setNewUserServerIds] = useState<string[]>([]);
  const [creatingUser, setCreatingUser] = useState(false);

  // Draft modals for creating a new user
  const [newPermModalOpen, setNewPermModalOpen] = useState(false);
  const [newServersModalOpen, setNewServersModalOpen] = useState(false);

  // Edit existing user modals
  const [editingUser, setEditingUser] = useState<UserRecord | null>(null);
  const [editRole, setEditRole] = useState<UserRole>('user');
  const [editPerms, setEditPerms] = useState<UserPermissions>({...DEFAULT_USER_PERMISSIONS});
  const [editAllServers, setEditAllServers] = useState(true);
  const [editServerIds, setEditServerIds] = useState<string[]>([]);
  const [editPermModalOpen, setEditPermModalOpen] = useState(false);
  const [editServersModalOpen, setEditServersModalOpen] = useState(false);
  const [savingUser, setSavingUser] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<UserRecord | null>(null);

  const loadUsers = useCallback(async () => {
    if (!isAdmin) return;
    setLoadingUsers(true);
    try {
      const res = await apiRequest<{users: UserRecord[]}>('/api/users');
      setUsers(res.users);
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Failed to load users', 'error');
    } finally {
      setLoadingUsers(false);
    }
  }, [isAdmin, notify]);

  useEffect(() => {
    void loadUsers();
  }, [loadUsers]);

  async function handleChangePassword(e: FormEvent) {
    e.preventDefault();
    if (newPassword !== confirmNewPassword) {
      notify('New passwords do not match', 'warning');
      return;
    }
    setChangingPass(true);
    try {
      await apiRequest('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({currentPassword, newPassword}),
      });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmNewPassword('');
      notify('Password updated successfully', 'success');
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Failed to update password', 'error');
    } finally {
      setChangingPass(false);
    }
  }

  async function handleCreateUser(e: FormEvent) {
    e.preventDefault();
    setCreatingUser(true);
    try {
      const payload = {
        username: newUsername.trim(),
        password: newUserPass,
        role: newUserRole,
        permissions: newUserRole === 'admin' ? undefined : newUserPerms,
        allowedServerIds: newUserRole === 'admin' || newUserAllServers ? null : newUserServerIds,
      };
      const res = await apiRequest<{user: UserRecord}>('/api/users', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setUsers((prev) => [...prev, res.user]);
      setNewUsername('');
      setNewUserPass('');
      setNewUserRole('user');
      setNewUserPerms({...DEFAULT_USER_PERMISSIONS});
      setNewUserAllServers(true);
      setNewUserServerIds([]);
      notify(`User "${res.user.username}" created`, 'success');
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Could not create user', 'error');
    } finally {
      setCreatingUser(false);
    }
  }

  function startEditUser(target: UserRecord, mode: 'permissions' | 'servers') {
    setEditingUser(target);
    setEditRole(target.role);
    setEditPerms({...target.permissions});
    setEditAllServers(target.allowedServerIds === null);
    setEditServerIds(target.allowedServerIds ? [...target.allowedServerIds] : []);
    if (mode === 'permissions') {
      setEditPermModalOpen(true);
      setEditServersModalOpen(false);
    } else {
      setEditServersModalOpen(true);
      setEditPermModalOpen(false);
    }
  }

  async function saveEditUser(override?: {allServers?: boolean; serverIds?: string[]}) {
    if (!editingUser) return;
    setSavingUser(true);
    try {
      const useAll = override?.allServers ?? editAllServers;
      const useIds = override?.serverIds ?? editServerIds;
      const res = await apiRequest<{user: UserRecord}>(`/api/users/${editingUser.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          role: editRole,
          permissions: editRole === 'admin' ? undefined : editPerms,
          allowedServerIds: editRole === 'admin' || useAll ? null : useIds,
        }),
      });
      setUsers((prev) => prev.map((u) => (u.id === res.user.id ? res.user : u)));
      setEditingUser(res.user);
      setEditPermModalOpen(false);
      setEditServersModalOpen(false);
      notify(`Updated access for "${res.user.username}"`, 'success');
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Failed to update user access', 'error');
    } finally {
      setSavingUser(false);
    }
  }

  async function handleDeleteUser() {
    if (!deleteTarget) return;
    try {
      await apiRequest(`/api/users/${deleteTarget.id}`, {method: 'DELETE'});
      setUsers((prev) => prev.filter((u) => u.id !== deleteTarget.id));
      notify(`User "${deleteTarget.username}" deleted`, 'success');
      setDeleteTarget(null);
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Failed to delete user', 'error');
    }
  }

  const newServerSummary = formatAllowedServersSummary(
    newUserAllServers ? null : newUserServerIds,
    servers.length
  );
  const editServerSummary = formatAllowedServersSummary(
    editAllServers ? null : editServerIds,
    servers.length
  );

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-white">Panel Settings</h1>
        <p className="mt-0.5 text-xs text-slate-400">
          {isAdmin
            ? 'Manage administrator access, panel users, permissions, and Docker host environment'
            : 'Update your account password'}
        </p>
      </div>

      <div className={`grid grid-cols-1 gap-6 ${isAdmin ? 'lg:grid-cols-2' : 'max-w-xl'}`}>
        {/* Change Password */}
        <form onSubmit={handleChangePassword} className="rounded-2xl border border-[#2c313c] bg-[#1e2129] p-6">
          <div className="mb-4 flex items-center gap-2.5">
            <Lock size={18} className="text-[#3b82f6]" />
            <div>
              <h2 className="text-sm font-semibold text-white">Change Password</h2>
              <p className="text-xs text-slate-400">Signed in as {currentUser.username}</p>
            </div>
          </div>

          <div className="space-y-3.5">
            <div>
              <label htmlFor="pw-current" className="mb-1 block text-xs font-medium text-slate-300">
                Current Password
              </label>
              <input
                id="pw-current"
                type="password"
                required
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                className="w-full rounded-xl border border-[#2c313c] bg-[#14171e] px-3.5 py-2 text-sm text-white focus:border-[#3b82f6] focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="pw-new" className="mb-1 block text-xs font-medium text-slate-300">
                New Password
              </label>
              <input
                id="pw-new"
                type="password"
                required
                minLength={8}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className="w-full rounded-xl border border-[#2c313c] bg-[#14171e] px-3.5 py-2 text-sm text-white focus:border-[#3b82f6] focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="pw-confirm" className="mb-1 block text-xs font-medium text-slate-300">
                Confirm New Password
              </label>
              <input
                id="pw-confirm"
                type="password"
                required
                minLength={8}
                value={confirmNewPassword}
                onChange={(e) => setConfirmNewPassword(e.target.value)}
                className="w-full rounded-xl border border-[#2c313c] bg-[#14171e] px-3.5 py-2 text-sm text-white focus:border-[#3b82f6] focus:outline-none"
              />
            </div>
            <button
              type="submit"
              disabled={changingPass}
              className="mt-1 rounded-lg bg-[#3b82f6] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#2563eb] disabled:opacity-50"
            >
              {changingPass ? 'Updating...' : 'Update Password'}
            </button>
          </div>
        </form>

        {/* Host Environment (Admin only) */}
        {isAdmin && (
          <div className="rounded-2xl border border-[#2c313c] bg-[#1e2129] p-6">
            <div className="mb-4 flex items-center gap-2.5">
              <Server size={18} className="text-[#22c55e]" />
              <div>
                <h2 className="text-sm font-semibold text-white">Environment Summary</h2>
                <p className="text-xs text-slate-400">Read-only settings from Docker Compose / .env</p>
              </div>
            </div>

            <div className="divide-y divide-[#2c313c] text-sm">
              {[
                {
                  label: 'Runtime Mode',
                  value: host?.demoMode
                    ? 'DEMO_MODE=true (Simulated)'
                    : host?.dockerConnected
                      ? `Docker (${host.dockerOs || 'Connected'})`
                      : 'Docker Unreachable',
                },
                {
                  label: 'Usable RAM',
                  value: host
                    ? `${host.memoryTotalMb} MB (${(host.memoryTotalMb / 1024).toFixed(1)} GB)${host.isWsl ? ' · WSL2 cap' : ''}`
                    : '—',
                },
                {
                  label: 'Logical CPUs (NCPU)',
                  value: host ? `${host.cpuCoresTotal} threads` : '—',
                },
                {label: 'Public Host', value: host?.publicHost || '—'},
                {label: 'SFTP Port', value: String(host?.sftpPort ?? 22)},
                {label: 'Port Range', value: `${host?.portRangeStart ?? 25565} – ${host?.portRangeEnd ?? 25600}`},
                {label: 'Data Directory', value: host?.dataDir || '—'},
              ].map((row) => (
                <div key={row.label} className="flex items-center justify-between gap-4 py-3">
                  <span className="text-xs text-slate-400">{row.label}</span>
                  <span className="truncate font-mono text-xs font-medium text-white tabular-nums">{row.value}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Panel Users Management (Admin only) */}
      {isAdmin && (
        <div className="rounded-2xl border border-[#2c313c] bg-[#1e2129] p-6">
          <div className="mb-5 flex items-center gap-2.5">
            <Users size={18} className="text-[#3b82f6]" />
            <div>
              <h2 className="text-sm font-semibold text-white">Panel Users</h2>
              <p className="text-xs text-slate-400">
                Customize per-user permissions and restrict which servers each operator can control
              </p>
            </div>
          </div>

          <form onSubmit={handleCreateUser} className="mb-6 space-y-3 rounded-xl border border-[#2c313c] bg-[#14171e] p-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
              <input
                type="text"
                required
                minLength={3}
                value={newUsername}
                onChange={(e) => setNewUsername(e.target.value)}
                placeholder="Username"
                className="rounded-lg border border-[#2c313c] bg-[#1e2129] px-3 py-2 text-xs text-white placeholder-slate-500 focus:border-[#3b82f6] focus:outline-none"
              />
              <input
                type="password"
                required
                minLength={8}
                value={newUserPass}
                onChange={(e) => setNewUserPass(e.target.value)}
                placeholder="Password (min 8)"
                className="rounded-lg border border-[#2c313c] bg-[#1e2129] px-3 py-2 text-xs text-white placeholder-slate-500 focus:border-[#3b82f6] focus:outline-none"
              />
              <select
                value={newUserRole}
                onChange={(e) => setNewUserRole(e.target.value as UserRole)}
                className="rounded-lg border border-[#2c313c] bg-[#1e2129] px-3 py-2 text-xs text-white focus:border-[#3b82f6] focus:outline-none"
              >
                <option value="user">Operator (custom permissions)</option>
                <option value="admin">Administrator (full access)</option>
              </select>
              <button
                type="submit"
                disabled={creatingUser}
                className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#22c55e] px-3 py-2 text-xs font-semibold text-white hover:bg-[#16a34a] disabled:opacity-50"
              >
                <UserPlus size={14} /> {creatingUser ? 'Adding...' : 'Add User'}
              </button>
            </div>

            {newUserRole === 'user' && (
              <div className="flex flex-wrap items-center gap-2 border-t border-[#2c313c] pt-3">
                <button
                  type="button"
                  onClick={() => setNewServersModalOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#2c313c] bg-[#1e2129] px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:border-[#3b82f6]/60 hover:text-white"
                >
                  <Server size={13} className="text-[#3b82f6]" />
                  Accessible Servers: <span className="font-mono text-slate-300">{newServerSummary}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setNewPermModalOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#2c313c] bg-[#1e2129] px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:border-[#3b82f6]/60 hover:text-white"
                >
                  <SlidersHorizontal size={13} className="text-[#22c55e]" />
                  Permissions:{' '}
                  <span className="font-mono text-slate-300 tabular-nums">
                    {countEnabledPermissions(newUserPerms)} / {ALL_PERMISSION_KEYS.length}
                  </span>
                </button>
              </div>
            )}
          </form>

          <div className="divide-y divide-[#2c313c]">
            {loadingUsers ? (
              <div className="py-6 text-center text-xs text-slate-400">Loading users...</div>
            ) : (
              users.map((u) => {
                const isUserAdmin = u.role === 'admin';
                const serverSummary = isUserAdmin
                  ? 'All servers'
                  : formatAllowedServersSummary(u.allowedServerIds, servers.length);
                const permCount = isUserAdmin ? ALL_PERMISSION_KEYS.length : countEnabledPermissions(u.permissions);

                return (
                  <div key={u.id} className="flex flex-wrap items-center justify-between gap-3 py-4">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2 text-sm font-medium text-white">
                        <span>{u.username}</span>
                        <span className="text-[11px] font-normal text-slate-400">· {u.role}</span>
                        {u.id === currentUser.id && <span className="text-[11px] text-[#3b82f6]">(you)</span>}
                      </div>
                      <div className="mt-0.5 text-xs text-slate-500 tabular-nums">
                        {isUserAdmin
                          ? 'Full access · all servers & permissions'
                          : `${serverSummary} · ${permCount} / ${ALL_PERMISSION_KEYS.length} permissions`}{' '}
                        · Added {new Date(u.createdAt).toLocaleDateString()}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {!isUserAdmin && (
                        <button
                          type="button"
                          onClick={() => startEditUser(u, 'servers')}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-[#2c313c] bg-[#14171e] px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:border-[#3b82f6]/60 hover:text-white"
                        >
                          <Server size={13} className="text-[#3b82f6]" />
                          Accessible Servers
                        </button>
                      )}
                      {u.id !== currentUser.id && (
                        <button
                          type="button"
                          onClick={() => startEditUser(u, 'permissions')}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-[#2c313c] bg-[#14171e] px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:border-[#3b82f6]/60 hover:text-white"
                        >
                          <Shield size={13} className="text-[#22c55e]" />
                          Permissions
                        </button>
                      )}
                      {u.id !== currentUser.id && (
                        <button
                          type="button"
                          onClick={() => setDeleteTarget(u)}
                          aria-label={`Delete ${u.username}`}
                          className="rounded-lg border border-[#ef4444]/30 bg-[#ef4444]/10 p-1.5 text-[#f87171] hover:bg-[#ef4444]/20"
                        >
                          <Trash2 size={14} />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* Create-User Draft Modals */}
      <PermissionsModal
        open={newPermModalOpen}
        username={newUsername.trim() || 'new user'}
        role={newUserRole}
        isSelf={false}
        permissions={newUserPerms}
        allowedServerSummary={newServerSummary}
        saveLabel="Done"
        onChangeRole={setNewUserRole}
        onTogglePermission={(key, val) => setNewUserPerms((prev) => ({...prev, [key]: val}))}
        onSetAllPermissions={setNewUserPerms}
        onOpenServers={() => setNewServersModalOpen(true)}
        onSave={() => setNewPermModalOpen(false)}
        onClose={() => setNewPermModalOpen(false)}
      />

      <ServerPickerModal
        open={newServersModalOpen}
        title="Accessible Servers (new user)"
        subtitle="Select which servers this user can view and control. Their permission toggles apply only to these servers."
        servers={servers}
        allServers={newUserAllServers}
        selectedIds={newUserServerIds}
        saveLabel="Done"
        onChangeAll={setNewUserAllServers}
        onToggleId={(id) =>
          setNewUserServerIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
        }
        onSelectAllIds={() => setNewUserServerIds(servers.map((s) => s.id))}
        onClearIds={() => setNewUserServerIds([])}
        onSave={() => setNewServersModalOpen(false)}
        onClose={() => setNewServersModalOpen(false)}
      />

      {/* Edit Existing User Modals */}
      <PermissionsModal
        open={Boolean(editingUser) && editPermModalOpen}
        username={editingUser?.username || ''}
        role={editRole}
        isSelf={editingUser?.id === currentUser.id}
        permissions={editPerms}
        allowedServerSummary={editServerSummary}
        saving={savingUser}
        onChangeRole={setEditRole}
        onTogglePermission={(key, val) => setEditPerms((prev) => ({...prev, [key]: val}))}
        onSetAllPermissions={setEditPerms}
        onOpenServers={() => setEditServersModalOpen(true)}
        onSave={() => void saveEditUser()}
        onClose={() => {
          setEditPermModalOpen(false);
          setEditServersModalOpen(false);
          setEditingUser(null);
        }}
      />

      <ServerPickerModal
        open={Boolean(editingUser) && editServersModalOpen}
        title={`Accessible Servers: ${editingUser?.username || ''}`}
        subtitle="Choose which servers this operator can view and control. Changes apply immediately."
        servers={servers}
        allServers={editAllServers}
        selectedIds={editServerIds}
        saving={savingUser}
        onChangeAll={setEditAllServers}
        onToggleId={(id) =>
          setEditServerIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
        }
        onSelectAllIds={() => setEditServerIds(servers.map((s) => s.id))}
        onClearIds={() => setEditServerIds([])}
        onSave={() => {
          if (editPermModalOpen) {
            setEditServersModalOpen(false);
          } else {
            void saveEditUser();
          }
        }}
        onClose={() => {
          setEditServersModalOpen(false);
          if (!editPermModalOpen) setEditingUser(null);
        }}
      />

      <ConfirmModal
        open={Boolean(deleteTarget)}
        title="Delete user?"
        description={
          <span>
            Remove <strong className="text-white">{deleteTarget?.username}</strong> from McServerDashboard? They will lose access immediately.
          </span>
        }
        confirmLabel="Delete User"
        destructive
        onConfirm={() => void handleDeleteUser()}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}
