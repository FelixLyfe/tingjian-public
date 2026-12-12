import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { createApp } from '../server/app.js';
import { migrateDatabase } from '../server/database.js';
import { config, credentials, pool, writeHeaders } from './helpers.js';

beforeAll(async () => { await migrateDatabase(pool); await pool.query('TRUNCATE feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, analyses'); });
afterAll(async () => { await pool.end(); });
const source = { mode: 'synthetic' as const, async *read() { yield { recordId: 'two-demands', kind: 'complaint', content: '登录失败，退款未到账。', category: '其他', sourceStatus: null, occurredAt: 1000, updatedAt: 1000 }; } };
async function signed(app: Awaited<ReturnType<typeof createApp>>) {
  const login = await app.inject({ method: 'POST', url: '/api/login', headers: writeHeaders, payload: credentials });
  return { ...writeHeaders, cookie: login.cookies.map(c => `${c.name}=${c.value}`).join('; ') };
}
test('operator identifies and assigns separate demands without finishing the whole feedback, then reads them after restart', async () => {
  let app = await createApp(config, source);
  try {
    let headers = await signed(app);
    await app.inject({ method: 'POST', url: '/api/sync', headers });
    const id = (await app.inject({ url: '/api/feedback', headers })).json().items[0].id;
    const initial = await app.inject({ url: `/api/feedback/${id}/governance`, headers });
    expect(initial.statusCode).toBe(200);
    expect(initial.json()).toMatchObject({ version: 0, demands: [] });
    const first = { operationId: randomUUID(), revision: 1, version: 0, reason: '', demand: { id: randomUUID(), text: '登录失败', evidence: '登录失败', category: '账号与隐私', severity: 'P1', owner: 'demo-triage', notes: '' } };
    const saved = await app.inject({ method: 'POST', url: `/api/feedback/${id}/governance`, headers, payload: first });
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toMatchObject({ version: 1, status: '待归因', severity: 'P1' });
    const second = { operationId: randomUUID(), revision: 1, version: 1, reason: '补录遗漏诉求', demand: { id: randomUUID(), text: '退款未到账', evidence: '退款未到账', category: null, severity: null, owner: null, notes: '' } };
    const added = await app.inject({ method: 'POST', url: `/api/feedback/${id}/governance`, headers, payload: second });
    expect(added.statusCode).toBe(200);
    expect(added.json()).toMatchObject({ version: 2, status: '待处理', demands: [{ status: '待归因', firstAssignedAt: expect.any(Number) }, { status: '待处理', firstAssignedAt: null }] });
    expect((await app.inject({ url: '/api/feedback', headers })).json()).toMatchObject({ total: 1, counts: { '待处理': 1 } });
    await app.close(); app = await createApp(config, source); headers = await signed(app);
    const restored = (await app.inject({ url: `/api/feedback/${id}/governance`, headers })).json();
    expect(restored.demands.map((d: { text: string }) => d.text)).toEqual(['登录失败', '退款未到账']);
    expect(restored.audit).toHaveLength(2);
  } finally { await app.close(); }
});

