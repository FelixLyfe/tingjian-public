import EmbeddedPostgres from 'embedded-postgres';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';

mkdirSync('.runtime', { recursive: true, mode: 0o700 });
const settingsPath = '.runtime/postgres.json';
if (!existsSync(settingsPath)) writeFileSync(settingsPath, JSON.stringify({ password: randomBytes(24).toString('hex') }), { mode: 0o600 });
const { password } = JSON.parse(readFileSync(settingsPath, 'utf8')) as { password: string };
const databaseDir = resolve('.runtime/postgres');
const pg = new EmbeddedPostgres({ databaseDir, user: 'tingjian', password, port: 55432, persistent: true,
  authMethod: 'scram-sha-256', postgresFlags: ['-h', '127.0.0.1', '-k', resolve('.runtime'), '-c', 'log_statement=none', '-c', 'log_min_error_statement=panic'],
  onLog: () => {}, onError: () => {},
});
if (!existsSync(resolve(databaseDir, 'PG_VERSION'))) await pg.initialise();
await pg.start();
const client = pg.getPgClient();
await client.connect();
for (const name of ['tingjian_demo', 'tingjian_test']) {
  const result = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
  if (!result.rowCount) await pg.createDatabase(name);
}
await client.end();
const connection = `postgres://tingjian:${password}@127.0.0.1:55432/`;
const productPassword = randomBytes(16).toString('hex');
const accounts = [{id:'product',username:'demo',password:productPassword,name:'产品负责人',role:'product'},{id:'technical',username:'technical',password:randomBytes(16).toString('hex'),name:'技术负责人',role:'technical'}];
const administrator = { id: 'admin', username: 'admin', name: '管理员', password: randomBytes(20).toString('hex') };
if (!existsSync('.env')) writeFileSync('.env', `DATABASE_URL=${connection}tingjian_demo\nTEST_DATABASE_URL=${connection}tingjian_test\nDEMO_USERNAME=demo\nDEMO_PASSWORD=${productPassword}\nDEMO_ACCOUNTS=${JSON.stringify(accounts)}\nBOOTSTRAP_ADMIN=${JSON.stringify(administrator)}\nSESSION_SECRET=${randomBytes(32).toString('hex')}\nSOURCE_MODE=synthetic\nPORT=4174\n`, { mode: 0o600 });
console.log('PostgreSQL listening on 127.0.0.1:55432; demo/test databases ready. Local credentials: .env');
let stopping = false;
async function stop() { if (stopping) return; stopping = true; await pg.stop(); process.exit(0); }
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
