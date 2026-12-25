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


test('Telegram online bridge exposes authenticated combat methods and compares cloud profile', async ({ page }) => {
  await page.addInitScript(() => {
    window.VEK_API_BASE = 'https://api.example';
    window.Telegram = { WebApp: { initData: 'mock-telegram-init-data' } };
  });
  await page.route('https://api.example/api/auth/telegram', route => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ ok: true, token: 'mock-session-token', expiresAt: Math.floor(Date.now()/1000)+3600, player: { id: 'test-player' } })
  }));
  await page.route('https://api.example/api/player/me', route => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ ok: true, cloudSave: { schemaVersion: 1, revision: 1, updatedAt: 1 } })
  }));
  await page.route('https://api.example/api/player/save', async route => {
    const snapshot = await page.evaluate(() => window.VEK_GAME_BRIDGE.getCombatProfile());
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, schemaVersion: 1, revision: 1, updatedAt: 1, snapshot }) });
  });
  await page.route('https://api.example/api/expeditions/active', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, expedition: null })
  }));
  await page.goto('/');
  await expect.poll(() => page.evaluate(() => window.VEK_ONLINE?.connected)).toBe(true);
  await expect.poll(() => page.evaluate(() => window.VEK_ONLINE?.cloudSave?.revision)).toBe(1);
  const result = await page.evaluate(async () => ({
    profileMatches: await window.VEK_ONLINE.isProfileInSync(),
    hasStart: typeof window.VEK_ONLINE.startExpedition === 'function',
    hasAction: typeof window.VEK_ONLINE.sendCombatAction === 'function',
    hasActive: typeof window.VEK_ONLINE.getActiveExpedition === 'function'
  }));
  expect(result).toEqual({ profileMatches: true, hasStart: true, hasAction: true, hasActive: true });
});
