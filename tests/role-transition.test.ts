import {randomUUID} from 'node:crypto';
import {beforeEach,afterAll,expect,test} from 'vitest';
import {createApp} from '../server/app';
import {migrateDatabase} from '../server/database';
import {pool} from './helpers';
import {dayConfig,daySource,actionFixture,arrangement,observation,sign} from './day-three-helpers';
beforeEach(async()=>{await migrateDatabase(pool);await pool.query('TRUNCATE feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, analyses, probe_control');});
afterAll(()=>pool.end());
test('transition check reports incompatible active ownership without rewriting history',async()=>{
 const cfg={...dayConfig,accounts:dayConfig.accounts.map(a=>({...a}))};
 const app=await createApp(cfg,daySource);
 try{
  const f=await actionFixture(app);
  const prior=(await app.inject({url:`/api/improvements/${f.item.id}`,headers:f.product})).json();
  cfg.accounts[1].role='product';
  const check=await app.inject({url:'/api/role-transition',headers:f.product});
  expect(check.statusCode).toBe(200);
  expect(check.json().issues).toContainEqual({kind:'improvement',id:f.item.id,field:'owner',accountId:'demo-executor',expectedRole:'technical'});
  const promoted=await sign(app,1);
  expect((await app.inject({method:'POST',url:`/api/improvements/${f.item.id}/verification`,headers:promoted,payload:arrangement()})).statusCode).toBe(403);
  expect((await app.inject({url:`/api/improvements/${f.item.id}`,headers:f.product})).json()).toEqual(prior);
 }finally{await app.close();}
});
test('an incompatible theme owner blocks workflow advancement while history stays readable',async()=>{
 const cfg={...dayConfig,accounts:dayConfig.accounts.map(a=>({...a}))};
 const app=await createApp(cfg,daySource);
 try{
  const f=await actionFixture(app);
  const completed=await app.inject({method:'POST',url:`/api/improvements/${f.item.id}/verification`,headers:f.executor,payload:arrangement()});
  expect(completed.statusCode).toBe(200);
  await app.inject({method:'POST',url:`/api/improvements/${f.item.id}/verification`,headers:f.verifier,payload:{operationId:randomUUID(),version:3,round:1,action:'accept'}});
  const done=await app.inject({method:'POST',url:`/api/improvements/${f.item.id}/verification`,headers:f.verifier,payload:{operationId:randomUUID(),version:4,round:1,action:'decide',pass:true,note:'合成提示符合预期',evidence:'独立合成核对'}});
  expect(done.statusCode).toBe(200);
  cfg.accounts[0].role='technical';
  const product=await sign(app,2);
  const prior=(await app.inject({url:`/api/themes/${f.theme.id}`,headers:product})).json();
  expect((await app.inject({method:'POST',url:`/api/themes/${f.theme.id}/verification`,headers:product,payload:observation(done.json(),prior.version)})).statusCode).toBe(409);
  expect((await app.inject({url:`/api/themes/${f.theme.id}`,headers:product})).json()).toEqual(prior);
 }finally{await app.close();}
});
test('incompatible business ownership cannot advance attribution or create a follow-up improvement',async()=>{
 const cfg={...dayConfig,accounts:dayConfig.accounts.map(a=>({...a}))};
 const app=await createApp(cfg,daySource);
 try{
  const f=await actionFixture(app),demandId=randomUUID();
  const saved=await app.inject({method:'POST',url:`/api/feedback/${f.feedback.id}/governance`,headers:f.product,payload:{operationId:randomUUID(),revision:1,version:0,reason:'',demand:{id:demandId,text:'登录失败',evidence:'登录失败',category:'账号与隐私',severity:'P2',owner:'demo-product',notes:''}}});
  expect(saved.statusCode).toBe(200);
  cfg.accounts[0].role='technical';
  const product=await sign(app,2);
  const attribution=await app.inject({method:'POST',url:`/api/feedback/${f.feedback.id}/attribution`,headers:product,payload:{operationId:randomUUID(),revision:1,version:1,demandId,themeId:f.theme.id,themeVersion:1,reason:''}});
  expect(attribution.statusCode).toBe(409);
  expect((await app.inject({url:`/api/feedback/${f.feedback.id}/governance`,headers:product})).json()).toEqual(saved.json());
  const create=await app.inject({method:'POST',url:'/api/improvements',headers:product,payload:{operationId:randomUUID(),themes:[{id:f.theme.id,version:1}],title:'不能推进的改进',description:'合成描述',owner:'demo-executor',plannedStart:1000,expectedAt:2000,verification:'合成核对'}});
  expect(create.statusCode).toBe(409);
  expect((await app.inject({url:'/api/improvements',headers:product})).json()).toHaveLength(1);
  expect((await app.inject({url:'/api/role-transition',headers:product})).json().issues.some((i:{kind:string;accountId:string})=>i.kind==='feedback'&&i.accountId==='demo-product')).toBe(true);
 }finally{await app.close();}
});
