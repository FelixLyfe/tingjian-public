import { randomUUID } from 'node:crypto';
import { beforeEach,afterAll,expect,test } from 'vitest';
import { createApp } from '../server/app';
import { migrateDatabase } from '../server/database';
import { pool } from './helpers';
import { dayConfig,daySource,completedAction,observation,sign } from './day-three-helpers';
beforeEach(async()=>{await migrateDatabase(pool);await pool.query('TRUNCATE feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, analyses, probe_control');});
afterAll(async()=>pool.end());
test('effective closure checks every current demand, remains a single source result, and revokes on omitted demands/correction/deletion',async()=>{
 let corrected=false;const source={...daySource,async *read(){yield {recordId:'day-three',kind:'complaint',content:corrected?'需要登录帮助。':'登录失败，退款未到账。',category:'其他',sourceStatus:null,occurredAt:1000,updatedAt:corrected?2000:1000};}};
 let app=await createApp(dayConfig,source);
 try{const f=await completedAction(app);let headers=f.product;const url=`/api/feedback/${f.feedback.id}/outcome`;
 expect((await app.inject({url,headers})).statusCode).toBe(200);
 expect((await app.inject({url,headers})).json()).toMatchObject({complete:false,demands:[]});
 let version=0;for(const text of ['登录失败','退款未到账']){const id=randomUUID();const r=await app.inject({method:'POST',url:`/api/feedback/${f.feedback.id}/governance`,headers,payload:{operationId:randomUUID(),revision:1,version,reason:version?'补录遗漏诉求':'',demand:{id,text,evidence:text,category:'稳定性与可用性',severity:'P1',owner:'demo-product',notes:''}}});expect(r.statusCode).toBe(200);version=r.json().version;
 const t=(await app.inject({url:`/api/themes/${f.theme.id}`,headers})).json();const a=await app.inject({method:'POST',url:`/api/feedback/${f.feedback.id}/attribution`,headers,payload:{operationId:randomUUID(),revision:1,version,demandId:id,themeId:t.id,themeVersion:t.version,reason:''}});expect(a.statusCode).toBe(200);version=a.json().version;}
 const t=(await app.inject({url:`/api/themes/${f.theme.id}`,headers})).json();let v=t.version;
 expect((await app.inject({url,headers})).json()).toMatchObject({complete:false,demands:[{complete:false},{complete:false}]});
 for(const payload of [observation(f.item,v),{operationId:randomUUID(),version:++v,round:1,action:'conclude',pass:true,note:'合成观察通过',evidence:'合成观察记录'}]){const r=await app.inject({method:'POST',url:`/api/themes/${t.id}/verification`,headers:payload.action!=='start'?f.verifier:headers,payload});expect(r.statusCode).toBe(200);}
 const outcome=(await app.inject({url,headers})).json();expect(outcome).toMatchObject({feedbackId:f.feedback.id,complete:true,demands:[{complete:true,observationRound:1},{complete:true,observationRound:1}]});expect(outcome.improvementCount).toBe(1);expect(outcome.themeCount).toBe(1);expect((await app.inject({url:`/api/feedback/${f.feedback.id}`,headers})).json().status).toBe('已归因');
 await app.close();app=await createApp(dayConfig,source);headers=await sign(app,0);expect((await app.inject({url,headers})).json().complete).toBe(true);
 const foreign=await createApp({...dayConfig,space:'foreign'},source);try{expect((await foreign.inject({url,headers:await sign(foreign,0)})).statusCode).toBe(404);}finally{await foreign.close();}
 expect((await app.inject({url})).statusCode).toBe(401);
 const added=await app.inject({method:'POST',url:`/api/feedback/${f.feedback.id}/governance`,headers,payload:{operationId:randomUUID(),revision:1,version,reason:'补录遗漏诉求',demand:{id:randomUUID(),text:'另一个登录诉求',evidence:'登录失败',category:null,severity:null,owner:null,notes:''}}});expect(added.statusCode).toBe(200);expect((await app.inject({url,headers})).json()).toMatchObject({complete:false,demands:[{complete:false},{complete:false},{complete:false}]});
 corrected=true;await app.inject({method:'POST',url:'/api/sync',headers});const revoked=await app.inject({url,headers});expect(revoked.json().complete).toBe(false);expect(revoked.body).not.toContain('退款未到账');
 await app.inject({method:'DELETE',url:`/api/feedback/${f.feedback.id}`,headers,payload:{confirmation:'清除此反馈',revision:2}});expect((await app.inject({url,headers})).statusCode).toBe(404);
 }finally{await app.close();}
});

test('two distinct main themes are checked separately so resolving only one demand never closes the feedback',async()=>{
 const app=await createApp(dayConfig,daySource);try{const f=await completedAction(app);const h=f.product;const second=(await app.inject({method:'POST',url:'/api/themes',headers:h,payload:{operationId:randomUUID(),feedbackId:f.feedback.id,revision:1,title:'退款到账',hypothesis:'退款到账提示不足',owner:'demo-product',confirmed:true}})).json();
 let gv=0;for(const [text,t] of [['登录失败',f.theme],['退款未到账',second]] as const){const demandId=randomUUID();const g=await app.inject({method:'POST',url:`/api/feedback/${f.feedback.id}/governance`,headers:h,payload:{operationId:randomUUID(),revision:1,version:gv,reason:gv?'补录遗漏诉求':'',demand:{id:demandId,text,evidence:text,category:'稳定性与可用性',severity:'P1',owner:'demo-product',notes:''}}});expect(g.statusCode).toBe(200);gv=g.json().version;const themeVersion=(await app.inject({url:`/api/themes/${t.id}`,headers:h})).json().version;const a=await app.inject({method:'POST',url:`/api/feedback/${f.feedback.id}/attribution`,headers:h,payload:{operationId:randomUUID(),revision:1,version:gv,demandId,themeId:t.id,themeVersion,reason:''}});expect(a.statusCode).toBe(200);gv=a.json().version;}
 const first=(await app.inject({url:`/api/themes/${f.theme.id}`,headers:h})).json();const v=first.version,url=`/api/themes/${first.id}/verification`;
 for(const payload of [observation(f.item,v),{operationId:randomUUID(),version:v+1,round:1,action:'conclude',pass:true,note:'合成登录观察',evidence:'合成结果'}])expect((await app.inject({method:'POST',url,headers:payload.action!=='start'?f.verifier:h,payload})).statusCode).toBe(200);
 expect((await app.inject({url:`/api/feedback/${f.feedback.id}/outcome`,headers:h})).json()).toMatchObject({complete:false,themeCount:2,improvementCount:1,demands:[{complete:true},{complete:false}]});
 }finally{await app.close();}
});
