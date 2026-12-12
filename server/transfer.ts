import { isDeepStrictEqual } from 'node:util';
import type pg from 'pg';
import { transferInput } from '../shared/platform.js';
import { improvementView } from '../shared/improvements.js';
import { themeRecord } from '../shared/themes.js';
import { governanceView } from '../shared/governance.js';
import { summarize } from './governance.js';
import { OperationError } from './errors.js';

export async function transferResponsibility(client:pg.PoolClient,actor:string,space:string,raw:unknown){
 const input=transferInput.parse(raw);
 // Business mutations use this same space lock before loading their record/version.
 await client.query('SELECT space FROM source_state WHERE space=$1 FOR UPDATE',[space]);
 const previous=(await client.query('SELECT detail FROM platform_audit WHERE action=$1 AND target=$2 AND space=$3 AND detail->>\'operationId\'=$4',['transfer',input.id,space,input.operationId])).rows[0];
 if(previous){if(!isDeepStrictEqual(previous.detail.input,input))throw new OperationError(409,'操作标识已用于其他交接');return {ok:true};}
 const target=(await client.query('SELECT m.role FROM platform_memberships m JOIN platform_accounts a ON a.id=m.account_id WHERE m.space=$1 AND a.id=$2 AND a.enabled AND NOT a.administrator',[space,input.recipient])).rows[0];
 const expected=input.kind==='improvement'&&input.field==='execution'?'technical':'product';
 if(target?.role!==expected)throw new OperationError(409,'接收人必须是此空间内具备相应角色的有效业务账号');
 const table=input.kind==='feedback'?'feedback_governance':input.kind==='theme'?'themes':'improvements';
 const key=input.kind==='feedback'?'feedback_id':'id';
 const row=(await client.query(`SELECT value FROM ${table} WHERE ${key}=$1 AND space=$2 FOR UPDATE`,[input.id,space])).rows[0];
 if(!row)throw new OperationError(404,'事项不存在或无权访问');
 if(row.value.version!==input.version)throw new OperationError(409,'事项版本已变化，请重新读取');
 let from:string|null=null;
 let value;
 if(input.kind==='improvement'){
  const item=improvementView.parse(row.value);value=item;
  if(item.status==='已完成'&&!item.evidenceInsufficient)throw new OperationError(409,'不能转交已完成事项');
  if(input.field==='execution'){
   from=item.owner;
   item.priorExecutors=[...new Set([...(item.priorExecutors??[]),...(item.executorId?[item.executorId]:[]),...item.reviews.map(r=>r.submittedBy),...(item.review?[item.review.submittedBy]:[])])];
   if(item.review?.verifier===input.recipient)throw new OperationError(409,'执行责任不能转交给本轮改进验证人');
   item.owner=input.recipient;item.executorId=input.recipient;item.executionPending=true;
  }else if(input.field==='verifier'&&item.review&&!item.review.result&&item.status==='待验证'){
   const forbidden=[item.executorId,item.owner,...(item.priorExecutors??[]),item.review.submittedBy,...item.reviews.map(r=>r.submittedBy)];
   if(forbidden.includes(input.recipient))throw new OperationError(409,'历史执行或交付提交人不能做自己交付的改进验证');
   from=item.review.verifier;item.reviews=[...item.reviews,{...item.review}];
   item.reviewRound=Math.max(item.reviewRound,item.review.round)+1;
   item.review={...item.review,verifier:input.recipient,round:item.reviewRound,acceptedAt:null,acceptedBy:null};
  }else throw new OperationError(400,'当前事项没有此待交接责任');
 }else if(input.kind==='theme'){
  const item=themeRecord.parse(row.value);value=item;
  if(item.status==='已解决'&&!item.evidenceInsufficient)throw new OperationError(409,'不能转交已解决主题');
  if(input.field==='owner'){from=item.owner;item.owner=input.recipient;}
  else if(input.field==='verifier'&&item.observation&&!item.observation.result&&item.status==='待验证'){
   from=item.observation.verifier;item.observations=[...item.observations,{...item.observation}];
   item.observationRound=Math.max(item.observationRound,item.observation.round)+1;
   item.observation={...item.observation,verifier:input.recipient,round:item.observationRound,responsibilityPending:true};
  }else throw new OperationError(400,'当前主题没有此待交接责任');
 }else{
  const item=governanceView.parse(row.value);value=item;
  const demand=item.demands.find(d=>`demand:${d.id}:owner`===input.field);
  if(!demand)throw new OperationError(400,'诉求责任不存在');
  // Attribution is not completion; only an effectively resolved theme closes the responsibility.
  if(demand.themeId){const theme=(await client.query('SELECT value FROM themes WHERE id=$1 AND space=$2',[demand.themeId,space])).rows[0]?.value;if(theme?.status==='已解决'&&!theme.evidenceInsufficient)throw new OperationError(409,'不能转交已闭环诉求');}
  if(!demand.category||!demand.severity)throw new OperationError(409,'请先完成分类和级别确认');
  from=demand.owner;demand.owner=input.recipient;demand.firstAssignedAt??=Date.now();
  const updated=summarize(item);value=updated;
  await client.query('UPDATE feedback SET status=$3,severity=$4,needs_review=$5 WHERE id=$1 AND space=$2',[input.id,space,updated.status,updated.severity,updated.demands.some(d=>d.needsReview)]);
 }
 if(from===input.recipient)throw new OperationError(409,'接收人与当前责任人相同');
 value.version+=1;
 value.audit.push({operationId:input.operationId,actor,at:Date.now(),action:'管理员转交责任',target:input.field,reason:input.reason,revision:'revision' in value?value.revision:0,version:value.version,changes:{owner:[from,input.recipient]}});
 await client.query(`UPDATE ${table} SET value=$3 WHERE ${key}=$1 AND space=$2`,[input.id,space,JSON.stringify(value)]);
 await client.query('INSERT INTO platform_audit(actor,action,target,space,reason,detail,occurred_at) VALUES($1,$2,$3,$4,$5,$6,$7)',[actor,'transfer',input.id,space,input.reason,JSON.stringify({operationId:input.operationId,input,from,to:input.recipient}),Date.now()]);
 return {ok:true};
}

