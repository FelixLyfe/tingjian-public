import type { Feedback } from '../shared/contracts';
import type { Improvement } from '../shared/improvements';
import type { Theme } from '../shared/themes';
import type { Analysis } from '../shared/analysis';

export type ActionActor = { id: string; configured: boolean; capabilities: readonly string[] };
type SuggestionKey = 'summary' | number;

export type FeedbackActionCue = {
  identifyDemand: boolean;
  demand: (id: string) => boolean;
  suggestion: (key: SuggestionKey) => boolean;
  retryAnalysis: boolean;
};

export function feedbackNeedsAction(input: {
  canGovern: boolean;
  demands: readonly { id: string; status: Feedback['status'] }[];
  analysis?: {
    status: Analysis['status'];
    canAnalyze: boolean;
    spaceBusy: boolean;
    autoBlocked: boolean;
    suggestions: readonly SuggestionKey[];
    decided: readonly SuggestionKey[];
  } | null;
}): FeedbackActionCue {
  const analysis = input.analysis ?? null;
  const actionable = new Set(input.canGovern ? input.demands.filter(demand => demand.status === '待处理' || demand.status === '待归因').map(demand => demand.id) : []);
  return {
    identifyDemand: input.canGovern && input.demands.length === 0,
    demand: id => actionable.has(id),
    suggestion: key => !!input.canGovern && !!analysis && analysis.suggestions.includes(key) && !analysis.decided.includes(key),
    retryAnalysis: !!input.canGovern && !!analysis && analysis.canAnalyze && !analysis.spaceBusy && (analysis.status === 'failed' || analysis.autoBlocked),
  };
}

export type ThemeActionCue = {
  recheck: boolean;
  acceptResponsibility: boolean;
  startObservation: boolean;
  conclude: boolean;
  list: boolean;
};

export function themeReadyToObserve(improvements: readonly { status: string; evidenceInsufficient: boolean; themeIds: readonly string[] }[], themeId: string) {
  return improvements.some(item => item.status === '已完成' && !item.evidenceInsufficient && item.themeIds.includes(themeId));
}

export function themeNeedsAction(theme: {
  status: Theme['status'];
  evidenceInsufficient: boolean;
  observation: { responsibilityPending?: boolean; verifier: string | null; windowEnd: number; result: unknown | null } | null;
}, actor: ActionActor | null, themeVerifierIds: readonly string[], now: number, readyToObserve = false): ThemeActionCue {
  const none = { recheck: false, acceptResponsibility: false, startObservation: false, conclude: false, list: false };
  if (!actor?.configured) return none;
  const observation = theme.observation;
  const pending = !!observation?.responsibilityPending;
  const windowOpen = !!observation && now < observation.windowEnd;
  const manage = actor.capabilities.includes('manage-theme');
  const verify = actor.capabilities.includes('verify-theme');
  const recheck = theme.evidenceInsufficient && manage;
  const acceptResponsibility = pending && observation?.verifier === actor.id && verify;
  const startObservation = !theme.evidenceInsufficient && !pending && theme.status === '处理中' && manage && themeVerifierIds.length > 0 && readyToObserve;
  const conclude = !theme.evidenceInsufficient && !pending && theme.status === '待验证' && manage && verify && observation?.verifier === actor.id && observation.result == null && !windowOpen;
  return { recheck, acceptResponsibility, startObservation, conclude, list: recheck || acceptResponsibility || startObservation || conclude };
}

export type ImprovementActionCue = {
  confirmPlan: boolean;
  recheck: boolean;
  arrangeVerification: boolean;
  acceptArrangement: boolean;
  conclude: boolean;
  list: boolean;
};

export function improvementNeedsAction(item: {
  status: Improvement['status'];
  evidenceInsufficient: boolean;
  owner: string;
  executorId: string | null;
  executionPending?: boolean;
  priorExecutors?: readonly string[];
  review: { verifier: string; submittedBy: string; windowStart: number; acceptedAt: number | null; result: unknown | null } | null;
  reviews: readonly { submittedBy: string }[];
}, actor: ActionActor | null, verifiers: readonly { id: string }[], now = Date.now()): ImprovementActionCue {
  const none = { confirmPlan: false, recheck: false, arrangeVerification: false, acceptArrangement: false, conclude: false, list: false };
  if (!actor?.configured) return none;
  const self = actor.id;
  const execute = actor.capabilities.includes('execute');
  const verify = actor.capabilities.includes('verify-improvement');
  const ownsAction = execute && self === item.owner;
  const beforeRelease = item.status === '计划中' || item.status === '执行中';
  const eligible = verifiers.filter(verifier => verifier.id !== self && verifier.id !== item.executorId && !item.priorExecutors?.includes(verifier.id) && !item.reviews.some(review => review.submittedBy === verifier.id));
  const canSubmit = ownsAction && !item.executionPending && eligible.length > 0;
  const canRecheck = ownsAction && !item.executionPending && (beforeRelease || eligible.length > 0);
  const review = item.review;
  const independent = !!review && self !== item.executorId && self !== review.submittedBy && !item.priorExecutors?.includes(self) && !item.reviews.some(past => past.submittedBy === self);
  const confirmPlan = (!!item.executionPending || (!item.evidenceInsufficient && item.status === '计划中')) && execute && self === item.owner;
  const recheck = item.evidenceInsufficient && canRecheck;
  const waitingForAcceptance = !!review && review.acceptedAt == null;
  const arrangeVerification = !item.evidenceInsufficient && canSubmit && (item.status === '执行中' || item.status === '待验证') && !waitingForAcceptance;
  const windowStarted = !!review && now >= review.windowStart;
  const acceptArrangement = !item.evidenceInsufficient && !!review && review.acceptedAt == null && review.verifier === self && verify && independent && item.status === '待验证';
  const conclude = !item.evidenceInsufficient && !!review && review.verifier === self && verify && independent && review.result == null && item.status === '待验证' && (!!review.acceptedAt || windowStarted);
  return { confirmPlan, recheck, arrangeVerification, acceptArrangement, conclude, list: confirmPlan || recheck || arrangeVerification || acceptArrangement || conclude };
}

export function actionCueClass(needsAction: boolean, selected = false) {
  return [selected ? 'selected' : '', needsAction ? 'needs-action' : ''].filter(Boolean).join(' ');
}

export function nextWindowCueAt(now: number, windowEnds: readonly number[]) {
  const upcoming = windowEnds.filter(end => end > now);
  return upcoming.length ? Math.min(...upcoming) : null;
}
