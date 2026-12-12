import { z } from 'zod';
export const businessRole=z.enum(['product','technical']);
export const accountView=z.object({id:z.string(),username:z.string(),name:z.string(),administrator:z.boolean(),enabled:z.boolean(),version:z.number()});
export const accountList=z.object({accounts:z.array(accountView)});
export const spaceView=z.object({id:z.string(),name:z.string(),enabled:z.boolean()});
export const spaceList=z.object({spaces:z.array(spaceView)});
export const newAccount=z.object({username:z.string().trim().min(1).max(100),name:z.string().trim().min(1).max(100),password:z.string().min(16).max(256)}).strict();
export const accountChange=z.discriminatedUnion('action',[
 z.object({action:z.literal('disable')}),
 z.object({action:z.literal('reset-password'),password:z.string().min(16).max(256)}),
 z.object({action:z.literal('grant-admin')}),
 z.object({action:z.literal('revoke-admin'),space:z.string().min(1),role:businessRole}),
]);
export const newSpace=z.object({id:z.string().regex(/^[a-z][a-z0-9-]{0,49}$/),name:z.string().trim().min(1).max(100)}).strict();
export const membershipInput=z.object({accountId:z.string().min(1),role:businessRole.nullable()}).strict();
export const membershipList=z.object({members:z.array(z.object({accountId:z.string(),name:z.string(),role:businessRole,enabled:z.boolean()}))});
export const auditList=z.object({items:z.array(z.object({id:z.string(),actor:z.string(),action:z.string(),target:z.string(),space:z.string().nullable(),reason:z.string(),detail:z.record(z.string(),z.unknown()),occurredAt:z.number()}))});
export const transferInput=z.object({operationId:z.string().uuid(),kind:z.enum(['feedback','theme','improvement']),id:z.string().uuid(),version:z.number().int().nonnegative(),field:z.string().min(1),recipient:z.string().min(1),reason:z.string().trim().min(1).max(300)}).strict();
export const responsibilityList=z.object({items:z.array(z.object({kind:z.enum(['feedback','theme','improvement']),id:z.string(),title:z.string(),version:z.number(),field:z.string(),accountId:z.string().nullable(),expectedRole:businessRole,compatible:z.boolean()}))});
