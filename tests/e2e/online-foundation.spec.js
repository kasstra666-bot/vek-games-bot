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


test('Telegram session hydrates the UI from the server and ignores legacy browser progress', async ({ page }) => {
  await page.route('https://telegram.org/js/telegram-web-app.js', route => route.fulfill({ status: 200, contentType: 'application/javascript', body: 'window.Telegram = window.Telegram || {};' }));
  await page.addInitScript(() => {
    localStorage.setItem('vek-demo-save', JSON.stringify({ level: 99, credits: 999999, skillPoints: 999 }));
    window.Telegram = { WebApp: { initData: 'signed-test-init-data', ready() {}, expand() {}, initDataUnsafe: { user: { first_name: 'Тест' } } } };
  });
  await page.route('**/api/auth/telegram', route => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ ok: true, token: 'test-session-token', expiresAt: 9999999999, player: { id: '424242', firstName: 'Тест' } })
  }));
  await page.route('**/api/player/me', route => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ ok: true, cloudSave: { schemaVersion: 1, revision: 1, updatedAt: 1 }, snapshot: {
      credits: 100, xp: 0, level: 1, health: 100, skillPoints: 0, playerClass: 'scout',
      inventory: { jacket: 1, medkit: 1, cell: 2, scrap: 4, fabric: 3 }, equipment: {}, skills: {}
    } })
  }));
  await page.goto('/');
  await expect(page.locator('#onlineStatus')).toContainText('СЕРВЕРНЫЙ ПЕРСОНАЖ');
  await expect(page.locator('#level')).toHaveText('1');
  await expect(page.locator('#credits')).toHaveText('100');
  const legacy = await page.evaluate(() => JSON.parse(localStorage.getItem('vek-demo-save')));
  expect(legacy.level).toBe(99);
  expect(legacy.credits).toBe(999999);
});


test('skill progression is submitted as a server command and uses the returned cloud state', async ({ page }) => {
  let submitted = null;
  await page.route('https://telegram.org/js/telegram-web-app.js', route => route.fulfill({ status: 200, contentType: 'application/javascript', body: 'window.Telegram = window.Telegram || {};' }));
  await page.addInitScript(() => {
    window.Telegram = { WebApp: { initData: 'signed-test-init-data', ready() {}, expand() {}, initDataUnsafe: { user: { first_name: 'Тест' } } } };
  });
  await page.route('**/api/auth/telegram', route => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ ok: true, token: 'test-session-token', expiresAt: 9999999999, player: { id: '424242', firstName: 'Тест' } })
  }));
  await page.route('**/api/player/me', route => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ ok: true, cloudSave: { schemaVersion: 1, revision: 6, updatedAt: 1 }, snapshot: {
      credits: 100, xp: 0, level: 1, health: 100, skillPoints: 1, playerClass: 'scout',
      inventory: { jacket: 1, medkit: 1, cell: 2, scrap: 4, fabric: 3 }, equipment: {}, skills: {}
    } })
  }));
  await page.route('**/api/player/skill/upgrade', async route => {
    submitted = JSON.parse(route.request().postData());
    await route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ ok: true, skillId: 'power', skillLevel: 1,
        cloudSave: { schemaVersion: 1, revision: 7, updatedAt: 2 },
        snapshot: { credits: 100, xp: 0, level: 1, health: 100, skillPoints: 0, playerClass: 'scout',
          inventory: { jacket: 1, medkit: 1, cell: 2, scrap: 4, fabric: 3 }, equipment: {}, skills: { power: 1 } }
      })
    });
  });
  await page.goto('/');
  await expect(page.locator('#onlineStatus')).toContainText('СЕРВЕРНЫЙ ПЕРСОНАЖ');
  await page.evaluate(() => show('profile'));
  await page.locator('#skillTree .skill-card button:not([disabled])').first().click();
  await expect.poll(() => submitted).toEqual({ skillId: 'power', expectedRevision: 6 });
  await expect(page.locator('#skillPoints')).toHaveText('0');
  await expect(page.locator('#skillTree')).toContainText('1/5');
});
