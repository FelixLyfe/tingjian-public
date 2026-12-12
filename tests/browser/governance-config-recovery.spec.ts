import { test, expect } from '@playwright/test';
import pg from 'pg';
import { createApp } from '../../server/app';
import { migrateDatabase } from '../../server/database';
import { config, credentials } from '../helpers';

test('failed governance configuration is visible and retry restores editing without a reload', async ({ page }) => {
  const pool = new pg.Pool({ connectionString: config.databaseUrl });
  await migrateDatabase(pool);
  await pool.query('TRUNCATE feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, analyses, probe_control');
  const app = await createApp(config, { mode: 'synthetic', async *read() {
    yield { recordId: 'config-recovery', kind: 'complaint', content: '登录失败，需要明确帮助入口。', category: '其他', sourceStatus: null, occurredAt: 1000, updatedAt: 1000 };
  } });
  let releaseFirstRead: () => void = () => {};
  const firstRead = new Promise<void>(resolve => { releaseFirstRead = resolve; });
  let attempts = 0;
  try {
    await page.route('**/api/governance/config', async route => {
      attempts += 1;
      if (attempts === 1) {
        await firstRead;
        await route.fulfill({ status: 503, json: { message: '合成配置服务暂时不可用' } });
      } else await route.continue();
    });
    await page.goto(await app.listen({ port: 0, host: '127.0.0.1' }));
    await page.getByLabel('账号').fill(credentials.username);
    await page.getByLabel('密码').fill(credentials.password);
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await page.getByRole('button', { name: '同步反馈', exact: true }).click();
    const panel = page.getByRole('region', { name: '人工诉求处理', exact: true });
    const create = page.getByRole('article').getByRole('button', { name: '识别新诉求', exact: true });
    await expect(panel.getByText('正在读取处理权限与分类…', { exact: true })).toBeVisible();
    await expect(create).toBeDisabled();
    releaseFirstRead();
    await expect(panel.getByRole('alert')).toContainText('合成配置服务暂时不可用');
    await expect(create).toBeDisabled();
    await panel.getByRole('button', { name: '重新读取处理配置', exact: true }).click();
    await expect(create).toBeEnabled();
    await expect(panel.getByRole('alert')).toHaveCount(0);
    expect(attempts).toBe(2);
    await create.click();
    await page.getByLabel('诉求表述', { exact: true }).fill('重试后填写的草稿');
    await page.getByLabel('正文依据', { exact: true }).fill('登录失败');
    await page.getByLabel('人工分类', { exact: true }).selectOption('账号与隐私');
    await page.waitForResponse(response => response.url().includes('/governance') && !response.url().endsWith('/config') && response.request().method() === 'GET');
    await expect(page.getByRole('dialog', { name: '识别新诉求', exact: true })).toBeVisible();
    await expect(page.getByLabel('诉求表述', { exact: true })).toHaveValue('重试后填写的草稿');
    await expect(page.getByLabel('人工分类', { exact: true })).toHaveValue('账号与隐私');
  } finally {
    releaseFirstRead();
    await page.close(); await app.close(); await pool.end();
  }
});
