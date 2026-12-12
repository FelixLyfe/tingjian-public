import {randomUUID} from 'node:crypto';
import {beforeEach,afterAll,expect,test} from 'vitest';
import {createApp} from '../server/app';
import {migrateDatabase} from '../server/database';
import {pool} from './helpers';
import {dayConfig,daySource,actionFixture,arrangement} from './day-three-helpers';
beforeEach(async()=>{await migrateDatabase(pool);await pool.query('TRUNCATE feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, analyses, probe_control');});
afterAll(()=>pool.end());
test('only assigned technical owner edits delivery plan and product accepts the delivery',async()=>{
 const app=await createApp(dayConfig,daySource);
 try{
  const f=await actionFixture(app),url=`/api/improvements/${f.item.id}`;
  const input={operationId:randomUUID(),version:2,action:'edit-plan',plannedStart:1000,expectedAt:3000,reason:'调整实施时间'};
  expect((await app.inject({method:'POST',url:`${url}/transition`,headers:f.product,payload:input})).statusCode).toBe(403);
  expect((await app.inject({method:'POST',url:`${url}/transition`,headers:f.executor,payload:input})).statusCode).toBe(200);
  expect((await app.inject({method:'POST',url:`${url}/verification`,headers:f.executor,payload:{...arrangement(3),verifier:'demo-product'}})).statusCode).toBe(200);
  expect((await app.inject({method:'POST',url:`${url}/verification`,headers:f.executor,payload:{operationId:randomUUID(),version:4,round:1,action:'accept'}})).statusCode).toBe(403);
  expect((await app.inject({method:'POST',url:`${url}/verification`,headers:f.product,payload:{operationId:randomUUID(),version:4,round:1,action:'accept'}})).statusCode).toBe(200);
  const result=await app.inject({method:'POST',url:`${url}/verification`,headers:f.product,payload:{operationId:randomUUID(),version:5,round:1,action:'decide',pass:true,note:'符合交付标准',evidence:'合成测试证据'}});
  expect(result.json()).toMatchObject({status:'已完成'});
  expect((await app.inject({url:`/api/themes/${f.theme.id}`,headers:f.product})).json().status).toBe('处理中');
 }finally{await app.close();}
});
