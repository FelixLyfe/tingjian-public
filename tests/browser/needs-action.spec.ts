import { switchTo } from './role-helpers';
import { expect, test } from '@playwright/test';
import pg from 'pg';
import { createApp } from '../../server/app';
import { migrateDatabase } from '../../server/database';
import { config, credentials } from '../helpers';

test('action cue marks only the current actor\'s available step', async ({ page }) => {
  test.setTimeout(60_000);
  const pool = new pg.Pool({ connectionString: config.databaseUrl });
  await migrateDatabase(pool);
  await pool.query('TRUNCATE feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, analyses');
  const app = await createApp(config, { mode: 'synthetic', async *read() { yield { recordId: 'cue-browser', kind: 'complaint', content: '登录失败，退款未到账。', category: '其他', sourceStatus: null, occurredAt: 1000, updatedAt: 1000 }; } });
  const address = await app.listen({ port: 0, host: '127.0.0.1' });
  try {
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto(address);
    await page.getByLabel('账号').fill(credentials.username);
    await page.getByLabel('密码').fill(credentials.password);
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await page.getByRole('button', { name: '同步反馈', exact: true }).click();
    const identify = page.getByRole('button', { name: '识别新诉求', exact: true });
    await expect(identify.locator('xpath=..')).toHaveClass(/needs-action/);
    await expect(page.locator('.feedback-row.needs-action')).toHaveCount(0);

    await identify.click();
    await page.getByLabel('诉求表述', { exact: true }).fill('登录失败');
    await page.getByLabel('正文依据', { exact: true }).fill('登录失败');
    await page.getByRole('button', { name: '保存诉求', exact: true }).click();
    const card = page.getByRole('region', { name: '人工诉求处理', exact: true }).locator(':scope > .demand-card');
    await expect(card).toHaveClass(/needs-action/);
    await expect(card).toContainText('待处理');
    await expect(identify.locator('xpath=..')).not.toHaveClass(/needs-action/);
    await expect(page.locator('.feedback-row.needs-action')).toHaveCount(0);

    await page.getByRole('button', { name: '编辑诉求 1', exact: true }).click();
    await page.getByLabel('人工分类', { exact: true }).selectOption('账号与隐私');
    await page.getByLabel('严重级别', { exact: true }).selectOption('P1');
    await page.getByLabel('诉求负责人', { exact: true }).selectOption('demo-triage');
    await page.getByRole('button', { name: '保存诉求', exact: true }).click();
    await page.getByRole('tab', { name: '待归因 1', exact: true }).click();
    await page.locator('.feedback-row').click();
    await expect(card).toContainText('待归因');
    await expect(card).toHaveClass(/needs-action/);

    await page.getByRole('button', { name: '关联主题 1', exact: true }).click();
    await page.getByRole('button', { name: '新建主题', exact: true }).click();
    await page.getByLabel('主题标题', { exact: true }).fill('登录可用性');
    await page.getByLabel('问题假设', { exact: true }).fill('登录流程存在阻断');
    await page.getByLabel('主题负责人', { exact: true }).selectOption('demo-product');
    await page.getByRole('button', { name: '新建主题并设为主归因', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.getByRole('tab', { name: '已归因 1', exact: true }).click();
    await page.locator('.feedback-row').click();
    await expect(card).toContainText('已归因');
    await expect(card).not.toHaveClass(/needs-action/);

    await page.getByRole('navigation', { name: '工作区', exact: true }).getByRole('button', { name: '问题主题', exact: true }).click();
    const themeRow = page.locator('.object-button').filter({ hasText: '登录可用性' });
    await expect(themeRow).not.toHaveClass(/needs-action/);
    await themeRow.click();
    await expect(page.getByText('关联改进项开始执行后自动转为处理中', { exact: true })).toBeVisible();

    await page.getByRole('button', { name: '新建改进项', exact: true }).click();
    await page.getByLabel('改进项标题', { exact: true }).fill('补充登录失败提示');
    await page.getByLabel('行动说明', { exact: true }).fill('为登录失败补充可操作提示');
    await page.getByLabel('改进负责人', { exact: true }).selectOption('demo-executor');
    await page.getByLabel('计划开始时间', { exact: true }).fill('2026-09-10T08:00');
    await page.getByLabel('预计生效时间', { exact: true }).fill('2026-09-11T08:00');
    await page.getByLabel('计划验证方式', { exact: true }).fill('合成登录场景核对提示');
    await page.getByRole('button', { name: '保存改进计划', exact: true }).click();
    const improvementRow = page.locator('.object-button').filter({ hasText: '补充登录失败提示' });
    await expect(improvementRow).not.toHaveClass(/needs-action/);

    await switchTo(page, config.accounts[2]);
    await page.getByRole('navigation', { name: '工作区', exact: true }).getByRole('button', { name: '改进项', exact: true }).click();
    await expect(improvementRow).toHaveClass(/needs-action/);
    await expect(improvementRow).not.toHaveClass(/selected/);
    const idleBackground = await improvementRow.evaluate(element => getComputedStyle(element).backgroundColor);
    expect(idleBackground).toBe('rgb(231, 245, 241)');
    await improvementRow.click();
    await expect(improvementRow).toHaveClass(/selected/);
    await expect(improvementRow).toHaveClass(/needs-action/);
    const selectedBackground = await improvementRow.evaluate(element => getComputedStyle(element).backgroundColor);
    expect(selectedBackground).toBe('rgb(237, 245, 248)');
    const confirm = page.getByRole('button', { name: '确认责任与计划', exact: true });
    await expect(confirm.locator('xpath=..')).toHaveClass(/needs-action/);
    await expect(page.getByRole('button', { name: '变更计划', exact: true }).locator('xpath=..')).not.toHaveClass(/needs-action/);
    const shadow = await confirm.locator('xpath=..').evaluate(element => getComputedStyle(element).boxShadow);
    expect(shadow).toContain('rgb(20, 102, 95)');
    page.once('dialog', dialog => dialog.accept());
    await confirm.click();
    await expect(improvementRow).toContainText('执行中');

    await switchTo(page, config.accounts[0]);
    await page.getByRole('navigation', { name: '工作区', exact: true }).getByRole('button', { name: '问题主题', exact: true }).click();
    await expect(themeRow).toContainText('处理中');
    await themeRow.click();
    await expect(themeRow).not.toHaveClass(/needs-action/);
    await expect(page.getByRole('button', { name: '安排主题验证', exact: true }).locator('xpath=..')).not.toHaveClass(/needs-action/);

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByRole('button', { name: '安排主题验证', exact: true }).locator('xpath=..')).not.toHaveClass(/needs-action/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  } finally {
    await page.close();
    app.server.closeAllConnections();
    await app.close();
    await pool.end();
  }
});
