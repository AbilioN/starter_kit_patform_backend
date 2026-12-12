import { randomUUID } from 'node:crypto';
import { createLocalJWKSet, jwtVerify, type JSONWebKeySet } from 'jose';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { invitations, links } from '../src/infrastructure/db/schema.js';
import {
  bearer,
  capture,
  createTestApp,
  CRM_ORIGIN,
  crmEvent,
  deliver,
  json,
  resetDatabase,
  seedLink,
  serveCrmJwks,
  sha256Hex,
  signUp,
  type CapturedRequest,
  type TestApp,
} from './helpers.js';

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
  await serveCrmJwks(t.agent);
});
afterAll(async () => {
  await t.close();
});
beforeEach(async () => {
  await resetDatabase(t.ctx);
  t.mailer.clear();
  await deliver(
    t,
    crmEvent('profile.published', {
      name: 'Quinta A',
      kind: 'weddings',
      description: null,
      city: 'Sintra',
      logo_url: 'https://cdn.example/a.png',
      primary_color: '#2E7D32',
      listed: true,
      crm_base_url: 'https://tenant-a.crm.example',
    }),
  );
});
afterEach(() => {
  t.agent.assertNoPendingInterceptors();
});

const CONTACT_REF = '7d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d';

/** The CRM asks for an invitation; returns the token from the e-mail. */
async function invite(email = 'guest@example.test'): Promise<{ token: string; invitationId: string }> {
  const invitationId = randomUUID();
  const response = await deliver(
    t,
    crmEvent('invitation.requested', { contact_ref: CONTACT_REF, email, name: 'Rita Sousa', locale: 'en', invitation_id: invitationId }),
  );
  if (response.statusCode !== 200) throw new Error(response.body);
  const token = /\/invite\/([A-Za-z0-9_-]+)/.exec(t.mailer.last(email)?.text ?? '')?.[1];
  if (!token) throw new Error('No invitation link in the e-mail.');
  return { token, invitationId };
}

function mockLink(isClient: boolean, status = 200) {
  const seen: CapturedRequest[] = [];
  t.agent
    .get(CRM_ORIGIN)
    .intercept({ path: `/api/platform/v1/contacts/${CONTACT_REF}/link?tenant=tenant-a`, method: 'POST' })
    .reply(status, (opts) => {
      seen.push(capture(opts));
      return status === 200
        ? { contact_ref: CONTACT_REF, is_client: isClient }
        : { message: 'This contact is linked to another account.', code: 'contact_linked' };
    });
  return seen;
}

const accept = (token: string, accessToken: string) =>
  t.app.inject({ method: 'POST', url: `/v1/invitations/${token}/accept`, headers: bearer(accessToken) });

describe('GET /v1/invitations/{token}', () => {
  it('shows the invitation to anyone holding the token', async () => {
    const { token } = await invite();
    const response = await t.app.inject({ method: 'GET', url: `/v1/invitations/${token}` });
    expect(response.statusCode).toBe(200);
    expect(json(response)).toEqual({
      business: { name: 'Quinta A', logo_url: 'https://cdn.example/a.png', primary_color: '#2E7D32' },
      email: 'guest@example.test',
      name: 'Rita Sousa',
      expired: false,
      accepted: false,
    });
  });

  it('answers 404 invitation_not_found for an unknown token', async () => {
    for (const token of ['A'.repeat(43), 'short']) {
      const response = await t.app.inject({ method: 'GET', url: `/v1/invitations/${token}` });
      expect(response.statusCode).toBe(404);
      expect(json(response).code).toBe('invitation_not_found');
    }
  });

  it('says when it expired', async () => {
    const { token } = await invite();
    await t.ctx.db.update(invitations).set({ expiresAt: new Date(Date.now() - 1000) });
    const response = await t.app.inject({ method: 'GET', url: `/v1/invitations/${token}` });
    expect(json(response)).toMatchObject({ expired: true, accepted: false });
  });
});

