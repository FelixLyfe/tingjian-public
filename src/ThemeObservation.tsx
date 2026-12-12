import { ClipboardCheck, RefreshCw, Save } from 'lucide-react';
import { FormDialog } from './components/ui/form-dialog';
import { feedbackBasis,type Feedback } from '../shared/contracts';
import { useEffect,useRef,useState } from 'react';
import { z } from 'zod';
import { verificationConfig } from '../shared/verification';
import { improvementList } from '../shared/improvements';
import { themeView } from '../shared/themes';
import { dateInput, editedTime } from './lib/datetime';
import { api } from './api';
import { Button } from './components/ui/button';
import { cn } from './lib/utils';
import { themeNeedsAction } from './needs-action';
export function ThemeObservation({theme,onDirty,onSaved,now}:{theme:z.infer<typeof themeView>;onDirty:(value:boolean)=>void;onSaved:()=>void;now:number}){
 const dirty=useRef(false);const reportDirty=(value:boolean)=>{dirty.current=value;onDirty(value);};
 function cancel(){if(busy||(dirty.current&&!window.confirm('放弃未保存观察内容？')))return;setEditor(null);reportDirty(false);setError('');}
 const [feedbacks,setFeedbacks]=useState<Feedback[]>([]);
 const [config,setConfig]=useState<z.infer<typeof verificationConfig>>();const [actions,setActions]=useState<z.infer<typeof improvementList>>([]);const [editor,setEditor]=useState<'start'|'conclude'|'recheck'|null>(null);const [error,setError]=useState('');const [busy,setBusy]=useState(false);
 const [readLoading,setReadLoading]=useState(true);const [readError,setReadError]=useState('');const [readAttempt,setReadAttempt]=useState(0);const quietRefresh=useRef(false);const seenAttempt=useRef(readAttempt);
 const controller=useRef(new AbortController());const basis=useRef({version:theme.version,round:theme.observation?.round,sources:theme.sourceRefs,actions:[] as {id:string;version:number}[]});const operation=useRef(crypto.randomUUID());
 const windowBasis=useRef({auto:'',original:0,touched:false});
 useEffect(()=>{
  const lifetime=new AbortController();controller.current=lifetime;
  return()=>{lifetime.abort();reportDirty(false);};
 },[]);
 useEffect(()=>{
  const reader=new AbortController();const signal=reader.signal;
  const retry=seenAttempt.current!==readAttempt;seenAttempt.current=readAttempt;
  const quiet=quietRefresh.current&&!retry;
  if(!quiet){setReadLoading(true);setReadError('');}
  void Promise.all([api('/verification/config',verificationConfig,{signal}),api('/improvements',improvementList,{signal}),api('/feedback/basis',feedbackBasis,{signal})])
   .then(([c,a,f])=>{if(!signal.aborted){setConfig(c);setActions(a);setFeedbacks(f.items);setReadError('');quietRefresh.current=true;}})
   .catch(reason=>{if(!signal.aborted)setReadError(reason instanceof Error?reason.message:'读取失败');})
   .finally(()=>{if(!signal.aborted)setReadLoading(false);});
  return()=>reader.abort();
 },[theme.version,readAttempt]);
 useEffect(()=>{if(theme.evidenceInsufficient){setEditor(null);reportDirty(false);}},[theme.evidenceInsufficient,theme.version]);
 const observation=theme.observation;const caps=config?.actor.capabilities??[];
 const windowOpen=!!observation&&now<observation.windowEnd;
 const completed=actions.filter(a=>a.status==='已完成'&&!a.evidenceInsufficient&&a.themeIds.includes(theme.id));
 function syncWindowStart(form:HTMLFormElement){
  const ids=new FormData(form).getAll('improvement').map(String);
  const latest=Math.max(0,...completed.filter(a=>ids.includes(a.id)).map(a=>a.releasedAt??0));
  const start=form.elements.namedItem('windowStart');
  if(!(start instanceof HTMLInputElement))return;
  if(!windowBasis.current.touched||start.value===windowBasis.current.auto){
   const next=latest?dateInput(latest):'';
   start.value=next;
   windowBasis.current={auto:next,original:latest,touched:false};
  }
 }
 function open(kind:'start'|'conclude'|'recheck'){
  basis.current={version:theme.version,round:observation?.round,sources:theme.sourceRefs,actions:actions.map(a=>({id:a.id,version:a.version}))};
  operation.current=crypto.randomUUID();
  const sole=completed.length===1?completed[0]:null;
  const latest=sole?.releasedAt??0;
  windowBasis.current={auto:latest?dateInput(latest):'',original:latest,touched:false};
  setError('');reportDirty(false);setEditor(kind);
 }
 async function save(data:FormData){if(readLoading||readError)return;const signal=controller.current.signal;setBusy(true);setError('');const kind=editor;const origin=basis.current.sources.find(f=>f.id===data.get('feedbackId'));const payload=kind==='recheck'?{feedbackId:origin?.id,revision:origin?.revision,title:data.get('title'),hypothesis:data.get('hypothesis'),evidence:data.get('evidence'),reason:data.get('reason')}:kind==='start'?{verifier:data.get('verifier'),improvements:basis.current.actions.filter(a=>data.getAll('improvement').includes(a.id)),scope:data.get('scope'),method:data.get('method'),criteria:data.get('criteria'),windowStart:editedTime(data.get('windowStart'),windowBasis.current.original),windowEnd:new Date(String(data.get('windowEnd'))).getTime(),evidenceSource:data.get('evidenceSource')}:{round:basis.current.round,pass:data.get('pass')==='true',note:data.get('note'),evidence:data.get('evidence')};try{await api(`/themes/${theme.id}/verification`,themeView,{signal,method:'POST',body:JSON.stringify({operationId:operation.current,version:basis.current.version,action:kind,...payload})});if(signal.aborted)return;setEditor(null);reportDirty(false);onSaved();}catch(e){if(!signal.aborted)setError(e instanceof Error?e.message:'保存失败');}finally{if(!signal.aborted)setBusy(false);}}
 const field=(label:string,name:string,type='text',defaultValue='')=><label>{label}<input aria-label={label} name={name} type={type} defaultValue={defaultValue} required maxLength={500}/></label>;
 const readUnavailable=readLoading||!!readError;
 const readStatus=readLoading?<p role="status">正在读取主题验证配置…</p>:readError?<div><p role="alert">主题验证配置读取失败：{readError}。请重试。</p><Button type="button" variant="outline" onClick={()=>setReadAttempt(value=>value+1)}><RefreshCw className="icon" aria-hidden="true"/>重新读取验证配置</Button></div>:null;
 if(!config)return <section className="verification-panel"><h3>主题验证</h3>{readStatus}</section>;
 if(!config.actor.configured)return <section className="verification-panel"><h3>主题验证</h3>{readStatus}{!readUnavailable&&<p className="muted">主题验证需配置主题验证人。</p>}</section>;
 const defaultVerifier=config.themeVerifiers.some(v=>v.id===config.actor.id)?config.actor.id:config.themeVerifiers.length===1?config.themeVerifiers[0].id:'';
 const cue=themeNeedsAction(theme, config.actor, config.themeVerifiers.map(verifier=>verifier.id), now, completed.length>0);
 const startBlocked=editor==='start'&&completed.length===0;
 return <section className="verification-panel"><h3>主题验证</h3><p className="muted">改进完成后，仍需产品负责人依据本轮观察确认效果。</p>{!editor&&readStatus}{error&&!editor&&<p role="alert">{error}</p>}{!config.themeVerifiers.length&&<p className="notice warn">请先配置主题验证人。</p>}
 {observation&&<div className="demand-card"><strong>观察轮次 {observation.round}</strong><p>问题假设：{observation.hypothesis}</p><p>主题验证人：{config.themeVerifiers.find(v=>v.id===observation.verifier)?.name??'缺少本轮主题验证人'}</p><p>解决方案：{observation.improvements.map(r=>actions.find(a=>a.id===r.id)?.title??'已选行动').join('、')}</p>{observation.improvements.map(ref=>{const action=actions.find(a=>a.id===ref.id);return <p key={ref.id}>行动版本 {ref.version} · 生效 {action?.releaseVersion||'当前依据不可用'}{action?.releasedAt?` · ${new Date(action.releasedAt).toLocaleString('zh-CN')}`:''}</p>;})}<p>范围：{observation.scope}</p><p>方法：{observation.method}</p><p>标准：{observation.criteria}</p><p>观察：{new Date(observation.windowStart).toLocaleString('zh-CN')} → {new Date(observation.windowEnd).toLocaleString('zh-CN')}</p><p>证据来源：{observation.evidenceSource}</p>{observation.submission?<p>已提交观察：{observation.submission.note}（提交人：{observation.submission.actor}） · {observation.submission.evidence}</p>:<p>等待实际观察结果</p>}{observation.result&&<p>主题验证{observation.result.pass?'通过':'未通过'}：{observation.result.note}（确认人：{observation.result.actor}）</p>}</div>}
 {theme.evidenceInsufficient&&caps.includes('manage-theme')&&<span className={cn(cue.recheck&&'needs-action')}><Button disabled={readUnavailable} onClick={()=>open('recheck')}><RefreshCw className="icon" aria-hidden="true"/>重新核对主题</Button></span>}
 {observation?.responsibilityPending&&observation.verifier===config.actor.id&&caps.includes('verify-theme')&&<span className={cn(cue.acceptResponsibility&&'needs-action')}><Button disabled={busy||readUnavailable} onClick={async()=>{setBusy(true);try{await api(`/themes/${theme.id}/verification`,themeView,{method:'POST',body:JSON.stringify({operationId:crypto.randomUUID(),version:theme.version,round:observation.round,action:'accept-responsibility'})});onSaved();}catch(e){setError(e instanceof Error?e.message:'确认失败');}finally{setBusy(false);}}}>确认接收观察责任</Button></span>}
 {!theme.evidenceInsufficient&&!observation?.responsibilityPending&&<div className="row">{theme.status==='处理中'&&caps.includes('manage-theme')&&<span className={cn(cue.startObservation&&'needs-action')}><Button disabled={readUnavailable||!config.themeVerifiers.length} onClick={()=>open('start')}>安排主题验证</Button></span>}{theme.status==='待验证'&&!observation?.result&&caps.includes('manage-theme')&&caps.includes('verify-theme')&&observation?.verifier===config.actor.id&&<span className={cn(cue.conclude&&'needs-action')}><Button disabled={readUnavailable||windowOpen} title={windowOpen?'观察窗口结束后才能确认':undefined} onClick={()=>open('conclude')}><ClipboardCheck className="icon" aria-hidden="true"/>登记主题验证结论</Button></span>}</div>}
 {theme.status==='待验证'&&!observation?.result&&!observation?.responsibilityPending&&observation?.verifier===config.actor.id&&windowOpen&&<p className="muted">观察窗口结束后才能确认（结束于 {new Date(observation.windowEnd).toLocaleString('zh-CN')}）</p>}
 {editor&&<FormDialog title={{start:"安排主题验证",conclude:"登记主题验证结论",recheck:"重新核对主题"}[editor]} busy={busy} onClose={cancel}>{readStatus}{error&&<p role="alert">{error}</p>}<form className="governance-form" onChange={e=>{operation.current=crypto.randomUUID();reportDirty(true);if(editor!=='start')return;const target=e.target;if(target instanceof HTMLInputElement&&target.name==='windowStart'&&target.value!==windowBasis.current.auto){windowBasis.current.touched=true;return;}if(target instanceof HTMLInputElement&&target.name==='improvement')syncWindowStart(e.currentTarget);}} onSubmit={e=>{e.preventDefault();void save(new FormData(e.currentTarget));}}>{editor==='recheck'?<><p>先复核受影响诉求，再恢复主题依据；仍需另行验证。</p><label>当前支持反馈<select name="feedbackId" aria-label="当前支持反馈" required>{theme.sourceRefs.map(r=><option key={r.id} value={r.id}>{feedbacks.find(f=>f.id===r.id)?.content??'当前反馈'}</option>)}</select></label>{field('主题标题','title')}{field('问题假设','hypothesis')}{field('当前正文依据','evidence')}{field('主题重核原因','reason')}</>:editor==='start'?<><fieldset><legend>选择解决方案（已完成行动）</legend>{completed.length===0?<p className="notice warn">需先有已完成并通过验证的改进项</p>:completed.map(a=><label className="checkbox-label" key={a.id}><input type="checkbox" name="improvement" value={a.id} defaultChecked={completed.length===1}/>{a.title}</label>)}</fieldset>{field('观察范围','scope')}{field('观察方法','method')}{field('判断标准','criteria')}{field('观察开始时间','windowStart','datetime-local',windowBasis.current.auto)}{field('观察结束时间','windowEnd','datetime-local')}{field('观察证据来源','evidenceSource')}<label>主题验证人<select name="verifier" aria-label="主题验证人" defaultValue={defaultVerifier} required><option value="">请选择</option>{config.themeVerifiers.map(v=><option key={v.id} value={v.id}>{v.name}</option>)}</select></label></>:<>{field('实际观察结果','note')}{field('观察依据引用','evidence')}<label>主题验证结论<select aria-label="主题验证结论" name="pass" required><option value="">请选择</option><option value="true">通过</option><option value="false">未通过，返回处理中</option></select></label></>}<div className="row"><Button type="submit" disabled={busy||readUnavailable||startBlocked}><Save className="icon" aria-hidden="true"/>{editor==='start'?'确认安排并开始观察':editor==='conclude'?'登记主题验证结论':'保存主题验证'}</Button><Button type="button" variant="ghost" disabled={busy} onClick={cancel}>取消</Button></div></form></FormDialog>}
 {theme.observations.length>0&&<details><summary>历史观察轮次</summary>{theme.observations.map(o=><p key={o.round}>第 {o.round} 轮 · {o.result?(o.result.pass?'通过':'未通过'):'未形成结论'} · {o.result?.note} · {o.valid?'历史轮次':'依据失效'} · {o.hypothesis} · {o.scope} · {o.method} · {o.criteria} · {new Date(o.windowStart).toLocaleString('zh-CN')} → {new Date(o.windowEnd).toLocaleString('zh-CN')} · {o.evidenceSource} · {o.submission?.note} · {o.submission?.evidence}</p>)}</details>}
 </section>;
}
