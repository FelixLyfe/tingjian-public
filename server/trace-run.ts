import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { TraceSnapshot, TraceView } from '../shared/trace.js';
import type { AppConfig } from './config.js';
import { OperationError } from './errors.js';
import { modelBudgetAllows, modelCallsAvailable, modelReservationMicros, modelTimeoutSeconds } from './model.js';
import { feedback, feedbackTraces, probeControl, sourceState } from './schema.js';
import { analyzeWithAgent } from './trace-agent.js';
import { traceHead } from './trace-repository.js';

// Share the existing space lease with feedback analysis and probes. Only short database
// transactions surround a reservation or publication; no locks span a model request.
export function traceRun(
  db: NodePgDatabase,
  config: AppConfig,
  view: TraceView,
  root: string,
  snapshot: TraceSnapshot,
  signal: AbortSignal,
  assertAccess: () => Promise<void>,
) {
  const { space } = config;
  if (!config.modelSettings) throw new OperationError(503, '该仓库已启用 Agent，请先配置模型服务。');
  const settings = config.modelSettings;
  const id = randomUUID();
  const quota = eq(probeControl.space, space);
  const timeout = modelTimeoutSeconds(settings) * 1000;
  const deadline = AbortSignal.timeout(timeout);
  const invalidated = new AbortController();
  const stop = AbortSignal.any([signal, deadline, invalidated.signal]);
  let generation: number | undefined;

  function checkCancellation() {
    if (invalidated.signal.aborted) throw invalidated.signal.reason;
    if (signal.aborted) throw new OperationError(499, '排查已取消。');
    if (deadline.aborted) throw new OperationError(504, '模型排查超时，未生成复核单。');
  }

  async function check(tx: NodePgDatabase) {
    checkCancellation();
    if (config.managedIdentity) await tx.execute(sql`SELECT pg_advisory_xact_lock_shared(71921001)`);
    await assertAccess();
    const [source] = await tx.select().from(sourceState).where(eq(sourceState.space, space)).for('update');
    if (!source || (source.expiresAt !== null && source.expiresAt <= Date.now()))
      throw new OperationError(410, '数据许可已到期。');
    const [row] = await tx
      .select({ mode: feedback.mode, revision: feedback.revision, report: feedbackTraces.report })
      .from(feedback)
      .leftJoin(feedbackTraces, and(eq(feedbackTraces.feedbackId, feedback.id), eq(feedbackTraces.space, space)))
      .where(and(eq(feedback.id, view.feedback.id), eq(feedback.space, space)));
    if (
      !row ||
      row.revision !== view.feedback.revision ||
      (generation !== undefined && generation !== source.generation)
    )
      throw new OperationError(409, '反馈或来源已变化，请重新打开。');
    if (
      row.report &&
      view.repositories.some(
        (repo) => repo.id === row.report!.repository.id && repo.sample === row.report!.repository.sample,
      ) &&
      row.report.version !== view.report?.version
    )
      throw new OperationError(409, '复核单已更新，请重新打开。');
    if (source.stopped || (row.mode !== 'synthetic' && (settings.MODEL_ALLOW_FEEDBACK !== 'true' || !source.expiresAt)))
      throw new OperationError(403, '反馈来源已停接或未获准发送给模型。');
    const [control] = await tx.select().from(probeControl).where(quota).for('update');
    if (generation === undefined) {
      if (control.activeRun && (control.leaseUntil ?? 0) > Date.now())
        throw new OperationError(409, '空间已有模型调用，请稍后重试。');
    } else if (control.activeRun !== id || (control.leaseUntil ?? 0) <= Date.now()) {
      throw new OperationError(409, '本次模型排查已失效，请重新分析。');
    }
    checkCancellation();
    return { control, source };
  }

  async function analyze(focus: string) {
    await db.insert(probeControl).values({ space }).onConflictDoNothing();
    async function current() {
      await db.transaction(async (tx) => {
        await check(tx);
      });
    }
    // Revoke even during a slow provider response. Never start a later tool batch on a stale grant.
    let checking: Promise<void> | undefined;
    const monitor = setInterval(() => {
      if (generation === undefined || checking || stop.aborted) return;
      checking = current()
        .catch((error) => {
          invalidated.abort(
            error instanceof OperationError ? error : new OperationError(409, '无法核实排查权限，已中止。'),
          );
        })
        .finally(() => {
          checking = undefined;
        });
    }, 1000);
    try {
      return await analyzeWithAgent(
        settings,
        root,
        snapshot,
        view.feedback,
        focus,
        stop,
        async (bytes, tokens) => {
          if ((await traceHead(root, stop)) !== snapshot.revision)
            throw new OperationError(409, '仓库版本已变化，请重新分析。');
          await db.transaction(async (tx) => {
            const { control, source } = await check(tx);
            const reservedMicros = control.reservedMicros + modelReservationMicros(settings, bytes, tokens);
            if (!modelCallsAvailable(settings, control.calls) || !modelBudgetAllows(settings, reservedMicros))
              throw new OperationError(429, '模型调用次数或费用额度不足，排查已停止。');
            await tx
              .update(probeControl)
              .set({
                calls: control.calls + 1,
                reservedMicros,
                activeRun: id,
                leaseUntil: Date.now() + timeout + 10000,
              })
              .where(quota);
            generation = source.generation;
          });
        },
        current,
      );
    } catch (error) {
      checkCancellation();
      if (error instanceof OperationError) throw error;
      throw new OperationError(502, '模型服务调用失败，未生成复核单。请检查模型配置。');
    } finally {
      clearInterval(monitor);
      await checking;
    }
  }
  async function close() {
    await db
      .update(probeControl)
      .set({ activeRun: null, leaseUntil: null })
      .where(and(quota, eq(probeControl.activeRun, id)));
  }
  return { analyze, check, close };
}
