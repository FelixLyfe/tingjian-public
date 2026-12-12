import { test, expect } from '@playwright/test';
import pg from 'pg';
import { createApp } from '../../server/app';
import { migrateDatabase } from '../../server/database';
import { config, credentials } from '../helpers';

test('sync refreshes a corrected detail and clearing removes it from search without restoring an old snapshot', async ({ page }) => {
  const pool = new pg.Pool({ connectionString: config.databaseUrl });
  await migrateDatabase(pool); await pool.query('TRUNCATE feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, analyses');
  let content = '原有审核反馈'; let updatedAt = 1000;
  const app = await createApp(config, { mode: 'snapshot', revisionOrder: 'monotonic-time', async *read() {
    yield { recordId: 'corrected', kind: 'complaint', content, category: '其他', sourceStatus: 'PENDING', occurredAt: 1000, updatedAt };
  } });
  const address = await app.listen({ port: 0, host: '127.0.0.1' });
  try {
    await page.goto(address); await page.getByLabel('账号').fill(credentials.username); await page.getByLabel('密码').fill(credentials.password);
    await page.getByRole('button', { name: '登录', exact: true }).click(); await page.getByRole('button', { name: '同步反馈', exact: true }).click();
    await expect(page.locator('blockquote')).toHaveText('原有审核反馈');
    await pool.query("UPDATE feedback SET status = '已归因'");
    content = '最新审核反馈补充申诉入口'; updatedAt = 2000;
    await page.getByRole('button', { name: '同步反馈', exact: true }).click();
    await page.getByRole('tab', { name: /已归因/ }).click();
    await page.getByRole('button', { name: new RegExp(content) }).click();
    await expect(page.locator('blockquote')).toHaveText(content);
    await expect(page.getByText('来源已更正，请复核人工结果。')).toBeVisible();
    await page.getByRole('searchbox', { name: '搜索反馈' }).fill('申诉');
    await expect(page.locator('.feedback-row')).toHaveCount(1);
    await page.getByText('来源信息', { exact: true }).click();
    page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: '清除此反馈', exact: true }).click();
    await expect(page.locator('.feedback-row')).toHaveCount(0);
    await expect(page.locator('blockquote')).toHaveCount(0);
    await expect(page.getByText('反馈已清除，未写回来源系统。')).toBeVisible();
    content = '原有审核反馈'; updatedAt = 1000;
    await page.getByRole('button', { name: '同步反馈', exact: true }).click();
    await page.getByRole('searchbox', { name: '搜索反馈' }).fill('');
    await expect(page.locator('.feedback-row')).toHaveCount(0);
    await page.reload(); await expect(page.getByRole('heading', { name: '当前没有待处理反馈' })).toBeVisible(); await expect(page.locator('blockquote')).toHaveCount(0);
  } finally { await page.close(); await app.close(); await pool.end(); }
});
