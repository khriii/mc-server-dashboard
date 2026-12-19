import fs from 'fs';
import path from 'path';
import AdmZip from 'adm-zip';
import {ZipArchive} from 'archiver';
import {config} from '../config.js';
import type {FileEntry, ServerType} from '../types.js';
import {detectJavaRuntime, resolveSafePath} from '../utils/security.js';

const MAX_ZIP_ENTRIES = 50_000;
const MAX_ZIP_TOTAL_BYTES = 2 * 1024 * 1024 * 1024; // 2 GB
const MAX_MANIFEST_BYTES = 1024 * 1024; // 1 MB

export async function calculateDirectorySizeBytes(dirPath: string): Promise<number> {
  let total = 0;
  try {
    const entries = await fs.promises.readdir(dirPath, {withFileTypes: true});
    for (const entry of entries) {
      const fullPath = path.join(dirPath, entry.name);
      try {
        if (entry.isDirectory()) {
          total += await calculateDirectorySizeBytes(fullPath);
        } else if (entry.isFile()) {
          const stat = await fs.promises.stat(fullPath);
          total += stat.size;
        }
      } catch {
        // skip unreadable entry
      }
    }
  } catch {
    return 0;
  }
  return total;
}

export function listDirectory(baseDir: string, relativePath = ''): FileEntry[] {
  const targetDir = resolveSafePath(baseDir, relativePath);
  if (!fs.existsSync(targetDir)) {
    fs.mkdirSync(targetDir, {recursive: true});
  }
  const stat = fs.statSync(targetDir);
  if (!stat.isDirectory()) {
    throw new Error('Requested path is not a directory');
  }
  const canonicalBase = fs.realpathSync(path.resolve(baseDir));
  const entries = fs.readdirSync(targetDir, {withFileTypes: true});
  const results: FileEntry[] = [];
  for (const entry of entries) {
    const fullPath = path.join(targetDir, entry.name);
    let lstat: fs.Stats;
    try {
      lstat = fs.lstatSync(fullPath);
    } catch {
      continue;
    }
    if (lstat.isSymbolicLink()) {
      try {
        const realTarget = fs.realpathSync(fullPath);
        if (realTarget !== canonicalBase && !realTarget.startsWith(canonicalBase + path.sep)) {
          continue; // skip symlinks escaping the server directory
        }
      } catch {
        continue; // skip broken symlinks
      }
    }
    let entryStat = lstat;
    if (lstat.isSymbolicLink()) {
      try {
        entryStat = fs.statSync(fullPath);
      } catch {
        continue;
      }
    }
    const isDir = entryStat.isDirectory();
    const relPath = path.relative(baseDir, fullPath).replace(/\\/g, '/');
    results.push({
      name: entry.name,
      path: relPath,
      isDirectory: isDir,
      size: isDir ? 0 : entryStat.size,
      modifiedAt: entryStat.mtime.toISOString(),
      extension: isDir ? '' : path.extname(entry.name).toLowerCase(),
    });
  }

  results.sort((a, b) => {
    if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, {sensitivity: 'base'});
  });

  return results;
}

/**
 * Safe zip extraction preventing zip-slip path traversal, symlink entries,
 * and oversized decompression (zip-bomb protection).
 */
export function extractZipSafely(zipPath: string, destinationDir: string): number {
  const resolvedDest = path.resolve(destinationDir);
  fs.mkdirSync(resolvedDest, {recursive: true});
  const zip = new AdmZip(zipPath);
  const entries = zip.getEntries();
  if (entries.length > MAX_ZIP_ENTRIES) {
    throw new Error(`Archive contains too many entries (max ${MAX_ZIP_ENTRIES})`);
  }

  let extracted = 0;
  let totalBytes = 0;

  for (const entry of entries) {
    const entryName = entry.entryName.replace(/\\/g, '/');
    if (entryName.includes('\0')) continue;
    // Block POSIX symlink archive entries (check both header.attr and attr)
    const externalAttr = (entry.header?.attr || entry.attr || 0) >>> 0;
    const unixMode = (externalAttr >>> 16) & 0o170000;
    if (unixMode === 0o120000) {
      throw new Error(`Blocked unsafe symlink archive entry: ${entryName}`);
    }
    const targetPath = resolveSafePath(resolvedDest, entryName);
    if (entry.isDirectory) {
      fs.mkdirSync(targetPath, {recursive: true});
    } else {
      const declaredSize = entry.header?.size || 0;
      if (totalBytes + declaredSize > MAX_ZIP_TOTAL_BYTES) {
        throw new Error('Archive exceeds maximum allowed extracted size (2 GB)');
      }
      const data = entry.getData();
      totalBytes += data.length;
      if (totalBytes > MAX_ZIP_TOTAL_BYTES) {
        throw new Error('Archive exceeds maximum allowed extracted size (2 GB)');
      }
      fs.mkdirSync(path.dirname(targetPath), {recursive: true});
      // Re-verify after ensuring parent dirs exist
      const safeTarget = resolveSafePath(resolvedDest, entryName);
      fs.writeFileSync(safeTarget, data);
      extracted++;
    }
  }

  return extracted;
}

