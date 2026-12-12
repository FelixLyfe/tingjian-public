import { randomUUID } from 'node:crypto';
import { beforeAll,afterAll,expect,test } from 'vitest';
import { createApp } from '../server/app';
import { migrateDatabase } from '../server/database';
import { pool } from './helpers';
import { dayConfig,daySource,completedAction,observation } from './day-three-helpers';
beforeAll(async()=>{await migrateDatabase(pool);await pool.query('TRUNCATE feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, analyses, probe_control');});
afterAll(async()=>{await pool.end();});
test('a theme needs an explicit observed solution and product outcome confirmation; failure does not undo completed actions',async()=>{
 const app=await createApp(dayConfig,daySource);try{
 const {product,verifier,theme,item}=await completedAction(app);const url=`/api/themes/${theme.id}/verification`;const input={...observation(item),verifier:'demo-product'};
 const started=await app.inject({method:'POST',url,headers:product,payload:input});expect(started.statusCode).toBe(200);expect(started.json()).toMatchObject({status:'待验证',observation:{round:1,result:null}});
 const conclude={operationId:randomUUID(),version:3,round:1,action:'conclude',pass:false,note:'仍有一个合成场景失败',evidence:'合成观察记录'};
 expect((await app.inject({method:'POST',url,headers:verifier,payload:conclude})).statusCode).toBe(403);
 expect((await app.inject({url:`/api/themes/${theme.id}`,headers:product})).json()).toEqual(started.json());
 const failed=await app.inject({method:'POST',url,headers:product,payload:{...conclude,operationId:randomUUID()}});expect(failed.json()).toMatchObject({status:'处理中',version:4});
 expect((await app.inject({url:`/api/improvements/${item.id}`,headers:product})).json().status).toBe('已完成');
 await app.inject({method:'POST',url,headers:product,payload:{...observation(item,4),verifier:'demo-product'}});
 const result=await app.inject({method:'POST',url,headers:product,payload:{operationId:randomUUID(),version:5,round:2,action:'conclude',pass:true,note:'全部合成观察场景符合标准',evidence:'新一轮合成观察'}});expect(result.json()).toMatchObject({status:'已解决',version:6,observation:{round:2,result:{pass:true,actor:'demo-product'},submission:{note:'全部合成观察场景符合标准',evidence:'新一轮合成观察'}}});
 expect(result.json().audit.at(-1).action).toContain('登记主题验证结论');
 }finally{await app.close();}
});

test('merged observation confirmation rejects open windows and non-verifiers; pass resolves and fail returns to processing',async()=>{
 const expanded={...dayConfig,accounts:[...dayConfig.accounts,{id:'another-product',name:'另一个产品',username:'other-product',password:'synthetic-another-password',role:'product' as const}]};
 const app=await createApp(expanded,daySource);try{
 const f=await completedAction(app);const url=`/api/themes/${f.theme.id}/verification`;
 expect((await app.inject({method:'POST',url,headers:f.product,payload:{...observation(f.item),windowStart:Date.now()-1000,windowEnd:Date.now()+100000}})).statusCode).toBe(200);
 expect((await app.inject({method:'POST',url,headers:f.verifier,payload:{operationId:randomUUID(),version:3,round:1,action:'conclude',pass:true,note:'窗口未结束',evidence:'合成依据'}})).statusCode).toBe(409);
 const other=await app.inject({method:'POST',url:'/api/login',headers:{'x-tingjian-request':'1'},payload:{username:'other-product',password:'synthetic-another-password'}});
 const otherHeaders={'x-tingjian-request':'1',cookie:other.cookies.map(c=>`${c.name}=${c.value}`).join('; ')};
 expect((await app.inject({method:'POST',url,headers:otherHeaders,payload:{operationId:randomUUID(),version:3,round:1,action:'conclude',pass:true,note:'非验证人',evidence:'合成依据'}})).statusCode).toBe(403);
 const sibling=await app.inject({method:'POST',url:'/api/themes',headers:f.product,payload:{operationId:randomUUID(),feedbackId:f.feedback.id,revision:1,title:'登录可用性复核',hypothesis:'登录流程仍有阻断',owner:'demo-product',confirmed:true}});
 expect(sibling.statusCode).toBe(200);
 const action=await app.inject({method:'POST',url:'/api/improvements',headers:f.product,payload:{operationId:randomUUID(),themes:[{id:sibling.json().id,version:1}],title:'补充登录提示复核',description:'核对登录失败提示',owner:'demo-executor',plannedStart:1000,expectedAt:2000,verification:'检查合成登录场景'}});
 expect(action.statusCode).toBe(200);
 await app.inject({method:'POST',url:`/api/improvements/${action.json().id}/transition`,headers:f.executor,payload:{operationId:randomUUID(),version:1,action:'confirm-plan',accepted:true}});
 const vUrl=`/api/improvements/${action.json().id}/verification`;
 await app.inject({method:'POST',url:vUrl,headers:f.executor,payload:{operationId:randomUUID(),version:2,action:'submit',releaseVersion:'synthetic-v1',releasedAt:2000,evidence:'合成执行记录',verification:'核对提示',verifier:'demo-verifier',windowStart:2000,windowEnd:Date.now()+60000}});
 await app.inject({method:'POST',url:vUrl,headers:f.verifier,payload:{operationId:randomUUID(),version:3,round:1,action:'accept'}});
 const done=await app.inject({method:'POST',url:vUrl,headers:f.verifier,payload:{operationId:randomUUID(),version:4,round:1,action:'decide',pass:true,note:'合成提示符合预期',evidence:'独立合成核对'}});
 expect(done.statusCode).toBe(200);
 const sUrl=`/api/themes/${sibling.json().id}/verification`;
 expect((await app.inject({method:'POST',url:sUrl,headers:f.product,payload:observation(done.json())})).statusCode).toBe(200);
 const failed=await app.inject({method:'POST',url:sUrl,headers:f.verifier,payload:{operationId:randomUUID(),version:3,round:1,action:'conclude',pass:false,note:'未达标准',evidence:'合成依据'}});
 expect(failed.json()).toMatchObject({status:'处理中',observation:{submission:{note:'未达标准'},result:{pass:false}}});
 await app.inject({method:'POST',url:sUrl,headers:f.product,payload:observation(done.json(),4)});
 const passed=await app.inject({method:'POST',url:sUrl,headers:f.verifier,payload:{operationId:randomUUID(),version:5,round:2,action:'conclude',pass:true,note:'符合标准',evidence:'合成依据'}});
 expect(passed.json()).toMatchObject({status:'已解决',observation:{result:{pass:true},submission:{evidence:'合成依据'}}});
 }finally{await app.close();}
});
