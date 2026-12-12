import { createHash, createPublicKey } from 'node:crypto';
import { importJWK } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { crmUrl } from '../src/infrastructure/crm/crm-client.js';
import { createTestApp, json, platformKey, resetDatabase, type TestApp } from './helpers.js';

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  await t.close();
});

describe('system endpoints', () => {
  it('GET /health answers { ok: true }', async () => {
    const response = await t.app.inject({ method: 'GET', url: '/health' });
    expect(response.statusCode).toBe(200);
    expect(json(response)).toEqual({ ok: true });
    expect(response.headers['x-request-id']).toBeTruthy();
  });

  it('GET /.well-known/jwks.json publishes the key, kid = first 16 hex of SHA-256(DER)', async () => {
    const response = await t.app.inject({ method: 'GET', url: '/.well-known/jwks.json' });
    const { keys } = json<{ keys: Array<Record<string, string>> }>(response);
    expect(keys).toHaveLength(1);
    const jwk = keys[0]!;
    expect(jwk).toMatchObject({ kty: 'RSA', alg: 'RS256', use: 'sig', e: 'AQAB' });
    expect(jwk).not.toHaveProperty('d');

    const publicKey = createPublicKey({ key: jwk as never, format: 'jwk' });
    const der = publicKey.export({ type: 'spki', format: 'der' });
    expect(jwk.kid).toBe(createHash('sha256').update(der).digest('hex').slice(0, 16));
    expect(jwk.kid).toBe(platformKey.kid);
    await expect(importJWK(jwk, 'RS256')).resolves.toBeTruthy();
  });

  it('answers unknown routes with { message, code }', async () => {
    const response = await t.app.inject({ method: 'GET', url: '/v1/nothing-here' });
    expect(response.statusCode).toBe(404);
    expect(json(response)).toEqual({ message: 'Not found.', code: 'not_found' });
  });

  it('answers malformed JSON with 400 bad_request', async () => {
    const response = await t.app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      headers: { 'content-type': 'application/json' },
      payload: '{"email":',
    });
    expect(response.statusCode).toBe(400);
    expect(json(response).code).toBe('bad_request');
  });

  it('allows the configured CORS origins only', async () => {
    const preflight = (origin: string) =>
      t.app.inject({
        method: 'OPTIONS',
        url: '/v1/auth/login',
        headers: {
          origin,
          'access-control-request-method': 'POST',
          'access-control-request-headers': 'content-type,authorization,idempotency-key',
        },
      });
    const allowed = await preflight('http://localhost:3005');
    expect(allowed.statusCode).toBe(204);
    expect(allowed.headers['access-control-allow-origin']).toBe('http://localhost:3005');
    expect(String(allowed.headers['access-control-allow-headers']).toLowerCase()).toContain('idempotency-key');

    const denied = await preflight('http://evil.test');
    expect(denied.headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('rate limiting', () => {
  it('limits the auth endpoints per client, answering 429 too_many_requests', async () => {
    const limited = await createTestApp({ RATE_LIMIT_ENABLED: 'true' });
    try {
      await resetDatabase(limited.ctx);
      const login = () =>
        limited.app.inject({
          method: 'POST',
          url: '/v1/auth/login',
          payload: { email: 'nobody@example.test', password: 'whatever it is' },
        });
      for (let i = 0; i < 10; i += 1) expect((await login()).statusCode).toBe(401);
      const response = await login();
      expect(response.statusCode).toBe(429);
      expect(json(response)).toMatchObject({ code: 'too_many_requests', message: expect.any(String) });
      expect(response.headers['retry-after']).toBeTruthy();

      // Not every route: the directory is unlimited.
      expect((await limited.app.inject({ method: 'GET', url: '/v1/directory' })).statusCode).toBe(200);
    } finally {
      await limited.close();
    }
  });
});

describe('CRM URLs', () => {
  it('appends ?tenant= unless the base already names the tenant', () => {
    expect(crmUrl('http://webserver', 'tenant-a', '/api/platform/v1/inquiries')).toBe(
      'http://webserver/api/platform/v1/inquiries?tenant=tenant-a',
    );
    expect(crmUrl('https://tenant-a.crm.example', 'tenant-a', '/api/x')).toBe('https://tenant-a.crm.example/api/x');
    expect(crmUrl('https://{tenant}.crm.example/', 'tenant-b', '/api/x')).toBe('https://tenant-b.crm.example/api/x');
  });
});
