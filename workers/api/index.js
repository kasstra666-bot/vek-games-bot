const JSON_HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
const MAX_SAVE_BYTES = 512 * 1024;
const SESSION_TTL = 60 * 60 * 24 * 30;
const TELEGRAM_MAX_AGE = 60 * 60 * 24;
function response(data, status = 200, headers = {}) { return new Response(JSON.stringify(data), { status, headers: { ...JSON_HEADERS, ...headers } }); }
function corsHeaders(request, env) {
  const origin = request.headers.get("Origin") || "";
  const allowed = (env.ALLOWED_ORIGINS || "").split(",").map(x => x.trim()).filter(Boolean);
  const headers = { "access-control-allow-methods": "GET,POST,OPTIONS", "access-control-allow-headers": "content-type,authorization", "vary": "Origin" };
  if (allowed.includes(origin)) headers["access-control-allow-origin"] = origin;
  return headers;
}
function bytesToHex(bytes) { return [...new Uint8Array(bytes)].map(x => x.toString(16).padStart(2, "0")).join(""); }
async function hmac(keyBytes, message) {
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message)));
}
async function sha256(value) { return bytesToHex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))); }
function safeEqual(a, b) { if (a.length !== b.length) return false; let diff = 0; for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i); return diff === 0; }
async function verifyTelegramInitData(initData, botToken) {
  if (!initData || !botToken || initData.length > 8192) throw new Error("telegram_auth_missing");
  const params = new URLSearchParams(initData), suppliedHash = params.get("hash") || "";
  if (!/^[a-f0-9]{64}$/i.test(suppliedHash)) throw new Error("telegram_hash_invalid");
  params.delete("hash");
  const checkString = [...params.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => k + "=" + v).join("\n");
  const secret = await hmac(new TextEncoder().encode("WebAppData"), botToken);
  const calculated = bytesToHex(await hmac(secret, checkString));
  if (!safeEqual(calculated.toLowerCase(), suppliedHash.toLowerCase())) throw new Error("telegram_signature_invalid");
  const authDate = Number(params.get("auth_date")), now = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(authDate) || authDate > now + 60 || now - authDate > TELEGRAM_MAX_AGE) throw new Error("telegram_auth_expired");
  let user;
  try { user = JSON.parse(params.get("user") || "null"); } catch { throw new Error("telegram_user_invalid"); }
  if (!user || !Number.isSafeInteger(Number(user.id)) || Number(user.id) <= 0) throw new Error("telegram_user_invalid");
  return { id: String(user.id), username: typeof user.username === "string" ? user.username.slice(0, 64) : null, firstName: typeof user.first_name === "string" ? user.first_name.slice(0, 64) : "Выживший" };
}
function bearer(request) { const value = request.headers.get("Authorization") || ""; return value.startsWith("Bearer ") ? value.slice(7).trim() : ""; }
async function requirePlayer(request, env) {
  const token = bearer(request); if (!token || token.length > 256) return null;
  const tokenHash = await sha256(token);
  const row = await env.DB.prepare("SELECT player_id FROM sessions WHERE token_hash = ? AND expires_at > ?").bind(tokenHash, Math.floor(Date.now() / 1000)).first();
  return row ? String(row.player_id) : null;
}
const REGION_ENCOUNTERS = {
  station: { difficulty: 1, enemies: [["Туннельный мародёр",38,7,8,"ambush"],["Бродячий дрон",32,8,10,"drone_burst"],["Сборщик металлолома",44,9,6,"scavenge"]], rarity:["common","uncommon","uncommon"], danger:.30 },
  market: { difficulty: 2, enemies: [["Неоновый рейдер",48,10,8,"frenzy"],["Охотник за головами",55,11,9,"precision"],["Боевой дрон",42,12,11,"drone_burst"]], rarity:["uncommon","rare","rare"], danger:.38 },
  park: { difficulty: 3, enemies: [["Одичавший мутант",62,12,7,"mutant_slam"],["Заражённый охотник",58,13,10,"toxic"],["Панцирный зверь",72,14,5,"armored_rush"]], rarity:["rare","rare","epic"], danger:.46 },
  factory: { difficulty: 4, enemies: [["Заводской ликвидатор",75,15,9,"overload"],["Тяжёлый охранный робот",90,17,5,"fortify"],["Экспериментальный мутант",82,16,11,"unstable"]], rarity:["rare","epic","epic"], danger:.52 }
};
function randomInt(max) { const bytes = new Uint32Array(1); crypto.getRandomValues(bytes); return bytes[0] % max; }
function enemyScale(level) { return Math.min(2, 1 + Math.min(30, level - 1) * .02 + Math.max(0, level - 31) * .005); }
async function handle(request, env) {
  const url = new URL(request.url);
  if (request.method === "OPTIONS") return new Response(null, { status: 204 });
  if (url.pathname === "/api/health" && request.method === "GET") return response({ ok: true, service: "vek-games-online", apiVersion: 1 });
  if (url.pathname === "/api/auth/telegram" && request.method === "POST") {
    if (!env.DB || !env.BOT_TOKEN) return response({ error: "server_not_configured" }, 503);
    let body; try { body = await request.json(); } catch { return response({ error: "invalid_json" }, 400); }
    let user; try { user = await verifyTelegramInitData(body.initData, env.BOT_TOKEN); } catch (error) { return response({ error: error.message || "telegram_auth_failed" }, 401); }
    const now = Math.floor(Date.now() / 1000);
    await env.DB.prepare("INSERT INTO players (telegram_id, username, first_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(telegram_id) DO UPDATE SET username=excluded.username, first_name=excluded.first_name, updated_at=excluded.updated_at").bind(user.id, user.username, user.firstName, now, now).run();
    const token = crypto.randomUUID() + "." + crypto.randomUUID(), tokenHash = await sha256(token);
    await env.DB.prepare("INSERT INTO sessions (token_hash, player_id, expires_at, created_at) VALUES (?, ?, ?, ?)").bind(tokenHash, user.id, now + SESSION_TTL, now).run();
    return response({ ok: true, token, expiresAt: now + SESSION_TTL, player: { id: user.id, username: user.username, firstName: user.firstName } });
  }
  if (url.pathname === "/api/expeditions/active" && request.method === "GET") {
    const playerId = await requirePlayer(request, env);
    if (!playerId) return response({ error: "unauthorized" }, 401);
    const run = await env.DB.prepare("SELECT id, region_id, task_index, encounter_json, created_at FROM expedition_runs WHERE player_id = ? AND status = 'active' LIMIT 1").bind(playerId).first();
    return response({ ok: true, expedition: run ? { runId: run.id, regionId: run.region_id, taskIndex: run.task_index, enemy: run.encounter_json ? JSON.parse(run.encounter_json) : null, createdAt: run.created_at } : null });
  }
  if (url.pathname === "/api/expeditions/abandon" && request.method === "POST") {
    const playerId = await requirePlayer(request, env);
    if (!playerId) return response({ error: "unauthorized" }, 401);
    let body; try { body = await request.json(); } catch { return response({ error: "invalid_json" }, 400); }
    if (typeof body.runId !== "string" || body.runId.length > 64) return response({ error: "invalid_run_id" }, 400);
    const now = Math.floor(Date.now() / 1000);
    const result = await env.DB.prepare("UPDATE expedition_runs SET status = 'abandoned', finished_at = ? WHERE id = ? AND player_id = ? AND status = 'active'").bind(now, body.runId, playerId).run();
    if (!Number(result.meta?.changes || 0)) return response({ error: "active_expedition_not_found" }, 404);
    return response({ ok: true, status: "abandoned" });
  }
  if (url.pathname === "/api/expeditions/start" && request.method === "POST") {
    const playerId = await requirePlayer(request, env);
    if (!playerId) return response({ error: "unauthorized" }, 401);
    let body; try { body = await request.json(); } catch { return response({ error: "invalid_json" }, 400); }
    const regionId = String(body.regionId || ""), taskIndex = Number(body.taskIndex), region = REGION_ENCOUNTERS[regionId];
    if (!region || !Number.isInteger(taskIndex) || taskIndex < 0 || taskIndex > 7) return response({ error: "invalid_expedition" }, 400);
    const saved = await env.DB.prepare("SELECT snapshot_json FROM player_saves WHERE player_id = ?").bind(playerId).first();
    if (!saved) return response({ error: "save_not_migrated" }, 409);
    let snapshot; try { snapshot = JSON.parse(saved.snapshot_json); } catch { return response({ error: "save_corrupt" }, 409); }
    const scoutRank = Math.max(0, Math.min(3, Math.floor(Number(snapshot.shelterStaffProgress?.scout?.rank) || 0)));
    if (taskIndex > 4 + scoutRank) return response({ error: "scout_route_locked" }, 403);
    // Server expedition ownership is enforced by expedition_runs; a legacy local activeRun
    // is preserved in the snapshot and must not permanently block future online expeditions.
    const active = await env.DB.prepare("SELECT id FROM expedition_runs WHERE player_id = ? AND status = 'active' LIMIT 1").bind(playerId).first();
    if (active) return response({ error: "expedition_already_active" }, 409);
    const health = Number(snapshot.health), level = Math.max(1, Math.floor(Number(snapshot.level) || 1));
    if (!Number.isFinite(health) || health <= 0) return response({ error: "insufficient_health" }, 409);
    const enemyIndex = randomInt(region.enemies.length), encounter = region.enemies[enemyIndex];
    const willFight = randomInt(10000) < Math.floor(region.danger * 10000);
    const scale = enemyScale(level), now = Math.floor(Date.now() / 1000), runId = crypto.randomUUID();
    const hp = Math.round((encounter[1] + region.difficulty * 3) * scale);
    const enemy = willFight ? { name: encounter[0], maxHp: hp, hp, attack: Math.round((encounter[2] + region.difficulty) * scale), agility: encounter[3], skill: encounter[4], rarity: region.rarity[enemyIndex] } : null;
    try {
      await env.DB.prepare("INSERT INTO expedition_runs (id, player_id, region_id, task_index, encounter_json, status, created_at) VALUES (?, ?, ?, ?, ?, 'active', ?)").bind(runId, playerId, regionId, taskIndex, JSON.stringify(enemy), now).run();
    } catch { return response({ error: "expedition_already_active" }, 409); }
    return response({ ok: true, runId, regionId, taskIndex, enemy, status: "active", serverAuthoritative: true }, 201);
  }
  if (url.pathname === "/api/player/me" && request.method === "GET") {
    const playerId = await requirePlayer(request, env); if (!playerId) return response({ error: "unauthorized" }, 401);
    const row = await env.DB.prepare("SELECT schema_version, revision, updated_at FROM player_saves WHERE player_id = ?").bind(playerId).first();
    return response({ ok: true, playerId, cloudSave: row ? { schemaVersion: row.schema_version, revision: row.revision, updatedAt: row.updated_at } : null });
  }
  if (url.pathname === "/api/player/migrate" && request.method === "POST") {
    const playerId = await requirePlayer(request, env); if (!playerId) return response({ error: "unauthorized" }, 401);
    const raw = await request.text(); if (new TextEncoder().encode(raw).byteLength > MAX_SAVE_BYTES) return response({ error: "save_too_large" }, 413);
    let body; try { body = JSON.parse(raw); } catch { return response({ error: "invalid_json" }, 400); }
    if (!body || body.schemaVersion !== 1 || !body.snapshot || typeof body.snapshot !== "object" || Array.isArray(body.snapshot)) return response({ error: "invalid_save_payload" }, 400);
    const now = Math.floor(Date.now() / 1000), snapshot = JSON.stringify(body.snapshot);
    const result = await env.DB.prepare("INSERT OR IGNORE INTO player_saves (player_id, schema_version, revision, snapshot_json, updated_at) VALUES (?, 1, 1, ?, ?)").bind(playerId, snapshot, now).run();
    const inserted = Number(result.meta?.changes || 0) > 0;
    const row = await env.DB.prepare("SELECT schema_version, revision, updated_at FROM player_saves WHERE player_id = ?").bind(playerId).first();
    return response({ ok: true, migrated: inserted, existingCloudSave: !inserted, cloudSave: row ? { schemaVersion: row.schema_version, revision: row.revision, updatedAt: row.updated_at } : null });
  }
  return response({ error: "not_found" }, 404);
}
export default {
  async fetch(request, env) {
    const cors = corsHeaders(request, env);
    try { const result = await handle(request, env); const headers = new Headers(result.headers); for (const [key, value] of Object.entries(cors)) headers.set(key, value); return new Response(result.body, { status: result.status, headers }); }
    catch { return response({ error: "internal_error" }, 500, cors); }
  }
};
