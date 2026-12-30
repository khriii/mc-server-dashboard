import fs from 'fs';
import {z} from 'zod';
import type {ServerRecord} from '../types.js';
import {parseProperties} from '../utils/properties.js';
import {resolveSafePath} from '../utils/security.js';
import type {ContainerRuntime} from './runtime.js';

export const MINECRAFT_USERNAME_RE = /^[a-zA-Z0-9_]{1,16}$/;

export const PLAYER_TABS = ['online', 'all', 'ops', 'banned', 'whitelist'] as const;
export type PlayerTab = (typeof PLAYER_TABS)[number];

export const PLAYER_ACTIONS = [
  'op',
  'deop',
  'kick',
  'ban',
  'pardon',
  'whitelist-add',
  'whitelist-remove',
] as const;
export type PlayerActionType = (typeof PLAYER_ACTIONS)[number];

export const PLAYER_ACTION_SCHEMA = z.object({
  action: z.enum(PLAYER_ACTIONS),
  username: z
    .string()
    .trim()
    .regex(MINECRAFT_USERNAME_RE, 'Username must be 1–16 characters (letters, numbers, underscore only).'),
  reason: z.string().max(240).optional(),
});

export interface PlayerEntry {
  name: string;
  uuid: string | null;
  online: boolean;
  isOp: boolean;
  opLevel: number | null;
  isBanned: boolean;
  banReason: string | null;
  bannedAt: string | null;
  banExpires: string | null;
  isWhitelisted: boolean;
  lastSeen: string | null;
}

export interface PlayersResponse {
  serverOnline: boolean;
  rconAvailable: boolean;
  whitelistEnabled: boolean;
  maxPlayers: number;
  counts: {
    online: number;
    all: number;
    ops: number;
    banned: number;
    whitelist: number;
  };
  tab: PlayerTab;
  search: string;
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  players: PlayerEntry[];
  updatedAt: string;
}

export interface ParsedListOutput {
  recognized: boolean;
  count: number | null;
  max: number | null;
  names: string[];
}

export interface RawOpEntry {
  uuid?: unknown;
  name?: unknown;
  level?: unknown;
}

export interface RawBannedEntry {
  uuid?: unknown;
  name?: unknown;
  created?: unknown;
  expires?: unknown;
  reason?: unknown;
}

export interface RawWhitelistEntry {
  uuid?: unknown;
  name?: unknown;
}

export interface RawUsercacheEntry {
  uuid?: unknown;
  name?: unknown;
  expiresOn?: unknown;
}

export function sanitizeReason(reason?: string | null): string {
  if (!reason) return '';
  return reason
    .replace(/[\r\n\0\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);
}

export function isValidMinecraftUsername(name: string): boolean {
  return MINECRAFT_USERNAME_RE.test(name);
}

export function buildPlayerCommand(action: PlayerActionType, username: string, reason?: string | null): string {
  const cleanName = username.trim();
  if (!isValidMinecraftUsername(cleanName)) {
    throw new Error('Invalid Minecraft username (1–16 letters, numbers, or underscores).');
  }
  const cleanReason = sanitizeReason(reason);
  switch (action) {
    case 'op':
      return `op ${cleanName}`;
    case 'deop':
      return `deop ${cleanName}`;
    case 'kick':
      return cleanReason ? `kick ${cleanName} ${cleanReason}` : `kick ${cleanName}`;
    case 'ban':
      return cleanReason ? `ban ${cleanName} ${cleanReason}` : `ban ${cleanName}`;
    case 'pardon':
      return `pardon ${cleanName}`;
    case 'whitelist-add':
      return `whitelist add ${cleanName}`;
    case 'whitelist-remove':
      return `whitelist remove ${cleanName}`;
  }
}

export function parseListOutput(rawOutput: string): ParsedListOutput {
  const cleaned = rawOutput.replace(/\u00a7[0-9a-fk-or]/gi, '').replace(/\r/g, '').trim();
  if (!cleaned) {
    return {recognized: false, count: null, max: null, names: []};
  }

  // Match Vanilla/Paper/Forge/NeoForge formats:
  // "There are 2 of a max of 20 players online: Alice, Bob"
  // "There are 0 of a max of 20 players online:"
  // "There are 2/20 players online: Alice, Bob"
  const match = cleaned.match(
    /There are\s+(\d+)\s*(?:of a max of|\/)\s*(\d+)\s+players?\s+online\s*:?\s*([\s\S]*)/i
  );
  if (!match) {
    return {recognized: false, count: null, max: null, names: []};
  }

  const count = Number.parseInt(match[1], 10);
  const max = Number.parseInt(match[2], 10);
  const listSection = (match[3] || '').trim();
  if (!listSection) {
    return {
      recognized: true,
      count: Number.isFinite(count) ? count : 0,
      max: Number.isFinite(max) ? max : null,
      names: [],
    };
  }

  const seen = new Set<string>();
  const names: string[] = [];
  for (const part of listSection.split(/[,\n]+/)) {
    let token = part.trim();
    if (!token) continue;
    // Strip optional UUID suffix like "Steve (544dfa15-f3b8-4a16-aff6-5812b4eea8f4)"
    token = token.replace(/\s*\([0-9a-f-]{32,36}\)\s*$/i, '').trim();
    // Strip optional rank/team prefix like "[Admin] Steve"
    const bracketStripped = token.replace(/^(?:\[[^\]]+\]\s*)+/, '').trim();
    if (bracketStripped) token = bracketStripped;
    // If still has spaces (e.g. "MVP Steve"), take the last token if it matches username rules
    if (token.includes(' ')) {
      const pieces = token.split(/\s+/);
      const last = pieces[pieces.length - 1] || '';
      if (isValidMinecraftUsername(last)) {
        token = last;
      }
    }
    if (!isValidMinecraftUsername(token)) continue;
    const key = token.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    names.push(token);
  }

  return {
    recognized: true,
    count: Number.isFinite(count) ? count : names.length,
    max: Number.isFinite(max) ? max : null,
    names,
  };
}