describe('POST /v1/invitations/{token}/accept', () => {
  it('links the account through the CRM and sets the link to interested', async () => {
    const { token, invitationId } = await invite();
    const session = await signUp(t);
    const seen = mockLink(false);

    const response = await accept(token, session.access_token);
    expect(response.statusCode).toBe(200);
    expect(json(response)).toEqual({
      link: {
        tenant: 'tenant-a',
        level: 'interested',
        business: expect.objectContaining({ tenant: 'tenant-a', name: 'Quinta A' }),
        portal: expect.objectContaining({ tenant: 'tenant-a' }),
      },
    });

    const call = seen[0]!;
    expect(JSON.parse(call.body)).toEqual({ platform_account_id: session.account.id, invitation_id: invitationId });
    expect(call.headers['idempotency-key']).toBe(`link.${invitationId}.${session.account.id}`);
    const jwks = json<JSONWebKeySet>(await t.app.inject({ method: 'GET', url: '/.well-known/jwks.json' }));
    const { payload } = await jwtVerify(call.headers['authorization']!.slice(7), createLocalJWKSet(jwks), {
      issuer: 'platform',
      audience: 'crm',
    });
    // As the platform itself: no `sub`.
    expect(Object.keys(payload).sort()).toEqual(['aud', 'body_sha256', 'exp', 'iat', 'iss', 'jti', 'tenant', 'typ']);
    expect(payload).toMatchObject({ typ: 'server', tenant: 'tenant-a', body_sha256: sha256Hex(call.body) });

    const [row] = await t.ctx.db.select().from(invitations);
    expect(row?.acceptedAt).not.toBeNull();
    expect(row?.acceptedAccountId).toBe(session.account.id);

    const shown = await t.app.inject({ method: 'GET', url: `/v1/invitations/${token}` });
    expect(json(shown).accepted).toBe(true);
  });

  it('sets the link to client when the CRM answers is_client', async () => {
    const { token } = await invite();
    const session = await signUp(t);
    mockLink(true);
    const response = await accept(token, session.access_token);
    expect(json<{ link: unknown }>(response).link).toMatchObject({
      level: 'client',
      portal: { api_base_url: 'https://tenant-a.crm.example/api/portal/v1', tenant: 'tenant-a' },
    });
    const [row] = await t.ctx.db.select().from(links);
    expect(row).toMatchObject({ level: 'client', contactRef: CONTACT_REF });
  });

  it('does not need a verified e-mail: holding the token is the proof', async () => {
    const { token } = await invite();
    const { email, password } = { email: 'other@example.test', password: 'long enough pw' };
    await t.app.inject({ method: 'POST', url: '/v1/auth/register', payload: { name: 'Rita', email, password } });
    const login = json<{ access_token: string }>(
      await t.app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email, password } }),
    );
    mockLink(false);
    expect((await accept(token, login.access_token)).statusCode).toBe(200);
  });

  it('answers 410 invitation_expired after 14 days, without calling the CRM', async () => {
    const { token } = await invite();
    const session = await signUp(t);
    await t.ctx.db.update(invitations).set({ expiresAt: new Date(Date.now() - 1000) });
    const response = await accept(token, session.access_token);
    expect(response.statusCode).toBe(410);
    expect(json(response).code).toBe('invitation_expired');
  });

  it('answers 409 invitation_used when someone else accepted it', async () => {
    const { token } = await invite();
    const first = await signUp(t);
    const second = await signUp(t);
    mockLink(false);
    expect((await accept(token, first.access_token)).statusCode).toBe(200);

    const response = await accept(token, second.access_token);
    expect(response.statusCode).toBe(409);
    expect(json(response).code).toBe('invitation_used');
  });

  it('accepting twice as the same person answers the same link', async () => {
    const { token } = await invite();
    const session = await signUp(t);
    mockLink(false);
    const first = json(await accept(token, session.access_token));
    const second = await accept(token, session.access_token);
    expect(second.statusCode).toBe(200);
    expect(json(second)).toEqual(first);
  });

  it('passes the CRM conflict through (409 contact_linked) and leaves the invitation open', async () => {
    const { token } = await invite();
    const session = await signUp(t);
    mockLink(false, 409);
    const response = await accept(token, session.access_token);
    expect(response.statusCode).toBe(409);
    expect(json(response).code).toBe('contact_linked');
    const [row] = await t.ctx.db.select().from(invitations);
    expect(row?.acceptedAt).toBeNull();
  });

  it('never lowers an existing client link', async () => {
    const { token } = await invite();
    const session = await signUp(t);
    await seedLink(t.ctx, { accountId: session.account.id, tenant: 'tenant-a', level: 'client', contactRef: CONTACT_REF });
    mockLink(false);
    const response = await accept(token, session.access_token);
    expect(json<{ link: { level: string } }>(response).link.level).toBe('client');
  });

  it('requires a session', async () => {
    const { token } = await invite();
    const response = await t.app.inject({ method: 'POST', url: `/v1/invitations/${token}/accept` });
    expect(response.statusCode).toBe(401);
  });
});
