import { createLocalJWKSet, decodeProtectedHeader, jwtVerify, type JSONWebKeySet } from 'jose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { bearer, createTestApp, json, resetDatabase, seedBusiness, seedLink, signUp, type TestApp } from './helpers.js';

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  await t.close();
});
beforeEach(async () => {
  await resetDatabase(t.ctx);
  await seedBusiness(t.ctx, { tenant: 'tenant-a', name: 'Quinta A', kind: 'weddings', primaryColor: '#111111' });
  await seedBusiness(t.ctx, {
    tenant: 'tenant-b',
    name: 'Arena B',
    kind: 'concerts',
    listed: false,
    crmBaseUrl: 'https://crm.example.com',
  });
});

const portalToken = (tenant: string, accessToken: string) =>
  t.app.inject({ method: 'POST', url: `/v1/businesses/${tenant}/portal-token`, headers: bearer(accessToken) });

describe('GET /v1/businesses', () => {
  it("lists the person's links, with a portal only at client", async () => {
    const session = await signUp(t);
    await seedLink(t.ctx, { accountId: session.account.id, tenant: 'tenant-a', level: 'interested' });
    await seedLink(t.ctx, { accountId: session.account.id, tenant: 'tenant-b', level: 'client' });
    await seedLink(t.ctx, { accountId: session.account.id, tenant: 'tenant-c', level: 'ended' });
    const other = await signUp(t);
    await seedLink(t.ctx, { accountId: other.account.id, tenant: 'tenant-a', level: 'client' });

    const response = await t.app.inject({ method: 'GET', url: '/v1/businesses', headers: bearer(session.access_token) });
    expect(response.statusCode).toBe(200);
    const byTenant = Object.fromEntries(json<Array<{ tenant: string }>>(response).map((l) => [l.tenant, l]));
    expect(Object.keys(byTenant).sort()).toEqual(['tenant-a', 'tenant-b', 'tenant-c']);
    expect(byTenant['tenant-a']).toEqual({
      tenant: 'tenant-a',
      level: 'interested',
      business: {
        tenant: 'tenant-a',
        name: 'Quinta A',
        kind: 'weddings',
        description: null,
        city: null,
        logo_url: null,
        primary_color: '#111111',
      },
      // A prospect opens the portal too (docs/32 §5.1); the CRM decides what they see.
      portal: { api_base_url: 'http://localhost:8006/api/portal/v1', tenant: 'tenant-a' },
    });
    // An unlisted business still shows to its client; its profile names the CRM's public address.
    expect(byTenant['tenant-b']).toMatchObject({
      level: 'client',
      business: { name: 'Arena B' },
      portal: { api_base_url: 'https://crm.example.com/api/portal/v1', tenant: 'tenant-b' },
    });
    // No profile yet: the tenant stands in.
    expect(byTenant['tenant-c']).toMatchObject({ level: 'ended', business: { name: 'tenant-c' }, portal: null });
  });

  it('requires a session', async () => {
    expect((await t.app.inject({ method: 'GET', url: '/v1/businesses' })).statusCode).toBe(401);
  });
});

describe('POST /v1/businesses/{tenant}/portal-token', () => {
  it('answers 403 not_a_client without a link, or at ended', async () => {
    const session = await signUp(t);
    expect(json(await portalToken('tenant-a', session.access_token)).code).toBe('not_a_client');

    await seedLink(t.ctx, { accountId: session.account.id, tenant: 'tenant-b', level: 'ended' });
    const ended = await portalToken('tenant-b', session.access_token);
    expect(ended.statusCode).toBe(403);
    expect(json(ended).code).toBe('not_a_client');
  });

  it('mints a portal token for an interested person, a prospect (docs/32 §5.1)', async () => {
    const session = await signUp(t);
    await seedLink(t.ctx, { accountId: session.account.id, tenant: 'tenant-a', level: 'interested' });

    const response = await portalToken('tenant-a', session.access_token);
    expect(response.statusCode).toBe(200);
    expect(json(response)).toMatchObject({ tenant: 'tenant-a', expires_in: 900 });
  });

  it('mints a portal token at client, with exactly the claims of docs/29 §3.1', async () => {
    const session = await signUp(t);
    await seedLink(t.ctx, { accountId: session.account.id, tenant: 'tenant-a', level: 'client' });

    const response = await portalToken('tenant-a', session.access_token);
    expect(response.statusCode).toBe(200);
    const body = json<{ token: string; expires_in: number; api_base_url: string; tenant: string }>(response);
    expect(body).toMatchObject({
      expires_in: 900,
      api_base_url: 'http://localhost:8006/api/portal/v1',
      tenant: 'tenant-a',
    });

    const jwks = json<JSONWebKeySet>(await t.app.inject({ method: 'GET', url: '/.well-known/jwks.json' }));
    const { payload } = await jwtVerify(body.token, createLocalJWKSet(jwks), {
      issuer: 'platform',
      audience: 'crm',
      algorithms: ['RS256'],
    });
    expect(decodeProtectedHeader(body.token)).toMatchObject({ alg: 'RS256', kid: jwks.keys[0]?.kid });
    expect(Object.keys(payload).sort()).toEqual(['aud', 'exp', 'iat', 'iss', 'jti', 'sub', 'tenant', 'typ']);
    expect(payload).toMatchObject({ iss: 'platform', aud: 'crm', typ: 'portal', sub: session.account.id, tenant: 'tenant-a' });
    expect(payload.exp! - payload.iat!).toBe(900);

    // A new jti every time.
    const again = json<{ token: string }>(await portalToken('tenant-a', session.access_token));
    const { payload: second } = await jwtVerify(again.token, createLocalJWKSet(jwks));
    expect(second.jti).not.toBe(payload.jti);
  });

  it("uses the profile's crm_base_url when the CRM published one", async () => {
    const session = await signUp(t);
    await seedLink(t.ctx, { accountId: session.account.id, tenant: 'tenant-b', level: 'client' });
    const body = json(await portalToken('tenant-b', session.access_token));
    expect(body.api_base_url).toBe('https://crm.example.com/api/portal/v1');
  });

  it('a session access token is not a portal token and vice versa', async () => {
    const session = await signUp(t);
    await seedLink(t.ctx, { accountId: session.account.id, tenant: 'tenant-a', level: 'client' });
    const { token } = json<{ token: string }>(await portalToken('tenant-a', session.access_token));
    const me = await t.app.inject({ method: 'GET', url: '/v1/me', headers: bearer(token) });
    expect(me.statusCode).toBe(401);
  });
});
