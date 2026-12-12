import { test, expect } from '@playwright/test';
import pg from 'pg';
import { createApp } from '../../server/app';
import { migrateDatabase } from '../../server/database';
import { config, credentials } from '../helpers';

for (const width of [1280, 390]) test(`sync results stay accessible without a persistent banner at ${width}px`, async ({ page }) => {
  const pool = new pg.Pool({ connectionString: config.databaseUrl });
  await migrateDatabase(pool);
  await pool.query('TRUNCATE feedback,source_state,deleted_feedback,feedback_governance,themes,improvements,analyses');
  let partial = false;
  const app = await createApp(config, { mode: 'synthetic', async *read() {
    yield { recordId: 'sync-status', kind: 'suggestion', content: '审核进度需要说明', category: '其他', sourceStatus: null, occurredAt: 1000, updatedAt: 1000 };
    if (partial) throw Error('Synthetic source interruption');
  } });
  try {
    await page.setViewportSize({ width, height: 844 });
    await page.goto(await app.listen({ port: 0, host: '127.0.0.1' }));
    await page.getByLabel('账号').fill(credentials.username); await page.getByLabel('密码').fill(credentials.password);
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await page.getByRole('button', { name: '同步反馈', exact: true }).click();
    const summary = page.locator('.sync-status summary');
    await expect(summary).toContainText('同步完成');
    await expect(page.locator('.sync-toast')).toContainText('新增 1 条，更新 0 条');
    await expect(page.locator('.sync-status-panel')).toBeHidden();
    await expect(page.locator('.sync-message')).toHaveCount(0);
    await expect(page.locator('.sync-toast')).toBeHidden({ timeout: 7000 });
    await page.reload();
    await expect(summary).toContainText('同步完成');
    await expect(page.locator('.sync-toast')).toBeHidden();
    await summary.focus(); await page.keyboard.press('Enter');
    await expect(page.locator('.sync-counts')).toContainText('新增1');
    await page.keyboard.press('Escape'); await expect(summary).toBeFocused();
    await expect(page.locator('.sync-status-panel')).toBeHidden();

    await page.route('**/api/sync', route => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ message: '来源暂时不可用，请重试' }) }));
    await page.getByRole('button', { name: '同步反馈', exact: true }).click();
    await expect(summary).toContainText('同步失败');
    await page.getByRole('searchbox', { name: '搜索反馈' }).fill('审核');
    await expect(page.locator('.feedback-row')).toHaveCount(1);
    await summary.click();
    await expect(page.locator('.sync-status-panel')).toContainText('来源暂时不可用，请重试');
    await expect(page.locator('.sync-toast')).toBeHidden();
    await page.unroute('**/api/sync'); partial = true;
    await page.getByRole('button', { name: '重试同步', exact: true }).click();
    await expect(summary).toContainText('部分同步失败');
    await expect(page.locator('.sync-status-panel')).toContainText('来源读取或分页检查失败');
    await page.reload(); await expect(summary).toContainText('部分同步失败');
    await summary.click();
    await page.screenshot({ path: `test-results/screenshots/sync-status-${width}.png`, fullPage: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    const bounds = await page.locator('.sync-status-panel').boundingBox();
    expect(bounds!.x).toBeGreaterThanOrEqual(0); expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
    partial = false;
    await page.getByRole('button', { name: '重试同步', exact: true }).click();
    await expect(summary).toContainText('同步完成');
    await expect(page.getByRole('button', { name: '重试同步', exact: true })).toHaveCount(0);
  } finally { await page.close(); await app.close(); await pool.end(); }
});
