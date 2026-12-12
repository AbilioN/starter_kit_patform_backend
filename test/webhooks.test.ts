import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { businesses, invitations, links, webhookEvents } from '../src/infrastructure/db/schema.js';
import { generateSigningKeyPem, signingKeyFromPem } from '../src/infrastructure/keys/key-store.js';
import {
  createTestApp,
  crmEvent,
  crmKey,
  deliver,
  json,
  resetDatabase,
  seedLink,
  serveCrmJwks,
  signCrmServerToken,
  signUp,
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
});

const PROFILE = {
  name: 'Quinta A',
  kind: 'weddings',
  description: 'Weddings by the river.',
  city: 'Sintra',
  logo_url: 'https://cdn.example/a.png',
  primary_color: '#2E7D32',
  listed: true,
  crm_base_url: 'http://localhost:8006',
};

describe('POST /v1/crm/webhooks: trust', () => {
  it('accepts a correctly signed event', async () => {
    const response = await deliver(t, crmEvent('profile.published', PROFILE));
    expect(response.statusCode).toBe(200);
    expect(json(response)).toEqual({ ok: true, duplicate: false });
  });

  it('refuses a missing token', async () => {
    const response = await t.app.inject({
      method: 'POST',
      url: '/v1/crm/webhooks',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify(crmEvent('profile.published', PROFILE)),
    });
    expect(response.statusCode).toBe(401);
    expect(json(response).code).toBe('unauthenticated');
  });

  it('refuses the wrong audience or issuer', async () => {
    for (const options of [{ audience: 'crm' }, { issuer: 'platform' }, { audience: 'someone-else' }]) {
      const response = await deliver(t, crmEvent('profile.published', PROFILE), options);
      expect(response.statusCode).toBe(401);
      expect(json(response).code).toBe('invalid_token');
    }
    expect(await t.ctx.db.select().from(businesses)).toHaveLength(0);
  });

  it('refuses a token signed by a key the CRM does not publish', async () => {
    const stranger = signingKeyFromPem(generateSigningKeyPem());
    const response = await deliver(t, crmEvent('profile.published', PROFILE), { key: { ...stranger, kid: crmKey.kid } });
    expect(response.statusCode).toBe(401);
    expect(json(response).code).toBe('invalid_token');
  });

  it('refuses a token of another type, or one that is expired or too long-lived', async () => {
    const event = crmEvent('profile.published', PROFILE);
    const portal = await deliver(t, event, { claims: { typ: 'portal' } });
    expect(json(portal).code).toBe('invalid_token');

    const now = Math.floor(Date.now() / 1000);
    const expired = await deliver(t, event, { iat: now - 600, expiresIn: now - 120 });
    expect(expired.statusCode).toBe(401);

    const longLived = await deliver(t, event, { iat: now - 400, expiresIn: '1h' });
    expect(longLived.statusCode).toBe(401);
  });

  it('refuses a body that does not match body_sha256 (tampering)', async () => {
    const event = crmEvent('profile.published', PROFILE);
    const signedBody = JSON.stringify(event);
    const token = await signCrmServerToken(signedBody);
    const tampered = JSON.stringify({ ...event, data: { ...PROFILE, listed: false } });
    const response = await t.app.inject({
      method: 'POST',
      url: '/v1/crm/webhooks',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      payload: tampered,
    });
    expect(response.statusCode).toBe(401);
    expect(json(response).code).toBe('body_mismatch');

    // Even whitespace counts: the hash is over the exact bytes.
    const reformatted = await t.app.inject({
      method: 'POST',
      url: '/v1/crm/webhooks',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      payload: JSON.stringify(event, null, 2),
    });
    expect(json(reformatted).code).toBe('body_mismatch');

    const noClaim = await deliver(t, event, { claims: { body_sha256: undefined } });
    expect(json(noClaim).code).toBe('body_mismatch');
    expect(await t.ctx.db.select().from(businesses)).toHaveLength(0);
  });

  it('refuses an event for another tenant than the token (401 wrong_tenant)', async () => {
    const response = await deliver(t, crmEvent('profile.published', PROFILE), { claims: { tenant: 'tenant-b' } });
    expect(response.statusCode).toBe(401);
    expect(json(response).code).toBe('wrong_tenant');
  });

  it('deduplicates by event id: a replay answers 200 and does nothing', async () => {
    const event = crmEvent('profile.published', PROFILE);
    const body = JSON.stringify(event);
    const token = await signCrmServerToken(body);
    const send = () =>
      t.app.inject({
        method: 'POST',
        url: '/v1/crm/webhooks',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        payload: body,
      });
    expect(json(await send())).toEqual({ ok: true, duplicate: false });
    await t.ctx.db.update(businesses).set({ name: 'Changed meanwhile' });

    const replay = await send();
    expect(replay.statusCode).toBe(200);
    expect(json(replay)).toEqual({ ok: true, duplicate: true });
    const [row] = await t.ctx.db.select().from(businesses);
    expect(row?.name).toBe('Changed meanwhile');

    // A retry from the CRM (same event id, fresh token) is a duplicate too.
    expect(json(await deliver(t, event))).toEqual({ ok: true, duplicate: true });
    expect(await t.ctx.db.select().from(webhookEvents)).toHaveLength(1);
  });

  it('refuses an unknown event type or a malformed one with a 4xx, and records nothing', async () => {
    const unknown = await deliver(t, crmEvent('deal.stage_changed', {}));
    expect(unknown.statusCode).toBe(422);
    expect(json(unknown).code).toBe('unknown_event_type');

    const malformed = await deliver(t, crmEvent('profile.published', { listed: 'yes' }));
    expect(malformed.statusCode).toBe(422);
    expect(json(malformed).code).toBe('validation_failed');

    expect(await t.ctx.db.select().from(webhookEvents)).toHaveLength(0);
  });
});

