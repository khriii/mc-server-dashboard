export interface ParsedProperties {
  raw: string;
  entries: Record<string, string>;
}

export const DEFAULT_SERVER_PROPERTIES = (motd: string, port: number, rconPassword?: string): string => [
  '#Minecraft server properties',
  `#Managed by McServerDashboard`,
  `motd=${motd.replace(/[\r\n]/g, ' ')}`,
  `server-port=${port}`,
  'gamemode=survival',
  'difficulty=normal',
  'max-players=20',
  'online-mode=true',
  'pvp=true',
  'hardcore=false',
  'enable-command-block=false',
  'spawn-protection=16',
  'view-distance=10',
  'simulation-distance=10',
  'allow-flight=false',
  'allow-nether=true',
  'white-list=false',
  'enforce-whitelist=false',
  'level-name=world',
  'level-seed=',
  'level-type=minecraft\\:normal',
  'generate-structures=true',
  'spawn-animals=true',
  'spawn-monsters=true',
  'spawn-npcs=true',
  'enable-rcon=true',
  'rcon.port=25575',
  ...(rconPassword ? [`rcon.password=${rconPassword}`] : []),
  'broadcast-rcon-to-ops=true',
  'max-world-size=29999984',
  '',
].join('\n');

export function parseProperties(raw: string): Record<string, string> {
  const entries: Record<string, string> = {};
  const lines = raw.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('!')) continue;
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex === -1) continue;
    const key = trimmed.slice(0, eqIndex).trim();
    const val = trimmed.slice(eqIndex + 1).trim();
    if (key) entries[key] = val;
  }
  return entries;
}

export function updateProperties(raw: string, updates: Record<string, string | number | boolean>): string {
  const lines = raw.split(/\r?\n/);
  const remaining = new Map<string, string>();
  for (const [rawKey, val] of Object.entries(updates)) {
    if (/[\r\n\0=:\s]/.test(rawKey)) {
      continue;
    }
    const key = rawKey.trim();
    if (!key || key.startsWith('#') || key.startsWith('!')) {
      continue;
    }
    remaining.set(key, String(val).replace(/[\r\n\0]/g, ' '));
  }

  const output = lines.map((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('!')) return line;
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex === -1) return line;
    const key = trimmed.slice(0, eqIndex).trim();
    if (remaining.has(key)) {
      const nextVal = remaining.get(key)!;
      remaining.delete(key);
      return `${key}=${nextVal}`;
    }
    return line;
  });

  if (remaining.size > 0) {
    if (output.length > 0 && output[output.length - 1] !== '') {
      output.push('');
    }
    for (const [key, val] of remaining.entries()) {
      output.push(`${key}=${val}`);
    }
  }

  return output.join('\n').replace(/\n*$/, '\n');
}
