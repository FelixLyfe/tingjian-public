import { test, expect } from '@playwright/test';
import pg from 'pg';
import { createApp } from '../../server/app';
import { migrateDatabase } from '../../server/database';
import { config, credentials } from '../helpers';

test('inbox pages move by previous and next without time controls', async ({ page }) => {
  const pool = new pg.Pool({ connectionString: config.databaseUrl });
  await migrateDatabase(pool);
  await pool.query('TRUNCATE feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, analyses');
  const app = await createApp(config, { mode: 'synthetic', async *read() {
    for (let index = 0; index < 21; index += 1) {
      const recordId = `n${String(index).padStart(2, '0')}`;
      yield { recordId, kind: 'complaint', content: `反馈 ${recordId}`, category: '其他', sourceStatus: 'PENDING', occurredAt: 1_000 + index, updatedAt: 1_000 + index };
    }
  } });
  const address = await app.listen({ port: 0, host: '127.0.0.1' });
  try {
    await page.goto(address);
    await page.getByLabel('账号').fill(credentials.username);
    await page.getByLabel('密码').fill(credentials.password);
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await page.getByRole('button', { name: '同步反馈', exact: true }).click();
    await expect(page.locator('.feedback-row')).toHaveCount(20);
    await expect(page.locator('.feedback-row').first()).toContainText('反馈 n20');
    await expect(page.locator('.slice-tools')).toContainText('第 1–20 条，共 21 条');
    await expect(page.locator('.slice-tools')).toContainText('最近发生优先');
    await expect(page.getByRole('button', { name: '上一页' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '更早' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '更新' })).toHaveCount(0);
    await page.getByRole('button', { name: '下一页' }).click();
    await expect(page.locator('.feedback-row')).toHaveCount(1);
    await expect(page.locator('.feedback-row')).toContainText('反馈 n00');
    await expect(page.locator('.slice-tools')).toContainText('第 21–21 条，共 21 条');
    await expect(page.getByRole('button', { name: '下一页' })).toHaveCount(0);
    await page.screenshot({ path: 'test-results/screenshots/inbox-pages/second-page.png', fullPage: true });
    await page.getByRole('button', { name: '上一页' }).click();
    await expect(page.locator('.feedback-row')).toHaveCount(20);
    await expect(page.locator('.feedback-row').first()).toContainText('反馈 n20');
    await expect(page.getByRole('button', { name: '上一页' })).toHaveCount(0);
  } finally { await page.close(); await app.close(); await pool.end(); }
});
