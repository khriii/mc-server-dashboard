import {EventEmitter} from 'events';
import fs from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';
import {PassThrough} from 'stream';
import {StringDecoder} from 'string_decoder';
import Docker from 'dockerode';
import {config} from '../config.js';
import type {HostResources, LogLine, ServerMetrics, ServerRecord, ServerStatus} from '../types.js';
import {DEFAULT_SERVER_PROPERTIES, parseProperties, updateProperties} from '../utils/properties.js';
import {detectJavaRuntime, getItzgImage} from '../utils/security.js';
import {calculateDirectorySizeBytes} from './files.js';
import {resolveForgeVersion, resolveNeoForgeVersion} from './versions.js';

export interface LogStreamHandle {
  stop: () => void;
}

export interface HostSpecs {
  cpuCoresTotal: number;
  memoryTotalMb: number;
  hostCpuPercent: number;
  diskTotalMb: number;
  diskUsedMb: number;
  dockerOs: string | null;
  isWsl: boolean;
  hostSpecsSource: 'docker-info' | 'os' | 'demo';
}

export interface ContainerRuntime {
  readonly isDemo: boolean;
  init(): Promise<void>;
  getDockerStatus(): Promise<{connected: boolean; error: string | null}>;
  getHostSpecs(): Promise<HostSpecs>;
  ensureServerFiles(server: ServerRecord): Promise<void>;
  createContainer(server: ServerRecord, startAfter?: boolean): Promise<string>;
  recreateContainer(server: ServerRecord, wasRunning: boolean): Promise<string>;
  startServer(server: ServerRecord): Promise<void>;
  stopServer(server: ServerRecord): Promise<void>;
  killServer(server: ServerRecord): Promise<void>;
  restartServer(server: ServerRecord): Promise<void>;
  removeServer(server: ServerRecord): Promise<void>;
  getServerMetrics(server: ServerRecord): Promise<ServerMetrics>;
  executeCommand(server: ServerRecord, command: string, silent?: boolean): Promise<string>;
  getRecentLogs(server: ServerRecord, tail?: number): Promise<LogLine[]>;
  attachLogStream(server: ServerRecord, onLine: (line: LogLine) => void): LogStreamHandle;
  listUsedHostPorts(): Promise<number[]>;
  onStatusChange(listener: (serverId: string, status: ServerStatus) => void): () => void;
  onLogLine(listener: (serverId: string, line: LogLine) => void): () => void;
  restartSftpContainer(): Promise<void>;
  isSftpContainerRunning(): Promise<boolean>;
}

function formatTimeNow(): string {
  const now = new Date();
  return now.toTimeString().slice(0, 8);
}

const ANSI_RE = /\x1B\[[0-9;]*[A-Za-z]/g;

function stripAnsi(input: string): string {
  return input.replace(ANSI_RE, '');
}

const DOCKER_TS_RE = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)\s?/;

export function stripDockerTimestampPrefix(raw: string): {ts: string | null; text: string} {
  const match = raw.match(DOCKER_TS_RE);
  if (!match) return {ts: null, text: raw};
  return {ts: match[1], text: raw.slice(match[0].length)};
}

function parseLogLine(raw: string, seq: number): LogLine {
  const cleaned = stripAnsi(raw).replace(/\r/g, '').trimEnd();
  const timeMatch = cleaned.match(/\[(\d{2}:\d{2}:\d{2})\]/);
  const timestamp = timeMatch ? timeMatch[1] : formatTimeNow();
  let level: LogLine['level'] = 'INFO';
  if (/ERROR|FATAL|Exception|SEVERE/i.test(cleaned)) level = 'ERROR';
  else if (/WARN|WARNING/i.test(cleaned)) level = 'WARN';
  else if (/Async Chat Thread|<[^>]+>/i.test(cleaned)) level = 'CHAT';
  else if (/^\[McServerDashboard\]|^\[RCON\]/i.test(cleaned)) level = 'SYSTEM';
  return {
    id: `${Date.now()}-${seq}-${Math.random().toString(36).slice(2, 6)}`,
    timestamp,
    level,
    message: cleaned,
    raw: cleaned,
  };
}

function getCpuPercentFromOs(): number {
  const load = os.loadavg()[0] || 0;
  const cores = Math.max(1, os.cpus().length);
  return Math.min(100, Math.round((load / cores) * 1000) / 10);
}

function getDiskStats(): {diskTotalMb: number; diskUsedMb: number} {
  try {
    const stat = fs.statfsSync(config.dataDir);
    const total = (stat.blocks * stat.bsize) / (1024 * 1024);
    const free = (stat.bfree * stat.bsize) / (1024 * 1024);
    return {
      diskTotalMb: Math.max(1024, Math.round(total)),
      diskUsedMb: Math.max(0, Math.round(total - free)),
    };
  } catch {
    return {diskTotalMb: 102400, diskUsedMb: 12400};
  }
}

export async function isTcpPortOpenOnHost(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const tester = net.createServer();
    tester.once('error', () => {
      resolve(false);
    });
    tester.once('listening', () => {
      tester.close(() => resolve(true));
    });
    tester.listen(port, '0.0.0.0');
  });
}

function getMaxPlayersFromProperties(serverDir: string): number {
  try {
    const propsPath = path.join(serverDir, 'server.properties');
    if (!fs.existsSync(propsPath)) return 20;
    const raw = fs.readFileSync(propsPath, 'utf8');
    const match = raw.match(/^max-players\s*=\s*(\d+)/m);
    return match ? Math.max(1, Number.parseInt(match[1], 10)) : 20;
  } catch {
    return 20;
  }
}

/* ============================================================================
 * REAL DOCKER RUNTIME (dockerode over /var/run/docker.sock)
 * ============================================================================ */
export class DockerRuntime implements ContainerRuntime {
  readonly isDemo = false;
  private docker: Docker;
  private emitter = new EventEmitter();
  private logSeq = 0;
  private playerCache = new Map<string, {online: number; max: number; checkedAt: number}>();
  private diskCache = new Map<string, {bytes: number; checkedAt: number}>();
  private stoppingServers = new Set<string>();
  private rconBackoffUntil = new Map<string, number>();
  private rconCommandInFlight = new Set<string>();

  constructor() {
    this.docker = new Docker({socketPath: config.dockerSocket});
    this.emitter.setMaxListeners(100);
  }

  async init(): Promise<void> {
    const status = await this.getDockerStatus();
    if (!status.connected) {
      console.warn(`[DockerRuntime] Docker daemon not reachable: ${status.error}`);
      return;
    }
    try {
      const networks = await this.docker.listNetworks({filters: {name: [config.dockerNetwork]}});
      if (networks.length === 0) {
        await this.docker.createNetwork({Name: config.dockerNetwork, Driver: 'bridge'});
      }
    } catch (err) {
      console.warn('[DockerRuntime] Could not verify docker network:', (err as Error).message);
    }
  }

  async getDockerStatus(): Promise<{connected: boolean; error: string | null}> {
    try {
      if (!fs.existsSync(config.dockerSocket)) {
        return {connected: false, error: `Docker socket not found at ${config.dockerSocket}`};
      }
      await this.docker.ping();
      return {connected: true, error: null};
    } catch (err) {
      return {connected: false, error: (err as Error).message || 'Docker daemon unreachable'};
    }
  }

