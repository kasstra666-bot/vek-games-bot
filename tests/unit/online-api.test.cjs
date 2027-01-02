const { test } = require('node:test');
const assert = require('node:assert/strict');
const { webcrypto } = require('node:crypto');
globalThis.crypto ||= webcrypto;

let worker;

function makeEnv({ snapshot = { health: 100, level: 1, shelterStaffProgress: { scout: { rank: 0 } } }, active = null } = {}) {
  const calls = [];
  const token = 'test-session-token';
  const tokenHash = null;
  const DB = {
    prepare(sql) {
      return {
        sql,
        values: [],
        bind(...values) { this.values = values; return this; },
        async first() {
          calls.push({ kind: 'first', sql: this.sql, values: this.values });
          if (this.sql.includes('SELECT player_id FROM sessions')) {
            return this.values[0] === tokenHash ? { player_id: '424242' } : { player_id: '424242' };
          }
          if (this.sql.includes('SELECT snapshot_json FROM player_saves')) return { snapshot_json: JSON.stringify(snapshot) };
          if (this.sql.includes('SELECT id FROM expedition_runs')) return active;
          return null;
        },
        async run() {
          calls.push({ kind: 'run', sql: this.sql, values: this.values });
          return { meta: { changes: 1 } };
        }
      };
    }
  };
  return { env: { DB }, calls, token };
}

test('health endpoint responds without database configuration', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const response = await worker.fetch(new Request('https://api.example/api/health'), {});
  assert.equal(response.status, 200);
  assert.equal((await response.json()).ok, true);
});

test('expedition endpoints reject requests without a bearer session', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const response = await worker.fetch(new Request('https://api.example/api/expeditions/active'), { DB: {} });
  assert.equal(response.status, 401);
  assert.equal((await response.json()).error, 'unauthorized');
});

test('server accepts scout-unlocked task index 7 and preserves legacy activeRun snapshot', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const fixture = makeEnv({ snapshot: { health: 80, level: 12, activeRun: { task: ['legacy'], event: {} }, shelterStaffProgress: { scout: { rank: 3 } } } });
  const originalPrepare = fixture.env.DB.prepare.bind(fixture.env.DB);
  fixture.env.DB.prepare = (sql) => {
    const statement = originalPrepare(sql);
    const first = statement.first.bind(statement);
    statement.first = async () => {
      if (sql.includes('SELECT player_id FROM sessions')) return { player_id: '424242' };
      return first();
    };
    return statement;
  };
  const request = new Request('https://api.example/api/expeditions/start', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + fixture.token, 'content-type': 'application/json' },
    body: JSON.stringify({ regionId: 'factory', taskIndex: 7 })
  });
  const response = await worker.fetch(request, fixture.env);
  assert.equal(response.status, 201);
  const payload = await response.json();
  assert.equal(payload.ok, true);
  assert.equal(payload.taskIndex, 7);
  assert.equal(payload.serverAuthoritative, true);
  const insert = fixture.calls.find(call => call.kind === 'run' && call.sql.includes('INSERT INTO expedition_runs'));
  assert.ok(insert, 'server expedition row should be inserted');
  assert.equal(insert.values[3], 7);
});

test('server rejects task indexes beyond the maximum scout route', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const fixture = makeEnv();
  const request = new Request('https://api.example/api/expeditions/start', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + fixture.token, 'content-type': 'application/json' },
    body: JSON.stringify({ regionId: 'factory', taskIndex: 8 })
  });
  const response = await worker.fetch(request, fixture.env);
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, 'invalid_expedition');
});

test('server rejects scout route 7 until scout reaches rank 3', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const fixture = makeEnv({ snapshot: { health: 80, level: 4, shelterStaffProgress: { scout: { rank: 0 } } } });
  const request = new Request('https://api.example/api/expeditions/start', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + fixture.token, 'content-type': 'application/json' },
    body: JSON.stringify({ regionId: 'station', taskIndex: 7 })
  });
  const response = await worker.fetch(request, fixture.env);
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error, 'scout_route_locked');
});

function makePlayerEnv(existingSave = null) {
  const calls = [], token = 'test-session-token';
  let save = existingSave;
  const DB = {
    prepare(sql) {
      const statement = { sql, values: [], bind(...values) { this.values = values; return this; },
        async first() {
          calls.push({ kind: 'first', sql: this.sql, values: this.values });
          if (this.sql.includes('SELECT player_id FROM sessions')) return { player_id: '424242' };
          if (this.sql.includes('FROM player_saves')) return save;
          return null;
        },
        async run() {
          calls.push({ kind: 'run', sql: this.sql, values: this.values });
          if (this.sql.includes('INSERT OR IGNORE INTO player_saves') && !save) save = { schema_version: 1, revision: 1, updated_at: this.values[2], snapshot_json: this.values[1] };
          if (this.sql.includes('UPDATE player_saves SET snapshot_json') && save) save = { ...save, snapshot_json: this.values[0], updated_at: this.values[1], revision: Number(save.revision||1)+1 };
          return { meta: { changes: 1 } };
        }
      };
      return statement;
    }
  };
  return { env: { DB }, calls, token, getSave: () => save };
}

test('tutorial completion is persisted in the authenticated cloud save and is idempotent', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const fixture = makePlayerEnv({ schema_version: 1, revision: 4, updated_at: 100, snapshot_json: JSON.stringify({ tutorialCompleted: false, tutorialStep: 3, credits: 777 }) });
  const headers = { authorization: 'Bearer ' + fixture.token, 'content-type': 'application/json' };
  const first = await worker.fetch(new Request('https://api.example/api/player/tutorial/complete', {
    method: 'POST', headers, body: JSON.stringify({ expectedRevision: 4 })
  }), fixture.env);
  assert.equal(first.status, 200);
  const result = await first.json();
  assert.equal(result.snapshot.tutorialCompleted, true);
  assert.equal(result.snapshot.tutorialStep, 0);
  assert.equal(result.snapshot.credits, 777);
  assert.equal(result.cloudSave.revision, 5);
  const writesAfterFirst = fixture.calls.filter(call => call.kind === 'run' && call.sql.includes('UPDATE player_saves SET snapshot_json')).length;
  const second = await worker.fetch(new Request('https://api.example/api/player/tutorial/complete', {
    method: 'POST', headers, body: JSON.stringify({ expectedRevision: 5 })
  }), fixture.env);
  assert.equal(second.status, 200);
  const replay = await second.json();
  assert.equal(replay.snapshot.tutorialCompleted, true);
  assert.equal(replay.cloudSave.revision, 5);
  assert.equal(fixture.calls.filter(call => call.kind === 'run' && call.sql.includes('UPDATE player_saves SET snapshot_json')).length, writesAfterFirst);
});

test('first authenticated player load creates a server-authored clean starter character', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const fixture = makePlayerEnv();
  const response = await worker.fetch(new Request('https://api.example/api/player/me', { headers: { authorization: 'Bearer ' + fixture.token } }), fixture.env);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.cloudSave.revision, 1);
  assert.equal(result.snapshot.level, 1);
  assert.equal(result.snapshot.xp, 0);
  assert.equal(result.snapshot.skillPoints, 0);
  assert.equal(result.snapshot.credits, 100);
  assert.deepEqual(result.snapshot.inventory, { jacket: 1, medkit: 1, cell: 2, scrap: 4, fabric: 3 });
  assert.deepEqual(result.snapshot.worldOps.contracts.station,{runs:0,bossDone:false,cycle:0});
  assert.equal(fixture.calls.some(call => call.kind === 'run' && call.sql.includes('INSERT OR IGNORE INTO player_saves')), true);
});

test('existing cloud character is never overwritten by starter initialization', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const existing = { schema_version: 1, revision: 8, updated_at: 123, snapshot_json: JSON.stringify({ level: 7, credits: 999 }) };
  const fixture = makePlayerEnv(existing);
  const response = await worker.fetch(new Request('https://api.example/api/player/me', { headers: { authorization: 'Bearer ' + fixture.token } }), fixture.env);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.snapshot.level, 7);
  assert.equal(result.snapshot.credits, 999);
  assert.equal(result.cloudSave.revision, 9);
  assert.deepEqual(result.snapshot.miniTaskBaselines,{runs_1:0});
  assert.deepEqual(result.snapshot.worldOps.contracts.factory,{runs:0,bossDone:false,cycle:0});
  assert.equal(fixture.getSave().revision,9);
  assert.equal(fixture.calls.some(call => call.kind === 'run' && call.sql.includes('INSERT OR IGNORE INTO player_saves')), true);
});

for (const retiredPath of ['/api/player/migrate', '/api/player/import-local']) {
  test(retiredPath + ' rejects all client-supplied save payloads', async () => {
    worker ||= (await import('../../workers/api/index.js')).default;
    const response = await worker.fetch(new Request('https://api.example' + retiredPath, {
      method: 'POST', headers: { authorization: 'Bearer test-session-token', 'content-type': 'application/json' },
      body: JSON.stringify({ schemaVersion: 1, snapshot: { level: 99, credits: 999999, skillPoints: 999 } })
    }), { DB: {} });
    assert.equal(response.status, 404);
    assert.equal((await response.json()).error, 'not_found');
  });
}

function makeSkillEnv(snapshot, revision = 1, locks = {}) {
  const calls = [], token = 'test-session-token';
  let stored = JSON.stringify(snapshot), currentRevision = revision, activityLockReads = 0, raceLockActivated = false;
  const DB = { prepare(sql) { const q = { sql, values: [], bind(...values) { this.values = values; return this; },
    async first() {
      calls.push({ kind: 'first', sql: this.sql, values: this.values });
      if (this.sql.includes('SELECT player_id FROM sessions')) return { player_id: '424242' };
      if (this.sql.includes('SELECT snapshot_json, revision FROM player_saves')) return { snapshot_json: stored, revision: currentRevision };
      if (this.sql.includes('FROM player_activity_locks')) {
        activityLockReads++;
        if (locks.activity || (locks.raceActivity && raceLockActivated && activityLockReads > 1)) return { activity_type: 'solo' };
      }
      if (this.sql.includes('FROM pvp_duel_player_locks') && locks.pvp) return { duel_id: 'locked-duel' };
      return null;
    },
    async run() {
      calls.push({ kind: 'run', sql: this.sql, values: this.values });
      if (this.sql.includes('UPDATE player_saves')) {
        if (locks.raceActivity && this.sql.includes('NOT EXISTS (SELECT 1 FROM player_activity_locks')) {
          raceLockActivated = true; return { meta: { changes: 0 } };
        }
        if (currentRevision !== this.values[3]) return { meta: { changes: 0 } };
        stored = this.values[0]; currentRevision++; return { meta: { changes: 1 } };
      }
      return { meta: { changes: 1 } };
    }
  }; return q; } };
  return { env: { DB }, calls, token, getSnapshot: () => JSON.parse(stored), getRevision: () => currentRevision };
}

test('combat loadout and health mutations are locked during expeditions and PvP duels',async()=>{
  worker ||= (await import('../../workers/api/index.js')).default;
  const gear=makeSkillEnv({health:80,inventory:{helmet:1},equipment:{}},1,{raceActivity:true});
  const gearResponse=await worker.fetch(new Request('https://api.example/api/player/gear',{
    method:'POST',headers:{authorization:'Bearer '+gear.token,'content-type':'application/json'},
    body:JSON.stringify({action:'equip',itemId:'helmet',expectedRevision:1})
  }),gear.env);
  assert.equal(gearResponse.status,409);
  assert.equal((await gearResponse.json()).error,'player_in_expedition');
  assert.equal(gear.getRevision(),1);
  assert.equal(gear.getSnapshot().inventory.helmet,1);
  const gearUpdate=gear.calls.find(call=>call.kind==='run'&&call.sql.includes('UPDATE player_saves'));
  assert.match(gearUpdate.sql,/NOT EXISTS \(SELECT 1 FROM player_activity_locks/);
  assert.match(gearUpdate.sql,/NOT EXISTS \(SELECT 1 FROM pvp_duel_player_locks/);

  const skills=makeSkillEnv({skillPoints:3,skills:{power:1}},1,{pvp:true});
  const skillResponse=await worker.fetch(new Request('https://api.example/api/player/skills/upgrade',{
    method:'POST',headers:{authorization:'Bearer '+skills.token,'content-type':'application/json'},
    body:JSON.stringify({skillId:'combat',expectedRevision:1})
  }),skills.env);
  assert.equal(skillResponse.status,409);
  assert.equal((await skillResponse.json()).error,'player_in_pvp_duel');
  assert.equal(skills.getSnapshot().skillPoints,3);

  const healing=makeSkillEnv({health:10,inventory:{medkit:1}},1,{activity:true});
  const healResponse=await worker.fetch(new Request('https://api.example/api/player/heal',{
    method:'POST',headers:{authorization:'Bearer '+healing.token,'content-type':'application/json'},
    body:JSON.stringify({itemId:'medkit',expectedRevision:1})
  }),healing.env);
  assert.equal(healResponse.status,409);
  assert.equal((await healResponse.json()).error,'player_in_expedition');
  assert.equal(healing.getSnapshot().inventory.medkit,1);
});

test('server awards skill upgrades only after validating points and prerequisites', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const fixture = makeSkillEnv({ skillPoints: 3, skills: { power: 1 } }, 4);
  const response = await worker.fetch(new Request('https://api.example/api/player/skills/upgrade', {
    method: 'POST', headers: { authorization: 'Bearer ' + fixture.token, 'content-type': 'application/json' },
    body: JSON.stringify({ skillId: 'combat', expectedRevision: 4 })
  }), fixture.env);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.level, 1);
  assert.equal(result.skillPoints, 1);
  assert.equal(result.revision, 5);
  assert.equal(fixture.getSnapshot().skills.combat, 1);
});

test('server rejects skill upgrades with missing prerequisites or insufficient points', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const locked = makeSkillEnv({ skillPoints: 20, skills: {} });
  const lockedResponse = await worker.fetch(new Request('https://api.example/api/player/skills/upgrade', {
    method: 'POST', headers: { authorization: 'Bearer ' + locked.token, 'content-type': 'application/json' },
    body: JSON.stringify({ skillId: 'combat', expectedRevision: 1 })
  }), locked.env);
  assert.equal(lockedResponse.status, 403);
  assert.equal((await lockedResponse.json()).error, 'skill_prerequisite_locked');
  const poor = makeSkillEnv({ skillPoints: 0, skills: { power: 1 } });
  const poorResponse = await worker.fetch(new Request('https://api.example/api/player/skills/upgrade', {
    method: 'POST', headers: { authorization: 'Bearer ' + poor.token, 'content-type': 'application/json' },
    body: JSON.stringify({ skillId: 'combat', expectedRevision: 1 })
  }), poor.env);
  assert.equal(poorResponse.status, 409);
  assert.equal((await poorResponse.json()).error, 'insufficient_skill_points');
});

test('server rejects stale cloud revisions for skill upgrades', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const fixture = makeSkillEnv({ skillPoints: 3, skills: { power: 1 } }, 7);
  const response = await worker.fetch(new Request('https://api.example/api/player/skills/upgrade', {
    method: 'POST', headers: { authorization: 'Bearer ' + fixture.token, 'content-type': 'application/json' },
    body: JSON.stringify({ skillId: 'combat', expectedRevision: 6 })
  }), fixture.env);
  assert.equal(response.status, 409);
  assert.equal((await response.json()).revision, 7);
  assert.equal(fixture.getSnapshot().skills.combat, undefined);
});

test('server validates and persists the initial player class selection', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const fixture = makeSkillEnv({ playerClass: 'scout', classChangedAt: null, classSelectionConfirmed: false, health: 80, shelter: { medbay: 0 } }, 3);
  const response = await worker.fetch(new Request('https://api.example/api/player/class/select', {
    method: 'POST', headers: { authorization: 'Bearer ' + fixture.token, 'content-type': 'application/json' },
    body: JSON.stringify({ playerClass: 'soldier', expectedRevision: 3 })
  }), fixture.env);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.playerClass, 'soldier');
  assert.equal(result.health, 96);
  assert.equal(result.revision, 4);
  assert.equal(fixture.getSnapshot().classSelectionConfirmed, true);
});

test('server enforces the 24-hour class change cooldown', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const fixture = makeSkillEnv({ playerClass: 'soldier', classChangedAt: Date.now(), classSelectionConfirmed: true, health: 120 }, 2);
  const response = await worker.fetch(new Request('https://api.example/api/player/class/select', {
    method: 'POST', headers: { authorization: 'Bearer ' + fixture.token, 'content-type': 'application/json' },
    body: JSON.stringify({ playerClass: 'medic', expectedRevision: 2 })
  }), fixture.env);
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error, 'class_change_cooldown');
  assert.equal(fixture.getSnapshot().playerClass, 'soldier');
});

test('server rejects unknown classes and stale class selection revisions', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const fixture = makeSkillEnv({ playerClass: 'scout', classChangedAt: null }, 5);
  const invalid = await worker.fetch(new Request('https://api.example/api/player/class/select', {
    method: 'POST', headers: { authorization: 'Bearer ' + fixture.token, 'content-type': 'application/json' },
    body: JSON.stringify({ playerClass: 'raider', expectedRevision: 5 })
  }), fixture.env);
  assert.equal(invalid.status, 400);
  const stale = await worker.fetch(new Request('https://api.example/api/player/class/select', {
    method: 'POST', headers: { authorization: 'Bearer ' + fixture.token, 'content-type': 'application/json' },
    body: JSON.stringify({ playerClass: 'medic', expectedRevision: 4 })
  }), fixture.env);
  assert.equal(stale.status, 409);
  assert.equal(fixture.getSnapshot().playerClass, 'scout');
});

test('class selection preserves health ratio including equipped gear and vitality talents', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const fixture = makeSkillEnv({
    playerClass: 'scout', classChangedAt: null, health: 54,
    equipment: { body: 'vest' }, skills: { vitality: 1 }, shelter: { medbay: 0 }
  }, 9);
  const response = await worker.fetch(new Request('https://api.example/api/player/class/select', {
    method: 'POST', headers: { authorization: 'Bearer ' + fixture.token, 'content-type': 'application/json' },
    body: JSON.stringify({ playerClass: 'soldier', expectedRevision: 9 })
  }), fixture.env);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.health, 64);
});


test('server requires numeric cloud revisions for class and skill commands', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const classFixture = makeSkillEnv({ playerClass: 'scout', classChangedAt: null }, 3);
  const classResponse = await worker.fetch(new Request('https://api.example/api/player/class/select', {
    method: 'POST', headers: { authorization: 'Bearer ' + classFixture.token, 'content-type': 'application/json' },
    body: JSON.stringify({ playerClass: 'soldier', expectedRevision: '3' })
  }), classFixture.env);
  assert.equal(classResponse.status, 400);
  assert.equal(classFixture.getRevision(), 3);

  const skillFixture = makeSkillEnv({ skillPoints: 3, skills: {} }, 3);
  const skillResponse = await worker.fetch(new Request('https://api.example/api/player/skills/upgrade', {
    method: 'POST', headers: { authorization: 'Bearer ' + skillFixture.token, 'content-type': 'application/json' },
    body: JSON.stringify({ skillId: 'power', expectedRevision: '3' })
  }), skillFixture.env);
  assert.equal(skillResponse.status, 400);
  assert.equal(skillFixture.getRevision(), 3);
});


test('server equips starter jacket and returns it to inventory when unequipped', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const fixture = makeSkillEnv({health:100,inventory:{jacket:1},equipment:{body:null}},6);
  const equipResponse = await worker.fetch(new Request('https://api.example/api/player/gear', {
    method:'POST',headers:{authorization:'Bearer '+fixture.token,'content-type':'application/json'},
    body:JSON.stringify({action:'equip',itemId:'jacket',expectedRevision:6})
  }),fixture.env);
  assert.equal(equipResponse.status,200,'starter jacket must be recognized by the server');
  assert.equal(fixture.getSnapshot().equipment.body,'jacket');
  assert.equal(fixture.getSnapshot().inventory.jacket,undefined);
  const unequipResponse = await worker.fetch(new Request('https://api.example/api/player/gear', {
    method:'POST',headers:{authorization:'Bearer '+fixture.token,'content-type':'application/json'},
    body:JSON.stringify({action:'unequip',slot:'body',expectedRevision:7})
  }),fixture.env);
  assert.equal(unequipResponse.status,200,'equipped jacket must be removable');
  assert.equal(fixture.getSnapshot().equipment.body,null);
  assert.equal(fixture.getSnapshot().inventory.jacket,1);
  assert.equal(fixture.getRevision(),8);
});

test('server recognizes generated research equipment IDs for every slot and region', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const { serverGearSlot } = await import('../../workers/api/index.js');
  for (const region of ['station','market','park','factory']) {
    for (const slot of ['head','body','legs','feet','hands','back']) {
      const id = 'gear_'+region+'_'+slot+'_rare_2';
      assert.equal(serverGearSlot(id),slot,id+' should be accepted');
    }
  }
});

