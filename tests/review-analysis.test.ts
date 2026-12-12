import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { beforeEach, afterAll, expect, test } from 'vitest';
import { createApp } from '../server/app';
import { migrateDatabase } from '../server/database';
import { config, credentials, pool, writeHeaders } from './helpers';

beforeEach(async () => {
  await migrateDatabase(pool);
  await pool.query('TRUNCATE feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, probe_control, analyses');
});
afterAll(async () => pool.end());
async function fixture(maxCalls = 5, budget = 1) {
  let calls = 0;
  const provider = createServer(async (req, res) => {
    calls++; for await (const _ of req) { /* Consume synthetic input. */ }
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ id: 'synthetic', object: 'chat.completion', created: 1, model: 'synthetic-model', choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify({ summary: '登录失败，退款未到账', demands: [{ text: '登录失败', category: '账号与隐私', evidence: '登录失败' }, { text: '退款未到账', category: '资金与结算', evidence: '退款未到账' }], overflow: false }) }, finish_reason: 'stop' }], usage: { prompt_tokens: 20, completion_tokens: 40, total_tokens: 60 } }));
  });
  await new Promise<void>(resolve => provider.listen(0, '127.0.0.1', resolve));
  const address = provider.address(); if (!address || typeof address === 'string') throw Error('No address');
  const app = await createApp({ ...config, modelSettings: { DATABASE_URL: config.databaseUrl!, MODEL_BASE_URL: `http://127.0.0.1:${address.port}/v1`, MODEL_ID: 'synthetic-model', MODEL_API_KEY: 'synthetic-key', MODEL_TERMS_CONFIRMED: 'true', MODEL_MAX_CALLS: maxCalls, MODEL_INPUT_PRICE_USD_PER_MILLION: 1, MODEL_OUTPUT_PRICE_USD_PER_MILLION: 1, MODEL_BUDGET_USD: budget } }, { mode: 'synthetic', async *read() { yield { recordId: 'review-ai', kind: 'complaint', content: '登录失败，退款未到账。', category: '其他', sourceStatus: null, occurredAt: 1000, updatedAt: 1000 }; } });
  const signed = await app.inject({ method: 'POST', url: '/api/login', headers: writeHeaders, payload: credentials });
  const headers = { ...writeHeaders, cookie: signed.cookies.map(c => `${c.name}=${c.value}`).join('; ') };
  await app.inject({ method: 'POST', url: '/api/sync', headers });
  const id = (await app.inject({ url: '/api/feedback', headers })).json().items[0].id;
  return { app, headers, id, calls: () => calls, close: async () => { await app.close(); provider.closeAllConnections(); await new Promise<void>(resolve => provider.close(() => resolve())); } };
}

test('AI adoption enforces the same triage and additional-demand rules as manual saving', async () => {
  const f = await fixture();
  try {
    const url = `/api/feedback/${f.id}`;
    const demand = { id: randomUUID(), text: '登录失败', evidence: '登录失败', category: '账号与隐私', severity: 'P2', owner: 'demo-product', notes: '' };
    const saved = await f.app.inject({ method: 'POST', url: `${url}/governance`, headers: f.headers, payload: { operationId: randomUUID(), revision: 1, version: 0, reason: '', demand } });
    expect(saved.statusCode).toBe(200);
    const analysis = await f.app.inject({ method: 'POST', url: `${url}/analysis`, headers: f.headers, payload: { operationId: randomUUID(), revision: 1 } });
    expect(analysis.json().status).toBe('valid');
    const confirm = { operationId: randomUUID(), revision: 1, version: 1, reason: '', analysisId: analysis.json().id, suggestion: 0, decision: 'adopt', targetId: demand.id, category: null };
    expect((await f.app.inject({ method: 'POST', url: `${url}/governance`, headers: f.headers, payload: { operationId: randomUUID(), revision: 1, version: 1, reason: '', demand: { ...demand, category: null } } })).statusCode).toBe(400);
    expect((await f.app.inject({ method: 'POST', url: `${url}/analysis/confirm`, headers: f.headers, payload: confirm })).statusCode).toBe(400);
    const additional = { operationId: randomUUID(), revision: 1, version: 1, reason: '', analysisId: analysis.json().id, suggestion: 1, decision: 'adopt', category: '资金与结算' };
    expect((await f.app.inject({ method: 'POST', url: `${url}/analysis/confirm`, headers: f.headers, payload: additional })).statusCode).toBe(400);
    expect((await f.app.inject({ url: `${url}/governance`, headers: f.headers })).json()).toMatchObject({ version: 1, demands: [{ ...demand, status: '待归因' }], decisions: [] });
    const accepted = await f.app.inject({ method: 'POST', url: `${url}/analysis/confirm`, headers: f.headers, payload: { ...additional, reason: '补录原反馈中的退款诉求' } });
    expect(accepted.statusCode).toBe(200);
    expect(accepted.json().demands).toHaveLength(2);
    expect(accepted.json().demands[0]).toMatchObject(demand);
    expect(accepted.json().demands[1]).toMatchObject({ severity: null, owner: null, themeId: null, status: '待处理' });
    expect(accepted.json().audit.at(-1).reason).toBe('补录原反馈中的退款诉求');
  } finally { await f.close(); }
});

test.each([{ name: 'call count', maxCalls: 1, budget: 1 }, { name: 'budget', maxCalls: 5, budget: 0.02 }])('analysis advertises exhausted $name and keeps cached suggestions and manual processing available', async ({ maxCalls, budget }) => {
  const f = await fixture(maxCalls, budget);
  try {
    const url = `/api/feedback/${f.id}/analysis`;
    const input = { operationId: randomUUID(), revision: 1, rerun: false };
    const first = await f.app.inject({ method: 'POST', url, headers: f.headers, payload: input });
    expect(first.json()).toMatchObject({ status: 'valid', canAnalyze: false, calls: 1 });
    expect((await f.app.inject({ url, headers: f.headers })).json()).toMatchObject({ status: 'valid', canAnalyze: false, reason: '模型调用次数或费用额度不足' });
    expect((await f.app.inject({ method: 'POST', url, headers: f.headers, payload: input })).json().id).toBe(first.json().id);
    expect((await f.app.inject({ method: 'POST', url, headers: f.headers, payload: { ...input, operationId: randomUUID(), rerun: true } })).statusCode).toBe(429);
    expect(f.calls()).toBe(1);
    const saved = await f.app.inject({ method: 'POST', url: `/api/feedback/${f.id}/governance`, headers: f.headers, payload: { operationId: randomUUID(), revision: 1, version: 0, reason: '', demand: { id: randomUUID(), text: '登录失败', evidence: '登录失败', category: '账号与隐私', severity: 'P2', owner: 'demo-product', notes: '' } } });
    expect(saved.statusCode).toBe(200);
  } finally { await f.close(); }
});
