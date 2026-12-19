import crypto from 'crypto';
import path from 'path';
import type {Request} from 'express';
import {config} from '../config.js';
import type {ServerType} from '../types.js';

const SCRYPT_KEY_LEN = 64;

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, SCRYPT_KEY_LEN).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  if (!salt || !keyHex) return false;
  try {
    const keyBuf = Buffer.from(keyHex, 'hex');
    const derivedBuf = crypto.scryptSync(password, salt, keyBuf.length);
    return crypto.timingSafeEqual(keyBuf, derivedBuf);
  } catch {
    return false;
  }
}

export function generateSecret(length = 20): string {
  const alphabet = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i++) {
    out += alphabet[bytes[i] % alphabet.length];
  }
  return out;
}

/**
 * Derive a stable 32-byte key from JWT_SECRET for reversible storage of
 * panel-managed SFTP passwords (which the operator needs to view/copy).
 */
function getSftpCipherKey(): Buffer {
  return crypto.createHash('sha256').update(`sftp:${config.jwtSecret}`).digest();
}

export function encryptValue(plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getSftpCipherKey(), iv);
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `enc:${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptValue(value: string): string {
  if (!value.startsWith('enc:')) return value;
  try {
    const parts = value.split(':');
    if (parts.length !== 4) return '';
    const [, ivHex, tagHex, dataHex] = parts;
    const decipher = crypto.createDecipheriv('aes-256-gcm', getSftpCipherKey(), Buffer.from(ivHex, 'hex'));
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    const decrypted = Buffer.concat([decipher.update(Buffer.from(dataHex, 'hex')), decipher.final()]);
    return decrypted.toString('utf8');
  } catch {
    return '';
  }
}

/**
 * Strictly confine relative user-supplied paths within baseDir.
 */
export function resolveSafePath(baseDir: string, relativePath = ''): string {
  const resolvedBase = path.resolve(baseDir);
  const normalizedRel = relativePath.replace(/\\/g, '/').replace(/^\/+/, '');
  const resolvedTarget = path.resolve(resolvedBase, normalizedRel);
  if (resolvedTarget !== resolvedBase && !resolvedTarget.startsWith(resolvedBase + path.sep)) {
    throw new Error('Access denied: path escapes server directory');
  }
  return resolvedTarget;
}

export function sanitizeId(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 24);
}

export function sanitizeFilename(name: string): string {
  const base = path.basename(name).replace(/[\r\n\0<>:"/\\|?*]/g, '_').trim();
  if (!base || base === '.' || base === '..') {
    throw new Error('Invalid file or folder name');
  }
  return base;
}

export function sanitizeCommand(cmd: string): string {
  const cleaned = cmd.replace(/[\r\n\0]/g, '').trim().replace(/^\/+/, '');
  if (!cleaned) {
    throw new Error('Command cannot be empty');
  }
  if (cleaned.length > 500) {
    throw new Error('Command is too long (max 500 characters)');
  }
  return cleaned;
}

export function detectJavaRuntime(version: string): {javaTag: string; javaLabel: string} {
  const match = version.match(/(\d+)\.(\d+)(?:\.(\d+))?/);
  if (!match) {
    return {javaTag: 'java21', javaLabel: 'Java 21 (Eclipse Temurin)'};
  }
  const major = Number.parseInt(match[1], 10);
  const minor = Number.parseInt(match[2], 10);
  const patch = Number.parseInt(match[3] || '0', 10);

  if (major === 1 && minor >= 21) {
    return {javaTag: 'java21', javaLabel: 'Java 21 (Eclipse Temurin)'};
  }
  if (major === 1 && minor === 20 && patch >= 5) {
    return {javaTag: 'java21', javaLabel: 'Java 21 (Eclipse Temurin)'};
  }
  if (major === 1 && minor >= 17) {
    return {javaTag: 'java17', javaLabel: 'Java 17 (Eclipse Temurin)'};
  }
  if (major >= 2) {
    return {javaTag: 'java21', javaLabel: 'Java 21 (Eclipse Temurin)'};
  }
  return {javaTag: 'java8', javaLabel: 'Java 8 (OpenJDK)'};
}

export function parseServerType(raw?: string): ServerType {
  const upper = (raw || 'PAPER').toUpperCase();
  if (upper === 'VANILLA' || upper === 'FABRIC' || upper === 'FORGE' || upper === 'PAPER') {
    return upper;
  }
  return 'PAPER';
}

export function getItzgImage(javaTag: string): string {
  const allowed = new Set(['java8', 'java17', 'java21']);
  const tag = allowed.has(javaTag) ? javaTag : 'java21';
  return `itzg/minecraft-server:${tag}`;
}

/**
 * CSRF protection helper for cookie-authenticated state-changing requests.
 */
export function verifyRequestOrigin(req: Request): boolean {
  const requestedWith = req.headers['x-requested-with'];
  if (requestedWith === 'McServerDashboard') {
    return true;
  }
  const origin = req.headers.origin;
  const host = (req.headers['x-forwarded-host'] as string) || req.headers.host;
  if (!origin) return true;
  if (!host) return false;
  try {
    const originHost = new URL(origin).host;
    return originHost === host.split(',')[0].trim();
  } catch {
    return false;
  }
}
