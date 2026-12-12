import { principalSchema } from './identity.js';
import { z } from 'zod';

export const feedbackStatus = z.enum(['待处理', '待归因', '已归因']);
export const feedbackInput = z.object({
  recordId: z.string().min(1).max(120), kind: z.enum(['complaint', 'suggestion']),
  content: z.string().trim().min(1).max(10000), category: z.string().max(100),
  sourceStatus: z.string().max(40).nullable(),
  occurredAt: z.number().int().nonnegative().max(8640000000000000),
  updatedAt: z.number().int().nonnegative().max(8640000000000000),
});
export type FeedbackInput = z.infer<typeof feedbackInput>;
export const sourceDeletion = feedbackInput.pick({ recordId: true, kind: true, updatedAt: true }).extend({ operation: z.literal('delete') }).strict();
export const feedbackView = feedbackInput.extend({
  id: z.string().uuid(), space: z.string(), source: z.string().min(1),
  status: feedbackStatus, revision: z.number().int(), mode: z.enum(['synthetic', 'snapshot', 'api']),
  needsReview: z.boolean(), severity: z.enum(['P0', 'P1', 'P2', 'P3']).nullable().default(null),
});
export type Feedback = z.infer<typeof feedbackView>;
export const feedbackPageSize = 20;
export const feedbackQuery = z.object({
  q: z.string().trim().max(200).default(''), status: feedbackStatus.optional(),
  kind: z.enum(['complaint', 'suggestion']).optional(),
  page: z.coerce.number().int().nonnegative().optional(), focus: z.string().uuid().optional(),
}).strict().refine(query => query.page === undefined || query.focus === undefined);
export const feedbackCounts = z.object({ '全部': z.number(), '待处理': z.number(), '待归因': z.number(), '已归因': z.number() });
export const feedbackList = z.object({
  items: z.array(feedbackView), total: z.number(), counts: feedbackCounts,
  page: z.number().int().nonnegative(), hasPrev: z.boolean(), hasNext: z.boolean(),
  matched: z.boolean(),
});
export const feedbackBasis = z.object({ items: z.array(feedbackView) });
export const sessionView = z.object({ username: z.string(), space: z.string(), actor:principalSchema.optional() });
export const loginInput = z.object({ username: z.string().min(1).max(100), password: z.string().min(1).max(256) }).strict();
export const okResult = z.object({ ok: z.boolean() });
export const errorResult = z.object({ message: z.string() });
export const sourceMode = z.enum(['synthetic', 'snapshot', 'api']);
export const syncResult = z.object({
  added: z.number().int().nonnegative(), updated: z.number().int().nonnegative(), skipped: z.number().int().nonnegative(),
  rejected: z.number().int().nonnegative(), conflicts: z.number().int().nonnegative(), mode: sourceMode,
  invalid: z.number().int().nonnegative().default(0), sensitive: z.number().int().nonnegative().default(0),
  deleted: z.number().int().nonnegative().default(0),
  outcome: z.enum(['complete', 'partial', 'stopped']), attemptedAt: z.number(), finishedAt: z.number(),
  failure: z.enum(['SOURCE_UNAVAILABLE', 'SOURCE_INVALID', 'STOPPED']).nullable(),
});
export type SyncResult = z.infer<typeof syncResult>;
export const sourceStateView = z.object({ mode: sourceMode, stopped: z.boolean(), syncing: z.boolean(),
  expiresAt: z.number().nullable(),
  lastAttemptAt: z.number().nullable(), lastSuccessAt: z.number().nullable(), result: syncResult.nullable() });
export const clearInput = z.object({ confirmation: z.literal('清除已读反馈') }).strict();
export const clearFeedbackInput = z.object({ confirmation: z.literal('清除此反馈'), revision: z.number().int().positive() }).strict();
