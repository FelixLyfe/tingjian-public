import {randomUUID} from 'node:crypto';
import {beforeEach,afterAll,expect,test} from 'vitest';
import {createApp} from '../server/app';
import {migrateDatabase} from '../server/database';
import {pool,writeHeaders} from './helpers';
import {dayConfig,daySource,actionFixture,arrangement,completedAction,observation} from './day-three-helpers';
const bootstrapAdmin={id:'admin',username:'admin',name:'管理员',password:'synthetic-admin-password'};
beforeEach(async()=>{await migrateDatabase(pool);await pool.query('TRUNCATE feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, analyses, probe_control, platform_accounts, platform_memberships, platform_spaces, platform_audit, platform_initialization');});
afterAll(()=>pool.end());
test('explicit execution handover preserves historical executors and requires the new owner to accept before delivery',async()=>{
 const app=await createApp({...dayConfig,managedIdentity:true,bootstrapAdmin},daySource);
 try{
  const f=await actionFixture(app);
  const signed=await app.inject({method:'POST',url:'/api/login',headers:writeHeaders,payload:{username:'admin',password:bootstrapAdmin.password}});
  const headers={...writeHeaders,cookie:signed.cookies.map(c=>`${c.name}=${c.value}`).join('; ')};
  const newAccount=await app.inject({method:'POST',url:'/api/admin/accounts',headers,payload:{username:'replacement',name:'接收人',password:'synthetic-replacement-password'}});
  const recipient=newAccount.json().id;
  await app.inject({method:'POST',url:'/api/admin/spaces/default/members',headers,payload:{accountId:recipient,role:'technical'}});
  const transfer={operationId:randomUUID(),kind:'improvement',id:f.item.id,version:2,field:'execution',recipient,reason:'原负责人离岗'};
  expect((await app.inject({method:'POST',url:'/api/admin/transfers',headers,payload:transfer})).statusCode).toBe(200);
  const unchanged=(await app.inject({url:`/api/improvements/${f.item.id}`,headers:f.product})).json();
  expect(unchanged).toMatchObject({status:'执行中',owner:recipient,executionPending:true,priorExecutors:['demo-executor']});
  const signedNew=await app.inject({method:'POST',url:'/api/login',headers:writeHeaders,payload:{username:'replacement',password:'synthetic-replacement-password'}});
  const next={...writeHeaders,cookie:signedNew.cookies.map(c=>`${c.name}=${c.value}`).join('; ')};
  const url=`/api/improvements/${f.item.id}`;
  expect((await app.inject({method:'POST',url:`${url}/verification`,headers:next,payload:arrangement(3)})).statusCode).toBe(409);
  expect((await app.inject({method:'POST',url:`${url}/transition`,headers:next,payload:{operationId:randomUUID(),version:3,action:'confirm-plan',accepted:true}})).statusCode).toBe(200);
  expect((await app.inject({method:'POST',url:`${url}/verification`,headers:next,payload:arrangement(4)})).statusCode).toBe(200);
  await app.inject({method:'POST',url:'/api/admin/spaces/default/members',headers,payload:{accountId:'demo-executor',role:'product'}});
  expect((await app.inject({method:'POST',url:'/api/admin/transfers',headers,payload:{...transfer,operationId:randomUUID(),version:5,field:'verifier',recipient:'demo-executor'}})).statusCode).toBe(409);
  expect((await app.inject({method:'POST',url:'/api/admin/transfers',headers,payload:transfer})).statusCode).toBe(200);
 }finally{await app.close();}
});

test('verifier handover preserves the previous acceptance and requires a new round acceptance',async()=>{
 const app=await createApp({...dayConfig,managedIdentity:true,bootstrapAdmin},daySource);
 try{
  const f=await actionFixture(app);
  const login=await app.inject({method:'POST',url:'/api/login',headers:writeHeaders,payload:{username:'admin',password:bootstrapAdmin.password}});
  const headers={...writeHeaders,cookie:login.cookies.map(c=>`${c.name}=${c.value}`).join('; ')};
  const url=`/api/improvements/${f.item.id}`;
  await app.inject({method:'POST',url:`${url}/verification`,headers:f.executor,payload:arrangement(2)});
  await app.inject({method:'POST',url:`${url}/verification`,headers:f.verifier,payload:{operationId:randomUUID(),version:3,round:1,action:'accept'}});
  const input={operationId:randomUUID(),kind:'improvement',id:f.item.id,version:4,field:'verifier',recipient:'demo-product',reason:'验收责任换岗'};
  const transferred=await app.inject({method:'POST',url:'/api/admin/transfers',headers,payload:input});
  expect(transferred.statusCode).toBe(200);
  const next=(await app.inject({url,headers})).json();
  expect(next).toMatchObject({status:'待验证',review:{round:2,verifier:'demo-product',acceptedBy:null,submittedBy:'demo-executor'},reviews:[{round:1,acceptedBy:'demo-verifier'}]});
  expect((await app.inject({method:'POST',url:`${url}/verification`,headers:f.product,payload:{operationId:randomUUID(),version:5,round:2,action:'decide',pass:true,note:'符合要求',evidence:'合成证据'}})).statusCode).toBe(409);
  expect((await app.inject({method:'POST',url:`${url}/verification`,headers:f.product,payload:{operationId:randomUUID(),version:5,round:2,action:'accept'}})).statusCode).toBe(200);
  expect((await app.inject({method:'POST',url:`${url}/verification`,headers:f.product,payload:{operationId:randomUUID(),version:6,round:2,action:'decide',pass:true,note:'符合要求',evidence:'合成证据'}})).statusCode).toBe(200);
  expect((await app.inject({method:'POST',url:'/api/admin/transfers',headers,payload:{...input,operationId:randomUUID(),version:7,recipient:'demo-verifier'}})).statusCode).toBe(409);
  for(const path of ['/api/feedback',`/api/feedback/${f.feedback.id}/governance`,`/api/feedback/${f.feedback.id}/analysis`,'/api/themes','/api/improvements','/api/admin/audit'])expect((await app.inject({url:path,headers})).statusCode).toBe(200);
  expect((await app.inject({method:'POST',url:`/api/feedback/${f.feedback.id}/analysis`,headers:f.product,payload:{operationId:randomUUID(),revision:1,rerun:false}})).statusCode).toBe(200);
  for(const path of ['/api/themes',`/api/feedback/${f.feedback.id}/analysis`,`/api/improvements/${f.item.id}/verification`,'/api/source/clear'])expect((await app.inject({method:'POST',url:path,headers,payload:{}})).statusCode).toBe(403);
 }finally{await app.close();}
});

