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
          if (this.sql.includes('SELECT schema_version, revision, updated_at, snapshot_json FROM player_saves')) return save;
          return null;
        },
        async run() {
          calls.push({ kind: 'run', sql: this.sql, values: this.values });
          if (this.sql.includes('INSERT OR IGNORE INTO player_saves') && !save) save = { schema_version: 1, revision: 1, updated_at: this.values[2], snapshot_json: this.values[1] };
          return { meta: { changes: 1 } };
        }
      };
      return statement;
    }
  };
  return { env: { DB }, calls, token, getSave: () => save };
}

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
  assert.equal(result.cloudSave.revision, 8);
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


function makeSkillEnv({ snapshot = { skillPoints: 2, skills: {} }, revision = 4 } = {}) {
  const token = 'test-session-token', calls = [];
  let saved = { snapshot_json: JSON.stringify(snapshot), revision, schema_version: 1 };
  const DB = {
    prepare(sql) {
      const statement = { sql, values: [], bind(...values) { this.values = values; return this; },
        async first() {
          calls.push({ kind: 'first', sql: this.sql, values: this.values });
          if (this.sql.includes('SELECT player_id FROM sessions')) return { player_id: '424242' };
          if (this.sql.includes('SELECT snapshot_json, revision FROM player_saves')) return { ...saved };
          return null;
        },
        async run() {
          calls.push({ kind: 'run', sql: this.sql, values: this.values });
          if (this.sql.includes('UPDATE player_saves SET snapshot_json')) {
            if (Number(this.values[3]) !== Number(saved.revision)) return { meta: { changes: 0 } };
            saved = { ...saved, snapshot_json: this.values[0], revision: saved.revision + 1, updated_at: this.values[1] };
            return { meta: { changes: 1 } };
          }
          return { meta: { changes: 1 } };
        }
      };
      return statement;
    }
  };
  return { env: { DB }, token, calls, getSave: () => saved };
}
async function upgradeSkill(fixture, body) {
  worker ||= (await import('../../workers/api/index.js')).default;
  return worker.fetch(new Request('https://api.example/api/player/skill/upgrade', {
    method: 'POST', headers: { authorization: 'Bearer ' + fixture.token, 'content-type': 'application/json' },
    body: JSON.stringify(body)
  }), fixture.env);
}

test('server skill upgrade deducts points and advances the cloud revision', async () => {
  const fixture = makeSkillEnv();
  const response = await upgradeSkill(fixture, { skillId: 'power', expectedRevision: 4 });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.snapshot.skills.power, 1);
  assert.equal(result.snapshot.skillPoints, 1);
  assert.equal(result.cloudSave.revision, 5);
  assert.equal(fixture.getSave().revision, 5);
});

test('server rejects a skill whose prerequisite is not unlocked', async () => {
  const fixture = makeSkillEnv();
  const response = await upgradeSkill(fixture, { skillId: 'combat', expectedRevision: 4 });
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error, 'skill_prerequisite_locked');
  assert.equal(fixture.getSave().revision, 4);
});

test('server rejects insufficient points, maxed skills, and stale revisions', async () => {
  const poor = makeSkillEnv({ snapshot: { skillPoints: 0, skills: {} }, revision: 2 });
  const insufficient = await upgradeSkill(poor, { skillId: 'power', expectedRevision: 2 });
  assert.equal(insufficient.status, 409);
  assert.equal((await insufficient.json()).error, 'insufficient_skill_points');

  const maxed = makeSkillEnv({ snapshot: { skillPoints: 9, skills: { power: 5 } }, revision: 3 });
  const maximum = await upgradeSkill(maxed, { skillId: 'power', expectedRevision: 3 });
  assert.equal(maximum.status, 409);
  assert.equal((await maximum.json()).error, 'skill_max_level');

  const stale = makeSkillEnv({ revision: 7 });
  const conflict = await upgradeSkill(stale, { skillId: 'power', expectedRevision: 6 });
  assert.equal(conflict.status, 409);
  assert.equal((await conflict.json()).error, 'stale_save');
  assert.equal(stale.getSave().revision, 7);
});


async function playerCommand(fixture, path, body) {
  worker ||= (await import('../../workers/api/index.js')).default;
  return worker.fetch(new Request('https://api.example' + path, {
    method: 'POST', headers: { authorization: 'Bearer ' + fixture.token, 'content-type': 'application/json' },
    body: JSON.stringify(body)
  }), fixture.env);
}

test('server equipment command moves owned gear between inventory and its valid slot', async () => {
  const fixture = makeSkillEnv({ snapshot: {
    health: 100, playerClass: 'scout', shelter: { medbay: 0 }, skillPoints: 0, skills: {},
    inventory: { jacket: 1 }, equipment: { head: null, body: null, legs: null, feet: null, hands: null, back: null }
  }, revision: 4 });
  const equipped = await playerCommand(fixture, '/api/player/gear', { action: 'equip', itemId: 'jacket', expectedRevision: 4 });
  assert.equal(equipped.status, 200);
  const afterEquip = await equipped.json();
  assert.equal(afterEquip.snapshot.equipment.body, 'jacket');
  assert.equal(afterEquip.snapshot.inventory.jacket, undefined);
  assert.equal(afterEquip.cloudSave.revision, 5);

  const removed = await playerCommand(fixture, '/api/player/gear', { action: 'unequip', slot: 'body', expectedRevision: 5 });
  assert.equal(removed.status, 200);
  const afterRemove = await removed.json();
  assert.equal(afterRemove.snapshot.equipment.body, null);
  assert.equal(afterRemove.snapshot.inventory.jacket, 1);
  assert.equal(afterRemove.cloudSave.revision, 6);
});

