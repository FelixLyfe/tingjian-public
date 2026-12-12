import {test,expect} from '@playwright/test';
import pg from 'pg';
import {createApp} from '../../server/app';
import {migrateDatabase} from '../../server/database';
import {config,writeHeaders} from '../helpers';
import {dayConfig,daySource,actionFixture} from '../day-three-helpers';
test('administrator manages accounts and spaces, reads business and explicitly transfers responsibility',async({page})=>{
 const pool=new pg.Pool({connectionString:config.databaseUrl});await migrateDatabase(pool);
 await pool.query('TRUNCATE feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, analyses, probe_control, platform_accounts, platform_memberships, platform_spaces, platform_audit, platform_initialization');
 const bootstrapAdmin={id:'admin',username:'admin',name:'平台管理员',password:'synthetic-admin-password'};
 let app=await createApp({...dayConfig,managedIdentity:true,bootstrapAdmin},daySource);
 try{
  await actionFixture(app);
  await app.close();app=await createApp({...dayConfig,managedIdentity:true,bootstrapAdmin},daySource);
  const address=await app.listen({port:0,host:'127.0.0.1'});await page.goto(address);
  await page.getByLabel('账号',{exact:true}).fill('admin');await page.getByLabel('密码',{exact:true}).fill(bootstrapAdmin.password);await page.getByRole('button',{name:'登录',exact:true}).click();
  await expect(page.locator('.profile')).toContainText('超级管理员');await expect(page.getByRole('button',{name:'同步反馈',exact:true})).toBeDisabled();
  await page.getByRole('button',{name:'平台管理',exact:true}).click();
  await page.getByLabel('账号',{exact:true}).fill('replacement');await page.getByLabel('姓名',{exact:true}).fill('接收人');await page.getByLabel('初始密码',{exact:true}).fill('synthetic-replacement-password');await page.getByRole('button',{name:'创建账号',exact:true}).click();
  await expect(page.getByRole('button',{name:'停用 replacement',exact:true})).toBeVisible();
  await page.getByText('管理审计（最近 500 条）',{exact:true}).click();
  const accountAudit=page.locator('details li').filter({hasText:'create-account'});
  await expect(accountAudit).toBeVisible();
  await expect(accountAudit).not.toContainText('Invalid Date');
  await expect(accountAudit).toContainText(/\d{4}/);
  await page.getByLabel('管理空间',{exact:true}).selectOption('default');await page.getByLabel('成员',{exact:true}).selectOption({label:'接收人（replacement）'});await page.getByLabel('成员角色',{exact:true}).selectOption('technical');await page.getByRole('button',{name:'保存成员角色',exact:true}).click();
  await page.getByLabel('空间标识',{exact:true}).fill('second');await page.getByLabel('空间名称',{exact:true}).fill('第二产品');await page.getByRole('button',{name:'创建空间',exact:true}).click();
  await expect(page.getByLabel('管理空间',{exact:true}).locator('option[value=second]')).toHaveCount(1);await page.reload();await page.getByRole('button',{name:'平台管理',exact:true}).click();
  const handover=page.locator('form').filter({hasText:'补充登录提示'});await handover.getByLabel('接收人',{exact:true}).selectOption({label:'接收人（replacement）'});await handover.getByLabel('交接原因',{exact:true}).fill('原负责人调岗');await handover.getByRole('button',{name:'转交责任',exact:true}).click();
  await expect(handover).toContainText('当前：接收人');
  await page.reload();await page.getByLabel('当前空间',{exact:true}).selectOption('second');await expect(page.getByLabel('当前空间',{exact:true})).toHaveValue('second');await expect(page.getByRole('heading',{name:'反馈收件箱',exact:true})).toBeVisible();
  await page.getByLabel('当前空间',{exact:true}).selectOption('default');await page.getByRole('button',{name:'平台管理',exact:true}).click();
  const disabled=page.waitForResponse(r=>r.request().method()==='POST'&&/\/api\/admin\/accounts\/[^/]+$/.test(r.url()));
  await page.getByRole('button',{name:'停用 replacement',exact:true}).click();await page.getByRole('dialog',{name:'停用账号',exact:true}).getByRole('button',{name:'确认变更',exact:true}).click();expect((await disabled).status()).toBe(200);await expect(page.getByRole('button',{name:'停用 replacement',exact:true})).toHaveCount(0);
  const rejected=await page.request.post(`${address}/api/login`,{headers:writeHeaders,data:{username:'replacement',password:'synthetic-replacement-password'}});expect(rejected.status()).toBe(401);
  await page.screenshot({path:'test-results/screenshots/admin-management.png',fullPage:true});
  await page.setViewportSize({width:390,height:844});await expect(page.getByRole('navigation',{name:'移动工作区'}).getByRole('button',{name:'平台管理',exact:true})).toBeVisible();
 }finally{await page.close();await app.close();await pool.end();}
});
