import { createHmac } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { FeedbackInput } from '../shared/contracts.js';
import { analyses, deletedFeedback, feedback, feedbackGovernance, feedbackTraces, improvements, sourceState, themes } from './schema.js';
import { summarize } from './governance.js';
import type { Source } from './source.js';

type Transaction = Parameters<Parameters<NodePgDatabase['transaction']>[0]>[0];
type Control = Pick<typeof sourceState.$inferSelect, 'space' | 'controlKey' | 'expiresAt'>;
type FeedbackRow = typeof feedback.$inferSelect;
type Identity = Pick<FeedbackRow, 'kind' | 'recordId'> & { source?: string };

// The caller holds the source_state row lock in this transaction. Source ordering,
// authorization and revision checks stay with intake; all derived cleanup lives here.
export function sourceEvidence(tx: Transaction, control: Control, sourceId: string) {
  const { space } = control;
  const identityHash = ({ source = sourceId, kind, recordId }: Identity) => createHmac('sha256', control.controlKey)
    .update(JSON.stringify([space, source, kind, recordId])).digest('hex');

  async function isDeleted(identity: Identity) {
    const [row] = await tx.select().from(deletedFeedback).where(and(eq(deletedFeedback.space, space), eq(deletedFeedback.identityHash, identityHash(identity))));
    return !!row;
  }

  async function correct(previous: FeedbackRow, incoming: FeedbackInput, mode: Source['mode']) {
    const revision = previous.revision + 1;
    const [saved] = await tx.select({ id: feedbackGovernance.feedbackId }).from(feedbackGovernance).where(eq(feedbackGovernance.feedbackId, previous.id));
    const leftJudgment = previous.status === '待归因' || previous.status === '已归因';
    await tx.update(feedback).set({ ...incoming, mode, revision, needsReview: previous.needsReview || leftJudgment || !!saved })
      .where(and(eq(feedback.space, space), eq(feedback.id, previous.id)));
    await tx.delete(feedbackTraces).where(eq(feedbackTraces.feedbackId, previous.id));
    await tx.delete(analyses).where(eq(analyses.feedbackId, previous.id));
    await invalidateGovernance(tx, previous.id, revision);
    await revokeThemeEvidence(tx, space, previous.id, false);
  }

  async function remove(identity: Identity) {
    const where = and(eq(feedback.space, space), eq(feedback.source, identity.source ?? sourceId), eq(feedback.kind, identity.kind), eq(feedback.recordId, identity.recordId));
    const [existing] = await tx.select().from(feedback).where(where);
    // Also remember deletions that arrive before their source record.
    await tx.insert(deletedFeedback).values({ space, identityHash: identityHash(identity), deletedAt: Date.now(), expiresAt: control.expiresAt }).onConflictDoNothing();
    if (!existing) return;
    await tx.delete(feedbackTraces).where(eq(feedbackTraces.feedbackId, existing.id));
    await tx.delete(analyses).where(eq(analyses.feedbackId, existing.id));
    await revokeThemeEvidence(tx, space, existing.id, true);
    await tx.delete(feedbackGovernance).where(eq(feedbackGovernance.feedbackId, existing.id));
    await tx.delete(feedback).where(where);
  }

  async function clear() {
    await tx.delete(feedbackTraces).where(eq(feedbackTraces.space, space));
    await tx.delete(analyses).where(eq(analyses.space, space));
    await tx.delete(improvements).where(eq(improvements.space, space));
    await tx.delete(themes).where(eq(themes.space, space));
    await tx.delete(feedbackGovernance).where(eq(feedbackGovernance.space, space));
    await tx.delete(feedback).where(eq(feedback.space, space));
    await tx.delete(deletedFeedback).where(eq(deletedFeedback.space, space));
  }

  return { isDeleted, correct, remove, clear };
}

async function invalidateGovernance(tx: Transaction, id: string, revision: number) {
  const [saved] = await tx.select().from(feedbackGovernance).where(eq(feedbackGovernance.feedbackId, id));
  if (!saved) return;
  const value = summarize({ ...saved.value, version: saved.value.version + 1, revision, summary: '', demands: saved.value.demands.map(d => ({ ...d, text: '', evidence: '', notes: '', themeId: null, needsReview: true })), audit: saved.value.audit.map(a => ({ ...a, reason: '' })) });
  await tx.update(feedbackGovernance).set({ value }).where(eq(feedbackGovernance.feedbackId, id));
  await tx.update(feedback).set({ status: '待处理', needsReview: true }).where(eq(feedback.id, id));
}

// A source change revokes free text derived from it, including shared objects.
// Preserve only other supported structure; never keep an old quotation in history.
async function revokeThemeEvidence(tx: Transaction, space: string, id: string, deleted: boolean) {
  const rows = await tx.select().from(themes).where(eq(themes.space, space));
  const actions = await tx.select().from(improvements).where(eq(improvements.space, space));
  const active = await tx.select({ id: feedback.id }).from(feedback).where(eq(feedback.space, space));
  const affectedThemes = new Set(rows.filter(row => row.value.provenance.includes(id)).map(row => row.id));
  const affectedActions = new Set<string>();
  // Resolve all dependencies before erasing references. Observations can quote
  // shared actions, including in older rounds; those themes can support more actions.
  // Sets terminate cycles and ensure each object is revoked only once.
  let expanded = true;
  while (expanded) {
    expanded = false;
    for (const row of actions) {
      if (!affectedActions.has(row.id) && row.value.themeIds.some(themeId => affectedThemes.has(themeId))) {
        affectedActions.add(row.id); expanded = true;
      }
    }
    for (const row of rows) {
      if (affectedThemes.has(row.id)) continue;
      const observations = [...(row.value.observations ?? []), ...(row.value.observation ? [row.value.observation] : [])];
      if (observations.some(o => o.improvements.some(ref => affectedActions.has(ref.id)))) {
        affectedThemes.add(row.id); expanded = true;
      }
    }
  }
  const affected = rows.filter(row => affectedThemes.has(row.id));
  for (const row of affected) {
    const provenance = row.value.provenance.filter(origin => (!deleted || origin !== id) && active.some(f => f.id === origin));
    if (!provenance.length) await tx.delete(themes).where(eq(themes.id, row.id));
    else await tx.update(themes).set({ value: { ...row.value, provenance, version: row.value.version + 1, observation: null, observations: [], title: '问题主题（依据变更，待复核）', hypothesis: '', evidenceInsufficient: true, audit: row.value.audit.map(a => ({ ...a, reason: '' })) } }).where(eq(themes.id, row.id));
  }
  const remaining = await tx.select({ id: themes.id }).from(themes).where(eq(themes.space, space));
  for (const row of actions) {
    if (!affectedActions.has(row.id)) continue;
    const themeIds = row.value.themeIds.filter(themeId => remaining.some(t => t.id === themeId));
    if (!themeIds.length) await tx.delete(improvements).where(eq(improvements.id, row.id));
    else await tx.update(improvements).set({ value: { ...row.value, themeIds, version: row.value.version + 1, review: null, reviews: [], title: '改进项（依据变更，待复核）', description: '', verification: '', releaseVersion: '', releasedAt: null, evidence: '', evidenceInsufficient: true, audit: row.value.audit.map(a => ({ ...a, reason: '' })) } }).where(eq(improvements.id, row.id));
  }
}
