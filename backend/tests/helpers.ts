import { createDatabase, type AppDb } from '../src/db.js';
import { loadConfig, type AppConfig } from '../src/config.js';
import { BoundedLogger, initLogger } from '../src/logger.js';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

export const TZ = 'Europe/Moscow';

export function makeDb(): AppDb {
  return createDatabase(':memory:');
}

export function makeConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    ...loadConfig({
      NODE_ENV: 'test',
      TZ,
      DATABASE_PATH: ':memory:',
      LOG_DIRECTORY: path.join(os.tmpdir(), `opengoal-test-logs-${Date.now()}`),
    }),
    ...overrides,
  };
}

export function testLogger(tag: string): BoundedLogger {
  const dir = path.join(os.tmpdir(), `opengoal-logs-${tag}-${Date.now()}`);
  return new BoundedLogger({ dir, maxTotalBytes: 5 * 1024 * 1024, level: 'warn', nodeEnv: 'production' });
}

export function cleanDir(dir: string) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
}

initLogger({ dir: path.join(os.tmpdir(), 'opengoal-vitest-logs'), maxTotalBytes: 5 * 1024 * 1024, level: 'error', nodeEnv: 'production' });
