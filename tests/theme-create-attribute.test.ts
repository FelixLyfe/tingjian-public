import { randomUUID } from 'node:crypto';
import { beforeAll, beforeEach, afterAll, expect, test } from 'vitest';
import { createApp } from '../server/app';
import { migrateDatabase } from '../server/database';
import { config, credentials, pool, writeHeaders } from './helpers';

beforeAll(async () => { await migrateDatabase(pool); });
beforeEach(async () => { await pool.query('TRUNCATE feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, analyses'); });
afterAll(async () => { await pool.end(); });

async function signed(app: Awaited<ReturnType<typeof createApp>>) {
  const login = await app.inject({ method: 'POST', url: '/api/login', headers: writeHeaders, payload: credentials });
  return { ...writeHeaders, cookie: login.cookies.map(c => `${c.name}=${c.value}`).join('; ') };
}

test('creating a theme with attribution assigns the demand as 已归因 in one step', async () => {
  const app = await createApp(config, { mode: 'synthetic', async *read() { yield { recordId: 'create-attr', kind: 'complaint', content: '登录失败，需要帮助。', category: '其他', sourceStatus: null, occurredAt: 1000, updatedAt: 1000 }; } });
  try {
    const headers = await signed(app);
    await app.inject({ method: 'POST', url: '/api/sync', headers });
    const feedbackId = (await app.inject({ url: '/api/feedback', headers })).json().items[0].id;
    const demandId = randomUUID();
    expect((await app.inject({ method: 'POST', url: `/api/feedback/${feedbackId}/governance`, headers, payload: { operationId: randomUUID(), revision: 1, version: 0, reason: '', demand: { id: demandId, text: '登录失败', evidence: '登录失败', category: '账号与隐私', severity: 'P2', owner: 'demo-product', notes: '' } } })).statusCode).toBe(200);
    const operationId = randomUUID();
    const created = await app.inject({ method: 'POST', url: '/api/themes', headers, payload: { operationId, feedbackId, revision: 1, title: '登录可用性', hypothesis: '登录流程存在阻断', owner: 'demo-product', confirmed: true, attribution: { demandId, version: 1, reason: '' } } });
    expect(created.statusCode).toBe(200);
    const theme = created.json();
    expect(theme).toMatchObject({ title: '登录可用性', status: '已确认', demandCount: 1 });
    const governance = (await app.inject({ url: `/api/feedback/${feedbackId}/governance`, headers })).json();
    expect(governance).toMatchObject({ status: '已归因', demands: [{ id: demandId, status: '已归因', themeId: theme.id }] });
  } finally { await app.close(); }
});

test('failed attribution rolls back the theme create', async () => {
  const app = await createApp(config, { mode: 'synthetic', async *read() { yield { recordId: 'create-attr-fail', kind: 'complaint', content: '退款未到账。', category: '其他', sourceStatus: null, occurredAt: 2000, updatedAt: 2000 }; } });
  try {
    const headers = await signed(app);
    await app.inject({ method: 'POST', url: '/api/sync', headers });
    const feedbackId = (await app.inject({ url: '/api/feedback', headers })).json().items[0].id;
    const demandId = randomUUID();
    expect((await app.inject({ method: 'POST', url: `/api/feedback/${feedbackId}/governance`, headers, payload: { operationId: randomUUID(), revision: 1, version: 0, reason: '', demand: { id: demandId, text: '退款未到账', evidence: '退款未到账', category: '资金与结算', severity: 'P2', owner: 'demo-product', notes: '' } } })).statusCode).toBe(200);
    const failed = await app.inject({ method: 'POST', url: '/api/themes', headers, payload: { operationId: randomUUID(), feedbackId, revision: 1, title: '结算异常', hypothesis: '退款链路中断', owner: 'demo-product', confirmed: true, attribution: { demandId, version: 0, reason: '' } } });
    expect(failed.statusCode).toBe(409);
    expect((await app.inject({ url: '/api/themes', headers })).json()).toEqual([]);
    const governance = (await app.inject({ url: `/api/feedback/${feedbackId}/governance`, headers })).json();
    expect(governance).toMatchObject({ status: '待归因', demands: [{ id: demandId, status: '待归因', themeId: null }] });
  } finally { await app.close(); }
});

test('create with attribution is idempotent for the same operationId', async () => {
  const app = await createApp(config, { mode: 'synthetic', async *read() { yield { recordId: 'create-attr-idem', kind: 'suggestion', content: '希望补充审核说明。', category: '其他', sourceStatus: null, occurredAt: 3000, updatedAt: 3000 }; } });
  try {
    const headers = await signed(app);
    await app.inject({ method: 'POST', url: '/api/sync', headers });
    const feedbackId = (await app.inject({ url: '/api/feedback', headers })).json().items[0].id;
    const demandId = randomUUID();
    expect((await app.inject({ method: 'POST', url: `/api/feedback/${feedbackId}/governance`, headers, payload: { operationId: randomUUID(), revision: 1, version: 0, reason: '', demand: { id: demandId, text: '希望补充审核说明', evidence: '希望补充审核说明', category: '服务与沟通', severity: 'P3', owner: 'demo-product', notes: '' } } })).statusCode).toBe(200);
    const operationId = randomUUID();
    const payload = { operationId, feedbackId, revision: 1, title: '审核说明不清', hypothesis: '说明入口不足', owner: 'demo-product', confirmed: true as const, attribution: { demandId, version: 1, reason: '' } };
    const first = await app.inject({ method: 'POST', url: '/api/themes', headers, payload });
    const second = await app.inject({ method: 'POST', url: '/api/themes', headers, payload });
    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    expect(second.json().id).toBe(first.json().id);
    expect((await app.inject({ url: '/api/themes', headers })).json()).toHaveLength(1);
    const governance = (await app.inject({ url: `/api/feedback/${feedbackId}/governance`, headers })).json();
    expect(governance.demands[0]).toMatchObject({ themeId: first.json().id, status: '已归因' });
    expect(governance.audit.filter((a: { operationId: string }) => a.operationId === operationId)).toHaveLength(1);
  } finally { await app.close(); }
});
