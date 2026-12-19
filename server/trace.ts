import { and, eq, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import {
  sampleRepository,
  sampleRevision,
  traceAction,
  traceView,
  traceQueue,
  type TraceView,
  type TraceSnapshot,
} from '../shared/trace.js';
import { sampleFiles } from '../shared/trace-sample.js';
import { advanceTrace, checkTrace, TraceConflict } from '../shared/trace-workflow.js';
import { readTraceRepository, traceHead } from './trace-repository.js';
import { feedback, feedbackTraces, sourceState } from './schema.js';
import { OperationError } from './errors.js';
import { principalFor, requireCapability } from './identity.js';
import type { AppConfig } from './config.js';
import { containsSensitiveText } from './privacy.js';

// Only registrations in this space can be selected. No client-supplied Git arguments.
export function traceService(db: NodePgDatabase, config: AppConfig) {
  const { space } = config;
  const member = principalFor(config);
  const role = member.role;
  if (role !== 'product' && role !== 'technical') throw new OperationError(403, '当前身份不参与代码复核。');
  requireCapability(config, role === 'technical' ? 'execute' : 'govern');
  const actor = { id: member.id, name: member.name, role } as const;
  const sources = (config.traceRepositories ?? []).filter((r) => r.space === space);
  const repositories =
    config.demoTraceSpace === space ? [sampleRepository] : sources.map(({ id, name }) => ({ id, name, sample: false }));
  const linked = and(eq(feedbackTraces.feedbackId, feedback.id), eq(feedbackTraces.space, feedback.space));
  const where = (id: string) => and(eq(feedback.id, id), eq(feedback.space, space));
  async function head(repositoryId: string) {
    if (config.demoTraceSpace === space && repositoryId === sampleRepository.id) return sampleRevision;
    const repo = sources.find((r) => r.id === repositoryId);
    if (!repo) return null;
    return traceHead(repo.root).catch(() => null);
  }
  async function read(id: string): Promise<TraceView> {
    const [row] = await db
      .select({ feedback, report: feedbackTraces.report })
      .from(feedback)
      .leftJoin(feedbackTraces, linked)
      .where(where(id));
    if (!row) throw new OperationError(404, '反馈不存在或无权访问。');
    let report = row.report;
    if (
      report &&
      (!repositories.some((r) => r.id === report!.repository.id && r.sample === report!.repository.sample) ||
        (actor.role === 'technical' && ['草稿', '依据不足'].includes(report.status)))
    )
      report = null;
    const stale = report !== null && (await head(report.repository.id)) !== report.commit;
    return traceView.parse({ feedback: row.feedback, report, role, repositories, stale });
  }
  async function pending() {
    requireCapability(config, 'execute');
    const rows = await db
      .select({
        feedbackId: feedback.id,
        recordId: feedback.recordId,
        category: feedback.category,
        repositoryId: sql<string>`${feedbackTraces.report}->'repository'->>'id'`,
        repository: sql<string>`${feedbackTraces.report}->'repository'->>'name'`,
        at: sql<string>`${feedbackTraces.report}->'history'->-1->>'at'`,
      })
      .from(feedbackTraces)
      .innerJoin(feedback, linked)
      .where(and(eq(feedbackTraces.space, space), sql`${feedbackTraces.report}->>'status'='待研发复核'`));
    return traceQueue.parse({
      items: rows
        .filter((row) => repositories.some((repo) => repo.id === row.repositoryId))
        .map((row) => ({ ...row, at: Number(row.at) }))
        .sort((a, b) => a.at - b.at),
    });
  }
  async function change(id: string, body: unknown) {
    const input = traceAction.parse(body);
    requireCapability(config, input.action === 'review' ? 'execute' : 'govern');
    if (containsSensitiveText(input.action === 'analyze' ? input.focus : input.note))
      throw new OperationError(400, '请移除个人信息后再提交。');
    if (input.action === 'analyze' && !repositories.some((r) => r.id === input.repositoryId))
      throw new OperationError(403, '当前空间未授权该仓库。');
    const view = await read(id);
    try {
      if (!checkTrace(view, input, actor)) return view;
      let snapshot: TraceSnapshot | undefined;
      if (input.action === 'analyze') {
        const repo = sources.find((r) => r.id === input.repositoryId);
        snapshot =
          config.demoTraceSpace === space
            ? { revision: sampleRevision, files: sampleFiles, truncated: false }
            : await readTraceRepository(
                repo!.root,
                input.focus + ' ' + view.feedback.category + ' ' + view.feedback.content,
              );
      }
      const report = advanceTrace(view, input, actor, snapshot);
      if (
        !(input.action === 'review' && input.decision === 'return') &&
        (await head(report.repository.id)) !== report.commit
      )
        throw new TraceConflict('仓库版本已变化或不可用，请重新分析。');
      // Keep Git I/O and analysis outside the source lock. Recheck after both before publishing evidence.
      return await db.transaction(async (tx) => {
        const [control] = await tx.select().from(sourceState).where(eq(sourceState.space, space)).for('update');
        if (!control || (control.expiresAt !== null && control.expiresAt <= Date.now()))
          throw new OperationError(410, '数据许可已到期。');
        const [current] = await tx
          .select({ revision: feedback.revision, report: feedbackTraces.report })
          .from(feedback)
          .leftJoin(feedbackTraces, linked)
          .where(where(id));
        config.assertSession?.();
        if (!current || current.revision !== input.revision) throw new TraceConflict('反馈已更正或移除，请重新打开。');
        const saved = current.report;
        if (saved?.history.some((e) => e.operationId === input.operationId && e.actorId === actor.id))
          return traceView.parse({ ...view, report: saved });
        const available =
          saved && repositories.some((r) => r.id === saved.repository.id && r.sample === saved.repository.sample);
        if ((available ? saved.version : 0) !== input.version) throw new TraceConflict('复核单已更新，请重新打开。');
        await tx
          .insert(feedbackTraces)
          .values({ space, feedbackId: id, report })
          .onConflictDoUpdate({ target: feedbackTraces.feedbackId, set: { report } });
        return traceView.parse({ ...view, report, stale: input.action === 'review' && view.stale });
      });
    } catch (error) {
      if (error instanceof TraceConflict) throw new OperationError(409, error.message);
      throw error;
    }
  }
  return { read, change, pending };
}
