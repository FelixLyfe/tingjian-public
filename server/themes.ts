import { observationCurrent,sourceBasis } from './evidence.js';
import { themeRecord } from '../shared/themes.js';
import { membersFor, requireCapability } from './identity.js';
import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { createTheme, themeView, type Theme } from '../shared/themes.js';
import { feedback, feedbackGovernance, sourceState, themes } from './schema.js';
import { OperationError } from './errors.js';
import { applyAttribution, validateText } from './governance.js';
import type { AppConfig } from './config.js';
export async function advanceConfirmedThemesOnExecution(tx:NodePgDatabase,space:string,themeIds:readonly string[],audit:{operationId:string;actor:string;improvementId:string}) {
  for (const id of [...new Set(themeIds)]) {
    const [row]=await tx.select().from(themes).where(and(eq(themes.id,id),eq(themes.space,space))).for('update');
    if (!row) throw new OperationError(404,'主题不存在或无权访问');
    if (row.value.audit.some(a=>a.operationId===audit.operationId) || row.value.status!=='已确认') continue;
    const version=row.value.version+1;
    await tx.update(themes).set({value:{...row.value,status:'处理中',version,audit:[...row.value.audit,{operationId:audit.operationId,actor:audit.actor,at:Date.now(),action:`改进项 ${audit.improvementId} 开始执行，主题转为处理中`,target:id,reason:'',changes:{status:['已确认','处理中']},revision:0,version}]}}).where(eq(themes.id,id));
  }
}
export function themeService(db: NodePgDatabase, config: AppConfig) {
  async function view(tx: NodePgDatabase, stored: Theme) {
    const value=themeRecord.parse(stored);const valid=await observationCurrent(tx,config.space,value);if(!valid){value.evidenceInsufficient=true;if(value.observation)value.observation={...value.observation,valid:false};}
    const rows = await tx.select({ id: feedback.id, governance: feedbackGovernance.value }).from(feedback).innerJoin(feedbackGovernance, eq(feedback.id, feedbackGovernance.feedbackId)).where(eq(feedback.space, config.space));
    const demands = rows.flatMap(row => row.governance.demands.filter(d => d.themeId === value.id).map(d => ({ id: d.id, feedbackId: row.id, text: d.text, needsReview: d.needsReview })));
    return themeView.parse({ ...value, sourceRefs:(await sourceBasis(tx,config.space,value)).map(({id,revision})=>({id,revision})),demands, feedbackCount: new Set(demands.filter(d => !d.needsReview).map(d => d.feedbackId)).size, demandCount: demands.filter(d => !d.needsReview).length });
  }
  async function guard(tx: NodePgDatabase) {
    config.assertSession?.();
    const [control] = await tx.select().from(sourceState).where(eq(sourceState.space, config.space)).for('update');
    config.assertSession?.();
    if (control?.expiresAt && control.expiresAt <= Date.now()) throw new OperationError(410, '数据许可已到期');
  }
  async function list() { return db.transaction(async tx => { await guard(tx); const rows = await tx.select().from(themes).where(eq(themes.space, config.space)); return Promise.all(rows.map(row => view(tx, row.value))); }); }
  async function read(id: string) { return db.transaction(async tx => { await guard(tx); const [row] = await tx.select().from(themes).where(and(eq(themes.id, id), eq(themes.space, config.space))); if (!row) throw new OperationError(404, '主题不存在或无权访问'); return view(tx, row.value); }); }
  async function create(raw: unknown) {
    const input = createTheme.parse(raw);
    requireCapability(config,'manage-theme');
    validateText(input.title, input.hypothesis, input.attribution?.reason ?? '');
    if (input.attribution && config.governanceEnabled === false) throw new OperationError(403, '未配置治理权限');
    if (!membersFor(config,'govern').some(m => m.id === input.owner)) throw new OperationError(400, '负责人不在当前空间成员中');
    return db.transaction(async tx => {
      await guard(tx);
      const [origin] = await tx.select().from(feedback).where(and(eq(feedback.id, input.feedbackId), eq(feedback.space, config.space)));
      if (!origin) throw new OperationError(404, '反馈不存在或无权访问');
      if (origin.revision !== input.revision) throw new OperationError(409, '反馈已更正，请重新核对');
      const rows = await tx.select().from(themes).where(eq(themes.space, config.space));
      const duplicate = rows.find(row => row.value.operationId === input.operationId);
      let value: Theme;
      if (duplicate) value = duplicate.value;
      else {
        const id = randomUUID();
        value = { observationRound:0,observation:null,observations:[],id, version: 1, title: input.title, hypothesis: input.hypothesis, owner: input.owner, status: '已确认', evidenceInsufficient: false, provenance: [origin.id], operationId: input.operationId, audit: [{ operationId: input.operationId, actor: config.username, at: Date.now(), action: '确认并创建主题', target: id, reason: '', revision: origin.revision, version: 1 }] };
        await tx.insert(themes).values({ id, space: config.space, value });
      }
      if (input.attribution) {
        await applyAttribution(tx, config, input.feedbackId, { operationId: input.operationId, revision: input.revision, version: input.attribution.version, reason: input.attribution.reason, demandId: input.attribution.demandId, themeId: value.id, themeVersion: value.version });
        const [fresh] = await tx.select().from(themes).where(and(eq(themes.id, value.id), eq(themes.space, config.space)));
        if (fresh) value = fresh.value;
      }
      return view(tx, value);
    });
  }
  return { list, read, create };
}