test('correction removes obsolete demand text and notes, stale windows conflict, and deletion clears derived reads', async () => {
  let content = '登录失败，退款未到账。'; let updatedAt = 1000;
  const app = await createApp(config, { mode: 'synthetic', revisionOrder: 'monotonic-time', async *read() { yield { recordId: 'correction', kind: 'complaint', content, category: '其他', sourceStatus: null, occurredAt: 2000, updatedAt }; } });
  try {
    const headers = await signed(app);
    await app.inject({ method: 'POST', url: '/api/sync', headers });
    const id = (await app.inject({ url: '/api/feedback', headers })).json().items[0].id;
    const payload = { operationId: randomUUID(), revision: 1, version: 0, reason: '', demand: { id: randomUUID(), text: '退款未到账', evidence: '退款未到账', category: '资金与结算', severity: 'P2', owner: 'demo-triage', notes: '退款未到账，待核对' } };
    const result = await app.inject({ method: 'POST', url: `/api/feedback/${id}/governance`, headers, payload });
    expect(result.statusCode).toBe(200);
    const firstTime = result.json().demands[0].firstAssignedAt;
    const repeated = await app.inject({ method: 'POST', url: `/api/feedback/${id}/governance`, headers, payload });
    expect(repeated.json().audit).toHaveLength(1);
    const reassigned = await app.inject({ method: 'POST', url: `/api/feedback/${id}/governance`, headers, payload: { ...payload, operationId: randomUUID(), version: 1, reason: '演示交接', demand: { ...payload.demand, owner: 'demo-product' } } });
    expect(reassigned.json().demands[0].firstAssignedAt).toBe(firstTime);
    const unassigned = await app.inject({ method: 'POST', url: `/api/feedback/${id}/governance`, headers, payload: { ...payload, operationId: randomUUID(), version: 2, reason: '收回负责人', demand: { ...payload.demand, owner: null } } });
    expect(unassigned.json()).toMatchObject({ status: '待处理', demands: [{ owner: null, status: '待处理' }] });
    const restoredOwner = await app.inject({ method: 'POST', url: `/api/feedback/${id}/governance`, headers, payload: { ...payload, operationId: randomUUID(), version: 3, reason: '恢复负责人', demand: { ...payload.demand, owner: 'demo-product' } } });
    expect(restoredOwner.statusCode).toBe(200);
    await pool.query("UPDATE feedback_governance SET value = jsonb_set(value, '{demands,0,themeId}', to_jsonb($2::text)) WHERE feedback_id = $1", [id, randomUUID()]);
    content = '退款已到账，需要登录帮助。'; updatedAt = 2000;
    await app.inject({ method: 'POST', url: '/api/sync', headers });
    const corrected = await app.inject({ url: `/api/feedback/${id}/governance`, headers });
    expect(corrected.json()).toMatchObject({ revision: 2, status: '待处理', demands: [{ text: '', evidence: '', notes: '', themeId: null, needsReview: true, owner: 'demo-product' }] });
    expect(corrected.body).not.toContain('退款未到账');
    expect((await app.inject({ method: 'POST', url: `/api/feedback/${id}/governance`, headers, payload: { ...payload, operationId: randomUUID() } })).statusCode).toBe(409);
    await app.inject({ method: 'DELETE', url: `/api/feedback/${id}`, headers, payload: { confirmation: '清除此反馈', revision: 2 } });
    expect((await app.inject({ url: `/api/feedback/${id}/governance`, headers })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: `/api/feedback/${id}/governance`, headers, payload })).statusCode).toBe(404);
  } finally { await app.close(); }
});

test('governance rejects forged permission, missing triage, foreign targets and sensitive or invented evidence', async () => {
  const app = await createApp({ ...config, space: 'governance-permissions' }, source);
  const denied = await createApp({ ...config, space: 'governance-permissions', governanceEnabled: false }, source);
  const foreign = await createApp({ ...config, space: 'another-space' }, source);
  try {
    const headers = await signed(app);
    await app.inject({ method: 'POST', url: '/api/sync', headers });
    const id = (await app.inject({ url: '/api/feedback', headers })).json().items[0].id;
    const payload = { operationId: randomUUID(), revision: 1, version: 0, reason: '', demand: { id: randomUUID(), text: '登录失败', evidence: '登录失败', category: null, severity: null, owner: null, notes: '' } };
    expect((await app.inject({ url: `/api/feedback/${id}/governance` })).statusCode).toBe(401);
    expect((await denied.inject({ method: 'POST', url: `/api/feedback/${id}/governance`, headers: { ...await signed(denied), 'x-role': 'admin' }, payload })).statusCode).toBe(403);
    expect((await foreign.inject({ url: `/api/feedback/${id}/governance`, headers: await signed(foreign) })).statusCode).toBe(404);
    for (const changes of [{ owner: 'demo-product' }, { evidence: '编造依据' }, { notes: '电话 13' + '0'.repeat(9) }]) {
      expect((await app.inject({ method: 'POST', url: `/api/feedback/${id}/governance`, headers, payload: { ...payload, demand: { ...payload.demand, ...changes } } })).statusCode).toBe(400);
    }
    expect((await app.inject({ url: `/api/feedback/${id}/governance`, headers })).json()).toMatchObject({ version: 0, demands: [] });
  } finally { await app.close(); await denied.close(); await foreign.close(); }
});

