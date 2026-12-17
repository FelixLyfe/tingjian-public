import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import pg from 'pg';
import { createApp } from '../../server/app';
import { migrateDatabase } from '../../server/database';
import { config, credentials } from '../helpers';

test('a failed real SDK request does not interrupt reading feedback in the browser', async ({ page }) => {
  const pool = new pg.Pool({ connectionString: config.databaseUrl });
  await migrateDatabase(pool); await pool.query('TRUNCATE feedback, source_state, deleted_feedback, probe_control, feedback_governance, themes, improvements, analyses');
  const provider = createServer((_request, response) => { response.writeHead(401, { 'Content-Type': 'application/json' }); response.end(JSON.stringify({ error: { message: 'synthetic unauthorized' } })); });
  await new Promise<void>(resolve => provider.listen(0, '127.0.0.1', resolve));
  const location = provider.address(); if (!location || typeof location === 'string') throw new Error('test address unavailable');
  const app = await createApp(config); const address = await app.listen({ port: 0, host: '127.0.0.1' });
  try {
    await page.goto(address); await page.getByLabel('账号').fill(credentials.username); await page.getByLabel('密码').fill(credentials.password);
    await page.getByRole('button', { name: '登录', exact: true }).click(); await page.getByRole('button', { name: '同步反馈', exact: true }).click();
    await expect(page.locator('blockquote')).toContainText('修改提示');
    const output = await new Promise<string>((resolve, reject) => {
      const child = spawn(process.execPath, ['--import', 'tsx', 'scripts/model-probe.ts', 'synthetic'], { env: { PATH: process.env.PATH, DEFAULT_SPACE_ID: config.space, DATABASE_URL: config.databaseUrl,
        MODEL_BASE_URL: `http://127.0.0.1:${location.port}/v1`, MODEL_API_KEY: 'synthetic-key', MODEL_ID: 'synthetic-v1', MODEL_TERMS_CONFIRMED: 'true', MODEL_MAX_CALLS: '1',
        MODEL_INPUT_PRICE_USD_PER_MILLION: '1', MODEL_OUTPUT_PRICE_USD_PER_MILLION: '1', MODEL_BUDGET_USD: '1' } });
      let result = ''; child.stdout.on('data', data => { result += data; }); child.stderr.on('data', data => { result += data; }); child.on('error', reject); child.on('close', () => resolve(result));
    });
    expect(JSON.parse(output).status).toBe('authentication_failed');
    await page.reload(); await expect(page.locator('blockquote')).toContainText('修改提示');
  } finally {
    await page.close();
    app.server.closeAllConnections();
    await app.close();
    await pool.end();
    provider.closeAllConnections();
    await new Promise<void>(resolve => provider.close(() => resolve()));
  }
});
