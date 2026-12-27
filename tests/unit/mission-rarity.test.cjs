const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const html = fs.readFileSync(path.join(__dirname, '../../site/index.html'), 'utf8');
const onlineClient = fs.readFileSync(path.join(__dirname, '../../site/online-client.js'), 'utf8');

test('expedition reward cards show rarity badges for guaranteed, bonus and equipment drops', () => {
  assert.match(html, /function missionItemRarityTag\(itemId\)/);
  assert.match(html, /missionItemRarityTag\(o\.guaranteedItem\)/);
  assert.match(html, /missionItemRarityTag\(o\.drop\)/);
  assert.match(html, /missionItemRarityTag\(o\.gearDrop\)/);
  assert.match(html, /missionItemRarityTag\(guaranteedItem\)/);
  assert.match(html, /missionItemRarityTag\(drop\)/);
  assert.match(html, /missionItemRarityTag\(gearDrop\)/);
  assert.match(html, /loot-rarity/);
});

test('developer copy uses the dedicated no-Telegram session endpoint only on its own hostname', () => {
  assert.match(onlineClient, /location\.hostname === 'vek-games-dev\.kasstra666\.workers\.dev'/);
  assert.match(onlineClient, /request\('\/api\/auth\/dev'/);
});
