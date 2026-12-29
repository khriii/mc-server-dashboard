import type {LoaderVersionOption, ServerType, VersionOption} from '../types.js';
import {detectJavaRuntime} from '../utils/security.js';

const USER_AGENT = 'McServerDashboard/1.0 (+https://github.com/mcserverdashboard)';
const STABLE_VERSION_RE = /^\d+\.\d+(\.\d+)?$/;
const FORGE_PROMOS_URL = 'https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json';
const FORGE_MAVEN_METADATA_URL = 'https://maven.minecraftforge.net/net/minecraftforge/forge/maven-metadata.xml';
const PAPER_V3_URL = 'https://fill.papermc.io/v3/projects/paper/versions';
const NEOFORGE_MAVEN_URL = 'https://maven.neoforged.net/api/maven/versions/releases/net/neoforged/neoforge';
const NEOFORGE_LEGACY_MAVEN_URL = 'https://maven.neoforged.net/api/maven/versions/releases/net/neoforged/forge';

const TYPE_DISPLAY_LABELS: Record<ServerType, string> = {
  PAPER: 'Paper',
  VANILLA: 'Vanilla',
  FABRIC: 'Fabric',
  FORGE: 'Forge',
  NEOFORGE: 'NeoForge',
};

const STATIC_FALLBACK: Record<ServerType, string[]> = {
  PAPER: ['1.21.11', '1.21.4', '1.21.3', '1.21.1', '1.20.6', '1.20.4', '1.20.2', '1.20.1', '1.19.4', '1.19.2', '1.18.2', '1.17.1', '1.16.5', '1.12.2'],
  VANILLA: ['1.21.11', '1.21.4', '1.21.3', '1.21.1', '1.20.6', '1.20.4', '1.20.1', '1.19.4', '1.19.2', '1.18.2', '1.17.1', '1.16.5', '1.12.2', '1.7.10'],
  FABRIC: ['1.21.11', '1.21.4', '1.21.3', '1.21.1', '1.20.6', '1.20.4', '1.20.1', '1.19.4', '1.19.2', '1.18.2', '1.17.1', '1.16.5'],
  FORGE: ['1.21.11', '1.21.4', '1.21.1', '1.20.6', '1.20.4', '1.20.1', '1.19.4', '1.19.2', '1.18.2', '1.17.1', '1.16.5', '1.12.2', '1.7.10'],
  NEOFORGE: ['1.21.11', '1.21.8', '1.21.5', '1.21.4', '1.21.3', '1.21.1', '1.21', '1.20.6', '1.20.4', '1.20.2', '1.20.1'],
};

interface NeoForgeEntry {
  stable: string | null;
  latest: string;
  builds: string[];
}

const cache = new Map<ServerType, {versions: VersionOption[]; fetchedAt: number; source: 'live' | 'fallback'}>();
let forgePromosCache: {promos: Record<string, string>; fetchedAt: number} | null = null;
let forgeBuildsCache: {byMc: Map<string, string[]>; fetchedAt: number} | null = null;
let neoForgeMapCache: {versionsByMc: Map<string, NeoForgeEntry>; fetchedAt: number} | null = null;
const CACHE_TTL_MS = 60 * 60 * 1000;
const MAX_VERSION_OPTIONS = 100;

