import { createApp } from './app.js';
import { readConfig } from './config.js';
import { configuredSource } from './source.js';

try {
  const config = readConfig();
  const app = await createApp(config, configuredSource());
  const port = Number(process.env.PORT ?? 4174);
  await app.listen({ port, host: '127.0.0.1' });
  console.log(`Tingjian ready: http://127.0.0.1:${port}`);
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, async () => { await app.close(); process.exit(0); });
} catch { console.error('Startup failed. Check private configuration, database and port.'); process.exit(1); }
