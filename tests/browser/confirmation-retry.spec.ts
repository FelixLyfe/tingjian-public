import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { test, expect } from '@playwright/test';
import pg from 'pg';
import { createApp } from '../../server/app';
import { migrateDatabase } from '../../server/database';
import { config } from '../helpers';
import { dayConfig, daySource, actionFixture, accounts } from '../day-three-helpers';

test('lost attribution and AI confirmation responses can be retried, and extra AI demands require a reason', async ({ page }) => {
  const pool = new pg.Pool({ connectionString: config.databaseUrl });
  await migrateDatabase(pool);
  await pool.query('TRUNCATE feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, analyses, probe_control');
  const provider = createServer(async (req, res) => {
    for await (const _ of req) { /* Consume synthetic input. */ }
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ id: 'synthetic', object: 'chat.completion', created: 1, model: 'synthetic-model', choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify({ summary: '登录和退款问题', demands: [{ text: '登录失败', category: '账号与隐私', evidence: '登录失败' }, { text: '退款未到账', category: '资金与结算', evidence: '退款未到账' }], overflow: false }) }, finish_reason: 'stop' }] }));
  });
  await new Promise<void>(resolve => provider.listen(0, '127.0.0.1', resolve));
  const address = provider.address(); if (!address || typeof address === 'string') throw Error('No address');
  const app = await createApp({ ...dayConfig, modelSettings: { DATABASE_URL: config.databaseUrl!, MODEL_BASE_URL: `http://127.0.0.1:${address.port}/v1`, MODEL_ID: 'synthetic-model', MODEL_API_KEY: 'synthetic-key', MODEL_TERMS_CONFIRMED: 'true', MODEL_MAX_CALLS: 1, MODEL_INPUT_PRICE_USD_PER_MILLION: 1, MODEL_OUTPUT_PRICE_USD_PER_MILLION: 1, MODEL_BUDGET_USD: 1 } }, daySource);
  try {
    const f = await actionFixture(app);
    const demandId = randomUUID();
    const saved = await app.inject({ method: 'POST', url: `/api/feedback/${f.feedback.id}/governance`, headers: f.product, payload: { operationId: randomUUID(), revision: 1, version: 0, reason: '', demand: { id: demandId, text: '登录失败', evidence: '登录失败', category: '账号与隐私', severity: 'P2', owner: 'demo-product', notes: '' } } });
    expect(saved.statusCode).toBe(200);
    await page.goto(await app.listen({ port: 0, host: '127.0.0.1' }));
    await page.getByLabel('账号').fill(accounts[0].username);
    await page.getByLabel('密码').fill(accounts[0].password);
    await page.getByRole('button', { name: '登录', exact: true }).click();
    const attempts: { path: string; operationId: string; status: number }[] = [];
    const lost = new Set<string>();
    await page.route(/\/api\/feedback\/[^/]+\/(attribution|analysis\/confirm)$/, async route => {
      const body = route.request().postDataJSON();
      const path = new URL(route.request().url()).pathname;
      const key = path + ':' + (body.suggestion ?? 'attribution');
      const response = await route.fetch();
      attempts.push({ path, operationId: body.operationId, status: response.status() });
      if (!lost.has(key)) { lost.add(key); await route.abort('failed'); }
      else await route.fulfill({ response });
    });
    await page.getByRole('tab', { name: '待归因 1', exact: true }).click();
    await page.locator('.feedback-row').click();
    await page.getByRole('button', { name: '关联主题 1', exact: true }).click();
    await page.getByLabel('主问题主题', { exact: true }).selectOption(f.theme.id);
    await page.getByRole('button', { name: '确认主归因', exact: true }).click();
    await expect(page.getByRole('alert')).toBeVisible();
    await page.getByRole('button', { name: '确认主归因', exact: true }).click();
    await expect(page.getByLabel('主问题主题', { exact: true })).toHaveCount(0);
    expect(attempts[1]).toMatchObject({ operationId: attempts[0].operationId, status: 200 });
    await page.getByRole('tab', { name: '已归因 1', exact: true }).click();
    await expect(page.locator('.analysis-result')).toContainText('登录失败');
    await expect(page.getByRole('button', { name: '重新分析', exact: true })).toBeDisabled();
    await expect(page.locator('.analysis-panel')).toContainText('额度不足');
    await page.getByRole('button', { name: '确认建议 1', exact: true }).click();
    await page.getByLabel('目标诉求', { exact: true }).selectOption(demandId);
    await expect(page.getByLabel('严重级别', { exact: true })).toHaveValue('P2');
    await expect(page.getByLabel('诉求负责人', { exact: true })).toHaveValue('demo-product');
    await page.getByLabel('人工确认内容', { exact: true }).fill('需要恢复登录');
    await page.getByRole('button', { name: '确认采纳', exact: true }).click();
    await expect(page.getByRole('alert')).toBeVisible();
    await page.getByRole('button', { name: '确认采纳', exact: true }).click();
    await expect(page.getByLabel('人工确认内容', { exact: true })).toHaveCount(0);
    expect(attempts[3]).toMatchObject({ operationId: attempts[2].operationId, status: 200 });
    await page.getByRole('button', { name: '确认建议 2', exact: true }).click();
    await expect(page.getByLabel('补录诉求原因', { exact: true })).toBeVisible();
    await page.getByLabel('补录诉求原因', { exact: true }).fill('补录原反馈中的退款问题');
    await page.getByRole('button', { name: '确认采纳', exact: true }).click();
    await expect(page.getByRole('alert')).toBeVisible();
    await page.getByRole('button', { name: '确认采纳', exact: true }).click();
    await expect(page.getByLabel('人工确认内容', { exact: true })).toHaveCount(0);
    await page.getByRole('tab', { name: '待处理 1', exact: true }).click();
    await page.getByRole('button', { name: '忽略摘要', exact: true }).click();
    await expect(page.getByRole('alert')).toBeVisible();
    await page.getByRole('button', { name: '忽略摘要', exact: true }).click();
    await expect(page.locator('.analysis-result')).toContainText('已忽略');
    const current = (await app.inject({ url: `/api/feedback/${f.feedback.id}/governance`, headers: f.product })).json();
    expect(current.demands).toHaveLength(2);
    expect(current.audit).toHaveLength(5);
    expect(current.demands[0]).toMatchObject({ text: '需要恢复登录', severity: 'P2', owner: 'demo-product', themeId: f.theme.id });
    expect(current.audit[3].reason).toBe('补录原反馈中的退款问题');
    for (let i = 0; i < attempts.length; i += 2) expect(attempts[i + 1]).toMatchObject({ operationId: attempts[i].operationId, status: 200 });
  } finally { await page.close(); await app.close(); await pool.end(); provider.closeAllConnections(); await new Promise<void>(resolve => provider.close(() => resolve())); }
});
