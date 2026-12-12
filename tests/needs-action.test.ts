import { expect, test } from 'vitest';
import { actionCueClass, feedbackNeedsAction, improvementNeedsAction, nextWindowCueAt, themeNeedsAction, type ActionActor } from '../src/needs-action';

const product: ActionActor = { id: 'product', configured: true, capabilities: ['govern', 'manage-theme', 'verify-theme', 'verify-improvement'] };
const executor: ActionActor = { id: 'executor', configured: true, capabilities: ['execute'] };
const verifier: ActionActor = { id: 'verifier', configured: true, capabilities: ['verify-improvement'] };

test('没有治理权时，反馈上的待办都不上色', () => {
  const cue = feedbackNeedsAction({
    canGovern: false,
    demands: [],
    analysis: { status: 'failed', canAnalyze: true, spaceBusy: false, autoBlocked: true, suggestions: ['summary', 0], decided: [] },
  });
  expect(cue.identifyDemand).toBe(false);
  expect(cue.demand('missing')).toBe(false);
  expect(cue.suggestion('summary')).toBe(false);
  expect(cue.suggestion(0)).toBe(false);
  expect(cue.retryAnalysis).toBe(false);
});

test('还没有诉求时识别新诉求上色，有了诉求后恢复', () => {
  expect(feedbackNeedsAction({ canGovern: true, demands: [] }).identifyDemand).toBe(true);
  const cue = feedbackNeedsAction({ canGovern: true, demands: [{ id: 'd1', status: '待处理' }] });
  expect(cue.identifyDemand).toBe(false);
  expect(cue.demand('d1')).toBe(true);
});

test('待处理和待归因的诉求上色，已归因恢复中性', () => {
  const cue = feedbackNeedsAction({
    canGovern: true,
    demands: [
      { id: 'open', status: '待处理' },
      { id: 'link', status: '待归因' },
      { id: 'done', status: '已归因' },
    ],
  });
  expect(cue.demand('open')).toBe(true);
  expect(cue.demand('link')).toBe(true);
  expect(cue.demand('done')).toBe(false);
});

test('尚未确认的 AI 建议上色，确认或忽略后恢复，已有结果的重新分析不上色', () => {
  const cue = feedbackNeedsAction({
    canGovern: true,
    demands: [{ id: 'd1', status: '已归因' }],
    analysis: { status: 'valid', canAnalyze: true, spaceBusy: false, autoBlocked: false, suggestions: ['summary', 0], decided: ['summary'] },
  });
  expect(cue.suggestion('summary')).toBe(false);
  expect(cue.suggestion(0)).toBe(true);
  expect(cue.retryAnalysis).toBe(false);
});

test('分析失败或自动分析已停止、且现在可以分析、也不是在等其他反馈时，重试上色', () => {
  const failed = { status: 'failed' as const, canAnalyze: true, spaceBusy: false, autoBlocked: false, suggestions: [] as const, decided: [] as const };
  expect(feedbackNeedsAction({ canGovern: true, demands: [], analysis: failed }).retryAnalysis).toBe(true);
  expect(feedbackNeedsAction({ canGovern: true, demands: [], analysis: { ...failed, status: 'idle', autoBlocked: true } }).retryAnalysis).toBe(true);
  expect(feedbackNeedsAction({ canGovern: true, demands: [], analysis: { ...failed, spaceBusy: true } }).retryAnalysis).toBe(false);
  expect(feedbackNeedsAction({ canGovern: true, demands: [], analysis: { ...failed, canAnalyze: false } }).retryAnalysis).toBe(false);
  expect(feedbackNeedsAction({ canGovern: true, demands: [], analysis: { ...failed, status: 'running', autoBlocked: false } }).retryAnalysis).toBe(false);
  expect(feedbackNeedsAction({ canGovern: true, demands: [], analysis: { ...failed, status: 'unconfigured' } }).retryAnalysis).toBe(false);
  expect(feedbackNeedsAction({ canGovern: true, demands: [], analysis: { ...failed, status: 'not_allowed' } }).retryAnalysis).toBe(false);
});

test('身份还没读到时，主题待办不上色', () => {
  const cue = themeNeedsAction({ status: '处理中', evidenceInsufficient: true, observation: null }, null, ['product'], 1_000);
  expect(cue.list).toBe(false);
  expect(cue.recheck).toBe(false);
});

test('证据不足且能管理主题时重新核对上色，做完后恢复', () => {
  const open = themeNeedsAction({ status: '已解决', evidenceInsufficient: true, observation: null }, product, ['product'], 1_000);
  expect(open.recheck).toBe(true);
  expect(open.list).toBe(true);
  const done = themeNeedsAction({ status: '已解决', evidenceInsufficient: false, observation: null }, product, ['product'], 1_000);
  expect(done.recheck).toBe(false);
  expect(done.list).toBe(false);
  expect(themeNeedsAction({ status: '处理中', evidenceInsufficient: true, observation: null }, executor, ['product'], 1_000).recheck).toBe(false);
});

