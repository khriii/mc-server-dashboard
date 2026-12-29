import fs from 'fs';
import path from 'path';
import {ZipArchive} from 'archiver';
import yauzl, {type Entry, type ZipFile} from 'yauzl';
import {config} from '../config.js';
import type {FileEntry, ServerType} from '../types.js';
import {detectJavaRuntime, resolveSafePath} from '../utils/security.js';

const MAX_ZIP_ENTRIES = 50_000;
const MAX_ZIP_TOTAL_BYTES = 4 * 1024 * 1024 * 1024; // 4 GB
const MAX_MANIFEST_BYTES = 1024 * 1024; // 1 MB

const STANDARD_MC_DIRS = new Set([
  'mods',
  'config',
  'defaultconfigs',
  'world',
  'world_nether',
  'world_the_end',
  'libraries',
  'kubejs',
  'scripts',
  'resourcepacks',
  'shaderpacks',
  'datapacks',
  'plugins',
  'logs',
  'cache',
  'versions',
  'overrides',
]);

function openZipFile(zipPath: string): Promise<ZipFile> {
  return new Promise((resolve, reject) => {
    yauzl.open(zipPath, {lazyEntries: true, decodeStrings: true, validateEntrySizes: false}, (err, zipfile) => {
      if (err || !zipfile) {
        reject(err || new Error('Failed to open zip archive'));
        return;
      }
      resolve(zipfile);
    });
  });
}

function openEntryStream(zipfile: ZipFile, entry: Entry): Promise<NodeJS.ReadableStream> {
  return new Promise((resolve, reject) => {
    zipfile.openReadStream(entry, (err, stream) => {
      if (err || !stream) {
        reject(err || new Error(`Failed to read archive entry: ${entry.fileName}`));
        return;
      }
      resolve(stream);
    });
  });
}

function isIgnoredArchiveEntry(normalizedName: string): boolean {
  if (!normalizedName || normalizedName === '.' || normalizedName === './') return true;
  if (normalizedName.startsWith('__MACOSX/') || normalizedName === '__MACOSX') return true;
  if (normalizedName.endsWith('/.DS_Store') || normalizedName === '.DS_Store') return true;
  return false;
}

function assertNotSymlink(entry: Entry, entryName: string): void {
  const externalAttr = (entry.externalFileAttributes || 0) >>> 0;
  const unixMode = (externalAttr >>> 16) & 0o170000;
  if (unixMode === 0o120000) {
    throw new Error(`Blocked unsafe symlink archive entry: ${entryName}`);
  }
}

function readStreamLimited(stream: NodeJS.ReadableStream, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    stream.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        (stream as fs.ReadStream).destroy?.();
        reject(new Error('Manifest exceeds maximum allowed size'));
        return;
      }
      chunks.push(chunk);
    });
    stream.on('error', reject);
    stream.on('end', () => resolve(Buffer.concat(chunks)));
  });
}

async function detectSingleWrapperPrefix(zipPath: string): Promise<string | null> {
  const zipfile = await openZipFile(zipPath);
  let commonRoot: string | null = null;
  let hasRootFile = false;
  let count = 0;

  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (val: string | null) => {
      if (settled) return;
      settled = true;
      zipfile.close();
      resolve(val);
    };
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      zipfile.close();
      reject(err);
    };

    zipfile.on('error', fail);
    zipfile.on('entry', (entry: Entry) => {
      count++;
      if (count > MAX_ZIP_ENTRIES) {
        fail(new Error(`Archive contains too many entries (max ${MAX_ZIP_ENTRIES})`));
        return;
      }
      const normalized = entry.fileName.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
      if (normalized.includes('\0') || isIgnoredArchiveEntry(normalized)) {
        zipfile.readEntry();
        return;
      }
      const parts = normalized.split('/').filter(Boolean);
      if (parts.length === 0) {
        zipfile.readEntry();
        return;
      }
      if (parts.length === 1 && !normalized.endsWith('/')) {
        hasRootFile = true;
        done(null);
        return;
      }
      const top = parts[0];
      if (STANDARD_MC_DIRS.has(top.toLowerCase())) {
        done(null);
        return;
      }
      if (commonRoot === null) {
        commonRoot = top;
      } else if (commonRoot !== top) {
        done(null);
        return;
      }
      zipfile.readEntry();
    });
    zipfile.on('end', () => done(hasRootFile ? null : commonRoot));
    zipfile.readEntry();
  });
}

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

export interface ExtractZipOptions {
  stripSingleTopFolder?: boolean;
}

/**
 * Streaming safe zip extraction (supports ZIP64 & large modpacks) preventing
 * zip-slip path traversal, symlink entries, and oversized decompression.
 */
