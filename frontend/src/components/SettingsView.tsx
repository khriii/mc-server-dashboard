import {Lock, Server, Trash2, UserPlus, Users} from 'lucide-react';
import {useCallback, useEffect, useState, type FormEvent} from 'react';
import {apiRequest, ApiError} from '../lib/api';
import type {AuthUser, HostResources, UserRecord, UserRole} from '../types';
import {ConfirmModal} from './ConfirmModal';
import {useToast} from './ToastProvider';

interface SettingsViewProps {
  currentUser: AuthUser;
  host: HostResources | null;
}

export function SettingsView({currentUser, host}: SettingsViewProps) {
  const {notify} = useToast();
  const [users, setUsers] = useState<UserRecord[]>([]);
  const [loadingUsers, setLoadingUsers] = useState(false);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [changingPass, setChangingPass] = useState(false);

  const [newUsername, setNewUsername] = useState('');
  const [newUserPass, setNewUserPass] = useState('');
  const [newUserRole, setNewUserRole] = useState<UserRole>('user');
  const [creatingUser, setCreatingUser] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<UserRecord | null>(null);

  const loadUsers = useCallback(async () => {
    if (currentUser.role !== 'admin') return;
    setLoadingUsers(true);
    try {
      const res = await apiRequest<{users: UserRecord[]}>('/api/users');
      setUsers(res.users);
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Failed to load users', 'error');
    } finally {
      setLoadingUsers(false);
    }
  }, [currentUser.role, notify]);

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
      const res = await apiRequest<{user: UserRecord}>('/api/users', {
        method: 'POST',
        body: JSON.stringify({username: newUsername.trim(), password: newUserPass, role: newUserRole}),
      });
      setUsers((prev) => [...prev, res.user]);
      setNewUsername('');
      setNewUserPass('');
      notify(`User "${res.user.username}" created`, 'success');
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Could not create user', 'error');
    } finally {
      setCreatingUser(false);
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

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-white">Panel Settings</h1>
        <p className="mt-0.5 text-xs text-slate-400">Manage administrator access, panel users, and Docker host environment</p>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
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

        {/* Host Environment */}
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
              {label: 'SFTP Port', value: String(host?.sftpPort ?? 2222)},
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
      </div>

      {/* Panel Users Management (Admin only) */}
      {currentUser.role === 'admin' && (
        <div className="rounded-2xl border border-[#2c313c] bg-[#1e2129] p-6">
          <div className="mb-5 flex items-center gap-2.5">
            <Users size={18} className="text-[#3b82f6]" />
            <div>
              <h2 className="text-sm font-semibold text-white">Panel Users</h2>
              <p className="text-xs text-slate-400">Manage operator accounts stored in SQLite</p>
            </div>
          </div>

          <form onSubmit={handleCreateUser} className="mb-6 grid grid-cols-1 gap-3 rounded-xl border border-[#2c313c] bg-[#14171e] p-4 sm:grid-cols-4">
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
              <option value="user">Operator (user)</option>
              <option value="admin">Administrator (admin)</option>
            </select>
            <button
              type="submit"
              disabled={creatingUser}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#22c55e] px-3 py-2 text-xs font-semibold text-white hover:bg-[#16a34a] disabled:opacity-50"
            >
              <UserPlus size={14} /> Add User
            </button>
          </form>

          <div className="divide-y divide-[#2c313c]">
            {loadingUsers ? (
              <div className="py-6 text-center text-xs text-slate-400">Loading users...</div>
            ) : (
              users.map((u) => (
                <div key={u.id} className="flex items-center justify-between gap-4 py-3.5">
                  <div>
                    <div className="flex items-center gap-2 text-sm font-medium text-white">
                      <span>{u.username}</span>
                      <span className="text-[11px] font-normal text-slate-400">· {u.role}</span>
                      {u.id === currentUser.id && <span className="text-[11px] text-[#3b82f6]">(you)</span>}
                    </div>
                    <div className="text-xs text-slate-500 tabular-nums">
                      Added {new Date(u.createdAt).toLocaleDateString()}
                    </div>
                  </div>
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
              ))
            )}
          </div>
        </div>
      )}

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
