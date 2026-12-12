import { randomUUID } from 'node:crypto';
import { beforeAll, beforeEach, afterAll, expect, test } from 'vitest';
import { createApp } from '../server/app';
import { migrateDatabase } from '../server/database';
import { pool } from './helpers';
import { dayConfig, daySource, resolvedTheme, arrangement } from './day-three-helpers';

beforeAll(async () => { await migrateDatabase(pool); });
beforeEach(async () => { await pool.query('TRUNCATE feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, analyses, probe_control'); });
afterAll(async () => { await pool.end(); });

test.each(['create', 'confirm-plan', 'edit-plan', 'submit', 'accept', 'decide'] as const)(
  'current theme evidence gates %s and human rechecking restores access', async operation => {
    const app = await createApp(dayConfig, daySource);
    try {
      const f = await resolvedTheme(app);
      const newPlan = () => ({ operationId: randomUUID(), themes: [{ id: f.theme.id, version: f.theme.version }], title: '补充退款提示', description: '核对合成退款场景', owner: 'demo-executor', plannedStart: 1000, expectedAt: 2000, verification: '检查退款提示' });
      const create = await app.inject({ method: 'POST', url: '/api/improvements', headers: f.product, payload: newPlan() });
      expect(create.statusCode).toBe(200);
      let item = create.json();
      const transitionUrl = `/api/improvements/${item.id}/transition`;
      const verificationUrl = `/api/improvements/${item.id}/verification`;
      async function post(url: string, payload: object, headers = f.executor) {
        return app.inject({ method: 'POST', url, headers, payload });
      }
      if (['submit', 'accept', 'decide'].includes(operation)) {
        const started = await post(transitionUrl, { operationId: randomUUID(), version: item.version, action: 'confirm-plan', accepted: true });
        expect(started.statusCode).toBe(200); item = started.json();
      }
      if (['accept', 'decide'].includes(operation)) {
        const submitted = await post(verificationUrl, arrangement(item.version));
        expect(submitted.statusCode).toBe(200); item = submitted.json();
      }
      if (operation === 'decide') {
        const accepted = await post(verificationUrl, { operationId: randomUUID(), version: item.version, round: 1, action: 'accept' }, f.verifier);
        expect(accepted.statusCode).toBe(200); item = accepted.json();
      }
      const saved = await post(`/api/feedback/${f.feedback.id}/governance`, {
        operationId: randomUUID(), revision: 1, version: 0, reason: '补录合成诉求',
        demand: { id: randomUUID(), text: '退款未到账', evidence: '退款未到账', category: '资金与结算', severity: 'P2', owner: 'demo-product', notes: '' },
      }, f.product);
      expect(saved.statusCode).toBe(200);
      const theme = (await app.inject({ url: `/api/themes/${f.theme.id}`, headers: f.product })).json();
      expect(theme).toMatchObject({ version: f.theme.version, evidenceInsufficient: true, observation: { valid: false } });

      const url = operation === 'create' ? '/api/improvements' : ['confirm-plan', 'edit-plan'].includes(operation) ? transitionUrl : verificationUrl;
      const payload = operation === 'create' ? newPlan() : operation === 'submit' ? arrangement(item.version) : {
        operationId: randomUUID(), version: item.version, action: operation,
        ...(operation === 'confirm-plan' ? { accepted: true } : operation === 'edit-plan' ? { plannedStart: 2000, expectedAt: 3000, reason: '调整合成计划' } : { round: 1, ...(operation === 'decide' ? { pass: true, note: '合成核对通过', evidence: '合成证据' } : {}) }),
      };
      const headers = operation === 'create' ? f.product : ['accept', 'decide'].includes(operation) ? f.verifier : f.executor;
      expect((await post(url, payload, headers)).statusCode).toBe(409);
      expect((await app.inject({ url: `/api/improvements/${item.id}`, headers: f.product })).json()).toEqual(item);
      expect((await app.inject({ url: '/api/improvements', headers: f.product })).json()).toHaveLength(2);

      const rechecked = await post(`/api/themes/${f.theme.id}/recheck`, {
        operationId: randomUUID(), version: theme.version, feedbackId: f.feedback.id, revision: 1,
        title: '登录与退款提示', hypothesis: '当前反馈需要明确提示', evidence: '退款未到账', reason: '根据补录诉求重新核对',
      }, f.product);
      expect(rechecked.statusCode).toBe(200);
      expect(rechecked.json()).toMatchObject({ status: '处理中', evidenceInsufficient: false, observation: null });
      const retry = operation === 'create' ? { ...payload, themes: [{ id: f.theme.id, version: rechecked.json().version }] } : payload;
      expect((await post(url, retry, headers)).statusCode).toBe(200);
    } finally { await app.close(); }
  },
);
