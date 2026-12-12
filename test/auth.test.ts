import { eq } from 'drizzle-orm';
import { decodeJwt, decodeProtectedHeader } from 'jose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { accounts, emailCodes } from '../src/infrastructure/db/schema.js';
import {
  bearer,
  codeFrom,
  createTestApp,
  json,
  platformKey,
  register,
  resetDatabase,
  signUp,
  uniqueEmail,
  type SessionBody,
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
  t.mailer.clear();
});

describe('POST /v1/auth/register', () => {
  it('creates an unverified account and e-mails a six-digit code', async () => {
    const { email, response } = await register(t, { name: 'Ana Silva', email: 'Ana.Silva@Example.TEST' });
    expect(response.statusCode).toBe(201);
    const { account } = json<{ account: SessionBody['account'] }>(response);
    expect(account).toEqual({
      id: expect.stringMatching(/^acc_[0-9A-Za-z]{24}$/),
      name: 'Ana Silva',
      email: 'ana.silva@example.test',
      email_verified: false,
      locale: 'en',
    });
    const mail = t.mailer.last('ana.silva@example.test');
    expect(mail?.subject).toBe('Your verification code');
    expect(codeFrom(mail)).toMatch(/^\d{6}$/);
    expect(email).toBe('Ana.Silva@Example.TEST');
  });

  it('sends the code in the chosen locale, and falls back to Accept-Language', async () => {
    await register(t, { email: 'pt@example.test', locale: 'pt' });
    expect(t.mailer.last('pt@example.test')?.subject).toBe('O seu código de verificação');

    const response = await t.app.inject({
      method: 'POST',
      url: '/v1/auth/register',
      headers: { 'accept-language': 'de-DE,fr;q=0.8,en;q=0.5' },
      payload: { name: 'Jean', email: 'fr@example.test', password: 'long enough' },
    });
    expect(json<{ account: { locale: string } }>(response).account.locale).toBe('fr');
    expect(t.mailer.last('fr@example.test')?.subject).toBe('Votre code de vérification');
  });

  it('refuses an e-mail that already has an account (any case) with 422 email_taken', async () => {
    await register(t, { email: 'taken@example.test' });
    const { response } = await register(t, { email: 'TAKEN@example.test' });
    expect(response.statusCode).toBe(422);
    expect(json(response)).toMatchObject({ code: 'email_taken', message: expect.any(String) });
  });

  it('validates the body', async () => {
    const response = await t.app.inject({
      method: 'POST',
      url: '/v1/auth/register',
      payload: { name: '', email: 'not-an-email', password: 'short', locale: 'de' },
    });
    expect(response.statusCode).toBe(422);
    const body = json<{ code: string; errors: Record<string, string[]> }>(response);
    expect(body.code).toBe('validation_failed');
    expect(Object.keys(body.errors).sort()).toEqual(['email', 'locale', 'name', 'password']);
  });
});

describe('POST /v1/auth/verify', () => {
  it('verifies the e-mail and opens a session', async () => {
    const { email } = await register(t);
    const response = await t.app.inject({
      method: 'POST',
      url: '/v1/auth/verify',
      payload: { email, code: codeFrom(t.mailer.last(email)) },
    });
    expect(response.statusCode).toBe(200);
    const session = json<SessionBody>(response);
    expect(session.account.email_verified).toBe(true);
    expect(session.expires_in).toBe(900);
    expect(session.refresh_token).toMatch(/^[A-Za-z0-9_-]{64}$/);

    const claims = decodeJwt(session.access_token);
    expect(decodeProtectedHeader(session.access_token)).toMatchObject({ alg: 'RS256', kid: platformKey.kid });
    expect(claims).toMatchObject({ iss: 'platform', aud: 'platform', typ: 'access', sub: session.account.id });
    expect((claims.exp ?? 0) - (claims.iat ?? 0)).toBe(900);

    const me = await t.app.inject({ method: 'GET', url: '/v1/me', headers: bearer(session.access_token) });
    expect(json(me)).toEqual(session.account);
  });

  it('answers 422 invalid_code for a wrong code, and burns the code after five failures', async () => {
    const { email } = await register(t);
    const code = codeFrom(t.mailer.last(email));
    const wrong = code === '000000' ? '111111' : '000000';

    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const response = await t.app.inject({ method: 'POST', url: '/v1/auth/verify', payload: { email, code: wrong } });
      expect(response.statusCode).toBe(422);
      expect(json(response).code).toBe('invalid_code');
    }
    const late = await t.app.inject({ method: 'POST', url: '/v1/auth/verify', payload: { email, code } });
    expect(late.statusCode).toBe(422);
    expect(json(late).code).toBe('invalid_code');
  });

  it('refuses an expired code', async () => {
    const { email } = await register(t);
    await t.ctx.db.update(emailCodes).set({ expiresAt: new Date(Date.now() - 1000) });
    const response = await t.app.inject({
      method: 'POST',
      url: '/v1/auth/verify',
      payload: { email, code: codeFrom(t.mailer.last(email)) },
    });
    expect(json(response).code).toBe('invalid_code');
  });

  it('answers the same for an unknown e-mail', async () => {
    const response = await t.app.inject({
      method: 'POST',
      url: '/v1/auth/verify',
      payload: { email: uniqueEmail(), code: '123456' },
    });
    expect(response.statusCode).toBe(422);
    expect(json(response).code).toBe('invalid_code');
  });
});

