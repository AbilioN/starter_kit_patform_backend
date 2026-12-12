import type { Dispatcher } from 'undici';
import type { AppContext } from './application/context.js';
import { PasswordHasher } from './application/passwords.js';
import type { Config } from './config.js';
import { CrmClient, type CrmGateway } from './infrastructure/crm/crm-client.js';
import { createDatabase } from './infrastructure/db/client.js';
import { loadSigningKey, type SigningKey } from './infrastructure/keys/key-store.js';
import { RemoteJwks } from './infrastructure/keys/remote-jwks.js';
import { SmtpMailer, type Mailer } from './infrastructure/mail/mailer.js';
import { TokenService } from './infrastructure/tokens.js';
import { createLogger } from './logger.js';

export interface ContextOverrides {
  key?: SigningKey;
  mailer?: Mailer;
  crm?: CrmGateway;
  passwords?: PasswordHasher;
  /** undici dispatcher for every outgoing call (the tests pass a MockAgent). */
  dispatcher?: Dispatcher;
  logLevel?: string;
}

/** Wires the application. The only place that knows the concrete classes. */
export function createContext(config: Config, overrides: ContextOverrides = {}): { ctx: AppContext; close: () => Promise<void> } {
  const logger = createLogger(overrides.logLevel ?? config.logLevel);
  const database = createDatabase(config.databaseUrl);
  const key = overrides.key ?? loadSigningKey(config.platformKeyPath);
  const crmJwks = new RemoteJwks(config.crm.jwksUrl, { dispatcher: overrides.dispatcher });
  const tokens = new TokenService({
    key,
    platformIssuer: config.platformIssuer,
    crmIssuer: config.crm.issuer,
    crmJwks,
  });
  const crm =
    overrides.crm ??
    new CrmClient({
      baseUrl: config.crm.defaultBaseUrl,
      timeoutMs: config.crm.timeoutMs,
      tokens,
      logger,
      dispatcher: overrides.dispatcher,
    });

  const ctx: AppContext = {
    config,
    db: database.db,
    logger,
    keys: [key],
    tokens,
    passwords: overrides.passwords ?? new PasswordHasher(),
    crm,
    mailer: overrides.mailer ?? new SmtpMailer(config.smtp, config.mailFrom),
  };
  return { ctx, close: database.close };
}