  async getHostSpecs(): Promise<HostSpecs> {
    const disk = getDiskStats();
    try {
      const info = await this.docker.info();
      const hasDockerMem = typeof info.MemTotal === 'number' && info.MemTotal > 0;
      const hasDockerCpu = typeof info.NCPU === 'number' && info.NCPU > 0;
      const totalMemBytes = hasDockerMem ? info.MemTotal : os.totalmem();
      const ncpu = hasDockerCpu ? info.NCPU : os.cpus().length;
      const dockerOs = typeof info.OperatingSystem === 'string' && info.OperatingSystem.trim() ? info.OperatingSystem.trim() : null;
      const kernel = typeof info.KernelVersion === 'string' ? info.KernelVersion : '';
      const isWsl = /docker desktop/i.test(dockerOs || '') || /microsoft|wsl/i.test(kernel);
      return {
        cpuCoresTotal: Math.max(1, ncpu),
        memoryTotalMb: Math.max(1024, Math.floor(totalMemBytes / (1024 * 1024))),
        hostCpuPercent: getCpuPercentFromOs(),
        dockerOs,
        isWsl,
        hostSpecsSource: hasDockerMem || hasDockerCpu ? 'docker-info' : 'os',
        ...disk,
      };
    } catch {
      const kernel = os.release();
      return {
        cpuCoresTotal: Math.max(1, os.cpus().length),
        memoryTotalMb: Math.max(1024, Math.floor(os.totalmem() / (1024 * 1024))),
        hostCpuPercent: getCpuPercentFromOs(),
        dockerOs: null,
        isWsl: /microsoft|wsl/i.test(kernel),
        hostSpecsSource: 'os',
        ...disk,
      };
    }
  }

  async ensureServerFiles(server: ServerRecord): Promise<void> {
    fs.mkdirSync(server.dataDir, {recursive: true});
    const propsPath = path.join(server.dataDir, 'server.properties');
    if (!fs.existsSync(propsPath)) {
      fs.writeFileSync(propsPath, DEFAULT_SERVER_PROPERTIES(server.motd, 25565, server.rconPassword), 'utf8');
    } else {
      const raw = fs.readFileSync(propsPath, 'utf8');
      const props = parseProperties(raw);
      const effectivePassword = server.rconPassword || props['rcon.password'] || '';
      const updates: Record<string, string> = {};
      if (props['server-port'] !== '25565') updates['server-port'] = '25565';
      if (props['enable-rcon'] !== 'true') updates['enable-rcon'] = 'true';
      if (props['rcon.port'] !== '25575') updates['rcon.port'] = '25575';
      if (effectivePassword && props['rcon.password'] !== effectivePassword) {
        updates['rcon.password'] = effectivePassword;
      }
      if (Object.keys(updates).length > 0) {
        fs.writeFileSync(propsPath, updateProperties(raw, updates), 'utf8');
      }
    }
    const eulaPath = path.join(server.dataDir, 'eula.txt');
    if (!fs.existsSync(eulaPath)) {
      fs.writeFileSync(eulaPath, 'eula=true\n', 'utf8');
    }
  }

  private async ensureImage(image: string, serverId: string): Promise<void> {
    try {
      await this.docker.getImage(image).inspect();
      return;
    } catch {
      this.emitSystemLog(serverId, `[McServerDashboard] Pulling Docker image ${image}...`);
    }

    await new Promise<void>((resolve, reject) => {
      this.docker.pull(image, (err: Error | null, stream: NodeJS.ReadableStream) => {
        if (err) return reject(err);
        this.docker.modem.followProgress(stream, (progressErr: Error | null) => {
          if (progressErr) return reject(progressErr);
          resolve();
        });
      });
    });
    this.emitSystemLog(serverId, `[McServerDashboard] Image ${image} ready.`);
  }

  private emitSystemLog(serverId: string, text: string): void {
    const line = parseLogLine(text, ++this.logSeq);
    this.emitter.emit('log', serverId, line);
  }

  async createContainer(server: ServerRecord, startAfter = false): Promise<string> {
    await this.ensureServerFiles(server);
    const javaTag = server.javaTag || detectJavaRuntime(server.version).javaTag;
    const image = getItzgImage(javaTag);
    await this.ensureImage(image, server.id);

    const env = [
      'EULA=TRUE',
      `TYPE=${server.type}`,
      `VERSION=${server.version}`,
      `MEMORY=${server.memoryMb}M`,
      `MOTD=${server.motd}`,
      'ENABLE_RCON=true',
      `RCON_PASSWORD=${server.rconPassword}`,
      'RCON_PORT=25575',
      'RCON_HOST=127.0.0.1',
      'STOP_DURATION=30',
      'SERVER_PORT=25565',
      'OVERRIDE_SERVER_PROPERTIES=false',
      'CREATE_CONSOLE_IN_PIPE=true',
      'TZ=UTC',
    ];

    if (server.type === 'FORGE') {
      const forgeVersion = server.loaderVersion || (await resolveForgeVersion(server.version));
      if (forgeVersion) {
        env.push(`FORGE_VERSION=${forgeVersion}`);
        this.emitSystemLog(server.id, `[McServerDashboard] Using Forge build ${forgeVersion} for Minecraft ${server.version}.`);
      } else {
        env.push('FORGE_VERSION=LATEST');
        this.emitSystemLog(server.id, `[McServerDashboard] Forge promotions unavailable; falling back to FORGE_VERSION=LATEST for Minecraft ${server.version}.`);
      }
    } else if (server.type === 'NEOFORGE') {
      const neoForgeVersion = server.loaderVersion || (await resolveNeoForgeVersion(server.version));
      if (neoForgeVersion) {
        env.push(`NEOFORGE_VERSION=${neoForgeVersion}`);
        this.emitSystemLog(server.id, `[McServerDashboard] Using NeoForge build ${neoForgeVersion} for Minecraft ${server.version}.`);
      } else {
        env.push('NEOFORGE_VERSION=latest');
        this.emitSystemLog(server.id, `[McServerDashboard] NeoForge Maven unavailable; falling back to NEOFORGE_VERSION=latest for Minecraft ${server.version}.`);
      }
    }

    const hostBindDir = path.posix.join(config.hostDataDir.replace(/\\/g, '/'), server.id);
    const container = await this.docker.createContainer({
      name: server.containerName,
      Image: image,
      Tty: false,
      OpenStdin: false,
      Labels: {
        [config.panelLabel]: 'true',
        'mcserverdashboard.id': server.id,
        'mcserverdashboard.name': server.name,
      },
      Env: env,
      ExposedPorts: {
        '25565/tcp': {},
      },
      HostConfig: {
        Binds: [`${hostBindDir}:/data`],
        PortBindings: {
          '25565/tcp': [{HostPort: String(server.port)}],
        },
        Memory: server.memoryMb * 1024 * 1024,
        NanoCpus: Math.round(server.cpuCores * 1_000_000_000),
        RestartPolicy: {Name: server.restartPolicy},
        NetworkMode: config.dockerNetwork,
      },
    });

    if (startAfter) {
      this.emitter.emit('status', server.id, 'starting');
      try {
        await container.start();
      } catch (err) {
        await container.remove({force: true}).catch(() => {});
        this.emitter.emit('status', server.id, 'error');
        throw err;
      }
    }
    return container.id;
  }

  async recreateContainer(server: ServerRecord, wasRunning: boolean): Promise<string> {
    // 1. Ensure server files & pull required image BEFORE touching the existing container
    await this.ensureServerFiles(server);
    const javaTag = server.javaTag || detectJavaRuntime(server.version).javaTag;
    const image = getItzgImage(javaTag);
    await this.ensureImage(image, server.id);

    const oldContainer = await this.getContainer(server);
    const rollbackName = `${server.containerName}-rollback-${Date.now()}`;
    let renamedOld = false;
    let stoppedOld = false;

    if (oldContainer) {
      try {
        const inspect = await oldContainer.inspect();
        if (inspect?.State?.Running) {
          await oldContainer.stop({t: 15});
          stoppedOld = true;
        }
      } catch {
        // ignore if already stopped
      }
      await oldContainer.rename({name: rollbackName});
      renamedOld = true;
    }

    try {
      const newContainerId = await this.createContainer(server, wasRunning);
      if (oldContainer) {
        await oldContainer.remove({force: true}).catch(() => {});
      }
      return newContainerId;
    } catch (err) {
      // Remove any newly created container that shares the target name (never touch oldContainer)
      try {
        const candidate = this.docker.getContainer(server.containerName);
        const info = await candidate.inspect().catch(() => null);
        if (info && (!oldContainer || info.Id !== oldContainer.id)) {
          await candidate.remove({force: true}).catch(() => {});
        }
      } catch {
        // best effort
      }

      // Restore the old container name and restart it if we had stopped it
      if (oldContainer && renamedOld) {
        await oldContainer.rename({name: server.containerName}).catch(() => {});
        if (wasRunning && stoppedOld) {
          await oldContainer.start().catch(() => {});
        }
      }
      throw err;
    }
  }