test('被指定的验证人要确认接收观察责任时上色', () => {
  const theme = { status: '待验证' as const, evidenceInsufficient: false, observation: { responsibilityPending: true, verifier: 'product', windowEnd: 5_000, result: null } };
  expect(themeNeedsAction(theme, product, ['product'], 1_000).acceptResponsibility).toBe(true);
  expect(themeNeedsAction(theme, { ...product, id: 'other' }, ['product'], 1_000).acceptResponsibility).toBe(false);
  expect(themeNeedsAction({ ...theme, observation: { ...theme.observation, responsibilityPending: false } }, product, ['product'], 1_000).acceptResponsibility).toBe(false);
});

test('处理中且已有完成的改进项时，安排主题验证上色', () => {
  const theme = { status: '处理中' as const, evidenceInsufficient: false, observation: null };
  expect(themeNeedsAction(theme, product, ['product'], 1_000, true).startObservation).toBe(true);
  expect(themeNeedsAction(theme, product, ['product'], 1_000, false).startObservation).toBe(false);
  expect(themeNeedsAction(theme, product, [], 1_000).startObservation).toBe(false);
  expect(themeNeedsAction({ ...theme, status: '已确认' }, product, ['product'], 1_000).startObservation).toBe(false);
  expect(themeNeedsAction({ ...theme, evidenceInsufficient: true }, product, ['product'], 1_000).startObservation).toBe(false);
  expect(themeNeedsAction({ ...theme, observation: { responsibilityPending: true, verifier: 'product', windowEnd: 5_000, result: null } }, product, ['product'], 1_000).startObservation).toBe(false);
});

test('窗口未结束时登记观察不上色，窗口结束后上色', () => {
  const theme = { status: '待验证' as const, evidenceInsufficient: false, observation: { verifier: 'product', windowEnd: 5_000, result: null } };
  const waiting = themeNeedsAction(theme, product, ['product'], 4_999);
  expect(waiting.conclude).toBe(false);
  expect(waiting.list).toBe(false);
  const ready = themeNeedsAction(theme, product, ['product'], 5_000);
  expect(ready.conclude).toBe(true);
  expect(ready.list).toBe(true);
  expect(themeNeedsAction(theme, executor, ['product'], 5_000).conclude).toBe(false);
  expect(themeNeedsAction(theme, { ...product, capabilities: ['manage-theme'] }, ['product'], 5_000).conclude).toBe(false);
  expect(themeNeedsAction(theme, { ...product, capabilities: ['verify-theme'] }, ['product'], 5_000).conclude).toBe(false);
  expect(themeNeedsAction({ ...theme, observation: { ...theme.observation, result: { pass: true } } }, product, ['product'], 5_000).conclude).toBe(false);
});

test('验证人未配置时，改进项待办不上色', () => {
  const cue = improvementNeedsAction({ status: '计划中', evidenceInsufficient: false, owner: 'executor', executorId: null, review: null, reviews: [] }, { ...executor, configured: false }, [{ id: 'verifier' }]);
  expect(cue.list).toBe(false);
  expect(cue.confirmPlan).toBe(false);
});

test('负责人要确认责任与计划时上色，变更计划本身不上色', () => {
  const planned = improvementNeedsAction({ status: '计划中', evidenceInsufficient: false, owner: 'executor', executorId: null, review: null, reviews: [] }, executor, [{ id: 'verifier' }]);
  expect(planned.confirmPlan).toBe(true);
  expect(planned.list).toBe(true);
  const executing = improvementNeedsAction({ status: '执行中', evidenceInsufficient: false, owner: 'executor', executorId: 'executor', review: null, reviews: [] }, executor, [{ id: 'verifier' }]);
  expect(executing.confirmPlan).toBe(false);
  expect(executing.arrangeVerification).toBe(true);
  const pending = improvementNeedsAction({ status: '执行中', evidenceInsufficient: false, executionPending: true, owner: 'executor', executorId: null, review: null, reviews: [] }, executor, [{ id: 'verifier' }]);
  expect(pending.confirmPlan).toBe(true);
  expect(pending.arrangeVerification).toBe(false);
});

test('证据不足且能重新核对时上色，没有合格验证人时待验证的重核不上色', () => {
  const planning = improvementNeedsAction({ status: '计划中', evidenceInsufficient: true, owner: 'executor', executorId: null, review: null, reviews: [] }, executor, []);
  expect(planning.recheck).toBe(true);
  expect(planning.confirmPlan).toBe(false);
  const blocked = improvementNeedsAction({ status: '待验证', evidenceInsufficient: true, owner: 'executor', executorId: 'executor', review: null, reviews: [] }, executor, []);
  expect(blocked.recheck).toBe(false);
  expect(blocked.list).toBe(false);
});

