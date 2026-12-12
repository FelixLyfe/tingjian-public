import { randomUUID } from 'node:crypto';
import { test, expect } from '@playwright/test';
import pg from 'pg';
import { createApp } from '../../server/app';
import { migrateDatabase } from '../../server/database';
import { config } from '../helpers';
import { accounts, dayConfig, daySource, actionFixture, completedAction } from '../day-three-helpers';
import { loginAs } from './role-helpers';

for (const kind of ['theme', 'improvement'] as const) {
  test(`${kind} verification distinguishes config failures and retains drafts through retry`, async ({ page }) => {
    const pool = new pg.Pool({ connectionString: config.databaseUrl });
    await migrateDatabase(pool);
    await pool.query('TRUNCATE feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, analyses, probe_control');
    const app = await createApp(dayConfig, daySource);
    try {
      const f = kind === 'theme' ? await completedAction(app) : await actionFixture(app);
      let failConfig = true;
      await page.route('**/api/verification/config', async route => {
        if (failConfig) await route.fulfill({ status: 503, json: { message: '合成配置暂时不可用' } });
        else await route.continue();
      });
      await page.goto(await app.listen({ port: 0, host: '127.0.0.1' }));
      await loginAs(page, accounts[kind === 'theme' ? 0 : 1]);
      const nav = page.getByRole('navigation', { name: '工作区', exact: true });
      await nav.getByRole('button', { name: kind === 'theme' ? '问题主题' : '改进项', exact: true }).click();
      await page.getByRole('button', { name: kind === 'theme' ? /登录可用性.*处理中/ : /补充登录提示.*执行中/ }).click();
      await expect(page.getByRole('alert')).toContainText('合成配置暂时不可用');
      await expect(page.getByText(/需配置验证责任人/)).toHaveCount(0);
      failConfig = false;
      await page.getByRole('button', { name: '重新读取验证配置', exact: true }).click();
      await page.getByRole('button', { name: kind === 'theme' ? '安排主题验证' : '安排改进验证', exact: true }).click();
      const dialog = page.getByRole('dialog');
      const field = dialog.getByLabel(kind === 'theme' ? '观察范围' : '本轮验证方式', { exact: true });
      await field.fill('重试期间保留的合成草稿');

      // A new list version triggers the component's existing background config read.
      // Keep database state untouched and the simulated version stable across polls.
      failConfig = true;
      const resource = kind === 'theme' ? 'themes' : 'improvements';
      const id = kind === 'theme' ? f.theme.id : f.item.id;
      await page.route(`**/api/${resource}`, async route => {
        const response = await route.fetch();
        const records: { id: string; version: number }[] = await response.json();
        await route.fulfill({ response, json: records.map(record => record.id === id ? { ...record, version: record.version + 1 } : record) });
      });
      await expect(dialog.getByRole('alert')).toContainText('合成配置暂时不可用', { timeout: 7000 });
      await expect(field).toHaveValue('重试期间保留的合成草稿');
      const submit = dialog.getByRole('button', { name: kind === 'theme' ? '确认安排并开始观察' : '提交验证安排', exact: true });
      await expect(submit).toBeDisabled();
      await expect(dialog.getByRole('button', { name: '取消', exact: true })).toBeEnabled();
      failConfig = false;
      await dialog.getByRole('button', { name: '重新读取验证配置', exact: true }).click();
      await expect(dialog.getByRole('alert')).toHaveCount(0);
      await expect(submit).toBeEnabled();
      await expect(field).toHaveValue('重试期间保留的合成草稿');
    } finally { await page.close(); await app.close(); await pool.end(); }
  });
}
