import { and,eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { AppConfig } from './config.js';
import { feedback,feedbackGovernance,improvements,sourceState,themes } from './schema.js';
import { themeRecord } from '../shared/themes.js';
import { improvementView } from '../shared/improvements.js';
import { feedbackOutcome } from '../shared/outcomes.js';
import { observationCurrent } from './evidence.js';
import { OperationError } from './errors.js';
export function outcomeService(db:NodePgDatabase,config:AppConfig){
 return {read:(id:string)=>db.transaction(async tx=>{
  const [control]=await tx.select().from(sourceState).where(eq(sourceState.space,config.space)).for('update');config.assertSession?.();
  if(control?.expiresAt&&control.expiresAt<=Date.now())throw new OperationError(410,'数据许可已到期');
  const [origin]=await tx.select().from(feedback).where(and(eq(feedback.id,id),eq(feedback.space,config.space)));
  if(!origin)throw new OperationError(404,'反馈不存在或无权访问');
  const [governance]=await tx.select().from(feedbackGovernance).where(and(eq(feedbackGovernance.feedbackId,id),eq(feedbackGovernance.space,config.space)));
  const rows=await tx.select().from(improvements).where(eq(improvements.space,config.space));
  const demands=[];
  for(const demand of governance?.value.demands??[]){
   const [row]=demand.themeId?await tx.select().from(themes).where(and(eq(themes.id,demand.themeId),eq(themes.space,config.space))):[];
   const theme=row?themeRecord.parse(row.value):null;
   const current=theme?await observationCurrent(tx,config.space,theme):false;
   const actions=rows.map(r=>improvementView.parse(r.value)).filter(a=>theme&&a.themeIds.includes(theme.id)).map(a=>({id:a.id,title:a.title,status:a.status,effective:!a.evidenceInsufficient&&a.status==='已完成'&&!!a.review?.result?.pass,reviewRound:a.review?.round??null}));
   const attributed=!demand.needsReview&&demand.status==='已归因'&&governance?.value.revision===origin.revision;
   const complete=attributed&&current&&theme?.status==='已解决'&&!!theme.observation?.result?.pass;
   const reason=!attributed?'诉求尚未完成当前归因或待复核':!theme?'主主题不可用':!current?'主题验证依据已失效':!complete?'主主题尚未有效解决':'当前主题验证有效';
   demands.push({id:demand.id,text:demand.text,status:demand.status,complete,reason,themeId:theme?.id??null,themeTitle:theme?.title??'',themeStatus:theme?.status??'',observationRound:theme?.observation?.round??null,improvements:actions});
  }
  return feedbackOutcome.parse({feedbackId:id,revision:origin.revision,complete:demands.length>0&&demands.every(d=>d.complete),themeCount:new Set(demands.flatMap(d=>d.themeId?[d.themeId]:[])).size,improvementCount:new Set(demands.flatMap(d=>d.improvements.map(a=>a.id))).size,demands});
 })};
}
