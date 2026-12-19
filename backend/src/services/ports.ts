import {config} from '../config.js';
import {getServerByPort, listServers} from '../db.js';
import {isTcpPortOpenOnHost, type ContainerRuntime} from './runtime.js';

export interface PortCheckResult {
  port: number;
  available: boolean;
  reason?: string;
  suggestedPort?: number;
}

export async function findNextFreePort(runtime: ContainerRuntime, excludeServerId?: string): Promise<number> {
  const dbPorts = new Set(
    listServers()
      .filter((s) => s.id !== excludeServerId)
      .map((s) => s.port)
  );
  const dockerPorts = new Set(await runtime.listUsedHostPorts());

  for (let port = config.portRangeStart; port <= config.portRangeEnd; port++) {
    if (dbPorts.has(port) || dockerPorts.has(port)) continue;
    if (runtime.isDemo) return port;
    const freeOnHost = await isTcpPortOpenOnHost(port);
    if (freeOnHost) return port;
  }
  throw new Error(`No free ports available in range ${config.portRangeStart}-${config.portRangeEnd}`);
}

export async function checkPortAvailability(
  port: number,
  runtime: ContainerRuntime,
  excludeServerId?: string
): Promise<PortCheckResult> {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    const suggested = await findNextFreePort(runtime, excludeServerId).catch(() => config.portRangeStart);
    return {port, available: false, reason: 'Port must be between 1024 and 65535', suggestedPort: suggested};
  }

  const existing = getServerByPort(port);
  if (existing && existing.id !== excludeServerId) {
    const suggested = await findNextFreePort(runtime, excludeServerId).catch(() => undefined);
    return {
      port,
      available: false,
      reason: `Port ${port} is already assigned to "${existing.name}"`,
      suggestedPort: suggested,
    };
  }

  const dockerPorts = await runtime.listUsedHostPorts();
  const isOwnDockerPort = Boolean(excludeServerId && existing && existing.id === excludeServerId);
  if (!isOwnDockerPort && dockerPorts.includes(port)) {
    const suggested = await findNextFreePort(runtime, excludeServerId).catch(() => undefined);
    return {
      port,
      available: false,
      reason: `Port ${port} is already bound by another Docker container`,
      suggestedPort: suggested,
    };
  }

  if (!runtime.isDemo && !isOwnDockerPort) {
    const openOnHost = await isTcpPortOpenOnHost(port);
    if (!openOnHost) {
      const suggested = await findNextFreePort(runtime, excludeServerId).catch(() => undefined);
      return {
        port,
        available: false,
        reason: `Port ${port} is currently occupied on the host`,
        suggestedPort: suggested,
      };
    }
  }

  return {port, available: true};
}
