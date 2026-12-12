import { eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { AppConfig } from './config.js';
import type { Role } from '../shared/identity.js';
import type { Improvement } from '../shared/improvements.js';
import { feedbackGovernance, improvements, themes } from './schema.js';
import { accountsFor } from './identity.js';
import { OperationError } from './errors.js';

interface Issue { kind:string; id:string; field:string; accountId:string|null; expectedRole:Role }
export function hasRole(config:AppConfig,id:string|null|undefined,role:Role) {
  return accountsFor(config).some(a=>a.id===id&&a.role===role);
}
export function assertProductOwner(config:AppConfig,id:string|null|undefined) {
  if(!hasRole(config,id,'product'))throw new OperationError(409,'业务负责人角色不兼容，请先完成显式角色映射或责任重新分配');
}
export function assertImprovementRoles(config:AppConfig,value:Improvement) {
  if(!hasRole(config,value.owner,'technical') || (value.executorId&&!hasRole(config,value.executorId,'technical')) ||
    (value.status==='待验证'&&value.review&&!hasRole(config,value.review.verifier,'product'))) {
    throw new OperationError(409,'在途改进责任与当前角色不兼容，请先完成显式角色映射或受控责任交接');
  }
}
export async function roleTransitionReport(db:NodePgDatabase,config:AppConfig) {
  config.assertSession?.();
  return db.transaction(async tx=>{
    const issues:Issue[]=[];
    const check=(kind:string,id:string,field:string,accountId:string|null|undefined,expectedRole:Role)=>{
      if(!hasRole(config,accountId,expectedRole))issues.push({kind,id,field,accountId:accountId??null,expectedRole});
    };
    for(const row of await tx.select().from(feedbackGovernance).where(eq(feedbackGovernance.space,config.space))) {
      for(const demand of row.value.demands)if(demand.owner)check('feedback',row.feedbackId,`demand:${demand.id}:owner`,demand.owner,'product');
    }
    for(const {id,value} of await tx.select().from(themes).where(eq(themes.space,config.space))) {
      if(value.status==='已解决'&&!value.evidenceInsufficient)continue;
      check('theme',id,'owner',value.owner,'product');
      if(value.status==='待验证'&&value.observation&&!value.observation.result)check('theme',id,'verifier',value.observation.verifier,'product');
    }
    for(const {id,value} of await tx.select().from(improvements).where(eq(improvements.space,config.space))) {
      if(['已完成','已取消'].includes(value.status)&&!value.evidenceInsufficient)continue;
      check('improvement',id,'owner',value.owner,'technical');
      if(value.executorId)check('improvement',id,'executorId',value.executorId,'technical');
      if(value.status==='待验证'&&value.review&&!value.review.result)check('improvement',id,'verifier',value.review.verifier,'product');
    }
    config.assertSession?.();
    return {accounts:accountsFor(config).map(({id,name,role})=>({id,name,role})),issues};
  },{isolationLevel:'repeatable read',accessMode:'read only'});
}
