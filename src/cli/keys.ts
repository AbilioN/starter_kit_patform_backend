import { loadConfig, loadDotEnv } from '../config.js';
import { ensureSigningKey, loadSigningKey } from '../infrastructure/keys/key-store.js';

/** `npm run keys`: creates the platform's RSA-2048 key when missing. Never overwrites. */
loadDotEnv();
const { platformKeyPath } = loadConfig();
const created = ensureSigningKey(platformKeyPath);
const { kid } = loadSigningKey(platformKeyPath);
console.log(created ? `Created ${platformKeyPath} (kid ${kid}).` : `${platformKeyPath} already exists (kid ${kid}).`);
