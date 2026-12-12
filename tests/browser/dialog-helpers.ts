import { expect, type Page } from '@playwright/test';

export async function openFormDialog(page: Page, triggerName: string, title = triggerName) {
  const trigger = page.getByRole('button', { name: triggerName, exact: true });
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: title, exact: true });
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await trigger.click();
  await expect(dialog).toBeVisible();
  await expect(page.locator('dialog[open]')).toHaveCount(1);
}

export async function retainDialogDraft(page: Page) {
  let confirmations = 0;
  const dismiss = async (confirmation: import('@playwright/test').Dialog) => { confirmations++; await confirmation.dismiss(); };
  page.on('dialog', dismiss);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeVisible();
  expect(confirmations).toBe(1);
  page.off('dialog', dismiss);
}

export async function captureDialog(page: Page, name: string) {
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  const bounds = await dialog.boundingBox();
  expect(bounds!.height).toBeLessThanOrEqual(page.viewportSize()!.height);
  await page.screenshot({ path: `test-results/screenshots/unified-dialogs/${name}.png`, fullPage: true });
  const viewport = page.viewportSize()!;
  if (viewport.width > 620) {
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    expect((await dialog.boundingBox())!.height).toBeLessThanOrEqual(844);
    await page.screenshot({ path: `test-results/screenshots/unified-dialogs/${name}-narrow.png`, fullPage: true });
    await page.setViewportSize(viewport);
  }
}
