import type {ServerType, VersionOption} from '../types.js';
import {detectJavaRuntime} from '../utils/security.js';

const STATIC_FALLBACK: Record<ServerType, string[]> = {
  PAPER: ['1.21.4', '1.21.3', '1.21.1', '1.20.6', '1.20.4', '1.20.2', '1.20.1', '1.19.4', '1.19.2', '1.18.2', '1.17.1', '1.16.5'],
  VANILLA: ['1.21.4', '1.21.3', '1.21.1', '1.20.6', '1.20.4', '1.20.1', '1.19.4', '1.18.2', '1.17.1', '1.16.5', '1.12.2'],
  FABRIC: ['1.21.4', '1.21.3', '1.21.1', '1.20.6', '1.20.4', '1.20.1', '1.19.4', '1.19.2', '1.18.2', '1.16.5'],
  FORGE: ['1.21.4', '1.21.1', '1.20.6', '1.20.4', '1.20.1', '1.19.4', '1.19.2', '1.18.2', '1.16.5', '1.12.2'],
};

const cache = new Map<ServerType, {versions: VersionOption[]; fetchedAt: number; source: 'live' | 'fallback'}>();
const CACHE_TTL_MS = 60 * 60 * 1000;

function formatOptions(type: ServerType, rawVersions: string[]): VersionOption[] {
  const unique = Array.from(new Set(rawVersions.filter(Boolean))).slice(0, 35);
  return unique.map((v, idx) => {
    const java = detectJavaRuntime(v);
    const labelType = type.charAt(0) + type.slice(1).toLowerCase();
    return {
      id: v,
      label: idx === 0 ? `${labelType} ${v} (Latest)` : `${labelType} ${v}`,
      latest: idx === 0,
      recommended: type === 'PAPER' && idx === 0,
      javaTag: java.javaTag,
      javaLabel: java.javaLabel,
    };
  });
}

async function fetchJsonWithTimeout(url: string, timeoutMs = 4500): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {'User-Agent': 'McServerDashboard/1.0'},
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

export async function getMinecraftVersions(type: ServerType): Promise<{versions: VersionOption[]; source: 'live' | 'fallback'}> {
  const cached = cache.get(type);
  if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    return {versions: cached.versions, source: cached.source};
  }

  let list: string[] = [];
  let source: 'live' | 'fallback' = 'live';

  try {
    if (type === 'PAPER') {
      const data = (await fetchJsonWithTimeout('https://api.papermc.io/v2/projects/paper')) as {versions?: string[]};
      list = Array.isArray(data.versions) ? [...data.versions].reverse() : [];
    } else if (type === 'VANILLA') {
      const data = (await fetchJsonWithTimeout('https://piston-meta.mojang.com/mc/game/version_manifest_v2.json')) as {
        versions?: Array<{id: string; type: string}>;
      };
      list = Array.isArray(data.versions)
        ? data.versions.filter((v) => v.type === 'release').map((v) => v.id)
        : [];
    } else if (type === 'FABRIC') {
      const data = (await fetchJsonWithTimeout('https://meta.fabricmc.net/v2/versions/game')) as Array<{version: string; stable: boolean}>;
      list = Array.isArray(data) ? data.filter((v) => v.stable).map((v) => v.version) : [];
    } else if (type === 'FORGE') {
      const data = (await fetchJsonWithTimeout('https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json')) as {
        promos?: Record<string, string>;
      };
      if (data.promos && typeof data.promos === 'object') {
        const mcSet = new Set<string>();
        for (const key of Object.keys(data.promos)) {
          const mc = key.replace(/-(recommended|latest)$/, '');
          if (/^\d+\.\d+(\.\d+)?$/.test(mc)) mcSet.add(mc);
        }
        list = Array.from(mcSet).sort((a, b) => b.localeCompare(a, undefined, {numeric: true}));
      }
    }
  } catch {
    source = 'fallback';
  }

  if (list.length === 0) {
    list = STATIC_FALLBACK[type];
    source = 'fallback';
  }

  const versions = formatOptions(type, list);
  cache.set(type, {versions, fetchedAt: Date.now(), source});
  return {versions, source};
}
