import { test, expect } from '@playwright/test';
import pg from 'pg';
import { createApp } from '../../server/app';
import { migrateDatabase } from '../../server/database';
import { config, credentials } from '../helpers';

test('kind filter narrows the inbox and its status counts', async ({ page }) => {
  const pool = new pg.Pool({ connectionString: config.databaseUrl });
  await migrateDatabase(pool);
  await pool.query('TRUNCATE feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, analyses');
  const app = await createApp(config, { mode: 'synthetic', async *read() {
    yield { recordId: 'c-new', kind: 'complaint', content: '审核失败，退款未到账。', category: '其他', sourceStatus: 'PENDING', occurredAt: 3000, updatedAt: 3000 };
    yield { recordId: 's-mid', kind: 'suggestion', content: '希望补充审核说明。', category: '功能建议', sourceStatus: 'PENDING', occurredAt: 2000, updatedAt: 2000 };
    yield { recordId: 'c-old', kind: 'complaint', content: '登录后页面空白。', category: '其他', sourceStatus: 'PENDING', occurredAt: 1000, updatedAt: 1000 };
  } });
  const address = await app.listen({ port: 0, host: '127.0.0.1' });
  try {
    await page.goto(address);
    await page.getByLabel('账号').fill(credentials.username);
    await page.getByLabel('密码').fill(credentials.password);
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await page.getByRole('button', { name: '同步反馈', exact: true }).click();
    await expect(page.getByRole('group', { name: '反馈类型' })).toBeVisible();
    await expect(page.getByRole('radio', { name: '全部' })).toBeChecked();
    await expect(page.locator('.feedback-row')).toHaveCount(3);
    await expect(page.getByRole('tab', { name: '待处理 3' })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('heading', { name: '反馈收件箱' }).locator('xpath=..')).toContainText('全部 3 条');

    await page.getByRole('radio', { name: '投诉' }).check();
    await expect(page.locator('.feedback-row')).toHaveCount(2);
    await expect(page.locator('.feedback-row').first()).toContainText('投诉');
    await expect(page.locator('.feedback-list')).not.toContainText('希望补充');
    await expect(page.getByRole('tab', { name: '待处理 2' })).toBeVisible();
    await expect(page.getByRole('heading', { name: '反馈收件箱' }).locator('xpath=..')).toContainText('全部 2 条');
    await expect(page.locator('blockquote')).toContainText('审核失败');
    await page.screenshot({ path: 'test-results/screenshots/kind-filter/desktop.png', fullPage: true });

    await page.getByRole('radio', { name: '建议' }).check();
    await expect(page.locator('.feedback-row')).toHaveCount(1);
    await expect(page.locator('.feedback-row')).toContainText('建议');
    await expect(page.getByRole('tab', { name: '待处理 1' })).toBeVisible();
    await page.getByRole('tab', { name: '已归因 0' }).click();
    await expect(page.getByRole('heading', { name: '没有匹配的反馈' })).toBeVisible();
    await expect(page.getByText('请调整关键词、类型或状态。')).toBeVisible();
    await page.getByRole('tab', { name: '待处理 1' }).click();
    await page.getByRole('button', { name: /希望补充/ }).click();
    await expect(page.locator('blockquote')).toContainText('希望补充');

    await page.getByRole('radio', { name: '全部' }).check();
    await expect(page.getByRole('tab', { name: '待处理 3' })).toBeVisible();
    await expect(page.locator('.slice-tools')).toContainText('第 1–3 条，共 3 条');
    await expect(page.locator('.slice-tools')).toContainText('最近发生优先');
    await expect(page.getByRole('button', { name: '更早' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '更新' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '上一页' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '下一页' })).toHaveCount(0);
    await expect(page.locator('.feedback-list')).not.toContainText('最近发生优先');

    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('button', { name: '返回反馈列表' }).click();
    await expect(page.getByRole('radio', { name: '全部' })).toBeChecked();
    await page.getByRole('radio', { name: '投诉' }).check();
    await expect(page.locator('.feedback-row')).toHaveCount(2);
    await page.locator('.feedback-row').first().click();
    await expect(page.getByRole('group', { name: '反馈类型' })).toBeHidden();
    await page.screenshot({ path: 'test-results/screenshots/kind-filter/mobile-detail.png', fullPage: true });
    await page.getByRole('button', { name: '返回反馈列表' }).click();
    await expect(page.getByRole('radio', { name: '投诉' })).toBeChecked();
    await expect(page.locator('.feedback-row')).toHaveCount(2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: 'test-results/screenshots/kind-filter/mobile-list.png', fullPage: true });
  } finally { await page.close(); await app.close(); await pool.end(); }
});
