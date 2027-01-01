export interface AppConfig {
  nodeEnv: string;
  port: number;
  host: string;
  appUrl: string;
  tz: string;
  databasePath: string;
  authUsername: string;
  authPasswordHash: string;
  sessionSecret: string;
  deepseekApiKey: string;
  deepseekBaseUrl: string;
  deepseekModel: string;
  deepseekDisableThinking: boolean;
  vapidPublicKey: string;
  vapidPrivateKey: string;
  vapidSubject: string;
  logLevel: string;
  logDirectory: string;
  logMaxTotalBytes: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  return {
    nodeEnv: env.NODE_ENV ?? 'development',
    port: Number(env.PORT ?? 3100),
    host: env.HOST ?? '127.0.0.1',
    appUrl: (env.APP_URL ?? '').replace(/\/$/, ''),
    tz: env.TZ ?? 'Europe/Moscow',
    databasePath: env.DATABASE_PATH ?? './data/opengoal.sqlite',
    authUsername: env.AUTH_USERNAME ?? '',
    authPasswordHash: env.AUTH_PASSWORD_HASH ?? '',
    sessionSecret: env.SESSION_SECRET ?? '',
    deepseekApiKey: env.DEEPSEEK_API_KEY ?? '',
    deepseekBaseUrl: (env.DEEPSEEK_BASE_URL ?? 'https://api.deepseek.com').replace(/\/$/, ''),
    deepseekModel: env.DEEPSEEK_MODEL ?? 'deepseek-flash',
    deepseekDisableThinking: (env.DEEPSEEK_DISABLE_THINKING ?? 'true') !== 'false',
    vapidPublicKey: env.VAPID_PUBLIC_KEY ?? '',
    vapidPrivateKey: env.VAPID_PRIVATE_KEY ?? '',
    vapidSubject: env.VAPID_SUBJECT ?? 'mailto:owner@localhost',
    logLevel: env.LOG_LEVEL ?? (env.NODE_ENV === 'production' ? 'warn' : 'info'),
    logDirectory: env.LOG_DIRECTORY ?? './data/logs',
    logMaxTotalBytes: Number(env.LOG_MAX_TOTAL_BYTES ?? 5242880),
  };
}

export function isProduction(config: AppConfig): boolean {
  return config.nodeEnv === 'production';
}
