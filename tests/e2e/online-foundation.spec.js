const { test, expect } = require('@playwright/test');

test('online bootstrap waits for Telegram and does not expose a local-import path', async ({ page }) => {
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto('/');
  await expect(page.locator('#onlineStatus')).toContainText('ОЖИДАНИЕ TELEGRAM');
  await expect(page.locator('#home')).toBeVisible();
  await expect(page.locator('#credits')).not.toBeEmpty();
  await expect(page.locator('.online-import-btn')).toHaveCount(0);
  expect(pageErrors).toEqual([]);
});

test('online client no longer exposes a local-save import control', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(() => ({
    statusExists: !!document.getElementById('onlineStatus'),
    importButtons: document.querySelectorAll('.online-import-btn').length,
    clientSource: [...document.scripts].find(script => script.src.includes('online-client.js'))?.src || ''
  }));
  expect(result.statusExists).toBeTruthy();
  expect(result.importButtons).toBe(0);
  expect(result.clientSource).toContain('online-client.js');
});
