import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, expect, test } from 'vitest';
import { createApp } from '../server/app';
import { migrateDatabase } from '../server/database';
import { pool } from './helpers';
import { dayConfig, daySource, sign, arrangement, observation } from './day-three-helpers';

beforeEach(async () => {
  await migrateDatabase(pool);
  await pool.query('TRUNCATE feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, analyses, probe_control');
});
afterAll(async () => pool.end());

for (const change of ['manual-delete', 'source-delete', 'correction', 'history-only'] as const) {
  test(`${change} clears downstream source excerpts and rolls back a late cleanup failure`, async () => {
    const marker = '合成来源甲独有摘录';
    const original = { recordId: 'cascade-x', kind: 'complaint', content: marker, category: '其他', sourceStatus: null, occurredAt: 1000, updatedAt: 1000 };
    let input: unknown[] = [original,
      { ...original, recordId: 'cascade-y', content: '合成来源乙反馈' },
      { ...original, recordId: 'cascade-z', content: '合成来源丙反馈' }];
    const app = await createApp(dayConfig, { ...daySource, async *read() { yield* input; } });
    async function removeTrigger() {
      await pool.query('DROP TRIGGER IF EXISTS fail_downstream_cleanup ON themes');
      await pool.query('DROP FUNCTION IF EXISTS fail_downstream_cleanup()');
    }
    try {
      const product = await sign(app, 0), executor = await sign(app, 1), verifier = await sign(app, 2);
      async function post(url: string, payload: object, headers = product) {
        const response = await app.inject({ method: 'POST', url, headers, payload });
        expect(response.statusCode, response.body).toBe(200);
        return response.json();
      }
      async function read(url: string) { return (await app.inject({ url, headers: product })).json(); }
      await post('/api/sync', {});
      const rows = (await read('/api/feedback')).items;
      const x = rows.find((r: { recordId: string }) => r.recordId === 'cascade-x');
      const y = rows.find((r: { recordId: string }) => r.recordId === 'cascade-y');
      const z = rows.find((r: { recordId: string }) => r.recordId === 'cascade-z');
      const createTheme = (feedbackId: string, title: string) => post('/api/themes', { operationId: randomUUID(), feedbackId, revision: 1, title, hypothesis: title, owner: 'demo-product', confirmed: true });
      const t1 = await createTheme(x.id, '甲问题主题'), t2 = await createTheme(y.id, '乙问题主题'), t3 = await createTheme(z.id, '丙问题主题');
      const unrelated = await createTheme(y.id, '不依赖共享行动的主题');
      async function completeAction(refs: { id: string; version: number }[], evidence: string) {
        let item = await post('/api/improvements', { operationId: randomUUID(), themes: refs.map(({ id, version }) => ({ id, version })), title: '共享改进', description: evidence, owner: 'demo-executor', plannedStart: 1000, expectedAt: 2000, verification: '核对合成场景' });
        item = await post(`/api/improvements/${item.id}/transition`, { operationId: randomUUID(), version: item.version, action: 'confirm-plan', accepted: true }, executor);
        const url = `/api/improvements/${item.id}/verification`;
        item = await post(url, { ...arrangement(item.version), evidence }, executor);
        item = await post(url, { operationId: randomUUID(), version: item.version, round: 1, action: 'accept' }, verifier);
        return post(url, { operationId: randomUUID(), version: item.version, round: 1, action: 'decide', pass: true, note: '合成核对通过', evidence }, verifier);
      }
      async function observe(themeId: string, item: { id: string; version: number }, evidence: string, pass: boolean) {
        let theme = await read(`/api/themes/${themeId}`);
        const url = `/api/themes/${themeId}/verification`;
        theme = await post(url, observation(item, theme.version));
        return post(url, { operationId: randomUUID(), version: theme.version, round: theme.observation.round, action: 'conclude', pass, note: evidence, evidence }, verifier);
      }
      const first = await completeAction([t1, t2], marker);
      // Preserve an affected historical round even when the current round uses another action.
      await observe(t2.id, first, marker, false);
      const currentAction = change === 'history-only' ? await completeAction([await read(`/api/themes/${t2.id}`)], '合成乙独立行动') : first;
      await observe(t2.id, currentAction, change === 'history-only' ? '合成乙独立观察' : marker, true);
      const downstream = await completeAction([await read(`/api/themes/${t2.id}`), t3], marker);
      await observe(t3.id, downstream, marker, true);
      // Day-two persisted themes predate observation fields. They remain readable
      // through schema defaults and must not block an unrelated source cleanup.
      await pool.query("UPDATE themes SET value = value - 'observation' - 'observations' - 'observationRound' WHERE id = $1", [unrelated.id]);

      const urls = [`/api/feedback/${x.id}`, `/api/themes/${t1.id}`, `/api/themes/${t2.id}`, `/api/themes/${t3.id}`, `/api/improvements/${first.id}`, `/api/improvements/${downstream.id}`];
      const snapshot = () => Promise.all(urls.map(read));
      const before = await snapshot();
      const unrelatedBefore = await read(`/api/themes/${unrelated.id}`);
      input = change === 'correction' ? [{ ...original, content: '合成甲更正后的内容', updatedAt: 2000 }] : [{ recordId: original.recordId, kind: original.kind, operation: 'delete', updatedAt: 2000 }];
      const applyChange = () => change === 'manual-delete' || change === 'history-only'
        ? app.inject({ method: 'DELETE', url: `/api/feedback/${x.id}`, headers: product, payload: { confirmation: '清除此反馈', revision: 1 } })
        : app.inject({ method: 'POST', url: '/api/sync', headers: product });
      // Force a failure at the downstream theme, beyond the original cleanup boundary.
      await pool.query("CREATE FUNCTION fail_downstream_cleanup() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic downstream cleanup failure'; END $$");
      await pool.query(`CREATE TRIGGER fail_downstream_cleanup BEFORE UPDATE ON themes FOR EACH ROW WHEN (OLD.id = '${t3.id}'::uuid) EXECUTE FUNCTION fail_downstream_cleanup()`);
      const failed = await applyChange();
      if (change === 'manual-delete' || change === 'history-only') expect(failed.statusCode).toBe(500);
      else expect(failed.json()).toMatchObject({ outcome: 'partial', updated: 0, deleted: 0 });
      expect(await snapshot()).toEqual(before);
      expect((await pool.query('SELECT * FROM deleted_feedback')).rows).toHaveLength(0);
      await removeTrigger();
      const retried = await applyChange();
      expect(retried.statusCode).toBe(200);
      if (change === 'source-delete' || change === 'correction') expect(retried.json().outcome).toBe('complete');
      const surviving = await Promise.all([t2, t3].map(t => read(`/api/themes/${t.id}`)));
      for (const theme of surviving) expect(theme).toMatchObject({ evidenceInsufficient: true, observation: null, observations: [] });
      const actions = await read('/api/improvements');
      expect(JSON.stringify([...surviving, ...actions])).not.toContain(marker);
      expect(await read(`/api/themes/${unrelated.id}`)).toEqual(unrelatedBefore);
      expect((await app.inject({ url: `/api/feedback/${y.id}`, headers: product })).statusCode).toBe(200);
      expect((await app.inject({ url: `/api/feedback/${z.id}`, headers: product })).statusCode).toBe(200);
      const origin = await app.inject({ url: `/api/feedback/${x.id}`, headers: product });
      if (change === 'correction') expect(origin.json()).toMatchObject({ revision: 2, content: '合成甲更正后的内容' });
      else expect(origin.statusCode).toBe(404);
    } finally { await removeTrigger(); await app.close(); }
  });
}
