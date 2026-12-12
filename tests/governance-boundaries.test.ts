import { randomUUID } from 'node:crypto';
import { beforeAll, afterAll, expect, test } from 'vitest';
import { createApp } from '../server/app';
import { migrateDatabase } from '../server/database';
import { config, credentials, pool, writeHeaders } from './helpers';
beforeAll(async () => { await migrateDatabase(pool); await pool.query('TRUNCATE feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, analyses, probe_control'); });
afterAll(async () => { await pool.end(); });
const source = { mode: 'synthetic' as const, async *read() { yield { recordId:'boundaries', kind:'complaint', content:'登录失败，退款未到账。', category:'其他', sourceStatus:null, occurredAt:1000, updatedAt:1000 }; } };
async function sign(app:Awaited<ReturnType<typeof createApp>>) { const r=await app.inject({method:'POST',url:'/api/login',headers:writeHeaders,payload:credentials});return {...writeHeaders,cookie:r.cookies.map(c=>`${c.name}=${c.value}`).join('; ')}; }
test('theme and action relationships survive restart, reject foreign objects, and keep repeated transitions idempotent',async()=>{
 let app=await createApp(config,source);const foreign=await createApp({...config,space:'foreign-boundary'},source);const denied=await createApp({...config,governanceEnabled:false},source);
 try {
  let headers=await sign(app);const foreignHeaders=await sign(foreign);const deniedHeaders=await sign(denied);
  await app.inject({method:'POST',url:'/api/sync',headers});const id=(await app.inject({url:'/api/feedback',headers})).json().items[0].id;
  const createTheme={operationId:randomUUID(),feedbackId:id,revision:1,title:'登录可用性',hypothesis:'登录流程存在阻断',owner:'demo-product',confirmed:true};
  expect((await denied.inject({method:'POST',url:'/api/themes',headers:deniedHeaders,payload:createTheme})).statusCode).toBe(403);
  expect((await foreign.inject({method:'POST',url:'/api/themes',headers:foreignHeaders,payload:createTheme})).statusCode).toBe(404);
  const theme=(await app.inject({method:'POST',url:'/api/themes',headers,payload:createTheme})).json();
  expect((await app.inject({method:'POST',url:'/api/themes',headers,payload:createTheme})).json().id).toBe(theme.id);
  const second=(await app.inject({method:'POST',url:'/api/themes',headers,payload:{...createTheme,operationId:randomUUID(),title:'退款到账',hypothesis:'退款状态未更新'}})).json();
  const actionInput={operationId:randomUUID(),themes:[{id:theme.id,version:1},{id:second.id,version:1},{id:theme.id,version:1}],title:'修复反馈提示',description:'核对两类异常提示',owner:'demo-executor',plannedStart:1000,expectedAt:2000,verification:'合成核对'};
  expect((await foreign.inject({method:'POST',url:'/api/improvements',headers:foreignHeaders,payload:actionInput})).statusCode).toBe(404);
  expect((await denied.inject({method:'POST',url:'/api/improvements',headers:deniedHeaders,payload:actionInput})).statusCode).toBe(403);
  const created=await app.inject({method:'POST',url:'/api/improvements',headers,payload:actionInput});expect(created.statusCode).toBe(200);const action=created.json();expect(action.themeIds).toEqual([theme.id,second.id]);
  expect((await app.inject({method:'POST',url:'/api/improvements',headers,payload:actionInput})).json().id).toBe(action.id);
  expect((await app.inject({method:'POST',url:'/api/improvements',headers,payload:{...actionInput,operationId:randomUUID(),title:'补充状态提示'}})).statusCode).toBe(200);
  const start={operationId:randomUUID(),version:1,action:'confirm-plan',accepted:true};
  const technicalLogin=await app.inject({method:'POST',url:'/api/login',headers:writeHeaders,payload:{username:'technical',password:'synthetic-technical-password'}});
  const technical={...writeHeaders,cookie:technicalLogin.cookies.map(c=>`${c.name}=${c.value}`).join('; ')};
  expect((await app.inject({method:'POST',url:`/api/improvements/${action.id}/transition`,headers:technical,payload:{...start,accepted:false}})).statusCode).toBe(400);
  expect((await app.inject({method:'POST',url:`/api/improvements/${action.id}/transition`,headers:technical,payload:start})).json().version).toBe(2);
  expect((await app.inject({method:'POST',url:`/api/improvements/${action.id}/transition`,headers:technical,payload:start})).json().audit).toHaveLength(2);
  expect((await app.inject({method:'POST',url:`/api/improvements/${action.id}/transition`,headers:technical,payload:{operationId:randomUUID(),version:1,action:'edit-plan',plannedStart:2000,expectedAt:3000,reason:'调整计划'}})).statusCode).toBe(409);
  expect((await app.inject({url:`/api/themes/${theme.id}`,headers})).json().status).toBe('处理中');
  for(const url of [`/api/themes/${theme.id}`,`/api/improvements/${action.id}`])expect((await foreign.inject({url,headers:foreignHeaders})).statusCode).toBe(404);
  await app.close();app=await createApp(config,source);headers=await sign(app);
  expect((await app.inject({url:'/api/themes',headers})).json()).toHaveLength(2);
  expect((await app.inject({url:'/api/improvements',headers})).json()).toHaveLength(2);
  expect((await app.inject({url:`/api/improvements/${action.id}`,headers})).json()).toMatchObject({status:'执行中',version:2,themeIds:[theme.id,second.id]});
  expect((await app.inject({url:`/api/themes/${theme.id}`,headers})).json().status).toBe('处理中');
  expect((await app.inject({url:`/api/themes/${second.id}`,headers})).json().status).toBe('处理中');
 } finally {await app.close();await foreign.close();await denied.close();}
});
