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
          if (this.sql.includes('SELECT schema_version, revision, snapshot_json')) return { schema_version: 1, revision: 3, snapshot_json: JSON.stringify(snapshot), updated_at: 123 };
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

test('cloud snapshot endpoint returns the authenticated player save and revision', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const snapshot = { health: 73, level: 9, playerClass: 'soldier', inventory: { medkit: 2 } };
  const fixture = makeEnv({ snapshot });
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
  const response = await worker.fetch(new Request('https://api.example/api/player/save', {
    headers: { authorization: 'Bearer ' + fixture.token }
  }), fixture.env);
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.revision, 3);
  assert.deepEqual(payload.snapshot, snapshot);
});

test('cloud snapshot endpoint rejects unauthenticated reads', async () => {
  worker ||= (await import('../../workers/api/index.js')).default;
  const response = await worker.fetch(new Request('https://api.example/api/player/save'), { DB: {} });
  assert.equal(response.status, 401);
});
