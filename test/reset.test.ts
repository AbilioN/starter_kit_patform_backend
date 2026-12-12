import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { accounts } from '../src/infrastructure/db/schema.js';
import { codeFrom, createTestApp, json, register, resetDatabase, signUp, uniqueEmail, type TestApp } from './helpers.js';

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

const forgot = (email: string) => t.app.inject({ method: 'POST', url: '/v1/auth/forgot', payload: { email } });
const reset = (payload: Record<string, string>) => t.app.inject({ method: 'POST', url: '/v1/auth/reset', payload });

describe('forgot and reset', () => {
  it('answers 204 for an unknown e-mail and sends nothing', async () => {
    const response = await forgot(uniqueEmail());
    expect(response.statusCode).toBe(204);
    expect(t.mailer.sent).toHaveLength(0);
  });

  it('resets the password with the e-mailed code and ends every session', async () => {
    const session = await signUp(t, { locale: 'pt' });
    t.mailer.clear();

    expect((await forgot(session.email)).statusCode).toBe(204);
    const mail = t.mailer.last(session.email);
    expect(mail?.subject).toBe('O seu código para redefinir a palavra-passe');

    const response = await reset({ email: session.email, code: codeFrom(mail), password: 'a brand new secret' });
    expect(response.statusCode).toBe(204);

    const refresh = await t.app.inject({
      method: 'POST',
      url: '/v1/auth/refresh',
      payload: { refresh_token: session.refresh_token },
    });
    expect(refresh.statusCode).toBe(401);

    const oldLogin = await t.app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email: session.email, password: session.password },
    });
    expect(oldLogin.statusCode).toBe(401);
    const newLogin = await t.app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email: session.email, password: 'a brand new secret' },
    });
    expect(newLogin.statusCode).toBe(200);
  });

  it('refuses a wrong code with 422 invalid_code and keeps the password', async () => {
    const session = await signUp(t);
    await forgot(session.email);
    const code = codeFrom(t.mailer.last(session.email));
    const response = await reset({
      email: session.email,
      code: code === '999999' ? '000000' : '999999',
      password: 'a brand new secret',
    });
    expect(response.statusCode).toBe(422);
    expect(json(response).code).toBe('invalid_code');
    const login = await t.app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email: session.email, password: session.password },
    });
    expect(login.statusCode).toBe(200);
  });

  it('a verification code cannot reset a password', async () => {
    const { email } = await register(t);
    const verifyCode = codeFrom(t.mailer.last(email));
    const response = await reset({ email, code: verifyCode, password: 'a brand new secret' });
    expect(json(response).code).toBe('invalid_code');
  });

  it('counts the reset as proof of the mailbox', async () => {
    const { email } = await register(t);
    await forgot(email);
    await reset({ email, code: codeFrom(t.mailer.last(email)), password: 'a brand new secret' });
    const [row] = await t.ctx.db.select().from(accounts).where(eq(accounts.email, email));
    expect(row?.emailVerifiedAt).not.toBeNull();
  });

  it('validates the new password', async () => {
    const response = await reset({ email: 'a@example.test', code: '123456', password: 'short' });
    expect(response.statusCode).toBe(422);
    expect(json<{ errors: Record<string, unknown> }>(response).errors).toHaveProperty('password');
  });
});
