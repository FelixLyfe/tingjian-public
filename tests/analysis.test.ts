import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { beforeAll, beforeEach, afterAll, expect, test } from 'vitest';
import { createApp } from '../server/app';
import { migrateDatabase } from '../server/database';
import { config, credentials, pool, writeHeaders } from './helpers';
import type { ProbeSettings } from '../server/model';
beforeAll(async()=>{await migrateDatabase(pool);});
beforeEach(async()=>{await pool.query('TRUNCATE feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, probe_control, analyses');});
afterAll(async()=>{await pool.end();});
const output={summary:'登录失败并且退款未到账',demands:[{text:'登录失败',category:'账号与隐私',evidence:'登录失败'},{text:'退款未到账',category:'资金与结算',evidence:'退款未到账'}],overflow:false};
const source={mode:'synthetic' as const,expiresAt:Date.now()+3600000,async *read(){yield {recordId:'analysis-fixture',kind:'complaint',content:'登录失败，退款未到账。',category:'其他',sourceStatus:null,occurredAt:1000,updatedAt:1000};}};
export function settings(baseURL:string):ProbeSettings { return {DATABASE_URL:config.databaseUrl!,MODEL_BASE_URL:baseURL,MODEL_ID:'synthetic-model',MODEL_API_KEY:'synthetic-key',MODEL_TERMS_CONFIRMED:'true',MODEL_MAX_CALLS:5,MODEL_INPUT_PRICE_USD_PER_MILLION:1,MODEL_OUTPUT_PRICE_USD_PER_MILLION:1,MODEL_BUDGET_USD:1,MODEL_ALLOW_FEEDBACK:'true'}; }
async function login(app:Awaited<ReturnType<typeof createApp>>) { const result=await app.inject({method:'POST',url:'/api/login',headers:writeHeaders,payload:credentials});const headers={...writeHeaders,cookie:result.cookies.map(c=>`${c.name}=${c.value}`).join('; ')};await app.inject({method:'POST',url:'/api/sync',headers});return {headers,id:(await app.inject({url:'/api/feedback',headers})).json().items[0].id}; }
test('confirm derives adopt vs edit from final content, not the client decision label',async()=>{
  const server=createServer(async(req,res)=>{for await(const _ of req){}res.setHeader('Content-Type','text/event-stream');res.end(`data: ${JSON.stringify({model:'synthetic-model',choices:[{index:0,delta:{content:JSON.stringify(output)},finish_reason:'stop'}],usage:{prompt_tokens:20,completion_tokens:40,total_tokens:60}})}\n\ndata: [DONE]\n\n`);});
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const address=server.address();if(!address||typeof address==='string')throw Error('No address');
  const app=await createApp({...config,modelSettings:settings(`http://127.0.0.1:${address.port}/v1`)},source);
  try{
    const {headers,id}=await login(app);
    const analysis=await app.inject({method:'POST',url:`/api/feedback/${id}/analysis`,headers,payload:{operationId:randomUUID(),revision:1,rerun:false}});
    const base={revision:1,reason:'',analysisId:analysis.json().id};
    const adopted=await app.inject({method:'POST',url:`/api/feedback/${id}/analysis/confirm`,headers,payload:{...base,operationId:randomUUID(),version:0,suggestion:'summary',decision:'edit',text:output.summary}});
    expect(adopted.statusCode).toBe(200);expect(adopted.json()).toMatchObject({summary:output.summary,decisions:[{suggestion:'summary',decision:'adopt'}]});
    expect(adopted.json().audit.at(-1).action).toContain('采纳');
    const edited=await app.inject({method:'POST',url:`/api/feedback/${id}/analysis/confirm`,headers,payload:{...base,operationId:randomUUID(),version:1,suggestion:0,decision:'adopt',text:'需要登录帮助',category:'账号与隐私'}});
    expect(edited.statusCode).toBe(200);expect(edited.json()).toMatchObject({demands:[{text:'需要登录帮助'}],decisions:[{suggestion:'summary',decision:'adopt'},{suggestion:0,decision:'edit'}]});
    expect(edited.json().audit.at(-1).action).toContain('修改后确认');
    const restored=await app.inject({method:'POST',url:`/api/feedback/${id}/analysis/confirm`,headers,payload:{...base,operationId:randomUUID(),version:2,suggestion:1,decision:'edit',text:output.demands[1].text,category:output.demands[1].category,reason:'补录退款诉求'}});
    expect(restored.statusCode).toBe(200);expect(restored.json().decisions.at(-1)).toMatchObject({suggestion:1,decision:'adopt'});
  }finally{await app.close();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
});

test('analysis uses the provider and persists validated suggestions without changing manual governance or repeating a call',async()=>{
  let calls=0;let sent='';
  const server=createServer(async(req,res)=>{calls++;for await(const chunk of req)sent+=chunk;res.setHeader('Content-Type','text/event-stream');res.end(`data: ${JSON.stringify({model:'synthetic-model',choices:[{index:0,delta:{content:JSON.stringify(output)},finish_reason:'stop'}],usage:{prompt_tokens:20,completion_tokens:40,total_tokens:60}})}\n\ndata: [DONE]\n\n`);});
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const address=server.address();if(!address||typeof address==='string')throw Error('No address');
  let app=await createApp({...config,modelSettings:{...settings(`http://127.0.0.1:${address.port}/v1`),MODEL_MAX_CALLS:2}},source);
  try { let {headers,id}=await login(app);const payload={operationId:randomUUID(),revision:1,rerun:false};const result=await app.inject({method:'POST',url:`/api/feedback/${id}/analysis`,headers,payload});expect(result.statusCode).toBe(200);expect(result.json()).toMatchObject({status:'valid',result:output,usage:{inputTokens:20,outputTokens:40}});
    expect((await app.inject({url:`/api/feedback/${id}/governance`,headers})).json()).toMatchObject({version:0,demands:[]});
    const confirm={operationId:randomUUID(),revision:1,version:0,reason:'',analysisId:result.json().id,suggestion:0,decision:'adopt',category:'账号与隐私'};
    const accepted=await app.inject({method:'POST',url:`/api/feedback/${id}/analysis/confirm`,headers,payload:confirm});
    expect(accepted.statusCode).toBe(200);expect(accepted.json()).toMatchObject({version:1,status:'待处理',demands:[{text:'登录失败',category:'账号与隐私',severity:null,owner:null,themeId:null}]});
    const repeated=await app.inject({method:'POST',url:`/api/feedback/${id}/analysis/confirm`,headers,payload:{...confirm,operationId:randomUUID(),version:1}});
    expect(repeated.json().demands).toHaveLength(1);expect(repeated.json().version).toBe(1);
    await app.close();app=await createApp({...config,modelSettings:{...settings(`http://127.0.0.1:${address.port}/v1`),MODEL_MAX_CALLS:2}},source);
    const signed=await app.inject({method:'POST',url:'/api/login',headers:writeHeaders,payload:credentials});headers={...writeHeaders,cookie:signed.cookies.map(c=>`${c.name}=${c.value}`).join('; ')};
    expect((await app.inject({url:`/api/feedback/${id}/governance`,headers})).json()).toMatchObject({version:1,demands:[{text:'登录失败'}]});
    expect((await app.inject({url:`/api/feedback/${id}/analysis`,headers})).json()).toMatchObject({result:output,calls:1});
    await app.inject({method:'POST',url:`/api/feedback/${id}/analysis`,headers,payload:{...payload,operationId:randomUUID()}});expect(calls).toBe(1);
    expect(JSON.parse(sent)).toMatchObject({store:false,max_tokens:1500});expect(sent).not.toContain('analysis-fixture');
    const again=await app.inject({method:'POST',url:`/api/feedback/${id}/analysis`,headers,payload:{operationId:randomUUID(),revision:1,rerun:true}});expect(again.json().status).toBe('valid');expect(again.json().id).not.toBe(result.json().id);
    expect((await app.inject({method:'POST',url:`/api/feedback/${id}/analysis/confirm`,headers,payload:{...confirm,operationId:randomUUID(),version:1,suggestion:'summary'}})).statusCode).toBe(409);
    const mapped=await app.inject({method:'POST',url:`/api/feedback/${id}/analysis/confirm`,headers,payload:{...confirm,operationId:randomUUID(),version:1,analysisId:again.json().id,targetId:accepted.json().demands[0].id,decision:'edit',text:'需要登录帮助'}});expect(mapped.json().demands).toHaveLength(1);expect(mapped.json().demands[0].text).toBe('需要登录帮助');
    expect((await app.inject({method:'POST',url:`/api/feedback/${id}/analysis/confirm`,headers,payload:{...confirm,operationId:randomUUID(),version:1,analysisId:again.json().id,suggestion:'summary',decision:'ignore'}})).statusCode).toBe(409);
    const ignored=await app.inject({method:'POST',url:`/api/feedback/${id}/analysis/confirm`,headers,payload:{...confirm,operationId:randomUUID(),version:2,analysisId:again.json().id,suggestion:'summary',decision:'ignore'}});expect(ignored.json()).toMatchObject({version:3,summary:'',demands:[{text:'需要登录帮助'}]});
    expect((await app.inject({method:'POST',url:`/api/feedback/${id}/analysis`,headers,payload:{operationId:randomUUID(),revision:1,rerun:true}})).statusCode).toBe(429);expect(calls).toBe(2);

  }finally{await app.close();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
});

test('stopping in-flight analysis cancels the request, rejects late suggestions and leaves manual processing available',async()=>{
  let entered!:()=>void;const waiting=new Promise<void>(resolve=>{entered=resolve;});
  const server=createServer(()=>entered());await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const address=server.address();if(!address||typeof address==='string')throw Error('No address');
  const app=await createApp({...config,modelSettings:settings(`http://127.0.0.1:${address.port}/v1`)},source);
  try{const {headers,id}=await login(app);const running=app.inject({method:'POST',url:`/api/feedback/${id}/analysis`,headers,payload:{operationId:randomUUID(),revision:1,rerun:false}});const completion=running.then(result=>result);await waiting;
    const duplicate=await app.inject({method:'POST',url:`/api/feedback/${id}/analysis`,headers,payload:{operationId:randomUUID(),revision:1,rerun:false}});expect(duplicate.json().status).toBe('running');
    await app.inject({method:'POST',url:'/api/source/stop',headers});expect((await completion).json()).toMatchObject({status:'invalidated',result:null});
    expect((await app.inject({url:`/api/feedback/${id}/analysis`,headers})).json()).toMatchObject({status:'invalidated',result:null,canAnalyze:false});
    expect((await app.inject({method:'POST',url:`/api/feedback/${id}/governance`,headers,payload:{operationId:randomUUID(),revision:1,version:0,reason:'',demand:{id:randomUUID(),text:'登录失败',evidence:'登录失败',category:'账号与隐私',severity:'P2',owner:'demo-product',notes:''}}})).statusCode).toBe(200);
  }finally{await app.close();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
});

test.each([
  {summary:'概述',demands:[{text:'诉求',category:'编造分类',evidence:'登录失败'}],overflow:false},
  {summary:'概述',demands:[{text:'诉求',category:'账号与隐私',evidence:'正文没有这个依据'}],overflow:false},
  {summary:'联系电话 13' + '0'.repeat(9),demands:[],overflow:false},
])('invalid or sensitive model output cannot become an adoptable analysis: %#',async(invalid)=>{
  const server=createServer(async(req,res)=>{for await(const _ of req){}res.setHeader('Content-Type','application/json');res.end(JSON.stringify({id:'synthetic',object:'chat.completion',created:1,model:'synthetic-model',choices:[{index:0,message:{role:'assistant',content:JSON.stringify(invalid)},finish_reason:'stop'}]}));});
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const address=server.address();if(!address||typeof address==='string')throw Error('No address');const app=await createApp({...config,modelSettings:settings(`http://127.0.0.1:${address.port}/v1`)},source);
  try{const {headers,id}=await login(app);const result=await app.inject({method:'POST',url:`/api/feedback/${id}/analysis`,headers,payload:{operationId:randomUUID(),revision:1,rerun:false}});expect(result.json()).toMatchObject({status:'failed',result:null});expect(result.body).not.toContain('13' + '0'.repeat(9));expect((await app.inject({method:'POST',url:`/api/feedback/${id}/analysis/confirm`,headers,payload:{operationId:randomUUID(),revision:1,version:0,reason:'',analysisId:result.json().id,suggestion:'summary',decision:'adopt'}})).statusCode).toBe(409);}
  finally{await app.close();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
});

test('analysis times out after twenty seconds without retry and manual feedback remains readable',async()=>{
  let calls=0;const server=createServer(()=>{calls++;});await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const address=server.address();if(!address||typeof address==='string')throw Error('No address');const app=await createApp({...config,modelSettings:settings(`http://127.0.0.1:${address.port}/v1`)},source);
  try{const {headers,id}=await login(app);const result=await app.inject({method:'POST',url:`/api/feedback/${id}/analysis`,headers,payload:{operationId:randomUUID(),revision:1,rerun:false}});expect(result.json()).toMatchObject({status:'failed',result:null,reason:'分析超时（20 秒），未自动重试'});expect(calls).toBe(1);expect((await app.inject({url:`/api/feedback/${id}`,headers})).statusCode).toBe(200);}
  finally{await app.close();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
},30000);

test('client cancellation reaches the provider and never persists an analysis result',async()=>{
  let entered!:()=>void;const waiting=new Promise<void>(resolve=>{entered=resolve;});let canceled=false;
  const server=createServer((_req,res)=>{res.on('close',()=>{canceled=true;});entered();});await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const address=server.address();if(!address||typeof address==='string')throw Error('No address');const app=await createApp({...config,modelSettings:settings(`http://127.0.0.1:${address.port}/v1`)},source);
  try{const {headers,id}=await login(app);const base=await app.listen({port:0,host:'127.0.0.1'});const controller=new AbortController();const request=fetch(`${base}/api/feedback/${id}/analysis`,{method:'POST',headers:{...headers,'content-type':'application/json'},body:JSON.stringify({operationId:randomUUID(),revision:1,rerun:false}),signal:controller.signal}).catch(()=>null);await waiting;controller.abort();await request;
    await expect.poll(()=>canceled,{timeout:3000}).toBe(true);
    await expect.poll(async()=>(await app.inject({url:`/api/feedback/${id}/analysis`,headers})).json().status,{timeout:3000}).toBe('failed');
    expect((await app.inject({url:`/api/feedback/${id}/analysis`,headers})).json()).toMatchObject({result:null,reason:'请求已取消，未自动重试'});
  }finally{await app.close();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
});


test.each(['correction','deletion'] as const)('source %s during analysis cannot restore old suggestions or their manual copies',async(action)=>{
  let content='登录失败，退款未到账。',updatedAt=1000,call=0;let entered!:()=>void;const waiting=new Promise<void>(resolve=>{entered=resolve;});
  const server=createServer(async(req,res)=>{for await(const _ of req){}call++;if(call>1){entered();return;}res.setHeader('Content-Type','application/json');res.end(JSON.stringify({id:'synthetic',object:'chat.completion',created:1,model:'synthetic-model',choices:[{index:0,message:{role:'assistant',content:JSON.stringify(output)},finish_reason:'stop'}]}));});
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const address=server.address();if(!address||typeof address==='string')throw Error('No address');
  const app=await createApp({...config,modelSettings:settings(`http://127.0.0.1:${address.port}/v1`)},{mode:'synthetic',revisionOrder:'monotonic-time',async *read(){yield {recordId:'race',kind:'complaint',content,category:'其他',sourceStatus:null,occurredAt:1000,updatedAt};}});
  try {
    const {headers,id}=await login(app);const initial=(await app.inject({method:'POST',url:`/api/feedback/${id}/analysis`,headers,payload:{operationId:randomUUID(),revision:1,rerun:false}})).json();
    const confirm={operationId:randomUUID(),revision:1,version:0,reason:'',analysisId:initial.id,suggestion:0,decision:'adopt',category:'账号与隐私'};
    expect((await app.inject({method:'POST',url:`/api/feedback/${id}/analysis/confirm`,headers,payload:confirm})).statusCode).toBe(200);
    const running=app.inject({method:'POST',url:`/api/feedback/${id}/analysis`,headers,payload:{operationId:randomUUID(),revision:1,rerun:true}}).then(r=>r);await waiting;
    if(action==='correction'){content='退款已到账，需要帮助。';updatedAt=2000;await app.inject({method:'POST',url:'/api/sync',headers});}
    else await app.inject({method:'DELETE',url:`/api/feedback/${id}`,headers,payload:{confirmation:'清除此反馈',revision:1}});
    expect((await running).json()).toMatchObject({status:'invalidated',result:null});
    expect((await app.inject({method:'POST',url:`/api/feedback/${id}/analysis/confirm`,headers,payload:{...confirm,operationId:randomUUID(),version:1}})).statusCode).toBe(action==='correction'?409:404);
    const result=await app.inject({url:`/api/feedback/${id}/governance`,headers});expect(result.body).not.toContain('登录失败');
    if(action==='correction')expect(result.json()).toMatchObject({revision:2,summary:'',demands:[{text:'',evidence:'',needsReview:true}]});else expect(result.statusCode).toBe(404);
  } finally {await app.close();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
});

test('confirm can set severity and owner so the demand reaches 待归因 with audited changes',async()=>{
  const server=createServer(async(req,res)=>{for await(const _ of req){}res.setHeader('Content-Type','text/event-stream');res.end(`data: ${JSON.stringify({model:'synthetic-model',choices:[{index:0,delta:{content:JSON.stringify(output)},finish_reason:'stop'}],usage:{prompt_tokens:20,completion_tokens:40,total_tokens:60}})}\n\ndata: [DONE]\n\n`);});
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const address=server.address();if(!address||typeof address==='string')throw Error('No address');
  const app=await createApp({...config,modelSettings:settings(`http://127.0.0.1:${address.port}/v1`)},source);
  try{
    const {headers,id}=await login(app);
    const analysis=await app.inject({method:'POST',url:`/api/feedback/${id}/analysis`,headers,payload:{operationId:randomUUID(),revision:1,rerun:false}});
    const base={revision:1,reason:'',analysisId:analysis.json().id,suggestion:0,decision:'adopt',category:'账号与隐私',text:output.demands[0].text};
    const withTriage=await app.inject({method:'POST',url:`/api/feedback/${id}/analysis/confirm`,headers,payload:{...base,operationId:randomUUID(),version:0,severity:'P2',owner:'demo-product'}});
    expect(withTriage.statusCode).toBe(200);
    expect(withTriage.json()).toMatchObject({status:'待归因',demands:[{text:'登录失败',category:'账号与隐私',severity:'P2',owner:'demo-product',status:'待归因'}],decisions:[{suggestion:0,decision:'adopt'}]});
    expect(withTriage.json().audit.at(-1).changes).toMatchObject({severity:[null,'P2'],owner:[null,'demo-product']});
    const invalidOwner=await app.inject({method:'POST',url:`/api/feedback/${id}/analysis`,headers,payload:{operationId:randomUUID(),revision:1,rerun:true}});
    const rejected=await app.inject({method:'POST',url:`/api/feedback/${id}/analysis/confirm`,headers,payload:{operationId:randomUUID(),revision:1,version:1,reason:'',analysisId:invalidOwner.json().id,suggestion:1,decision:'adopt',category:'资金与结算',text:output.demands[1].text,severity:'P3',owner:'not-a-member'}});
    expect(rejected.statusCode).toBe(400);expect(rejected.json()).toMatchObject({message:expect.stringContaining('负责人')});
    const omitted=await app.inject({method:'POST',url:`/api/feedback/${id}/analysis/confirm`,headers,payload:{operationId:randomUUID(),revision:1,version:1,reason:'补录退款诉求',analysisId:invalidOwner.json().id,suggestion:1,decision:'adopt',category:'资金与结算',text:output.demands[1].text}});
    expect(omitted.statusCode).toBe(200);
    expect(omitted.json()).toMatchObject({status:'待处理',demands:[{status:'待归因'},{text:'退款未到账',severity:null,owner:null,status:'待处理'}]});
    expect(omitted.json().decisions.at(-1)).toMatchObject({suggestion:1,decision:'adopt'});
  }finally{await app.close();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
});

test('logout cancels in-flight analysis and prevents the old session from persisting a result',async()=>{
 let entered!:()=>void;const waiting=new Promise<void>(resolve=>{entered=resolve;});let canceled=false;
 const server=createServer((_req,res)=>{res.on('close',()=>{canceled=true;});entered();});await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const address=server.address();if(!address||typeof address==='string')throw Error('No address');
 const app=await createApp({...config,modelSettings:settings(`http://127.0.0.1:${address.port}/v1`)},source);
 try{const {headers,id}=await login(app);const pending=app.inject({method:'POST',url:`/api/feedback/${id}/analysis`,headers,payload:{operationId:randomUUID(),revision:1,rerun:false}}).then(r=>r);await waiting;await app.inject({method:'POST',url:'/api/logout',headers});expect((await pending).statusCode).toBe(401);await expect.poll(()=>canceled).toBe(true);const next=await login(app);expect((await app.inject({url:`/api/feedback/${id}/analysis`,headers:next.headers})).json()).toMatchObject({status:'failed',result:null});
 }finally{await app.close();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
});
