import { openFormDialog, retainDialogDraft, captureDialog } from './dialog-helpers';
import { createServer } from 'node:http';
import { test, expect } from '@playwright/test';
import pg from 'pg';
import { createApp } from '../../server/app';
import { migrateDatabase } from '../../server/database';
import { config, credentials } from '../helpers';

test('analysis is shown as suggestions and survives reload without changing manual results',async({page})=>{
  const pool=new pg.Pool({connectionString:config.databaseUrl});await migrateDatabase(pool);await pool.query('TRUNCATE feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, analyses, probe_control');
  const provider=createServer(async(req,res)=>{for await(const _ of req){}res.setHeader('Content-Type','text/event-stream');res.end('data: '+JSON.stringify({id:'synthetic',object:'chat.completion',created:1,model:'synthetic-model',choices:[{index:0,delta:{content:JSON.stringify({summary:'登录失败',demands:[{text:'登录失败',category:'账号与隐私',evidence:'登录失败'}],overflow:false})},finish_reason:'stop'}],usage:{prompt_tokens:20,completion_tokens:40,total_tokens:60}})+'\n\ndata: [DONE]\n\n');});
  await new Promise<void>(resolve=>provider.listen(0,'127.0.0.1',resolve));const address=provider.address();if(!address||typeof address==='string')throw Error('No address');
  const app=await createApp({...config,modelSettings:{DATABASE_URL:config.databaseUrl!,MODEL_BASE_URL:`http://127.0.0.1:${address.port}/v1`,MODEL_ID:'synthetic-model',MODEL_API_KEY:'synthetic-key',MODEL_TERMS_CONFIRMED:'true',MODEL_MAX_CALLS:5,MODEL_TIMEOUT_SECONDS:120,MODEL_INPUT_PRICE_USD_PER_MILLION:1,MODEL_OUTPUT_PRICE_USD_PER_MILLION:1,MODEL_BUDGET_USD:1}}, {mode:'synthetic',async *read(){yield {recordId:'ai-browser',kind:'complaint',content:'登录失败。',category:'其他',sourceStatus:null,occurredAt:1000,updatedAt:1000};}});
  try{const base=await app.listen({port:0,host:'127.0.0.1'});await page.goto(base);await page.getByLabel('账号').fill(credentials.username);await page.getByLabel('密码').fill(credentials.password);await page.getByRole('button',{name:'登录',exact:true}).click();await page.getByRole('button',{name:'同步反馈',exact:true}).click();
    await expect(page.getByText('调用 0 / 5',{exact:true})).toBeVisible();await expect(page.locator('.analysis-result')).toContainText('分类建议：账号与隐私');await expect(page.getByText('尚未识别诉求',{exact:true})).toBeVisible();
    await page.reload();await expect(page.locator('.analysis-result')).toContainText('登录失败');
    await page.screenshot({path:'test-results/screenshots/day-three/regression-04-desktop.png',fullPage:true});await page.setViewportSize({width:390,height:844});await page.locator('.feedback-row').click();await page.screenshot({path:'test-results/screenshots/day-three/regression-04-mobile.png',fullPage:true});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await openFormDialog(page,'确认摘要','确认摘要建议');await page.keyboard.press('Escape');await openFormDialog(page,'确认建议 1','确认诉求建议');await expect(page.getByLabel('严重级别',{exact:true})).toHaveValue('');await expect(page.getByLabel('诉求负责人',{exact:true})).toHaveValue('');await expect(page.getByText('主题需另行关联。',{exact:true})).toBeVisible();await page.getByLabel('人工确认内容',{exact:true}).fill('需要恢复登录');await retainDialogDraft(page);await expect(page.getByLabel('人工确认内容',{exact:true})).toHaveValue('需要恢复登录');await page.getByLabel('严重级别',{exact:true}).selectOption('P2');await page.getByLabel('诉求负责人',{exact:true}).selectOption('demo-triage');await captureDialog(page,'ai-confirmation-mobile');await page.getByRole('button',{name:'确认采纳',exact:true}).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);await expect(page.getByRole('tab',{name:/待归因/})).toHaveAttribute('aria-selected','true');await expect(page.getByRole('region',{name:'人工诉求处理',exact:true}).locator(':scope > .demand-card')).toHaveCount(1);await expect(page.getByRole('region',{name:'人工诉求处理',exact:true}).locator(':scope > .demand-card')).toContainText('需要恢复登录');await expect(page.getByRole('region',{name:'人工诉求处理',exact:true}).locator(':scope > .demand-card')).toContainText('P2');await expect(page.getByRole('region',{name:'人工诉求处理',exact:true}).locator(':scope > .demand-card')).toContainText('待归因');
    await page.getByRole('button',{name:'忽略摘要',exact:true}).click();await expect(page.locator('.analysis-result')).toContainText('已忽略');
    await page.screenshot({path:'test-results/screenshots/day-three/regression-05-mobile.png',fullPage:true});await page.reload();await page.getByRole('tab',{name:'待归因 1', exact:true}).click();await page.locator('.feedback-row').click();await expect(page.getByRole('region',{name:'人工诉求处理',exact:true}).locator(':scope > .demand-card')).toHaveCount(1);
    await page.setViewportSize({width:1280,height:720});await page.screenshot({path:'test-results/screenshots/day-three/regression-05-desktop.png',fullPage:true});

  } finally {
    await page.close();
    app.server.closeAllConnections();
    await app.close();
    await pool.end();
    provider.closeAllConnections();
    await new Promise<void>(resolve => provider.close(() => resolve()));
  }
});
