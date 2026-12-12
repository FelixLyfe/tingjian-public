import { z } from 'zod';
import { category, storedCategory, mutation, severity } from './governance.js';
export const analysisOutput = z.object({ summary:z.string().trim().max(300), demands:z.array(z.object({text:z.string().trim().min(1).max(200),category:category.nullable(),evidence:z.string().trim().min(1).max(300)}).strict()).max(10), overflow:z.boolean() }).strict();
const storedAnalysis = analysisOutput.extend({
  demands: z.array(analysisOutput.shape.demands.element.extend({ category: storedCategory })).max(10),
});
export const analysisView = z.object({ id:z.string().uuid().nullable(),revision:z.number(),status:z.enum(['unconfigured','not_allowed','idle','running','valid','failed','invalidated']),reason:z.string(),result:storedAnalysis.nullable(),model:z.string(),promptVersion:z.string(),taxonomyVersion:z.string(),at:z.number().nullable(),durationMs:z.number(),timeoutSeconds:z.number().int().min(1).max(300).default(20),usage:z.object({inputTokens:z.number().nullable(),outputTokens:z.number().nullable()}).nullable(),calls:z.number(),maxCalls:z.number().nullable(),canAnalyze:z.boolean(),spaceBusy:z.boolean().default(false) });
export type Analysis = z.infer<typeof analysisView>;
export type AnalysisRecord = Analysis & {operationId:string;generation:number};
export const startAnalysis = z.object({operationId:z.string().uuid(),revision:z.number().int().positive(),rerun:z.boolean().default(false),automatic:z.boolean().default(false)}).strict();
export const confirmAnalysis = mutation.extend({analysisId:z.string().uuid(),suggestion:z.union([z.literal('summary'),z.number().int().min(0).max(9)]),decision:z.enum(['adopt','edit','ignore']),targetId:z.string().uuid().optional(),text:z.string().trim().max(300).optional(),category:category.nullable().optional(),severity:severity.nullable().optional(),owner:z.string().max(100).nullable().optional()}).strict();