test('server equips owned gear and persists inventory, equipment and revision', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const fixture = makeSkillEnv({ playerClass:'scout', health:100, inventory:{cap:1}, equipment:{head:null} }, 4);
  const response = await worker.fetch(new Request('https://api.example/api/player/gear', {
    method:'POST', headers:{authorization:'Bearer '+fixture.token,'content-type':'application/json'},
    body:JSON.stringify({action:'equip',itemId:'cap',expectedRevision:4})
  }), fixture.env);
  assert.equal(response.status,200);
  const result = await response.json();
  assert.equal(result.revision,undefined);
  assert.equal(result.cloudSave.revision,5);
  assert.equal(result.snapshot.equipment.head,'cap');
  assert.equal(result.snapshot.inventory.cap,undefined);
  assert.equal(fixture.getSnapshot().equipment.head,'cap');
  assert.equal(fixture.getRevision(),5);
});

test('server equips all regional crafted gear and preserves their combat bonuses', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const cases = [
    ['echo_visor','head'],
    ['neon_carapace','body'],
    ['bio_frame','back'],
    ['omega_grips','hands']
  ];
  for (const [itemId,slot] of cases) {
    const fixture = makeSkillEnv({health:100,inventory:{[itemId]:1},equipment:{}},3);
    const response = await worker.fetch(new Request('https://api.example/api/player/gear', {
      method:'POST',headers:{authorization:'Bearer '+fixture.token,'content-type':'application/json'},
      body:JSON.stringify({action:'equip',itemId,expectedRevision:3})
    }),fixture.env);
    assert.equal(response.status,200,itemId+' should be recognized by the server');
    const result = await response.json();
    assert.equal(result.snapshot.equipment[slot],itemId);
    assert.equal(result.snapshot.inventory[itemId],undefined);
    assert.equal(fixture.getRevision(),4);
  }
});

test('server returns replaced gear to inventory and rejects gear not owned', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const fixture = makeSkillEnv({health:100,inventory:{helmet:1,cap:2},equipment:{head:'cap'}},2);
  const response = await worker.fetch(new Request('https://api.example/api/player/gear', {
    method:'POST',headers:{authorization:'Bearer '+fixture.token,'content-type':'application/json'},
    body:JSON.stringify({action:'equip',itemId:'helmet',expectedRevision:2})
  }),fixture.env);
  assert.equal(response.status,200);
  assert.equal(fixture.getSnapshot().equipment.head,'helmet');
  assert.equal(fixture.getSnapshot().inventory.cap,3);
  const denied = await worker.fetch(new Request('https://api.example/api/player/gear', {
    method:'POST',headers:{authorization:'Bearer '+fixture.token,'content-type':'application/json'},
    body:JSON.stringify({action:'equip',itemId:'backpack',expectedRevision:3})
  }),fixture.env);
  assert.equal(denied.status,409);
  assert.equal((await denied.json()).error,'item_not_owned');
});

test('server unequips gear only from a valid occupied slot', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const fixture = makeSkillEnv({health:100,inventory:{},equipment:{body:'vest'}},6);
  const response = await worker.fetch(new Request('https://api.example/api/player/gear', {
    method:'POST',headers:{authorization:'Bearer '+fixture.token,'content-type':'application/json'},
    body:JSON.stringify({action:'unequip',slot:'body',expectedRevision:6})
  }),fixture.env);
  assert.equal(response.status,200);
  assert.equal(fixture.getSnapshot().equipment.body,null);
  assert.equal(fixture.getSnapshot().inventory.vest,1);
  const invalid = await worker.fetch(new Request('https://api.example/api/player/gear', {
    method:'POST',headers:{authorization:'Bearer '+fixture.token,'content-type':'application/json'},
    body:JSON.stringify({action:'unequip',slot:'body',expectedRevision:7})
  }),fixture.env);
  assert.equal(invalid.status,409);
  assert.equal((await invalid.json()).error,'equipment_slot_empty');
});

test('gear command requires a numeric safe cloud revision', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const fixture = makeSkillEnv({inventory:{cap:1},equipment:{}},1);
  const response = await worker.fetch(new Request('https://api.example/api/player/gear', {
    method:'POST',headers:{authorization:'Bearer '+fixture.token,'content-type':'application/json'},
    body:JSON.stringify({action:'equip',itemId:'cap',expectedRevision:'1'})
  }),fixture.env);
  assert.equal(response.status,400);
});


test('server heals from an owned consumable and persists health and inventory', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const fixture = makeSkillEnv({ playerClass:'scout',health:50,inventory:{medkit:1},skills:{},equipment:{},shelter:{medbay:0} },4);
  const response = await worker.fetch(new Request('https://api.example/api/player/heal', {
    method:'POST',headers:{authorization:'Bearer '+fixture.token,'content-type':'application/json'},
    body:JSON.stringify({itemId:'medkit',expectedRevision:4})
  }),fixture.env);
  assert.equal(response.status,200);
  const result = await response.json();
  assert.equal(result.restored,35);
  assert.equal(result.consumed,true);
  assert.equal(result.snapshot.health,85);
  assert.equal(result.snapshot.inventory.medkit,undefined);
  assert.equal(result.cloudSave.revision,5);
  assert.equal(fixture.getRevision(),5);
});

test('server applies medic class, recruited medic rank and triage healing bonuses', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const fixture = makeSkillEnv({
    playerClass:'medic',health:20,inventory:{bandage:2},equipment:{},
    shelter:{medbay:0},shelterStaff:{medic:true},
    shelterStaffProgress:{medic:{progress:1,rank:1}},
    shelterStaffStories:{medic:{choice:'triage'}}
  },2);
  const response = await worker.fetch(new Request('https://api.example/api/player/heal', {
    method:'POST',headers:{authorization:'Bearer '+fixture.token,'content-type':'application/json'},
    body:JSON.stringify({itemId:'bandage',expectedRevision:2})
  }),fixture.env);
  assert.equal(response.status,200);
  const result = await response.json();
  assert.equal(result.restored,31);
  assert.equal(result.snapshot.health,51);
  assert.equal(result.snapshot.inventory.bandage,1);
  assert.equal(result.snapshot.shelterStaffProgress.medic.progress,2);
});

test('server refuses healing when health is full or the item is not owned', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const full = makeSkillEnv({playerClass:'scout',health:100,inventory:{medkit:1},equipment:{},shelter:{medbay:0}},1);
  const fullResponse = await worker.fetch(new Request('https://api.example/api/player/heal', {
    method:'POST',headers:{authorization:'Bearer '+full.token,'content-type':'application/json'},
    body:JSON.stringify({itemId:'medkit',expectedRevision:1})
  }),full.env);
  assert.equal(fullResponse.status,409);
  assert.equal((await fullResponse.json()).error,'health_full');
  assert.equal(full.getSnapshot().inventory.medkit,1);
  const missing = makeSkillEnv({playerClass:'scout',health:40,inventory:{},equipment:{},shelter:{medbay:0}},1);
  const missingResponse = await worker.fetch(new Request('https://api.example/api/player/heal', {
    method:'POST',headers:{authorization:'Bearer '+missing.token,'content-type':'application/json'},
    body:JSON.stringify({itemId:'medkit',expectedRevision:1})
  }),missing.env);
  assert.equal(missingResponse.status,409);
  assert.equal((await missingResponse.json()).error,'healing_item_not_owned');
});

test('server rejects invalid consumables, stale revisions and string revisions', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const fixture = makeSkillEnv({playerClass:'scout',health:40,inventory:{medkit:1},equipment:{},shelter:{medbay:0}},3);
  const invalid = await worker.fetch(new Request('https://api.example/api/player/heal', {
    method:'POST',headers:{authorization:'Bearer '+fixture.token,'content-type':'application/json'},
    body:JSON.stringify({itemId:'cell',expectedRevision:3})
  }),fixture.env);
  assert.equal(invalid.status,400);
  const stale = await worker.fetch(new Request('https://api.example/api/player/heal', {
    method:'POST',headers:{authorization:'Bearer '+fixture.token,'content-type':'application/json'},
    body:JSON.stringify({itemId:'medkit',expectedRevision:2})
  }),fixture.env);
  assert.equal(stale.status,409);
  const stringRevision = await worker.fetch(new Request('https://api.example/api/player/heal', {
    method:'POST',headers:{authorization:'Bearer '+fixture.token,'content-type':'application/json'},
    body:JSON.stringify({itemId:'medkit',expectedRevision:'3'})
  }),fixture.env);
  assert.equal(stringRevision.status,400);
  assert.equal(fixture.getRevision(),3);
});


test('server upgrades shelter facility, charges authoritative costs and grants medbay health', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const fixture = makeSkillEnv({
    playerClass:'scout',health:70,credits:100,
    inventory:{scrap:8,fabric:6},shelter:{medbay:0,generator:0,radio:0,workshop:0},
    equipment:{},skills:{}
  },5);
  const response = await worker.fetch(new Request('https://api.example/api/player/shelter/upgrade', {
    method:'POST',headers:{authorization:'Bearer '+fixture.token,'content-type':'application/json'},
    body:JSON.stringify({facilityId:'medbay',expectedRevision:5})
  }),fixture.env);
  assert.equal(response.status,200);
  const result=await response.json();
  assert.equal(result.level,1);
  assert.equal(result.snapshot.shelter.medbay,1);
  assert.equal(result.snapshot.credits,15);
  assert.equal(result.snapshot.inventory.scrap,undefined);
  assert.equal(result.snapshot.inventory.fabric,undefined);
  assert.equal(result.snapshot.health,82);
  assert.equal(result.cloudSave.revision,6);
  assert.equal(fixture.getRevision(),6);
});

test('server applies shelter upgrade costs for all facilities and refuses max level', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const fixture=makeSkillEnv({
    credits:1000,inventory:{scrap:100,fabric:100,cell:100,circuit:100,alloy:100},
    shelter:{medbay:0,generator:0,radio:0,workshop:0},equipment:{}
  },1);
  for (const facilityId of ['generator','radio','workshop']) {
    const response=await worker.fetch(new Request('https://api.example/api/player/shelter/upgrade',{
      method:'POST',headers:{authorization:'Bearer '+fixture.token,'content-type':'application/json'},
      body:JSON.stringify({facilityId,expectedRevision:fixture.getRevision()})
    }),fixture.env);
    assert.equal(response.status,200);
    assert.equal((await response.json()).snapshot.shelter[facilityId],1);
  }
  const maxed=makeSkillEnv({credits:1000,inventory:{},shelter:{medbay:3}},1);
  const response=await worker.fetch(new Request('https://api.example/api/player/shelter/upgrade',{
    method:'POST',headers:{authorization:'Bearer '+maxed.token,'content-type':'application/json'},
    body:JSON.stringify({facilityId:'medbay',expectedRevision:1})
  }),maxed.env);
  assert.equal(response.status,409);
  assert.equal((await response.json()).error,'shelter_facility_max_level');
});

test('server rejects unknown shelter facilities, insufficient resources and invalid revisions without charging', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const fixture=makeSkillEnv({credits:10,inventory:{scrap:1},shelter:{medbay:0}},3);
  const unknown=await worker.fetch(new Request('https://api.example/api/player/shelter/upgrade',{
    method:'POST',headers:{authorization:'Bearer '+fixture.token,'content-type':'application/json'},
    body:JSON.stringify({facilityId:'vault',expectedRevision:3})
  }),fixture.env);
  assert.equal(unknown.status,400);
  const insufficient=await worker.fetch(new Request('https://api.example/api/player/shelter/upgrade',{
    method:'POST',headers:{authorization:'Bearer '+fixture.token,'content-type':'application/json'},
    body:JSON.stringify({facilityId:'medbay',expectedRevision:3})
  }),fixture.env);
  assert.equal(insufficient.status,409);
  assert.equal((await insufficient.json()).error,'insufficient_shelter_resources');
  assert.equal(fixture.getSnapshot().credits,10);
  assert.equal(fixture.getRevision(),3);
  const stringRevision=await worker.fetch(new Request('https://api.example/api/player/shelter/upgrade',{
    method:'POST',headers:{authorization:'Bearer '+fixture.token,'content-type':'application/json'},
    body:JSON.stringify({facilityId:'medbay',expectedRevision:'3'})
  }),fixture.env);
  assert.equal(stringRevision.status,400);
});


test('server crafts allowlisted recipes and charges only server-defined materials', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const fixture=makeSkillEnv({inventory:{fabric:2,scrap:1},credits:100,log:[]},4);
  const response=await worker.fetch(new Request('https://api.example/api/player/craft',{
    method:'POST',headers:{authorization:'Bearer '+fixture.token,'content-type':'application/json'},
    body:JSON.stringify({recipeId:'cap',expectedRevision:4})
  }),fixture.env);
  assert.equal(response.status,200);
  const result=await response.json();
  assert.equal(result.snapshot.inventory.cap,1);
  assert.equal(result.snapshot.inventory.fabric,undefined);
  assert.equal(result.snapshot.inventory.scrap,undefined);
  assert.equal(result.snapshot.credits,100);
  assert.equal(result.cloudSave.revision,5);
});

test('server enforces engineer rank and refuses unknown or unaffordable recipes', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const locked=makeSkillEnv({inventory:{scrap:20,circuit:5},shelterStaff:{engineer:true},shelterStaffProgress:{engineer:{rank:0}}});
  const lockedResponse=await worker.fetch(new Request('https://api.example/api/player/craft',{
    method:'POST',headers:{authorization:'Bearer '+locked.token,'content-type':'application/json'},
    body:JSON.stringify({recipeId:'alloy',expectedRevision:1})
  }),locked.env);
  assert.equal(lockedResponse.status,403);
  assert.equal((await lockedResponse.json()).error,'craft_staff_locked');
  const poor=makeSkillEnv({inventory:{fabric:1}});
  const poorResponse=await worker.fetch(new Request('https://api.example/api/player/craft',{
    method:'POST',headers:{authorization:'Bearer '+poor.token,'content-type':'application/json'},
    body:JSON.stringify({recipeId:'cap',expectedRevision:1})
  }),poor.env);
  assert.equal(poorResponse.status,409);
  assert.equal((await poorResponse.json()).error,'insufficient_craft_materials');
  const unknown=await worker.fetch(new Request('https://api.example/api/player/craft',{
    method:'POST',headers:{authorization:'Bearer '+poor.token,'content-type':'application/json'},
    body:JSON.stringify({recipeId:'admin_sword',expectedRevision:1})
  }),poor.env);
  assert.equal(unknown.status,400);
});

test('server shop uses rotating stock, hourly limits and authoritative credits', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const hour=Math.floor(Date.now()/3600000);
  const stock=[["helmet",45],["chest",100],["pants",55],["boots",85],["gloves",60],["backpack",140],["medkit",25],["bandage",14],["cell",35],["fabric",12],["scrap",10],["circuit",45],["cap",30],["vest",55],["cargo",42],["trackers",48],["grips",52],["fieldpack",75]]
    .map(([id,price],i)=>({id,price,rank:((hour*9301+i*49297+233280)%233280)})).sort((a,b)=>a.rank-b.rank).slice(0,12);
  const fixture=makeSkillEnv({credits:500,inventory:{},shopHour:hour,shopPurchases:{}},2);
  const item=stock[0];
  const first=await worker.fetch(new Request('https://api.example/api/player/shop/buy',{
    method:'POST',headers:{authorization:'Bearer '+fixture.token,'content-type':'application/json'},
    body:JSON.stringify({itemId:item.id,expectedRevision:2})
  }),fixture.env);
  assert.equal(first.status,200);
  assert.equal(fixture.getSnapshot().credits,500-item.price);
  assert.equal(fixture.getSnapshot().inventory[item.id],1);
  const second=await worker.fetch(new Request('https://api.example/api/player/shop/buy',{
    method:'POST',headers:{authorization:'Bearer '+fixture.token,'content-type':'application/json'},
    body:JSON.stringify({itemId:item.id,expectedRevision:3})
  }),fixture.env);
  assert.equal(second.status,200);
  const third=await worker.fetch(new Request('https://api.example/api/player/shop/buy',{
    method:'POST',headers:{authorization:'Bearer '+fixture.token,'content-type':'application/json'},
    body:JSON.stringify({itemId:item.id,expectedRevision:4})
  }),fixture.env);
  assert.equal(third.status,409);
  assert.equal((await third.json()).error,'shop_hourly_limit');
});

test('server charges the same story-adjusted shop price shown by the post-campaign UI',async()=>{
  worker ||= (await import('../../workers/api/index.js')).default;
  const hour=Math.floor(Date.now()/3600000);
  const stock=[["helmet",45],["chest",100],["pants",55],["boots",85],["gloves",60],["backpack",140],["medkit",25],["bandage",14],["cell",35],["fabric",12],["scrap",10],["circuit",45],["cap",30],["vest",55],["cargo",42],["trackers",48],["grips",52],["fieldpack",75]]
    .map(([id,price],i)=>({id,price,rank:((hour*9301+i*49297+233280)%233280)})).sort((a,b)=>a.rank-b.rank).slice(0,12);
  const item=stock[0],expectedPrice=Math.max(1,Math.round(item.price*.88*.96));
  const fixture=makeSkillEnv({credits:500,inventory:{},shopHour:hour,shopPurchases:{},
    story:{decisionIds:{2:'deal'},finalEnding:'rewrite'}},2);
  const response=await worker.fetch(new Request('https://api.example/api/player/shop/buy',{
    method:'POST',headers:{authorization:'Bearer '+fixture.token,'content-type':'application/json'},
    body:JSON.stringify({itemId:item.id,expectedRevision:2})
  }),fixture.env);
  assert.equal(response.status,200);
  const result=await response.json();
  assert.equal(result.price,expectedPrice);
  assert.equal(fixture.getSnapshot().credits,500-expectedPrice);
  assert.equal(fixture.getSnapshot().inventory[item.id],1);
});

test('server resets shop limit by hour and sells only allowlisted resources owned by player', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const fixture=makeSkillEnv({credits:0,inventory:{scrap:2,helmet:1},shopHour:0,shopPurchases:{scrap:2}},8);
  const sale=await worker.fetch(new Request('https://api.example/api/player/shop/sell',{
    method:'POST',headers:{authorization:'Bearer '+fixture.token,'content-type':'application/json'},
    body:JSON.stringify({itemId:'scrap',expectedRevision:8})
  }),fixture.env);
  assert.equal(sale.status,200);
  assert.equal((await sale.json()).price,4);
  assert.equal(fixture.getSnapshot().credits,4);
  assert.equal(fixture.getSnapshot().inventory.scrap,1);
  const secondSale=await worker.fetch(new Request('https://api.example/api/player/shop/sell',{
    method:'POST',headers:{authorization:'Bearer '+fixture.token,'content-type':'application/json'},
    body:JSON.stringify({itemId:'scrap',expectedRevision:9})
  }),fixture.env);
  assert.equal(secondSale.status,200);
  assert.equal(fixture.getSnapshot().inventory.scrap,undefined);
  const notOwned=await worker.fetch(new Request('https://api.example/api/player/shop/sell',{
    method:'POST',headers:{authorization:'Bearer '+fixture.token,'content-type':'application/json'},
    body:JSON.stringify({itemId:'scrap',expectedRevision:10})
  }),fixture.env);
  assert.equal(notOwned.status,409);
  assert.equal((await notOwned.json()).error,'sale_item_not_owned');
  const arbitrary=await worker.fetch(new Request('https://api.example/api/player/shop/sell',{
    method:'POST',headers:{authorization:'Bearer '+fixture.token,'content-type':'application/json'},
    body:JSON.stringify({itemId:'helmet',expectedRevision:10})
  }),fixture.env);
  assert.equal(arbitrary.status,400);
  const prototypeKey=await worker.fetch(new Request('https://api.example/api/player/shop/sell',{
    method:'POST',headers:{authorization:'Bearer '+fixture.token,'content-type':'application/json'},
    body:JSON.stringify({itemId:'__proto__',expectedRevision:10})
  }),fixture.env);
  assert.equal(prototypeKey.status,400);
});



