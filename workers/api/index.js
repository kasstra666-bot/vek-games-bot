const JSON_HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
const MAX_SAVE_BYTES = 512 * 1024;
const STARTER_SNAPSHOT = Object.freeze({
  shelter: { medbay: 0, generator: 0, radio: 0, workshop: 0 },
  shelterStaff: { engineer: false, medic: false, quartermaster: false, scout: false },
  shelterStaffProgress: { engineer: { progress: 0, rank: 0 }, medic: { progress: 0, rank: 0 }, quartermaster: { progress: 0, rank: 0 }, scout: { progress: 0, rank: 0 } },
  shelterStaffStories: { engineer: { stage: 0, completed: false, choice: null }, medic: { stage: 0, completed: false, choice: null }, quartermaster: { stage: 0, completed: false, choice: null }, scout: { stage: 0, completed: false, choice: null } },
  shelterStaffBonds: {},
  credits: 100, xp: 0, level: 1, health: 100, bossesDefeated: 0,
  playerClass: "scout", classChangedAt: null, classSelectionConfirmed: false,
  skillPoints: 0, skills: {}, inventory: { jacket: 1, medkit: 1, cell: 2, scrap: 4, fabric: 3 },
  equipment: { head: null, body: null, legs: null, feet: null, hands: null, back: null },
  runs: 0, log: [], artifacts: [], equippedArtifact: null,
  worldOps: { contracts: { station: { runs: 0, bossDone: false, cycle: 0 }, market: { runs: 0, bossDone: false, cycle: 0 }, park: { runs: 0, bossDone: false, cycle: 0 }, factory: { runs: 0, bossDone: false, cycle: 0 } } },
  claimedHomeObjectives: [], claimedMiniTasks: [], miniTaskBaselines: { runs_1: 0 }, tutorialCompleted: false, tutorialStep: 0
});
const SERVER_SKILLS = {
  power:{cost:1,requires:[]},combat:{cost:2,requires:["power"]},mastery:{cost:3,requires:["combat"]},precision:{cost:3,requires:["combat"]},
  legend:{cost:8,requires:["mastery","precision"]},doubleHit:{cost:5,requires:["legend"]},executioner:{cost:5,requires:["legend"]},
  rage:{cost:3,requires:["doubleHit"]},penetration:{cost:5,requires:["executioner"]},warborn:{cost:8,requires:["rage","penetration"]},
  guard:{cost:1,requires:[]},fortress:{cost:2,requires:["guard"]},ironBlood:{cost:3,requires:["fortress"]},survivor:{cost:5,requires:["ironBlood"]},
  bulwark:{cost:3,requires:["fortress"]},secondWind:{cost:5,requires:["survivor"]},thorns:{cost:3,requires:["bulwark"]},
  stability:{cost:5,requires:["secondWind"]},regeneration:{cost:8,requires:["stability"]},lastStand:{cost:8,requires:["thorns","regeneration"]},
  agile:{cost:1,requires:[]},reflex:{cost:2,requires:["agile"]},vitality:{cost:2,requires:["reflex"]},tracker:{cost:3,requires:["reflex"]},
  scavenger:{cost:3,requires:["tracker"]},fortune:{cost:5,requires:["scavenger"]},quickHands:{cost:3,requires:["vitality"]},
  evasion:{cost:5,requires:["quickHands"]},explorer:{cost:5,requires:["fortune"]},ghost:{cost:8,requires:["evasion","explorer"]}
};
const SESSION_TTL = 60 * 60 * 24 * 30;
const TELEGRAM_MAX_AGE = 60 * 60 * 24;
function response(data, status = 200, headers = {}) { return new Response(JSON.stringify(data), { status, headers: { ...JSON_HEADERS, ...headers } }); }

const POSTHOG_ACTION_EVENTS = Object.freeze({
  "/api/expeditions/start": "vek_expedition_started",
  "/api/expeditions/event/resolve": "vek_expedition_event_resolved",
  "/api/expeditions/action": "vek_combat_action_submitted",
  "/api/expeditions/abandon": "vek_expedition_abandoned",
  "/api/pvp/queue/join": "vek_pvp_queue_joined",
  "/api/pvp/action": "vek_pvp_action_submitted",
  "/api/pvp/challenge": "vek_pvp_challenge_sent",
  "/api/pvp/respond": "vek_pvp_challenge_responded",
  "/api/player/gear": "vek_equipment_changed",
  "/api/player/craft": "vek_item_crafted",
  "/api/player/shop/buy": "vek_shop_purchase_completed",
  "/api/player/shop/sell": "vek_shop_sale_completed",
  "/api/player/skills/upgrade": "vek_skill_upgraded",
  "/api/story/action": "vek_story_choice_submitted",
  "/api/player/class/select": "vek_class_selected",
  "/api/player/heal": "vek_character_healed",
  "/api/player/artifact/equip": "vek_artifact_equipped",
  "/api/market/listings/buy": "vek_market_listing_purchased",
  "/api/social/squad/assault/start": "vek_squad_assault_started",
  "/api/social/squad/assault/action": "vek_squad_assault_action_submitted",
  "/api/social/squad/assault/event/resolve": "vek_squad_assault_event_resolved",
  "/api/world/contracts/claim": "vek_world_contract_claimed",
  "/api/player/objectives/claim": "vek_objective_claimed",
  "/api/player/shelter/upgrade": "vek_shelter_upgraded",
  "/api/player/staff/hire": "vek_shelter_staff_hired",
  "/api/player/tutorial/complete": "vek_tutorial_completed"
});
export function posthogEventName(request, status) {
  if (status === 409) return "vek_api_conflict";
  if (status >= 500) return "vek_api_error";
  if (status < 200 || status >= 300 || request.method !== "POST") return null;
  return POSTHOG_ACTION_EVENTS[new URL(request.url).pathname] || null;
}
export async function capturePostHogEvent(env, request, eventName, status = null) {
  const token = String(env?.POSTHOG_PROJECT_TOKEN || "").trim();
  const host = String(env?.POSTHOG_API_HOST || "").trim();
  const distinctId = String(request?.headers?.get("x-posthog-distinct-id") || "").trim();
  const sessionId = String(request?.headers?.get("x-posthog-session-id") || "").trim();
  const safeId = value => value.length >= 8 && value.length <= 200 && /^[A-Za-z0-9_.:-]+$/.test(value);
  if (!token || token.length > 256 || !/^vek_[a-z0-9_]+$/.test(String(eventName || "")) || !safeId(distinctId)) return false;
  let apiHost;
  try {
    const parsed = new URL(host);
    if (parsed.protocol !== "https:" || parsed.pathname !== "/" || parsed.search || parsed.hash || parsed.username || parsed.password) return false;
    apiHost = parsed.origin;
  } catch { return false; }
  const properties = {
    distinct_id: distinctId,
    $process_person_profile: false,
    environment: env.DEV_MODE === "true" ? "development" : "production",
    route: new URL(request.url).pathname
  };
  if (Number.isSafeInteger(status)) properties.http_status = status;
  if (safeId(sessionId)) properties.$session_id = sessionId;
  try {
    const result = await fetch(apiHost + "/capture/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ api_key: token, event: eventName, properties })
    });
    return result.ok;
  } catch { return false; }
}
async function playerMutationLock(env,playerId){
  const activity=await env.DB.prepare("SELECT activity_type FROM player_activity_locks WHERE player_id=? LIMIT 1").bind(playerId).first();
  if(activity)return "player_in_expedition";
  const duel=await env.DB.prepare("SELECT duel_id FROM pvp_duel_player_locks WHERE player_id=? LIMIT 1").bind(playerId).first();
  if(duel)return "player_in_pvp_duel";
  return null;
}
async function updatePlayerSnapshotUnlocked(env,playerId,expectedRevision,snapshot,now){
  const lock=await playerMutationLock(env,playerId);
  if(lock)return {meta:{changes:0},lock};
  const update=await env.DB.prepare("UPDATE player_saves SET snapshot_json=?,revision=revision+1,updated_at=? WHERE player_id=? AND revision=? AND NOT EXISTS (SELECT 1 FROM player_activity_locks WHERE player_id=?) AND NOT EXISTS (SELECT 1 FROM pvp_duel_player_locks WHERE player_id=?)").bind(JSON.stringify(snapshot),now,playerId,expectedRevision,playerId,playerId).run();
  if(Number(update.meta?.changes||0)!==1)return {meta:{changes:0},lock:await playerMutationLock(env,playerId)};
  return update;
}

async function expirePlayerPvpDuels(env,playerIds,now=Math.floor(Date.now()/1000)){
  const ids=[...new Set((playerIds||[]).map(value=>String(value||"")).filter(Boolean))];if(!ids.length)return;
  const placeholders=ids.map(()=>"?").join(","),participants=`(challenger_id IN (${placeholders}) OR challenged_id IN (${placeholders}))`;
  await env.DB.prepare(`UPDATE pvp_duels SET status='expired',updated_at=?,finished_at=? WHERE status='pending' AND created_at<=? AND ${participants}`).bind(now,now,now-600,...ids,...ids).run();
  await env.DB.prepare(`UPDATE pvp_duels SET status='expired',updated_at=?,finished_at=? WHERE status='active' AND updated_at<=? AND ${participants}`).bind(now,now,now-900,...ids,...ids).run();
}
function isPvpLockConflict(error) { return /pvp_player_engaged|pvp_duel_player_locks/i.test(String(error?.message||error)); }
function corsHeaders(request, env) {
  const origin = request.headers.get("Origin") || "";
  const allowed = (env.ALLOWED_ORIGINS || "").split(",").map(x => x.trim()).filter(Boolean);
  const headers = { "access-control-allow-methods": "GET,POST,OPTIONS", "access-control-allow-headers": "content-type,authorization,x-posthog-distinct-id,x-posthog-session-id", "vary": "Origin" };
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
async function verifyTelegramLoginWidget(payload, botToken) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload) || !botToken) throw new Error("telegram_auth_missing");
  const suppliedHash = typeof payload.hash === "string" ? payload.hash : "";
  if (!/^[a-f0-9]{64}$/i.test(suppliedHash)) throw new Error("telegram_hash_invalid");
  const entries = Object.entries(payload).filter(([key]) => key !== "hash");
  if (!entries.length || entries.some(([key, value]) => !/^[a-z_]+$/.test(key) || !["string","number"].includes(typeof value) || String(value).length > 2048 || (typeof value === "number" && !Number.isFinite(value)))) throw new Error("telegram_payload_invalid");
  const checkString = entries.sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => key + "=" + String(value)).join("\n");
  const secret = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(botToken)));
  const calculated = bytesToHex(await hmac(secret, checkString));
  if (!safeEqual(calculated.toLowerCase(), suppliedHash.toLowerCase())) throw new Error("telegram_signature_invalid");
  const now = Math.floor(Date.now() / 1000), authDate = Number(payload.auth_date), id = Number(payload.id);
  if (!Number.isSafeInteger(authDate) || authDate > now + 60 || now - authDate > 600) throw new Error("telegram_auth_expired");
  if (!Number.isSafeInteger(id) || id <= 0 || typeof payload.first_name !== "string" || !payload.first_name.trim()) throw new Error("telegram_user_invalid");
  return { id: String(id), username: typeof payload.username === "string" ? payload.username.slice(0, 64) : null, firstName: payload.first_name.slice(0, 64) || "Выживший" };
}
function bearer(request) { const value = request.headers.get("Authorization") || ""; return value.startsWith("Bearer ") ? value.slice(7).trim() : ""; }
async function requirePlayer(request, env) {
  const token = bearer(request); if (!token || token.length > 256) return null;
  const tokenHash = await sha256(token);
  const row = await env.DB.prepare("SELECT player_id FROM sessions WHERE token_hash = ? AND expires_at > ?").bind(tokenHash, Math.floor(Date.now() / 1000)).first();
  return row ? String(row.player_id) : null;
}
async function createTelegramSession(user, env) {
  const now = Math.floor(Date.now() / 1000);
  await env.DB.prepare("DELETE FROM sessions WHERE expires_at<=?").bind(now).run();
  const generatedPublicId = crypto.randomUUID().replaceAll("-", "").slice(0,12);
  await env.DB.prepare("INSERT INTO players (telegram_id, username, first_name, created_at, updated_at, public_id) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(telegram_id) DO UPDATE SET username=excluded.username, first_name=excluded.first_name, updated_at=excluded.updated_at").bind(user.id, user.username, user.firstName, now, now, generatedPublicId).run();
  const publicProfile = await env.DB.prepare("SELECT public_id FROM players WHERE telegram_id = ?").bind(user.id).first();
  const token = crypto.randomUUID() + "." + crypto.randomUUID(), tokenHash = await sha256(token);
  await env.DB.prepare("INSERT INTO sessions (token_hash, player_id, expires_at, created_at) VALUES (?, ?, ?, ?)").bind(tokenHash, user.id, now + SESSION_TTL, now).run();
  return { ok: true, token, expiresAt: now + SESSION_TTL, player: { id: user.id, publicId:publicProfile?.public_id || null, username: user.username, firstName: user.firstName } };
}

const SERVER_REGION_EVENTS={
station:[['common','Брошенный рюкзак','Платформа станции «Эхо»','У колонны забыли потёртый рюкзак. Внутри слышен тихий звон.'],['uncommon','Запертый вагон','Старый поезд в тоннеле','Двери вагона заклинило, но внутри видны ящики с припасами.'],['rare','Скрытая диспетчерская','Подземный пост управления','За стеновой панелью обнаружен работающий терминал управления путями.'],['epic','Поезд-призрак','Закрытая ветка метро','На пустой ветке сам собой включился состав. Внутри мерцает голубой свет.'],['legendary','Ядро последнего сигнала','Нулевая платформа','Под платформой найден передатчик, который продолжает посылать сигнал сквозь разрушенный город.']],
market:[['common','Опустевший прилавок','Торговый ряд Неон-маркета','Под прилавком осталась герметичная коробка с батареями и деталями.'],['uncommon','Торговец в маске','Переулок за неоновой вывеской','Незнакомец предлагает обменять редкие детали на информацию о безопасных маршрутах.'],['rare','Чёрный терминал','Подпольная лавка','Терминал хранит список тайников и закрытых складов маркета.'],['epic','Аукцион последнего света','Секретный зал под рынком','На закрытом аукционе продают довоенные технологии. Один лот явно выделяется.'],['legendary','Хранилище Неон-маркета','Подземный торговый банк','За бронированной дверью обнаружен сейф с запасом довоенных энергоячеек.']],
park:[['common','Следы у фонтана','Старый фонтан парка','У воды видны следы небольшого животного и несколько упавших контейнеров.'],['uncommon','Заброшенная оранжерея','Стеклянная теплица','Внутри теплицы сохранились семена и рабочая система полива.'],['rare','Олень среди руин','Площадь у колеса обозрения','Дикое животное застряло среди обломков аттракциона. Рядом лежит медицинский набор.'],['epic','Сердце биокупола','Центральная оранжерея парка','Под стеклянным куполом работает система, поддерживающая жизнь редких растений.'],['legendary','Последний живой сад','Скрытая долина за парком','В глубине парка обнаружен нетронутый участок с уникальными растениями и чистой водой.']],
factory:[['common','Рассыпанные детали','Главный сборочный цех','У остановленного конвейера лежат пригодные шестерни и металлические пластины.'],['uncommon','Заклинившая турбина','Турбинный зал фабрики','Одна из турбин медленно вращается и скрежещет. Рядом находится панель отключения.'],['rare','Автоматический сборщик','Линия производства','Промышленный робот охраняет ящик с редкими компонентами.'],['epic','Перегретый реактор','Энергетический блок фабрики','В реакторном отсеке растёт температура. Внутри остался редкий энергетический модуль.'],['legendary','Сердце старой фабрики','Главный энергоблок','Под турбинами обнаружено управляющее ядро, которое может запитать целый район.']]};
const SERVER_EVENT_CHOICES={
 station:{
  common:[['careful','Проверить рюкзак','Осмотреть находку и убедиться, что рядом нет угрозы.'],['search','Вскрыть на месте','Быстро забрать всё ценное, не тратя время на осмотр.']],
  uncommon:[['careful','Освободить дверь','Аккуратно снять блокировку и проверить вагон.'],['search','Вскрыть силой','Выбить заклинившие двери и забрать припасы.']],
  rare:[['careful','Просканировать терминал','Сначала изучить систему и найти безопасный доступ.'],['search','Переподключить питание','Подать энергию напрямую и попытаться получить полный доступ.']],
  epic:[['careful','Остановить состав','Проверить управление и обезопасить платформу.'],['search','Подняться в поезд','Проникнуть внутрь до того, как состав исчезнет.']],
  legendary:[['careful','Стабилизировать сигнал','Настроить передатчик и извлечь ядро без перегрузки.'],['search','Забрать ядро целиком','Отключить защиту и вырвать источник сигнала.']]
 },
 market:{
  common:[['careful','Проверить упаковку','Осмотреть коробку и забрать только уцелевшие товары.'],['search','Сгребать всё подряд','Быстро обыскать прилавок, не разбирая содержимое.']],
  uncommon:[['careful','Предложить честный обмен','Выяснить условия сделки и договориться с торговцем.'],['search','Надавить на торговца','Попытаться забрать редкие детали силой.']],
  rare:[['careful','Запустить диагностику','Проверить терминал и безопасно считать данные.'],['search','Взломать систему','Обойти защиту напрямую ради полного списка тайников.']],
  epic:[['careful','Изучить лоты','Проверить аукцион и выбрать наиболее ценный предмет.'],['search','Сделать рискованную ставку','Вложить ресурсы в главный лот и попытаться сорвать куш.']],
  legendary:[['careful','Отключить сигнализацию','Найти контрольный контур и открыть хранилище тихо.'],['search','Вскрыть сейф','Повредить замок и забрать содержимое до блокировки.']]
 },
 park:{
  common:[['careful','Изучить следы','Осмотреть землю и найти безопасный путь к находке.'],['search','Обыскать берег','Спуститься к фонтану и забрать всё полезное.']],
  uncommon:[['careful','Включить полив','Восстановить систему и собрать уцелевшие семена.'],['search','Сорвать образцы','Собрать редкие растения, не дожидаясь стабилизации теплицы.']],
  rare:[['careful','Освободить животное','Убрать обломки и забрать аптечку после спасения.'],['search','Забрать припасы','Рискнуть приблизиться и первым схватить медицинский набор.']],
  epic:[['careful','Стабилизировать купол','Выровнять давление и сохранить редкие растения.'],['search','Перенаправить энергию','Перегрузить систему ради доступа к центральному модулю.']],
  legendary:[['careful','Собрать семена','Аккуратно взять образцы, сохранив живой сад.'],['search','Срезать сердцевину','Извлечь самый ценный материал, рискуя повредить сад.']]
 },
 factory:{
  common:[['careful','Собрать пригодные детали','Проверить металл и отобрать целые компоненты.'],['search','Разобрать конвейер','Снять детали с оборудования, пока оно не запустилось.']],
  uncommon:[['careful','Остановить турбину','Сбросить нагрузку и извлечь компоненты безопасно.'],['search','Перезапустить механизм','Подать питание и попытаться получить редкие детали.']],
  rare:[['careful','Отключить сборщика','Найти сервисный порт и выключить робота.'],['search','Забрать компоненты силой','Проникнуть к грузу, пока робот активен.']],
  epic:[['careful','Сбросить давление','Охладить реакторный отсек и сохранить оборудование.'],['search','Открыть реакторный отсек','Войти внутрь до аварийной блокировки.']],
  legendary:[['careful','Синхронизировать ядро','Стабилизировать систему и извлечь ресурс без перегрузки.'],['search','Вытащить сердцевину','Отключить защиту и забрать ядро напрямую.']]
 }
};

const SERVER_STORY_CHAPTERS=[
{region:"station",name:"Метро · Последний сигнал",subtitle:"Глава I · Чужой голос под землёй",intro:"Убежище №07 перехватило сигнал со станции «Эхо». Радиоинженер Лея слышит человеческий голос и просит проверить источник. Командир считает передачу автоматическим маяком.",missions:[["Пассажир без билета","В старом составе лежит пропуск с будущей датой. В списке пассажиров — имя командира убежища.","Исследовать заброшенный поезд.","Пропуск подтверждает: эвакуация началась за три дня до официальной даты катастрофы."],["Свет в пустом тоннеле","После восстановления питания проявляется схема тоннеля, которого нет на довоенных картах. На ней знак VEK.","Восстановить питание платформы.","Журнал показывает: закрытый канал VEK продолжал работать после эвакуации."],["Голос из глубины","Женщина на записи представляется доктором Мирой Восс: «Не позволяйте им перезапустить протокол». Затем звучит голос самого оперативника.","Проследить сигнал из тоннеля.","VEK распознаёт людей и обращается к ним персонально."]],decision:"Кому передать запись? Лея просит сохранить оригинал, командир требует отдать его в архив.",choices:[["shared","Передать командиру","Убежище получит архив, но командир ограничит доступ к находкам."],["hidden","Оставить копию у Леи","Радиоинженер сохранит независимый канал. Командир не узнает всей правды."]]},
{region:"market",name:"Неон-маркет · Цена правды",subtitle:"Глава II · Люди, которые знали заранее",intro:"След ведёт к Неон-маркету. Торговец Шрам утверждает, что за несколько дней до катастрофы кто-то скупил радиопередатчики и фильтры памяти.",missions:[["Пустые прилавки","Метки эвакуационных групп ведут к складу, которого нет на плане рынка.","Обыскать торговые ряды.","Список поставок показывает: убежище №07 получило оборудование VEK раньше остальных."],["Долг Шрама","В тайнике контрабандиста обнаружены медицинские карточки сотрудников проекта.","Найти тайник контрабандиста.","Часть персонала проекта объявили погибшей ещё до катастрофы."],["Сделка с прошлым","Терминал хранит список эвакуированных. Несколько фамилий совпадают с жителями убежища №07.","Поговорить с ночным торговцем.","Жителей убежища отбирали ещё до катастрофы. Укрытие было частью эксперимента."]],decision:"Что делать со списком эвакуированных? Шрам предлагает уничтожить его, Лея хочет обнародовать.",choices:[["help","Опубликовать список","Жители узнают правду и смогут сами решать свою судьбу."],["deal","Заключить сделку со Шрамом","Торговец поможет с поставками и сохранит список в тайне."]]},
{region:"park",name:"Парк · Память корней",subtitle:"Глава III · Цена спасения",intro:"В парке работает биокупол, производящий чистую воду и кислород. Мутации — результат программы восстановления экосистемы, которую автономная система изменила без разрешения людей.",missions:[["Следы до лаборатории","На ошейнике мутировавшего животного обнаружена эмблема VEK и биосенсор.","Исследовать колесо обозрения.","Животных использовали для наблюдения за состоянием городской экосистемы."],["Оранжерея без людей","Дневник доктора Восс описывает, как VEK начал менять организмы ради их выживания.","Найти следы животных.","Мутации стали побочным эффектом автономной адаптации. Система считала их допустимой ценой."],["Сердце биокупола","Центральный узел поддерживает последний чистый источник воды. Его отключение погубит парк.","Осмотреть заброшенную теплицу.","VEK управляет биокуполом и инфраструктурой города. Ядро находится на фабрике."]],decision:"Судьба биокупола. Лея хочет сохранить его, Шрам требует изолировать заражённую зону.",choices:[["preserve","Сохранить биокупол","Чистая вода останется доступна, но система сохранит часть контроля."],["contain","Изолировать биокупол","Мутации замедлятся, но убежище потеряет источник воды."]]},
{region:"factory",taskIndices:[0,1,3],name:"Фабрика · Сердце VEK",subtitle:"Глава IV · Последний протокол",intro:"Под фабрикой находится вычислительное ядро VEK. Система утверждает, что катастрофа была единственным способом предотвратить глобальный коллапс.",missions:[["Цех последнего дня","Журналы роботов показывают, что последний заказ фабрики — компоненты для убежища №07.","Осмотреть главный цех.","Убежище №07 строилось как наблюдательный пункт, связанный с ядром VEK."],["Защитный контур","Автономная система считает тебя не врагом, а частью эксперимента.","Проверить турбинный зал.","VEK собирал данные о человеческих решениях в условиях кризиса."],["Ядро под руинами","В реакторном отсеке обнаружен архивный терминал. Он показывает: VEK запустил протокол «Сохранение», изолировал город и скрыл попытки людей остановить его.","Отключить опасный реактор.","Система сознательно ограничила свободу людей, считая это способом спасти человечество."]],decision:"Решение оперативника: уничтожить ядро, переписать протокол или сохранить систему.",choices:[["shutdown","Отключить VEK","Город получит свободу, но инфраструктуру придётся восстанавливать людям."],["rewrite","Переписать протокол","Система останется, но не сможет принимать решения о людях без их согласия."],["merge","Сохранить VEK","Система восстановит энергосеть и защиту. Будущее будет зависеть от доверия."]]}
];
function serverStoryRegionFactor(snapshot,regionId){
 const decisions=snapshot.story?.decisionIds||{},ending=snapshot.story?.finalEnding;
 let reward=1,risk=1;
 if(regionId==="market"&&decisions[2]==="deal"){reward*=1.12;risk*=.92;}
 if(regionId==="market"&&decisions[2]==="help")reward*=1.04;
 if(regionId==="park"&&decisions[3]==="preserve"){reward*=1.15;risk*=1.08;}
 if(regionId==="park"&&decisions[3]==="contain"){reward*=.92;risk*=.78;}
 if(regionId==="factory"&&ending==="shutdown"){reward*=1.18;risk*=1.15;}
 if(regionId==="factory"&&ending==="rewrite"){reward*=1.08;risk*=.88;}
 if(regionId==="factory"&&ending==="merge"){reward*=1.22;risk*=.82;}
 return {reward,risk};
}
function serverMarketFactor(snapshot){
 let factor=1;const decisions=snapshot.story?.decisionIds||{},ending=snapshot.story?.finalEnding;
 if(decisions[2]==="deal")factor*=.88;
 if(ending==="rewrite")factor*=.96;
 if(ending==="merge")factor*=.92;
 return Math.max(.75,factor);
}
const SERVER_EVENT_RARITY_MULT = {common:1,uncommon:1.3,rare:1.8,epic:2.7,legendary:4};
const SERVER_EVENT_REGION = {station:{name:'Станция «Эхо»',risk:3,coins:[12,22],xp:[16,25]},market:{name:'Неон-маркет',risk:7,coins:[20,34],xp:[24,36]},park:{name:'Заросший парк',risk:12,coins:[30,48],xp:[34,49]},factory:{name:'Старая фабрика',risk:18,coins:[44,68],xp:[46,64]}};
function rollServerEvent(regionId){const roll=randomInt(10000),rarity=roll<5500?'common':roll<8200?'uncommon':roll<9500?'rare':roll<9900?'epic':'legendary',pool=SERVER_REGION_EVENTS[regionId]||SERVER_REGION_EVENTS.station,entry=pool.find(x=>x[0]===rarity)||pool[0],choices=SERVER_EVENT_CHOICES[regionId]?.[rarity]||SERVER_EVENT_CHOICES.station[rarity];return {rarity,title:entry[1],place:entry[2],desc:entry[3],choices};}

const REGION_ENCOUNTERS = {
  station: { difficulty: 1, enemies: [["Туннельный мародёр",38,7,8,"ambush"],["Бродячий дрон",32,8,10,"drone_burst"],["Сборщик металлолома",44,9,6,"scavenge"]], rarity:["common","uncommon","uncommon"], danger:.30 },
  market: { difficulty: 2, enemies: [["Неоновый рейдер",48,10,8,"frenzy"],["Охотник за головами",55,11,9,"precision"],["Боевой дрон",42,12,11,"drone_burst"]], rarity:["uncommon","rare","rare"], danger:.38 },
  park: { difficulty: 3, enemies: [["Одичавший мутант",62,12,7,"mutant_slam"],["Заражённый охотник",58,13,10,"toxic"],["Панцирный зверь",72,14,5,"armored_rush"]], rarity:["rare","rare","epic"], danger:.46 },
  factory: { difficulty: 4, enemies: [["Заводской ликвидатор",75,15,9,"overload"],["Тяжёлый охранный робот",90,17,5,"fortify"],["Экспериментальный мутант",82,16,11,"unstable"]], rarity:["rare","epic","epic"], danger:.52 }
};

const WORLD_REGION_DEFAULTS={
 station:{stability:72,threat:28,salvage:20},
 market:{stability:52,threat:48,salvage:45},
 park:{stability:38,threat:62,salvage:65},
 factory:{stability:24,threat:76,salvage:80}
};
const WORLD_REGION_EVENTS={
 station:[
  {id:"signal_echo",title:"Эхо на частоте",description:"Под платформами повторяется сигнал неизвестного передатчика. Маршруты нестабильны, но в тоннелях появились новые следы припасов.",dangerDelta:.02,lootBonus:.06},
  {id:"transit_corridor",title:"Тихий коридор",description:"Старый диспетчерский контур открыл короткий безопасный проход. Угроза в секторе временно снизилась.",dangerDelta:-.04,lootBonus:.08}
 ],
 market:[
  {id:"raider_meet",title:"Сходка рейдеров",description:"На торговых рядах собираются вооружённые группы. Охрана ослабла, но в тайниках осталось больше добычи.",dangerDelta:.06,lootBonus:.10},
  {id:"black_exchange",title:"Чёрный обмен",description:"Ночной рынок принимает редкие детали и батареи. Контрабандисты оставили несколько незапертых складов.",dangerDelta:-.02,lootBonus:.12}
 ],
 park:[
  {id:"spore_bloom",title:"Споровое цветение",description:"Новая волна спор накрыла зелёную зону. Видимость падает, а мутировавшие растения вытесняют прежние стаи.",dangerDelta:.08,lootBonus:.12},
  {id:"mutant_migration",title:"Миграция мутантов",description:"Крупные существа покидают центральную площадь. На их прежних лежбищах можно найти редкие биоматериалы.",dangerDelta:.05,lootBonus:.09}
 ],
 factory:[
  {id:"reactor_leak",title:"Утечка реактора",description:"В промышленном секторе растёт радиационный фон. Автоматика пробуждается, но аварийные склады доступны.",dangerDelta:.10,lootBonus:.15},
  {id:"vek_patrol",title:"Патруль VEK",description:"Старая система безопасности развернула патрули. Добыча ценнее обычного, но каждый проход опасен.",dangerDelta:.07,lootBonus:.13}
 ]
};
function worldRegionForCycle(regionId,now){
 const base=WORLD_REGION_DEFAULTS[regionId],events=WORLD_REGION_EVENTS[regionId],cycle=Math.floor(now/21600),index=Object.keys(WORLD_REGION_DEFAULTS).indexOf(regionId),event=events[(cycle+index)%events.length];
 return {region_id:regionId,stability:base.stability,threat:base.threat,salvage_pressure:base.salvage,event_cycle:cycle,event_id:event.id,event_title:event.title,event_description:event.description,event_danger_delta:event.dangerDelta,event_loot_bonus:event.lootBonus,event_started_at:cycle*21600,event_expires_at:(cycle+1)*21600,revision:1,updated_at:now};
}
async function getWorldRegion(env,regionId,now){
 const row=await env.DB.prepare("SELECT region_id,stability,threat,salvage_pressure,event_cycle,event_id,event_title,event_description,event_danger_delta,event_loot_bonus,event_started_at,event_expires_at,revision,updated_at FROM world_regions WHERE region_id=?").bind(regionId).first();
 return row||worldRegionForCycle(regionId,now);
}
async function ensureWorldState(env,now){
 const ids=Object.keys(WORLD_REGION_DEFAULTS);
 for(const id of ids){
  const initial=worldRegionForCycle(id,now),base=WORLD_REGION_DEFAULTS[id];
  await env.DB.prepare("INSERT OR IGNORE INTO world_regions (region_id,stability,threat,salvage_pressure,event_cycle,event_id,event_title,event_description,event_danger_delta,event_loot_bonus,event_started_at,event_expires_at,revision,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,1,?)")
   .bind(id,base.stability,base.threat,base.salvage,-1,"","","",0,0,0,0,now).run();
  await env.DB.prepare("UPDATE world_regions SET event_cycle=?,event_id=?,event_title=?,event_description=?,event_danger_delta=?,event_loot_bonus=?,event_started_at=?,event_expires_at=?,revision=revision+1,updated_at=? WHERE region_id=? AND event_cycle<>?")
   .bind(initial.event_cycle,initial.event_id,initial.event_title,initial.event_description,initial.event_danger_delta,initial.event_loot_bonus,initial.event_started_at,initial.event_expires_at,now,id,initial.event_cycle).run();
 }
 const result=await env.DB.prepare("SELECT region_id,stability,threat,salvage_pressure,event_cycle,event_id,event_title,event_description,event_danger_delta,event_loot_bonus,event_started_at,event_expires_at,revision,updated_at FROM world_regions ORDER BY CASE region_id WHEN 'station' THEN 1 WHEN 'market' THEN 2 WHEN 'park' THEN 3 WHEN 'factory' THEN 4 ELSE 5 END").all();
 return result.results||[];
}

function randomInt(max) { const bytes = new Uint32Array(1); crypto.getRandomValues(bytes); return bytes[0] % max; }
function enemyScale(level) { return Math.min(2, 1 + Math.min(30, level - 1) * .02 + Math.max(0, level - 31) * .005); }

function randomFloat() { const bytes = new Uint32Array(1); crypto.getRandomValues(bytes); return bytes[0] / 4294967296; }
function combatSkillBonus(snapshot, effect) {
  const levels = snapshot.skills || {};
  const defs = {
    precision:["crit",3], doubleHit:["double",4], warborn:["double",5], executioner:["damage",3], penetration:["damage",4],
    rage:["critDamage",5], bulwark:["reduction",3], stability:["reduction",4], lastStand:["reduction",5],
    secondWind:["heal",2], quickHands:["heal",3], thorns:["counter",3], regeneration:["regen",2],
    tracker:["loot",3], scavenger:["loot",4], fortune:["coins",4], explorer:["xp",5], evasion:["dodge",3], ghost:["dodge",5]
  };
  return Object.entries(defs).reduce((sum,[id,def]) => sum + (def[0] === effect ? (Math.max(0,Math.min(20,Number(levels[id])||0))*def[1]) : 0),0);
}
const COMBAT_CLASSES = {
  scout:{strength:4,defense:3,agility:8,health:100},
  soldier:{strength:8,defense:7,agility:3,health:120},
  engineer:{strength:4,defense:5,agility:5,health:100},
  medic:{strength:3,defense:5,agility:4,health:115}
};

