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
const COMBAT_GEAR = {
  jacket:{defense:2},cap:{agility:1},vest:{defense:3,health:3},cargo:{agility:2},trackers:{agility:2},grips:{defense:2,strength:1},
  fieldpack:{health:8,agility:2},helmet:{defense:3},chest:{defense:6,health:5},pants:{defense:2,agility:1},
  boots:{agility:3},gloves:{defense:5},backpack:{health:15,agility:1},
  echo_visor:{defense:5,agility:2},neon_carapace:{defense:8,health:8,strength:2},
  bio_frame:{health:22,agility:4},omega_grips:{defense:13,strength:5}
};
const SERVER_GEAR_SLOTS = {
  jacket:"body",cap:"head",vest:"body",cargo:"legs",trackers:"feet",grips:"hands",
  fieldpack:"back",helmet:"head",chest:"body",pants:"legs",boots:"feet",gloves:"hands",backpack:"back"
};
const SERVER_HEAL_ITEMS = { medkit:35, bandage:20, herb:12, water:8 };
const SERVER_GEAR_BASE = {
  head:{defense:2},body:{defense:3,health:2},legs:{defense:1,agility:2},
  feet:{agility:2},hands:{defense:2,strength:1},back:{health:5,agility:1}
};
const SERVER_GEAR_ZONE_FACTOR = {station:1,market:1.22,park:1.48,factory:1.78};
const SERVER_GEAR_TIER_FACTOR = {common:1,uncommon:1.25,rare:1.6,epic:2.15,legendary:2.8};
function serverGearInfo(id) {
  if (SERVER_GEAR_SLOTS[id]) return {slot:SERVER_GEAR_SLOTS[id],bonus:COMBAT_GEAR[id] || {}};
  const regional = {echo_visor:{slot:"head",bonus:COMBAT_GEAR.echo_visor},neon_carapace:{slot:"body",bonus:COMBAT_GEAR.neon_carapace},bio_frame:{slot:"back",bonus:COMBAT_GEAR.bio_frame},omega_grips:{slot:"hands",bonus:COMBAT_GEAR.omega_grips}};
  if (regional[id]) return regional[id];
  const match = /^gear_(station|market|park|factory)_(head|body|legs|feet|hands|back)_(common|uncommon|rare|epic|legendary)_([1-3])$/.exec(id);
  if (!match) return null;
  const [,zone,slot,tier,variantText] = match, variant = Number(variantText)-1;
  const factor = SERVER_GEAR_ZONE_FACTOR[zone] * SERVER_GEAR_TIER_FACTOR[tier] * (1 + variant*.055);
  const bonus = Object.fromEntries(Object.entries(SERVER_GEAR_BASE[slot]).map(([key,value])=>[key,Math.max(1,Math.round(value*factor))]));
  return {slot,bonus};
}
function combatPlayerStats(snapshot) {
  const cls = COMBAT_CLASSES[snapshot.playerClass] || COMBAT_CLASSES.scout;
  const stats = { strength:cls.strength, defense:cls.defense, agility:cls.agility, health:cls.health };
  for (const id of Object.values(snapshot.equipment || {})) {
    const bonus = serverGearInfo(id)?.bonus; if (bonus) for (const [key,value] of Object.entries(bonus)) stats[key] = (stats[key] || 0) + value;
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
const SERVER_SHELTER_COSTS = {
  medbay:[{credits:85,scrap:8,fabric:6},{credits:145,scrap:14,fabric:10,cell:2},{credits:230,scrap:22,fabric:16,circuit:3}],
  generator:[{credits:100,scrap:8,cell:5},{credits:170,scrap:14,cell:9,circuit:2},{credits:260,scrap:22,cell:14,circuit:5}],
  radio:[{credits:90,scrap:6,circuit:3},{credits:155,scrap:10,circuit:6,cell:2},{credits:245,scrap:16,circuit:10,cell:4}],
  workshop:[{credits:95,scrap:10,alloy:2},{credits:160,scrap:16,alloy:5,circuit:2},{credits:250,scrap:24,alloy:8,circuit:4}]
};
const SERVER_CRAFT_RECIPES = {
  cap:{fabric:2,scrap:1},vest:{scrap:3,fabric:2},cargo:{fabric:3,scrap:1},trackers:{fabric:2,cell:1},
  grips:{scrap:2,fabric:1,circuit:1},fieldpack:{scrap:3,fabric:3,circuit:1},helmet:{scrap:4,fabric:1,circuit:1},
  chest:{scrap:6,fabric:3,circuit:1},pants:{scrap:3,fabric:3},boots:{scrap:3,fabric:2,cell:1},
  gloves:{scrap:4,fabric:1},backpack:{scrap:5,fabric:4,circuit:2,cell:1},
  echo_visor:{signalCrystal:2,phaseCoil:1,circuit:2,scrap:5},
  neon_carapace:{holoChip:2,blackPass:1,neonDiamond:1,synthFiber:3},
  bio_frame:{bioSample:2,moonPetal:1,heartwood:1,resin:3},
  omega_grips:{servoMotor:2,reactorGlass:2,singularityCore:1,ceramicPlate:4},
  medkit:{fabric:2,herb:2,scrap:1},bandage:{fabric:1,herb:1},
  alloy:{scrap:5,circuit:1,staffUnlock:{id:"engineer",rank:1}},
  circuit:{scrap:3,cell:1,staffUnlock:{id:"engineer",rank:3}}
};
const SERVER_SKILL_RULES = {
  power:{cost:1,requires:[]}, combat:{cost:2,requires:["power"]}, mastery:{cost:3,requires:["combat"]},
  precision:{cost:3,requires:["combat"]}, legend:{cost:8,requires:["mastery","precision"]},
  doubleHit:{cost:5,requires:["legend"]}, executioner:{cost:5,requires:["legend"]},
  rage:{cost:3,requires:["doubleHit"]}, penetration:{cost:5,requires:["executioner"]},
  warborn:{cost:8,requires:["rage","penetration"]},
  guard:{cost:1,requires:[]}, fortress:{cost:2,requires:["guard"]}, ironBlood:{cost:3,requires:["fortress"]},
  survivor:{cost:5,requires:["ironBlood"]}, bulwark:{cost:3,requires:["fortress"]},
  secondWind:{cost:5,requires:["survivor"]}, thorns:{cost:3,requires:["bulwark"]},
  stability:{cost:5,requires:["secondWind"]}, regeneration:{cost:8,requires:["stability"]},
  lastStand:{cost:8,requires:["thorns","regeneration"]},
  agile:{cost:1,requires:[]}, reflex:{cost:2,requires:["agile"]}, vitality:{cost:2,requires:["reflex"]},
  tracker:{cost:3,requires:["reflex"]}, scavenger:{cost:3,requires:["tracker"]},
  fortune:{cost:5,requires:["scavenger"]}, quickHands:{cost:3,requires:["vitality"]},
  evasion:{cost:5,requires:["quickHands"]}, explorer:{cost:5,requires:["fortune"]},
  ghost:{cost:8,requires:["evasion","explorer"]}
};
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
  if (url.pathname === "/api/player/shelter/upgrade" && request.method === "POST") {
    const playerId = await requirePlayer(request, env);
    if (!playerId) return response({ error: "unauthorized" }, 401);
    let body; try { body = await request.json(); } catch { return response({ error: "invalid_json" }, 400); }
    const facility = String(body.facility || ""), expectedRevision = Number(body.expectedRevision), costs = SERVER_SHELTER_COSTS[facility];
    if (!costs || !Number.isInteger(expectedRevision) || expectedRevision < 1) return response({ error:"invalid_shelter_request" },400);
    const saved = await env.DB.prepare("SELECT snapshot_json, revision FROM player_saves WHERE player_id = ?").bind(playerId).first();
    if (!saved) return response({ error:"player_save_unavailable" },409);
    if (Number(saved.revision)!==expectedRevision) return response({ error:"stale_save",revision:Number(saved.revision) },409);
    let snapshot; try { snapshot=JSON.parse(saved.snapshot_json); } catch { return response({ error:"save_corrupt" },409); }
    snapshot.shelter=snapshot.shelter&&typeof snapshot.shelter==="object"&&!Array.isArray(snapshot.shelter)?snapshot.shelter:{};
    const level=Math.max(0,Math.min(3,Math.floor(Number(snapshot.shelter[facility])||0))),cost=costs[level];
    if (!cost) return response({ error:"shelter_max_level" },409);
    snapshot.inventory=snapshot.inventory&&typeof snapshot.inventory==="object"&&!Array.isArray(snapshot.inventory)?snapshot.inventory:{};
    for (const [key,amount] of Object.entries(cost)) {
      const available=key==="credits"?(Number(snapshot.credits)||0):(Number(snapshot.inventory[key])||0);
      if (available<amount) return response({ error:"insufficient_shelter_resources",resource:key,required:amount,available },409);
    }
    for (const [key,amount] of Object.entries(cost)) {
      if (key==="credits") snapshot.credits-=amount;
      else { snapshot.inventory[key]-=amount; if (!snapshot.inventory[key]) delete snapshot.inventory[key]; }
    }
    snapshot.shelter[facility]=level+1;
    if (facility==="medbay") snapshot.health=Math.min(combatMaxHealth(snapshot,combatPlayerStats(snapshot)),(Number(snapshot.health)||0)+12);
    const now=Math.floor(Date.now()/1000);
    const write=await env.DB.prepare("UPDATE player_saves SET snapshot_json = ?, revision = revision + 1, updated_at = ? WHERE player_id = ? AND revision = ?").bind(JSON.stringify(snapshot),now,playerId,expectedRevision).run();
    if (Number(write.meta?.changes||0)!==1) return response({error:"stale_save"},409);
    return response({ok:true,facility,level:level+1,snapshot,cloudSave:{schemaVersion:1,revision:expectedRevision+1,updatedAt:now}});
  }
  if (url.pathname === "/api/player/craft" && request.method === "POST") {
    const playerId = await requirePlayer(request, env);
    if (!playerId) return response({ error: "unauthorized" }, 401);
    let body; try { body = await request.json(); } catch { return response({ error: "invalid_json" }, 400); }
    const itemId=String(body.itemId||""),expectedRevision=Number(body.expectedRevision),recipe=SERVER_CRAFT_RECIPES[itemId];
    if (!recipe||!Number.isInteger(expectedRevision)||expectedRevision<1) return response({error:"invalid_craft_request"},400);
    const saved=await env.DB.prepare("SELECT snapshot_json, revision FROM player_saves WHERE player_id = ?").bind(playerId).first();
    if(!saved)return response({error:"player_save_unavailable"},409);
    if(Number(saved.revision)!==expectedRevision)return response({error:"stale_save",revision:Number(saved.revision)},409);
    let snapshot;try{snapshot=JSON.parse(saved.snapshot_json)}catch{return response({error:"save_corrupt"},409)}
    snapshot.inventory=snapshot.inventory&&typeof snapshot.inventory==="object"&&!Array.isArray(snapshot.inventory)?snapshot.inventory:{};
    const unlock=recipe.staffUnlock,rank=Math.max(0,Math.min(3,Math.floor(Number(snapshot.shelterStaffProgress?.[unlock?.id]?.rank)||0)));
    if(unlock&&rank<unlock.rank)return response({error:"craft_locked_by_staff",requiredRank:unlock.rank},403);
    for(const [key,amount] of Object.entries(recipe)){
      if(key==="staffUnlock")continue;
      const available=Number(snapshot.inventory[key])||0;
      if(available<amount)return response({error:"insufficient_craft_materials",resource:key,required:amount,available},409);
    }
    for(const [key,amount] of Object.entries(recipe)){
      if(key==="staffUnlock")continue;
      snapshot.inventory[key]-=amount;if(!snapshot.inventory[key])delete snapshot.inventory[key];
    }
    snapshot.inventory[itemId]=(Number(snapshot.inventory[itemId])||0)+1;
    const now=Math.floor(Date.now()/1000);
    const write=await env.DB.prepare("UPDATE player_saves SET snapshot_json = ?, revision = revision + 1, updated_at = ? WHERE player_id = ? AND revision = ?").bind(JSON.stringify(snapshot),now,playerId,expectedRevision).run();
    if(Number(write.meta?.changes||0)!==1)return response({error:"stale_save"},409);
    return response({ok:true,itemId,snapshot,cloudSave:{schemaVersion:1,revision:expectedRevision+1,updatedAt:now}});
  }
  if (url.pathname === "/api/player/class" && request.method === "POST") {
    const playerId = await requirePlayer(request, env);
    if (!playerId) return response({ error: "unauthorized" }, 401);
    let body; try { body = await request.json(); } catch { return response({ error: "invalid_json" }, 400); }
    const classId = String(body.classId || ""), expectedRevision = Number(body.expectedRevision);
    if (!Object.prototype.hasOwnProperty.call(COMBAT_CLASSES,classId) || !Number.isInteger(expectedRevision) || expectedRevision < 1) return response({ error: "invalid_class_request" },400);
    const saved = await env.DB.prepare("SELECT snapshot_json, revision FROM player_saves WHERE player_id = ?").bind(playerId).first();
    if (!saved) return response({ error: "player_save_unavailable" },409);
    if (Number(saved.revision) !== expectedRevision) return response({ error: "stale_save", revision:Number(saved.revision) },409);
    let snapshot; try { snapshot = JSON.parse(saved.snapshot_json); } catch { return response({ error:"save_corrupt" },409); }
    const now = Date.now(), currentClass = COMBAT_CLASSES[snapshot.playerClass] ? snapshot.playerClass : "scout";
    if (classId !== currentClass && snapshot.classChangedAt && now - Number(snapshot.classChangedAt) < 86400000) return response({ error:"class_change_cooldown", availableAt:Number(snapshot.classChangedAt)+86400000 },409);
    const oldMax = combatMaxHealth(snapshot,combatPlayerStats(snapshot)), oldHealth = Math.max(0,Math.min(oldMax,Number(snapshot.health)||0));
    if (classId !== currentClass) { snapshot.playerClass = classId; snapshot.classChangedAt = now; }
    snapshot.classSelectionConfirmed = true;
    const newMax = combatMaxHealth(snapshot,combatPlayerStats(snapshot));
    snapshot.health = Math.max(1,Math.min(newMax,Math.round(newMax*(oldHealth/Math.max(1,oldMax)))));
    const updatedAt = Math.floor(now/1000);
    const write = await env.DB.prepare("UPDATE player_saves SET snapshot_json = ?, revision = revision + 1, updated_at = ? WHERE player_id = ? AND revision = ?").bind(JSON.stringify(snapshot),updatedAt,playerId,expectedRevision).run();
    if (Number(write.meta?.changes || 0) !== 1) return response({ error:"stale_save" },409);
    return response({ ok:true, snapshot, cloudSave:{schemaVersion:1,revision:expectedRevision+1,updatedAt} });
  }
  if (url.pathname === "/api/player/gear" && request.method === "POST") {
    const playerId = await requirePlayer(request, env);
    if (!playerId) return response({ error: "unauthorized" }, 401);
    let body; try { body = await request.json(); } catch { return response({ error: "invalid_json" }, 400); }
    const action = String(body.action || ""), itemId = String(body.itemId || ""), slot = String(body.slot || ""), expectedRevision = Number(body.expectedRevision);
    if (!["equip","unequip"].includes(action) || !Number.isInteger(expectedRevision) || expectedRevision < 1) return response({ error: "invalid_gear_request" }, 400);
    if (action === "equip" && !serverGearInfo(itemId)) return response({ error: "unknown_equipment" }, 400);
    if (action === "unequip" && !["head","body","legs","feet","hands","back"].includes(slot)) return response({ error: "invalid_equipment_slot" }, 400);
    const saved = await env.DB.prepare("SELECT snapshot_json, revision FROM player_saves WHERE player_id = ?").bind(playerId).first();
    if (!saved) return response({ error: "player_save_unavailable" }, 409);
    if (Number(saved.revision) !== expectedRevision) return response({ error: "stale_save", revision: Number(saved.revision) }, 409);
    let snapshot; try { snapshot = JSON.parse(saved.snapshot_json); } catch { return response({ error: "save_corrupt" }, 409); }
    snapshot.inventory = snapshot.inventory && typeof snapshot.inventory === "object" && !Array.isArray(snapshot.inventory) ? snapshot.inventory : {};
    snapshot.equipment = snapshot.equipment && typeof snapshot.equipment === "object" && !Array.isArray(snapshot.equipment) ? snapshot.equipment : {};
    const targetSlot = action === "equip" ? serverGearInfo(itemId).slot : slot;
    if (action === "equip") {
      if ((Number(snapshot.inventory[itemId]) || 0) < 1) return response({ error: "item_not_owned" }, 409);
      const previous = snapshot.equipment[targetSlot];
      if (previous) snapshot.inventory[previous] = (Number(snapshot.inventory[previous]) || 0) + 1;
      snapshot.inventory[itemId] = (Number(snapshot.inventory[itemId]) || 0) - 1;
      if (!snapshot.inventory[itemId]) delete snapshot.inventory[itemId];
      snapshot.equipment[targetSlot] = itemId;
    } else {
      const previous = snapshot.equipment[targetSlot];
      if (!previous) return response({ error: "equipment_slot_empty" }, 409);
      snapshot.inventory[previous] = (Number(snapshot.inventory[previous]) || 0) + 1;
      snapshot.equipment[targetSlot] = null;
    }
    const stats = combatPlayerStats(snapshot);
    snapshot.health = Math.max(0, Math.min(stats.health, Number(snapshot.health) || 0));
    const now = Math.floor(Date.now()/1000);
    const write = await env.DB.prepare("UPDATE player_saves SET snapshot_json = ?, revision = revision + 1, updated_at = ? WHERE player_id = ? AND revision = ?").bind(JSON.stringify(snapshot),now,playerId,expectedRevision).run();
    if (Number(write.meta?.changes || 0) !== 1) return response({ error: "stale_save" },409);
    return response({ ok:true, action, slot:targetSlot, snapshot, cloudSave:{schemaVersion:1,revision:expectedRevision+1,updatedAt:now} });
  }
  if (url.pathname === "/api/player/items/use" && request.method === "POST") {
    const playerId = await requirePlayer(request, env);
    if (!playerId) return response({ error: "unauthorized" }, 401);
    let body; try { body = await request.json(); } catch { return response({ error: "invalid_json" }, 400); }
    const itemId = String(body.itemId || ""), expectedRevision = Number(body.expectedRevision), baseHeal = SERVER_HEAL_ITEMS[itemId];
    if (baseHeal === undefined || !Number.isInteger(expectedRevision) || expectedRevision < 1) return response({ error: "invalid_item_request" }, 400);
    const saved = await env.DB.prepare("SELECT snapshot_json, revision FROM player_saves WHERE player_id = ?").bind(playerId).first();
    if (!saved) return response({ error: "player_save_unavailable" }, 409);
    if (Number(saved.revision) !== expectedRevision) return response({ error: "stale_save", revision:Number(saved.revision) },409);
    let snapshot; try { snapshot = JSON.parse(saved.snapshot_json); } catch { return response({ error:"save_corrupt" },409); }
    snapshot.inventory = snapshot.inventory && typeof snapshot.inventory === "object" && !Array.isArray(snapshot.inventory) ? snapshot.inventory : {};
    if ((Number(snapshot.inventory[itemId]) || 0) < 1) return response({ error:"item_not_owned" },409);
    const stats = combatPlayerStats(snapshot), maxHp = combatMaxHealth(snapshot,stats), health = Math.max(0,Math.min(maxHp,Number(snapshot.health)||0));
    if (health >= maxHp) return response({ error:"health_full" },409);
    const classBonus = snapshot.playerClass === "medic" ? 1.2 : 1;
    const amount = Math.round(baseHeal * (1 + combatSkillBonus(snapshot,"heal")/100) * classBonus);
    const restored = Math.min(amount,maxHp-health);
    snapshot.health = health + restored;
    snapshot.inventory[itemId] = (Number(snapshot.inventory[itemId]) || 0) - 1;
    if (!snapshot.inventory[itemId]) delete snapshot.inventory[itemId];
    const now = Math.floor(Date.now()/1000);
    const write = await env.DB.prepare("UPDATE player_saves SET snapshot_json = ?, revision = revision + 1, updated_at = ? WHERE player_id = ? AND revision = ?").bind(JSON.stringify(snapshot),now,playerId,expectedRevision).run();
    if (Number(write.meta?.changes || 0) !== 1) return response({ error:"stale_save" },409);
    return response({ ok:true, itemId, restored, snapshot, cloudSave:{schemaVersion:1,revision:expectedRevision+1,updatedAt:now} });
  }
  if (url.pathname === "/api/player/skill/upgrade" && request.method === "POST") {
    const playerId = await requirePlayer(request, env);
    if (!playerId) return response({ error: "unauthorized" }, 401);
    let body; try { body = await request.json(); } catch { return response({ error: "invalid_json" }, 400); }
    const skillId = String(body.skillId || ""), expectedRevision = Number(body.expectedRevision);
    const rule = SERVER_SKILL_RULES[skillId];
    if (!rule || !Number.isInteger(expectedRevision) || expectedRevision < 1) return response({ error: "invalid_skill_request" }, 400);
    const saved = await env.DB.prepare("SELECT snapshot_json, revision FROM player_saves WHERE player_id = ?").bind(playerId).first();
    if (!saved) return response({ error: "player_save_unavailable" }, 409);
    if (Number(saved.revision) !== expectedRevision) return response({ error: "stale_save", revision: Number(saved.revision) }, 409);
    let snapshot; try { snapshot = JSON.parse(saved.snapshot_json); } catch { return response({ error: "save_corrupt" }, 409); }
    snapshot.skills = snapshot.skills && typeof snapshot.skills === "object" && !Array.isArray(snapshot.skills) ? snapshot.skills : {};
    const level = Math.max(0, Math.min(5, Math.floor(Number(snapshot.skills[skillId]) || 0)));
    if (level >= 5) return response({ error: "skill_max_level" }, 409);
    if (!rule.requires.every(required => Math.max(0, Number(snapshot.skills[required]) || 0) > 0)) return response({ error: "skill_prerequisite_locked" }, 409);
    const points = Math.max(0, Math.floor(Number(snapshot.skillPoints) || 0));
    if (points < rule.cost) return response({ error: "insufficient_skill_points", required: rule.cost, available: points }, 409);
    snapshot.skillPoints = points - rule.cost;
    snapshot.skills[skillId] = level + 1;
    const now = Math.floor(Date.now() / 1000);
    const write = await env.DB.prepare("UPDATE player_saves SET snapshot_json = ?, revision = revision + 1, updated_at = ? WHERE player_id = ? AND revision = ?").bind(JSON.stringify(snapshot), now, playerId, expectedRevision).run();
    if (Number(write.meta?.changes || 0) !== 1) return response({ error: "stale_save" }, 409);
    return response({ ok: true, skillId, skillLevel: level + 1, snapshot, cloudSave: { schemaVersion: Number(saved.schema_version) || 1, revision: expectedRevision + 1, updatedAt: now } });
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