test('shared world endpoint initializes four persistent regions and rotates six-hour events', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const rows={};
  const DB={prepare(sql){return {values:[],bind(...values){this.values=values;return this;},
    async first(){if(sql.includes('SELECT player_id FROM sessions'))return {player_id:'424242'};if(sql.includes('SELECT COUNT(*) AS online_count'))return {online_count:3};return null;},
    async run(){
      if(sql.includes('INSERT OR IGNORE INTO world_regions')){
        const v=this.values;if(!rows[v[0]])rows[v[0]]={region_id:v[0],stability:v[1],threat:v[2],salvage_pressure:v[3],event_cycle:v[4],event_id:v[5],event_title:v[6],event_description:v[7],event_danger_delta:v[8],event_loot_bonus:v[9],event_started_at:v[10],event_expires_at:v[11],revision:1,updated_at:v[12]};
      }else if(sql.includes('UPDATE world_regions SET event_cycle')){
        const v=this.values,row=rows[v[9]];if(row&&row.event_cycle!==v[10]){Object.assign(row,{event_cycle:v[0],event_id:v[1],event_title:v[2],event_description:v[3],event_danger_delta:v[4],event_loot_bonus:v[5],event_started_at:v[6],event_expires_at:v[7],revision:row.revision+1,updated_at:v[8]});}
      }
      return {meta:{changes:1}};
    },
    async all(){
      if(sql.includes('COUNT(DISTINCT player_id) AS active_count'))return {results:[{region_id:'station',active_count:2},{region_id:'factory',active_count:1}]};
      if(sql.includes('ROW_NUMBER() OVER'))return {results:[
        {region_id:'station',player_id:'top-a',public_id:'survivor-a',first_name:'Ирма',actions:3,influence:8,contribution_rank:1},
        {region_id:'station',player_id:'top-b',public_id:'survivor-b',first_name:'Янек',actions:1,influence:2,contribution_rank:2},
        {region_id:'station',player_id:'424242',public_id:'self-id',first_name:'Выживший',actions:1,influence:1,contribution_rank:4}
      ]};
      return {results:Object.values(rows).sort((a,b)=>['station','market','park','factory'].indexOf(a.region_id)-['station','market','park','factory'].indexOf(b.region_id))};
    }
  };}};
  const request=()=>worker.fetch(new Request('https://api.example/api/world/state',{headers:{authorization:'Bearer test-session-token'}}),{DB});
  const first=await request();assert.equal(first.status,200);
  const payload=await first.json();assert.equal(payload.regions.length,4);assert.equal(payload.cycleSeconds,21600);assert.equal(payload.onlineCount,3);
  assert.deepEqual(payload.regions.map(r=>r.region_id),['station','market','park','factory']);
  assert.deepEqual(payload.regions.map(r=>r.active_players),[2,0,0,1]);
  assert.deepEqual(payload.regions[0].top_contributors.map(c=>[c.rank,c.firstName,c.influence]),[[1,'Ирма',8],[2,'Янек',2]]);
  assert.deepEqual(payload.regions[0].my_contribution,{rank:4,actions:1,influence:1});
  assert.ok(payload.regions.every(r=>r.event_id&&r.event_title&&r.event_expires_at-r.event_started_at===21600));
  const revisions=payload.regions.map(r=>r.revision);
  const second=await request();assert.equal(second.status,200);
  const again=await second.json();assert.deepEqual(again.regions.map(r=>r.revision),revisions);
});

test('server resolves expedition events, ignores forged rewards and rejects invalid choices', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  let save = { snapshot_json: JSON.stringify({
    credits:100,xp:0,level:1,health:100,playerClass:'scout',skills:{},inventory:{cell:2,scrap:4,fabric:3},
    shelter:{medbay:0,generator:0,radio:0,workshop:0},shelterStaff:{},shelterStaffProgress:{},shelterStaffStories:{},
    equipment:{},artifacts:[],runs:0,log:[],story:{completed:true},
    worldOps:{contracts:{station:{runs:0,bossDone:false,cycle:0},market:{runs:0,bossDone:false,cycle:0},park:{runs:0,bossDone:false,cycle:0},factory:{runs:0,bossDone:false,cycle:0}}}
  }), revision:1, schema_version:1 };
  let run = { id:'event-run-0001',region_id:'station',task_index:0,event_json:JSON.stringify({
    rarity:'common',title:'Брошенный рюкзак',place:'Платформа станции «Эхо»',desc:'Находка',choices:[['careful','Проверить рюкзак','Осмотреть.'],['search','Вскрыть','Забрать.']]
  }),action_seq:0,last_action_id:null,status:'active' };
  let batches=0,history=[];
  let world={region_id:'station',stability:72,threat:28,salvage_pressure:20,event_cycle:0,event_id:'signal_echo',event_title:'Эхо на частоте',event_description:'Сводка',event_danger_delta:.02,event_loot_bonus:.06,event_started_at:0,event_expires_at:21600,revision:1,updated_at:1};
  const DB = {
    prepare(sql) {
      const statement={sql,values:[],bind(...values){this.values=values;return this;},
        async first(){
          if(sql.includes('SELECT player_id FROM sessions'))return {player_id:'424242'};
          if(sql.includes('SELECT id,region_id,task_index,event_json'))return run;
          if(sql.includes('SELECT snapshot_json,revision,schema_version'))return save;
          if(sql.includes('FROM world_regions WHERE region_id'))return world;
          return null;
        }
      };
      return statement;
    },
    async batch(statements){
      batches++;
      const [saveStmt,runStmt,worldStmt,historyStmt]=statements;
      save={...save,snapshot_json:saveStmt.values[0],revision:2};
      run={...run,event_json:runStmt.values[0],last_action_id:runStmt.values[1],status:'completed',action_seq:1};
      world={...world,stability:Math.max(0,Math.min(100,world.stability+worldStmt.values[13])),threat:Math.max(0,Math.min(100,world.threat+worldStmt.values[14])),salvage_pressure:Math.max(0,Math.min(100,world.salvage_pressure+worldStmt.values[15])),revision:world.revision+1};
      history.push(historyStmt.values);
      return [{meta:{changes:1}},{meta:{changes:2}},{meta:{changes:1}},{meta:{changes:1}}];
    }
  };
  const token='test-session-token';
  const request=(choiceId,actionId='event-action-0001')=>new Request('https://api.example/api/expeditions/event/resolve',{
    method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},
    body:JSON.stringify({runId:run.id,actionId,expectedSeq:0,expectedRevision:1,choiceId,reward:{coins:999999,xp:999999,items:{singularityCore:999}}})
  });
  const env={DB};
  const invalid=await worker.fetch(request('grant_everything'),env);
  assert.equal(invalid.status,400);
  assert.equal(batches,0);
  const response=await worker.fetch(request('careful'),env);
  assert.equal(response.status,200);
  const payload=await response.json();
  assert.equal(payload.status,'completed');
  assert.equal(payload.choice,'careful');
  assert.ok(payload.snapshot.credits>100&&payload.snapshot.credits<10000);
  assert.ok(payload.snapshot.inventory.cell>=3);
  assert.equal(payload.snapshot.inventory.singularityCore,undefined);
  assert.equal(payload.snapshot.worldOps.contracts.station.runs,1,'successful post-campaign investigations advance the server contract');
  assert.equal(payload.cloudSave.revision,2);
  assert.deepEqual(payload.worldContribution,{regionId:'station',stability:2,threat:-2});
  assert.equal(world.stability,74);
  assert.equal(world.threat,26);
  assert.equal(world.salvage_pressure,19);
  assert.equal(history.length,1);
  assert.equal(batches,1);
  const replay=await worker.fetch(request('careful'),env);
  assert.equal(replay.status,200);
  const replayPayload=await replay.json();
  assert.equal(replayPayload.replayed,true);
  assert.deepEqual(replayPayload.snapshot,JSON.parse(save.snapshot_json));
  assert.equal(replayPayload.cloudSave.revision,2);
  assert.equal(batches,1);
  assert.equal(history.length,1);
});



test('post-campaign world boss is started only when the server contract is ready',async()=>{
  worker ||= (await import('../../workers/api/index.js')).default;
  const makeDb=(runs,bossDone=false)=>{
    const snapshot={health:100,level:1,story:{completed:true},worldOps:{contracts:{
      station:{runs,bossDone,cycle:0},market:{runs:0,bossDone:false,cycle:0},park:{runs:0,bossDone:false,cycle:0},factory:{runs:0,bossDone:false,cycle:0}
    }},shelterStaffProgress:{scout:{rank:0}}};
    let inserted=null;
    const DB={prepare(sql){return {values:[],bind(...values){this.values=values;return this;},
      async first(){if(sql.includes('SELECT player_id FROM sessions'))return {player_id:'424242'};
        if(sql.includes('SELECT snapshot_json FROM player_saves'))return {snapshot_json:JSON.stringify(snapshot)};
        if(sql.includes('SELECT id FROM expedition_runs'))return null;
        if(sql.includes('SELECT se.id FROM squad_expedition_members'))return null;
        return null;},
      async run(){if(sql.includes('INSERT INTO expedition_runs'))inserted=this.values;return {meta:{changes:1}};}
    };}};
    return {DB,get inserted(){return inserted;}};
  };
  const send=fixture=>worker.fetch(new Request('https://api.example/api/expeditions/start',{
    method:'POST',headers:{authorization:'Bearer test-session-token','content-type':'application/json'},
    body:JSON.stringify({regionId:'station',taskIndex:0,worldBoss:true})
  }),{DB:fixture.DB});
  const locked=makeDb(1),denied=await send(locked);
  assert.equal(denied.status,409);
  assert.equal((await denied.json()).error,'world_contract_boss_unavailable');
  assert.equal(locked.inserted,null);
  const ready=makeDb(2),started=await send(ready);
  assert.equal(started.status,201);
  const result=await started.json();
  assert.equal(result.enemy.boss,true);
  assert.equal(result.enemy.worldBoss,true);
  assert.equal(result.enemy.name,'Смотритель Нулевой платформы');
  assert.equal(JSON.parse(ready.inserted[4]).worldBoss,true);
});

test('post-campaign contract claim grants rewards and resets progress exactly once',async()=>{
  worker ||= (await import('../../workers/api/index.js')).default;
  let snapshot={credits:100,xp:95,level:100,skillPoints:4,inventory:{},story:{completed:true},log:[],
    worldOps:{contracts:{station:{runs:'2',bossDone:true,cycle:'1'},market:{runs:0,bossDone:false,cycle:0},park:{runs:0,bossDone:false,cycle:0},factory:{runs:0,bossDone:false,cycle:0}}}};
  let revision=7,writes=0;
  const DB={prepare(sql){return {values:[],bind(...values){this.values=values;return this;},
    async first(){if(sql.includes('SELECT player_id FROM sessions'))return {player_id:'424242'};
      if(sql.includes('SELECT schema_version,revision,snapshot_json FROM player_saves'))return {schema_version:1,revision,snapshot_json:JSON.stringify(snapshot)};
      return null;},
    async run(){if(sql.includes('UPDATE player_saves SET snapshot_json')){snapshot=JSON.parse(this.values[0]);revision++;writes++;return {meta:{changes:1}};}return {meta:{changes:1}};}
  };}};
  const send=expectedRevision=>worker.fetch(new Request('https://api.example/api/world/contracts/claim',{
    method:'POST',headers:{authorization:'Bearer test-session-token','content-type':'application/json'},
    body:JSON.stringify({regionId:'station',expectedRevision})
  }),{DB});
  const first=await send(7);
  assert.equal(first.status,200);
  const result=await first.json();
  assert.deepEqual(result.reward,{coins:185,xp:115,itemId:'signalCrystal',quantity:1});
  assert.equal(snapshot.credits,285);
  assert.equal(snapshot.xp,99,'experience must not overflow the level-100 progress bar');
  assert.equal(snapshot.level,100);
  assert.equal(snapshot.skillPoints,4);
  assert.equal(snapshot.inventory.signalCrystal,1);
  assert.deepEqual(snapshot.worldOps.contracts.station,{runs:0,bossDone:false,cycle:2});
  assert.equal(result.cloudSave.revision,8);
  const replay=await send(7);
  assert.equal(replay.status,409);
  assert.equal((await replay.json()).error,'cloud_save_conflict');
  assert.equal(writes,1);
});

test('post-campaign boss victory marks the server contract complete',async()=>{
  worker ||= (await import('../../workers/api/index.js')).default;
  let snapshot={credits:100,xp:0,level:1,health:100,playerClass:'soldier',skills:{},inventory:{},equipment:{},artifacts:[],bossesDefeated:0,runs:0,
    story:{completed:true},worldOps:{contracts:{station:{runs:2,bossDone:false,cycle:0},market:{runs:0,bossDone:false,cycle:0},park:{runs:0,bossDone:false,cycle:0},factory:{runs:0,bossDone:false,cycle:0}}},log:[]};
  let revision=2,batches=0;
  const run={id:'world-boss-run-01',region_id:'station',task_index:0,
    encounter_json:JSON.stringify({name:'Смотритель Нулевой платформы',boss:true,worldBoss:true,bossRegion:'station',hp:1,maxHp:100,attack:1,baseAttack:1,agility:1,skill:'boss_signal',rarity:'divine'}),
    combat_json:JSON.stringify({name:'Смотритель Нулевой платформы',boss:true,worldBoss:true,bossRegion:'station',hp:1,maxHp:100,attack:1,baseAttack:1,agility:1,skill:'boss_signal',rarity:'divine',phase:1,taskIndex:0,energy:6,maxEnergy:6,turns:0,enemyStatuses:{},playerStatuses:{}}),
    action_seq:0,last_action_id:null,status:'active'};
  const DB={prepare(sql){return {values:[],bind(...values){this.values=values;return this;},
    async first(){if(sql.includes('SELECT player_id FROM sessions'))return {player_id:'424242'};
      if(sql.includes('SELECT id, region_id, task_index, encounter_json, combat_json, action_seq, last_action_id, status'))return run;
      if(sql.includes('SELECT snapshot_json, revision FROM player_saves'))return {snapshot_json:JSON.stringify(snapshot),revision};
      return null;}
  };},async batch(statements){batches++;snapshot=JSON.parse(statements[0].values[0]);revision++;Object.assign(run,{combat_json:statements[1].values[0],action_seq:1,last_action_id:statements[1].values[1],status:'completed'});return [{meta:{changes:1}},{meta:{changes:1}}];}};
  const original=globalThis.crypto.getRandomValues;
  globalThis.crypto.getRandomValues=function(bytes){bytes.fill(0);return bytes;};
  try{
    const result=await worker.fetch(new Request('https://api.example/api/expeditions/action',{
      method:'POST',headers:{authorization:'Bearer test-session-token','content-type':'application/json'},
      body:JSON.stringify({runId:run.id,actionId:'world-boss-action-01',expectedSeq:0,action:'attack'})
    }),{DB});
    assert.equal(result.status,200);
    assert.equal(snapshot.worldOps.contracts.station.bossDone,true);
    assert.equal(snapshot.worldOps.contracts.station.runs,2);
    assert.equal(snapshot.bossesDefeated,1);
    assert.equal(batches,1);
  }finally{globalThis.crypto.getRandomValues=original;}
});

test('server story outcome factors match the published district and shop rules',async()=>{
  const {serverStoryRegionFactor,serverMarketFactor}=await import('../../workers/api/index.js');
  assert.deepEqual(serverStoryRegionFactor({story:{decisionIds:{2:'deal'}}},'market'),{reward:1.12,risk:.92});
  assert.deepEqual(serverStoryRegionFactor({story:{decisionIds:{2:'help'}}},'market'),{reward:1.04,risk:1});
  assert.deepEqual(serverStoryRegionFactor({story:{decisionIds:{3:'preserve'}}},'park'),{reward:1.15,risk:1.08});
  assert.deepEqual(serverStoryRegionFactor({story:{decisionIds:{3:'contain'}}},'park'),{reward:.92,risk:.78});
  assert.deepEqual(serverStoryRegionFactor({story:{finalEnding:'shutdown'}},'factory'),{reward:1.18,risk:1.15});
  assert.deepEqual(serverStoryRegionFactor({story:{finalEnding:'rewrite'}},'factory'),{reward:1.08,risk:.88});
  assert.deepEqual(serverStoryRegionFactor({story:{finalEnding:'merge'}},'factory'),{reward:1.22,risk:.82});
  assert.equal(serverMarketFactor({story:{decisionIds:{2:'deal'},finalEnding:'rewrite'}}),.8448);
  assert.equal(serverMarketFactor({story:{finalEnding:'merge'}}),.92);
});

test('campaign final mission starts the matching boss from server story state only', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const snapshot={health:100,level:1,story:{chapter:1,step:3},shelterStaffProgress:{scout:{rank:0}}};
  let inserted=null;
  const DB={prepare(sql){return {values:[],bind(...values){this.values=values;return this;},
    async first(){
      if(sql.includes('SELECT player_id FROM sessions'))return {player_id:'424242'};
      if(sql.includes('SELECT snapshot_json FROM player_saves'))return {snapshot_json:JSON.stringify(snapshot)};
      if(sql.includes('SELECT id FROM expedition_runs'))return null;
      return null;
    },
    async run(){if(sql.includes('INSERT INTO expedition_runs'))inserted=this.values;return {meta:{changes:1}};}
  };}};
  const response=await worker.fetch(new Request('https://api.example/api/expeditions/start',{
    method:'POST',headers:{authorization:'Bearer test-session-token','content-type':'application/json'},
    body:JSON.stringify({regionId:'station',taskIndex:2,boss:true,reward:{credits:999999}})
  }),{DB});
  assert.equal(response.status,201);
  const payload=await response.json();
  assert.equal(payload.enemy.boss,true);
  assert.equal(payload.enemy.name,'Смотритель Нулевой платформы');
  assert.equal(payload.enemy.phase,1);
  assert.equal(payload.enemy.maxHp,payload.enemy.hp);
  assert.equal(inserted[4]&&JSON.parse(inserted[4]).boss,true);
  assert.equal(payload.event,null);
});



async function executeServerArtifactAbility(rarity,{health=100,enemyHp=100,guaranteedDodge=false,pendingPlayerStatus=null}={}){
  worker ||= (await import('../../workers/api/index.js')).default;
  let snapshot={credits:100,xp:0,level:1,health,playerClass:'soldier',skills:{},inventory:{},equipment:{},shelter:{medbay:0},
    artifacts:[{uid:'equipped-artifact-1',rarity,passive:'xp',passiveValue:0,bonus:{}}],equippedArtifact:'equipped-artifact-1',log:[]};
  let revision=3,batches=0;
  const run={id:'artifact-run-0001',region_id:'station',task_index:0,
    encounter_json:JSON.stringify({name:'Туннельный мародёр',hp:enemyHp,maxHp:100,attack:1,agility:1,skill:'ambush',rarity:'common'}),
    combat_json:JSON.stringify({name:'Туннельный мародёр',hp:enemyHp,maxHp:100,attack:1,agility:1,skill:'ambush',rarity:'common',
      energy:6,maxEnergy:6,turns:0,enemyStatuses:{},playerStatuses:{},guaranteedDodge, pendingPlayerStatus}),
    action_seq:0,last_action_id:null,status:'active'};
  const DB={
    prepare(sql){return {values:[],bind(...values){this.values=values;return this;},
      async first(){
        if(sql.includes('SELECT player_id FROM sessions'))return {player_id:'424242'};
        if(sql.includes('SELECT id, region_id, task_index, encounter_json, combat_json, action_seq, last_action_id, status'))return run;
        if(sql.includes('SELECT snapshot_json, revision FROM player_saves'))return {snapshot_json:JSON.stringify(snapshot),revision};
        return null;
      }};},
    async batch(statements){
      batches++;snapshot=JSON.parse(statements[0].values[0]);revision++;
      Object.assign(run,{combat_json:statements[1].values[0],action_seq:1,last_action_id:statements[1].values[1]});
      return [{meta:{changes:1}},{meta:{changes:1}}];
    }
  };
  const response=await worker.fetch(new Request('https://api.example/api/expeditions/action',{
    method:'POST',headers:{authorization:'Bearer test-session-token','content-type':'application/json'},
    body:JSON.stringify({runId:run.id,actionId:'artifact-action-0001',expectedSeq:0,action:'artifact'})
  }),{DB});
  return {response,payload:response.status===200?await response.json():null,snapshot,run,batches,revision};
}

test('server validates and executes rare artifact impulse strike', async () => {
  const result=await executeServerArtifactAbility('rare',{guaranteedDodge:true});
  assert.equal(result.response.status,200);
  assert.deepEqual(result.payload.snapshot,result.snapshot,'combat response includes the authoritative committed snapshot');
  assert.equal(result.payload.action,'artifact');
  assert.match(result.payload.notice,/Импульсный удар/);
  assert.ok(result.payload.combat.hp<100&&result.payload.combat.hp>=78);
  assert.equal(result.payload.combat.energy,5);
  assert.equal(result.batches,1);
});

test('server epic artifact shield absorbs enemy damage and pending effects', async () => {
  const result=await executeServerArtifactAbility('epic',{pendingPlayerStatus:{type:'bleed',turns:2,damage:4}});
  assert.equal(result.response.status,200);
  assert.equal(result.snapshot.health,100);
  assert.ok(result.payload.combat.artifactShield===true||result.payload.notice.includes('полностью поглощает'));
  if(result.payload.combat.artifactShield){
    assert.deepEqual(result.payload.combat.pendingPlayerStatus,{type:'bleed',turns:2,damage:4},
      'a dodged enemy turn leaves the shield and its pending effect for the next actual hit');
  }else{
    assert.equal(result.payload.combat.pendingPlayerStatus,null,
      'when the shield absorbs the hit, it also cancels the pending status effect');
    assert.match(result.payload.notice,/Фазовый щит/);
  }
});

test('server legendary artifact deals damage and restores seventeen percent health', async () => {
  const result=await executeServerArtifactAbility('legendary',{health:60,guaranteedDodge:true});
  assert.equal(result.response.status,200);
  assert.equal(result.snapshot.health,81);
  assert.ok(result.payload.combat.hp<100&&result.payload.combat.hp>=71);
  assert.match(result.payload.notice,/Сингулярный разлом/);
});

test('server rejects artifact ability when no eligible owned artifact is equipped', async () => {
  const result=await executeServerArtifactAbility('common');
  assert.equal(result.response.status,409);
  assert.equal(result.payload,null);
  assert.equal(result.batches,0);
});

