import { z } from 'zod';
import type { AppConfig } from './config.js';
import { OperationError } from './errors.js';
import { principalSchema, roleCapabilities, roleSchema } from '../shared/identity.js';
export const accountSchema = z.object({id:z.string().min(1).max(100),username:z.string().min(1).max(100),password:z.string().min(16).max(256),name:z.string().min(1).max(100),role:roleSchema}).strict();
export type Principal = z.infer<typeof principalSchema>;
export type DemoAccount = z.infer<typeof accountSchema>;
export function accountsFor(config:Pick<AppConfig,'accounts'|'managedIdentity'>) {
  const accounts = z.array(accountSchema).min(config.managedIdentity?0:1).parse(config.accounts);
  if(accounts.some(a=>a.role==='super_admin'))throw new Error('Use explicit bootstrap administrator configuration');
  if(accounts.some(a=>a.id.startsWith('legacy:')))throw new Error('Reserved demo identity');
  if(new Set(accounts.map(a=>a.id)).size!==accounts.length || new Set(accounts.map(a=>a.username)).size!==accounts.length)throw new Error('Duplicate demo identity');
  return accounts;
}
export function capabilitiesFor(account:DemoAccount) { return [...roleCapabilities[account.role]]; }
export function membersFor(config:AppConfig,capability?:string){return accountsFor(config).filter(a=>!capability||capabilitiesFor(a).includes(capability)).map(({id,name})=>({id,name}));}
export function principalFor(config:AppConfig):Principal{if(!config.actor)throw new OperationError(401,'请先登录');return config.actor;}
export function requireCapability(config:AppConfig,capability:string){config.assertSession?.();const actor=principalFor(config);if(!actor.capabilities.includes(capability))throw new OperationError(403,'当前身份无此操作权限');return actor;}
