import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { BoundedLogger } from '../src/logger.js';
import { createDatabase } from '../src/db.js';
import { seedInitialData } from '../src/domain/seed.js';
import { TZ } from './helpers.js';
import { listGoals } from '../src/domain/goals.js';
import { goalProgress } from '../src/domain/goals.js';

const dirs: string[] = [];
function tmpDir(): string {
  const d = path.join(os.tmpdir(), `opengoal-log-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  fs.mkdirSync(d, { recursive: true });
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) {
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
});

describe('bounded logger', () => {
  it('never exceeds 5 MiB total and rotates by size at write time', () => {
    const dir = tmpDir();
    const logger = new BoundedLogger({ dir, maxTotalBytes: 5 * 1024 * 1024, level: 'warn', nodeEnv: 'production' });
    const payload = 'x'.repeat(2000);
    for (let i = 0; i < 5000; i++) logger.warn(`msg ${i} ${payload}`);
    const total = logger.totalBytes();
    expect(total).toBeLessThanOrEqual(5 * 1024 * 1024);
    expect(total).toBeGreaterThan(3 * 1024 * 1024);
    const files = fs.readdirSync(dir);
    expect(files.length).toBeLessThanOrEqual(5);
    for (const f of files) {
      const size = fs.statSync(path.join(dir, f)).size;
      expect(size).toBeLessThanOrEqual(Math.floor((5 * 1024 * 1024) / 5));
    }
    // active file is newest
    const active = fs.readFileSync(path.join(dir, 'opengoal.log'), 'utf8');
    expect(active).toContain('msg 4999');
  });

  it('caps a single entry size', () => {
    const dir = tmpDir();
    const logger = new BoundedLogger({ dir, maxTotalBytes: 5 * 1024 * 1024, level: 'warn', nodeEnv: 'production' });
    logger.error('e'.repeat(100000));
    const files = fs.readdirSync(dir);
    expect(files.length).toBe(1);
    const size = fs.statSync(path.join(dir, files[0])).size;
    expect(size).toBeLessThan(5000);
  });

  it('suppresses info/debug in production', () => {
    const dir = tmpDir();
    const logger = new BoundedLogger({ dir, maxTotalBytes: 5 * 1024 * 1024, level: 'debug', nodeEnv: 'production' });
    logger.info('should not be written');
    logger.debug('should not be written');
    expect(logger.totalBytes()).toBe(0);
    logger.warn('written');
    expect(logger.totalBytes()).toBeGreaterThan(0);
  });
});

describe('initial 2027 goals seed', () => {
  it('creates editable goals and templates once after confirmation', () => {
    const appDb = createDatabase(':memory:');
    const first = seedInitialData(appDb.sqlite, TZ, new Date('2027-01-04T09:00:00Z'));
    expect(first.imported).toBe(true);
    expect(first.goalsCreated).toBeGreaterThan(30);
    expect(first.templatesCreated).toBe(6);
    const second = seedInitialData(appDb.sqlite, TZ, new Date('2027-01-04T09:00:00Z'));
    expect(second.alreadyImported).toBe(true);
    expect(second.goalsCreated).toBe(0);
    const goals = listGoals(appDb.sqlite, true);
    expect(goals.some((g) => g.title === 'Достичь 50 000 ₽ MRR')).toBe(true);
    expect(goals.some((g) => g.category === 'Здоровье')).toBe(true);
    // sessions only for current week, not hundreds of tasks
    const sessions = appDb.sqlite.prepare('SELECT COUNT(*) as c FROM recurring_sessions').get() as { c: number };
    expect(sessions.c).toBeLessThan(50);
    const tasks = appDb.sqlite.prepare('SELECT COUNT(*) as c FROM tasks').get() as { c: number };
    expect(tasks.c).toBe(0);
    // forecast with no metrics must not invent dates
    const mrr = goals.find((g) => g.title === 'Достичь 50 000 ₽ MRR')!;
    const prog = goalProgress(appDb.sqlite, mrr);
    expect(prog.forecast.status).toBe('insufficient_data');
    expect(prog.forecast.forecastDate).toBeNull();
    appDb.close();
  });
});