  private async getContainer(server: ServerRecord): Promise<Docker.Container | null> {
    const idOrName = server.containerId || server.containerName;
    try {
      const c = this.docker.getContainer(idOrName);
      await c.inspect();
      return c;
    } catch {
      try {
        const c = this.docker.getContainer(server.containerName);
        await c.inspect();
        return c;
      } catch {
        return null;
      }
    }
  }

  async startServer(server: ServerRecord): Promise<void> {
    if (this.stoppingServers.has(server.id)) {
      throw new Error('Server is currently stopping. Please wait a moment.');
    }
    const container = await this.getContainer(server);
    if (!container) {
      throw new Error(`Container ${server.containerName} not found. Try recreating the container.`);
    }
    const inspect = await container.inspect().catch(() => null);
    if (inspect?.State?.Running) {
      this.emitter.emit('status', server.id, 'online');
      return;
    }
    await this.ensureServerFiles(server);
    this.rconBackoffUntil.delete(server.id);
    this.emitter.emit('status', server.id, 'starting');
    this.emitSystemLog(server.id, `[McServerDashboard] Starting container ${server.containerName}...`);
    await container.start();
    this.emitter.emit('status', server.id, 'online');
  }

  async stopServer(server: ServerRecord): Promise<void> {
    if (this.stoppingServers.has(server.id)) {
      return;
    }
    const container = await this.getContainer(server);
    if (!container) return;

    const inspect = await container.inspect().catch(() => null);
    if (!inspect?.State?.Running) {
      this.emitter.emit('status', server.id, 'offline');
      return;
    }

    this.stoppingServers.add(server.id);
    this.emitter.emit('status', server.id, 'stopping');
    this.emitSystemLog(server.id, '[McServerDashboard] Stopping server gracefully...');
    let stopError: unknown = null;
    try {
      // itzg/minecraft-server's mc-server-runner handles SIGTERM gracefully
      // (flushing worlds and stopping cleanly), avoiding double-stop RCON errors.
      await container.stop({t: 30});
    } catch (err) {
      const code = (err as {statusCode?: number}).statusCode;
      if (code !== 304) stopError = err;
    } finally {
      this.stoppingServers.delete(server.id);
    }
    if (stopError) {
      const refreshed = await container.inspect().catch(() => null);
      this.emitter.emit('status', server.id, refreshed?.State?.Running ? 'online' : 'offline');
      throw stopError;
    }
    this.playerCache.delete(server.id);
    this.emitter.emit('status', server.id, 'offline');
    this.emitSystemLog(server.id, '[McServerDashboard] Server stopped cleanly.');
  }

  async killServer(server: ServerRecord): Promise<void> {
    if (this.stoppingServers.has(server.id)) {
      throw new Error('Server is currently stopping. Please wait a moment.');
    }
    const container = await this.getContainer(server);
    if (!container) return;
    this.stoppingServers.add(server.id);
    this.emitter.emit('status', server.id, 'stopping');
    this.emitSystemLog(server.id, '[McServerDashboard] Force killing container (SIGKILL)...');
    let killError: unknown = null;
    try {
      await container.kill({signal: 'SIGKILL'});
    } catch (err) {
      const code = (err as {statusCode?: number}).statusCode;
      if (code !== 409 && code !== 304) killError = err;
    } finally {
      this.stoppingServers.delete(server.id);
    }
    if (killError) {
      const refreshed = await container.inspect().catch(() => null);
      this.emitter.emit('status', server.id, refreshed?.State?.Running ? 'online' : 'offline');
      throw killError;
    }
    this.playerCache.delete(server.id);
    this.rconBackoffUntil.delete(server.id);
    this.emitter.emit('status', server.id, 'offline');
    this.emitSystemLog(server.id, '[McServerDashboard] Container terminated.');
  }

  async restartServer(server: ServerRecord): Promise<void> {
    await this.stopServer(server);
    await this.startServer(server);
  }

  private async removeContainerOnly(server: ServerRecord): Promise<void> {
    const container = await this.getContainer(server);
    if (!container) return;
    try {
      await container.stop({t: 10});
    } catch {
      // ignore already stopped
    }
    try {
      await container.remove({force: true});
    } catch {
      // ignore already gone
    }
  }

  async removeServer(server: ServerRecord): Promise<void> {
    this.rconBackoffUntil.delete(server.id);
    this.playerCache.delete(server.id);
    await this.removeContainerOnly(server);
  }

  private getEffectiveRconTarget(server: ServerRecord): {host: string; port: string; password: string} {
    let host = '127.0.0.1';
    let port = '25575';
    let password = server.rconPassword;
    try {
      const propsPath = path.join(server.dataDir, 'server.properties');
      if (fs.existsSync(propsPath)) {
        const props = parseProperties(fs.readFileSync(propsPath, 'utf8'));
        const rawIp = (props['server-ip'] || '').trim();
        if (rawIp && rawIp !== '0.0.0.0' && rawIp !== '::') {
          host = rawIp;
        }
        const rawPort = Number.parseInt(props['rcon.port'] || '', 10);
        if (Number.isInteger(rawPort) && rawPort >= 1024 && rawPort <= 65535) {
          port = String(rawPort);
        }
        if (!password && props['rcon.password']) {
          password = props['rcon.password'];
        }
      }
    } catch {
      // fall back to DB/default target
    }
    return {host, port, password};
  }