test('server boss crosses the first phase threshold using authoritative HP state', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  let snapshot={credits:100,xp:0,level:1,health:100,playerClass:'soldier',skills:{},inventory:{},artifacts:[],story:{chapter:1,step:3}};
  let run={id:'boss-phase-0001',region_id:'station',task_index:2,
    encounter_json:JSON.stringify({name:'Смотритель Нулевой платформы',boss:true,hp:65,maxHp:100,attack:8,baseAttack:8,agility:5,skill:'precision',rarity:'divine',phase:1}),
    combat_json:JSON.stringify({name:'Смотритель Нулевой платформы',boss:true,bossRegion:'station',hp:65,maxHp:100,attack:8,baseAttack:8,agility:5,skill:'precision',rarity:'divine',phase:1,taskIndex:2,energy:6,maxEnergy:6,turns:0,enemyStatuses:{},playerStatuses:{}}),
    action_seq:0,last_action_id:null,status:'active'};
  const DB={
    prepare(sql){return {values:[],bind(...values){this.values=values;return this;},
      async first(){
        if(sql.includes('SELECT player_id FROM sessions'))return {player_id:'424242'};
        if(sql.includes('SELECT id, region_id, task_index, encounter_json, combat_json, action_seq, last_action_id, status'))return run;
        if(sql.includes('SELECT snapshot_json, revision FROM player_saves'))return {snapshot_json:JSON.stringify(snapshot),revision:1};
        return null;
      }};},
    async batch(statements){
      const combat=JSON.parse(statements[1].values[0]);
      assert.equal(combat.phase,2);
      assert.equal(combat.skill,'boss_signal');
      assert.equal(combat.attack,10);
      run={...run,combat_json:statements[1].values[0],action_seq:1,last_action_id:statements[1].values[1]};
      snapshot=JSON.parse(statements[0].values[0]);
      return [{meta:{changes:1}},{meta:{changes:1}}];
    }
  };
  const response=await worker.fetch(new Request('https://api.example/api/expeditions/action',{
    method:'POST',headers:{authorization:'Bearer test-session-token','content-type':'application/json'},
    body:JSON.stringify({runId:run.id,actionId:'boss-phase-action-1',expectedSeq:0,action:'defend'})
  }),{DB});
  assert.equal(response.status,200);
  const payload=await response.json();
  assert.equal(payload.combat.phase,2);
  assert.match(payload.notice,/ФАЗА 2/);
});

test('authenticated expedition lookup restores a completed combat after its response is lost', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const completedCombat={
    name:'Смотритель Нулевой платформы',boss:true,defeated:true,lost:false,hp:0,maxHp:100,
    reward:{xp:120,coins:240,artifact:{name:'Сердце последнего сигнала',rarity:'rare',region:'station'}},
    lastResult:{ok:true,status:'completed',notice:'Противник повержен.',reward:{xp:120,coins:240,artifact:{name:'Сердце последнего сигнала',rarity:'rare',region:'station'}}}
  };
  const run={
    id:'completed-run-0001',region_id:'station',task_index:2,
    encounter_json:JSON.stringify({name:'Смотритель Нулевой платформы',boss:true,hp:0,maxHp:100}),
    event_json:null,combat_json:JSON.stringify(completedCombat),action_seq:7,last_action_id:'act-final-blow',
    status:'completed',created_at:1766900000
  };
  const DB={prepare(sql){return {values:[],bind(...values){this.values=values;return this;},
    async first(){
      if(sql.includes('SELECT player_id FROM sessions'))return {player_id:'424242'};
      if(sql.includes('FROM expedition_runs WHERE player_id = ? AND id = ?'))return run;
      return null;
    }
  };}};
  const response=await worker.fetch(new Request('https://api.example/api/expeditions/active?runId=completed-run-0001',{
    headers:{authorization:'Bearer test-session-token'}
  }),{DB});
  assert.equal(response.status,200);
  const payload=await response.json();
  assert.equal(payload.expedition.runId,run.id);
  assert.equal(payload.expedition.status,'completed');
  assert.equal(payload.expedition.actionSeq,7);
  assert.equal(payload.expedition.combat.defeated,true);
  assert.equal(payload.expedition.combat.lastResult.reward.artifact.name,'Сердце последнего сигнала');
});

test('server boss victory awards artifact and advances campaign exactly once', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  let snapshot={credits:100,xp:0,level:1,health:80,playerClass:'soldier',skills:{},inventory:{},artifacts:[],bossesDefeated:0,runs:0,
    story:{chapter:1,step:3,clues:[],decisions:{},decisionIds:{},rewardsClaimed:[],completed:false},log:[]};
  let revision=4,batches=0;
  let run={id:'boss-run-0001',region_id:'station',task_index:2,
    encounter_json:JSON.stringify({name:'Смотритель Нулевой платформы',boss:true,bossRegion:'station',hp:1,maxHp:100,attack:8,baseAttack:8,agility:5,skill:'boss_signal',rarity:'divine',phase:1}),
    combat_json:JSON.stringify({name:'Смотритель Нулевой платформы',boss:true,bossRegion:'station',hp:0,maxHp:100,attack:8,baseAttack:8,agility:5,skill:'boss_signal',rarity:'divine',phase:1,taskIndex:2,energy:2,maxEnergy:6,turns:0,enemyStatuses:{},playerStatuses:{}}),
    action_seq:0,last_action_id:null,status:'active'};
  const DB={
    prepare(sql){const statement={sql,values:[],bind(...values){this.values=values;return this;},
      async first(){
        if(sql.includes('SELECT player_id FROM sessions'))return {player_id:'424242'};
        if(sql.includes('SELECT id, region_id, task_index, encounter_json, combat_json, action_seq, last_action_id, status'))return run;
        if(sql.includes('SELECT snapshot_json, revision FROM player_saves'))return {snapshot_json:JSON.stringify(snapshot),revision};
        return null;
      }};return statement;},
    async batch(statements){
      batches++;
      snapshot=JSON.parse(statements[0].values[0]);revision++;
      run={...run,combat_json:statements[1].values[0],action_seq:1,last_action_id:statements[1].values[1],status:'completed'};
      return [{meta:{changes:1}},{meta:{changes:1}}];
    }
  };
  const send=()=>worker.fetch(new Request('https://api.example/api/expeditions/action',{
    method:'POST',headers:{authorization:'Bearer test-session-token','content-type':'application/json'},
    body:JSON.stringify({runId:run.id,actionId:'boss-action-0001',expectedSeq:0,action:'attack',reward:{credits:999999,artifact:'forged'}})
  }),{DB});
  const response=await send();
  assert.equal(response.status,200);
  const payload=await response.json();
  assert.equal(payload.status,'completed');
  assert.equal(payload.reward.artifact.name,'Сердце последнего сигнала');
  assert.equal(payload.reward.artifact.region,'station');
  assert.equal(snapshot.artifacts.length,1);
  assert.equal(snapshot.bossesDefeated,1);
  assert.equal(snapshot.runs,1);
  assert.equal(snapshot.story.step,4);
  assert.ok(snapshot.credits>100&&snapshot.credits<10000);
  assert.equal(revision,5);
  assert.equal(batches,1);
  const replay=await send();
  assert.equal(replay.status,200);
  const replayPayload=await replay.json();
  assert.equal(replayPayload.replayed,true);
  assert.ok(replayPayload.combat&&Number.isFinite(replayPayload.combat.hp),'combat replay restores the complete combat state');
  assert.equal(replayPayload.combat.lastResult,undefined);
  assert.equal(batches,1);
});


function makeObjectiveEnv(initialSnapshot,initialRevision=1){
  let snapshot=structuredClone(initialSnapshot),revision=initialRevision,writes=0;
  const DB={prepare(sql){return {sql,values:[],bind(...values){this.values=values;return this;},
    async first(){
      if(sql.includes('SELECT player_id FROM sessions'))return {player_id:'424242'};
      if(sql.includes('FROM player_saves'))return {schema_version:1,revision,snapshot_json:JSON.stringify(snapshot)};
      return null;
    },
    async run(){
      if(sql.includes('UPDATE player_saves SET snapshot_json')){snapshot=JSON.parse(this.values[0]);revision++;writes++;return {meta:{changes:1}};}
      return {meta:{changes:1}};
    }
  };}};
  return {env:{DB},get snapshot(){return snapshot;},get revision(){return revision;},get writes(){return writes;}};
}

test('world contract rewards require campaign completion, two runs and boss victory', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const fixture=makeObjectiveEnv({
    credits:100,xp:0,level:1,skillPoints:0,inventory:{},story:{chapter:1,step:0,completed:false},
    worldOps:{contracts:{station:{runs:2,bossDone:true,cycle:0}}},log:[]
  });
  const send=(expectedRevision=1)=>worker.fetch(new Request('https://api.example/api/world/contracts/claim',{
    method:'POST',headers:{authorization:'Bearer test-session-token','content-type':'application/json'},
    body:JSON.stringify({regionId:'station',expectedRevision,coins:999999,xp:999999,itemId:'forged'})
  }),fixture.env);
  const incomplete=await send();
  assert.equal(incomplete.status,409);
  assert.equal((await incomplete.json()).error,'world_contract_campaign_incomplete');
  assert.equal(fixture.writes,0);

  fixture.snapshot.story.completed=true;
  fixture.snapshot.worldOps.contracts.station.runs=1;
  const unfinished=await send();
  assert.equal(unfinished.status,409);
  assert.equal((await unfinished.json()).error,'world_contract_not_complete');
  assert.equal(fixture.writes,0);
});

test('world contract claim grants authoritative reward once and resets its cycle', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const fixture=makeObjectiveEnv({
    credits:100,xp:0,level:1,skillPoints:0,inventory:{},story:{chapter:5,step:0,completed:true},
    worldOps:{contracts:{station:{runs:2,bossDone:true,cycle:0}}},log:[]
  });
  const send=(expectedRevision)=>worker.fetch(new Request('https://api.example/api/world/contracts/claim',{
    method:'POST',headers:{authorization:'Bearer test-session-token','content-type':'application/json'},
    body:JSON.stringify({regionId:'station',expectedRevision,coins:999999,xp:999999,itemId:'forged'})
  }),fixture.env);
  const claimed=await send(1);
  assert.equal(claimed.status,200);
  const payload=await claimed.json();
  assert.deepEqual(payload.reward,{coins:150,xp:95,itemId:'signalCrystal',quantity:1});
  assert.equal(payload.snapshot.credits,250);
  assert.equal(payload.snapshot.xp,95);
  assert.equal(payload.snapshot.inventory.signalCrystal,1);
  assert.deepEqual(payload.contract,{runs:0,bossDone:false,cycle:1});
  assert.equal(fixture.writes,1);

  const replay=await send(2);
  assert.equal(replay.status,409);
  assert.equal((await replay.json()).error,'world_contract_not_complete');
  assert.equal(fixture.snapshot.credits,250);
  assert.equal(fixture.snapshot.inventory.signalCrystal,1);
  assert.equal(fixture.writes,1);
});

test('server claims only the next completed survivor objective and ignores forged rewards', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const fixture=makeObjectiveEnv({credits:100,xp:0,level:1,skillPoints:0,runs:0,bossesDefeated:0,inventory:{scrap:4,fabric:3,cell:2},
    artifacts:[],equipment:{},skills:{},story:{chapter:1,step:0,completed:false},claimedMiniTasks:[],miniTaskBaselines:{runs_1:0},log:[]});
  const send=(taskId,expectedRevision=1)=>worker.fetch(new Request('https://api.example/api/player/objectives/claim',{
    method:'POST',headers:{authorization:'Bearer test-session-token','content-type':'application/json'},
    body:JSON.stringify({taskId,expectedRevision,coins:999999,xp:999999,skillPoints:999})
  }),fixture.env);
  const wrong=await send('bosses_1');
  assert.equal(wrong.status,409);
  assert.equal((await wrong.json()).error,'objective_not_next');
  const early=await send('runs_1');
  assert.equal(early.status,409);
  assert.equal((await early.json()).error,'objective_not_ready');
  assert.equal(fixture.writes,0);
  fixture.snapshot.runs=1;
  const claimed=await send('runs_1');
  assert.equal(claimed.status,200);
  const payload=await claimed.json();
  assert.deepEqual(payload.objective,{id:'runs_1',number:1,title:'Следопыт руин · этап 1',coins:8,xp:2,skillPoints:0,milestone:false,final:false});
  assert.equal(payload.snapshot.credits,108);
  assert.equal(payload.snapshot.xp,2);
  assert.deepEqual(payload.snapshot.claimedMiniTasks,['runs_1']);
  assert.equal(payload.snapshot.miniTaskBaselines.runs_2,1);
  assert.equal(payload.revision,2);
  assert.equal(fixture.writes,1);
  const replay=await send('runs_1');
  assert.equal(replay.status,409);
  assert.equal((await replay.json()).error,'cloud_save_conflict');
  assert.equal(fixture.snapshot.credits,108);
  assert.equal(fixture.writes,1);
});

test('server awards the tenth survivor objective skill point and milestone reward', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const claimedMiniTasks=Array.from({length:9},(_,i)=>'runs_'+(i+1));
  const fixture=makeObjectiveEnv({credits:0,xp:0,level:1,skillPoints:0,runs:40,bossesDefeated:0,inventory:{},artifacts:[],equipment:{},skills:{},
    story:{chapter:1,step:0,completed:false},claimedMiniTasks,miniTaskBaselines:{runs_10:30},log:[]});
  const response=await worker.fetch(new Request('https://api.example/api/player/objectives/claim',{
    method:'POST',headers:{authorization:'Bearer test-session-token','content-type':'application/json'},
    body:JSON.stringify({taskId:'runs_10',expectedRevision:1})
  }),fixture.env);
  assert.equal(response.status,200);
  const payload=await response.json();
  assert.equal(payload.objective.coins,90);
  assert.equal(payload.objective.xp,22);
  assert.equal(payload.objective.skillPoints,1);
  assert.equal(payload.snapshot.skillPoints,1);
  assert.ok(payload.snapshot.claimedMiniTasks.includes('runs_10'));
  assert.equal(payload.snapshot.miniTaskBaselines.bosses_1,0);
});

test('server grants the final hundredth survivor objective reward once', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const keys=['runs','bosses','levels','scrap','fabric','cells','artifacts','gear','story','skills'];
  const claimedMiniTasks=keys.flatMap(key=>Array.from({length:10},(_,i)=>key+'_'+(i+1))).slice(0,99);
  const fixture=makeObjectiveEnv({credits:0,xp:0,level:1,skillPoints:0,runs:40,bossesDefeated:10,inventory:{},artifacts:[],equipment:{},skills:{mastery:10},
    story:{chapter:4,step:4,completed:false},claimedMiniTasks,miniTaskBaselines:{skills_10:9},log:[]});
  const response=await worker.fetch(new Request('https://api.example/api/player/objectives/claim',{
    method:'POST',headers:{authorization:'Bearer test-session-token','content-type':'application/json'},
    body:JSON.stringify({taskId:'skills_10',expectedRevision:1})
  }),fixture.env);
  assert.equal(response.status,200);
  const payload=await response.json();
  assert.equal(payload.objective.coins,500);
  assert.equal(payload.objective.xp,150);
  assert.equal(payload.objective.skillPoints,10);
  assert.equal(payload.snapshot.credits,500);
  assert.equal(payload.snapshot.level,2);
  assert.equal(payload.snapshot.skillPoints,11);
  assert.equal(payload.snapshot.claimedMiniTasks.length,100);
});

test('server initializes the current survivor objective baseline for existing cloud saves', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const fixture=makePlayerEnv({schema_version:1,revision:8,updated_at:123,
    snapshot_json:JSON.stringify({level:4,credits:55,runs:4,claimedMiniTasks:['runs_1'],miniTaskBaselines:{}})});
  const response=await worker.fetch(new Request('https://api.example/api/player/me',{headers:{authorization:'Bearer '+fixture.token}}),fixture.env);
  assert.equal(response.status,200);
  const payload=await response.json();
  assert.equal(payload.snapshot.credits,55);
  assert.equal(payload.snapshot.miniTaskBaselines.runs_2,4);
  assert.equal(payload.cloudSave.revision,9);
  assert.equal(fixture.getSave().revision,9);
});


function makeShelterActionEnv(initialSnapshot,initialRevision=1){
  let snapshot=structuredClone(initialSnapshot),revision=initialRevision,writes=0;
  const DB={prepare(sql){return {sql,values:[],bind(...values){this.values=values;return this;},
    async first(){
      if(sql.includes('SELECT player_id FROM sessions'))return {player_id:'424242'};
      if(sql.includes('FROM player_saves'))return {schema_version:1,revision,snapshot_json:JSON.stringify(snapshot)};
      return null;
    },
    async run(){
      if(sql.includes('UPDATE player_saves SET snapshot_json')){snapshot=JSON.parse(this.values[0]);revision++;writes++;return {meta:{changes:1}};}
      return {meta:{changes:1}};
    }
  };}};
  return {env:{DB},get snapshot(){return snapshot;},get revision(){return revision;},get writes(){return writes;}};
}
function shelterRequest(fixture,path,body){
  return worker.fetch(new Request('https://api.example'+path,{method:'POST',headers:{authorization:'Bearer test-session-token','content-type':'application/json'},body:JSON.stringify(body)}),fixture.env);
}

test('server counts generated regional equipment toward survivor gear objectives', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const generated='gear_factory_hands_rare_2';
  const fixture=makeObjectiveEnv({credits:0,xp:0,level:1,skillPoints:0,runs:0,bossesDefeated:0,
    inventory:{[generated]:1},artifacts:[],equipment:{},skills:{},story:{chapter:1,step:0,completed:false},
    claimedMiniTasks:Array.from({length:70},(_,i)=>['runs','bosses','levels','scrap','fabric','cells','artifacts'][Math.floor(i/10)]+'_'+(i%10+1)),
    miniTaskBaselines:{gear_1:0},log:[]});
  const response=await worker.fetch(new Request('https://api.example/api/player/objectives/claim',{
    method:'POST',headers:{authorization:'Bearer test-session-token','content-type':'application/json'},
    body:JSON.stringify({taskId:'gear_1',expectedRevision:1})
  }),fixture.env);
  assert.equal(response.status,200);
  const payload=await response.json();
  assert.equal(payload.objective.id,'gear_1');
  assert.equal(payload.snapshot.claimedMiniTasks.includes('gear_1'),true);
  assert.equal(fixture.writes,1);
});

test('server equips only owned artifacts and clamps health when their bonus is removed', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const fixture=makeShelterActionEnv({health:130,level:1,playerClass:'soldier',skills:{},equipment:{},shelter:{medbay:0},
    artifacts:[{uid:'artifact-health-1',rarity:'rare',bonus:{health:20},passive:'xp',passiveValue:6}],equippedArtifact:'artifact-health-1'});
  const removed=await shelterRequest(fixture,'/api/player/artifact/equip',{uid:null,expectedRevision:1});
  assert.equal(removed.status,200);
  assert.equal((await removed.json()).snapshot.equippedArtifact,null);
  assert.equal(fixture.snapshot.health,120);
  const equipped=await shelterRequest(fixture,'/api/player/artifact/equip',{uid:'artifact-health-1',expectedRevision:2});
  assert.equal(equipped.status,200);
  assert.equal(fixture.snapshot.equippedArtifact,'artifact-health-1');
  const forged=await shelterRequest(fixture,'/api/player/artifact/equip',{uid:'artifact-not-owned',expectedRevision:3});
  assert.equal(forged.status,409);
  assert.equal((await forged.json()).error,'artifact_not_owned');
  assert.equal(fixture.writes,2);
});

test('server hires shelter staff using fixed costs and rejects duplicate contracts', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const fixture=makeShelterActionEnv({credits:110,inventory:{scrap:10,circuit:2},shelterStaff:{engineer:false,medic:false,quartermaster:false,scout:false},
    shelterStaffProgress:{},shelterStaffStories:{},log:[]});
  const hired=await shelterRequest(fixture,'/api/player/staff/hire',{staffId:'engineer',expectedRevision:1,credits:0,cost:{scrap:0,circuit:0}});
  assert.equal(hired.status,200);
  assert.equal(fixture.snapshot.credits,0);
  assert.equal(fixture.snapshot.inventory.scrap,undefined);
  assert.equal(fixture.snapshot.inventory.circuit,undefined);
  assert.equal(fixture.snapshot.shelterStaff.engineer,true);
  assert.deepEqual(fixture.snapshot.shelterStaffProgress.engineer,{progress:0,rank:0});
  assert.deepEqual(fixture.snapshot.shelterStaffStories.engineer,{stage:0,completed:false,choice:null});
  const duplicate=await shelterRequest(fixture,'/api/player/staff/hire',{staffId:'engineer',expectedRevision:2});
  assert.equal(duplicate.status,409);
  assert.equal((await duplicate.json()).error,'staff_already_hired');
  assert.equal(fixture.writes,1);
});

test('server rejects shelter contracts when cloud resources are insufficient', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const fixture=makeShelterActionEnv({credits:109,inventory:{scrap:10,circuit:2},shelterStaff:{engineer:false}});
  const response=await shelterRequest(fixture,'/api/player/staff/hire',{staffId:'engineer',expectedRevision:1});
  assert.equal(response.status,409);
  assert.equal((await response.json()).error,'insufficient_staff_resources');
  assert.equal(fixture.snapshot.shelterStaff.engineer,false);
  assert.equal(fixture.writes,0);
});