function readJsonArray<T>(dataDir: string, filename: string): T[] {
  try {
    const filePath = resolveSafePath(dataDir, filename);
    if (!fs.existsSync(filePath)) return [];
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown;
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

function readServerPropertiesMeta(dataDir: string): {maxPlayers: number; whitelistEnabled: boolean} {
  try {
    const propsPath = resolveSafePath(dataDir, 'server.properties');
    if (!fs.existsSync(propsPath)) {
      return {maxPlayers: 20, whitelistEnabled: false};
    }
    const props = parseProperties(fs.readFileSync(propsPath, 'utf8'));
    const maxRaw = Number.parseInt(props['max-players'] || '20', 10);
    const maxPlayers = Number.isFinite(maxRaw) && maxRaw > 0 ? maxRaw : 20;
    const whitelistEnabled = (props['white-list'] || '').toLowerCase() === 'true';
    return {maxPlayers, whitelistEnabled};
  } catch {
    return {maxPlayers: 20, whitelistEnabled: false};
  }
}

function normalizeDateString(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase() === 'forever') return null;
  // Convert Minecraft format "2027-01-29 19:03:00 +0000" -> ISO-compatible
  const normalized = trimmed.replace(/^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2}:\d{2})\s+([+-]\d{2})(\d{2})$/, '$1T$2$3:$4');
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function deriveLastSeenFromCache(expiresOn: unknown): string | null {
  const expiresIso = normalizeDateString(expiresOn);
  if (!expiresIso) return null;
  // Minecraft usercache entries expire 1 month (~30 days) after last join
  const ms = Date.parse(expiresIso) - 30 * 24 * 60 * 60 * 1000;
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

export function mergePlayerEntries(input: {
  onlineNames: string[];
  ops: RawOpEntry[];
  banned: RawBannedEntry[];
  whitelist: RawWhitelistEntry[];
  usercache: RawUsercacheEntry[];
}): PlayerEntry[] {
  const byKey = new Map<string, PlayerEntry>();

  const getOrCreate = (rawName: string, rawUuid?: unknown): PlayerEntry | null => {
    const cleanName = rawName.trim();
    if (!cleanName) return null;
    const key = cleanName.toLowerCase();
    let existing = byKey.get(key);
    const uuid = typeof rawUuid === 'string' && rawUuid.trim() ? rawUuid.trim() : null;
    if (!existing) {
      existing = {
        name: cleanName,
        uuid,
        online: false,
        isOp: false,
        opLevel: null,
        isBanned: false,
        banReason: null,
        bannedAt: null,
        banExpires: null,
        isWhitelisted: false,
        lastSeen: null,
      };
      byKey.set(key, existing);
    } else if (!existing.uuid && uuid) {
      existing.uuid = uuid;
    }
    return existing;
  };

  for (const name of input.onlineNames) {
    const entry = getOrCreate(name);
    if (entry) entry.online = true;
  }

  for (const op of input.ops) {
    if (typeof op?.name !== 'string') continue;
    const entry = getOrCreate(op.name, op.uuid);
    if (!entry) continue;
    entry.isOp = true;
    entry.opLevel = typeof op.level === 'number' && Number.isFinite(op.level) ? op.level : 4;
  }

  for (const wl of input.whitelist) {
    if (typeof wl?.name !== 'string') continue;
    const entry = getOrCreate(wl.name, wl.uuid);
    if (!entry) continue;
    entry.isWhitelisted = true;
  }

  for (const ban of input.banned) {
    if (typeof ban?.name !== 'string') continue;
    const entry = getOrCreate(ban.name, ban.uuid);
    if (!entry) continue;
    entry.isBanned = true;
    entry.banReason = typeof ban.reason === 'string' && ban.reason.trim() ? ban.reason.trim() : null;
    entry.bannedAt = normalizeDateString(ban.created);
    entry.banExpires =
      typeof ban.expires === 'string' && ban.expires.trim().toLowerCase() === 'forever'
        ? 'forever'
        : normalizeDateString(ban.expires);
  }

  for (const cached of input.usercache) {
    if (typeof cached?.name !== 'string') continue;
    const entry = getOrCreate(cached.name, cached.uuid);
    if (!entry) continue;
    const seen = deriveLastSeenFromCache(cached.expiresOn);
    if (seen && (!entry.lastSeen || seen > entry.lastSeen)) {
      entry.lastSeen = seen;
    }
  }

  return Array.from(byKey.values()).sort((a, b) => {
    if (a.online !== b.online) return a.online ? -1 : 1;
    if (a.isOp !== b.isOp) return a.isOp ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, {sensitivity: 'base'});
  });
}

