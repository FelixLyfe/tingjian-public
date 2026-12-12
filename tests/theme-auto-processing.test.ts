import { randomUUID } from 'node:crypto';
import { beforeEach, afterAll, expect, test } from 'vitest';
import { createApp } from '../server/app';
import { migrateDatabase } from '../server/database';
import { pool } from './helpers';
import { dayConfig, daySource, actionFixture, sign } from './day-three-helpers';
beforeEach(async () => { await migrateDatabase(pool); await pool.query('TRUNCATE feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, analyses, probe_control'); });
afterAll(() => pool.end());

test('confirm-plan moves linked confirmed themes to processing with an audit entry', async () => {
  const app = await createApp(dayConfig, daySource);
  try {
    const product = await sign(app, 0), executor = await sign(app, 1);
    await app.inject({ method: 'POST', url: '/api/sync', headers: product });
    const feedback = (await app.inject({ url: '/api/feedback', headers: product })).json().items[0];
    const theme = (await app.inject({ method: 'POST', url: '/api/themes', headers: product, payload: { operationId: randomUUID(), feedbackId: feedback.id, revision: 1, title: '登录可用性', hypothesis: '登录流程存在阻断', owner: 'demo-product', confirmed: true } })).json();
    expect(theme.status).toBe('已确认');
    const item = (await app.inject({ method: 'POST', url: '/api/improvements', headers: product, payload: { operationId: randomUUID(), themes: [{ id: theme.id, version: 1 }], title: '补充登录提示', description: '核对登录失败提示', owner: 'demo-executor', plannedStart: 1000, expectedAt: 2000, verification: '检查合成登录场景' } })).json();
    const op = randomUUID();
    const started = await app.inject({ method: 'POST', url: `/api/improvements/${item.id}/transition`, headers: executor, payload: { operationId: op, version: 1, action: 'confirm-plan', accepted: true } });
    expect(started.statusCode).toBe(200);
    expect(started.json()).toMatchObject({ status: '执行中', version: 2 });
    const after = (await app.inject({ url: `/api/themes/${theme.id}`, headers: product })).json();
    expect(after).toMatchObject({ status: '处理中', version: 2 });
    expect(after.audit.at(-1)).toMatchObject({ operationId: op, actor: 'demo-executor', action: `改进项 ${item.id} 开始执行，主题转为处理中`, reason: '', changes: { status: ['已确认', '处理中'] } });
    const replay = await app.inject({ method: 'POST', url: `/api/improvements/${item.id}/transition`, headers: executor, payload: { operationId: op, version: 1, action: 'confirm-plan', accepted: true } });
    expect(replay.statusCode).toBe(200);
    expect((await app.inject({ url: `/api/themes/${theme.id}`, headers: product })).json().audit).toHaveLength(after.audit.length);
  } finally { await app.close(); }
});

test('confirm-plan advances every linked confirmed theme and leaves later statuses untouched', async () => {
  const app = await createApp(dayConfig, daySource);
  try {
    const product = await sign(app, 0), executor = await sign(app, 1);
    await app.inject({ method: 'POST', url: '/api/sync', headers: product });
    const feedback = (await app.inject({ url: '/api/feedback', headers: product })).json().items[0];
    const a = (await app.inject({ method: 'POST', url: '/api/themes', headers: product, payload: { operationId: randomUUID(), feedbackId: feedback.id, revision: 1, title: '主题甲', hypothesis: '假设甲', owner: 'demo-product', confirmed: true } })).json();
    const b = (await app.inject({ method: 'POST', url: '/api/themes', headers: product, payload: { operationId: randomUUID(), feedbackId: feedback.id, revision: 1, title: '主题乙', hypothesis: '假设乙', owner: 'demo-product', confirmed: true } })).json();
    const c = (await app.inject({ method: 'POST', url: '/api/themes', headers: product, payload: { operationId: randomUUID(), feedbackId: feedback.id, revision: 1, title: '主题丙', hypothesis: '假设丙', owner: 'demo-product', confirmed: true } })).json();
    const first = (await app.inject({ method: 'POST', url: '/api/improvements', headers: product, payload: { operationId: randomUUID(), themes: [{ id: c.id, version: 1 }], title: '先推进丙', description: '合成描述', owner: 'demo-executor', plannedStart: 1000, expectedAt: 2000, verification: '合成核对' } })).json();
    expect((await app.inject({ method: 'POST', url: `/api/improvements/${first.id}/transition`, headers: executor, payload: { operationId: randomUUID(), version: 1, action: 'confirm-plan', accepted: true } })).statusCode).toBe(200);
    expect((await app.inject({ url: `/api/themes/${c.id}`, headers: product })).json().status).toBe('处理中');
    await pool.query("UPDATE themes SET value = jsonb_set(value, '{status}', '\"待验证\"') WHERE id=$1", [c.id]);
    const multi = (await app.inject({ method: 'POST', url: '/api/improvements', headers: product, payload: { operationId: randomUUID(), themes: [{ id: a.id, version: 1 }, { id: b.id, version: 1 }, { id: c.id, version: 2 }], title: '三主题改进', description: '合成描述', owner: 'demo-executor', plannedStart: 1000, expectedAt: 2000, verification: '合成核对' } })).json();
    const op = randomUUID();
    expect((await app.inject({ method: 'POST', url: `/api/improvements/${multi.id}/transition`, headers: executor, payload: { operationId: op, version: 1, action: 'confirm-plan', accepted: true } })).statusCode).toBe(200);
    expect((await app.inject({ url: `/api/themes/${a.id}`, headers: product })).json()).toMatchObject({ status: '处理中', version: 2 });
    expect((await app.inject({ url: `/api/themes/${b.id}`, headers: product })).json()).toMatchObject({ status: '处理中', version: 2 });
    const pending = (await app.inject({ url: `/api/themes/${c.id}`, headers: product })).json();
    expect(pending.status).toBe('待验证');
    expect(pending.audit.filter((entry: { operationId: string }) => entry.operationId === op)).toHaveLength(0);
  } finally { await app.close(); }
});

