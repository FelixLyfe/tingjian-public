import { randomUUID } from 'node:crypto';
import { beforeAll,beforeEach,afterAll,expect,test } from 'vitest';
import { createApp } from '../server/app';
import { migrateDatabase } from '../server/database';
import { pool } from './helpers';
import { dayConfig,daySource,resolvedTheme,arrangement,observation,sign } from './day-three-helpers';
beforeAll(async()=>{await migrateDatabase(pool);});
beforeEach(async()=>{await pool.query('TRUNCATE feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, analyses, probe_control');});
afterAll(async()=>{await pool.end();});
test('corrected evidence revokes completed results and current evidence reopens verification without reviving a deleted object',async()=>{
 let corrected=false;const source={...daySource,async *read(){yield {recordId:'day-three',kind:'complaint',content:corrected?'需要登录帮助。':'登录失败，退款未到账。',category:'其他',sourceStatus:null,occurredAt:1000,updatedAt:corrected?2000:1000};}};
 const app=await createApp(dayConfig,source);try{const f=await resolvedTheme(app);corrected=true;await app.inject({method:'POST',url:'/api/sync',headers:f.product});
 const revoked=(await app.inject({url:`/api/themes/${f.theme.id}`,headers:f.product})).json();expect(revoked).toMatchObject({evidenceInsufficient:true,observation:null});
 const request={operationId:randomUUID(),version:revoked.version,feedbackId:f.feedback.id,revision:2,title:'登录帮助',hypothesis:'需要明确登录帮助入口',evidence:'需要登录帮助',reason:'依据更正后重新核对'};
 for(const override of [{action:'start'},{title:''},{unexpected:true}])expect((await app.inject({method:'POST',url:`/api/themes/${f.theme.id}/recheck`,headers:f.product,payload:{...request,...override}})).statusCode).toBe(400);
 expect((await app.inject({url:`/api/themes/${f.theme.id}`,headers:f.product})).json()).toEqual(revoked);
 const rechecked=await app.inject({method:'POST',url:`/api/themes/${f.theme.id}/recheck`,headers:f.product,payload:request});expect(rechecked.statusCode).toBe(200);expect(rechecked.json()).toMatchObject({status:'处理中',evidenceInsufficient:false});expect(rechecked.json().audit.at(-1)).toMatchObject({revision:2,changes:{status:['已解决','处理中']}});
 const item=(await app.inject({url:`/api/improvements/${f.item.id}`,headers:f.executor})).json();const restore={...arrangement(item.version),action:'recheck',title:'增加登录帮助入口',description:'依据当前需求核对入口',reason:'重新提交当前行动依据',themes:[{id:f.theme.id,version:rechecked.json().version}]};
 for(const override of [{action:'submit'},{title:''},{unexpected:true}])expect((await app.inject({method:'POST',url:`/api/improvements/${f.item.id}/recheck`,headers:f.executor,payload:{...restore,...override}})).statusCode).toBe(400);
 expect((await app.inject({url:`/api/improvements/${f.item.id}`,headers:f.executor})).json()).toEqual(item);
 const restored=await app.inject({method:'POST',url:`/api/improvements/${f.item.id}/recheck`,headers:f.executor,payload:restore});expect(restored.statusCode).toBe(200);expect(restored.json()).toMatchObject({status:'待验证',evidenceInsufficient:false,review:{acceptedAt:null,result:null}});
 const renewed=restored.json();expect(renewed.review.round).toBe(2);expect(renewed.audit.at(-1)).toMatchObject({changes:{status:['已完成','待验证']}});
 const verifyUrl=`/api/improvements/${f.item.id}/verification`;await app.inject({method:'POST',url:verifyUrl,headers:f.verifier,payload:{operationId:randomUUID(),version:renewed.version,round:2,action:'accept'}});const complete=await app.inject({method:'POST',url:verifyUrl,headers:f.verifier,payload:{operationId:randomUUID(),version:renewed.version+1,round:2,action:'decide',pass:true,note:'重核后合成验证通过',evidence:'新的合成依据'}});expect(complete.statusCode).toBe(200);
 const themeUrl=`/api/themes/${f.theme.id}/verification`;const started=await app.inject({method:'POST',url:themeUrl,headers:f.product,payload:observation(complete.json(),rechecked.json().version)});expect(started.statusCode).toBe(200);expect(started.json().observation.round).toBe(2);const tv=started.json().version;
 expect((await app.inject({method:'POST',url:themeUrl,headers:f.verifier,payload:{operationId:randomUUID(),version:tv,round:2,action:'conclude',pass:true,note:'重新观察当前入口',evidence:'新的合成观察'}})).json()).toMatchObject({status:'已解决',evidenceInsufficient:false});
 await app.inject({method:'DELETE',url:`/api/feedback/${f.feedback.id}`,headers:f.product,payload:{confirmation:'清除此反馈',revision:2}});
 expect((await app.inject({method:'POST',url:`/api/themes/${f.theme.id}/recheck`,headers:f.product,payload:request})).statusCode).toBe(404);
 expect((await app.inject({url:`/api/improvements/${f.item.id}`,headers:f.product})).statusCode).toBe(404);
 }finally{await app.close();}
});


