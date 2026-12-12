import { switchTo } from './role-helpers';
import { randomUUID } from 'node:crypto';
import { test, expect } from '@playwright/test';
import pg from 'pg';
import { createApp } from '../../server/app';
import { migrateDatabase } from '../../server/database';
import { config } from '../helpers';
import { dayConfig, daySource, actionFixture, accounts, sign } from '../day-three-helpers';

test('new and plan dialogs protect drafts and preserve saved action state', async ({ page }) => {
  const pool = new pg.Pool({ connectionString: config.databaseUrl });
  await migrateDatabase(pool);
  await pool.query('TRUNCATE feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, analyses, probe_control');
  const app = await createApp(dayConfig, daySource);
  try {
    const f = await actionFixture(app);
    await page.goto(await app.listen({ port: 0, host: '127.0.0.1' }));
    await page.getByLabel('账号').fill(accounts[0].username);
    await page.getByLabel('密码').fill(accounts[0].password);
    await page.getByRole('button', { name: '登录', exact: true }).click();
    const navigation = page.getByRole('navigation', { name: '工作区', exact: true });
    await navigation.getByRole('button', { name: '改进项', exact: true }).click();
    await page.getByRole('button', { name: /补充登录提示.*执行中/ }).click();
    await page.getByRole('button', { name: '新建改进项', exact: true }).click();
    await page.getByLabel('改进项标题', { exact: true }).fill('尚未保存的新计划');
    await expect(page.getByRole('dialog', { name: '新建改进项', exact: true })).toBeVisible();
    let confirmations = 0;
    const dismiss = async (dialog: import('@playwright/test').Dialog) => { confirmations++; await dialog.dismiss(); };
    page.on('dialog', dismiss);
    await page.keyboard.press('Escape');
    expect(confirmations).toBe(1);
    await expect(page.getByLabel('改进项标题', { exact: true })).toHaveValue('尚未保存的新计划');
    page.off('dialog', dismiss);
    page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: '取消', exact: true }).click();

    // The modal prevents concurrent editing; cancelling a new draft leaves the saved plan intact.
    await switchTo(page,accounts[1]);
    await navigation.getByRole('button',{name:'改进项',exact:true}).click();
    await page.getByRole('button',{name:/补充登录提示.*执行中/}).click();
    const planTrigger=page.getByRole('button', {name:'变更计划',exact:true});
    await planTrigger.click();
    const planDialog=page.getByRole('dialog',{name:'变更计划',exact:true});
    await expect(planDialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(planTrigger).toBeFocused();
    await planTrigger.click();
    await page.getByLabel('计划变更原因', { exact: true }).fill('尚未保存的计划调整');
    page.on('dialog', dismiss);
    await page.keyboard.press('Escape');
    expect(confirmations).toBe(2);
    await expect(page.getByLabel('计划变更原因', { exact: true })).toHaveValue('尚未保存的计划调整');
    page.off('dialog', dismiss);
    expect((await app.inject({ url: `/api/improvements/${f.item.id}`, headers: f.product })).json().version).toBe(2);
    await page.getByLabel('计划开始时间', { exact: true }).fill('2026-09-12T08:00');
    await page.getByLabel('预计生效时间', { exact: true }).fill('2026-09-13T08:00');
    await page.getByRole('button', { name: '保存修改', exact: true }).click();
    await expect(page.getByLabel('计划变更原因', { exact: true })).toHaveCount(0);
    const actions=(await app.inject({url:'/api/improvements',headers:f.product})).json();
    expect(actions).toHaveLength(1);
    expect(actions.find((item:{id:string})=>item.id===f.item.id)).toMatchObject({version:3});

  } finally { await page.close(); await app.close(); await pool.end(); }
});


