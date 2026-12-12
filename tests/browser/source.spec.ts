import { test, expect } from '@playwright/test';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createApp } from '../../server/app';
import { snapshotSource } from '../../server/source';
import { migrateDatabase } from '../../server/database';
import { config, credentials, pool } from '../helpers';

test('snapshot sync shows counts and clearing keeps the inbox empty after reload', async ({ page }) => {
  await migrateDatabase(pool); await pool.query('TRUNCATE feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, analyses');
  const directory = await mkdtemp(join(tmpdir(), 'tingjian-browser-synthetic-'));
  const file = join(directory, 'page-1.json');
  const damaged = join(directory, 'page-2.json');
  await writeFile(damaged, '{broken');
  const pageInfo = { pageSize: 2, pages: 2, total: 3 };
  const row = { kind: 'suggestion', sourceStatus: null, occurredAt: 1000, updatedAt: 1000 };
  await writeFile(file, JSON.stringify({ pageInfo: { ...pageInfo, pageNum: 1, isLastPage: false }, records: [
    { ...row, recordId: 'first', content: '建议在反馈列表说明审核原因', category: '功能建议' },
    { ...row, recordId: 'second', content: '请联系 synthetic@example.com', category: '其他' },
  ] }));
  const app = await createApp(config, snapshotSource([file, damaged]));
  const address = await app.listen({ port: 0, host: '127.0.0.1' });
  try {
    await page.goto(address);
    await page.getByLabel('账号').fill(credentials.username); await page.getByLabel('密码').fill(credentials.password);
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await expect(page.getByText('本地快照', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: '同步反馈', exact: true }).click();
    await expect(page.locator('blockquote')).toContainText('说明审核原因');
    await expect(page.locator('.sync-status summary')).toContainText('部分同步失败');
    await page.locator('.sync-status summary').click();
    await expect(page.locator('.sync-counts')).toContainText('新增1');
    await expect(page.locator('.sync-counts')).toContainText('拒绝1');
    await page.reload();
    await expect(page.locator('.sync-status summary')).toContainText('部分同步失败');
    await writeFile(damaged, JSON.stringify({ pageInfo: { ...pageInfo, pageNum: 2, isLastPage: true }, records: [
      { ...row, recordId: 'third', content: '希望提供导入进度', category: '功能建议' },
    ] }));
    await page.getByRole('button', { name: '同步反馈', exact: true }).click();
    await expect(page.locator('.sync-status summary')).toContainText('同步有异常');
    await page.locator('.sync-status summary').click();
    await expect(page.locator('.sync-counts')).toContainText('跳过1');
    await expect(page.locator('.sync-counts')).toContainText('拒绝1');
    await page.keyboard.press('Escape');
    await expect(page.locator('.sync-status-panel')).toBeHidden();
    await page.getByText('来源数据', { exact: true }).click();
    page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: '清除已读反馈', exact: true }).click();
    await expect(page.getByRole('heading', { name: '当前没有待处理反馈' })).toBeVisible();
    await expect(page.getByText('已读取的反馈已清除，读取已停止', { exact: true })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('button', { name: '同步反馈', exact: true })).toBeDisabled();
    await expect(page.getByRole('heading', { name: '当前没有待处理反馈' })).toBeVisible();
  } finally { await page.close(); await app.close(); await pool.end(); await rm(directory, { recursive: true }); }
});
