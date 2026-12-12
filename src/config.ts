import { existsSync } from 'node:fs';
import { z } from 'zod';

/**
 * Configuration, read once from the environment (and `.env` when present).
 * Defaults are the values for the local Docker stack described in
 * docs/29 §4.4, so a container started by `docker compose up` needs no `.env`.
 */

const booleanFromEnv = z
  .enum(['true', 'false', '1', '0'])
  .transform((value) => value === 'true' || value === '1');

const listFromEnv = z
  .string()
  .transform((value) =>
    value
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item.length > 0),
  );

const envSchema = z.object({
  NODE_ENV: z.string().default('development'),
  PORT: z.coerce.number().int().positive().default(8010),
  HOST: z.string().default('0.0.0.0'),
  LOG_LEVEL: z.string().default('info'),
  TRUST_PROXY: booleanFromEnv.default(false),

  DATABASE_URL: z.string().default('postgres://platform:platform@platform-db:5432/platform'),

  PLATFORM_ISSUER: z.string().default('platform'),
  PLATFORM_KEY_PATH: z.string().default('keys/platform.pem'),

  CRM_ISSUER: z.string().default('crm'),
  CRM_JWKS_URL: z.string().url().default('http://webserver/api/platform/jwks.json'),
  CRM_DEFAULT_BASE_URL: z.string().url().default('http://webserver'),
  CRM_PUBLIC_BASE_URL: z.string().url().default('http://localhost:8006'),
  CRM_TIMEOUT_MS: z.coerce.number().int().positive().default(10_000),

  SMTP_HOST: z.string().default('mailpit'),
  SMTP_PORT: z.coerce.number().int().positive().default(1025),
  SMTP_SECURE: booleanFromEnv.default(false),
  SMTP_USER: z.string().optional(),
  SMTP_PASSWORD: z.string().optional(),
  MAIL_FROM: z.string().default('Starter Kit <no-reply@platform.local>'),

  PORTAL_WEB_URL: z.string().url().default('http://localhost:3002'),
  CORS_ORIGINS: listFromEnv.default(['http://localhost:3002']),

  RATE_LIMIT_ENABLED: booleanFromEnv.default(true),
  RATE_LIMIT_AUTH_PER_MINUTE: z.coerce.number().int().positive().default(10),
});

export type Env = z.infer<typeof envSchema>;

export interface Config {
  env: string;
  port: number;
  host: string;
  logLevel: string;
  trustProxy: boolean;
  databaseUrl: string;
  platformIssuer: string;
  platformKeyPath: string;
  crm: {
    issuer: string;
    jwksUrl: string;
    /** Internal address, for server-to-server calls (docs/29 §4.4). */
    defaultBaseUrl: string;
    /** Public address, told to clients until a profile names one. */
    publicBaseUrl: string;
    timeoutMs: number;
  };
  smtp: {
    host: string;
    port: number;
    secure: boolean;
    user: string | undefined;
    password: string | undefined;
  };
  mailFrom: string;
  portalWebUrl: string;
  corsOrigins: string[];
  rateLimitEnabled: boolean;
  /** Per client address, on register/login/resend/forgot/reset; verify and refresh get three times as many. */
  rateLimitAuthPerMinute: number;
}

export function loadConfig(source: NodeJS.ProcessEnv = process.env): Config {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const problems = parsed.error.issues
      .map((issue) => `  ${issue.path.join('.')}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid configuration:\n${problems}`);
  }
  const env = parsed.data;
  return {
    env: env.NODE_ENV,
    port: env.PORT,
    host: env.HOST,
    logLevel: env.LOG_LEVEL,
    trustProxy: env.TRUST_PROXY,
    databaseUrl: env.DATABASE_URL,
    platformIssuer: env.PLATFORM_ISSUER,
    platformKeyPath: env.PLATFORM_KEY_PATH,
    crm: {
      issuer: env.CRM_ISSUER,
      jwksUrl: env.CRM_JWKS_URL,
      defaultBaseUrl: stripTrailingSlash(env.CRM_DEFAULT_BASE_URL),
      publicBaseUrl: stripTrailingSlash(env.CRM_PUBLIC_BASE_URL),
      timeoutMs: env.CRM_TIMEOUT_MS,
    },
    smtp: {
      host: env.SMTP_HOST,
      port: env.SMTP_PORT,
      secure: env.SMTP_SECURE,
      user: env.SMTP_USER,
      password: env.SMTP_PASSWORD,
    },
    mailFrom: env.MAIL_FROM,
    portalWebUrl: stripTrailingSlash(env.PORTAL_WEB_URL),
    corsOrigins: env.CORS_ORIGINS,
    rateLimitEnabled: env.RATE_LIMIT_ENABLED,
    rateLimitAuthPerMinute: env.RATE_LIMIT_AUTH_PER_MINUTE,
  };
}

/** Loads `.env` into process.env without overriding variables already set. */
export function loadDotEnv(path = '.env'): void {
  if (existsSync(path)) {
    process.loadEnvFile(path);
  }
}

export function stripTrailingSlash(url: string): string {
  return url.replace(/\/+$/, '');
}