test('server validates staff story rank and stores the final permanent choice', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const fixture=makeShelterActionEnv({shelterStaff:{engineer:true,medic:true},shelterStaffProgress:{engineer:{progress:0,rank:2},medic:{progress:0,rank:0}},
    shelterStaffStories:{engineer:{stage:2,completed:false,choice:null},medic:{stage:1,completed:false,choice:null}},log:[]});
  const invalid=await shelterRequest(fixture,'/api/player/staff/story',{staffId:'engineer',choice:'grant_everything',expectedRevision:1});
  assert.equal(invalid.status,400);
  const locked=await shelterRequest(fixture,'/api/player/staff/story',{staffId:'medic',choice:null,expectedRevision:1});
  assert.equal(locked.status,409);
  assert.equal((await locked.json()).error,'staff_story_rank_locked');
  const chosen=await shelterRequest(fixture,'/api/player/staff/story',{staffId:'engineer',choice:'precision',expectedRevision:1});
  assert.equal(chosen.status,200);
  assert.deepEqual(fixture.snapshot.shelterStaffStories.engineer,{stage:3,completed:true,choice:'precision'});
  assert.equal(fixture.writes,1);
});

test('server resolves staff pair conflicts once and grants only the catalog reward', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const locked=makeShelterActionEnv({credits:0,inventory:{scrap:0,herb:0},shelterStaff:{engineer:true,medic:false},shelterStaffBonds:{},log:[]});
  const missing=await shelterRequest(locked,'/api/player/staff/relation',{key:'engineer-medic',choice:'power',expectedRevision:1});
  assert.equal(missing.status,403);
  assert.equal((await missing.json()).error,'staff_relation_locked');
  assert.equal(locked.writes,0);
  const fixture=makeShelterActionEnv({credits:0,inventory:{scrap:0,herb:0},shelterStaff:{engineer:true,medic:true},shelterStaffBonds:{},log:[]});
  const resolved=await shelterRequest(fixture,'/api/player/staff/relation',{key:'engineer-medic',choice:'power',expectedRevision:1});
  assert.equal(resolved.status,200);
  assert.equal(fixture.snapshot.inventory.scrap,3);
  assert.deepEqual(fixture.snapshot.shelterStaffBonds['engineer-medic'],{bond:3,resolved:true,choice:'power'});
  const replay=await shelterRequest(fixture,'/api/player/staff/relation',{key:'engineer-medic',choice:'power',expectedRevision:2});
  assert.equal(replay.status,409);
  assert.equal((await replay.json()).error,'staff_relation_resolved');
  assert.equal(fixture.snapshot.inventory.scrap,3);
  assert.equal(fixture.writes,1);
});


function makeMarketEnv({players,listings=[],locks={}}){
  const playerMap=new Map(Object.entries(players).map(([id,value])=>[id,{schema_version:1,revision:value.revision,snapshot_json:JSON.stringify(value.snapshot)}]));
  const listingMap=new Map(listings.map(row=>[row.id,{...row}]));
  const transactions=new Map();let batches=0;
  const activeLocks=new Set(Object.entries(locks).filter(([,active])=>active).map(([id])=>id));
  const DB={
    prepare(sql){return {sql,values:[],bind(...values){this.values=values;return this;},
      async first(){
        if(sql.includes('SELECT player_id FROM sessions'))return {player_id:'424242'};
        if(sql.includes('SELECT COUNT(*) AS count FROM player_market_listings'))return {count:[...listingMap.values()].filter(x=>x.seller_id===this.values[0]&&x.status==='active').length};
        if(sql.includes('SELECT buyer_id,result_json FROM market_transactions'))return transactions.get(this.values[0])||null;
        if(sql.includes('FROM player_market_listings WHERE id=?'))return listingMap.get(this.values[0])||null;
        if(sql.includes('FROM player_saves WHERE player_id=?')){
          const row=playerMap.get(this.values[0]);return row?{...row}:null;
        }
        return null;
      },
      async all(){
        if(sql.includes('FROM player_market_listings WHERE status=\'active\''))return {results:[...listingMap.values()].filter(x=>x.status==='active'&&x.remaining_quantity>0).sort((a,b)=>b.created_at-a.created_at)};
        return {results:[]};
      }
    };},
    async batch(statements){
      batches++;const results=[];
      const beforePlayers=new Map([...playerMap].map(([id,row])=>[id,{...row}]));
      const beforeListings=new Map([...listingMap].map(([id,row])=>[id,{...row}]));
      const beforeTransactions=new Map(transactions);
      for(const statement of statements){
        const sql=statement.sql,v=statement.values;
        if(sql.includes('UPDATE player_saves SET snapshot_json')){
          const id=v[2],row=playerMap.get(id);
          const crossSaveOk=sql.includes('market_transactions')
            ? (sql.indexOf('AND EXISTS (SELECT 1 FROM player_market_listings')<sql.indexOf('AND EXISTS (SELECT 1 FROM player_saves')
                ? playerMap.get(v[7])?.revision===v[8]
                : playerMap.get(v[4])?.revision===v[5])
            : true;
          if(row&&row.revision===v[3]&&!activeLocks.has(id)&&crossSaveOk){row.snapshot_json=v[0];row.revision++;row.updated_at=v[1];results.push({meta:{changes:1}});}
          else results.push({meta:{changes:0}});
        }else if(sql.includes('INSERT INTO player_market_listings')){
          const [id,seller,item,quantity,remaining,price,created,updated]=v;
          const sellerRow=playerMap.get(v[8]);
          if(sellerRow&&sellerRow.revision===v[9]&&!listingMap.has(id)){listingMap.set(id,{id,seller_id:seller,item_id:item,quantity,remaining_quantity:remaining,unit_price:price,status:'active',revision:1,created_at:created,updated_at:updated});results.push({meta:{changes:1}});}
          else results.push({meta:{changes:0}});
        }else if(sql.includes('UPDATE player_market_listings SET remaining_quantity=0,status=\'cancelled\'')){
          const [now,id,seller,listingRevision,playerId,nextRevision]=v,row=listingMap.get(id),player=playerMap.get(playerId);
          if(row&&player&&row.seller_id===seller&&row.status==='active'&&row.revision===listingRevision&&player.revision===nextRevision){row.remaining_quantity=0;row.status='cancelled';row.revision++;row.updated_at=now;results.push({meta:{changes:1}});}
          else results.push({meta:{changes:0}});
        }else if(sql.includes('UPDATE player_market_listings SET remaining_quantity=remaining_quantity-?')){
          const [quantity,,now,id,minimum,listingRevision,buyerId,buyerRevision,sellerId,sellerRevision]=v,row=listingMap.get(id),buyer=playerMap.get(buyerId),seller=playerMap.get(sellerId);
          if(row&&buyer&&seller&&row.status==='active'&&row.revision===listingRevision&&row.remaining_quantity>=minimum&&buyer.revision===buyerRevision&&seller.revision===sellerRevision){row.remaining_quantity-=quantity;row.status=row.remaining_quantity===0?'sold':'active';row.revision++;row.updated_at=now;results.push({meta:{changes:1}});}
          else results.push({meta:{changes:0}});
        }else if(sql.includes('INSERT INTO market_transactions')){
          const [actionId,listingId,buyerId,sellerId,itemId,quantity,unitPrice,totalPrice,resultJson,createdAt]=v;
          const buyer=playerMap.get(v[10]),seller=playerMap.get(v[12]),listing=listingMap.get(v[14]);
          if(!transactions.has(actionId)&&buyer?.revision===v[11]&&seller?.revision===v[13]&&listing?.revision===v[15]){transactions.set(actionId,{buyer_id:buyerId,result_json:resultJson,listing_id:listingId,created_at:createdAt});results.push({meta:{changes:1}});}
          else results.push({meta:{changes:0}});
        }else results.push({meta:{changes:1}});
      }
      if(results.some(result=>Number(result?.meta?.changes||0)!==1)){
        playerMap.clear();for(const [id,row] of beforePlayers)playerMap.set(id,row);
        listingMap.clear();for(const [id,row] of beforeListings)listingMap.set(id,row);
        transactions.clear();for(const [id,row] of beforeTransactions)transactions.set(id,row);
      }
      return results;
    }
  };
  return {env:{DB},players:playerMap,listings:listingMap,transactions,get batches(){return batches;}};
}
function marketRequest(fixture,path,body,method='POST'){
  return worker.fetch(new Request('https://api.example'+path,{method,headers:{authorization:'Bearer test-session-token','content-type':'application/json'},...(body?{body:JSON.stringify(body)}:{})}),fixture.env);
}

test('shared market escrows items on listing and returns unsold stock on cancellation', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const fixture=makeMarketEnv({players:{'424242':{revision:1,snapshot:{credits:100,inventory:{scrap:5},log:[]}}}});
  const created=await marketRequest(fixture,'/api/market/listings/create',{itemId:'scrap',quantity:3,unitPrice:10,expectedRevision:1});
  assert.equal(created.status,200);
  const payload=await created.json();
  assert.equal(payload.listing.quantity,3);
  assert.equal(fixture.players.get('424242').revision,2);
  assert.equal(JSON.parse(fixture.players.get('424242').snapshot_json).inventory.scrap,2);
  const listed=await marketRequest(fixture,'/api/market/listings',null,'GET');
  const market=await listed.json();
  assert.equal(market.listings.length,1);
  assert.equal(market.listings[0].mine,true);
  assert.equal(market.listings[0].sellerTag.includes('424242'),false);
  const cancelled=await marketRequest(fixture,'/api/market/listings/cancel',{listingId:payload.listing.id,expectedRevision:2});
  assert.equal(cancelled.status,200);
  assert.equal(JSON.parse(fixture.players.get('424242').snapshot_json).inventory.scrap,5);
  assert.equal(fixture.listings.get(payload.listing.id).status,'cancelled');
  assert.equal((await (await marketRequest(fixture,'/api/market/listings',null,'GET')).json()).listings.length,0);
});

test('shared market accepts generated regional equipment and escrows it safely', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const itemId='gear_factory_hands_rare_2';
  const fixture=makeMarketEnv({players:{'424242':{revision:4,snapshot:{credits:80,inventory:{[itemId]:2},log:[]}}}});
  const created=await marketRequest(fixture,'/api/market/listings/create',{itemId,quantity:1,unitPrice:120,expectedRevision:4});
  assert.equal(created.status,200);
  const payload=await created.json();
  assert.equal(payload.listing.itemId,itemId);
  assert.equal(payload.listing.quantity,1);
  assert.equal(JSON.parse(fixture.players.get('424242').snapshot_json).inventory[itemId],1);
  assert.equal(fixture.listings.get(payload.listing.id).item_id,itemId);
  assert.equal(fixture.listings.get(payload.listing.id).remaining_quantity,1);
});

test('shared market transfers items and credits between players exactly once', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const fixture=makeMarketEnv({players:{
    '424242':{revision:5,snapshot:{credits:100,inventory:{},log:[]}},
    '515151':{revision:8,snapshot:{credits:50,inventory:{},log:[]}}
  },listings:[{id:'market-listing-0001',seller_id:'515151',item_id:'scrap',quantity:3,remaining_quantity:3,unit_price:10,status:'active',revision:1,created_at:1,updated_at:1}]});
  const body={listingId:'market-listing-0001',quantity:2,actionId:'market-action-0001',expectedRevision:5};
  const bought=await marketRequest(fixture,'/api/market/listings/buy',body);
  assert.equal(bought.status,200);
  const payload=await bought.json();
  assert.equal(payload.transaction.total,20);
  assert.equal(payload.snapshot.credits,80);
  assert.equal(payload.snapshot.inventory.scrap,2);
  assert.equal(fixture.players.get('515151').revision,9);
  const seller=JSON.parse(fixture.players.get('515151').snapshot_json);
  assert.equal(seller.credits,70);
  assert.equal(fixture.listings.get('market-listing-0001').remaining_quantity,1);
  const replay=await marketRequest(fixture,'/api/market/listings/buy',body);
  assert.equal(replay.status,200);
  assert.equal((await replay.json()).replayed,true);
  assert.equal(fixture.players.get('424242').revision,6);
  assert.equal(fixture.players.get('515151').revision,9);
  assert.equal(fixture.batches,1);
});

test('shared market rejects forged items, own purchases and unaffordable trades', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const createFixture=makeMarketEnv({players:{'424242':{revision:1,snapshot:{credits:100,inventory:{scrap:2},log:[]}}}});
  const forged=await marketRequest(createFixture,'/api/market/listings/create',{itemId:'__proto__',quantity:1,unitPrice:10,expectedRevision:1});
  assert.equal(forged.status,400);
  const ownFixture=makeMarketEnv({players:{'424242':{revision:1,snapshot:{credits:100,inventory:{},log:[]}}},listings:[{id:'market-listing-own1',seller_id:'424242',item_id:'scrap',quantity:1,remaining_quantity:1,unit_price:10,status:'active',revision:1,created_at:1,updated_at:1}]});
  const own=await marketRequest(ownFixture,'/api/market/listings/buy',{listingId:'market-listing-own1',quantity:1,actionId:'market-own-action',expectedRevision:1});
  assert.equal(own.status,409);
  assert.equal((await own.json()).error,'cannot_buy_own_listing');
  const poor=makeMarketEnv({players:{
    '424242':{revision:1,snapshot:{credits:5,inventory:{},log:[]}},
    '515151':{revision:1,snapshot:{credits:0,inventory:{},log:[]}}
  },listings:[{id:'market-listing-poor1',seller_id:'515151',item_id:'scrap',quantity:2,remaining_quantity:2,unit_price:10,status:'active',revision:1,created_at:1,updated_at:1}]});
  const denied=await marketRequest(poor,'/api/market/listings/buy',{listingId:'market-listing-poor1',quantity:1,actionId:'market-poor-action',expectedRevision:1});
  assert.equal(denied.status,409);
  assert.equal((await denied.json()).error,'insufficient_credits');
  assert.equal(poor.batches,0);
});

test('shared market rejects listing changes for players locked in expeditions or PvP', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const create=makeMarketEnv({players:{'424242':{revision:1,snapshot:{credits:100,inventory:{scrap:3},log:[]}}},locks:{'424242':true}});
  const created=await marketRequest(create,'/api/market/listings/create',{itemId:'scrap',quantity:1,unitPrice:10,expectedRevision:1});
  assert.equal(created.status,409);
  assert.equal(create.players.get('424242').revision,1);
  assert.equal(create.players.get('424242').snapshot_json.includes('"scrap":3'),true);
  assert.equal(create.listings.size,0);

  const cancel=makeMarketEnv({players:{'424242':{revision:2,snapshot:{credits:100,inventory:{},log:[]}}},locks:{'424242':true},
    listings:[{id:'market-listing-lock1',seller_id:'424242',item_id:'scrap',quantity:2,remaining_quantity:2,unit_price:10,status:'active',revision:1,created_at:1,updated_at:1}]});
  const cancelled=await marketRequest(cancel,'/api/market/listings/cancel',{listingId:'market-listing-lock1',expectedRevision:2});
  assert.equal(cancelled.status,409);
  assert.equal(cancel.players.get('424242').revision,2);
  assert.equal(cancel.listings.get('market-listing-lock1').status,'active');

  const buy=makeMarketEnv({players:{
    '424242':{revision:1,snapshot:{credits:100,inventory:{},log:[]}},
    '515151':{revision:1,snapshot:{credits:0,inventory:{},log:[]}}
  },locks:{'515151':true},listings:[{id:'market-listing-lock2',seller_id:'515151',item_id:'scrap',quantity:2,remaining_quantity:2,unit_price:10,status:'active',revision:1,created_at:1,updated_at:1}]});
  const bought=await marketRequest(buy,'/api/market/listings/buy',{listingId:'market-listing-lock2',quantity:1,actionId:'market-lock-action',expectedRevision:1});
  assert.equal(bought.status,409);
  assert.equal(buy.players.get('424242').revision,1);
  assert.equal(buy.players.get('515151').revision,1);
  assert.equal(buy.listings.get('market-listing-lock2').remaining_quantity,2);
  assert.equal(buy.transactions.size,0);
});

test('campaign briefing and chapter choices are validated and saved by the server', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  let snapshot={credits:100,xp:0,level:1,health:100,story:{chapter:1,step:4,clues:['clue-a','clue-b','clue-c'],decisions:{},decisionIds:{},rewardsClaimed:[1],completed:false,rewardClaimed:true},log:[]};
  let revision=7;
  const DB={prepare(sql){return {values:[],bind(...values){this.values=values;return this;},
    async first(){
      if(sql.includes('SELECT player_id FROM sessions'))return {player_id:'424242'};
      if(sql.includes('SELECT snapshot_json,revision,schema_version'))return {snapshot_json:JSON.stringify(snapshot),revision,schema_version:1};
      return null;
    },
    async run(){snapshot=JSON.parse(this.values[0]);revision++;return {meta:{changes:1}};}
  };}};
  const env={DB},token='test-session-token';
  const send=(action,choiceId='')=>worker.fetch(new Request('https://api.example/api/story/action',{
    method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},
    body:JSON.stringify({action,choiceId,expectedRevision:revision})
  }),env);
  const invalid=await send('choice','grant_everything');
  assert.equal(invalid.status,400);
  assert.equal(revision,7);
  const chosen=await send('choice','shared');
  assert.equal(chosen.status,200);
  const payload=await chosen.json();
  assert.equal(payload.story.chapter,2);
  assert.equal(payload.story.step,0);
  assert.equal(payload.story.decisionIds[1],'shared');
  assert.equal(payload.cloudSave.revision,8);
  const briefing=await send('briefing');
  assert.equal(briefing.status,200);
  const started=await briefing.json();
  assert.equal(started.story.chapter,2);
  assert.equal(started.story.step,1);
  assert.equal(started.cloudSave.revision,9);
  assert.equal(revision,9);
});


test('social overview exposes only a 90-second online flag for friends and requests', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const now=Math.floor(Date.now()/1000);
  const friendRows=[
    {public_id:'onlinefriend1',username:'raven',first_name:'Ворон',updated_at:now-20,snapshot_json:JSON.stringify({level:8,playerClass:'scout',bossesDefeated:2})},
    {public_id:'offlinefriend',username:'ash',first_name:'Пепел',updated_at:now-180,snapshot_json:JSON.stringify({level:3,playerClass:'medic'})}
  ];
  const incomingRows=[{public_id:'incomingfriend',username:'north',first_name:'Север',updated_at:now-40}];
  const outgoingRows=[{public_id:'outgoingfriend',username:'echo',first_name:'Эхо',updated_at:now-300}];
  const DB={prepare(sql){return {values:[],bind(...values){this.values=values;return this;},
    async first(){if(sql.includes('SELECT player_id FROM sessions'))return {player_id:'424242'};if(sql.includes('SELECT public_id FROM players'))return {public_id:'selfcode12345'};return null;},
    async all(){if(sql.includes("f.status = 'accepted'"))return {results:friendRows};if(sql.includes("f.status = 'pending' AND f.requested_by <> ?"))return {results:incomingRows};if(sql.includes("f.status = 'pending' AND f.requested_by = ?"))return {results:outgoingRows};return {results:[]};}
  };}};
  const response=await worker.fetch(new Request('https://api.example/api/social/overview',{headers:{authorization:'Bearer social-presence-token'}}),{DB});
  assert.equal(response.status,200);
  const data=await response.json();
  assert.deepEqual(data.friends.map(friend=>friend.online),[true,false]);
  assert.equal('online' in data.incoming[0],false);
  assert.equal('online' in data.outgoing[0],false);
});

test('squad roster reports active presence without exposing precise last-seen time', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const now=Math.floor(Date.now()/1000);
  const rows=[
    {public_id:'leaderpublic1',username:'leader',first_name:'Командир',updated_at:now-10,role:'leader',snapshot_json:JSON.stringify({level:12,playerClass:'soldier'})},
    {public_id:'memberpublic2',username:'member',first_name:'Разведчик',updated_at:now-240,role:'member',snapshot_json:JSON.stringify({level:6,playerClass:'scout'})}
  ];
  const DB={prepare(sql){return {values:[],bind(...values){this.values=values;return this;},
    async first(){if(sql.includes('SELECT player_id FROM sessions'))return {player_id:'424242'};if(sql.includes('FROM player_squad_members m JOIN player_squads'))return {id:9,name:'Пепел',leader_id:'424242',created_at:now,role:'leader'};return null;},
    async all(){if(sql.includes('FROM player_squad_invites'))return {results:[]};if(sql.includes('FROM player_squad_members m JOIN players'))return {results:rows};return {results:[]};}
  };}};
  const fixture={env:{DB}};
  const response=await squadRequest(fixture,'/api/social/squad');
  assert.equal(response.status,200);
  const data=await response.json();
  assert.deepEqual(data.squad.members.map(member=>member.online),[true,false]);
  assert.equal('lastSeenAt' in data.squad.members[0],false);
});