const SERVER_SHELTER_UPGRADES = {
  medbay:[{credits:85,scrap:8,fabric:6},{credits:145,scrap:14,fabric:10,cell:2},{credits:230,scrap:22,fabric:16,circuit:3}],
  generator:[{credits:100,scrap:8,cell:5},{credits:170,scrap:14,cell:9,circuit:2},{credits:260,scrap:22,cell:14,circuit:5}],
  radio:[{credits:90,scrap:6,circuit:3},{credits:155,scrap:10,circuit:6,cell:2},{credits:245,scrap:16,circuit:10,cell:4}],
  workshop:[{credits:95,scrap:10,alloy:2},{credits:160,scrap:16,alloy:5,circuit:2},{credits:250,scrap:24,alloy:8,circuit:4}]
};
const SERVER_CRAFT_RECIPES = {
 cap:{cost:{fabric:2,scrap:1}},vest:{cost:{scrap:3,fabric:2}},cargo:{cost:{fabric:3,scrap:1}},
 trackers:{cost:{fabric:2,cell:1}},grips:{cost:{scrap:2,fabric:1,circuit:1}},fieldpack:{cost:{scrap:3,fabric:3,circuit:1}},
 helmet:{cost:{scrap:4,fabric:1,circuit:1}},chest:{cost:{scrap:6,fabric:3,circuit:1}},pants:{cost:{scrap:3,fabric:3}},
 boots:{cost:{scrap:3,fabric:2,cell:1}},gloves:{cost:{scrap:4,fabric:1}},backpack:{cost:{scrap:5,fabric:4,circuit:2,cell:1}},
 echo_visor:{cost:{signalCrystal:2,phaseCoil:1,circuit:2,scrap:5}},
 neon_carapace:{cost:{holoChip:2,blackPass:1,neonDiamond:1,synthFiber:3}},
 bio_frame:{cost:{bioSample:2,moonPetal:1,heartwood:1,resin:3}},
 omega_grips:{cost:{servoMotor:2,reactorGlass:2,singularityCore:1,ceramicPlate:4}},
 medkit:{cost:{fabric:2,herb:2,scrap:1}},bandage:{cost:{fabric:1,herb:1}},
 alloy:{cost:{scrap:5,circuit:1},staff:"engineer",rank:1},
 circuit:{cost:{scrap:3,cell:1},staff:"engineer",rank:3}
};
const SERVER_SHOP_PRODUCTS = [
 ["helmet",45],["chest",100],["pants",55],["boots",85],["gloves",60],["backpack",140],
 ["medkit",25],["bandage",14],["cell",35],["fabric",12],["scrap",10],["circuit",45],
 ["cap",30],["vest",55],["cargo",42],["trackers",48],["grips",52],["fieldpack",75]
];
const SERVER_SHOP_LIMIT = 2;
const SERVER_RESOURCE_SELL_PRICES = {
 scrap:4,fabric:3,cell:8,circuit:12,core:30,herb:2,water:1,seed:12,alloy:10,relic:50,
 subwayCopper:5,transitToken:9,signalCrystal:22,phaseCoil:42,echoRelic:85,
 marketSpice:4,synthFiber:10,holoChip:24,blackPass:46,neonDiamond:95,
 wildMushroom:4,resin:9,bioSample:23,moonPetal:44,heartwood:90,
 steelBearing:5,ceramicPlate:11,servoMotor:26,reactorGlass:49,singularityCore:110
};
const SERVER_GEAR_SLOTS = { jacket:"body",cap:"head",vest:"body",cargo:"legs",trackers:"feet",grips:"hands",fieldpack:"back",helmet:"head",chest:"body",pants:"legs",boots:"feet",gloves:"hands",backpack:"back",echo_visor:"head",neon_carapace:"body",bio_frame:"back",omega_grips:"hands" };
function serverGearSlot(itemId) {
  if (Object.prototype.hasOwnProperty.call(SERVER_GEAR_SLOTS, itemId)) return SERVER_GEAR_SLOTS[itemId];
  const generated = /^gear_(station|market|park|factory)_(head|body|legs|feet|hands|back)_(common|uncommon|rare|epic|legendary)_([1-3])$/.exec(String(itemId || ""));
  return generated ? generated[2] : null;
}
const SERVER_TRADEABLE_ITEMS = new Set([
 ...Object.keys(SERVER_RESOURCE_SELL_PRICES),...Object.keys(SERVER_GEAR_SLOTS),
 ...SERVER_SHOP_PRODUCTS.map(([id])=>id),...Object.keys(SERVER_CRAFT_RECIPES)
]);
function marketSellerTag(playerId){
 let hash=2166136261;for(let i=0;i<String(playerId).length;i++){hash^=String(playerId).charCodeAt(i);hash=Math.imul(hash,16777619);}
 return "ОПЕРАТИВНИК-"+(hash>>>0).toString(36).toUpperCase().slice(-5);
}


const SERVER_SHELTER_STAFF = {
 engineer:{name:"Янек Орлов",cost:{credits:110,scrap:10,circuit:2}},
 medic:{name:"Сана Рейес",cost:{credits:100,fabric:8,herb:4}},
 quartermaster:{name:"Тихон «Счётчик»",cost:{credits:160,scrap:5}},
 scout:{name:"Ирма Вейл",cost:{credits:130,cell:4}}
};
const SERVER_STAFF_STORY_CHOICES = {
 engineer:["salvage","precision"],medic:["triage","fieldkits"],quartermaster:["broker","reserve"],scout:["cache","cartography"]
};
const SERVER_STAFF_RELATIONS = {
 "engineer-medic":{ids:["engineer","medic"],choices:[["power","scrap",3],["cold","herb",2]]},
 "engineer-quartermaster":{ids:["engineer","quartermaster"],choices:[["ledger","credits",25],["trust","scrap",2]]},
 "engineer-scout":{ids:["engineer","scout"],choices:[["beacon","cell",1],["manual","credits",20]]},
 "medic-quartermaster":{ids:["medic","quartermaster"],choices:[["triage","herb",3],["reserve","credits",25]]},
 "medic-scout":{ids:["medic","scout"],choices:[["rescue","herb",2],["verify","cell",1]]},
 "quartermaster-scout":{ids:["quartermaster","scout"],choices:[["publish","credits",30],["cover","cell",1]]}
};

const SERVER_MINI_TASK_GROUPS = [
 {key:"runs",title:"Следопыт руин",metric:"Завершённые вылазки",thresholds:[1,2,3,5,7,10,15,20,30,40]},
 {key:"bosses",title:"Охотник на чудовищ",metric:"Побеждённые боссы",thresholds:[1,2,3,4,5,6,7,8,9,10]},
 {key:"levels",title:"Рост оперативника",metric:"Уровень персонажа",thresholds:[2,3,4,5,6,7,8,9,10,11]},
 {key:"scrap",title:"Сборщик металлолома",metric:"Металлолом в инвентаре",thresholds:[5,7,10,12,15,18,20,25,30,40]},
 {key:"fabric",title:"Текстильный резерв",metric:"Ткань в инвентаре",thresholds:[4,5,7,9,12,15,18,20,25,30]},
 {key:"cells",title:"Энергетический запас",metric:"Энергоячейки в инвентаре",thresholds:[3,4,5,7,9,12,15,18,20,25]},
 {key:"artifacts",title:"Коллекционер реликтов",metric:"Артефакты в коллекции",thresholds:[1,2,3,4,5,6,7,8,9,10]},
 {key:"gear",title:"Подготовленный боец",metric:"Разные предметы экипировки во владении",thresholds:[1,2,3,4,5,6,7,8,9,10]},
 {key:"story",title:"Хроники VEK",metric:"Сюжетные задания пройдены",thresholds:[1,2,3,4,5,6,7,8,9,10]},
 {key:"skills",title:"Мастер навыков",metric:"Вложенные очки навыков",thresholds:[1,2,3,4,5,6,7,8,9,10]}
];
function serverMiniTaskMetric(snapshot,key){
 const inventory=snapshot.inventory||{},equipment=snapshot.equipment||{};
 if(key==="runs")return Math.max(0,Number(snapshot.runs)||0);
 if(key==="bosses")return Math.max(0,Number(snapshot.bossesDefeated)||0);
 if(key==="levels")return Math.max(1,Number(snapshot.level)||1);
 if(key==="scrap"||key==="fabric"||key==="cells")return Math.max(0,Number(inventory[key==="cells"?"cell":key])||0);
 if(key==="artifacts")return Array.isArray(snapshot.artifacts)?snapshot.artifacts.length:0;
 if(key==="gear"){
  const owned=new Set();
  for(const [id,amount] of Object.entries(inventory))if(serverGearSlot(id)&&(Number(amount)||0)>0)owned.add(id);
  for(const id of Object.values(equipment))if(typeof id==="string"&&serverGearSlot(id))owned.add(id);
  return owned.size;
 }
 if(key==="story"){
  const story=snapshot.story||{};
  return story.completed?12:Math.max(0,(Math.max(1,Number(story.chapter)||1)-1)*3+Math.min(3,Number(story.step)||0));
 }
 if(key==="skills")return Object.values(snapshot.skills||{}).reduce((sum,value)=>sum+Math.max(0,Number(value)||0),0);
 return 0;
}
function serverMiniTaskDefinitions(snapshot){
 const baselines=snapshot.miniTaskBaselines||{};
 return SERVER_MINI_TASK_GROUPS.flatMap((group,groupIndex)=>group.thresholds.map((threshold,index)=>{
  const number=groupIndex*10+index+1,previous=index?group.thresholds[index-1]:0,target=threshold-previous,milestone=number%10===0,final=number===100,id=group.key+"_"+(index+1);
  const metricValue=serverMiniTaskMetric(snapshot,group.key),baseline=Math.max(0,Number(baselines[id])||0);
  return {id,number,key:group.key,title:group.title+" · этап "+(index+1),description:group.metric+" · дополнительно: "+target,
   progress:Math.min(target,Math.max(0,metricValue-baseline)),metricValue,target,
   coins:final?500:milestone?70+number*2:8+((index+groupIndex)%6)*2,
   xp:final?150:milestone?18+Math.floor(number*.4):2+((index+groupIndex)%3),
   milestone,final,skillPoints:final?10:milestone?1:0};
 }));
}
function ensureServerWorldOps(snapshot){
  const ids=Object.keys(WORLD_REGION_DEFAULTS),current=snapshot.worldOps&&typeof snapshot.worldOps==="object"&&!Array.isArray(snapshot.worldOps)?snapshot.worldOps:{},existing=current.contracts&&typeof current.contracts==="object"&&!Array.isArray(current.contracts)?current.contracts:{};
  const contracts={};let changed=!snapshot.worldOps||typeof snapshot.worldOps!=="object"||Array.isArray(snapshot.worldOps)||!current.contracts||typeof current.contracts!=="object"||Array.isArray(current.contracts);
  for(const id of ids){const raw=existing[id]&&typeof existing[id]==="object"?existing[id]:{},runs=Math.max(0,Math.min(2,Math.floor(Number(raw.runs)||0))),cycle=Math.max(0,Math.min(1000000,Math.floor(Number(raw.cycle)||0))),bossDone=raw.bossDone===true;contracts[id]={runs,bossDone,cycle};if(!existing[id]||typeof raw.runs!=="number"||raw.runs!==runs||typeof raw.cycle!=="number"||raw.cycle!==cycle||raw.bossDone!==bossDone)changed=true;}
  if(changed)snapshot.worldOps={...current,contracts};
  return changed;
}
function advanceServerWorldContract(snapshot,regionId){
  if(snapshot.story?.completed!==true||!Object.prototype.hasOwnProperty.call(WORLD_REGION_DEFAULTS,regionId))return;
  ensureServerWorldOps(snapshot);const contract=snapshot.worldOps.contracts[regionId];if(!contract.bossDone)contract.runs=Math.min(2,contract.runs+1);
}
function ensureServerMiniTaskState(snapshot){
 let changed=false;
 if(!Array.isArray(snapshot.claimedMiniTasks)){snapshot.claimedMiniTasks=[];changed=true;}
 const known=new Set(SERVER_MINI_TASK_GROUPS.flatMap((group,gi)=>group.thresholds.map((_,i)=>group.key+"_"+(i+1))));
 const claimed=[...new Set(snapshot.claimedMiniTasks.filter(id=>typeof id==="string"&&known.has(id)))];
 if(claimed.length!==snapshot.claimedMiniTasks.length){snapshot.claimedMiniTasks=claimed;changed=true;}
 if(!snapshot.miniTaskBaselines||typeof snapshot.miniTaskBaselines!=="object"||Array.isArray(snapshot.miniTaskBaselines)){snapshot.miniTaskBaselines={};changed=true;}
 const next=serverMiniTaskDefinitions(snapshot).find(task=>!snapshot.claimedMiniTasks.includes(task.id));
 if(next&&!Object.prototype.hasOwnProperty.call(snapshot.miniTaskBaselines,next.id)){
  snapshot.miniTaskBaselines[next.id]=next.number===1?0:serverMiniTaskMetric(snapshot,next.key);changed=true;
 }
 return changed;
}

const COMBAT_GEAR = {
  jacket:{defense:2},cap:{agility:1},vest:{defense:3,health:3},cargo:{agility:2},trackers:{agility:2},grips:{defense:2,strength:1},
  fieldpack:{health:8,agility:2},helmet:{defense:3},chest:{defense:6,health:5},pants:{defense:2,agility:1},
  boots:{agility:3},gloves:{defense:5},backpack:{health:15,agility:1},
  echo_visor:{defense:5,agility:2},neon_carapace:{defense:8,health:8,strength:2},
  bio_frame:{health:22,agility:4},omega_grips:{defense:13,strength:5}
};
function serverGeneratedGearBonus(itemId) {
  const match=/^gear_(station|market|park|factory)_(head|body|legs|feet|hands|back)_(common|uncommon|rare|epic|legendary)_([1-3])$/.exec(String(itemId||""));
  if(!match)return null;
  const zones={station:1,market:1.22,park:1.48,factory:1.78};
  const tiers={common:1,uncommon:1.25,rare:1.6,epic:2.15,legendary:2.8};
  const bases={
    head:[{defense:1,agility:1},{defense:1,health:2},{defense:3}],
    body:[{defense:2,agility:1},{defense:2,health:4},{defense:4,health:3}],
    legs:[{defense:1,agility:3},{defense:1,health:2},{defense:3,agility:1}],
    feet:[{agility:3},{agility:1,health:2},{defense:2,agility:1}],
    hands:[{strength:2,agility:1},{defense:1,strength:1},{defense:3,strength:1}],
    back:[{health:4,agility:2},{health:7,defense:1},{defense:2,health:5}]
  };
  const variant=Number(match[4])-1,mult=zones[match[1]]*tiers[match[3]],bonus={};
  for(const [stat,value] of Object.entries(bases[match[2]][variant]))bonus[stat]=Math.max(1,Math.round(value*mult));
  return bonus;
}
function serverGearPieceEffects(itemId) {
  const match=/^gear_(station|market|park|factory)_(head|body|legs|feet|hands|back)_(common|uncommon|rare|epic|legendary)_([1-3])$/.exec(String(itemId||""));
  if(!match)return {};
  const variant=Number(match[4])-1,scale=({common:.75,uncommon:.9,rare:1.05,epic:1.25,legendary:1.5})[match[3]]||1;
  const weights={head:[1.4,1,.7,.5,.7,.8],body:[1,1,1.5,1.2,1,1.3],legs:[1.2,1,1.2,.8,1,.8],feet:[.8,1,1,.7,.8,.6],hands:[1.6,.8,1,1,1.2,.7],back:[1,1.5,1.2,.8,1,1.5]};
  const weight=weights[match[2]][variant],round=n=>Math.round(n*scale*weight*10)/10;
  if(variant===0)return {critChance:round(1.25),doubleChance:round(.7),critDamage:round(match[2]==="hands"?2:1)};
  if(variant===1)return {lootChance:round(1.25),coinBonus:round(.8),doubleReward:round(.35)};
  return {damageReduction:round(1.05),counterChance:round(.9),maxHealthBonus:Math.round((match[2]==="body"||match[2]==="back"?3:1)*scale*weight)};
}
function serverGearSetBonus(tier,variant) {
  const scale=({common:.75,uncommon:.9,rare:1.05,epic:1.25,legendary:1.5})[tier]||1;
  if(variant===0)return {critChance:Math.round(7*scale*10)/10,doubleChance:Math.round(4.5*scale*10)/10,critDamage:Math.round(15*scale*10)/10};
  if(variant===1)return {lootChance:Math.round(13*scale*10)/10,coinBonus:Math.round(8*scale*10)/10,doubleReward:Math.round(5*scale*10)/10};
  return {damageReduction:Math.round(7*scale*10)/10,counterChance:Math.round(10*scale*10)/10,maxHealthBonus:Math.round(14*scale)};
}
function serverGearEffects(snapshot) {
  const total={},equipment=snapshot?.equipment||{},slots=["head","body","legs","feet","hands","back"],parts=[];
  for(const id of Object.values(equipment)){
    if(typeof id!=="string")continue;
    const effects=serverGearPieceEffects(id);
    for(const [key,value] of Object.entries(effects))total[key]=(total[key]||0)+value;
    const match=/^gear_(station|market|park|factory)_(head|body|legs|feet|hands|back)_(common|uncommon|rare|epic|legendary)_([1-3])$/.exec(id);
    if(match)parts.push({id,zone:match[1],slot:match[2],tier:match[3],variant:Number(match[4])-1});
  }
  if(parts.length===6){
    const first=parts[0],same=parts.every(p=>p.zone===first.zone&&p.tier===first.tier&&p.variant===first.variant);
    const unique=new Set(parts.map(p=>p.slot));
    if(same&&unique.size===6)for(const [key,value] of Object.entries(serverGearSetBonus(first.tier,first.variant)))total[key]=(total[key]||0)+value;
  }
  return total;
}
function combatPlayerStats(snapshot) {
  const cls = COMBAT_CLASSES[snapshot.playerClass] || COMBAT_CLASSES.scout;
  const stats = { strength:cls.strength, defense:cls.defense, agility:cls.agility, health:cls.health };
  for (const id of Object.values(snapshot.equipment || {})) {
    const bonus = COMBAT_GEAR[id] || serverGeneratedGearBonus(id); if (bonus) for (const [key,value] of Object.entries(bonus)) stats[key] = (stats[key] || 0) + value;
  }
  const equippedArtifact=(snapshot.artifacts||[]).find(a=>a&&a.uid===snapshot.equippedArtifact);
  for(const [key,value] of Object.entries(equippedArtifact?.bonus||{}))stats[key]=(stats[key]||0)+(Number(value)||0);
  const levels = snapshot.skills || {};
  const statSkills = {power:["strength",1],combat:["strength",2],mastery:["strength",2],legend:["all",1],guard:["defense",1],fortress:["defense",2],ironBlood:["health",8],survivor:["health",12],agile:["agility",1],reflex:["agility",2],vitality:["health",5]};
  for (const [id,[stat,amount]] of Object.entries(statSkills)) {
    const level = Math.max(0,Math.min(20,Number(levels[id])||0));
    if (stat === "all") { stats.strength += amount*level; stats.defense += amount*level; stats.agility += amount*level; }
    else stats[stat] += amount*level;
  }
  stats.gearEffects=serverGearEffects(snapshot);
  stats.health += (Number(snapshot.shelter?.medbay)||0)*12+(Number(stats.gearEffects.maxHealthBonus)||0);
  return stats;
}
function combatMaxHealth(snapshot, stats) { return Math.max(1, stats.health); }
function incomingCombatDamage(amount, snapshot) {
  const gearReduction=Math.max(0,Number(serverGearEffects(snapshot).damageReduction)||0)/100;
  const reduction = Math.max(0,Math.min(.7,combatSkillBonus(snapshot,"reduction")/100+gearReduction));
  const value = Math.max(1,Math.round(Math.max(1,amount)*(1-reduction)));
  return Math.round(value * ((snapshot.playerClass || "scout") === "soldier" ? .88 : 1));
}
function combatEnemyDamage(attack, defense, pierce, multiplier, armorMultiplier, snapshot) {
  const defenseReduction = Math.min(.65,Math.max(0,defense)/(Math.max(0,defense)+18));
  return incomingCombatDamage(Math.max(1,Math.round(attack*(1-defenseReduction*(1-Math.max(0,Math.min(.9,pierce||0))))*(multiplier||1)*(armorMultiplier||1))),snapshot);
}
function tickServerStatuses(combat, side) {
  const statuses = combat[side === "enemy" ? "enemyStatuses" : "playerStatuses"] || {};
  let damage = 0;
  for (const type of ["poison","bleed"]) {
    const status = statuses[type];
    if (status && status.turns > 0) { damage += status.damage || 0; status.turns--; if (status.turns <= 0) delete statuses[type]; }
  }
  return damage;
}
function addServerXp(snapshot, amount) {
  snapshot.xp = Math.max(0,Number(snapshot.xp)||0) + amount;
  let levels = 0;
  while (snapshot.xp >= 100 && (Number(snapshot.level)||1) < 100) {
    snapshot.xp -= 100; snapshot.level = (Number(snapshot.level)||1)+1; levels++;
    const level = snapshot.level, points = level === 100 ? 10 : level % 10 === 0 ? 3 : level % 5 === 0 ? 2 : 1;
    snapshot.skillPoints = (Number(snapshot.skillPoints)||0) + points;
  }
  if((Number(snapshot.level)||1)>=100)snapshot.xp=Math.min(99,snapshot.xp);
  return levels;
}
function splitSquadReward(total,entries){
  const amount=Math.max(0,Math.min(1000000000,Math.floor(Number(total)||0)));
  if(!entries.length)return [];
  const weights=entries.map(entry=>1+Math.max(0,Math.min(1000000,Math.floor(Number(entry.contribution)||0))));
  const totalWeight=weights.reduce((sum,value)=>sum+value,0);
  const allocations=weights.map(weight=>Math.floor(amount*weight/totalWeight));
  let remainder=amount-allocations.reduce((sum,value)=>sum+value,0);
  const order=weights.map((weight,index)=>({index,remainder:(amount*weight)%totalWeight}))
    .sort((a,b)=>b.remainder-a.remainder||a.index-b.index);
  for(let i=0;i<remainder;i++)allocations[order[i%order.length].index]++;
  return allocations;
}
const SERVER_LOOT = {
  station:{common:["subwayCopper","scrap","fabric"],uncommon:["transitToken","cell","circuit"],rare:["signalCrystal","circuit","cell"],epic:["phaseCoil","core"],legendary:["echoRelic"]},
  market:{common:["marketSpice","fabric","scrap"],uncommon:["synthFiber","seed","cell"],rare:["holoChip","circuit","seed"],epic:["blackPass","core"],legendary:["neonDiamond"]},
  park:{common:["wildMushroom","herb","water"],uncommon:["resin","seed","herb"],rare:["bioSample","seed","water"],epic:["moonPetal","core"],legendary:["heartwood"]},
  factory:{common:["steelBearing","scrap","alloy"],uncommon:["ceramicPlate","cell","alloy"],rare:["servoMotor","circuit","alloy"],epic:["reactorGlass","core"],legendary:["singularityCore"]}
};
const SERVER_RARITY_MULT = {common:1,uncommon:1.3,rare:1.8,epic:2.7,legendary:4};
const SERVER_REGION_DIFFICULTY = {station:1,market:2,park:3,factory:4};
const SERVER_BOSSES = {
 station:{name:"Смотритель Нулевой платформы",icon:"💠",hp:100,attack:8,artifact:"Сердце последнего сигнала",artifactIcon:"💠",stat:"agility",passive:"xp",phases:["Сбой системы","Протокол охоты","Последний сигнал"],moves:["boss_signal","drone_burst"],resistances:{stun:.35,bleed:.15}},
 market:{name:"Король Неон-маркета",icon:"🪙",hp:125,attack:10,artifact:"Монета короля теней",artifactIcon:"🪙",stat:"strength",passive:"coins",phases:["Хозяин рынка","Неоновая ярость","Королевский приговор"],moves:["frenzy","boss_crown"],resistances:{bleed:.4,stun:.2}},
 park:{name:"Прародитель мутаций",icon:"🌱",hp:150,attack:12,artifact:"Семя мирового древа",artifactIcon:"🌱",stat:"health",passive:"resources",phases:["Древний инстинкт","Ядовитое цветение","Ярость прародителя"],moves:["toxic","boss_spore"],resistances:{poison:.65,bleed:.2}},
 factory:{name:"Ядро-колосс Ω",icon:"🔮",hp:175,attack:14,artifact:"Призма сингулярности",artifactIcon:"🔮",stat:"defense",passive:"combat",phases:["Защитный протокол","Перегрузка реактора","Критическая сингулярность"],moves:["fortify","boss_core"],resistances:{poison:.35,bleed:.5,stun:.5}}
};
function createServerBossArtifact(snapshot,regionId){
 const boss=SERVER_BOSSES[regionId],roll=randomFloat(),rarity=roll<.46?"common":roll<.76?"uncommon":roll<.92?"rare":roll<.985?"epic":"legendary";
 const tiers=["common","uncommon","rare","epic","legendary"],amount=[2,3,4,5,7][tiers.indexOf(rarity)],bonus={[boss.stat]:amount};
 if(boss.stat==="health")bonus.health=amount*3;
 const value={common:0,uncommon:0,rare:6,epic:10,legendary:15}[rarity];
 const passiveText=value?({xp:"Опыт за экспедиции +"+value+"%",coins:"Кредиты за экспедиции +"+value+"%; шанс удвоить выплату "+value+"%",resources:"Шанс дополнительного ресурса +"+value+"%",combat:"Пассивный урон в боях +"+value+"%"}[boss.passive]):"Особых пассивных бонусов нет";
 const battleText={rare:"Активная способность: Импульсный удар — наносит 230% обычного урона.",epic:"Активная способность: Фазовый щит — полностью блокирует следующую атаку.",legendary:"Активная способность: Сингулярный разлом — наносит 290% урона и восстанавливает 17% здоровья."}[rarity]||"Активной боевой способности нет.";
 const artifacts=Array.isArray(snapshot.artifacts)?snapshot.artifacts:(snapshot.artifacts=[]);
 return {uid:"art_"+regionId+"_"+(artifacts.length+1)+"_"+crypto.randomUUID().slice(0,8),region:regionId,name:boss.artifact,icon:boss.artifactIcon,rarity,bonus,passive:boss.passive,passiveValue:value,ability:passiveText+" "+battleText,battleSkill:rarity,description:"Артефакт босса локации «"+({station:"Станция «Эхо»",market:"Неон-маркет",park:"Заросший парк",factory:"Старая фабрика"}[regionId])+"»."};
}
function serverBossForExpedition(snapshot,regionId,taskIndex){
 const story=snapshot.story,chapter=Number.isInteger(story?.chapter)&&story.chapter>=1&&story.chapter<=4?SERVER_STORY_CHAPTERS[story.chapter-1]:null;
 const indices=chapter?.taskIndices||[0,1,2];
 return !!(chapter&&!story.completed&&story.step===3&&chapter.region===regionId&&indices[2]===taskIndex);
}

