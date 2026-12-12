import { createLocalJWKSet, jwtVerify, type JSONWebKeySet } from 'jose';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { links } from '../src/infrastructure/db/schema.js';
import {
  bearer,
  capture,
  createTestApp,
  CRM_ORIGIN,
  json,
  resetDatabase,
  seedBusiness,
  seedLink,
  sha256Hex,
  signUp,
  signUpUnverified,
  type CapturedRequest,
  type TestApp,
} from './helpers.js';

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  await t.close();
});
beforeEach(async () => {
  await resetDatabase(t.ctx);
  await seedBusiness(t.ctx, { tenant: 'tenant-a', name: 'Quinta A', kind: 'weddings', primaryColor: '#123456' });
});
afterEach(() => {
  t.agent.assertNoPendingInterceptors();
});

const CONTACT_REF = '9b2f6a3e-8d4c-4b7a-9f1e-2c3d4e5f6a7b';
const DEAL_REF = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';

function mockInquiry(status = 201, reply: unknown = { contact_ref: CONTACT_REF, deal_ref: DEAL_REF }) {
  const seen: CapturedRequest[] = [];
  t.agent
    .get(CRM_ORIGIN)
    .intercept({ path: '/api/platform/v1/inquiries?tenant=tenant-a', method: 'POST' })
    .reply(status, (opts) => {
      seen.push(capture(opts));
      return reply as object;
    });
  return seen;
}

const inquire = (token: string, payload: unknown, headers: Record<string, string> = {}) =>
  t.app.inject({
    method: 'POST',
    url: '/v1/directory/tenant-a/inquiries',
    headers: { ...bearer(token), ...headers },
    payload: payload as Record<string, unknown>,
  });