export interface ModpackMetadata {
  detected: boolean;
  name: string | null;
  type: ServerType | null;
  version: string | null;
  javaTag: string | null;
  javaLabel: string | null;
  warning?: string | null;
  extractedFiles: number;
}

/**
 * Inspects a CurseForge / server pack zip manifest.json if present.
 */
export function inspectModpackZip(zipPath: string): Omit<ModpackMetadata, 'extractedFiles'> {
  try {
    const zip = new AdmZip(zipPath);
    const manifestEntry = zip.getEntries().find((e) => {
      const n = e.entryName.replace(/\\/g, '/').toLowerCase();
      return n === 'manifest.json' || n.endsWith('/manifest.json');
    });
    if (!manifestEntry) {
      return {detected: false, name: null, type: null, version: null, javaTag: null, javaLabel: null, warning: null};
    }

    const rawManifest = manifestEntry.getData();
    if (rawManifest.length > MAX_MANIFEST_BYTES) {
      return {detected: false, name: null, type: null, version: null, javaTag: null, javaLabel: null, warning: null};
    }

    const parsed = JSON.parse(rawManifest.toString('utf8')) as {
      name?: string;
      minecraft?: {
        version?: string;
        modLoaders?: Array<{id?: string; primary?: boolean}>;
      };
    };

    const mcVersion = parsed.minecraft?.version || null;
    const loaderList = parsed.minecraft?.modLoaders || [];
    const primaryLoader = loaderList.find((l) => l.primary) || loaderList[0];
    let detectedType: ServerType | null = null;
    let warning: string | null = null;
    if (primaryLoader?.id) {
      const lower = primaryLoader.id.toLowerCase();
      if (lower.includes('fabric')) {
        detectedType = 'FABRIC';
      } else if (lower.includes('neoforge')) {
        detectedType = null;
        warning = 'NeoForge modpack detected. NeoForge is not directly supported by Paper/Vanilla/Fabric/Forge — do not launch it as Forge.';
      } else if (lower.includes('forge')) {
        detectedType = 'FORGE';
      }
    }

    const java = mcVersion ? detectJavaRuntime(mcVersion) : null;
    return {
      detected: Boolean(mcVersion || detectedType || warning),
      name: parsed.name || null,
      type: detectedType,
      version: mcVersion,
      javaTag: java?.javaTag || null,
      javaLabel: java?.javaLabel || null,
      warning,
    };
  } catch {
    return {detected: false, name: null, type: null, version: null, javaTag: null, javaLabel: null, warning: null};
  }
}

export interface CreateBackupOptions {
  excludeLogs?: boolean;
}

function appendDirectoryToArchive(
  archive: ZipArchive,
  baseDir: string,
  currentDir: string,
  options: CreateBackupOptions
): void {
  const entries = fs.readdirSync(currentDir, {withFileTypes: true});
  for (const entry of entries) {
    const fullPath = path.join(currentDir, entry.name);
    const relPath = path.relative(baseDir, fullPath).replace(/\\/g, '/');
    if (options.excludeLogs && (relPath === 'logs' || relPath.startsWith('logs/'))) {
      continue;
    }
    if (entry.isDirectory()) {
      appendDirectoryToArchive(archive, baseDir, fullPath, options);
    } else if (entry.isFile()) {
      archive.file(fullPath, {name: relPath});
    }
  }
}

export function clearDirectoryContents(dirPath: string): void {
  const resolved = path.resolve(dirPath);
  if (!fs.existsSync(resolved)) {
    fs.mkdirSync(resolved, {recursive: true});
    return;
  }
  const entries = fs.readdirSync(resolved);
  for (const entry of entries) {
    const target = path.join(resolved, entry);
    fs.rmSync(target, {recursive: true, force: true});
  }
}

export async function createZipBackup(
  sourceDir: string,
  serverId: string,
  filename: string,
  options: CreateBackupOptions = {}
): Promise<{filepath: string; sizeBytes: number}> {
  const serverBackupDir = path.join(config.backupsDir, serverId);
  fs.mkdirSync(serverBackupDir, {recursive: true});
  const filepath = resolveSafePath(serverBackupDir, filename);

  await new Promise<void>((resolve, reject) => {
    const output = fs.createWriteStream(filepath);
    const archive = new ZipArchive({zlib: {level: 6}});

    output.on('close', () => resolve());
    output.on('error', (err) => reject(err));
    archive.on('error', (err: Error) => reject(err));

    archive.pipe(output);
    if (options.excludeLogs) {
      appendDirectoryToArchive(archive, sourceDir, sourceDir, options);
    } else {
      archive.directory(sourceDir, false);
    }
    archive.finalize().catch(reject);
  });

  const stat = fs.statSync(filepath);
  return {filepath, sizeBytes: stat.size};
}
