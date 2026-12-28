const { chromium } = require('@playwright/test');

// Derive a disposable account from this commit so repeated smoke runs do not drain one test character.
const commitSeed = String(process.env.GITHUB_SHA || '000000000000').replace(/[^a-f0-9]/gi, '').toLowerCase().padEnd(12, '0').slice(0, 12);
const DEV_TEST_ID = '00000000-0000-4000-8000-' + commitSeed;

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await context.addInitScript(id => {
      localStorage.setItem('vek-dev-identity-v1', id);
    }, DEV_TEST_ID);
    const page = await context.newPage();
    const pageErrors = [];
    let eventConflictResponse = null;
    page.on('response', response => {
      if (response.url().includes('/api/expeditions/event/resolve') && response.status() === 409) {
        eventConflictResponse = response;
      }
    });
    page.on('pageerror', error => pageErrors.push(error.message));

    await page.goto('https://vek-games-dev.kasstra666.workers.dev/', {
      waitUntil: 'domcontentloaded',
      timeout: 60000
    });
    await page.waitForFunction(() => window.VEK_ONLINE?.ready === true, null, { timeout: 60000 });

    const state = await page.evaluate(() => ({
      connected: window.VEK_ONLINE?.connected === true,
      playerId: String(window.VEK_ONLINE?.player?.id || ''),
      status: document.getElementById('onlineStatus')?.textContent || '',
      gateDisplay: document.getElementById('onlineGate')
        ? getComputedStyle(document.getElementById('onlineGate')).display
        : 'missing',
      revision: Number(window.VEK_ONLINE?.cloudSave?.revision) || 0
    }));
    if (!state.connected) throw new Error('Developer browser session did not connect to the server.');
    if (!state.playerId.startsWith('dev-')) throw new Error('Developer copy did not receive an isolated dev character.');
    if (state.gateDisplay !== 'none') throw new Error('Telegram login gate is still visible in the developer copy.');

    // Wait for the authoritative cloud snapshot before checking first-run onboarding.
    await page.waitForFunction(() => {
      const online = window.VEK_ONLINE;
      return !!online?.cloudSave && !!online?.snapshot;
    }, null, { timeout: 20000 });

    // Follow the real first-run onboarding instead of bypassing its modal overlay.
    const tutorialCompleted = await page.evaluate(() => window.VEK_ONLINE?.snapshot?.tutorialCompleted === true);
    if (!tutorialCompleted) {
      await page.waitForSelector('#tutorialOverlay .tutorial-controls button', { timeout: 15000 });
      const skipTutorial = page.getByRole('button', { name: 'Пропустить' });
      if (!(await skipTutorial.count())) throw new Error('First-run tutorial is open but its skip control is missing.');
      await skipTutorial.click();
      await page.waitForFunction(() =>
        window.VEK_ONLINE?.snapshot?.tutorialCompleted === true &&
        !document.getElementById('tutorialOverlay'),
        null,
        { timeout: 20000 }
      );
    }

    // Reconcile and release only this dedicated smoke-test account's previous run.
    await page.evaluate(async () => {
      const online = window.VEK_ONLINE;
      try {
        const active = await online.getActiveExpedition();
        if (active?.runId) await online.abandonExpedition(active.runId);
      } catch {}
    });

    await page.evaluate(() => window.openRegionFromMap('station'));
    await page.waitForSelector('.mission-option', { timeout: 15000 });
    await page.locator('.mission-option').first().click();
    await page.waitForFunction(() =>
      !!document.querySelector('#missionDetail .combat-box') ||
      !!document.querySelector('#missionDetail .event-box .event-choice'),
      null,
      { timeout: 30000 }
    );

    let gameplay;
    const engage = page.getByRole('button', { name: /Вступить в бой/ });
    if (await engage.count()) {
      await engage.click();
      await page.waitForSelector('#missionDetail .combat-actions button[onclick*="defend"]', { timeout: 15000 });
      const defend = page.locator('#missionDetail .combat-actions button[onclick*="defend"]');
      if (await defend.isDisabled()) {
        throw new Error('Free defense is disabled in a real server-authoritative expedition.');
      }
      await defend.click();
      await page.waitForFunction(() => window.VEK_ONLINE?.activeExpedition?.actionSeq === 1, null, { timeout: 20000 });
      const combat = await page.evaluate(() => ({
        energy: window.VEK_ONLINE?.activeExpedition?.combat?.energy,
        armorTurns: window.VEK_ONLINE?.activeExpedition?.combat?.playerArmor?.turns,
        actionSeq: window.VEK_ONLINE?.activeExpedition?.actionSeq
      }));
      if (combat.energy !== 4) throw new Error('Free defense did not preserve energy before end-of-turn regeneration: ' + JSON.stringify(combat));
      if (combat.actionSeq !== 1) throw new Error('Server did not persist the first combat action.');
      gameplay = { type: 'server-combat', ...combat };
    } else {
      const choice = page.locator('#missionDetail .event-box .event-choice').first();
      if (!(await choice.count())) throw new Error('Expedition started without a combat encounter or event choice.');
      await choice.click();
      try {
        await page.waitForFunction(revisionBefore => {
          const online = window.VEK_ONLINE;
          return Number(online?.cloudSave?.revision) > revisionBefore &&
            online?.activeExpedition == null;
        }, state.revision, { timeout: 20000 });
      } catch (error) {
        const diagnostics = await page.evaluate(() => ({
          revision: Number(window.VEK_ONLINE?.cloudSave?.revision) || 0,
          activeExpedition: window.VEK_ONLINE?.activeExpedition || null,
          detailText: document.getElementById('missionDetail')?.innerText || '',
          missionText: document.getElementById('missionArea')?.innerText || ''
        }));
        let eventConflict = null;
        if (eventConflictResponse) {
          try { eventConflict = await eventConflictResponse.json(); } catch {}
        }
        throw new Error('Server event did not finalize: ' + JSON.stringify({ ...diagnostics, eventConflict }) + '; pageErrors=' + pageErrors.join(' | ') + '; ' + error.message);
      }
      const result = await page.evaluate(() => ({
        revision: Number(window.VEK_ONLINE?.cloudSave?.revision) || 0,
        resultText: document.querySelector('#missionDetail .result-card')?.innerText ||
          document.getElementById('missionDetail')?.innerText ||
          document.getElementById('missionArea')?.innerText || ''
      }));
      if (result.revision <= state.revision) throw new Error('Event outcome did not update the authoritative cloud save.');
      gameplay = { type: 'server-event', revisionBefore: state.revision, ...result };
    }

    // Leave the shared DEV database without an active lock after the smoke test.
    await page.evaluate(async () => {
      const online = window.VEK_ONLINE;
      try {
        const active = await online.getActiveExpedition();
        if (active?.runId) await online.abandonExpedition(active.runId);
      } catch {}
    });

    if (pageErrors.length) throw new Error('Browser page errors: ' + pageErrors.join(' | '));
    process.stdout.write(JSON.stringify({ ok: true, ...state, gameplay }) + '\n');
  } finally {
    await browser.close();
  }
})().catch(error => {
  process.stderr.write((error.stack || error.message || String(error)) + '\n');
  process.exitCode = 1;
});
