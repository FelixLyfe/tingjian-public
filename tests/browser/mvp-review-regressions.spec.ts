import { randomUUID } from 'node:crypto';
import { test, expect, type Page } from '@playwright/test';
import pg from 'pg';
import { createServer, type ViteDevServer } from 'vite';
import { createApp } from '../../server/app';
import { migrateDatabase } from '../../server/database';
import { config } from '../helpers';
import { accounts, dayConfig, daySource, actionFixture, arrangement, completedAction, observation } from '../day-three-helpers';

async function login(page: Page, address: string, index: number) {
  await page.goto(address);
  await page.getByLabel('账号').fill(accounts[index].username);
  await page.getByLabel('密码').fill(accounts[index].password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
}

async function withDemo(page: Page, run: (app: Awaited<ReturnType<typeof createApp>>, address: string) => Promise<void>) {
  const pool = new pg.Pool({ connectionString: config.databaseUrl });
  await migrateDatabase(pool);
  await pool.query('TRUNCATE feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, analyses, probe_control');
  const app = await createApp(dayConfig, daySource);
  let dev: ViteDevServer | undefined;
  try {
    const address = await app.listen({ port: 0, host: '127.0.0.1' });
    dev = await createServer({ server: { host: '127.0.0.1', port: 0, proxy: { '^/api/': address } } });
    await dev.listen();
    await run(app, dev.resolvedUrls!.local[0]);
  } finally { await page.close(); await dev?.close(); await app.close(); await pool.end(); }
}

for (const action of ['submit', 'accept'] as const) {
test(`revoked improvement evidence cannot return through a delayed ${action} response`, async ({ page }) => {
  const pool = new pg.Pool({ connectionString: config.databaseUrl });
  await migrateDatabase(pool);
  await pool.query('TRUNCATE feedback, source_state, deleted_feedback, feedback_governance, themes, improvements, analyses, probe_control');
  let corrected = false;
  const app = await createApp(dayConfig, { ...daySource, async *read() {
    yield { recordId: 'day-three', kind: 'complaint', content: corrected ? '需要登录帮助。' : '登录失败，退款未到账。', category: '其他', sourceStatus: null, occurredAt: 1000, updatedAt: corrected ? 2000 : 1000 };
  } });
  let dev: ViteDevServer | undefined;
  let releaseResponse = () => {};
  try {
    const f = await actionFixture(app);
    const verificationUrl = `/api/improvements/${f.item.id}/verification`;
    if (action === 'accept') {
      const start = Date.now() + 600_000;
      const submitted = await app.inject({ method: 'POST', url: verificationUrl, headers: f.executor, payload: { ...arrangement(), releasedAt: Date.now() - 1000, windowStart: start, windowEnd: start + 60_000 } });
      expect(submitted.statusCode).toBe(200);
    }
    const address = await app.listen({ port: 0, host: '127.0.0.1' });
    dev = await createServer({ server: { host: '127.0.0.1', port: 0, proxy: { '^/api/': address } } });
    await dev.listen();
    await login(page, dev.resolvedUrls!.local[0], action === 'submit' ? 1 : 2);
    await page.getByRole('navigation', { name: '工作区', exact: true }).getByRole('button', { name: '改进项', exact: true }).click();
    await page.getByRole('button', { name: action === 'submit' ? /补充登录提示.*执行中/ : /补充登录提示.*待验证/ }).click();
    if (action === 'submit') {
      await page.getByRole('button', { name: '安排改进验证', exact: true }).click();
      for (const [label, value] of [
        ['本轮验证方式', '合成提示核对'], ['本轮生效版本', 'synthetic-v1'],
        ['本轮生效时间', '1970-01-02T08:00'], ['本轮执行证据引用', '合成执行记录'],
        ['验证窗口开始', '1970-01-02T09:00'], ['验证窗口结束', '1970-01-02T10:00'],
      ]) await page.getByLabel(label, { exact: true }).fill(value);
      await page.getByLabel('改进验证人', { exact: true }).selectOption('demo-verifier');
    }

    let committed!: () => void;
    const saved = new Promise<void>(resolve => { committed = resolve; });
    const gate = new Promise<void>(resolve => { releaseResponse = resolve; });
    const settled = new Promise<void>(resolve => {
      const done = (request: import('@playwright/test').Request) => { if (request.url().endsWith(verificationUrl)) resolve(); };
      page.on('requestfinished', done); page.on('requestfailed', done);
    });
    await page.route(`**${verificationUrl}`, async route => {
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      committed();
      await gate;
      try { await route.fulfill({ response }); } catch { /* Revocation may abort this response. */ }
    });
    await page.getByRole('button', { name: action === 'submit' ? '提交验证安排' : '接受验证安排', exact: true }).click();
    await saved;
    corrected = true;
    expect((await app.inject({ method: 'POST', url: '/api/sync', headers: f.product })).statusCode).toBe(200);
    const detail = page.locator('.object-detail');
    await expect(detail.locator('h2')).toHaveText('改进项（依据变更，待复核）', { timeout: 6000 });
    releaseResponse();
    await settled;
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    expect(await detail.innerText()).not.toContain('合成执行记录');
    expect(await detail.locator('h2').innerText()).toBe('改进项（依据变更，待复核）');
    expect((await app.inject({ url: `/api/improvements/${f.item.id}`, headers: f.product })).json()).toMatchObject({ evidenceInsufficient: true, review: null });
  } finally { releaseResponse(); await page.close(); await dev?.close(); await app.close(); await pool.end(); }
});
}

test('improvement owner selection excludes accounts without execution capability', async ({ page }) => {
  await withDemo(page, async (app, address) => {
    await actionFixture(app);
    await login(page, address, 0);
    await page.getByRole('navigation', { name: '工作区', exact: true }).getByRole('button', { name: '改进项', exact: true }).click();
    await page.getByRole('button', { name: '新建改进项', exact: true }).click();
    const owner = page.getByLabel('改进负责人', { exact: true });
    await expect(owner.locator('option[value="demo-executor"]')).toHaveCount(1);
    expect(await owner.locator('option[value="demo-verifier"]').count()).toBe(0);
  });
});

for (const kind of ['improvement', 'theme'] as const) {
  test(`${kind} verification locks submitted fields and restores editing after failure`, async ({ page }) => {
    let release = () => {};
    try {
      await withDemo(page, async (app, address) => {
        const f = kind === 'improvement' ? await actionFixture(app) : await completedAction(app);
        async function post(url: string, payload: object, headers = f.product) {
          const response = await app.inject({ method: 'POST', url, headers, payload });
          expect(response.statusCode).toBe(200);
        }
        if (kind === 'improvement') {
          const url = `/api/improvements/${f.item.id}/verification`;
          await post(url, arrangement(), f.executor);
          await post(url, { operationId: randomUUID(), version: 3, round: 1, action: 'accept' }, f.verifier);
        } else {
          await post(`/api/themes/${f.theme.id}/verification`, observation(f.item));
        }
        await login(page, address, 2);
        const nav = page.getByRole('navigation', { name: '工作区', exact: true });
        await nav.getByRole('button', { name: kind === 'improvement' ? '改进项' : '问题主题', exact: true }).click();
        await page.getByRole('button', { name: kind === 'improvement' ? /补充登录提示.*待验证/ : /登录可用性.*待验证/ }).click();
        await page.getByRole('button', { name: kind === 'improvement' ? '登记改进验证结论' : '登记主题验证结论', exact: true }).click();
        if (kind === 'improvement') await page.getByLabel('改进验证结论', { exact: true }).selectOption('true');
        else await page.getByLabel('主题验证结论', { exact: true }).selectOption('true');
        await page.getByLabel(kind === 'improvement' ? '实际核对结果' : '实际观察结果', { exact: true }).fill('合成核对结果');
        const evidence = page.getByLabel(kind === 'improvement' ? '核对依据引用' : '观察依据引用', { exact: true });
        await evidence.fill('提交时的合成证据');
        const url = kind === 'improvement' ? `/api/improvements/${f.item.id}/verification` : `/api/themes/${f.theme.id}/verification`;
        const submit = page.getByRole('dialog').getByRole('button', { name: kind === 'improvement' ? '登记改进验证结论' : '登记主题验证结论', exact: true });
        for (const fails of [true, false]) {
          let entered!: () => void;
          const received = new Promise<void>(resolve => { entered = resolve; });
          const gate = new Promise<void>(resolve => { release = resolve; });
          await page.route(`**${url}`, async route => {
            entered(); await gate;
            if (fails) await route.fulfill({ status: 503, json: { message: '合成保存失败' } });
            else await route.continue();
          });
          await submit.click(); await received;
          await expect(page.getByRole('button', { name: '关闭弹窗', exact: true })).toBeDisabled();
          expect(await evidence.isDisabled()).toBe(true);
          if (kind === 'improvement') expect(await page.getByLabel('改进验证结论', { exact: true }).isDisabled()).toBe(true);
          else expect(await page.getByLabel('主题验证结论', { exact: true }).isDisabled()).toBe(true);
          release();
          if (fails) {
            await expect(page.getByRole('dialog').getByRole('alert')).toContainText('合成保存失败');
            await expect(evidence).toBeEnabled();
            await expect(evidence).toHaveValue('提交时的合成证据');
            await evidence.fill('失败后重新核对的证据');
          } else {
            await expect(page.getByRole('dialog')).toHaveCount(0);
            const stored = (await app.inject({ url: url.replace('/verification', ''), headers: f.product })).json();
            expect(kind === 'improvement' ? stored.review.result.evidence : stored.observation.submission.evidence).toBe('失败后重新核对的证据');
          }
          await page.unroute(`**${url}`);
        }
      });
    } finally { release(); }
  });
}

test('product reviewers can govern feedback and create themes while technical owners cannot', async ({ page }) => {
  await withDemo(page, async (app, address) => {
    const f = await actionFixture(app);
    expect((await app.inject({ url: '/api/governance/config', headers: f.verifier })).json().enabled).toBe(true);
    await login(page, address, 2);
    await page.getByRole('navigation', { name: '工作区', exact: true }).getByRole('button', { name: '问题主题', exact: true }).click();
    const settings = page.waitForResponse(response => response.url().endsWith('/api/governance/config'));
    await page.getByRole('button', { name: '新建主题', exact: true }).click();
    await settings;
    await page.getByLabel('主题标题', { exact: true }).fill('独立主题管理创建');
    await page.getByLabel('问题假设', { exact: true }).fill('当前登录场景需要核对');
    const owner = page.getByLabel('主题负责人', { exact: true });
    expect(await owner.locator('option[value="demo-verifier"]').count()).toBe(1);
    await owner.selectOption('demo-verifier');
    await page.getByRole('button', { name: '确认并创建主题', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.locator('.object-detail h2')).toHaveText('独立主题管理创建');
    const themes = (await app.inject({ url: '/api/themes', headers: f.product })).json();
    expect(themes.find((theme: { title: string }) => theme.title === '独立主题管理创建')).toMatchObject({ owner: 'demo-verifier', status: '已确认' });
    const denied = await app.inject({ method: 'POST', url: '/api/themes', headers: f.executor, payload: { operationId: randomUUID(), feedbackId: f.feedback.id, revision: 1, title: '不可越权创建', hypothesis: '合成核对', owner: 'demo-executor', confirmed: true } });
    expect(denied.statusCode).toBe(403);
  });
});

test('creating a theme inside attribution assigns the demand and closes the dialog', async ({ page }) => {
  await withDemo(page, async (app, address) => {
    const f = await actionFixture(app);
    const demandId = randomUUID();
    const saved = await app.inject({ method: 'POST', url: `/api/feedback/${f.feedback.id}/governance`, headers: f.product, payload: {
      operationId: randomUUID(), revision: 1, version: 0, reason: '',
      demand: { id: demandId, text: '登录失败', evidence: '登录失败', category: '账号与隐私', severity: 'P2', owner: 'demo-product', notes: '' },
    } });
    expect(saved.statusCode).toBe(200);
    await login(page, address, 0);
    await page.getByRole('tab', { name: '待归因 1', exact: true }).click();
    await page.locator('.feedback-row').click();
    await page.getByRole('button', { name: '关联主题 1', exact: true }).click();
    await page.getByRole('button', { name: '新建主题', exact: true }).click();
    await page.getByLabel('主题标题', { exact: true }).fill('关联时创建的主题');
    await page.getByLabel('问题假设', { exact: true }).fill('登录需要核对');
    await page.getByLabel('主题负责人', { exact: true }).selectOption('demo-product');
    await page.getByRole('button', { name: '新建主题并设为主归因', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '关闭弹窗', exact: true })).toHaveCount(0);
    const governance = (await app.inject({ url: `/api/feedback/${f.feedback.id}/governance`, headers: f.product })).json();
    expect(governance.demands.find((demand: { id: string }) => demand.id === demandId)).toMatchObject({ status: '已归因', themeId: expect.any(String) });
  });
});