  private async runDockerExec(
    container: Docker.Container,
    cmd: string[],
    timeoutMs: number
  ): Promise<{outText: string; errText: string; exitCode: number | null; timedOut: boolean}> {
    const exec = await container.exec({
      Cmd: cmd,
      AttachStdout: true,
      AttachStderr: true,
    });
    const stream = await exec.start({hijack: false, stdin: false});
    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    stdout.on('data', (chunk: Buffer) => outChunks.push(chunk));
    stderr.on('data', (chunk: Buffer) => errChunks.push(chunk));
    this.docker.modem.demuxStream(stream, stdout, stderr);

    let timedOut = false;
    await new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        timedOut = true;
        (stream as {destroy?: () => void}).destroy?.();
        finish();
      }, timeoutMs);
      stream.on('end', finish);
      stream.on('close', finish);
      stream.on('error', finish);
    });

    const info = timedOut ? null : await exec.inspect().catch(() => null);
    return {
      outText: stripAnsi(Buffer.concat(outChunks).toString('utf8')).replace(/\r/g, '').trim(),
      errText: stripAnsi(Buffer.concat(errChunks).toString('utf8')).replace(/\r/g, '').trim(),
      exitCode: typeof info?.ExitCode === 'number' ? info.ExitCode : null,
      timedOut,
    };
  }

  async executeCommand(server: ServerRecord, command: string, silent = false): Promise<string> {
    if (this.stoppingServers.has(server.id)) {
      if (silent) return '';
      throw new Error('Server is currently stopping.');
    }
    if (silent) {
      if (this.rconCommandInFlight.has(server.id)) return '';
      if (Date.now() < (this.rconBackoffUntil.get(server.id) ?? 0)) return '';
    }
    const container = await this.getContainer(server);
    if (!container) {
      if (silent) return '';
      throw new Error('Server container is not running.');
    }
    const inspect = await container.inspect().catch(() => null);
    if (!inspect?.State?.Running) {
      this.playerCache.delete(server.id);
      this.emitter.emit('status', server.id, 'offline');
      if (silent) return '';
      throw new Error('Server container is not running.');
    }

    // Intercept stop command so Docker marks the container intentionally stopped
    // (prevents RestartPolicy 'unless-stopped' from auto-restarting it and keeps UI status accurate).
    if (!silent && /^stop$/i.test(command.trim())) {
      this.emitSystemLog(server.id, `[McServerDashboard] > /${command}`);
      void this.stopServer(server).catch((err) => {
        this.emitSystemLog(server.id, `[McServerDashboard] Stop error: ${(err as Error).message}`);
      });
      return 'Stopping server gracefully...';
    }

    if (!silent) {
      this.emitSystemLog(server.id, `[McServerDashboard] > /${command}`);
      this.rconCommandInFlight.add(server.id);
    }

    try {
      const {host, port, password} = this.getEffectiveRconTarget(server);
      const rconCmd = ['rcon-cli', '--host', host, '--port', port, '--password', password, command];
      const timeoutMs = silent ? 4000 : 8000;

      if (!password) {
        if (silent) return '';
        const pipeFallback = await this.runDockerExec(
          container,
          ['sh', '-c', 'pipe="${CONSOLE_IN_PIPE:-/tmp/minecraft-console-in}"; test -p "$pipe" && exec mc-send-to-console "$1"', '--', command],
          5000
        );
        if (pipeFallback.exitCode === 0) {
          this.emitSystemLog(server.id, '[McServerDashboard] RCON password missing — command sent directly to server console.');
          return 'Command sent directly to server console.';
        }
        const msg = 'RCON password is missing. Restart the server (or recreate the container in Server Config) to re-enable RCON.';
        this.emitSystemLog(server.id, `[McServerDashboard] ${msg}`);
        return msg;
      }

      let result = await this.runDockerExec(container, rconCmd, timeoutMs);
      let combined = result.outText || result.errText;
      const isTransient = (text: string, timedOut: boolean) =>
        timedOut || /connection refused|i\/o timeout|connection reset|EOF/i.test(text);
      const isRefused = (text: string) => /connection refused/i.test(text);

      // Retry once briefly on transient connection errors/timeouts (e.g. heavy Forge GC pauses)
      if (
        !silent &&
        !this.stoppingServers.has(server.id) &&
        (result.exitCode !== 0 || result.timedOut) &&
        isTransient(combined, result.timedOut)
      ) {
        await new Promise((r) => setTimeout(r, 600));
        if (!this.stoppingServers.has(server.id)) {
          result = await this.runDockerExec(container, rconCmd, timeoutMs);
          combined = result.outText || result.errText;
        }
      }

      if (silent) {
        if ((result.exitCode !== 0 && isRefused(combined)) || result.timedOut) {
          this.rconBackoffUntil.set(server.id, Date.now() + 45_000);
          return '';
        }
        if (result.exitCode === 0) {
          this.rconBackoffUntil.delete(server.id);
        }
        return combined;
      }

      if (result.exitCode !== 0 && isRefused(combined) && !this.stoppingServers.has(server.id)) {
        // Fallback to direct stdin pipe when RCON isn't listening (e.g. modpack booted without RCON)
        const pipeFallback = await this.runDockerExec(
          container,
          ['sh', '-c', 'pipe="${CONSOLE_IN_PIPE:-/tmp/minecraft-console-in}"; test -p "$pipe" && exec mc-send-to-console "$1"', '--', command],
          5000
        );
        if (pipeFallback.exitCode === 0) {
          this.rconBackoffUntil.set(server.id, Date.now() + 45_000);
          this.emitSystemLog(server.id, '[McServerDashboard] RCON unavailable — command sent directly to server console.');
          return 'Command sent directly to server console (RCON unavailable).';
        }

        this.rconBackoffUntil.set(server.id, Date.now() + 45_000);
        if (combined) {
          for (const line of combined.split('\n')) {
            if (line.trim()) this.emitSystemLog(server.id, `[RCON] ${line.trimEnd()}`);
          }
        }
        this.emitSystemLog(
          server.id,
          `[McServerDashboard] RCON is not accepting connections on ${host}:${port}. Restart the server (or recreate the container in Server Config) to re-enable RCON and direct console input.`
        );
        return combined;
      }

      if (result.exitCode === 0) {
        this.rconBackoffUntil.delete(server.id);
      }

      if (!this.stoppingServers.has(server.id)) {
        if (combined) {
          for (const line of combined.split('\n')) {
            if (line.trim()) {
              this.emitSystemLog(server.id, `[RCON] ${line.trimEnd()}`);
            }
          }
        } else if (result.timedOut) {
          this.emitSystemLog(server.id, '[McServerDashboard] Command timed out waiting for RCON response (server may be overloaded).');
        }
      }
      return combined;
    } finally {
      if (!silent) {
        this.rconCommandInFlight.delete(server.id);
      }
    }
  }

  private async getCachedDiskMb(server: ServerRecord): Promise<number> {
    const cached = this.diskCache.get(server.id);
    if (cached && Date.now() - cached.checkedAt < 30_000) {
      return Math.round(cached.bytes / (1024 * 1024));
    }
    const bytes = await calculateDirectorySizeBytes(server.dataDir);
    this.diskCache.set(server.id, {bytes, checkedAt: Date.now()});
    return Math.round(bytes / (1024 * 1024));
  }

  async getServerMetrics(server: ServerRecord): Promise<ServerMetrics> {
    const diskUsedMb = await this.getCachedDiskMb(server);
    const diskQuotaMb = 10240; // 10 GB display baseline for disk bar
    const maxPlayers = getMaxPlayersFromProperties(server.dataDir);
    const offlineMetrics: ServerMetrics = {
      status: 'offline',
      cpuPercent: 0,
      memoryUsedMb: 0,
      memoryLimitMb: server.memoryMb,
      memoryPercent: 0,
      diskUsedMb,
      diskQuotaMb,
      diskPercent: Math.min(100, Math.round((diskUsedMb / diskQuotaMb) * 100)),
      playersOnline: 0,
      playersMax: maxPlayers,
      tps: null,
      uptimeSeconds: 0,
    };

    const container = await this.getContainer(server);
    if (!container) return offlineMetrics;

    try {
      const inspect = await container.inspect();
      const running = Boolean(inspect.State?.Running);
      const health = inspect.State?.Health?.Status;
      if (!running) return offlineMetrics;

      const status: ServerStatus = health === 'starting' ? 'starting' : 'online';
      const stats = await container.stats({stream: false});
      const cpuDelta = (stats.cpu_stats?.cpu_usage?.total_usage || 0) - (stats.precpu_stats?.cpu_usage?.total_usage || 0);
      const sysDelta = (stats.cpu_stats?.system_cpu_usage || 0) - (stats.precpu_stats?.system_cpu_usage || 0);
      const onlineCpus = stats.cpu_stats?.online_cpus || Math.max(1, server.cpuCores);
      const cpuRaw = sysDelta > 0 && cpuDelta > 0 ? (cpuDelta / sysDelta) * onlineCpus * 100 : 0;
      const cpuPercent = Math.min(100, Math.round((cpuRaw / Math.max(0.5, server.cpuCores)) * 10) / 10);

      const memUsageBytes = stats.memory_stats?.usage || 0;
      const memStats = (stats.memory_stats?.stats || {}) as Record<string, number | undefined>;
      const memCacheBytes = memStats.inactive_file ?? memStats.cache ?? 0;
      const memUsedMb = Math.max(0, Math.round((memUsageBytes - memCacheBytes) / (1024 * 1024)));
      const memLimitMb = server.memoryMb;
      const memoryPercent = Math.min(100, Math.round((memUsedMb / Math.max(1, memLimitMb)) * 100));

      const startedAt = inspect.State?.StartedAt ? Date.parse(inspect.State.StartedAt) : Date.now();
      const uptimeSeconds = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));

      // Lightly poll player count via silent RCON every 20 seconds when healthy
      let playersOnline = this.playerCache.get(server.id)?.online ?? 0;
      const cached = this.playerCache.get(server.id);
      if (status === 'online' && !this.stoppingServers.has(server.id) && (!cached || Date.now() - cached.checkedAt > 20_000)) {
        this.playerCache.set(server.id, {online: playersOnline, max: maxPlayers, checkedAt: Date.now()});
        this.executeCommand(server, 'list', true)
          .then((res) => {
            const m = res.match(/There are (\d+) of a max of (\d+)/i);
            if (m) {
              this.playerCache.set(server.id, {
                online: Number.parseInt(m[1], 10),
                max: Number.parseInt(m[2], 10),
                checkedAt: Date.now(),
              });
            }
          })
          .catch(() => {
            // ignore RCON not ready
          });
      }

      return {
        status,
        cpuPercent,
        memoryUsedMb: memUsedMb,
        memoryLimitMb: memLimitMb,
        memoryPercent,
        diskUsedMb,
        diskQuotaMb,
        diskPercent: Math.min(100, Math.round((diskUsedMb / diskQuotaMb) * 100)),
        playersOnline,
        playersMax: this.playerCache.get(server.id)?.max ?? maxPlayers,
        tps: status === 'online' ? 20.0 : null,
        uptimeSeconds,
      };
    } catch {
      return {...offlineMetrics, status: 'error'};
    }
  }

  async getRecentLogs(server: ServerRecord, tail = 150): Promise<LogLine[]> {
    const container = await this.getContainer(server);
    if (!container) {
      return [parseLogLine(`[McServerDashboard] Container ${server.containerName} is not created or offline.`, ++this.logSeq)];
    }
    try {
      const buf = await container.logs({stdout: true, stderr: true, tail, timestamps: false});
      const text = this.stripDockerHeaders(buf);
      return text
        .split('\n')
        .filter((l) => l.trim().length > 0)
        .map((l) => parseLogLine(l, ++this.logSeq));
    } catch (err) {
      return [parseLogLine(`[McServerDashboard] Could not read logs: ${(err as Error).message}`, ++this.logSeq)];
    }
  }

  private stripDockerHeaders(buf: Buffer | string): string {
    if (typeof buf === 'string') return buf;
    if (buf.length === 0) return '';
    const chunks: string[] = [];
    let offset = 0;
    while (offset + 8 <= buf.length) {
      const streamType = buf[offset];
      if (
        (streamType !== 0 && streamType !== 1 && streamType !== 2) ||
        buf[offset + 1] !== 0 ||
        buf[offset + 2] !== 0 ||
        buf[offset + 3] !== 0
      ) {
        return buf.toString('utf8');
      }
      const size = buf.readUInt32BE(offset + 4);
      if (offset + 8 + size > buf.length) {
        chunks.push(buf.subarray(offset + 8).toString('utf8'));
        break;
      }
      chunks.push(buf.subarray(offset + 8, offset + 8 + size).toString('utf8'));
      offset += 8 + size;
    }
    return chunks.length > 0 ? chunks.join('') : buf.toString('utf8');
  }

  attachLogStream(server: ServerRecord, onLine: (line: LogLine) => void): LogStreamHandle {
    let closed = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let activeStream: NodeJS.ReadableStream | null = null;
    let activeAuxStreams: PassThrough[] = [];
    let activeContainerId: string | null = null;
    let lastDockerTs: string | null = null;
    let hasConnectedOnce = false;
    let waitingSinceSec: number | null = null;

    const seenKeys = new Set<string>();
    const seenOrder: string[] = [];
    const rememberKey = (key: string): boolean => {
      if (seenKeys.has(key)) return false;
      seenKeys.add(key);
      seenOrder.push(key);
      if (seenOrder.length > 500) {
        const oldest = seenOrder.shift();
        if (oldest) seenKeys.delete(oldest);
      }
      return true;
    };

    const offSystem = this.onLogLine((id, line) => {
      if (id === server.id && !closed) onLine(line);
    });

    const destroyStreamSafe = (s: unknown) => {
      if (s && typeof s === 'object' && 'destroy' in s && typeof (s as {destroy: () => void}).destroy === 'function') {
        try {
          (s as {destroy: () => void}).destroy();
        } catch {
          // ignore destroy errors
        }
      }
    };

    const destroyActiveStreams = () => {
      const main = activeStream;
      const aux = activeAuxStreams;
      activeStream = null;
      activeAuxStreams = [];
      for (const s of aux) destroyStreamSafe(s);
      destroyStreamSafe(main);
    };

    const createLineDecoder = (onRawLine: (raw: string) => void) => {
      const decoder = new StringDecoder('utf8');
      let remainder = '';
      return {
        push(chunk: Buffer | string) {
          remainder += typeof chunk === 'string' ? chunk : decoder.write(chunk);
          const lines = remainder.split('\n');
          remainder = lines.pop() ?? '';
          for (const raw of lines) onRawLine(raw);
        },
        flush() {
          remainder += decoder.end();
          if (remainder.length > 0) {
            const tail = remainder;
            remainder = '';
            onRawLine(tail);
          }
        },
      };
    };

    let lastDockerTsMs = -1;
    const emitDockerLine = (rawLine: string) => {
      if (closed) return;
      const {ts, text} = stripDockerTimestampPrefix(rawLine);
      if (ts) {
        const tsMs = Date.parse(ts);
        if (Number.isFinite(tsMs) && tsMs >= lastDockerTsMs) {
          lastDockerTs = ts;
          lastDockerTsMs = tsMs;
        } else if (!lastDockerTs) {
          lastDockerTs = ts;
        }
      }
      if (text.trim().length === 0) return;
      if (ts && !rememberKey(`${ts}|${text}`)) return;
      onLine(parseLogLine(text, ++this.logSeq));
    };

    const scheduleReconnect = (delayMs = 1500) => {
      if (closed || reconnectTimer) return;
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        void connect();
      }, delayMs);
      if (typeof reconnectTimer.unref === 'function') {
        reconnectTimer.unref();
      }
    };

    const markOfflineIfChanged = () => {
      if (activeContainerId !== null) {
        this.playerCache.delete(server.id);
        this.emitter.emit('status', server.id, 'offline');
      }
      if (waitingSinceSec === null) {
        waitingSinceSec = Math.max(0, Math.floor(Date.now() / 1000) - 1);
      }
    };

    const connect = async (): Promise<void> => {
      if (closed) return;
      try {
        const container = await this.getContainer(server).catch(() => null);
        if (closed) return;
        if (!container) {
          markOfflineIfChanged();
          activeContainerId = null;
          lastDockerTs = null;
          seenKeys.clear();
          seenOrder.length = 0;
          scheduleReconnect(1500);
          return;
        }

        const info = await container.inspect().catch(() => null);
        if (closed) return;
        if (!info?.State?.Running) {
          markOfflineIfChanged();
          if (activeContainerId && info?.Id && activeContainerId !== info.Id) {
            lastDockerTs = null;
            seenKeys.clear();
            seenOrder.length = 0;
          }
          scheduleReconnect(1500);
          return;
        }

        const containerId = info.Id || server.containerName;
        const isNewContainer = activeContainerId !== null && activeContainerId !== containerId;
        if (isNewContainer) {
          lastDockerTs = null;
          seenKeys.clear();
          seenOrder.length = 0;
        }

        const logOpts: Docker.ContainerLogsOptions & {follow: true} = {
          follow: true,
          stdout: true,
          stderr: true,
          timestamps: true,
        };

        if (lastDockerTs && !isNewContainer) {
          const tsMs = Date.parse(lastDockerTs);
          if (Number.isFinite(tsMs)) {
            logOpts.since = Math.max(0, Math.floor(tsMs / 1000) - 1);
          } else {
            logOpts.tail = 50;
          }
        } else if (isNewContainer) {
          logOpts.tail = 100;
        } else if (waitingSinceSec !== null) {
          logOpts.since = waitingSinceSec;
        } else if (!hasConnectedOnce) {
          logOpts.tail = 0;
        } else {
          logOpts.tail = 50;
        }

        activeContainerId = containerId;
        hasConnectedOnce = true;
        waitingSinceSec = null;

        const stream = await container.logs(logOpts);
        if (closed || !stream) {
          destroyStreamSafe(stream);
          return;
        }

        activeStream = stream;
        const stdoutDec = createLineDecoder(emitDockerLine);
        const stderrDec = createLineDecoder(emitDockerLine);

        if (info.Config?.Tty) {
          stream.on('data', (chunk: Buffer | string) => {
            if (!closed) stdoutDec.push(chunk);
          });
        } else {
          const stdout = new PassThrough();
          const stderr = new PassThrough();
          activeAuxStreams = [stdout, stderr];
          stdout.on('data', (chunk: Buffer) => {
            if (!closed) stdoutDec.push(chunk);
          });
          stderr.on('data', (chunk: Buffer) => {
            if (!closed) stderrDec.push(chunk);
          });
          stdout.on('error', () => {
            // handled via source stream lifecycle
          });
          stderr.on('error', () => {
            // handled via source stream lifecycle
          });
          this.docker.modem.demuxStream(stream, stdout, stderr);
        }

        let finished = false;
        const handleStreamDone = () => {
          if (finished) return;
          finished = true;
          stdoutDec.flush();
          stderrDec.flush();
          destroyActiveStreams();
          if (closed) return;
          void (async () => {
            const c = await this.getContainer(server).catch(() => null);
            const latest = c ? await c.inspect().catch(() => null) : null;
            if (!closed && (!c || !latest?.State?.Running)) {
              this.playerCache.delete(server.id);
              this.emitter.emit('status', server.id, 'offline');
              if (waitingSinceSec === null) {
                waitingSinceSec = Math.max(0, Math.floor(Date.now() / 1000) - 1);
              }
            }
          })();
          scheduleReconnect(1500);
        };

        stream.on('end', handleStreamDone);
        stream.on('close', handleStreamDone);
        stream.on('error', handleStreamDone);
      } catch {
        destroyActiveStreams();
        if (!closed) scheduleReconnect(1500);
      }
    };

    void connect();

    return {
      stop: () => {
        closed = true;
        if (reconnectTimer) {
          clearTimeout(reconnectTimer);
          reconnectTimer = null;
        }
        offSystem();
        destroyActiveStreams();
      },
    };
  }

  async listUsedHostPorts(): Promise<number[]> {
    const used = new Set<number>();
    try {
      const containers = await this.docker.listContainers({all: true});
      for (const c of containers) {
        for (const p of c.Ports || []) {
          if (p.PublicPort) used.add(p.PublicPort);
        }
      }
    } catch {
      // ignore docker unreachable
    }
    return Array.from(used);
  }

  onStatusChange(listener: (serverId: string, status: ServerStatus) => void): () => void {
    this.emitter.on('status', listener);
    return () => this.emitter.off('status', listener);
  }

  onLogLine(listener: (serverId: string, line: LogLine) => void): () => void {
    this.emitter.on('log', listener);
    return () => this.emitter.off('log', listener);
  }

  async restartSftpContainer(): Promise<void> {
    try {
      const c = this.docker.getContainer(config.sftpContainerName);
      await c.restart({t: 5});
    } catch {
      // ignore if sftp container is not running alongside panel
    }
  }

  async isSftpContainerRunning(): Promise<boolean> {
    try {
      const c = this.docker.getContainer(config.sftpContainerName);
      const info = await c.inspect();
      return Boolean(info.State?.Running);
    } catch {
      return false;
    }
  }
}

