import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { refreshTokens } from '../src/infrastructure/db/schema.js';
import { bearer, createTestApp, json, resetDatabase, sha256Hex, signUp, type SessionBody, type TestApp } from './helpers.js';

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  await t.close();
});
beforeEach(async () => {
  await resetDatabase(t.ctx);
});

const refresh = (token: string) =>
  t.app.inject({ method: 'POST', url: '/v1/auth/refresh', payload: { refresh_token: token } });

describe('POST /v1/auth/refresh', () => {
  it('rotates: a new pair every time, and the old refresh token is spent', async () => {
    const session = await signUp(t);
    const first = await refresh(session.refresh_token);
    expect(first.statusCode).toBe(200);
    const next = json<SessionBody>(first);
    expect(next.refresh_token).not.toBe(session.refresh_token);
    expect(next.account.id).toBe(session.account.id);
    expect(next.expires_in).toBe(900);

    const me = await t.app.inject({ method: 'GET', url: '/v1/me', headers: bearer(next.access_token) });
    expect(me.statusCode).toBe(200);

    // Stored hashed, with the chain recorded.
    const [old] = await t.ctx.db
      .select()
      .from(refreshTokens)
      .where(eq(refreshTokens.tokenHash, sha256Hex(session.refresh_token)));
    const [current] = await t.ctx.db
      .select()
      .from(refreshTokens)
      .where(eq(refreshTokens.tokenHash, sha256Hex(next.refresh_token)));
    expect(old?.revokedAt).not.toBeNull();
    expect(old?.replacedBy).toBe(current?.id);
    expect(current?.revokedAt).toBeNull();
    expect((current?.expiresAt.getTime() ?? 0) - Date.now()).toBeGreaterThan(29 * 24 * 3600_000);
  });

  it('detects reuse of a rotated token and revokes the whole chain', async () => {
    const session = await signUp(t);
    const second = json<SessionBody>(await refresh(session.refresh_token));
    const third = json<SessionBody>(await refresh(second.refresh_token));

    // A thief replays the first token.
    const replay = await refresh(session.refresh_token);
    expect(replay.statusCode).toBe(401);
    expect(json(replay).code).toBe('refresh_token_reused');

    // The legitimate, newest token is dead too.
    const victim = await refresh(third.refresh_token);
    expect(victim.statusCode).toBe(401);
    expect(json(victim).code).toBe('invalid_refresh_token');

    const live = await t.ctx.db.select().from(refreshTokens).where(eq(refreshTokens.accountId, session.account.id));
    expect(live.every((row) => row.revokedAt !== null)).toBe(true);
  });

  it('leaves other sessions of the same person alone', async () => {
    const session = await signUp(t);
    const other = json<SessionBody>(
      await t.app.inject({
        method: 'POST',
        url: '/v1/auth/login',
        payload: { email: session.email, password: session.password },
      }),
    );
    await refresh(session.refresh_token);
    await refresh(session.refresh_token); // reuse: kills this chain only
    expect((await refresh(other.refresh_token)).statusCode).toBe(200);
  });

  it('refuses an unknown or expired token', async () => {
    expect(json(await refresh('nope')).code).toBe('invalid_refresh_token');

    const session = await signUp(t);
    await t.ctx.db.update(refreshTokens).set({ expiresAt: new Date(Date.now() - 1000) });
    const expired = await refresh(session.refresh_token);
    expect(expired.statusCode).toBe(401);
    expect(json(expired).code).toBe('invalid_refresh_token');
  });
});
