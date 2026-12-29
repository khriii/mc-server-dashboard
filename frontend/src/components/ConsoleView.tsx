import {Copy, Play, RotateCw, Send, Shield, Skull, Square, Trash2} from 'lucide-react';
import {useEffect, useRef, useState, type FormEvent, type KeyboardEvent} from 'react';
import type {Socket} from 'socket.io-client';
import {apiRequest, ApiError, copyToClipboard} from '../lib/api';
import type {LogLine, ServerSummary} from '../types';
import {formatServerTypeLabel} from './ServerTypeIcon';
import {useToast} from './ToastProvider';

interface ConsoleViewProps {
  server: ServerSummary | null;
  socket: Socket | null;
  canCommand?: boolean;
  canPower?: boolean;
  onLifecycle: (serverId: string, action: 'start' | 'stop' | 'restart' | 'kill') => Promise<void>;
}

const QUICK_COMMANDS = [
  '/list',
  '/tps',
  '/time set day',
  '/weather clear',
  '/save-all',
  '/say Hello from McServerDashboard!',
];

export function ConsoleView({server, socket, canCommand = true, canPower = true, onLifecycle}: ConsoleViewProps) {
  const {notify} = useToast();
  const [logs, setLogs] = useState<LogLine[]>([]);
  const [autoscroll, setAutoscroll] = useState(true);
  const [command, setCommand] = useState('');
  const [sending, setSending] = useState(false);
  const [cmdHistory, setCmdHistory] = useState<string[]>([]);
  const [historyIdx, setHistoryIdx] = useState<number>(-1);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!server) {
      setLogs([]);
      return;
    }

    const serverId = server.id;
    let cancelled = false;
    let receivedSocketSync = false;
    let syncingHistory = false;
    let linesDuringSync: LogLine[] = [];
    let hiddenAt: number | null = document.visibilityState === 'hidden' ? Date.now() : null;

    setLogs([]);

    const mergeHistoryWithPending = (history: LogLine[], pending: LogLine[]): LogLine[] => {
      if (pending.length === 0) return history.slice(-500);
      const historyIds = new Set(history.map((l) => l.id));
      const uniquePending = pending.filter((l) => !historyIds.has(l.id));
      // Trim exact raw overlap between end of history and start of live lines buffered during sync
      let overlap = 0;
      const maxCheck = Math.min(history.length, uniquePending.length, 25);
      for (let len = maxCheck; len > 0; len--) {
        let matched = true;
        for (let i = 0; i < len; i++) {
          if (history[history.length - len + i].raw !== uniquePending[i].raw) {
            matched = false;
            break;
          }
        }
        if (matched) {
          overlap = len;
          break;
        }
      }
      const tail = overlap > 0 ? uniquePending.slice(overlap) : uniquePending;
      return [...history, ...tail].slice(-500);
    };

    apiRequest<{logs: LogLine[]}>(`/api/servers/${serverId}/logs?tail=180`)
      .then((res) => {
        if (!cancelled && !receivedSocketSync) {
          setLogs(res.logs.slice(-500));
        }
      })
      .catch(() => {
        // socket history fallback
      });

    if (!socket) {
      return () => {
        cancelled = true;
      };
    }

    const joinConsole = () => {
      if (cancelled || !socket.connected) return;
      syncingHistory = true;
      linesDuringSync = [];
      socket.emit('console:join', serverId);
    };

    const handleHistory = (payload: {serverId: string; logs: LogLine[]}) => {
      if (cancelled || payload.serverId !== serverId) return;
      receivedSocketSync = true;
      const pending = linesDuringSync;
      linesDuringSync = [];
      syncingHistory = false;
      setLogs(mergeHistoryWithPending(payload.logs, pending));
    };

    const handleLine = (payload: {serverId: string; line: LogLine}) => {
      if (cancelled || payload.serverId !== serverId) return;
      receivedSocketSync = true;
      if (syncingHistory) {
        linesDuringSync.push(payload.line);
        if (linesDuringSync.length > 200) {
          linesDuringSync.shift();
        }
      }
      setLogs((prev) => {
        if (prev.some((l) => l.id === payload.line.id)) return prev;
        const next = [...prev, payload.line];
        return next.length > 500 ? next.slice(next.length - 500) : next;
      });
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        hiddenAt = Date.now();
        return;
      }
      const awayMs = hiddenAt !== null ? Date.now() - hiddenAt : 0;
      hiddenAt = null;
      if (socket.connected && awayMs >= 10_000) {
        joinConsole();
      }
    };

    socket.on('console:history', handleHistory);
    socket.on('console:line', handleLine);
    socket.on('connect', joinConsole);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    if (socket.connected) {
      joinConsole();
    }

    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      socket.off('connect', joinConsole);
      socket.off('console:history', handleHistory);
      socket.off('console:line', handleLine);
      if (socket.connected) {
        socket.emit('console:leave', serverId);
      }
    };
  }, [server?.id, socket]);

  useEffect(() => {
    if (autoscroll && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [logs, autoscroll]);

  if (!server) {
    return (
      <div className="rounded-2xl border border-[#2c313c] bg-[#1e2129] p-12 text-center text-sm text-slate-400">
        Select or create a server to open its live console.
      </div>
    );
  }

  const isOnline = server.metrics.status === 'online';
  const isStarting = server.metrics.status === 'starting';
  const isStopping = server.metrics.status === 'stopping';

  async function runCommand(rawCmd: string) {
    if (!server) return;
    const trimmed = rawCmd.trim();
    if (!trimmed) return;
    setSending(true);
    setCmdHistory((prev) => [trimmed, ...prev.filter((c) => c !== trimmed)].slice(0, 30));
    setHistoryIdx(-1);

    try {
      const res = await apiRequest<{ok: boolean; output?: string}>(`/api/servers/${server.id}/command`, {
        method: 'POST',
        body: JSON.stringify({command: trimmed}),
      });
      if (!socket?.connected) {
        const now = new Date().toTimeString().slice(0, 8);
        const cmdClean = trimmed.replace(/^\/+/, '');
        const additions: LogLine[] = [
          {
            id: `local-${Date.now()}-cmd`,
            timestamp: now,
            level: 'SYSTEM',
            message: `[McServerDashboard] > /${cmdClean}`,
            raw: `[McServerDashboard] > /${cmdClean}`,
          },
        ];
        if (res.output) {
          for (const [idx, line] of res.output.split('\n').entries()) {
            if (line.trim()) {
              additions.push({
                id: `local-${Date.now()}-out-${idx}`,
                timestamp: now,
                level: 'SYSTEM',
                message: `[RCON] ${line.trimEnd()}`,
                raw: `[RCON] ${line.trimEnd()}`,
              });
            }
          }
        }
        setLogs((prev) => [...prev, ...additions].slice(-500));
      }
      setCommand('');
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Command failed', 'error');
    } finally {
      setSending(false);
    }
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    void runCommand(command);
  }

  function handleKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowUp' && cmdHistory.length > 0) {
      e.preventDefault();
      const next = Math.min(cmdHistory.length - 1, historyIdx + 1);
      setHistoryIdx(next);
      setCommand(cmdHistory[next]);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (historyIdx <= 0) {
        setHistoryIdx(-1);
        setCommand('');
      } else {
        const next = historyIdx - 1;
        setHistoryIdx(next);
        setCommand(cmdHistory[next]);
      }
    }
  }

  async function handleCopyLogs() {
    const text = logs.map((l) => l.raw).join('\n');
    const ok = await copyToClipboard(text);
    notify(ok ? 'Console logs copied' : 'Failed to copy logs', ok ? 'success' : 'error');
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-white">Console: {server.name}</h1>
          <p className="mt-0.5 font-mono text-xs text-slate-400">
            {server.containerName} · {formatServerTypeLabel(server.type)} {server.version}
          </p>
        </div>
        <span
          className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1 text-xs font-medium capitalize ${
            isOnline
              ? 'border-[#22c55e]/40 bg-[#22c55e]/10 text-[#4ade80]'
              : isStarting || isStopping
                ? 'border-[#eab308]/40 bg-[#eab308]/10 text-[#facc15]'
                : 'border-[#39404f] bg-[#1e2129] text-slate-300'
          }`}
        >
          <span
            className={`h-2 w-2 rounded-full ${
              isOnline ? 'bg-[#22c55e]' : isStarting || isStopping ? 'bg-[#eab308]' : 'bg-slate-500'
            }`}
          />
          {server.metrics.status}
        </span>
      </div>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[1fr_290px]">
        {/* Terminal Window */}
        <div className="flex flex-col gap-4 min-w-0">
          <div className="overflow-hidden rounded-2xl border border-[#2c313c] bg-[#0c0f15]">
            {/* macOS window bar */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#2c313c] bg-[#1e2129] px-4 py-3">
              <div className="flex min-w-0 items-center gap-3">
                <div className="flex items-center gap-1.5">
                  <span className="h-3 w-3 rounded-full bg-[#ef4444]" />
                  <span className="h-3 w-3 rounded-full bg-[#eab308]" />
                  <span className="h-3 w-3 rounded-full bg-[#22c55e]" />
                </div>
                <span className="truncate font-mono text-xs text-slate-300">
                  {server.containerName} ({formatServerTypeLabel(server.type)} {server.version})
                </span>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setAutoscroll((v) => !v)}
                  className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors ${
                    autoscroll
                      ? 'border-[#3b82f6]/50 bg-[#3b82f6]/15 text-[#60a5fa]'
                      : 'border-[#2c313c] bg-[#181b22] text-slate-400 hover:text-white'
                  }`}
                >
                  Autoscroll: {autoscroll ? 'ON' : 'OFF'}
                </button>
                <button
                  type="button"
                  onClick={() => void handleCopyLogs()}
                  title="Copy logs"
                  aria-label="Copy console logs"
                  className="rounded-lg border border-[#2c313c] bg-[#181b22] p-1.5 text-slate-300 transition-colors hover:bg-[#232732] hover:text-white"
                >
                  <Copy size={14} />
                </button>
                <button
                  type="button"
                  onClick={() => setLogs([])}
                  title="Clear console"
                  aria-label="Clear console view"
                  className="rounded-lg border border-[#2c313c] bg-[#181b22] p-1.5 text-slate-300 transition-colors hover:bg-[#232732] hover:text-white"
                >
                  <Trash2 size={14} />
                </button>
              </div>
            </div>

            {/* Stream Output */}
            <div
              ref={scrollRef}
              onScroll={(e) => {
                const el = e.currentTarget;
                const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
                if (distanceFromBottom > 48 && autoscroll) {
                  setAutoscroll(false);
                } else if (distanceFromBottom <= 16 && !autoscroll) {
                  setAutoscroll(true);
                }
              }}
              className="h-[460px] overflow-y-auto px-4 py-3 font-mono text-[12.5px] leading-6"
            >
              {logs.length === 0 ? (
                <div className="py-10 text-center text-slate-500">Waiting for container log output...</div>
              ) : (
                logs.map((line) => {
                  const color =
                    line.level === 'ERROR'
                      ? 'text-[#f87171]'
                      : line.level === 'WARN'
                        ? 'text-[#facc15]'
                        : line.level === 'CHAT'
                          ? 'text-[#34d399]'
                          : line.level === 'SYSTEM'
                            ? 'text-[#60a5fa]'
                            : 'text-slate-300';
                  return (
                    <div key={line.id} className={`break-words whitespace-pre-wrap ${color}`}>
                      {line.raw}
                    </div>
                  );
                })
              )}
            </div>

            {/* Command input bar */}
            {canCommand ? (
              <form
                onSubmit={handleSubmit}
                className="flex items-center gap-2 border-t border-[#2c313c] bg-[#14171e] px-4 py-2.5"
              >
                <span className="font-mono text-sm font-semibold text-[#22c55e]">&gt;</span>
                <input
                  type="text"
                  value={command}
                  onChange={(e) => setCommand(e.target.value)}
                  onKeyDown={handleKeyDown}
                  placeholder="Type a command... (e.g. 'list', 'tps', 'time set day', 'say Hello!')"
                  className="flex-1 bg-transparent font-mono text-sm text-white placeholder-slate-500 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={sending || !command.trim() || !isOnline}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#3b82f6] px-3.5 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[#2563eb] disabled:opacity-40"
                >
                  <Send size={13} />
                  Send
                </button>
              </form>
            ) : (
              <div className="border-t border-[#2c313c] bg-[#14171e] px-4 py-2.5 text-xs text-slate-500">
                Read-only console access. You do not have permission to send commands.
              </div>
            )}
          </div>

          {/* Quick Commands */}
          {canCommand && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="mr-1 text-xs font-medium text-slate-400">Quick Commands:</span>
              {QUICK_COMMANDS.map((cmd) => (
                <button
                  key={cmd}
                  type="button"
                  disabled={!isOnline || sending}
                  onClick={() => void runCommand(cmd)}
                  className="rounded-lg border border-[#2c313c] bg-[#1e2129] px-3 py-1.5 font-mono text-xs text-slate-200 transition-colors hover:border-[#3b82f6]/50 hover:bg-[#232732] disabled:opacity-40"
                >
                  {cmd}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Right Side Column */}
        <div className="space-y-5">
          {/* Container Lifecycle */}
          {canPower && (
            <div className="rounded-2xl border border-[#2c313c] bg-[#1e2129] p-5">
              <h2 className="mb-3.5 text-sm font-semibold text-white">Container Lifecycle</h2>
              <div className="space-y-2.5">
                <button
                  type="button"
                  disabled={isOnline || isStarting || isStopping}
                  onClick={() => void onLifecycle(server.id, 'start')}
                  className="flex w-full items-center justify-center gap-2 rounded-xl border border-[#22c55e]/35 bg-[#22c55e]/15 py-2.5 text-sm font-medium text-[#4ade80] transition-colors hover:bg-[#22c55e]/25 disabled:opacity-40"
                >
                  <Play size={15} /> Start Server
                </button>
                <button
                  type="button"
                  disabled={(!isOnline && !isStarting) || isStopping}
                  onClick={() => void onLifecycle(server.id, 'restart')}
                  className="flex w-full items-center justify-center gap-2 rounded-xl border border-[#2c313c] bg-[#181b22] py-2.5 text-sm font-medium text-slate-200 transition-colors hover:bg-[#232732] disabled:opacity-40"
                >
                  <RotateCw size={15} /> Restart Server
                </button>
                <button
                  type="button"
                  disabled={(!isOnline && !isStarting) || isStopping}
                  onClick={() => void onLifecycle(server.id, 'stop')}
                  className="flex w-full items-center justify-center gap-2 rounded-xl border border-[#eab308]/35 bg-[#eab308]/10 py-2.5 text-sm font-medium text-[#facc15] transition-colors hover:bg-[#eab308]/20 disabled:opacity-40"
                >
                  <Square size={15} /> {isStopping ? 'Stopping...' : 'Stop Server'}
                </button>
                <button
                  type="button"
                  disabled={!isOnline && !isStarting && !isStopping}
                  onClick={() => void onLifecycle(server.id, 'kill')}
                  className="flex w-full items-center justify-center gap-2 rounded-xl border border-[#ef4444]/35 bg-[#ef4444]/10 py-2.5 text-sm font-medium text-[#f87171] transition-colors hover:bg-[#ef4444]/20 disabled:opacity-40"
                >
                  <Skull size={15} /> Kill Container
                </button>
              </div>
            </div>
          )}

          {/* Docker Isolation */}
          <div className="rounded-2xl border border-[#2c313c] bg-[#1e2129] p-5">
            <div className="mb-4 flex items-center gap-2 text-sm font-semibold text-white">
              <Shield size={16} className="text-[#3b82f6]" />
              <span>Docker Isolation</span>
            </div>
            <div className="space-y-3.5">
              <div>
                <div className="text-[11px] font-medium uppercase tracking-wider text-slate-500">Container ID</div>
                <div className="mt-1 truncate rounded-lg border border-[#2c313c] bg-[#14171e] px-3 py-1.5 font-mono text-xs text-slate-200">
                  {server.containerName}
                </div>
              </div>
              <div>
                <div className="text-[11px] font-medium uppercase tracking-wider text-slate-500">Host Port Binding</div>
                <div className="mt-1 rounded-lg border border-[#2c313c] bg-[#14171e] px-3 py-1.5 font-mono text-xs text-[#60a5fa] tabular-nums">
                  {server.port} : 25565/tcp
                </div>
              </div>
              <div>
                <div className="text-[11px] font-medium uppercase tracking-wider text-slate-500">Bind-Mounted Root</div>
                <div className="mt-1 break-all rounded-lg border border-[#2c313c] bg-[#14171e] px-3 py-1.5 font-mono text-xs text-slate-300">
                  {server.dataDir}
                </div>
              </div>
              <div>
                <div className="text-[11px] font-medium uppercase tracking-wider text-slate-500">Java Runtime</div>
                <div className="mt-1 text-xs font-medium text-slate-200">{server.javaLabel}</div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