/* ============================================================================
 * OPT-IN DEMO RUNTIME (activated ONLY when DEMO_MODE=true)
 * Uses real filesystem directories + SQLite metadata for Docker-less previewing
 * ============================================================================ */
const DEMO_PLAYER_POOL = [
  'AlexBuilder',
  'SteveMiner',
  'ElenaCraft',
  'MarcoRedstone',
  'LucaPvP',
  'GiuliaBuild',
  'MatteoTech',
  'SofiaFarm',
  'DavideNether',
  'ChiaraEnd',
  'FedeModded',
  'SaraAlch',
  'NicoChunk',
  'ValeLoot',
];

function demoUuid(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = ((hash << 5) - hash + name.charCodeAt(i)) | 0;
  }
  const hex = Math.abs(hash).toString(16).padStart(8, '0');
  return `${hex}-0000-4000-8000-${hex}0000`;
}

function readDemoJson<T>(filePath: string): T[] {
  try {
    if (!fs.existsSync(filePath)) return [];
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown;
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

interface DemoState {
  status: ServerStatus;
  startedAt: number | null;
  playersOnline: number;
  onlinePlayers: string[];
  baseCpu: number;
  logs: LogLine[];
  diskBytes: number;
  diskCheckedAt: number;
}

export class DemoRuntime implements ContainerRuntime {
  readonly isDemo = true;
  private emitter = new EventEmitter();
  private states = new Map<string, DemoState>();
  private logSeq = 0;

  constructor() {
    this.emitter.setMaxListeners(100);
  }

  async init(): Promise<void> {
    console.log('[DemoRuntime] DEMO_MODE=true enabled. Using local simulated container adapter.');
  }

  async getDockerStatus(): Promise<{connected: boolean; error: string | null}> {
    return {connected: true, error: null};
  }

  async getHostSpecs(): Promise<HostSpecs> {
    const disk = getDiskStats();
    const totalMem = Math.max(16384, Math.floor(os.totalmem() / (1024 * 1024)));
    const cores = Math.max(8, os.cpus().length);
    return {
      cpuCoresTotal: cores,
      memoryTotalMb: totalMem,
      hostCpuPercent: Math.round((14 + Math.random() * 12) * 10) / 10,
      dockerOs: 'DEMO_MODE',
      isWsl: false,
      hostSpecsSource: 'demo',
      ...disk,
    };
  }

  private getState(server: ServerRecord): DemoState {
    let state = this.states.get(server.id);
    if (!state) {
      state = {
        status: 'offline',
        startedAt: null,
        playersOnline: 0,
        onlinePlayers: [],
        baseCpu: 8 + Math.random() * 14,
        logs: [
          parseLogLine(`[${formatTimeNow()}] [McServerDashboard/INFO]: Container ${server.containerName} initialized (${server.type} ${server.version}, ${server.javaLabel}).`, ++this.logSeq),
          parseLogLine(`[${formatTimeNow()}] [McServerDashboard/INFO]: DEMO_MODE is active — container lifecycle is simulated.`, ++this.logSeq),
        ],
        diskBytes: 0,
        diskCheckedAt: 0,
      };
      this.states.set(server.id, state);
    }
    return state;
  }

  private pushLog(server: ServerRecord, text: string): void {
    const state = this.getState(server);
    const line = parseLogLine(text, ++this.logSeq);
    state.logs.push(line);
    if (state.logs.length > 300) state.logs.splice(0, state.logs.length - 300);
    this.emitter.emit('log', server.id, line);
  }

  async ensureServerFiles(server: ServerRecord): Promise<void> {
    fs.mkdirSync(server.dataDir, {recursive: true});
    fs.mkdirSync(path.join(server.dataDir, 'world'), {recursive: true});
    fs.mkdirSync(path.join(server.dataDir, 'logs'), {recursive: true});
    if (server.type === 'PAPER') {
      fs.mkdirSync(path.join(server.dataDir, 'plugins'), {recursive: true});
    } else if (server.type === 'FABRIC' || server.type === 'FORGE' || server.type === 'NEOFORGE') {
      fs.mkdirSync(path.join(server.dataDir, 'mods'), {recursive: true});
    }
    const propsPath = path.join(server.dataDir, 'server.properties');
    if (!fs.existsSync(propsPath)) {
      fs.writeFileSync(propsPath, DEFAULT_SERVER_PROPERTIES(server.motd, 25565, server.rconPassword), 'utf8');
    } else {
      const raw = fs.readFileSync(propsPath, 'utf8');
      const props = parseProperties(raw);
      if (
        props['server-port'] !== '25565' ||
        props['enable-rcon'] !== 'true' ||
        props['rcon.port'] !== '25575' ||
        (server.rconPassword && props['rcon.password'] !== server.rconPassword)
      ) {
        const updates: Record<string, string> = {
          'server-port': '25565',
          'enable-rcon': 'true',
          'rcon.port': '25575',
        };
        if (server.rconPassword) {
          updates['rcon.password'] = server.rconPassword;
        }
        fs.writeFileSync(propsPath, updateProperties(raw, updates), 'utf8');
      }
    }
    const eulaPath = path.join(server.dataDir, 'eula.txt');
    if (!fs.existsSync(eulaPath)) {
      fs.writeFileSync(eulaPath, '# Accepted via McServerDashboard\neula=true\n', 'utf8');
    }
    const opsPath = path.join(server.dataDir, 'ops.json');
    if (!fs.existsSync(opsPath)) {
      fs.writeFileSync(opsPath, '[]\n', 'utf8');
    }
    const wlPath = path.join(server.dataDir, 'whitelist.json');
    if (!fs.existsSync(wlPath)) {
      fs.writeFileSync(wlPath, '[]\n', 'utf8');
    }
    const logPath = path.join(server.dataDir, 'logs', 'latest.log');
    if (!fs.existsSync(logPath)) {
      fs.writeFileSync(logPath, `[${formatTimeNow()}] [Server thread/INFO]: Preparing level "world"\n`, 'utf8');
    }
  }

  async createContainer(server: ServerRecord, startAfter = false): Promise<string> {
    await this.ensureServerFiles(server);
    const id = `demo-${server.id.slice(0, 12)}`;
    this.getState(server);
    this.pushLog(server, `[${formatTimeNow()}] [McServerDashboard/INFO]: Created container ${server.containerName} (${id}) on port ${server.port}.`);
    if (startAfter) {
      await this.startServer(server);
    }
    return id;
  }

  async recreateContainer(server: ServerRecord, wasRunning: boolean): Promise<string> {
    this.pushLog(server, `[${formatTimeNow()}] [McServerDashboard/INFO]: Recreating container with ${server.memoryMb} MB RAM, ${server.cpuCores} CPU cores, port ${server.port}...`);
    const id = `demo-${server.id.slice(0, 8)}${Math.random().toString(16).slice(2, 6)}`;
    if (wasRunning) {
      await this.startServer(server);
    } else {
      const st = this.getState(server);
      st.status = 'offline';
      st.startedAt = null;
      this.emitter.emit('status', server.id, 'offline');
    }
    return id;
  }

  async startServer(server: ServerRecord): Promise<void> {
    const state = this.getState(server);
    if (state.status === 'online' || state.status === 'starting') return;
    state.status = 'starting';
    this.emitter.emit('status', server.id, 'starting');
    this.pushLog(server, `[${formatTimeNow()}] [Server thread/INFO]: Starting minecraft server version ${server.version} (${server.type})`);
    this.pushLog(server, `[${formatTimeNow()}] [Server thread/INFO]: Loading properties (${server.memoryMb}M RAM, ${server.cpuCores} vCPU)`);

    setTimeout(() => {
      if (state.status !== 'starting') return;
      this.pushLog(server, `[${formatTimeNow()}] [Server thread/INFO]: Preparing level "world"`);
      this.pushLog(server, `[${formatTimeNow()}] [Server thread/INFO]: Starting remote control listener on 0.0.0.0:25575`);
      state.status = 'online';
      state.startedAt = Date.now();
      state.onlinePlayers = DEMO_PLAYER_POOL.slice(0, 12);
      state.playersOnline = state.onlinePlayers.length;
      this.pushLog(server, `[${formatTimeNow()}] [Server thread/INFO]: Done (2.41s)! For help, type "help"`);
      this.emitter.emit('status', server.id, 'online');
    }, 1200);
  }

  async stopServer(server: ServerRecord): Promise<void> {
    const state = this.getState(server);
    if (state.status === 'offline') return;
    state.status = 'stopping';
    this.emitter.emit('status', server.id, 'stopping');
    this.pushLog(server, `[${formatTimeNow()}] [Server thread/INFO]: Stopping the server`);
    this.pushLog(server, `[${formatTimeNow()}] [Server thread/INFO]: Saving players and worlds...`);
    await new Promise((r) => setTimeout(r, 450));
    state.status = 'offline';
    state.startedAt = null;
    state.onlinePlayers = [];
    state.playersOnline = 0;
    this.pushLog(server, `[${formatTimeNow()}] [Server thread/INFO]: ThreadedAnvilChunkStorage: All dimensions are saved`);
    this.emitter.emit('status', server.id, 'offline');
  }

  async killServer(server: ServerRecord): Promise<void> {
    const state = this.getState(server);
    this.pushLog(server, `[${formatTimeNow()}] [McServerDashboard/WARN]: Sending SIGKILL to ${server.containerName}`);
    state.status = 'offline';
    state.startedAt = null;
    state.onlinePlayers = [];
    state.playersOnline = 0;
    this.emitter.emit('status', server.id, 'offline');
  }

  async restartServer(server: ServerRecord): Promise<void> {
    await this.stopServer(server);
    await this.startServer(server);
  }

  async removeServer(server: ServerRecord): Promise<void> {
    this.states.delete(server.id);
  }

  async executeCommand(server: ServerRecord, command: string, silent = false): Promise<string> {
    const state = this.getState(server);
    if (state.status !== 'online') {
      throw new Error('Server must be online to run console commands.');
    }
    if (!silent) {
      this.pushLog(server, `[${formatTimeNow()}] [RCON/INFO]: > /${command}`);
    }
    const trimmed = command.trim();
    const lower = trimmed.toLowerCase();
    const parts = trimmed.split(/\s+/);
    let response = `Executed command: ${trimmed}`;

    if (lower === 'list') {
      const names = state.onlinePlayers;
      response = `There are ${names.length} of a max of ${getMaxPlayersFromProperties(server.dataDir)} players online: ${names.join(', ')}`;
    } else if (lower.startsWith('op ') && parts[1]) {
      const name = parts[1];
      const opsPath = path.join(server.dataDir, 'ops.json');
      const ops = readDemoJson<{uuid: string; name: string; level: number; bypassesPlayerLimit: boolean}>(opsPath);
      if (!ops.some((o) => o.name.toLowerCase() === name.toLowerCase())) {
        ops.push({uuid: demoUuid(name), name, level: 4, bypassesPlayerLimit: false});
        fs.writeFileSync(opsPath, JSON.stringify(ops, null, 2) + '\n', 'utf8');
      }
      response = `Made ${name} a server operator`;
    } else if (lower.startsWith('deop ') && parts[1]) {
      const name = parts[1];
      const opsPath = path.join(server.dataDir, 'ops.json');
      const ops = readDemoJson<{uuid: string; name: string; level: number; bypassesPlayerLimit: boolean}>(opsPath);
      const next = ops.filter((o) => o.name.toLowerCase() !== name.toLowerCase());
      fs.writeFileSync(opsPath, JSON.stringify(next, null, 2) + '\n', 'utf8');
      response = `Made ${name} no longer a server operator`;
    } else if (lower.startsWith('kick ') && parts[1]) {
      const name = parts[1];
      const reason = parts.slice(2).join(' ').trim();
      state.onlinePlayers = state.onlinePlayers.filter((p) => p.toLowerCase() !== name.toLowerCase());
      state.playersOnline = state.onlinePlayers.length;
      response = reason ? `Kicked ${name}: ${reason}` : `Kicked ${name}`;
    } else if (lower.startsWith('ban ') && parts[1]) {
      const name = parts[1];
      const reason = parts.slice(2).join(' ').trim() || 'Banned by an operator.';
      const banPath = path.join(server.dataDir, 'banned-players.json');
      const bans = readDemoJson<{uuid: string; name: string; created: string; source: string; expires: string; reason: string}>(banPath);
      if (!bans.some((b) => b.name.toLowerCase() === name.toLowerCase())) {
        bans.push({
          uuid: demoUuid(name),
          name,
          created: new Date().toISOString(),
          source: 'Server',
          expires: 'forever',
          reason,
        });
        fs.writeFileSync(banPath, JSON.stringify(bans, null, 2) + '\n', 'utf8');
      }
      state.onlinePlayers = state.onlinePlayers.filter((p) => p.toLowerCase() !== name.toLowerCase());
      state.playersOnline = state.onlinePlayers.length;
      response = `Banned ${name}: ${reason}`;
    } else if (lower.startsWith('pardon ') && parts[1]) {
      const name = parts[1];
      const banPath = path.join(server.dataDir, 'banned-players.json');
      const bans = readDemoJson<{uuid: string; name: string}>(banPath);
      const next = bans.filter((b) => b.name.toLowerCase() !== name.toLowerCase());
      fs.writeFileSync(banPath, JSON.stringify(next, null, 2) + '\n', 'utf8');
      response = `Unbanned ${name}`;
    } else if (lower.startsWith('whitelist add ') && parts[2]) {
      const name = parts[2];
      const wlPath = path.join(server.dataDir, 'whitelist.json');
      const wl = readDemoJson<{uuid: string; name: string}>(wlPath);
      if (!wl.some((w) => w.name.toLowerCase() === name.toLowerCase())) {
        wl.push({uuid: demoUuid(name), name});
        fs.writeFileSync(wlPath, JSON.stringify(wl, null, 2) + '\n', 'utf8');
      }
      response = `Added ${name} to the whitelist`;
    } else if (lower.startsWith('whitelist remove ') && parts[2]) {
      const name = parts[2];
      const wlPath = path.join(server.dataDir, 'whitelist.json');
      const wl = readDemoJson<{uuid: string; name: string}>(wlPath);
      const next = wl.filter((w) => w.name.toLowerCase() !== name.toLowerCase());
      fs.writeFileSync(wlPath, JSON.stringify(next, null, 2) + '\n', 'utf8');
      response = `Removed ${name} from the whitelist`;
    } else if (lower === 'whitelist on' || lower === 'whitelist off') {
      const enabled = lower === 'whitelist on';
      const propsPath = path.join(server.dataDir, 'server.properties');
      if (fs.existsSync(propsPath)) {
        const raw = fs.readFileSync(propsPath, 'utf8');
        fs.writeFileSync(propsPath, updateProperties(raw, {'white-list': enabled}), 'utf8');
      }
      response = enabled ? 'Whitelist is now turned on' : 'Whitelist is now turned off';
    } else if (lower === 'tps') {
      response = 'TPS from last 1m, 5m, 15m: 20.0, 19.98, 20.0';
    } else if (lower.startsWith('time set ')) {
      response = `Set the time to ${trimmed.slice(9)}`;
    } else if (lower.startsWith('weather ')) {
      response = `Set the weather to ${trimmed.slice(8)}`;
    } else if (lower === 'save-all') {
      response = 'Saved the game';
    } else if (lower.startsWith('say ')) {
      response = `[Server] ${trimmed.slice(4)}`;
    } else if (lower === 'stop') {
      setTimeout(() => void this.stopServer(server), 100);
      response = 'Stopping the server';
    }
    if (!silent) {
      this.pushLog(server, `[${formatTimeNow()}] [Server thread/INFO]: ${response}`);
    }
    return response;
  }

  async getServerMetrics(server: ServerRecord): Promise<ServerMetrics> {
    const state = this.getState(server);
    if (Date.now() - state.diskCheckedAt > 15_000) {
      state.diskBytes = await calculateDirectorySizeBytes(server.dataDir);
      state.diskCheckedAt = Date.now();
    }
    const diskUsedMb = Math.max(0, Math.round(state.diskBytes / (1024 * 1024)));
    const diskQuotaMb = 10240;
    const maxPlayers = getMaxPlayersFromProperties(server.dataDir);
    if (state.status !== 'online') {
      return {
        status: state.status,
        cpuPercent: state.status === 'starting' ? 42 : 0,
        memoryUsedMb: state.status === 'starting' ? Math.round(server.memoryMb * 0.35) : 0,
        memoryLimitMb: server.memoryMb,
        memoryPercent: state.status === 'starting' ? 35 : 0,
        diskUsedMb,
        diskQuotaMb,
        diskPercent: Math.min(100, Math.round((diskUsedMb / diskQuotaMb) * 100)),
        playersOnline: 0,
        playersMax: maxPlayers,
        tps: null,
        uptimeSeconds: 0,
      };
    }

    const cpuPercent = Math.min(100, Math.max(1, Math.round((state.baseCpu + (Math.random() * 6 - 3)) * 10) / 10));
    const memRatio = 0.42 + (state.playersOnline * 0.04) + Math.random() * 0.05;
    const memoryUsedMb = Math.min(server.memoryMb, Math.round(server.memoryMb * memRatio));
    const uptimeSeconds = state.startedAt ? Math.max(0, Math.floor((Date.now() - state.startedAt) / 1000)) : 0;

    return {
      status: 'online',
      cpuPercent,
      memoryUsedMb,
      memoryLimitMb: server.memoryMb,
      memoryPercent: Math.min(100, Math.round((memoryUsedMb / server.memoryMb) * 100)),
      diskUsedMb,
      diskQuotaMb,
      diskPercent: Math.min(100, Math.round((diskUsedMb / diskQuotaMb) * 100)),
      playersOnline: state.playersOnline,
      playersMax: maxPlayers,
      tps: 20.0,
      uptimeSeconds,
    };
  }

  async getRecentLogs(server: ServerRecord, tail = 150): Promise<LogLine[]> {
    return this.getState(server).logs.slice(-tail);
  }

  attachLogStream(server: ServerRecord, onLine: (line: LogLine) => void): LogStreamHandle {
    return {
      stop: this.onLogLine((id, line) => {
        if (id === server.id) onLine(line);
      }),
    };
  }

  async listUsedHostPorts(): Promise<number[]> {
    return [];
  }

  onStatusChange(listener: (serverId: string, status: ServerStatus) => void): () => void {
    this.emitter.on('status', listener);
    return () => this.emitter.off('status', listener);
  }

  onLogLine(listener: (serverId: string, line: LogLine) => void): () => void {
    this.emitter.on('log', listener);
    return () => this.emitter.off('log', listener);
  }

  async restartSftpContainer(): Promise<void> {
    // no-op in demo mode
  }

  async isSftpContainerRunning(): Promise<boolean> {
    return false;
  }
}

export function createRuntime(): ContainerRuntime {
  return config.demoMode ? new DemoRuntime() : new DockerRuntime();
}

export function composeHostResources(
  dockerStatus: {connected: boolean; error: string | null},
  specs: HostSpecs,
  isDemo: boolean,
  servers: {metrics: ServerMetrics; memoryMb: number}[],
  totalAllocatedMemoryMb?: number
): HostResources {
  const memoryAllocatedMb = totalAllocatedMemoryMb ?? servers.reduce((sum, s) => sum + s.memoryMb, 0);
  const runningCount = servers.filter((s) => s.metrics.status === 'online' || s.metrics.status === 'starting').length;
  const totalPlayersOnline = servers.reduce((sum, s) => sum + s.metrics.playersOnline, 0);
  return {
    dockerConnected: dockerStatus.connected,
    dockerError: dockerStatus.error,
    demoMode: isDemo,
    dockerOs: specs.dockerOs,
    isWsl: specs.isWsl,
    hostSpecsSource: specs.hostSpecsSource,
    cpuCoresTotal: specs.cpuCoresTotal,
    memoryTotalMb: specs.memoryTotalMb,
    memoryAllocatedMb,
    memoryAvailableMb: Math.max(0, specs.memoryTotalMb - memoryAllocatedMb),
    hostCpuPercent: specs.hostCpuPercent,
    diskTotalMb: specs.diskTotalMb,
    diskUsedMb: specs.diskUsedMb,
    publicHost: config.publicHost,
    sftpPort: config.sftpPort,
    portRangeStart: config.portRangeStart,
    portRangeEnd: config.portRangeEnd,
    dataDir: config.hostDataDir,
    serverCount: servers.length,
    runningCount,
    totalPlayersOnline,
  };
}

export async function buildHostResources(
  runtime: ContainerRuntime,
  servers: {metrics: ServerMetrics; memoryMb: number}[],
  totalAllocatedMemoryMb?: number
): Promise<HostResources> {
  const [dockerStatus, specs] = await Promise.all([runtime.getDockerStatus(), runtime.getHostSpecs()]);
  return composeHostResources(dockerStatus, specs, runtime.isDemo, servers, totalAllocatedMemoryMb);
}
