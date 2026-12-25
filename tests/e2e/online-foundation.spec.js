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


test('Telegram skill upgrades use the server and its cloud revision', async ({ page }) => {
  // The page loads Telegram's official WebApp script in <head>; stub that script
  // itself so it cannot overwrite the test identity before online-client.js runs.
  await page.route('https://telegram.org/js/telegram-web-app.js', route => route.fulfill({
    contentType: 'application/javascript',
    body: 'window.Telegram = { WebApp: { initData: "signed-test-init-data", ready() {}, expand() {} } };'
  }));
  await page.route('**/api/auth/telegram', route => route.fulfill({
    json: { token: 'test-token', expiresAt: Math.floor(Date.now() / 1000) + 3600, player: { id: '424242' } }
  }));
  await page.route('**/api/player/me', route => route.fulfill({
    json: { ok: true, cloudSave: { schemaVersion: 1, revision: 7, updatedAt: 1 }, snapshot: { skillPoints: 3, skills: {} } }
  }));
  let upgradePayload = null;
  await page.route('**/api/player/skills/upgrade', async route => {
    upgradePayload = route.request().postDataJSON();
    await route.fulfill({ json: {
      ok: true, skillId: 'power', level: 1, skillPoints: 2, revision: 8,
      snapshot: { skillPoints: 2, skills: { power: 1 } }
    } });
  });
  await page.goto('/');
  await expect(page.locator('#onlineStatus')).toContainText('ПЕРСОНАЖ ПОЛУЧЕН');
  await page.evaluate(() => upgradeSkill('power'));
  await expect.poll(() => upgradePayload).toEqual({ skillId: 'power', expectedRevision: 7 });
  const online = await page.evaluate(() => ({
    revision: window.VEK_ONLINE.cloudSave.revision,
    level: window.VEK_ONLINE.snapshot.skills.power,
    points: window.VEK_ONLINE.snapshot.skillPoints
  }));
  expect(online).toEqual({ revision: 8, level: 1, points: 2 });
});
