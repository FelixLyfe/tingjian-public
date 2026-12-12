import { afterAll, beforeAll, expect, test } from 'vitest';
import { createApp } from '../server/app';
import { migrateDatabase } from '../server/database';
import { config, credentials, pool, writeHeaders } from './helpers';

beforeAll(async () => {
  await migrateDatabase(pool);
  await pool.query('TRUNCATE feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, analyses, probe_control');
});
afterAll(() => pool.end());

async function signIn(app: Awaited<ReturnType<typeof createApp>>, account = credentials) {
  const login = await app.inject({ method: 'POST', url: '/api/login', headers: writeHeaders, payload: { username: account.username, password: account.password } });
  expect(login.statusCode).toBe(200);
  return { ...writeHeaders, cookie: login.cookies.map(c => `${c.name}=${c.value}`).join('; ') };
}

test('switching feedback details repeatedly does not exhaust the browsing budget', async () => {
  const app = await createApp(config, { mode: 'synthetic', async *read() {
    for (const recordId of ['a', 'b']) yield { recordId, kind: 'complaint', content: '登录失败', category: '其他', sourceStatus: null, occurredAt: 1000, updatedAt: 1000 };
  } });
  try {
    const login = await app.inject({ method: 'POST', url: '/api/login', headers: writeHeaders, payload: credentials });
    expect(login.statusCode).toBe(200);
    const headers = { ...writeHeaders, cookie: login.cookies.map(c => `${c.name}=${c.value}`).join('; ') };
    expect((await app.inject({ method: 'POST', url: '/api/sync', headers })).statusCode).toBe(200);
    const items = (await app.inject({ url: '/api/feedback', headers })).json().items;
    for (let switchIndex = 0; switchIndex < 30; switchIndex++) {
      const id = items[switchIndex % items.length].id;
      for (const url of [`/api/feedback/${id}`, '/api/governance/config', `/api/feedback/${id}/governance`, `/api/feedback/${id}/analysis`, `/api/feedback/${id}/outcome`]) {
        const result = await app.inject({ url, headers });
        expect(result.statusCode, `switch ${switchIndex + 1}: ${url}: ${result.body}`).toBe(200);
      }
    }
  } finally { await app.close(); }
});

test('browsing stays bounded per account across sessions without blocking other users or writes', async () => {
  const app = await createApp(config);
  try {
    const headers = await signIn(app);
    const sameAccount = await signIn(app);
    const otherAccount = await signIn(app, config.accounts[1]);
    for (let index = 0; index < 600; index++) {
      const result = await app.inject({ url: '/api/governance/config', headers: index % 2 ? sameAccount : headers });
      expect(result.statusCode).toBe(200);
    }
    for (const session of [headers, sameAccount]) {
      const limited = await app.inject({ url: '/api/governance/config', headers: session });
      expect(limited.statusCode).toBe(429);
      expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    }
    expect((await app.inject({ url: '/api/governance/config', headers: otherAccount })).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: '/api/sync', headers })).statusCode).toBe(200);
  } finally { await app.close(); }
});

test('writes retain their own 120 request budget and do not block reading', async () => {
  const app = await createApp(config);
  try {
    const headers = await signIn(app);
    // Invalid input exercises the real write route without starting any model work.
    const input = { method: 'POST' as const, url: '/api/feedback/invalid/analysis/start', headers, payload: {} };
    for (let index = 0; index < 120; index++) expect((await app.inject(input)).statusCode).toBe(400);
    expect((await app.inject(input)).statusCode).toBe(429);
    expect((await app.inject({ url: '/api/governance/config', headers })).statusCode).toBe(200);
  } finally { await app.close(); }
});

test('login retains its separate five attempts per IP limit', async () => {
  const app = await createApp(config);
  try {
    const input = { method: 'POST' as const, url: '/api/login', headers: writeHeaders, payload: { ...credentials, password: 'wrong-password' } };
    for (let index = 0; index < 5; index++) expect((await app.inject(input)).statusCode).toBe(401);
    const limited = await app.inject(input);
    expect(limited.statusCode).toBe(429);
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    expect((await app.inject({ ...input, remoteAddress: '127.0.0.2' })).statusCode).toBe(401);
  } finally { await app.close(); }
});