test('category and severity without an owner stay in 待处理, and a legacy 待分配 record upgrades without losing the judgment', async () => {
  const app = await createApp(config, { mode: 'synthetic', async *read() { yield { recordId: 'judgment-gap', kind: 'complaint', content: '希望补充审核说明。', category: '其他', sourceStatus: null, occurredAt: 3000, updatedAt: 3000 }; } });
  try {
    const headers = await signed(app);
    await app.inject({ method: 'POST', url: '/api/sync', headers });
    const id = (await app.inject({ url: '/api/feedback?q=' + encodeURIComponent('审核说明'), headers })).json().items[0].id;
    const themeId = randomUUID();
    const saved = await app.inject({ method: 'POST', url: `/api/feedback/${id}/governance`, headers, payload: { operationId: randomUUID(), revision: 1, version: 0, reason: '', demand: { id: randomUUID(), text: '希望补充审核说明', evidence: '希望补充审核说明', category: '服务与沟通', severity: 'P3', owner: null, notes: '' } } });
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toMatchObject({ status: '待处理', demands: [{ status: '待处理', category: '服务与沟通', severity: 'P3', owner: null }] });
    expect((await app.inject({ method: 'POST', url: `/api/feedback/${id}/attribution`, headers, payload: { operationId: randomUUID(), revision: 1, version: 1, reason: '', demandId: saved.json().demands[0].id, themeId, themeVersion: 1 } })).statusCode).toBe(400);
    await pool.query("UPDATE feedback SET status = '待分配' WHERE id = $1", [id]);
    await pool.query("UPDATE feedback_governance SET value = jsonb_set(jsonb_set(jsonb_set(value, '{status}', '\"待分配\"'), '{demands,0,status}', '\"待分诊\"'), '{demands,0,themeId}', to_jsonb($2::text)) WHERE feedback_id = $1", [id, themeId]);
    for (const statement of readFileSync('migrations/0013_feedback_status.sql', 'utf8').split('--> statement-breakpoint')) await pool.query(statement);
    const upgraded = await app.inject({ url: `/api/feedback/${id}/governance`, headers });
    expect(upgraded.statusCode).toBe(200);
    expect(upgraded.json()).toMatchObject({ status: '待处理', demands: [{ status: '待处理', category: '服务与沟通', severity: 'P3', owner: null, themeId }] });
    expect((await app.inject({ url: '/api/feedback/' + id, headers })).json().status).toBe('待处理');
  } finally { await app.close(); }
});

test('source correction of a feedback with no saved demands stays 待处理 and does not mark it for review', async () => {
  let content = '仅有来源正文，尚未识别诉求。'; let updatedAt = 5000;
  const app = await createApp(config, { mode: 'synthetic', revisionOrder: 'monotonic-time', async *read() { yield { recordId: 'no-demands', kind: 'suggestion', content, category: '其他', sourceStatus: null, occurredAt: 5000, updatedAt }; } });
  try {
    const headers = await signed(app);
    await app.inject({ method: 'POST', url: '/api/sync', headers });
    const id = (await app.inject({ url: '/api/feedback', headers })).json().items.find((item: { recordId: string }) => item.recordId === 'no-demands').id;
    content = '来源正文已更正，仍然没有诉求。'; updatedAt = 6000;
    await app.inject({ method: 'POST', url: '/api/sync', headers });
    expect((await app.inject({ url: `/api/feedback/${id}`, headers })).json()).toMatchObject({ status: '待处理', needsReview: false, revision: 2 });
  } finally { await app.close(); }
});
