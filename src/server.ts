import { buildApp } from './app.js';
import { loadConfig, loadDotEnv } from './config.js';
import { createContext } from './container.js';

loadDotEnv();
const config = loadConfig();
const { ctx, close } = createContext(config);
const app = await buildApp(ctx);

const shutdown = async (signal: string) => {
  app.log.info({ signal }, 'Shutting down');
  await app.close();
  await close();
  process.exit(0);
};
process.once('SIGTERM', () => void shutdown('SIGTERM'));
process.once('SIGINT', () => void shutdown('SIGINT'));

try {
  await app.listen({ port: config.port, host: config.host });
  app.log.info({ kid: ctx.keys[0]?.kid, crm: config.crm.defaultBaseUrl }, 'Platform API ready');
} catch (error) {
  app.log.error({ err: error }, 'Could not start');
  await close();
  process.exit(1);
}
