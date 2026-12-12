import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { createApp } from '../server/app';
import { config, writeHeaders } from './helpers';
export const accounts = [
 {id:'demo-product',username:'synthetic-product',password:'synthetic-product-password',name:'演示产品负责人',role:'product' as const},
 {id:'demo-executor',username:'synthetic-executor',password:'synthetic-executor-password',name:'演示执行人',role:'technical' as const},
 {id:'demo-verifier',username:'synthetic-verifier',password:'synthetic-verifier-password',name:'独立演示验证人',role:'product' as const},
];
export const dayConfig={...config,accounts};
export const daySource={mode:'synthetic' as const,revisionOrder:'monotonic-time' as const,expiresAt:Date.now()+3600000,async *read(){yield {recordId:'day-three',kind:'complaint',content:'登录失败，退款未到账。',category:'其他',sourceStatus:null,occurredAt:1000,updatedAt:1000};}};
export type App=Awaited<ReturnType<typeof createApp>>;
export async function sign(app:App,index:number){const a=accounts[index];const r=await app.inject({method:'POST',url:'/api/login',headers:writeHeaders,payload:{username:a.username,password:a.password}});assert.equal(r.statusCode,200);return {...writeHeaders,cookie:r.cookies.map(c=>`${c.name}=${c.value}`).join('; ')};}
export async function actionFixture(app:App){
 const product=await sign(app,0),executor=await sign(app,1),verifier=await sign(app,2);
 await app.inject({method:'POST',url:'/api/sync',headers:product});
 const feedback=(await app.inject({url:'/api/feedback',headers:product})).json().items[0];
 const t=await app.inject({method:'POST',url:'/api/themes',headers:product,payload:{operationId:randomUUID(),feedbackId:feedback.id,revision:1,title:'登录可用性',hypothesis:'登录流程存在阻断',owner:'demo-product',confirmed:true}});assert.equal(t.statusCode,200);const theme=t.json();
 const a=await app.inject({method:'POST',url:'/api/improvements',headers:product,payload:{operationId:randomUUID(),themes:[{id:theme.id,version:1}],title:'补充登录提示',description:'核对登录失败提示',owner:'demo-executor',plannedStart:1000,expectedAt:2000,verification:'检查合成登录场景'}});assert.equal(a.statusCode,200);const item=a.json();
 assert.equal((await app.inject({method:'POST',url:`/api/improvements/${item.id}/transition`,headers:executor,payload:{operationId:randomUUID(),version:1,action:'confirm-plan',accepted:true}})).statusCode,200);
 return {product,executor,verifier,feedback,theme,item};
}
export function arrangement(version=2){return {operationId:randomUUID(),version,action:'submit',releaseVersion:'synthetic-v1',releasedAt:2000,evidence:'合成执行记录',verification:'核对提示',verifier:'demo-verifier',windowStart:2000,windowEnd:Date.now()+60000};}
export async function completedAction(app:App){const f=await actionFixture(app),url=`/api/improvements/${f.item.id}/verification`;await app.inject({method:'POST',url,headers:f.executor,payload:arrangement()});await app.inject({method:'POST',url,headers:f.verifier,payload:{operationId:randomUUID(),version:3,round:1,action:'accept'}});const r=await app.inject({method:'POST',url,headers:f.verifier,payload:{operationId:randomUUID(),version:4,round:1,action:'decide',pass:true,note:'合成提示符合预期',evidence:'独立合成核对'}});assert.equal(r.statusCode,200);return {...f,item:r.json()};}
export function observation(item:{id:string;version:number},version=2){return {operationId:randomUUID(),version,action:'start',verifier:'demo-verifier',improvements:[{id:item.id,version:item.version}],scope:'合成登录场景',method:'核对提示与反馈',criteria:'全部场景提示正确',windowStart:3000,windowEnd:4000,evidenceSource:'合成观察记录'};}
export async function resolvedTheme(app:App){const f=await completedAction(app);const url=`/api/themes/${f.theme.id}/verification`;await app.inject({method:'POST',url,headers:f.product,payload:observation(f.item)});const r=await app.inject({method:'POST',url,headers:f.verifier,payload:{operationId:randomUUID(),version:3,round:1,action:'conclude',pass:true,note:'合成观察符合标准',evidence:'合成观察记录'}});assert.equal(r.statusCode,200);return {...f,theme:r.json()};}
