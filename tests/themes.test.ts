import { randomUUID } from 'node:crypto';
import { beforeAll, afterAll, expect, test } from 'vitest';
import { createApp } from '../server/app';
import { migrateDatabase } from '../server/database';
import { config, credentials, pool, writeHeaders } from './helpers';
beforeAll(async () => { await migrateDatabase(pool); await pool.query('TRUNCATE feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, analyses'); });
afterAll(async () => { await pool.end(); });
test('confirmed theme receives each assigned demand; attribution finishes only after every demand is associated', async () => {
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
    for (let i=0;i<2;i++) {
      const linked = await app.inject({ method: 'POST', url: `/api/feedback/${feedbackId}/attribution`, headers, payload: { operationId: randomUUID(), revision: 1, version: 2+i, reason: '', demandId: ids[i], themeId: theme.id, themeVersion: theme.version } });
      expect(linked.statusCode).toBe(200);
      expect(linked.json().status).toBe(i ? '已归因' : '待归因');
    }
    const detail = await app.inject({ url: `/api/themes/${theme.id}`, headers });
    expect(detail.json()).toMatchObject({ feedbackCount: 1, demandCount: 2, status: '已确认' });
    await app.inject({ method: 'DELETE', url: `/api/feedback/${feedbackId}`, headers, payload: { confirmation: '清除此反馈', revision: 1 } });
    expect((await app.inject({ url: `/api/themes/${theme.id}`, headers })).statusCode).toBe(404);
  } finally { await app.close(); }
});
