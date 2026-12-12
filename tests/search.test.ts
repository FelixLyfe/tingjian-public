import { afterAll, beforeAll, expect, test } from 'vitest';
import { createApp } from '../server/app.js';
import { migrateDatabase } from '../server/database.js';
import { config, credentials, pool, writeHeaders } from './helpers.js';

beforeAll(async () => { await migrateDatabase(pool); await pool.query('TRUNCATE feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, analyses'); });
afterAll(async () => { await pool.end(); });
test('authorized search combines literal keywords with internal status and stable source ordering', async () => {
  const app = await createApp(config, { mode: 'synthetic', async *read() {
    for (const recordId of ['b', 'a', 'c']) yield { recordId, kind: 'complaint', content: recordId === 'c' ? '支付说明 100%' : '审核规则说明', category: '其他', sourceStatus: 'CLOSED', occurredAt: 1000, updatedAt: 1000 };
  } });
  try {
    const login = await app.inject({ method: 'POST', url: '/api/login', headers: writeHeaders, payload: credentials });
    const headers = { ...writeHeaders, cookie: login.cookies.map(c => `${c.name}=${c.value}`).join('; ') };
    await app.inject({ method: 'POST', url: '/api/sync', headers });
    // Fixture arrangement for a future manual state; there is deliberately no editor endpoint.
    await pool.query("UPDATE feedback SET status = '已归因' WHERE record_id = 'b'");
    const search = await app.inject({ url: '/api/feedback?q=' + encodeURIComponent('审核'), headers });
    expect(search.json().items.map((row: { recordId: string }) => row.recordId)).toEqual(['a', 'b']);
    expect(search.json()).toMatchObject({ total: 2, counts: { '全部': 2, '待处理': 1, '已归因': 1 } });
    expect((await app.inject({ url: '/api/feedback?status=' + encodeURIComponent('待分诊'), headers })).statusCode).toBe(400);
    expect((await app.inject({ url: '/api/feedback?status=' + encodeURIComponent('待分配'), headers })).statusCode).toBe(400);
    const filtered = await app.inject({ url: '/api/feedback?q=' + encodeURIComponent('审核') + '&status=' + encodeURIComponent('已归因'), headers });
    expect(filtered.json().items.map((row: { recordId: string }) => row.recordId)).toEqual(['b']);
    expect(filtered.json().total).toBe(1);
    expect((await app.inject({ url: '/api/feedback?q=%25', headers })).json().items.map((row: { recordId: string }) => row.recordId)).toEqual(['c']);
    expect((await app.inject({ url: '/api/feedback?space=foreign', headers })).statusCode).toBe(400);
    expect((await app.inject({ url: '/api/feedback?q=anything' })).statusCode).toBe(401);
    expect((await app.inject({ url: '/api/feedback?status=CLOSED', headers })).statusCode).toBe(400);
  } finally { await app.close(); }
});
