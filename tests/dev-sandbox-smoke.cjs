const { chromium } = require('@playwright/test');

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    const pageErrors = [];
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
        : 'missing'
    }));
    if (!state.connected) throw new Error('Developer browser session did not connect to the server.');
    if (!state.playerId.startsWith('dev-')) throw new Error('Developer copy did not receive an isolated dev character.');
    if (state.gateDisplay !== 'none') throw new Error('Telegram login gate is still visible in the developer copy.');
    if (pageErrors.length) throw new Error('Browser page errors: ' + pageErrors.join(' | '));
    process.stdout.write(JSON.stringify({ ok: true, ...state }) + '\n');
  } finally {
    await browser.close();
  }
})().catch(error => {
  process.stderr.write((error.stack || error.message || String(error)) + '\n');
  process.exitCode = 1;
});
