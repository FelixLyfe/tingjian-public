import { assertProductOwner, assertImprovementRoles } from './role-transition.js';
import { membersFor, requireCapability } from './identity.js';
import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { createImprovement, improvementTransition, improvementView, type Improvement } from '../shared/improvements.js';
import { improvements, sourceState } from './schema.js';
import { requireCurrentThemes } from './evidence.js';
import { advanceConfirmedThemesOnExecution } from './themes.js';
import { validateText } from './governance.js';
import { OperationError } from './errors.js';
import type { AppConfig } from './config.js';
export function improvementService(db: NodePgDatabase, config: AppConfig) {
  const identity = (id: string) => and(eq(improvements.id,id),eq(improvements.space,config.space));
  async function guard(tx: NodePgDatabase, write=false) {
    config.assertSession?.();
    if (write && config.governanceEnabled === false) throw new OperationError(403, '未配置治理权限');
    const [control] = await tx.select().from(sourceState).where(eq(sourceState.space,config.space)).for('update');
    config.assertSession?.();
    if (control?.expiresAt && control.expiresAt <= Date.now()) throw new OperationError(410,'数据许可已到期');
  }
  async function list() { return db.transaction(async tx => { await guard(tx); return (await tx.select().from(improvements).where(eq(improvements.space,config.space))).map(row=>improvementView.parse(row.value)); }); }
  async function read(id: string) { return db.transaction(async tx => { await guard(tx); const [row] = await tx.select().from(improvements).where(identity(id)); if (!row) throw new OperationError(404,'改进项不存在或无权访问'); return improvementView.parse(row.value); }); }
  async function create(raw: unknown) {
    requireCapability(config,'govern');
    const input = createImprovement.parse(raw); validateText(input.title,input.description,input.verification);
    if (!membersFor(config,'execute').some(m=>m.id===input.owner)) throw new OperationError(400,'请选择有执行能力的改进负责人');
    if (input.expectedAt<input.plannedStart) throw new OperationError(400,'计划时间无效');
    return db.transaction(async tx => {
      await guard(tx,true);
      for(const theme of await requireCurrentThemes(tx,config.space,input.themes))assertProductOwner(config,theme.owner);
      const existing = (await tx.select().from(improvements).where(eq(improvements.space,config.space))).find(row=>row.value.audit.some(a=>a.operationId===input.operationId));
      if (existing) return improvementView.parse(existing.value);
      const id=randomUUID();
      const value: Improvement = { reviewRound:0,executorId:null,review:null,reviews:[],id, version:1, title:input.title, description:input.description, owner:input.owner, themeIds:[...new Set(input.themes.map(t=>t.id))], status:'计划中', plannedStart:input.plannedStart, expectedAt:input.expectedAt, verification:input.verification, releaseVersion:'', releasedAt:null, evidence:'', evidenceInsufficient:false, audit:[{ operationId:input.operationId, actor:config.username, at:Date.now(), action:'创建改进项', target:id, reason:'', revision:0, version:1 }] };
      await tx.insert(improvements).values({ id,space:config.space,value }); return improvementView.parse(value);
    });
  }
  async function change(id:string, raw:unknown) {
    const actor=requireCapability(config,'execute');
    const input=improvementTransition.parse(raw);
    return db.transaction(async tx=>{
      await guard(tx); const [row]=await tx.select().from(improvements).where(identity(id));
      if (!row) throw new OperationError(404,'改进项不存在或无权访问');
      const value=row.value;
      assertImprovementRoles(config,value);
      if(value.owner!==actor.id || (value.executorId && value.executorId!==actor.id))throw new OperationError(403,'只有指定技术负责人可操作执行计划');
      if (value.audit.some(a=>a.operationId===input.operationId)) return improvementView.parse(value);
      const acceptingRevokedResponsibility=input.action==='confirm-plan'&&value.executionPending&&value.evidenceInsufficient;
      if (value.version!==input.version || (value.evidenceInsufficient&&!acceptingRevokedResponsibility)) throw new OperationError(409,'改进项版本或依据已变化，请重新核对');
      if(!acceptingRevokedResponsibility)for(const theme of await requireCurrentThemes(tx,config.space,value.themeIds.map(id=>({id}))))assertProductOwner(config,theme.owner);
      let next:Improvement={...value,version:value.version+1}; let action=''; let reason='';
      if (input.action==='confirm-plan') {
        if (value.status!=='计划中'&&!value.executionPending) throw new OperationError(409,'只有计划中可确认执行');
        next.executorId=actor.id; next.executionPending=false; if(value.status==='计划中'&&!acceptingRevokedResponsibility)next.status='执行中'; action=acceptingRevokedResponsibility?'确认转交责任，待重核依据':'确认责任与计划';
        if(!acceptingRevokedResponsibility)await advanceConfirmedThemesOnExecution(tx,config.space,value.themeIds,{operationId:input.operationId,actor:config.username,improvementId:id});
      } else if (input.action==='submit-verification') {
        throw new OperationError(400,'请通过验证安排提交本轮证据');
      } else {
        if (!['计划中','执行中'].includes(value.status) || input.expectedAt<input.plannedStart) throw new OperationError(400,'当前状态或计划时间无效');
        validateText(input.reason); next={...next,plannedStart:input.plannedStart,expectedAt:input.expectedAt}; action='变更计划'; reason=input.reason;
      }
      next.audit=[...value.audit,{operationId:input.operationId,actor:config.username,at:Date.now(),action,target:id,reason,changes:{status:[value.status,next.status],plannedStart:[value.plannedStart,next.plannedStart],expectedAt:[value.expectedAt,next.expectedAt]},revision:0,version:next.version}];
      await tx.update(improvements).set({value:next}).where(identity(id)); return improvementView.parse(next);
    });
  }
  return {list,read,create,change};
}
