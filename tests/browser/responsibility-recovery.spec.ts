import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { test, expect } from '@playwright/test';
import { createApp } from '../../server/app';
import { migrateDatabase } from '../../server/database';
import { config, writeHeaders } from '../helpers';
import { dayConfig, daySource, actionFixture } from '../day-three-helpers';

test('receiver can acknowledge invalidated responsibility in the UI before rechecking evidence', async ({ page }) => {
 const pool = new pg.Pool({ connectionString: config.databaseUrl });
 await migrateDatabase(pool);
 await pool.query('TRUNCATE feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, analyses, probe_control, platform_accounts, platform_memberships, platform_spaces, platform_audit, platform_initialization');
 let corrected = false;
 const source = { ...daySource, async *read() { yield { recordId: 'day-three', kind: 'complaint', content: corrected ? '需要登录帮助。' : '登录失败，退款未到账。', category: '其他', sourceStatus: null, occurredAt: 1000, updatedAt: corrected ? 2000 : 1000 }; } };
 const bootstrapAdmin = { id: 'admin', username: 'admin', name: '管理员', password: 'synthetic-admin-password' };
 const recipient = { id: 'new-tech', username: 'new-tech', name: '接收人', password: 'synthetic-new-tech-password', role: 'technical' as const };
 const app = await createApp({ ...dayConfig, managedIdentity: true, bootstrapAdmin, accounts: [...dayConfig.accounts, recipient] }, source);
 try {
  const f = await actionFixture(app);
  corrected = true;
  expect((await app.inject({ method: 'POST', url: '/api/sync', headers: f.product })).statusCode).toBe(200);
  const item = (await app.inject({ url: `/api/improvements/${f.item.id}`, headers: f.product })).json();
  const signed = await app.inject({ method: 'POST', url: '/api/login', headers: writeHeaders, payload: { username: bootstrapAdmin.username, password: bootstrapAdmin.password } });
  const admin = { ...writeHeaders, cookie: signed.cookies.map(c => `${c.name}=${c.value}`).join('; ') };
  expect((await app.inject({ method: 'POST', url: '/api/admin/transfers', headers: admin, payload: { operationId: randomUUID(), kind: 'improvement', id: item.id, version: item.version, field: 'execution', recipient: recipient.id, reason: '更正后交接' } })).statusCode).toBe(200);
  await page.goto(await app.listen({ port: 0, host: '127.0.0.1' }));
  await page.getByLabel('账号', { exact: true }).fill(recipient.username);
  await page.getByLabel('密码', { exact: true }).fill(recipient.password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.getByRole('button', { name: '改进项', exact: true }).click();
  await page.locator('.object-button').first().click();
  await expect(page.getByRole('button', { name: '变更计划', exact: true })).toHaveCount(0);
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: '确认接手责任', exact: true }).click();
  await expect(page.getByRole('button', { name: '确认接手责任', exact: true })).toHaveCount(0);
  await expect(page.getByText('证据不足，已清除旧依据派生内容。', { exact: true })).toBeVisible();
  const after = (await app.inject({ url: `/api/improvements/${item.id}`, headers: admin })).json();
  expect(after).toMatchObject({ executionPending: false, evidenceInsufficient: true, status: '执行中', version: item.version + 2 });
 } finally { await page.close(); await app.close(); await pool.end(); }
});
