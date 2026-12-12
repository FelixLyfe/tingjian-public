import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { z } from 'zod';
import { probeSettings } from '../server/model.js';
import { newSpace } from '../shared/platform.js';
import { installationSource } from '../server/database.js';
import { probeModel } from '../server/probe.js';

let pool: pg.Pool | undefined; let configured = false;
const startedAt = Date.now();
const [mode, id, extra] = process.argv.slice(2);
try {
  const settings = probeSettings.parse(process.env);
  if (extra || (mode !== 'synthetic' && mode !== 'feedback') || (mode === 'synthetic' && id) || (mode === 'feedback' && !z.uuid().safeParse(id).success)) throw new Error('Invalid probe arguments');
  configured = true;
  pool = new pg.Pool({ connectionString: settings.DATABASE_URL, max: 2, connectionTimeoutMillis: 5000 });
  pool.on('error', () => {});
  const space = newSpace.shape.id.optional().parse(process.env.DEFAULT_SPACE_ID) ?? await installationSource(pool);
  const result = await probeModel(drizzle(pool), settings, space, mode === 'feedback' ? id : undefined);
  console.log(JSON.stringify(result)); process.exitCode = result.status === 'success' ? 0 : 1;
} catch {
  const model = probeSettings.shape.MODEL_ID.safeParse(process.env.MODEL_ID);
  console.log(JSON.stringify({ inputClass: mode === 'synthetic' ? 'synthetic' : 'unknown', model: model.success ? model.data : 'unconfigured', status: configured ? 'failed' : 'configuration_missing', durationMs: Date.now() - startedAt, usage: null })); process.exitCode = 1;
} finally { if (pool) await pool.end(); }
