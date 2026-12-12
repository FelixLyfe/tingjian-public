import type { Page } from '@playwright/test';
export async function loginAs(page:Page,account:{username:string;password:string}) {
  await page.getByLabel('账号').fill(account.username);
  await page.getByLabel('密码').fill(account.password);
  await page.getByRole('button',{name:'登录',exact:true}).click();
  await page.getByRole('heading',{name:'反馈收件箱',exact:true}).waitFor();
}
export async function switchTo(page:Page,account:{username:string;password:string}) {
  await page.getByRole('button',{name:'退出登录',exact:true}).click();
  await loginAs(page,account);
}