export function filterPlayers(entries: PlayerEntry[], tab: PlayerTab, search: string): PlayerEntry[] {
  const tabFiltered = entries.filter((p) => {
    switch (tab) {
      case 'online':
        return p.online;
      case 'ops':
        return p.isOp;
      case 'banned':
        return p.isBanned;
      case 'whitelist':
        return p.isWhitelisted;
      case 'all':
        return true;
    }
  });

  const q = search.trim().toLowerCase();
  if (!q) return tabFiltered;
  return tabFiltered.filter(
    (p) => p.name.toLowerCase().includes(q) || (p.uuid ? p.uuid.toLowerCase().includes(q) : false)
  );
}

export function paginatePlayers<T>(
  items: T[],
  requestedPage: number,
  requestedPageSize: number
): {items: T[]; page: number; pageSize: number; total: number; totalPages: number} {
  const pageSize = Math.min(100, Math.max(1, Number.isFinite(requestedPageSize) ? Math.floor(requestedPageSize) : 10));
  const total = items.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const rawPage = Number.isFinite(requestedPage) ? Math.floor(requestedPage) : 1;
  const page = Math.min(totalPages, Math.max(1, rawPage));
  const start = (page - 1) * pageSize;
  return {
    items: items.slice(start, start + pageSize),
    page,
    pageSize,
    total,
    totalPages,
  };
}

export async function getServerPlayers(
  server: ServerRecord,
  runtime: ContainerRuntime,
  options: {tab?: PlayerTab; search?: string; page?: number; pageSize?: number} = {}
): Promise<PlayersResponse> {
  const tab: PlayerTab = options.tab && PLAYER_TABS.includes(options.tab) ? options.tab : 'online';
  const search = typeof options.search === 'string' ? options.search.trim().slice(0, 64) : '';
  const requestedPage = options.page ?? 1;
  const requestedPageSize = options.pageSize ?? 10;

  const metrics = await runtime.getServerMetrics(server);
  const serverOnline = metrics.status === 'online';
  const propsMeta = readServerPropertiesMeta(server.dataDir);

  let rconAvailable = false;
  let onlineNames: string[] = [];
  let maxPlayers = propsMeta.maxPlayers;

  if (serverOnline) {
    try {
      const output = await runtime.executeCommand(server, 'list', true);
      const parsed = parseListOutput(output);
      if (parsed.recognized) {
        rconAvailable = true;
        onlineNames = parsed.names;
        if (parsed.max && parsed.max > 0) {
          maxPlayers = parsed.max;
        }
      }
    } catch {
      rconAvailable = false;
    }
  }

  const ops = readJsonArray<RawOpEntry>(server.dataDir, 'ops.json');
  const banned = readJsonArray<RawBannedEntry>(server.dataDir, 'banned-players.json');
  const whitelist = readJsonArray<RawWhitelistEntry>(server.dataDir, 'whitelist.json');
  const usercache = readJsonArray<RawUsercacheEntry>(server.dataDir, 'usercache.json');

  const allEntries = mergePlayerEntries({onlineNames, ops, banned, whitelist, usercache});
  const counts = {
    online: allEntries.filter((p) => p.online).length,
    all: allEntries.length,
    ops: allEntries.filter((p) => p.isOp).length,
    banned: allEntries.filter((p) => p.isBanned).length,
    whitelist: allEntries.filter((p) => p.isWhitelisted).length,
  };

  const filtered = filterPlayers(allEntries, tab, search);
  const paged = paginatePlayers(filtered, requestedPage, requestedPageSize);

  return {
    serverOnline,
    rconAvailable,
    whitelistEnabled: propsMeta.whitelistEnabled,
    maxPlayers,
    counts,
    tab,
    search,
    page: paged.page,
    pageSize: paged.pageSize,
    total: paged.total,
    totalPages: paged.totalPages,
    players: paged.items,
    updatedAt: new Date().toISOString(),
  };
}
