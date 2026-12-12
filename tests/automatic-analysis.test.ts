import { randomUUID } from 'node:crypto';
import { createServer, type ServerResponse } from 'node:http';
import { afterAll, beforeEach, expect, test } from 'vitest';
import { createApp } from '../server/app';
import { migrateDatabase } from '../server/database';
import { config, credentials, pool, writeHeaders } from './helpers';

beforeEach(async()=>{await migrateDatabase(pool);await pool.query('TRUNCATE feedback,source_state,deleted_feedback,feedback_governance,themes,improvements,analyses,probe_control,platform_accounts,platform_memberships,platform_spaces,platform_audit,platform_initialization');});
afterAll(()=>pool.end());
const admin={id:'auto-admin',username:'auto-admin',name:'管理员',password:'synthetic-admin-password'};
function complete(res:ServerResponse, content='登录失败') {
  res.setHeader('Content-Type','text/event-stream');
  res.end('data: '+JSON.stringify({model:'synthetic-model',choices:[{index:0,delta:{content:JSON.stringify({summary:content,demands:[{text:content,category:null,evidence:content}],overflow:false})},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n');
}
async function fixture(handler:(response:ServerResponse,call:number)=>void,managed=false){
  let calls=0,updatedAt=1000,content='登录失败';
  const provider=createServer(async(req,res)=>{for await(const _ of req){}handler(res,++calls);});
  await new Promise<void>((resolve,reject)=>{provider.once('error',reject);provider.listen(0,'127.0.0.1',resolve);});
  const address=provider.address();if(!address||typeof address==='string')throw Error('Missing address');
  const app=await createApp({...config,managedIdentity:managed,bootstrapAdmin:managed?admin:undefined,modelSettings:{DATABASE_URL:config.databaseUrl!,MODEL_BASE_URL:`http://127.0.0.1:${address.port}/api/v1`,MODEL_API_KEY:'synthetic-key',MODEL_ID:'synthetic-model',MODEL_TERMS_CONFIRMED:'true',MODEL_BILLING_MODE:'provider_quota',MODEL_TIMEOUT_SECONDS:10}},
    {mode:'synthetic',revisionOrder:'monotonic-time',async *read(){for(const recordId of ['a','b'])yield{recordId,kind:'complaint',content,category:'其他',sourceStatus:null,occurredAt:1000,updatedAt};}});
  async function sign(account=credentials){const r=await app.inject({method:'POST',url:'/api/login',headers:writeHeaders,payload:{username:account.username,password:account.password}});expect(r.statusCode).toBe(200);return {...writeHeaders,cookie:r.cookies.map(c=>`${c.name}=${c.value}`).join('; ')};}
  const headers=await sign();await app.inject({method:'POST',url:'/api/sync',headers});
  const items=(await app.inject({url:'/api/feedback',headers})).json().items;
  return {app,headers,items,sign,calls:()=>calls,
    start:(id=items[0].id,extra={})=>app.inject({method:'POST',url:`/api/feedback/${id}/analysis/start`,headers,payload:{operationId:randomUUID(),revision:1,automatic:true,...extra}}),
    read:async(id=items[0].id)=>(await app.inject({url:`/api/feedback/${id}/analysis`,headers})).json(),
    correct:async()=>{updatedAt=2000;content='退款未到账';return app.inject({method:'POST',url:'/api/sync',headers});},
    close:async()=>{await app.close();provider.closeAllConnections();await new Promise<void>(resolve=>provider.close(()=>resolve()));},
  };
}

test('background acceptance survives the request, deduplicates tabs, waits without queuing and continues beyond ten calls',async()=>{
  const responses:ServerResponse[]=[];const f=await fixture(res=>responses.push(res));
  try{
    await pool.query("INSERT INTO probe_control(space,calls) VALUES('default',12) ON CONFLICT(space) DO UPDATE SET calls=12");
    const first=await f.start();expect(first.statusCode).toBe(202);expect(first.json()).toMatchObject({status:'running',calls:13,maxCalls:null});
    await expect.poll(f.calls).toBe(1);
    expect((await f.start()).json().id).toBe(first.json().id);
    expect((await f.start(f.items[1].id)).json()).toMatchObject({status:'idle',spaceBusy:true});
    complete(responses[0]);await expect.poll(async()=>(await f.read()).status).toBe('valid');
    expect(f.calls()).toBe(1); // Viewing another record does not create a server queue.
    expect((await f.start()).json().status).toBe('valid');expect(f.calls()).toBe(1);
    expect((await f.start(f.items[1].id)).statusCode).toBe(202);await expect.poll(f.calls).toBe(2);complete(responses[1]);
    await expect.poll(async()=>(await f.read(f.items[1].id)).status).toBe('valid');
    expect((await f.app.inject({url:`/api/feedback/${f.items[0].id}/governance`,headers:f.headers})).json()).toMatchObject({version:0,demands:[]});
  }finally{await f.close();}
});

test('concurrent managed starts share one job without exhausting permission-check connections',async()=>{
  let response:ServerResponse|undefined;const f=await fixture(res=>{response=res;},true);
  try{
    const starts=await Promise.all(Array.from({length:5},()=>f.start()));
    expect(starts.map(r=>r.statusCode)).toEqual([202,202,202,202,202]);
    expect(new Set(starts.map(r=>r.json().id)).size).toBe(1);
    await expect.poll(f.calls).toBe(1);complete(response!);
    await expect.poll(async()=>(await f.read()).status).toBe('valid');
  }finally{await f.close();}
});

test('failed output is never retried by an automatic start, but an explicit retry is allowed',async()=>{
  const f=await fixture((res,call)=>{if(call===1){res.writeHead(429);res.end();}else complete(res);});
  try{
    await f.start();await expect.poll(async()=>(await f.read()).status).toBe('failed');
    expect((await f.start()).json()).toMatchObject({status:'failed',reason:'模型服务限流'});expect(f.calls()).toBe(1);
    await f.start(undefined,{automatic:false,rerun:true});await expect.poll(async()=>(await f.read()).status).toBe('valid');expect(f.calls()).toBe(2);
    // A stale running record after process loss is also a manual-retry failure.
    await pool.query("UPDATE analyses SET value=jsonb_set(value,'{status}','\"running\"') WHERE feedback_id=$1",[f.items[0].id]);
    expect((await f.start()).json().status).toBe('failed');expect(f.calls()).toBe(2);
  }finally{await f.close();}
});

test('source correction cancels old background work and permits one analysis of the new revision',async()=>{
  let canceled=false;
  const f=await fixture((res,call)=>{if(call===1)res.on('close',()=>{canceled=true;});else complete(res,'退款未到账');});
  try{
    await f.start();await expect.poll(f.calls).toBe(1);await f.correct();await expect.poll(()=>canceled).toBe(true);
    await expect.poll(async()=>(await f.read()).spaceBusy).toBe(false);
    await f.start(undefined,{revision:2});await expect.poll(async()=>(await f.read()).status).toBe('valid');expect(f.calls()).toBe(2);
    expect((await f.read()).result.summary).toBe('退款未到账');
  }finally{await f.close();}
});

for(const action of ['logout','stop','revoke','disable-space'] as const)test(`background analysis still cancels on ${action}`,async()=>{
  let canceled=false;const f=await fixture(res=>res.on('close',()=>{canceled=true;}),true);
  try{
    await f.start();await expect.poll(f.calls).toBe(1);
    if(action==='logout')await f.app.inject({method:'POST',url:'/api/logout',headers:f.headers});
    else if(action==='stop')await f.app.inject({method:'POST',url:'/api/source/stop',headers:f.headers});
    else {const management=await f.sign(admin);const r=await f.app.inject({method:'POST',url:action==='revoke'?'/api/admin/spaces/default/members':'/api/admin/spaces/default/disable',headers:management,...(action==='revoke'?{payload:{accountId:config.accounts[0].id,role:'technical'}}:{})});expect(r.statusCode).toBe(200);}
    await expect.poll(()=>canceled).toBe(true);
    await expect.poll(async()=>(await pool.query("SELECT active_run FROM probe_control WHERE space='default'")).rows[0].active_run).toBeNull();
    const row=(await pool.query('SELECT value FROM analyses WHERE feedback_id=$1',[f.items[0].id])).rows[0];expect(row?.value.result).toBeNull();expect(row?.value.status).not.toBe('valid');
  }finally{await f.close();}
});

test('technical users and administrators cannot start analysis or bypass the background permission check',async()=>{
  const f=await fixture(res=>complete(res),true);
  try{
    for(const account of [config.accounts[2],admin]){const headers=await f.sign(account);expect((await f.app.inject({method:'POST',url:`/api/feedback/${f.items[0].id}/analysis/start`,headers,payload:{operationId:randomUUID(),revision:1,automatic:true}})).statusCode).toBe(403);}
    expect(f.calls()).toBe(0);
  }finally{await f.close();}
});