for (const scenario of [{ status: '计划中', width: 1280, height: 720 }, { status: '执行中', width: 390, height: 844 }]) {
 test(`recheck restores ${scenario.status} without requiring release facts or a verifier`, async ({ page }, testInfo) => {
  const pool = new pg.Pool({ connectionString: config.databaseUrl });
  await migrateDatabase(pool);
  await pool.query('TRUNCATE feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, analyses, probe_control');
  let corrected = false;
  const app = await createApp({ ...dayConfig, accounts: accounts.slice(0, 2) }, { ...daySource, async *read() { yield { recordId: 'review-plan', kind: 'complaint', content: corrected ? '需要登录帮助。' : '登录失败。', category: '其他', sourceStatus: null, occurredAt: 1000, updatedAt: corrected ? 2000 : 1000 }; } });
  try {
   const product = await sign(app, 0), executor = await sign(app, 1);
   async function post(url: string, payload: object, headers = product) { const result = await app.inject({ method: 'POST', url, headers, payload }); expect(result.statusCode).toBe(200); return result.json(); }
   await post('/api/sync', {});
   const feedback = (await app.inject({ url: '/api/feedback', headers: product })).json().items[0];
   const theme = await post('/api/themes', { operationId: randomUUID(), feedbackId: feedback.id, revision: 1, title: '登录问题', hypothesis: '需要登录说明', owner: 'demo-product', confirmed: true });
   const item = await post('/api/improvements', { operationId: randomUUID(), themes: [{ id: theme.id, version: 1 }], title: '登录提示计划', description: '核对登录提示', owner: 'demo-executor', plannedStart: 1000, expectedAt: 2000, verification: '未来核对提示' });
   if (scenario.status === '执行中') await post(`/api/improvements/${item.id}/transition`, { operationId: randomUUID(), version: 1, action: 'confirm-plan', accepted: true }, executor);
   corrected = true; await post('/api/sync', {});
   // Starting execution advances the linked theme once before the source correction.
   const revised = (await app.inject({ url: `/api/themes/${theme.id}`, headers: product })).json();
   expect(revised.version).toBe(scenario.status === '执行中' ? 3 : 2);
   await post(`/api/themes/${theme.id}/recheck`, { operationId: randomUUID(), version: revised.version, feedbackId: feedback.id, revision: 2, title: '登录帮助', hypothesis: '需要帮助入口', evidence: '需要登录帮助', reason: '按新事实重新核对' });
   await page.setViewportSize({ width: scenario.width, height: scenario.height });
   await page.goto(await app.listen({ port: 0, host: '127.0.0.1' }));
   await page.getByLabel('账号').fill(accounts[1].username);
   await page.getByLabel('密码').fill(accounts[1].password);
   await page.getByRole('button', { name: '登录', exact: true }).click();
   await page.getByRole('navigation', { name: scenario.width === 390 ? '移动工作区' : '工作区', exact: true }).getByRole('button', { name: '改进项', exact: true }).click();
   await page.getByRole('button', { name: /改进项（依据变更，待复核）/ }).click();
   await page.getByRole('button', { name: '重新核对改进项', exact: true }).click();
   await page.getByLabel('改进项标题', { exact: true }).fill('提供登录帮助入口');
   await page.getByLabel('行动说明', { exact: true }).fill('按当前反馈调整尚未生效的行动');
   await page.getByLabel('行动重核原因', { exact: true }).fill('原反馈已更正');
   await page.getByLabel('计划验证方式', { exact: true }).fill('执行后核对帮助入口');
   await expect(page.getByLabel('本轮生效版本', { exact: true })).toHaveCount(0);
   await expect(page.getByLabel('改进验证人', { exact: true })).toHaveCount(0);
   await page.screenshot({ path: testInfo.outputPath('recheck-form.png'), fullPage: true });
   await page.getByRole('button', { name: '保存行动重核', exact: true }).click();
   await expect(page.getByLabel('改进项标题', { exact: true })).toHaveCount(0);
   await expect(page.getByRole('heading', { name: '提供登录帮助入口', exact: true })).toBeVisible();
   const current = (await app.inject({ url: `/api/improvements/${item.id}`, headers: executor })).json();
   expect(current).toMatchObject({ status: scenario.status, evidenceInsufficient: false, releasedAt: null, releaseVersion: '', executorId: scenario.status === '计划中' ? null : 'demo-executor' });
   await expect(page.getByRole('button', { name: '安排改进验证', exact: true })).toHaveCount(scenario.status === '执行中' ? 1 : 0);
   expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
   if (scenario.status === '计划中') { page.once('dialog', d => d.accept()); await page.getByRole('button', { name: '确认责任与计划', exact: true }).click(); await expect(page.locator('.object-detail > .tag')).toHaveText('执行中'); }
  } finally { await page.close(); await app.close(); await pool.end(); }
 });
}
