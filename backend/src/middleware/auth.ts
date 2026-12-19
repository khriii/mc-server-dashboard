import type {NextFunction, Request, Response} from 'express';
import jwt from 'jsonwebtoken';
import {config} from '../config.js';
import {findUserById} from '../db.js';
import type {UserRole} from '../types.js';
import {verifyRequestOrigin} from '../utils/security.js';

export interface AuthPayload {
  sub: string;
  username: string;
  role: UserRole;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthPayload;
    }
  }
}

export function signSessionToken(payload: AuthPayload): string {
  return jwt.sign(payload, config.jwtSecret, {expiresIn: '24h'});
}

export function verifySessionToken(token: string): AuthPayload | null {
  try {
    const decoded = jwt.verify(token, config.jwtSecret) as Partial<AuthPayload>;
    if (!decoded.sub || !decoded.username || !decoded.role) return null;
    return {sub: decoded.sub, username: decoded.username, role: decoded.role};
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
  if (!dbUser) {
    clearSessionCookie(req, res);
    res.status(401).json({error: 'User account no longer exists'});
    return;
  }
  req.user = {sub: dbUser.id, username: dbUser.username, role: dbUser.role};
  next();
}

export function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  if (!req.user || req.user.role !== 'admin') {
    res.status(403).json({error: 'Admin privileges required'});
    return;
  }
  next();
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
