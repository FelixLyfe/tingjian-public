import { randomUUID } from 'node:crypto';
import { beforeAll, afterAll, expect, test } from 'vitest';
import { createApp } from '../server/app';
import { migrateDatabase } from '../server/database';
import { config, credentials, pool, writeHeaders } from './helpers';
beforeAll(async () => { await migrateDatabase(pool); await pool.query('TRUNCATE feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, analyses'); });
afterAll(async () => { await pool.end(); });
test('improvement requires explicit plan acceptance before submission and never completes its theme', async () => {
  const app = await createApp(config, { mode: 'synthetic', async *read() { yield { recordId: 'themes', kind: 'complaint', content: '登录失败，无法登录。', category: '其他', sourceStatus: null, occurredAt: 1000, updatedAt: 1000 }; } });
  try {
    const login = await app.inject({ method: 'POST', url: '/api/login', headers: writeHeaders, payload: credentials });
    const headers = { ...writeHeaders, cookie: login.cookies.map(c => `${c.name}=${c.value}`).join('; ') };
    await app.inject({ method: 'POST', url: '/api/sync', headers });
    const feedbackId = (await app.inject({ url: '/api/feedback', headers })).json().items[0].id;
    const ids = [randomUUID(), randomUUID()];
    for (let i=0;i<2;i++) expect((await app.inject({ method: 'POST', url: `/api/feedback/${feedbackId}/governance`, headers, payload: { operationId: randomUUID(), revision: 1, version: i, reason: i ? '补录' : '', demand: { id: ids[i], text: i ? '无法登录' : '登录失败', evidence: i ? '无法登录' : '登录失败', category: '账号与隐私', severity: 'P2', owner: 'demo-product', notes: '' } } })).statusCode).toBe(200);
    const created = await app.inject({ method: 'POST', url: '/api/themes', headers, payload: { operationId: randomUUID(), feedbackId, revision: 1, title: '登录可用性', hypothesis: '登录流程存在阻断', owner: 'demo-product', confirmed: true } });
    expect(created.statusCode).toBe(200);
    const theme = created.json();
    const action = await app.inject({ method: 'POST', url: '/api/improvements', headers, payload: { operationId: randomUUID(), themes: [{ id: theme.id, version: theme.version }], title: '补充登录失败提示', description: '定位登录失败原因并增加提示', owner: 'demo-executor', plannedStart: 1000, expectedAt: 3000, verification: '使用合成登录失败场景核对提示' } });
    expect(action.statusCode).toBe(200);
    const item = action.json(); expect(item.status).toBe('计划中');
    const technicalLogin=await app.inject({method:'POST',url:'/api/login',headers:writeHeaders,payload:{username:'technical',password:'synthetic-technical-password'}});
    const technical={...writeHeaders,cookie:technicalLogin.cookies.map(c=>`${c.name}=${c.value}`).join('; ')};
    const premature = await app.inject({ method: 'POST', url: `/api/improvements/${item.id}/verification`, headers:technical, payload: { operationId: randomUUID(), version: 1, action: 'submit', verifier:'demo-triage',windowStart:2000,windowEnd:Date.now()+60000, releaseVersion: 'demo-v1', releasedAt: 2000, evidence: '演示检查记录', verification: '核对提示' } });
    expect(premature.statusCode).toBe(409);
    const started = await app.inject({ method: 'POST', url: `/api/improvements/${item.id}/transition`, headers:technical, payload: { operationId: randomUUID(), version: 1, action: 'confirm-plan', accepted: true } });
    expect(started.json()).toMatchObject({ version: 2, status: '执行中' });
    expect((await app.inject({ url: `/api/themes/${theme.id}`, headers })).json().status).toBe('处理中');
    const submitted = await app.inject({ method: 'POST', url: `/api/improvements/${item.id}/verification`, headers:technical, payload: { operationId: randomUUID(), version: 2, action: 'submit', verifier:'demo-triage',windowStart:2000,windowEnd:Date.now()+60000, releaseVersion: 'demo-v1', releasedAt: 2000, evidence: '演示检查记录', verification: '核对提示' } });
    expect(submitted.json()).toMatchObject({ version: 3, status: '待验证' });
    expect((await app.inject({ url: `/api/improvements/${item.id}`, headers })).json().audit).toHaveLength(3);
    await app.inject({ method: 'DELETE', url: `/api/feedback/${feedbackId}`, headers, payload: { confirmation: '清除此反馈', revision: 1 } });
    expect((await app.inject({ url: `/api/improvements/${item.id}`, headers })).statusCode).toBe(404);
  } finally { await app.close(); }
});
