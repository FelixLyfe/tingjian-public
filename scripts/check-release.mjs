// Run the built server against disposable synthetic data, including a database restart.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import EmbeddedPostgres from 'embedded-postgres';

async function availablePort() {
  const socket = createServer();
  socket.listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address();
  await new Promise((resolve, reject) => socket.close(err => err ? reject(err) : resolve()));
  return port;
}

const dir = await mkdtemp(join(tmpdir(), 'tingjian-release-'));
const password = randomBytes(24).toString('hex');
const pgPort = await availablePort();
const db = new EmbeddedPostgres({
  databaseDir: join(dir, 'pg'), user: 'operator', password, port: pgPort, persistent: true,
  authMethod: 'scram-sha-256', postgresFlags: ['-h', '127.0.0.1', '-k', dir],
  onLog() {}, onError() {},
});
let app;
let base;
let pgStarted = false;
async function stopApp() {
  if (!app || app.exitCode !== null || app.signalCode !== null) return;
  const exited = once(app, 'exit');
  const timer = setTimeout(() => app.kill('SIGKILL'), 5000);
  app.kill('SIGTERM');
  try { assert.deepEqual(await exited, [0, null]); }
  finally { clearTimeout(timer); }
}

try {
  await db.initialise();
  await db.start();
  pgStarted = true;
  await db.createDatabase('release_test');
  const port = await availablePort();
  base = 'http://127.0.0.1:' + port;
  const operator = { id: 'release-product', name: '产品负责人', role: 'product', username: 'product', password };
  const engineer = { ...operator, id: 'release-tech', role: 'technical', username: 'tech' };
  const admin = { id: 'release-admin', name: '管理员', username: 'administrator', password };
  const env = {
    PATH: process.env.PATH, SOURCE_MODE: 'synthetic', PORT: String(port),
    DEFAULT_SPACE_ID: 'support-desk', DEFAULT_SPACE_NAME: '服务台',
    DATABASE_URL: 'postgres://operator:' + password + '@127.0.0.1:' + pgPort + '/release_test',
    SESSION_SECRET: randomBytes(32).toString('hex'), DEMO_USERNAME: operator.username, DEMO_PASSWORD: password,
    DEMO_ACCOUNTS: JSON.stringify([operator, engineer]), BOOTSTRAP_ADMIN: JSON.stringify(admin),
  };
  const migrate = () => promisify(execFile)(process.execPath, ['--import', 'tsx', 'scripts/migrate.ts'], { env, timeout: 30000 });
  async function startApp() {
    app = spawn(process.execPath, ['dist/server/server/main.js'], { env, stdio: ['ignore', 'ignore', 'inherit'] });
    await once(app, 'spawn');
    for (let attempt = 0; attempt < 100; attempt++) {
      assert.equal(app.exitCode, null, 'Server exited before responding');
      const response = await fetch(base + '/api/health', { signal: AbortSignal.timeout(1000) }).catch(() => null);
      if (response?.status === 401) return;
      await delay(100);
    }
    throw new Error('Timed out waiting for the built server');
  }
  async function login() {
    const response = await fetch(base + '/api/login', { method: 'POST',
      headers: { 'content-type': 'application/json', 'x-tingjian-request': '1' },
      body: JSON.stringify({ username: operator.username, password }) });
    assert.equal(response.status, 200);
    return response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
  }
  async function read(path, cookie) {
    const response = await fetch(base + path, { headers: { cookie } });
    assert.equal(response.status, 200);
    return response.json();
  }

  await migrate();
  await startApp();
  const oldSession = await login();
  assert.deepEqual((await read('/api/spaces', oldSession)).spaces, [{ id: 'support-desk', name: '服务台', enabled: true }]);
  const sync = await fetch(base + '/api/sync', { method: 'POST', headers: { cookie: oldSession, 'x-tingjian-request': '1' } });
  assert.equal(sync.status, 200);
  assert.equal((await sync.json()).added, 1);
  const [item] = (await read('/api/feedback', oldSession)).items;
  const path = '/api/feedback/' + item.id;
  const original = await read(path, oldSession);
  assert.ok(original.content);
  assert.equal(original.space, 'support-desk');
  await stopApp();
  await db.stop();
  pgStarted = false;
  await db.start();
  pgStarted = true;
  delete env.BOOTSTRAP_ADMIN;
  await migrate();
  await startApp();
  assert.equal((await fetch(base + path, { headers: { cookie: oldSession } })).status, 401);
  const current = await login();
  assert.equal((await read('/api/health', current)).ok, true);
  const restored = await read(path, current);
  assert.equal(restored.id, original.id);
  assert.equal(restored.content, original.content);
  const page = await fetch(base);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /id="root"/);
  console.log('Built server and PostgreSQL restart verified with synthetic feedback.');
} finally {
  try { await stopApp(); }
  finally {
    if (pgStarted) await db.stop();
    await rm(dir, { recursive: true, force: true });
  }
}
