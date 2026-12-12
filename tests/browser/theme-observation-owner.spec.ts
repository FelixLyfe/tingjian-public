import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { test, expect } from '@playwright/test';
import { createApp } from '../../server/app';
import { migrateDatabase } from '../../server/database';
import { config } from '../helpers';
import { accounts, dayConfig, daySource, completedAction, observation } from '../day-three-helpers';
import { loginAs, switchTo } from './role-helpers';

test('only the designated product owner can record observations and confirm the same round', async ({ page }) => {
  const pool = new pg.Pool({ connectionString: config.databaseUrl });
  await migrateDatabase(pool);
  await pool.query('TRUNCATE feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, analyses, probe_control');
  const app = await createApp(dayConfig, daySource);
  try {
    const f = await completedAction(app);
    expect((await app.inject({ method: 'POST', url: `/api/themes/${f.theme.id}/verification`, headers: f.product, payload: observation(f.item) })).statusCode).toBe(200);
    await page.goto(await app.listen({ port: 0, host: '127.0.0.1' }));
    await loginAs(page, accounts[0]);
    await page.getByRole('button', { name: '问题主题', exact: true }).click();
    await page.locator('.object-button').first().click();
    await expect(page.getByText('等待实际观察结果', { exact: true })).toBeVisible();
    // Wait for the identity/config requests too, so absence cannot pass during loading.
    await expect(page.getByText('改进完成后，仍需产品负责人依据本轮观察确认效果。')).toBeVisible();
    await expect(page.getByRole('button', { name: '登记主题验证结论', exact: true })).toHaveCount(0);
    await switchTo(page, accounts[2]);
    await page.getByRole('button', { name: '问题主题', exact: true }).click();
    await page.locator('.object-button').first().click();
    await page.getByRole('button', { name: '登记主题验证结论', exact: true }).click();
    await page.getByLabel('实际观察结果', { exact: true }).fill('合成场景均达到判断标准');
    await page.getByLabel('观察依据引用').fill('本轮合成观察记录');
    await page.getByLabel('主题验证结论', { exact: true }).selectOption('true');
    await page.getByRole('dialog').getByRole('button', { name: '登记主题验证结论', exact: true }).click();
    await expect(page.getByText('主题验证通过：', { exact: false })).toBeVisible();
  } finally {
    await page.close();
    await app.close();
    await pool.end();
  }
});
