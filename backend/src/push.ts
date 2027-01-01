import type Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import webpush from 'web-push';
import type { AppConfig } from './config.js';
import { getLogger } from './logger.js';

export interface PushPayload {
  title: string;
  body: string;
  url?: string;
  tag?: string;
}

export function isPushConfigured(config: AppConfig): boolean {
  return Boolean(config.vapidPublicKey && config.vapidPrivateKey);
}

export function configurePush(config: AppConfig): boolean {
  if (!isPushConfigured(config)) return false;
  try {
    webpush.setVapidDetails(config.vapidSubject || 'mailto:owner@localhost', config.vapidPublicKey, config.vapidPrivateKey);
    return true;
  } catch {
    return false;
  }
}

export function saveSubscription(
  sqlite: Database.Database,
  sub: { endpoint: string; keys: { p256dh: string; auth: string } },
  now: Date,
): { id: string } {
  const existing = sqlite.prepare('SELECT id FROM push_subscriptions WHERE endpoint = ?').get(sub.endpoint) as
    | { id: string }
    | undefined;
  if (existing) {
    sqlite
      .prepare('UPDATE push_subscriptions SET p256dh = ?, auth = ?, failures = 0, last_used_at = ? WHERE id = ?')
      .run(sub.keys.p256dh, sub.keys.auth, now.toISOString(), existing.id);
    return { id: existing.id };
  }
  const id = randomUUID();
  sqlite
    .prepare(
      'INSERT INTO push_subscriptions (id, endpoint, p256dh, auth, created_at, last_used_at, failures) VALUES (?, ?, ?, ?, ?, ?, 0)',
    )
    .run(id, sub.endpoint, sub.keys.p256dh, sub.keys.auth, now.toISOString(), now.toISOString());
  return { id };
}

export function removeSubscriptionByEndpoint(sqlite: Database.Database, endpoint: string): boolean {
  return sqlite.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(endpoint).changes > 0;
}

export function listSubscriptions(sqlite: Database.Database) {
  return sqlite.prepare('SELECT id, endpoint, p256dh, auth, created_at, last_used_at, failures FROM push_subscriptions').all() as Array<{
    id: string;
    endpoint: string;
    p256dh: string;
    auth: string;
    created_at: string;
    last_used_at: string | null;
    failures: number;
  }>;
}

export async function sendPushToAll(
  sqlite: Database.Database,
  config: AppConfig,
  payload: PushPayload,
): Promise<{ sent: number; removed: number; skipped: boolean }> {
  if (!isPushConfigured(config)) return { sent: 0, removed: 0, skipped: true };
  configurePush(config);
  const subs = listSubscriptions(sqlite);
  if (subs.length === 0) return { sent: 0, removed: 0, skipped: true };
  let sent = 0;
  let removed = 0;
  const logger = getLogger();
  for (const sub of subs) {
    try {
      await webpush.sendNotification(
        { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
        JSON.stringify(payload),
        { TTL: 3600, urgency: 'normal' },
      );
      sent++;
      sqlite.prepare('UPDATE push_subscriptions SET last_used_at = ?, failures = 0 WHERE id = ?').run(new Date().toISOString(), sub.id);
    } catch (err: any) {
      const status = err?.statusCode;
      if (status === 404 || status === 410) {
        sqlite.prepare('DELETE FROM push_subscriptions WHERE id = ?').run(sub.id);
        removed++;
      } else {
        sqlite.prepare('UPDATE push_subscriptions SET failures = failures + 1 WHERE id = ?').run(sub.id);
        if (sub.failures + 1 >= 5) {
          sqlite.prepare('DELETE FROM push_subscriptions WHERE id = ?').run(sub.id);
          removed++;
        }
        logger.warn('Push delivery failed', { status: status ?? 'network' });
      }
    }
  }
  return { sent, removed, skipped: false };
}
