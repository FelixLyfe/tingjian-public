import { randomUUID } from 'node:crypto';
import { beforeEach,afterAll,expect,test } from 'vitest';
import { createApp } from '../server/app';
import { migrateDatabase } from '../server/database';
import { pool,config } from './helpers';
import { accounts,dayConfig,daySource,actionFixture,arrangement,completedAction,observation } from './day-three-helpers';
beforeEach(async()=>{await migrateDatabase(pool);await pool.query('TRUNCATE feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, analyses, probe_control');});
afterAll(async()=>pool.end());
test('execute-only accounts accept their own plans without governance permission and reserved legacy ids cannot be configured',async()=>{
 await expect(createApp({...dayConfig,accounts:[{...accounts[0],id:`legacy:${config.username}`}]},daySource)).rejects.toThrow();
 const app=await createApp({...dayConfig,accounts:accounts.map((a,i)=>i===1?{...a,role:'technical' as const}:a)},daySource);try{const f=await actionFixture(app);expect((await app.inject({url:`/api/improvements/${f.item.id}`,headers:f.executor})).json()).toMatchObject({status:'执行中',executorId:'demo-executor'});for(const url of ['/api/sync','/api/sync?audit=1','/api/sync?'])expect((await app.inject({method:'POST',url,headers:f.executor})).statusCode).toBe(200);expect((await app.inject({method:'POST',url:'/api/sync?audit=1',headers:f.product})).statusCode).toBe(200);}finally{await app.close();}
});
test('invalid windows and stale dependencies reject, each improvement round preserves submitted facts',async()=>{
 const app=await createApp(dayConfig,daySource);try{const f=await actionFixture(app),url=`/api/improvements/${f.item.id}/verification`;
 for(const override of [{releasedAt:Date.now()+100000},{windowEnd:daySource.expiresAt+1},{windowStart:3000,windowEnd:3000},{evidence:'电话13' + '0'.repeat(9)},{verifier:'unknown'}])expect((await app.inject({method:'POST',url,headers:f.executor,payload:{...arrangement(),...override}})).statusCode).toBe(400);
 expect((await app.inject({method:'POST',url,headers:{...f.executor,'x-tingjian-actor':'demo-verifier'},payload:arrangement()})).statusCode).toBe(409);
 await app.inject({method:'POST',url,headers:f.executor,payload:arrangement()});await app.inject({method:'POST',url,headers:f.verifier,payload:{operationId:randomUUID(),version:3,round:1,action:'accept'}});await app.inject({method:'POST',url,headers:f.verifier,payload:{operationId:randomUUID(),version:4,round:1,action:'decide',pass:false,note:'合成检查未通过',evidence:'核对结果'}});
 const next=await app.inject({method:'POST',url,headers:f.executor,payload:{...arrangement(5),releaseVersion:'synthetic-v2',evidence:'第二轮执行依据'}});expect(next.statusCode).toBe(200);expect(next.json()).toMatchObject({review:{submission:{releaseVersion:'synthetic-v2',improvementVersion:5}},reviews:[{submission:{releaseVersion:'synthetic-v1',evidence:'合成执行记录',improvementVersion:2}}]});
 }finally{await app.close();}
});
test('theme observation names and confirms a responsible verifier; incomplete windows and other principals cannot conclude',async()=>{
 const expanded={...dayConfig,accounts:[...accounts,{id:'another-verifier',name:'另一个验证人',username:'other-verifier',password:'synthetic-another-password',role:'product' as const}]};
 const app=await createApp(expanded,daySource);try{const f=await completedAction(app);const url=`/api/themes/${f.theme.id}/verification`;
 const base={...observation(f.item),verifier:'demo-verifier'};for(const override of [{improvements:[]},{improvements:[{id:f.item.id,version:1}]},{windowEnd:daySource.expiresAt+1},{verifier:'unknown'}])expect((await app.inject({method:'POST',url,headers:f.product,payload:{...base,...override}})).statusCode).toBeGreaterThanOrEqual(400);
 const r=await app.inject({method:'POST',url,headers:f.product,payload:{...base,windowStart:Date.now()-1000,windowEnd:Date.now()+100000}});expect(r.statusCode).toBe(200);expect(r.json()).toMatchObject({observation:{verifier:'demo-verifier',hypothesis:'登录流程存在阻断'}});
 expect((await app.inject({method:'POST',url,headers:f.verifier,payload:{operationId:randomUUID(),version:3,round:1,action:'conclude',pass:true,note:'窗口未结束',evidence:'合成依据'}})).statusCode).toBe(409);
 expect((await app.inject({url:`/api/themes/${f.theme.id}`,headers:f.product})).json().status).toBe('待验证');
 }finally{await app.close();}
});

test('identity replacement rejects a queued old-session write and stopping input still permits a fresh legitimate arrangement',async()=>{
 const app=await createApp(dayConfig,daySource);const lock=await pool.connect();try{const f=await actionFixture(app);await lock.query('BEGIN');await lock.query("SELECT space FROM source_state WHERE space='default' FOR UPDATE");const pending=app.inject({method:'POST',url:`/api/improvements/${f.item.id}/verification`,headers:f.executor,payload:arrangement()}).then(r=>r);
 const switched=await app.inject({method:'POST',url:'/api/login',headers:f.executor,payload:{username:accounts[2].username,password:accounts[2].password}});expect(switched.statusCode).toBe(200);await lock.query('COMMIT');expect((await pending).statusCode).toBe(401);
 await app.inject({method:'POST',url:'/api/source/stop',headers:f.product});const signed=await app.inject({method:'POST',url:'/api/login',headers:f.product,payload:{username:accounts[1].username,password:accounts[1].password}});const h={...f.executor,cookie:signed.cookies.map(c=>`${c.name}=${c.value}`).join('; ')};expect((await app.inject({method:'POST',url:`/api/improvements/${f.item.id}/verification`,headers:h,payload:arrangement()})).statusCode).toBe(200);
 }finally{await lock.query('ROLLBACK');lock.release();await app.close();}
});

