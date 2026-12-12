import { test, expect } from '@playwright/test';
import pg from 'pg';
import { createApp } from '../../server/app';
import { migrateDatabase } from '../../server/database';
import { config, credentials } from '../helpers';

test('search and status filters keep current results; mobile returns to its focused row', async ({ page }) => {
  const pool = new pg.Pool({ connectionString: config.databaseUrl });
  await migrateDatabase(pool); await pool.query('TRUNCATE feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, analyses');
  const app = await createApp(config, { mode: 'synthetic', async *read() {
    for (const [index, content] of ['审核结果缺少原因说明', '支付失败需要重试提示', '审核进度建议及时通知'].entries()) yield { recordId: String(index), kind: 'suggestion', content, category: '功能建议', sourceStatus: null, occurredAt: 1000 - index, updatedAt: 1000 };
  } });
  const address = await app.listen({ port: 0, host: '127.0.0.1' });
  try {
    await page.goto(address);
    await page.getByLabel('账号').fill(credentials.username); await page.getByLabel('密码').fill(credentials.password);
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await page.getByRole('button', { name: '同步反馈', exact: true }).click();
    await expect(page.getByRole('tab', { name: '全部反馈' })).toHaveCount(0);
    await expect(page.getByRole('tab', { name: '待处理' })).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('blockquote')).toContainText('审核结果');
    await page.getByRole('searchbox', { name: '搜索反馈' }).fill('审核');
    await expect(page.locator('.feedback-row')).toHaveCount(2);
    await page.getByRole('tab', { name: '待处理' }).click();
    await expect(page.locator('.feedback-row')).toHaveCount(2);
    await expect(page.locator('blockquote')).toContainText('审核结果');
    await page.getByRole('tab', { name: '已归因' }).click();
    await expect(page.getByRole('heading', { name: '没有匹配的反馈' })).toBeVisible();
    await page.getByRole('tab', { name: '待处理' }).click();
    await page.screenshot({ path: 'test-results/screenshots/day-three/regression-regression-search-desktop.png', fullPage: true });
    // Hold an older detail response while the user selects another record.
    let release!: () => void; let entered!: () => void; let delivered!: () => void;
    const delivery = new Promise<void>(resolve => { delivered = resolve; });
    const waiting = new Promise<void>(resolve => { entered = resolve; });
    const paused = new Promise<void>(resolve => { release = resolve; });
    await page.route('**/api/feedback/*', async route => {
      const response = await route.fetch(); const body = await response.json();
      if (body.recordId === '2') { entered(); await paused; }
      await route.fulfill({ response });
      if (body.recordId === '2') delivered();
    });
    await page.locator('.feedback-row').filter({ hasText: '审核进度' }).click(); await waiting;
    await page.locator('.feedback-row').filter({ hasText: '审核结果' }).click();
    await expect(page.locator('blockquote')).toContainText('审核结果'); release(); await delivery;
    await page.evaluate(() => new Promise(requestAnimationFrame));
    await expect(page.locator('blockquote')).toContainText('审核结果');
    await page.unroute('**/api/feedback/*');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('button', { name: '返回反馈列表' }).click();
    await expect(page.locator('.feedback-row').filter({ hasText: '审核结果' })).toBeFocused();
    await page.screenshot({ path: 'test-results/screenshots/day-three/regression-regression-search-mobile-list.png', fullPage: true });
    await page.locator('.feedback-row').filter({ hasText: '审核进度' }).click();
    await expect(page.getByRole('button', { name: '返回反馈列表' })).toBeFocused();
    await expect(page.locator('blockquote')).toContainText('审核进度');
    await page.screenshot({ path: 'test-results/screenshots/day-three/regression-regression-search-mobile-detail.png', fullPage: true });
    await page.getByRole('button', { name: '返回反馈列表' }).click();
    await expect(page.getByRole('searchbox', { name: '搜索反馈' })).toHaveValue('审核');
    await expect(page.locator('.feedback-row')).toHaveCount(2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    // Delay the old search until the new search has rendered.
    let releaseSearch!: () => void; let searchEntered!: () => void; let searchDelivered!: () => void;
    const searchDelivery = new Promise<void>(resolve => { searchDelivered = resolve; });
    const searchWaiting = new Promise<void>(resolve => { searchEntered = resolve; });
    const searchPaused = new Promise<void>(resolve => { releaseSearch = resolve; });
    await page.route('**/api/feedback?*', async route => {
      const response = await route.fetch();
      if (new URL(route.request().url()).searchParams.get('q') === '支付') { searchEntered(); await searchPaused; }
      await route.fulfill({ response });
      if (new URL(route.request().url()).searchParams.get('q') === '支付') searchDelivered();
    });
    await page.getByRole('searchbox', { name: '搜索反馈' }).fill('支付'); await searchWaiting;
    const reviewed = page.waitForResponse(response => response.url().includes('/api/feedback?') && new URL(response.url()).searchParams.get('q') === '审核');
    await page.getByRole('searchbox', { name: '搜索反馈' }).fill('审核');
    await reviewed;
    await expect(page.locator('.feedback-row')).toHaveCount(2);
    await expect(page.locator('.feedback-list')).toContainText('审核进度');
    await expect(page.locator('.feedback-list')).not.toContainText('支付失败');
    releaseSearch(); await searchDelivery;
    await page.evaluate(() => new Promise(requestAnimationFrame));
    await expect(page.locator('.feedback-row')).toHaveCount(2);
    await expect(page.locator('.feedback-list')).not.toContainText('支付失败');
    await expect(page.locator('blockquote')).toContainText('审核进度');
  } finally { await page.close(); await app.close(); await pool.end(); }
});
