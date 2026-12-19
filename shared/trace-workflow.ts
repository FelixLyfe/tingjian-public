import { analyzeTrace } from './trace-analysis.js';
import {
  findings,
  traceReport,
  type TraceAction,
  type TraceActor,
  type TraceView,
  type TraceReport,
  type TraceSnapshot,
} from './trace.js';

export class TraceConflict extends Error {}

export function checkTrace(view: TraceView, input: TraceAction, actor: TraceActor) {
  const { report, feedback } = view;
  if ((input.action === 'review' ? 'technical' : 'product') !== actor.role)
    throw new TraceConflict('当前角色无法执行该操作。');
  if (input.revision !== feedback.revision) throw new TraceConflict('反馈已更正，请重新打开。');
  if (report?.history.some((e) => e.operationId === input.operationId && e.actorId === actor.id)) return false;
  if ((report?.version ?? 0) !== input.version) throw new TraceConflict('复核单已更新，请重新打开。');
  if (input.action === 'analyze') {
    if (report?.status === '待研发复核' && !view.stale) throw new TraceConflict('已经交给研发，请等待复核。');
    if (!view.repositories.some((r) => r.id === input.repositoryId)) throw new TraceConflict('当前空间未接入该仓库。');
  } else {
    if (!report || !report.evidence.length) throw new TraceConflict('缺少可复核的代码依据。');
    if (input.action === 'submit' && report.status !== '草稿') throw new TraceConflict('只有分析草稿可以提交。');
    if (input.action === 'review' && report.status !== '待研发复核') throw new TraceConflict('当前没有待复核的分析。');
    if (view.stale && !(input.action === 'review' && input.decision === 'return'))
      throw new TraceConflict('仓库版本已变化或不可用，请重新分析。');
    if (input.action === 'review' && report.history.at(-1)?.actorId === actor.id)
      throw new TraceConflict('请由其他研发成员复核。');
  }
  return true;
}

export function advanceTrace(
  view: TraceView,
  input: TraceAction,
  actor: TraceActor,
  snapshot?: TraceSnapshot,
  analysis?: ReturnType<typeof findings.parse>,
): TraceReport {
  if (!checkTrace(view, input, actor)) return view.report!;
  let report: TraceReport;
  if (input.action === 'analyze') {
    if (!snapshot) throw new TraceConflict('无法读取仓库。');
    const repository = view.repositories.find((r) => r.id === input.repositoryId)!;
    if (repository.engine === 'model' && analysis?.agent?.mode !== 'model')
      throw new TraceConflict('模型未返回可核实的分析。');
    const result = findings.parse(analysis ?? analyzeTrace(view.feedback, snapshot.files, input.focus));
    // Only publish evidence that can be read back at these exact source coordinates.
    for (const e of result.evidence) {
      const file = snapshot.files.find((f) => f.path === e.path);
      const lines = file?.content.split(/\r?\n/);
      if (
        !lines ||
        e.end > lines.length ||
        e.matchedLines.some((n) => n < e.start || n > e.end) ||
        e.end < e.start ||
        e.end - e.start >= 10 ||
        lines.slice(e.start - 1, e.end).join('\n') !== e.snippet
      )
        throw new TraceConflict('代码行与快照不一致，已停止生成复核单。');
    }
    report = {
      ...result,
      version: input.version + 1,
      revision: input.revision,
      repository,
      commit: snapshot.revision,
      focus: input.focus,
      scanned: snapshot.files.length,
      truncated: snapshot.truncated,
      status: result.evidence.length ? '草稿' : '依据不足',
      history: view.report?.history ?? [],
    };
  } else {
    const status = input.action === 'submit' ? '待研发复核' : input.decision === 'confirm' ? '已确认' : '已退回';
    report = { ...view.report!, version: input.version + 1, status };
  }
  report.history = [
    ...report.history.slice(-19),
    {
      operationId: input.operationId,
      actorId: actor.id,
      actor: actor.name,
      at: Date.now(),
      note: input.action === 'analyze' ? '' : input.note,
      status: report.status,
      commit: report.commit,
      repository: report.repository.name,
    },
  ];
  return traceReport.parse(report);
}
