import { test, expect } from '@playwright/test';
import pg from 'pg';
import { createApp } from '../../server/app';
import { migrateDatabase } from '../../server/database';
import { config } from '../helpers';
import { accounts, dayConfig, daySource, actionFixture } from '../day-three-helpers';

for (const kind of ['theme', 'plan'] as const) {
  test(`a failed background read preserves the ${kind} draft and saving after recovery`, async ({ page }) => {
    const pool = new pg.Pool({ connectionString: config.databaseUrl });
    await migrateDatabase(pool);
    await pool.query('TRUNCATE feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, analyses, probe_control');
    const app = await createApp(dayConfig, daySource);
    try {
      const f = await actionFixture(app);
      await page.goto(await app.listen({ port: 0, host: '127.0.0.1' }));
      await page.getByLabel('账号').fill(accounts[kind==='plan'?1:0].username);
      await page.getByLabel('密码').fill(accounts[kind==='plan'?1:0].password);
      await page.getByRole('button', { name: '登录', exact: true }).click();
      const nav = page.getByRole('navigation', { name: '工作区', exact: true });
      if (kind === 'theme') {
        await nav.getByRole('button', { name: '问题主题', exact: true }).click();
        await page.getByRole('button', { name: '新建主题', exact: true }).click();
        await page.getByLabel('主题标题', { exact: true }).fill('临时读取失败后保留的主题');
        await page.getByLabel('问题假设', { exact: true }).fill('合成登录提示需要核对');
        await page.getByLabel('主题负责人', { exact: true }).selectOption('demo-product');
      } else {
        await nav.getByRole('button', { name: '改进项', exact: true }).click();
        await page.getByRole('button', { name: /补充登录提示.*执行中/ }).click();
        await page.getByRole('button', { name: '变更计划', exact: true }).click();
        await page.getByLabel('计划变更原因', { exact: true }).fill('临时读取失败后保留的计划');
      }
      const field = page.getByLabel(kind === 'theme' ? '主题标题' : '计划变更原因', { exact: true });
      const text = await field.inputValue();
      let failed = false;
      await page.route(`**/api/${kind === 'theme' ? 'themes' : 'improvements'}`, async route => {
        if (!failed && route.request().method() === 'GET') {
          failed = true;
          await route.fulfill({ status: 503, json: { message: '合成临时读取失败' } });
        } else await route.continue();
      });
      await expect.poll(() => failed, { timeout: 6000 }).toBe(true);
      await expect(field).toHaveValue(text);
      await expect(page.getByRole('dialog').getByRole('alert')).toContainText('合成临时读取失败');
      await expect(page.getByRole('dialog').getByRole('alert')).toHaveCount(0, { timeout: 6000 });
      await expect(field).toHaveValue(text);
      await page.getByRole('button', { name: kind === 'theme' ? '确认并创建主题' : '保存修改', exact: true }).click();
      await expect(page.getByRole('dialog')).toHaveCount(0);
      if (kind === 'theme') {
        const themes = (await app.inject({ url: '/api/themes', headers: f.product })).json();
        expect(themes.some((theme: { title: string }) => theme.title === text)).toBe(true);
      } else {
        const item = (await app.inject({ url: `/api/improvements/${f.item.id}`, headers: f.product })).json();
        expect(item.audit.some((event: { reason: string }) => event.reason === text)).toBe(true);
      }
    } finally {
      await page.close();
      app.server.closeAllConnections();
      await app.close();
      await pool.end();
    }
  });
}