export async function extractZipSafely(
  zipPath: string,
  destinationDir: string,
  options: ExtractZipOptions = {}
): Promise<number> {
  const resolvedDest = path.resolve(destinationDir);
  await fs.promises.mkdir(resolvedDest, {recursive: true});

  const wrapperPrefix = options.stripSingleTopFolder
    ? await detectSingleWrapperPrefix(zipPath)
    : null;
  const zipfile = await openZipFile(zipPath);

  let entryCount = 0;
  let extracted = 0;
  let totalBytes = 0;

  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (count: number) => {
      if (settled) return;
      settled = true;
      zipfile.close();
      resolve(count);
    };
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      zipfile.close();
      reject(err);
    };

    zipfile.on('error', fail);
    zipfile.on('end', () => finish(extracted));
    zipfile.on('entry', (entry: Entry) => {
      void (async () => {
        try {
          entryCount++;
          if (entryCount > MAX_ZIP_ENTRIES) {
            throw new Error(`Archive contains too many entries (max ${MAX_ZIP_ENTRIES})`);
          }

          let entryName = entry.fileName.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
          if (entryName.includes('\0') || isIgnoredArchiveEntry(entryName)) {
            zipfile.readEntry();
            return;
          }

          assertNotSymlink(entry, entryName);

          if (wrapperPrefix && entryName.startsWith(`${wrapperPrefix}/`)) {
            entryName = entryName.slice(wrapperPrefix.length + 1);
            if (!entryName) {
              zipfile.readEntry();
              return;
            }
          }

          const isDir = entryName.endsWith('/');
          const targetPath = resolveSafePath(resolvedDest, entryName);
          if (isDir) {
            await fs.promises.mkdir(targetPath, {recursive: true});
            zipfile.readEntry();
            return;
          }

          await fs.promises.mkdir(path.dirname(targetPath), {recursive: true});
          // Re-verify after ensuring parent dirs exist
          const safeTarget = resolveSafePath(resolvedDest, entryName);
          const readStream = await openEntryStream(zipfile, entry);
          const writeStream = fs.createWriteStream(safeTarget);

          await new Promise<void>((resWrite, rejWrite) => {
            let aborted = false;
            const onAbort = (err: Error) => {
              if (aborted) return;
              aborted = true;
              (readStream as fs.ReadStream).destroy?.();
              writeStream.destroy();
              fs.promises.unlink(safeTarget).catch(() => {});
              rejWrite(err);
            };
            readStream.on('data', (chunk: Buffer) => {
              totalBytes += chunk.length;
              if (totalBytes > MAX_ZIP_TOTAL_BYTES) {
                onAbort(new Error('Archive exceeds maximum allowed extracted size (4 GB)'));
              }
            });
            readStream.on('error', onAbort);
            writeStream.on('error', onAbort);
            writeStream.on('finish', () => {
              if (!aborted) resWrite();
            });
            readStream.pipe(writeStream);
          });

          extracted++;
          zipfile.readEntry();
        } catch (err) {
          fail(err as Error);
        }
      })();
    });

    zipfile.readEntry();
  });
}

export interface ModpackMetadata {
  detected: boolean;
  name: string | null;
  type: ServerType | null;
  version: string | null;
  loaderVersion: string | null;
  javaTag: string | null;
  javaLabel: string | null;
  warning?: string | null;
  extractedFiles: number;
}

/**
 * Streaming inspection of a CurseForge / server pack zip archive.
 * Reads only manifest.json (no full-archive buffering into RAM) and checks
 * whether server mod JARs are actually bundled inside the archive.
 */
