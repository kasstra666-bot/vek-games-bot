const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");

const workflow = readFileSync(".github/workflows/vek-ai-developer.yml", "utf8");
const runner = readFileSync("scripts/vek-ai-developer-audit.mjs", "utf8");
const docs = readFileSync("docs/VEK-AI-DEVELOPER.md", "utf8");

test("scheduled audit remains six cycles per day", () => {
  assert.match(workflow, /cron:\s*["']0 \*\/4 \* \* \*["']/);
  assert.match(docs, /6 per day/);
});

test("workflow permissions remain read-only", () => {
  assert.match(workflow, /permissions:\s*\n\s+contents:\s*read/);
  assert.doesNotMatch(workflow, /contents:\s*write|pull-requests:\s*write|actions:\s*write/);
});

test("workflow never injects the OpenAI key or a model budget", () => {
  assert.doesNotMatch(workflow, /secrets\.[A-Z0-9_]*OPENAI|OPENAI_API_KEY|OPENAI_BASE_URL/);
  assert.match(docs, /Monthly model\/API budget: \*\*\$0\*\*/);
  assert.match(docs, /Model calls: \*\*disabled\*\*/);
});

test("audit runner is local and does not perform network or production operations", () => {
  assert.doesNotMatch(runner, /\bfetch\s*\(|https?:\/\//i);
  assert.doesNotMatch(runner, /wrangler\s+deploy|wrangler\s+d1|migrations?/i);
  assert.doesNotMatch(runner, /OPENAI_API_KEY|OPENAI_BASE_URL/);
  assert.match(runner, /spawnSync\(process\.execPath/);
});

test("audit keeps core online, combat and PvP checks enabled", () => {
  for (const path of [
    "tests/unit/online-api.test.cjs",
    "tests/unit/server-combat.test.cjs",
    "tests/unit/pvp-duel.test.cjs",
  ]) {
    assert.ok(runner.includes(path), `Missing audit suite: ${path}`);
  }
});

const gameHtml = readFileSync("site/index.html", "utf8");
const onlineClient = readFileSync("site/online-client.js", "utf8");

test("local demo saves stay isolated from real online player progress", () => {
  assert.match(gameHtml, /const VEK_TEST_MODE=window\.__VEK_TEST_MODE__===true&&\(location\.hostname==='127\.0\.0\.1'\|\|location\.hostname==='localhost'\)/);
  assert.match(gameHtml, /function save\(\)\{if\(!VEK_TEST_MODE\)return;/);
  assert.match(gameHtml, /localStorage\.setItem\('vek-demo-save'/);
  assert.match(onlineClient, /const testMode = window\.__VEK_TEST_MODE__ === true && \(location\.hostname === '127\.0\.0\.1' \|\| location\.hostname === 'localhost'\)/);
  assert.match(onlineClient, /showOnlineGate\(/);
  assert.match(onlineClient, /if \(!testMode\) document\.body\.append\(gate\)/);
});
