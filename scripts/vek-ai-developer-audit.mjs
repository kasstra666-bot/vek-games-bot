import { spawnSync } from "node:child_process";
import { appendFileSync, writeFileSync } from "node:fs";

const checks = [
  ["Worker API syntax", ["--check", "workers/api/index.js"]],
  ["Online client syntax", ["--check", "site/online-client.js"]],
  ["Site Worker syntax", ["--check", "site/worker.mjs"]],
  ["Online API unit tests", ["--test", "tests/unit/online-api.test.cjs"]],
  ["Authoritative combat tests", ["--test", "tests/unit/server-combat.test.cjs"]],
  ["PvP duel tests", ["--test", "tests/unit/pvp-duel.test.cjs"]],
  ["VEK AI zero-budget guardrails", ["--test", "tests/unit/vek-ai-developer.test.cjs"]],
];

const startedAt = new Date();
const results = [];

for (const [name, args] of checks) {
  const result = spawnSync(process.execPath, args, {
    cwd: process.cwd(),
    encoding: "utf8",
    timeout: 5 * 60 * 1000,
    maxBuffer: 8 * 1024 * 1024,
    env: { ...process.env, CI: "1" },
  });

  const output = [result.stdout, result.stderr].filter(Boolean).join("\n").trim();
  const ok = result.status === 0 && !result.error;
  results.push({
    name,
    ok,
    exitCode: result.status,
    output: output || (result.error ? result.error.message : "(no output)"),
  });
}

const failed = results.filter((item) => !item.ok);
const sha = process.env.GITHUB_SHA || "local";
const runId = process.env.GITHUB_RUN_ID || "local";
const lines = [
  "# VEK AI Developer — audit report",
  "",
  "- Result: **" + (failed.length ? "FAILED" : "PASSED") + "**",
  "- Started: " + startedAt.toISOString(),
  "- Commit: " + sha,
  "- Run: " + runId,
  "- Mode: economy / $0 model budget / read-only",
  "",
];

for (const item of results) {
  lines.push("## " + (item.ok ? "PASS" : "FAIL") + " — " + item.name, "");
  lines.push(item.output.slice(-12000), "");
}

if (failed.length) {
  lines.push("**Failed checks:** " + failed.map((item) => item.name).join(", "), "");
} else {
  lines.push("All configured checks passed.", "");
}

const report = lines.join("\n");
writeFileSync("vek-ai-developer-audit.md", report, "utf8");
if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, report + "\n", "utf8");
}

console.log(report);
if (failed.length) process.exitCode = 1;
