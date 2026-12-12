import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { feedback, probeControl, sourceState } from './schema.js';
import { modelAdapter, modelTimeoutSeconds, modelReservationMicros, modelBudgetAllows, modelCallsAvailable, probeReport, type ProbeReport, type ProbeSettings } from './model.js';

// This is a controlled developer command, never a browser endpoint.
export async function probeModel(db: NodePgDatabase, settings: ProbeSettings, space: string, feedbackId?: string): Promise<ProbeReport> {
  const start = Date.now(); const run = randomUUID();
  const timeoutMs = modelTimeoutSeconds(settings) * 1000;
  const result: ProbeReport = { inputClass: feedbackId ? 'unknown' : 'synthetic', model: settings.MODEL_ID, status: 'not_allowed', durationMs: 0, usage: null };
  const model = modelAdapter(settings);
  const key = eq(probeControl.space, space);
  const sourceKey = eq(sourceState.space, space);
  await db.insert(sourceState).values({ space }).onConflictDoNothing();
  await db.insert(probeControl).values({ space }).onConflictDoNothing();
  let revision = 0; let generation = 0; let content = '这是独立合成的模型连通测试，不包含用户反馈。';
  const reserved = await db.transaction(async tx => {
    const [source] = await tx.select().from(sourceState).where(sourceKey).for('update');
    const [control] = await tx.select().from(probeControl).where(key).for('update');
    const acquiredAt = Date.now();
    if (feedbackId) {
      if (settings.MODEL_ALLOW_FEEDBACK !== 'true' || source.stopped || !source.expiresAt || source.expiresAt <= acquiredAt) return false;
      const [row] = await tx.select().from(feedback).where(and(eq(feedback.id, feedbackId), eq(feedback.space, space)));
      if (!row || row.content.length > 2000) return false;
      result.inputClass = row.mode === 'synthetic' ? 'synthetic' : 'feedback';
      content = row.content; revision = row.revision; generation = source.generation;
    }
    if (control.activeRun && (control.leaseUntil ?? 0) > acquiredAt) { result.status = 'busy'; return false; }
    // Conservative reservation: up to 8 KB of input + instruction overhead, 128 output tokens.
    const micros = modelReservationMicros(settings, 10000, 128);
    if (!modelCallsAvailable(settings, control.calls) || !modelBudgetAllows(settings, control.reservedMicros + micros)) { result.status = 'quota_exceeded'; return false; }
    await tx.update(probeControl).set({ calls: control.calls + 1, reservedMicros: control.reservedMicros + micros, activeRun: run, leaseUntil: acquiredAt + Math.max(60000, timeoutMs + 10000) }).where(key);
    return true;
  });
  if (!reserved) return { ...result, durationMs: Date.now() - start };
  async function inputIsCurrent() {
    if (!feedbackId) return true;
    const [source] = await db.select().from(sourceState).where(sourceKey);
    const [row] = await db.select({ revision: feedback.revision }).from(feedback).where(and(eq(feedback.id, feedbackId), eq(feedback.space, space)));
    return !!row && row.revision === revision && !source.stopped && source.generation === generation && !!source.expiresAt && source.expiresAt > Date.now();
  }
  const controller = new AbortController(); let invalidated = false; let timedOut = false; let checking = false;
  const timeout = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
  const monitor = setInterval(() => {
    if (!feedbackId || checking) return; checking = true;
    void inputIsCurrent().then(current => { if (!current) { invalidated = true; controller.abort(); } })
      .catch(() => { invalidated = true; controller.abort(); }).finally(() => { checking = false; });
  }, 100);
  try {
    if (!(await inputIsCurrent())) { invalidated = true; controller.abort(); }
    const response = await model(content, controller.signal);
    if (!(await inputIsCurrent())) invalidated = true;
    if (invalidated) result.status = 'invalidated';
    else { result.status = 'success'; result.model = response.model; result.usage = response.usage; }
  } catch (error) {
    const status = typeof error === 'object' && error && 'statusCode' in error ? error.statusCode : undefined;
    result.status = invalidated ? 'invalidated' : timedOut ? 'timeout' : status === 401 || status === 403 ? 'authentication_failed' : 'failed';
  } finally { clearInterval(monitor); clearTimeout(timeout); content = ''; }
  result.durationMs = Date.now() - start;
  // No model body or source text is persisted, including late/invalidated results.
  await db.update(probeControl).set({ activeRun: null, leaseUntil: null }).where(and(key, eq(probeControl.activeRun, run)));
  return probeReport.parse(result);
}
