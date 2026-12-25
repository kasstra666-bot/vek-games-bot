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


test('Telegram UI hydrates from the cloud snapshot and routes class selection to the server', async ({ page }) => {
  await page.route('https://telegram.org/js/telegram-web-app.js', route => route.fulfill({
    contentType: 'application/javascript',
    body: 'window.Telegram = { WebApp: { initData: "signed-test-init-data", ready() {}, expand() {} } };'
  }));
  await page.route('**/api/auth/telegram', route => route.fulfill({
    json: { token: 'test-token', expiresAt: Math.floor(Date.now() / 1000) + 3600, player: { id: '424242' } }
  }));
  await page.route('**/api/player/me', route => route.fulfill({
    json: { ok: true, cloudSave: { schemaVersion: 1, revision: 4, updatedAt: 1 }, snapshot: {
      credits: 100, xp: 0, level: 1, health: 100, playerClass: 'scout', classSelectionConfirmed: false,
      skillPoints: 0, skills: {}, inventory: { jacket: 1, medkit: 1, cell: 2, scrap: 4, fabric: 3 }
    } }
  }));
  let classPayload = null;
  await page.route('**/api/player/class/select', async route => {
    classPayload = route.request().postDataJSON();
    await route.fulfill({ json: { ok: true, playerClass: 'soldier', health: 120, classChangedAt: Date.now(), revision: 5,
      snapshot: { credits: 100, xp: 0, level: 1, health: 120, playerClass: 'soldier', classChangedAt: Date.now(),
        classSelectionConfirmed: true, skillPoints: 0, skills: {}, inventory: { jacket: 1, medkit: 1, cell: 2, scrap: 4, fabric: 3 } } } });
  });
  await page.addInitScript(() => localStorage.setItem('vek-demo-save', JSON.stringify({ credits: 999999, level: 99, inventory: { core: 999 } })));
  await page.goto('/');
  await expect(page.locator('#onlineStatus')).toContainText('ПЕРСОНАЖ ПОЛУЧЕН');
  await page.evaluate(() => setClass('soldier'));
  await expect.poll(() => classPayload).toEqual({ playerClass: 'soldier', expectedRevision: 4 });
  const result = await page.evaluate(() => ({
    playerClass: window.VEK_ONLINE.snapshot.playerClass,
    revision: window.VEK_ONLINE.cloudSave.revision,
    credits: document.querySelector('#credits')?.textContent
  }));
  expect(result).toEqual({ playerClass: 'soldier', revision: 5, credits: '100' });
  const localSave = await page.evaluate(() => JSON.parse(localStorage.getItem('vek-demo-save')));
  expect(localSave).toEqual({ credits: 999999, level: 99, inventory: { core: 999 } });
});

test('Telegram skill upgrades use the server snapshot and revision', async ({ page }) => {
  await page.route('https://telegram.org/js/telegram-web-app.js', route => route.fulfill({
    contentType: 'application/javascript',
    body: 'window.Telegram = { WebApp: { initData: "signed-test-init-data", ready() {}, expand() {} } };'
  }));
  await page.route('**/api/auth/telegram', route => route.fulfill({
    json: { token: 'test-token', expiresAt: Math.floor(Date.now() / 1000) + 3600, player: { id: '424242' } }
  }));
  await page.route('**/api/player/me', route => route.fulfill({
    json: { ok: true, cloudSave: { schemaVersion: 1, revision: 7, updatedAt: 1 }, snapshot: {
      credits: 100, xp: 0, level: 1, health: 100, playerClass: 'scout', classSelectionConfirmed: true,
      skillPoints: 3, skills: {}, inventory: { jacket: 1, medkit: 1, cell: 2, scrap: 4, fabric: 3 }
    } }
  }));
  let upgradePayload = null;
  await page.route('**/api/player/skills/upgrade', async route => {
    upgradePayload = route.request().postDataJSON();
    await route.fulfill({ json: { ok: true, skillId: 'power', level: 1, skillPoints: 2, revision: 8,
      snapshot: { credits: 100, xp: 0, level: 1, health: 100, playerClass: 'scout', classSelectionConfirmed: true,
        skillPoints: 2, skills: { power: 1 }, inventory: { jacket: 1, medkit: 1, cell: 2, scrap: 4, fabric: 3 } } } });
  });
  await page.goto('/');
  await expect(page.locator('#onlineStatus')).toContainText('ПЕРСОНАЖ ПОЛУЧЕН');
  await page.evaluate(() => upgradeSkill('power'));
  await expect.poll(() => upgradePayload).toEqual({ skillId: 'power', expectedRevision: 7 });
  const result = await page.evaluate(() => ({
    level: window.VEK_ONLINE.snapshot.skills.power,
    points: window.VEK_ONLINE.snapshot.skillPoints,
    revision: window.VEK_ONLINE.cloudSave.revision
  }));
  expect(result).toEqual({ level: 1, points: 2, revision: 8 });
});
