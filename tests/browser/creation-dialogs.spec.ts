import { test, expect } from '@playwright/test';
import pg from 'pg';
import { createApp } from '../../server/app';
import { migrateDatabase } from '../../server/database';
import { config, credentials } from '../helpers';

for (const viewport of [{ width: 1280, height: 720 }, { width: 390, height: 844 }]) {
  test(`creation dialogs preserve drafts, save and restore focus at ${viewport.width}px`, async ({ page }) => {
    const pool = new pg.Pool({ connectionString: config.databaseUrl });
    await migrateDatabase(pool);
    await pool.query('TRUNCATE feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, analyses, probe_control');
    const app = await createApp(config, { mode: 'synthetic', async *read() { yield { recordId: 'dialog-fixture', kind: 'complaint', content: '登录失败，需要明确帮助入口。', category: '其他', sourceStatus: null, occurredAt: 1000, updatedAt: 1000 }; } });
    const prefix = `test-results/screenshots/creation-dialogs/${viewport.width}`;
    try {
      await page.setViewportSize(viewport);
      await page.goto(await app.listen({ port: 0, host: '127.0.0.1' }));
      await page.getByLabel('账号').fill(credentials.username); await page.getByLabel('密码').fill(credentials.password);
      await page.getByRole('button', { name: '登录', exact: true }).click();
      await page.getByRole('button', { name: '同步反馈', exact: true }).click();
      if (viewport.width === 390) await page.locator('.feedback-row').click();
      const trigger = page.getByRole('button', { name: '识别新诉求', exact: true });
      await trigger.click();
      let modal = page.getByRole('dialog', { name: '识别新诉求', exact: true });
      await expect(modal).toBeVisible(); await expect(page.getByLabel('诉求表述', { exact: true })).toBeFocused();
      await page.keyboard.press('Escape'); await expect(modal).toHaveCount(0); await expect(trigger).toBeFocused();
      await trigger.click(); await page.getByLabel('诉求表述', { exact: true }).fill('登录失败');
      page.once('dialog', d => d.dismiss()); await page.keyboard.press('Escape');
      await expect(modal).toBeVisible(); await expect(page.getByLabel('诉求表述', { exact: true })).toHaveValue('登录失败');
      await page.getByLabel('正文依据', { exact: true }).fill('登录失败');
      await page.getByLabel('人工分类', { exact: true }).selectOption('账号与隐私');
      await page.getByLabel('严重级别', { exact: true }).selectOption('P2');
      await page.getByLabel('诉求负责人', { exact: true }).selectOption('demo-product');
      await page.screenshot({ path: `${prefix}-demand.png` });
      await page.getByRole('button', { name: '保存诉求', exact: true }).click();
      await expect(modal).toHaveCount(0);
      // Saving a complete triage moves this feedback out of the default 待处理 queue.
      await expect(page.getByRole('tab', { name: /^待归因/ })).toHaveAttribute('aria-selected', 'true');
      await expect(page.getByRole('button', { name: '编辑诉求 1', exact: true })).toBeVisible();
      const nav = page.getByRole('navigation', { name: viewport.width === 390 ? '移动工作区' : '工作区', exact: true });
      await nav.getByRole('button', { name: '问题主题', exact: true }).click();
      const themeTrigger = page.getByRole('button', { name: '新建主题', exact: true });
      await themeTrigger.click(); modal = page.getByRole('dialog', { name: '新建主题', exact: true });
      await expect(modal).toBeVisible(); await page.mouse.click(2,2); await expect(modal).toHaveCount(0); await expect(themeTrigger).toBeFocused(); await themeTrigger.click(); await page.getByLabel('主题标题', { exact: true }).fill('登录可用性');
      await page.getByLabel('问题假设', { exact: true }).fill('帮助入口不明确');
      await page.getByLabel('主题负责人', { exact: true }).selectOption('demo-product');
      await page.screenshot({ path: `${prefix}-theme.png` });
      await page.getByRole('button', { name: '确认并创建主题', exact: true }).click();
      await expect(modal).toHaveCount(0); await expect(page.locator('.object-detail')).toContainText('登录可用性');
      await page.getByRole('button', { name: '新建改进项', exact: true }).click();
      modal = page.getByRole('dialog', { name: '新建改进项', exact: true });
      await expect(modal).toBeVisible(); await expect(page.getByRole('checkbox', { name: '登录可用性', exact: true })).toBeChecked();
      await page.getByRole('button', { name: '取消', exact: true }).click(); await expect(modal).toHaveCount(0);
      const actionTrigger = page.getByRole('button', { name: '新建改进项', exact: true });
      await actionTrigger.click(); await page.getByLabel('改进项标题', { exact: true }).fill('增加登录帮助提示');
      page.once('dialog', d => d.accept()); await page.getByRole('button', { name: '关闭弹窗', exact: true }).click();
      await expect(modal).toHaveCount(0); await expect(actionTrigger).toBeFocused();
      await actionTrigger.click(); await page.getByRole('checkbox', { name: '登录可用性', exact: true }).check();
      await page.getByLabel('改进项标题', { exact: true }).fill('增加登录帮助提示');
      await page.getByLabel('行动说明', { exact: true }).fill('增加明确帮助入口');
      await page.getByLabel('改进负责人', { exact: true }).selectOption('demo-executor');
      await page.getByLabel('计划开始时间', { exact: true }).fill('2026-09-11T08:00');
      await page.getByLabel('预计生效时间', { exact: true }).fill('2026-09-12T08:00');
      await page.getByLabel('计划验证方式', { exact: true }).fill('核对合成登录场景');
      await page.getByRole('button', { name: '关闭弹窗', exact: true }).focus(); await page.keyboard.press('Shift+Tab');
      expect(await modal.evaluate(element => element.contains(document.activeElement))).toBe(true);
      let failed = false;
      await page.route('**/api/improvements', async route => {
        if (route.request().method() === 'POST' && !failed) { failed = true; await route.fulfill({ status: 503, json: { message: '合成暂时失败，请重试' } }); }
        else await route.continue();
      });
      await page.getByRole('button', { name: '保存改进计划', exact: true }).click();
      await expect(modal.getByRole('alert')).toContainText('合成暂时失败');
      await expect(page.getByLabel('改进项标题', { exact: true })).toHaveValue('增加登录帮助提示');
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      const box = await modal.boundingBox(); expect(box!.height).toBeLessThanOrEqual(viewport.height);
      await page.screenshot({ path: `${prefix}-improvement.png` });
      await page.getByRole('button', { name: '保存改进计划', exact: true }).click();
      await expect(modal).toHaveCount(0); await expect(page.locator('.object-detail')).toContainText('增加登录帮助提示');
    } finally { await page.close(); await app.close(); await pool.end(); }
  });
}
