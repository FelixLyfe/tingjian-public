import { randomUUID } from 'node:crypto';
import { beforeAll,afterAll,expect,test } from 'vitest';
import { createApp } from '../server/app';
import { migrateDatabase } from '../server/database';
import { pool } from './helpers';
import { dayConfig,daySource,actionFixture,arrangement,sign } from './day-three-helpers';
beforeAll(async()=>{await migrateDatabase(pool);await pool.query('TRUNCATE feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, analyses, probe_control');});
afterAll(async()=>{await pool.end();});
test('trusted executors submit a verification arrangement and only the designated independent account accepts it across restart',async()=>{
 let app=await createApp(dayConfig,daySource);
 try{
  const {executor,verifier,item}=await actionFixture(app);const input=arrangement();
  expect((await app.inject({method:'POST',url:`/api/improvements/${item.id}/verification`,headers:executor,payload:{...input,verifier:'demo-executor'}})).statusCode).toBe(400);
  const submitted=await app.inject({method:'POST',url:`/api/improvements/${item.id}/verification`,headers:executor,payload:input});expect(submitted.statusCode).toBe(200);expect(submitted.json()).toMatchObject({status:'待验证',executorId:'demo-executor',review:{round:1,submittedBy:'demo-executor',verifier:'demo-verifier',acceptedAt:null}});
  const accept={operationId:randomUUID(),version:3,action:'accept',round:1};
  expect((await app.inject({method:'POST',url:`/api/improvements/${item.id}/verification`,headers:{...executor,'x-role':'admin'},payload:accept})).statusCode).toBe(403);
  expect((await app.inject({method:'POST',url:`/api/improvements/${item.id}/verification`,headers:verifier,payload:accept})).json()).toMatchObject({version:4,review:{acceptedBy:'demo-verifier',acceptedAt:expect.any(Number)}});
  expect((await app.inject({method:'POST',url:`/api/improvements/${item.id}/verification`,headers:verifier,payload:accept})).json().version).toBe(4);
  await app.close();app=await createApp(dayConfig,daySource);const headers=await sign(app,2);
  expect((await app.inject({url:`/api/improvements/${item.id}`,headers})).json()).toMatchObject({version:4,review:{acceptedBy:'demo-verifier'}});
 }finally{await app.close();}
});
