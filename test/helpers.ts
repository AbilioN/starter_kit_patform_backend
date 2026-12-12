import { createHash, randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { exportJWK, SignJWT, type JWTPayload } from 'jose';
import { MockAgent } from 'undici';
import { buildApp } from '../src/app.js';
import type { AppContext } from '../src/application/context.js';
import { PasswordHasher } from '../src/application/passwords.js';
import { loadConfig, type Config } from '../src/config.js';
import { createContext } from '../src/container.js';
import { businesses, links } from '../src/infrastructure/db/schema.js';
import { generateSigningKeyPem, signingKeyFromPem, type SigningKey } from '../src/infrastructure/keys/key-store.js';
import { MemoryMailer } from '../src/infrastructure/mail/mailer.js';
import { TEST_DATABASE_URL } from './test-database.js';

export const CRM_ORIGIN = 'http://crm.test';
export const CRM_JWKS_PATH = '/api/platform/jwks.json';

/** Generated once per test file: RSA key generation is the slow part. */
export const platformKey: SigningKey = signingKeyFromPem(generateSigningKeyPem());
export const crmKey: SigningKey = signingKeyFromPem(generateSigningKeyPem());

export function testConfig(overrides: Record<string, string> = {}): Config {
  return loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: TEST_DATABASE_URL,
    CRM_JWKS_URL: `${CRM_ORIGIN}${CRM_JWKS_PATH}`,
    CRM_DEFAULT_BASE_URL: CRM_ORIGIN,
    CRM_PUBLIC_BASE_URL: 'http://localhost:8006',
    PORTAL_WEB_URL: 'http://portal.test',
    CORS_ORIGINS: 'http://localhost:3002',
    RATE_LIMIT_ENABLED: 'false',
    ...overrides,
  });
}

export interface TestApp {
  app: FastifyInstance;
  ctx: AppContext;
  mailer: MemoryMailer;
  agent: MockAgent;
  close(): Promise<void>;
}

/**
 * The real app against the test database, with an in-memory mailer and an
 * undici MockAgent in place of the network (the CRM and its JWKS).
 */
export async function createTestApp(configOverrides: Record<string, string> = {}): Promise<TestApp> {
  const mailer = new MemoryMailer();
  const agent = new MockAgent();
  agent.disableNetConnect();
  const { ctx, close } = createContext(testConfig(configOverrides), {
    key: platformKey,
    mailer,
    dispatcher: agent,
    passwords: new PasswordHasher({ memoryCost: 1024, timeCost: 1, parallelism: 1 }),
    logLevel: 'silent',
  });
  const app = await buildApp(ctx);
  await app.ready();
  return {
    app,
    ctx,
    mailer,
    agent,
    close: async () => {
      await app.close();
      await agent.close();
      await close();
    },
  };
}

export async function resetDatabase(ctx: AppContext): Promise<void> {
  await ctx.db.execute(
    sql`TRUNCATE accounts, email_codes, refresh_tokens, businesses, links, invitations, webhook_events CASCADE`,
  );
}

export function json<T = Record<string, unknown>>(response: LightMyRequestResponse): T {
  return response.json() as T;
}

export function codeFrom(mail: { text: string } | undefined): string {
  const match = mail?.text.match(/^(\d{6})$/m);
  if (!match?.[1]) throw new Error('No six-digit code in the e-mail.');
  return match[1];
}

export interface SessionBody {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  account: { id: string; name: string; email: string; email_verified: boolean; locale: string };
}

let counter = 0;
export function uniqueEmail(prefix = 'person'): string {
  counter += 1;
  return `${prefix}.${counter}.${Date.now()}@example.test`;
}

export async function register(
  t: TestApp,
  input: { name?: string; email?: string; password?: string; locale?: string } = {},
): Promise<{ email: string; password: string; response: LightMyRequestResponse }> {
  const email = input.email ?? uniqueEmail();
  const password = input.password ?? 'correct horse battery';
  const response = await t.app.inject({
    method: 'POST',
    url: '/v1/auth/register',
    payload: { name: input.name ?? 'Ana Silva', email, password, ...(input.locale ? { locale: input.locale } : {}) },
  });
  return { email, password, response };
}

/** Registers and verifies; returns the session. */
export async function signUp(
  t: TestApp,
  input: { name?: string; email?: string; password?: string; locale?: string } = {},
): Promise<SessionBody & { email: string; password: string }> {
  const { email, password, response } = await register(t, input);
  if (response.statusCode !== 201) throw new Error(`register failed: ${response.body}`);
  const verify = await t.app.inject({
    method: 'POST',
    url: '/v1/auth/verify',
    payload: { email, code: codeFrom(t.mailer.last(email)) },
  });
  if (verify.statusCode !== 200) throw new Error(`verify failed: ${verify.body}`);
  return { ...json<SessionBody>(verify), email, password };
}

