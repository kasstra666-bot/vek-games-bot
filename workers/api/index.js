const JSON_HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
const MAX_SAVE_BYTES = 512 * 1024;
const STARTER_SNAPSHOT = Object.freeze({
  shelter: { medbay: 0, generator: 0, radio: 0, workshop: 0 },
  shelterStaff: { engineer: false, medic: false, quartermaster: false, scout: false },
  shelterStaffProgress: { engineer: { progress: 0, rank: 0 }, medic: { progress: 0, rank: 0 }, quartermaster: { progress: 0, rank: 0 }, scout: { progress: 0, rank: 0 } },
  shelterStaffStories: { engineer: { stage: 0, completed: false, choice: null }, medic: { stage: 0, completed: false, choice: null }, quartermaster: { stage: 0, completed: false, choice: null }, scout: { stage: 0, completed: false, choice: null } },
  credits: 100, xp: 0, level: 1, health: 100, bossesDefeated: 0,
  playerClass: "scout", classChangedAt: null, classSelectionConfirmed: false,
  skillPoints: 0, skills: {}, inventory: { jacket: 1, medkit: 1, cell: 2, scrap: 4, fabric: 3 },
  equipment: { head: null, body: null, legs: null, feet: null, hands: null, back: null },
  runs: 0, log: [], artifacts: [], equippedArtifact: null,
  claimedHomeObjectives: [], claimedMiniTasks: [], miniTaskBaselines: {}, tutorialCompleted: false, tutorialStep: 0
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
const SERVER_GEAR_SLOTS = { jacket:"body",cap:"head",vest:"body",cargo:"legs",trackers:"feet",grips:"hands",fieldpack:"back",helmet:"head",chest:"body",pants:"legs",boots:"feet",gloves:"hands",backpack:"back" };

const SERVER_HOME_TASK_GROUPS = [
  {key:"runs",thresholds:[1,2,3,5,7,10,15,20,30,40]},
  {key:"bosses",thresholds:[1,2,3,4,5,6,7,8,9,10]},
  {key:"levels",thresholds:[2,3,4,5,6,7,8,9,10,11]},
  {key:"scrap",thresholds:[5,7,10,12,15,18,20,25,30,40]},
  {key:"fabric",thresholds:[4,5,7,9,12,15,18,20,25,30]},
  {key:"cells",thresholds:[3,4,5,7,9,12,15,18,20,25]},
  {key:"artifacts",thresholds:[1,2,3,4,5,6,7,8,9,10]},
  {key:"gear",thresholds:[1,2,3,4,5,6,7,8,9,10]},
  {key:"story",thresholds:[1,2,3,4,5,6,7,8,9,10]},
  {key:"skills",thresholds:[1,2,3,4,5,6,7,8,9,10]}
];
const SERVER_HOME_TASKS = SERVER_HOME_TASK_GROUPS.flatMap((group,groupIndex)=>group.thresholds.map((threshold,index)=>({
  id:group.key+"_"+(index+1),group:group.key,number:groupIndex*10+index+1,
  target:threshold-(index?group.thresholds[index-1]:0),threshold,index,groupIndex
})));
function serverHomeTaskMetric(snapshot,key) {
  const inventory=snapshot.inventory&&typeof snapshot.inventory==="object"&&!Array.isArray(snapshot.inventory)?snapshot.inventory:{};
  const equipment=snapshot.equipment&&typeof snapshot.equipment==="object"&&!Array.isArray(snapshot.equipment)?snapshot.equipment:{};
  if(key==="runs")return Math.max(0,Number(snapshot.runs)||0);
  if(key==="bosses")return Math.max(0,Number(snapshot.bossesDefeated)||0);
  if(key==="levels")return Math.max(1,Number(snapshot.level)||1);
  if(key==="scrap"||key==="fabric")return Math.max(0,Number(inventory[key])||0);
  if(key==="cells")return Math.max(0,Number(inventory.cell)||0);
  if(key==="artifacts")return Array.isArray(snapshot.artifacts)?snapshot.artifacts.length:0;
  if(key==="gear")return Object.keys(SERVER_GEAR_SLOTS).filter(id=>(Number(inventory[id])||0)>0||Object.values(equipment).includes(id)).length;
  if(key==="story") {
    const story=snapshot.story&&typeof snapshot.story==="object"?snapshot.story:{};
    return story.completed?12:Math.max(0,(Math.max(1,Number(story.chapter)||1)-1)*3+Math.min(3,Number(story.step)||0));
  }
  if(key==="skills")return Object.values(snapshot.skills&&typeof snapshot.skills==="object"?snapshot.skills:{}).reduce((sum,value)=>sum+Math.max(0,Number(value)||0),0);
  return 0;
}

const COMBAT_GEAR = {
  jacket:{defense:2},cap:{agility:1},vest:{defense:3,health:3},cargo:{agility:2},trackers:{agility:2},grips:{defense:2,strength:1},
  fieldpack:{health:8,agility:2},helmet:{defense:3},chest:{defense:6,health:5},pants:{defense:2,agility:1},
  boots:{agility:3},gloves:{defense:5},backpack:{health:15,agility:1}
};
function combatPlayerStats(snapshot) {
  const cls = COMBAT_CLASSES[snapshot.playerClass] || COMBAT_CLASSES.scout;
  const stats = { strength:cls.strength, defense:cls.defense, agility:cls.agility, health:cls.health };
  for (const id of Object.values(snapshot.equipment || {})) {
    const bonus = COMBAT_GEAR[id]; if (bonus) for (const [key,value] of Object.entries(bonus)) stats[key] = (stats[key] || 0) + value;
  }
  const levels = snapshot.skills || {};
  const statSkills = {power:["strength",1],combat:["strength",2],mastery:["strength",2],legend:["all",1],guard:["defense",1],fortress:["defense",2],ironBlood:["health",8],survivor:["health",12],agile:["agility",1],reflex:["agility",2],vitality:["health",5]};
  for (const [id,[stat,amount]] of Object.entries(statSkills)) {
    const level = Math.max(0,Math.min(20,Number(levels[id])||0));
    if (stat === "all") { stats.strength += amount*level; stats.defense += amount*level; stats.agility += amount*level; }
    else stats[stat] += amount*level;
  }
  stats.health += (Number(snapshot.shelter?.medbay)||0)*12;
  return stats;
}
function combatMaxHealth(snapshot, stats) { return Math.max(1, stats.health); }
function incomingCombatDamage(amount, snapshot) {
  const reduction = Math.max(0,Math.min(.6,combatSkillBonus(snapshot,"reduction")/100));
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
  return levels;
}
const SERVER_LOOT = {
  station:{common:["subwayCopper","scrap","fabric"],uncommon:["transitToken","cell","circuit"],rare:["signalCrystal","circuit","cell"],epic:["phaseCoil","core"],legendary:["echoRelic"]},
  market:{common:["marketSpice","fabric","scrap"],uncommon:["synthFiber","seed","cell"],rare:["holoChip","circuit","seed"],epic:["blackPass","core"],legendary:["neonDiamond"]},
  park:{common:["wildMushroom","herb","water"],uncommon:["resin","seed","herb"],rare:["bioSample","seed","water"],epic:["moonPetal","core"],legendary:["heartwood"]},
  factory:{common:["steelBearing","scrap","alloy"],uncommon:["ceramicPlate","cell","alloy"],rare:["servoMotor","circuit","alloy"],epic:["reactorGlass","core"],legendary:["singularityCore"]}
};
const SERVER_RARITY_MULT = {common:1,uncommon:1.3,rare:1.8,epic:2.7,legendary:4};
const SERVER_REGION_DIFFICULTY = {station:1,market:2,park:3,factory:4};
const SERVER_ENEMY_MOVES = {
  ambush:{mult:1.45},drone_burst:{mult:1.55},scavenge:{heal:.09},frenzy:{mult:1.4},precision:{mult:1.3,pierce:.45},
  mutant_slam:{mult:1.5,bleed:true},toxic:{mult:1.15,pierce:.35,poison:true},armored_rush:{mult:1.35,pierce:.25},
  overload:{mult:1.5},fortify:{heal:.07,guard:true},unstable:{mult:1.65}
};
function resolveServerCombatAction(snapshot, combat, action, regionId) {
  const costs = {attack:1,heavy:3,power:3,quickstep:3,surge:2,defend:3,heal:2,flee:0};
  if (!Object.prototype.hasOwnProperty.call(costs,action)) return {error:"invalid_combat_action"};
  if (combat.defeated || combat.lost) return {error:"combat_finished"};
  const stats = combatPlayerStats(snapshot), maxHp = combatMaxHealth(snapshot,stats);
  snapshot.health = Math.max(0,Math.min(maxHp,Number(snapshot.health)||0));
  combat.energy = Math.max(0,Math.min(6,Number(combat.energy)||0));
  combat.maxEnergy = 6;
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
  else {
    const moveBoost = Number(combat.nextDamageBoost)||1; combat.nextDamageBoost = 0;
    const hitBase = action === "heavy" ? .78 : action === "power" ? .86 : .94;
    const hitChance = Math.max(.6,hitBase-Math.max(0,(Number(combat.agility)||5)-5)*.008);
    if (randomFloat() < hitChance) {
      const heavy = action === "heavy", power = action === "power";
      let damage = Math.max(2,Math.round(stats.strength*(power?2.1:heavy?2.25:1)*moveBoost*(1+combatSkillBonus(snapshot,"damage")/100)*(combat.enemyGuard?.72:1)+randomFloat()*4));
      combat.enemyGuard = 0;
      const critical = randomFloat() < Math.min(.6,combatSkillBonus(snapshot,"crit")/100);
      if (critical) damage = Math.round(damage*(1.5+combatSkillBonus(snapshot,"critDamage")/100));
      combat.hp = Math.max(0,combat.hp-damage);
      let extra = "";
      if (power && randomFloat()<.18) { combat.enemyStatuses = combat.enemyStatuses||{}; combat.enemyStatuses.stun={turns:1,damage:0}; extra=" · ОГЛУШЕНИЕ"; }
      else if ((heavy||critical) && randomFloat()<(critical?.55:.45)) { combat.enemyStatuses=combat.enemyStatuses||{}; combat.enemyStatuses.bleed={turns:2,damage:Math.max(2,Math.round(damage*.08))}; extra=" · КРОВОТЕЧЕНИЕ"; }
      if (randomFloat()<Math.min(.5,combatSkillBonus(snapshot,"double")/100)) { const second=Math.max(1,Math.round(damage*.65)); combat.hp=Math.max(0,combat.hp-second); damage+=second; extra+=" · ДВОЙНОЙ УДАР"; }
      notice = (power?"Разрывной выпад":heavy?"Сильный удар":"Обычная атака")+": "+damage+" урона"+(critical?" · КРИТ!":"")+extra+".";
      effect = critical?"critical":extra?"double":"hit";
    } else { notice="Атака промахнулась."; effect="miss"; }
  }
  const enemyTick = tickServerStatuses(combat,"enemy");
  if (enemyTick>0) { combat.hp=Math.max(0,combat.hp-enemyTick); notice+=" Эффекты наносят врагу "+enemyTick+" урона."; }
  if (combat.hp<=0) {
    combat.hp=0; combat.defeated=true; effect="win";
    const rarity=SERVER_RARITY_MULT[combat.rarity]||1, difficulty=SERVER_REGION_DIFFICULTY[regionId]||1;
    const xp=Math.round((18+difficulty*5)*rarity*(1+combatSkillBonus(snapshot,"xp")/100));
    const coins=Math.round((8+difficulty*5)*rarity*(1+combatSkillBonus(snapshot,"coins")/100));
    const pool=SERVER_LOOT[regionId]?.[combat.rarity]||SERVER_LOOT[regionId]?.common||["scrap"];
    const drop=pool[randomInt(pool.length)], qty=["epic","legendary"].includes(combat.rarity)?2:1;
    snapshot.credits=(Number(snapshot.credits)||0)+coins;
    snapshot.inventory=snapshot.inventory||{}; snapshot.inventory[drop]=(Number(snapshot.inventory[drop])||0)+qty;
    if (randomFloat()<Math.min(.8,({common:0,uncommon:.08,rare:.18,epic:.3,legendary:.45}[combat.rarity]||0)+combatSkillBonus(snapshot,"loot")/100)) {
      const extra=pool[randomInt(pool.length)]; snapshot.inventory[extra]=(Number(snapshot.inventory[extra])||0)+1;
      combat.reward={xp,coins,drop,qty,extra};
    } else combat.reward={xp,coins,drop,qty};
    addServerXp(snapshot,xp);
    const regen=Math.min(maxHp-snapshot.health,Math.floor(maxHp*combatSkillBonus(snapshot,"regen")/100));
    if(regen>0)snapshot.health+=regen;
    combat.reward.regen=regen;
    return {ok:true,action,combat,snapshot,notice:"Победа: +"+xp+" XP, +"+coins+" ₡.",effect};
  }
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
    if(guaranteed||randomFloat()<=dodge){notice+=" Уклонение от атаки.";}
    else {
      const armorMultiplier=combat.playerArmor?.turns>0?1-(combat.playerArmor.reduction||.35):1;
      const damage=combatEnemyDamage(combat.attack,stats.defense,pierce,enemyMult,armorMultiplier,snapshot);
      snapshot.health=Math.max(0,snapshot.health-damage);
      if(combat.pendingPlayerStatus){combat.playerStatuses=combat.playerStatuses||{};combat.playerStatuses[combat.pendingPlayerStatus.type]=combat.pendingPlayerStatus;combat.pendingPlayerStatus=null;}
      const counter=Math.round(damage*combatSkillBonus(snapshot,"counter")/100);
      if(counter>0)combat.hp=Math.max(1,combat.hp-counter);
      notice+=" Противник наносит "+damage+" урона."+(counter?" Ответный импульс: "+counter+".":"");
    }
    if(combat.playerArmor?.turns>0)combat.playerArmor.turns--;
    combat.defending=false;
  }
  if(snapshot.health<=0){combat.lost=true;snapshot.health=1;notice+=" Поражение. Пришлось отступить.";}
  else {combat.energy=Math.min(combat.maxEnergy,combat.energy+2);combat.turns=(Number(combat.turns)||0)+1;}
  return {ok:true,action,combat,snapshot,notice:notice+(specialNotice?" "+specialNotice:""),effect};
}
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
    const run = await env.DB.prepare("SELECT id, region_id, task_index, encounter_json, combat_json, action_seq, created_at FROM expedition_runs WHERE player_id = ? AND status = 'active' LIMIT 1").bind(playerId).first();
    return response({ ok: true, expedition: run ? { runId: run.id, regionId: run.region_id, taskIndex: run.task_index, enemy: run.encounter_json ? JSON.parse(run.encounter_json) : null, combat: run.combat_json ? JSON.parse(run.combat_json) : null, actionSeq: Number(run.action_seq)||0, createdAt: run.created_at } : null });
  }

  if (url.pathname === "/api/expeditions/action" && request.method === "POST") {
    const playerId = await requirePlayer(request, env);
    if (!playerId) return response({ error: "unauthorized" }, 401);
    let body; try { body = await request.json(); } catch { return response({ error: "invalid_json" }, 400); }
    const runId = String(body.runId || ""), actionId = String(body.actionId || ""), action = String(body.action || "");
    const expectedSeq = Number(body.expectedSeq);
    if (!runId || runId.length > 64 || !/^[a-zA-Z0-9._:-]{8,100}$/.test(actionId) || !Number.isInteger(expectedSeq) || expectedSeq < 0) return response({ error: "invalid_action_request" }, 400);
    const run = await env.DB.prepare("SELECT id, region_id, encounter_json, combat_json, action_seq, last_action_id, status FROM expedition_runs WHERE id = ? AND player_id = ?").bind(runId,playerId).first();
    if (!run) return response({ error: "expedition_not_found" }, 404);
    if (run.last_action_id === actionId && run.combat_json) {
      const previous = JSON.parse(run.combat_json);
      if (previous.lastResult) return response({ ...previous.lastResult, actionSeq: Number(run.action_seq)||0, replayed: true });
    }
    if (run.status !== "active") return response({ error: "expedition_not_active" }, 409);
    const currentSeq = Number(run.action_seq)||0;
    if (expectedSeq !== currentSeq) return response({ error: "stale_action", actionSeq: currentSeq }, 409);
    const saved = await env.DB.prepare("SELECT snapshot_json, revision FROM player_saves WHERE player_id = ?").bind(playerId).first();
    if (!saved) return response({ error: "save_not_migrated" }, 409);
    let snapshot; try { snapshot = JSON.parse(saved.snapshot_json); } catch { return response({ error: "save_corrupt" }, 409); }
    const enemy = run.encounter_json ? JSON.parse(run.encounter_json) : null;
    if (!enemy) return response({ error: "no_combat_encounter" }, 409);
    let combat;
    try { combat = run.combat_json ? JSON.parse(run.combat_json) : null; } catch { return response({ error: "combat_state_corrupt" }, 409); }
    if (!combat) combat = { name:enemy.name, hp:enemy.hp, maxHp:enemy.maxHp, attack:enemy.attack, agility:enemy.agility, skill:enemy.skill, rarity:enemy.rarity, energy:2, maxEnergy:6, turns:0, enemyStatuses:{}, playerStatuses:{} };
    const result = resolveServerCombatAction(snapshot,combat,action,run.region_id);
    if (result.error) return response({ error:result.error, required:result.required, energy:result.energy }, result.error === "invalid_combat_action" ? 400 : 409);
    const nextSeq = currentSeq + 1, now = Math.floor(Date.now()/1000);
    const status = result.combat.defeated ? "completed" : result.combat.lost ? "abandoned" : "active";
    const publicResult = { ok:true, action, combat:result.combat, notice:result.notice || "", effect:result.effect || "", reward:result.combat.reward || null, player:{health:snapshot.health,maxHealth:combatMaxHealth(snapshot,combatPlayerStats(snapshot)),xp:snapshot.xp,level:snapshot.level,credits:snapshot.credits,inventory:snapshot.inventory}, status };
    result.combat.lastResult = { ok:true, action, notice:publicResult.notice, effect:publicResult.effect, reward:publicResult.reward, player:publicResult.player, status };
    const saveStatement = env.DB.prepare("UPDATE player_saves SET snapshot_json = ?, revision = revision + 1, updated_at = ? WHERE player_id = ? AND revision = ? AND EXISTS (SELECT 1 FROM expedition_runs WHERE id = ? AND player_id = ? AND status = 'active' AND action_seq = ?)").bind(JSON.stringify(snapshot),now,playerId,Number(saved.revision),runId,playerId,currentSeq);
    const runStatement = env.DB.prepare("UPDATE expedition_runs SET combat_json = ?, action_seq = action_seq + 1, last_action_id = ?, status = ?, finished_at = ? WHERE id = ? AND player_id = ? AND status = 'active' AND action_seq = ? AND EXISTS (SELECT 1 FROM player_saves WHERE player_id = ? AND revision = ?)").bind(JSON.stringify(result.combat),actionId,status,status === "active" ? null : now,runId,playerId,currentSeq,playerId,Number(saved.revision)+1);
    const writes = await env.DB.batch([saveStatement,runStatement]);
    const savedChanges = Number(writes?.[0]?.meta?.changes || 0), runChanges = Number(writes?.[1]?.meta?.changes || 0);
    if (savedChanges !== 1 || runChanges !== 1) return response({ error:"concurrent_action_conflict" },409);
    return response({ ...publicResult, actionSeq:nextSeq });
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

  if (url.pathname === "/api/player/gear" && request.method === "POST") {
    const playerId = await requirePlayer(request, env);
    if (!playerId) return response({ error: "unauthorized" }, 401);
    let body; try { body = await request.json(); } catch { return response({ error: "invalid_json" }, 400); }
    const action = body.action, itemId = typeof body.itemId === "string" ? body.itemId : "", slot = typeof body.slot === "string" ? body.slot : "";
    const expectedRevision = body.expectedRevision;
    if (!["equip","unequip"].includes(action) || typeof expectedRevision !== "number" || !Number.isSafeInteger(expectedRevision) || expectedRevision < 1) return response({ error: "invalid_gear_request" }, 400);
    if (action === "equip" && !Object.prototype.hasOwnProperty.call(SERVER_GEAR_SLOTS, itemId)) return response({ error: "unknown_equipment" }, 400);
    if (action === "unequip" && !["head","body","legs","feet","hands","back"].includes(slot)) return response({ error: "invalid_equipment_slot" }, 400);
    const saved = await env.DB.prepare("SELECT snapshot_json, revision FROM player_saves WHERE player_id = ?").bind(playerId).first();
    if (!saved) return response({ error: "player_save_unavailable" }, 404);
    if (Number(saved.revision) !== expectedRevision) return response({ error: "cloud_save_conflict", revision: Number(saved.revision) }, 409);
    let snapshot; try { snapshot = JSON.parse(saved.snapshot_json); } catch { return response({ error: "save_corrupt" }, 409); }
    snapshot.inventory = snapshot.inventory && typeof snapshot.inventory === "object" && !Array.isArray(snapshot.inventory) ? snapshot.inventory : {};
    snapshot.equipment = snapshot.equipment && typeof snapshot.equipment === "object" && !Array.isArray(snapshot.equipment) ? snapshot.equipment : {};
    const targetSlot = action === "equip" ? SERVER_GEAR_SLOTS[itemId] : slot;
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
    const update = await env.DB.prepare("UPDATE player_saves SET snapshot_json = ?, revision = revision + 1, updated_at = ? WHERE player_id = ? AND revision = ?").bind(JSON.stringify(snapshot), now, playerId, expectedRevision).run();
    if (Number(update.meta?.changes || 0) !== 1) return response({ error: "cloud_save_conflict" }, 409);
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
    const update = await env.DB.prepare("UPDATE player_saves SET snapshot_json = ?, revision = revision + 1, updated_at = ? WHERE player_id = ? AND revision = ?").bind(JSON.stringify(snapshot), now, playerId, expectedRevision).run();
    if (Number(update.meta?.changes || 0) !== 1) return response({ error: "cloud_save_conflict" }, 409);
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
    const product = products.find(p=>p.id===itemId);
    if (!product) return response({ error: "shop_product_unavailable" }, 404);
    const saved = await env.DB.prepare("SELECT snapshot_json, revision FROM player_saves WHERE player_id = ?").bind(playerId).first();
    if (!saved) return response({ error: "player_save_unavailable" }, 404);
    if (Number(saved.revision) !== expectedRevision) return response({ error: "cloud_save_conflict", revision: Number(saved.revision) }, 409);
    let snapshot; try { snapshot = JSON.parse(saved.snapshot_json); } catch { return response({ error: "save_corrupt" }, 409); }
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
    const update = await env.DB.prepare("UPDATE player_saves SET snapshot_json = ?, revision = revision + 1, updated_at = ? WHERE player_id = ? AND revision = ?").bind(JSON.stringify(snapshot), now, playerId, expectedRevision).run();
    if (Number(update.meta?.changes || 0) !== 1) return response({ error: "cloud_save_conflict" }, 409);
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
    const update = await env.DB.prepare("UPDATE player_saves SET snapshot_json = ?, revision = revision + 1, updated_at = ? WHERE player_id = ? AND revision = ?").bind(JSON.stringify(snapshot), now, playerId, expectedRevision).run();
    if (Number(update.meta?.changes || 0) !== 1) return response({ error: "cloud_save_conflict" }, 409);
    return response({ ok:true, itemId, price, snapshot, cloudSave:{ schemaVersion:Number(saved.schema_version)||1, revision:expectedRevision+1, updatedAt:now } });
  }


  if (url.pathname === "/api/player/tasks/claim" && request.method === "POST") {
    const playerId = await requirePlayer(request, env);
    if (!playerId) return response({ error: "unauthorized" }, 401);
    let body; try { body = await request.json(); } catch { return response({ error: "invalid_json" }, 400); }
    const taskId = typeof body.taskId === "string" ? body.taskId : "";
    const expectedRevision = body.expectedRevision;
    if (typeof expectedRevision !== "number" || !Number.isSafeInteger(expectedRevision) || expectedRevision < 1) return response({ error: "invalid_task_request" }, 400);
    const taskIndex = SERVER_HOME_TASKS.findIndex(task=>task.id===taskId);
    if (taskIndex < 0) return response({ error: "unknown_task" }, 400);
    const saved = await env.DB.prepare("SELECT snapshot_json, revision, schema_version FROM player_saves WHERE player_id = ?").bind(playerId).first();
    if (!saved) return response({ error: "player_save_unavailable" }, 404);
    if (Number(saved.revision) !== expectedRevision) return response({ error: "cloud_save_conflict", revision: Number(saved.revision) }, 409);
    let snapshot; try { snapshot = JSON.parse(saved.snapshot_json); } catch { return response({ error: "save_corrupt" }, 409); }
    snapshot.claimedMiniTasks = Array.isArray(snapshot.claimedMiniTasks) ? snapshot.claimedMiniTasks.filter(id=>typeof id==="string") : [];
    snapshot.miniTaskBaselines = snapshot.miniTaskBaselines && typeof snapshot.miniTaskBaselines==="object" && !Array.isArray(snapshot.miniTaskBaselines) ? snapshot.miniTaskBaselines : {};
    const nextIndex = SERVER_HOME_TASKS.findIndex(task=>!snapshot.claimedMiniTasks.includes(task.id));
    if (nextIndex < 0) return response({ error: "all_tasks_claimed" }, 409);
    const task = SERVER_HOME_TASKS[nextIndex];
    if (task.id !== taskId) return response({ error: "task_not_next", nextTaskId: task.id }, 409);
    const metric = serverHomeTaskMetric(snapshot,task.group);
    if (!Object.prototype.hasOwnProperty.call(snapshot.miniTaskBaselines,task.id)) {
      const baseline = task.number === 1 ? 0 : metric;
      snapshot.miniTaskBaselines[task.id] = baseline;
      if (task.number !== 1) {
        const now = Math.floor(Date.now()/1000);
        const update = await env.DB.prepare("UPDATE player_saves SET snapshot_json = ?, revision = revision + 1, updated_at = ? WHERE player_id = ? AND revision = ?").bind(JSON.stringify(snapshot),now,playerId,expectedRevision).run();
        if (Number(update.meta?.changes || 0) !== 1) return response({ error:"cloud_save_conflict" },409);
        return response({ ok:true, baselineInitialized:true, taskId, snapshot, cloudSave:{schemaVersion:Number(saved.schema_version)||1,revision:expectedRevision+1,updatedAt:now} });
      }
    }
    const baseline = Math.max(0,Number(snapshot.miniTaskBaselines[task.id])||0);
    const progress = Math.max(0,metric-baseline);
    if (progress < task.target) return response({ error:"task_not_complete", progress:Math.min(task.target,progress), target:task.target },409);
    const index = task.index, groupIndex = task.groupIndex, final = task.number === 100, milestone = task.number % 10 === 0;
    const coins = final ? 500 : milestone ? 70 + task.number*2 : 8 + ((index+groupIndex)%6)*2;
    const xp = final ? 150 : milestone ? 18 + Math.floor(task.number*.4) : 2 + ((index+groupIndex)%3);
    const skillPoints = final ? 10 : milestone ? 1 : 0;
    snapshot.claimedMiniTasks.push(task.id);
    snapshot.credits = Math.max(0,Number(snapshot.credits)||0) + coins;
    const gainedLevels = addServerXp(snapshot,xp);
    snapshot.skillPoints = Math.max(0,Number(snapshot.skillPoints)||0) + skillPoints;
    if (taskIndex < SERVER_HOME_TASKS.length-1) {
      const nextTask = SERVER_HOME_TASKS[taskIndex+1];
      snapshot.miniTaskBaselines[nextTask.id] = serverHomeTaskMetric(snapshot,nextTask.group);
    }
    snapshot.log = Array.isArray(snapshot.log) ? snapshot.log : [];
    snapshot.log.unshift("Цель выжившего "+task.number+"/100 выполнена: "+task.id+" — +"+coins+" кредитов, +"+xp+" XP"+(skillPoints?" и +"+skillPoints+" очков навыков":"")+".");
    snapshot.log = snapshot.log.slice(0,6);
    const now = Math.floor(Date.now()/1000);
    const update = await env.DB.prepare("UPDATE player_saves SET snapshot_json = ?, revision = revision + 1, updated_at = ? WHERE player_id = ? AND revision = ?").bind(JSON.stringify(snapshot),now,playerId,expectedRevision).run();
    if (Number(update.meta?.changes || 0) !== 1) return response({ error:"cloud_save_conflict" },409);
    return response({ ok:true, task:{id:task.id,number:task.number,coins,xp,skillPoints,gainedLevels}, snapshot, cloudSave:{schemaVersion:Number(saved.schema_version)||1,revision:expectedRevision+1,updatedAt:now} });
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
    const update = await env.DB.prepare("UPDATE player_saves SET snapshot_json = ?, revision = revision + 1, updated_at = ? WHERE player_id = ? AND revision = ?").bind(JSON.stringify(snapshot), now, playerId, expectedRevision).run();
    if (Number(update.meta?.changes || 0) !== 1) return response({ error: "cloud_save_conflict" }, 409);
    return response({ ok:true, facilityId, level:level + 1, snapshot, cloudSave:{ schemaVersion:Number(saved.schema_version)||1, revision:expectedRevision + 1, updatedAt:now } });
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
    const update = await env.DB.prepare("UPDATE player_saves SET snapshot_json = ?, revision = revision + 1, updated_at = ? WHERE player_id = ? AND revision = ?").bind(JSON.stringify(snapshot), now, playerId, expectedRevision).run();
    if (Number(update.meta?.changes || 0) !== 1) return response({ error: "cloud_save_conflict" }, 409);
    return response({ ok:true, itemId, restored, consumed:!preserved, snapshot, cloudSave:{ schemaVersion:Number(saved.schema_version)||1, revision:expectedRevision+1, updatedAt:now } });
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
    const update = await env.DB.prepare("UPDATE player_saves SET snapshot_json = ?, revision = revision + 1, updated_at = ? WHERE player_id = ? AND revision = ?").bind(JSON.stringify(snapshot), Math.floor(now / 1000), playerId, expectedRevision).run();
    if (Number(update.meta?.changes || 0) !== 1) return response({ error: "cloud_save_conflict" }, 409);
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
    const update = await env.DB.prepare("UPDATE player_saves SET snapshot_json = ?, revision = revision + 1, updated_at = ? WHERE player_id = ? AND revision = ?").bind(JSON.stringify(snapshot), now, playerId, expectedRevision).run();
    if (Number(update.meta?.changes || 0) !== 1) return response({ error: "cloud_save_conflict" }, 409);
    return response({ ok: true, skillId, level: currentLevel + 1, skillPoints: snapshot.skillPoints, revision: expectedRevision + 1, snapshot });
  }
  if (url.pathname === "/api/player/me" && request.method === "GET") {
    const playerId = await requirePlayer(request, env); if (!playerId) return response({ error: "unauthorized" }, 401);
    const now = Math.floor(Date.now() / 1000);
    // New accounts receive a server-authored character; client snapshots are never accepted.
    await env.DB.prepare("INSERT OR IGNORE INTO player_saves (player_id, schema_version, revision, snapshot_json, updated_at) VALUES (?, 1, 1, ?, ?)").bind(playerId, JSON.stringify(STARTER_SNAPSHOT), now).run();
    const row = await env.DB.prepare("SELECT schema_version, revision, updated_at, snapshot_json FROM player_saves WHERE player_id = ?").bind(playerId).first();
    if (!row) return response({ error: "player_save_unavailable" }, 503);
    let snapshot; try { snapshot = JSON.parse(row.snapshot_json); } catch { return response({ error: "save_corrupt" }, 500); }
    return response({ ok: true, playerId, cloudSave: { schemaVersion: row.schema_version, revision: row.revision, updatedAt: row.updated_at }, snapshot });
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