test('server rejects equipment not owned and unknown client-supplied item ids', async () => {
  const fixture = makeSkillEnv({ snapshot: { health: 100, inventory: {}, equipment: {} }, revision: 2 });
  const missing = await playerCommand(fixture, '/api/player/gear', { action: 'equip', itemId: 'jacket', expectedRevision: 2 });
  assert.equal(missing.status, 409);
  assert.equal((await missing.json()).error, 'item_not_owned');
  const unknown = await playerCommand(fixture, '/api/player/gear', { action: 'equip', itemId: 'adminSword', expectedRevision: 2 });
  assert.equal(unknown.status, 400);
  assert.equal((await unknown.json()).error, 'unknown_equipment');
  assert.equal(fixture.getSave().revision, 2);
});

test('server healing consumes an owned item and calculates health restoration', async () => {
  const fixture = makeSkillEnv({ snapshot: {
    health: 50, playerClass: 'scout', shelter: { medbay: 0 }, skills: {},
    inventory: { medkit: 1 }, equipment: {}
  }, revision: 3 });
  const response = await playerCommand(fixture, '/api/player/items/use', { itemId: 'medkit', expectedRevision: 3 });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.restored, 35);
  assert.equal(result.snapshot.health, 85);
  assert.equal(result.snapshot.inventory.medkit, undefined);
  assert.equal(result.cloudSave.revision, 4);
});

test('server healing rejects a full health bar and items absent from the cloud inventory', async () => {
  const full = makeSkillEnv({ snapshot: { health: 100, playerClass: 'scout', shelter: { medbay: 0 }, inventory: { medkit: 1 }, equipment: {} }, revision: 2 });
  const fullResponse = await playerCommand(full, '/api/player/items/use', { itemId: 'medkit', expectedRevision: 2 });
  assert.equal(fullResponse.status, 409);
  assert.equal((await fullResponse.json()).error, 'health_full');

  const missing = makeSkillEnv({ snapshot: { health: 50, playerClass: 'scout', shelter: { medbay: 0 }, inventory: {}, equipment: {} }, revision: 2 });
  const missingResponse = await playerCommand(missing, '/api/player/items/use', { itemId: 'medkit', expectedRevision: 2 });
  assert.equal(missingResponse.status, 409);
  assert.equal((await missingResponse.json()).error, 'item_not_owned');
});


test('server accepts procedurally generated and regional gear without trusting client stat bonuses', async () => {
  const fixture = makeSkillEnv({ snapshot: {
    health: 100, playerClass: 'scout', shelter: { medbay: 0 }, skills: {},
    inventory: { gear_factory_hands_legendary_3: 1, echo_visor: 1 }, equipment: {}
  }, revision: 1 });
  const generated = await playerCommand(fixture, '/api/player/gear', { action: 'equip', itemId: 'gear_factory_hands_legendary_3', expectedRevision: 1 });
  assert.equal(generated.status, 200);
  const first = await generated.json();
  assert.equal(first.snapshot.equipment.hands, 'gear_factory_hands_legendary_3');
  assert.equal(first.snapshot.inventory.gear_factory_hands_legendary_3, undefined);
  const regional = await playerCommand(fixture, '/api/player/gear', { action: 'equip', itemId: 'echo_visor', expectedRevision: 2 });
  assert.equal(regional.status, 200);
  const second = await regional.json();
  assert.equal(second.snapshot.equipment.head, 'echo_visor');
  assert.equal(second.snapshot.inventory.echo_visor, undefined);
});


test('server class selection preserves the health ratio and advances revision', async () => {
  const fixture = makeSkillEnv({ snapshot: {
    health: 50, playerClass: 'scout', classChangedAt: null, classSelectionConfirmed: false,
    shelter: { medbay: 0 }, skills: {}, equipment: {}, inventory: {}
  }, revision: 1 });
  const response = await playerCommand(fixture, '/api/player/class', { classId: 'medic', expectedRevision: 1 });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.snapshot.playerClass, 'medic');
  assert.equal(result.snapshot.health, 58);
  assert.equal(result.snapshot.classSelectionConfirmed, true);
  assert.equal(result.cloudSave.revision, 2);
});

test('server enforces class change cooldown and rejects unknown classes', async () => {
  const fixture = makeSkillEnv({ snapshot: {
    health: 100, playerClass: 'scout', classChangedAt: Date.now(), classSelectionConfirmed: true,
    shelter: { medbay: 0 }, skills: {}, equipment: {}, inventory: {}
  }, revision: 5 });
  const cooldown = await playerCommand(fixture, '/api/player/class', { classId: 'medic', expectedRevision: 5 });
  assert.equal(cooldown.status, 409);
  assert.equal((await cooldown.json()).error, 'class_change_cooldown');
  const invalid = await playerCommand(fixture, '/api/player/class', { classId: 'overlord', expectedRevision: 5 });
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json()).error, 'invalid_class_request');
  assert.equal(fixture.getSave().revision, 5);
});
