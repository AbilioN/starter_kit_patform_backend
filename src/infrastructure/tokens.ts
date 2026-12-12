import { createHash, randomUUID } from 'node:crypto';
import { errors as joseErrors, jwtVerify, SignJWT, type JWTPayload } from 'jose';
import { AppError } from '../domain/errors.js';
import type { SigningKey } from './keys/key-store.js';
import { JwksUnavailableError, type RemoteJwks } from './keys/remote-jwks.js';

/**
 * The signed tokens of docs/29 §3.1. Claims are exactly the contract's,
 * plus the registered `iat` and `exp`.
 */

export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;
export const PORTAL_TOKEN_TTL_SECONDS = 15 * 60;
export const SERVER_TOKEN_TTL_SECONDS = 5 * 60;
export const CLOCK_TOLERANCE_SECONDS = 30;

export function sha256Hex(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

export interface TokenServiceOptions {
  key: SigningKey;
  /** `iss` of every token the platform signs, and `aud` of its own tokens. */
  platformIssuer: string;
  /** `iss` the CRM signs with, and `aud` of tokens sent to it. */
  crmIssuer: string;
  crmJwks: RemoteJwks;
}

export interface VerifiedServerToken {
  tenant: string;
  jti: string;
  sub: string | undefined;
}

export class TokenService {
  constructor(private readonly options: TokenServiceOptions) {}

  private sign(payload: JWTPayload, audience: string, ttlSeconds: number): Promise<string> {
    return new SignJWT(payload)
      .setProtectedHeader({ alg: 'RS256', kid: this.options.key.kid, typ: 'JWT' })
      .setIssuer(this.options.platformIssuer)
      .setAudience(audience)
      .setIssuedAt()
      .setExpirationTime(`${ttlSeconds}s`)
      .sign(this.options.key.privateKey);
  }

  /** Session access token: platform → platform, `typ=access`, 15 min. */
  signAccessToken(accountId: string): Promise<string> {
    return this.sign({ typ: 'access', sub: accountId }, this.options.platformIssuer, ACCESS_TOKEN_TTL_SECONDS);
  }

  /** Returns the account id, or throws a 401. */
  async verifyAccessToken(token: string): Promise<string> {
    try {
      const { payload } = await jwtVerify(token, this.options.key.publicKey, {
        algorithms: ['RS256'],
        issuer: this.options.platformIssuer,
        audience: this.options.platformIssuer,
        clockTolerance: CLOCK_TOLERANCE_SECONDS,
        requiredClaims: ['sub', 'exp'],
      });
      if (payload.typ !== 'access' || typeof payload.sub !== 'string') {
        throw new AppError(401, 'invalid_token', 'The access token is not valid.');
      }
      return payload.sub;
    } catch (error) {
      if (error instanceof AppError) throw error;
      if (error instanceof joseErrors.JWTExpired) {
        throw new AppError(401, 'token_expired', 'The access token has expired.');
      }
      throw new AppError(401, 'invalid_token', 'The access token is not valid.');
    }
  }

  /** Portal token: platform → CRM, `typ=portal`, 15 min, reusable until it expires. */
  signPortalToken(accountId: string, tenant: string): Promise<string> {
    return this.sign(
      { typ: 'portal', sub: accountId, tenant, jti: randomUUID() },
      this.options.crmIssuer,
      PORTAL_TOKEN_TTL_SECONDS,
    );
  }

  /**
   * Server token: platform → CRM, `typ=server`, 5 min, single use.
   * `body_sha256` covers the exact bytes sent, so the signature covers the
   * payload; it is present whenever there is a body.
   */
  signServerToken(input: { tenant: string; sub?: string | undefined; body?: Uint8Array | string | undefined }): Promise<string> {
    const payload: JWTPayload = { typ: 'server', tenant: input.tenant, jti: randomUUID() };
    if (input.sub !== undefined) payload.sub = input.sub;
    if (input.body !== undefined) payload.body_sha256 = sha256Hex(input.body);
    return this.sign(payload, this.options.crmIssuer, SERVER_TOKEN_TTL_SECONDS);
  }

  /**
   * Verifies a server token the CRM signed for the platform (`iss=crm`,
   * `aud=platform`, `typ=server`) against the CRM's JWKS, and checks that
   * `body_sha256` matches the raw body received.
   */
  async verifyCrmServerToken(token: string, rawBody: Uint8Array): Promise<VerifiedServerToken> {
    let payload: JWTPayload;
    try {
      ({ payload } = await jwtVerify(token, this.options.crmJwks.getKey, {
        algorithms: ['RS256'],
        issuer: this.options.crmIssuer,
        audience: this.options.platformIssuer,
        clockTolerance: CLOCK_TOLERANCE_SECONDS,
        maxTokenAge: `${SERVER_TOKEN_TTL_SECONDS}s`,
        requiredClaims: ['exp', 'iat', 'jti', 'tenant'],
      }));
    } catch (error) {
      if (error instanceof JwksUnavailableError) {
        throw new AppError(503, 'crm_jwks_unavailable', 'The CRM keys could not be fetched; retry later.');
      }
      if (error instanceof joseErrors.JWTExpired) {
        throw new AppError(401, 'token_expired', 'The server token has expired.');
      }
      throw new AppError(401, 'invalid_token', 'The server token is not valid.');
    }
    if (payload.typ !== 'server' || typeof payload.tenant !== 'string' || typeof payload.jti !== 'string') {
      throw new AppError(401, 'invalid_token', 'The server token is not valid.');
    }
    if (typeof payload.body_sha256 !== 'string' || payload.body_sha256.toLowerCase() !== sha256Hex(rawBody)) {
      throw new AppError(401, 'body_mismatch', 'The body does not match the token.');
    }
    return { tenant: payload.tenant, jti: payload.jti, sub: typeof payload.sub === 'string' ? payload.sub : undefined };
  }
}
