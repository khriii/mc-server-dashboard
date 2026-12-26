import type {NextFunction, Request, Response} from 'express';
import jwt from 'jsonwebtoken';
import {config} from '../config.js';
import {findUserById, mapUser} from '../db.js';
import {hasPermission, type PermissionKey, type UserPermissions, type UserRole} from '../types.js';
import {verifyRequestOrigin} from '../utils/security.js';

export interface AuthPayload {
  sub: string;
  username: string;
  role: UserRole;
  tv: number;
}

export interface RequestUser extends AuthPayload {
  permissions: UserPermissions;
  allowedServerIds: string[] | null;
}

declare global {
  namespace Express {
    interface Request {
      user?: RequestUser;
    }
  }
}

export function signSessionToken(payload: AuthPayload): string {
  return jwt.sign(payload, config.jwtSecret, {algorithm: 'HS256', expiresIn: '24h'});
}

export function verifySessionToken(token: string): AuthPayload | null {
  try {
    const decoded = jwt.verify(token, config.jwtSecret, {algorithms: ['HS256']}) as Partial<AuthPayload>;
    if (!decoded.sub || !decoded.username || !decoded.role || typeof decoded.tv !== 'number') {
      return null;
    }
    return {sub: decoded.sub, username: decoded.username, role: decoded.role, tv: decoded.tv};
  } catch {
    return null;
  }
}

export function isHttpsRequest(req: Request): boolean {
  const proto = req.headers['x-forwarded-proto'];
  if (typeof proto === 'string') {
    return proto.split(',')[0].trim() === 'https';
  }
  return req.secure;
}

export function setSessionCookie(req: Request, res: Response, token: string): void {
  const secure = isHttpsRequest(req);
  const parts = [
    `${config.cookieName}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'Max-Age=86400',
  ];
  if (secure) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function clearSessionCookie(req: Request, res: Response): void {
  const secure = isHttpsRequest(req);
  const parts = [
    `${config.cookieName}=`,
    'Path=/',
    'HttpOnly',
    'Max-Age=0',
  ];
  if (secure) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function parseCookies(cookieHeader?: string): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  const pairs = cookieHeader.split(';');
  for (const pair of pairs) {
    const idx = pair.indexOf('=');
    if (idx === -1) continue;
    const key = pair.slice(0, idx).trim();
    const val = pair.slice(idx + 1).trim();
    try {
      result[key] = decodeURIComponent(val);
    } catch {
      result[key] = val;
    }
  }
  return result;
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const token = req.cookies?.[config.cookieName] as string | undefined;
  if (!token) {
    res.status(401).json({error: 'Authentication required'});
    return;
  }
  const payload = verifySessionToken(token);
  if (!payload) {
    clearSessionCookie(req, res);
    res.status(401).json({error: 'Invalid or expired session'});
    return;
  }
  const dbUser = findUserById(payload.sub);
  if (!dbUser || dbUser.token_version !== payload.tv) {
    clearSessionCookie(req, res);
    res.status(401).json({error: 'Session expired or revoked'});
    return;
  }
  const mapped = mapUser(dbUser);
  req.user = {
    sub: dbUser.id,
    username: dbUser.username,
    role: dbUser.role,
    tv: dbUser.token_version,
    permissions: mapped.permissions,
    allowedServerIds: mapped.allowedServerIds,
  };
  next();
}

export function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  if (!req.user || req.user.role !== 'admin') {
    res.status(403).json({error: 'Admin privileges required'});
    return;
  }
  next();
}

export function requirePermission(perm: PermissionKey) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!hasPermission(req.user, perm)) {
      res.status(403).json({error: `Permission denied (${perm})`});
      return;
    }
    next();
  };
}

export function requireAnyPermission(perms: PermissionKey[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!perms.some((perm) => hasPermission(req.user, perm))) {
      res.status(403).json({error: 'You do not have permission to perform this action'});
      return;
    }
    next();
  };
}

export function requireCsrfProtection(req: Request, res: Response, next: NextFunction): void {
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
    if (!verifyRequestOrigin(req)) {
      res.status(403).json({error: 'Invalid request origin'});
      return;
    }
  }
  next();
}

export function createRateLimiter(options: {
  windowMs: number;
  max: number;
  keyFn?: (req: Request) => string;
  message?: string;
}): (req: Request, res: Response, next: NextFunction) => void {
  const hits = new Map<string, number[]>();
  const cleanup = setInterval(() => {
    const cutoff = Date.now() - options.windowMs;
    for (const [k, timestamps] of hits.entries()) {
      const kept = timestamps.filter((t) => t > cutoff);
      if (kept.length === 0) hits.delete(k);
      else hits.set(k, kept);
    }
  }, Math.min(options.windowMs, 60_000));
  cleanup.unref();

  return (req: Request, res: Response, next: NextFunction) => {
    const now = Date.now();
    const cutoff = now - options.windowMs;
    const key = options.keyFn ? options.keyFn(req) : req.ip || 'unknown';
    const current = (hits.get(key) || []).filter((t) => t > cutoff);

    if (current.length >= options.max) {
      const retryAfterSec = Math.max(1, Math.ceil((current[0] + options.windowMs - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({error: options.message || 'Too many requests. Please try again later.'});
      return;
    }

    current.push(now);
    hits.set(key, current);
    next();
  };
}
