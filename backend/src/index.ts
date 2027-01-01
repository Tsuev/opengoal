import { loadConfig } from './config.js';
import { createDatabase } from './db.js';
import { initLogger, getLogger } from './logger.js';
import { buildApp } from './app.js';
import { runSchedulerTick, maintenance } from './scheduler.js';
import { configurePush } from './push.js';
import { ensureAllCurrentPeriods } from './domain/recurring.js';

async function main() {
  const config = loadConfig();
  const logger = initLogger({
    dir: config.logDirectory,
    maxTotalBytes: config.logMaxTotalBytes,
    level: config.logLevel,
    nodeEnv: config.nodeEnv,
  });
  configurePush(config);
  const appDb = createDatabase(config.databasePath);
  ensureAllCurrentPeriods(appDb.sqlite, config.tz, new Date());
  const app = await buildApp({ config, appDb });

  const shutdown = async (signal: string) => {
    logger.warn('Shutting down', { signal });
    try {
      await app.close();
      appDb.close();
    } finally {
      process.exit(0);
    }
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('uncaughtException', (err) => {
    logger.error('Uncaught exception', { error: err.message.slice(0, 300) });
  });
  process.on('unhandledRejection', (reason) => {
    logger.error('Unhandled rejection', { error: reason instanceof Error ? reason.message.slice(0, 300) : 'unknown' });
  });

  // In-process scheduler: one short SQLite check per minute, no separate worker.
  const tick = () => {
    runSchedulerTick({ config, sqlite: appDb.sqlite }).catch((e) => {
      getLogger().warn('Scheduler tick error', { error: e instanceof Error ? e.message.slice(0, 200) : 'unknown' });
    });
  };
  const interval = setInterval(tick, 60_000);
  interval.unref?.();
  tick();
  // Hourly maintenance fallback even if no tick runs at minute 0
  maintenance(appDb.sqlite, new Date());

  await app.listen({ port: config.port, host: config.host });
  // Startup notice goes to stderr only in development (journald logs disabled in production systemd unit).
  if (config.nodeEnv !== 'production') {
    process.stderr.write(`OpenGoal backend listening on http://${config.host}:${config.port}\n`);
  }
}

main().catch((err) => {
  process.stderr.write(`OpenGoal failed to start: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