test('现在就能安排改进验证时上色，在等验证人时负责人看到的是中性', () => {
  const ready = improvementNeedsAction({ status: '待验证', evidenceInsufficient: false, owner: 'executor', executorId: 'executor', review: null, reviews: [] }, executor, [{ id: 'verifier' }]);
  expect(ready.arrangeVerification).toBe(true);
  const waiting = improvementNeedsAction({
    status: '待验证', evidenceInsufficient: false, owner: 'executor', executorId: 'executor',
    review: { verifier: 'verifier', submittedBy: 'executor', windowStart: 5_000, acceptedAt: null, result: null }, reviews: [],
  }, executor, [{ id: 'verifier' }], 1_000);
  expect(waiting.acceptArrangement).toBe(false);
  expect(waiting.arrangeVerification).toBe(false);
  expect(waiting.list).toBe(false);
});

test('被指定的验证人接受安排和填写结论时上色，接受后或写完后恢复', () => {
  const review = { verifier: 'verifier', submittedBy: 'executor', windowStart: 5_000, acceptedAt: null as number | null, result: null as { pass: boolean } | null };
  const item = { status: '待验证' as const, evidenceInsufficient: false, owner: 'executor', executorId: 'executor', review, reviews: [] as { submittedBy: string }[] };
  expect(improvementNeedsAction(item, verifier, [{ id: 'verifier' }], 1_000).acceptArrangement).toBe(true);
  expect(improvementNeedsAction(item, verifier, [{ id: 'verifier' }], 1_000).conclude).toBe(false);
  const windowOpen = improvementNeedsAction(item, verifier, [{ id: 'verifier' }], 5_000);
  expect(windowOpen.acceptArrangement).toBe(true);
  expect(windowOpen.conclude).toBe(true);
  const accepted = improvementNeedsAction({ ...item, review: { ...review, acceptedAt: 10 } }, verifier, [{ id: 'verifier' }], 1_000);
  expect(accepted.acceptArrangement).toBe(false);
  expect(accepted.conclude).toBe(true);
  expect(improvementNeedsAction({ ...item, review: { ...review, acceptedAt: 10, result: { pass: true } } }, verifier, [{ id: 'verifier' }], 1_000).conclude).toBe(false);
  expect(improvementNeedsAction(item, executor, [{ id: 'verifier' }], 1_000).acceptArrangement).toBe(false);
  expect(improvementNeedsAction({ ...item, priorExecutors: ['verifier'] }, verifier, [{ id: 'verifier' }], 1_000).acceptArrangement).toBe(false);
  expect(improvementNeedsAction({ ...item, reviews: [{ submittedBy: 'verifier' }] }, verifier, [{ id: 'verifier' }], 1_000).acceptArrangement).toBe(false);
});

test('已完成的改进项恢复中性', () => {
  const cue = improvementNeedsAction({ status: '已完成', evidenceInsufficient: false, owner: 'executor', executorId: 'executor', review: { verifier: 'verifier', submittedBy: 'executor', windowStart: 1, acceptedAt: 10, result: { pass: true } }, reviews: [] }, executor, [{ id: 'verifier' }]);
  expect(cue.list).toBe(false);
  expect(cue.confirmPlan).toBe(false);
  expect(cue.arrangeVerification).toBe(false);
  expect(cue.conclude).toBe(false);
});

test('选中且待办时两个样式类同时存在', () => {
  expect(actionCueClass(true, true)).toBe('selected needs-action');
  expect(actionCueClass(true, false)).toBe('needs-action');
  expect(actionCueClass(false, true)).toBe('selected');
  expect(actionCueClass(false, false)).toBe('');
});

test('下一次窗口刷新落在最早尚未结束的窗口', () => {
  expect(nextWindowCueAt(1_000, [1_500, 2_000])).toBe(1_500);
  expect(nextWindowCueAt(1_500, [1_500, 2_000])).toBe(2_000);
  expect(nextWindowCueAt(2_000, [1_500, 2_000])).toBeNull();
});

test('失效依据交接后先提示确认责任，确认后再提示重核', () => {
  const item = { status: '执行中' as const, evidenceInsufficient: true, owner: 'executor', executorId: 'executor', executionPending: true, review: null, reviews: [] };
  expect(improvementNeedsAction(item, executor, [])).toMatchObject({ confirmPlan: true, recheck: false });
  expect(improvementNeedsAction({ ...item, executionPending: false }, executor, [])).toMatchObject({ confirmPlan: false, recheck: true });
  expect(improvementNeedsAction(item, verifier, [])).toMatchObject({ confirmPlan: false, recheck: false });
});