test('theme and feedback handovers preserve business state and reject stale concurrent versions',async()=>{
 const app=await createApp({...dayConfig,managedIdentity:true,bootstrapAdmin},daySource);
 try{
  const f=await actionFixture(app);
  const login=await app.inject({method:'POST',url:'/api/login',headers:writeHeaders,payload:{username:'admin',password:bootstrapAdmin.password}});
  const headers={...writeHeaders,cookie:login.cookies.map(c=>`${c.name}=${c.value}`).join('; ')};
  const demandId=randomUUID();
  const saved=await app.inject({method:'POST',url:`/api/feedback/${f.feedback.id}/governance`,headers:f.product,payload:{operationId:randomUUID(),revision:1,version:0,reason:'',demand:{id:demandId,text:'登录失败',evidence:'登录失败',category:'稳定性与可用性',severity:'P2',owner:'demo-product',notes:''}}});
  expect(saved.statusCode).toBe(200);
  const input={operationId:randomUUID(),kind:'feedback',id:f.feedback.id,version:saved.json().version,field:`demand:${demandId}:owner`,recipient:'demo-verifier',reason:'业务责任换岗'};
  expect((await app.inject({method:'POST',url:'/api/admin/transfers',headers,payload:{...input,reason:''}})).statusCode).toBe(400);
  expect((await app.inject({method:'POST',url:'/api/admin/transfers',headers,payload:input})).statusCode).toBe(200);
  const after=(await app.inject({url:`/api/feedback/${f.feedback.id}/governance`,headers})).json();
  expect(after.status).toBe(saved.json().status);expect(after.demands[0].owner).toBe('demo-verifier');
  const theme=(await app.inject({url:`/api/themes/${f.theme.id}`,headers})).json();
  const themeTransfer={operationId:randomUUID(),kind:'theme',id:f.theme.id,version:theme.version,field:'owner',recipient:'demo-verifier',reason:'主题负责人换岗'};
  const stale={...themeTransfer,operationId:randomUUID(),version:theme.version};
  const results=await Promise.all([app.inject({method:'POST',url:'/api/admin/transfers',headers,payload:themeTransfer}),app.inject({method:'POST',url:'/api/admin/transfers',headers,payload:stale})]);
  expect(results.map(r=>r.statusCode).sort()).toEqual([200,409]);
  expect((await app.inject({url:'/api/admin/responsibilities',headers})).json().items.some((r:{id:string})=>r.id===f.feedback.id)).toBe(true);
  expect((await app.inject({method:'POST',url:'/api/admin/transfers',headers:f.product,payload:themeTransfer})).statusCode).toBe(403);
 }finally{await app.close();}
});

test('transferred theme observation requires the recipient to confirm before concluding',async()=>{
 const app=await createApp({...dayConfig,managedIdentity:true,bootstrapAdmin},daySource);
 try{
  const f=await completedAction(app);
  const url=`/api/themes/${f.theme.id}/verification`;
  expect((await app.inject({method:'POST',url,headers:f.product,payload:{...observation(f.item),verifier:'demo-product'}})).statusCode).toBe(200);
  const login=await app.inject({method:'POST',url:'/api/login',headers:writeHeaders,payload:{username:'admin',password:bootstrapAdmin.password}});
  const headers={...writeHeaders,cookie:login.cookies.map(c=>`${c.name}=${c.value}`).join('; ')};
  expect((await app.inject({method:'POST',url:'/api/admin/transfers',headers,payload:{operationId:randomUUID(),kind:'theme',id:f.theme.id,version:3,field:'verifier',recipient:'demo-verifier',reason:'观察责任交接'}})).statusCode).toBe(200);
  const theme=(await app.inject({url:`/api/themes/${f.theme.id}`,headers})).json();
  expect(theme.observation).toMatchObject({round:2,responsibilityPending:true,submission:null});
  const conclude={operationId:randomUUID(),version:4,round:2,action:'conclude',pass:true,note:'核对观察结论',evidence:'合成观察证据'};
  expect((await app.inject({method:'POST',url,headers:f.verifier,payload:conclude})).statusCode).toBe(409);
  expect((await app.inject({method:'POST',url,headers:f.verifier,payload:{operationId:randomUUID(),version:4,round:2,action:'accept-responsibility'}})).statusCode).toBe(200);
  expect((await app.inject({method:'POST',url,headers:f.product,payload:{operationId:randomUUID(),version:5,round:2,action:'conclude',pass:true,note:'原负责人尝试覆盖',evidence:'旧责任人的新证据'}})).statusCode).toBe(403);
  expect((await app.inject({url:`/api/themes/${f.theme.id}`,headers})).json()).toMatchObject({version:5,observation:{submission:null}});
  expect((await app.inject({method:'POST',url,headers:f.verifier,payload:{...conclude,operationId:randomUUID(),version:5}})).json().status).toBe('已解决');
 }finally{await app.close();}
});
