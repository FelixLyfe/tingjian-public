import { afterAll, beforeAll, expect, test } from 'vitest';
import { createApp } from '../server/app.js';
import { migrateDatabase } from '../server/database.js';
import { config, credentials, pool, writeHeaders } from './helpers.js';

beforeAll(async () => { await migrateDatabase(pool); await pool.query('TRUNCATE feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, analyses'); });
afterAll(async () => { await pool.end(); });

test('operator signs in, reads a synchronized feedback and can read it after the app restarts', async () => {
  let app = await createApp(config);
  let login = await app.inject({ method: 'POST', url: '/api/login', headers: writeHeaders, payload: credentials });
  expect(login.statusCode).toBe(200);
  let cookie = login.cookies.map(c => `${c.name}=${c.value}`).join('; ');
  const sync = await app.inject({ method: 'POST', url: '/api/sync', headers: { ...writeHeaders, cookie } });
  expect(sync.statusCode).toBe(200);
  const list = await app.inject({ url: '/api/feedback', headers: { cookie } });
  expect(list.json().items).toHaveLength(1);
  const id = list.json().items[0].id;
  const detail = await app.inject({ url: `/api/feedback/${id}`, headers: { cookie } });
  expect(detail.json()).toMatchObject({ content: '提交表单后没有说明校验失败的原因，希望提供具体修改提示。', status: '待处理', sourceStatus: 'CLOSED' });
  await app.close();
  app = await createApp(config);
  login = await app.inject({ method: 'POST', url: '/api/login', headers: writeHeaders, payload: credentials });
  cookie = login.cookies.map(c => `${c.name}=${c.value}`).join('; ');
  const restored = await app.inject({ url: `/api/feedback/${id}`, headers: { cookie } });
  expect(restored.statusCode).toBe(200);
  expect(restored.json().id).toBe(id);
  await app.close();
});

test('unauthenticated or forged identities cannot read or write feedback', async () => {
  const app = await createApp(config);
  for (const url of ['/api/feedback', '/api/session', '/api/health']) {
    expect((await app.inject({ url })).statusCode).toBe(401);
    expect((await app.inject({ url, headers: { cookie: 'session=forged', 'x-role': 'admin' } })).statusCode).toBe(401);
  }
  expect((await app.inject({ method: 'POST', url: '/api/sync', headers: writeHeaders })).statusCode).toBe(401);
  expect((await app.inject({ method: 'POST', url: '/api/login', payload: credentials })).statusCode).toBe(403);
  expect((await app.inject({ method: 'POST', url: '/api/login', headers: writeHeaders, payload: { ...credentials, role: 'admin' } })).statusCode).toBe(400);
  expect((await app.inject({ method: 'POST', url: '/api/login', headers: writeHeaders, payload: { ...credentials, password: 'wrong-password' } })).statusCode).toBe(401);
  await app.close();
});

test('a valid session cannot read a feedback in another product space, including by guessing its id', async () => {
  const foreign = await createApp({ ...config, space: 'synthetic-other-space' });
  const foreignLogin = await foreign.inject({ method: 'POST', url: '/api/login', headers: writeHeaders, payload: credentials });
  const foreignCookie = foreignLogin.cookies.map(c => `${c.name}=${c.value}`).join('; ');
  await foreign.inject({ method: 'POST', url: '/api/sync', headers: { ...writeHeaders, cookie: foreignCookie } });
  const foreignList = await foreign.inject({ url: '/api/feedback', headers: { cookie: foreignCookie } });
  const foreignId = foreignList.json().items[0].id;
  const app = await createApp(config);
  const login = await app.inject({ method: 'POST', url: '/api/login', headers: writeHeaders, payload: credentials });
  const cookie = login.cookies.map(c => `${c.name}=${c.value}`).join('; ');
  expect((await app.inject({ url: `/api/feedback/${foreignId}`, headers: { cookie } })).statusCode).toBe(404);
  const own = await app.inject({ url: '/api/feedback', headers: { cookie } });
  expect(own.json().items.every((item: { space: string }) => item.space === 'default')).toBe(true);
  await app.inject({ method: 'POST', url: '/api/logout', headers: { ...writeHeaders, cookie } });
  expect((await app.inject({ url: '/api/feedback', headers: { cookie } })).statusCode).toBe(401);
  await app.close(); await foreign.close();
});