test('social friend requests are created from public codes and reciprocal requests accept safely', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  let actor='111111', relation=null, inserted=0, updated=0;
  const DB={prepare(sql){return {values:[],bind(...values){this.values=values;return this;},
    async first(){
      if(sql.includes('SELECT player_id FROM sessions'))return {player_id:actor};
      if(sql.includes('SELECT telegram_id FROM players WHERE public_id'))return {telegram_id:actor==='111111'?'222222':'111111'};
      if(sql.includes('SELECT requested_by,status FROM player_friends'))return relation;
      if(sql.includes('SELECT COUNT(*) AS total FROM player_friends'))return {total:0};
      return null;
    },
    async run(){
      if(sql.includes('INSERT OR IGNORE INTO player_friends')){inserted++;relation={requested_by:this.values[2],status:'pending'};return {meta:{changes:1}};}
      if(sql.includes("UPDATE player_friends SET status='accepted'")){updated++;relation={...relation,status:'accepted'};return {meta:{changes:1}};}
      return {meta:{changes:1}};
    }
  };}};
  const env={DB},token='social-session-token';
  const send=()=>worker.fetch(new Request('https://api.example/api/social/friends/request',{
    method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({publicId:'abcdef123456'})
  }),env);
  const created=await send();assert.equal(created.status,201);assert.equal((await created.json()).status,'pending');assert.equal(inserted,1);
  const duplicate=await send();assert.equal(duplicate.status,409);assert.equal((await duplicate.json()).error,'friend_request_pending');
  actor='222222';
  const reciprocal=await send();assert.equal(reciprocal.status,200);assert.equal((await reciprocal.json()).status,'accepted');assert.equal(updated,1);
  const acceptedAgain=await send();assert.equal(acceptedAgain.status,409);assert.equal((await acceptedAgain.json()).error,'already_friends');
});

test('social friend requests reject self-adds and malformed public codes', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const token='social-session-token';
  const DB={prepare(sql){return {values:[],bind(...values){this.values=values;return this;},async first(){
    if(sql.includes('SELECT player_id FROM sessions'))return {player_id:'111111'};
    if(sql.includes('SELECT telegram_id FROM players WHERE public_id'))return {telegram_id:'111111'};
    return null;
  },async run(){return {meta:{changes:1}};}};}};
  const env={DB};
  const send=publicId=>worker.fetch(new Request('https://api.example/api/social/friends/request',{
    method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({publicId})
  }),env);
  const malformed=await send('not-a-code');assert.equal(malformed.status,400);
  const self=await send('abcdef123456');assert.equal(self.status,400);assert.equal((await self.json()).error,'cannot_friend_self');
});


function makeSquadTestEnv({ playerId='424242', first=()=>null, run=()=>({meta:{changes:1}}) }={}) {
  const calls=[];
  const DB={prepare(sql){return {sql,values:[],bind(...values){this.values=values;return this;},
    async first(){calls.push({kind:'first',sql,values:this.values});if(sql.includes('SELECT player_id FROM sessions'))return {player_id:playerId};return first(sql,this.values);},
    async run(){calls.push({kind:'run',sql,values:this.values});return run(sql,this.values);}
  };}};
  return {env:{DB},calls};
}
function squadRequest(fixture,path,body,token='squad-session-token') {
  return worker.fetch(new Request('https://api.example'+path,{method:body===undefined?'GET':'POST',
    headers:{authorization:'Bearer '+token,'content-type':'application/json'},
    ...(body===undefined?{}:{body:JSON.stringify(body)})}),fixture.env);
}

test('squad creation requires a session and creates a leader membership', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const unauthorized=await worker.fetch(new Request('https://api.example/api/social/squad/create',{
    method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name:'Пепел'})
  }),{DB:{}});
  assert.equal(unauthorized.status,401);
  const fixture=makeSquadTestEnv({first:sql=>sql.includes('SELECT squad_id FROM player_squad_members')?null:
    sql.includes('INSERT INTO player_squads')?{id:7}:null});
  const created=await squadRequest(fixture,'/api/social/squad/create',{name:'Пепел'});
  assert.equal(created.status,201);
  assert.equal((await created.json()).squad.id,7);
  assert.ok(fixture.calls.some(call=>call.kind==='first'&&call.sql.includes('INSERT INTO player_squads')));
  assert.equal(fixture.calls.some(call=>call.kind==='run'&&call.sql.includes('INSERT INTO player_squad_members')),false,
    'leader membership is created by the migration trigger in the same statement');
});

test('squad creation rejects invalid names and existing membership', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const invalid=makeSquadTestEnv();
  const bad=await squadRequest(invalid,'/api/social/squad/create',{name:'x'});
  assert.equal(bad.status,400);
  const occupied=makeSquadTestEnv({first:sql=>sql.includes('SELECT squad_id FROM player_squad_members')?{squad_id:3}:null});
  const conflict=await squadRequest(occupied,'/api/social/squad/create',{name:'Новый отряд'});
  assert.equal(conflict.status,409);
  assert.equal((await conflict.json()).error,'already_in_squad');
});

test('squad invitations require a leader and an accepted friend', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const malformed=makeSquadTestEnv();
  const bad=await squadRequest(malformed,'/api/social/squad/invite',{publicId:'bad'});
  assert.equal(bad.status,400);
  const notLeader=makeSquadTestEnv({first:sql=>sql.includes('JOIN player_squad_members')?null:null});
  const denied=await squadRequest(notLeader,'/api/social/squad/invite',{publicId:'abcdef123456'});
  assert.equal(denied.status,403);
  const notFriend=makeSquadTestEnv({first:sql=>{
    if(sql.includes('JOIN player_squad_members'))return {id:9};
    if(sql.includes('SELECT telegram_id FROM players'))return {telegram_id:'777777'};
    if(sql.includes('FROM player_friends'))return null;
    return null;
  }});
  const friendDenied=await squadRequest(notFriend,'/api/social/squad/invite',{publicId:'abcdef123456'});
  assert.equal(friendDenied.status,403);
  assert.equal((await friendDenied.json()).error,'squad_invite_requires_friend');
});

test('squad leaders can resend declined and previously accepted invitations', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  let previousStatus='declined',insertCalls=0;
  const calls=[];
  const DB={prepare(sql){return {sql,values:[],bind(...values){this.values=values;return this;},
    async first(){
      calls.push({kind:'first',sql,values:this.values});
      if(sql.includes('SELECT player_id FROM sessions'))return {player_id:'424242'};
      if(sql.includes('JOIN player_squad_members'))return {id:9};
      if(sql.includes('SELECT telegram_id FROM players'))return {telegram_id:'777777'};
      if(sql.includes('FROM player_friends'))return {ok:1};
      if(sql.includes('SELECT COUNT(*) AS total FROM player_squad_members'))return {total:1};
      if(sql.includes('SELECT squad_id FROM player_squad_members WHERE player_id'))return null;
      return null;
    },
    async run(){
      calls.push({kind:'run',sql,values:this.values});
      if(sql.includes('INSERT INTO player_squad_invites')){
        insertCalls++;
        assert.match(sql,/ON CONFLICT\(squad_id,player_id\) DO UPDATE/);
        assert.match(sql,/WHERE player_squad_invites\.status<>'pending'/);
        if(previousStatus==='pending')return {meta:{changes:0}};
        previousStatus='pending';
        return {meta:{changes:1}};
      }
      return {meta:{changes:0}};
    }
  };}};
  const fixture={env:{DB}};
  const send=()=>squadRequest(fixture,'/api/social/squad/invite',{publicId:'abcdef123456'});

  const resentDeclined=await send();
  assert.equal(resentDeclined.status,201);
  assert.equal((await resentDeclined.json()).status,'pending');
  assert.equal(previousStatus,'pending');

  previousStatus='accepted'; // The former member has since left the squad.
  const resentAfterLeaving=await send();
  assert.equal(resentAfterLeaving.status,201);
  assert.equal(previousStatus,'pending');

  const duplicate=await send();
  assert.equal(duplicate.status,409);
  assert.equal((await duplicate.json()).error,'squad_invite_exists');
  assert.equal(insertCalls,3);
});

test('squad invitation can be declined only by its invited player', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const fixture=makeSquadTestEnv({first:sql=>sql.includes('FROM player_squad_invites i JOIN player_squads')?
    {squad_id:5,name:'Пепел'}:null});
  const declined=await squadRequest(fixture,'/api/social/squad/respond',{squadId:5,accept:false});
  assert.equal(declined.status,200);
  assert.equal((await declined.json()).status,'declined');
  assert.ok(fixture.calls.some(call=>call.kind==='run'&&call.sql.includes("status='declined'")));
});


test('players without a squad can still load and accept incoming invitations', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const invite={id:12,name:'Пепел',leader_id:'111111',public_id:'abcdef123456',username:'leader',first_name:'Командир'};
  const DB={prepare(sql){return {values:[],bind(...values){this.values=values;return this;},
    async first(){if(sql.includes('SELECT player_id FROM sessions'))return {player_id:'424242'};return null;},
    async all(){return {results:sql.includes('FROM player_squad_invites')?[invite]:[]};},
    async run(){return {meta:{changes:1}};}
  };}};
  const fixture={env:{DB}};
  const loaded=await squadRequest(fixture,'/api/social/squad');
  assert.equal(loaded.status,200);
  const data=await loaded.json();
  assert.equal(data.squad,null);
  assert.equal(data.invitations.length,1);
  assert.equal(data.invitations[0].id,12);
});


test('players cannot leave or disband a squad during an active shared expedition',async()=>{
  worker ||= (await import('../../workers/api/index.js')).default;
  const memberCalls=[];
  const memberDB={prepare(sql){return {sql,values:[],bind(...values){this.values=values;return this;},
    async first(){if(sql.includes('SELECT player_id FROM sessions'))return {player_id:'222222'};if(sql.includes('SELECT squad_id,role FROM player_squad_members'))return {squad_id:9,role:'member'};return null;},
    async run(){memberCalls.push({sql,values:this.values});return {meta:{changes:0}};}
  };}};
  const memberResponse=await squadRequest({env:{DB:memberDB}},'/api/social/squad/leave',{});
  assert.equal(memberResponse.status,409);
  assert.equal((await memberResponse.json()).error,'squad_assault_active');
  assert.match(memberCalls[0].sql,/NOT EXISTS \(SELECT 1 FROM squad_expeditions WHERE squad_id=\? AND status='active'\)/);

  const leaderBatches=[];
  const leaderDB={prepare(sql){return {sql,values:[],bind(...values){this.values=values;return this;},
    async first(){if(sql.includes('SELECT player_id FROM sessions'))return {player_id:'424242'};if(sql.includes('SELECT squad_id,role FROM player_squad_members'))return {squad_id:9,role:'leader'};return null;}
  };},async batch(statements){leaderBatches.push(statements);return statements.map(()=>({meta:{changes:0}}));}};
  const leaderResponse=await squadRequest({env:{DB:leaderDB}},'/api/social/squad/leave',{});
  assert.equal(leaderResponse.status,409);
  assert.equal((await leaderResponse.json()).error,'squad_assault_active');
  assert.equal(leaderBatches[0].length,3);
  assert.ok(leaderBatches[0].every(statement=>statement.sql.includes("status='active'")));
});

test('accepting a squad invitation inserts membership and closes the invite in one batch', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const calls=[];
  const DB={prepare(sql){return {sql,values:[],bind(...values){this.values=values;return this;},
    async first(){calls.push({kind:'first',sql,values:this.values});
      if(sql.includes('SELECT player_id FROM sessions'))return {player_id:'424242'};
      if(sql.includes('FROM player_squad_invites i JOIN player_squads'))return {squad_id:12,name:'Пепел'};
      if(sql.includes('SELECT squad_id FROM player_squad_members WHERE player_id'))return null;
      if(sql.includes('SELECT COUNT(*) AS total FROM player_squad_members'))return {total:1};
      return null;
    },
    async run(){return {meta:{changes:1}};}
  };},async batch(statements){calls.push({kind:'batch',statements});return [{meta:{changes:1}},{meta:{changes:1}}];}};
  const fixture={env:{DB}};
  const response=await squadRequest(fixture,'/api/social/squad/respond',{squadId:12,accept:true});
  assert.equal(response.status,200);
  assert.equal((await response.json()).status,'accepted');
  const batch=calls.find(call=>call.kind==='batch');
  assert.equal(batch.statements.length,2);
  assert.ok(batch.statements[0].sql.includes('INSERT INTO player_squad_members'));
  assert.match(batch.statements[0].sql,/NOT EXISTS \(SELECT 1 FROM squad_expeditions WHERE squad_id=\? AND status='active'\)/);
  assert.ok(batch.statements[1].sql.includes("status='accepted'"));
  assert.match(batch.statements[1].sql,/NOT EXISTS \(SELECT 1 FROM squad_expeditions WHERE squad_id=\? AND status='active'\)/);
});

test('squad invitation acceptance is rejected while a shared expedition is active',async()=>{
  worker ||= (await import('../../workers/api/index.js')).default;
  const calls=[];
  const DB={prepare(sql){return {sql,values:[],bind(...values){this.values=values;return this;},
    async first(){if(sql.includes('SELECT player_id FROM sessions'))return {player_id:'424242'};if(sql.includes('FROM player_squad_invites i JOIN player_squads'))return {squad_id:12,name:'Пепел'};if(sql.includes('SELECT COUNT(*) AS total FROM player_squad_members'))return {total:1};return null;}
  };},async batch(statements){calls.push(statements);return [{meta:{changes:0}},{meta:{changes:0}}];}};
  const response=await squadRequest({env:{DB}},'/api/social/squad/respond',{squadId:12,accept:true});
  assert.equal(response.status,409);
  assert.equal((await response.json()).error,'squad_join_conflict');
  assert.match(calls[0][0].sql,/squad_expeditions WHERE squad_id=\? AND status='active'/);
});


function makeSquadAssaultFixture({playerId='424242',membership={id:9,leader_id:'424242',role:'leader'},members=null,run=null,previousAction=null}={}){
  const calls=[];
  const memberRows=members||[
    {player_id:'424242',public_id:'aaaaaaaaaaaa',first_name:'Лидер',updated_at:Math.floor(Date.now()/1000),status:'active',contribution:0,member_state_json:JSON.stringify({energy:6,playerStatuses:{}}),snapshot_json:JSON.stringify({health:100,level:5,xp:0,credits:100,skillPoints:0,playerClass:'soldier',inventory:{},artifacts:[{uid:'core-1',rarity:'legendary'}],equippedArtifact:'core-1'}),revision:1,schema_version:1},
    {player_id:'222222',public_id:'bbbbbbbbbbbb',first_name:'Союзник',updated_at:Math.floor(Date.now()/1000),status:'active',contribution:0,member_state_json:JSON.stringify({energy:6,playerStatuses:{}}),snapshot_json:JSON.stringify({health:100,level:3,xp:0,credits:50,skillPoints:0,playerClass:'scout',inventory:{},artifacts:[]}),revision:4,schema_version:1}
  ];
  const activeRun=run||{id:'squad-run-0001',squad_id:9,leader_id:'424242',region_id:'station',task_index:0,stage_type:'combat',event_json:null,combat_json:JSON.stringify({name:'Тестовый мародёр',hp:1,maxHp:1,attack:1,baseAttack:1,agility:1,skill:'ambush',rarity:'common',energy:6,maxEnergy:6,turns:0,enemyStatuses:{},defeated:false,lost:false}),action_seq:0,last_action_id:null,last_action_player_id:null,last_result_json:null,status:'active'};
  const DB={
    prepare(sql){return {sql,values:[],bind(...values){this.values=values;return this;},
      async first(){
        calls.push({kind:'first',sql,values:this.values});
        if(sql.includes('SELECT player_id FROM sessions'))return {player_id:playerId};
        if(sql.includes('SELECT s.id,s.leader_id,m.role FROM player_squad_members'))return membership;
        if(sql.includes('INSERT INTO squad_expeditions'))return {id:'squad-run-0001'};
        if(sql.includes('SELECT id,squad_id,region_id,task_index,combat_json,event_json,stage_type,action_seq,last_action_id,last_action_player_id,last_result_json,status FROM squad_expeditions'))return activeRun;
        if(sql.includes('SELECT id,squad_id,leader_id,region_id,task_index,action_seq,stage_type,status FROM squad_expeditions'))return activeRun;
        if(sql.includes('SELECT id,squad_id,region_id,task_index,event_json,stage_type,action_seq,status FROM squad_expeditions'))return activeRun;
        if(sql.includes('FROM squad_expedition_actions WHERE action_id'))return previousAction;
        if(sql.includes('SELECT squad_id FROM player_squad_members WHERE player_id'))return {squad_id:9};
        if(sql.includes('SELECT id,squad_id,region_id,task_index,combat_json,event_json,stage_type,action_seq,status,created_at,updated_at,finished_at FROM squad_expeditions'))return activeRun;
        return null;
      },
      async all(){
        calls.push({kind:'all',sql,values:this.values});
        if(sql.includes('SELECT sm.player_id,ps.snapshot_json,p.updated_at FROM player_squad_members'))return {results:memberRows.map(row=>({player_id:row.player_id,snapshot_json:row.snapshot_json,updated_at:row.updated_at}))};
        if(sql.includes('SELECT m.player_id,m.member_state_json,m.status,m.contribution,s.snapshot_json,s.revision,s.schema_version,p.public_id,p.first_name FROM squad_expedition_members'))return {results:memberRows};
        if(sql.includes('SELECT s.snapshot_json FROM squad_expedition_members m JOIN player_saves s'))return {results:memberRows.map(row=>({snapshot_json:row.snapshot_json}))};
        if(sql.includes('SELECT m.player_id,m.member_state_json,m.status,m.contribution,p.public_id,p.username,p.first_name,p.updated_at,s.snapshot_json FROM squad_expedition_members'))return {results:memberRows};
        return {results:[]};
      },
      async run(){calls.push({kind:'run',sql,values:this.values});return {meta:{changes:1}};}
    };},
    async batch(statements){calls.push({kind:'batch',statements});return statements.map(()=>({meta:{changes:1}}));}
  };
  return {env:{DB},calls,memberRows,activeRun};
}

test('squad assault start is leader-only and enrolls the whole squad through one D1 insert',async()=>{
  worker ||= (await import('../../workers/api/index.js')).default;
  const fixture=makeSquadAssaultFixture();
  const started=await squadRequest(fixture,'/api/social/squad/assault/start',{regionId:'station',taskIndex:0});
  assert.equal(started.status,201);
  const payload=await started.json();
  assert.equal(payload.assault.members,2);
  assert.equal(payload.assault.status,'active');
  const insert=fixture.calls.find(call=>call.kind==='first'&&call.sql.includes('INSERT INTO squad_expeditions'));
  assert.ok(insert);
  assert.match(insert.sql,/JOIN expedition_runs er ON er.player_id=sm.player_id/);
  assert.match(insert.sql,/json_extract\(ps.snapshot_json/);
  assert.match(insert.sql,/SELECT COUNT\(\*\) FROM player_squad_members WHERE squad_id=\?\)\=\?/);
  const notLeader=makeSquadAssaultFixture({membership:{id:9,leader_id:'111111',role:'member'}});
  const denied=await squadRequest(notLeader,'/api/social/squad/assault/start',{regionId:'station'});
  assert.equal(denied.status,403);
});

test('squad assault requires every member to be recently online before departure',async()=>{
  worker ||= (await import('../../workers/api/index.js')).default;
  const members=makeSquadAssaultFixture().memberRows.map(row=>({...row}));
  members[1].updated_at=Math.floor(Date.now()/1000)-91;
  const fixture=makeSquadAssaultFixture({members});
  const response=await squadRequest(fixture,'/api/social/squad/assault/start',{regionId:'station'});
  assert.equal(response.status,409);
  assert.equal((await response.json()).error,'squad_member_offline');
  assert.equal(fixture.calls.some(call=>call.sql?.includes('INSERT INTO squad_expeditions')),false);
});

test('squad assault rejects a member with zero health before creating the shared run',async()=>{
  worker ||= (await import('../../workers/api/index.js')).default;
  const fixture=makeSquadAssaultFixture({members:[
    {player_id:'424242',snapshot_json:JSON.stringify({health:100,level:1})},
    {player_id:'222222',snapshot_json:JSON.stringify({health:0,level:1})}
  ]});
  const response=await squadRequest(fixture,'/api/social/squad/assault/start',{regionId:'station'});
  assert.equal(response.status,409);
  assert.equal((await response.json()).error,'squad_member_unready');
  assert.equal(fixture.calls.some(call=>call.sql?.includes('INSERT INTO squad_expeditions')),false);
});

test('squad assault action shares victory XP and credits with every member and records an idempotency key',async()=>{
  worker ||= (await import('../../workers/api/index.js')).default;
  const fixture=makeSquadAssaultFixture();
  const response=await squadRequest(fixture,'/api/social/squad/assault/action',{
    runId:'squad-run-0001',actionId:'squad-action-0001',expectedSeq:0,action:'artifact'
  });
  assert.equal(response.status,200);
  const payload=await response.json();
  assert.equal(payload.status,'active');
  assert.equal(payload.stageType,'intermission');
  assert.ok(payload.reward.xpPerMember>0);
  assert.ok(payload.reward.creditsPerMember>0);
  assert.equal(payload.snapshot.xp,payload.reward.xpPerMember+payload.reward.actorBonusXp);
  assert.equal(payload.snapshot.credits,100+payload.reward.creditsPerMember+payload.reward.actorBonusCredits);
  assert.equal(payload.cloudSave.revision,2);
  const batch=fixture.calls.find(call=>call.kind==='batch');
  assert.equal(batch.statements.length,5,'run CAS, both player saves, member state and action receipt are atomic');
  assert.ok(batch.statements[0].sql.includes('UPDATE squad_expeditions'));
  assert.equal(batch.statements.filter(statement=>statement.sql.includes('UPDATE player_saves')).length,2);
  assert.ok(batch.statements.at(-1).sql.includes('INSERT INTO squad_expedition_actions'));
});