export async function responsibilities(pool:pg.Pool,space:string){
 const eligible=(await pool.query('SELECT a.id,m.role FROM platform_memberships m JOIN platform_accounts a ON a.id=m.account_id WHERE m.space=$1 AND a.enabled AND NOT a.administrator',[space])).rows;
 const items:{kind:'feedback'|'theme'|'improvement';id:string;title:string;version:number;field:string;accountId:string|null;expectedRole:'product'|'technical';compatible:boolean}[]=[];
 function add(kind:'feedback'|'theme'|'improvement',id:string,title:string,version:number,field:string,accountId:string|null,expectedRole:'product'|'technical'){
  items.push({kind,id,title,version,field,accountId,expectedRole,compatible:eligible.some(a=>a.id===accountId&&a.role===expectedRole)});
 }
 for(const row of (await pool.query('SELECT id,value FROM improvements WHERE space=$1',[space])).rows){const v=improvementView.parse(row.value);if(v.status==='已完成'&&!v.evidenceInsufficient)continue;add('improvement',row.id,v.title,v.version,'execution',v.owner,'technical');if(v.status==='待验证'&&v.review&&!v.review.result)add('improvement',row.id,v.title,v.version,'verifier',v.review.verifier,'product');}
 for(const row of (await pool.query('SELECT id,value FROM themes WHERE space=$1',[space])).rows){const v=themeRecord.parse(row.value);if(v.status==='已解决'&&!v.evidenceInsufficient)continue;add('theme',row.id,v.title,v.version,'owner',v.owner,'product');if(v.status==='待验证'&&v.observation&&!v.observation.result)add('theme',row.id,v.title,v.version,'verifier',v.observation.verifier,'product');}
 const rows=(await pool.query('SELECT feedback_id,value FROM feedback_governance WHERE space=$1',[space])).rows;
 const resolved=new Set((await pool.query("SELECT id FROM themes WHERE space=$1 AND value->>'status'='已解决' AND (value->>'evidenceInsufficient')::boolean=false",[space])).rows.map(r=>r.id));
 for(const row of rows){const v=governanceView.parse(row.value);for(const d of v.demands)if(!d.themeId||!resolved.has(d.themeId))add('feedback',row.feedback_id,d.text,v.version,`demand:${d.id}:owner`,d.owner,'product');}
 return {items};
}