test('failed confirm-plan does not leave only some linked themes processing', async () => {
  const app = await createApp(dayConfig, daySource);
  try {
    const product = await sign(app, 0), executor = await sign(app, 1);
    await app.inject({ method: 'POST', url: '/api/sync', headers: product });
    const feedback = (await app.inject({ url: '/api/feedback', headers: product })).json().items[0];
    const a = (await app.inject({ method: 'POST', url: '/api/themes', headers: product, payload: { operationId: randomUUID(), feedbackId: feedback.id, revision: 1, title: '主题甲', hypothesis: '假设甲', owner: 'demo-product', confirmed: true } })).json();
    const b = (await app.inject({ method: 'POST', url: '/api/themes', headers: product, payload: { operationId: randomUUID(), feedbackId: feedback.id, revision: 1, title: '主题乙', hypothesis: '假设乙', owner: 'demo-product', confirmed: true } })).json();
    const item = (await app.inject({ method: 'POST', url: '/api/improvements', headers: product, payload: { operationId: randomUUID(), themes: [{ id: a.id, version: 1 }, { id: b.id, version: 1 }], title: '双主题改进', description: '合成描述', owner: 'demo-executor', plannedStart: 1000, expectedAt: 2000, verification: '合成核对' } })).json();
    const lock = await pool.connect();
    try {
      await lock.query('BEGIN');
      await lock.query("SELECT space FROM source_state WHERE space='default' FOR UPDATE");
      const pending = app.inject({ method: 'POST', url: `/api/improvements/${item.id}/transition`, headers: executor, payload: { operationId: randomUUID(), version: 1, action: 'confirm-plan', accepted: true } });
      await new Promise(resolve => setTimeout(resolve, 200));
      await lock.query("UPDATE improvements SET value = jsonb_set(value,'{version}','99') WHERE id=$1", [item.id]);
      await lock.query('COMMIT');
      expect((await pending).statusCode).toBe(409);
      expect((await app.inject({ url: `/api/themes/${a.id}`, headers: product })).json().status).toBe('已确认');
      expect((await app.inject({ url: `/api/themes/${b.id}`, headers: product })).json().status).toBe('已确认');
    } finally { try { await lock.query('ROLLBACK'); } catch { /* released */ } lock.release(); }
  } finally { await app.close(); }
});

test('executionPending reconfirm still advances any remaining confirmed themes', async () => {
  const app = await createApp(dayConfig, daySource);
  try {
    const f = await actionFixture(app);
    expect((await app.inject({ url: `/api/themes/${f.theme.id}`, headers: f.product })).json().status).toBe('处理中');
    const sibling = (await app.inject({ method: 'POST', url: '/api/themes', headers: f.product, payload: { operationId: randomUUID(), feedbackId: f.feedback.id, revision: 1, title: '转交后补挂主题', hypothesis: '仍需处理', owner: 'demo-product', confirmed: true } })).json();
    await pool.query("UPDATE improvements SET value = jsonb_set(jsonb_set(value,'{themeIds}',$1::jsonb),'{executionPending}','true') WHERE id=$2", [JSON.stringify([f.theme.id, sibling.id]), f.item.id]);
    const item = (await app.inject({ url: `/api/improvements/${f.item.id}`, headers: f.product })).json();
    expect(item).toMatchObject({ status: '执行中', executionPending: true });
    const op = randomUUID();
    expect((await app.inject({ method: 'POST', url: `/api/improvements/${item.id}/transition`, headers: f.executor, payload: { operationId: op, version: item.version, action: 'confirm-plan', accepted: true } })).statusCode).toBe(200);
    expect((await app.inject({ url: `/api/themes/${f.theme.id}`, headers: f.product })).json().status).toBe('处理中');
    const advanced = (await app.inject({ url: `/api/themes/${sibling.id}`, headers: f.product })).json();
    expect(advanced).toMatchObject({ status: '处理中', version: 2 });
    expect(advanced.audit.at(-1)).toMatchObject({ operationId: op, action: `改进项 ${item.id} 开始执行，主题转为处理中`, reason: '' });
  } finally { await app.close(); }
});