describe('POST /v1/auth/resend', () => {
  it('answers 204 whether or not the account exists, and replaces the code', async () => {
    const unknown = await t.app.inject({ method: 'POST', url: '/v1/auth/resend', payload: { email: uniqueEmail() } });
    expect(unknown.statusCode).toBe(204);
    expect(t.mailer.sent).toHaveLength(0);

    const { email } = await register(t);
    const first = codeFrom(t.mailer.last(email));
    // Past the one-minute cooldown.
    await t.ctx.db.update(emailCodes).set({ createdAt: new Date(Date.now() - 120_000) });
    const response = await t.app.inject({ method: 'POST', url: '/v1/auth/resend', payload: { email } });
    expect(response.statusCode).toBe(204);
    expect(t.mailer.sent).toHaveLength(2);
    const second = codeFrom(t.mailer.last(email));

    if (first !== second) {
      const old = await t.app.inject({ method: 'POST', url: '/v1/auth/verify', payload: { email, code: first } });
      expect(json(old).code).toBe('invalid_code');
    }
    const ok = await t.app.inject({ method: 'POST', url: '/v1/auth/verify', payload: { email, code: second } });
    expect(ok.statusCode).toBe(200);
  });

  it('does not send again within a minute, nor to a verified account', async () => {
    const { email } = await register(t);
    await t.app.inject({ method: 'POST', url: '/v1/auth/resend', payload: { email } });
    expect(t.mailer.sent).toHaveLength(1);

    const verified = await signUp(t);
    t.mailer.clear();
    await t.app.inject({ method: 'POST', url: '/v1/auth/resend', payload: { email: verified.email } });
    expect(t.mailer.sent).toHaveLength(0);
  });
});

describe('POST /v1/auth/login', () => {
  it('logs in, even before the e-mail is verified', async () => {
    const { email, password } = await register(t);
    const response = await t.app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email: email.toUpperCase(), password },
    });
    expect(response.statusCode).toBe(200);
    const session = json<SessionBody>(response);
    expect(session.account.email_verified).toBe(false);
    expect(session.access_token).toBeTruthy();
    expect(session.refresh_token).toBeTruthy();
  });

  it('answers 401 invalid_credentials for a wrong password or an unknown e-mail', async () => {
    const { email } = await register(t);
    for (const payload of [
      { email, password: 'wrong password' },
      { email: uniqueEmail(), password: 'whatever it is' },
    ]) {
      const response = await t.app.inject({ method: 'POST', url: '/v1/auth/login', payload });
      expect(response.statusCode).toBe(401);
      expect(json(response).code).toBe('invalid_credentials');
    }
  });

  it('stores an argon2id hash, never the password', async () => {
    const { email, password } = await register(t);
    const [row] = await t.ctx.db.select().from(accounts).where(eq(accounts.email, email));
    expect(row?.passwordHash).toMatch(/^\$argon2id\$/);
    expect(row?.passwordHash).not.toContain(password);
  });
});

describe('/v1/me', () => {
  it('requires a session', async () => {
    const none = await t.app.inject({ method: 'GET', url: '/v1/me' });
    expect(none.statusCode).toBe(401);
    expect(json(none).code).toBe('unauthenticated');

    const garbage = await t.app.inject({ method: 'GET', url: '/v1/me', headers: bearer('not.a.token') });
    expect(garbage.statusCode).toBe(401);
    expect(json(garbage).code).toBe('invalid_token');
  });

  it('updates the name and locale', async () => {
    const session = await signUp(t);
    const response = await t.app.inject({
      method: 'PATCH',
      url: '/v1/me',
      headers: bearer(session.access_token),
      payload: { name: 'Ana Maria', locale: 'es' },
    });
    expect(response.statusCode).toBe(200);
    expect(json(response)).toMatchObject({ name: 'Ana Maria', locale: 'es', email: session.email });

    const invalid = await t.app.inject({
      method: 'PATCH',
      url: '/v1/me',
      headers: bearer(session.access_token),
      payload: { locale: 'xx' },
    });
    expect(invalid.statusCode).toBe(422);
  });
});

describe('POST /v1/auth/logout', () => {
  it('revokes the refresh token', async () => {
    const session = await signUp(t);
    const response = await t.app.inject({
      method: 'POST',
      url: '/v1/auth/logout',
      headers: bearer(session.access_token),
      payload: { refresh_token: session.refresh_token },
    });
    expect(response.statusCode).toBe(204);
    const refresh = await t.app.inject({
      method: 'POST',
      url: '/v1/auth/refresh',
      payload: { refresh_token: session.refresh_token },
    });
    expect(refresh.statusCode).toBe(401);
    expect(json(refresh).code).toBe('invalid_refresh_token');
  });
});
