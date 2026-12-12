import { test, expect } from '@playwright/test';

test('clouds move, pause and resume without interrupting login input', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('账号').fill('cloud-motion-check');
  const cloud = page.locator('.login-cloud').first();
  const position = () => cloud.evaluate(element => element.getBoundingClientRect().x);
  const initial = await position();
  await expect.poll(position).toBeLessThan(initial - 2);

  await page.getByRole('button', { name: '暂停云朵' }).click();
  await expect(page.getByRole('button', { name: '继续云朵' })).toHaveAttribute('aria-pressed', 'true');
  await expect(cloud).toHaveCSS('animation-play-state', 'paused');
  // Let the compositor present the paused frame before sampling its position.
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const stopped = await position();
  await page.waitForTimeout(300);
  expect(await position()).toBeCloseTo(stopped, 1);
  await expect(page.getByLabel('账号')).toHaveValue('cloud-motion-check');
  await page.getByRole('button', { name: '继续云朵' }).click();
  await expect.poll(position).toBeLessThan(stopped - 2);

  await page.getByLabel('账号').focus();
  await page.keyboard.press('Tab');
  await expect(page.getByLabel('密码')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: '登录', exact: true })).toBeFocused();
});

test('reduced motion keeps a static sky on desktop and mobile', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const viewport of [{ width: 1280, height: 720 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    await page.goto('/');
    await expect(page.getByRole('button', { name: '登录', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '暂停云朵' })).toBeHidden();
    const positions = () => page.locator('.login-cloud').evaluateAll(elements => elements.map(element => element.getBoundingClientRect().x));
    const initial = await positions();
    await page.waitForTimeout(300);
    expect(await positions()).toEqual(initial);
    await expect(page.locator('.login-scene')).toHaveText('');
    await page.screenshot({ path: `test-results/login-background/reduced-${viewport.width}.png`, fullPage: true });
  }
});

test('login stays usable and the motion control clears the form across viewport sizes', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  for (const viewport of [
    { width: 1280, height: 720 }, { width: 1440, height: 900 },
    { width: 390, height: 844 }, { width: 360, height: 640 }, { width: 620, height: 844 },
  ]) {
    await page.setViewportSize(viewport);
    await page.goto('/');
    await expect(page.getByRole('button', { name: '登录', exact: true })).toBeVisible();
    const geometry = await page.evaluate(() => {
      const form = document.querySelector('.login-card')!.getBoundingClientRect();
      const control = document.querySelector('.login-motion-toggle')!.getBoundingClientRect();
      return {
        overflow: document.documentElement.scrollWidth > innerWidth,
        formVisible: form.top >= 0 && form.bottom <= innerHeight,
        separate: control.right <= form.left || control.left >= form.right || control.top >= form.bottom,
      };
    });
    expect(geometry).toEqual({ overflow: false, formVisible: true, separate: true });
    await page.screenshot({ path: `test-results/login-background/login-${viewport.width}x${viewport.height}.png`, fullPage: true });
  }
  expect(errors).toEqual([]);
});
