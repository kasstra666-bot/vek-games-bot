const { test, expect } = require('@playwright/test');

test('online foundation loads without Telegram and keeps local play available', async ({ page }) => {
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto('/');
  await expect(page.locator('#onlineStatus')).toContainText('ОЖИДАНИЕ TELEGRAM');
  await expect(page.locator('#home')).toBeVisible();
  await expect(page.locator('#credits')).not.toBeEmpty();
  expect(pageErrors).toEqual([]);
});

test('online client is included without changing legacy save key', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(() => ({
    onlineClientLoaded: typeof window.VEK_ONLINE !== 'undefined',
    legacySaveKey: localStorage.getItem('vek-demo-save'),
    statusExists: !!document.getElementById('onlineStatus')
  }));
  expect(result.statusExists).toBeTruthy();
  expect(result.legacySaveKey).not.toBeNull();
  const legacy = JSON.parse(result.legacySaveKey);
  expect(legacy).toHaveProperty('credits');
  expect(legacy).toHaveProperty('inventory');
  expect(result.onlineClientLoaded).toBeFalsy();
});
