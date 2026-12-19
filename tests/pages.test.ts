import { expect, test } from 'vitest';
import { traceView } from '../shared/trace';
import { analysisView } from '../shared/analysis';
import { feedbackList, sessionView } from '../shared/contracts';
import { governanceView } from '../shared/governance';
import { improvementView } from '../shared/improvements';
import { feedbackOutcome } from '../shared/outcomes';
import { themeView } from '../shared/themes';
import { createDemo } from '../src/pages/requests';
import { seed, workspace } from '../src/pages/state';

const post = (input: object) => ({
  method: 'POST',
  body: JSON.stringify({ operationId: crypto.randomUUID(), ...input }),
});
function tab() {
  let saved = seed();
  const open = () =>
    createDemo(workspace.parse(saved), (value) => {
      saved = workspace.parse(value);
    });
  return { request: open(), reopen: open };
}

test('Pages opens as product owner and keeps reviewed suggestions in one tab', () => {
  const { request, reopen } = tab();
  expect(request('/session', sessionView).actor?.role).toBe('product');
  expect(() => request('/admin', sessionView)).toThrow();
  expect(() => request('/login', sessionView, post({}))).toThrow();
  expect(request('/feedback', feedbackList).counts).toEqual({ 全部: 9, 待处理: 5, 待归因: 1, 已归因: 3 });
  const [row] = request('/feedback?q=地铁&status=待处理', feedbackList).items;
  const base = `/feedback/${row.id}`;
  const ai = request(base + '/analysis', analysisView);
  expect(ai.canAnalyze).toBe(false);
  const adopt = post({
    revision: row.revision,
    version: 0,
    reason: '',
    analysisId: ai.id,
    suggestion: 0,
    decision: 'edit',
    text: '离线自动保存草稿',
    category: '稳定性与可用性',
    severity: 'P1',
    owner: 'product',
  });
  const g = request(base + '/analysis/confirm', governanceView, adopt);
  expect(g.status).toBe('待归因');
  expect(request(base + '/analysis/confirm', governanceView, adopt)).toEqual(g);
  expect(reopen()(base + '/governance', governanceView)).toEqual(g);
  expect(tab().request('/feedback?status=待处理', feedbackList).total).toBe(5);
  const theme = request(
    '/themes',
    themeView,
    post({
      feedbackId: row.id,
      revision: row.revision,
      confirmed: true,
      owner: 'product',
      title: '离线编辑',
      hypothesis: '断网时未保存',
      attribution: { demandId: g.demands[0].id, version: g.version, reason: '' },
    }),
  );
  expect(theme.demandCount).toBe(1);
  expect(request('/feedback?status=已归因', feedbackList).total).toBe(4);
  const plan = request(
    '/improvements',
    improvementView,
    post({
      themes: [{ id: theme.id, version: theme.version }],
      title: '草稿缓存',
      description: '断网后暂存草稿',
      owner: 'technical',
      verification: '离线编辑测试',
      plannedStart: Date.now(),
      expectedAt: Date.now() + 60000,
    }),
  );
  expect(plan.status).toBe('计划中');
  expect(reopen()(base + '/outcome', feedbackOutcome).improvementCount).toBe(1);
});

test('invalid evidence does not change the demo workspace', () => {
  const { request, reopen } = tab();
  const [row] = request('/feedback', feedbackList).items;
  const path = `/feedback/${row.id}/governance`;
  const demand = {
    id: crypto.randomUUID(),
    text: '保留草稿',
    evidence: '其他反馈的原文',
    owner: 'product',
    category: '功能与体验',
    severity: 'P2',
    notes: '',
  };
  const submit = () => request(path, governanceView, post({ version: 0, revision: row.revision, reason: '', demand }));
  expect(submit).toThrow('依据必须来自当前正文');
  expect(reopen()(path, governanceView).demands).toHaveLength(0);
  demand.evidence = row.content;
  expect(submit().status).toBe('待归因');
});

test('delivery acceptance alone cannot resolve a user problem', () => {
  const db = seed();
  const request = createDemo(db, (value) => {
    workspace.parse(value);
  });
  const task = db.improvements.find((item) => item.status === '待验证')!;
  const theme = db.themes.find((t) => t.id === task.themeIds[0])!;
  const outcome = () => request(`/feedback/${theme.provenance[0]}/outcome`, feedbackOutcome);
  const result = { round: 1, pass: true, note: '首屏展示缩略图', evidence: '弱网样例 09' };
  const done = request(
    `/improvements/${task.id}/verification`,
    improvementView,
    post({ action: 'accept-decide', version: task.version, ...result }),
  );
  expect(done.status).toBe('已完成');
  expect(outcome().complete).toBe(false);
  const path = `/themes/${theme.id}/verification`;
  const current = request(
    path,
    themeView,
    post({
      version: theme.version,
      action: 'start',
      verifier: 'product',
      improvements: [{ id: done.id, version: done.version }],
      scope: '移动端',
      method: '弱网回放',
      criteria: '首屏可见',
      windowStart: done.releasedAt,
      windowEnd: Date.now() - 1000,
      evidenceSource: '回放记录',
    }),
  );
  expect(current.status).toBe('待验证');
  request(path, themeView, post({ version: current.version, action: 'conclude', ...result }));
  expect(outcome().complete).toBe(true);
});

test('Pages analyzes synthetic source and simulates a handoff without granting technical permissions', () => {
  const { request, reopen } = tab();
  const [first] = request('/feedback', feedbackList).items;
  const path = `/feedback/${first.id}/trace`;
  const { repositories } = request(path, traceView);
  expect(repositories).toMatchObject([{ sample: true }]);
  const input = { revision: first.revision, version: 0, action: 'analyze', repositoryId: repositories[0].id };
  const { report } = request(path, traceView, post(input));
  expect(report?.evidence[0].snippet).toContain('!navigator.onLine');
  expect(report?.status).toBe('草稿');
  expect(report?.agent?.mode).toBe('demo');
  expect(report?.agent?.steps.map(s => s.tool)).toEqual(expect.arrayContaining(['search', 'read', 'calls', 'history']));
  expect(report?.agent?.calls.map(c => c.caller)).toEqual(expect.arrayContaining(['editNote', 'handleEdit']));
  expect(report?.agent?.changes[0]).toMatchObject({commit: 'sample-saveDraft', path: report?.evidence[0].path});
  const submit = post({ revision: first.revision, version: 1, action: 'submit', note: '请检查断网时的本地保存。' });
  expect(request(path, traceView, submit).report?.status).toBe('待研发复核');
  expect(reopen()(path, traceView, submit).report?.history).toHaveLength(2);
  expect(() =>
    request(
      path,
      traceView,
      post({ action: 'review', revision: first.revision, version: 2, decision: 'confirm', note: '已复现' }),
    ),
  ).toThrow();
  expect(tab().request('/feedback', feedbackList).counts.待处理).toBe(5);
  const missing = request('/feedback', feedbackList).items.find((row) => row.recordId === 'demo-006')!;
  const other = `/feedback/${missing.id}/trace`;
  expect(request(other, traceView, post(input)).report?.status).toBe('依据不足');
  expect(() => request(other, traceView, submit)).toThrow('缺少可复核的代码依据');
});
