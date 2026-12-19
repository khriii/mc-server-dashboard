import fs from 'fs';
import path from 'path';
import AdmZip from 'adm-zip';
import {ZipArchive} from 'archiver';
import {config} from '../config.js';
import type {FileEntry, ServerType} from '../types.js';
import {detectJavaRuntime, resolveSafePath} from '../utils/security.js';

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
  const entries = fs.readdirSync(targetDir, {withFileTypes: true});
  const results: FileEntry[] = entries.map((entry) => {
    const fullPath = path.join(targetDir, entry.name);
    const entryStat = fs.statSync(fullPath);
    const relPath = path.relative(baseDir, fullPath).replace(/\\/g, '/');
    return {
      name: entry.name,
      path: relPath,
      isDirectory: entry.isDirectory(),
      size: entry.isDirectory() ? 0 : entryStat.size,
      modifiedAt: entryStat.mtime.toISOString(),
      extension: entry.isDirectory() ? '' : path.extname(entry.name).toLowerCase(),
    };
  });

  results.sort((a, b) => {
    if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, {sensitivity: 'base'});
  });

  return results;
}

/**
 * Safe zip extraction preventing zip-slip path traversal.
 */
export function extractZipSafely(zipPath: string, destinationDir: string): number {
  const resolvedDest = path.resolve(destinationDir);
  fs.mkdirSync(resolvedDest, {recursive: true});
  const zip = new AdmZip(zipPath);
  const entries = zip.getEntries();
  let extracted = 0;

  for (const entry of entries) {
    const entryName = entry.entryName.replace(/\\/g, '/');
    if (entryName.includes('\0')) continue;
    const targetPath = path.resolve(resolvedDest, entryName);
    if (targetPath !== resolvedDest && !targetPath.startsWith(resolvedDest + path.sep)) {
      throw new Error(`Blocked unsafe archive entry: ${entryName}`);
    }
    if (entry.isDirectory) {
      fs.mkdirSync(targetPath, {recursive: true});
    } else {
      fs.mkdirSync(path.dirname(targetPath), {recursive: true});
      fs.writeFileSync(targetPath, entry.getData());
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
      return {detected: false, name: null, type: null, version: null, javaTag: null, javaLabel: null};
    }

    const parsed = JSON.parse(manifestEntry.getData().toString('utf8')) as {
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
    if (primaryLoader?.id) {
      const lower = primaryLoader.id.toLowerCase();
      if (lower.includes('fabric')) detectedType = 'FABRIC';
      else if (lower.includes('forge') || lower.includes('neoforge')) detectedType = 'FORGE';
    }

    const java = mcVersion ? detectJavaRuntime(mcVersion) : null;
    return {
      detected: Boolean(mcVersion || detectedType),
      name: parsed.name || null,
      type: detectedType,
      version: mcVersion,
      javaTag: java?.javaTag || null,
      javaLabel: java?.javaLabel || null,
    };
  } catch {
    return {detected: false, name: null, type: null, version: null, javaTag: null, javaLabel: null};
  }
}

export async function createZipBackup(sourceDir: string, serverId: string, filename: string): Promise<{filepath: string; sizeBytes: number}> {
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
    archive.directory(sourceDir, false);
    archive.finalize().catch(reject);
  });

  const stat = fs.statSync(filepath);
  return {filepath, sizeBytes: stat.size};
}
