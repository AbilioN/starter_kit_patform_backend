import type { FastifyBaseLogger } from 'fastify';
import type { Config } from '../config.js';
import type { Database } from '../infrastructure/db/client.js';
import type { CrmGateway } from '../infrastructure/crm/crm-client.js';
import type { SigningKey } from '../infrastructure/keys/key-store.js';
import type { Mailer } from '../infrastructure/mail/mailer.js';
import type { TokenService } from '../infrastructure/tokens.js';
import type { PasswordHasher } from './passwords.js';

/** Everything a use case may touch, built once in `createContext`. */
export interface AppContext {
  config: Config;
  db: Database;
  logger: FastifyBaseLogger;
  keys: SigningKey[];
  tokens: TokenService;
  passwords: PasswordHasher;
  crm: CrmGateway;
  mailer: Mailer;
}

/**
 * Sends an e-mail without making the request wait for SMTP. Used where the
 * answer must not depend on the mail (no account enumeration by timing or
 * by error); a failure is logged.
 */
export function sendInBackground(ctx: AppContext, mail: Parameters<Mailer['send']>[0], what: string): void {
  ctx.mailer.send(mail).catch((error: unknown) => {
    ctx.logger.error({ err: error, what }, 'E-mail could not be sent');
  });
}
