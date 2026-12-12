import { afterAll, beforeEach, expect, test } from 'vitest';
import { createApp } from '../server/app';
import { migrateDatabase } from '../server/database';
import { config, pool, writeHeaders } from './helpers';
const bootstrapAdmin = {id:'platform-admin',username:'administrator',password:'synthetic-admin-password',name:'平台管理员'};
const managed = {...config, managedIdentity:true, bootstrapAdmin};
beforeEach(async()=>{await migrateDatabase(pool);await pool.query('TRUNCATE feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, analyses, probe_control, platform_audit, platform_memberships, platform_accounts, platform_spaces, platform_initialization');});
afterAll(()=>pool.end());
test('deployment bootstrap creates a persistent administrator without business write permissions',async()=>{
 let app=await createApp(managed);
 try {
  const login=await app.inject({method:'POST',url:'/api/login',headers:writeHeaders,payload:{username:bootstrapAdmin.username,password:bootstrapAdmin.password}});
  expect(login.statusCode).toBe(200);
  expect(login.json().actor).toMatchObject({id:'platform-admin',role:'super_admin',capabilities:['admin']});
  const headers={...writeHeaders,cookie:login.cookies.map(c=>`${c.name}=${c.value}`).join('; ')};
  expect((await app.inject({url:'/api/admin/accounts',headers})).statusCode).toBe(200);
  expect((await app.inject({method:'POST',url:'/api/sync',headers})).statusCode).toBe(403);
 }finally{await app.close();}
 app=await createApp({...managed,bootstrapAdmin:undefined});
 try{
  const login=await app.inject({method:'POST',url:'/api/login',headers:writeHeaders,payload:{username:bootstrapAdmin.username,password:bootstrapAdmin.password}});
  expect(login.statusCode).toBe(200);
 }finally{await app.close();}
});

test('administrator manages accounts, revokes sessions and cannot concurrently remove every administrator',async()=>{
 const app=await createApp(managed);
 const login=async(username:string,password:string)=>{const r=await app.inject({method:'POST',url:'/api/login',headers:writeHeaders,payload:{username,password}});return {...writeHeaders,cookie:r.cookies.map(c=>`${c.name}=${c.value}`).join('; ')};};
 try{
  const headers=await login(bootstrapAdmin.username,bootstrapAdmin.password);
  const created=await app.inject({method:'POST',url:'/api/admin/accounts',headers,payload:{username:'new-admin',name:'新管理员',password:'synthetic-new-password'}});
  expect(created.statusCode).toBe(200);
  expect(Object.keys(created.json()).sort()).toEqual(['administrator','enabled','id','name','username','version']);
  const id=created.json().id;
  expect(JSON.stringify(created.json())).not.toContain('password');
  expect((await app.inject({method:'POST',url:`/api/admin/accounts/${id}`,headers,payload:{action:'grant-admin'}})).statusCode).toBe(200);
  const second=await login('new-admin','synthetic-new-password');
  expect((await app.inject({method:'POST',url:`/api/admin/accounts/${id}`,headers,payload:{action:'reset-password',password:'synthetic-reset-password'}})).statusCode).toBe(200);
  expect((await app.inject({url:'/api/session',headers:second})).statusCode).toBe(401);
  const fresh=await login('new-admin','synthetic-reset-password');
  const results=await Promise.all([
   app.inject({method:'POST',url:'/api/admin/accounts/platform-admin',headers,payload:{action:'disable'}}),
   app.inject({method:'POST',url:`/api/admin/accounts/${id}`,headers:fresh,payload:{action:'disable'}}),
  ]);
  expect(results.map(r=>r.statusCode).sort()).toEqual([200,409]);
  const survivor=results[0].statusCode===200?fresh:headers;
  const accounts=(await app.inject({url:'/api/admin/accounts',headers:survivor})).json().accounts;
  expect(accounts.filter((a:{enabled:boolean;administrator:boolean})=>a.enabled&&a.administrator)).toHaveLength(1);
 }finally{await app.close();}
});