test('private workspace files are never served as static assets', async () => {
  const app = await createApp(config);
  for (const url of ['/data/feedback.json', '/.env', '/server/app.ts', '/%2e%2e/.env', '/assets/../../.env']) {
    const result = await app.inject({ url });
    expect(result.statusCode).toBeGreaterThanOrEqual(400);
    expect(result.body).not.toContain('DATABASE_URL=');
  }
  await app.close();
});

test('database disconnect does not terminate the app and the next read reconnects', async () => {
  const url = new URL(config.databaseUrl!); url.searchParams.set('application_name', 'tingjian_disconnect_test');
  const app = await createApp({ ...config, databaseUrl: url.toString() });
  const login = await app.inject({ method: 'POST', url: '/api/login', headers: writeHeaders, payload: credentials });
  const cookie = login.cookies.map(c => `${c.name}=${c.value}`).join('; ');
  expect((await app.inject({ url: '/api/health', headers: { cookie } })).statusCode).toBe(200);
  await pool.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = 'tingjian_disconnect_test' AND pid <> pg_backend_pid()");
  await new Promise(resolve => setTimeout(resolve, 100));
  expect((await app.inject({ url: '/api/health', headers: { cookie } })).statusCode).toBe(200);
  await app.close();
});

test('suggestion input strips non-whitelisted fields and preserves missing source status', async () => {
  const app = await createApp(config, { mode: 'synthetic', async *read() {
    yield { recordId: 'html-case', kind: 'suggestion', category: '体验优化', sourceStatus: null,
      content: '<img src="https://example.invalid/pixel" onerror="window.injected=true">请说明审核原因',
      occurredAt: 1000, updatedAt: 1000, contactInfo: 'private-synthetic-contact', userId: 'private-synthetic-user' };
  } });
  const login = await app.inject({ method: 'POST', url: '/api/login', headers: writeHeaders, payload: credentials });
  const cookie = login.cookies.map(c => `${c.name}=${c.value}`).join('; ');
  expect((await app.inject({ method: 'POST', url: '/api/sync', headers: { ...writeHeaders, cookie } })).statusCode).toBe(200);
  const list = await app.inject({ url: '/api/feedback', headers: { cookie } });
  const item = list.json().items.find((row: { recordId: string }) => row.recordId === 'html-case');
  expect(item).toMatchObject({ sourceStatus: null, kind: 'suggestion', status: '待处理' });
  expect(item).not.toHaveProperty('contactInfo'); expect(item).not.toHaveProperty('userId');
  expect(list.body).not.toContain('private-synthetic');
  await app.close();
});

test('a missing source body is rejected rather than replaced with a title', async () => {
  const app = await createApp(config, { mode: 'synthetic', async *read() {
    yield { recordId: 'invalid-case', kind: 'complaint', content: '', title: 'must not be substituted', category: '其他', sourceStatus: null, occurredAt: 0, updatedAt: 0 };
  } });
  const login = await app.inject({ method: 'POST', url: '/api/login', headers: writeHeaders, payload: credentials });
  const cookie = login.cookies.map(c => `${c.name}=${c.value}`).join('; ');
  expect((await app.inject({ method: 'POST', url: '/api/sync', headers: { ...writeHeaders, cookie } })).json()).toMatchObject({ rejected: 1, added: 0 });
  expect((await app.inject({ url: '/api/feedback', headers: { cookie } })).body).not.toContain('must not be substituted');
  await app.close();
});
