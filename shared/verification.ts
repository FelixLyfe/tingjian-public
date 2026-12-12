import { principalSchema } from './identity.js';
import { z } from 'zod';
export const conclusion=z.object({actor:z.string(),at:z.number(),pass:z.boolean(),note:z.string(),evidence:z.string()});
export const reviewRecord=z.object({submission:z.object({improvementVersion:z.number(),releaseVersion:z.string(),releasedAt:z.number(),evidence:z.string(),verification:z.string()}).nullable().default(null),round:z.number().int().positive(),submittedBy:z.string(),submittedAt:z.number(),verifier:z.string(),windowStart:z.number(),windowEnd:z.number(),acceptedBy:z.string().nullable(),acceptedAt:z.number().nullable(),result:conclusion.nullable()});
const operation=z.object({operationId:z.string().uuid(),version:z.number().int().positive()});
const evidence=z.object({releaseVersion:z.string().trim().min(1).max(100),releasedAt:z.number().int().nonnegative(),evidence:z.string().trim().min(1).max(500),verification:z.string().trim().min(1).max(500),verifier:z.string().min(1),windowStart:z.number().int().nonnegative(),windowEnd:z.number().int().nonnegative()});
const recheck=operation.extend({title:z.string().trim().min(1).max(120),description:z.string().trim().min(1).max(1000),reason:z.string().trim().min(1).max(300),themes:z.array(z.object({id:z.string().uuid(),version:z.number().int().positive()}).strict()).min(1).max(20)});
export const reviewAction=z.discriminatedUnion('action',[
 recheck.extend({action:z.literal('recheck'),...evidence.shape}).strict(),
 recheck.extend({action:z.literal('recheck-plan'),verification:z.string().trim().min(1).max(500)}).strict(),
 operation.extend({action:z.literal('submit'),...evidence.shape}).strict(),
 operation.extend({action:z.literal('decide'),round:z.number().int().positive(),pass:z.boolean(),note:z.string().trim().min(1).max(1000),evidence:z.string().trim().min(1).max(500)}).strict(),
 operation.extend({action:z.literal('accept-decide'),round:z.number().int().positive(),pass:z.boolean(),note:z.string().trim().min(1).max(1000),evidence:z.string().trim().min(1).max(500)}).strict(),
 operation.extend({action:z.literal('accept'),round:z.number().int().positive()}).strict(),
]);
export const verificationConfig=z.object({actor:principalSchema,verifiers:z.array(z.object({id:z.string(),name:z.string()})),themeVerifiers:z.array(z.object({id:z.string(),name:z.string()})).default([]),expiresAt:z.number().nullable()});
export const sourceBasis=z.object({id:z.string().uuid(),revision:z.number(),governanceVersion:z.number()});
export const observationRecord=z.object({responsibilityPending:z.boolean().optional(),verifier:z.string().nullable().default(null),hypothesis:z.string().default(''),round:z.number().int().positive(),improvements:z.array(z.object({id:z.string().uuid(),version:z.number()})),basis:z.array(sourceBasis),scope:z.string(),method:z.string(),criteria:z.string(),windowStart:z.number(),windowEnd:z.number(),evidenceSource:z.string(),startedBy:z.string(),startedAt:z.number(),submission:z.object({actor:z.string(),at:z.number(),note:z.string(),evidence:z.string()}).nullable(),result:conclusion.nullable(),valid:z.boolean()});
export const observationAction=z.discriminatedUnion('action',[
 operation.extend({action:z.literal('accept-responsibility'),round:z.number().int().positive()}).strict(),
 operation.extend({action:z.literal('recheck'),feedbackId:z.string().uuid(),revision:z.number().int().positive(),title:z.string().trim().min(1).max(120),hypothesis:z.string().trim().min(1).max(500),evidence:z.string().trim().min(1).max(300),reason:z.string().trim().min(1).max(300)}).strict(),
 operation.extend({action:z.literal('start'),verifier:z.string().min(1),improvements:z.array(z.object({id:z.string().uuid(),version:z.number().int().positive()}).strict()).min(1).max(20),scope:z.string().trim().min(1).max(500),method:z.string().trim().min(1).max(500),criteria:z.string().trim().min(1).max(500),windowStart:z.number().int().nonnegative(),windowEnd:z.number().int().nonnegative(),evidenceSource:z.string().trim().min(1).max(500)}).strict(),
 operation.extend({action:z.literal('conclude'),round:z.number().int().positive(),pass:z.boolean(),note:z.string().trim().min(1).max(1000),evidence:z.string().trim().min(1).max(500)}).strict(),
]);

export const reviewRecheckInput=reviewAction.options[0].extend({action:z.literal('recheck').default('recheck')});
export const observationRecheckInput=observationAction.options[1].extend({action:z.literal('recheck').default('recheck')});
