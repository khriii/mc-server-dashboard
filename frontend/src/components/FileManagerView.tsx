import {
  Archive,
  ChevronRight,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileCode2,
  FileText,
  Folder,
  FolderPlus,
  KeyRound,
  Maximize2,
  Minimize2,
  Pencil,
  RefreshCw,
  Save,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {useCallback, useEffect, useRef, useState, type ChangeEvent, type DragEvent} from 'react';
import {formatBytes} from '../i18n';
import {apiRequest, ApiError, copyToClipboard} from '../lib/api';
import type {FileEntry, ServerSummary, SftpCredentials} from '../types';
import {CodeEditor} from './CodeEditor';
import {ConfirmModal} from './ConfirmModal';
import {useToast} from './ToastProvider';

interface FileManagerViewProps {
  server: ServerSummary | null;
  canViewFiles?: boolean;
  canWriteFiles?: boolean;
  canDeleteFiles?: boolean;
  canViewSftp?: boolean;
  canManageSftp?: boolean;
}

const EDITABLE_EXTENSIONS = new Set([
  '.properties',
  '.txt',
  '.json',
  '.yml',
  '.yaml',
  '.toml',
  '.cfg',
  '.conf',
  '.log',
  '.ini',
  '.md',
  '.sh',
  '.xml',
  '.csv',
  '',
]);

function detectEditorLanguage(name: string): 'properties' | 'json' | 'yaml' | 'plain' {
  const lower = name.toLowerCase();
  if (lower.endsWith('.properties') || lower.endsWith('.cfg') || lower.endsWith('.conf')) return 'properties';
  if (lower.endsWith('.json')) return 'json';
  if (lower.endsWith('.yml') || lower.endsWith('.yaml')) return 'yaml';
  return 'plain';
}

interface UploadItem {
  file: File;
  relativePath: string;
}

const UPLOAD_BATCH_MAX_FILES = 10;
const UPLOAD_BATCH_MAX_BYTES = 25 * 1024 * 1024; // 25 MB per batch

function createUploadBatches(items: UploadItem[]): UploadItem[][] {
  const batches: UploadItem[][] = [];
  let current: UploadItem[] = [];
  let currentBytes = 0;

  for (const item of items) {
    const size = item.file.size || 0;
    if (
      current.length > 0 &&
      (current.length >= UPLOAD_BATCH_MAX_FILES || currentBytes + size > UPLOAD_BATCH_MAX_BYTES)
    ) {
      batches.push(current);
      current = [];
      currentBytes = 0;
    }
    current.push(item);
    currentBytes += size;
  }
  if (current.length > 0) {
    batches.push(current);
  }
  return batches;
}

function readAllDirectoryEntries(reader: FileSystemDirectoryReader): Promise<FileSystemEntry[]> {
  return new Promise((resolve, reject) => {
    const all: FileSystemEntry[] = [];
    const readNext = () => {
      reader.readEntries(
        (batch) => {
          if (batch.length === 0) {
            resolve(all);
            return;
          }
          all.push(...batch);
          readNext();
        },
        (err) => reject(err)
      );
    };
    readNext();
  });
}

function readFileEntry(entry: FileSystemFileEntry): Promise<File> {
  return new Promise((resolve, reject) => {
    entry.file(resolve, reject);
  });
}

async function collectDroppedEntry(
  entry: FileSystemEntry,
  prefix: string,
  files: UploadItem[],
  emptyDirs: string[]
): Promise<void> {
  const relPath = prefix ? `${prefix}/${entry.name}` : entry.name;
  if (entry.isFile) {
    const file = await readFileEntry(entry as FileSystemFileEntry);
    files.push({file, relativePath: relPath});
    return;
  }
  if (entry.isDirectory) {
    const children = await readAllDirectoryEntries((entry as FileSystemDirectoryEntry).createReader());
    if (children.length === 0) {
      emptyDirs.push(relPath);
      return;
    }
    for (const child of children) {
      await collectDroppedEntry(child, relPath, files, emptyDirs);
    }
  }
}

export function FileManagerView({
  server,
  canViewFiles = true,
  canWriteFiles = true,
  canDeleteFiles = true,
  canViewSftp = true,
  canManageSftp = true,
}: FileManagerViewProps) {
  const {notify} = useToast();
  const uploadRef = useRef<HTMLInputElement>(null);
  const dragDepthRef = useRef(0);

  const [currentPath, setCurrentPath] = useState('');
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<string | null>(null);

  const [sftp, setSftp] = useState<SftpCredentials | null>(null);
  const [showSftpPass, setShowSftpPass] = useState(false);
  const [rotatingSftp, setRotatingSftp] = useState(false);

  const [editingFile, setEditingFile] = useState<{
    path: string;
    name: string;
    content: string;
    originalContent: string;
  } | null>(null);
  const [editorMaximized, setEditorMaximized] = useState(false);
  const [savingFile, setSavingFile] = useState(false);

  const [mkdirOpen, setMkdirOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [renameTarget, setRenameTarget] = useState<FileEntry | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<FileEntry | null>(null);

  const serverId = server?.id ?? null;
  const loadReqRef = useRef(0);

  const loadDirectory = useCallback(
    async (relPath: string, targetId = serverId) => {
      if (!targetId) return;
      const reqId = ++loadReqRef.current;
      setLoading(true);
      try {
        const res = await apiRequest<{path: string; entries: FileEntry[]}>(
          `/api/servers/${targetId}/files?path=${encodeURIComponent(relPath)}`
        );
        if (reqId !== loadReqRef.current) return;
        setCurrentPath(res.path);
        setEntries(res.entries);
      } catch (err) {
        if (reqId === loadReqRef.current) {
          notify(err instanceof ApiError ? err.message : 'Failed to list directory', 'error');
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
    let cancelled = false;
    loadReqRef.current++;
    setCurrentPath('');
    setEditingFile(null);
    setEditorMaximized(false);
    setShowSftpPass(false);
    if (!serverId) {
      setEntries([]);
      setSftp(null);
      return;
    }
    if (canViewFiles) {
      void loadDirectory('', serverId);
    } else {
      setEntries([]);
    }
    if (canViewSftp) {
      apiRequest<SftpCredentials>(`/api/servers/${serverId}/sftp`)
        .then((res) => {
          if (!cancelled) setSftp(res);
        })
        .catch(() => {
          if (!cancelled) setSftp(null);
        });
    } else {
      setSftp(null);
    }
    return () => {
      cancelled = true;
    };
  }, [serverId, canViewFiles, canViewSftp, loadDirectory]);

  // Prevent browser from navigating away if user drops a file/folder slightly outside the drop zone
  useEffect(() => {
    const prevent = (e: globalThis.DragEvent) => {
      if (Array.from(e.dataTransfer?.types || []).includes('Files')) {
        e.preventDefault();
      }
    };
    window.addEventListener('dragover', prevent);
    window.addEventListener('drop', prevent);
    return () => {
      window.removeEventListener('dragover', prevent);
      window.removeEventListener('drop', prevent);
    };
  }, []);

  if (!server) {
    return (
      <div className="rounded-2xl border border-[#2c313c] bg-[#1e2129] p-12 text-center text-sm text-slate-400">
        Select or create a server to browse its isolated files.
      </div>
    );
  }

  const breadcrumbs = currentPath ? currentPath.split('/').filter(Boolean) : [];

  async function uploadItems(items: UploadItem[], emptyDirs: string[] = []) {
    if (!server || (items.length === 0 && emptyDirs.length === 0)) return;
    setUploading(true);
    const total = items.length;
    let anyUploaded = false;
    try {
      if (items.length === 0 && emptyDirs.length > 0) {
        setUploadProgress(`Creating ${emptyDirs.length} folder${emptyDirs.length > 1 ? 's' : ''}...`);
        const form = new FormData();
        form.append('path', currentPath);
        form.append('emptyDirs', JSON.stringify(emptyDirs));
        await apiRequest(`/api/servers/${server.id}/files/upload`, {
          method: 'POST',
          body: form,
        });
        anyUploaded = true;
      } else {
        const batches = createUploadBatches(items);
        let sent = 0;
        for (let i = 0; i < batches.length; i++) {
          const batch = batches[i];
          if (batches.length > 1) {
            setUploadProgress(`Uploading ${sent}/${total}...`);
          }
          const form = new FormData();
          form.append('path', currentPath);
          form.append('relativePathsManifest', JSON.stringify(batch.map((item) => item.relativePath)));
          if (i === 0 && emptyDirs.length > 0) {
            form.append('emptyDirs', JSON.stringify(emptyDirs));
          }
          for (const item of batch) {
            form.append('files', item.file);
          }
          await apiRequest(`/api/servers/${server.id}/files/upload`, {
            method: 'POST',
            body: form,
          });
          anyUploaded = true;
          sent += batch.length;
        }
      }
      const parts: string[] = [];
      if (total > 0) parts.push(`${total} file${total > 1 ? 's' : ''}`);
      if (emptyDirs.length > 0) parts.push(`${emptyDirs.length} empty folder${emptyDirs.length > 1 ? 's' : ''}`);
      notify(`Uploaded ${parts.join(' and ')}`, 'success');
      await loadDirectory(currentPath);
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Upload failed', 'error');
      if (anyUploaded) {
        await loadDirectory(currentPath);
      }
    } finally {
      setUploading(false);
      setUploadProgress(null);
      if (uploadRef.current) uploadRef.current.value = '';
    }
  }

  function handleFileInput(e: ChangeEvent<HTMLInputElement>) {
    if (!e.target.files?.length) return;
    const items: UploadItem[] = Array.from(e.target.files).map((f) => ({
      file: f,
      relativePath: f.name,
    }));
    void uploadItems(items);
  }

  function handleDragEnter(e: DragEvent) {
    if (!canWriteFiles) return;
    if (!Array.from(e.dataTransfer.types || []).includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setDragActive(true);
  }

  function handleDragOver(e: DragEvent) {
    if (!canWriteFiles) return;
    if (!Array.from(e.dataTransfer.types || []).includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  }

  function handleDragLeave(e: DragEvent) {
    if (!canWriteFiles) return;
    if (!Array.from(e.dataTransfer.types || []).includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setDragActive(false);
    }
  }

  async function handleDrop(e: DragEvent) {
    e.preventDefault();
    dragDepthRef.current = 0;
    setDragActive(false);
    if (!canWriteFiles) return;
    if (uploading) {
      notify('An upload is already in progress', 'info');
      return;
    }

    // Capture FileSystemEntry handles synchronously before DataTransfer clears on await
    const droppedEntries: FileSystemEntry[] = [];
    const dataItems = Array.from(e.dataTransfer.items || []);
    for (const item of dataItems) {
      if (item.kind !== 'file') continue;
      const entry = typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null;
      if (entry) droppedEntries.push(entry);
    }
    const fallbackFiles = Array.from(e.dataTransfer.files || []);

    if (droppedEntries.length > 0) {
      const files: UploadItem[] = [];
      const emptyDirs: string[] = [];
      setUploading(true);
      setUploadProgress('Scanning folders...');
      try {
        for (const entry of droppedEntries) {
          await collectDroppedEntry(entry, '', files, emptyDirs);
        }
      } catch {
        setUploading(false);
        setUploadProgress(null);
        notify('Could not read one or more dropped folders', 'error');
        return;
      }
      await uploadItems(files, emptyDirs);
      return;
    }

    if (fallbackFiles.length > 0) {
      await uploadItems(fallbackFiles.map((f) => ({file: f, relativePath: f.name})));
    }
  }

  async function openFile(entry: FileEntry) {
    if (!server) return;
    if (entry.isDirectory) {
      void loadDirectory(entry.path);
      return;
    }
    if (!EDITABLE_EXTENSIONS.has(entry.extension)) {
      window.location.href = `/api/servers/${server.id}/files/download?path=${encodeURIComponent(entry.path)}`;
      return;
    }
    try {
      const res = await apiRequest<{path: string; content: string}>(
        `/api/servers/${server.id}/files/content?path=${encodeURIComponent(entry.path)}`
      );
      setEditingFile({
        path: res.path,
        name: entry.name,
        content: res.content,
        originalContent: res.content,
      });
      setEditorMaximized(false);
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Could not open file', 'error');
    }
  }

  async function saveEditedFile() {
    if (!server || !editingFile) return;
    setSavingFile(true);
    try {
      await apiRequest<{ok: boolean; size?: number; modifiedAt?: string}>(`/api/servers/${server.id}/files/content`, {
        method: 'PUT',
        body: JSON.stringify({path: editingFile.path, content: editingFile.content}),
      });
      setEditingFile((prev) => (prev ? {...prev, originalContent: prev.content} : null));
      notify(`Saved ${editingFile.name}`, 'success');
      await loadDirectory(currentPath);
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Failed to save file', 'error');
    } finally {
      setSavingFile(false);
    }
  }

  async function handleMkdir() {
    if (!server || !newFolderName.trim()) return;
    try {
      await apiRequest(`/api/servers/${server.id}/files/mkdir`, {
        method: 'POST',
        body: JSON.stringify({path: currentPath, name: newFolderName.trim()}),
      });
      notify(`Folder "${newFolderName.trim()}" created`, 'success');
      setMkdirOpen(false);
      setNewFolderName('');
      await loadDirectory(currentPath);
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Could not create folder', 'error');
    }
  }

  async function handleRename() {
    if (!server || !renameTarget || !renameDraft.trim()) return;
    try {
      await apiRequest(`/api/servers/${server.id}/files/rename`, {
        method: 'POST',
        body: JSON.stringify({path: renameTarget.path, newName: renameDraft.trim()}),
      });
      notify(`Renamed to "${renameDraft.trim()}"`, 'success');
      setRenameTarget(null);
      await loadDirectory(currentPath);
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Rename failed', 'error');
    }
  }

  async function handleExtract(entry: FileEntry) {
    if (!server) return;
    try {
      const res = await apiRequest<{extractedFiles: number}>(`/api/servers/${server.id}/files/extract`, {
        method: 'POST',
        body: JSON.stringify({path: entry.path}),
      });
      notify(`Extracted ${res.extractedFiles} files from ${entry.name}`, 'success');
      await loadDirectory(currentPath);
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Extraction failed', 'error');
    }
  }

  async function handleDeleteConfirm() {
    if (!server || !deleteTarget) return;
    try {
      await apiRequest(`/api/servers/${server.id}/files?path=${encodeURIComponent(deleteTarget.path)}`, {
        method: 'DELETE',
      });
      notify(`Deleted ${deleteTarget.name}`, 'success');
      setDeleteTarget(null);
      await loadDirectory(currentPath);
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Delete failed', 'error');
    }
  }

  async function handleRegenerateSftp() {
    if (!server) return;
    setRotatingSftp(true);
    try {
      const creds = await apiRequest<SftpCredentials>(`/api/servers/${server.id}/sftp`, {method: 'POST'});
      setSftp(creds);
      setShowSftpPass(true);
      notify('SFTP password regenerated and users.conf updated', 'success');
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Failed to regenerate SFTP password', 'error');
    } finally {
      setRotatingSftp(false);
    }
  }

  async function copy(val: string, label: string) {
    const ok = await copyToClipboard(val);
    notify(ok ? `${label} copied` : 'Could not copy', ok ? 'success' : 'error');
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-white">File Manager</h1>
          <p className="mt-0.5 text-xs text-slate-400">
            Location: <span className="font-mono text-slate-300">{server.dataDir}</span>
          </p>
        </div>

        {canViewFiles && canWriteFiles && (
          <div className="flex flex-wrap items-center gap-2">
            <input ref={uploadRef} type="file" multiple onChange={handleFileInput} className="hidden" />
            <button
              type="button"
              onClick={() => setMkdirOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#2c313c] bg-[#1e2129] px-3.5 py-2 text-xs font-medium text-slate-200 transition-colors hover:bg-[#232732]"
            >
              <FolderPlus size={14} /> New Folder
            </button>
            <button
              type="button"
              disabled={uploading}
              onClick={() => uploadRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#3b82f6] px-3.5 py-2 text-xs font-medium text-white transition-colors hover:bg-[#2563eb] disabled:opacity-50"
            >
              <Upload size={14} /> {uploadProgress || (uploading ? 'Uploading...' : 'Upload Files')}
            </button>
          </div>
        )}
      </div>

      {/* Prominent SFTP Connection Card */}
      {canViewSftp && (
      <div className="rounded-2xl border border-[#2c313c] bg-[#1e2129] p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <KeyRound size={18} className="text-[#3b82f6]" />
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-semibold text-white">SFTP Connection</h2>
                {sftp && (
                  <span
                    className={`rounded-md border px-2 py-0.5 text-[11px] font-medium ${
                      sftp.demoMode || (sftp.containerRunning && !sftp.usersSynced)
                        ? 'border-[#eab308]/40 bg-[#eab308]/10 text-[#facc15]'
                        : sftp.containerRunning && sftp.usersSynced
                          ? 'border-[#22c55e]/40 bg-[#22c55e]/10 text-[#4ade80]'
                          : 'border-[#ef4444]/40 bg-[#ef4444]/10 text-[#f87171]'
                    }`}
                  >
                    {sftp.demoMode
                      ? 'Demo Mode'
                      : sftp.containerRunning && sftp.usersSynced
                        ? 'Online'
                        : sftp.containerRunning
                          ? 'Regenerate Password'
                          : 'Container Offline'}
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-400">
                Dedicated credentials scoped to this server folder (remote path:{' '}
                <span className="font-mono text-slate-300">{sftp?.remotePath || '/data'}</span>)
              </p>
            </div>
          </div>
          {canManageSftp && (
            <button
              type="button"
              disabled={rotatingSftp}
              onClick={() => void handleRegenerateSftp()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#2c313c] bg-[#181b22] px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:bg-[#232732] disabled:opacity-50"
            >
              <RefreshCw size={13} className={rotatingSftp ? 'animate-spin' : ''} />
              Regenerate Password
            </button>
          )}
        </div>

        {sftp ? (
          <div className="space-y-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {[
                {label: 'Host', value: sftp.host},
                {label: 'Port', value: String(sftp.port)},
                {label: 'Username', value: sftp.username},
              ].map((item) => (
                <div key={item.label} className="flex items-center justify-between gap-2 rounded-xl border border-[#2c313c] bg-[#14171e] px-3.5 py-2.5">
                  <div className="min-w-0">
                    <div className="text-[11px] uppercase tracking-wider text-slate-500">{item.label}</div>
                    <div className="mt-0.5 truncate font-mono text-xs text-white tabular-nums">{item.value}</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void copy(item.value, item.label)}
                    aria-label={`Copy ${item.label}`}
                    className="rounded p-1 text-slate-400 hover:bg-white/5 hover:text-white"
                  >
                    <Copy size={13} />
                  </button>
                </div>
              ))}

              <div className="flex items-center justify-between gap-2 rounded-xl border border-[#2c313c] bg-[#14171e] px-3.5 py-2.5">
                <div className="min-w-0">
                  <div className="text-[11px] uppercase tracking-wider text-slate-500">Password</div>
                  <div className="mt-0.5 truncate font-mono text-xs text-white">
                    {showSftpPass ? sftp.password : '••••••••••••••'}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-0.5">
                  <button
                    type="button"
                    onClick={() => setShowSftpPass((v) => !v)}
                    aria-label={showSftpPass ? 'Hide password' : 'Show password'}
                    className="rounded p-1 text-slate-400 hover:bg-white/5 hover:text-white"
                  >
                    {showSftpPass ? <EyeOff size={13} /> : <Eye size={13} />}
                  </button>
                  <button
                    type="button"
                    onClick={() => void copy(sftp.password, 'SFTP password')}
                    aria-label="Copy SFTP password"
                    className="rounded p-1 text-slate-400 hover:bg-white/5 hover:text-white"
                  >
                    <Copy size={13} />
                  </button>
                </div>
              </div>
            </div>

            <div className="flex items-center justify-between gap-3 rounded-xl border border-[#2c313c] bg-[#0c0f15] px-4 py-2.5">
              <code className="truncate font-mono text-xs text-[#4ade80]">{sftp.command}</code>
              <button
                type="button"
                onClick={() => void copy(sftp.command, 'SFTP command')}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[#2c313c] bg-[#1e2129] px-2.5 py-1 text-xs text-slate-200 hover:bg-[#232732]"
              >
                <Copy size={12} /> Copy Command
              </button>
            </div>
          </div>
        ) : (
          <div className="text-xs text-slate-400">Loading SFTP credentials...</div>
        )}
      </div>
      )}

      {/* File Browser Card */}
      {canViewFiles && (
      <div
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={(e) => void handleDrop(e)}
        className={`relative overflow-hidden rounded-2xl border bg-[#1e2129] transition-colors ${
          dragActive ? 'border-[#3b82f6] bg-[#3b82f6]/5' : 'border-[#2c313c]'
        }`}
      >
        {dragActive && (
          <div className="pointer-events-none absolute inset-0 z-20 flex flex-col items-center justify-center gap-2 bg-[#14171e]/85 backdrop-blur-[1px]">
            <Upload size={28} className="text-[#60a5fa]" />
            <p className="text-sm font-medium text-white">Drop files or folders to upload</p>
            <p className="font-mono text-xs text-slate-400">
              {currentPath ? `/data/${currentPath}` : '/data'}
            </p>
          </div>
        )}
        {/* Breadcrumb toolbar */}
        <div className="flex items-center justify-between gap-3 border-b border-[#2c313c] px-5 py-3.5">
          <div className="flex flex-wrap items-center gap-1.5 text-sm">
            <button
              type="button"
              onClick={() => void loadDirectory('')}
              className={`rounded-md px-2 py-0.5 font-mono text-xs transition-colors ${
                !currentPath ? 'bg-[#2c313c] text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              /data
            </button>
            {breadcrumbs.map((part, idx) => {
              const target = breadcrumbs.slice(0, idx + 1).join('/');
              return (
                <span key={target} className="inline-flex items-center gap-1.5">
                  <ChevronRight size={14} className="text-slate-600" />
                  <button
                    type="button"
                    onClick={() => void loadDirectory(target)}
                    className={`rounded-md px-2 py-0.5 font-mono text-xs transition-colors ${
                      idx === breadcrumbs.length - 1 ? 'bg-[#2c313c] text-white' : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    {part}
                  </button>
                </span>
              );
            })}
          </div>
          <button
            type="button"
            onClick={() => void loadDirectory(currentPath)}
            aria-label="Refresh files"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-white/5 hover:text-white"
          >
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
          </button>
        </div>

        {/* File rows */}
        {loading && entries.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-400">Loading directory...</div>
        ) : entries.length === 0 ? (
          <div className="px-6 py-14 text-center text-sm text-slate-400">
            This folder is empty. Drag and drop files or folders here to upload.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[600px] border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-[#2c313c] text-[11px] uppercase tracking-wider text-slate-500">
                  <th className="px-5 py-3 font-medium">Name</th>
                  <th className="px-4 py-3 text-right font-medium">Size</th>
                  <th className="px-4 py-3 font-medium">Modified</th>
                  <th className="px-5 py-3 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody>
                {entries.map((entry) => {
                  const isZip = entry.extension === '.zip';
                  return (
                    <tr
                      key={entry.path}
                      className="border-b border-[#2c313c]/70 transition-colors last:border-b-0 hover:bg-[#232732]/60"
                    >
                      <td className="px-5 py-3">
                        <button
                          type="button"
                          onClick={() => void openFile(entry)}
                          className="flex items-center gap-3 text-left font-medium text-slate-100 hover:text-[#60a5fa]"
                        >
                          {entry.isDirectory ? (
                            <Folder size={17} className="shrink-0 text-[#eab308]" />
                          ) : isZip ? (
                            <Archive size={17} className="shrink-0 text-[#c084fc]" />
                          ) : EDITABLE_EXTENSIONS.has(entry.extension) ? (
                            <FileCode2 size={17} className="shrink-0 text-[#60a5fa]" />
                          ) : (
                            <FileText size={17} className="shrink-0 text-slate-400" />
                          )}
                          <span className="truncate">{entry.name}</span>
                        </button>
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-xs text-slate-400 tabular-nums">
                        {entry.isDirectory ? '—' : formatBytes(entry.size)}
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-400 tabular-nums">
                        {new Date(entry.modifiedAt).toLocaleString()}
                      </td>
                      <td className="px-5 py-3">
                        <div className="flex items-center justify-end gap-1">
                          {isZip && canWriteFiles && (
                            <button
                              type="button"
                              onClick={() => void handleExtract(entry)}
                              title="Extract archive"
                              className="rounded-md border border-[#2c313c] bg-[#181b22] px-2 py-1 text-[11px] font-medium text-slate-200 hover:bg-[#232732]"
                            >
                              Extract
                            </button>
                          )}
                          {!entry.isDirectory && (
                            <a
                              href={`/api/servers/${server.id}/files/download?path=${encodeURIComponent(entry.path)}`}
                              title="Download file"
                              aria-label={`Download ${entry.name}`}
                              className="rounded-lg p-1.5 text-slate-400 hover:bg-white/5 hover:text-white"
                            >
                              <Download size={14} />
                            </a>
                          )}
                          {canWriteFiles && (
                            <button
                              type="button"
                              onClick={() => {
                                setRenameTarget(entry);
                                setRenameDraft(entry.name);
                              }}
                              title="Rename"
                              aria-label={`Rename ${entry.name}`}
                              className="rounded-lg p-1.5 text-slate-400 hover:bg-white/5 hover:text-white"
                            >
                              <Pencil size={14} />
                            </button>
                          )}
                          {canDeleteFiles && (
                            <button
                              type="button"
                              onClick={() => setDeleteTarget(entry)}
                              title="Delete"
                              aria-label={`Delete ${entry.name}`}
                              className="rounded-lg p-1.5 text-slate-400 hover:bg-[#ef4444]/10 hover:text-[#ef4444]"
                            >
                              <Trash2 size={14} />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
      )}

      {/* Inline File Editor Modal */}
      {editingFile && (() => {
        const isDirty = editingFile.content !== editingFile.originalContent;
        return (
          <div
            className={`fixed inset-0 z-[75] flex items-center justify-center bg-black/75 backdrop-blur-[2px] ${
              editorMaximized ? 'p-0' : 'p-4'
            }`}
          >
            <div
              className={`animate-modal-in flex flex-col overflow-hidden border border-[#2c313c] bg-[#1e2129] shadow-2xl transition-all duration-150 ${
                editorMaximized
                  ? 'h-screen w-screen max-w-none rounded-none border-0'
                  : 'h-[85vh] w-[95vw] max-w-6xl rounded-2xl'
              }`}
            >
              <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[#2c313c] px-5 py-3.5">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <h3 className="truncate font-mono text-sm font-semibold text-white">{editingFile.name}</h3>
                    {isDirty ? (
                      <span className="rounded-md border border-[#eab308]/40 bg-[#eab308]/10 px-2 py-0.5 text-[11px] font-medium text-[#facc15]">
                        Unsaved
                      </span>
                    ) : (
                      <span className="rounded-md border border-[#22c55e]/30 bg-[#22c55e]/10 px-2 py-0.5 text-[11px] font-medium text-[#4ade80]">
                        Saved
                      </span>
                    )}
                  </div>
                  <p className="truncate font-mono text-xs text-slate-400">/{editingFile.path}</p>
                </div>
                <div className="flex items-center gap-2">
                  {canWriteFiles && (
                    <button
                      type="button"
                      disabled={savingFile}
                      onClick={() => void saveEditedFile()}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#22c55e] px-4 py-1.5 text-xs font-semibold text-white hover:bg-[#16a34a] disabled:opacity-50"
                    >
                      <Save size={14} /> {savingFile ? 'Saving...' : 'Save File'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setEditorMaximized((v) => !v)}
                    title={editorMaximized ? 'Restore editor size' : 'Maximize editor'}
                    aria-label={editorMaximized ? 'Restore editor size' : 'Maximize editor'}
                    className="rounded-lg border border-[#2c313c] bg-[#181b22] p-1.5 text-slate-300 transition-colors hover:bg-[#232732] hover:text-white"
                  >
                    {editorMaximized ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setEditingFile(null);
                      setEditorMaximized(false);
                    }}
                    className="rounded-lg p-1.5 text-slate-400 hover:bg-white/5 hover:text-white"
                    aria-label="Close editor"
                  >
                    <X size={18} />
                  </button>
                </div>
              </div>
              <div className="flex min-h-0 flex-1 flex-col p-4">
                <CodeEditor
                  value={editingFile.content}
                  language={detectEditorLanguage(editingFile.name)}
                  fillParent
                  readOnly={!canWriteFiles}
                  onSaveShortcut={() => {
                    if (canWriteFiles) void saveEditedFile();
                  }}
                  onChange={(next) => {
                    if (!canWriteFiles) return;
                    setEditingFile((prev) => (prev ? {...prev, content: next} : null));
                  }}
                />
              </div>
            </div>
          </div>
        );
      })()}

      {/* New Folder Modal */}
      {mkdirOpen && (
        <div className="fixed inset-0 z-[75] flex items-center justify-center bg-black/65 p-4">
          <div className="animate-modal-in w-full max-w-sm rounded-2xl border border-[#2c313c] bg-[#1e2129] p-6 shadow-2xl">
            <h3 className="text-base font-semibold text-white">Create Folder</h3>
            <input
              type="text"
              autoFocus
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleMkdir();
              }}
              placeholder="plugins"
              className="mt-4 w-full rounded-xl border border-[#2c313c] bg-[#14171e] px-3.5 py-2 text-sm text-white focus:border-[#3b82f6] focus:outline-none"
            />
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setMkdirOpen(false)}
                className="rounded-lg border border-[#2c313c] px-4 py-2 text-xs font-medium text-slate-300 hover:text-white"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleMkdir()}
                className="rounded-lg bg-[#3b82f6] px-4 py-2 text-xs font-medium text-white hover:bg-[#2563eb]"
              >
                Create
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Rename Modal */}
      {renameTarget && (
        <div className="fixed inset-0 z-[75] flex items-center justify-center bg-black/65 p-4">
          <div className="animate-modal-in w-full max-w-sm rounded-2xl border border-[#2c313c] bg-[#1e2129] p-6 shadow-2xl">
            <h3 className="text-base font-semibold text-white">Rename Item</h3>
            <input
              type="text"
              autoFocus
              value={renameDraft}
              onChange={(e) => setRenameDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleRename();
              }}
              className="mt-4 w-full rounded-xl border border-[#2c313c] bg-[#14171e] px-3.5 py-2 text-sm text-white focus:border-[#3b82f6] focus:outline-none"
            />
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRenameTarget(null)}
                className="rounded-lg border border-[#2c313c] px-4 py-2 text-xs font-medium text-slate-300 hover:text-white"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleRename()}
                className="rounded-lg bg-[#3b82f6] px-4 py-2 text-xs font-medium text-white hover:bg-[#2563eb]"
              >
                Save Name
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmModal
        open={Boolean(deleteTarget)}
        title={`Delete ${deleteTarget?.isDirectory ? 'folder' : 'file'}?`}
        description={
          <span>
            Are you sure you want to permanently delete{' '}
            <strong className="font-mono text-white">{deleteTarget?.name}</strong>? This cannot be undone.
          </span>
        }
        confirmLabel="Delete"
        destructive
        onConfirm={() => void handleDeleteConfirm()}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}
