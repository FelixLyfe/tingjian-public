import { z } from 'zod';
import { containsSensitiveText } from './privacy.js';
import { randomUUID } from 'node:crypto';
import { and, count, desc, eq, or, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { feedbackInput, feedbackPageSize, feedbackView, feedbackQuery, sourceDeletion, sourceStateView, type SyncResult } from '../shared/contracts.js';
import { feedback, sourceState } from './schema.js';
import type { Source } from './source.js';

import { OperationError } from './errors.js';
export { OperationError } from './errors.js';
import { sourceEvidence } from './source-evidence.js';

// Deterministic minimum check; never claims that arbitrary free text is anonymous.
// Source approval/pre-redaction remains required for real input.


export function feedbackService(db: NodePgDatabase, space: string, source: Source, sourceId: string) {
  const key = eq(sourceState.space, space);
  async function ensureState() {
    await db.insert(sourceState).values({ space, expiresAt: source.expiresAt ?? null }).onConflictDoNothing();
    if (source.expiresAt) await db.update(sourceState).set({ expiresAt: sql`LEAST(COALESCE(${sourceState.expiresAt}, ${source.expiresAt}), ${source.expiresAt})` }).where(key);
  }
  async function state() {
    await enforceRetention();
    await ensureState();
    const [row] = await db.select().from(sourceState).where(key);
    return sourceStateView.parse({ ...row, mode: source.mode, syncing: !!row.activeRun && (row.leaseUntil ?? 0) > Date.now() });
  }
  async function sync(existingOnly=false) {
    await enforceRetention();
    await ensureState();
    const run = randomUUID();
    const attemptedAt = Date.now();
    const generation = await db.transaction(async tx => {
      const [current] = await tx.select().from(sourceState).where(key).for('update');
      if (current.stopped) throw new OperationError(409, '已停止读取');
      if (current.activeRun && (current.leaseUntil ?? 0) > attemptedAt) throw new OperationError(409, '同步正在进行，请稍后查看结果');
      await tx.update(sourceState).set({ activeRun: run, leaseUntil: attemptedAt + 60000, lastAttemptAt: attemptedAt }).where(key);
      return current.generation;
    });
    const result: SyncResult = { added: 0, updated: 0, skipped: 0, rejected: 0, conflicts: 0, invalid: 0, sensitive: 0, deleted: 0, mode: source.mode, outcome: 'complete', attemptedAt, finishedAt: 0, failure: null };
    try {
      for await (const raw of source.read()) {
        const parsed = feedbackInput.safeParse(raw);
        const deletion = sourceDeletion.safeParse(raw);
        if (!parsed.success && !deletion.success) { result.rejected++; result.invalid++; continue; }
        if (parsed.success && [parsed.data.recordId, parsed.data.content, parsed.data.category, parsed.data.sourceStatus ?? ''].some(containsSensitiveText)) { result.rejected++; result.sensitive++; continue; }
        const item = deletion.success ? deletion.data : parsed.data!;
        await db.transaction(async tx => {
          const [current] = await tx.select().from(sourceState).where(key).for('update');
          if (current.stopped || current.generation !== generation || current.activeRun !== run || (current.expiresAt && current.expiresAt <= Date.now())) throw new OperationError(409, '已停止读取');
          await tx.update(sourceState).set({ leaseUntil: Date.now() + 60000 }).where(key);
          const evidence = sourceEvidence(tx, current, sourceId);
          if (await evidence.isDeleted(item)) { result.skipped++; return; }
          const identity = and(eq(feedback.space, space), eq(feedback.source, sourceId), eq(feedback.kind, item.kind), eq(feedback.recordId, item.recordId));
          const [existing] = await tx.select().from(feedback).where(identity);
          if ('operation' in item) {
            if (source.revisionOrder !== 'monotonic-time' || (existing && item.updatedAt <= existing.updatedAt)) { result.conflicts++; return; }
            await evidence.remove(item);
            result.deleted++; return;
          }
          if (!existing&&existingOnly) { result.skipped++; return; }
          if (!existing) { await tx.insert(feedback).values({ ...item, space, source: sourceId, mode: source.mode, status: '待处理' }); result.added++; }
          else if (existing.content === item.content && existing.category === item.category && existing.sourceStatus === item.sourceStatus && existing.occurredAt === item.occurredAt) {
            if (source.revisionOrder === 'monotonic-time' && item.updatedAt > existing.updatedAt) await tx.update(feedback).set({ updatedAt: item.updatedAt }).where(identity);
            result.skipped++;
          } else if (source.revisionOrder === 'monotonic-time' && item.updatedAt > existing.updatedAt) {
            await evidence.correct(existing, item, source.mode);
            result.updated++;
          } else result.conflicts++;
        });
      }
    } catch (error) {
      result.outcome = error instanceof OperationError ? 'stopped' : 'partial';
      result.failure = error instanceof OperationError ? 'STOPPED' : 'SOURCE_UNAVAILABLE';
    }
    result.finishedAt = Date.now();
    await db.transaction(async tx => {
      const [current] = await tx.select().from(sourceState).where(key).for('update');
      if (current.generation !== generation || current.activeRun !== run) { result.outcome = 'stopped'; result.failure = 'STOPPED'; return; }
      await tx.update(sourceState).set({ activeRun: null, leaseUntil: null, result,
        ...(result.outcome === 'complete' ? { lastSuccessAt: result.finishedAt } : {}) }).where(key);
    });
    return result;
  }
  async function stop(clear: boolean) {
    await ensureState();
    await db.transaction(async tx => {
      const [control] = await tx.select().from(sourceState).where(key).for('update');
      await tx.update(sourceState).set({ stopped: true, generation: sql`${sourceState.generation} + 1`, activeRun: null, leaseUntil: null,
        ...(clear ? { result: null, lastAttemptAt: null, lastSuccessAt: null } : {}) }).where(key);
      if (clear) await sourceEvidence(tx, control, sourceId).clear();
    });
    return { ok: true };
  }
  async function enforceRetention() {
    await ensureState();
    const [current] = await db.select().from(sourceState).where(key);
    if (current.expiresAt && current.expiresAt <= Date.now()) {
      if (!current.stopped || current.lastAttemptAt !== null || current.result) await stop(true);
      return true;
    }
    return false;
  }
  async function remove(id: string, revision: number) {
    await ensureState();
    await db.transaction(async tx => {
      const [control] = await tx.select().from(sourceState).where(key).for('update');
      const identity = and(eq(feedback.space, space), eq(feedback.id, id));
      const [row] = await tx.select().from(feedback).where(identity);
      if (!row) throw new OperationError(404, '反馈不存在或无权访问');
      if (row.revision !== revision) throw new OperationError(409, '反馈已更新，请刷新后重新确认清除');
      await sourceEvidence(tx, control, sourceId).remove(row);
    });
    return { ok: true };
  }
  const newestFirst = [desc(feedback.occurredAt), feedback.source, feedback.kind, feedback.recordId] as const;
  function newerThan(bound: { occurredAt: number; source: string; kind: string; recordId: string }) {
    return sql`(${feedback.occurredAt} > ${bound.occurredAt} OR (${feedback.occurredAt} = ${bound.occurredAt} AND ${feedback.source} < ${bound.source}) OR (${feedback.occurredAt} = ${bound.occurredAt} AND ${feedback.source} = ${bound.source} AND ${feedback.kind} < ${bound.kind}) OR (${feedback.occurredAt} = ${bound.occurredAt} AND ${feedback.source} = ${bound.source} AND ${feedback.kind} = ${bound.kind} AND ${feedback.recordId} < ${bound.recordId}))`;
  }
  function keywordWhere(q: string, kind?: 'complaint' | 'suggestion') {
    return and(eq(feedback.space, space), kind ? eq(feedback.kind, kind) : undefined, q ? or(sql`strpos(lower(${feedback.content}), lower(${q})) > 0`, sql`strpos(lower(${feedback.category}), lower(${q})) > 0`) : undefined);
  }
  async function list(query: z.infer<typeof feedbackQuery>) {
    const where = keywordWhere(query.q, query.kind);
    const filtered = and(where, query.status ? eq(feedback.status, query.status) : undefined);
    return db.transaction(async tx => {
      const groups = await tx.select({ status: feedback.status, count: count() }).from(feedback).where(where).groupBy(feedback.status);
      const counts = { '全部': 0, '待处理': 0, '待归因': 0, '已归因': 0 };
      for (const group of groups) { counts['全部'] += Number(group.count); if (group.status in counts) counts[group.status as keyof typeof counts] = Number(group.count); }
      const [{ value }] = await tx.select({ value: count() }).from(feedback).where(filtered);
      const total = Number(value);
      let page = query.page ?? 0;
      let matched = true;
      if (query.focus) {
        const [target] = await tx.select().from(feedback).where(and(eq(feedback.id, query.focus), eq(feedback.space, space)));
        if (!target) throw new OperationError(404, '反馈不存在或无权访问');
        const [visible] = await tx.select().from(feedback).where(and(filtered, eq(feedback.id, query.focus)));
        if (!visible) matched = false;
        else {
          const [{ value: newer }] = await tx.select({ value: count() }).from(feedback).where(and(filtered, newerThan(visible)));
          page = Math.floor(Number(newer) / feedbackPageSize);
        }
      }
      const lastPage = total === 0 ? 0 : Math.ceil(total / feedbackPageSize) - 1;
      if (page > lastPage) page = lastPage;
      const rows = await tx.select().from(feedback).where(filtered).orderBy(...newestFirst).limit(feedbackPageSize).offset(page * feedbackPageSize);
      const items = rows.map(row => feedbackView.parse(row));
      return { items, total, counts, page, hasPrev: page > 0, hasNext: (page + 1) * feedbackPageSize < total, matched };
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
  }
  async function basis() {
    const rows = await db.select().from(feedback).where(eq(feedback.space, space)).orderBy(...newestFirst);
    return { items: rows.map(row => feedbackView.parse(row)) };
  }
  async function read(id: string) {
    const [row] = await db.select().from(feedback).where(and(eq(feedback.id, id), eq(feedback.space, space)));
    if (!row) throw new OperationError(404, '反馈不存在或无权访问');
    return feedbackView.parse(row);
  }
  return { state, sync, stop, enforceRetention, remove, list, basis, read };
}