/** Registers without verifying, then logs in. */
export async function signUpUnverified(t: TestApp): Promise<SessionBody & { email: string }> {
  const { email, password } = await register(t);
  const login = await t.app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email, password } });
  return { ...json<SessionBody>(login), email };
}

export const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

export async function seedBusiness(
  ctx: AppContext,
  values: Partial<typeof businesses.$inferInsert> & { tenant: string },
): Promise<void> {
  await ctx.db.insert(businesses).values({ name: values.tenant, listed: true, ...values });
}

export async function seedLink(
  ctx: AppContext,
  values: { accountId: string; tenant: string; level: 'interested' | 'client' | 'ended'; contactRef?: string },
): Promise<void> {
  await ctx.db.insert(links).values({ contactRef: randomUUID(), ...values });
}

export function sha256Hex(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

/** Serves the CRM's JWKS from the mock network (persisting across calls). */
export async function serveCrmJwks(agent: MockAgent, keys: SigningKey[] = [crmKey]): Promise<void> {
  const jwks = {
    keys: await Promise.all(
      keys.map(async (key) => ({ ...(await exportJWK(key.publicKey)), kid: key.kid, alg: 'RS256', use: 'sig' })),
    ),
  };
  agent.get(CRM_ORIGIN).intercept({ path: CRM_JWKS_PATH, method: 'GET' }).reply(200, jwks).persist();
}

/** A CRM server token for a webhook body, as docs/29 §3.1 describes it. */
export async function signCrmServerToken(
  body: string,
  options: {
    key?: SigningKey;
    claims?: JWTPayload;
    issuer?: string;
    audience?: string;
    /** A span ("5m") or an absolute epoch-seconds timestamp. */
    expiresIn?: string | number;
    iat?: number;
  } = {},
): Promise<string> {
  const key = options.key ?? crmKey;
  const parsed = JSON.parse(body) as { tenant?: string };
  const jwt = new SignJWT({ typ: 'server', tenant: parsed.tenant, jti: randomUUID(), body_sha256: sha256Hex(body), ...options.claims })
    .setProtectedHeader({ alg: 'RS256', kid: key.kid })
    .setIssuer(options.issuer ?? 'crm')
    .setAudience(options.audience ?? 'platform')
    .setIssuedAt(options.iat)
    .setExpirationTime(options.expiresIn ?? '5m');
  return jwt.sign(key.privateKey);
}

export interface CrmEvent {
  id: string;
  type: string;
  tenant: string;
  occurred_at: string;
  data: Record<string, unknown>;
}

export function crmEvent(type: string, data: Record<string, unknown>, overrides: Partial<CrmEvent> = {}): CrmEvent {
  return { id: randomUUID(), type, tenant: 'tenant-a', occurred_at: new Date().toISOString(), data, ...overrides };
}

/** Sends a webhook the way the CRM does: exact body bytes, signed. */
export async function deliver(
  t: TestApp,
  event: CrmEvent | string,
  tokenOptions: Parameters<typeof signCrmServerToken>[1] = {},
): Promise<LightMyRequestResponse> {
  const body = typeof event === 'string' ? event : JSON.stringify(event);
  const token = await signCrmServerToken(body, tokenOptions);
  return t.app.inject({
    method: 'POST',
    url: '/v1/crm/webhooks',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    payload: body,
  });
}

export interface CapturedRequest {
  path: string;
  method: string;
  headers: Record<string, string>;
  body: string;
}

/** Normalises what undici's MockAgent hands a reply callback. */
export function capture(opts: { path: string; method: string; headers?: unknown; body?: unknown }): CapturedRequest {
  const headers: Record<string, string> = {};
  const raw = opts.headers;
  if (raw instanceof Headers) {
    raw.forEach((value, name) => {
      headers[name.toLowerCase()] = value;
    });
  } else if (Array.isArray(raw)) {
    for (let i = 0; i < raw.length; i += 2) headers[String(raw[i]).toLowerCase()] = String(raw[i + 1]);
  } else if (raw && typeof raw === 'object') {
    for (const [name, value] of Object.entries(raw)) headers[name.toLowerCase()] = String(value);
  }
  const body =
    typeof opts.body === 'string'
      ? opts.body
      : opts.body instanceof Uint8Array
        ? Buffer.from(opts.body).toString('utf8')
        : '';
  return { path: opts.path, method: opts.method, headers, body };
}