export function compareMcVersions(a: string, b: string): number {
  const partsA = a.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const partsB = b.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const len = Math.max(partsA.length, partsB.length);
  for (let i = 0; i < len; i++) {
    const diff = (partsB[i] ?? 0) - (partsA[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function compareLoaderVersions(a: string, b: string): number {
  const [baseA, preA = ''] = a.split('-', 2);
  const [baseB, preB = ''] = b.split('-', 2);
  const diff = compareMcVersions(baseA, baseB);
  if (diff !== 0) return diff;
  if (!preA && preB) return -1;
  if (preA && !preB) return 1;
  return preB.localeCompare(preA, undefined, {numeric: true});
}

function javaFromMinimum(minJava: number | undefined, version: string): {javaTag: string; javaLabel: string} {
  if (typeof minJava === 'number') {
    if (minJava >= 25) return {javaTag: 'java25', javaLabel: 'Java 25 (Eclipse Temurin)'};
    if (minJava >= 21) return {javaTag: 'java21', javaLabel: 'Java 21 (Eclipse Temurin)'};
    if (minJava >= 17) return {javaTag: 'java17', javaLabel: 'Java 17 (Eclipse Temurin)'};
    if (minJava >= 8) return {javaTag: 'java8', javaLabel: 'Java 8 (OpenJDK)'};
  }
  return detectJavaRuntime(version);
}

function formatOptions(
  type: ServerType,
  rawVersions: string[],
  javaHints?: Map<string, number | undefined>
): VersionOption[] {
  const unique = Array.from(new Set(rawVersions.filter((v) => STABLE_VERSION_RE.test(v))))
    .sort(compareMcVersions)
    .slice(0, MAX_VERSION_OPTIONS);

  const labelType = TYPE_DISPLAY_LABELS[type];
  return unique.map((v, idx) => {
    const java = javaHints?.has(v) ? javaFromMinimum(javaHints.get(v), v) : detectJavaRuntime(v);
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

async function fetchTextWithTimeout(url: string, timeoutMs = 6000): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {'User-Agent': USER_AGENT},
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJsonWithTimeout(url: string, timeoutMs = 4500): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {'User-Agent': USER_AGENT},
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function loadForgePromos(): Promise<Record<string, string> | null> {
  if (forgePromosCache && Date.now() - forgePromosCache.fetchedAt < CACHE_TTL_MS) {
    return forgePromosCache.promos;
  }
  try {
    const data = (await fetchJsonWithTimeout(FORGE_PROMOS_URL)) as {promos?: Record<string, string>};
    if (data.promos && typeof data.promos === 'object') {
      forgePromosCache = {promos: data.promos, fetchedAt: Date.now()};
      return data.promos;
    }
  } catch {
    // caller handles null
  }
  return forgePromosCache?.promos ?? null;
}

async function loadForgeAllBuilds(): Promise<Map<string, string[]> | null> {
  if (forgeBuildsCache && Date.now() - forgeBuildsCache.fetchedAt < CACHE_TTL_MS) {
    return forgeBuildsCache.byMc;
  }
  try {
    const xml = await fetchTextWithTimeout(FORGE_MAVEN_METADATA_URL, 7000);
    const byMc = new Map<string, string[]>();
    const regex = /<version>([^<]+)<\/version>/g;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(xml)) !== null) {
      const full = match[1].trim();
      const dashIdx = full.indexOf('-');
      if (dashIdx <= 0) continue;
      const mc = full.slice(0, dashIdx);
      if (!STABLE_VERSION_RE.test(mc)) continue;
      let build = full.slice(dashIdx + 1);
      // Old Forge versions like 1.7.10-10.13.4.1614-1.7.10 include a trailing -<mc>
      if (build.endsWith(`-${mc}`)) {
        build = build.slice(0, -(mc.length + 1));
      }
      if (!build || !/^[a-zA-Z0-9._-]+$/.test(build)) continue;
      const list = byMc.get(mc) ?? [];
      list.push(build);
      byMc.set(mc, list);
    }
    if (byMc.size > 0) {
      for (const [mc, list] of byMc.entries()) {
        byMc.set(mc, Array.from(new Set(list)).sort(compareLoaderVersions));
      }
      forgeBuildsCache = {byMc, fetchedAt: Date.now()};
      return byMc;
    }
  } catch {
    // caller handles null
  }
  return forgeBuildsCache?.byMc ?? null;
}

/**
 * Resolves the exact Forge build version for a given Minecraft version.
 * Prefers `${mcVersion}-recommended` and falls back to `${mcVersion}-latest`,
 * because many Forge MC versions (including 26.4.x, 1.21, 1.20) only publish -latest.
 */
export async function resolveForgeVersion(mcVersion: string): Promise<string | null> {
  const promos = await loadForgePromos();
  if (!promos) return null;
  const recommended = promos[`${mcVersion}-recommended`];
  if (typeof recommended === 'string' && recommended.trim()) {
    return recommended.trim();
  }
  const latest = promos[`${mcVersion}-latest`];
  if (typeof latest === 'string' && latest.trim()) {
    return latest.trim();
  }
  return null;
}

function neoForgeArtifactToMcVersion(artifactVersion: string): string | null {
  if (artifactVersion.startsWith('0.')) return null; // skip April Fools snapshots
  const parts = artifactVersion.split('.');
  if (parts.length < 3) return null;
  const major = Number.parseInt(parts[0], 10);
  const minor = Number.parseInt(parts[1], 10);
  const patch = Number.parseInt(parts[2], 10);
  if (!Number.isInteger(major) || !Number.isInteger(minor) || !Number.isInteger(patch)) {
    return null;
  }
  // MC 26.x+ NeoForge format: <mcMajor>.<mcMinor>.<mcPatch>.<build>
  if (major >= 26) {
    return patch === 0 ? `${major}.${minor}` : `${major}.${minor}.${patch}`;
  }
  // MC 1.20.2 - 1.21.x NeoForge format: <mcMinor>.<mcPatch>.<build>
  if (major >= 20 && major < 26) {
    return minor === 0 ? `1.${major}` : `1.${major}.${minor}`;
  }
  return null;
}

async function loadNeoForgeMap(): Promise<Map<string, NeoForgeEntry> | null> {
  if (neoForgeMapCache && Date.now() - neoForgeMapCache.fetchedAt < CACHE_TTL_MS) {
    return neoForgeMapCache.versionsByMc;
  }

  try {
    const [modernRes, legacyRes] = await Promise.allSettled([
      fetchJsonWithTimeout(NEOFORGE_MAVEN_URL),
      fetchJsonWithTimeout(NEOFORGE_LEGACY_MAVEN_URL),
    ]);

    const versionsByMc = new Map<string, NeoForgeEntry>();

    if (legacyRes.status === 'fulfilled') {
      const legacy = legacyRes.value as {versions?: string[]};
      if (Array.isArray(legacy.versions)) {
        const mc1201Builds = legacy.versions
          .filter((v) => v.startsWith('1.20.1-'))
          .map((v) => v.replace(/^1\.20\.1-/, ''))
          .filter((v) => /^[a-zA-Z0-9._-]+$/.test(v));
        if (mc1201Builds.length > 0) {
          const sorted = Array.from(new Set(mc1201Builds)).sort(compareLoaderVersions);
          const latestStable = sorted.find((v) => !v.includes('-beta') && !v.includes('-alpha')) || sorted[0];
          versionsByMc.set('1.20.1', {stable: latestStable, latest: sorted[0], builds: sorted});
        }
      }
    }

    if (modernRes.status === 'fulfilled') {
      const modern = modernRes.value as {versions?: string[]};
      if (Array.isArray(modern.versions)) {
        for (const v of modern.versions) {
          const mc = neoForgeArtifactToMcVersion(v);
          if (!mc || !STABLE_VERSION_RE.test(mc) || !/^[a-zA-Z0-9._-]+$/.test(v)) continue;
          const isStable = !v.includes('-beta') && !v.includes('-alpha');
          const entry = versionsByMc.get(mc) ?? {stable: null, latest: v, builds: []};
          entry.builds.push(v);
          entry.latest = v;
          if (isStable) entry.stable = v;
          versionsByMc.set(mc, entry);
        }
      }
    }

    if (versionsByMc.size > 0) {
      for (const entry of versionsByMc.values()) {
        const sorted = Array.from(new Set(entry.builds)).sort(compareLoaderVersions);
        entry.builds = sorted;
        entry.latest = sorted[0] ?? entry.latest;
        entry.stable = sorted.find((v) => !v.includes('-beta') && !v.includes('-alpha')) ?? null;
      }
      neoForgeMapCache = {versionsByMc, fetchedAt: Date.now()};
      return versionsByMc;
    }
  } catch {
    // caller handles null
  }
  return neoForgeMapCache?.versionsByMc ?? null;
}

/**
 * Resolves the exact NeoForge Maven build version for a given Minecraft version.
 * Prefers the latest stable (non-beta) release and falls back to the latest beta
 * when no stable release exists yet (e.g. 26.4.1, 26.4, 1.21.9, 1.20.5).
 */
export async function resolveNeoForgeVersion(mcVersion: string): Promise<string | null> {
  const map = await loadNeoForgeMap();
  if (!map) return null;
  const entry = map.get(mcVersion);
  if (!entry) return null;
  return entry.stable || entry.latest || null;
}

/**
 * Returns all selectable Forge or NeoForge loader builds for a given Minecraft version.
 */
export async function getLoaderVersions(
  type: ServerType,
  mcVersion: string
): Promise<{versions: LoaderVersionOption[]; defaultVersion: string | null; source: 'live' | 'fallback'}> {
  if (type === 'FORGE') {
    const [promos, allBuilds] = await Promise.all([loadForgePromos(), loadForgeAllBuilds()]);
    const recommended = promos?.[`${mcVersion}-recommended`]?.trim() || null;
    const latest = promos?.[`${mcVersion}-latest`]?.trim() || null;
    const rawBuilds = allBuilds?.get(mcVersion) ?? [];

    let list = rawBuilds;
    let source: 'live' | 'fallback' = rawBuilds.length > 0 ? 'live' : 'fallback';
    if (list.length === 0) {
      const promoOnly = [recommended, latest].filter((v): v is string => Boolean(v));
      list = Array.from(new Set(promoOnly)).sort(compareLoaderVersions);
      if (list.length > 0) source = 'live';
    } else if (recommended || latest) {
      const merged = new Set(list);
      if (recommended) merged.add(recommended);
      if (latest) merged.add(latest);
      list = Array.from(merged).sort(compareLoaderVersions);
    }

    const versions: LoaderVersionOption[] = list.map((build) => {
      const isRec = recommended === build;
      const isLat = latest === build || (!latest && build === list[0]);
      const tags: string[] = [];
      if (isRec) tags.push('Recommended');
      if (isLat) tags.push('Latest');
      return {
        id: build,
        label: tags.length > 0 ? `${build} (${tags.join(', ')})` : build,
        recommended: isRec,
        latest: isLat,
      };
    });

    const defaultVersion = recommended || latest || versions[0]?.id || null;
    return {versions, defaultVersion, source};
  }

  if (type === 'NEOFORGE') {
    const map = await loadNeoForgeMap();
    const entry = map?.get(mcVersion);
    if (!entry || entry.builds.length === 0) {
      return {versions: [], defaultVersion: null, source: 'fallback'};
    }
    const defaultVersion = entry.stable || entry.latest || entry.builds[0] || null;
    const versions: LoaderVersionOption[] = entry.builds.map((build) => {
      const isBeta = build.includes('-beta') || build.includes('-alpha');
      const isLat = build === entry.latest;
      const isRec = Boolean(entry.stable && build === entry.stable);
      const tags: string[] = [];
      if (isRec) tags.push('Recommended');
      if (isLat && !isRec) tags.push('Latest');
      if (isBeta) tags.push('Beta');
      return {
        id: build,
        label: tags.length > 0 ? `${build} (${tags.join(', ')})` : build,
        recommended: isRec,
        latest: isLat,
        beta: isBeta,
      };
    });
    return {versions, defaultVersion, source: 'live'};
  }

  return {versions: [], defaultVersion: null, source: 'live'};
}

interface PaperV3VersionEntry {
  version?: {
    id?: string;
    java?: {
      version?: {
        minimum?: number;
      };
    };
  };
  builds?: number[];
}

export async function getMinecraftVersions(type: ServerType): Promise<{versions: VersionOption[]; source: 'live' | 'fallback'}> {
  const cached = cache.get(type);
  if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    return {versions: cached.versions, source: cached.source};
  }

  let list: string[] = [];
  let javaHints: Map<string, number | undefined> | undefined;
  let source: 'live' | 'fallback' = 'live';

  try {
    if (type === 'PAPER') {
      const data = (await fetchJsonWithTimeout(PAPER_V3_URL)) as {versions?: PaperV3VersionEntry[]};
      if (Array.isArray(data.versions)) {
        javaHints = new Map();
        for (const entry of data.versions) {
          const id = entry.version?.id;
          const hasBuilds = Array.isArray(entry.builds) && entry.builds.length > 0;
          if (id && STABLE_VERSION_RE.test(id) && hasBuilds) {
            list.push(id);
            javaHints.set(id, entry.version?.java?.version?.minimum);
          }
        }
      }
    } else if (type === 'VANILLA') {
      const data = (await fetchJsonWithTimeout('https://piston-meta.mojang.com/mc/game/version_manifest_v2.json')) as {
        versions?: Array<{id: string; type: string}>;
      };
      list = Array.isArray(data.versions)
        ? data.versions.filter((v) => v.type === 'release' && STABLE_VERSION_RE.test(v.id)).map((v) => v.id)
        : [];
    } else if (type === 'FABRIC') {
      const data = (await fetchJsonWithTimeout('https://meta.fabricmc.net/v2/versions/game')) as Array<{version: string; stable: boolean}>;
      list = Array.isArray(data)
        ? data.filter((v) => v.stable && STABLE_VERSION_RE.test(v.version)).map((v) => v.version)
        : [];
    } else if (type === 'FORGE') {
      const promos = await loadForgePromos();
      if (promos) {
        const mcSet = new Set<string>();
        for (const key of Object.keys(promos)) {
          const mc = key.replace(/-(recommended|latest)$/, '');
          if (STABLE_VERSION_RE.test(mc)) mcSet.add(mc);
        }
        list = Array.from(mcSet);
      }
    } else if (type === 'NEOFORGE') {
      const map = await loadNeoForgeMap();
      if (map) {
        list = Array.from(map.keys());
      }
    }
  } catch {
    source = 'fallback';
  }

  if (list.length === 0) {
    list = STATIC_FALLBACK[type];
    javaHints = undefined;
    source = 'fallback';
  }

  const versions = formatOptions(type, list, javaHints);
  cache.set(type, {versions, fetchedAt: Date.now(), source});
  return {versions, source};
}

export async function resolveJavaForServer(
  type: ServerType,
  version: string
): Promise<{javaTag: string; javaLabel: string}> {
  if (type === 'PAPER') {
    try {
      const {versions} = await getMinecraftVersions(type);
      const match = versions.find((v) => v.id === version);
      if (match?.javaTag && match?.javaLabel) {
        return {javaTag: match.javaTag, javaLabel: match.javaLabel};
      }
    } catch {
      // fall through to heuristic detection
    }
  }
  return detectJavaRuntime(version);
}
