import { test, expect } from '@playwright/test';
import pg from 'pg';
import { createApp } from '../../server/app';
import { migrateDatabase } from '../../server/database';
import { config, credentials } from '../helpers';
let app: Awaited<ReturnType<typeof createApp>>;
let pool: pg.Pool;
let address: string;
test.beforeEach(async () => {
  pool = new pg.Pool({ connectionString: config.databaseUrl });
  await migrateDatabase(pool);
  await pool.query('TRUNCATE feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, analyses, probe_control');
  app = await createApp(config);
  address = await app.listen({ port: 0, host: '127.0.0.1' });
});
test.afterEach(async ({ page }) => {
  await page.close();
  // A successful retry can start a list refresh as the test closes its tab.
  app?.server.closeAllConnections();
  await app?.close();
  await pool?.end();
});

test('operator logs in, synchronizes and reads the persistent feedback', async ({ page }) => {
  await page.goto(address);
  await page.getByLabel('账号').fill(credentials.username);
  await page.getByLabel('密码').fill(credentials.password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.getByRole('button', { name: '同步反馈', exact: true }).click();
  await expect(page.locator('.feedback-quote blockquote')).toHaveText('提交表单后没有说明校验失败的原因，希望提供具体修改提示。');
  await page.reload();
  await expect(page.getByRole('heading', { name: '反馈收件箱' })).toBeVisible();
  await expect(page.locator('blockquote')).toContainText('希望提供具体修改提示');
});

test('retry repeats a failed synchronization instead of only refreshing the list', async ({ page }) => {
  await page.goto(address);
  await page.getByLabel('账号').fill(credentials.username);
  await page.getByLabel('密码').fill(credentials.password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  let attempts = 0;
  await page.route('**/api/sync', route => {
    attempts++;
    return attempts === 1 ? route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ message: '来源暂时不可用' }) }) : route.continue();
  });
  await page.getByRole('button', { name: '同步反馈', exact: true }).click();
  await expect(page.locator('.sync-status summary')).toContainText('同步失败');
  await page.locator('.sync-status summary').click();
  await expect(page.locator('.sync-status-panel').getByRole('alert')).toContainText('来源暂时不可用');
  await page.getByRole('button', { name: '重试同步', exact: true }).click();
  await expect.poll(() => attempts).toBe(2);
  await expect(page.locator('.sync-status summary')).toContainText('同步完成');
});

test('HTML feedback is displayed as text and never issues an external request', async ({ page }) => {
  const outbound: string[] = [];
  page.on('request', request => { if (request.url().includes('example.invalid')) outbound.push(request.url()); });
  await page.route('**/api/feedback/*', async route => {
    const response = await route.fetch();
    const data = await response.json();
    await route.fulfill({ response, json: { ...data, content: '<img src="https://example.invalid/pixel" onerror="window.injected=true">请说明审核原因' } });
  });
  await page.goto(address);
  await page.getByLabel('账号').fill(credentials.username);
  await page.getByLabel('密码').fill(credentials.password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.getByRole('button', { name: '同步反馈', exact: true }).click();
  await expect(page.locator('blockquote')).toContainText('<img src=');
  await expect(page.locator('blockquote img')).toHaveCount(0);
  expect(outbound).toEqual([]);
  expect(await page.evaluate(() => Object.prototype.hasOwnProperty.call(window, 'injected'))).toBe(false);
});