test('squad assault action rejects retreat and replays an earlier action receipt',async()=>{
  worker ||= (await import('../../workers/api/index.js')).default;
  const invalid=makeSquadAssaultFixture();
  const retreat=await squadRequest(invalid,'/api/social/squad/assault/action',{
    runId:'squad-run-0001',actionId:'squad-action-0002',expectedSeq:0,action:'flee'
  });
  assert.equal(retreat.status,400);
  const receipt={ok:true,status:'completed',actionSeq:4};
  const replay=makeSquadAssaultFixture({previousAction:{run_id:'squad-run-0001',player_id:'424242',result_json:JSON.stringify(receipt)}});
  const response=await squadRequest(replay,'/api/social/squad/assault/action',{
    runId:'squad-run-0001',actionId:'squad-action-0003',expectedSeq:0,action:'attack'
  });
  assert.equal(response.status,200);
  assert.equal((await response.json()).replayed,true);
});


test('squad members can load the shared assault state without exposing Telegram identifiers',async()=>{
  worker ||= (await import('../../workers/api/index.js')).default;
  const fixture=makeSquadAssaultFixture();
  const response=await squadRequest(fixture,'/api/social/squad/assault');
  assert.equal(response.status,200);
  const payload=await response.json();
  assert.equal(payload.assault.runId,'squad-run-0001');
  assert.equal(payload.assault.members.length,2);
  assert.equal(payload.assault.members[0].self,true);
  assert.equal(payload.assault.members[0].publicId,'aaaaaaaaaaaa');
  assert.equal(payload.assault.members[0].online,true);
  assert.equal(payload.assault.members[1].online,true);
  assert.equal(Object.prototype.hasOwnProperty.call(payload.assault.members[0],'player_id'),false);
});


test('squad leader advances a completed stage into a shared event with a durable action receipt',async()=>{
  worker ||= (await import('../../workers/api/index.js')).default;
  const run={...makeSquadAssaultFixture().activeRun,stage_type:'intermission',task_index:0,action_seq:2};
  const fixture=makeSquadAssaultFixture({run});
  const original=globalThis.crypto.getRandomValues;
  globalThis.crypto.getRandomValues=array=>{array.fill(0xffffffff);return array;};
  let response;
  try{response=await squadRequest(fixture,'/api/social/squad/assault/advance',{runId:'squad-run-0001',actionId:'squad-advance-0001',expectedSeq:2});}
  finally{globalThis.crypto.getRandomValues=original;}
  assert.equal(response.status,200);
  const payload=await response.json();
  assert.equal(payload.assault.stageType,'event');
  assert.equal(payload.assault.taskIndex,1);
  assert.ok(payload.assault.event.title);
  const batch=fixture.calls.find(call=>call.kind==='batch');
  assert.equal(batch.statements.length,2);
  assert.ok(batch.statements[0].sql.includes("stage_type=?"));
  assert.ok(batch.statements[1].sql.includes('INSERT INTO squad_expedition_actions'));
  const nonLeader=makeSquadAssaultFixture({playerId:'222222',run});
  const denied=await squadRequest(nonLeader,'/api/social/squad/assault/advance',{runId:'squad-run-0001',actionId:'squad-advance-0002',expectedSeq:2});
  assert.equal(denied.status,403);
});

test('shared squad event weights XP and credits by contribution while preserving a base share',async()=>{
  worker ||= (await import('../../workers/api/index.js')).default;
  const defaults=makeSquadAssaultFixture(),members=defaults.memberRows.map((row,index)=>({...row,contribution:index===0?90:10}));
  const run={...defaults.activeRun,stage_type:'event',event_json:JSON.stringify({rarity:'common',title:'Проверка находки'}),task_index:1,action_seq:3};
  const fixture=makeSquadAssaultFixture({run,members});
  const response=await squadRequest(fixture,'/api/social/squad/assault/event/resolve',{
    runId:'squad-run-0001',actionId:'squad-event-0001',expectedSeq:3,choiceId:'careful'
  });
  assert.equal(response.status,200);
  const payload=await response.json();
  assert.equal(payload.stageType,'intermission');
  assert.equal(payload.status,'active');
  assert.ok(payload.reward.xpPerMember>0);
  assert.ok(payload.reward.creditsPerMember>0);
  assert.deepEqual(payload.reward.shares.map(share=>share.contribution),[90,10]);
  assert.ok(payload.reward.shares[0].xp>payload.reward.shares[1].xp);
  assert.ok(payload.reward.shares[0].credits>payload.reward.shares[1].credits);
  assert.equal(payload.reward.shares.reduce((sum,share)=>sum+share.xp,0),payload.outcome.xp);
  assert.equal(payload.reward.shares.reduce((sum,share)=>sum+share.credits,0),payload.outcome.coins);
  assert.equal(payload.snapshot.xp,payload.reward.shares[0].xp);
  assert.equal(payload.snapshot.credits,100+payload.reward.shares[0].credits);
  const batch=fixture.calls.find(call=>call.kind==='batch');
  assert.equal(batch.statements.length,7);
  const saved=batch.statements.filter(statement=>statement.sql.includes('UPDATE player_saves'));
  assert.equal(JSON.parse(saved[1].values[0]).xp,payload.reward.shares[1].xp);
  assert.equal(JSON.parse(saved[1].values[0]).credits,50+payload.reward.shares[1].credits);
  assert.ok(batch.statements.some(statement=>statement.sql.includes('INSERT INTO world_region_history')));
  assert.ok(batch.statements.at(-1).sql.includes('INSERT INTO squad_expedition_actions'));
});

test('artifact equip endpoint is registered only once', () => {
  const source = require('node:fs').readFileSync(require('node:path').join(__dirname, '../../workers/api/index.js'), 'utf8');
  assert.equal((source.match(/url\.pathname\s*===?\s*["']\/api\/player\/artifact\/equip["']/g) || []).length, 1);
});

test('player save read requires authentication and returns the cloud snapshot contract', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const unauthorized = await worker.fetch(new Request('https://api.example/api/player/save'), { DB: {} });
  assert.equal(unauthorized.status, 401);
  assert.equal((await unauthorized.json()).error, 'unauthorized');

  const fixture = makePlayerEnv({
    schema_version: 1,
    revision: 7,
    updated_at: 1234,
    snapshot_json: JSON.stringify({ level: 9, credits: 321, inventory: { scrap: 8 } })
  });
  const response = await worker.fetch(new Request('https://api.example/api/player/save', {
    headers: { authorization: 'Bearer ' + fixture.token }
  }), fixture.env);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.schemaVersion, 1);
  assert.equal(result.revision, 7);
  assert.equal(result.updatedAt, 1234);
  assert.deepEqual(result.snapshot, { level: 9, credits: 321, inventory: { scrap: 8 } });
  assert.equal(fixture.calls.some(call => call.kind === 'run'), false, 'read endpoint must not mutate the cloud save');
});

test('site Worker proxies API paths to the online API service binding', async () => {
  const siteWorker = (await import('../../site/worker.mjs')).default;
  let apiCalls = 0, assetCalls = 0;
  const response = await siteWorker.fetch(new Request('https://vek-games-bot.kasstra666.workers.dev/api/health'), {
    API: { async fetch(request) { apiCalls++; assert.equal(new URL(request.url).pathname, '/api/health'); return Response.json({ ok: true, service: 'api' }); } },
    ASSETS: { async fetch() { assetCalls++; return new Response('asset'); } }
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, service: 'api' });
  assert.equal(apiCalls, 1);
  assert.equal(assetCalls, 0);
});

test('site Worker serves static requests through the assets binding', async () => {
  const siteWorker = (await import('../../site/worker.mjs')).default;
  const response = await siteWorker.fetch(new Request('https://vek-games-bot.kasstra666.workers.dev/'), {
    API: { async fetch() { throw new Error('API must not receive static requests'); } },
    ASSETS: { async fetch(request) { return new Response('index for ' + new URL(request.url).pathname); } }
  });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), 'index for /');
});

test('site Worker fails closed when the API service binding is unavailable', async () => {
  const siteWorker = (await import('../../site/worker.mjs')).default;
  const response = await siteWorker.fetch(new Request('https://vek-games-bot.kasstra666.workers.dev/api/player/me'), {
    ASSETS: { async fetch() { return new Response('asset'); } }
  });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, 'online_api_unavailable');
});

function makeTelegramAuthEnv() {
  const calls = [];
  const DB = {
    prepare(sql) {
      return {
        sql, values: [],
        bind(...values) { this.values = values; return this; },
        async run() { calls.push({ kind: 'run', sql: this.sql, values: this.values }); return { meta: { changes: 1 } }; },
        async first() { calls.push({ kind: 'first', sql: this.sql, values: this.values }); if (this.sql.includes('SELECT public_id FROM players')) return { public_id: 'abcdef123456' }; return null; }
      };
    }
  };
  return { env: { DB, BOT_TOKEN: '123456:TEST_BOT_TOKEN' }, calls };
}
async function signTelegramWidgetPayload(payload, botToken) {
  const checkString = Object.keys(payload).sort().map(key => key + '=' + String(payload[key])).join('\n');
  const secret = await webcrypto.subtle.digest('SHA-256', new TextEncoder().encode(botToken));
  const key = await webcrypto.subtle.importKey('raw', secret, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = await webcrypto.subtle.sign('HMAC', key, new TextEncoder().encode(checkString));
  return Buffer.from(signature).toString('hex');
}

test('Telegram browser login verifies signed widget data and creates a server session', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const fixture = makeTelegramAuthEnv();
  const payload = { id: 424242, first_name: 'Выживший', username: 'runner', auth_date: Math.floor(Date.now() / 1000) };
  payload.hash = await signTelegramWidgetPayload(payload, fixture.env.BOT_TOKEN);
  const response = await worker.fetch(new Request('https://api.example/api/auth/telegram-widget', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload)
  }), fixture.env);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.player.id, '424242');
  assert.equal(result.player.publicId, 'abcdef123456');
  assert.ok(result.token);
  assert.equal(fixture.calls.filter(call => call.kind === 'run' && call.sql.includes('INSERT INTO sessions')).length, 1);
  assert.ok(fixture.calls.some(call => call.kind === 'run' && call.sql.includes('DELETE FROM sessions WHERE expires_at<=?')), 'expired sessions are pruned at login');
  assert.notEqual(fixture.calls.find(call => call.sql.includes('INSERT INTO sessions')).values[0], result.token, 'only the token hash is stored');
});

test('Telegram browser login rejects tampered and expired widget payloads', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const fixture = makeTelegramAuthEnv();
  const tampered = { id: 424242, first_name: 'Выживший', auth_date: Math.floor(Date.now() / 1000), hash: '0'.repeat(64) };
  const badSignature = await worker.fetch(new Request('https://api.example/api/auth/telegram-widget', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(tampered)
  }), fixture.env);
  assert.equal(badSignature.status, 401);
  assert.equal(fixture.calls.length, 0);

  const expired = { id: 424242, first_name: 'Выживший', auth_date: Math.floor(Date.now() / 1000) - 601 };
  expired.hash = await signTelegramWidgetPayload(expired, fixture.env.BOT_TOKEN);
  const stale = await worker.fetch(new Request('https://api.example/api/auth/telegram-widget', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(expired)
  }), fixture.env);
  assert.equal(stale.status, 401);
  assert.equal((await stale.json()).error, 'telegram_auth_expired');
  assert.equal(fixture.calls.length, 0);
});

function makeSquadChatEnv({member=true,existing=[]}={}){
  const messages=existing.map(row=>({...row}));let nextId=messages.reduce((max,row)=>Math.max(max,Number(row.id)||0),0)+1;
  const calls=[];
  const DB={prepare(sql){return {sql,values:[],bind(...values){this.values=values;return this;},
    async first(){
      calls.push({kind:'first',sql,values:this.values});
      if(sql.includes('SELECT player_id FROM sessions'))return {player_id:'424242'};
      if(sql.includes('SELECT squad_id FROM player_squad_members WHERE player_id=?'))return member?{squad_id:7}:null;
      if(sql.includes('SELECT sm.squad_id,p.first_name,p.username FROM player_squad_members'))return member?{squad_id:7,first_name:'Путник',username:'traveler'}:null;
      if(sql.includes('SELECT id,player_id,message,created_at FROM squad_chat_messages WHERE action_id=?'))return messages.find(row=>row.action_id===this.values[0])||null;
      if(sql.includes('INSERT INTO squad_chat_messages')) {
        const [squad_id,player_id,display_name,message,action_id,created_at]=this.values;
        if(messages.some(row=>row.squad_id===squad_id&&row.player_id===player_id&&row.created_at>this.values[10]))return null;
        if(messages.filter(row=>row.squad_id===squad_id&&row.player_id===player_id&&row.created_at>this.values[12]).length>=20)return null;
        const row={id:nextId++,squad_id,player_id,display_name,message,action_id,created_at};messages.push(row);return {id:row.id};
      }
      return null;
    },
    async all(){calls.push({kind:'all',sql,values:this.values});return {results:messages.filter(row=>row.squad_id===7&&(!this.values[1]||row.id>this.values[1])).sort((a,b)=>a.id-b.id).slice(-50)};}
  };}};
  return {env:{DB},messages,calls};
}

test('squad chat requires membership and rejects invalid cursors and payloads',async()=>{
  worker ||= (await import('../../workers/api/index.js')).default;
  const outsider=makeSquadChatEnv({member:false});
  const denied=await squadRequest(outsider,'/api/social/squad/chat');
  assert.equal(denied.status,403);
  const fixture=makeSquadChatEnv();
  const invalidCursor=await squadRequest(fixture,'/api/social/squad/chat?after=-1');
  assert.equal(invalidCursor.status,400);
  const invalid=await squadRequest(fixture,'/api/social/squad/chat',{message:' ',actionId:'invalid'});
  assert.equal(invalid.status,400);
});

test('squad chat persists messages, returns them to members and replays action IDs once',async()=>{
  worker ||= (await import('../../workers/api/index.js')).default;
  const fixture=makeSquadChatEnv();let broadcasts=[];
  fixture.env.SQUAD_ROOMS={idFromName:id=>id,get:()=>({fetch:async request=>{broadcasts.push(await request.json());return new Response(null,{status:204});}})};
  const payload={message:'Проверка связи. Отряд, ответьте.',actionId:'squad-chat-action-0001'};
  const sent=await squadRequest(fixture,'/api/social/squad/chat',payload);
  assert.equal(sent.status,201);
  const sentBody=await sent.json();
  assert.equal(sentBody.message.message,payload.message);
  assert.equal(sentBody.message.displayName,'Путник');
  const replay=await squadRequest(fixture,'/api/social/squad/chat',payload);
  assert.equal(replay.status,200);
  assert.equal((await replay.json()).replayed,true);
  assert.equal(fixture.messages.length,1);
  assert.equal(broadcasts.length,1,'a persisted message is broadcast exactly once');
  assert.equal(broadcasts[0].message.message,payload.message);
  const history=await squadRequest(fixture,'/api/social/squad/chat');
  const historyBody=await history.json();
  assert.equal(historyBody.messages.length,1);
  assert.equal(historyBody.messages[0].self,true);
  assert.ok(!fixture.calls.find(call=>call.kind==='all')?.sql.includes('JOIN player_squad_members'),'history must not multiply each message by squad size');
  const conflict=await squadRequest(fixture,'/api/social/squad/chat',{...payload,message:'Подмена текста'});
  assert.equal(conflict.status,409);
});

test('squad chat enforces message length and per-player rate limits',async()=>{
  worker ||= (await import('../../workers/api/index.js')).default;
  const fixture=makeSquadChatEnv();
  const tooLong=await squadRequest(fixture,'/api/social/squad/chat',{message:'x'.repeat(501),actionId:'squad-chat-action-0002'});
  assert.equal(tooLong.status,400);
  const first=await squadRequest(fixture,'/api/social/squad/chat',{message:'Первое',actionId:'squad-chat-action-0003'});
  assert.equal(first.status,201);
  const second=await squadRequest(fixture,'/api/social/squad/chat',{message:'Слишком быстро',actionId:'squad-chat-action-0004'});
  assert.equal(second.status,429);
});


test('squad chat WebSocket tickets are short-lived, single-use and member-bound',async()=>{
  worker ||= (await import('../../workers/api/index.js')).default;
  let ticketRow=true,roomRequest=null;
  const fixture=makeSquadTestEnv({
    first:(sql,values)=>{
      if(sql.includes('SELECT sm.squad_id FROM player_squad_members'))return {squad_id:7};
      if(sql.includes('DELETE FROM squad_chat_tickets WHERE ticket_hash=?')){if(!ticketRow)return null;ticketRow=false;return {player_id:'424242',squad_id:7};}
      return null;
    }
  });
  fixture.env.ALLOWED_ORIGINS='https://game.example';
  fixture.env.SQUAD_ROOMS={idFromName:id=>id,get:id=>({fetch:async request=>{roomRequest=request;return new Response('accepted',{status:200});}})};
  const issued=await worker.fetch(new Request('https://api.example/api/social/squad/chat/ticket',{
    method:'POST',headers:{authorization:'Bearer squad-session-token','content-type':'application/json'},body:'{}'
  }),fixture.env);
  assert.equal(issued.status,200);
  const ticket=(await issued.json()).ticket;
  assert.ok(ticket.length>=32);
  const connected=await worker.fetch(new Request('https://api.example/api/social/squad/chat/socket?ticket='+encodeURIComponent(ticket),{
    headers:{origin:'https://game.example'}
  }),fixture.env);
  assert.equal(connected.status,200);
  assert.equal(roomRequest.headers.get('upgrade'),'websocket');
  assert.equal(roomRequest.headers.get('x-vek-player-id'),'424242');
  assert.equal(roomRequest.headers.get('x-vek-squad-id'),'7');
  const replay=await worker.fetch(new Request('https://api.example/api/social/squad/chat/socket?ticket='+encodeURIComponent(ticket)),fixture.env);
  assert.equal(replay.status,401);
});

test('squad Durable Object refuses non-WebSocket public room access',async()=>{
  const {SquadRoom}=await import('../../workers/api/index.js');
  const room=new SquadRoom({}, {DB:{}});
  const result=await room.fetch(new Request('https://room.internal/connect'));
  assert.equal(result.status,426);
});


test('retrying a craft after a lost response cannot consume materials or grant a second item', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const fixture=makeSkillEnv({inventory:{fabric:2,scrap:1},credits:100,log:[]},4);
  const send=()=>worker.fetch(new Request('https://api.example/api/player/craft',{
    method:'POST',headers:{authorization:'Bearer '+fixture.token,'content-type':'application/json'},
    body:JSON.stringify({recipeId:'cap',expectedRevision:4})
  }),fixture.env);
  const first=await send();
  assert.equal(first.status,200);
  const afterFirst=fixture.getSnapshot();
  const retry=await send();
  assert.equal(retry.status,409);
  assert.equal((await retry.json()).error,'cloud_save_conflict');
  assert.deepEqual(fixture.getSnapshot(),afterFirst);
  assert.equal(fixture.getRevision(),5);
});

test('retrying a shop purchase with the old revision after a lost response cannot charge twice', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const hour=Math.floor(Date.now()/3600000);
  const stock=[["helmet",45],["chest",100],["pants",55],["boots",85],["gloves",60],["backpack",140],["medkit",25],["bandage",14],["cell",35],["fabric",12],["scrap",10],["circuit",45],["cap",30],["vest",55],["cargo",42],["trackers",48],["grips",52],["fieldpack",75]]
    .map(([id,price],i)=>({id,price,rank:((hour*9301+i*49297+233280)%233280)})).sort((a,b)=>a.rank-b.rank).slice(0,12);
  const item=stock[0],fixture=makeSkillEnv({credits:500,inventory:{},shopHour:hour,shopPurchases:{}},2);
  const send=()=>worker.fetch(new Request('https://api.example/api/player/shop/buy',{
    method:'POST',headers:{authorization:'Bearer '+fixture.token,'content-type':'application/json'},
    body:JSON.stringify({itemId:item.id,expectedRevision:2})
  }),fixture.env);
  const first=await send();
  assert.equal(first.status,200);
  const afterFirst=fixture.getSnapshot();
  const retry=await send();
  assert.equal(retry.status,409);
  assert.equal((await retry.json()).error,'cloud_save_conflict');
  assert.deepEqual(fixture.getSnapshot(),afterFirst);
  assert.equal(fixture.getRevision(),3);
});


test('world presence heartbeat requires an authenticated player and updates activity without touching the save', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const calls=[];
  const DB={prepare(sql){return {values:[],bind(...values){this.values=values;return this;},
    async first(){
      calls.push({kind:'first',sql,values:this.values});
      if(sql.includes('SELECT player_id FROM sessions'))return {player_id:'424242'};
      if(sql.includes('SELECT COUNT(*) AS online_count'))return {online_count:3};
      return null;
    },
    async run(){calls.push({kind:'run',sql,values:this.values});return {meta:{changes:1}};}
  };}};
  const response=await worker.fetch(new Request('https://api.example/api/world/presence',{
    method:'POST',headers:{authorization:'Bearer test-session-token','content-type':'application/json'},body:'{}'
  }),{DB});
  assert.equal(response.status,200);
  const result=await response.json();
  assert.equal(result.ok,true);
  assert.equal(result.onlineCount,3);
  const update=calls.find(call=>call.kind==='run'&&call.sql.includes('UPDATE players SET updated_at'));
  assert.ok(update,'heartbeat should update the authenticated player activity timestamp');
  assert.equal(update.values[2],'424242');
  assert.equal(calls.some(call=>call.sql.includes('player_saves')),false,'presence must not read or mutate player saves');
});

