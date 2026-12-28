const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const html = fs.readFileSync(path.join(__dirname, '../../site/index.html'), 'utf8');
const onlineClient = fs.readFileSync(path.join(__dirname, '../../site/online-client.js'), 'utf8');

test('expedition reward cards show rarity badges for guaranteed, bonus and equipment drops', () => {
  assert.match(html, /function missionItemRarityTag\(itemId\)/);
  assert.match(html, /function missionRewardItemMarkup\(itemId,quantity=1\)/);
  assert.match(html, /missionItemRarityTag\(itemId\)/);
  assert.match(html, /missionRewardItemMarkup\(o\.guaranteedItem,o\.guaranteedQty\)/);
  assert.match(html, /missionRewardItemMarkup\(o\.drop,1\)/);
  assert.match(html, /missionRewardItemMarkup\(o\.gearDrop,1\)/);
  assert.match(html, /missionRewardItemMarkup\(guaranteedItem,guaranteedQty\)/);
  assert.match(html, /loot-item/);
  assert.match(html, /loot-rarity/);
});

test('developer copy uses the dedicated no-Telegram session endpoint only on its own hostname', () => {
  assert.match(onlineClient, /location\.hostname === 'vek-games-dev\.kasstra666\.workers\.dev'/);
  assert.match(onlineClient, /request\('\/api\/auth\/dev'/);
});

test('free expedition defense is not energy-gated in either the combat handler or HUD', () => {
  assert.ok(html.includes('const costs={attack:1,heavy:3,power:3,quickstep:3,surge:2,defend:0,heal:2,artifact:3}'));
  assert.ok(html.includes("(f.serverBusy?'disabled':'')+' onclick=\"combatAction(\\'defend\\')\">🛡️ Защищаться · 0 ⚡"));
  assert.ok(html.includes("['defend','ЗАЩИТА · 0']"));
  assert.ok(html.includes("quickstep:3,surge:2,defend:0,heal:2,artifact:3"));
});
