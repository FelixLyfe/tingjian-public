import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import pg from 'pg';
import { createApp } from '../../server/app';
import { migrateDatabase } from '../../server/database';
import { config, credentials, writeHeaders } from '../helpers';

test('newly available themes keep their selected version and revoked drafts ignore late save responses', async ({ page }) => {
  const pool = new pg.Pool({ connectionString: config.databaseUrl });
  await migrateDatabase(pool);
  await pool.query('TRUNCATE feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, analyses, probe_control');
  const app = await createApp(config, { mode: 'synthetic', async *read() {
    yield { recordId: 'late-theme', kind: 'complaint', content: '登录需要帮助。', category: '其他', sourceStatus: null, occurredAt: 1000, updatedAt: 1000 };
  } });
  let releaseResponse = () => {};
  try {
    const login = await app.inject({ method: 'POST', url: '/api/login', headers: writeHeaders, payload: credentials });
    const headers = { ...writeHeaders, cookie: login.cookies.map(c => `${c.name}=${c.value}`).join('; ') };
    async function post(url: string, payload: object) { const r = await app.inject({ method: 'POST', url, headers, payload }); expect(r.statusCode).toBe(200); return r.json(); }
    await post('/api/sync', {});
    const feedback = (await app.inject({ url: '/api/feedback', headers })).json().items[0];
    await page.goto(await app.listen({ port: 0, host: '127.0.0.1' }));
    await page.getByLabel('账号').fill(credentials.username);
    await page.getByLabel('密码').fill(credentials.password);
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await page.getByRole('navigation', { name: '工作区', exact: true }).getByRole('button', { name: '改进项', exact: true }).click();
    await page.getByRole('button', { name: '新建改进项', exact: true }).click();
    const theme = await post('/api/themes', { operationId: randomUUID(), feedbackId: feedback.id, revision: 1, title: '后来新增的主题', hypothesis: '登录需要帮助', owner: 'demo-product', confirmed: true });
    await page.getByRole('checkbox', { name: theme.title, exact: true }).check({ timeout: 6000 });
    const refreshed = page.waitForResponse(async response => response.url().endsWith('/api/themes') && response.request().method() === 'GET' && (await response.json())[0]?.version === 2);
    await pool.query("UPDATE themes SET value = jsonb_set(value, '{version}', '2') WHERE id=$1", [theme.id]);
    await refreshed;
    async function fillPlan() {
      await page.getByRole('checkbox', { name: theme.title, exact: true }).check();
      await page.getByLabel('改进项标题', { exact: true }).fill('不能被迟到响应恢复的草稿');
      await page.getByLabel('行动说明', { exact: true }).fill('补充登录帮助');
      await page.getByLabel(/^改进(?:演示)?负责人$/).selectOption('demo-executor');
      await page.getByLabel('计划开始时间', { exact: true }).fill('2026-09-10T08:00');
      await page.getByLabel('预计生效时间', { exact: true }).fill('2026-09-11T08:00');
      await page.getByLabel('计划验证方式', { exact: true }).fill('核对提示');
    }
    await fillPlan();
    await page.getByRole('button', { name: '保存改进计划', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('主题版本或依据已变化');
    expect((await app.inject({ url: '/api/improvements', headers })).json()).toEqual([]);
    page.once('dialog', dialog => dialog.accept());
    await page.getByRole('dialog', { name: '新建改进项', exact: true }).getByRole('button', { name: /^取消(?:新建改进项)?$/ }).click();
    await page.getByRole('button', { name: '新建改进项', exact: true }).click();
    await fillPlan();

    const responseGate = new Promise<void>(resolve => { releaseResponse = resolve; });
    let created!: () => void;
    const committed = new Promise<void>(resolve => { created = resolve; });
    let finished!: () => void;
    const responded = new Promise<void>(resolve => { finished = resolve; });
    await page.route('**/api/improvements', async route => {
      if (route.request().method() !== 'POST') return route.continue();
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      created();
      await responseGate;
      try { await route.fulfill({ response }); } catch { /* Revocation aborts this request. */ }
      finally { finished(); }
    });
    await page.getByRole('button', { name: '保存改进计划', exact: true }).click();
    await committed;
    await expect(page.getByLabel('改进项标题', { exact: true })).toBeDisabled();
    await expect(page.getByRole('button', { name: '关闭弹窗', exact: true })).toBeDisabled();
    expect((await app.inject({ method: 'DELETE', url: `/api/feedback/${feedback.id}`, headers, payload: { confirmation: '清除此反馈', revision: 1 } })).statusCode).toBe(200);
    await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 6000 });
    releaseResponse();
    await responded;
    await expect(page.locator('.object-detail')).not.toContainText('不能被迟到响应恢复');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect((await app.inject({ url: '/api/improvements', headers })).json()).toEqual([]);
  } finally { releaseResponse(); await page.close(); await app.close(); await pool.end(); }
});
