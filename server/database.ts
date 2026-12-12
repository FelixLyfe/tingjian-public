import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { resolve } from 'node:path';

// The namespace is part of both the unique source key and the deletion HMAC.
export async function installationSource(pool: pg.Pool): Promise<string> {
  const result = await pool.query<{ source: string }>('SELECT source FROM installation_source WHERE id = 1');
  if (!result.rows[0]) throw new Error('Missing installation settings; run database migrations');
  return result.rows[0].source;
}

export async function migrateDatabase(pool: pg.Pool) {
  await migrate(drizzle(pool), { migrationsFolder: resolve('migrations') });
}
