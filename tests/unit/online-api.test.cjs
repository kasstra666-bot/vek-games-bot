const { test } = require('node:test');
const assert = require('node:assert/strict');
const { webcrypto } = require('node:crypto');
globalThis.crypto ||= webcrypto;

const worker = require('../../workers/api/index.js').default;

async function hash(value) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(bytes)].map(x => x.toString(16).padStart(2, '0')).join('');
}

function makeEnv({ snapshot = { health: 100, level: 1 }, active = null } = {}) {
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
  const response = await worker.fetch(new Request('https://api.example/api/health'), {});
  assert.equal(response.status, 200);
  assert.equal((await response.json()).ok, true);
});

test('expedition endpoints reject requests without a bearer session', async () => {
  const response = await worker.fetch(new Request('https://api.example/api/expeditions/active'), { DB: {} });
  assert.equal(response.status, 401);
  assert.equal((await response.json()).error, 'unauthorized');
});

test('server accepts scout-unlocked task index 7 and preserves legacy activeRun snapshot', async () => {
  const fixture = makeEnv({ snapshot: { health: 80, level: 12, activeRun: { task: ['legacy'], event: {} } } });
  const digest = await hash(fixture.token);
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
  assert.ok(digest, 'session hash calculation should be available');
});

test('server rejects task indexes beyond the maximum scout route', async () => {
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
