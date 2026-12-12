import { randomUUID } from 'node:crypto';
import { beforeAll,afterAll,expect,test } from 'vitest';
import { createApp } from '../server/app';
import { migrateDatabase } from '../server/database';
import { pool,writeHeaders } from './helpers';
import { dayConfig,daySource,sign } from './day-three-helpers';
beforeAll(async()=>{await migrateDatabase(pool);await pool.query('TRUNCATE feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, analyses, probe_control');});
afterAll(()=>pool.end());
test('product governs feedback and only product members can own business conclusions',async()=>{
 const app=await createApp(dayConfig,daySource);
 try {
  const product=await sign(app,0),technical=await sign(app,1);
  await app.inject({method:'POST',url:'/api/sync',headers:product});
  const f=(await app.inject({url:'/api/feedback',headers:technical})).json().items[0];
  const settings=(await app.inject({url:'/api/governance/config',headers:product})).json();
  expect(settings.members.map((m:{id:string})=>m.id)).toEqual(['demo-product','demo-verifier']);
  const input={operationId:randomUUID(),feedbackId:f.id,revision:1,title:'登录问题',hypothesis:'登录受阻',owner:'demo-executor',confirmed:true};
  expect((await app.inject({method:'POST',url:'/api/themes',headers:product,payload:input})).statusCode).toBe(400);
  expect((await app.inject({method:'POST',url:'/api/themes',headers:technical,payload:{...input,owner:'demo-product'}})).statusCode).toBe(403);
  expect((await app.inject({method:'POST',url:'/api/themes',headers:product,payload:{...input,owner:'demo-product'}})).statusCode).toBe(200);
  expect((await app.inject({url:'/api/themes',headers:technical})).json()).toHaveLength(1);
 }finally{await app.close();}
});
test('technical can sync without obtaining source deletion or governance authority',async()=>{
 const app=await createApp(dayConfig,daySource);
 try {
  const product=await sign(app,0),technical=await sign(app,1);
  for(const url of ['/api/sync','/api/sync?audit=1'])expect((await app.inject({method:'POST',url,headers:technical})).statusCode).toBe(200);
  expect((await app.inject({url:'/api/source',headers:technical})).statusCode).toBe(200);
  expect((await app.inject({method:'POST',url:'/api/source/stop',headers:technical})).statusCode).toBe(403);
  expect((await app.inject({method:'POST',url:'/api/source/clear',headers:technical,payload:{confirmation:'清除已读反馈'}})).statusCode).toBe(403);
  expect((await app.inject({method:'POST',url:'/api/source/stop',headers:product})).statusCode).toBe(200);
 }finally{await app.close();}
});
