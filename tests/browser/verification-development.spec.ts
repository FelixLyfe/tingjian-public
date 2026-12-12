import { randomUUID } from 'node:crypto';
import { test, expect } from '@playwright/test';
import pg from 'pg';
import { createServer, type ViteDevServer } from 'vite';
import { createApp } from '../../server/app';
import { migrateDatabase } from '../../server/database';
import { config } from '../helpers';
import { accounts, dayConfig, daySource, actionFixture, arrangement, completedAction, observation } from '../day-three-helpers';

for (const kind of ['improvement', 'theme'] as const) {
  test(`development StrictMode preserves ${kind} verification requests`, async ({ page }) => {
    const pool = new pg.Pool({ connectionString: config.databaseUrl });
    await migrateDatabase(pool);
    await pool.query('TRUNCATE feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, analyses, probe_control');
    const app = await createApp(dayConfig, daySource);
    let dev: ViteDevServer | undefined;
    try {
      const f = kind === 'improvement' ? await actionFixture(app) : await completedAction(app);
      async function post(url: string, payload: object, headers = f.product) {
        const response = await app.inject({ method: 'POST', url, headers, payload });
        expect(response.statusCode, response.body).toBe(200);
      }
      if (kind === 'improvement') {
        const start = Date.now() + 600_000;
        await post(`/api/improvements/${f.item.id}/verification`, { ...arrangement(), releasedAt: Date.now() - 1000, windowStart: start, windowEnd: start + 60_000 }, f.executor);
      } else {
        await post(`/api/themes/${f.theme.id}/verification`, observation(f.item));
      }
      const address = await app.listen({ port: 0, host: '127.0.0.1' });
      dev = await createServer({ server: { host: '127.0.0.1', port: 0, proxy: { '^/api/': address } } });
      await dev.listen();
      await page.goto(dev.resolvedUrls!.local[0]);
      const account = accounts[2];
      await page.getByLabel('账号').fill(account.username);
      await page.getByLabel('密码').fill(account.password);
      await page.getByRole('button', { name: '登录', exact: true }).click();
      const nav = page.getByRole('navigation', { name: '工作区', exact: true });
      if (kind === 'improvement') {
        await nav.getByRole('button', { name: '改进项', exact: true }).click();
        await page.getByRole('button', { name: /补充登录提示.*待验证/ }).click();
        await page.getByRole('button', { name: '接受验证安排', exact: true }).click();
        await expect(page.getByText('验证安排已接受', { exact: true })).toBeVisible();
        const stored = (await app.inject({ url: `/api/improvements/${f.item.id}`, headers: f.product })).json();
        expect(stored.review.acceptedBy).toBe(accounts[2].id);
      } else {
        await nav.getByRole('button', { name: '问题主题', exact: true }).click();
        await page.getByRole('button', { name: /登录可用性.*待验证/ }).click();
        await page.getByRole('button', { name: '登记主题验证结论', exact: true }).click();
        await page.getByLabel('实际观察结果', { exact: true }).fill('开发入口合成观察');
        await page.getByLabel('观察依据引用', { exact: true }).fill('合成观察记录');
        await page.getByLabel('主题验证结论', { exact: true }).selectOption('true');
        await page.getByRole('dialog').getByRole('button', { name: '登记主题验证结论', exact: true }).click();
        await expect(page.getByRole('dialog')).toHaveCount(0);
        const stored = (await app.inject({ url: `/api/themes/${f.theme.id}`, headers: f.product })).json();
        expect(stored.observation.submission.note).toBe('开发入口合成观察');
      }
    } finally { await page.close(); await dev?.close(); await app.close(); await pool.end(); }
  });
}