test.each(['计划中', '执行中'])('current evidence can restore a %s action without asserting release facts', async status => {
 let corrected=false;
 const source={...daySource,async *read(){yield {recordId:'day-three',kind:'complaint',content:corrected?'需要登录帮助。':'登录失败，退款未到账。',category:'其他',sourceStatus:null,occurredAt:1000,updatedAt:corrected?2000:1000};}};
 const app=await createApp(dayConfig,source);
 try {
  const product=await sign(app,0),executor=await sign(app,1);
  await app.inject({method:'POST',url:'/api/sync',headers:product});
  const feedback=(await app.inject({url:'/api/feedback',headers:product})).json().items[0];
  const theme=(await app.inject({method:'POST',url:'/api/themes',headers:product,payload:{operationId:randomUUID(),feedbackId:feedback.id,revision:1,title:'登录可用性',hypothesis:'登录流程存在阻断',owner:'demo-product',confirmed:true}})).json();
  const item=(await app.inject({method:'POST',url:'/api/improvements',headers:product,payload:{operationId:randomUUID(),themes:[{id:theme.id,version:1}],title:'补充登录提示',description:'核对登录失败提示',owner:'demo-executor',plannedStart:1000,expectedAt:2000,verification:'检查合成登录场景'}})).json();
  if(status==='执行中')expect((await app.inject({method:'POST',url:`/api/improvements/${item.id}/transition`,headers:executor,payload:{operationId:randomUUID(),version:1,action:'confirm-plan',accepted:true}})).statusCode).toBe(200);
  corrected=true;await app.inject({method:'POST',url:'/api/sync',headers:product});
  const revoked=(await app.inject({url:`/api/improvements/${item.id}`,headers:executor})).json();
  expect(revoked).toMatchObject({status,evidenceInsufficient:true});
  const themeNow=(await app.inject({url:`/api/themes/${theme.id}`,headers:product})).json();
  const rechecked=await app.inject({method:'POST',url:`/api/themes/${theme.id}/recheck`,headers:product,payload:{operationId:randomUUID(),version:themeNow.version,feedbackId:feedback.id,revision:2,title:'登录帮助',hypothesis:'需要明确登录帮助入口',evidence:'需要登录帮助',reason:'依据当前来源重新核对'}});
  expect(rechecked.statusCode).toBe(200);
  const payload={operationId:randomUUID(),version:revoked.version,action:'recheck-plan',title:'增加登录帮助入口',description:'按当前诉求调整计划',verification:'未来执行后检查帮助入口',reason:'依据当前反馈恢复行动计划',themes:[{id:theme.id,version:rechecked.json().version}]};
  const url=`/api/improvements/${item.id}/verification`;
  expect((await app.inject({method:'POST',url,headers:product,payload})).statusCode).toBe(403);
  expect((await app.inject({method:'POST',url,headers:executor,payload:{...payload,themes:[{id:theme.id,version:1}]}})).statusCode).toBe(409);
  expect((await app.inject({method:'POST',url,headers:executor,payload:{...payload,...arrangement(revoked.version),action:'recheck'}})).statusCode).toBe(409);
  expect((await app.inject({method:'POST',url,headers:executor,payload:{...payload,releaseVersion:'not-executed'}})).statusCode).toBe(400);
  const restored=await app.inject({method:'POST',url,headers:executor,payload});
  expect(restored.statusCode).toBe(200);
  expect(restored.json()).toMatchObject({status,evidenceInsufficient:false,executorId:status==='计划中'?null:'demo-executor',releaseVersion:'',releasedAt:null,evidence:'',review:null,reviewRound:0,verification:payload.verification});
  expect(restored.json().audit.at(-1)).toMatchObject({reason:payload.reason,changes:{status:[status,status]}});
  expect((await app.inject({method:'POST',url,headers:executor,payload})).json().version).toBe(restored.json().version);
  let version=restored.json().version;
  if(status==='计划中') {const accepted=await app.inject({method:'POST',url:`/api/improvements/${item.id}/transition`,headers:executor,payload:{operationId:randomUUID(),version,action:'confirm-plan',accepted:true}});expect(accepted.statusCode).toBe(200);version=accepted.json().version;}
  const submitted=await app.inject({method:'POST',url,headers:executor,payload:arrangement(version)});
  expect(submitted.statusCode).toBe(200);
  expect(submitted.json()).toMatchObject({status:'待验证',review:{round:1}});
 } finally {await app.close();}
});
