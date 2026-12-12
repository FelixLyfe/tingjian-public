import { randomUUID } from 'node:crypto';
import { beforeEach, afterAll, expect, test } from 'vitest';
import { createApp } from '../server/app';
import { migrateDatabase } from '../server/database';
import { pool } from './helpers';
import { dayConfig, daySource, actionFixture } from './day-three-helpers';

beforeEach(async () => {
  await migrateDatabase(pool);
  await pool.query('TRUNCATE feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, analyses, probe_control');
});
afterAll(async () => { await pool.end(); });

test('new improvements reject members who cannot accept execution and expose only eligible owners', async () => {
  const app = await createApp(dayConfig, daySource);
  try {
    const f = await actionFixture(app);
    const plan = { operationId: randomUUID(), themes: [{ id: f.theme.id, version: 1 }], title: '补充退款提示', description: '核对合成退款场景', owner: 'demo-verifier', plannedStart: 1000, expectedAt: 2000, verification: '检查退款提示' };
    const rejected = await app.inject({ method: 'POST', url: '/api/improvements', headers: f.product, payload: plan });
    expect(rejected.statusCode).toBe(400);
    expect((await app.inject({ url: '/api/improvements', headers: f.product })).json()).toHaveLength(1);
    const settings = (await app.inject({ url: '/api/governance/config', headers: f.product })).json();
    expect(settings.executors.map((member: { id: string }) => member.id)).toEqual(['demo-executor']);
    expect(settings.members.map((member: { id: string }) => member.id)).toContain('demo-verifier');
    for (const [owner, headers] of [['demo-executor', f.executor]] as const) {
      const themeVersion = (await app.inject({ url: `/api/themes/${f.theme.id}`, headers: f.product })).json().version;
      const created = await app.inject({ method: 'POST', url: '/api/improvements', headers: f.product, payload: { ...plan, operationId: randomUUID(), owner, themes: [{ id: f.theme.id, version: themeVersion }] } });
      expect(created.statusCode).toBe(200);
      const accepted = await app.inject({ method: 'POST', url: `/api/improvements/${created.json().id}/transition`, headers, payload: { operationId: randomUUID(), version: 1, action: 'confirm-plan', accepted: true } });
      expect(accepted.statusCode).toBe(200);
      expect(accepted.json()).toMatchObject({ status: '执行中', executorId: owner });
    }
  } finally { await app.close(); }
});
