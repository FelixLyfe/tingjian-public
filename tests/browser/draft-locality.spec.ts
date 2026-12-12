import { randomUUID } from 'node:crypto';
import { test, expect } from '@playwright/test';
import pg from 'pg';
import { createServer, type ViteDevServer } from 'vite';
import { createApp } from '../../server/app';
import { migrateDatabase } from '../../server/database';
import { config, credentials, writeHeaders } from '../helpers';

for (const workflow of ['theme', 'theme-dev', 'improvement', 'plan'] as const) {
  test(`${workflow} draft survives unrelated deletion and clears when its own evidence is deleted`, async ({ page }) => {
    const pool = new pg.Pool({ connectionString: config.databaseUrl });
    await migrateDatabase(pool);
    await pool.query('TRUNCATE feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, analyses, probe_control');
    const app = await createApp(config, { mode: 'synthetic', async *read() {
      for (const [recordId, content] of [['draft-a', '登录失败。'], ['draft-b', '退款未到账。']]) {
        yield { recordId, content, kind: 'complaint', category: '其他', sourceStatus: null, occurredAt: 1000, updatedAt: 1000 };
      }
    } });
    const serverErrors: string[] = [];
    app.addHook('onError', async (_request, _reply, error) => {
      if ((error.statusCode ?? 500) >= 500) serverErrors.push(error.message);
    });
    let dev: ViteDevServer | undefined;
    const pageErrors: string[] = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    try {
      const login = await app.inject({ method: 'POST', url: '/api/login', headers: writeHeaders, payload: credentials });
      const headers = { ...writeHeaders, cookie: login.cookies.map(c => `${c.name}=${c.value}`).join('; ') };
      async function post(url: string, payload: object) { const r = await app.inject({ method: 'POST', url, headers, payload }); expect(r.statusCode).toBe(200); return r.json(); }
      await post('/api/sync', {});
      const feedbacks = (await app.inject({ url: '/api/feedback', headers })).json().items;
      const a = feedbacks.find((f: { recordId: string }) => f.recordId === 'draft-a');
      const b = feedbacks.find((f: { recordId: string }) => f.recordId === 'draft-b');
      const themeA = await post('/api/themes', { operationId: randomUUID(), feedbackId: a.id, revision: 1, title: '登录主题', hypothesis: '登录需要帮助', owner: 'demo-product', confirmed: true });
      await post('/api/themes', { operationId: randomUUID(), feedbackId: b.id, revision: 1, title: '退款主题', hypothesis: '退款需要帮助', owner: 'demo-product', confirmed: true });
      await post('/api/improvements', { operationId: randomUUID(), themes: [{ id: themeA.id, version: 1 }], title: '登录改进计划', description: '补充登录帮助', owner: 'demo-executor', plannedStart: 1000, expectedAt: 2000, verification: '核对提示' });
      let address = await app.listen({ port: 0, host: '127.0.0.1' });
      if (workflow === 'theme-dev') {
        // Exercise the actual development entry, including React StrictMode effects.
        dev = await createServer({ server: { host: '127.0.0.1', port: 0, proxy: { '^/api/': address } } });
        await dev.listen();
        address = dev.resolvedUrls!.local[0];
      }
      await page.goto(address);
      await page.getByLabel('账号').fill(workflow==='plan'?config.accounts[2].username:credentials.username);
      await page.getByLabel('密码').fill(workflow==='plan'?config.accounts[2].password:credentials.password);
      await page.getByRole('button', { name: '登录', exact: true }).click();
      await page.getByRole('navigation', { name: '工作区', exact: true }).getByRole('button', { name: workflow.startsWith('theme') ? '问题主题' : '改进项', exact: true }).click();
      let field: string;
      if (workflow.startsWith('theme')) {
        await page.getByRole('button', { name: '新建主题', exact: true }).click();
        // The initial source ordering is deterministic, but select the dependency explicitly.
        page.once('dialog', d => d.accept());
        await page.getByLabel('依据反馈', { exact: true }).selectOption(a.id);
        field = '主题标题';
      } else if (workflow === 'improvement') {
        await page.getByRole('button', { name: '新建改进项', exact: true }).click();
        await page.getByRole('checkbox', { name: '登录主题', exact: true }).check();
        field = '改进项标题';
      } else {
        await page.getByRole('button', { name: /登录改进计划.*计划中/ }).click();
        await page.getByRole('button', { name: '变更计划', exact: true }).click();
        field = '计划变更原因';
      }
      await page.getByLabel(field, { exact: true }).fill('应保留的当前草稿');
      const refreshed = page.waitForResponse(async response => response.url().endsWith('/api/themes') && response.request().method() === 'GET' && (await response.json()).length === 1);
      expect((await app.inject({ method: 'DELETE', url: `/api/feedback/${b.id}`, headers, payload: { confirmation: '清除此反馈', revision: 1 } })).statusCode).toBe(200);
      await refreshed;
      await expect(page.getByLabel(field, { exact: true })).toHaveValue('应保留的当前草稿');
      if (workflow === 'improvement') await page.setViewportSize({ width: 390, height: 844 });
      await page.screenshot({ path: `test-results/screenshots/draft-locality-${workflow}.png`, fullPage: true });
      expect((await app.inject({ method: 'DELETE', url: `/api/feedback/${a.id}`, headers, payload: { confirmation: '清除此反馈', revision: 1 } })).statusCode).toBe(200);
      await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 6000 });
      await expect(page.locator('body')).not.toContainText('应保留的当前草稿');
      expect(pageErrors).toEqual([]);
      expect(serverErrors).toEqual([]);
    } finally { await page.close(); await dev?.close(); await app.close(); await pool.end(); }
  });
}
