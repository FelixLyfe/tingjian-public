import { switchTo, loginAs } from './role-helpers';
import { randomUUID } from 'node:crypto';
import { test,expect } from '@playwright/test';
import pg from 'pg';
import { createApp } from '../../server/app';
import { migrateDatabase } from '../../server/database';
import { config,credentials,writeHeaders } from '../helpers';

test('open drafts reject newer versions, lost create responses do not duplicate actions, and revoked evidence clears drafts',async({page})=>{
  test.setTimeout(35000);
  let themePage:import('@playwright/test').Page|undefined;
  const pool=new pg.Pool({connectionString:config.databaseUrl});await migrateDatabase(pool);await pool.query('TRUNCATE feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, analyses, probe_control');
  const app=await createApp(config,{mode:'synthetic',async *read(){yield {recordId:'race-fixture',kind:'complaint',content:'登录失败，请处理。',category:'其他',sourceStatus:null,occurredAt:1000,updatedAt:1000};}});
  try{
    const login=await app.inject({method:'POST',url:'/api/login',headers:writeHeaders,payload:credentials});const headers={...writeHeaders,cookie:login.cookies.map(c=>`${c.name}=${c.value}`).join('; ')};
    const tl=await app.inject({method:'POST',url:'/api/login',headers:writeHeaders,payload:{username:config.accounts[2].username,password:config.accounts[2].password}});
    const technical={...writeHeaders,cookie:tl.cookies.map(c=>`${c.name}=${c.value}`).join('; ')};
    async function post(url:string,payload:object){const res=await app.inject({method:'POST',url,headers:url.endsWith('/transition')?technical:headers,payload});expect(res.statusCode).toBe(200);return res.json();}
    await post('/api/sync',{});const feedback=(await app.inject({url:'/api/feedback',headers})).json().items[0];
    const demand={id:randomUUID(),text:'登录失败',evidence:'登录失败',category:'账号与隐私',severity:'P2',owner:'demo-product',notes:'初始备注'};
    await post(`/api/feedback/${feedback.id}/governance`,{operationId:randomUUID(),revision:1,version:0,reason:'',demand});
    const theme=await post('/api/themes',{operationId:randomUUID(),feedbackId:feedback.id,revision:1,title:'登录可用性',hypothesis:'登录流程存在阻断',owner:'demo-product',confirmed:true});
    const base=await app.listen({port:0,host:'127.0.0.1'});await page.goto(base);await page.getByLabel('账号').fill(credentials.username);await page.getByLabel('密码').fill(credentials.password);await page.getByRole('button',{name:'登录',exact:true}).click();
    await page.getByRole('tab',{name:/待归因/}).click();
    await page.locator('.feedback-row').first().click();
    await page.getByRole('button',{name:'编辑诉求 1',exact:true}).click();
    await post(`/api/feedback/${feedback.id}/governance`,{operationId:randomUUID(),revision:1,version:1,reason:'',demand:{...demand,notes:'另一窗口已保存'}});
    await expect(page.locator('section[aria-label="人工诉求处理"] > .demand-card')).toContainText('另一窗口已保存',{timeout:6000});
    await page.getByLabel('诉求表述',{exact:true}).fill('需要登录帮助');await page.getByRole('button',{name:'保存诉求',exact:true}).click();await expect(page.getByRole('alert')).toContainText('记录已更新');
    expect((await app.inject({url:`/api/feedback/${feedback.id}/governance`,headers})).json().demands[0].notes).toBe('另一窗口已保存');
    page.once('dialog',d=>d.accept());await page.getByRole('button',{name:'取消',exact:true}).click();
    await page.getByRole('navigation',{name:'工作区',exact:true}).getByRole('button',{name:'改进项',exact:true}).click();await page.getByRole('button',{name:'新建改进项',exact:true}).click();await page.getByRole('checkbox',{name:'登录可用性',exact:true}).check();
    await page.getByLabel('改进项标题',{exact:true}).fill('补充登录提示');await page.getByLabel('行动说明',{exact:true}).fill('登录失败，请处理。');await page.getByLabel('改进负责人',{exact:true}).selectOption('demo-executor');await page.getByLabel('计划开始时间',{exact:true}).fill('2026-09-10T08:00');await page.getByLabel('预计生效时间',{exact:true}).fill('2026-09-11T08:00');await page.getByLabel('计划验证方式',{exact:true}).fill('检查提示');
    let lost=false;await page.route('**/api/improvements',async route=>{if(route.request().method()==='POST'&&!lost){lost=true;await route.fetch();await route.abort('failed');}else await route.continue();});
    await page.getByRole('button',{name:'保存改进计划',exact:true}).click();await expect(page.getByRole('alert')).toBeVisible();await page.getByRole('button',{name:'保存改进计划',exact:true}).click();await expect(page.locator('.object-detail')).toContainText('计划中');
    const actions=(await app.inject({url:'/api/improvements',headers})).json();expect(actions).toHaveLength(1);const action=actions[0];
    await switchTo(page,config.accounts[2]);await page.getByRole('navigation',{name:'工作区',exact:true}).getByRole('button',{name:'改进项',exact:true}).click();await page.getByRole('button',{name:/补充登录提示.*计划中/}).click();
    await page.getByRole('button',{name:'变更计划',exact:true}).click();await post(`/api/improvements/${action.id}/transition`,{operationId:randomUUID(),version:1,action:'edit-plan',plannedStart:Date.parse('2026-09-12T08:00:00+08:00'),expectedAt:Date.parse('2026-09-13T08:00:00+08:00'),reason:'另一窗口更新计划'});
    await expect(page.locator('.object-detail')).toContainText('2026/9/12',{timeout:6000});await page.getByLabel('计划开始时间',{exact:true}).fill('2026-09-14T08:00');await page.getByLabel('预计生效时间',{exact:true}).fill('2026-09-15T08:00');await page.getByLabel('计划变更原因',{exact:true}).fill('旧窗口草稿');await page.getByRole('button',{name:'保存修改',exact:true}).click();await expect(page.getByRole('alert')).toContainText('版本或依据已变化');
    themePage=await page.context().browser()!.newPage();await themePage.goto(base);await loginAs(themePage,credentials);await themePage.getByRole('navigation',{name:'工作区',exact:true}).getByRole('button',{name:'问题主题',exact:true}).click();await themePage.getByRole('button',{name:'新建主题',exact:true}).click();await themePage.getByLabel('主题标题',{exact:true}).fill('登录失败，请处理。');
    await app.inject({method:'DELETE',url:`/api/feedback/${feedback.id}`,headers,payload:{confirmation:'清除此反馈',revision:1}});
    await expect(page.getByLabel('计划变更原因',{exact:true})).toHaveCount(0,{timeout:6000});await expect(page.locator('.objects-workspace')).not.toContainText('登录失败，请处理。');
    await expect(themePage.getByLabel('主题标题',{exact:true})).toHaveCount(0,{timeout:6000});await expect(themePage.locator('.objects-workspace')).not.toContainText('登录失败，请处理。');
    expect((await app.inject({url:`/api/themes/${theme.id}`,headers})).statusCode).toBe(404);
  }finally{await themePage?.close();await page.close();await app.close();await pool.end();}
});
