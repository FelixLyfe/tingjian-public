import { test, expect, type Page } from '@playwright/test';
import pg from 'pg';
import { createApp } from '../../server/app';
import { migrateDatabase } from '../../server/database';
import { config, writeHeaders } from '../helpers';
import { accounts, dayConfig } from '../day-three-helpers';

const firstText = '订单处理完成后仍看不到退款进度，希望能显示预计到账时间和失败后的处理入口。'.repeat(3);
const secondText = '订单处理完成后仍看不到退款进度，希望能显示预计到账时间和失败后的处理入口。但本条是重复扣款，需要核对两笔付款记录。';
const admin = { id:'ui-admin', username:'ui-admin', name:'界面审查管理员', password:'synthetic-ui-admin-password' };
async function fixture() {
  const pool = new pg.Pool({connectionString:config.databaseUrl});
  await migrateDatabase(pool);
  await pool.query('TRUNCATE feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, analyses, probe_control, platform_accounts, platform_memberships, platform_spaces, platform_audit, platform_initialization');
  const app = await createApp({...dayConfig,managedIdentity:true,bootstrapAdmin:admin}, {mode:'synthetic',async *read(){
    for (const [index,content] of [firstText,secondText].entries()) yield {recordId:`ui-${index}`,kind:'complaint',content,category:'其他',sourceStatus:null,occurredAt:2000-index,updatedAt:1000};
  }});
  const signed = await app.inject({method:'POST',url:'/api/login',headers:writeHeaders,payload:{username:accounts[0].username,password:accounts[0].password}});
  expect(signed.statusCode,signed.body).toBe(200);
  const headers = {...writeHeaders,cookie:signed.cookies.map(c=>`${c.name}=${c.value}`).join('; ')};
  const synced=await app.inject({method:'POST',url:'/api/sync',headers});expect(synced.statusCode,synced.body).toBe(200);
  return {app,pool,url:await app.listen({port:0,host:'127.0.0.1'})};
}
async function login(page:Page, url:string, user=accounts[0]) {
  await page.goto(url);
  await page.getByLabel('账号',{exact:true}).fill(user.username);
  await page.getByLabel('密码',{exact:true}).fill(user.password);
  await page.getByRole('button',{name:'登录',exact:true}).click();
  await expect(page.getByRole('heading',{name:'反馈收件箱',exact:true})).toBeVisible();
}

for(const width of [1280,768,390]) {
 test(`workspace navigation, keyboard filters and complete theme evidence at ${width}px`,async({page})=>{
  const f=await fixture();
  try {
   await page.setViewportSize({width,height:width===1280?720:844});await login(page,f.url);
   await expect(page.getByLabel(width<=800?'当前空间（移动）':'当前空间',{exact:true})).toBeVisible();
   const nav=page.getByRole('navigation',{name:width<=620?'移动工作区':'工作区',exact:true});
   await expect(nav.getByRole('button',{name:'反馈收件箱',exact:true})).toHaveAttribute('aria-current','page');
   const tabs=page.getByRole('tab');await tabs.nth(0).focus();await page.keyboard.press('ArrowRight');
   await expect(tabs.nth(1)).toBeFocused();await expect(tabs.nth(1)).toHaveAttribute('aria-selected','true');
   await page.keyboard.press('Home');await expect(tabs.nth(0)).toHaveAttribute('aria-selected','true');
   if(width===768) expect(await nav.locator('.nav-item').evaluateAll(elements=>elements.every(e=>e.scrollHeight<=e.clientHeight))).toBe(true);
   let blocked=true;
   await page.route('**/api/governance/config',async route=>blocked?route.fulfill({status:503,json:{message:'主题权限暂不可用'}}):route.continue());
   await nav.getByRole('button',{name:'问题主题',exact:true}).click();
   await expect(page.getByRole('alert')).toContainText('主题权限暂不可用');
   blocked=false;await page.getByRole('button',{name:'重新读取主题权限',exact:true}).click();
   await expect(nav.getByRole('button',{name:'问题主题',exact:true})).toHaveAttribute('aria-current','page');
   await expect(page).toHaveTitle('听谏 · 问题主题');
   await page.getByRole('button',{name:'新建主题',exact:true}).click();
   const modal=page.getByRole('dialog',{name:'新建主题',exact:true});
   await expect(modal.getByRole('region',{name:'主题依据反馈'})).toContainText(firstText);
   const options=await modal.getByLabel('依据反馈',{exact:true}).locator('option').allTextContents();
   expect(options.some(text=>text.includes('ui-0'))).toBe(true);expect(options.some(text=>text.includes('ui-1'))).toBe(true);
   await modal.getByLabel('依据反馈',{exact:true}).selectOption({index:1});
   await expect(modal.getByRole('region',{name:'主题依据反馈'})).toContainText(secondText);
   await page.keyboard.press('Escape');await expect(modal).toHaveCount(0);
   await expect(page.getByRole('button',{name:'新建主题',exact:true})).toBeFocused();
   expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
   await page.screenshot({path:`test-results/screenshots/ui-audit/theme-${width}.png`,fullPage:true});
  } finally {await page.close();await f.app.close();await f.pool.end();}
 });
}

