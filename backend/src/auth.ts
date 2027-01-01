import type Database from 'better-sqlite3';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { Algorithm, hash, verify } from '@node-rs/argon2';

export const SESSION_COOKIE = 'og_session';
export const CSRF_COOKIE = 'og_csrf';
export const CSRF_HEADER = 'x-csrf-token';
export const SESSION_MAX_AGE_SECONDS = 10 * 365 * 24 * 60 * 60;

export async function hashPassword(password: string): Promise<string> {
  return hash(password, {
    algorithm: Algorithm.Argon2id,
    memoryCost: 19456,
    timeCost: 2,
    parallelism: 1,
  });
}

export async function verifyPassword(storedHash: string, password: string): Promise<boolean> {
  try {
    return await verify(storedHash, password);
  } catch {
    return false;
  }
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function createSession(
  sqlite: Database.Database,
  meta: { device?: string; userAgent?: string; now?: Date },
): { id: string; token: string; csrfToken: string } {
  const now = meta.now ?? new Date();
  const token = randomBytes(32).toString('base64url');
  const csrfToken = randomBytes(24).toString('base64url');
  const id = randomBytes(16).toString('hex');
  sqlite
    .prepare(
      `INSERT INTO sessions (id, token_hash, csrf_token, device, user_agent, created_at, last_seen_at, renewed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      hashToken(token),
      csrfToken,
      (meta.device ?? '').slice(0, 120),
      (meta.userAgent ?? '').slice(0, 300),
      now.toISOString(),
      now.toISOString(),
      now.toISOString(),
    );
  return { id, token, csrfToken };
}

export interface SessionRow {
  id: string;
  token_hash: string;
  csrf_token: string;
  device: string;
  user_agent: string;
  created_at: string;
  last_seen_at: string;
  renewed_at: string;
}

export function findSessionByToken(sqlite: Database.Database, token: string | undefined, now: Date = new Date()): SessionRow | null {
  if (!token) return null;
  const hashHex = hashToken(token);
  const row = sqlite.prepare('SELECT * FROM sessions WHERE token_hash = ?').get(hashHex) as SessionRow | undefined;
  if (!row) return null;
  // Sliding "last seen": write at most once per hour to keep disk I/O low.
  const lastSeen = new Date(row.last_seen_at).getTime();
  if (now.getTime() - lastSeen > 3600_000) {
    sqlite.prepare('UPDATE sessions SET last_seen_at = ?, renewed_at = ? WHERE id = ?').run(now.toISOString(), now.toISOString(), row.id);
    row.last_seen_at = now.toISOString();
    row.renewed_at = now.toISOString();
  }
  return row;
}

export function revokeSession(sqlite: Database.Database, id: string): boolean {
  const res = sqlite.prepare('DELETE FROM sessions WHERE id = ?').run(id);
  return res.changes > 0;
}

export function listSessions(sqlite: Database.Database) {
  return sqlite
    .prepare('SELECT id, device, user_agent, created_at, last_seen_at, renewed_at FROM sessions ORDER BY last_seen_at DESC')
    .all();
}

export function checkLoginThrottle(sqlite: Database.Database, ip: string, now: Date = new Date()): { blocked: boolean; retryAfterSeconds: number } {
  const windowMs = 15 * 60 * 1000;
  const since = now.getTime() - windowMs;
  const row = sqlite
    .prepare('SELECT COUNT(*) as c, MIN(failed_at) as first FROM login_failures WHERE ip = ? AND failed_at > ?')
    .get(ip, since) as { c: number; first: number | null };
  if (row.c >= 10) {
    const retry = Math.max(0, Math.ceil(((row.first ?? now.getTime()) + windowMs - now.getTime()) / 1000));
    return { blocked: true, retryAfterSeconds: retry };
  }
  return { blocked: false, retryAfterSeconds: 0 };
}

export function recordLoginFailure(sqlite: Database.Database, ip: string, now: Date = new Date()): void {
  sqlite.prepare('INSERT INTO login_failures (ip, failed_at) VALUES (?, ?)').run(ip, now.getTime());
  // prune old failures
  sqlite.prepare('DELETE FROM login_failures WHERE failed_at < ?').run(now.getTime() - 24 * 3600 * 1000);
}

export function clearLoginFailures(sqlite: Database.Database, ip: string): void {
  sqlite.prepare('DELETE FROM login_failures WHERE ip = ?').run(ip);
}

export function csrfMatches(session: SessionRow, headerValue: string | undefined): boolean {
  if (!headerValue) return false;
  const a = Buffer.from(session.csrf_token);
  const b = Buffer.from(headerValue);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
