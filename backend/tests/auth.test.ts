import { describe, it, expect, beforeEach } from 'vitest';
import { buildApp } from '../src/app.js';
import { makeDb, makeConfig, TZ } from './helpers.js';
import { hashPassword, createSession, findSessionByToken, revokeSession, CSRF_HEADER } from '../src/auth.js';

async function setup(password = 'correct-horse-battery') {
  const appDb = makeDb();
  const hash = await hashPassword(password);
  const config = makeConfig({ authUsername: 'owner', authPasswordHash: hash, appUrl: 'https://goal.example' });
  const app = await buildApp({ config, appDb });
  return { app, appDb, config, hash };
}

async function login(app: any, password = 'correct-horse-battery') {
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { username: 'owner', password, device: 'test' },
  });
  return res;
}

describe('auth', () => {
  it('requires authentication for API routes except health/login/me', async () => {
    const { app, appDb } = await setup();
    const health = await app.inject({ method: 'GET', url: '/api/health' });
    expect(health.statusCode).toBe(200);
    const me = await app.inject({ method: 'GET', url: '/api/auth/me' });
    expect(me.json().authenticated).toBe(false);
    const tasks = await app.inject({ method: 'GET', url: '/api/tasks' });
    expect(tasks.statusCode).toBe(401);
    await app.close();
    appDb.close();
  });

  it('logs in with persistent HttpOnly session cookie and CSRF protection', async () => {
    const { app, appDb } = await setup();
    const bad = await login(app, 'wrong-password');
    expect(bad.statusCode).toBe(401);
    const res = await login(app);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.csrfToken).toBeTruthy();
    const cookies = res.cookies;
    const sessionCookie = cookies.find((c) => c.name === 'og_session')!;
    const csrfCookie = cookies.find((c) => c.name === 'og_csrf')!;
    const setCookie = res.headers['set-cookie'];
    const setCookieStr = Array.isArray(setCookie) ? setCookie.join(';') : String(setCookie ?? '');
    expect(setCookieStr).toContain('og_session=');
    expect(setCookieStr).toContain('HttpOnly');
    expect(sessionCookie.maxAge).toBeGreaterThan(300 * 24 * 3600);
    expect(Boolean(csrfCookie.httpOnly)).toBe(false);

    const headers = { cookie: `og_session=${sessionCookie.value}` };
    const list = await app.inject({ method: 'GET', url: '/api/tasks', headers });
    expect(list.statusCode).toBe(200);
    const noCsrf = await app.inject({
      method: 'POST',
      url: '/api/tasks',
      headers,
      payload: { title: 'Без CSRF' },
    });
    expect(noCsrf.statusCode).toBe(403);
    const withCsrf = await app.inject({
      method: 'POST',
      url: '/api/tasks',
      headers: { ...headers, [CSRF_HEADER]: body.csrfToken },
      payload: { title: 'С CSRF' },
    });
    expect(withCsrf.statusCode).toBe(201);
    await app.close();
    appDb.close();
  });

  it('blocks brute force after repeated failures', async () => {
    const { app, appDb } = await setup();
    for (let i = 0; i < 10; i++) {
      const r = await login(app, 'nope');
      expect(r.statusCode).toBe(401);
    }
    const blocked = await login(app, 'nope');
    expect(blocked.statusCode).toBe(429);
    const good = await login(app);
    expect(good.statusCode).toBe(429);
    await app.close();
    appDb.close();
  });

  it('survives backend restart: sessions stored in SQLite, token hashed', async () => {
    const appDb = makeDb();
    const hash = await hashPassword('secret-password-1');
    const config = makeConfig({ authUsername: 'owner', authPasswordHash: hash });
    const app1 = await buildApp({ config, appDb });
    const res = await login(app1, 'secret-password-1');
    const token = res.cookies.find((c) => c.name === 'og_session')!.value;
    await app1.close();
    // token in DB is not plaintext
    const row = appDb.sqlite.prepare('SELECT token_hash FROM sessions').get() as { token_hash: string };
    expect(row.token_hash).not.toBe(token);
    expect(row.token_hash.length).toBe(64);
    // restart app on same database
    const app2 = await buildApp({ config, appDb });
    const me = await app2.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: `og_session=${token}` } });
    expect(me.json().authenticated).toBe(true);
    await app2.close();
    appDb.close();
  });

  it('changing password hash revokes all existing sessions on next start', async () => {
    const appDb = makeDb();
    const hash1 = await hashPassword('first-password-1');
    const config1 = makeConfig({ authUsername: 'owner', authPasswordHash: hash1 });
    const app1 = await buildApp({ config: config1, appDb });
    const res = await login(app1, 'first-password-1');
    const token = res.cookies.find((c) => c.name === 'og_session')!.value;
    await app1.close();
    const hash2 = await hashPassword('second-password-2');
    const config2 = makeConfig({ authUsername: 'owner', authPasswordHash: hash2 });
    const app2 = await buildApp({ config: config2, appDb });
    const me = await app2.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: `og_session=${token}` } });
    expect(me.json().authenticated).toBe(false);
    await app2.close();
    appDb.close();
  });

  it('supports multiple devices and session revocation', async () => {
    const { app, appDb } = await setup();
    const r1 = await login(app);
    const r2 = await login(app);
    const t1 = r1.cookies.find((c) => c.name === 'og_session')!.value;
    const t2 = r2.cookies.find((c) => c.name === 'og_session')!.value;
    expect(t1).not.toBe(t2);
    const list = await app.inject({
      method: 'GET',
      url: '/api/auth/sessions',
      headers: { cookie: `og_session=${t1}` },
    });
    expect(list.json().sessions.length).toBe(2);
    const sessions = appDb.sqlite.prepare('SELECT id, token_hash FROM sessions').all() as Array<{ id: string; token_hash: string }>;
    const session2 = sessions.find((s) => findSessionByToken(appDb.sqlite, t2)?.id === s.id)!;
    const del = await app.inject({
      method: 'DELETE',
      url: `/api/auth/sessions/${session2.id}`,
      headers: { cookie: `og_session=${t1}`, [CSRF_HEADER]: r1.json().csrfToken },
    });
    expect(del.statusCode).toBe(200);
    const me2 = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: `og_session=${t2}` } });
    expect(me2.json().authenticated).toBe(false);
    const me1 = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: `og_session=${t1}` } });
    expect(me1.json().authenticated).toBe(true);
    await app.close();
    appDb.close();
  });

  it('logout revokes session', async () => {
    const { app, appDb } = await setup();
    const res = await login(app);
    const token = res.cookies.find((c) => c.name === 'og_session')!.value;
    const out = await app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: { cookie: `og_session=${token}`, [CSRF_HEADER]: res.json().csrfToken },
    });
    expect(out.statusCode).toBe(200);
    const me = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: `og_session=${token}` } });
    expect(me.json().authenticated).toBe(false);
    await app.close();
    appDb.close();
  });

  it('createSession/findSession/revokeSession primitives work', () => {
    const appDb = makeDb();
    const s = createSession(appDb.sqlite, { device: 'x', now: new Date() });
    expect(findSessionByToken(appDb.sqlite, s.token)?.id).toBe(s.id);
    expect(revokeSession(appDb.sqlite, s.id)).toBe(true);
    expect(findSessionByToken(appDb.sqlite, s.token)).toBeNull();
    appDb.close();
  });
});