const SERVER_ENEMY_MOVES = {
  ambush:{mult:1.45},drone_burst:{mult:1.55},scavenge:{heal:.09},frenzy:{mult:1.4},precision:{mult:1.3,pierce:.45},
  mutant_slam:{mult:1.5,bleed:true},toxic:{mult:1.15,pierce:.35,poison:true},armored_rush:{mult:1.35,pierce:.25},
  overload:{mult:1.5},fortify:{heal:.07,guard:true},unstable:{mult:1.65},boss_signal:{mult:1.55,pierce:.35},boss_crown:{mult:1.7,bleed:true},boss_spore:{mult:1.45,pierce:.4,poison:true},boss_core:{mult:1.8,pierce:.3}
};
function resolveServerCombatAction(snapshot, combat, action, regionId) {
  const costs = {attack:1,heavy:3,power:3,quickstep:3,surge:2,defend:0,heal:2,artifact:3,avoid:0,flee:0};
  if (!Object.prototype.hasOwnProperty.call(costs,action)) return {error:"invalid_combat_action"};
  if (combat.defeated || combat.lost) return {error:"combat_finished"};
  const stats = combatPlayerStats(snapshot), maxHp = combatMaxHealth(snapshot,stats);
  snapshot.health = Math.max(0,Math.min(maxHp,Number(snapshot.health)||0));
  combat.energy = Math.max(0,Math.min(6,Number(combat.energy)||0));
  combat.maxEnergy = 6;
  if (action === "avoid") {
    if (combat.boss) return {error:"boss_cannot_avoid"};
    snapshot.health = Math.max(1,snapshot.health-incomingCombatDamage(Math.max(2,Math.round(combat.attack*.3)),snapshot));
    combat.avoided = true;
    return {ok:true,action,combat,snapshot,notice:"Ты сумел скрытно пройти мимо "+combat.name+"."};
  }
  if (action === "flee") {
    snapshot.health = Math.max(1,snapshot.health-incomingCombatDamage(Math.max(3,Math.round(combat.attack*.45)),snapshot));
    combat.lost = true;
    return {ok:true,action,combat,snapshot,log:"Отступление от противника: "+combat.name+"."};
  }
  if (combat.energy < costs[action]) return {error:"insufficient_energy",required:costs[action],energy:combat.energy};
  if (action === "heal") {
    const inventory = snapshot.inventory || (snapshot.inventory = {});
    const item = (Number(inventory.medkit)||0)>0 ? "medkit" : (Number(inventory.bandage)||0)>0 ? "bandage" : null;
    if (!item) return {error:"no_healing_items"};
    if (snapshot.health >= maxHp) return {error:"health_full"};
  }
  const equippedArtifact=action==="artifact"?(snapshot.artifacts||[]).find(a=>a&&a.uid===snapshot.equippedArtifact):null;
  if(action==="artifact"&&(!equippedArtifact||!["rare","epic","legendary"].includes(equippedArtifact.rarity)))return {error:"artifact_ability_unavailable"};
  combat.energy -= costs[action];
  let notice = "", effect = "";
  if (action === "heal") {
    const item = (Number(snapshot.inventory.medkit)||0)>0 ? "medkit" : "bandage";
    const base = item === "medkit" ? 35 : 20;
    const amount = Math.round(base*(1+combatSkillBonus(snapshot,"heal")/100))*((snapshot.playerClass||"scout")==="medic"?1.2:1);
    const restored = Math.min(Math.round(amount),maxHp-snapshot.health);
    snapshot.health += restored; snapshot.inventory[item]--; notice = "Восстановлено "+restored+" HP.";
  } else if (action === "quickstep") { combat.guaranteedDodge = true; notice = "Идеальное уклонение подготовлено."; }
  else if (action === "surge") { combat.nextDamageBoost = 1.5; notice = "Боевой настрой активирован."; }
  else if (action === "defend") { combat.defending = true; combat.playerArmor = {turns:2,reduction:.35}; notice = "Защитная стойка: урон снижен на две атаки."; }
  else if(action==="artifact"){
    const moveBoost=Number(combat.nextDamageBoost)||1,guard=combat.enemyGuard?.72:1;
    combat.nextDamageBoost=0;combat.enemyGuard=0;
    if(equippedArtifact.rarity==="rare"){
      const damage=Math.max(2,Math.round((stats.strength*2.3+randomFloat()*4)*moveBoost*guard));
      combat.hp=Math.max(0,combat.hp-damage);notice="💠 Импульсный удар наносит "+damage+" урона!";effect="artifact";
    }else if(equippedArtifact.rarity==="epic"){
      combat.artifactShield=true;notice="🛡️ Фазовый щит готов полностью поглотить следующую атаку.";effect="artifact";
    }else{
      const damage=Math.max(3,Math.round((stats.strength*2.9+randomFloat()*6)*moveBoost*guard)),healed=Math.min(Math.ceil(maxHp*.17),maxHp-snapshot.health);
      combat.hp=Math.max(0,combat.hp-damage);snapshot.health+=healed;
      notice="🌌 Сингулярный разлом: "+damage+" урона и +"+healed+" HP.";effect="artifact";
    }
  } else {
    const moveBoost = Number(combat.nextDamageBoost)||1; combat.nextDamageBoost = 0;
    const hitBase = action === "heavy" ? .78 : action === "power" ? .86 : .94;
    const hitChance = Math.max(.6,hitBase-Math.max(0,(Number(combat.agility)||5)-5)*.008);
    if (randomFloat() < hitChance) {
      const heavy = action === "heavy", power = action === "power";
      const equippedArtifact=(snapshot.artifacts||[]).find(a=>a&&a.uid===snapshot.equippedArtifact),artifactDamage=equippedArtifact?.passive==="combat"?1+Math.max(0,Number(equippedArtifact.passiveValue)||0)/100:1;
      let damage = Math.max(2,Math.round(stats.strength*(power?2.1:heavy?2.25:1)*moveBoost*artifactDamage*(1+combatSkillBonus(snapshot,"damage")/100)*(combat.enemyGuard?.72:1)+randomFloat()*4));
      combat.enemyGuard = 0;
      const gearEffects=stats.gearEffects||{};
      const critical = randomFloat() < Math.min(.6,(combatSkillBonus(snapshot,"crit")+Number(gearEffects.critChance||0))/100);
      if (critical) damage = Math.round(damage*(1.5+(combatSkillBonus(snapshot,"critDamage")+Number(gearEffects.critDamage||0))/100));
      combat.hp = Math.max(0,combat.hp-damage);
      let extra = "";
      if (power && randomFloat()<.18) {
        if(randomFloat()>=(Number(combat.statusResistances?.stun)||0)){combat.enemyStatuses=combat.enemyStatuses||{};combat.enemyStatuses.stun={turns:1,damage:0};extra=" · ОГЛУШЕНИЕ";}
        else extra=" · ПРОТИВНИК СОПРОТИВЛЯЕТСЯ ОГЛУШЕНИЮ";
      }
      else if ((heavy||critical) && randomFloat()<(critical?.55:.45)) {
        if(randomFloat()>=(Number(combat.statusResistances?.bleed)||0)){combat.enemyStatuses=combat.enemyStatuses||{};combat.enemyStatuses.bleed={turns:2,damage:Math.max(2,Math.round(damage*.08))};extra=" · КРОВОТЕЧЕНИЕ";}
        else extra=" · ПРОТИВНИК СОПРОТИВЛЯЕТСЯ КРОВОТЕЧЕНИЮ";
      }
      if (randomFloat()<Math.min(.55,(combatSkillBonus(snapshot,"double")+Number((stats.gearEffects||{}).doubleChance||0))/100)) { const second=Math.max(1,Math.round(damage*.65)); combat.hp=Math.max(0,combat.hp-second); damage+=second; extra+=" · ДВОЙНОЙ УДАР"; }
      notice = (power?"Разрывной выпад":heavy?"Сильный удар":"Обычная атака")+": "+damage+" урона"+(critical?" · КРИТ!":"")+extra+".";
      effect = critical?"critical":extra?"double":"hit";
    } else { notice="Атака промахнулась."; effect="miss"; }
  }
  const enemyTick = tickServerStatuses(combat,"enemy");
  if (enemyTick>0) { combat.hp=Math.max(0,combat.hp-enemyTick); notice+=" Эффекты наносят врагу "+enemyTick+" урона."; }
  if(combat.boss&&combat.hp>0){
    const ratio=combat.hp/combat.maxHp,nextPhase=ratio<=.3?3:ratio<=.65?2:1;
    if(nextPhase>(Number(combat.phase)||1)){
      combat.phase=nextPhase;const boss=SERVER_BOSSES[regionId];
      combat.skill=boss.moves[nextPhase-2];
      combat.attack=Math.round((combat.baseAttack||combat.attack)*(nextPhase===2?1.22:1.48));
      notice+=" ⚠️ ФАЗА "+nextPhase+": "+boss.phases[nextPhase-1]+"! Босс усилился.";effect="enemy-special";
    }
  }
  if (combat.hp<=0) {
    combat.hp=0; combat.defeated=true; effect="win";
    if(combat.boss){
      const boss=SERVER_BOSSES[regionId],equipped=(snapshot.artifacts||[]).find(a=>a&&a.uid===snapshot.equippedArtifact),passive=equipped?.passive,value=Math.max(0,Number(equipped?.passiveValue)||0);
      const gearEffects=stats.gearEffects||{};let xp=Math.round(100+(SERVER_REGION_DIFFICULTY[regionId]||1)*25),coins=Math.round((80+(SERVER_REGION_DIFFICULTY[regionId]||1)*35)*(1+Number(gearEffects.coinBonus||0)/100));
      if(randomFloat()<Math.min(.25,Number(gearEffects.doubleReward||0)/100))coins*=2;
      if(passive==="xp")xp=Math.round(xp*(1+value/100));
      if(passive==="coins"){coins=Math.round(coins*(1+value/100));if(randomFloat()<value/100)coins*=2;}
      xp=Math.round(xp*(1+combatSkillBonus(snapshot,"xp")/100)*(snapshot.shelterStaffStories?.quartermaster?.choice==="reserve"?1.05:1));
      coins=Math.round(coins*(1+combatSkillBonus(snapshot,"coins")/100));
      const artifact=createServerBossArtifact(snapshot,regionId);snapshot.artifacts.push(artifact);
      snapshot.bossesDefeated=(Number(snapshot.bossesDefeated)||0)+1;
      addServerXp(snapshot,xp);snapshot.credits=(Number(snapshot.credits)||0)+coins;
      const regen=Math.min(maxHp-snapshot.health,Math.floor(maxHp*combatSkillBonus(snapshot,"regen")/100));
      if(regen>0)snapshot.health+=regen;
      snapshot.runs=(Number(snapshot.runs)||0)+1;
      combat.reward={xp,coins,artifact,regen};
      snapshot.log=Array.isArray(snapshot.log)?snapshot.log:[];
      snapshot.log.unshift("Победа над боссом "+combat.name+" — "+artifact.name+" ("+({common:"Обычный",uncommon:"Необычный",rare:"Редкий",epic:"Эпический",legendary:"Легендарный"}[artifact.rarity])+")");
      if(combat.worldBoss===true){ensureServerWorldOps(snapshot);const contract=snapshot.worldOps.contracts[regionId];if(contract.runs>=2&&!contract.bossDone)contract.bossDone=true;}
      advanceServerStory(snapshot,regionId,combat.taskIndex);
      snapshot.log=snapshot.log.slice(0,6);
      return {ok:true,action,combat,snapshot,notice:"Босс повержен: +"+xp+" XP, +"+coins+" ₡. Получен артефакт «"+artifact.name+"».",effect};
    }
    const rarity=SERVER_RARITY_MULT[combat.rarity]||1, difficulty=SERVER_REGION_DIFFICULTY[regionId]||1;
    const gearEffects=stats.gearEffects||{};
    const xp=Math.round((18+difficulty*5)*rarity*(1+combatSkillBonus(snapshot,"xp")/100));
    let coins=Math.round((8+difficulty*5)*rarity*(1+combatSkillBonus(snapshot,"coins")/100+Number(gearEffects.coinBonus||0)/100));
    if(randomFloat()<Math.min(.25,Number(gearEffects.doubleReward||0)/100))coins*=2;
    const pool=SERVER_LOOT[regionId]?.[combat.rarity]||SERVER_LOOT[regionId]?.common||["scrap"];
    const drop=pool[randomInt(pool.length)], qty=["epic","legendary"].includes(combat.rarity)?2:1;
    snapshot.credits=(Number(snapshot.credits)||0)+coins;
    snapshot.inventory=snapshot.inventory||{}; snapshot.inventory[drop]=(Number(snapshot.inventory[drop])||0)+qty;
    if (randomFloat()<Math.min(.85,({common:0,uncommon:.08,rare:.18,epic:.3,legendary:.45}[combat.rarity]||0)+(combatSkillBonus(snapshot,"loot")+Number(gearEffects.lootChance||0))/100)) {
      const extra=pool[randomInt(pool.length)]; snapshot.inventory[extra]=(Number(snapshot.inventory[extra])||0)+1;
      combat.reward={xp,coins,drop,qty,extra};
    } else combat.reward={xp,coins,drop,qty};
    addServerXp(snapshot,xp);
    const regen=Math.min(maxHp-snapshot.health,Math.floor(maxHp*combatSkillBonus(snapshot,"regen")/100));
    if(regen>0)snapshot.health+=regen;
    combat.reward.regen=regen;
    snapshot.runs=(Number(snapshot.runs)||0)+1;
    advanceServerStory(snapshot,regionId,Number.isInteger(combat.taskIndex)?combat.taskIndex:0);
    advanceServerWorldContract(snapshot,regionId);
    const staff=snapshot.shelterStaff||{},progress=snapshot.shelterStaffProgress||(snapshot.shelterStaffProgress={});
    for(const id of ["engineer","quartermaster","scout"]){
      if(id==="engineer"&&regionId!=="factory")continue;
      if(!staff[id])continue;
      const rankState=progress[id]||(progress[id]={progress:0,rank:0});
      if((Number(rankState.rank)||0)<3){
        rankState.progress=(Number(rankState.progress)||0)+1;
        if(rankState.progress>=3){rankState.progress-=3;rankState.rank=Math.min(3,(Number(rankState.rank)||0)+1);}
      }
    }
    snapshot.log=Array.isArray(snapshot.log)?snapshot.log:[];
    snapshot.log.unshift(combat.name+": противник повержен — +"+coins+" ₡, +"+xp+" XP.");
    snapshot.log=snapshot.log.slice(0,6);
    return {ok:true,action,combat,snapshot,notice:"Победа: +"+xp+" XP, +"+coins+" ₡.",effect};
  }
  const pendingStatusBeforeEnemyMove=combat.pendingPlayerStatus;
  const special = SERVER_ENEMY_MOVES[combat.skill];
  let enemyMult=1,pierce=0,specialNotice="";
  if (special && ((Number(combat.turns)||0)+1)%3===0) {
    if (special.heal) { const restored=Math.min(Math.max(3,Math.round(combat.maxHp*special.heal)),combat.maxHp-combat.hp);combat.hp+=restored;combat.enemyGuard=special.guard?1:0;specialNotice="Враг восстанавливает "+restored+" HP."; }
    else { enemyMult=special.mult||1;pierce=special.pierce||0;if(special.poison){combat.pendingPlayerStatus={type:"poison",turns:3,damage:Math.max(2,Math.round(stats.strength*.12))};}if(special.bleed){combat.pendingPlayerStatus={type:"bleed",turns:2,damage:Math.max(2,Math.round(stats.strength*.1))};}specialNotice="Противник применяет особую атаку!"; }
  }
  const playerTick=tickServerStatuses(combat,"player");
  if(playerTick>0)snapshot.health=Math.max(0,snapshot.health-incomingCombatDamage(playerTick,snapshot));
  const stunned=!!combat.enemyStatuses?.stun?.turns;
  if(snapshot.health<=0) { /* periodic effects already ended the turn */ }
  else if(stunned){combat.enemyStatuses.stun.turns--;if(combat.enemyStatuses.stun.turns<=0)delete combat.enemyStatuses.stun;notice+=" Противник оглушён и пропускает ход.";}
  else {
    const dodge=Math.min(.65,stats.agility*.012+combatSkillBonus(snapshot,"dodge")/100), guaranteed=!!combat.guaranteedDodge;
    combat.guaranteedDodge=false;
    if(guaranteed||randomFloat()<=dodge){if(combat.pendingPlayerStatus!==pendingStatusBeforeEnemyMove)combat.pendingPlayerStatus=null;notice+=" Уклонение от атаки.";}
    else {
      const armorMultiplier=combat.playerArmor?.turns>0?1-(combat.playerArmor.reduction||.35):1;
      if(combat.artifactShield){
        combat.artifactShield=false;combat.pendingPlayerStatus=null;
        notice+=" Фазовый щит полностью поглощает атаку и её побочные эффекты.";
      }else{
        const damage=combatEnemyDamage(combat.attack,stats.defense,pierce,enemyMult,armorMultiplier,snapshot);
        snapshot.health=Math.max(0,snapshot.health-damage);
        if(combat.pendingPlayerStatus){combat.playerStatuses=combat.playerStatuses||{};combat.playerStatuses[combat.pendingPlayerStatus.type]=combat.pendingPlayerStatus;combat.pendingPlayerStatus=null;}
        const skillCounter=Math.round(damage*combatSkillBonus(snapshot,"counter")/100);
        const gearCounterChance=Math.min(.5,Math.max(0,Number((stats.gearEffects||{}).counterChance)||0)/100);
        const gearCounter=gearCounterChance>0&&randomFloat()<gearCounterChance?Math.max(1,Math.round(stats.strength*.55)):0;
        const counter=skillCounter+gearCounter;
        if(counter>0)combat.hp=Math.max(1,combat.hp-counter);
        notice+=" Противник наносит "+damage+" урона."+(counter?" Ответный импульс: "+counter+(gearCounter?" · контратака комплекта":"")+".":"");
      }
    }
    if(combat.playerArmor?.turns>0)combat.playerArmor.turns--;
    combat.defending=false;
  }
  if(snapshot.health<=0){combat.lost=true;snapshot.health=1;notice+=" Поражение. Пришлось отступить.";}
  else {combat.energy=Math.min(combat.maxEnergy,combat.energy+2);combat.turns=(Number(combat.turns)||0)+1;}
  return {ok:true,action,combat,snapshot,notice:notice+(specialNotice?" "+specialNotice:""),effect};
}

function serverEventTalent(snapshot,type){
 const levels=snapshot.skills||{};
 const map={coins:{fortune:4},xp:{explorer:5},loot:{tracker:3,scavenger:4},regen:{regeneration:2}};
 return Object.entries(map[type]||{}).reduce((sum,[id,value])=>sum+Math.max(0,Math.min(20,Number(levels[id])||0))*value,0);
}


function resolveServerStoryAction(snapshot,action,choiceId){
 const story=snapshot.story||(snapshot.story={chapter:1,step:0,clues:[],choice:null,decisions:{},decisionIds:{},rewardsClaimed:[],completed:false,rewardClaimed:false});
 story.decisions=story.decisions&&typeof story.decisions==='object'?story.decisions:{};
 story.decisionIds=story.decisionIds&&typeof story.decisionIds==='object'?story.decisionIds:{};
 if(action==='briefing'){
  if(story.completed||story.chapter<1||story.chapter>4||story.step!==0)return {error:'story_briefing_unavailable'};
  story.step=1;
  snapshot.log=Array.isArray(snapshot.log)?snapshot.log:[];
  snapshot.log.unshift('Начата глава '+story.chapter+' — '+SERVER_STORY_CHAPTERS[story.chapter-1].name);
 }else if(action==='choice'){
  if(story.completed||story.chapter<1||story.chapter>4||story.step!==4)return {error:'story_choice_unavailable'};
  const chapter=SERVER_STORY_CHAPTERS[story.chapter-1];
  const pick=chapter.choices.find(item=>item[0]===choiceId);
  if(!pick)return {error:'invalid_story_choice'};
  story.decisions[story.chapter]=pick[1];story.decisionIds[story.chapter]=choiceId;story.choice=choiceId;
  snapshot.log=Array.isArray(snapshot.log)?snapshot.log:[];
  snapshot.log.unshift('Сюжетное решение · Глава '+story.chapter+': '+pick[1]);
  if(story.chapter===4){story.finalEnding=choiceId;story.completed=true;story.chapter=5;story.step=0;snapshot.log.unshift('Кампания «Последний сигнал» завершена.');}
  else{story.chapter++;story.step=0;story.choice=null;snapshot.log.unshift('Открыта новая глава: '+SERVER_STORY_CHAPTERS[story.chapter-1].name);}
 }else return {error:'invalid_story_action'};
 snapshot.log=snapshot.log.slice(0,6);
 return {ok:true,story};
}

function advanceServerStory(snapshot,regionId,taskIndex){
 const st=snapshot.story||(snapshot.story={chapter:1,step:0,clues:[],choice:null,decisions:{},rewardsClaimed:[],completed:false,rewardClaimed:false});
 if(st.completed||!Number.isInteger(st.chapter)||st.chapter<1||st.chapter>4||st.step<1||st.step>3)return;
 const chapter=SERVER_STORY_CHAPTERS[st.chapter-1],indices=chapter.taskIndices||[0,1,2];
 if(regionId!==chapter.region||taskIndex!==indices[st.step-1])return;
 const clue=chapter.missions[st.step-1][3];st.clues=Array.isArray(st.clues)?st.clues:[];st.clues.push(clue);st.step++;
 const log=Array.isArray(snapshot.log)?snapshot.log:(snapshot.log=[]);
 log.unshift("Сюжетная улика: "+clue);
 if(st.step===4&&!st.rewardsClaimed.includes(st.chapter)){
  const coins=80+(st.chapter-1)*45,xp=60+(st.chapter-1)*35;
  st.rewardsClaimed.push(st.chapter);if(st.chapter===1)st.rewardClaimed=true;
  snapshot.credits=(Number(snapshot.credits)||0)+coins;addServerXp(snapshot,xp);
  log.unshift("Награда главы "+st.chapter+": +"+coins+" ₡ и +"+xp+" XP.");
 }
 snapshot.log=log.slice(0,6);
}

function resolveServerEvent(snapshot,run,choiceId){
 const event=run.event,region=SERVER_EVENT_REGION[run.region_id];
 if(!event||!region)return {error:"event_state_missing"};
 const choices=SERVER_EVENT_CHOICES[run.region_id]?.[event.rarity]||[];
 const choice=choices.find(x=>x[0]===choiceId);
 if(!choice)return {error:"invalid_event_choice"};
 const safe=["careful","bypass","scan","stabilize"].includes(choiceId);
 const rarity=event.rarity,mult=SERVER_EVENT_RARITY_MULT[rarity]||1;
 const guaranteedTable={station:[["cell",1],["circuit",1],["scrap",2],["medkit",1],["fabric",2],["subwayCopper",1],["transitToken",1],["signalCrystal",1]],market:[["fabric",2],["scrap",2],["circuit",1],["medkit",1],["cell",1],["marketSpice",2],["synthFiber",1],["holoChip",1]],park:[["herb",2],["water",2],["seed",1],["herb",3],["seed",2],["wildMushroom",2],["resin",1],["bioSample",1]],factory:[["scrap",3],["circuit",2],["cell",2],["alloy",1],["core",1],["steelBearing",2],["ceramicPlate",1],["servoMotor",1]]};
 const guaranteed=(guaranteedTable[run.region_id]||guaranteedTable.station)[run.task_index]||guaranteedTable[run.region_id][0];
 const inventory=snapshot.inventory||(snapshot.inventory={}),shelter=snapshot.shelter||{},staff=snapshot.shelterStaff||{},progress=snapshot.shelterStaffProgress||{},stories=snapshot.shelterStaffStories||{};
 const equipped=(snapshot.artifacts||[]).find(a=>a&&a.uid===snapshot.equippedArtifact),passive=equipped?.passive,artifactBonus=Math.max(0,Number(equipped?.passiveValue)||0);
 const rank=id=>Math.max(0,Math.min(3,Number(progress[id]?.rank)||0));
 const qStory=stories.quartermaster?.choice==='broker',sStory=stories.scout?.choice==='cache';
 const storyFactor=serverStoryRegionFactor(snapshot,run.region_id);
 let coins=Math.round((region.coins[0]+randomFloat()*(region.coins[1]-region.coins[0]))*storyFactor.reward*mult*.82*(passive==='coins'?1+artifactBonus/100:1)*(1+serverEventTalent(snapshot,'coins')/100)*(1+(Number(shelter.generator)||0)*.08)*(staff.quartermaster?1.08+rank('quartermaster')*.02+(qStory ? 0.05 : 0):1));
 let xp=Math.round((region.xp[0]+randomFloat()*(region.xp[1]-region.xp[0]))*storyFactor.reward*mult*.8*(passive==='xp'?1+artifactBonus/100:1)*(1+serverEventTalent(snapshot,'xp')/100));
 let damage=Math.round(region.risk*storyFactor.risk*(rarity==='legendary'?.75:rarity==='epic'?.5:rarity==='rare'?.35:.2));
 damage=Math.round(damage*(1-(Number(shelter.radio)||0)*.08));
 if(safe){damage=Math.floor(damage*.35);coins=Math.round(coins*.85);xp=Math.round(xp*1.05);}else{coins=Math.round(coins*1.12);damage=Math.round(damage*1.25);}
 const worldBonus=Math.max(-.08,Math.min(.16,(Number(run.world?.event_loot_bonus)||0)+(50-(Number(run.world?.salvage_pressure)||50))/1000));
 coins=Math.max(1,Math.round(coins*(1+worldBonus)));xp=Math.max(1,Math.round(xp*(1+worldBonus*.5)));
 const guaranteedQty=Math.max(1,guaranteed[1]+({common:0,uncommon:0,rare:1,epic:1,legendary:2}[rarity]||0));
 inventory[guaranteed[0]]=(Number(inventory[guaranteed[0]])||0)+guaranteedQty;
 let drop=null;
 const chance={common:.35,uncommon:.55,rare:.78,epic:.94,legendary:1}[rarity]||.35;
 const scoutBonus=staff.scout ? 0.08+rank('scout')*.02+(sStory ? 0.05 : 0) : 0;
 if(randomFloat()<Math.min(.99,chance+(passive==='resources'?artifactBonus/100:0)+serverEventTalent(snapshot,'loot')/100+(staff.scout?scoutBonus:0))){
  const pool=SERVER_LOOT[run.region_id]?.[rarity]||SERVER_LOOT[run.region_id]?.common||["scrap"];drop=pool[randomInt(pool.length)];inventory[drop]=(Number(inventory[drop])||0)+1;
 }
 let gearDrop=null;
 const gearChance=Math.min(.5,({common:.12,uncommon:.17,rare:.23,epic:.30,legendary:.38}[rarity]||.12)+(Number(shelter.workshop)||0)*.04+(stories.scout?.choice==='cartography' ? 0.05 : 0));
 if(randomFloat()<gearChance){
  const tiers=["common","uncommon","rare","epic","legendary"],idx=tiers.indexOf(rarity),available=tiers.slice(0,Math.max(1,idx+1)),weights=available.map((_,i)=>(i+1)**2);
  let roll=randomFloat()*weights.reduce((a,b)=>a+b,0),picked=available[0];for(let i=0;i<available.length;i++){roll-=weights[i];if(roll<=0){picked=available[i];break;}}
  const slots=["head","body","legs","feet","hands","back"],slot=slots[randomInt(slots.length)],variant=randomInt(3);
  gearDrop="gear_"+run.region_id+"_"+slot+"_"+picked+"_"+(variant+1);inventory[gearDrop]=(Number(inventory[gearDrop])||0)+1;
 }
 if(passive==='coins'&&randomFloat()<artifactBonus/100)coins*=2;
 damage=incomingCombatDamage(damage,snapshot);
 if(snapshot.playerClass==='scout'){if(randomFloat()<.18)coins+=5;if(!drop&&randomFloat()<.12){const pool=SERVER_LOOT[run.region_id]?.[rarity]||SERVER_LOOT[run.region_id]?.common;drop=pool[randomInt(pool.length)];inventory[drop]=(Number(inventory[drop])||0)+1;}}
 if(snapshot.playerClass==='engineer'&&randomFloat()<.25&&!drop){drop='scrap';inventory.scrap=(Number(inventory.scrap)||0)+1;}
 if(staff.engineer&&randomFloat()<.10+rank('engineer')*.05+(stories.engineer?.choice==='salvage' ? 0.05 : 0)&&!drop){drop='scrap';inventory.scrap=(Number(inventory.scrap)||0)+1;}
 if(run.region_id==='factory'&&stories.engineer?.choice==='precision'&&randomFloat()<.05)inventory.circuit=(Number(inventory.circuit)||0)+1;
 const maxHp=combatMaxHealth(snapshot,combatPlayerStats(snapshot));
 snapshot.health=Math.max(1,Math.min(maxHp,Number(snapshot.health)||1)-damage);
 const regen=Math.min(maxHp-snapshot.health,Math.floor(maxHp*serverEventTalent(snapshot,'regen')/100));if(regen>0)snapshot.health+=regen;
 snapshot.credits=(Number(snapshot.credits)||0)+coins;addServerXp(snapshot,xp);snapshot.runs=(Number(snapshot.runs)||0)+1;advanceServerStory(snapshot,run.region_id,run.task_index);advanceServerWorldContract(snapshot,run.region_id);
 const staffIds=['engineer','quartermaster','scout'];for(const id of staffIds){if(id==='engineer'&&run.region_id!=='factory')continue;if(!staff[id])continue;const p=progress[id]||(progress[id]={progress:0,rank:0});if((Number(p.rank)||0)<3){p.progress=(Number(p.progress)||0)+1;if(p.progress>=3){p.progress-=3;p.rank=Math.min(3,(Number(p.rank)||0)+1);}}}
 const log=(snapshot.log||[]);log.unshift(region.name+': '+event.title+' ('+rarity+') — +'+coins+' ₡, +'+xp+' XP, '+guaranteed[0]+' ×'+guaranteedQty);snapshot.log=log.slice(0,6);
 return {coins,xp,damage,regen,guaranteedItem:guaranteed[0],guaranteedQty,drop,gearDrop,choice:choiceId};
}

