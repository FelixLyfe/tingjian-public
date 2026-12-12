import { assertProductOwner, assertImprovementRoles, hasRole } from './role-transition.js';
import { and,eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { AppConfig } from './config.js';
import { improvements,sourceState,themes,feedback,feedbackGovernance } from './schema.js';
import { improvementView } from '../shared/improvements.js';
import { reviewAction } from '../shared/verification.js';
import { capabilitiesFor, requireCapability,principalFor } from './identity.js';
import { validateText } from './governance.js';
import { OperationError } from './errors.js';
export function verificationService(db:NodePgDatabase,config:AppConfig){
 async function settings(){const [control]=await db.select().from(sourceState).where(eq(sourceState.space,config.space));return {actor:principalFor(config),themeVerifiers:(config.accounts??[]).filter(a=>capabilitiesFor(a).includes('verify-theme')).map(({id,name})=>({id,name})),verifiers:(config.accounts??[]).filter(a=>capabilitiesFor(a).includes('verify-improvement')).map(({id,name})=>({id,name})),expiresAt:control?.expiresAt??null};}
 async function change(id:string,raw:unknown){const input=reviewAction.parse(raw);const actor=requireCapability(config,['submit','recheck','recheck-plan'].includes(input.action)?'execute':'verify-improvement');if(!actor.configured)throw new OperationError(403,'请配置改进验证人后提交验证安排');
  return db.transaction(async tx=>{
   config.assertSession?.();
   const [control]=await tx.select().from(sourceState).where(eq(sourceState.space,config.space)).for('update');config.assertSession?.();if(control?.expiresAt&&control.expiresAt<=Date.now())throw new OperationError(410,'数据许可已到期');
   const key=and(eq(improvements.id,id),eq(improvements.space,config.space));const [saved]=await tx.select().from(improvements).where(key);if(!saved)throw new OperationError(404,'改进项不存在或无权访问');const value=improvementView.parse(saved.value);assertImprovementRoles(config,value);
   if('round' in input && input.round!==value.review?.round)throw new OperationError(409,'验证轮次已变化');
   if(value.audit.some(a=>a.operationId===input.operationId&&a.actor===actor.id))return value;
   if(value.version!==input.version||(value.evidenceInsufficient&&input.action!=='recheck'&&input.action!=='recheck-plan'))throw new OperationError(409,'改进项版本或依据已变化，请重新核对');
   for(const theme of await requireCurrentThemes(tx,config.space,value.themeIds.map(id=>({id}))))assertProductOwner(config,theme.owner);
   const next={...value,version:value.version+1};let action='';
   if(input.action==='submit'||input.action==='recheck'||input.action==='recheck-plan'){
    if(value.executionPending)throw new OperationError(409,'请先确认转交后的执行责任');
    if(actor.id!==value.owner || (value.executorId&&actor.id!==value.executorId))throw new OperationError(403,'只有可信改进责任人可提交执行证据');
    if(input.action==='recheck'||input.action==='recheck-plan'){
     if(!value.evidenceInsufficient)throw new OperationError(409,'当前行动不需要重核');
     const beforeRelease=['计划中','执行中'].includes(value.status);
     if(beforeRelease!==(input.action==='recheck-plan'))throw new OperationError(409,'行动阶段已变化，请使用对应的重核流程');
     if(value.themeIds.length!==input.themes.length||value.themeIds.some(id=>!input.themes.some(t=>t.id===id)))throw new OperationError(400,'请核对全部当前关联主题');
     for(const theme of await requireCurrentThemes(tx,config.space,input.themes))assertProductOwner(config,theme.owner);
     validateText(input.title,input.description,input.reason);next.title=input.title;next.description=input.description;next.evidenceInsufficient=false;
    }
    if(input.action==='recheck-plan'){
     validateText(input.verification);next.verification=input.verification;
     action='依据当前反馈重新核对行动计划';
    }else{
     if(input.action==='submit'&&!['执行中','待验证'].includes(value.status))throw new OperationError(409,'当前状态不能提交验证安排');
     const verifier=config.accounts?.find(a=>a.id===input.verifier&&capabilitiesFor(a).includes('verify-improvement'));
     if(!verifier||verifier.id===actor.id||verifier.id===value.executorId||value.priorExecutors?.includes(verifier.id)||value.reviews.some(r=>r.submittedBy===verifier.id))throw new OperationError(400,'请指定有权改进验证人');
     if(input.releasedAt>Date.now()||input.windowStart<input.releasedAt||input.windowEnd<=input.windowStart||(control?.expiresAt&&input.windowEnd>control.expiresAt))throw new OperationError(400,'生效时间或验证窗口无效，不能超出许可期限');
     validateText(input.releaseVersion,input.evidence,input.verification);
     if(value.review)next.reviews=[...value.reviews,value.review];
     next.executorId=actor.id;next.status='待验证';next.releaseVersion=input.releaseVersion;next.releasedAt=input.releasedAt;next.evidence=input.evidence;next.verification=input.verification;
     next.reviewRound=Math.max(value.reviewRound,value.review?.round??0)+1;
     next.review={submission:{improvementVersion:value.version,releaseVersion:input.releaseVersion,releasedAt:input.releasedAt,evidence:input.evidence,verification:input.verification},round:next.reviewRound,submittedBy:actor.id,submittedAt:Date.now(),verifier:verifier.id,windowStart:input.windowStart,windowEnd:input.windowEnd,acceptedBy:null,acceptedAt:null,result:null};action=input.action==='recheck'?'重新核对行动并提交验证':'提交本轮验证安排';
    }
   }else{
    const review=value.review;if(value.status!=='待验证'||!review||review.round!==input.round)throw new OperationError(409,'验证轮次已变化');
    if(actor.id!==review.verifier||actor.id===value.executorId||actor.id===review.submittedBy||value.priorExecutors?.includes(actor.id)||value.reviews.some(r=>r.submittedBy===actor.id))throw new OperationError(403,'不能代签安排或验证自己的提交');
    if(input.action==='accept'){
     if(review.acceptedAt)return value;
     next.review={...review,acceptedBy:actor.id,acceptedAt:Date.now()};action='接受本轮验证安排';
    }else if(input.action==='accept-decide'){
     if(review.result)throw new OperationError(409,'本轮已有验证结论');
     if(review.acceptedAt)throw new OperationError(409,'本轮安排已接受，请登记改进验证结论');
     if(Date.now()<review.windowStart)throw new OperationError(409,'验证窗口尚未开始');
     validateText(input.note,input.evidence);
     const at=Date.now();
     next.review={...review,acceptedBy:actor.id,acceptedAt:at,result:{actor:actor.id,at,pass:input.pass,note:input.note,evidence:input.evidence}};
     next.status=input.pass?'已完成':'执行中';action=input.pass?'接受安排并登记改进验证结论：通过':'接受安排并登记改进验证结论：未通过';
    }else{
     if(!review.acceptedAt||review.acceptedBy!==actor.id||review.result)throw new OperationError(409,'请先接受当前轮次的验证安排');
     if(Date.now()<review.windowStart)throw new OperationError(409,'验证窗口尚未开始');
     validateText(input.note,input.evidence);
     next.review={...review,result:{actor:actor.id,at:Date.now(),pass:input.pass,note:input.note,evidence:input.evidence}};
     next.status=input.pass?'已完成':'执行中';action=input.pass?'独立改进验证通过':'独立改进验证未通过';
    }
   }
   next.audit=[...value.audit,{operationId:input.operationId,actor:actor.id,at:Date.now(),action,target:id,reason:'reason' in input?input.reason:'',changes:{status:[value.status,next.status]},revision:0,version:next.version}];config.assertSession?.();await tx.update(improvements).set({value:next}).where(key);return next;
  });
 }
 return {settings,change};
}

import { observationAction } from '../shared/verification.js';
import { themeRecord } from '../shared/themes.js';
import { themeService } from './themes.js';
import { sourceBasis,observationCurrent,requireCurrentThemes } from './evidence.js';
export function themeVerificationService(db:NodePgDatabase,config:AppConfig){
 async function change(id:string,raw:unknown){const input=observationAction.parse(raw);const actor=requireCapability(config,input.action==='conclude'?'verify-theme':'manage-theme');if(input.action==='conclude')requireCapability(config,'manage-theme');if(!actor.configured)throw new OperationError(403,'请配置主题验证人');
  await db.transaction(async tx=>{
   const [control]=await tx.select().from(sourceState).where(eq(sourceState.space,config.space)).for('update');config.assertSession?.();if(control?.expiresAt&&control.expiresAt<=Date.now())throw new OperationError(410,'数据许可已到期');
   const key=and(eq(themes.id,id),eq(themes.space,config.space));const [saved]=await tx.select().from(themes).where(key);if(!saved)throw new OperationError(404,'主题不存在或无权访问');const value=themeRecord.parse(saved.value);if(!hasRole(config,value.owner,'product') || (value.status==='待验证'&&value.observation&&!value.observation.result&&!hasRole(config,value.observation.verifier,'product')))throw new OperationError(409,'主题责任与当前角色不兼容，请先完成显式角色映射或受控责任交接');
   if('round' in input&&input.round!==value.observation?.round)throw new OperationError(409,'观察轮次已变化');
   if(input.action!=='recheck'&&!await observationCurrent(tx,config.space,value))throw new OperationError(409,'验证依据已变化，请重新核对');
   if(value.audit.some(a=>a.operationId===input.operationId&&a.actor===actor.id))return;
   if(value.version!==input.version)throw new OperationError(409,'主题版本已变化，请重新核对');
   const next={...value,version:value.version+1};let action='';
   if(input.action==='recheck'){
    if(await observationCurrent(tx,config.space,value))throw new OperationError(409,'当前主题不需要重核');
    const [origin]=await tx.select().from(feedback).where(and(eq(feedback.id,input.feedbackId),eq(feedback.space,config.space)));
    if(!origin||!value.provenance.includes(input.feedbackId))throw new OperationError(404,'原支持反馈不可用');
    if(origin.revision!==input.revision||!origin.content.includes(input.evidence))throw new OperationError(409,'请依据当前修订重新核对');
    for(const originId of value.provenance){const [g]=await tx.select().from(feedbackGovernance).where(and(eq(feedbackGovernance.feedbackId,originId),eq(feedbackGovernance.space,config.space)));if(g?.value.demands.some(d=>d.needsReview))throw new OperationError(409,'请先复核来源诉求与分诊');}
    validateText(input.title,input.hypothesis,input.evidence,input.reason);
    next.title=input.title;next.hypothesis=input.hypothesis;next.evidenceInsufficient=false;next.observation=null;next.observations=value.observations.map(o=>({...o,valid:false}));if(value.observation)next.observations.push({...value.observation,valid:false});next.status=['已解决','待验证'].includes(value.status)?'处理中':value.status;action='依据当前反馈重新核对主题';
   }else if(input.action==='start'){
    if(!config.accounts?.some(a=>a.id===input.verifier&&capabilitiesFor(a).includes('verify-theme')))throw new OperationError(400,'请指定有权主题验证人');
    if(value.status!=='处理中')throw new OperationError(409,'只有处理中主题可启动观察');
    let latest=0;for(const ref of input.improvements){const [row]=await tx.select().from(improvements).where(and(eq(improvements.id,ref.id),eq(improvements.space,config.space)));if(!row)throw new OperationError(404,'行动不存在或无权访问');const item=improvementView.parse(row.value);if(item.version!==ref.version||item.evidenceInsufficient||item.status!=='已完成'||!item.review?.result?.pass||!item.themeIds.includes(id))throw new OperationError(409,'所选行动尚未有效完成');latest=Math.max(latest,item.releasedAt??0);}
    if(input.windowStart<latest||input.windowEnd<=input.windowStart||(control?.expiresAt&&input.windowEnd>control.expiresAt))throw new OperationError(400,'观察窗口与生效时间或许可期限冲突');
    validateText(input.scope,input.method,input.criteria,input.evidenceSource);
    const basis=await sourceBasis(tx,config.space,value);if(!basis.length)throw new OperationError(409,'主题没有当前有效依据');
    if(value.observation)next.observations=[...value.observations,value.observation];
    next.observationRound=Math.max(value.observationRound,value.observation?.round??0)+1;
    next.observation={verifier:input.verifier,hypothesis:value.hypothesis,round:next.observationRound,improvements:[...new Map(input.improvements.map(r=>[r.id,r])).values()],basis,scope:input.scope,method:input.method,criteria:input.criteria,windowStart:input.windowStart,windowEnd:input.windowEnd,evidenceSource:input.evidenceSource,startedBy:actor.id,startedAt:Date.now(),submission:null,result:null,valid:true};next.status='待验证';action='确认解决方案与观察方案';
   }else{
    const observation=value.observation;if(!observation||value.status!=='待验证'||observation.result)throw new OperationError(409,'当前状态不能提交观察或结论');
    if(observation.responsibilityPending&&input.action!=='accept-responsibility')throw new OperationError(409,'请先确认转交后的观察责任');
    if(input.action==='accept-responsibility'){if(actor.id!==observation.verifier)throw new OperationError(403,'只有接收人可确认观察责任');next.observation={...observation,responsibilityPending:false};action='确认转交后的观察责任';}
    else{if(actor.id!==observation.verifier)throw new OperationError(403,'只有本轮指定主题验证人可登记主题验证结论');if(Date.now()<observation.windowEnd)throw new OperationError(409,'完整观察窗口尚未结束或缺少结束后的观察结果');validateText(input.note,input.evidence);const at=Date.now();next.observation={...observation,submission:{actor:actor.id,at,note:input.note,evidence:input.evidence},result:{actor:actor.id,at,pass:input.pass,note:input.note,evidence:input.evidence}};next.status=input.pass?'已解决':'处理中';action=input.pass?'登记主题验证结论：通过':'登记主题验证结论：未通过';}
   }
   next.audit=[...value.audit,{operationId:input.operationId,actor:actor.id,at:Date.now(),action,target:id,reason:'reason' in input?input.reason:'',changes:{status:[value.status,next.status]},revision:'revision' in input?input.revision:0,version:next.version}];config.assertSession?.();await tx.update(themes).set({value:next}).where(key);
  });return themeService(db,config).read(id);
 }
 return {change};
}
