import fs from 'node:fs';
import path from 'node:path';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVELS: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

/**
 * Bounded rotating file logger.
 * Active file plus up to 4 previous files. Each file is capped at maxTotalBytes / 5
 * (default 1 MiB), so the on-disk footprint never exceeds maxTotalBytes (5 MiB).
 * Rotation happens at write time, not on a schedule. Only warn/error are written
 * in production; requests, SQL, tokens and request bodies are never logged.
 */
export class BoundedLogger {
  private readonly dir: string;
  private readonly maxTotal: number;
  private readonly maxFile: number;
  private readonly maxFiles = 5;
  private readonly minLevel: number;
  private entryMax = 4096;

  constructor(options: { dir: string; maxTotalBytes?: number; level?: LogLevel | string; nodeEnv?: string }) {
    this.dir = options.dir;
    this.maxTotal = Math.max(5, options.maxTotalBytes ?? 5242880);
    this.maxFile = Math.floor(this.maxTotal / this.maxFiles);
    const level = (options.level ?? 'warn') as LogLevel;
    let numeric = LEVELS[level] ?? LEVELS.warn;
    if (options.nodeEnv === 'production' && numeric < LEVELS.warn) numeric = LEVELS.warn;
    this.minLevel = numeric;
    try {
      fs.mkdirSync(this.dir, { recursive: true });
    } catch {
      // logging must never crash the app
    }
  }

  private file(n: number): string {
    return path.join(this.dir, n === 0 ? 'opengoal.log' : `opengoal.log.${n}`);
  }

  private rotateIfNeeded(nextBytes: number): void {
    const active = this.file(0);
    let size = 0;
    try {
      size = fs.statSync(active).size;
    } catch {
      size = 0;
    }
    if (size + nextBytes <= this.maxFile) return;
    try {
      const oldest = this.file(this.maxFiles - 1);
      if (fs.existsSync(oldest)) fs.unlinkSync(oldest);
      for (let i = this.maxFiles - 2; i >= 1; i--) {
        const from = this.file(i);
        if (fs.existsSync(from)) fs.renameSync(from, this.file(i + 1));
      }
      if (fs.existsSync(active)) fs.renameSync(active, this.file(1));
    } catch {
      // ignore rotation races
    }
  }

  private enforceTotalLimit(): void {
    let total = 0;
    const sizes: Array<{ file: string; size: number; index: number }> = [];
    for (let i = 0; i < this.maxFiles; i++) {
      const f = this.file(i);
      try {
        const st = fs.statSync(f);
        total += st.size;
        sizes.push({ file: f, size: st.size, index: i });
      } catch {
        /* not created yet */
      }
    }
    if (total <= this.maxTotal) return;
    // Drop oldest files (highest index) first.
    sizes.sort((a, b) => b.index - a.index);
    let excess = total - this.maxTotal;
    for (const item of sizes) {
      if (excess <= 0) break;
      if (item.index === 0) {
        // truncate active file from the front is complex; only drop if still too big
        continue;
      }
      try {
        fs.unlinkSync(item.file);
        excess -= item.size;
      } catch {
        /* ignore */
      }
    }
  }

  private write(level: LogLevel, message: string, meta?: Record<string, unknown>): void {
    if (LEVELS[level] < this.minLevel) return;
    let line: string;
    try {
      const payload = {
        ts: new Date().toISOString(),
        level,
        msg: String(message).slice(0, this.entryMax),
        ...(meta && level !== 'info' && level !== 'debug' ? { meta } : {}),
      };
      line = JSON.stringify(payload);
    } catch {
      line = JSON.stringify({ ts: new Date().toISOString(), level, msg: 'unserializable log entry' });
    }
    if (line.length > this.entryMax) line = line.slice(0, this.entryMax);
    line += '\n';
    const bytes = Buffer.byteLength(line);
    try {
      this.rotateIfNeeded(bytes);
      fs.appendFileSync(this.file(0), line);
      this.enforceTotalLimit();
    } catch {
      // Never throw from logging.
    }
  }

  debug(message: string, meta?: Record<string, unknown>): void {
    this.write('debug', message, meta);
  }
  info(message: string, meta?: Record<string, unknown>): void {
    this.write('info', message, meta);
  }
  warn(message: string, meta?: Record<string, unknown>): void {
    this.write('warn', message, meta);
  }
  error(message: string, meta?: Record<string, unknown>): void {
    this.write('error', message, meta);
  }

  totalBytes(): number {
    let total = 0;
    for (let i = 0; i < this.maxFiles; i++) {
      try {
        total += fs.statSync(this.file(i)).size;
      } catch {
        /* ignore */
      }
    }
    return total;
  }
}

let instance: BoundedLogger | null = null;
export function initLogger(options: { dir: string; maxTotalBytes: number; level: string; nodeEnv: string }): BoundedLogger {
  instance = new BoundedLogger(options);
  return instance;
}
export function getLogger(): BoundedLogger {
  if (!instance) {
    instance = new BoundedLogger({ dir: './data/logs', level: process.env.LOG_LEVEL ?? 'warn', nodeEnv: process.env.NODE_ENV });
  }
  return instance;
}
