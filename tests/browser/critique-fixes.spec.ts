import { switchTo } from './role-helpers';
import { test, expect, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { createApp } from '../../server/app';
import { migrateDatabase } from '../../server/database';
import { config, credentials, writeHeaders } from '../helpers';

test.use({ timezoneId: 'Asia/Shanghai' });

const demandText = '表单校验未通过，希望显示具体修改提示。'.repeat(6);
const sourceText = demandText + '另外，订单入口不明确，需要在课程页提供入口。'.repeat(6);
const plannedStart = Date.UTC(2026, 8, 11, 8, 25, 37, 321);
type App = Awaited<ReturnType<typeof createApp>>;

async function fixture(count: number) {
  const pool = new pg.Pool({ connectionString: config.databaseUrl });
  await migrateDatabase(pool);
  await pool.query('TRUNCATE feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, analyses, probe_control');
  const app = await createApp(config, { mode: 'synthetic', async *read() {
    yield { recordId: 'polish-feedback', kind: 'complaint', content: sourceText, category: '其他', sourceStatus: null, occurredAt: 1000, updatedAt: 1000 };
  } });
  try {
    const login = await app.inject({ method: 'POST', url: '/api/login', headers: writeHeaders, payload: credentials });
    expect(login.statusCode).toBe(200);
    const headers = { ...writeHeaders, cookie: login.cookies.map(c => `${c.name}=${c.value}`).join('; ') };
    async function request(url: string, payload?: object) {
      const response = await app.inject({ url: '/api' + url, method: payload ? 'POST' : 'GET', headers, ...(payload ? { payload } : {}) });
      expect(response.statusCode, response.body).toBe(200);
      return response.json();
    }
    await request('/sync', {});
    const feedback = (await request('/feedback')).items[0];
    const themes = [];
    for (let i = 0; i < count; i++) {
      themes.push(await request('/themes', { operationId: randomUUID(), feedbackId: feedback.id, revision: feedback.revision, title: `审查主题 ${i + 1}`, hypothesis: '合成场景中的操作入口需要改善', owner: 'demo-product', confirmed: true }));
    }
    const governance = await request(`/feedback/${feedback.id}/governance`);
    const demandId = randomUUID();
    const saved = await request(`/feedback/${feedback.id}/governance`, { operationId: randomUUID(), revision: feedback.revision, version: governance.version, reason: '合成回归', demand: { id: demandId, text: demandText, evidence: demandText, category: '服务与沟通', severity: 'P2', owner: 'demo-product', notes: '' } });
    await request(`/feedback/${feedback.id}/attribution`, { operationId: randomUUID(), revision: feedback.revision, version: saved.version, demandId, themeId: themes[0].id, themeVersion: themes[0].version, reason: '合成归因' });
    const latestThemes = await request('/themes');
    const improvements = [];
    for (let i = 0; i < count; i++) {
      const related = i === count - 1 ? [themes[0].id, themes[i].id] : [themes[i].id];
      improvements.push(await request('/improvements', { operationId: randomUUID(), themes: related.map(id => ({ id, version: latestThemes.find((t: { id: string }) => t.id === id).version })), title: `审查改进 ${i + 1}`, description: '核对提示与返回路径', owner: 'demo-executor', plannedStart, expectedAt: plannedStart + 86400000, verification: '检查合成场景' }));
    }
    return { app, pool, themes, improvements, request };
  } catch (error) { await app.close(); await pool.end(); throw error; }
}

async function login(page: Page, app: App, width: number) {
  await page.setViewportSize({ width, height: width === 390 ? 844 : 720 });
  await page.goto(await app.listen({ port: 0, host: '127.0.0.1' }));
  await page.getByLabel('账号').fill(credentials.username);
  await page.getByLabel('密码').fill(credentials.password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
}
function nav(page: Page, width: number) {
  return page.getByRole('navigation', { name: width === 390 ? '移动工作区' : '工作区', exact: true });
}
async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual((await page.viewportSize())!.width);
}

for (const width of [1280, 390]) {
  test(`associated objects and list returns stay in context at ${width}px`, async ({ page }, testInfo) => {
    const f = await fixture(8);
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));
    try {
      await login(page, f.app, width);
      await nav(page, width).getByRole('button', { name: '问题主题', exact: true }).click();
      const row = page.locator('.object-button').filter({ hasText: '审查主题 8' });
      await row.scrollIntoViewIfNeeded();
      const listY = await page.evaluate(() => scrollY);
      await row.click();
      await expect(page.getByRole('heading', { name: '审查主题 8', exact: true })).toBeVisible();
      if (width === 390) {
        await expect(page.getByRole('button', { name: '返回主题列表', exact: true })).toBeFocused();
        await expect(page.locator('.object-list')).toBeHidden();
        await page.getByRole('button', { name: '返回主题列表', exact: true }).click();
        await expect(row).toBeFocused();
        await expect.poll(() => page.evaluate(() => scrollY)).toBeCloseTo(listY, 0);
        await row.click();
        await expect(page.getByRole('heading', { name: '审查主题 8', exact: true })).toBeInViewport();
      }
      await nav(page, width).getByRole('button', { name: '改进项', exact: true }).click();
      await page.locator('.object-button').filter({ hasText: '审查改进 7' }).click();
      const related = page.getByRole('button', { name: '查看关联主题', exact: true });
      await related.scrollIntoViewIfNeeded();
      const originY = await page.evaluate(() => scrollY);
      await related.click();
      await expect(page.getByRole('heading', { name: '审查主题 7', exact: true })).toBeVisible();
      await page.getByRole('button', { name: '返回改进项', exact: true }).click();
      await expect(page.getByRole('heading', { name: '审查改进 7', exact: true })).toBeVisible();
      await expect(related).toBeFocused();
      await expect.poll(() => page.evaluate(() => scrollY)).toBeCloseTo(originY, 0);
      if (width === 390) {
        await page.getByRole('button', { name: '返回改进项列表', exact: true }).click();
        await expect(page.locator('.object-button').filter({ hasText: '审查改进 7' })).toBeFocused();
      }
      await page.locator('.object-button').filter({ hasText: '审查改进 8' }).click();
      await related.click();
      const chooser = page.getByRole('dialog', { name: '查看关联主题', exact: true });
      await expect(chooser.locator('.related-theme-options .button')).toHaveCount(2);
      await expect(chooser.getByRole('button', { name: '审查主题 2', exact: true })).toHaveCount(0);
      await chooser.getByRole('button', { name: '审查主题 1', exact: true }).click();
      await expect(page.getByRole('heading', { name: '审查主题 1', exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: demandText + ' · 查看反馈', exact: true })).toBeVisible();
      await noOverflow(page);
      await page.screenshot({ path: testInfo.outputPath('theme-detail.png'), fullPage: true });
      await expect(page.getByRole('button', { name: '返回改进项', exact: true })).toBeVisible();
      await page.getByRole('button', { name: '退出登录', exact: true }).click();
      await page.getByLabel('账号').fill(credentials.username);
      await page.getByLabel('密码').fill(credentials.password);
      await page.getByRole('button', { name: '登录', exact: true }).click();
      await nav(page, width).getByRole('button', { name: '问题主题', exact: true }).click();
      await expect(page.getByRole('button', { name: '返回改进项', exact: true })).toHaveCount(0);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
      f.app.server.closeAllConnections();
      await f.app.close();
      await f.pool.end();
    }
  });

  test(`source reference and plan edits preserve input at ${width}px`, async ({ page }, testInfo) => {
    const f = await fixture(2);
    try {
      // Stub only the clipboard boundary so the test does not replace the user's clipboard.
      await page.addInitScript(() => { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => { document.documentElement.dataset.copiedSource = text; } } }); });
      await login(page, f.app, width);
      // This fixture is already attributed; select its queue instead of the default 待处理.
      await page.getByRole('tab', { name: /^已归因/ }).click();
      await page.locator('.feedback-row').click();
      await expect(page.getByRole('heading', { level: 2, name: '反馈 polish-feedback', exact: true })).toBeVisible();
      await expect(page.locator('.detail .feedback-quote blockquote')).toHaveText(sourceText);
      await page.screenshot({ path: testInfo.outputPath('feedback-detail.png') });
      const trigger = page.getByRole('button', { name: '编辑诉求 1', exact: true });
      await trigger.click();
      const dialog = page.getByRole('dialog', { name: '编辑诉求', exact: true });
      await expect(page.getByLabel('诉求表述', { exact: true })).toBeFocused();
      await expect(dialog.locator('.demand-source blockquote')).toHaveText(sourceText);
      await expect(dialog.locator('.demand-source .caption')).toContainText('polish-feedback · 修订 1');
      await dialog.getByRole('button', { name: '复制正文', exact: true }).click();
      await expect(dialog.getByRole('status')).toHaveText('正文已复制');
      expect(await page.evaluate(() => document.documentElement.dataset.copiedSource)).toBe(sourceText);
      await page.getByLabel('正文依据', { exact: true }).fill('仍需保留的依据草稿');
      await dialog.locator('.demand-source summary').click();
      await expect(page.getByLabel('正文依据', { exact: true })).toHaveValue('仍需保留的依据草稿');
      await dialog.locator('.demand-source summary').click();
      page.once('dialog', d => d.dismiss()); await page.keyboard.press('Escape');
      await expect(page.getByLabel('正文依据', { exact: true })).toHaveValue('仍需保留的依据草稿');
      await noOverflow(page);
      await page.screenshot({ path: testInfo.outputPath('demand-source.png') });
      page.once('dialog', d => d.accept()); await page.keyboard.press('Escape');
      await expect(trigger).toBeFocused();
      await nav(page, width).getByRole('button', { name: '改进项', exact: true }).click();
      await page.locator('.object-button').filter({ hasText: '审查改进 1' }).click();
      await switchTo(page,config.accounts[2]);
      await nav(page,width).getByRole('button',{name:'改进项',exact:true}).click();
      await page.locator('.object-button').filter({hasText:'审查改进 1'}).click();
      const edit = page.getByRole('button', { name: '变更计划', exact: true });
      await edit.click();
      await expect(page.getByLabel('计划开始时间', { exact: true })).toHaveValue('2026-09-11T16:25');
      await expect(page.getByLabel('预计生效时间', { exact: true })).toHaveValue('2026-09-12T16:25');
      await page.screenshot({ path: testInfo.outputPath('plan-prefilled.png') });
      await page.getByLabel('预计生效时间', { exact: true }).fill('2026-09-15T09:30');
      await page.getByLabel('计划变更原因', { exact: true }).fill('仅延长预计生效时间');
      let rejected = false;
      await page.route('**/api/improvements/*/transition', async route => {
        if (!rejected) { rejected = true; await route.fulfill({ status: 503, json: { message: '合成保存失败，请重试' } }); }
        else await route.continue();
      });
      await page.getByRole('button', { name: '保存修改', exact: true }).click();
      await expect(page.getByRole('alert')).toContainText('合成保存失败');
      await expect(page.getByLabel('计划开始时间', { exact: true })).toHaveValue('2026-09-11T16:25');
      await expect(page.getByLabel('预计生效时间', { exact: true })).toHaveValue('2026-09-15T09:30');
      await page.screenshot({ path: testInfo.outputPath('plan-edit.png') });
      await page.getByRole('button', { name: '保存修改', exact: true }).click();
      await expect(page.getByRole('dialog')).toHaveCount(0);
      const updated = await f.request('/improvements/' + f.improvements[0].id);
      expect(updated.plannedStart).toBe(plannedStart);
      expect(updated.expectedAt).toBe(Date.UTC(2026, 8, 15, 1, 30));
      await expect(edit).toBeFocused();
      await noOverflow(page);
    } finally {
      await page.close();
      f.app.server.closeAllConnections();
      await f.app.close();
      await f.pool.end();
    }
  });
}
