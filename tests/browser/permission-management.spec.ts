import { test, expect } from '@playwright/test';
import pg from 'pg';
import { createApp } from '../../server/app';
import { migrateDatabase } from '../../server/database';
import { config, writeHeaders } from '../helpers';
import { accounts, dayConfig, daySource, actionFixture } from '../day-three-helpers';

for (const viewport of [{ width: 1280, height: 720 }, { width: 390, height: 844 }]) {
  test(`member permissions and scoped change preview at ${viewport.width}px`, async ({ page }) => {
    const pool = new pg.Pool({ connectionString: config.databaseUrl });
    await migrateDatabase(pool);
    await pool.query('TRUNCATE feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, analyses, probe_control, platform_accounts, platform_memberships, platform_spaces, platform_audit, platform_initialization');
    const bootstrapAdmin = { id: 'admin', username: 'admin', name: '平台管理员', password: 'synthetic-admin-password' };
    const app = await createApp({ ...dayConfig, managedIdentity: true, bootstrapAdmin }, daySource);
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    try {
      await actionFixture(app);
      const login = await app.inject({ method: 'POST', url: '/api/login', headers: writeHeaders, payload: { username: 'admin', password: bootstrapAdmin.password } });
      const headers = { ...writeHeaders, cookie: login.cookies.map(c => `${c.name}=${c.value}`).join('; ') };
      await app.inject({ method: 'POST', url: '/api/admin/spaces', headers, payload: { id: 'second', name: '第二产品' } });
      await app.inject({ method: 'POST', url: '/api/admin/spaces/second/members', headers, payload: { accountId: accounts[1].id, role: 'technical' } });
      const address = await app.listen({ port: 0, host: '127.0.0.1' });
      await page.setViewportSize(viewport); await page.goto(address);
      await page.getByLabel('账号', { exact: true }).fill('admin');
      await page.getByLabel('密码', { exact: true }).fill(bootstrapAdmin.password);
      await page.getByRole('button', { name: '登录', exact: true }).click();
      await page.getByRole('button', { name: '平台管理', exact: true }).click();
      await expect(page.getByRole('region', { name: '角色权限说明' })).toContainText('不能分诊、交付或代替改进验证与主题验证');
      await page.getByLabel('管理空间', { exact: true }).selectOption('default');
      const member = page.getByRole('list', { name: '空间成员权限' }).getByRole('listitem').filter({ hasText: accounts[1].name });
      await expect(member).toContainText('所属空间：默认空间');
      await expect(member).toContainText('本人负责的改进实施与交付');
      await page.getByLabel('成员', { exact: true }).selectOption(accounts[1].id);
      await page.getByLabel('成员角色', { exact: true }).selectOption('product');
      const save = page.getByRole('button', { name: '保存成员角色', exact: true });
      await save.click();
      const dialog = page.getByRole('dialog', { name: '变更成员角色', exact: true });
      await expect(dialog).toContainText('技术负责人 → 产品负责人');
      await expect(dialog).toContainText('补充登录提示 · 改进执行负责人 · 需要技术负责人');
      await expect(dialog.getByRole('button', { name: '确认变更' })).toBeEnabled();
      await page.screenshot({ path: `test-results/screenshots/permission-preview-${viewport.width}.png`, fullPage: true });
      await page.keyboard.press('Escape'); await expect(dialog).toHaveCount(0); await expect(save).toBeFocused();
      await expect(member).toContainText('本人负责的改进实施与交付');

      // Management selection differs from the sidebar's current space: do not show default's work.
      await page.getByLabel('管理空间', { exact: true }).selectOption('second');
      await expect(page.getByRole('list', { name: '空间成员权限' })).toContainText('所属空间：第二产品');
      await page.getByLabel('成员', { exact: true }).selectOption(accounts[1].id);
      await save.click();
      await expect(dialog).toContainText('当前账号在第二产品的在途责任：0 项');
      await expect(dialog).not.toContainText('补充登录提示');
      await dialog.getByRole('button', { name: '取消', exact: true }).click();

      // A failed preview must stay visibly failed and must not submit a mutation.
      await page.route('**/api/admin/responsibilities', route => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ message: '责任清单暂不可用' }) }));
      await save.click();
      await expect(dialog.getByRole('alert')).toHaveText('责任清单暂不可用');
      await expect(dialog.getByRole('button', { name: '确认变更' })).toBeDisabled();
      await page.unroute('**/api/admin/responsibilities');
      await dialog.getByRole('button', { name: '重新读取责任' }).click();
      await expect(dialog).toContainText('当前账号在第二产品的在途责任：0 项');
      await dialog.getByRole('button', { name: '确认变更' }).click();
      await expect(dialog).toHaveCount(0);
      await expect(page.getByRole('list', { name: '空间成员权限' })).toContainText('指定改进验证');

      // Account-wide promotion must still show responsibilities in the other space.
      await page.getByRole('button', { name: `授予管理员 ${accounts[1].username}`, exact: true }).click();
      const promotion = page.getByRole('dialog', { name: '授予超级管理员', exact: true });
      await expect(promotion).toContainText('补充登录提示');
      await expect(promotion).toContainText('原空间成员关系将移除');
      await promotion.getByRole('button', { name: '取消', exact: true }).click();
      await page.getByLabel('管理空间', { exact: true }).selectOption('default');
      await expect(member).toContainText('本人负责的改进实施与交付');
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await page.screenshot({ path: `test-results/screenshots/permission-members-${viewport.width}.png`, fullPage: true });
      expect(errors).toEqual([]);
    } finally { await page.close(); await app.close(); await pool.end(); }
  });
}
