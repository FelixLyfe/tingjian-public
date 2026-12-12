import { assertProductOwner } from './role-transition.js';
import { membersFor, principalFor, requireCapability } from './identity.js';
import { containsSensitiveText } from './privacy.js';
import { randomUUID } from 'node:crypto';
import { confirmAnalysis } from '../shared/analysis.js';
import { and, eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { category as currentCategory, governanceView, saveDemand, type Demand, type Governance } from '../shared/governance.js';
import { feedback, feedbackGovernance, sourceState, themes, analyses } from './schema.js';
import { attributionInput } from '../shared/themes.js';
import { OperationError } from './errors.js';
import type { AppConfig } from './config.js';
import { requireCurrentThemes } from './evidence.js';
import { z } from 'zod';

export function validateText(...values: string[]) {
  if (values.some(containsSensitiveText)) throw new OperationError(400, '内容含敏感模式，请先脱敏');
}
export async function applyAttribution(tx: NodePgDatabase, config: AppConfig, id: string, input: z.infer<typeof attributionInput>) {
  const identity = (feedbackId: string) => and(eq(feedback.id, feedbackId), eq(feedback.space, config.space));
  config.assertSession?.();
  const [control] = await tx.select().from(sourceState).where(eq(sourceState.space, config.space)).for('update');
  config.assertSession?.();
  if (control?.expiresAt && control.expiresAt <= Date.now()) throw new OperationError(410, '数据许可已到期');
  const [row] = await tx.select().from(feedback).where(identity(id));
  if (!row) throw new OperationError(404, '反馈不存在或无权访问');
  const [saved] = await tx.select().from(feedbackGovernance).where(eq(feedbackGovernance.feedbackId, id));
  const value = governanceView.parse(saved?.value ?? { version: 0, revision: row.revision, demands: [], audit: [], summary: '', status: '待处理', severity: null });
  if (row.revision !== input.revision) throw new OperationError(409, '来源已更正，请复核');
  if (value.audit.some(a => a.operationId === input.operationId)) return summarize(value);
  if (value.version !== input.version) throw new OperationError(409, '人工结果已更新，请重新核对');
  const demand = value.demands.find(d => d.id === input.demandId);
  if (!demand || !['待归因', '已归因'].includes(demandStatus(demand))) throw new OperationError(400, '诉求尚未完成分诊与分配');
  assertProductOwner(config, demand.owner);
  const [theme] = await requireCurrentThemes(tx, config.space, [{ id: input.themeId, version: input.themeVersion }]);
  assertProductOwner(config, theme.owner);
  if (!['已确认', '处理中'].includes(theme.status)) throw new OperationError(409, '待验证或已解决主题不能接收新主归因');
  if (demand.themeId === input.themeId) return summarize(value);
  if (demand.themeId && !input.reason) throw new OperationError(400, '更换主归因须填写原因');
  const updated = summarize({ ...value, version: value.version + 1, demands: value.demands.map(d => d.id === demand.id ? { ...d, themeId: input.themeId } : d), audit: [...value.audit, { operationId: input.operationId, actor: config.username, at: Date.now(), changes: { themeId: [demand.themeId, input.themeId] }, action: `主归因 ${demand.themeId ?? '无'} → ${input.themeId}`, target: demand.id, reason: input.reason, revision: row.revision, version: value.version + 1 }] });
  await tx.update(feedbackGovernance).set({ value: updated }).where(eq(feedbackGovernance.feedbackId, id));
  await tx.update(feedback).set({ status: updated.status }).where(identity(id));
  await tx.update(themes).set({ value: { ...theme, provenance: [...new Set([...theme.provenance, id])] } }).where(eq(themes.id, theme.id));
  return updated;
}
export function demandStatus(demand: Demand): Demand['status'] {
  return demand.needsReview || !demand.category || !demand.severity || !demand.owner ? '待处理' : !demand.themeId ? '待归因' : '已归因';
}
export function summarize(value: Governance): Governance {
  const demands = value.demands.map(d => ({ ...d, status: demandStatus(d) }));
  const steps = ['待处理', '待归因', '已归因'] as const;
  const status = demands.length ? steps[Math.min(...demands.map(d => steps.indexOf(d.status)))] : '待处理';
  const levels = demands.flatMap(d => d.severity ? [d.severity] : []).sort();
  return governanceView.parse({ ...value, demands, status, severity: levels[0] ?? null });
}
export function governanceService(db: NodePgDatabase, config: AppConfig) {
  const identity = (id: string) => and(eq(feedback.id, id), eq(feedback.space, config.space));
  async function context(tx: NodePgDatabase, id: string) {
    config.assertSession?.();
    const [control] = await tx.select().from(sourceState).where(eq(sourceState.space, config.space)).for('update');
    config.assertSession?.();
    if (control?.expiresAt && control.expiresAt <= Date.now()) throw new OperationError(410, '数据许可已到期');
    const [row] = await tx.select().from(feedback).where(identity(id));
    if (!row) throw new OperationError(404, '反馈不存在或无权访问');
    const [saved] = await tx.select().from(feedbackGovernance).where(eq(feedbackGovernance.feedbackId, id));
    const value = saved?.value ?? { version: 0, revision: row.revision, demands: [], audit: [], summary: '', status: '待处理', severity: null };
    return { row, value: governanceView.parse(value) };
  }
  async function read(id: string) { return db.transaction(async tx => summarize((await context(tx, id)).value)); }
  function validateDemand(incoming: Pick<Demand, 'id' | 'text' | 'evidence' | 'category' | 'severity' | 'owner' | 'notes'>, existing: Demand | undefined, value: Governance, content: string, reason: string) {
    validateText(incoming.text, incoming.evidence, incoming.notes, reason);
    if (incoming.category && incoming.category !== existing?.category && !currentCategory.safeParse(incoming.category).success) throw new OperationError(400, '请选择当前分类');
    if (!content.includes(incoming.evidence)) throw new OperationError(400, '依据必须来自当前正文');
    if (incoming.owner && !membersFor(config,'govern').some(member => member.id === incoming.owner)) throw new OperationError(400, '负责人不在当前空间成员中');
    if (incoming.owner && (!incoming.category || !incoming.severity)) throw new OperationError(400, '请先完成分类和级别确认');
    if (((!existing && value.demands.length) || (existing?.owner && existing.owner !== incoming.owner)) && !reason) throw new OperationError(400, '补录或重新分配须填写原因');
    if (existing?.severity && ['P0', 'P1'].includes(existing.severity) && (!incoming.severity || incoming.severity > existing.severity)) throw new OperationError(400, '本阶段不支持 P0/P1 降级');
    if (!existing && value.demands.length >= 50) throw new OperationError(400, '诉求数量已达上限');
  }
  async function save(id: string, raw: unknown) {
    const input = saveDemand.parse(raw);
    if (config.governanceEnabled === false) throw new OperationError(403, '未配置治理权限');
    validateText(input.demand.text, input.demand.evidence, input.demand.notes, input.reason);
    return db.transaction(async tx => {
      const { row, value } = await context(tx, id);
      if (value.audit.some(event => event.operationId === input.operationId)) return summarize(value);
      if (row.revision !== input.revision || value.version !== input.version) throw new OperationError(409, '记录已更新，请重新加载后核对');
      const incoming = input.demand;
      const existing = value.demands.find(d => d.id === incoming.id);
      validateDemand(incoming, existing, value, row.content, input.reason);
      const demand: Demand = { ...incoming, firstAssignedAt: existing?.firstAssignedAt ?? (incoming.owner ? Date.now() : null), needsReview: false, themeId: existing?.needsReview ? null : existing?.themeId ?? null, status: '待处理' };
      const updated = summarize({ ...value, revision: row.revision, version: value.version + 1, demands: existing ? value.demands.map(d => d.id === demand.id ? demand : d) : [...value.demands, demand], audit: [...value.audit, { operationId: input.operationId, actor: config.username, at: Date.now(), changes:{category:[existing?.category??null,demand.category],severity:[existing?.severity??null,demand.severity],owner:[existing?.owner??null,demand.owner]}, action: existing ? '更新诉求' : '识别诉求', target: demand.id, reason: input.reason, revision: row.revision, version: value.version + 1 }] });
      await tx.insert(feedbackGovernance).values({ feedbackId: id, space: config.space, value: updated }).onConflictDoUpdate({ target: feedbackGovernance.feedbackId, set: { value: updated } });
      await tx.update(feedback).set({ status: updated.status, severity: updated.severity, needsReview: updated.demands.some(d => d.needsReview) }).where(identity(id));
      return updated;
    });
  }
  async function attribute(id: string, raw: unknown) {
    const input = attributionInput.parse(raw);
    if (config.governanceEnabled === false) throw new OperationError(403, '未配置治理权限');
    validateText(input.reason);
    return db.transaction(async tx => applyAttribution(tx, config, id, input));
  }
  async function confirm(id:string,raw:unknown) {
    const input=confirmAnalysis.parse(raw);
    if(config.governanceEnabled===false) throw new OperationError(403,'未配置治理权限');
    return db.transaction(async tx=>{
      const {row,value}=await context(tx,id);
      const [analysis]=await tx.select().from(analyses).where(and(eq(analyses.feedbackId,id),eq(analyses.space,config.space)));
      if(row.revision!==input.revision||analysis?.value.id!==input.analysisId||analysis.value.revision!==row.revision||analysis.value.status!=='valid'||!analysis.value.result) throw new OperationError(409,'建议已失效，请重新核对当前反馈');
      if(value.audit.some(a=>a.operationId===input.operationId)) return summarize(value);
      if(value.version!==input.version) throw new OperationError(409,'人工结果已更新，请重新核对');
      const previous=value.decisions.find(d=>d.analysisId===input.analysisId&&d.suggestion===input.suggestion);
      if(previous) return summarize(value);
      validateText(input.reason,input.text??'');
      let decision=input.decision;let updated:Governance={...value,version:value.version+1};let targetId:string|null=null;
      if(input.suggestion==='summary') {
        if(decision!=='ignore') {
          const suggested=analysis.value.result.summary;const text=input.text??suggested;
          if(text===undefined)throw new OperationError(400,'请提供确认后的摘要');
          decision=text===suggested?'adopt':'edit';updated.summary=text;
        }
      } else {
        const proposal=analysis.value.result.demands[input.suggestion];
        if(!proposal)throw new OperationError(400,'诉求建议不存在');
        if(decision!=='ignore') {
          if(!('category' in input))throw new OperationError(400,'请明确确认人工分类');
          const existing=input.targetId?value.demands.find(d=>d.id===input.targetId):undefined;
          if(input.targetId&&!existing)throw new OperationError(404,'目标诉求不存在或无权访问');
          const text=input.text??proposal.text;const category=input.category??null;
          const severity='severity' in input?input.severity??null:existing?.severity??null;
          const owner='owner' in input?input.owner??null:existing?.owner??null;
          if(!text||text.length>200||!row.content.includes(proposal.evidence))throw new OperationError(400,'诉求表述或正文依据无效');
          decision=text===proposal.text&&category===(proposal.category??null)?'adopt':'edit';
          const demand:Demand={id:existing?.id??randomUUID(),text,evidence:proposal.evidence,category,severity,owner,themeId:existing?.themeId??null,firstAssignedAt:existing?.firstAssignedAt??(owner?Date.now():null),notes:existing?.notes??'',needsReview:existing?.needsReview??false,status:'待处理'};
          validateDemand(demand, existing, value, row.content, input.reason);
          targetId=demand.id;updated.demands=existing?value.demands.map(d=>d.id===existing.id?demand:d):[...value.demands,demand];
          updated.audit=[...value.audit,{operationId:input.operationId,actor:config.username,at:Date.now(),changes:{category:[existing?.category??null,demand.category],severity:[existing?.severity??null,demand.severity],owner:[existing?.owner??null,demand.owner]},action:`AI ${decision==='edit'?'修改后确认':'采纳'} · ${input.analysisId} · ${input.suggestion}`,target:demand.id,reason:input.reason,revision:row.revision,version:updated.version}];
        }
      }
      const at=Date.now();
      updated.decisions=[...value.decisions,{analysisId:input.analysisId,suggestion:input.suggestion,decision,targetId,actor:config.username,at}];
      if(!targetId)updated.audit=[...value.audit,{operationId:input.operationId,actor:config.username,at,action:`AI ${decision==='ignore'?'忽略':decision==='edit'?'修改后确认':'采纳'} · ${input.analysisId} · ${input.suggestion}`,target:id,reason:input.reason,revision:row.revision,version:updated.version}];
      updated=summarize(updated);
      await tx.insert(feedbackGovernance).values({feedbackId:id,space:config.space,value:updated}).onConflictDoUpdate({target:feedbackGovernance.feedbackId,set:{value:updated}});
      await tx.update(feedback).set({status:updated.status,severity:updated.severity,needsReview:updated.demands.some(d=>d.needsReview)}).where(identity(id));
      return updated;
    });
  }
  return { read, save, attribute, confirm };
}
