import { exportJWK, jwtVerify, SignJWT } from 'jose';
import { MockAgent } from 'undici';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { generateSigningKeyPem, signingKeyFromPem, type SigningKey } from '../src/infrastructure/keys/key-store.js';
import { JwksUnavailableError, RemoteJwks } from '../src/infrastructure/keys/remote-jwks.js';

const ORIGIN = 'http://crm.test';
const PATH = '/api/platform/jwks.json';
const current = signingKeyFromPem(generateSigningKeyPem());
const next = signingKeyFromPem(generateSigningKeyPem());

let agent: MockAgent;
beforeEach(() => {
  agent = new MockAgent();
  agent.disableNetConnect();
});
afterEach(async () => {
  await agent.close();
});

async function jwks(keys: SigningKey[]) {
  return { keys: await Promise.all(keys.map(async (k) => ({ ...(await exportJWK(k.publicKey)), kid: k.kid, alg: 'RS256' }))) };
}

function sign(key: SigningKey) {
  return new SignJWT({}).setProtectedHeader({ alg: 'RS256', kid: key.kid }).setExpirationTime('5m').sign(key.privateKey);
}

describe('RemoteJwks', () => {
  it('caches, and refetches once when a token names an unknown kid (rotation)', async () => {
    const pool = agent.get(ORIGIN);
    pool.intercept({ path: PATH }).reply(200, await jwks([current])).times(1);
    pool.intercept({ path: PATH }).reply(200, await jwks([current, next])).times(1);
    const remote = new RemoteJwks(`${ORIGIN}${PATH}`, { dispatcher: agent, refetchCooldownMs: 0 });

    await jwtVerify(await sign(current), remote.getKey);
    await jwtVerify(await sign(current), remote.getKey); // cached: no second fetch
    await jwtVerify(await sign(next), remote.getKey); // unknown kid: one refetch
    agent.assertNoPendingInterceptors();
  });

  it('does not refetch within the cooldown, so bogus kids cannot flood the CRM', async () => {
    agent.get(ORIGIN).intercept({ path: PATH }).reply(200, await jwks([current])).times(1);
    const remote = new RemoteJwks(`${ORIGIN}${PATH}`, { dispatcher: agent, refetchCooldownMs: 60_000 });
    await jwtVerify(await sign(current), remote.getKey);
    await expect(jwtVerify(await sign(next), remote.getKey)).rejects.toThrow();
  });

  it('reports an unreachable JWKS, and keeps verifying with a stale set when a refresh fails', async () => {
    const pool = agent.get(ORIGIN);
    pool.intercept({ path: PATH }).reply(503, 'down').times(1);
    const cold = new RemoteJwks(`${ORIGIN}${PATH}`, { dispatcher: agent });
    await expect(jwtVerify(await sign(current), cold.getKey)).rejects.toBeInstanceOf(JwksUnavailableError);

    pool.intercept({ path: PATH }).reply(200, await jwks([current])).times(1);
    pool.intercept({ path: PATH }).replyWithError(new Error('ECONNREFUSED')).times(1);
    const warm = new RemoteJwks(`${ORIGIN}${PATH}`, { dispatcher: agent, ttlMs: 0 });
    await jwtVerify(await sign(current), warm.getKey);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await jwtVerify(await sign(current), warm.getKey);
  });
});
