import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, expect, test } from 'vitest';
import { createApp } from '../server/app';
import { migrateDatabase } from '../server/database';
import { dayConfig, daySource, completedAction, observation } from './day-three-helpers';
import { pool } from './helpers';

beforeEach(async () => {
  await migrateDatabase(pool);
  await pool.query('TRUNCATE feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, analyses, probe_control');
});
afterAll(async () => pool.end());

for (const change of ['manual-delete', 'source-delete', 'correction'] as const) {
  test(`${change} revokes shared evidence atomically and can retry after a late storage failure`, async () => {
    const original = { recordId: 'day-three', kind: 'complaint', content: '登录失败，退款未到账。', category: '其他', sourceStatus: null, occurredAt: 1000, updatedAt: 1000 };
    const other = { ...original, recordId: 'other', content: '帮助入口难找。', occurredAt: 1 };
    let input: unknown[] = [original, other];
    const app = await createApp(dayConfig, { ...daySource, async *read() { yield* input; } });
    async function removeTrigger() {
      await pool.query('DROP TRIGGER IF EXISTS fail_evidence_cleanup ON improvements');
      await pool.query('DROP FUNCTION IF EXISTS fail_evidence_cleanup()');
    }
    try {
      const f = await completedAction(app);
      async function post(url: string, payload: object, headers = f.product) {
        const result = await app.inject({ method: 'POST', url, headers, payload });
        expect(result.statusCode).toBe(200);
        return result.json();
      }
      const feedbacks = (await app.inject({ url: '/api/feedback', headers: f.product })).json().items;
      const second = feedbacks.find((row: { recordId: string }) => row.recordId === 'other');
      for (const row of [f.feedback, second]) {
        const demandId = randomUUID();
        await post(`/api/feedback/${row.id}/governance`, { operationId: randomUUID(), revision: 1, version: 0, reason: '', demand: { id: demandId, text: row.content, evidence: row.content, category: '稳定性与可用性', severity: 'P2', owner: 'demo-product', notes: '人工核对记录' } });
        await post(`/api/feedback/${row.id}/attribution`, { operationId: randomUUID(), revision: 1, version: 1, demandId, themeId: f.theme.id, themeVersion: (await app.inject({ url: `/api/themes/${f.theme.id}`, headers: f.product })).json().version, reason: '' });
      }
      await post(`/api/themes/${f.theme.id}/verification`, observation(f.item));
      expect((await app.inject({ method: 'POST', url: `/api/themes/${f.theme.id}/verification`, headers: f.verifier, payload: { operationId: randomUUID(), version: 3, round: 1, action: 'conclude', pass: true, note: '原始来源的观察记录', evidence: '原始来源的引用' } })).statusCode).toBe(200);

      // Fail after the source/governance/theme writes, using the real transaction.
      // The synthetic fixture id scopes the trigger; finally always removes it.
      await pool.query(`CREATE FUNCTION fail_evidence_cleanup() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic cleanup failure'; END $$`);
      await pool.query(`CREATE TRIGGER fail_evidence_cleanup BEFORE UPDATE OR DELETE ON improvements FOR EACH ROW WHEN (OLD.id = '${f.item.id}'::uuid) EXECUTE FUNCTION fail_evidence_cleanup()`);
      const urls = [`/api/feedback/${f.feedback.id}`, `/api/feedback/${f.feedback.id}/governance`, `/api/themes/${f.theme.id}`, `/api/improvements/${f.item.id}`];
      async function snapshot() { return Promise.all(urls.map(async url => (await app.inject({ url, headers: f.product })).json())); }
      const before = await snapshot();
      input = change === 'correction' ? [{ ...original, content: '登录问题已更正。', updatedAt: 2000 }] : [{ recordId: original.recordId, kind: original.kind, operation: 'delete', updatedAt: 2000 }];
      async function applyChange() {
        return change === 'manual-delete'
          ? app.inject({ method: 'DELETE', url: `/api/feedback/${f.feedback.id}`, headers: f.product, payload: { confirmation: '清除此反馈', revision: 1 } })
          : app.inject({ method: 'POST', url: '/api/sync', headers: f.product });
      }
      const failed = await applyChange();
      if (change === 'manual-delete') expect(failed.statusCode).toBe(500);
      else expect(failed.json()).toMatchObject({ outcome: 'partial', updated: 0, deleted: 0 });
      expect(await snapshot()).toEqual(before);
      expect((await pool.query('SELECT * FROM deleted_feedback')).rows).toEqual([]);
      await removeTrigger();

      const retried = await applyChange();
      expect(retried.statusCode).toBe(200);
      if (change !== 'manual-delete') expect(retried.json()).toMatchObject({ outcome: 'complete', updated: change === 'correction' ? 1 : 0, deleted: change === 'source-delete' ? 1 : 0 });
      const theme = (await app.inject({ url: urls[2], headers: f.product })).json();
      const item = (await app.inject({ url: urls[3], headers: f.product })).json();
      expect(theme).toMatchObject({ version: before[2].version + 1, status: '已解决', evidenceInsufficient: true, observation: null, observations: [], hypothesis: '', feedbackCount: 1 });
      expect(theme.sourceRefs).toHaveLength(change === 'correction' ? 2 : 1);
      expect(item).toMatchObject({ version: before[3].version + 1, status: '已完成', evidenceInsufficient: true, review: null, reviews: [], description: '', verification: '', evidence: '' });
      expect(JSON.stringify([theme, item])).not.toContain('原始来源');
      expect((await app.inject({ url: `/api/feedback/${second.id}`, headers: f.product })).statusCode).toBe(200);
      expect((await app.inject({ url: `/api/feedback/${second.id}/outcome`, headers: f.product })).json().complete).toBe(false);
      if (change === 'correction') {
        expect((await app.inject({ url: urls[0], headers: f.product })).json()).toMatchObject({ revision: 2, content: '登录问题已更正。', needsReview: true });
        expect((await app.inject({ url: urls[1], headers: f.product })).json()).toMatchObject({ revision: 2, summary: '', demands: [{ text: '', evidence: '', notes: '', needsReview: true }] });
      } else {
        expect((await app.inject({ url: urls[0], headers: f.product })).statusCode).toBe(404);
        expect((await app.inject({ url: urls[1], headers: f.product })).statusCode).toBe(404);
        expect((await pool.query('SELECT * FROM deleted_feedback')).rows).toHaveLength(1);
        input = [original, { ...original, content: '迟到的新正文', updatedAt: 3000 }];
        expect(await post('/api/sync', {})).toMatchObject({ added: 0, updated: 0, skipped: 2 });
        expect((await app.inject({ url: urls[0], headers: f.product })).statusCode).toBe(404);
      }
    } finally { await removeTrigger(); await app.close(); }
  });
}