describe('POST /v1/crm/webhooks: effects', () => {
  it('profile.published upserts the business, and an older profile never overwrites a newer one', async () => {
    const newer = crmEvent('profile.published', { ...PROFILE, name: 'New name' }, { occurred_at: '2026-12-12T10:00:00Z' });
    const older = crmEvent('profile.published', { ...PROFILE, name: 'Old name' }, { occurred_at: '2026-12-12T09:00:00Z' });
    expect((await deliver(t, newer)).statusCode).toBe(200);
    expect((await deliver(t, older)).statusCode).toBe(200);
    const [row] = await t.ctx.db.select().from(businesses);
    expect(row).toMatchObject({
      tenant: 'tenant-a',
      name: 'New name',
      kind: 'weddings',
      listed: true,
      crmBaseUrl: 'http://localhost:8006',
      primaryColor: '#2E7D32',
    });

    const unlist = crmEvent('profile.published', { ...PROFILE, listed: false, city: null }, { occurred_at: '2026-12-12T11:00:00Z' });
    await deliver(t, unlist);
    const [after] = await t.ctx.db.select().from(businesses);
    expect(after).toMatchObject({ listed: false, city: null });
  });

  it('invitation.requested creates the invitation and e-mails it in the invitation locale', async () => {
    await deliver(t, crmEvent('profile.published', PROFILE));
    const invitationId = randomUUID();
    const response = await deliver(
      t,
      crmEvent('invitation.requested', {
        contact_ref: 'contact-1',
        email: 'Guest@Example.test',
        name: 'Rita Sousa',
        locale: 'pt-PT',
        invitation_id: invitationId,
      }),
    );
    expect(response.statusCode).toBe(200);

    const [row] = await t.ctx.db.select().from(invitations);
    expect(row).toMatchObject({
      id: invitationId,
      tenant: 'tenant-a',
      contactRef: 'contact-1',
      email: 'guest@example.test',
      name: 'Rita Sousa',
      locale: 'pt',
      acceptedAt: null,
    });
    const days = ((row?.expiresAt.getTime() ?? 0) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(13.9);
    expect(days).toBeLessThanOrEqual(14);

    const mail = t.mailer.last('Guest@Example.test');
    expect(mail?.subject).toBe('Um convite de Quinta A');
    const token = /\/invite\/([A-Za-z0-9_-]+)/.exec(mail?.text ?? '')?.[1];
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(mail?.text).toContain(`http://portal.test/invite/${token}`);
    // The token is printed on its own line too, for the mobile app.
    expect(mail?.text.split('\n')).toContain(token);
    expect(mail?.html).toContain(`http://portal.test/invite/${token}`);
    // Only the hash is stored.
    expect(row?.tokenHash).not.toBe(token);
  });

  it('invitation.requested for a proposal says a proposal is waiting (docs/32 §4.1)', async () => {
    await deliver(t, crmEvent('profile.published', PROFILE));
    const response = await deliver(
      t,
      crmEvent('invitation.requested', {
        contact_ref: 'contact-2',
        email: 'noiva@example.test',
        name: 'Rita Sousa',
        locale: 'pt',
        invitation_id: randomUUID(),
        reason: 'proposal',
        proposal_title: 'Casamento em junho',
      }),
    );
    expect(response.statusCode).toBe(200);

    const mail = t.mailer.last('noiva@example.test');
    expect(mail?.subject).toBe('Uma proposta de Quinta A');
    expect(mail?.text).toContain('Quinta A enviou-lhe uma proposta: Casamento em junho.');
    expect(mail?.text).toContain('/invite/');
  });

  it('invitation.requested refuses an unknown reason', async () => {
    const response = await deliver(
      t,
      crmEvent('invitation.requested', {
        contact_ref: 'c',
        email: 'z@example.test',
        name: 'Z',
        invitation_id: randomUUID(),
        reason: 'birthday',
      }),
    );
    expect(response.statusCode).toBe(422);
  });

  it('invitation.requested with an unsupported locale falls back to English', async () => {
    await deliver(
      t,
      crmEvent('invitation.requested', {
        contact_ref: 'c',
        email: 'x@example.test',
        name: 'X',
        locale: 'de',
        invitation_id: randomUUID(),
      }),
    );
    // No profile yet: the tenant stands in for the business name.
    expect(t.mailer.last('x@example.test')?.subject).toBe('An invitation from tenant-a');
  });

  it('invitation.requested is rolled back (and retried) when the e-mail cannot be sent', async () => {
    const send = t.mailer.send.bind(t.mailer);
    t.mailer.send = () => Promise.reject(new Error('SMTP down'));
    try {
      const event = crmEvent('invitation.requested', {
        contact_ref: 'c',
        email: 'y@example.test',
        name: 'Y',
        locale: 'en',
        invitation_id: randomUUID(),
      });
      const failed = await deliver(t, event);
      expect(failed.statusCode).toBe(500);
      expect(await t.ctx.db.select().from(invitations)).toHaveLength(0);
      expect(await t.ctx.db.select().from(webhookEvents)).toHaveLength(0);

      t.mailer.send = send;
      const retried = await deliver(t, event);
      expect(json(retried)).toEqual({ ok: true, duplicate: false });
      expect(await t.ctx.db.select().from(invitations)).toHaveLength(1);
    } finally {
      t.mailer.send = send;
    }
  });

  it('relationship.became_client upserts the link at client', async () => {
    const session = await signUp(t);
    const created = await deliver(
      t,
      crmEvent('relationship.became_client', { platform_account_id: session.account.id, contact_ref: 'contact-9' }),
    );
    expect(created.statusCode).toBe(200);
    let [row] = await t.ctx.db.select().from(links);
    expect(row).toMatchObject({ accountId: session.account.id, tenant: 'tenant-a', level: 'client', contactRef: 'contact-9' });

    await t.ctx.db.update(links).set({ level: 'interested' });
    await deliver(t, crmEvent('relationship.became_client', { platform_account_id: session.account.id, contact_ref: 'contact-9' }));
    [row] = await t.ctx.db.select().from(links);
    expect(row?.level).toBe('client');
  });

  it('relationship.became_client for an unknown account is refused with 422 (no retries)', async () => {
    const response = await deliver(
      t,
      crmEvent('relationship.became_client', { platform_account_id: 'acc_unknown', contact_ref: 'c' }),
    );
    expect(response.statusCode).toBe(422);
    expect(json(response).code).toBe('unknown_account');
  });

  it('relationship.ended sets the link to ended', async () => {
    const session = await signUp(t);
    await seedLink(t.ctx, { accountId: session.account.id, tenant: 'tenant-a', level: 'client' });
    await seedLink(t.ctx, { accountId: session.account.id, tenant: 'tenant-b', level: 'client' });
    const response = await deliver(
      t,
      crmEvent('relationship.ended', { platform_account_id: session.account.id, contact_ref: 'c' }),
    );
    expect(response.statusCode).toBe(200);
    const rows = await t.ctx.db.select().from(links).where(eq(links.accountId, session.account.id));
    expect(Object.fromEntries(rows.map((r) => [r.tenant, r.level]))).toEqual({ 'tenant-a': 'ended', 'tenant-b': 'client' });

    // No link at all: nothing to end, still handled.
    const none = await deliver(t, crmEvent('relationship.ended', { platform_account_id: 'acc_nobody', contact_ref: 'c' }));
    expect(none.statusCode).toBe(200);
  });
});
