import { randomUUID } from 'node:crypto';
import { beforeAll,afterAll,expect,test } from 'vitest';
import { createApp } from '../server/app';
import { migrateDatabase } from '../server/database';
import { pool } from './helpers';
import { dayConfig,daySource,actionFixture,arrangement } from './day-three-helpers';
beforeAll(async()=>{await migrateDatabase(pool);await pool.query('TRUNCATE feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, analyses, probe_control');});
afterAll(async()=>{await pool.end();});
test('independent verification fails back to execution and a new round requires fresh acceptance before completion',async()=>{
 const app=await createApp(dayConfig,daySource);
 try{const {executor,verifier,item,theme,product}=await actionFixture(app);const url=`/api/improvements/${item.id}/verification`;
 await app.inject({method:'POST',url,headers:executor,payload:arrangement()});
 const decision={operationId:randomUUID(),version:3,round:1,action:'decide',pass:true,note:'提示符合演示预期',evidence:'合成核对记录'};
 expect((await app.inject({method:'POST',url,headers:executor,payload:decision})).statusCode).toBe(403);
 expect((await app.inject({method:'POST',url,headers:verifier,payload:decision})).statusCode).toBe(409);
 await app.inject({method:'POST',url,headers:verifier,payload:{operationId:randomUUID(),version:3,round:1,action:'accept'}});
 const failed=await app.inject({method:'POST',url,headers:verifier,payload:{...decision,version:4,pass:false,note:'仍缺少审核原因'}});expect(failed.statusCode).toBe(200);expect(failed.json()).toMatchObject({version:5,status:'执行中',review:{result:{pass:false,actor:'demo-verifier'}}});
 expect((await app.inject({method:'POST',url,headers:executor,payload:arrangement(5)})).json()).toMatchObject({version:6,review:{round:2,acceptedAt:null},reviews:[{round:1,result:{pass:false}}]});
 expect((await app.inject({method:'POST',url,headers:verifier,payload:{...decision,version:6}})).statusCode).toBe(409);
 await app.inject({method:'POST',url,headers:verifier,payload:{operationId:randomUUID(),version:6,round:2,action:'accept'}});
 const accepted={...decision,operationId:randomUUID(),version:7,round:2};expect((await app.inject({method:'POST',url,headers:verifier,payload:accepted})).json()).toMatchObject({status:'已完成',version:8});
 expect((await app.inject({method:'POST',url,headers:verifier,payload:accepted})).json().version).toBe(8);
 expect((await app.inject({url:`/api/themes/${theme.id}`,headers:product})).json().status).toBe('处理中');
 }finally{await app.close();}
});
test('window-started accept-decide completes in one step with acceptance and audit',async()=>{
 const app=await createApp(dayConfig,daySource);
 try{const {executor,verifier,item}=await actionFixture(app);const url=`/api/improvements/${item.id}/verification`;
 await app.inject({method:'POST',url,headers:executor,payload:arrangement()});
 const pass={operationId:randomUUID(),version:3,round:1,action:'accept-decide',pass:true,note:'窗口已开始一并接受并登记',evidence:'独立合成核对'};
 const done=await app.inject({method:'POST',url,headers:verifier,payload:pass});
 expect(done.statusCode).toBe(200);
 expect(done.json()).toMatchObject({status:'已完成',version:4,review:{acceptedBy:'demo-verifier',acceptedAt:expect.any(Number),result:{pass:true,actor:'demo-verifier'}}});
 expect(done.json().audit.find((a:{operationId:string})=>a.operationId===pass.operationId)?.action).toBe('接受安排并登记改进验证结论：通过');
 expect((await app.inject({method:'POST',url,headers:verifier,payload:pass})).json().version).toBe(4);
 }finally{await app.close();}
});
test('window-started accept-decide failure returns to execution with acceptance',async()=>{
 const app=await createApp(dayConfig,daySource);
 try{const {executor,verifier,item}=await actionFixture(app);const url=`/api/improvements/${item.id}/verification`;
 await app.inject({method:'POST',url,headers:executor,payload:arrangement()});
 const failed=await app.inject({method:'POST',url,headers:verifier,payload:{operationId:randomUUID(),version:3,round:1,action:'accept-decide',pass:false,note:'未通过退回',evidence:'合成退回'}});
 expect(failed.statusCode).toBe(200);expect(failed.json()).toMatchObject({status:'执行中',review:{acceptedBy:'demo-verifier',acceptedAt:expect.any(Number),result:{pass:false}}});
 expect(failed.json().audit.at(-1).action).toBe('接受安排并登记改进验证结论：未通过');
 }finally{await app.close();}
});
test('accept-decide before window start is rejected without writing acceptance',async()=>{
 const app=await createApp(dayConfig,daySource);
 try{const {executor,verifier,item}=await actionFixture(app);const url=`/api/improvements/${item.id}/verification`;
 const future=Date.now()+600_000;
 await app.inject({method:'POST',url,headers:executor,payload:{...arrangement(),releasedAt:Date.now()-1000,windowStart:future,windowEnd:future+60_000}});
 const payload={operationId:randomUUID(),version:3,round:1,action:'accept-decide',pass:true,note:'过早登记',evidence:'合成'};
 expect((await app.inject({method:'POST',url,headers:verifier,payload})).statusCode).toBe(409);
 expect((await app.inject({url:`/api/improvements/${item.id}`,headers:verifier})).json()).toMatchObject({version:3,review:{acceptedAt:null,result:null}});
 }finally{await app.close();}
});
test('accept-decide rejects executor and evidence submitter',async()=>{
 const app=await createApp(dayConfig,daySource);
 try{const {executor,verifier,item}=await actionFixture(app);const url=`/api/improvements/${item.id}/verification`;
 await app.inject({method:'POST',url,headers:executor,payload:arrangement()});
 const payload={operationId:randomUUID(),version:3,round:1,action:'accept-decide',pass:true,note:'自验',evidence:'合成'};
 expect((await app.inject({method:'POST',url,headers:executor,payload})).statusCode).toBe(403);
 expect((await app.inject({method:'POST',url,headers:verifier,payload:{...payload,operationId:randomUUID()}})).statusCode).toBe(200);
 }finally{await app.close();}
});