export async function inspectModpackZip(zipPath: string): Promise<Omit<ModpackMetadata, 'extractedFiles'>> {
  const empty: Omit<ModpackMetadata, 'extractedFiles'> = {
    detected: false,
    name: null,
    type: null,
    version: null,
    loaderVersion: null,
    javaTag: null,
    javaLabel: null,
    warning: null,
  };

  let zipfile: ZipFile;
  try {
    zipfile = await openZipFile(zipPath);
  } catch (err) {
    throw new Error(`Invalid or corrupted .zip archive: ${(err as Error).message}`);
  }

  let hasModJars = false;
  let manifestData: Buffer | null = null;
  let entryCount = 0;

  try {
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      const fail = (err: Error) => {
        if (settled) return;
        settled = true;
        reject(err);
      };

      zipfile.on('error', fail);
      zipfile.on('end', done);
      zipfile.on('entry', (entry: Entry) => {
        void (async () => {
          try {
            entryCount++;
            if (entryCount > MAX_ZIP_ENTRIES) {
              throw new Error(`Archive contains too many entries (max ${MAX_ZIP_ENTRIES})`);
            }
            const normalized = entry.fileName.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
            if (normalized.includes('\0') || isIgnoredArchiveEntry(normalized)) {
              zipfile.readEntry();
              return;
            }
            const lower = normalized.toLowerCase();
            if (lower.endsWith('.jar') && (lower.startsWith('mods/') || lower.includes('/mods/'))) {
              hasModJars = true;
            }
            if (!manifestData && (lower === 'manifest.json' || lower.endsWith('/manifest.json')) && !lower.includes('/overrides/')) {
              if (entry.uncompressedSize <= MAX_MANIFEST_BYTES) {
                const stream = await openEntryStream(zipfile, entry);
                manifestData = await readStreamLimited(stream, MAX_MANIFEST_BYTES);
              }
            }
            zipfile.readEntry();
          } catch (err) {
            fail(err as Error);
          }
        })();
      });
      zipfile.readEntry();
    });
  } finally {
    zipfile.close();
  }

  if (!manifestData) {
    return empty;
  }

  try {
    const text = (manifestData as Buffer).toString('utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(text) as {
      name?: string;
      minecraft?: {
        version?: string;
        modLoaders?: Array<{id?: string; primary?: boolean}>;
      };
    };

    const mcVersion = typeof parsed.minecraft?.version === 'string' ? parsed.minecraft.version.trim() : null;
    const rawName = typeof parsed.name === 'string' ? parsed.name.trim() : '';
    const safeName = rawName ? rawName.slice(0, 48) : null;

    const loaderList = Array.isArray(parsed.minecraft?.modLoaders) ? parsed.minecraft.modLoaders : [];
    const primaryLoader = loaderList.find((l) => l.primary) || loaderList[0];
    let detectedType: ServerType | null = null;
    let loaderVersion: string | null = null;
    let warning: string | null = null;
    if (primaryLoader?.id) {
      const trimmedId = primaryLoader.id.trim();
      const lower = trimmedId.toLowerCase();
      if (lower.includes('fabric')) {
        detectedType = 'FABRIC';
      } else if (lower.includes('neoforge')) {
        detectedType = 'NEOFORGE';
        const match = trimmedId.match(/^neoforge-(.+)$/i);
        if (match && /^[a-zA-Z0-9._-]+$/.test(match[1])) loaderVersion = match[1];
      } else if (lower.includes('forge')) {
        detectedType = 'FORGE';
        const match = trimmedId.match(/^forge-(.+)$/i);
        if (match && /^[a-zA-Z0-9._-]+$/.test(match[1])) loaderVersion = match[1];
      } else if (lower.includes('paper')) {
        detectedType = 'PAPER';
      }
    }

    if (!hasModJars && detectedType && detectedType !== 'PAPER') {
      warning = 'This looks like a client manifest.json pack (no mods/*.jar found). Upload the server pack .zip so mods are included.';
    }

    const java = mcVersion ? detectJavaRuntime(mcVersion) : null;
    return {
      detected: Boolean(mcVersion || detectedType || warning),
      name: safeName,
      type: detectedType,
      version: mcVersion || null,
      loaderVersion,
      javaTag: java?.javaTag || null,
      javaLabel: java?.javaLabel || null,
      warning,
    };
  } catch {
    return empty;
  }
}

export interface CreateBackupOptions {
  excludeLogs?: boolean;
}

async function appendDirectoryToArchive(
  archive: ZipArchive,
  baseDir: string,
  currentDir: string,
  options: CreateBackupOptions
): Promise<void> {
  const entries = await fs.promises.readdir(currentDir, {withFileTypes: true});
  for (const entry of entries) {
    const fullPath = path.join(currentDir, entry.name);
    const relPath = path.relative(baseDir, fullPath).replace(/\\/g, '/');
    if (options.excludeLogs && (relPath === 'logs' || relPath.startsWith('logs/'))) {
      continue;
    }
    if (entry.isDirectory()) {
      await appendDirectoryToArchive(archive, baseDir, fullPath, options);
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

  try {
    await new Promise<void>((resolve, reject) => {
      const output = fs.createWriteStream(filepath);
      const archive = new ZipArchive({zlib: {level: 6}});

      output.on('close', () => resolve());
      output.on('error', (err) => reject(err));
      archive.on('error', (err: Error) => reject(err));

      archive.pipe(output);
      void (async () => {
        try {
          if (options.excludeLogs) {
            await appendDirectoryToArchive(archive, sourceDir, sourceDir, options);
          } else {
            archive.directory(sourceDir, false);
          }
          await archive.finalize();
        } catch (err) {
          output.destroy();
          reject(err);
        }
      })();
    });
  } catch (err) {
    await fs.promises.unlink(filepath).catch(() => {});
    throw err;
  }

  const stat = fs.statSync(filepath);
  return {filepath, sizeBytes: stat.size};
}