test('admin space disabling requires explicit confirmation and cancellation preserves the space',async({page})=>{
 const f=await fixture();
 try {
  await page.setViewportSize({width:390,height:844});await login(page,f.url,{...accounts[0],...admin});
  await page.getByRole('button',{name:'平台管理',exact:true}).click();
  await expect(page.getByRole('button',{name:'平台管理',exact:true})).toHaveAttribute('aria-current','page');
  await page.getByLabel('管理空间',{exact:true}).selectOption('default');
  let mutations=0;page.on('request',r=>{if(r.url().endsWith('/disable')&&r.method()==='POST')mutations++;});
  const trigger=page.getByRole('button',{name:'停用空间',exact:true});await trigger.click();
  const modal=page.getByRole('dialog',{name:'停用空间',exact:true});
  await expect(modal).toContainText('默认空间');await expect(modal).toContainText('当前管理界面不提供重新启用入口');
  await modal.getByRole('button',{name:'取消',exact:true}).click();await expect(modal).toHaveCount(0);await expect(trigger).toBeFocused();expect(mutations).toBe(0);
  await expect(page.getByLabel('新密码（synthetic-product）',{exact:true})).toBeHidden();
  await page.getByLabel('查找账号',{exact:true}).fill('synthetic-product');await expect(page.locator('.account-list > li')).toHaveCount(1);
  await page.getByText('重置密码（synthetic-product）',{exact:true}).click();await expect(page.getByLabel('新密码（synthetic-product）',{exact:true})).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.screenshot({path:'test-results/screenshots/ui-audit/admin-390.png',fullPage:true});
 } finally {await page.close();await f.app.close();await f.pool.end();}
});

test('login exposes pending state and unavailable AI does not promise automatic analysis',async({page})=>{
 const f=await fixture();let release=()=>{};
 try {
  await page.goto(f.url);await page.getByLabel('账号',{exact:true}).fill(accounts[0].username);await page.getByLabel('密码',{exact:true}).fill(accounts[0].password);
  const gate=new Promise<void>(resolve=>release=resolve);let attempts=0;
  await page.route('**/api/login',async route=>{attempts++;await gate;await route.continue();});
  await page.getByRole('button',{name:'登录',exact:true}).click();await expect(page.getByRole('button',{name:'登录中…',exact:true})).toBeDisabled();
  await page.getByLabel('密码',{exact:true}).press('Enter');expect(attempts).toBe(1);release();
  await expect(page.getByRole('region',{name:'AI 分析建议'})).toContainText('模型通道尚未配置，可继续人工处理。');
  await expect(page.getByRole('region',{name:'AI 分析建议'})).not.toContainText('打开详情后自动分析');
 } finally {release();await page.close();await f.app.close();await f.pool.end();}
});