test('audit responses expose only the public contract even when storage gains a private column',async()=>{
 const app=await createApp(managed);
 try{
  const signed=await app.inject({method:'POST',url:'/api/login',headers:writeHeaders,payload:{username:bootstrapAdmin.username,password:bootstrapAdmin.password}});
  const headers={...writeHeaders,cookie:signed.cookies.map(c=>`${c.name}=${c.value}`).join('; ')};
  await pool.query("ALTER TABLE platform_audit ADD COLUMN internal_note text DEFAULT 'private-storage-marker'");
  expect((await app.inject({method:'POST',url:'/api/admin/accounts',headers,payload:{username:'audit-contract',name:'契约测试',password:'synthetic-audit-password'}})).statusCode).toBe(200);
  const result=await app.inject({url:'/api/admin/audit',headers});
  expect(result.statusCode).toBe(200);
  expect(Object.keys(result.json().items[0]).sort()).toEqual(['action','actor','detail','id','occurredAt','reason','space','target']);
  expect(result.json().items[0].occurredAt).toEqual(expect.any(Number));
  expect(result.body).not.toContain('private-storage-marker');
 }finally{await pool.query('ALTER TABLE platform_audit DROP COLUMN IF EXISTS internal_note');await app.close();}
});

test('spaces restrict business sessions while administrators read globally and disabled spaces reject new writes',async()=>{
 const app=await createApp(managed);
 const login=async(username:string,password:string)=>{const r=await app.inject({method:'POST',url:'/api/login',headers:writeHeaders,payload:{username,password}});return {...writeHeaders,cookie:r.cookies.map(c=>`${c.name}=${c.value}`).join('; ')};};
 try{
  const headers=await login(bootstrapAdmin.username,bootstrapAdmin.password);
  expect((await app.inject({method:'POST',url:'/api/admin/spaces',headers,payload:{id:'second',name:'第二产品'}})).statusCode).toBe(200);
  const product=await login(config.username,config.password);
  const scoped={...product,'x-tingjian-space':'second'};
  expect((await app.inject({url:'/api/feedback',headers:scoped})).statusCode).toBe(403);
  expect((await app.inject({method:'POST',url:'/api/admin/spaces/second/members',headers,payload:{accountId:'demo-triage',role:'product'}})).statusCode).toBe(200);
  const current={...await login(config.username,config.password),'x-tingjian-space':'second'};
  expect((await app.inject({url:'/api/feedback',headers:current})).statusCode).toBe(200);
  expect((await app.inject({method:'POST',url:'/api/sync',headers:current})).statusCode).toBe(200);
  const list=(await app.inject({url:'/api/feedback',headers:current})).json();
  expect(list.items.length).toBeGreaterThan(0);
  const global={...headers,'x-tingjian-space':'second'};
  expect((await app.inject({url:`/api/feedback/${list.items[0].id}`,headers:global})).statusCode).toBe(200);
  expect((await app.inject({url:`/api/feedback/${list.items[0].id}`,headers:{...headers,'x-tingjian-space':'default'}})).statusCode).toBe(404);
  expect((await app.inject({method:'POST',url:'/api/admin/spaces/second/disable',headers})).statusCode).toBe(200);
  expect((await app.inject({url:'/api/feedback',headers:global})).statusCode).toBe(200);
  expect((await app.inject({method:'POST',url:'/api/sync',headers:current})).statusCode).toBe(403);
  expect((await app.inject({method:'POST',url:'/api/admin/spaces/second/members',headers,payload:{accountId:'demo-triage',role:null}})).statusCode).toBe(200);
  expect((await app.inject({url:'/api/feedback',headers:current})).statusCode).toBe(401);
 }finally{await app.close();}
});

test('disabled spaces reconcile existing source corrections and deletions without importing new records',async()=>{
 let revision=1000;
 const source={mode:'synthetic' as const,revisionOrder:'monotonic-time' as const,async *read(){
  if(revision===3000){yield {recordId:'existing',kind:'complaint',operation:'delete',updatedAt:3000};return;}
  yield {recordId:'existing',kind:'complaint',content:revision===1000?'原始合成反馈':'更正合成反馈',category:'其他',sourceStatus:null,occurredAt:1000,updatedAt:revision};
  if(revision>1000)yield {recordId:'new',kind:'complaint',content:'不得新增',category:'其他',sourceStatus:null,occurredAt:1000,updatedAt:revision};
 }};
 const app=await createApp(managed,source);
 try{
  const login=async(username:string,password:string)=>{const r=await app.inject({method:'POST',url:'/api/login',headers:writeHeaders,payload:{username,password}});return {...writeHeaders,cookie:r.cookies.map(c=>`${c.name}=${c.value}`).join('; ')};};
  const product=await login(config.username,config.password),admin=await login(bootstrapAdmin.username,bootstrapAdmin.password);
  await app.inject({method:'POST',url:'/api/sync',headers:product});
  await app.inject({method:'POST',url:'/api/admin/spaces/default/disable',headers:admin});revision=2000;
  expect((await app.inject({method:'POST',url:'/api/source/reconcile',headers:product})).statusCode).toBe(200);
  const list=(await app.inject({url:'/api/feedback',headers:product})).json();
  expect(list.items).toHaveLength(1);expect(list.items[0].content).toBe('更正合成反馈');
  revision=3000;expect((await app.inject({method:'POST',url:'/api/source/reconcile',headers:product})).statusCode).toBe(200);
  expect((await app.inject({url:'/api/feedback',headers:product})).json().items).toHaveLength(0);
 }finally{await app.close();}
});

