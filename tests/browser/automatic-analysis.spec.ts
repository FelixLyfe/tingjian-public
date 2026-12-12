import { createServer, type ServerResponse } from 'node:http';
import { test, expect, type Page } from '@playwright/test';
import pg from 'pg';
import { createApp } from '../../server/app';
import { migrateDatabase } from '../../server/database';
import { config, credentials } from '../helpers';

const texts=['登录失败','退款未到账','审核缺少提示'];
function complete(res:ServerResponse,content:string){res.setHeader('Content-Type','text/event-stream');res.end('data: '+JSON.stringify({model:'synthetic-model',choices:[{index:0,delta:{content:JSON.stringify({summary:content,demands:[{text:content,category:null,evidence:content}],overflow:false})},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n');}
async function fixture(page:Page,handler:(res:ServerResponse,content:string)=>void,technical=false){
  const pool=new pg.Pool({connectionString:config.databaseUrl});await migrateDatabase(pool);
  await pool.query('TRUNCATE feedback,source_state,deleted_feedback,feedback_governance,themes,improvements,analyses,probe_control');
  const calls:string[]=[];
  const provider=createServer(async(req,res)=>{let body='';for await(const chunk of req)body+=chunk;const content=JSON.parse(JSON.parse(body).messages[1].content).feedback;calls.push(content);handler(res,content);});
  await new Promise<void>((resolve,reject)=>{provider.once('error',reject);provider.listen(0,'127.0.0.1',resolve);});
  const address=provider.address();if(!address||typeof address==='string')throw Error('Missing address');
  const app=await createApp({...config,modelSettings:{DATABASE_URL:config.databaseUrl!,MODEL_BASE_URL:`http://127.0.0.1:${address.port}/api/v1`,MODEL_API_KEY:'synthetic-key',MODEL_ID:'synthetic-model',MODEL_TERMS_CONFIRMED:'true',MODEL_BILLING_MODE:'provider_quota',MODEL_TIMEOUT_SECONDS:15}},
    {mode:'synthetic',async *read(){for(const [index,content] of texts.entries())yield{recordId:String(index),kind:'complaint',content,category:'其他',sourceStatus:null,occurredAt:1000-index,updatedAt:1000};}});
  const base=await app.listen({host:'127.0.0.1',port:0});
  const account=technical?config.accounts[2]:credentials;
  await page.goto(base);await page.getByLabel('账号').fill(account.username);await page.getByLabel('密码').fill(account.password);await page.getByRole('button',{name:'登录',exact:true}).click();
  await page.getByRole('button',{name:'同步反馈',exact:true}).click();await expect(page.locator('.feedback-row')).toHaveCount(3);
  return {calls,app,pool,close:async()=>{await page.close();await app.close();await pool.end();provider.closeAllConnections();await new Promise<void>(resolve=>provider.close(()=>resolve()));}};
}

test('desktop defaults to automatic analysis before manual work and reuses the same result after reload',async({page})=>{
  const f=await fixture(page,complete);
  try{
    await expect(page.locator('.analysis-result')).toContainText(texts[0]);expect(f.calls).toEqual([texts[0]]);
    const order=await page.evaluate(()=>{const ai=document.querySelector('[aria-label="AI 分析建议"]')!;const manual=document.querySelector('[aria-label="人工诉求处理"]')!;return !!(ai.compareDocumentPosition(manual)&Node.DOCUMENT_POSITION_FOLLOWING)&&!manual.contains(ai);});expect(order).toBe(true);
    await expect(page.getByRole('region',{name:'人工诉求处理'})).toContainText('尚未识别诉求');
    await page.reload();await expect(page.locator('.analysis-result')).toContainText(texts[0]);
    await page.waitForTimeout(700);expect(f.calls).toEqual([texts[0]]);
    await expect(page.getByRole('region',{name:'AI 分析建议'})).not.toContainText('服务方账户配额');
    await expect(page.getByRole('region',{name:'AI 分析建议'})).toContainText(/累计调用 \d+ 次/);
  }finally{await f.close();}
});

test('mobile list and brief detail visits make no calls; only the currently viewed feedback starts after background work',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const responses:ServerResponse[]=[];
  const f=await fixture(page,(res,content)=>{if(content===texts[0])responses.push(res);else complete(res,content);});
  try{
    await page.waitForTimeout(800);expect(f.calls).toEqual([]);
    await page.locator('.feedback-row').filter({hasText:texts[0]}).click();await page.getByRole('button',{name:'返回反馈列表',exact:true}).click();
    await page.waitForTimeout(700);expect(f.calls).toEqual([]);
    await page.locator('.feedback-row').filter({hasText:texts[0]}).click();await expect.poll(()=>f.calls.length).toBe(1);
    await expect(page.getByRole('button',{name:'识别新诉求',exact:true})).toBeEnabled();
    await page.getByRole('button',{name:'返回反馈列表',exact:true}).click();await page.locator('.feedback-row').filter({hasText:texts[1]}).click();
    await expect(page.getByRole('region',{name:'AI 分析建议'})).toContainText('等待其他反馈分析完成');
    await page.getByRole('button',{name:'返回反馈列表',exact:true}).click();await page.locator('.feedback-row').filter({hasText:texts[2]}).click();
    await expect(page.getByRole('region',{name:'AI 分析建议'})).toContainText('等待其他反馈分析完成');
    complete(responses[0],texts[0]);await expect(page.locator('.analysis-result')).toContainText(texts[2],{timeout:9000});
    expect(f.calls).toEqual([texts[0],texts[2]]);
    await page.getByRole('button',{name:'返回反馈列表',exact:true}).click();await page.locator('.feedback-row').filter({hasText:texts[0]}).click();
    await expect(page.locator('.analysis-result')).toContainText(texts[0]);expect(f.calls).toHaveLength(2);
  }finally{await f.close();}
});

test('failed analysis is not retried on reopening; explicit retry starts one new request',async({page})=>{
  let fail=true;const f=await fixture(page,(res,content)=>{if(fail){res.writeHead(429);res.end();}else complete(res,content);});
  try{
    await expect(page.getByRole('region',{name:'AI 分析建议'})).toContainText('模型服务限流');expect(f.calls).toHaveLength(1);
    await page.reload();await expect(page.getByRole('button',{name:'重试分析',exact:true})).toBeEnabled();
    await page.waitForTimeout(700);expect(f.calls).toHaveLength(1);
    fail=false;page.once('dialog',d=>d.accept());await page.getByRole('button',{name:'重试分析',exact:true}).click();
    await expect(page.locator('.analysis-result')).toContainText(texts[0]);expect(f.calls).toHaveLength(2);
  }finally{await f.close();}
});

test('a read-only technical viewer never auto-starts a model call',async({page})=>{
  const f=await fixture(page,complete,true);
  try{
    await expect(page.getByRole('region',{name:'AI 分析建议'})).toBeVisible();await page.waitForTimeout(900);
    expect(f.calls).toEqual([]);await expect(page.getByRole('button',{name:'识别新诉求',exact:true})).toBeDisabled();
  }finally{await f.close();}
});