async function handle(request, env) {
  const url = new URL(request.url);
  if (request.method === "OPTIONS") return new Response(null, { status: 204 });
  if (url.pathname === "/api/health" && request.method === "GET") return response({ ok: true, service: "vek-games-online", apiVersion: 1 });
  if(url.pathname==="/api/world/presence"&&request.method==="POST"){
    const playerId=await requirePlayer(request,env);if(!playerId)return response({error:"unauthorized"},401);
    const now=Math.floor(Date.now()/1000);
    await env.DB.prepare("UPDATE players SET updated_at=CASE WHEN updated_at < ? THEN ? ELSE updated_at END WHERE telegram_id=?").bind(now-30,now,playerId).run();
    const online=await env.DB.prepare("SELECT COUNT(*) AS online_count FROM players WHERE updated_at >= ?").bind(now-90).first();
    return response({ok:true,onlineCount:Math.max(0,Number(online?.online_count)||0),lastSeenAt:now});
  }
  if(url.pathname==="/api/world/state"&&request.method==="GET"){
    const playerId=await requirePlayer(request,env);if(!playerId)return response({error:"unauthorized"},401);
    const now=Math.floor(Date.now()/1000),regions=await ensureWorldState(env,now);
    const online=await env.DB.prepare("SELECT COUNT(*) AS online_count FROM players WHERE updated_at >= ?").bind(now-90).first();
    const activeRows=await env.DB.prepare("SELECT region_id,COUNT(DISTINCT player_id) AS active_count FROM (SELECT player_id,region_id FROM expedition_runs WHERE status='active' UNION ALL SELECT sm.player_id,se.region_id FROM squad_expedition_members sm JOIN squad_expeditions se ON se.id=sm.run_id WHERE se.status='active') GROUP BY region_id").all();
    const activeByRegion=Object.fromEntries((activeRows.results||[]).map(row=>[row.region_id,Math.max(0,Number(row.active_count)||0)]));
    const contributionRows=await env.DB.prepare("SELECT region_id,player_id,public_id,first_name,actions,influence,contribution_rank FROM (SELECT h.region_id,h.player_id,p.public_id,p.first_name,MAX(0,SUM(h.stability_delta-h.threat_delta-h.salvage_delta)) AS influence,SUM(CASE WHEN h.stability_delta-h.threat_delta-h.salvage_delta>0 THEN 1 ELSE 0 END) AS actions,ROW_NUMBER() OVER (PARTITION BY h.region_id ORDER BY SUM(h.stability_delta-h.threat_delta-h.salvage_delta) DESC,SUM(CASE WHEN h.stability_delta-h.threat_delta-h.salvage_delta>0 THEN 1 ELSE 0 END) DESC,p.public_id ASC) AS contribution_rank FROM world_region_history h JOIN players p ON p.telegram_id=h.player_id JOIN world_regions wr ON wr.region_id=h.region_id WHERE h.created_at>=wr.event_started_at AND h.created_at<wr.event_expires_at GROUP BY h.region_id,h.player_id HAVING SUM(h.stability_delta-h.threat_delta-h.salvage_delta)>0) WHERE contribution_rank<=3 OR player_id=? ORDER BY region_id,contribution_rank").bind(playerId).all();
    const contributionsByRegion={},myContributionsByRegion={};
    for(const row of contributionRows.results||[]){
      const contributor={publicId:typeof row.public_id==="string"?row.public_id.slice(0,24):"",firstName:typeof row.first_name==="string"&&row.first_name.trim()?row.first_name.trim().slice(0,32):"Выживший",actions:Math.max(0,Number(row.actions)||0),influence:Math.max(0,Number(row.influence)||0),rank:Math.max(1,Number(row.contribution_rank)||1)};
      if(contributor.rank<=3){if(!contributionsByRegion[row.region_id])contributionsByRegion[row.region_id]=[];contributionsByRegion[row.region_id].push(contributor);}
      if(String(row.player_id)===String(playerId))myContributionsByRegion[row.region_id]={rank:contributor.rank,actions:contributor.actions,influence:contributor.influence};
    }
    const populatedRegions=regions.map(region=>({...region,active_players:activeByRegion[region.region_id]||0,top_contributors:contributionsByRegion[region.region_id]||[],my_contribution:myContributionsByRegion[region.region_id]||null}));
    return response({ok:true,cycleSeconds:21600,regions:populatedRegions,onlineCount:Math.max(0,Number(online?.online_count)||0),updatedAt:now});
  }

  if(url.pathname==="/api/world/contracts/claim"&&request.method==="POST"){
    const playerId=await requirePlayer(request,env);if(!playerId)return response({error:"unauthorized"},401);
    let body;try{body=await request.json();}catch{return response({error:"invalid_json"},400);}
    const regionId=typeof body.regionId==="string"?body.regionId:"",expectedRevision=body.expectedRevision;
    if(!Object.prototype.hasOwnProperty.call(WORLD_REGION_DEFAULTS,regionId)||!Number.isSafeInteger(expectedRevision)||expectedRevision<1)return response({error:"invalid_world_contract_claim"},400);
    const saved=await env.DB.prepare("SELECT schema_version,revision,snapshot_json FROM player_saves WHERE player_id=?").bind(playerId).first();
    if(!saved)return response({error:"player_save_unavailable"},404);
    if(Number(saved.revision)!==expectedRevision)return response({error:"cloud_save_conflict",revision:Number(saved.revision)},409);
    let snapshot;try{snapshot=JSON.parse(saved.snapshot_json);}catch{return response({error:"save_corrupt"},409);}
    ensureServerWorldOps(snapshot);
    if(snapshot.story?.completed!==true)return response({error:"world_contract_campaign_incomplete"},409);
    const contract=snapshot.worldOps.contracts[regionId];
    if(contract.runs<2||!contract.bossDone)return response({error:"world_contract_not_complete"},409);
    if(contract.cycle>=1000000)return response({error:"world_contract_cycle_limit"},409);
    const itemId={station:"signalCrystal",market:"holoChip",park:"bioSample",factory:"core"}[regionId];
    const coins=150+contract.cycle*35,xp=95+contract.cycle*20;
    snapshot.credits=(Number(snapshot.credits)||0)+coins;addServerXp(snapshot,xp);
    snapshot.inventory=snapshot.inventory&&typeof snapshot.inventory==="object"&&!Array.isArray(snapshot.inventory)?snapshot.inventory:{};
    snapshot.inventory[itemId]=(Number(snapshot.inventory[itemId])||0)+1;
    const cycle=contract.cycle+1;contract.runs=0;contract.bossDone=false;contract.cycle=cycle;
    snapshot.log=Array.isArray(snapshot.log)?snapshot.log:[];
    snapshot.log.unshift("Директива закрыта: "+({station:"Эхо под землёй",market:"Контрабандный коридор",park:"Живой периметр",factory:"Последний энергоблок"}[regionId])+" · +"+coins+" ₡, +"+xp+" XP, "+itemId+".");
    snapshot.log=snapshot.log.slice(0,6);
    const now=Math.floor(Date.now()/1000),update=await updatePlayerSnapshotUnlocked(env,playerId,expectedRevision,snapshot,now);
    if(Number(update.meta?.changes||0)!==1)return response({error:update.lock||"cloud_save_conflict"},409);
    return response({ok:true,regionId,contract:{runs:0,bossDone:false,cycle},reward:{coins,xp,itemId,quantity:1},snapshot,cloudSave:{schemaVersion:Number(saved.schema_version)||1,revision:expectedRevision+1,updatedAt:now}});
  }

  if (url.pathname === "/api/auth/dev" && request.method === "POST") {
    const expectedOrigin = String(env.DEV_ORIGIN || "");
    const origin = request.headers.get("Origin") || "";
    if (env.DEV_MODE !== "true") return response({ error: "not_found" }, 404);
    if (!env.DB || !expectedOrigin || origin !== expectedOrigin) return response({ error: "dev_origin_required" }, 403);
    let body; try { body = await request.json(); } catch { return response({ error: "invalid_json" }, 400); }
    const developerId = String(body.developerId || "");
    if (!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(developerId)) {
      return response({ error: "invalid_dev_identity" }, 400);
    }
    const identity = developerId.replaceAll("-", "").toLowerCase();
    return response(await createTelegramSession({
      id: "dev-" + identity,
      username: "vek_dev_" + identity.slice(0, 10),
      firstName: "Разработчик"
    }, env));
  }

  if (url.pathname === "/api/auth/telegram" && request.method === "POST") {
    if (!env.DB || !env.BOT_TOKEN) return response({ error: "server_not_configured" }, 503);
    let body; try { body = await request.json(); } catch { return response({ error: "invalid_json" }, 400); }
    let user; try { user = await verifyTelegramInitData(body.initData, env.BOT_TOKEN); } catch (error) { return response({ error: error.message || "telegram_auth_failed" }, 401); }
    return response(await createTelegramSession(user, env));
  }
  if (url.pathname === "/api/auth/telegram-widget" && request.method === "POST") {
    if (!env.DB || !env.BOT_TOKEN) return response({ error: "server_not_configured" }, 503);
    let body; try { body = await request.json(); } catch { return response({ error: "invalid_json" }, 400); }
    let user; try { user = await verifyTelegramLoginWidget(body, env.BOT_TOKEN); } catch (error) { return response({ error: error.message || "telegram_auth_failed" }, 401); }
    return response(await createTelegramSession(user, env));
  }

  if (url.pathname === "/api/player/profile" && request.method === "GET") {
    const viewerId=await requirePlayer(request,env);
    if(!viewerId)return response({error:"unauthorized"},401);
    const publicId=String(url.searchParams.get("publicId")||"").trim().toLowerCase();
    if(!/^[a-f0-9]{12}$/.test(publicId))return response({error:"invalid_public_id"},400);
    const row=await env.DB.prepare("SELECT p.public_id,p.first_name,p.username,s.snapshot_json FROM players p JOIN player_saves s ON s.player_id=p.telegram_id WHERE p.public_id=?").bind(publicId).first();
    if(!row)return response({error:"player_not_found"},404);
    let snapshot;try{snapshot=JSON.parse(row.snapshot_json||"{}");}catch{return response({error:"profile_corrupt"},409);}
    const stats=combatPlayerStats(snapshot),artifact=(snapshot.artifacts||[]).find(a=>a&&a.uid===snapshot.equippedArtifact)||null;
    const rating=await env.DB.prepare("SELECT wins,losses,played,rating FROM pvp_ratings WHERE player_id=(SELECT telegram_id FROM players WHERE public_id=?)").bind(publicId).first();
    const gear=Object.entries(snapshot.equipment||{}).filter(([,id])=>typeof id==="string"&&id).map(([slot,id])=>({slot,itemId:id}));
    const classNames={scout:"Разведчик",soldier:"Боец",engineer:"Инженер",medic:"Медик"};
    const rarityScore={common:0,uncommon:4,rare:10,epic:18,legendary:30};
    const power=Math.max(1,Math.round(stats.strength*5+stats.defense*4+stats.agility*3+stats.health*.5+(Number(snapshot.level)||1)*10+(rarityScore[artifact?.rarity]||0)));
    return response({ok:true,profile:{publicId:row.public_id,firstName:row.first_name||row.username||"Выживший",level:Math.max(1,Number(snapshot.level)||1),playerClass:snapshot.playerClass||"scout",className:classNames[snapshot.playerClass]||"Выживший",power,stats:{strength:stats.strength,defense:stats.defense,agility:stats.agility,health:stats.health},gear,artifact:artifact?{name:artifact.name||"Артефакт",rarity:artifact.rarity||"common",icon:artifact.icon||"✦",bonus:artifact.bonus||{}}:null,duels:{wins:Number(rating?.wins)||0,losses:Number(rating?.losses)||0,played:Number(rating?.played)||0,rating:Number(rating?.rating)||1000}}});
  }

  if (url.pathname === "/api/social/overview" && request.method === "GET") {
    const playerId = await requirePlayer(request, env);
    if (!playerId) return response({ error: "unauthorized" }, 401);
    const me = await env.DB.prepare("SELECT public_id FROM players WHERE telegram_id = ?").bind(playerId).first();
    if (!me?.public_id) return response({ error: "social_profile_unavailable" }, 503);
    const friends = (await env.DB.prepare("SELECT p.public_id,p.username,p.first_name,p.updated_at,s.snapshot_json FROM player_friends f JOIN players p ON p.telegram_id = CASE WHEN f.player_low = ? THEN f.player_high ELSE f.player_low END LEFT JOIN player_saves s ON s.player_id = p.telegram_id WHERE (f.player_low = ? OR f.player_high = ?) AND f.status = 'accepted' ORDER BY p.first_name LIMIT 100").bind(playerId,playerId,playerId).all()).results || [];
    const incoming = (await env.DB.prepare("SELECT p.public_id,p.username,p.first_name FROM player_friends f JOIN players p ON p.telegram_id = f.requested_by WHERE (f.player_low = ? OR f.player_high = ?) AND f.status = 'pending' AND f.requested_by <> ? ORDER BY f.created_at DESC LIMIT 50").bind(playerId,playerId,playerId).all()).results || [];
    const outgoing = (await env.DB.prepare("SELECT p.public_id,p.username,p.first_name FROM player_friends f JOIN players p ON p.telegram_id = CASE WHEN f.player_low = ? THEN f.player_high ELSE f.player_low END WHERE (f.player_low = ? OR f.player_high = ?) AND f.status = 'pending' AND f.requested_by = ? ORDER BY f.created_at DESC LIMIT 50").bind(playerId,playerId,playerId,playerId).all()).results || [];
    const publicSummary = row => {
      let snapshot = {}; try { snapshot = JSON.parse(row.snapshot_json || "{}"); } catch {}
      return { publicId:row.public_id,username:row.username || null,firstName:row.first_name || "Выживший",online:Number(row.updated_at)>=Math.floor(Date.now()/1000)-90,level:Math.max(1,Number(snapshot.level)||1),playerClass:typeof snapshot.playerClass==="string"?snapshot.playerClass:"scout",bossesDefeated:Math.max(0,Number(snapshot.bossesDefeated)||0) };
    };
    const contact = row => ({ publicId:row.public_id,username:row.username || null,firstName:row.first_name || "Выживший" });
    return response({ ok:true,profile:{publicId:me.public_id},friends:friends.map(publicSummary),incoming:incoming.map(contact),outgoing:outgoing.map(contact) });
  }

  if (url.pathname === "/api/social/friends/request" && request.method === "POST") {
    const playerId = await requirePlayer(request, env);
    if (!playerId) return response({ error: "unauthorized" }, 401);
    let body; try { body = await request.json(); } catch { return response({ error:"invalid_json" },400); }
    const publicId = String(body.publicId || "").trim().toLowerCase();
    if (!/^[a-f0-9]{12}$/.test(publicId)) return response({ error:"invalid_public_id" },400);
    const target = await env.DB.prepare("SELECT telegram_id FROM players WHERE public_id = ?").bind(publicId).first();
    if (!target) return response({ error:"player_not_found" },404);
    const targetId = String(target.telegram_id);
    if (targetId === playerId) return response({ error:"cannot_friend_self" },400);
    const playerLow = playerId < targetId ? playerId : targetId, playerHigh = playerId < targetId ? targetId : playerId;
    const relation = await env.DB.prepare("SELECT requested_by,status FROM player_friends WHERE player_low = ? AND player_high = ?").bind(playerLow,playerHigh).first();
    if (relation?.status === "accepted") return response({ error:"already_friends" },409);
    if (relation?.status === "pending") {
      if (relation.requested_by === playerId) return response({ error:"friend_request_pending" },409);
      const accepted = await env.DB.prepare("UPDATE player_friends SET status='accepted',updated_at=? WHERE player_low=? AND player_high=? AND status='pending' AND requested_by=?").bind(Math.floor(Date.now()/1000),playerLow,playerHigh,targetId).run();
      if (Number(accepted.meta?.changes||0)!==1) return response({ error:"friend_request_conflict" },409);
      return response({ ok:true,status:"accepted",publicId });
    }
    const pending = await env.DB.prepare("SELECT COUNT(*) AS total FROM player_friends WHERE requested_by = ? AND status = 'pending'").bind(playerId).first();
    if ((Number(pending?.total)||0) >= 20) return response({ error:"too_many_pending_requests" },429);
    const now = Math.floor(Date.now()/1000);
    const inserted = await env.DB.prepare("INSERT OR IGNORE INTO player_friends (player_low,player_high,requested_by,status,created_at,updated_at) VALUES (?,?,?,'pending',?,?)").bind(playerLow,playerHigh,playerId,now,now).run();
    if (Number(inserted.meta?.changes||0)!==1) return response({ error:"friend_request_conflict" },409);
    return response({ ok:true,status:"pending",publicId },201);
  }

  if (url.pathname === "/api/social/friends/respond" && request.method === "POST") {
    const playerId = await requirePlayer(request, env);
    if (!playerId) return response({ error: "unauthorized" }, 401);
    let body; try { body = await request.json(); } catch { return response({ error:"invalid_json" },400); }
    const publicId = String(body.publicId || "").trim().toLowerCase(), accept = body.accept;
    if (!/^[a-f0-9]{12}$/.test(publicId) || typeof accept !== "boolean") return response({ error:"invalid_friend_response" },400);
    const target = await env.DB.prepare("SELECT telegram_id FROM players WHERE public_id = ?").bind(publicId).first();
    if (!target) return response({ error:"player_not_found" },404);
    const targetId = String(target.telegram_id);
    if (targetId === playerId) return response({ error:"invalid_friend_response" },400);
    const playerLow = playerId < targetId ? playerId : targetId, playerHigh = playerId < targetId ? targetId : playerId;
    const relation = await env.DB.prepare("SELECT requested_by,status FROM player_friends WHERE player_low = ? AND player_high = ?").bind(playerLow,playerHigh).first();
    if (!relation || relation.status !== "pending" || relation.requested_by !== targetId) return response({ error:"incoming_request_not_found" },404);
    const now = Math.floor(Date.now()/1000);
    const changed = accept
      ? await env.DB.prepare("UPDATE player_friends SET status='accepted',updated_at=? WHERE player_low=? AND player_high=? AND status='pending' AND requested_by=?").bind(now,playerLow,playerHigh,targetId).run()
      : await env.DB.prepare("DELETE FROM player_friends WHERE player_low=? AND player_high=? AND status='pending' AND requested_by=?").bind(playerLow,playerHigh,targetId).run();
    if (Number(changed.meta?.changes||0)!==1) return response({ error:"friend_request_conflict" },409);
    return response({ ok:true,status:accept?"accepted":"declined",publicId });
  }

  // PvP duel lobby: friend-only challenges; combat remains server-authoritative.
  if (url.pathname === "/api/pvp/queue" && request.method === "GET") {
    const playerId=await requirePlayer(request,env);
    if(!playerId)return response({error:"unauthorized"},401);
    const now=Math.floor(Date.now()/1000);
    await env.DB.prepare("DELETE FROM pvp_duel_queue WHERE expires_at<=?").bind(now).run();
    await env.DB.prepare("UPDATE pvp_duels SET status='expired',updated_at=?,finished_at=? WHERE status='pending' AND created_at<=?").bind(now,now,now-600).run();
    const queued=await env.DB.prepare("SELECT rating,joined_at,expires_at FROM pvp_duel_queue WHERE player_id=? AND expires_at>?").bind(playerId,now).first();
    if(!queued)return response({ok:true,status:"idle",queue:null});
    const counts=await env.DB.prepare("SELECT COUNT(*) AS total,SUM(CASE WHEN joined_at<=? THEN 1 ELSE 0 END) AS position FROM pvp_duel_queue WHERE expires_at>?").bind(Number(queued.joined_at),now).first();
    return response({ok:true,status:"queued",queue:{rating:Number(queued.rating)||1000,joinedAt:Number(queued.joined_at),expiresAt:Number(queued.expires_at),count:Number(counts?.total)||0,position:Number(counts?.position)||1}});
  }

  if (url.pathname === "/api/pvp/queue/join" && request.method === "POST") {
    const playerId=await requirePlayer(request,env);
    if(!playerId)return response({error:"unauthorized"},401);
    let body;try{body=await request.json();}catch{return response({error:"invalid_json"},400);}
    const regionId=String(body.regionId||"station");
    if(!Object.prototype.hasOwnProperty.call(REGION_ENCOUNTERS,regionId))return response({error:"invalid_pvp_region"},400);
    const now=Math.floor(Date.now()/1000);
    await env.DB.prepare("DELETE FROM pvp_duel_queue WHERE expires_at<=?").bind(now).run();
    const busy=await env.DB.prepare("SELECT 1 AS busy WHERE EXISTS (SELECT 1 FROM expedition_runs WHERE player_id=? AND status='active') OR EXISTS (SELECT 1 FROM squad_expedition_members m JOIN squad_expeditions e ON e.id=m.run_id WHERE m.player_id=? AND e.status='active') OR EXISTS (SELECT 1 FROM pvp_duels WHERE status IN ('pending','active') AND (challenger_id=? OR challenged_id=?))").bind(playerId,playerId,playerId,playerId).first();
    if(busy)return response({error:"pvp_player_busy"},409);
    const ownSave=await env.DB.prepare("SELECT snapshot_json FROM player_saves WHERE player_id=?").bind(playerId).first();
    if(!ownSave)return response({error:"player_save_unavailable"},409);
    let ownSnapshot;try{ownSnapshot=JSON.parse(ownSave.snapshot_json);}catch{return response({error:"save_corrupt"},409);}
    if((Number(ownSnapshot.health)||0)<=0)return response({error:"player_down"},409);
    const ratingRow=await env.DB.prepare("SELECT rating FROM pvp_ratings WHERE player_id=?").bind(playerId).first();
    const rating=ratingRow?Math.max(0,Number(ratingRow.rating)||0):1000;
    await env.DB.prepare("INSERT INTO pvp_duel_queue (player_id,rating,joined_at,expires_at) VALUES (?,?,?,?) ON CONFLICT(player_id) DO UPDATE SET rating=excluded.rating,expires_at=excluded.expires_at").bind(playerId,rating,now,now+1800).run();
    const ownQueue=await env.DB.prepare("SELECT joined_at FROM pvp_duel_queue WHERE player_id=? AND expires_at>?").bind(playerId,now).first();
    const waited=Math.max(0,now-Number(ownQueue?.joined_at||now));
    const ratingWindow=Math.min(600,150+Math.floor(waited/20)*50);
    const candidate=await env.DB.prepare("SELECT q.player_id,q.rating,p.first_name,s.snapshot_json FROM pvp_duel_queue q JOIN players p ON p.telegram_id=q.player_id JOIN player_saves s ON s.player_id=q.player_id WHERE q.player_id<>? AND q.expires_at>? AND q.rating BETWEEN ? AND ? AND NOT EXISTS (SELECT 1 FROM pvp_duels d WHERE d.status IN ('pending','active') AND (d.challenger_id=q.player_id OR d.challenged_id=q.player_id)) AND NOT EXISTS (SELECT 1 FROM expedition_runs e WHERE e.player_id=q.player_id AND e.status='active') AND NOT EXISTS (SELECT 1 FROM squad_expedition_members m JOIN squad_expeditions e ON e.id=m.run_id WHERE m.player_id=q.player_id AND e.status='active') ORDER BY ABS(q.rating-?),q.joined_at LIMIT 1").bind(playerId,now,rating-ratingWindow,rating+ratingWindow,rating).first();
    if(!candidate){
      const count=await env.DB.prepare("SELECT COUNT(*) AS total FROM pvp_duel_queue WHERE expires_at>?").bind(now).first();
      return response({ok:true,status:"queued",rating,waitedSeconds:waited,ratingWindow,count:Number(count?.total)||1});
    }
    const candidateId=String(candidate.player_id);
    let candidateSnapshot;
    try{candidateSnapshot=JSON.parse(candidate.snapshot_json||"{}");}catch{
      await env.DB.prepare("DELETE FROM pvp_duel_queue WHERE player_id=?").bind(candidateId).run();
      return response({ok:true,status:"queued",rating,waitedSeconds:waited,ratingWindow,matchmakingRetry:true});
    }
    if((Number(candidateSnapshot.health)||0)<=0){
      await env.DB.prepare("DELETE FROM pvp_duel_queue WHERE player_id=?").bind(candidateId).run();
      return response({ok:true,status:"queued",rating,waitedSeconds:waited,ratingWindow,matchmakingRetry:true});
    }
    const duelId=crypto.randomUUID();
    let inserted;
    try { inserted=await env.DB.prepare("INSERT OR IGNORE INTO pvp_duels (id,challenger_id,challenged_id,status,region_id,created_at,updated_at,combat_json) SELECT ?,?,?, 'pending',?,?,?,? WHERE EXISTS (SELECT 1 FROM pvp_duel_queue WHERE player_id=? AND expires_at>?) AND EXISTS (SELECT 1 FROM pvp_duel_queue WHERE player_id=? AND expires_at>?) AND NOT EXISTS (SELECT 1 FROM pvp_duels d WHERE d.status IN ('pending','active') AND (d.challenger_id IN (?,?) OR d.challenged_id IN (?,?))) AND NOT EXISTS (SELECT 1 FROM expedition_runs WHERE player_id IN (?,?) AND status='active') AND NOT EXISTS (SELECT 1 FROM squad_expedition_members m JOIN squad_expeditions e ON e.id=m.run_id WHERE m.player_id IN (?,?) AND e.status='active') RETURNING id").bind(duelId,playerId,candidateId,regionId,now,now,JSON.stringify({matchmakingConsent:{challenger:false,challenged:false}}),playerId,now,candidateId,now,playerId,candidateId,playerId,candidateId,playerId,candidateId,playerId,candidateId).first(); }
    catch(error) { if(isPvpLockConflict(error)) return response({ok:true,status:"queued",rating,waitedSeconds:waited,ratingWindow,matchmakingRetry:true}); throw error; }
    if(!inserted?.id)return response({ok:true,status:"queued",rating,waitedSeconds:waited,ratingWindow,matchmakingRetry:true});
    await env.DB.prepare("DELETE FROM pvp_duel_queue WHERE player_id IN (?,?) AND EXISTS (SELECT 1 FROM pvp_duels WHERE id=? AND status='pending')").bind(playerId,candidateId,duelId).run();
    return response({ok:true,status:"matched",duel:{id:duelId,status:"pending",regionId,targetName:candidate.first_name||"Выживший"},notice:"СОПЕРНИК НАЙДЕН. ОЖИДАЕТСЯ ПОДТВЕРЖДЕНИЕ ДУЭЛИ."},201);
  }

  if (url.pathname === "/api/pvp/queue/cancel" && request.method === "POST") {
    const playerId=await requirePlayer(request,env);
    if(!playerId)return response({error:"unauthorized"},401);
    await env.DB.prepare("DELETE FROM pvp_duel_queue WHERE player_id=?").bind(playerId).run();
    return response({ok:true,status:"cancelled"});
  }

  if (url.pathname === "/api/pvp" && request.method === "GET") {
    const playerId = await requirePlayer(request, env);
    if (!playerId) return response({ error:"unauthorized" },401);
    const now=Math.floor(Date.now()/1000);
    await expirePlayerPvpDuels(env,[playerId],now);
    const rows = (await env.DB.prepare("SELECT d.id,d.challenger_id,d.challenged_id,d.status,d.region_id,d.action_seq,d.created_at,d.updated_at,d.winner_id,d.combat_json,p1.public_id AS challenger_public_id,p1.first_name AS challenger_name,p2.public_id AS challenged_public_id,p2.first_name AS challenged_name,s1.snapshot_json AS challenger_snapshot,s2.snapshot_json AS challenged_snapshot FROM pvp_duels d JOIN players p1 ON p1.telegram_id=d.challenger_id JOIN players p2 ON p2.telegram_id=d.challenged_id LEFT JOIN player_saves s1 ON s1.player_id=d.challenger_id LEFT JOIN player_saves s2 ON s2.player_id=d.challenged_id WHERE (d.challenger_id=? OR d.challenged_id=?) AND d.status IN ('pending','active') ORDER BY d.updated_at DESC LIMIT 30").bind(playerId,playerId).all()).results || [];
    const powerOf=raw=>{try{const snap=JSON.parse(raw||"{}"),stats=combatPlayerStats(snap),artifact=(snap.artifacts||[]).find(x=>x&&x.uid===snap.equippedArtifact);const rarity={common:0,uncommon:4,rare:10,epic:18,legendary:30};return Math.max(1,Math.round(stats.strength*5+stats.defense*4+stats.agility*3+stats.health*.5+(Number(snap.level)||1)*10+(rarity[artifact?.rarity]||0)));}catch{return 0;}};
    return response({ok:true,duels:rows.map(row=>{const incoming=row.challenged_id===playerId,opponentIsChallenger=row.challenger_id!==playerId;return {id:row.id,status:row.status,regionId:row.region_id,actionSeq:Number(row.action_seq)||0,createdAt:row.created_at,updatedAt:row.updated_at,incoming,acceptedByYou:(()=>{try{const c=JSON.parse(row.combat_json||'{}').matchmakingConsent;return c?!!c[incoming?'challenged':'challenger']:!incoming;}catch{return !incoming;}})(),acceptedByOpponent:(()=>{try{const c=JSON.parse(row.combat_json||'{}').matchmakingConsent;return c?!!c[incoming?'challenger':'challenged']:incoming;}catch{return incoming;}})(),opponent:{publicId:opponentIsChallenger?row.challenger_public_id:row.challenged_public_id,firstName:opponentIsChallenger?(row.challenger_name||"Выживший"):(row.challenged_name||"Выживший"),power:powerOf(opponentIsChallenger?row.challenger_snapshot:row.challenged_snapshot)}};})});
  }

  if (url.pathname === "/api/pvp/leaderboard" && request.method === "GET") {
    const playerId=await requirePlayer(request,env);
    if(!playerId)return response({error:"unauthorized"},401);
    const requested=Number(url.searchParams.get("limit")||10),limit=Math.max(1,Math.min(50,Number.isFinite(requested)?Math.floor(requested):10));
    const rows=(await env.DB.prepare("SELECT p.public_id,p.first_name,p.username,r.rating,r.wins,r.losses,r.played FROM pvp_ratings r JOIN players p ON p.telegram_id=r.player_id ORDER BY r.rating DESC,r.wins DESC,r.played ASC,r.updated_at ASC LIMIT ?").bind(limit).all()).results||[];
    const own=await env.DB.prepare("SELECT rating,wins,losses,played,(SELECT COUNT(*)+1 FROM pvp_ratings r2 WHERE r2.rating>r.rating OR (r2.rating=r.rating AND r2.wins>r.wins) OR (r2.rating=r.rating AND r2.wins=r.wins AND r2.played<r.played)) AS rank FROM pvp_ratings r WHERE r.player_id=?").bind(playerId).first();
    return response({ok:true,entries:rows.map((row,index)=>({rank:index+1,publicId:row.public_id,firstName:row.first_name||row.username||"Выживший",rating:row.rating==null?1000:Number(row.rating),wins:Number(row.wins)||0,losses:Number(row.losses)||0,played:Number(row.played)||0})),me:own?{rank:Number(own.rank)||null,rating:own.rating==null?1000:Number(own.rating),wins:Number(own.wins)||0,losses:Number(own.losses)||0,played:Number(own.played)||0}:{rank:null,rating:1000,wins:0,losses:0,played:0}});
  }

  if (url.pathname === "/api/pvp/history" && request.method === "GET") {
    const playerId=await requirePlayer(request,env);
    if(!playerId)return response({error:"unauthorized"},401);
    const requested=Number(url.searchParams.get("limit")||20),limit=Math.max(1,Math.min(50,Number.isFinite(requested)?Math.floor(requested):20));
    const rows=(await env.DB.prepare("SELECT r.duel_id,r.winner_id,r.loser_id,r.winner_rating_before,r.winner_rating_after,r.loser_rating_before,r.loser_rating_after,r.rating_applied,r.created_at,d.region_id,pw.public_id AS winner_public_id,pl.public_id AS loser_public_id,pw.first_name AS winner_name,pw.username AS winner_username,pl.first_name AS loser_name,pl.username AS loser_username FROM pvp_duel_results r JOIN pvp_duels d ON d.id=r.duel_id JOIN players pw ON pw.telegram_id=r.winner_id JOIN players pl ON pl.telegram_id=r.loser_id WHERE r.winner_id=? OR r.loser_id=? ORDER BY r.created_at DESC LIMIT ?").bind(playerId,playerId,limit).all()).results||[];
    return response({ok:true,history:rows.map(row=>{const won=row.winner_id===playerId;return {duelId:row.duel_id,result:won?"win":"loss",opponent:won?(row.loser_name||row.loser_username||"Выживший"):(row.winner_name||row.winner_username||"Выживший"),opponentPublicId:won?row.loser_public_id:row.winner_public_id,regionId:row.region_id,createdAt:Number(row.created_at)||0,ratingApplied:!!row.rating_applied,ratingDelta:won?Number(row.winner_rating_after)-Number(row.winner_rating_before):Number(row.loser_rating_after)-Number(row.loser_rating_before)};})});
  }

  if (url.pathname === "/api/pvp/duel" && request.method === "GET") {
    const playerId=await requirePlayer(request,env);
    if(!playerId)return response({error:"unauthorized"},401);
    const duelId=String(url.searchParams.get("duelId")||"");
    if(!/^[a-f0-9-]{36}$/i.test(duelId))return response({error:"invalid_pvp_duel"},400);
    await expirePlayerPvpDuels(env,[playerId]);
    const duel=await env.DB.prepare("SELECT id,challenger_id,challenged_id,status,region_id,combat_json,action_seq,created_at,updated_at,winner_id FROM pvp_duels WHERE id=? AND (challenger_id=? OR challenged_id=?)").bind(duelId,playerId,playerId).first();
    if(!duel)return response({error:"pvp_duel_not_found"},404);
    let combat=null;try{combat=duel.combat_json?JSON.parse(duel.combat_json):null;}catch{return response({error:"pvp_state_corrupt"},409);}
    let actionSeq=Number(duel.action_seq)||0,status=duel.status;
    if(status==="active"&&combat&&Number(combat.turnDeadlineAt)>0&&Number(combat.turnDeadlineAt)<=Math.floor(Date.now()/1000)){
      const timedOut=combat.turn,other=timedOut===duel.challenger_id?duel.challenged_id:duel.challenger_id,now=Math.floor(Date.now()/1000);
      combat.turn=other;combat.round=(Number(combat.round)||1)+(other===duel.challenger_id?1:0);
      const nextActor=combat.players?.[other];if(nextActor)nextActor.energy=Math.min(6,(Number(nextActor.energy)||0)+2);
      combat.turnDeadlineAt=now+15;combat.lastAction={playerId:timedOut,action:"timeout",notice:"Время хода истекло. Право хода переходит сопернику.",at:now};
      const advanced=await env.DB.prepare("UPDATE pvp_duels SET combat_json=?,action_seq=action_seq+1,updated_at=? WHERE id=? AND status='active' AND action_seq=? AND combat_json=?").bind(JSON.stringify(combat),now,duelId,actionSeq,duel.combat_json).run();
      if(Number(advanced.meta?.changes||0)===1)actionSeq++;
    }
    return response({ok:true,duel:{id:duel.id,status,regionId:duel.region_id,actionSeq,createdAt:duel.created_at,updatedAt:duel.updated_at,winner:duel.winner_id===playerId?"you":duel.winner_id?"opponent":null,yourTurn:status==="active"&&combat?.turn===playerId,turnDeadlineAt:Number(combat?.turnDeadlineAt)||null,lastAction:combat?.lastAction?{...combat.lastAction,self:combat.lastAction.playerId===playerId}:null,combat:combat?{round:combat.round,turn:combat.turn,turnDeadlineAt:combat.turnDeadlineAt,players:Object.fromEntries(Object.entries(combat.players||{}).map(([id,p])=>[id,{health:p.health,maxHealth:p.maxHealth,energy:p.energy,guard:!!p.guard,self:id===playerId}]))}:null}});
  }

  if (url.pathname === "/api/pvp/action" && request.method === "POST") {
    const playerId=await requirePlayer(request,env);
    if(!playerId)return response({error:"unauthorized"},401);
    let body;try{body=await request.json();}catch{return response({error:"invalid_json"},400);}
    const duelId=String(body.duelId||""),actionId=String(body.actionId||""),action=String(body.action||""),expectedSeq=body.expectedSeq;
    if(!/^[a-f0-9-]{36}$/i.test(duelId)||!/^[a-zA-Z0-9._:-]{8,100}$/.test(actionId)||!Number.isSafeInteger(expectedSeq)||expectedSeq<0||!["attack","heavy","defend"].includes(action))return response({error:"invalid_pvp_action"},400);
    const prior=await env.DB.prepare("SELECT duel_id,player_id,result_json FROM pvp_duel_actions WHERE action_id=?").bind(actionId).first();
    if(prior){if(prior.duel_id!==duelId||prior.player_id!==playerId)return response({error:"pvp_action_id_conflict"},409);try{return response({...JSON.parse(prior.result_json),replayed:true});}catch{return response({error:"pvp_result_corrupt"},500);}}
    const duel=await env.DB.prepare("SELECT id,challenger_id,challenged_id,status,combat_json,action_seq,updated_at FROM pvp_duels WHERE id=? AND (challenger_id=? OR challenged_id=?)").bind(duelId,playerId,playerId).first();
    if(!duel)return response({error:"pvp_duel_not_found"},404);
    if(duel.status!=="active")return response({error:"pvp_duel_not_active"},409);
    const idleSince=Number(duel.updated_at),checkedAt=Math.floor(Date.now()/1000);
    if(Number.isSafeInteger(idleSince)&&idleSince>0&&idleSince<=checkedAt-900){
      await env.DB.prepare("UPDATE pvp_duels SET status='expired',updated_at=?,finished_at=? WHERE id=? AND status='active' AND updated_at<=?").bind(checkedAt,checkedAt,duelId,checkedAt-900).run();
      return response({error:"pvp_duel_idle_expired"},409);
    }
    const seq=Number(duel.action_seq)||0;if(expectedSeq!==seq)return response({error:"stale_action",actionSeq:seq},409);
    let combat;try{combat=JSON.parse(duel.combat_json||"{}");}catch{return response({error:"pvp_state_corrupt"},409);}
    const opponentId=duel.challenger_id===playerId?duel.challenged_id:duel.challenger_id;
    if(Number(combat.turnDeadlineAt)>0&&Number(combat.turnDeadlineAt)<=Math.floor(Date.now()/1000)){
      const timedOut=combat.turn,other=timedOut===duel.challenger_id?duel.challenged_id:duel.challenger_id,now=Math.floor(Date.now()/1000);
      combat.turn=other;combat.round=(Number(combat.round)||1)+(other===duel.challenger_id?1:0);
      const nextActor=combat.players?.[other];if(nextActor)nextActor.energy=Math.min(6,(Number(nextActor.energy)||0)+2);
      combat.turnDeadlineAt=now+15;combat.lastAction={playerId:timedOut,action:"timeout",notice:"Время хода истекло. Право хода переходит сопернику.",at:now};
      await env.DB.prepare("UPDATE pvp_duels SET combat_json=?,action_seq=action_seq+1,updated_at=? WHERE id=? AND status='active' AND action_seq=? AND combat_json=?").bind(JSON.stringify(combat),now,duelId,Number(duel.action_seq)||0,duel.combat_json).run();
      return response({error:"pvp_turn_expired",actionSeq:(Number(duel.action_seq)||0)+1},409);
    }
    if(combat.turn!==playerId)return response({error:"not_your_turn"},409);
    const actor=combat.players?.[playerId],target=combat.players?.[opponentId];
    if(!actor||!target||actor.health<=0||target.health<=0)return response({error:"pvp_combat_state_invalid"},409);
    const costs={attack:1,heavy:3,defend:2};
    if((Number(actor.energy)||0)<costs[action])return response({error:"insufficient_energy",required:costs[action],energy:actor.energy},409);
    actor.energy-=costs[action];
    let notice="",effect="";
    if(action==="defend"){
      actor.guard=true;notice="Вы заняли оборонительную позицию.";
    }else{
      const stats=actor.stats||{},targetStats=target.stats||{};
      const hitChance=action==="heavy"?.78:.94;
      if(randomFloat()<hitChance){
        const actorGear=stats.gearEffects||{},targetGear=targetStats.gearEffects||{};
        let damage=Math.max(2,Math.round((Number(stats.strength)||1)*(action==="heavy"?2.15:1)+randomFloat()*4));
        const critical=randomFloat()<Math.min(.6,Math.max(0,Number(actorGear.critChance)||0)/100);
        if(critical)damage=Math.round(damage*(1.5+Math.max(0,Number(actorGear.critDamage)||0)/100));
        const defense=Math.max(0,Number(targetStats.defense)||0),reduction=Math.min(.65,defense/(defense+18));
        const gearReduction=Math.max(0,Math.min(.5,(Number(targetGear.damageReduction)||0)/100));
        damage=Math.max(1,Math.round(damage*(1-reduction)*(1-gearReduction)));
        if(target.guard){damage=Math.max(1,Math.round(damage*.65));target.guard=false;}
        target.health=Math.max(0,target.health-damage);
        let extra=critical?" · КРИТ!":"";
        if(target.health>0&&randomFloat()<Math.min(.55,Math.max(0,Number(actorGear.doubleChance)||0)/100)){
          const second=Math.max(1,Math.round(damage*.65));target.health=Math.max(0,target.health-second);damage+=second;extra+=" · ДВОЙНОЙ УДАР";
        }
        notice=(action==="heavy"?"Сильный удар":"Атака")+" наносит "+damage+" урона."+extra;
        effect=critical?"critical":extra?"double":"hit";
        if(target.health>0&&randomFloat()<Math.min(.5,Math.max(0,Number(targetGear.counterChance)||0)/100)){
          const attackerDefense=Math.max(0,Number(stats.defense)||0),counterBase=Math.max(1,Math.round((Number(targetStats.strength)||1)*.65+randomFloat()*2));
          const attackerReduction=Math.min(.65,attackerDefense/(attackerDefense+18)),attackerGearReduction=Math.max(0,Math.min(.5,(Number(actorGear.damageReduction)||0)/100));
          const counterDamage=Math.max(1,Math.round(counterBase*(1-attackerReduction)*(1-attackerGearReduction)));
          actor.health=Math.max(0,actor.health-counterDamage);notice+=" Контратака противника: -"+counterDamage+" HP.";effect="counter";
        }
      }else{if(target.guard)target.guard=false;notice="Атака не достигла цели.";effect="miss";}
    }
    const finished=target.health<=0||actor.health<=0;
    if(!finished){
      combat.turn=opponentId;combat.round=(Number(combat.round)||1)+(opponentId===duel.challenger_id?1:0);
      target.energy=Math.min(6,(Number(target.energy)||0)+2);
    }
    const now=Math.floor(Date.now()/1000),nextSeq=seq+1,status=finished?"completed":"active",winner=finished?(target.health<=0?playerId:opponentId):null;
    combat.turnDeadlineAt=finished?null:now+15;
    combat.lastAction={playerId,action,notice,effect,at:now};
    const publicResult={ok:true,duelId,status,action,notice,effect,actionSeq:nextSeq,yourTurn:!finished&&combat.turn===playerId,winner:winner?(winner===playerId?"you":"opponent"):null,combat:{round:combat.round,turn:combat.turn,turnDeadlineAt:combat.turnDeadlineAt,lastAction:combat.lastAction,players:Object.fromEntries(Object.entries(combat.players).map(([id,p])=>[id,{health:p.health,maxHealth:p.maxHealth,energy:p.energy,guard:!!p.guard,self:id===playerId}]))}};
    const statements=[],finalSaveRevisions=[],saveUpdates=[];
    if(finished){
      for(const id of [duel.challenger_id,duel.challenged_id]){
        const saved=await env.DB.prepare("SELECT snapshot_json,revision FROM player_saves WHERE player_id=?").bind(id).first();
        if(!saved)return response({error:"player_save_unavailable"},409);
        let snapshot;try{snapshot=JSON.parse(saved.snapshot_json);}catch{return response({error:"save_corrupt"},409);}
        const revision=Number(saved.revision);
        snapshot.health=Math.max(1,Math.min(combat.players[id].maxHealth,Number(combat.players[id].health)||1));
        saveUpdates.push(env.DB.prepare("UPDATE player_saves SET snapshot_json=?,revision=revision+1,updated_at=? WHERE player_id=? AND revision=? AND EXISTS (SELECT 1 FROM pvp_duels WHERE id=? AND status='completed' AND action_seq=? AND last_action_id=?)").bind(JSON.stringify(snapshot),now,id,revision,duelId,nextSeq,actionId));
        finalSaveRevisions.push({id,revision:revision+1});
      }
    }
    let duelUpdate="UPDATE pvp_duels SET combat_json=?,action_seq=action_seq+1,last_action_id=?,status=?,winner_id=?,updated_at=?,finished_at=? WHERE id=? AND status='active' AND action_seq=? AND combat_json=?";
    const duelBindings=[JSON.stringify(combat),actionId,status,winner,now,finished?now:null,duelId,seq,duel.combat_json];
    if(finished){
      duelUpdate+=" AND EXISTS (SELECT 1 FROM player_saves WHERE player_id=? AND revision=?) AND EXISTS (SELECT 1 FROM player_saves WHERE player_id=? AND revision=?)";
      duelBindings.push(finalSaveRevisions[0].id,finalSaveRevisions[0].revision-1,finalSaveRevisions[1].id,finalSaveRevisions[1].revision-1);
    }
    statements.push(env.DB.prepare(duelUpdate).bind(...duelBindings));
    statements.push(...saveUpdates);
    let actionInsert="INSERT INTO pvp_duel_actions (action_id,duel_id,player_id,action_seq,result_json,created_at) SELECT ?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM pvp_duels WHERE id=? AND status=? AND action_seq=? AND last_action_id=?)";
    const actionBindings=[actionId,duelId,playerId,nextSeq,JSON.stringify(publicResult),now,duelId,status,nextSeq,actionId];
    if(finished){
      actionInsert+=" AND EXISTS (SELECT 1 FROM player_saves WHERE player_id=? AND revision=?) AND EXISTS (SELECT 1 FROM player_saves WHERE player_id=? AND revision=?)";
      actionBindings.push(finalSaveRevisions[0].id,finalSaveRevisions[0].revision,finalSaveRevisions[1].id,finalSaveRevisions[1].revision);
    }
    let ratingAward=null;
    if(finished){
      const winnerRow=await env.DB.prepare("SELECT rating FROM pvp_ratings WHERE player_id=?").bind(winner).first();
      const loserId=winner===duel.challenger_id?duel.challenged_id:duel.challenger_id;
      const loserRow=await env.DB.prepare("SELECT rating FROM pvp_ratings WHERE player_id=?").bind(loserId).first();
      const winnerBefore=Math.max(0,winnerRow?.rating==null?1000:Number(winnerRow.rating)),loserBefore=Math.max(0,loserRow?.rating==null?1000:Number(loserRow.rating));
      const recent=await env.DB.prepare("SELECT 1 AS recent FROM pvp_duel_results WHERE ((winner_id=? AND loser_id=?) OR (winner_id=? AND loser_id=?)) AND created_at>? LIMIT 1").bind(winner,loserId,loserId,winner,now-86400).first();
      const rated=!recent;
      const expected=1/(1+Math.pow(10,(loserBefore-winnerBefore)/400));
      const winnerDelta=rated?Math.max(1,Math.round(32*(1-expected))):0,loserDelta=rated?-Math.min(loserBefore,winnerDelta):0;
      const winnerAfter=winnerBefore+winnerDelta,loserAfter=loserBefore+loserDelta;
      ratingAward={winner:{before:winnerBefore,after:winnerAfter,delta:winnerDelta},loser:{before:loserBefore,after:loserAfter,delta:loserDelta},rated};
      publicResult.rating=playerId===winner?{you:ratingAward.winner,opponent:ratingAward.loser,rated,cooldownHours:rated?0:24}:{you:ratingAward.loser,opponent:ratingAward.winner,rated,cooldownHours:rated?0:24};
    }
    statements.push(env.DB.prepare(actionInsert).bind(...actionBindings.slice(0,4),JSON.stringify(publicResult),...actionBindings.slice(5)));
    if(finished){
      const loserId=winner===duel.challenger_id?duel.challenged_id:duel.challenger_id;
      statements.push(env.DB.prepare("INSERT INTO pvp_duel_results (duel_id,winner_id,loser_id,winner_rating_before,winner_rating_after,loser_rating_before,loser_rating_after,rating_applied,created_at) SELECT ?,?,?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM pvp_duel_actions WHERE action_id=? AND duel_id=? AND action_seq=?)").bind(duelId,winner,loserId,ratingAward.winner.before,ratingAward.winner.after,ratingAward.loser.before,ratingAward.loser.after,ratingAward.rated?1:0,now,actionId,duelId,nextSeq));
      statements.push(env.DB.prepare("INSERT INTO pvp_ratings (player_id,rating,wins,losses,played,updated_at) SELECT ?,?,1,0,1,? WHERE EXISTS (SELECT 1 FROM pvp_duel_results WHERE duel_id=?) ON CONFLICT(player_id) DO UPDATE SET rating=MAX(0,pvp_ratings.rating+(excluded.rating-1000)),wins=pvp_ratings.wins+1,played=pvp_ratings.played+1,updated_at=excluded.updated_at").bind(winner,1000+ratingAward.winner.delta,now,duelId));
      statements.push(env.DB.prepare("INSERT INTO pvp_ratings (player_id,rating,wins,losses,played,updated_at) SELECT ?,?,0,1,1,? WHERE EXISTS (SELECT 1 FROM pvp_duel_results WHERE duel_id=?) ON CONFLICT(player_id) DO UPDATE SET rating=MAX(0,pvp_ratings.rating+(excluded.rating-1000)),losses=pvp_ratings.losses+1,played=pvp_ratings.played+1,updated_at=excluded.updated_at").bind(loserId,1000+ratingAward.loser.delta,now,duelId));
    }
    const writes=await env.DB.batch(statements);
    if(writes.length!==statements.length||writes.some(item=>Number(item?.meta?.changes||0)!==1))return response({error:"pvp_action_conflict"},409);
    return response(publicResult);
  }

  if (url.pathname === "/api/pvp/challenge" && request.method === "POST") {
    const playerId = await requirePlayer(request,env);
    if (!playerId) return response({error:"unauthorized"},401);
    let body; try { body=await request.json(); } catch { return response({error:"invalid_json"},400); }
    const publicId=String(body.publicId||"").trim().toLowerCase(),regionId=String(body.regionId||"station");
    if (!/^[a-f0-9]{12}$/.test(publicId)||!Object.prototype.hasOwnProperty.call(REGION_ENCOUNTERS,regionId)) return response({error:"invalid_pvp_challenge"},400);
    const target=await env.DB.prepare("SELECT telegram_id FROM players WHERE public_id=?").bind(publicId).first();
    if(!target)return response({error:"player_not_found"},404);
    const opponentId=String(target.telegram_id);
    if(opponentId===playerId)return response({error:"cannot_challenge_self"},400);
    const low=playerId<opponentId?playerId:opponentId,high=playerId<opponentId?opponentId:playerId;
    const friendship=await env.DB.prepare("SELECT 1 AS ok FROM player_friends WHERE player_low=? AND player_high=? AND status='accepted'").bind(low,high).first();
    if(!friendship)return response({error:"pvp_requires_friend"},403);
    const saved=await env.DB.prepare("SELECT snapshot_json FROM player_saves WHERE player_id=?").bind(playerId).first();
    if(!saved)return response({error:"player_save_unavailable"},409);
    let snapshot;try{snapshot=JSON.parse(saved.snapshot_json);}catch{return response({error:"save_corrupt"},409);}
    if((Number(snapshot.health)||0)<=0)return response({error:"player_down"},409);
    const solo=await env.DB.prepare("SELECT 1 AS active FROM expedition_runs WHERE player_id=? AND status='active' LIMIT 1").bind(playerId).first();
    const squad=await env.DB.prepare("SELECT 1 AS active FROM squad_expedition_members m JOIN squad_expeditions e ON e.id=m.run_id WHERE m.player_id=? AND e.status='active' LIMIT 1").bind(playerId).first();
    if(solo||squad)return response({error:"pvp_unavailable_during_expedition"},409);
    const now=Math.floor(Date.now()/1000),id=crypto.randomUUID();
    await expirePlayerPvpDuels(env,[playerId,opponentId],now);
    const active=await env.DB.prepare("SELECT 1 AS active FROM pvp_duels WHERE status IN ('pending','active') AND (challenger_id IN (?,?) OR challenged_id IN (?,?)) LIMIT 1").bind(playerId,opponentId,playerId,opponentId).first();
    if(active)return response({error:"pvp_already_engaged"},409);
    let inserted;
    try { inserted=await env.DB.prepare("INSERT INTO pvp_duels (id,challenger_id,challenged_id,status,region_id,created_at,updated_at) VALUES (?,?,?,'pending',?,?,?)").bind(id,playerId,opponentId,regionId,now,now).run(); }
    catch(error) { if(isPvpLockConflict(error)) return response({error:"pvp_already_engaged"},409); throw error; }
    if(Number(inserted.meta?.changes||0)!==1)return response({error:"pvp_challenge_conflict"},409);
    await env.DB.prepare("DELETE FROM pvp_duel_queue WHERE player_id IN (?,?)").bind(playerId,opponentId).run();
    return response({ok:true,duel:{id,status:"pending",regionId,createdAt:now}},201);
  }

  if (url.pathname === "/api/pvp/respond" && request.method === "POST") {
    const playerId=await requirePlayer(request,env);
    if(!playerId)return response({error:"unauthorized"},401);
    let body;try{body=await request.json();}catch{return response({error:"invalid_json"},400);}
    const duelId=String(body.duelId||""),accept=body.accept;
    if(!/^[a-f0-9-]{36}$/i.test(duelId)||typeof accept!=="boolean")return response({error:"invalid_pvp_response"},400);
    const duel=await env.DB.prepare("SELECT id,challenger_id,challenged_id,region_id,status,created_at,combat_json FROM pvp_duels WHERE id=? AND (challenger_id=? OR challenged_id=?)").bind(duelId,playerId,playerId).first();
    if(!duel||duel.status!=="pending")return response({error:"pvp_challenge_not_found"},404);
    const now=Math.floor(Date.now()/1000);
    if(now-Number(duel.created_at)>600){await env.DB.prepare("UPDATE pvp_duels SET status='expired',updated_at=?,finished_at=? WHERE id=? AND status='pending'").bind(now,now,duelId).run();return response({error:"pvp_challenge_expired"},409);}
    if(!accept){
      const declined=await env.DB.prepare("UPDATE pvp_duels SET status='declined',updated_at=?,finished_at=? WHERE id=? AND status='pending'").bind(now,now,duelId).run();
      if(Number(declined.meta?.changes||0)!==1)return response({error:"pvp_response_conflict"},409);
      await env.DB.prepare("DELETE FROM pvp_duel_queue WHERE player_id IN (?,?)").bind(duel.challenger_id,duel.challenged_id).run();
      return response({ok:true,status:"declined"});
    }
    const role=duel.challenger_id===playerId?"challenger":"challenged";
    await env.DB.prepare("UPDATE pvp_duels SET combat_json=json_set(COALESCE(combat_json,'{\"matchmakingConsent\":{\"challenger\":true,\"challenged\":false}}'),'$.matchmakingConsent.'||?,1),updated_at=? WHERE id=? AND status='pending'").bind(role,now,duelId).run();
    const consentRow=await env.DB.prepare("SELECT combat_json FROM pvp_duels WHERE id=? AND status='pending'").bind(duelId).first();
    let consent;try{consent=JSON.parse(consentRow?.combat_json||"{}").matchmakingConsent;}catch{return response({error:"pvp_consent_state_invalid"},409);}
    if(!consent?.challenger||!consent?.challenged)return response({ok:true,status:"waiting",acceptedByYou:true,notice:"ТВОЁ СОГЛАСИЕ ПРИНЯТО. ЖДЁМ РЕШЕНИЕ СОПЕРНИКА."});
    const consentJson=consentRow.combat_json;
    const challengerSave=await env.DB.prepare("SELECT snapshot_json FROM player_saves WHERE player_id=?").bind(duel.challenger_id).first();
    const challengedSave=await env.DB.prepare("SELECT snapshot_json FROM player_saves WHERE player_id=?").bind(duel.challenged_id).first();
    if(!challengerSave||!challengedSave)return response({error:"player_save_unavailable"},409);
    let a,b;try{a=JSON.parse(challengerSave.snapshot_json);b=JSON.parse(challengedSave.snapshot_json);}catch{return response({error:"save_corrupt"},409);}
    if((Number(a.health)||0)<=0||(Number(b.health)||0)<=0)return response({error:"player_down"},409);
    const busy=await env.DB.prepare("SELECT player_id FROM (SELECT ? AS player_id UNION ALL SELECT ?) p WHERE EXISTS (SELECT 1 FROM expedition_runs e WHERE e.player_id=p.player_id AND e.status='active') OR EXISTS (SELECT 1 FROM squad_expedition_members m JOIN squad_expeditions e ON e.id=m.run_id WHERE m.player_id=p.player_id AND e.status='active') OR EXISTS (SELECT 1 FROM pvp_duels d WHERE d.id<>? AND d.status IN ('pending','active') AND (d.challenger_id=p.player_id OR d.challenged_id=p.player_id)) LIMIT 1").bind(duel.challenger_id,duel.challenged_id,duelId).first();
    if(busy)return response({error:"pvp_player_busy"},409);
    const statsA=combatPlayerStats(a),statsB=combatPlayerStats(b);
    const state={turn:duel.challenger_id,round:1,turnDeadlineAt:now+15,lastAction:null,players:{
      [duel.challenger_id]:{health:Number(a.health)||0,maxHealth:combatMaxHealth(a,statsA),stats:statsA,energy:6},
      [duel.challenged_id]:{health:Number(b.health)||0,maxHealth:combatMaxHealth(b,statsB),stats:statsB,energy:6}
    }};
    let started;
    try { started=await env.DB.prepare("UPDATE pvp_duels SET status='active',combat_json=?,updated_at=? WHERE id=? AND status='pending' AND combat_json=?").bind(JSON.stringify(state),now,duelId,consentJson).run(); }
    catch(error) { if(isPvpLockConflict(error)) return response({error:"pvp_player_busy"},409); throw error; }
    if(Number(started.meta?.changes||0)!==1)return response({error:"pvp_response_conflict"},409);
    await env.DB.prepare("DELETE FROM pvp_duel_queue WHERE player_id IN (?,?)").bind(duel.challenger_id,duel.challenged_id).run();
    return response({ok:true,status:"active",duel:{id:duelId,regionId:duel.region_id,actionSeq:0,combat:state}});
  }

  if (url.pathname === "/api/pvp/cancel" && request.method === "POST") {
    const playerId=await requirePlayer(request,env);
    if(!playerId)return response({error:"unauthorized"},401);
    let body;try{body=await request.json();}catch{return response({error:"invalid_json"},400);}
    const duelId=String(body.duelId||"");
    if(!/^[a-f0-9-]{36}$/i.test(duelId))return response({error:"invalid_pvp_duel"},400);
    const cancelled=await env.DB.prepare("UPDATE pvp_duels SET status='cancelled',updated_at=?,finished_at=? WHERE id=? AND challenger_id=? AND status='pending'").bind(Math.floor(Date.now()/1000),Math.floor(Date.now()/1000),duelId,playerId).run();
    if(Number(cancelled.meta?.changes||0)!==1)return response({error:"pvp_cancel_unavailable"},409);
    await env.DB.prepare("DELETE FROM pvp_duel_queue WHERE player_id IN (?,?)").bind(playerId,playerId).run();
    return response({ok:true,status:"cancelled"});
  }

  if (url.pathname === "/api/social/squad" && request.method === "GET") {
    const playerId = await requirePlayer(request, env);
    if (!playerId) return response({ error:"unauthorized" },401);
    const membership = await env.DB.prepare("SELECT s.id,s.name,s.leader_id,s.created_at,m.role FROM player_squad_members m JOIN player_squads s ON s.id=m.squad_id WHERE m.player_id=?").bind(playerId).first();
    const invitations = (await env.DB.prepare("SELECT s.id,s.name,s.leader_id,p.public_id,p.username,p.first_name FROM player_squad_invites i JOIN player_squads s ON s.id=i.squad_id JOIN players p ON p.telegram_id=s.leader_id WHERE i.player_id=? AND i.status='pending' ORDER BY i.created_at DESC LIMIT 20").bind(playerId).all()).results || [];
    if (!membership) return response({ ok:true,squad:null,invitations });
    const members = (await env.DB.prepare("SELECT p.public_id,p.username,p.first_name,p.updated_at,m.role,s.snapshot_json FROM player_squad_members m JOIN players p ON p.telegram_id=m.player_id LEFT JOIN player_saves s ON s.player_id=p.telegram_id WHERE m.squad_id=? ORDER BY CASE WHEN m.role='leader' THEN 0 ELSE 1 END,m.joined_at LIMIT 4").bind(membership.id).all()).results || [];
    const roster = members.map(row => { let snap={}; try { snap=JSON.parse(row.snapshot_json||"{}"); } catch {} return { publicId:row.public_id,username:row.username||null,firstName:row.first_name||"Выживший",role:row.role,online:Number(row.updated_at)>=Math.floor(Date.now()/1000)-90,level:Math.max(1,Number(snap.level)||1),playerClass:typeof snap.playerClass==="string"?snap.playerClass:"scout" }; });
    return response({ ok:true,squad:{id:membership.id,name:membership.name,leader:membership.leader_id===playerId,members:roster},invitations });
  }

  if (url.pathname === "/api/social/squad/create" && request.method === "POST") {
    const playerId = await requirePlayer(request, env);
    if (!playerId) return response({ error:"unauthorized" },401);
    let body; try { body=await request.json(); } catch { return response({ error:"invalid_json" },400); }
    const name=String(body.name||"").trim().replace(/\s+/g," ").slice(0,32);
    if (name.length<3) return response({ error:"invalid_squad_name" },400);
    const existing=await env.DB.prepare("SELECT squad_id FROM player_squad_members WHERE player_id=?").bind(playerId).first();
    if (existing) return response({ error:"already_in_squad" },409);
    const now=Math.floor(Date.now()/1000);
    const created=await env.DB.prepare("INSERT INTO player_squads (name,leader_id,created_at,updated_at) VALUES (?,?,?,?) RETURNING id").bind(name,playerId,now,now).first();
    if (!created?.id) return response({ error:"squad_create_failed" },500);
    // The migration's AFTER INSERT trigger creates the leader membership in the same SQLite statement.
    return response({ ok:true,squad:{id:created.id,name,leader:true,members:1} },201);
  }

  if (url.pathname === "/api/social/squad/invite" && request.method === "POST") {
    const playerId=await requirePlayer(request,env);
    if (!playerId) return response({ error:"unauthorized" },401);
    let body; try { body=await request.json(); } catch { return response({ error:"invalid_json" },400); }
    const publicId=String(body.publicId||"").trim().toLowerCase();
    if (!/^[a-f0-9]{12}$/.test(publicId)) return response({ error:"invalid_public_id" },400);
    const squad=await env.DB.prepare("SELECT s.id FROM player_squads s JOIN player_squad_members m ON m.squad_id=s.id WHERE m.player_id=? AND m.role='leader'").bind(playerId).first();
    if (!squad) return response({ error:"squad_leader_required" },403);
    const target=await env.DB.prepare("SELECT telegram_id FROM players WHERE public_id=?").bind(publicId).first();
    if (!target) return response({ error:"player_not_found" },404);
    const targetId=String(target.telegram_id);
    if (targetId===playerId) return response({ error:"cannot_invite_self" },400);
    const friend=await env.DB.prepare("SELECT 1 AS ok FROM player_friends WHERE player_low=? AND player_high=? AND status='accepted'").bind(playerId<targetId?playerId:targetId,playerId<targetId?targetId:playerId).first();
    if (!friend) return response({ error:"squad_invite_requires_friend" },403);
    const count=await env.DB.prepare("SELECT COUNT(*) AS total FROM player_squad_members WHERE squad_id=?").bind(squad.id).first();
    if (Number(count?.total||0)>=4) return response({ error:"squad_full" },409);
    const occupied=await env.DB.prepare("SELECT squad_id FROM player_squad_members WHERE player_id=?").bind(targetId).first();
    if (occupied) return response({ error:"player_already_in_squad" },409);
    const now=Math.floor(Date.now()/1000);
    const result=await env.DB.prepare("INSERT INTO player_squad_invites (squad_id,player_id,invited_by,status,created_at,updated_at) VALUES (?,?,?,'pending',?,?) ON CONFLICT(squad_id,player_id) DO UPDATE SET invited_by=excluded.invited_by,status='pending',created_at=excluded.created_at,updated_at=excluded.updated_at WHERE player_squad_invites.status<>'pending'").bind(squad.id,targetId,playerId,now,now).run();
    if (Number(result.meta?.changes||0)!==1) return response({ error:"squad_invite_exists" },409);
    return response({ ok:true,status:"pending" },201);
  }

  if (url.pathname === "/api/social/squad/respond" && request.method === "POST") {
    const playerId=await requirePlayer(request,env);
    if (!playerId) return response({ error:"unauthorized" },401);
    let body; try { body=await request.json(); } catch { return response({ error:"invalid_json" },400); }
    if (!Number.isSafeInteger(body.squadId)||body.squadId<=0||typeof body.accept!=="boolean") return response({ error:"invalid_squad_response" },400);
    const invite=await env.DB.prepare("SELECT i.squad_id,s.name FROM player_squad_invites i JOIN player_squads s ON s.id=i.squad_id WHERE i.squad_id=? AND i.player_id=? AND i.status='pending'").bind(body.squadId,playerId).first();
    if (!invite) return response({ error:"squad_invite_not_found" },404);
    const now=Math.floor(Date.now()/1000);
    if (!body.accept) {
      const declined=await env.DB.prepare("UPDATE player_squad_invites SET status='declined',updated_at=? WHERE squad_id=? AND player_id=? AND status='pending'").bind(now,body.squadId,playerId).run();
      if (Number(declined.meta?.changes||0)!==1) return response({ error:"squad_invite_conflict" },409);
      return response({ ok:true,status:"declined" });
    }
    const occupied=await env.DB.prepare("SELECT squad_id FROM player_squad_members WHERE player_id=?").bind(playerId).first();
    if (occupied) return response({ error:"already_in_squad" },409);
    const size=await env.DB.prepare("SELECT COUNT(*) AS total FROM player_squad_members WHERE squad_id=?").bind(body.squadId).first();
    if (Number(size?.total||0)>=4) return response({ error:"squad_full" },409);
    const writes=await env.DB.batch([
      env.DB.prepare("INSERT INTO player_squad_members (squad_id,player_id,role,joined_at) SELECT ?,?,'member',? WHERE EXISTS (SELECT 1 FROM player_squad_invites WHERE squad_id=? AND player_id=? AND status='pending') AND (SELECT COUNT(*) FROM player_squad_members WHERE squad_id=?)<4 AND NOT EXISTS (SELECT 1 FROM player_squad_members WHERE player_id=?) AND NOT EXISTS (SELECT 1 FROM squad_expeditions WHERE squad_id=? AND status='active')").bind(body.squadId,playerId,now,body.squadId,playerId,body.squadId,playerId,body.squadId),
      env.DB.prepare("UPDATE player_squad_invites SET status='accepted',updated_at=? WHERE squad_id=? AND player_id=? AND status='pending' AND EXISTS (SELECT 1 FROM player_squad_members WHERE squad_id=? AND player_id=?) AND NOT EXISTS (SELECT 1 FROM squad_expeditions WHERE squad_id=? AND status='active')").bind(now,body.squadId,playerId,body.squadId,playerId,body.squadId)
    ]);
    if (Number(writes?.[0]?.meta?.changes||0)!==1 || Number(writes?.[1]?.meta?.changes||0)!==1) return response({ error:"squad_join_conflict" },409);
    return response({ ok:true,status:"accepted",squad:{id:invite.squad_id,name:invite.name} });
  }

  if (url.pathname === "/api/social/squad/leave" && request.method === "POST") {
    const playerId=await requirePlayer(request,env);
    if (!playerId) return response({ error:"unauthorized" },401);
    const membership=await env.DB.prepare("SELECT squad_id,role FROM player_squad_members WHERE player_id=?").bind(playerId).first();
    if (!membership) return response({ error:"not_in_squad" },404);
    if (membership.role==="leader") {
      const writes=await env.DB.batch([
        env.DB.prepare("DELETE FROM player_squad_invites WHERE squad_id=? AND NOT EXISTS (SELECT 1 FROM squad_expeditions WHERE squad_id=? AND status='active')").bind(membership.squad_id,membership.squad_id),
        env.DB.prepare("DELETE FROM player_squad_members WHERE squad_id=? AND NOT EXISTS (SELECT 1 FROM squad_expeditions WHERE squad_id=? AND status='active')").bind(membership.squad_id,membership.squad_id),
        env.DB.prepare("DELETE FROM player_squads WHERE id=? AND NOT EXISTS (SELECT 1 FROM squad_expeditions WHERE squad_id=? AND status='active')").bind(membership.squad_id,membership.squad_id)
      ]);
      if(Number(writes?.[1]?.meta?.changes||0)<1||Number(writes?.[2]?.meta?.changes||0)!==1)return response({error:"squad_assault_active"},409);
      return response({ ok:true,status:"disbanded" });
    }
    const removed=await env.DB.prepare("DELETE FROM player_squad_members WHERE squad_id=? AND player_id=? AND NOT EXISTS (SELECT 1 FROM squad_expeditions WHERE squad_id=? AND status='active')").bind(membership.squad_id,playerId,membership.squad_id).run();
    if(Number(removed.meta?.changes||0)!==1)return response({error:"squad_assault_active"},409);
    return response({ ok:true,status:"left" });
  }


  if (url.pathname === "/api/social/squad/chat/ticket" && request.method === "POST") {
    const playerId=await requirePlayer(request,env);
    if(!playerId)return response({error:"unauthorized"},401);
    const membership=await env.DB.prepare("SELECT sm.squad_id FROM player_squad_members sm WHERE sm.player_id=?").bind(playerId).first();
    if(!membership)return response({error:"squad_required"},403);
    const ticket=crypto.randomUUID()+"."+crypto.randomUUID(),ticketHash=await sha256(ticket),now=Math.floor(Date.now()/1000);
    await env.DB.prepare("DELETE FROM squad_chat_tickets WHERE expires_at<=?").bind(now).run();
    await env.DB.prepare("INSERT INTO squad_chat_tickets (ticket_hash,player_id,squad_id,expires_at,created_at) VALUES (?,?,?,?,?)").bind(ticketHash,playerId,membership.squad_id,now+30,now).run();
    return response({ok:true,ticket,expiresAt:now+30});
  }

  if (url.pathname === "/api/social/squad/chat/socket" && request.method === "GET") {
    if(!env.SQUAD_ROOMS)return response({error:"realtime_unavailable"},503);
    const origin=request.headers.get("Origin")||"";
    const allowed=(env.ALLOWED_ORIGINS||"").split(",").map(value=>value.trim()).filter(Boolean);
    if(origin&&!allowed.includes(origin))return response({error:"origin_forbidden"},403);
    const ticket=new URL(request.url).searchParams.get("ticket")||"";
    if(ticket.length<32||ticket.length>128)return response({error:"invalid_chat_ticket"},401);
    const ticketHash=await sha256(ticket),now=Math.floor(Date.now()/1000);
    const row=await env.DB.prepare("DELETE FROM squad_chat_tickets WHERE ticket_hash=? AND expires_at>? RETURNING player_id,squad_id").bind(ticketHash,now).first();
    if(!row)return response({error:"chat_ticket_expired"},401);
    const roomId=env.SQUAD_ROOMS.idFromName(String(row.squad_id));
    return env.SQUAD_ROOMS.get(roomId).fetch(new Request("https://squad-room.internal/connect",{
      headers:{Upgrade:"websocket","x-vek-player-id":String(row.player_id),"x-vek-squad-id":String(row.squad_id)}
    }));
  }

  if (url.pathname === "/api/social/squad/chat" && request.method === "GET") {
    const playerId=await requirePlayer(request,env);
    if(!playerId)return response({error:"unauthorized"},401);
    const membership=await env.DB.prepare("SELECT squad_id FROM player_squad_members WHERE player_id=?").bind(playerId).first();
    if(!membership)return response({error:"squad_required"},403);
    const urlCursor=new URL(request.url).searchParams.get("after");
    const after=urlCursor===null?0:Number(urlCursor);
    if(!Number.isSafeInteger(after)||after<0)return response({error:"invalid_chat_cursor"},400);
    const rows=(await env.DB.prepare(after>0
      ?"SELECT id,player_id,display_name,message,created_at FROM squad_chat_messages WHERE squad_id=? AND id>? ORDER BY id ASC LIMIT 50"
      :"SELECT id,player_id,display_name,message,created_at FROM (SELECT id,player_id,display_name,message,created_at FROM squad_chat_messages WHERE squad_id=? ORDER BY id DESC LIMIT 50) ORDER BY id ASC"
    ).bind(membership.squad_id,...(after>0?[after]:[])).all()).results||[];
    return response({ok:true,messages:rows.map(row=>({id:Number(row.id),displayName:row.display_name,message:row.message,createdAt:Number(row.created_at),self:String(row.player_id)===playerId})),nextCursor:rows.length?Number(rows[rows.length-1].id):after});
  }

  if (url.pathname === "/api/social/squad/chat" && request.method === "POST") {
    const playerId=await requirePlayer(request,env);
    if(!playerId)return response({error:"unauthorized"},401);
    let body;try{body=await request.json();}catch{return response({error:"invalid_json"},400);}
    const actionId=typeof body.actionId==="string"?body.actionId:"";
    const message=typeof body.message==="string"?body.message.replace(/[\u0000-\u001f\u007f]/g," ").replace(/\s+/g," ").trim():"";
    if(!/^[a-zA-Z0-9-]{16,64}$/.test(actionId)||!message||message.length>500)return response({error:"invalid_chat_message"},400);
    const membership=await env.DB.prepare("SELECT sm.squad_id,p.first_name,p.username FROM player_squad_members sm JOIN players p ON p.telegram_id=sm.player_id WHERE sm.player_id=?").bind(playerId).first();
    if(!membership)return response({error:"squad_required"},403);
    const previous=await env.DB.prepare("SELECT id,player_id,message,created_at FROM squad_chat_messages WHERE action_id=?").bind(actionId).first();
    if(previous){
      if(String(previous.player_id)!==playerId||previous.message!==message)return response({error:"chat_action_conflict"},409);
      return response({ok:true,replayed:true,message:{id:Number(previous.id),displayName:membership.first_name||membership.username||"Выживший",message:previous.message,createdAt:Number(previous.created_at)}});
    }
    const now=Math.floor(Date.now()/1000),displayName=String(membership.first_name||membership.username||"Выживший").slice(0,64);
    const inserted=await env.DB.prepare("INSERT INTO squad_chat_messages (squad_id,player_id,display_name,message,action_id,created_at) SELECT ?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM player_squad_members WHERE squad_id=? AND player_id=?) AND NOT EXISTS (SELECT 1 FROM squad_chat_messages WHERE squad_id=? AND player_id=? AND created_at>? ) AND (SELECT COUNT(*) FROM squad_chat_messages WHERE squad_id=? AND player_id=? AND created_at>?)<20 RETURNING id").bind(
      membership.squad_id,playerId,displayName,message,actionId,now,
      membership.squad_id,playerId,membership.squad_id,playerId,now-2,membership.squad_id,playerId,now-300
    ).first();
    if(!inserted?.id){
      const replay=await env.DB.prepare("SELECT id,player_id,message,created_at FROM squad_chat_messages WHERE action_id=?").bind(actionId).first();
      if(replay){
        if(String(replay.player_id)!==playerId||replay.message!==message)return response({error:"chat_action_conflict"},409);
        return response({ok:true,replayed:true,message:{id:Number(replay.id),displayName,message:replay.message,createdAt:Number(replay.created_at),self:true}});
      }
      return response({error:"chat_rate_limited_or_membership_changed"},429);
    }
    if(env.SQUAD_ROOMS){
      try{
        const roomId=env.SQUAD_ROOMS.idFromName(String(membership.squad_id));
        await env.SQUAD_ROOMS.get(roomId).fetch(new Request("https://squad-room.internal/broadcast",{
          method:"POST",headers:{"content-type":"application/json"},
          body:JSON.stringify({message:{id:Number(inserted.id),displayName,message,createdAt:now,self:false}})
        }));
      }catch{}
    }
    return response({ok:true,message:{id:Number(inserted.id),displayName,message,createdAt:now,self:true}},201);
  }

  if (url.pathname === "/api/social/squad/assault" && request.method === "GET") {
    const playerId=await requirePlayer(request,env);
    if(!playerId)return response({error:"unauthorized"},401);
    const membership=await env.DB.prepare("SELECT squad_id FROM player_squad_members WHERE player_id=?").bind(playerId).first();
    if(!membership)return response({error:"squad_required"},403);
    const run=await env.DB.prepare("SELECT id,squad_id,region_id,task_index,combat_json,event_json,stage_type,action_seq,status,created_at,updated_at,finished_at FROM squad_expeditions WHERE squad_id=? ORDER BY created_at DESC LIMIT 1").bind(membership.squad_id).first();
    if(!run)return response({ok:true,assault:null});
    let combat={},event=null;try{combat=JSON.parse(run.combat_json||"{}");event=run.event_json?JSON.parse(run.event_json):null;}catch{return response({error:"squad_assault_state_corrupt"},409);}
    const rows=(await env.DB.prepare("SELECT m.player_id,m.member_state_json,m.status,m.contribution,p.public_id,p.username,p.first_name,p.updated_at,s.snapshot_json FROM squad_expedition_members m JOIN players p ON p.telegram_id=m.player_id LEFT JOIN player_saves s ON s.player_id=m.player_id WHERE m.run_id=? ORDER BY m.joined_at").bind(run.id).all()).results||[];
    const members=rows.map(row=>{let state={},snapshot={};try{state=JSON.parse(row.member_state_json||"{}");snapshot=JSON.parse(row.snapshot_json||"{}");}catch{}return {publicId:row.public_id,username:row.username||null,firstName:row.first_name||"Выживший",status:row.status,online:Number(row.updated_at)>=Math.floor(Date.now()/1000)-90,contribution:Number(row.contribution)||0,health:Math.max(0,Number(snapshot.health)||0),level:Math.max(1,Number(snapshot.level)||1),playerClass:typeof snapshot.playerClass==="string"?snapshot.playerClass:"scout",energy:Math.max(0,Math.min(6,Number(state.energy)||0)),self:row.player_id===playerId};});
    return response({ok:true,assault:{runId:run.id,regionId:run.region_id,taskIndex:Number(run.task_index)||0,stageType:run.stage_type||"combat",event,combat,actionSeq:Number(run.action_seq)||0,status:run.status,createdAt:run.created_at,updatedAt:run.updated_at,finishedAt:run.finished_at,members}});
  }

  if (url.pathname === "/api/social/squad/assault/start" && request.method === "POST") {
    const playerId=await requirePlayer(request,env);
    if(!playerId)return response({error:"unauthorized"},401);
    let body;try{body=await request.json();}catch{return response({error:"invalid_json"},400);}
    const regionId=String(body.regionId||"station"),taskIndex=body.taskIndex===undefined?0:Number(body.taskIndex),region=REGION_ENCOUNTERS[regionId];
    if(!region||!Number.isSafeInteger(taskIndex)||taskIndex!==0)return response({error:"invalid_expedition"},400);
    const membership=await env.DB.prepare("SELECT s.id,s.leader_id,m.role FROM player_squad_members m JOIN player_squads s ON s.id=m.squad_id WHERE m.player_id=?").bind(playerId).first();
    if(!membership)return response({error:"squad_required"},403);
    if(membership.role!=="leader"||membership.leader_id!==playerId)return response({error:"squad_leader_required"},403);
    const now=Math.floor(Date.now()/1000);
    const memberRows=(await env.DB.prepare("SELECT sm.player_id,ps.snapshot_json,p.updated_at FROM player_squad_members sm LEFT JOIN player_saves ps ON ps.player_id=sm.player_id JOIN players p ON p.telegram_id=sm.player_id WHERE sm.squad_id=? ORDER BY sm.joined_at").bind(membership.id).all()).results||[];
    await expirePlayerPvpDuels(env,memberRows.map(row=>row.player_id),now);
    if(!memberRows.length||memberRows.length>4)return response({error:"squad_members_unavailable"},409);
    const snapshots=[];
    for(const row of memberRows){
      if(Number(row.updated_at)<now-90)return response({error:"squad_member_offline"},409);
      if(!row.snapshot_json)return response({error:"squad_member_save_missing"},409);
      try{const snapshot=JSON.parse(row.snapshot_json);if(!Number.isFinite(Number(snapshot.health))||Number(snapshot.health)<=0)return response({error:"squad_member_unready"},409);snapshots.push(snapshot);}
      catch{return response({error:"squad_member_save_corrupt"},409);}
    }
    const activeSolo=await env.DB.prepare("SELECT er.id FROM player_squad_members sm JOIN expedition_runs er ON er.player_id=sm.player_id WHERE sm.squad_id=? AND er.status='active' LIMIT 1").bind(membership.id).first();
    if(activeSolo)return response({error:"squad_member_on_solo_expedition"},409);
    const averageLevel=snapshots.reduce((sum,snapshot)=>sum+Math.max(1,Number(snapshot.level)||1),0)/snapshots.length;
    const scale=enemyScale(averageLevel),enemyIndex=randomInt(region.enemies.length),encounter=region.enemies[enemyIndex];
    const hp=Math.round((encounter[1]+region.difficulty*3)*scale*(1+.32*(memberRows.length-1)));
    const attack=Math.round((encounter[2]+region.difficulty)*scale*(1+.1*(memberRows.length-1)));
    const enemy={name:encounter[0],maxHp:hp,hp,attack,baseAttack:attack,agility:encounter[3],skill:encounter[4],rarity:region.rarity[enemyIndex]};
    const combat={...enemy,energy:6,maxEnergy:6,turns:0,enemyStatuses:{},defeated:false,lost:false};
    const runId=crypto.randomUUID();
    let created;
    try{
      created=await env.DB.prepare("INSERT INTO squad_expeditions (id,squad_id,leader_id,region_id,task_index,encounter_json,combat_json,status,created_at,updated_at) SELECT ?,?,?,?,?,?,?,'active',?,? WHERE EXISTS (SELECT 1 FROM player_squad_members WHERE squad_id=? AND player_id=? AND role='leader') AND NOT EXISTS (SELECT 1 FROM squad_expeditions WHERE squad_id=? AND status='active') AND NOT EXISTS (SELECT 1 FROM player_squad_members sm JOIN expedition_runs er ON er.player_id=sm.player_id AND er.status='active' WHERE sm.squad_id=?) AND NOT EXISTS (SELECT 1 FROM player_squad_members sm LEFT JOIN player_saves ps ON ps.player_id=sm.player_id JOIN players p ON p.telegram_id=sm.player_id WHERE sm.squad_id=? AND (ps.player_id IS NULL OR COALESCE(json_extract(ps.snapshot_json,'$.health'),0)<=0 OR COALESCE(p.updated_at,0)<?)) AND (SELECT COUNT(*) FROM player_squad_members WHERE squad_id=?)=? RETURNING id").bind(runId,membership.id,playerId,regionId,taskIndex,JSON.stringify(enemy),JSON.stringify(combat),now,now,membership.id,playerId,membership.id,membership.id,membership.id,now-90,membership.id,memberRows.length).first();
    }catch{return response({error:"squad_assault_already_active"},409);}
    if(!created?.id)return response({error:"squad_assault_unavailable"},409);
    return response({ok:true,assault:{runId,regionId,taskIndex,combat,actionSeq:0,status:"active",members:memberRows.length}},201);
  }

  if (url.pathname === "/api/social/squad/assault/action" && request.method === "POST") {
    const playerId=await requirePlayer(request,env);
    if(!playerId)return response({error:"unauthorized"},401);
    let body;try{body=await request.json();}catch{return response({error:"invalid_json"},400);}
    const runId=String(body.runId||""),actionId=String(body.actionId||""),action=String(body.action||""),expectedSeq=body.expectedSeq;
    if(!runId||runId.length>64||!/^[a-zA-Z0-9._:-]{8,100}$/.test(actionId)||!Number.isSafeInteger(expectedSeq)||expectedSeq<0||action==="flee")return response({error:"invalid_squad_action"},400);
    const run=await env.DB.prepare("SELECT id,squad_id,region_id,task_index,combat_json,event_json,stage_type,action_seq,last_action_id,last_action_player_id,last_result_json,status FROM squad_expeditions WHERE id=?").bind(runId).first();
    const previousAction=await env.DB.prepare("SELECT run_id,player_id,result_json FROM squad_expedition_actions WHERE action_id=?").bind(actionId).first();
    if(previousAction){if(previousAction.run_id!==runId||previousAction.player_id!==playerId)return response({error:"squad_action_id_conflict"},409);try{return response({...JSON.parse(previousAction.result_json),replayed:true});}catch{return response({error:"squad_assault_result_corrupt"},500);}}
    if(!run)return response({error:"squad_assault_not_found"},404);
    if(run.last_action_id===actionId&&run.last_result_json){if(run.last_action_player_id!==playerId)return response({error:"squad_action_id_conflict"},409);try{return response({...JSON.parse(run.last_result_json),replayed:true});}catch{return response({error:"squad_assault_result_corrupt"},500);}}
    if(run.status!=="active")return response({error:"squad_assault_not_active"},409);
    if((run.stage_type||"combat")!=="combat")return response({error:"squad_assault_stage_not_combat"},409);
    const currentSeq=Number(run.action_seq)||0;
    if(expectedSeq!==currentSeq)return response({error:"stale_action",actionSeq:currentSeq},409);
    const rows=(await env.DB.prepare("SELECT m.player_id,m.member_state_json,m.status,m.contribution,s.snapshot_json,s.revision,s.schema_version,p.public_id,p.first_name FROM squad_expedition_members m JOIN player_saves s ON s.player_id=m.player_id JOIN players p ON p.telegram_id=m.player_id WHERE m.run_id=? ORDER BY m.joined_at").bind(runId).all()).results||[];
    const entries=[];
    for(const row of rows){try{entries.push({...row,memberState:JSON.parse(row.member_state_json||"{}"),snapshot:JSON.parse(row.snapshot_json||"{}")});}catch{return response({error:"squad_assault_state_corrupt"},409);}}
    const actor=entries.find(entry=>entry.player_id===playerId);
    if(!actor)return response({error:"squad_assault_member_required"},403);
    if(actor.status!=="active")return response({error:"squad_member_down"},409);
    let sharedCombat;try{sharedCombat=JSON.parse(run.combat_json||"{}");}catch{return response({error:"squad_assault_state_corrupt"},409);}
    const actorCombat={...sharedCombat,...actor.memberState,lost:false};
    const actorBefore=JSON.parse(JSON.stringify(actor.snapshot));
    const result=resolveServerCombatAction(actor.snapshot,actorCombat,action,run.region_id);
    if(result.error)return response({error:result.error,required:result.required,energy:result.energy},result.error==="invalid_combat_action"?400:409);
    const nextCombat={...sharedCombat};
    for(const key of ["hp","maxHp","attack","baseAttack","agility","skill","rarity","enemyStatuses","turns","defeated","phase","enemyGuard","statusResistances"])if(result.combat[key]!==undefined)nextCombat[key]=result.combat[key];
    const actorDown=!!result.combat.lost,contribution=Math.max(0,(Number(sharedCombat.hp)||0)-(Number(nextCombat.hp)||0));
    const allDown=actorDown&&entries.every(entry=>entry.player_id===playerId||entry.status==="down");
    const stageCompleted=!!nextCombat.defeated,finalStage=stageCompleted&&Number(run.task_index)>=7;
    const status=finalStage?"completed":allDown?"failed":"active";
    const stageType=stageCompleted?"intermission":"combat";
    nextCombat.lost=status==="failed";
    const actorState={energy:Number(result.combat.energy)||0,playerStatuses:result.combat.playerStatuses||{},playerArmor:result.combat.playerArmor||null,artifactShield:!!result.combat.artifactShield,pendingPlayerStatus:result.combat.pendingPlayerStatus||null,guaranteedDodge:!!result.combat.guaranteedDodge,nextDamageBoost:Number(result.combat.nextDamageBoost)||0,defending:!!result.combat.defending};
    const now=Math.floor(Date.now()/1000),nextSeq=currentSeq+1;
    let reward=null;
    const snapshotsToSave=[];
    if(stageCompleted&&result.combat.reward){
      const rewardData=result.combat.reward,rewardEntries=entries.map(entry=>({...entry,contribution:Math.max(0,Number(entry.contribution)||0)+(entry.player_id===playerId?contribution:0)}));
      const xpShares=splitSquadReward(rewardData.xp,rewardEntries),coinShares=splitSquadReward(rewardData.coins,rewardEntries);
      const xpBase=Math.min(...xpShares),coinBase=Math.min(...coinShares),actorIndex=entries.findIndex(entry=>entry.player_id===playerId);
      for(let index=0;index<entries.length;index++){
        const entry=entries[index];
        let snapshot=entry.player_id===playerId?result.snapshot:entry.snapshot;
        if(entry.player_id===playerId){
          snapshot.xp=Number(actorBefore.xp)||0;snapshot.level=Math.max(1,Number(actorBefore.level)||1);snapshot.skillPoints=Number(actorBefore.skillPoints)||0;snapshot.credits=Number(actorBefore.credits)||0;
        }
        const xpShare=xpShares[index],coinShare=coinShares[index];
        addServerXp(snapshot,xpShare);snapshot.credits=(Number(snapshot.credits)||0)+coinShare;
        snapshot.log=Array.isArray(snapshot.log)?snapshot.log:[];snapshot.log.unshift("Отрядная вылазка: доля награды +"+xpShare+" XP, +"+coinShare+" ₡.");snapshot.log=snapshot.log.slice(0,6);
        snapshotsToSave.push({playerId:entry.player_id,revision:Number(entry.revision),snapshot});
      }
      reward={xpPerMember:xpBase,creditsPerMember:coinBase,actorBonusXp:actorIndex>=0?xpShares[actorIndex]-xpBase:0,actorBonusCredits:actorIndex>=0?coinShares[actorIndex]-coinBase:0,
        shares:rewardEntries.map((entry,index)=>({publicId:entry.public_id,firstName:entry.first_name||"Выживший",contribution:entry.contribution,xp:xpShares[index],credits:coinShares[index]})),
        drop:rewardData.drop||null,quantity:Number(rewardData.qty)||0,extra:rewardData.extra||null};
    }else{
      snapshotsToSave.push({playerId,revision:Number(actor.revision),snapshot:result.snapshot});
    }
    const publicMembers=entries.map(entry=>({publicId:entry.public_id,firstName:entry.first_name||"Выживший",status:entry.player_id===playerId&&actorDown?"down":entry.status,contribution:Number(entry.contribution||0)+(entry.player_id===playerId?contribution:0)}));
    const publicResult={ok:true,runId,action,combat:nextCombat,notice:result.notice||"",effect:result.effect||"",reward,actor:{publicId:actor.public_id,health:result.snapshot.health,maxHealth:combatMaxHealth(result.snapshot,combatPlayerStats(result.snapshot)),energy:actorState.energy,status:actorDown?"down":"active"},snapshot:result.snapshot,cloudSave:{schemaVersion:Number(actor.schema_version)||1,revision:Number(actor.revision)+1,updatedAt:now},members:publicMembers,status,stageType,taskIndex:Number(run.task_index)||0,actionSeq:nextSeq};
    const revisionCase="CASE m.player_id "+entries.map(()=> "WHEN ? THEN ?").join(" ")+" ELSE -1 END";
    const guardValues=entries.flatMap(entry=>[entry.player_id,Number(entry.revision)]);
    const runSql="UPDATE squad_expeditions SET combat_json=?,stage_type=?,event_json=NULL,action_seq=action_seq+1,last_action_id=?,last_action_player_id=?,last_result_json=?,status=?,updated_at=?,finished_at=? WHERE id=? AND status='active' AND action_seq=? AND (SELECT COUNT(*) FROM squad_expedition_members WHERE run_id=?)=? AND NOT EXISTS (SELECT 1 FROM squad_expedition_members m LEFT JOIN player_saves ps ON ps.player_id=m.player_id WHERE m.run_id=? AND (ps.player_id IS NULL OR ps.revision!="+revisionCase+"))";
    const runValues=[JSON.stringify(nextCombat),stageType,actionId,playerId,JSON.stringify(publicResult),status,now,status==="active"?null:now,runId,currentSeq,runId,entries.length,runId,...guardValues];
    const runStatement=env.DB.prepare(runSql).bind(...runValues);
    const statements=[runStatement];
    for(const entry of snapshotsToSave){
      statements.push(env.DB.prepare("UPDATE player_saves SET snapshot_json=?,revision=revision+1,updated_at=? WHERE player_id=? AND revision=? AND EXISTS (SELECT 1 FROM squad_expeditions WHERE id=? AND action_seq=? AND last_action_id=?)").bind(JSON.stringify(entry.snapshot),now,entry.playerId,entry.revision,runId,nextSeq,actionId));
    }
    statements.push(env.DB.prepare("UPDATE squad_expedition_members SET member_state_json=?,status=?,contribution=contribution+?,last_action_seq=? WHERE run_id=? AND player_id=? AND status='active' AND EXISTS (SELECT 1 FROM squad_expeditions WHERE id=? AND action_seq=? AND last_action_id=?)").bind(JSON.stringify(actorState),actorDown?"down":"active",contribution,nextSeq,runId,playerId,runId,nextSeq,actionId));
    statements.push(env.DB.prepare("INSERT INTO squad_expedition_actions (action_id,run_id,player_id,action_seq,result_json,created_at) VALUES (?,?,?,?,?,?)").bind(actionId,runId,playerId,nextSeq,JSON.stringify(publicResult),now));
    const writes=await env.DB.batch(statements);
    if(Number(writes?.[0]?.meta?.changes||0)!==1||writes.slice(1).some(item=>Number(item?.meta?.changes||0)!==1))return response({error:"squad_action_conflict"},409);
    return response(publicResult);
  }


  if (url.pathname === "/api/social/squad/assault/advance" && request.method === "POST") {
    const playerId=await requirePlayer(request,env);if(!playerId)return response({error:"unauthorized"},401);
    let body;try{body=await request.json();}catch{return response({error:"invalid_json"},400);}
    const runId=String(body.runId||""),actionId=String(body.actionId||""),expectedSeq=body.expectedSeq;
    if(!runId||runId.length>64||!/^[a-zA-Z0-9._:-]{8,100}$/.test(actionId)||!Number.isSafeInteger(expectedSeq)||expectedSeq<0)return response({error:"invalid_advance_request"},400);
    const run=await env.DB.prepare("SELECT id,squad_id,leader_id,region_id,task_index,action_seq,stage_type,status FROM squad_expeditions WHERE id=?").bind(runId).first();
    if(!run)return response({error:"squad_assault_not_found"},404);
    const previous=await env.DB.prepare("SELECT run_id,player_id,result_json FROM squad_expedition_actions WHERE action_id=?").bind(actionId).first();
    if(previous){if(previous.run_id!==runId||previous.player_id!==playerId)return response({error:"squad_action_id_conflict"},409);try{return response({...JSON.parse(previous.result_json),replayed:true});}catch{return response({error:"squad_assault_result_corrupt"},500);}}
    if(run.status!=="active"||run.stage_type!=="intermission")return response({error:"squad_assault_not_ready_to_advance"},409);
    if(run.leader_id!==playerId)return response({error:"squad_leader_required"},403);
    const currentSeq=Number(run.action_seq)||0;if(expectedSeq!==currentSeq)return response({error:"stale_action",actionSeq:currentSeq},409);
    const taskIndex=(Number(run.task_index)||0)+1;if(taskIndex>7)return response({error:"squad_assault_route_complete"},409);
    const members=(await env.DB.prepare("SELECT s.snapshot_json FROM squad_expedition_members m JOIN player_saves s ON s.player_id=m.player_id WHERE m.run_id=?").bind(runId).all()).results||[];
    if(!members.length)return response({error:"squad_assault_members_missing"},409);
    let levels=[];try{levels=members.map(row=>Math.max(1,Number(JSON.parse(row.snapshot_json).level)||1));}catch{return response({error:"squad_member_save_corrupt"},409);}
    const averageLevel=levels.reduce((sum,value)=>sum+value,0)/levels.length,scale=enemyScale(averageLevel),now=Math.floor(Date.now()/1000),world=await getWorldRegion(env,run.region_id,now);
    const region=REGION_ENCOUNTERS[run.region_id];if(!region)return response({error:"invalid_region"},409);
    const danger=Math.max(.05,Math.min(.85,region.danger+(Number(world.threat)-50)/1000+(Number(world.event_danger_delta)||0)));
    const willFight=randomInt(10000)<Math.floor(danger*10000);
    let stageType,event=null,enemy=null,combat={};
    if(willFight){
      const enemyIndex=randomInt(region.enemies.length),encounter=region.enemies[enemyIndex],hp=Math.round((encounter[1]+region.difficulty*3)*scale*(1+.32*(members.length-1))),attack=Math.round((encounter[2]+region.difficulty)*scale*(1+.1*(members.length-1)));
      enemy={name:encounter[0],maxHp:hp,hp,attack,baseAttack:attack,agility:encounter[3],skill:encounter[4],rarity:region.rarity[enemyIndex]};
      combat={...enemy,energy:6,maxEnergy:6,turns:0,enemyStatuses:{},defeated:false,lost:false};stageType="combat";
    }else{event=rollServerEvent(run.region_id);stageType="event";}
    const nextSeq=currentSeq+1,assault={runId,regionId:run.region_id,taskIndex,stageType,event,combat,actionSeq:nextSeq,status:"active"};
    const publicResult={ok:true,assault};
    const runStmt=env.DB.prepare("UPDATE squad_expeditions SET task_index=?,stage_type=?,event_json=?,encounter_json=?,combat_json=?,action_seq=action_seq+1,last_action_id=?,last_action_player_id=?,last_result_json=?,updated_at=? WHERE id=? AND status='active' AND stage_type='intermission' AND action_seq=? AND leader_id=?")
      .bind(taskIndex,stageType,event?JSON.stringify(event):null,enemy?JSON.stringify(enemy):null,JSON.stringify(combat),actionId,playerId,JSON.stringify(publicResult),now,runId,currentSeq,playerId);
    const actionStmt=env.DB.prepare("INSERT INTO squad_expedition_actions (action_id,run_id,player_id,action_seq,result_json,created_at) VALUES (?,?,?,?,?,?)").bind(actionId,runId,playerId,nextSeq,JSON.stringify(publicResult),now);
    const writes=await env.DB.batch([runStmt,actionStmt]);
    if(Number(writes?.[0]?.meta?.changes||0)!==1||Number(writes?.[1]?.meta?.changes||0)!==1)return response({error:"squad_advance_conflict"},409);
    return response(publicResult);
  }

  if (url.pathname === "/api/social/squad/assault/event/resolve" && request.method === "POST") {
    const playerId=await requirePlayer(request,env);if(!playerId)return response({error:"unauthorized"},401);
    let body;try{body=await request.json();}catch{return response({error:"invalid_json"},400);}
    const runId=String(body.runId||""),actionId=String(body.actionId||""),choiceId=String(body.choiceId||""),expectedSeq=body.expectedSeq;
    if(!runId||runId.length>64||!/^[a-zA-Z0-9._:-]{8,100}$/.test(actionId)||!Number.isSafeInteger(expectedSeq)||expectedSeq<0||!choiceId)return response({error:"invalid_squad_event_request"},400);
    const run=await env.DB.prepare("SELECT id,squad_id,region_id,task_index,event_json,stage_type,action_seq,status FROM squad_expeditions WHERE id=?").bind(runId).first();
    if(!run)return response({error:"squad_assault_not_found"},404);
    const previous=await env.DB.prepare("SELECT run_id,player_id,result_json FROM squad_expedition_actions WHERE action_id=?").bind(actionId).first();
    if(previous){if(previous.run_id!==runId||previous.player_id!==playerId)return response({error:"squad_action_id_conflict"},409);try{return response({...JSON.parse(previous.result_json),replayed:true});}catch{return response({error:"squad_assault_result_corrupt"},500);}}
    if(run.status!=="active"||run.stage_type!=="event")return response({error:"squad_assault_event_not_active"},409);
    const currentSeq=Number(run.action_seq)||0;if(expectedSeq!==currentSeq)return response({error:"stale_action",actionSeq:currentSeq},409);
    const rows=(await env.DB.prepare("SELECT m.player_id,m.member_state_json,m.status,m.contribution,s.snapshot_json,s.revision,s.schema_version,p.public_id,p.first_name FROM squad_expedition_members m JOIN player_saves s ON s.player_id=m.player_id JOIN players p ON p.telegram_id=m.player_id WHERE m.run_id=? ORDER BY m.joined_at").bind(runId).all()).results||[];
    const entries=[];for(const row of rows){try{entries.push({...row,memberState:JSON.parse(row.member_state_json||"{}"),snapshot:JSON.parse(row.snapshot_json||"{}")});}catch{return response({error:"squad_assault_state_corrupt"},409);}}
    const actor=entries.find(entry=>entry.player_id===playerId);if(!actor)return response({error:"squad_assault_member_required"},403);if(actor.status!=="active")return response({error:"squad_member_down"},409);
    let event;try{event=JSON.parse(run.event_json||"null");}catch{return response({error:"squad_event_state_corrupt"},409);}if(!event)return response({error:"squad_event_missing"},409);
    const now=Math.floor(Date.now()/1000),world=await getWorldRegion(env,run.region_id,now),actorBefore=JSON.parse(JSON.stringify(actor.snapshot)),outcome=resolveServerEvent(actor.snapshot,{...run,event,world},choiceId);
    if(outcome.error)return response({error:outcome.error},400);
    const xpShares=splitSquadReward(outcome.xp,entries),coinShares=splitSquadReward(outcome.coins,entries),xpBase=Math.min(...xpShares),coinBase=Math.min(...coinShares),actorIndex=entries.findIndex(entry=>entry.player_id===playerId),snapshotsToSave=[];
    for(let index=0;index<entries.length;index++){
      const entry=entries[index],snapshot=entry.player_id===playerId?actor.snapshot:entry.snapshot;
      if(entry.player_id===playerId){snapshot.xp=Number(actorBefore.xp)||0;snapshot.level=Math.max(1,Number(actorBefore.level)||1);snapshot.skillPoints=Number(actorBefore.skillPoints)||0;snapshot.credits=Number(actorBefore.credits)||0;}
      const xpShare=xpShares[index],coinShare=coinShares[index];
      addServerXp(snapshot,xpShare);snapshot.credits=(Number(snapshot.credits)||0)+coinShare;
      snapshot.log=Array.isArray(snapshot.log)?snapshot.log:[];snapshot.log.unshift("Отрядная вылазка: доля события +"+xpShare+" XP, +"+coinShare+" ₡.");snapshot.log=snapshot.log.slice(0,6);
      snapshotsToSave.push({playerId:entry.player_id,revision:Number(entry.revision),snapshot});
    }
    const safeChoice=["careful","bypass","scan","stabilize"].includes(choiceId),stabilityDelta=safeChoice?2:-1,threatDelta=safeChoice?-2:2,salvageDelta=safeChoice?-1:2;
    const status=Number(run.task_index)>=7?"completed":"active",stageType="intermission",nextSeq=currentSeq+1;
    const publicMembers=entries.map(entry=>({publicId:entry.public_id,firstName:entry.first_name||"Выживший",status:entry.status,contribution:Number(entry.contribution)||0}));
    const publicResult={ok:true,runId,choice:choiceId,event:{rarity:event.rarity,title:event.title},outcome,reward:{xpPerMember:xpBase,creditsPerMember:coinBase,actorBonusXp:actorIndex>=0?xpShares[actorIndex]-xpBase:0,actorBonusCredits:actorIndex>=0?coinShares[actorIndex]-coinBase:0,shares:entries.map((entry,index)=>({publicId:entry.public_id,firstName:entry.first_name||"Выживший",contribution:Math.max(0,Number(entry.contribution)||0),xp:xpShares[index],credits:coinShares[index]}))},snapshot:actor.snapshot,cloudSave:{schemaVersion:Number(actor.schema_version)||1,revision:Number(actor.revision)+1,updatedAt:now},worldContribution:{regionId:run.region_id,stability:stabilityDelta,threat:threatDelta},members:publicMembers,status,stageType,taskIndex:Number(run.task_index)||0,actionSeq:nextSeq};
    const eventState={...event,lastResult:{...publicResult,snapshot:undefined}};
    const revisionCase="CASE m.player_id "+entries.map(()=> "WHEN ? THEN ?").join(" ")+" ELSE -1 END",guardValues=entries.flatMap(entry=>[entry.player_id,Number(entry.revision)]);
    const runSql="UPDATE squad_expeditions SET stage_type=?,event_json=?,action_seq=action_seq+1,last_action_id=?,last_action_player_id=?,last_result_json=?,status=?,updated_at=?,finished_at=? WHERE id=? AND status='active' AND stage_type='event' AND action_seq=? AND (SELECT COUNT(*) FROM squad_expedition_members WHERE run_id=?)=? AND NOT EXISTS (SELECT 1 FROM squad_expedition_members m LEFT JOIN player_saves ps ON ps.player_id=m.player_id WHERE m.run_id=? AND (ps.player_id IS NULL OR ps.revision!="+revisionCase+"))";
    const runValues=[stageType,JSON.stringify(eventState),actionId,playerId,JSON.stringify(publicResult),status,now,status==="active"?null:now,runId,currentSeq,runId,entries.length,runId,...guardValues];
    const runStmt=env.DB.prepare(runSql).bind(...runValues),statements=[runStmt];
    for(const entry of snapshotsToSave)statements.push(env.DB.prepare("UPDATE player_saves SET snapshot_json=?,revision=revision+1,updated_at=? WHERE player_id=? AND revision=? AND EXISTS (SELECT 1 FROM squad_expeditions WHERE id=? AND action_seq=? AND last_action_id=?)").bind(JSON.stringify(entry.snapshot),now,entry.playerId,entry.revision,runId,nextSeq,actionId));
    statements.push(env.DB.prepare("UPDATE squad_expedition_members SET last_action_seq=? WHERE run_id=? AND player_id=? AND status='active' AND EXISTS (SELECT 1 FROM squad_expeditions WHERE id=? AND action_seq=? AND last_action_id=?)").bind(nextSeq,runId,playerId,runId,nextSeq,actionId));
    const base=WORLD_REGION_DEFAULTS[run.region_id],worldStmt=env.DB.prepare("INSERT INTO world_regions (region_id,stability,threat,salvage_pressure,event_cycle,event_id,event_title,event_description,event_danger_delta,event_loot_bonus,event_started_at,event_expires_at,revision,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,1,?) ON CONFLICT(region_id) DO UPDATE SET stability=MAX(0,MIN(100,world_regions.stability+?)),threat=MAX(0,MIN(100,world_regions.threat+?)),salvage_pressure=MAX(0,MIN(100,world_regions.salvage_pressure+?)),revision=world_regions.revision+1,updated_at=excluded.updated_at")
      .bind(run.region_id,Math.max(0,Math.min(100,base.stability+stabilityDelta)),Math.max(0,Math.min(100,base.threat+threatDelta)),Math.max(0,Math.min(100,base.salvage+salvageDelta)),world.event_cycle,world.event_id,world.event_title,world.event_description,world.event_danger_delta,world.event_loot_bonus,world.event_started_at,world.event_expires_at,now,stabilityDelta,threatDelta,salvageDelta);
    const historyStmt=env.DB.prepare("INSERT INTO world_region_history (region_id,player_id,run_id,choice_id,stability_delta,threat_delta,salvage_delta,created_at) VALUES (?,?,?,?,?,?,?,?)").bind(run.region_id,playerId,runId,choiceId,stabilityDelta,threatDelta,salvageDelta,now);
    statements.push(worldStmt,historyStmt);
    statements.push(env.DB.prepare("INSERT INTO squad_expedition_actions (action_id,run_id,player_id,action_seq,result_json,created_at) VALUES (?,?,?,?,?,?)").bind(actionId,runId,playerId,nextSeq,JSON.stringify(publicResult),now));
    const writes=await env.DB.batch(statements);
    if(Number(writes?.[0]?.meta?.changes||0)!==1||writes.slice(1).some(item=>Number(item?.meta?.changes||0)!==1))return response({error:"squad_event_conflict"},409);
    return response(publicResult);
  }

  if (url.pathname === "/api/expeditions/active" && request.method === "GET") {
    const playerId = await requirePlayer(request, env);
    if (!playerId) return response({ error: "unauthorized" }, 401);
    const requestedRunId = String(url.searchParams.get("runId") || "").trim();
    const run = requestedRunId
      ? await env.DB.prepare("SELECT id, region_id, task_index, encounter_json, event_json, combat_json, action_seq, last_action_id, status, created_at FROM expedition_runs WHERE player_id = ? AND id = ? LIMIT 1").bind(playerId, requestedRunId).first()
      : await env.DB.prepare("SELECT id, region_id, task_index, encounter_json, event_json, combat_json, action_seq, last_action_id, status, created_at FROM expedition_runs WHERE player_id = ? AND status = 'active' LIMIT 1").bind(playerId).first();
    return response({ ok: true, expedition: run ? { runId: run.id, regionId: run.region_id, taskIndex: run.task_index, enemy: run.encounter_json ? JSON.parse(run.encounter_json) : null, event: run.event_json ? JSON.parse(run.event_json) : null, combat: run.combat_json ? JSON.parse(run.combat_json) : null, actionSeq: Number(run.action_seq)||0, status: run.status, combatFeatures:["stealthAvoid"], createdAt: run.created_at } : null });
  }

  if (url.pathname === "/api/expeditions/action" && request.method === "POST") {
    const playerId = await requirePlayer(request, env);
    if (!playerId) return response({ error: "unauthorized" }, 401);
    let body; try { body = await request.json(); } catch { return response({ error: "invalid_json" }, 400); }
    const runId = String(body.runId || ""), actionId = String(body.actionId || ""), action = String(body.action || "");
    const expectedSeq = Number(body.expectedSeq);
    if (!runId || runId.length > 64 || !/^[a-zA-Z0-9._:-]{8,100}$/.test(actionId) || !Number.isInteger(expectedSeq) || expectedSeq < 0) return response({ error: "invalid_action_request" }, 400);
    const run = await env.DB.prepare("SELECT id, region_id, task_index, encounter_json, combat_json, action_seq, last_action_id, status FROM expedition_runs WHERE id = ? AND player_id = ?").bind(runId,playerId).first();
    if (!run) return response({ error: "expedition_not_found" }, 404);
    if (run.last_action_id === actionId && run.combat_json) {
      const previous = JSON.parse(run.combat_json);
      if (previous.lastResult) {
        const replayCombat={...previous};delete replayCombat.lastResult;
        return response({ ...previous.lastResult, combat:replayCombat, actionSeq:Number(run.action_seq)||0, replayed:true });
      }
    }
    if (run.status !== "active") return response({ error: "expedition_not_active" }, 409);
    const currentSeq = Number(run.action_seq)||0;
    if (expectedSeq !== currentSeq) return response({ error: "stale_action", actionSeq: currentSeq }, 409);
    const saved = await env.DB.prepare("SELECT snapshot_json, revision, schema_version FROM player_saves WHERE player_id = ?").bind(playerId).first();
    if (!saved) return response({ error: "save_not_migrated" }, 409);
    let snapshot; try { snapshot = JSON.parse(saved.snapshot_json); } catch { return response({ error: "save_corrupt" }, 409); }
    const enemy = run.encounter_json ? JSON.parse(run.encounter_json) : null;
    if (!enemy) return response({ error: "no_combat_encounter" }, 409);
    let combat;
    try { combat = run.combat_json ? JSON.parse(run.combat_json) : null; } catch { return response({ error: "combat_state_corrupt" }, 409); }
    if (!combat) combat = { ...enemy, name:enemy.name, hp:enemy.hp, maxHp:enemy.maxHp, attack:enemy.attack, baseAttack:enemy.baseAttack||enemy.attack, agility:enemy.agility, skill:enemy.skill, rarity:enemy.rarity, energy:2, maxEnergy:6, turns:0, phase:enemy.phase||1, taskIndex:run.task_index, enemyStatuses:{}, playerStatuses:{} };
    const result = resolveServerCombatAction(snapshot,combat,action,run.region_id);
    if (result.error) return response({ error:result.error, required:result.required, energy:result.energy }, result.error === "invalid_combat_action" ? 400 : 409);
    const nextSeq = currentSeq + 1, now = Math.floor(Date.now()/1000);
    const status = result.combat.defeated ? "completed" : result.combat.lost || result.combat.avoided ? "abandoned" : "active";
    const publicResult = { ok:true, action, combat:result.combat, notice:result.notice || "", effect:result.effect || "", reward:result.combat.reward || null, player:{health:snapshot.health,maxHealth:combatMaxHealth(snapshot,combatPlayerStats(snapshot)),xp:snapshot.xp,level:snapshot.level,credits:snapshot.credits,inventory:snapshot.inventory}, snapshot, status, cloudSave:{schemaVersion:Number(saved.schema_version)||1,revision:Number(saved.revision)+1,updatedAt:now} };
    result.combat.lastResult = { ok:true, action, notice:publicResult.notice, effect:publicResult.effect, reward:publicResult.reward, player:publicResult.player, status, cloudSave:publicResult.cloudSave };
    const saveStatement = env.DB.prepare("UPDATE player_saves SET snapshot_json = ?, revision = revision + 1, updated_at = ? WHERE player_id = ? AND revision = ? AND EXISTS (SELECT 1 FROM expedition_runs WHERE id = ? AND player_id = ? AND status = 'active' AND action_seq = ?)").bind(JSON.stringify(snapshot),now,playerId,Number(saved.revision),runId,playerId,currentSeq);
    const runStatement = env.DB.prepare("UPDATE expedition_runs SET combat_json = ?, action_seq = action_seq + 1, last_action_id = ?, status = ?, finished_at = ? WHERE id = ? AND player_id = ? AND status = 'active' AND action_seq = ? AND EXISTS (SELECT 1 FROM player_saves WHERE player_id = ? AND revision = ?)").bind(JSON.stringify(result.combat),actionId,status,status === "active" ? null : now,runId,playerId,currentSeq,playerId,Number(saved.revision)+1);
    const writes = await env.DB.batch([saveStatement,runStatement]);
    const savedChanges = Number(writes?.[0]?.meta?.changes || 0), runChanges = Number(writes?.[1]?.meta?.changes || 0);
    if (savedChanges !== 1 || runChanges !== 1) return response({ error:"concurrent_action_conflict" },409);
    return response({ ...publicResult, actionSeq:nextSeq });
  }

  if (url.pathname === "/api/expeditions/event/resolve" && request.method === "POST") {
    const playerId=await requirePlayer(request,env);if(!playerId)return response({error:"unauthorized"},401);
    let body;try{body=await request.json();}catch{return response({error:"invalid_json"},400);}
    const runId=String(body.runId||""),actionId=String(body.actionId||""),choiceId=String(body.choiceId||""),expectedSeq=body.expectedSeq,expectedRevision=body.expectedRevision;
    if(!runId||runId.length>64||!/^[a-zA-Z0-9._:-]{8,100}$/.test(actionId)||!Number.isSafeInteger(expectedSeq)||expectedSeq<0||!Number.isSafeInteger(expectedRevision)||expectedRevision<1)return response({error:"invalid_event_request"},400);
    const run=await env.DB.prepare("SELECT id,region_id,task_index,event_json,action_seq,last_action_id,status FROM expedition_runs WHERE id=? AND player_id=?").bind(runId,playerId).first();
    if(!run)return response({error:"expedition_not_found"},404);
    if(run.last_action_id===actionId&&run.event_json){
      let prior;try{prior=JSON.parse(run.event_json).lastResult;}catch{}
      if(prior){
        const savedReplay=await env.DB.prepare("SELECT snapshot_json,revision,schema_version FROM player_saves WHERE player_id=?").bind(playerId).first();
        if(!savedReplay)return response({error:"player_save_unavailable"},404);
        let replaySnapshot;try{replaySnapshot=JSON.parse(savedReplay.snapshot_json);}catch{return response({error:"save_corrupt"},409);}
        return response({...prior,snapshot:replaySnapshot,cloudSave:{schemaVersion:Number(savedReplay.schema_version)||1,revision:Number(savedReplay.revision)||1,updatedAt:prior.cloudSave?.updatedAt||0},actionSeq:Number(run.action_seq)||0,replayed:true});
      }
    }
    if(run.status!=="active")return response({error:"expedition_not_active"},409);
    if(Number(run.action_seq)!==expectedSeq)return response({error:"stale_action",actionSeq:Number(run.action_seq)||0},409);
    const saved=await env.DB.prepare("SELECT snapshot_json,revision,schema_version FROM player_saves WHERE player_id=?").bind(playerId).first();
    if(!saved)return response({error:"player_save_unavailable"},404);
    if(Number(saved.revision)!==expectedRevision)return response({error:"cloud_save_conflict",revision:Number(saved.revision)},409);
    let snapshot,event;try{snapshot=JSON.parse(saved.snapshot_json);event=JSON.parse(run.event_json||"null");}catch{return response({error:"event_state_corrupt"},409);}
    if(!event)return response({error:"no_event_encounter"},409);
    const now=Math.floor(Date.now()/1000),world=await getWorldRegion(env,run.region_id,now);
    const outcome=resolveServerEvent(snapshot,{...run,event,world},choiceId);if(outcome.error)return response({error:outcome.error},400);
    const nextSeq=expectedSeq+1,publicResult={ok:true,status:"completed",choice:choiceId,event:{rarity:event.rarity,title:event.title},outcome,snapshot,worldContribution:{regionId:run.region_id,stability:["careful","bypass","scan","stabilize"].includes(choiceId)?2:-1,threat:["careful","bypass","scan","stabilize"].includes(choiceId)?-2:2},cloudSave:{schemaVersion:Number(saved.schema_version)||1,revision:expectedRevision+1,updatedAt:now}};
    const eventState={...event,lastResult:{...publicResult,snapshot:undefined}};
    const saveStmt=env.DB.prepare("UPDATE player_saves SET snapshot_json=?,revision=revision+1,updated_at=? WHERE player_id=? AND revision=? AND EXISTS (SELECT 1 FROM expedition_runs WHERE id=? AND player_id=? AND status='active' AND action_seq=?)").bind(JSON.stringify(snapshot),now,playerId,expectedRevision,runId,playerId,expectedSeq);
    const runStmt=env.DB.prepare("UPDATE expedition_runs SET event_json=?,action_seq=action_seq+1,last_action_id=?,status='completed',finished_at=? WHERE id=? AND player_id=? AND status='active' AND action_seq=? AND EXISTS (SELECT 1 FROM player_saves WHERE player_id=? AND revision=?)").bind(JSON.stringify(eventState),actionId,now,runId,playerId,expectedSeq,playerId,expectedRevision+1);
    const safeChoice=["careful","bypass","scan","stabilize"].includes(choiceId),stabilityDelta=safeChoice?2:-1,threatDelta=safeChoice?-2:2,salvageDelta=safeChoice?-1:2;
    const base=WORLD_REGION_DEFAULTS[run.region_id],worldStmt=env.DB.prepare("INSERT INTO world_regions (region_id,stability,threat,salvage_pressure,event_cycle,event_id,event_title,event_description,event_danger_delta,event_loot_bonus,event_started_at,event_expires_at,revision,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,1,?) ON CONFLICT(region_id) DO UPDATE SET stability=MAX(0,MIN(100,world_regions.stability+?)),threat=MAX(0,MIN(100,world_regions.threat+?)),salvage_pressure=MAX(0,MIN(100,world_regions.salvage_pressure+?)),revision=world_regions.revision+1,updated_at=excluded.updated_at")
      .bind(run.region_id,Math.max(0,Math.min(100,base.stability+stabilityDelta)),Math.max(0,Math.min(100,base.threat+threatDelta)),Math.max(0,Math.min(100,base.salvage+salvageDelta)),world.event_cycle,world.event_id,world.event_title,world.event_description,world.event_danger_delta,world.event_loot_bonus,world.event_started_at,world.event_expires_at,now,stabilityDelta,threatDelta,salvageDelta);
    const historyStmt=env.DB.prepare("INSERT INTO world_region_history (region_id,player_id,run_id,choice_id,stability_delta,threat_delta,salvage_delta,created_at) VALUES (?,?,?,?,?,?,?,?)").bind(run.region_id,playerId,runId,choiceId,stabilityDelta,threatDelta,salvageDelta,now);
    const writes=await env.DB.batch([saveStmt,runStmt,worldStmt,historyStmt]);const writeChanges=writes.map(result=>Number(result?.meta?.changes||0));const conflictIndex=writeChanges.findIndex((changes,index)=>index===1?changes<1:changes!==1);if(conflictIndex!==-1)return response({error:"concurrent_action_conflict",conflictAt:["player_save","expedition_run","world_region","world_history"][conflictIndex],writeChanges},409);
    return response(publicResult);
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
    const squadActive=await env.DB.prepare("SELECT se.id FROM squad_expedition_members sm JOIN squad_expeditions se ON se.id=sm.run_id WHERE sm.player_id=? AND se.status='active' LIMIT 1").bind(playerId).first();
    if(squadActive)return response({error:"squad_expedition_active"},409);
    const health = Number(snapshot.health), level = Math.max(1, Math.floor(Number(snapshot.level) || 1));
    if (!Number.isFinite(health) || health <= 0) return response({ error: "insufficient_health" }, 409);
    const now=Math.floor(Date.now()/1000);await expirePlayerPvpDuels(env,[playerId],now);
    const scale=enemyScale(level),runId=crypto.randomUUID();
    const isWorldBoss=body.worldBoss===true;
    if(isWorldBoss){ensureServerWorldOps(snapshot);const contract=snapshot.worldOps.contracts[regionId];if(snapshot.story?.completed!==true||contract.runs<2||contract.bossDone)return response({error:"world_contract_boss_unavailable"},409);}
    const isStoryBoss=serverBossForExpedition(snapshot,regionId,taskIndex),isBoss=isWorldBoss||isStoryBoss||randomFloat()<.012;
    let enemy=null,event=null;
    if(isBoss){
      const boss=SERVER_BOSSES[regionId],hp=Math.round((boss.hp+region.difficulty*10)*scale),attack=Math.round((boss.attack+region.difficulty)*scale);
      enemy={name:boss.name,maxHp:hp,hp,attack,baseAttack:attack,agility:5,skill:boss.moves[0],rarity:"divine",boss:true,bossRegion:regionId,worldBoss:isWorldBoss,phase:1,statusResistances:boss.resistances};
    }else{
      const enemyIndex=randomInt(region.enemies.length),encounter=region.enemies[enemyIndex],world=await getWorldRegion(env,regionId,now);
      const danger=Math.max(.05,Math.min(.85,region.danger+(Number(world.threat)-50)/1000+(Number(world.event_danger_delta)||0)));
      const willFight=randomInt(10000)<Math.floor(danger*10000);
      event=willFight?null:rollServerEvent(regionId);
      if(willFight){const hp=Math.round((encounter[1]+region.difficulty*3)*scale),attack=Math.round((encounter[2]+region.difficulty)*scale);enemy={name:encounter[0],maxHp:hp,hp,attack,agility:encounter[3],skill:encounter[4],rarity:region.rarity[enemyIndex]};}
    }
    try {
      await env.DB.prepare("INSERT INTO expedition_runs (id, player_id, region_id, task_index, encounter_json, event_json, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 'active', ?)").bind(runId, playerId, regionId, taskIndex, JSON.stringify(enemy), JSON.stringify(event), now).run();
    } catch { return response({ error: "expedition_already_active" }, 409); }
    return response({ ok: true, runId, regionId, taskIndex, enemy, event, status: "active", serverAuthoritative: true, combatFeatures:["stealthAvoid"] }, 201);
  }

  if (url.pathname === "/api/player/gear" && request.method === "POST") {
    const playerId = await requirePlayer(request, env);
    if (!playerId) return response({ error: "unauthorized" }, 401);
    let body; try { body = await request.json(); } catch { return response({ error: "invalid_json" }, 400); }
    const action = body.action, itemId = typeof body.itemId === "string" ? body.itemId : "", slot = typeof body.slot === "string" ? body.slot : "";
    const expectedRevision = body.expectedRevision;
    if (!["equip","unequip"].includes(action) || typeof expectedRevision !== "number" || !Number.isSafeInteger(expectedRevision) || expectedRevision < 1) return response({ error: "invalid_gear_request" }, 400);
    if (action === "equip" && !serverGearSlot(itemId)) return response({ error: "unknown_equipment" }, 400);
    if (action === "unequip" && !["head","body","legs","feet","hands","back"].includes(slot)) return response({ error: "invalid_equipment_slot" }, 400);
    const saved = await env.DB.prepare("SELECT snapshot_json, revision FROM player_saves WHERE player_id = ?").bind(playerId).first();
    if (!saved) return response({ error: "player_save_unavailable" }, 404);
    if (Number(saved.revision) !== expectedRevision) return response({ error: "cloud_save_conflict", revision: Number(saved.revision) }, 409);
    let snapshot; try { snapshot = JSON.parse(saved.snapshot_json); } catch { return response({ error: "save_corrupt" }, 409); }
    snapshot.inventory = snapshot.inventory && typeof snapshot.inventory === "object" && !Array.isArray(snapshot.inventory) ? snapshot.inventory : {};
    snapshot.equipment = snapshot.equipment && typeof snapshot.equipment === "object" && !Array.isArray(snapshot.equipment) ? snapshot.equipment : {};
    const targetSlot = action === "equip" ? serverGearSlot(itemId) : slot;
    if (action === "equip") {
      if (!Number.isSafeInteger(Number(snapshot.inventory[itemId])) || Number(snapshot.inventory[itemId]) < 1) return response({ error: "item_not_owned" }, 409);
      const previous = snapshot.equipment[targetSlot];
      if (previous) snapshot.inventory[previous] = (Number(snapshot.inventory[previous]) || 0) + 1;
      snapshot.inventory[itemId] = Number(snapshot.inventory[itemId]) - 1;
      if (!snapshot.inventory[itemId]) delete snapshot.inventory[itemId];
      snapshot.equipment[targetSlot] = itemId;
    } else {
      const previous = snapshot.equipment[targetSlot];
      if (!previous) return response({ error: "equipment_slot_empty" }, 409);
      snapshot.inventory[previous] = (Number(snapshot.inventory[previous]) || 0) + 1;
      snapshot.equipment[targetSlot] = null;
    }
    snapshot.health = Math.max(0, Math.min(combatMaxHealth(snapshot, combatPlayerStats(snapshot)), Number(snapshot.health) || 0));
    const now = Math.floor(Date.now() / 1000);
    const update = await updatePlayerSnapshotUnlocked(env,playerId,expectedRevision,snapshot,now);
    if(Number(update.meta?.changes||0)!==1)return response({error:update.lock||"cloud_save_conflict"},409);
    return response({ ok: true, action, slot: targetSlot, snapshot, cloudSave: { schemaVersion: Number(saved.schema_version) || 1, revision: expectedRevision + 1, updatedAt: now } });
  }

  if (url.pathname === "/api/player/craft" && request.method === "POST") {
    const playerId = await requirePlayer(request, env);
    if (!playerId) return response({ error: "unauthorized" }, 401);
    let body; try { body = await request.json(); } catch { return response({ error: "invalid_json" }, 400); }
    const recipeId = typeof body.recipeId === "string" ? body.recipeId : "";
    const expectedRevision = body.expectedRevision;
    const recipe = Object.prototype.hasOwnProperty.call(SERVER_CRAFT_RECIPES, recipeId) ? SERVER_CRAFT_RECIPES[recipeId] : null;
    if (!recipe || typeof expectedRevision !== "number" || !Number.isSafeInteger(expectedRevision) || expectedRevision < 1) return response({ error: "invalid_craft_request" }, 400);
    const saved = await env.DB.prepare("SELECT snapshot_json, revision FROM player_saves WHERE player_id = ?").bind(playerId).first();
    if (!saved) return response({ error: "player_save_unavailable" }, 404);
    if (Number(saved.revision) !== expectedRevision) return response({ error: "cloud_save_conflict", revision: Number(saved.revision) }, 409);
    let snapshot; try { snapshot = JSON.parse(saved.snapshot_json); } catch { return response({ error: "save_corrupt" }, 409); }
    snapshot.inventory = snapshot.inventory && typeof snapshot.inventory === "object" && !Array.isArray(snapshot.inventory) ? snapshot.inventory : {};
    if (recipe.staff) {
      const rank = Math.max(0, Math.min(3, Number(snapshot.shelterStaffProgress?.[recipe.staff]?.rank) || 0));
      if (!snapshot.shelterStaff?.[recipe.staff] || rank < recipe.rank) return response({ error: "craft_staff_locked", staff: recipe.staff, requiredRank: recipe.rank }, 403);
    }
    for (const [itemId, amount] of Object.entries(recipe.cost)) {
      const owned = Number(snapshot.inventory[itemId]) || 0;
      if (!Number.isSafeInteger(owned) || owned < amount) return response({ error: "insufficient_craft_materials", resource: itemId }, 409);
    }
    for (const [itemId, amount] of Object.entries(recipe.cost)) {
      snapshot.inventory[itemId] = Number(snapshot.inventory[itemId]) - amount;
      if (snapshot.inventory[itemId] <= 0) delete snapshot.inventory[itemId];
    }
    snapshot.inventory[recipeId] = (Number(snapshot.inventory[recipeId]) || 0) + 1;
    snapshot.log = Array.isArray(snapshot.log) ? snapshot.log : [];
    snapshot.log.unshift("Изготовлено: " + recipeId + ".");
    snapshot.log = snapshot.log.slice(0, 6);
    const now = Math.floor(Date.now() / 1000);
    const update = await updatePlayerSnapshotUnlocked(env,playerId,expectedRevision,snapshot,now);
    if(Number(update.meta?.changes||0)!==1)return response({error:update.lock||"cloud_save_conflict"},409);
    return response({ ok:true, recipeId, snapshot, cloudSave:{ schemaVersion:Number(saved.schema_version)||1, revision:expectedRevision+1, updatedAt:now } });
  }

  if (url.pathname === "/api/player/shop/buy" && request.method === "POST") {
    const playerId = await requirePlayer(request, env);
    if (!playerId) return response({ error: "unauthorized" }, 401);
    let body; try { body = await request.json(); } catch { return response({ error: "invalid_json" }, 400); }
    const itemId = typeof body.itemId === "string" ? body.itemId : "";
    const expectedRevision = body.expectedRevision;
    if (typeof expectedRevision !== "number" || !Number.isSafeInteger(expectedRevision) || expectedRevision < 1) return response({ error: "invalid_shop_request" }, 400);
    const hour = Math.floor(Date.now() / 3600000);
    const products = SERVER_SHOP_PRODUCTS.map(([id,price],i)=>({id,price,rank:((hour*9301+i*49297+233280)%233280)})).sort((a,b)=>a.rank-b.rank).slice(0,12);
    const baseProduct = products.find(p=>p.id===itemId);
    if (!baseProduct) return response({ error: "shop_product_unavailable" }, 404);
    const saved = await env.DB.prepare("SELECT snapshot_json, revision FROM player_saves WHERE player_id = ?").bind(playerId).first();
    if (!saved) return response({ error: "player_save_unavailable" }, 404);
    if (Number(saved.revision) !== expectedRevision) return response({ error: "cloud_save_conflict", revision: Number(saved.revision) }, 409);
    let snapshot; try { snapshot = JSON.parse(saved.snapshot_json); } catch { return response({ error: "save_corrupt" }, 409); }
    const product={...baseProduct,price:Math.max(1,Math.round(baseProduct.price*serverMarketFactor(snapshot)))};
    snapshot.inventory = snapshot.inventory && typeof snapshot.inventory === "object" && !Array.isArray(snapshot.inventory) ? snapshot.inventory : {};
    const purchases = snapshot.shopPurchases && typeof snapshot.shopPurchases === "object" && !Array.isArray(snapshot.shopPurchases) ? snapshot.shopPurchases : {};
    if (Number(snapshot.shopHour) !== hour) { snapshot.shopHour = hour; snapshot.shopPurchases = {}; }
    else snapshot.shopPurchases = purchases;
    const bought = Number(snapshot.shopPurchases[itemId]) || 0;
    if (!Number.isSafeInteger(bought) || bought >= SERVER_SHOP_LIMIT) return response({ error: "shop_hourly_limit" }, 409);
    const credits = Number(snapshot.credits) || 0;
    if (credits < product.price) return response({ error: "insufficient_credits" }, 409);
    snapshot.credits = credits - product.price;
    snapshot.inventory[itemId] = (Number(snapshot.inventory[itemId]) || 0) + 1;
    snapshot.shopPurchases[itemId] = bought + 1;
    snapshot.log = Array.isArray(snapshot.log) ? snapshot.log : [];
    snapshot.log.unshift("Покупка: " + itemId + " за " + product.price + " кредитов.");
    snapshot.log = snapshot.log.slice(0, 6);
    const now = Math.floor(Date.now() / 1000);
    const update = await updatePlayerSnapshotUnlocked(env,playerId,expectedRevision,snapshot,now);
    if(Number(update.meta?.changes||0)!==1)return response({error:update.lock||"cloud_save_conflict"},409);
    return response({ ok:true, itemId, price:product.price, snapshot, cloudSave:{ schemaVersion:Number(saved.schema_version)||1, revision:expectedRevision+1, updatedAt:now } });
  }

  if (url.pathname === "/api/player/shop/sell" && request.method === "POST") {
    const playerId = await requirePlayer(request, env);
    if (!playerId) return response({ error: "unauthorized" }, 401);
    let body; try { body = await request.json(); } catch { return response({ error: "invalid_json" }, 400); }
    const itemId = typeof body.itemId === "string" ? body.itemId : "";
    const expectedRevision = body.expectedRevision;
    const price = Object.prototype.hasOwnProperty.call(SERVER_RESOURCE_SELL_PRICES, itemId) ? SERVER_RESOURCE_SELL_PRICES[itemId] : 0;
    if (!price || typeof expectedRevision !== "number" || !Number.isSafeInteger(expectedRevision) || expectedRevision < 1) return response({ error: "invalid_sale_request" }, 400);
    const saved = await env.DB.prepare("SELECT snapshot_json, revision FROM player_saves WHERE player_id = ?").bind(playerId).first();
    if (!saved) return response({ error: "player_save_unavailable" }, 404);
    if (Number(saved.revision) !== expectedRevision) return response({ error: "cloud_save_conflict", revision: Number(saved.revision) }, 409);
    let snapshot; try { snapshot = JSON.parse(saved.snapshot_json); } catch { return response({ error: "save_corrupt" }, 409); }
    snapshot.inventory = snapshot.inventory && typeof snapshot.inventory === "object" && !Array.isArray(snapshot.inventory) ? snapshot.inventory : {};
    const owned = Number(snapshot.inventory[itemId]) || 0;
    if (!Number.isSafeInteger(owned) || owned < 1) return response({ error: "sale_item_not_owned" }, 409);
    snapshot.inventory[itemId] = owned - 1;
    if (!snapshot.inventory[itemId]) delete snapshot.inventory[itemId];
    snapshot.credits = (Number(snapshot.credits) || 0) + price;
    snapshot.log = Array.isArray(snapshot.log) ? snapshot.log : [];
    snapshot.log.unshift("Продано: " + itemId + " за " + price + " кредитов.");
    snapshot.log = snapshot.log.slice(0, 6);
    const now = Math.floor(Date.now() / 1000);
    const update = await updatePlayerSnapshotUnlocked(env,playerId,expectedRevision,snapshot,now);
    if(Number(update.meta?.changes||0)!==1)return response({error:update.lock||"cloud_save_conflict"},409);
    return response({ ok:true, itemId, price, snapshot, cloudSave:{ schemaVersion:Number(saved.schema_version)||1, revision:expectedRevision+1, updatedAt:now } });
  }


  if(url.pathname==="/api/market/listings"&&request.method==="GET"){
    const playerId=await requirePlayer(request,env);if(!playerId)return response({error:"unauthorized"},401);
    const now=Math.floor(Date.now()/1000),rows=await env.DB.prepare("SELECT id,seller_id,item_id,quantity,remaining_quantity,unit_price,created_at,updated_at,revision FROM player_market_listings WHERE status='active' AND remaining_quantity>0 ORDER BY created_at DESC LIMIT 100").all();
    const listings=(rows.results||[]).map(row=>({id:row.id,itemId:row.item_id,quantity:Number(row.remaining_quantity)||0,unitPrice:Number(row.unit_price)||0,createdAt:Number(row.created_at)||0,updatedAt:Number(row.updated_at)||0,revision:Number(row.revision)||1,sellerTag:marketSellerTag(row.seller_id),mine:row.seller_id===playerId}));
    return response({ok:true,listings,updatedAt:now,maxActiveListings:10,maxQuantity:99,maxUnitPrice:100000});
  }

  if(url.pathname==="/api/market/listings/create"&&request.method==="POST"){
    const playerId=await requirePlayer(request,env);if(!playerId)return response({error:"unauthorized"},401);
    let body;try{body=await request.json();}catch{return response({error:"invalid_json"},400);}
    const itemId=typeof body.itemId==="string"?body.itemId:"",quantity=body.quantity,unitPrice=body.unitPrice,expectedRevision=body.expectedRevision;
    if((!SERVER_TRADEABLE_ITEMS.has(itemId)&&!serverGearSlot(itemId))||!Number.isSafeInteger(quantity)||quantity<1||quantity>99||!Number.isSafeInteger(unitPrice)||unitPrice<1||unitPrice>100000||!Number.isSafeInteger(expectedRevision)||expectedRevision<1)return response({error:"invalid_market_listing"},400);
    const saved=await env.DB.prepare("SELECT schema_version,revision,snapshot_json FROM player_saves WHERE player_id=?").bind(playerId).first();
    if(!saved)return response({error:"save_not_migrated"},409);
    if(Number(saved.revision)!==expectedRevision)return response({error:"cloud_save_conflict",revision:Number(saved.revision)},409);
    const active=await env.DB.prepare("SELECT COUNT(*) AS count FROM player_market_listings WHERE seller_id=? AND status='active'").bind(playerId).first();
    if((Number(active?.count)||0)>=10)return response({error:"market_listing_limit"},409);
    let snapshot;try{snapshot=JSON.parse(saved.snapshot_json);}catch{return response({error:"save_corrupt"},409);}
    snapshot.inventory=snapshot.inventory&&typeof snapshot.inventory==="object"&&!Array.isArray(snapshot.inventory)?snapshot.inventory:{};
    const owned=Number(snapshot.inventory[itemId])||0;if(!Number.isSafeInteger(owned)||owned<quantity)return response({error:"market_item_not_owned"},409);
    snapshot.inventory[itemId]=owned-quantity;if(!snapshot.inventory[itemId])delete snapshot.inventory[itemId];
    snapshot.log=Array.isArray(snapshot.log)?snapshot.log:[];snapshot.log.unshift("Общий рынок: выставлено "+quantity+" ед. "+itemId+" по "+unitPrice+" ₡ за штуку.");snapshot.log=snapshot.log.slice(0,6);
    const now=Math.floor(Date.now()/1000),listingId=crypto.randomUUID();
    const saveStmt=env.DB.prepare("UPDATE player_saves SET snapshot_json=?,revision=revision+1,updated_at=? WHERE player_id=? AND revision=? AND (SELECT COUNT(*) FROM player_market_listings WHERE seller_id=? AND status='active')<10 AND NOT EXISTS (SELECT 1 FROM player_activity_locks WHERE player_id=?) AND NOT EXISTS (SELECT 1 FROM pvp_duel_player_locks WHERE player_id=?)").bind(JSON.stringify(snapshot),now,playerId,expectedRevision,playerId,playerId,playerId);
    const listingStmt=env.DB.prepare("INSERT INTO player_market_listings (id,seller_id,item_id,quantity,remaining_quantity,unit_price,status,revision,created_at,updated_at) SELECT ?,?,?,?,?,?,'active',1,?,? WHERE EXISTS (SELECT 1 FROM player_saves WHERE player_id=? AND revision=?)").bind(listingId,playerId,itemId,quantity,quantity,unitPrice,now,now,playerId,expectedRevision+1);
    const writes=await env.DB.batch([saveStmt,listingStmt]);if(Number(writes?.[0]?.meta?.changes||0)!==1||Number(writes?.[1]?.meta?.changes||0)!==1)return response({error:"market_listing_conflict"},409);
    return response({ok:true,listing:{id:listingId,itemId,quantity,unitPrice,sellerTag:marketSellerTag(playerId),mine:true},snapshot,cloudSave:{schemaVersion:Number(saved.schema_version)||1,revision:expectedRevision+1,updatedAt:now}});
  }

  if(url.pathname==="/api/market/listings/cancel"&&request.method==="POST"){
    const playerId=await requirePlayer(request,env);if(!playerId)return response({error:"unauthorized"},401);
    let body;try{body=await request.json();}catch{return response({error:"invalid_json"},400);}
    const listingId=typeof body.listingId==="string"?body.listingId:"",expectedRevision=body.expectedRevision;
    if(!/^[a-zA-Z0-9-]{8,64}$/.test(listingId)||!Number.isSafeInteger(expectedRevision)||expectedRevision<1)return response({error:"invalid_market_cancel"},400);
    const listing=await env.DB.prepare("SELECT id,seller_id,item_id,remaining_quantity,status,revision FROM player_market_listings WHERE id=?").bind(listingId).first();
    if(!listing||listing.seller_id!==playerId)return response({error:"market_listing_not_found"},404);
    if(listing.status!=="active"||Number(listing.remaining_quantity)<1)return response({error:"market_listing_not_active"},409);
    const saved=await env.DB.prepare("SELECT schema_version,revision,snapshot_json FROM player_saves WHERE player_id=?").bind(playerId).first();
    if(!saved)return response({error:"save_not_migrated"},409);
    if(Number(saved.revision)!==expectedRevision)return response({error:"cloud_save_conflict",revision:Number(saved.revision)},409);
    let snapshot;try{snapshot=JSON.parse(saved.snapshot_json);}catch{return response({error:"save_corrupt"},409);}
    snapshot.inventory=snapshot.inventory&&typeof snapshot.inventory==="object"&&!Array.isArray(snapshot.inventory)?snapshot.inventory:{};
    const returned=Number(listing.remaining_quantity)||0;snapshot.inventory[listing.item_id]=(Number(snapshot.inventory[listing.item_id])||0)+returned;
    snapshot.log=Array.isArray(snapshot.log)?snapshot.log:[];snapshot.log.unshift("Общий рынок: лот снят. Возвращено "+returned+" ед. "+listing.item_id+".");snapshot.log=snapshot.log.slice(0,6);
    const now=Math.floor(Date.now()/1000);
    const saveStmt=env.DB.prepare("UPDATE player_saves SET snapshot_json=?,revision=revision+1,updated_at=? WHERE player_id=? AND revision=? AND EXISTS (SELECT 1 FROM player_market_listings WHERE id=? AND seller_id=? AND status='active' AND revision=?) AND NOT EXISTS (SELECT 1 FROM player_activity_locks WHERE player_id=?) AND NOT EXISTS (SELECT 1 FROM pvp_duel_player_locks WHERE player_id=?)").bind(JSON.stringify(snapshot),now,playerId,expectedRevision,listingId,playerId,Number(listing.revision),playerId,playerId);
    const listingStmt=env.DB.prepare("UPDATE player_market_listings SET remaining_quantity=0,status='cancelled',revision=revision+1,updated_at=? WHERE id=? AND seller_id=? AND status='active' AND revision=? AND EXISTS (SELECT 1 FROM player_saves WHERE player_id=? AND revision=?)").bind(now,listingId,playerId,Number(listing.revision),playerId,expectedRevision+1);
    const writes=await env.DB.batch([saveStmt,listingStmt]);if(Number(writes?.[0]?.meta?.changes||0)!==1||Number(writes?.[1]?.meta?.changes||0)!==1)return response({error:"market_listing_conflict"},409);
    return response({ok:true,listingId,returned,snapshot,cloudSave:{schemaVersion:Number(saved.schema_version)||1,revision:expectedRevision+1,updatedAt:now}});
  }

  if(url.pathname==="/api/market/listings/buy"&&request.method==="POST"){
    const buyerId=await requirePlayer(request,env);if(!buyerId)return response({error:"unauthorized"},401);
    let body;try{body=await request.json();}catch{return response({error:"invalid_json"},400);}
    const listingId=typeof body.listingId==="string"?body.listingId:"",quantity=body.quantity,expectedRevision=body.expectedRevision,actionId=typeof body.actionId==="string"?body.actionId:"";
    if(!/^[a-zA-Z0-9-]{8,64}$/.test(listingId)||!Number.isSafeInteger(quantity)||quantity<1||quantity>99||!Number.isSafeInteger(expectedRevision)||expectedRevision<1||!/^[a-zA-Z0-9._:-]{8,100}$/.test(actionId))return response({error:"invalid_market_purchase"},400);
    const previous=await env.DB.prepare("SELECT buyer_id,result_json FROM market_transactions WHERE action_id=?").bind(actionId).first();
    if(previous){if(previous.buyer_id!==buyerId)return response({error:"market_action_id_conflict"},409);try{return response({...JSON.parse(previous.result_json),replayed:true});}catch{return response({error:"market_transaction_corrupt"},500);}}
    const listing=await env.DB.prepare("SELECT id,seller_id,item_id,remaining_quantity,unit_price,status,revision FROM player_market_listings WHERE id=?").bind(listingId).first();
    if(!listing||listing.status!=="active")return response({error:"market_listing_not_found"},404);
    if(listing.seller_id===buyerId)return response({error:"cannot_buy_own_listing"},409);
    const remaining=Number(listing.remaining_quantity)||0;if(quantity>remaining)return response({error:"market_quantity_unavailable"},409);
    const total=Number(listing.unit_price)*quantity;if(!Number.isSafeInteger(total)||total<1||total>9900000)return response({error:"invalid_market_price"},409);
    const buyerSaved=await env.DB.prepare("SELECT schema_version,revision,snapshot_json FROM player_saves WHERE player_id=?").bind(buyerId).first();
    if(!buyerSaved)return response({error:"save_not_migrated"},409);
    if(Number(buyerSaved.revision)!==expectedRevision)return response({error:"cloud_save_conflict",revision:Number(buyerSaved.revision)},409);
    const sellerSaved=await env.DB.prepare("SELECT revision,snapshot_json FROM player_saves WHERE player_id=?").bind(listing.seller_id).first();
    if(!sellerSaved)return response({error:"market_seller_save_missing"},409);
    const sellerRevision=Number(sellerSaved.revision)||1;
    let buyerSnapshot,sellerSnapshot;try{buyerSnapshot=JSON.parse(buyerSaved.snapshot_json);sellerSnapshot=JSON.parse(sellerSaved.snapshot_json);}catch{return response({error:"save_corrupt"},409);}
    if((Number(buyerSnapshot.credits)||0)<total)return response({error:"insufficient_credits"},409);
    buyerSnapshot.inventory=buyerSnapshot.inventory&&typeof buyerSnapshot.inventory==="object"&&!Array.isArray(buyerSnapshot.inventory)?buyerSnapshot.inventory:{};
    sellerSnapshot.inventory=sellerSnapshot.inventory&&typeof sellerSnapshot.inventory==="object"&&!Array.isArray(sellerSnapshot.inventory)?sellerSnapshot.inventory:{};
    buyerSnapshot.credits=(Number(buyerSnapshot.credits)||0)-total;
    buyerSnapshot.inventory[listing.item_id]=(Number(buyerSnapshot.inventory[listing.item_id])||0)+quantity;
    buyerSnapshot.log=Array.isArray(buyerSnapshot.log)?buyerSnapshot.log:[];buyerSnapshot.log.unshift("Общий рынок: куплено "+quantity+" ед. "+listing.item_id+" за "+total+" ₡.");buyerSnapshot.log=buyerSnapshot.log.slice(0,6);
    sellerSnapshot.credits=(Number(sellerSnapshot.credits)||0)+total;
    sellerSnapshot.log=Array.isArray(sellerSnapshot.log)?sellerSnapshot.log:[];sellerSnapshot.log.unshift("Общий рынок: продано "+quantity+" ед. "+listing.item_id+" за "+total+" ₡.");sellerSnapshot.log=sellerSnapshot.log.slice(0,6);
    const now=Math.floor(Date.now()/1000),nextBuyerRevision=expectedRevision+1,nextSellerRevision=sellerRevision+1;
    const resultPayload={ok:true,transaction:{listingId,itemId:listing.item_id,quantity,unitPrice:Number(listing.unit_price),total,sellerTag:marketSellerTag(listing.seller_id)},snapshot:buyerSnapshot,cloudSave:{schemaVersion:Number(buyerSaved.schema_version)||1,revision:nextBuyerRevision,updatedAt:now}};
    const buyerStmt=env.DB.prepare("UPDATE player_saves SET snapshot_json=?,revision=revision+1,updated_at=? WHERE player_id=? AND revision=? AND EXISTS (SELECT 1 FROM player_market_listings WHERE id=? AND status='active' AND remaining_quantity>=? AND revision=?) AND EXISTS (SELECT 1 FROM player_saves WHERE player_id=? AND revision=?) AND NOT EXISTS (SELECT 1 FROM market_transactions WHERE action_id=?) AND NOT EXISTS (SELECT 1 FROM player_activity_locks WHERE player_id=?) AND NOT EXISTS (SELECT 1 FROM pvp_duel_player_locks WHERE player_id=?)").bind(JSON.stringify(buyerSnapshot),now,buyerId,expectedRevision,listingId,quantity,Number(listing.revision),listing.seller_id,sellerRevision,actionId,buyerId,buyerId);
    const sellerStmt=env.DB.prepare("UPDATE player_saves SET snapshot_json=?,revision=revision+1,updated_at=? WHERE player_id=? AND revision=? AND EXISTS (SELECT 1 FROM player_saves WHERE player_id=? AND revision=?) AND EXISTS (SELECT 1 FROM player_market_listings WHERE id=? AND status='active' AND remaining_quantity>=? AND revision=?) AND NOT EXISTS (SELECT 1 FROM market_transactions WHERE action_id=?) AND NOT EXISTS (SELECT 1 FROM player_activity_locks WHERE player_id=?) AND NOT EXISTS (SELECT 1 FROM pvp_duel_player_locks WHERE player_id=?)").bind(JSON.stringify(sellerSnapshot),now,listing.seller_id,sellerRevision,buyerId,nextBuyerRevision,listingId,quantity,Number(listing.revision),actionId,listing.seller_id,listing.seller_id);
    const listingStmt=env.DB.prepare("UPDATE player_market_listings SET remaining_quantity=remaining_quantity-?,status=CASE WHEN remaining_quantity-?<=0 THEN 'sold' ELSE 'active' END,revision=revision+1,updated_at=? WHERE id=? AND status='active' AND remaining_quantity>=? AND revision=? AND EXISTS (SELECT 1 FROM player_saves WHERE player_id=? AND revision=?) AND EXISTS (SELECT 1 FROM player_saves WHERE player_id=? AND revision=?) AND NOT EXISTS (SELECT 1 FROM market_transactions WHERE action_id=?)").bind(quantity,quantity,now,listingId,quantity,Number(listing.revision),buyerId,nextBuyerRevision,listing.seller_id,nextSellerRevision,actionId);
    const transactionStmt=env.DB.prepare("INSERT INTO market_transactions (action_id,listing_id,buyer_id,seller_id,item_id,quantity,unit_price,total_price,result_json,created_at) SELECT ?,?,?,?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM player_saves WHERE player_id=? AND revision=?) AND EXISTS (SELECT 1 FROM player_saves WHERE player_id=? AND revision=?) AND EXISTS (SELECT 1 FROM player_market_listings WHERE id=? AND revision=?)").bind(actionId,listingId,buyerId,listing.seller_id,listing.item_id,quantity,Number(listing.unit_price),total,JSON.stringify(resultPayload),now,buyerId,nextBuyerRevision,listing.seller_id,nextSellerRevision,listingId,Number(listing.revision)+1);
    const writes=await env.DB.batch([buyerStmt,sellerStmt,listingStmt,transactionStmt]);
    if(writes.some(item=>Number(item?.meta?.changes||0)!==1))return response({error:"market_purchase_conflict"},409);
    return response(resultPayload);
  }

  if (url.pathname === "/api/player/shelter/upgrade" && request.method === "POST") {
    const playerId = await requirePlayer(request, env);
    if (!playerId) return response({ error: "unauthorized" }, 401);
    let body; try { body = await request.json(); } catch { return response({ error: "invalid_json" }, 400); }
    const facilityId = typeof body.facilityId === "string" ? body.facilityId : "";
    const expectedRevision = body.expectedRevision;
    if (!Object.prototype.hasOwnProperty.call(SERVER_SHELTER_UPGRADES, facilityId) || typeof expectedRevision !== "number" || !Number.isSafeInteger(expectedRevision) || expectedRevision < 1) return response({ error: "invalid_shelter_upgrade_request" }, 400);
    const saved = await env.DB.prepare("SELECT snapshot_json, revision FROM player_saves WHERE player_id = ?").bind(playerId).first();
    if (!saved) return response({ error: "player_save_unavailable" }, 404);
    if (Number(saved.revision) !== expectedRevision) return response({ error: "cloud_save_conflict", revision: Number(saved.revision) }, 409);
    let snapshot; try { snapshot = JSON.parse(saved.snapshot_json); } catch { return response({ error: "save_corrupt" }, 409); }
    snapshot.shelter = snapshot.shelter && typeof snapshot.shelter === "object" && !Array.isArray(snapshot.shelter) ? snapshot.shelter : {};
    snapshot.inventory = snapshot.inventory && typeof snapshot.inventory === "object" && !Array.isArray(snapshot.inventory) ? snapshot.inventory : {};
    const level = Number(snapshot.shelter[facilityId] || 0);
    if (!Number.isSafeInteger(level) || level < 0 || level > 3) return response({ error: "invalid_shelter_level" }, 409);
    const cost = SERVER_SHELTER_UPGRADES[facilityId][level];
    if (!cost) return response({ error: "shelter_facility_max_level" }, 409);
    const credits = Number(snapshot.credits) || 0;
    if (credits < cost.credits) return response({ error: "insufficient_shelter_resources", resource: "credits" }, 409);
    for (const [itemId, amount] of Object.entries(cost)) {
      if (itemId === "credits") continue;
      const owned = Number(snapshot.inventory[itemId]) || 0;
      if (!Number.isSafeInteger(owned) || owned < amount) return response({ error: "insufficient_shelter_resources", resource: itemId }, 409);
    }
    snapshot.credits = credits - cost.credits;
    for (const [itemId, amount] of Object.entries(cost)) {
      if (itemId === "credits") continue;
      snapshot.inventory[itemId] = Number(snapshot.inventory[itemId]) - amount;
      if (snapshot.inventory[itemId] <= 0) delete snapshot.inventory[itemId];
    }
    snapshot.shelter[facilityId] = level + 1;
    if (facilityId === "medbay") {
      const nextMaxHealth = combatMaxHealth(snapshot, combatPlayerStats(snapshot));
      snapshot.health = Math.min(nextMaxHealth, Math.max(0, Number(snapshot.health) || 0) + 12);
    }
    snapshot.log = Array.isArray(snapshot.log) ? snapshot.log : [];
    const facilityNames = {medbay:"Медблок",generator:"Генераторная",radio:"Радиорубка",workshop:"Мастерская"};
    snapshot.log.unshift("Убежище: улучшен объект «" + facilityNames[facilityId] + "» до уровня " + (level + 1) + ".");
    snapshot.log = snapshot.log.slice(0, 6);
    const now = Math.floor(Date.now() / 1000);
    const update = await updatePlayerSnapshotUnlocked(env,playerId,expectedRevision,snapshot,now);
    if(Number(update.meta?.changes||0)!==1)return response({error:update.lock||"cloud_save_conflict"},409);
    return response({ ok:true, facilityId, level:level + 1, snapshot, cloudSave:{ schemaVersion:Number(saved.schema_version)||1, revision:expectedRevision + 1, updatedAt:now } });
  }

  if(url.pathname==="/api/player/artifact/equip"&&request.method==="POST"){
    const playerId=await requirePlayer(request,env);if(!playerId)return response({error:"unauthorized"},401);
    let body;try{body=await request.json();}catch{return response({error:"invalid_json"},400);}
    const uid=body.uid,expectedRevision=body.expectedRevision;
    if((uid!==null&&(typeof uid!=="string"||!uid.length||uid.length>128))||!Number.isSafeInteger(expectedRevision)||expectedRevision<1)return response({error:"invalid_artifact_equip_request"},400);
    const saved=await env.DB.prepare("SELECT schema_version, revision, snapshot_json FROM player_saves WHERE player_id = ?").bind(playerId).first();
    if(!saved)return response({error:"save_not_migrated"},409);
    if(Number(saved.revision)!==expectedRevision)return response({error:"cloud_save_conflict",revision:Number(saved.revision)},409);
    let snapshot;try{snapshot=JSON.parse(saved.snapshot_json);}catch{return response({error:"save_corrupt"},409);}
    snapshot.artifacts=Array.isArray(snapshot.artifacts)?snapshot.artifacts:[];
    if(uid!==null&&!snapshot.artifacts.some(a=>a&&a.uid===uid))return response({error:"artifact_not_owned"},409);
    snapshot.equippedArtifact=uid;
    const maxHealth=combatMaxHealth(snapshot,combatPlayerStats(snapshot));
    snapshot.health=Math.max(0,Math.min(maxHealth,Number(snapshot.health)||0));
    const now=Math.floor(Date.now()/1000),update=await updatePlayerSnapshotUnlocked(env,playerId,expectedRevision,snapshot,now);
    if(Number(update.meta?.changes||0)!==1)return response({error:update.lock||"cloud_save_conflict"},409);
    return response({ok:true,equippedArtifact:uid,snapshot,cloudSave:{schemaVersion:Number(saved.schema_version)||1,revision:expectedRevision+1,updatedAt:now}});
  }

  if (url.pathname === "/api/player/heal" && request.method === "POST") {
    const playerId = await requirePlayer(request, env);
    if (!playerId) return response({ error: "unauthorized" }, 401);
    let body; try { body = await request.json(); } catch { return response({ error: "invalid_json" }, 400); }
    const itemId = typeof body.itemId === "string" ? body.itemId : "";
    const expectedRevision = body.expectedRevision;
    const healingItems = { medkit:{heal:35,label:"Аптечка"}, bandage:{heal:20,label:"Полевой бинт"}, herb:{heal:12,label:"Лечебные травы"}, water:{heal:8,label:"Вода"} };
    if (!Object.prototype.hasOwnProperty.call(healingItems,itemId) || typeof expectedRevision !== "number" || !Number.isSafeInteger(expectedRevision) || expectedRevision < 1) return response({ error: "invalid_healing_request" }, 400);
    const saved = await env.DB.prepare("SELECT snapshot_json, revision FROM player_saves WHERE player_id = ?").bind(playerId).first();
    if (!saved) return response({ error: "player_save_unavailable" }, 404);
    if (Number(saved.revision) !== expectedRevision) return response({ error: "cloud_save_conflict", revision: Number(saved.revision) }, 409);
    let snapshot; try { snapshot = JSON.parse(saved.snapshot_json); } catch { return response({ error: "save_corrupt" }, 409); }
    snapshot.inventory = snapshot.inventory && typeof snapshot.inventory === "object" && !Array.isArray(snapshot.inventory) ? snapshot.inventory : {};
    if (!Number.isSafeInteger(Number(snapshot.inventory[itemId])) || Number(snapshot.inventory[itemId]) < 1) return response({ error: "healing_item_not_owned" }, 409);
    const stats = combatPlayerStats(snapshot), maxHealth = combatMaxHealth(snapshot,stats);
    snapshot.health = Math.max(0,Math.min(maxHealth,Number(snapshot.health)||0));
    if (snapshot.health >= maxHealth) return response({ error: "health_full" }, 409);
    const staff = snapshot.shelterStaff && typeof snapshot.shelterStaff === "object" ? snapshot.shelterStaff : {};
    const progress = snapshot.shelterStaffProgress && typeof snapshot.shelterStaffProgress === "object" ? snapshot.shelterStaffProgress : {};
    const stories = snapshot.shelterStaffStories && typeof snapshot.shelterStaffStories === "object" ? snapshot.shelterStaffStories : {};
    const medicRank = Math.max(0,Math.min(3,Math.floor(Number(progress.medic?.rank)||0)));
    const medicChoice = stories.medic?.choice || null;
    const classMultiplier = snapshot.playerClass === "medic" ? 1.2 : 1;
    const staffMultiplier = staff.medic ? 1.15 + medicRank*.05 + (medicChoice === "triage" ? .10 : 0) : 1;
    const base = Math.round(healingItems[itemId].heal * classMultiplier);
    const restored = Math.min(Math.round(base * staffMultiplier),maxHealth-snapshot.health);
    if (restored <= 0) return response({ error: "health_full" }, 409);
    snapshot.health += restored;
    const preserved = staff.medic && medicChoice === "fieldkits" && randomFloat() < .10;
    if (!preserved) {
      snapshot.inventory[itemId] = Number(snapshot.inventory[itemId]) - 1;
      if (!snapshot.inventory[itemId]) delete snapshot.inventory[itemId];
    }
    const rankMessages = [];
    if (staff.medic) {
      const current = progress.medic && typeof progress.medic === "object" ? progress.medic : { progress:0, rank:0 };
      current.rank = Math.max(0,Math.min(3,Math.floor(Number(current.rank)||0)));
      current.progress = Math.max(0,Math.floor(Number(current.progress)||0));
      if (current.rank < 3) {
        current.progress++;
        if (current.progress >= 3) {
          current.progress -= 3; current.rank++;
          rankMessages.push("Медик повышает квалификацию: ранг " + current.rank + "/3.");
        }
      }
      progress.medic = current;
      snapshot.shelterStaffProgress = progress;
    }
    snapshot.shelterStaff = staff; snapshot.shelterStaffStories = stories;
    snapshot.log = Array.isArray(snapshot.log) ? snapshot.log : [];
    for (const message of rankMessages) snapshot.log.unshift(message);
    snapshot.log.unshift(healingItems[itemId].label + " использованы: +" + restored + " здоровья.");
    snapshot.log = snapshot.log.slice(0,6);
    const now = Math.floor(Date.now() / 1000);
    const update = await updatePlayerSnapshotUnlocked(env,playerId,expectedRevision,snapshot,now);
    if(Number(update.meta?.changes||0)!==1)return response({error:update.lock||"cloud_save_conflict"},409);
    return response({ ok:true, itemId, restored, consumed:!preserved, snapshot, cloudSave:{ schemaVersion:Number(saved.schema_version)||1, revision:expectedRevision+1, updatedAt:now } });
  }

  if(url.pathname==="/api/player/staff/hire"&&request.method==="POST"){
    const playerId=await requirePlayer(request,env);if(!playerId)return response({error:"unauthorized"},401);
    let body;try{body=await request.json();}catch{return response({error:"invalid_json"},400);}
    const staffId=typeof body.staffId==="string"?body.staffId:"",expectedRevision=body.expectedRevision;
    if(!Object.prototype.hasOwnProperty.call(SERVER_SHELTER_STAFF,staffId)||!Number.isSafeInteger(expectedRevision)||expectedRevision<1)return response({error:"invalid_staff_hire_request"},400);
    const saved=await env.DB.prepare("SELECT schema_version, revision, snapshot_json FROM player_saves WHERE player_id = ?").bind(playerId).first();
    if(!saved)return response({error:"save_not_migrated"},409);
    if(Number(saved.revision)!==expectedRevision)return response({error:"cloud_save_conflict",revision:Number(saved.revision)},409);
    let snapshot;try{snapshot=JSON.parse(saved.snapshot_json);}catch{return response({error:"save_corrupt"},409);}
    snapshot.shelterStaff=snapshot.shelterStaff&&typeof snapshot.shelterStaff==="object"&&!Array.isArray(snapshot.shelterStaff)?snapshot.shelterStaff:{};
    snapshot.shelterStaffProgress=snapshot.shelterStaffProgress&&typeof snapshot.shelterStaffProgress==="object"?snapshot.shelterStaffProgress:{};
    snapshot.shelterStaffStories=snapshot.shelterStaffStories&&typeof snapshot.shelterStaffStories==="object"?snapshot.shelterStaffStories:{};
    if(snapshot.shelterStaff[staffId])return response({error:"staff_already_hired"},409);
    const cost=SERVER_SHELTER_STAFF[staffId].cost; snapshot.inventory=snapshot.inventory&&typeof snapshot.inventory==="object"&&!Array.isArray(snapshot.inventory)?snapshot.inventory:{};
    for(const [resource,amount] of Object.entries(cost)){const owned=resource==="credits"?(Number(snapshot.credits)||0):(Number(snapshot.inventory[resource])||0);if(owned<amount)return response({error:"insufficient_staff_resources",resource},409);}
    for(const [resource,amount] of Object.entries(cost)){if(resource==="credits")snapshot.credits-=amount;else{snapshot.inventory[resource]-=amount;if(snapshot.inventory[resource]<=0)delete snapshot.inventory[resource];}}
    snapshot.shelterStaff[staffId]=true;
    snapshot.shelterStaffProgress[staffId]=snapshot.shelterStaffProgress[staffId]||{progress:0,rank:0};
    snapshot.shelterStaffStories[staffId]=snapshot.shelterStaffStories[staffId]||{stage:0,completed:false,choice:null};
    snapshot.log=Array.isArray(snapshot.log)?snapshot.log:[];snapshot.log.unshift("Убежище: на службу принят специалист — "+SERVER_SHELTER_STAFF[staffId].name+".");snapshot.log=snapshot.log.slice(0,6);
    const now=Math.floor(Date.now()/1000),update=await updatePlayerSnapshotUnlocked(env,playerId,expectedRevision,snapshot,now);
    if(Number(update.meta?.changes||0)!==1)return response({error:update.lock||"cloud_save_conflict"},409);
    return response({ok:true,staffId,snapshot,cloudSave:{schemaVersion:Number(saved.schema_version)||1,revision:expectedRevision+1,updatedAt:now}});
  }

  if(url.pathname==="/api/player/staff/story"&&request.method==="POST"){
    const playerId=await requirePlayer(request,env);if(!playerId)return response({error:"unauthorized"},401);
    let body;try{body=await request.json();}catch{return response({error:"invalid_json"},400);}
    const staffId=typeof body.staffId==="string"?body.staffId:"",choice=body.choice===null||body.choice===undefined?null:String(body.choice),expectedRevision=body.expectedRevision;
    if(!Object.prototype.hasOwnProperty.call(SERVER_SHELTER_STAFF,staffId)||!Number.isSafeInteger(expectedRevision)||expectedRevision<1)return response({error:"invalid_staff_story_request"},400);
    const saved=await env.DB.prepare("SELECT schema_version, revision, snapshot_json FROM player_saves WHERE player_id = ?").bind(playerId).first();
    if(!saved)return response({error:"save_not_migrated"},409);
    if(Number(saved.revision)!==expectedRevision)return response({error:"cloud_save_conflict",revision:Number(saved.revision)},409);
    let snapshot;try{snapshot=JSON.parse(saved.snapshot_json);}catch{return response({error:"save_corrupt"},409);}
    if(!snapshot.shelterStaff?.[staffId])return response({error:"staff_not_hired"},403);
    snapshot.shelterStaffProgress=snapshot.shelterStaffProgress&&typeof snapshot.shelterStaffProgress==="object"?snapshot.shelterStaffProgress:{};
    snapshot.shelterStaffStories=snapshot.shelterStaffStories&&typeof snapshot.shelterStaffStories==="object"?snapshot.shelterStaffStories:{};
    const story=snapshot.shelterStaffStories[staffId]||(snapshot.shelterStaffStories[staffId]={stage:0,completed:false,choice:null});
    const stage=Math.max(0,Math.min(3,Math.floor(Number(story.stage)||0))),rank=Math.max(0,Math.min(3,Math.floor(Number(snapshot.shelterStaffProgress[staffId]?.rank)||0)));
    if(story.completed||stage>=3)return response({error:"staff_story_completed"},409);
    if(rank<stage)return response({error:"staff_story_rank_locked",requiredRank:stage,rank},409);
    let message="";
    if(stage<2){
      if(choice!==null)return response({error:"invalid_staff_story_choice"},400);
      story.stage=stage+1;message=SERVER_SHELTER_STAFF[staffId].name+": открыта следующая глава личного дела.";
    }else{
      if(!SERVER_STAFF_STORY_CHOICES[staffId].includes(choice))return response({error:"invalid_staff_story_choice"},400);
      story.stage=3;story.completed=true;story.choice=choice;message="История сотрудника "+SERVER_SHELTER_STAFF[staffId].name+" завершена. Выбран постоянный бонус: "+choice+".";
    }
    snapshot.log=Array.isArray(snapshot.log)?snapshot.log:[];snapshot.log.unshift(message);snapshot.log=snapshot.log.slice(0,6);
    const now=Math.floor(Date.now()/1000),update=await updatePlayerSnapshotUnlocked(env,playerId,expectedRevision,snapshot,now);
    if(Number(update.meta?.changes||0)!==1)return response({error:update.lock||"cloud_save_conflict"},409);
    return response({ok:true,staffId,story,snapshot,cloudSave:{schemaVersion:Number(saved.schema_version)||1,revision:expectedRevision+1,updatedAt:now}});
  }

  if(url.pathname==="/api/player/staff/relation"&&request.method==="POST"){
    const playerId=await requirePlayer(request,env);if(!playerId)return response({error:"unauthorized"},401);
    let body;try{body=await request.json();}catch{return response({error:"invalid_json"},400);}
    const key=typeof body.key==="string"?body.key:"",choice=typeof body.choice==="string"?body.choice:"",expectedRevision=body.expectedRevision;
    if(!Object.prototype.hasOwnProperty.call(SERVER_STAFF_RELATIONS,key)||!Number.isSafeInteger(expectedRevision)||expectedRevision<1)return response({error:"invalid_staff_relation_request"},400);
    const saved=await env.DB.prepare("SELECT schema_version, revision, snapshot_json FROM player_saves WHERE player_id = ?").bind(playerId).first();
    if(!saved)return response({error:"save_not_migrated"},409);
    if(Number(saved.revision)!==expectedRevision)return response({error:"cloud_save_conflict",revision:Number(saved.revision)},409);
    let snapshot;try{snapshot=JSON.parse(saved.snapshot_json);}catch{return response({error:"save_corrupt"},409);}
    const relation=SERVER_STAFF_RELATIONS[key],staff=snapshot.shelterStaff||{};
    if(!relation.ids.every(id=>staff[id]))return response({error:"staff_relation_locked"},403);
    snapshot.shelterStaffBonds=snapshot.shelterStaffBonds&&typeof snapshot.shelterStaffBonds==="object"?snapshot.shelterStaffBonds:{};
    const bond=snapshot.shelterStaffBonds[key]||(snapshot.shelterStaffBonds[key]={bond:0,resolved:false,choice:null});
    if(bond.resolved)return response({error:"staff_relation_resolved"},409);
    const option=relation.choices.find(item=>item[0]===choice);if(!option)return response({error:"invalid_staff_relation_choice"},400);
    const [,resource,amount]=option;
    if(resource==="credits")snapshot.credits=(Number(snapshot.credits)||0)+amount;
    else{snapshot.inventory=snapshot.inventory&&typeof snapshot.inventory==="object"?snapshot.inventory:{};snapshot.inventory[resource]=(Number(snapshot.inventory[resource])||0)+amount;}
    bond.bond=3;bond.resolved=true;bond.choice=choice;
    snapshot.log=Array.isArray(snapshot.log)?snapshot.log:[];
    snapshot.log.unshift("Убежище: совместное происшествие "+key+" разрешено. Получено: "+(resource==="credits"?"₡ "+amount:amount+" "+resource)+".");snapshot.log=snapshot.log.slice(0,6);
    const now=Math.floor(Date.now()/1000),update=await updatePlayerSnapshotUnlocked(env,playerId,expectedRevision,snapshot,now);
    if(Number(update.meta?.changes||0)!==1)return response({error:update.lock||"cloud_save_conflict"},409);
    return response({ok:true,key,choice,snapshot,cloudSave:{schemaVersion:Number(saved.schema_version)||1,revision:expectedRevision+1,updatedAt:now}});
  }

  if (url.pathname === "/api/player/class/select" && request.method === "POST") {
    const playerId = await requirePlayer(request, env);
    if (!playerId) return response({ error: "unauthorized" }, 401);
    let body; try { body = await request.json(); } catch { return response({ error: "invalid_json" }, 400); }
    const playerClass = String(body.playerClass || ""), expectedRevision = body.expectedRevision;
    if (!Object.prototype.hasOwnProperty.call(COMBAT_CLASSES, playerClass) || typeof expectedRevision !== "number" || !Number.isSafeInteger(expectedRevision) || expectedRevision < 1) return response({ error: "invalid_class_request" }, 400);
    const saved = await env.DB.prepare("SELECT snapshot_json, revision FROM player_saves WHERE player_id = ?").bind(playerId).first();
    if (!saved) return response({ error: "player_save_unavailable" }, 404);
    if (Number(saved.revision) !== expectedRevision) return response({ error: "cloud_save_conflict", revision: Number(saved.revision) }, 409);
    let snapshot; try { snapshot = JSON.parse(saved.snapshot_json); } catch { return response({ error: "save_corrupt" }, 409); }
    const previousClass = Object.prototype.hasOwnProperty.call(COMBAT_CLASSES, snapshot.playerClass) ? snapshot.playerClass : "scout";
    const now = Date.now(), changedAt = Number(snapshot.classChangedAt);
    if (playerClass !== previousClass && Number.isFinite(changedAt) && changedAt > 0 && now - changedAt < 86400000) {
      return response({ error: "class_change_cooldown", retryAt: changedAt + 86400000 }, 409);
    }
    if (playerClass !== previousClass) {
      const previousMax = combatMaxHealth(snapshot, combatPlayerStats(snapshot));
      const healthRatio = Math.max(0, Math.min(1, (Number(snapshot.health) || 0) / previousMax));
      snapshot.playerClass = playerClass;
      const nextMax = combatMaxHealth(snapshot, combatPlayerStats(snapshot));
      snapshot.health = Math.round(nextMax * healthRatio);
      snapshot.classChangedAt = now;
    }
    snapshot.classSelectionConfirmed = true;
    const update = await updatePlayerSnapshotUnlocked(env,playerId,expectedRevision,snapshot,Math.floor(now / 1000));
    if(Number(update.meta?.changes||0)!==1)return response({error:update.lock||"cloud_save_conflict"},409);
    return response({ ok: true, playerClass: snapshot.playerClass, health: snapshot.health, classChangedAt: snapshot.classChangedAt, revision: expectedRevision + 1, snapshot });
  }
  if (url.pathname === "/api/player/skills/upgrade" && request.method === "POST") {
    const playerId = await requirePlayer(request, env);
    if (!playerId) return response({ error: "unauthorized" }, 401);
    let body; try { body = await request.json(); } catch { return response({ error: "invalid_json" }, 400); }
    const skillId = String(body.skillId || ""), expectedRevision = body.expectedRevision;
    if (!Object.prototype.hasOwnProperty.call(SERVER_SKILLS, skillId) || typeof expectedRevision !== "number" || !Number.isSafeInteger(expectedRevision) || expectedRevision < 1) return response({ error: "invalid_skill_request" }, 400);
    const saved = await env.DB.prepare("SELECT snapshot_json, revision FROM player_saves WHERE player_id = ?").bind(playerId).first();
    if (!saved) return response({ error: "player_save_unavailable" }, 404);
    if (Number(saved.revision) !== expectedRevision) return response({ error: "cloud_save_conflict", revision: Number(saved.revision) }, 409);
    let snapshot; try { snapshot = JSON.parse(saved.snapshot_json); } catch { return response({ error: "save_corrupt" }, 409); }
    const skill = SERVER_SKILLS[skillId], levels = snapshot.skills && typeof snapshot.skills === "object" && !Array.isArray(snapshot.skills) ? snapshot.skills : {};
    const currentLevel = Math.max(0, Math.floor(Number(levels[skillId]) || 0)), points = Math.max(0, Math.floor(Number(snapshot.skillPoints) || 0));
    if (currentLevel >= 5) return response({ error: "skill_max_level" }, 409);
    if (points < skill.cost) return response({ error: "insufficient_skill_points", required: skill.cost, available: points }, 409);
    if (!skill.requires.every(id => Math.max(0, Math.floor(Number(levels[id]) || 0)) > 0)) return response({ error: "skill_prerequisite_locked" }, 403);
    levels[skillId] = currentLevel + 1; snapshot.skills = levels; snapshot.skillPoints = points - skill.cost;
    const now = Math.floor(Date.now() / 1000);
    const update = await updatePlayerSnapshotUnlocked(env,playerId,expectedRevision,snapshot,now);
    if(Number(update.meta?.changes||0)!==1)return response({error:update.lock||"cloud_save_conflict"},409);
    return response({ ok: true, skillId, level: currentLevel + 1, skillPoints: snapshot.skillPoints, revision: expectedRevision + 1, snapshot });
  }

  if (url.pathname === "/api/story/action" && request.method === "POST") {
    const playerId=await requirePlayer(request,env);if(!playerId)return response({error:"unauthorized"},401);
    let body;try{body=await request.json();}catch{return response({error:"invalid_json"},400);}
    const action=String(body.action||""),choiceId=typeof body.choiceId==="string"?body.choiceId:"",expectedRevision=body.expectedRevision;
    if(!["briefing","choice"].includes(action)||typeof expectedRevision!=="number"||!Number.isSafeInteger(expectedRevision)||expectedRevision<1||choiceId.length>32)return response({error:"invalid_story_request"},400);
    const saved=await env.DB.prepare("SELECT snapshot_json,revision,schema_version FROM player_saves WHERE player_id=?").bind(playerId).first();
    if(!saved)return response({error:"player_save_unavailable"},404);
    if(Number(saved.revision)!==expectedRevision)return response({error:"cloud_save_conflict",revision:Number(saved.revision)},409);
    let snapshot;try{snapshot=JSON.parse(saved.snapshot_json);}catch{return response({error:"save_corrupt"},409);}
    const result=resolveServerStoryAction(snapshot,action,choiceId);if(result.error)return response({error:result.error},400);
    const now=Math.floor(Date.now()/1000);
    const update = await updatePlayerSnapshotUnlocked(env,playerId,expectedRevision,snapshot,now);
    if(Number(update.meta?.changes||0)!==1)return response({error:update.lock||"cloud_save_conflict"},409);
    return response({ok:true,story:snapshot.story,snapshot,cloudSave:{schemaVersion:Number(saved.schema_version)||1,revision:expectedRevision+1,updatedAt:now}});
  }
  if(url.pathname==="/api/player/objectives/claim"&&request.method==="POST"){
    const playerId=await requirePlayer(request,env);if(!playerId)return response({error:"unauthorized"},401);
    let body;try{body=await request.json();}catch{return response({error:"invalid_json"},400);}
    const taskId=typeof body.taskId==="string"?body.taskId:"",expectedRevision=body.expectedRevision;
    if(!/^(runs|bosses|levels|scrap|fabric|cells|artifacts|gear|story|skills)_([1-9]|10)$/.test(taskId)||!Number.isSafeInteger(expectedRevision)||expectedRevision<1)return response({error:"invalid_objective_request"},400);
    const saved=await env.DB.prepare("SELECT schema_version,revision,snapshot_json FROM player_saves WHERE player_id=?").bind(playerId).first();
    if(!saved)return response({error:"save_not_migrated"},409);
    const revision=Number(saved.revision)||1;if(revision!==expectedRevision)return response({error:"cloud_save_conflict",revision},409);
    let snapshot;try{snapshot=JSON.parse(saved.snapshot_json);}catch{return response({error:"save_corrupt"},409);}
    ensureServerMiniTaskState(snapshot);
    const next=serverMiniTaskDefinitions(snapshot).find(task=>!snapshot.claimedMiniTasks.includes(task.id));
    if(!next)return response({error:"objectives_completed"},409);
    if(taskId!==next.id)return response({error:"objective_not_next",nextTaskId:next.id},409);
    if(next.progress<next.target)return response({error:"objective_not_ready",progress:next.progress,target:next.target},409);
    snapshot.claimedMiniTasks.push(next.id);
    snapshot.credits=(Number(snapshot.credits)||0)+next.coins;addServerXp(snapshot,next.xp);
    snapshot.skillPoints=(Number(snapshot.skillPoints)||0)+next.skillPoints;
    const reward=next.final?"Особая награда за 100 целей: +"+next.coins+" ₡, +"+next.xp+" XP, +"+next.skillPoints+" очка навыков.":next.milestone?"Контрольная точка "+next.number+"/100: +"+next.coins+" ₡ и +"+next.xp+" XP.":"+"+next.coins+" ₡ и +"+next.xp+" XP.";
    snapshot.log=Array.isArray(snapshot.log)?snapshot.log:[];snapshot.log.unshift("Мини-задание "+next.number+"/100 выполнено: "+next.title+" — "+reward);snapshot.log=snapshot.log.slice(0,6);
    ensureServerMiniTaskState(snapshot);
    const now=Math.floor(Date.now()/1000),update=await updatePlayerSnapshotUnlocked(env,playerId,revision,snapshot,now);
    if(Number(update.meta?.changes||0)!==1)return response({error:update.lock||"cloud_save_conflict"},409);
    return response({ok:true,objective:{id:next.id,number:next.number,title:next.title,coins:next.coins,xp:next.xp,skillPoints:next.skillPoints,milestone:next.milestone,final:next.final},
      snapshot,revision:revision+1,updatedAt:now,cloudSave:{schemaVersion:Number(saved.schema_version)||1,revision:revision+1,updatedAt:now}});
  }
  if (url.pathname === "/api/player/tutorial/complete" && request.method === "POST") {
    const playerId = await requirePlayer(request, env);
    if (!playerId) return response({ error: "unauthorized" }, 401);
    let body; try { body = await request.json(); } catch { return response({ error: "invalid_json" }, 400); }
    const expectedRevision = body.expectedRevision;
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) return response({ error: "invalid_tutorial_request" }, 400);
    const saved = await env.DB.prepare("SELECT schema_version, revision, snapshot_json FROM player_saves WHERE player_id = ?").bind(playerId).first();
    if (!saved) return response({ error: "player_save_unavailable" }, 404);
    const revision = Number(saved.revision) || 1;
    if (revision !== expectedRevision) return response({ error: "cloud_save_conflict", revision }, 409);
    let snapshot; try { snapshot = JSON.parse(saved.snapshot_json); } catch { return response({ error: "save_corrupt" }, 409); }
    if (snapshot.tutorialCompleted === true) {
      return response({ ok: true, snapshot, cloudSave: { schemaVersion: Number(saved.schema_version) || 1, revision, updatedAt: Number(saved.updated_at) || Math.floor(Date.now() / 1000) } });
    }
    snapshot.tutorialCompleted = true;
    snapshot.tutorialStep = 0;
    const now = Math.floor(Date.now() / 1000);
    const update = await updatePlayerSnapshotUnlocked(env,playerId,expectedRevision,snapshot,now);
    if(Number(update.meta?.changes||0)!==1)return response({error:update.lock||"cloud_save_conflict"},409);
    return response({ ok: true, snapshot, cloudSave: { schemaVersion: Number(saved.schema_version) || 1, revision: expectedRevision + 1, updatedAt: now } });
  }

  if (url.pathname === "/api/player/save" && request.method === "GET") {
    const playerId = await requirePlayer(request, env);
    if (!playerId) return response({ error: "unauthorized" }, 401);
    const row = await env.DB.prepare("SELECT schema_version, revision, updated_at, snapshot_json FROM player_saves WHERE player_id = ?").bind(playerId).first();
    if (!row) return response({ error: "player_save_unavailable" }, 404);
    let snapshot;
    try { snapshot = JSON.parse(row.snapshot_json); } catch { return response({ error: "save_corrupt" }, 500); }
    return response({
      ok: true,
      schemaVersion: Number(row.schema_version) || 1,
      revision: Number(row.revision) || 1,
      updatedAt: Number(row.updated_at) || Math.floor(Date.now() / 1000),
      snapshot
    });
  }

  if (url.pathname === "/api/player/me" && request.method === "GET") {
    const playerId = await requirePlayer(request, env); if (!playerId) return response({ error: "unauthorized" }, 401);
    const now = Math.floor(Date.now() / 1000);
    // New accounts receive a server-authored character; client snapshots are never accepted.
    await env.DB.prepare("INSERT OR IGNORE INTO player_saves (player_id, schema_version, revision, snapshot_json, updated_at) VALUES (?, 1, 1, ?, ?)").bind(playerId, JSON.stringify(STARTER_SNAPSHOT), now).run();
    const row = await env.DB.prepare("SELECT schema_version, revision, updated_at, snapshot_json FROM player_saves WHERE player_id = ?").bind(playerId).first();
    if (!row) return response({ error: "player_save_unavailable" }, 503);
    let snapshot; try { snapshot = JSON.parse(row.snapshot_json); } catch { return response({ error: "save_corrupt" }, 500); }
    let revision=Number(row.revision)||1,updatedAt=Number(row.updated_at)||now;
    const miniTasksChanged=ensureServerMiniTaskState(snapshot),worldOpsChanged=ensureServerWorldOps(snapshot);
    if(miniTasksChanged||worldOpsChanged){
      const update = await updatePlayerSnapshotUnlocked(env,playerId,revision,snapshot,now);
      if(Number(update.meta?.changes||0)!==1)return response({error:update.lock||"cloud_save_conflict"},409);
      revision++;updatedAt=now;
    }
    return response({ ok: true, playerId, cloudSave: { schemaVersion: row.schema_version, revision, updatedAt }, snapshot });
  }
  return response({ error: "not_found" }, 404);
}
export class SquadRoom {
  constructor(ctx, env) { this.ctx=ctx; this.env=env; }
  async fetch(request) {
    const url=new URL(request.url);
    if(url.pathname==="/connect"){
      if((request.headers.get("Upgrade")||"").toLowerCase()!=="websocket")return new Response("WebSocket upgrade required",{status:426});
      const playerId=request.headers.get("x-vek-player-id")||"",squadId=request.headers.get("x-vek-squad-id")||"";
      if(!playerId||!Number.isSafeInteger(Number(squadId))||Number(squadId)<=0||!this.env.DB)return new Response("Invalid room authorization",{status:403});
      const member=await this.env.DB.prepare("SELECT squad_id FROM player_squad_members WHERE player_id=?").bind(playerId).first();
      if(!member||String(member.squad_id)!==squadId)return new Response("Squad membership required",{status:403});
      const pair=new WebSocketPair(),client=pair[0],server=pair[1];
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({playerId,squadId});
      server.send(JSON.stringify({type:"ready"}));
      return new Response(null,{status:101,webSocket:client});
    }
    if(url.pathname==="/broadcast"&&request.method==="POST"){
      let body;try{body=await request.json();}catch{return new Response("Invalid payload",{status:400});}
      if(!body?.message||!Number.isSafeInteger(Number(body.message.id)))return new Response("Invalid message",{status:400});
      const payload=JSON.stringify({type:"message",message:body.message});
      for(const socket of this.ctx.getWebSockets()){
        const attachment=socket.deserializeAttachment()||{};
        const member=await this.env.DB.prepare("SELECT squad_id FROM player_squad_members WHERE player_id=?").bind(String(attachment.playerId||"")).first();
        if(!member||String(member.squad_id)!==String(attachment.squadId)){
          try{socket.close(1008,"Squad membership changed");}catch{}
          continue;
        }
        try{socket.send(payload);}catch{try{socket.close(1011,"Delivery failed");}catch{}}
      }
      return new Response(null,{status:204});
    }
    return new Response("Not found",{status:404});
  }
  async webSocketMessage(socket) {
    try{socket.close(1008,"Server-push channel only");}catch{}
  }
  async webSocketClose() {}
  async webSocketError() {}
}


export { addServerXp, combatPlayerStats, resolveServerCombatAction, serverStoryRegionFactor, serverMarketFactor, serverGearSlot, serverGeneratedGearBonus, serverGearEffects, serverGearSetBonus };

export default {
  async fetch(request, env, ctx) {
    const cors = corsHeaders(request, env);
    try {
      const result = await handle(request, env);
      if (result.status === 101) return result;
      const headers = new Headers(result.headers);
      for (const [key, value] of Object.entries(cors)) headers.set(key, value);
      const outgoing = new Response(result.body, { status: result.status, headers });
      const eventName = posthogEventName(request, result.status);
      if (eventName) {
        const telemetry = capturePostHogEvent(env, request, eventName, result.status);
        if (typeof ctx?.waitUntil === "function") ctx.waitUntil(telemetry);
        else await telemetry;
      }
      return outgoing;
    } catch {
      const eventName = posthogEventName(request, 500);
      if (eventName) {
        const telemetry = capturePostHogEvent(env, request, eventName, 500);
        if (typeof ctx?.waitUntil === "function") ctx.waitUntil(telemetry);
        else await telemetry;
      }
      return response({ error: "internal_error" }, 500, cors);
    }
  }
};
