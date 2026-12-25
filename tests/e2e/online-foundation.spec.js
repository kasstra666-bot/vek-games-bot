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

test('Telegram migration exposes guarded server expedition methods', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('vek-demo-save', JSON.stringify({ tutorialCompleted: true, tutorialStep: 0 }));
    window.VEK_API_BASE = 'https://api.vek.test';
    window.Telegram = { WebApp: { initData: 'signed-init-data' } };
  });
  await page.route('https://telegram.org/**', route => route.fulfill({ status: 200, contentType: 'application/javascript', body: '' }));
  await page.route('https://api.vek.test/api/auth/telegram', route => route.fulfill({ json: { ok: true, token: 'test-session-token', expiresAt: Math.floor(Date.now()/1000)+3600, player: { id: '42' } } }));
  await page.route('https://api.vek.test/api/player/me', route => route.fulfill({ json: { ok: true, cloudSave: null } }));
  await page.route('https://api.vek.test/api/player/migrate', route => route.fulfill({ json: { ok: true, migrated: true, cloudSave: { revision: 1 } } }));
  await page.route('https://api.vek.test/api/expeditions/active', route => route.fulfill({ json: { ok: true, expedition: null } }));
  await page.route('https://api.vek.test/api/expeditions/start', route => route.fulfill({ json: { ok: true, runId: 'run-test-0001', regionId: 'station', taskIndex: 0, enemy: { name: 'Туннельный мародёр' } } }));
  await page.route('https://api.vek.test/api/expeditions/action', route => route.fulfill({ json: { ok: true, actionSeq: 1, status: 'active', combat: { hp: 30 }, player: { health: 90 } } }));
  await page.route('https://api.vek.test/api/expeditions/abandon', route => route.fulfill({ json: { ok: true, status: 'abandoned' } }));
  await page.goto('/');
  await expect.poll(() => page.evaluate(() => window.VEK_ONLINE?.combatReady)).toBeTruthy();
  const result = await page.evaluate(async () => {
    const run = await window.VEK_ONLINE.startExpedition('station', 0);
    const action = await window.VEK_ONLINE.submitCombatAction(run.runId, 'action-test-01', 0, 'attack');
    return { runId: run.runId, actionSeq: action.actionSeq, combatReady: window.VEK_ONLINE.combatReady };
  });
  expect(result).toEqual({ runId: 'run-test-0001', actionSeq: 1, combatReady: true });
});

test('migrated Telegram player uses server-authoritative expedition combat in the existing HUD', async ({ page }) => {
  await page.addInitScript(() => {
    window.VEK_API_BASE = 'https://api.vek.test';
    window.Telegram = { WebApp: { initData: 'signed-init-data' } };
  });
  await page.route('https://telegram.org/**', route => route.fulfill({ status: 200, contentType: 'application/javascript', body: '' }));
  await page.route('https://api.vek.test/api/auth/telegram', route => route.fulfill({ json: { ok: true, token: 'test-session-token', expiresAt: Math.floor(Date.now()/1000)+3600, player: { id: '42' } } }));
  await page.route('https://api.vek.test/api/player/me', route => route.fulfill({ json: { ok: true, cloudSave: null } }));
  await page.route('https://api.vek.test/api/player/migrate', route => route.fulfill({ json: { ok: true, migrated: true, cloudSave: { revision: 1 } } }));
  await page.route('https://api.vek.test/api/expeditions/active', route => route.fulfill({ json: { ok: true, expedition: null } }));
  await page.route('https://api.vek.test/api/expeditions/start', route => route.fulfill({ json: {
    ok: true, runId: 'run-test-0002', regionId: 'station', taskIndex: 0,
    enemy: { name: 'Туннельный мародёр', hp: 40, maxHp: 40, attack: 7, agility: 8, skill: 'ambush', rarity: 'common' }
  } }));
  let actionCalls = 0;
  await page.route('https://api.vek.test/api/expeditions/action', route => {
    actionCalls++;
    return route.fulfill({ json: {
      ok: true, action: 'attack', actionSeq: 1, status: 'active', notice: 'Ход принят сервером.',
      combat: { name: 'Туннельный мародёр', hp: 30, maxHp: 40, attack: 7, agility: 8, skill: 'ambush', rarity: 'common', energy: 3, maxEnergy: 6, turns: 1, enemyStatuses: {}, playerStatuses: {}, defeated: false, lost: false },
      player: { health: 93, maxHealth: 100, stats: { strength: 4, defense: 3, agility: 8, health: 100 }, xp: 0, level: 1, skillPoints: 0, credits: 20, inventory: {} }
    } });
  });
  await page.goto('/');
  await expect.poll(() => page.evaluate(() => window.VEK_ONLINE?.combatReady)).toBeTruthy();
  await page.locator('.nav button[data-page="worldmap"]').click();
  await page.getByRole('button', { name: /Открыть экспедиции: Станция/ }).click();
  await page.locator('#missionArea .mission-option').first().click();
  await page.getByRole('button', { name: /Вступить в бой/ }).click();
  await page.getByRole('button', { name: /Обычная атака/ }).click();
  await expect(page.locator('#missionArea')).toContainText('Ход принят сервером.');
  expect(actionCalls).toBe(1);
  await expect(page.locator('#missionArea .combat-player-panel')).toContainText('93 / 100 HP');
});