test('expiry removes new verification histories and rejects late writes after restart',async()=>{
 const expiring={...daySource,expiresAt:Date.now()+1800};let app=await createApp(dayConfig,expiring);try{const f=await actionFixture(app);const url=`/api/improvements/${f.item.id}/verification`;await app.inject({method:'POST',url,headers:f.executor,payload:{...arrangement(),windowEnd:Date.now()+500}});await app.inject({method:'POST',url,headers:f.verifier,payload:{operationId:randomUUID(),version:3,round:1,action:'accept'}});expect((await app.inject({method:'POST',url,headers:f.verifier,payload:{operationId:randomUUID(),version:4,round:1,action:'decide',pass:true,note:'合成核对',evidence:'合成结果'}})).statusCode).toBe(200);await expect.poll(async()=>(await app.inject({url:`/api/improvements/${f.item.id}`,headers:f.product})).statusCode,{timeout:4000,interval:100}).toBe(410);await app.close();app=await createApp(dayConfig,expiring);const signed=await app.inject({method:'POST',url:'/api/login',headers:{'x-tingjian-request':'1'},payload:{username:accounts[1].username,password:accounts[1].password}});const h={'x-tingjian-request':'1',cookie:signed.cookies.map(c=>`${c.name}=${c.value}`).join('; ')};expect((await app.inject({method:'POST',url:`/api/improvements/${f.item.id}/verification`,headers:h,payload:arrangement(5)})).statusCode).toBe(410);expect((await app.inject({url:`/api/themes/${f.theme.id}`,headers:h})).statusCode).toBe(410);
 }finally{await app.close();}
});

test('pre-upgrade pending records keep unknown identity until the technical owner resubmits current facts',async()=>{
 const app=await createApp(dayConfig,daySource);
 try {
  const f=await actionFixture(app);
  // Seed a historical shape that current public writes can no longer create.
  await pool.query("UPDATE improvements SET value = value || $1::jsonb WHERE id=$2",[JSON.stringify({status:'待验证',executorId:null,review:null,version:3}),f.item.id]);
  const prior=(await app.inject({url:`/api/improvements/${f.item.id}`,headers:f.product})).json();
  expect(prior).toMatchObject({status:'待验证',executorId:null,review:null});
  const updated=await app.inject({method:'POST',url:`/api/improvements/${f.item.id}/verification`,headers:f.executor,payload:arrangement(3)});
  expect(updated.statusCode).toBe(200);
  expect(updated.json()).toMatchObject({executorId:'demo-executor',review:{round:1,submittedBy:'demo-executor',acceptedBy:null}});
  expect(updated.json().audit.slice(0,-1)).toEqual(prior.audit);
 }finally{await app.close();}
});

test('deleting one shared source removes new observation and review text while preserving the other feedback and object structure',async()=>{
 const source={...daySource,async *read(){yield* daySource.read();yield {recordId:'shared-other',kind:'suggestion',content:'需要更清楚的帮助入口。',category:'其他',sourceStatus:null,occurredAt:1,updatedAt:1000};}};const app=await createApp(dayConfig,source);try{const f=await completedAction(app);const other=(await app.inject({url:'/api/feedback',headers:f.product})).json().items.find((x:{id:string})=>x.id!==f.feedback.id);const demandId=randomUUID();await app.inject({method:'POST',url:`/api/feedback/${other.id}/governance`,headers:f.product,payload:{operationId:randomUUID(),revision:1,version:0,reason:'',demand:{id:demandId,text:'帮助入口',evidence:'帮助入口',category:'稳定性与可用性',severity:'P2',owner:'demo-product',notes:''}}});const current=(await app.inject({url:`/api/themes/${f.theme.id}`,headers:f.product})).json();expect((await app.inject({method:'POST',url:`/api/feedback/${other.id}/attribution`,headers:f.product,payload:{operationId:randomUUID(),revision:1,version:1,demandId,themeId:f.theme.id,themeVersion:current.version,reason:''}})).statusCode).toBe(200);const t=(await app.inject({url:`/api/themes/${f.theme.id}`,headers:f.product})).json();const v=t.version,url=`/api/themes/${t.id}/verification`;await app.inject({method:'POST',url,headers:f.product,payload:observation(f.item,v)});await app.inject({method:'POST',url,headers:f.verifier,payload:{operationId:randomUUID(),version:v+1,round:1,action:'conclude',pass:true,note:'仅属于第一条的合成观察',evidence:'第一条合成证据'}});
 await app.inject({method:'DELETE',url:`/api/feedback/${f.feedback.id}`,headers:f.product,payload:{confirmation:'清除此反馈',revision:1}});const revoked=await app.inject({url:`/api/themes/${t.id}`,headers:f.product});expect(revoked.statusCode).toBe(200);expect(revoked.json()).toMatchObject({status:'已解决',evidenceInsufficient:true,observation:null,observations:[]});expect(revoked.body).not.toContain('第一条');expect((await app.inject({url:`/api/improvements/${f.item.id}`,headers:f.product})).json()).toMatchObject({status:'已完成',evidenceInsufficient:true,review:null,reviews:[]});expect((await app.inject({url:`/api/feedback/${other.id}`,headers:f.product})).statusCode).toBe(200);expect((await app.inject({url:`/api/feedback/${other.id}/outcome`,headers:f.product})).json().complete).toBe(false);
 }finally{await app.close();}
});
