import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { migrateDatabase } from '../server/database.js';
import { config, pool } from './helpers.js';

beforeAll(async () => { await migrateDatabase(pool); });
beforeEach(async () => { await pool.query('TRUNCATE feedback, source_state, deleted_feedback, probe_control, feedback_governance, themes, improvements, analyses'); });
afterAll(async () => { await pool.end(); });
function runProbe(baseURL: string, extra: Record<string, string> = {}, args = ['synthetic']) {
  return new Promise<{ code: number | null; report: Record<string, unknown>; output: string }>((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', 'scripts/model-probe.ts', ...args], { env: { PATH: process.env.PATH, DEFAULT_SPACE_ID: config.space,
      DATABASE_URL: config.databaseUrl, MODEL_BASE_URL: baseURL, MODEL_API_KEY: 'synthetic-provider-key', MODEL_ID: 'synthetic-model-v1',
      MODEL_TERMS_CONFIRMED: 'true', MODEL_INPUT_PRICE_USD_PER_MILLION: '1', MODEL_OUTPUT_PRICE_USD_PER_MILLION: '1', MODEL_BUDGET_USD: '1', MODEL_MAX_CALLS: '1', ...extra } });
    let output = ''; child.stdout.on('data', data => { output += data; }); child.stderr.on('data', data => { output += data; }); child.on('error', reject);
    child.on('close', code => { let report = {}; try { report = JSON.parse(output); } catch {} resolve({ code, report, output }); });
  });
}
test('controlled command uses the provider, reports metadata only and enforces durable call quota', async () => {
  let calls = 0; let requestBody: Record<string, unknown> = {};
  const server = createServer(async (request, response) => {
    calls++; let body = ''; for await (const part of request) body += part; requestBody = JSON.parse(body);
    response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify({ id: 'synthetic', object: 'chat.completion', created: 1, model: 'synthetic-model-v1', choices: [{ index: 0, message: { role: 'assistant', content: 'do-not-log-model-output' }, finish_reason: 'stop' }], usage: { prompt_tokens: 20, completion_tokens: 4, total_tokens: 24 } }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('test address unavailable');
  const base = `http://127.0.0.1:${address.port}/v1`;
  try {
    const result = await runProbe(base);
    expect(result.report).toMatchObject({ status: 'success', inputClass: 'synthetic', model: 'synthetic-model-v1', usage: { inputTokens: 20, outputTokens: 4 } });
    expect(result.output).not.toContain('do-not-log-model-output'); expect(result.output).not.toContain('synthetic-provider-key');
    expect(requestBody).toMatchObject({ store: false, max_tokens: 128 }); expect(requestBody.tools).toBeUndefined();
    expect((await runProbe(base)).report.status).toBe('quota_exceeded'); expect(calls).toBe(1);
  } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
});

test('provider authentication failure is sanitized, is not retried, and leaves feedback readable', async () => {
  let calls = 0;
  const server = createServer((_request, response) => { calls++; response.writeHead(401, { 'Content-Type': 'application/json' }); response.end(JSON.stringify({ error: { message: 'private-model-body-and-key', type: 'authentication_error' } })); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('test address unavailable');
  const { createApp } = await import('../server/app.js'); const { credentials, writeHeaders } = await import('./helpers.js');
  const app = await createApp(config);
  try {
    const login = await app.inject({ method: 'POST', url: '/api/login', headers: writeHeaders, payload: credentials });
    const headers = { ...writeHeaders, cookie: login.cookies.map(c => `${c.name}=${c.value}`).join('; ') };
    await app.inject({ method: 'POST', url: '/api/sync', headers });
    const result = await runProbe(`http://127.0.0.1:${address.port}/v1`);
    expect(result.report.status).toBe('authentication_failed'); expect(calls).toBe(1); expect(result.output).not.toContain('private-model-body-and-key');
    expect((await app.inject({ url: '/api/feedback', headers })).json().total).toBe(1);
  } finally { await app.close(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
});

test('probe times out after twenty seconds with no retry', async () => {
  let calls = 0;
  const server = createServer(() => { calls++; });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('test address unavailable');
  try {
    const result = await runProbe(`http://127.0.0.1:${address.port}/v1`);
    expect(result.report.status).toBe('timeout'); expect(calls).toBe(1);
    expect(result.report.durationMs).toBeGreaterThanOrEqual(20000); expect(result.report.durationMs).toBeLessThan(23000);
  } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
}, 30000);

test('stopping a source aborts an active feedback probe and prevents new requests', async () => {
  let entered!: () => void; const waiting = new Promise<void>(resolve => { entered = resolve; }); let calls = 0;
  const server = createServer(() => { calls++; entered(); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('test address unavailable');
  const { createApp } = await import('../server/app.js'); const { credentials, writeHeaders } = await import('./helpers.js');
  const app = await createApp(config, { mode: 'snapshot', expiresAt: Date.now() + 60000, async *read() { yield { recordId: 'approved-synthetic-fixture', kind: 'suggestion', content: '独立合成的获准路径验证', category: '其他', sourceStatus: null, occurredAt: 1000, updatedAt: 1000 }; } });
  try {
    const login = await app.inject({ method: 'POST', url: '/api/login', headers: writeHeaders, payload: credentials });
    const headers = { ...writeHeaders, cookie: login.cookies.map(c => `${c.name}=${c.value}`).join('; ') };
    await app.inject({ method: 'POST', url: '/api/sync', headers });
    const [item] = (await app.inject({ url: '/api/feedback', headers })).json().items;
    const base = `http://127.0.0.1:${address.port}/v1`; const extra = { MODEL_ALLOW_FEEDBACK: 'true', MODEL_MAX_CALLS: '3' };
    const running = runProbe(base, extra, ['feedback', item.id]); await waiting;
    expect((await runProbe(base, extra, ['feedback', item.id])).report.status).toBe('busy');
    await app.inject({ method: 'POST', url: '/api/source/stop', headers });
    expect((await running).report.status).toBe('invalidated');
    expect((await runProbe(base, extra, ['feedback', item.id])).report.status).toBe('not_allowed');
    expect(calls).toBe(1);
  } finally { await app.close(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
});

test('a source correction invalidates a running probe and discards its delayed response', async () => {
  let entered!: () => void; const waiting = new Promise<void>(resolve => { entered = resolve; });
  const server = createServer(() => { entered(); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('test address unavailable');
  const { createApp } = await import('../server/app.js'); const { credentials, writeHeaders } = await import('./helpers.js');
  let updatedAt = 1000;
  const app = await createApp(config, { mode: 'snapshot', revisionOrder: 'monotonic-time', expiresAt: Date.now() + 60000, async *read() { yield { recordId: 'changing-fixture', kind: 'suggestion', content: updatedAt === 1000 ? '原有合成正文' : '更正后的合成正文', category: '其他', sourceStatus: null, occurredAt: 1000, updatedAt }; } });
  try {
    const login = await app.inject({ method: 'POST', url: '/api/login', headers: writeHeaders, payload: credentials });
    const headers = { ...writeHeaders, cookie: login.cookies.map(c => `${c.name}=${c.value}`).join('; ') };
    await app.inject({ method: 'POST', url: '/api/sync', headers });
    const [item] = (await app.inject({ url: '/api/feedback', headers })).json().items;
    const running = runProbe(`http://127.0.0.1:${address.port}/v1`, { MODEL_ALLOW_FEEDBACK: 'true' }, ['feedback', item.id]); await waiting;
    updatedAt = 2000; await app.inject({ method: 'POST', url: '/api/sync', headers });
    const result = await running;
    expect(result.report).toMatchObject({ status: 'invalidated', usage: null });
    expect(result.output).not.toContain('原有合成正文');
    expect((await app.inject({ url: '/api/feedback/' + item.id, headers })).json()).toMatchObject({ content: '更正后的合成正文', revision: 2 });
  } finally { await app.close(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
});

test('configuration failures keep requested model metadata without falsely claiming synthetic input', async () => {
  const result = await runProbe('http://127.0.0.1:1/v1', { MODEL_TERMS_CONFIRMED: 'false' }, ['feedback', '00000000-0000-4000-8000-000000000001']);
  expect(result.report).toMatchObject({ inputClass: 'unknown', model: 'synthetic-model-v1', status: 'configuration_missing' });
});

test('waiting on a source lock does not let a second command bypass the active model limit', async () => {
  await pool.query("INSERT INTO source_state(space) VALUES ('default') ON CONFLICT DO NOTHING");
  const blocker = await pool.connect(); await blocker.query('BEGIN'); await blocker.query("SELECT space FROM source_state WHERE space = 'default' FOR UPDATE");
  let entered!: () => void; const waiting = new Promise<void>(resolve => { entered = resolve; }); let calls = 0;
  const server = createServer(() => { calls++; entered(); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('test address unavailable');
  const base = `http://127.0.0.1:${address.port}/v1`;
  try {
    const first = runProbe(base, { MODEL_MAX_CALLS: '3' });
    await new Promise(resolve => setTimeout(resolve, 10000)); await blocker.query('COMMIT'); await waiting;
    await new Promise(resolve => setTimeout(resolve, 16000));
    const second = await runProbe(base, { MODEL_MAX_CALLS: '3' });
    const ended = await first;
    expect(second.report.status).toBe('busy'); expect(ended.report.status).toBe('timeout'); expect(calls).toBe(1);
  } finally { await blocker.query('ROLLBACK'); blocker.release(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
}, 55000);
