import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { analyses, feedback, probeControl, sourceState } from './schema.js';
import { analysisView, startAnalysis, type Analysis, type AnalysisRecord } from '../shared/analysis.js';
import { analyzeFeedback, modelTimeoutSeconds, modelReservationMicros, modelBudgetAllows, modelCallsAvailable, modelCallLimit } from './model.js';
import { validateText } from './governance.js';
import { OperationError } from './errors.js';
import type { AppConfig } from './config.js';

export function analysisService(db:NodePgDatabase,config:AppConfig) {
  const settings=config.modelSettings; const space=config.space;
  const timeoutSeconds=modelTimeoutSeconds(settings);
  const reservationMicros=settings?modelReservationMicros(settings,12000,1500):0;
  const hasQuota=(calls:number,reservedMicros:number)=>!!settings&&modelCallsAvailable(settings,calls)&&modelBudgetAllows(settings,reservedMicros+reservationMicros);
  const key=eq(sourceState.space,space); const quotaKey=eq(probeControl.space,space);
  const controllers=new Set<AbortController>(); const pending=new Set<Promise<Analysis>>();
  const recordKey=(id:string)=>and(eq(analyses.feedbackId,id),eq(analyses.space,space));
  async function context(tx:NodePgDatabase,id:string) {
    const [source]=await tx.select().from(sourceState).where(key).for('update');
    if(source?.expiresAt&&source.expiresAt<=Date.now()) throw new OperationError(410,'数据许可已到期');
    const [row]=await tx.select().from(feedback).where(and(eq(feedback.id,id),eq(feedback.space,space)));
    if(!row) throw new OperationError(404,'反馈不存在或无权访问');
    const [control]=await tx.select().from(probeControl).where(quotaKey);
    const permitted=!!settings&&!source?.stopped&&(row.mode==='synthetic'||(settings.MODEL_ALLOW_FEEDBACK==='true'&&!!source?.expiresAt));
    const available=hasQuota(control?.calls??0,control?.reservedMicros??0);
    const initial:Analysis={id:null,revision:row.revision,status:settings?(permitted?'idle':'not_allowed'):'unconfigured',reason:settings?(permitted?(available?'':'模型调用次数或费用额度不足'):'未获准输入或来源已停接'):'模型通道尚未配置',result:null,model:settings?.MODEL_ID??'',promptVersion:'analysis-v1',taxonomyVersion:'general-v1',at:null,durationMs:0,timeoutSeconds,usage:null,calls:control?.calls??0,maxCalls:settings?modelCallLimit(settings):0,canAnalyze:permitted&&available,spaceBusy:!!control?.activeRun&&(control.leaseUntil??0)>Date.now()};
    return {row,source,control,initial,permitted};
  }
  async function read(id:string) { return db.transaction(async tx=>{
    const {row,control,initial}=await context(tx,id);const [saved]=await tx.select().from(analyses).where(recordKey(id));
    if(!saved) return initial;
    if(saved.value.revision!==row.revision) return {...initial,status:'invalidated' as const,reason:'来源已更正，旧建议已失效'};
    const value={...saved.value,timeoutSeconds,calls:initial.calls,maxCalls:initial.maxCalls,spaceBusy:initial.spaceBusy,canAnalyze:initial.canAnalyze,reason:saved.value.status==='valid'?initial.reason:saved.value.reason||initial.reason};
    if(value.status==='running'&&(!control?.activeRun||control.activeRun!==value.id||(control.leaseUntil??0)<=Date.now())) { value.status='failed';value.reason='分析进程已中断，请手动重试';value.result=null;await tx.update(analyses).set({value}).where(recordKey(id)); }
    return analysisView.parse(value);
  }); }
  async function perform(id:string,raw:unknown,signal?:AbortSignal,assertSession?:()=>void|Promise<void>,onReserved?:(value:Analysis)=>void):Promise<Analysis> {
    const input=startAnalysis.parse(raw);
    if(signal?.aborted) throw new OperationError(499,'请求已取消');
    if(config.governanceEnabled===false) throw new OperationError(403,'未配置分析权限');
    await db.insert(probeControl).values({space}).onConflictDoNothing();
    const reserved=await db.transaction(async tx=>{
      const {row,source,initial,permitted}=await context(tx,id);await assertSession?.();
      if(row.revision!==input.revision) throw new OperationError(409,'反馈已更正，请重新核对');
      if(!settings||!permitted) return {response:initial};
      if(row.content.length>2000) return {response:{...initial,status:'not_allowed' as const,reason:'正文超过 2000 个 UTF-16 单元，请使用人工流程'}};
      const [control]=await tx.select().from(probeControl).where(quotaKey).for('update');
      const [saved]=await tx.select().from(analyses).where(recordKey(id));const now=Date.now();
      if(saved?.value.status==='running'&&saved.value.revision===row.revision&&(!control.activeRun||control.activeRun!==saved.value.id||(control.leaseUntil??0)<=now)){saved.value={...saved.value,status:'failed',result:null,reason:'分析进程已中断，请手动重试'};await tx.update(analyses).set({value:saved.value}).where(recordKey(id));}
      if(saved&&saved.value.revision===row.revision&&(saved.value.operationId===input.operationId||(saved.value.status==='valid'&&!input.rerun)||(input.automatic&&['failed','invalidated'].includes(saved.value.status))||(saved.value.status==='running'&&control.activeRun===saved.value.id&&(control.leaseUntil??0)>now))) return {response:analysisView.parse({...saved.value,calls:control.calls,maxCalls:initial.maxCalls,timeoutSeconds,spaceBusy:initial.spaceBusy,canAnalyze:initial.canAnalyze})};
      if(input.automatic&&control.activeRun&&(control.leaseUntil??0)>now)return {response:initial};
      if(control.activeRun&&(control.leaseUntil??0)>now) throw new OperationError(409,'空间已有模型调用，请稍后重试');
      const micros=reservationMicros;
      if(!hasQuota(control.calls,control.reservedMicros)) throw new OperationError(429,'模型调用次数或费用额度不足');
      const run=randomUUID();
      const value:AnalysisRecord={...initial,id:run,operationId:input.operationId,generation:source?.generation??0,status:'running',spaceBusy:true,at:now,calls:control.calls+1,canAnalyze:hasQuota(control.calls+1,control.reservedMicros+micros)};
      await assertSession?.();
      await tx.update(probeControl).set({calls:control.calls+1,reservedMicros:control.reservedMicros+micros,activeRun:run,leaseUntil:now+Math.max(60000,timeoutSeconds*1000+10000)}).where(quotaKey);
      await tx.insert(analyses).values({feedbackId:id,space,value}).onConflictDoUpdate({target:analyses.feedbackId,set:{value}});
      return {value,content:row.content};
    });
    if('response' in reserved&&reserved.response) return reserved.response;
    const value=reserved.value!;let content=reserved.content!;const controller=new AbortController();controllers.add(controller);onReserved?.(analysisView.parse(value));
    const cancel=()=>controller.abort();signal?.addEventListener('abort',cancel,{once:true});if(signal?.aborted)controller.abort();
    let invalidated=false,timedOut=false,checking=false;
    async function isCurrent() {
      try{await assertSession?.();}catch{return false;}
      const [source]=await db.select().from(sourceState).where(key);const [row]=await db.select().from(feedback).where(and(eq(feedback.id,id),eq(feedback.space,space)));
      return !!row&&row.revision===value.revision&&!source?.stopped&&source?.generation===value.generation&&(!source.expiresAt||source.expiresAt>Date.now());
    }
    const timeout=setTimeout(()=>{timedOut=true;controller.abort();},timeoutSeconds*1000);
    const monitor=setInterval(()=>{if(checking)return;checking=true;void isCurrent().then(ok=>{if(!ok){invalidated=true;controller.abort();}}).catch(()=>{invalidated=true;controller.abort();}).finally(()=>{checking=false;});},100);
    try {
      if(!await isCurrent()){invalidated=true;controller.abort();}
      const response=await analyzeFeedback(settings!,content,controller.signal);
      const result=response.result;
      validateText(result.summary,...result.demands.flatMap(d=>[d.text,d.evidence]));
      if(result.demands.some(d=>!content.includes(d.evidence))) throw new OperationError(400,'模型依据不在当前正文中');
      value.result=result;value.status='valid';value.reason=value.canAnalyze?'':'模型调用次数或费用额度不足';value.model=response.model;value.usage=response.usage;
    } catch(error) {
      const status=typeof error==='object'&&error&&'statusCode' in error?error.statusCode:undefined;
      value.status=invalidated?'invalidated':'failed';value.result=null;
      value.reason=invalidated?'反馈或许可已变化，建议失效':signal?.aborted?'请求已取消，未自动重试':timedOut?`分析超时（${timeoutSeconds} 秒），未自动重试`:status===401||status===403?'模型鉴权失败':status===429?'模型服务限流':'分析失败或输出不符合要求，请人工处理';
    } finally {clearTimeout(timeout);clearInterval(monitor);signal?.removeEventListener('abort',cancel);controllers.delete(controller);content='';}
    value.spaceBusy=false;
    value.durationMs=Date.now()-(value.at??Date.now());
    try {
      return await db.transaction(async tx=>{
        if(onReserved)await tx.execute(sql`SELECT pg_advisory_xact_lock_shared(71921001)`);
        const [source]=await tx.select().from(sourceState).where(key).for('update');await assertSession?.();
        const [row]=await tx.select().from(feedback).where(and(eq(feedback.id,id),eq(feedback.space,space)));
        const [saved]=await tx.select().from(analyses).where(recordKey(id));
        if(!row||row.revision!==value.revision||source?.stopped||source?.generation!==value.generation||(source?.expiresAt&&source.expiresAt<=Date.now())||saved?.value.id!==value.id) {
          const invalid:AnalysisRecord={...value,status:'invalidated',result:null,reason:'反馈或许可已变化，建议失效',canAnalyze:false};
          if(row&&saved?.value.id===value.id&&row.revision===value.revision&&(!source?.expiresAt||source.expiresAt>Date.now())) await tx.update(analyses).set({value:invalid}).where(recordKey(id));
          return analysisView.parse(invalid);
        }
        await assertSession?.();
        await tx.update(analyses).set({value}).where(recordKey(id));return analysisView.parse(value);
      });
    } finally {await db.update(probeControl).set({activeRun:null,leaseUntil:null}).where(and(quotaKey,eq(probeControl.activeRun,value.id!)));}
  }
  function start(id:string,raw:unknown,signal?:AbortSignal,assertSession?:()=>void){const promise=perform(id,raw,signal,assertSession);pending.add(promise);void promise.finally(()=>pending.delete(promise)).catch(()=>{});return promise;}
  function startBackground(id:string,raw:unknown,assertSession?:()=>void|Promise<void>):Promise<Analysis>{
    return new Promise((resolve,reject)=>{
      const promise=perform(id,raw,undefined,assertSession,resolve);
      pending.add(promise);
      void promise.then(resolve,reject).finally(()=>pending.delete(promise));
    });
  }
  async function close(){for(const c of controllers)c.abort();await Promise.allSettled([...pending]);}
  return {read,start,startBackground,close};
}
