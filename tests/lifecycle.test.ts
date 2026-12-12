import { randomUUID } from 'node:crypto';
import { beforeAll,afterAll,expect,test } from 'vitest';
import { createApp } from '../server/app';
import { migrateDatabase } from '../server/database';
import { config,credentials,pool,writeHeaders } from './helpers';
beforeAll(async()=>{await migrateDatabase(pool);await pool.query('TRUNCATE feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, analyses, probe_control');});
afterAll(async()=>{await pool.end();});
test('deleting one supporting feedback clears shared free text without deleting another feedback or restoring obsolete evidence',async()=>{
  const app=await createApp(config,{mode:'synthetic',async *read(){for(const recordId of ['first','second'])yield {recordId,kind:'complaint',content:recordId==='first'?'退款未到账，请核对。':'也遇到退款问题。',category:'其他',sourceStatus:null,occurredAt:1000,updatedAt:1000};}});
  try{const login=await app.inject({method:'POST',url:'/api/login',headers:writeHeaders,payload:credentials});const headers={...writeHeaders,cookie:login.cookies.map(c=>`${c.name}=${c.value}`).join('; ')};await app.inject({method:'POST',url:'/api/sync',headers});const items=(await app.inject({url:'/api/feedback',headers})).json().items;const first=items.find((f:{recordId:string})=>f.recordId==='first');const second=items.find((f:{recordId:string})=>f.recordId==='second');
    const theme=(await app.inject({method:'POST',url:'/api/themes',headers,payload:{operationId:randomUUID(),feedbackId:first.id,revision:1,title:'退款未到账',hypothesis:'退款未到账，请核对。',owner:'demo-product',confirmed:true}})).json();
    const demandId=randomUUID();await app.inject({method:'POST',url:`/api/feedback/${second.id}/governance`,headers,payload:{operationId:randomUUID(),revision:1,version:0,reason:'',demand:{id:demandId,text:'退款问题',evidence:'退款问题',category:'资金与结算',severity:'P2',owner:'demo-product',notes:''}}});
    expect((await app.inject({method:'POST',url:`/api/feedback/${second.id}/attribution`,headers,payload:{operationId:randomUUID(),revision:1,version:1,reason:'',demandId,themeId:theme.id,themeVersion:1}})).statusCode).toBe(200);
    const improvement=(await app.inject({method:'POST',url:'/api/improvements',headers,payload:{operationId:randomUUID(),themes:[{id:theme.id,version:1}],title:'退款未到账',description:'退款未到账，请核对。',owner:'demo-executor',plannedStart:1000,expectedAt:2000,verification:'合成核对'}})).json();
    await app.inject({method:'DELETE',url:`/api/feedback/${first.id}`,headers,payload:{confirmation:'清除此反馈',revision:1}});
    const keptTheme=await app.inject({url:`/api/themes/${theme.id}`,headers});expect(keptTheme.statusCode).toBe(200);expect(keptTheme.json()).toMatchObject({evidenceInsufficient:true,feedbackCount:1});expect(keptTheme.body).not.toContain('退款未到账');
    const keptImprovement=await app.inject({url:`/api/improvements/${improvement.id}`,headers});expect(keptImprovement.statusCode).toBe(200);expect(keptImprovement.json()).toMatchObject({evidenceInsufficient:true,description:'',verification:''});expect(keptImprovement.body).not.toContain('退款未到账');
    expect((await app.inject({url:`/api/feedback/${second.id}`,headers})).statusCode).toBe(200);
    await app.inject({method:'POST',url:'/api/source/clear',headers,payload:{confirmation:'清除已读反馈'}});
    expect((await app.inject({url:'/api/themes',headers})).json()).toEqual([]);expect((await app.inject({url:'/api/improvements',headers})).json()).toEqual([]);expect((await app.inject({url:`/api/feedback/${second.id}/governance`,headers})).statusCode).toBe(404);
  }finally{await app.close();}
});

test('expiry clears all governance objects and remains enforced after restart without extending the deadline',async()=>{
  const expiresAt=Date.now()+4000;
  const expiredSource={mode:'synthetic' as const,expiresAt,async *read(){yield {recordId:'expiry',kind:'complaint',content:'合成到期反馈',category:'其他',sourceStatus:null,occurredAt:1000,updatedAt:1000};}};
  let app=await createApp({...config,space:'expiry-space'},expiredSource);
  async function sign(){const login=await app.inject({method:'POST',url:'/api/login',headers:writeHeaders,payload:credentials});return {...writeHeaders,cookie:login.cookies.map(c=>`${c.name}=${c.value}`).join('; ')};}
  try{let headers=await sign();await app.inject({method:'POST',url:'/api/sync',headers});const id=(await app.inject({url:'/api/feedback',headers})).json().items[0].id;
    await app.inject({method:'POST',url:`/api/feedback/${id}/governance`,headers,payload:{operationId:randomUUID(),revision:1,version:0,reason:'',demand:{id:randomUUID(),text:'合成到期反馈',evidence:'合成到期反馈',category:null,severity:null,owner:null,notes:'待核对'}}});
    const created=await app.inject({method:'POST',url:'/api/themes',headers,payload:{operationId:randomUUID(),feedbackId:id,revision:1,title:'到期主题',hypothesis:'合成到期反馈',owner:'demo-product',confirmed:true}});expect(created.statusCode).toBe(200);
    expect((await app.inject({url:'/api/source',headers})).json().expiresAt).toBe(expiresAt);
    await new Promise(resolve=>setTimeout(resolve,Math.max(0,expiresAt-Date.now()+30)));
    for(const url of [`/api/feedback/${id}/governance`,'/api/themes','/api/improvements',`/api/feedback/${id}/analysis`])expect((await app.inject({url,headers})).statusCode).toBe(410);
    expect((await app.inject({url:'/api/source',headers})).json()).toMatchObject({stopped:true,result:null,expiresAt});
    await app.close();app=await createApp({...config,space:'expiry-space'},{...expiredSource,expiresAt:expiresAt+86400000});headers=await sign();
    expect((await app.inject({url:'/api/feedback',headers})).statusCode).toBe(410);expect((await app.inject({url:'/api/source',headers})).json().expiresAt).toBe(expiresAt);
  }finally{await app.close();}
});