test('concurrent management writes and business reads do not exhaust the authorization and business pools',async()=>{
 const app=await createApp(managed);
 try{
  const login=async(username:string,password:string)=>{const r=await app.inject({method:'POST',url:'/api/login',headers:writeHeaders,payload:{username,password}});return {...writeHeaders,cookie:r.cookies.map(c=>`${c.name}=${c.value}`).join('; ')};};
  const admin=await login(bootstrapAdmin.username,bootstrapAdmin.password),product=await login(config.username,config.password);
  const operations=Array.from({length:8},(_,i)=>[
   app.inject({url:'/api/feedback',headers:product}),
   app.inject({method:'POST',url:'/api/admin/accounts',headers:admin,payload:{username:`concurrent-${i}`,name:`并发账号 ${i}`,password:'synthetic-concurrent-password'}}),
  ]).flat();
  expect((await Promise.all(operations)).map(r=>r.statusCode)).toEqual(Array(16).fill(200));
 }finally{await app.close();}
});

test('an account belonging only to another space logs in with that space and its actual business role',async()=>{
 const app=await createApp(managed);
 try{
  const login=await app.inject({method:'POST',url:'/api/login',headers:writeHeaders,payload:{username:bootstrapAdmin.username,password:bootstrapAdmin.password}});
  const headers={...writeHeaders,cookie:login.cookies.map(c=>`${c.name}=${c.value}`).join('; ')};
  await app.inject({method:'POST',url:'/api/admin/spaces',headers,payload:{id:'other',name:'另一产品'}});
  const created=(await app.inject({method:'POST',url:'/api/admin/accounts',headers,payload:{username:'other-only',name:'其他空间技术负责人',password:'synthetic-other-space-password'}})).json();
  await app.inject({method:'POST',url:'/api/admin/spaces/other/members',headers,payload:{accountId:created.id,role:'technical'}});
  const result=await app.inject({method:'POST',url:'/api/login',headers:writeHeaders,payload:{username:'other-only',password:'synthetic-other-space-password'}});
  expect(result.json()).toMatchObject({space:'other',actor:{role:'technical',capabilities:['execute']}});
 }finally{await app.close();}
});

test('a cancelled business request releases authorization after its work finishes so administration can continue',async()=>{
 let entered!:()=>void;const started=new Promise<void>(resolve=>{entered=resolve;});
 let resume!:()=>void;const released=new Promise<void>(resolve=>{resume=resolve;});
 const source={mode:'synthetic' as const,async *read(){entered();await released;yield {recordId:'cancelled',kind:'complaint',content:'合成取消请求',category:'其他',sourceStatus:null,occurredAt:1000,updatedAt:1000};}};
 const app=await createApp(managed,source);
 try{
  const login=async(username:string,password:string)=>{const r=await app.inject({method:'POST',url:'/api/login',headers:writeHeaders,payload:{username,password}});return {...writeHeaders,cookie:r.cookies.map(c=>`${c.name}=${c.value}`).join('; ')};};
  const admin=await login(bootstrapAdmin.username,bootstrapAdmin.password),product=await login(config.username,config.password);
  const address=await app.listen({port:0,host:'127.0.0.1'});const controller=new AbortController();
  const request=fetch(`${address}/api/sync`,{method:'POST',headers:product,signal:controller.signal}).catch(()=>undefined);
  await started;controller.abort();await request;resume();
  const result=await app.inject({method:'POST',url:'/api/admin/accounts',headers:admin,payload:{username:'after-cancel',name:'取消后创建',password:'synthetic-after-cancel-password'}});
  expect(result.statusCode).toBe(200);
 }finally{resume();await app.close();}
});