test('world presence heartbeat rejects unauthenticated requests', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const calls=[];
  const DB={prepare(sql){return {bind(){return this;},async first(){calls.push(sql);return null;},async run(){calls.push(sql);return {meta:{changes:0}};}};}};
  const response=await worker.fetch(new Request('https://api.example/api/world/presence',{
    method:'POST',headers:{'content-type':'application/json'},body:'{}'
  }),{DB});
  assert.equal(response.status,401);
  assert.equal((await response.json()).error,'unauthorized');
  assert.equal(calls.some(sql=>sql.includes('UPDATE players')),false);
});


test('world presence heartbeat requires an authenticated player and never touches player saves', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const calls=[];
  const DB={prepare(sql){return {values:[],bind(...values){this.values=values;return this;},
    async first(){
      calls.push({kind:'first',sql,values:this.values});
      if(sql.includes('SELECT player_id FROM sessions'))return {player_id:'424242'};
      if(sql.includes('SELECT COUNT(*) AS online_count'))return {online_count:3};
      return null;
    },
    async run(){calls.push({kind:'run',sql,values:this.values});return {meta:{changes:1}};}
  };}};
  const response=await worker.fetch(new Request('https://api.example/api/world/presence',{
    method:'POST',headers:{authorization:'Bearer test-session-token','content-type':'application/json'},body:'{}'
  }),{DB});
  assert.equal(response.status,200);
  const result=await response.json();
  assert.equal(result.ok,true);
  assert.equal(result.onlineCount,3);
  const update=calls.find(call=>call.kind==='run'&&call.sql.includes('UPDATE players SET updated_at'));
  assert.ok(update,'heartbeat should update the authenticated player activity timestamp');
  assert.equal(update.values[2],'424242');
  assert.equal(calls.some(call=>call.sql.includes('player_saves')),false);
});

test('world presence heartbeat rejects unauthenticated requests without updating activity', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const calls=[];
  const DB={prepare(sql){return {bind(){return this;},async first(){calls.push(sql);return null;},async run(){calls.push(sql);return {meta:{changes:0}};}};}};
  const response=await worker.fetch(new Request('https://api.example/api/world/presence',{
    method:'POST',headers:{'content-type':'application/json'},body:'{}'
  }),{DB});
  assert.equal(response.status,401);
  assert.equal((await response.json()).error,'unauthorized');
  assert.equal(calls.some(sql=>sql.includes('UPDATE players')),false);
});


test('social overview exposes online status only for accepted friends', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const now=Math.floor(Date.now()/1000);
  const friendRows=[
    {public_id:'friendonline1',username:'north',first_name:'Север',updated_at:now-40,snapshot_json:JSON.stringify({level:8,playerClass:'scout'})},
    {public_id:'friendoffline',username:'south',first_name:'Юг',updated_at:now-300,snapshot_json:JSON.stringify({level:3,playerClass:'medic'})}
  ];
  const DB={prepare(sql){return {values:[],bind(...values){this.values=values;return this;},
    async first(){if(sql.includes('SELECT player_id FROM sessions'))return {player_id:'424242'};if(sql.includes('SELECT public_id FROM players'))return {public_id:'selfcode12345'};return null;},
    async all(){if(sql.includes("f.status = 'accepted'"))return {results:friendRows};if(sql.includes("f.status = 'pending' AND f.requested_by <> ?"))return {results:[]};if(sql.includes("f.status = 'pending' AND f.requested_by = ?"))return {results:[]};return {results:[]};}
  };}};
  const response=await worker.fetch(new Request('https://api.example/api/social/overview',{headers:{authorization:'Bearer social-presence-token'}}),{DB});
  assert.equal(response.status,200);
  const data=await response.json();
  assert.deepEqual(data.friends.map(friend=>friend.online),[true,false]);
  assert.equal('lastSeenAt' in data.friends[0],false);
});

test('squad roster reports online state without precise last-seen timestamps', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const now=Math.floor(Date.now()/1000);
  const rows=[
    {public_id:'leaderpublic1',username:'leader',first_name:'Командир',updated_at:now-10,role:'leader',snapshot_json:JSON.stringify({level:12,playerClass:'soldier'})},
    {public_id:'memberpublic2',username:'member',first_name:'Разведчик',updated_at:now-240,role:'member',snapshot_json:JSON.stringify({level:6,playerClass:'scout'})}
  ];
  const DB={prepare(sql){return {values:[],bind(...values){this.values=values;return this;},
    async first(){if(sql.includes('SELECT player_id FROM sessions'))return {player_id:'424242'};if(sql.includes('FROM player_squad_members m JOIN player_squads'))return {id:9,name:'Пепел',leader_id:'424242',created_at:now,role:'leader'};return null;},
    async all(){if(sql.includes('FROM player_squad_invites'))return {results:[]};if(sql.includes('FROM player_squad_members m JOIN players'))return {results:rows};return {results:[]};}
  };}};
  const response=await worker.fetch(new Request('https://api.example/api/social/squad',{headers:{authorization:'Bearer squad-session-token'}}),{DB});
  assert.equal(response.status,200);
  const data=await response.json();
  assert.deepEqual(data.squad.members.map(member=>member.online),[true,false]);
  assert.equal('lastSeenAt' in data.squad.members[0],false);
});


test('post-campaign regional boss hunt is authorized only by server directive progress', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const snapshot={credits:100,xp:0,level:1,health:100,playerClass:'scout',skills:{},inventory:{},equipment:{},artifacts:[],
    story:{completed:true},worldOps:{contracts:{station:{runs:2,bossDone:false,cycle:0},market:{runs:0,bossDone:false,cycle:0},park:{runs:0,bossDone:false,cycle:0},factory:{runs:0,bossDone:false,cycle:0}}}};
  let inserted=null;
  const DB={prepare(sql){return {values:[],bind(...values){this.values=values;return this;},
    async first(){if(sql.includes('SELECT player_id FROM sessions'))return {player_id:'424242'};if(sql.includes('SELECT snapshot_json FROM player_saves'))return {snapshot_json:JSON.stringify(snapshot)};return null;},
    async run(){if(sql.includes('INSERT INTO expedition_runs'))inserted=this.values;return {meta:{changes:1}};}
  };}};
  const response=await worker.fetch(new Request('https://api.example/api/expeditions/start',{
    method:'POST',headers:{authorization:'Bearer world-hunt-token','content-type':'application/json'},
    body:JSON.stringify({regionId:'station',taskIndex:0,worldBoss:true})
  }),{DB});
  assert.equal(response.status,201);
  const result=await response.json();
  assert.equal(result.enemy.boss,true);
  assert.equal(result.enemy.worldBoss,true);
  assert.ok(inserted,'authorized world boss expedition must be persisted');
  const deniedSnapshot={...snapshot,worldOps:{contracts:{...snapshot.worldOps.contracts,station:{runs:1,bossDone:false,cycle:0}}}};
  const deniedDB={prepare(sql){return {values:[],bind(...values){this.values=values;return this;},
    async first(){if(sql.includes('SELECT player_id FROM sessions'))return {player_id:'424242'};if(sql.includes('SELECT snapshot_json FROM player_saves'))return {snapshot_json:JSON.stringify(deniedSnapshot)};return null;},
    async run(){if(sql.includes('INSERT INTO expedition_runs'))throw new Error('a locked world boss must not create an expedition');return {meta:{changes:0}};}
  };}};
  const denied=await worker.fetch(new Request('https://api.example/api/expeditions/start',{
    method:'POST',headers:{authorization:'Bearer world-hunt-token','content-type':'application/json'},
    body:JSON.stringify({regionId:'station',taskIndex:0,worldBoss:true})
  }),{DB:deniedDB});
  assert.equal(denied.status,409);
  assert.equal((await denied.json()).error,'world_contract_boss_unavailable');
});

test('post-campaign directive reward is claimed once with a revision-guarded server save', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  let stored={credits:100,xp:0,level:1,health:100,inventory:{},story:{completed:true},
    worldOps:{contracts:{station:{runs:2,bossDone:true,cycle:0},market:{runs:0,bossDone:false,cycle:0},park:{runs:0,bossDone:false,cycle:0},factory:{runs:0,bossDone:false,cycle:0}}}};
  let revision=4;
  const DB={prepare(sql){return {values:[],bind(...values){this.values=values;return this;},
    async first(){if(sql.includes('SELECT player_id FROM sessions'))return {player_id:'424242'};if(sql.includes('SELECT schema_version,revision,snapshot_json FROM player_saves'))return {schema_version:1,revision,snapshot_json:JSON.stringify(stored)};return null;},
    async run(){if(sql.includes('UPDATE player_saves')){if(this.values[3]!==revision)return {meta:{changes:0}};stored=JSON.parse(this.values[0]);revision++;}return {meta:{changes:1}};}
  };}};
  const send=expectedRevision=>worker.fetch(new Request('https://api.example/api/world/contracts/claim',{
    method:'POST',headers:{authorization:'Bearer world-claim-token','content-type':'application/json'},
    body:JSON.stringify({regionId:'station',expectedRevision})
  }),{DB});
  const first=await send(4);
  assert.equal(first.status,200);
  const result=await first.json();
  assert.equal(result.reward.coins,150);
  assert.equal(result.reward.xp,95);
  assert.equal(result.snapshot.inventory.signalCrystal,1);
  assert.deepEqual(result.snapshot.worldOps.contracts.station,{runs:0,bossDone:false,cycle:1});
  assert.equal(revision,5);
  const retry=await send(4);
  assert.equal(retry.status,409);
  assert.equal((await retry.json()).error,'cloud_save_conflict');
  assert.equal(stored.inventory.signalCrystal,1);
  assert.equal(revision,5);
});


test('squad assault requires every member to be recently online before departure',async()=>{
  worker ||= (await import('../../workers/api/index.js')).default;
  const members=makeSquadAssaultFixture().memberRows.map(row=>({...row}));
  members[1].updated_at=Math.floor(Date.now()/1000)-91;
  const fixture=makeSquadAssaultFixture({members});
  const response=await squadRequest(fixture,'/api/social/squad/assault/start',{regionId:'station'});
  assert.equal(response.status,409);
  assert.equal((await response.json()).error,'squad_member_offline');
  assert.equal(fixture.calls.some(call=>call.sql?.includes('INSERT INTO squad_expeditions')),false);
});


test('player progression mutations are rejected while an expedition activity lock is held',async()=>{
  worker ||= (await import('../../workers/api/index.js')).default;
  const calls=[];
  const snapshot={skillPoints:2,skills:{},level:1,health:100};
  const DB={prepare(sql){return {values:[],bind(...values){this.values=values;return this;},
    async first(){
      calls.push({kind:'first',sql,values:this.values});
      if(sql.includes('SELECT player_id FROM sessions'))return {player_id:'424242'};
      if(sql.includes('SELECT snapshot_json, revision FROM player_saves'))return {snapshot_json:JSON.stringify(snapshot),revision:1};
      if(sql.includes('SELECT activity_type FROM player_activity_locks'))return {activity_type:'solo'};
      return null;
    },
    async run(){calls.push({kind:'run',sql,values:this.values});return {meta:{changes:1}};}
  };}};
  const response=await worker.fetch(new Request('https://api.example/api/player/skills/upgrade',{
    method:'POST',headers:{authorization:'Bearer locked-player-token','content-type':'application/json'},
    body:JSON.stringify({skillId:'power',expectedRevision:1})
  }),{DB});
  assert.equal(response.status,409);
  assert.equal((await response.json()).error,'player_in_expedition');
  assert.equal(calls.some(call=>call.kind==='run'&&call.sql.includes('UPDATE player_saves')),false);
});

test('development login endpoint is absent unless the dedicated dev Worker flag is enabled', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const fixture = makePlayerEnv();
  const response = await worker.fetch(new Request('https://api.example/api/auth/dev', {
    method: 'POST',
    headers: { origin: 'https://vek-games-dev.kasstra666.workers.dev', 'content-type': 'application/json' },
    body: '{}'
  }), fixture.env);
  assert.equal(response.status, 404);
  assert.equal((await response.json()).error, 'not_found');
});

test('development login requires the exact isolated dev origin and creates a server session', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const fixture = makePlayerEnv();
  fixture.env.DEV_MODE = 'true';
  fixture.env.DEV_ORIGIN = 'https://vek-games-dev.kasstra666.workers.dev';
  const denied = await worker.fetch(new Request('https://api.example/api/auth/dev', {
    method: 'POST',
    headers: { origin: 'https://vek-games-bot.kasstra666.workers.dev', 'content-type': 'application/json' },
    body: '{}'
  }), fixture.env);
  assert.equal(denied.status, 403);

  const developerId = '11111111-1111-4111-8111-111111111111';
  const allowed = await worker.fetch(new Request('https://api.example/api/auth/dev', {
    method: 'POST',
    headers: { origin: fixture.env.DEV_ORIGIN, 'content-type': 'application/json' },
    body: JSON.stringify({ developerId })
  }), fixture.env);
  assert.equal(allowed.status, 200);
  const payload = await allowed.json();
  assert.equal(payload.ok, true);
  assert.equal(payload.player.id, 'dev-11111111111141118111111111111111');
  assert.ok(payload.token);
  assert.ok(fixture.calls.some(call => call.kind === 'run' && call.sql.includes('INSERT INTO players')));
  assert.ok(fixture.calls.some(call => call.kind === 'run' && call.sql.includes('INSERT INTO sessions')));
});

test('server XP grants milestone skill points through level 20', async () => {
  const { addServerXp } = await import('../../workers/api/index.js');
  const milestones = [
    { level: 5, points: 5 },
    { level: 10, points: 12 },
    { level: 15, points: 18 },
    { level: 20, points: 25 }
  ];

  for (const milestone of milestones) {
    const snapshot = { level: 1, xp: 0, skillPoints: 0 };
    const gained = addServerXp(snapshot, (milestone.level - 1) * 100);
    assert.equal(gained, milestone.level - 1);
    assert.equal(snapshot.level, milestone.level);
    assert.equal(snapshot.xp, 0);
    assert.equal(snapshot.skillPoints, milestone.points);
  }
});

test('server XP handles multi-level rewards and awards exactly 136 skill points by level 100', async () => {
  const { addServerXp } = await import('../../workers/api/index.js');
  const snapshot = { level: 1, xp: 0, skillPoints: 0 };
  assert.equal(addServerXp(snapshot, 9900), 99);
  assert.equal(snapshot.level, 100);
  assert.equal(snapshot.xp, 0);
  assert.equal(snapshot.skillPoints, 136);
});

test('server XP applies the level-100 bonus once and clamps excess XP', async () => {
  const { addServerXp } = await import('../../workers/api/index.js');
  const snapshot = { level: 99, xp: 50, skillPoints: 7 };
  assert.equal(addServerXp(snapshot, 500), 1);
  assert.equal(snapshot.level, 100);
  assert.equal(snapshot.xp, 99);
  assert.equal(snapshot.skillPoints, 17);

  assert.equal(addServerXp(snapshot, 10000), 0);
  assert.equal(snapshot.level, 100);
  assert.equal(snapshot.xp, 99);
  assert.equal(snapshot.skillPoints, 17);
});

test('server applies the exact combat bonuses for all regional crafted gear', async () => {
  const { combatPlayerStats } = await import('../../workers/api/index.js');
  const baseline = combatPlayerStats({ playerClass:'scout', equipment:{} });
  const cases = [
    { itemId:'echo_visor', slot:'head', bonus:{ defense:5, agility:2 } },
    { itemId:'neon_carapace', slot:'body', bonus:{ defense:8, health:8, strength:2 } },
    { itemId:'bio_frame', slot:'back', bonus:{ health:22, agility:4 } },
    { itemId:'omega_grips', slot:'hands', bonus:{ defense:13, strength:5 } }
  ];

  for (const item of cases) {
    const actual = combatPlayerStats({ playerClass:'scout', equipment:{ [item.slot]:item.itemId } });
    for (const [stat,amount] of Object.entries(item.bonus)) {
      assert.equal(actual[stat]-baseline[stat],amount, item.itemId+' should apply '+stat+' bonus');
    }
  }
});

test('successful dodge clears a pending special-attack status before the next enemy turn', async () => {
  const { resolveServerCombatAction } = await import('../../workers/api/index.js');
  const snapshot={health:100,level:1,playerClass:'scout',skills:{},equipment:{},inventory:{},artifacts:[]};
  const combat={name:'Заражённый охотник',hp:50,maxHp:50,attack:8,baseAttack:8,agility:1,skill:'mutant_slam',
    energy:6,maxEnergy:6,turns:2,enemyStatuses:{},playerStatuses:{},pendingPlayerStatus:null,guaranteedDodge:true};
  const originalRandom=Math.random;
  Math.random=()=>0.99;
  try {
    const result=resolveServerCombatAction(snapshot,combat,'attack','park');
    assert.equal(result.ok,true);
    assert.match(result.notice,/Уклонение от атаки/);
    assert.equal(result.combat.pendingPlayerStatus,null);
    assert.equal(result.combat.playerStatuses.bleed,undefined);
  } finally { Math.random=originalRandom; }
});


test('maps only successful gameplay mutations to stable PostHog events', async () => {
  const { posthogEventName } = await import('../../workers/api/index.js');
  assert.equal(posthogEventName(new Request('https://api.example/api/expeditions/start', { method: 'POST' }), 200), 'vek_expedition_started');
  assert.equal(posthogEventName(new Request('https://api.example/api/expeditions/action', { method: 'POST' }), 409), 'vek_api_conflict');
  assert.equal(posthogEventName(new Request('https://api.example/api/player/save'), 200), null);
  assert.equal(posthogEventName(new Request('https://api.example/api/expeditions/start'), 200), null);
  assert.equal(posthogEventName(new Request('https://api.example/api/expeditions/start', { method: 'POST' }), 500), 'vek_api_error');
});

test('sends privacy-safe server events with browser session context', async () => {
  const { capturePostHogEvent } = await import('../../workers/api/index.js');
  const originalFetch = globalThis.fetch;
  let sent;
  globalThis.fetch = async (url, options) => {
    sent = { url: String(url), payload: JSON.parse(options.body) };
    return new Response('{}', { status: 200 });
  };
  try {
    await capturePostHogEvent(
      { POSTHOG_PROJECT_TOKEN: 'phc_test_project_token', POSTHOG_API_HOST: 'https://us.i.posthog.com', DEV_MODE: 'true' },
      new Request('https://api.example/api/expeditions/start', {
        method: 'POST',
        headers: { 'x-posthog-distinct-id': 'anon-12345678', 'x-posthog-session-id': 'session-12345678' }
      }),
      'vek_expedition_started',
      200
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(sent.url, 'https://us.i.posthog.com/capture/');
  assert.equal(sent.payload.api_key, 'phc_test_project_token');
  assert.equal(sent.payload.event, 'vek_expedition_started');
  assert.equal(sent.payload.properties.distinct_id, 'anon-12345678');
  assert.equal(sent.payload.properties.$session_id, 'session-12345678');
  assert.equal(sent.payload.properties.environment, 'development');
  assert.equal(sent.payload.properties.route, '/api/expeditions/start');
  assert.equal(sent.payload.properties.http_status, 200);
  assert.equal(sent.payload.properties.$process_person_profile, false);
  assert.equal(Object.hasOwn(sent.payload.properties, 'telegram_id'), false);
});

test('does not send server events without a browser identity or project configuration', async () => {
  const { capturePostHogEvent } = await import('../../workers/api/index.js');
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; return new Response('{}'); };
  try {
    await capturePostHogEvent(
      { POSTHOG_PROJECT_TOKEN: 'phc_test_project_token', POSTHOG_API_HOST: 'https://us.i.posthog.com' },
      new Request('https://api.example/api/expeditions/start', { method: 'POST' }),
      'vek_expedition_started'
    );
    await capturePostHogEvent(
      {},
      new Request('https://api.example/api/expeditions/start', {
        method: 'POST', headers: { 'x-posthog-distinct-id': 'anon-12345678' }
      }),
      'vek_expedition_started'
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(calls, 0);
});


test('developer site serves PostHog bootstrap only for the configured HTTPS project host', async () => {
  const siteWorker = (await import('../../site/worker.mjs')).default;
  const response = await siteWorker.fetch(
    new Request('https://vek-games-dev.kasstra666.workers.dev/posthog.js'),
    { POSTHOG_PROJECT_TOKEN: 'phc_test_project_token', POSTHOG_API_HOST: 'https://us.i.posthog.com' }
  );
  const script = await response.text();
  assert.equal(response.status, 200);
  assert.ok(script.includes('posthog.init('));
  assert.ok(script.includes('https://us.i.posthog.com'));
  assert.ok(script.includes('capture_pageview: true'));
  assert.ok(script.includes('autocapture: true'));
});
