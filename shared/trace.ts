import { z } from 'zod';
import { feedbackView } from './contracts.js';

const repositoryId = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/);
const engine = z.enum(['model', 'demo', 'rules']);
export const repositoryInfo = z.object({
  id: repositoryId,
  name: z.string().trim().min(1).max(80),
  sample: z.boolean(),
  engine: engine.optional(),
});
export const sampleRepository = { id: 'document-app', name: '文档协作应用', sample: true, engine: 'demo' as const };
export const sampleRevision = 'sample-v2';
export const traceFeedback = feedbackView.pick({
  id: true,
  recordId: true,
  revision: true,
  category: true,
  content: true,
});
const note = z.string().trim().max(800);
const focus = z.string().trim().max(120);
const base = z.object({
  operationId: z.string().uuid(),
  version: z.number().int().nonnegative(),
  revision: z.number().int().positive(),
});
export const traceAction = z.discriminatedUnion('action', [
  base
    .extend({ action: z.literal('analyze'), repositoryId, engine: engine.optional(), focus: focus.default('') })
    .strict(),
  base.extend({ action: z.literal('submit'), note: note.default('') }).strict(),
  base.extend({ action: z.literal('review'), decision: z.enum(['confirm', 'return']), note: note.min(1) }).strict(),
]);
const diagnostic = z.string().min(1).max(650);
const coordinate = z.number().int().positive();
const filePath = z.string().min(1).max(1024);
const symbolName = z.string().min(1).max(200);
const traceCall = z.object({
  caller: symbolName,
  callee: symbolName,
  path: filePath,
  line: coordinate,
  text: z.string().min(1).max(1500),
  targetPath: filePath,
  targetLine: coordinate,
});
const traceChange = z.object({
  commit: z.string().min(1).max(80),
  path: filePath,
  date: z.string().max(40),
  subject: z.string().max(140),
  patch: z.string().max(1200),
});
const traceAgent = z.object({
  mode: z.enum(['model', 'demo']),
  model: z.string().min(1).max(200),
  steps: z
    .array(
      z.object({
        tool: z.enum(['search', 'read', 'calls', 'history']),
        input: z.string().min(1).max(1080),
        count: z.number().int().nonnegative(),
      }),
    )
    .max(12),
  calls: z.array(traceCall).max(8),
  changes: z.array(traceChange).max(3),
});
export type TraceAgent = z.infer<typeof traceAgent>;
export type TraceCall = z.infer<typeof traceCall>;
export type TraceChange = z.infer<typeof traceChange>;
export const findings = z.object({
  agent: traceAgent.optional(),
  hypothesis: diagnostic,
  suggestion: diagnostic,
  verification: diagnostic,
  evidence: z
    .array(
      z.object({
        path: z.string().min(1).max(1024),
        start: z.number().int().positive(),
        end: z.number().int().positive(),
        snippet: z.string().min(1).max(1500),
        matchedLines: z.array(z.number().int().positive()).max(10).default([]),
        reason: z.string().min(1).max(240),
      }),
    )
    .max(3),
});
const event = z.object({
  operationId: z.string().uuid(),
  actorId: z.string(),
  actor: z.string(),
  at: z.number(),
  note,
  status: z.enum(['依据不足', '草稿', '待研发复核', '已确认', '已退回']),
  commit: z.string(),
  repository: z.string(),
});
export const traceReport = findings.extend({
  revision: z.number().int().positive(),
  version: z.number().int().positive(),
  repository: repositoryInfo,
  commit: z.string().min(1),
  focus,
  scanned: z.number().int().nonnegative(),
  truncated: z.boolean(),
  status: event.shape.status,
  history: z.array(event).min(1).max(20),
});
export const traceView = z.object({
  feedback: traceFeedback,
  repositories: z.array(repositoryInfo),
  report: traceReport.nullable(),
  role: z.enum(['product', 'technical']),
  stale: z.boolean(),
});
export const traceQueue = z.object({
  items: z.array(
    z.object({
      feedbackId: z.string().uuid(),
      recordId: z.string(),
      category: z.string(),
      repository: z.string(),
      at: z.number(),
    }),
  ),
});
export type TraceView = z.infer<typeof traceView>;
export type TraceReport = z.infer<typeof traceReport>;
export type TraceAction = z.infer<typeof traceAction>;
export type TraceActor = { id: string; name: string; role: 'product' | 'technical' };
export type TraceSnapshot = { revision: string; files: { path: string; content: string }[]; truncated: boolean };
