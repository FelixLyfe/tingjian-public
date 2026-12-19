import { sql } from 'drizzle-orm';
import { bigint, boolean, integer, primaryKey, check, jsonb, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { SyncResult } from '../shared/contracts.js';

export const installationSourceTable = pgTable('installation_source', {
  id: integer('id').primaryKey(),
  source: text('source').notNull(),
}, t => [check('installation_source_singleton', sql`${t.id} = 1`)]);

export const feedback = pgTable('feedback', {
  id: uuid('id').defaultRandom().primaryKey(),
  space: text('space').notNull(), source: text('source').notNull().default('default'),
  recordId: text('record_id').notNull(), kind: text('kind').notNull(),
  content: text('content').notNull(), category: text('category').notNull(), sourceStatus: text('source_status'),
  occurredAt: bigint('occurred_at', { mode: 'number' }).notNull(), updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
  severity: text('severity'), status: text('status').notNull().default('待处理'), revision: integer('revision').notNull().default(1), mode: text('mode').notNull(),
  needsReview: boolean('needs_review').notNull().default(false),
}, t => [uniqueIndex('feedback_source_identity').on(t.space, t.source, t.kind, t.recordId)]);

export const sourceState = pgTable('source_state', {
  space: text('space').primaryKey(), stopped: boolean('stopped').notNull().default(false),
  generation: integer('generation').notNull().default(0), activeRun: uuid('active_run'), leaseUntil: bigint('lease_until', { mode: 'number' }),
  expiresAt: bigint('expires_at', { mode: 'number' }),
  controlKey: uuid('control_key').defaultRandom().notNull(),
  lastAttemptAt: bigint('last_attempt_at', { mode: 'number' }), lastSuccessAt: bigint('last_success_at', { mode: 'number' }),
  result: jsonb('result').$type<SyncResult>(),
});

export const deletedFeedback = pgTable('deleted_feedback', {
  space: text('space').notNull(), identityHash: text('identity_hash').notNull(),
  deletedAt: bigint('deleted_at', { mode: 'number' }).notNull(),
  policyVersion: integer('policy_version').notNull().default(1), expiresAt: bigint('expires_at', { mode: 'number' }),
}, t => [uniqueIndex('deleted_feedback_identity').on(t.space, t.identityHash)]);

export const probeControl = pgTable('probe_control', {
  space: text('space').primaryKey(), calls: integer('calls').notNull().default(0),
  reservedMicros: bigint('reserved_micros', { mode: 'number' }).notNull().default(0),
  activeRun: uuid('active_run'), leaseUntil: bigint('lease_until', { mode: 'number' }),
});

export const feedbackGovernance = pgTable('feedback_governance', {
  feedbackId: uuid('feedback_id').primaryKey(), space: text('space').notNull(),
  value: jsonb('value').$type<import('../shared/governance.js').Governance>().notNull(),
});

export const themes = pgTable('themes', { id: uuid('id').primaryKey(), space: text('space').notNull(), value: jsonb('value').$type<import('../shared/themes.js').Theme>().notNull() });

export const improvements = pgTable('improvements', { id: uuid('id').primaryKey(), space: text('space').notNull(), value: jsonb('value').$type<import('../shared/improvements.js').Improvement>().notNull() });

export const analyses = pgTable('analyses', { feedbackId: uuid('feedback_id').primaryKey(), space: text('space').notNull(), value: jsonb('value').$type<import('../shared/analysis.js').AnalysisRecord>().notNull() });

export const platformAccounts = pgTable('platform_accounts', {
  id:text('id').primaryKey(),username:text('username').notNull().unique(),name:text('name').notNull(),
  passwordHash:text('password_hash').notNull(),administrator:boolean('administrator').notNull().default(false),
  enabled:boolean('enabled').notNull().default(true),version:integer('version').notNull().default(1),
});
export const platformSpaces = pgTable('platform_spaces', {id:text('id').primaryKey(),name:text('name').notNull(),enabled:boolean('enabled').notNull().default(true)});
export const platformMemberships = pgTable('platform_memberships', {
  accountId:text('account_id').notNull().references(()=>platformAccounts.id),space:text('space').notNull().references(()=>platformSpaces.id),role:text('role').notNull(),
},t=>[primaryKey({columns:[t.accountId,t.space]}),check('platform_memberships_role_check',sql`${t.role} IN ('product','technical')`)]);
export const platformAudit = pgTable('platform_audit', {
  id:uuid('id').primaryKey().defaultRandom(),actor:text('actor').notNull(),action:text('action').notNull(),target:text('target').notNull(),space:text('space'),
  reason:text('reason').notNull().default(''),detail:jsonb('detail').notNull().default({}),occurredAt:bigint('occurred_at',{mode:'number'}).notNull(),
});
export const platformInitialization = pgTable('platform_initialization',{id:integer('id').primaryKey()},t=>[check('platform_initialization_id_check',sql`${t.id}=1`)]);

export const feedbackTraces = pgTable('feedback_traces', {
  feedbackId: uuid('feedback_id').primaryKey(),
  space: text('space').notNull(),
  report: jsonb('report').$type<import('../shared/trace.js').TraceReport>().notNull(),
});
