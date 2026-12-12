import { createServer, type RequestListener } from 'node:http';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { createApp } from '../server/app';
import { migrateDatabase } from '../server/database';
import { config, credentials, pool, writeHeaders } from './helpers';

beforeAll(async () => migrateDatabase(pool));
beforeEach(async () => { await pool.query('TRUNCATE feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, probe_control, analyses'); });
afterAll(async () => pool.end());

async function fixture(handler: RequestListener, timeoutSeconds: number, providerQuota = false) {
  const server = createServer(handler);
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const address = server.address(); if (!address || typeof address === 'string') throw Error('Missing address');
  const app = await createApp({ ...config, modelSettings: {
    DATABASE_URL: config.databaseUrl!, MODEL_BASE_URL: `http://127.0.0.1:${address.port}/api/v1`, MODEL_ID: 'synthetic-model', MODEL_API_KEY: 'synthetic-key',
    MODEL_TERMS_CONFIRMED: 'true', MODEL_MAX_CALLS: providerQuota ? 1 : 3, MODEL_TIMEOUT_SECONDS: timeoutSeconds,
    ...(providerQuota ? { MODEL_BILLING_MODE: 'provider_quota' as const } : { MODEL_INPUT_PRICE_USD_PER_MILLION: 1, MODEL_OUTPUT_PRICE_USD_PER_MILLION: 1, MODEL_BUDGET_USD: 1 }),
  } }, { mode: 'synthetic', async *read() { yield { recordId: 'provider-analysis', kind: 'complaint', content: '登录失败。', category: '其他', sourceStatus: null, occurredAt: 1000, updatedAt: 1000 }; } });
  const signed = await app.inject({ method: 'POST', url: '/api/login', headers: writeHeaders, payload: credentials });
  const headers = { ...writeHeaders, cookie: signed.cookies.map(c => `${c.name}=${c.value}`).join('; ') };
  await app.inject({ method: 'POST', url: '/api/sync', headers });
  const id = (await app.inject({ url: '/api/feedback', headers })).json().items[0].id;
  const url = `/api/feedback/${id}/analysis`;
  return { app, headers, id, url,
    start: () => app.inject({ method: 'POST', url, headers, payload: { operationId: randomUUID(), revision: 1 } }).then(r => r),
    close: async () => { await app.close(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); },
  };
}

test('long provider calls retain the space lease until their configured deadline and remain cancellable', async () => {
  let entered!: () => void; const waiting = new Promise<void>(resolve => { entered = resolve; });
  const f = await fixture(() => entered(), 120);
  try {
    const pending = f.start(); await waiting;
    const record = await pool.query('SELECT lease_until FROM probe_control WHERE space=$1', ['default']);
    expect(Number(record.rows[0].lease_until) - Date.now()).toBeGreaterThan(120000);
    expect((await f.app.inject({ url: f.url, headers: f.headers })).json()).toMatchObject({ status: 'running', timeoutSeconds: 120 });
    await f.app.inject({ method: 'POST', url: '/api/source/stop', headers: f.headers });
    expect((await pending).json()).toMatchObject({ status: 'invalidated', result: null });
    expect((await pool.query('SELECT active_run FROM probe_control WHERE space=$1', ['default'])).rows[0].active_run).toBeNull();
  } finally { await f.close(); }
});

test('configured deadline aborts a slow SSE body, consumes one call and preserves manual state', async () => {
  let calls = 0;
  const f = await fixture((_req, res) => {
    calls++; res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write('data: ');
    const timer = setInterval(() => res.write(' '), 20); res.on('close', () => clearInterval(timer));
  }, 1);
  try {
    const result = await f.start();
    expect(result.json()).toMatchObject({ status: 'failed', result: null, calls: 1, timeoutSeconds: 1, reason: '分析超时（1 秒），未自动重试' });
    expect(result.json().durationMs).toBeLessThan(3000); expect(calls).toBe(1);
    expect((await f.app.inject({ url: `/api/feedback/${f.id}/governance`, headers: f.headers })).json()).toMatchObject({ version: 0, demands: [] });
    expect((await pool.query('SELECT active_run FROM probe_control WHERE space=$1', ['default'])).rows[0].active_run).toBeNull();
  } finally { await f.close(); }
});

test('HTTP 200 provider authentication errors are persisted as safe failures, never suggestions', async () => {
  const f = await fixture((_req, res) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ error: { code: 'invalid_api_key', message: 'private-provider-error' } })); }, 20);
  try {
    expect((await f.start()).json()).toMatchObject({ status: 'failed', result: null, reason: '模型鉴权失败', calls: 1 });
    const saved = await f.app.inject({ url: f.url, headers: f.headers });
    expect(saved.json()).toMatchObject({ status: 'failed', result: null }); expect(saved.body).not.toContain('private-provider-error');
  } finally { await f.close(); }
});

test('provider quota mode relies on account quota and records calls without a local lifetime limit', async () => {
  let calls = 0;
  const f = await fixture((_req, res) => { calls++; res.writeHead(429); res.end(); }, 20, true);
  try {
    expect((await f.start()).json()).toMatchObject({ status: 'failed', calls: 1, canAnalyze: true, maxCalls: null, reason: '模型服务限流' });
    expect((await f.start()).json()).toMatchObject({ status: 'failed', calls: 2 }); expect(calls).toBe(2);
    const row = (await pool.query('SELECT calls, reserved_micros FROM probe_control WHERE space=$1', ['default'])).rows[0];
    expect(row.calls).toBe(2); expect(Number(row.reserved_micros)).toBe(0);
  } finally { await f.close(); }
});