describe('POST /v1/directory/{tenant}/inquiries', () => {
  it('needs a verified e-mail (403 email_not_verified)', async () => {
    const session = await signUpUnverified(t);
    const response = await inquire(session.access_token, { message: 'Hello' });
    expect(response.statusCode).toBe(403);
    expect(json(response).code).toBe('email_not_verified');
  });

  it('calls the CRM acting for the person, with a signed server token covering the body', async () => {
    const session = await signUp(t, { name: 'Ana Silva', locale: 'pt' });
    const seen = mockInquiry();

    const response = await inquire(
      session.access_token,
      { message: 'We would like to visit in May.', phone: '+351 912 345 678' },
      { 'idempotency-key': 'client-key-1' },
    );
    expect(response.statusCode).toBe(201);
    expect(json(response)).toEqual({
      link: {
        tenant: 'tenant-a',
        level: 'interested',
        business: {
          tenant: 'tenant-a',
          name: 'Quinta A',
          kind: 'weddings',
          description: null,
          city: null,
          logo_url: null,
          primary_color: '#123456',
        },
        portal: { api_base_url: 'http://localhost:8006/api/portal/v1', tenant: 'tenant-a' },
      },
    });

    expect(seen).toHaveLength(1);
    const call = seen[0]!;
    expect(call.method).toBe('POST');
    expect(call.headers['content-type']).toBe('application/json');
    expect(call.headers['accept']).toBe('application/json');
    expect(call.headers['idempotency-key']).toBe(`${session.account.id}.client-key-1`);
    expect(JSON.parse(call.body)).toEqual({
      name: 'Ana Silva',
      email: session.email,
      message: 'We would like to visit in May.',
      locale: 'pt',
      phone: '+351 912 345 678',
    });

    // Verify the token as the CRM would: against the platform's published JWKS.
    const jwks = json<JSONWebKeySet>(await t.app.inject({ method: 'GET', url: '/.well-known/jwks.json' }));
    const token = call.headers['authorization']!.replace(/^Bearer /, '');
    const { payload, protectedHeader } = await jwtVerify(token, createLocalJWKSet(jwks), {
      issuer: 'platform',
      audience: 'crm',
      algorithms: ['RS256'],
    });
    expect(protectedHeader.kid).toBe(jwks.keys[0]?.kid);
    expect(Object.keys(payload).sort()).toEqual(['aud', 'body_sha256', 'exp', 'iat', 'iss', 'jti', 'sub', 'tenant', 'typ']);
    expect(payload).toMatchObject({ typ: 'server', tenant: 'tenant-a', sub: session.account.id });
    expect(payload.body_sha256).toBe(sha256Hex(call.body));
    expect(payload.jti).toMatch(/^[0-9a-f-]{36}$/);
    expect(payload.exp! - payload.iat!).toBe(300);
  });

  it('makes up an Idempotency-Key when the client sends none, and a new token per call', async () => {
    const session = await signUp(t);
    const seen = mockInquiry();
    const again = mockInquiry();
    await inquire(session.access_token, { message: 'One' });
    await inquire(session.access_token, { message: 'Two' });
    const [first, second] = [seen[0]!, again[0]!];
    expect(first.headers['idempotency-key']).toMatch(new RegExp(`^${session.account.id}\\.[0-9a-f-]{36}$`));
    expect(first.headers['idempotency-key']).not.toBe(second.headers['idempotency-key']);
    expect(first.headers['authorization']).not.toBe(second.headers['authorization']);
  });

  it('accepts Laravel’s { data } envelope', async () => {
    const session = await signUp(t);
    mockInquiry(201, { success: true, data: { contact_ref: CONTACT_REF, deal_ref: DEAL_REF } });
    const response = await inquire(session.access_token, { message: 'Hello' });
    expect(response.statusCode).toBe(201);
  });

  it('upserts the link at interested and never lowers a client', async () => {
    const session = await signUp(t);
    await seedLink(t.ctx, { accountId: session.account.id, tenant: 'tenant-a', level: 'client', contactRef: CONTACT_REF });
    mockInquiry();
    const response = await inquire(session.access_token, { message: 'Another question' });
    expect(json<{ link: { level: string; portal: unknown } }>(response).link).toMatchObject({
      level: 'client',
      portal: { api_base_url: 'http://localhost:8006/api/portal/v1', tenant: 'tenant-a' },
    });

    await t.ctx.db.update(links).set({ level: 'ended' });
    mockInquiry();
    const revived = await inquire(session.access_token, { message: 'Back again' });
    expect(json<{ link: { level: string } }>(revived).link.level).toBe('interested');
    expect(await t.ctx.db.select().from(links)).toHaveLength(1);
  });

  it('validates the message, the phone and the Idempotency-Key', async () => {
    const session = await signUp(t);
    for (const payload of [{ message: '' }, { message: 'x'.repeat(2001) }, { message: 'ok', phone: 'x'.repeat(41) }]) {
      const response = await inquire(session.access_token, payload);
      expect(response.statusCode).toBe(422);
      expect(json(response).code).toBe('validation_failed');
    }
    const badKey = await inquire(session.access_token, { message: 'ok' }, { 'idempotency-key': 'has spaces' });
    expect(badKey.statusCode).toBe(422);
  });

  it('answers 404 for a business that is not listed', async () => {
    const session = await signUp(t);
    await seedBusiness(t.ctx, { tenant: 'unlisted', listed: false });
    const response = await t.app.inject({
      method: 'POST',
      url: '/v1/directory/unlisted/inquiries',
      headers: bearer(session.access_token),
      payload: { message: 'Hello' },
    });
    expect(response.statusCode).toBe(404);
    expect(json(response).code).toBe('business_not_found');
  });

  it('maps CRM failures to platform errors, never passing a CRM 401 through', async () => {
    const session = await signUp(t);
    const pool = t.agent.get(CRM_ORIGIN);
    const path = '/api/platform/v1/inquiries?tenant=tenant-a';

    pool.intercept({ path, method: 'POST' }).replyWithError(new Error('connect ECONNREFUSED'));
    let response = await inquire(session.access_token, { message: 'Hello' });
    expect(response.statusCode).toBe(502);
    expect(json(response).code).toBe('crm_unavailable');

    pool.intercept({ path, method: 'POST' }).reply(500, { message: 'Server Error' });
    response = await inquire(session.access_token, { message: 'Hello' });
    expect(json(response).code).toBe('crm_unavailable');

    pool.intercept({ path, method: 'POST' }).reply(401, { message: 'Replayed.', code: 'replayed' });
    response = await inquire(session.access_token, { message: 'Hello' });
    expect(response.statusCode).toBe(502);
    expect(json(response).code).toBe('crm_rejected');

    pool.intercept({ path, method: 'POST' }).reply(422, { message: 'Invalid.', errors: { message: ['Too long.'] } });
    response = await inquire(session.access_token, { message: 'Hello' });
    expect(response.statusCode).toBe(422);
    expect(json(response)).toMatchObject({ code: 'crm_validation_failed', errors: { message: ['Too long.'] } });

    pool.intercept({ path, method: 'POST' }).reply(201, { unexpected: true });
    response = await inquire(session.access_token, { message: 'Hello' });
    expect(response.statusCode).toBe(502);
    expect(json(response).code).toBe('crm_bad_response');

    expect(await t.ctx.db.select().from(links)).toHaveLength(0);
  });
});
