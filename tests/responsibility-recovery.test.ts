import {randomUUID} from 'node:crypto';
import {beforeEach,afterAll,expect,test} from 'vitest';
import {createApp} from '../server/app';
import {migrateDatabase} from '../server/database';
import {pool,writeHeaders} from './helpers';
import {dayConfig,daySource,actionFixture,completedAction,observation,arrangement} from './day-three-helpers';
const bootstrapAdmin={id:'admin',username:'admin',name:'管理员',password:'synthetic-admin-password'};
beforeEach(async()=>{await migrateDatabase(pool);await pool.query('TRUNCATE feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, analyses, probe_control, platform_accounts, platform_memberships, platform_spaces, platform_audit, platform_initialization');});
afterAll(()=>pool.end());
async function admin(app:Awaited<ReturnType<typeof createApp>>){const r=await app.inject({method:'POST',url:'/api/login',headers:writeHeaders,payload:{username:bootstrapAdmin.username,password:bootstrapAdmin.password}});return {...writeHeaders,cookie:r.cookies.map(c=>`${c.name}=${c.value}`).join('; ')};}
test.each(['计划中','执行中'] as const)('transferred invalid evidence in %s can be acknowledged then rechecked',async(status)=>{
 let corrected=false;const source={...daySource,async *read(){yield {recordId:'day-three',kind:'complaint',content:corrected?'需要登录帮助。':'登录失败，退款未到账。',category:'其他',sourceStatus:null,occurredAt:1000,updatedAt:corrected?2000:1000};}};
 const cfg={...dayConfig,managedIdentity:true,bootstrapAdmin,accounts:[...dayConfig.accounts,{id:'new-tech',username:'new-tech',name:'新技术负责人',password:'synthetic-new-tech-password',role:'technical' as const}]};
 const app=await createApp(cfg,source);try{
 const f=await actionFixture(app),a=await admin(app);
 if(status==='计划中'){const planned=await app.inject({method:'POST',url:'/api/improvements',headers:f.product,payload:{operationId:randomUUID(),themes:[{id:f.theme.id,version:2}],title:'待确认计划',description:'核对登录',owner:'demo-executor',plannedStart:1000,expectedAt:2000,verification:'检查提示'}});expect(planned.statusCode).toBe(200);f.item=planned.json();}
 corrected=true;expect((await app.inject({method:'POST',url:'/api/sync',headers:f.product})).statusCode).toBe(200);
 const theme=(await app.inject({url:`/api/themes/${f.theme.id}`,headers:f.product})).json();

 const before=(await app.inject({url:`/api/improvements/${f.item.id}`,headers:f.product})).json();
 expect((await app.inject({method:'POST',url:'/api/admin/transfers',headers:a,payload:{operationId:randomUUID(),kind:'improvement',id:f.item.id,version:before.version,field:'execution',recipient:'new-tech',reason:'人员交接'}})).statusCode).toBe(200);
 const signed=await app.inject({method:'POST',url:'/api/login',headers:writeHeaders,payload:{username:'new-tech',password:'synthetic-new-tech-password'}});const h={...writeHeaders,cookie:signed.cookies.map(c=>`${c.name}=${c.value}`).join('; ')};
 const version=before.version+1;
 const acceptPayload={operationId:randomUUID(),version,action:'confirm-plan',accepted:true};
 expect((await app.inject({method:'POST',url:`/api/improvements/${f.item.id}/transition`,headers:f.executor,payload:acceptPayload})).statusCode).toBe(403);
 expect((await app.inject({method:'POST',url:`/api/improvements/${f.item.id}/transition`,headers:h,payload:{...acceptPayload,version:version-1}})).statusCode).toBe(409);
 const accept=await app.inject({method:'POST',url:`/api/improvements/${f.item.id}/transition`,headers:h,payload:acceptPayload});
 expect(accept.statusCode).toBe(200);expect(accept.json()).toMatchObject({executionPending:false,evidenceInsufficient:true,status});
 expect((await app.inject({method:'POST',url:`/api/improvements/${f.item.id}/transition`,headers:h,payload:acceptPayload})).json().version).toBe(version+1);
 expect((await app.inject({url:`/api/themes/${theme.id}`,headers:f.product})).json()).toMatchObject({version:theme.version,evidenceInsufficient:true});
 const repaired=await app.inject({method:'POST',url:`/api/themes/${theme.id}/recheck`,headers:f.product,payload:{operationId:randomUUID(),version:theme.version,feedbackId:f.feedback.id,revision:2,title:'登录帮助',hypothesis:'需要帮助入口',evidence:'需要登录帮助',reason:'来源更正'}});expect(repaired.statusCode).toBe(200);
 const recheck=await app.inject({method:'POST',url:`/api/improvements/${f.item.id}/verification`,headers:h,payload:{operationId:randomUUID(),version:version+1,action:'recheck-plan',title:'修复登录',description:'当前计划',verification:'核对入口',reason:'更新证据',themes:[{id:theme.id,version:repaired.json().version}]}});
 expect(recheck.statusCode).toBe(200);expect(recheck.json()).toMatchObject({executionPending:false,evidenceInsufficient:false,status});
 }finally{await app.close();}
});
test('assigning an unowned demand synchronizes inbox status',async()=>{
 const app=await createApp({...dayConfig,managedIdentity:true,bootstrapAdmin},daySource);try{const f=await actionFixture(app),a=await admin(app),id=randomUUID();
 const saved=await app.inject({method:'POST',url:`/api/feedback/${f.feedback.id}/governance`,headers:f.product,payload:{operationId:randomUUID(),revision:1,version:0,reason:'',demand:{id,text:'登录失败',evidence:'登录失败',category:'稳定性与可用性',severity:'P2',owner:null,notes:''}}});expect(saved.statusCode).toBe(200);
 expect((await app.inject({method:'POST',url:'/api/admin/transfers',headers:a,payload:{operationId:randomUUID(),kind:'feedback',id:f.feedback.id,version:1,field:`demand:${id}:owner`,recipient:'demo-product',reason:'分配责任'}})).statusCode).toBe(200);
 const g=(await app.inject({url:`/api/feedback/${f.feedback.id}/governance`,headers:f.product})).json();const detail=(await app.inject({url:`/api/feedback/${f.feedback.id}`,headers:f.product})).json();
 expect(g.status).toBe('待归因');expect(detail.status).toBe('待归因');expect(g.demands[0].firstAssignedAt).toBeGreaterThan(0);
 const stored=(await pool.query('SELECT value FROM feedback_governance WHERE feedback_id=$1',[f.feedback.id])).rows[0].value;expect(stored.status).toBe('待归因');
 }finally{await app.close();}
});
test('a new observation can replace a disabled historical observer',async()=>{
 const app=await createApp({...dayConfig,managedIdentity:true,bootstrapAdmin},daySource);try{const f=await completedAction(app),a=await admin(app),url=`/api/themes/${f.theme.id}/verification`;
 expect((await app.inject({method:'POST',url,headers:f.product,payload:observation(f.item)})).statusCode).toBe(200);
 expect((await app.inject({method:'POST',url,headers:f.verifier,payload:{operationId:randomUUID(),version:3,round:1,action:'conclude',pass:false,note:'仍需改进',evidence:'观察证据'}})).statusCode).toBe(200);
 expect((await app.inject({method:'POST',url:'/api/admin/accounts/demo-verifier',headers:a,payload:{action:'disable'}})).statusCode).toBe(200);
 const start=await app.inject({method:'POST',url,headers:f.product,payload:{...observation(f.item,4),verifier:'demo-product'}});
 expect(start.statusCode).toBe(200);expect(start.json().observation).toMatchObject({verifier:'demo-product',round:2,result:null});expect(start.json().observations[0]).toMatchObject({verifier:'demo-verifier',result:{pass:false}});
 }finally{await app.close();}
});
test('revoked completed records remain transferable for revalidation',async()=>{
 let corrected=false;const source={...daySource,async *read(){yield {recordId:'day-three',kind:'complaint',content:corrected?'需要登录帮助。':'登录失败，退款未到账。',category:'其他',sourceStatus:null,occurredAt:1000,updatedAt:corrected?2000:1000};}};
 const app=await createApp({...dayConfig,managedIdentity:true,bootstrapAdmin,accounts:[...dayConfig.accounts,{id:'new-tech',username:'new-tech',name:'新技术负责人',password:'synthetic-new-tech-password',role:'technical' as const}]},source);try{const f=await completedAction(app),a=await admin(app);const url=`/api/themes/${f.theme.id}/verification`;
 expect((await app.inject({method:'POST',url,headers:f.product,payload:observation(f.item)})).statusCode).toBe(200);
 expect((await app.inject({method:'POST',url,headers:f.verifier,payload:{operationId:randomUUID(),version:3,round:1,action:'conclude',pass:true,note:'观察通过',evidence:'观察证据'}})).statusCode).toBe(200);
 const completedTheme=(await app.inject({url:`/api/themes/${f.theme.id}`,headers:a})).json();
 expect((await app.inject({method:'POST',url:'/api/admin/transfers',headers:a,payload:{operationId:randomUUID(),kind:'theme',id:f.theme.id,version:completedTheme.version,field:'owner',recipient:'demo-verifier',reason:'尝试转交'}})).statusCode).toBe(409);
 expect((await app.inject({method:'POST',url:'/api/admin/transfers',headers:a,payload:{operationId:randomUUID(),kind:'improvement',id:f.item.id,version:f.item.version,field:'execution',recipient:'demo-executor',reason:'尝试转交'}})).statusCode).toBe(409);
 corrected=true;expect((await app.inject({method:'POST',url:'/api/sync',headers:f.product})).statusCode).toBe(200);
 const theme=(await app.inject({url:`/api/themes/${f.theme.id}`,headers:a})).json();expect(theme).toMatchObject({status:'已解决',evidenceInsufficient:true});
 expect((await app.inject({method:'POST',url:'/api/admin/accounts/demo-product',headers:a,payload:{action:'disable'}})).statusCode).toBe(200);
 const transfer=await app.inject({method:'POST',url:'/api/admin/transfers',headers:a,payload:{operationId:randomUUID(),kind:'theme',id:theme.id,version:theme.version,field:'owner',recipient:'demo-verifier',reason:'接手失效事项'}});
 const recheck=await app.inject({method:'POST',url:`/api/themes/${theme.id}/recheck`,headers:f.verifier,payload:{operationId:randomUUID(),version:theme.version+1,feedbackId:f.feedback.id,revision:2,title:'登录帮助',hypothesis:'需要帮助入口',evidence:'需要登录帮助',reason:'来源更正'}});
 const pending=(await app.inject({url:'/api/admin/responsibilities',headers:a})).json().items;
 expect(transfer.statusCode).toBe(200);expect(recheck.statusCode).toBe(200);expect(recheck.json()).toMatchObject({status:'处理中',evidenceInsufficient:false,owner:'demo-verifier'});expect(pending).toEqual(expect.arrayContaining([expect.objectContaining({kind:'improvement',id:f.item.id,field:'execution'})]));
 const oldItem=(await app.inject({url:`/api/improvements/${f.item.id}`,headers:a})).json();
 expect((await app.inject({method:'POST',url:'/api/admin/accounts/demo-executor',headers:a,payload:{action:'disable'}})).statusCode).toBe(200);
 expect((await app.inject({method:'POST',url:'/api/admin/transfers',headers:a,payload:{operationId:randomUUID(),kind:'improvement',id:f.item.id,version:oldItem.version,field:'execution',recipient:'new-tech',reason:'接手失效行动'}})).statusCode).toBe(200);
 const signed=await app.inject({method:'POST',url:'/api/login',headers:writeHeaders,payload:{username:'new-tech',password:'synthetic-new-tech-password'}});const h={...writeHeaders,cookie:signed.cookies.map(c=>`${c.name}=${c.value}`).join('; ')};
 const accepted=await app.inject({method:'POST',url:`/api/improvements/${f.item.id}/transition`,headers:h,payload:{operationId:randomUUID(),version:oldItem.version+1,action:'confirm-plan',accepted:true}});
 expect(accepted.statusCode).toBe(200);expect(accepted.json()).toMatchObject({status:'已完成',evidenceInsufficient:true,executionPending:false,priorExecutors:['demo-executor']});
 const submitted=await app.inject({method:'POST',url:`/api/improvements/${f.item.id}/verification`,headers:h,payload:{...arrangement(accepted.json().version),action:'recheck',title:'修复登录',description:'重新核对计划',reason:'更正后核对',themes:[{id:f.theme.id,version:recheck.json().version}]}});
 expect(submitted.statusCode).toBe(200);expect(submitted.json()).toMatchObject({status:'待验证',evidenceInsufficient:false,review:{acceptedAt:null,result:null}});
 }finally{await app.close();}
});

test('administrator assignment cannot bypass triage',async()=>{
 const app=await createApp({...dayConfig,managedIdentity:true,bootstrapAdmin},daySource);
 try{
  const f=await actionFixture(app),a=await admin(app),id=randomUUID();
  const saved=await app.inject({method:'POST',url:`/api/feedback/${f.feedback.id}/governance`,headers:f.product,payload:{operationId:randomUUID(),revision:1,version:0,reason:'',demand:{id,text:'登录失败',evidence:'登录失败',category:null,severity:null,owner:null,notes:''}}});
  expect(saved.statusCode).toBe(200);
  expect((await app.inject({method:'POST',url:'/api/admin/transfers',headers:a,payload:{operationId:randomUUID(),kind:'feedback',id:f.feedback.id,version:1,field:`demand:${id}:owner`,recipient:'demo-product',reason:'分配责任'}})).statusCode).toBe(409);
  expect((await app.inject({url:`/api/feedback/${f.feedback.id}/governance`,headers:f.product})).json()).toMatchObject({version:1,status:'待处理',demands:[{owner:null,firstAssignedAt:null}]});
 }finally{await app.close();}
});
