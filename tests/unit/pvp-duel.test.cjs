const { test } = require('node:test');
const assert = require('node:assert/strict');
const { webcrypto } = require('node:crypto');
globalThis.crypto ||= webcrypto;

let worker;
const challenger='424242', challenged='515151', token='pvp-test-session';
function fixture({turn=challenger}={}){
  const combat={turn,round:1,players:{
    [challenger]:{health:100,maxHealth:100,energy:6,stats:{strength:10,defense:4,agility:5}},
    [challenged]:{health:100,maxHealth:100,energy:6,stats:{strength:9,defense:5,agility:4}}
  }};
  const duel={id:'11111111-1111-4111-8111-111111111111',challenger_id:challenger,challenged_id:challenged,status:'active',combat_json:JSON.stringify(combat),action_seq:0};
  const actions=new Map();let batches=0;
  const DB={
    prepare(sql){const q={sql,values:[],bind(...values){this.values=values;return this;},
      async first(){
        if(sql.includes('SELECT player_id FROM sessions'))return {player_id:challenger};
        if(sql.includes('SELECT duel_id,player_id,result_json FROM pvp_duel_actions'))return actions.get(q.values[0])||null;
        if(sql.includes('SELECT id,challenger_id,challenged_id,status,combat_json,action_seq,updated_at FROM pvp_duels'))return q.values[0]===duel.id&&(q.values[1]===challenger||q.values[1]===challenged)?{...duel}:null;
        return null;
      }};
      return q;
    },
    async batch(statements){batches++;const update=statements[0],insert=statements[1];
      if(update.sql.includes('UPDATE pvp_duels')){
        if(duel.status!=='active'||Number(update.values[7])!==duel.action_seq||update.values[8]!==duel.combat_json)return [{meta:{changes:0}},{meta:{changes:0}}];
        duel.combat_json=update.values[0];duel.last_action_id=update.values[1];duel.status=update.values[2];duel.action_seq++;return [{meta:{changes:1}},{meta:{changes:1}}];
      }
      return [{meta:{changes:1}},{meta:{changes:1}}];
    }
  };
  return {DB,duel,actions,get batches(){return batches;}};
}
function challengeFixture({friend=true,active=false}={}){
  const calls=[];
  const DB={prepare(sql){const q={sql,values:[],bind(...values){this.values=values;return this;},
    async first(){
      calls.push({kind:'first',sql,values:this.values});
      if(sql.includes('SELECT player_id FROM sessions'))return {player_id:challenger};
      if(sql.includes('SELECT telegram_id FROM players WHERE public_id'))return {telegram_id:challenged};
      if(sql.includes('FROM player_friends'))return friend?{ok:1}:null;
      if(sql.includes('SELECT snapshot_json FROM player_saves'))return {snapshot_json:'{"health":100}'};
      if(sql.includes('FROM expedition_runs WHERE player_id=?'))return null;
      if(sql.includes('FROM squad_expedition_members m JOIN squad_expeditions'))return null;
      if(sql.includes('FROM pvp_duels WHERE status IN'))return active?{active:1}:null;
      return null;
    },
    async run(){
      calls.push({kind:'run',sql,values:this.values});
      if(sql.includes('INSERT INTO pvp_duels'))return {meta:{changes:1}};
      return {meta:{changes:0}};
    }
  };return q;}};
  return {DB,calls};
}

test('direct PvP challenge to an accepted friend creates a pending duel',async()=>{
  worker ||= (await import('../../workers/api/index.js')).default;
  const f=challengeFixture();
  const response=await worker.fetch(new Request('https://api.example/api/pvp/challenge',{
    method:'POST',
    headers:{authorization:'Bearer '+token,'content-type':'application/json'},
    body:JSON.stringify({publicId:'abcdef123456',regionId:'station'})
  }),{DB:f.DB});
  assert.equal(response.status,201);
  const result=await response.json();
  assert.equal(result.ok,true);
  assert.equal(result.duel.status,'pending');
  assert.equal(result.duel.regionId,'station');
  assert.match(result.duel.id,/^[a-f0-9-]{36}$/i);
  const expire=f.calls.find(call=>call.kind==='run'&&call.sql.includes("SET status='expired'"));
  assert.ok(expire,'expired invitations are cleaned before the new challenge');
  assert.ok(Number.isSafeInteger(expire.values[0]));
  assert.equal(expire.values[0],expire.values[1]);
  assert.equal(expire.values[2],expire.values[0]-600);
  const insert=f.calls.find(call=>call.kind==='run'&&call.sql.includes('INSERT INTO pvp_duels'));
  assert.ok(insert);
  assert.equal(insert.values[1],challenger);
  assert.equal(insert.values[2],challenged);
  assert.equal(insert.values[4],expire.values[0]);
  assert.equal(insert.values[5],expire.values[0]);
});

test('direct PvP challenge requires an accepted friendship',async()=>{
  worker ||= (await import('../../workers/api/index.js')).default;
  const f=challengeFixture({friend:false});
  const response=await worker.fetch(new Request('https://api.example/api/pvp/challenge',{
    method:'POST',
    headers:{authorization:'Bearer '+token,'content-type':'application/json'},
    body:JSON.stringify({publicId:'abcdef123456',regionId:'station'})
  }),{DB:f.DB});
  assert.equal(response.status,403);
  assert.equal((await response.json()).error,'pvp_requires_friend');
  assert.equal(f.calls.some(call=>call.kind==='run'&&call.sql.includes('INSERT INTO pvp_duels')),false);
});

test('direct PvP challenge refuses players already engaged in another duel',async()=>{
  worker ||= (await import('../../workers/api/index.js')).default;
  const f=challengeFixture({active:true});
  const response=await worker.fetch(new Request('https://api.example/api/pvp/challenge',{
    method:'POST',
    headers:{authorization:'Bearer '+token,'content-type':'application/json'},
    body:JSON.stringify({publicId:'abcdef123456',regionId:'station'})
  }),{DB:f.DB});
  assert.equal(response.status,409);
  assert.equal((await response.json()).error,'pvp_already_engaged');
  assert.equal(f.calls.some(call=>call.kind==='run'&&call.sql.includes('INSERT INTO pvp_duels')),false);
});

async function call(f,body){
  worker ||= (await import('../../workers/api/index.js')).default;
  return worker.fetch(new Request('https://api.example/api/pvp/action',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(body)}),{DB:f.DB});
}

test('PvP idle timeout expires abandoned duels and releases both player locks',async()=>{
  worker ||= (await import('../../workers/api/index.js')).default;
  const calls=[];
  const DB={prepare(sql){const q={sql,values:[],bind(...values){this.values=values;return this;},
    async first(){if(sql.includes('SELECT player_id FROM sessions'))return {player_id:challenger};return null;},
    async all(){return {results:[]};},
    async run(){calls.push({sql,values:this.values});return {meta:{changes:1}};}
  };return q;}};
  const response=await worker.fetch(new Request('https://api.example/api/pvp',{
    headers:{authorization:'Bearer '+token}
  }),{DB});
  assert.equal(response.status,200);
  assert.deepEqual((await response.json()).duels,[]);
  const pending=calls.find(call=>call.sql.includes("status='pending'"));
  const active=calls.find(call=>call.sql.includes("status='active'"));
  assert.ok(pending);
  assert.ok(active);
  assert.equal(pending.values[2],pending.values[0]-600);
  assert.equal(active.values[2],active.values[0]-900);
  assert.deepEqual(active.values.slice(3),[challenger,challenger]);
});

test('PvP rejects actions after an active duel has been idle for fifteen minutes',async()=>{
  worker ||= (await import('../../workers/api/index.js')).default;
  const staleAt=Math.floor(Date.now()/1000)-901,calls=[];
  const duel={id:'55555555-5555-4555-8555-555555555555',challenger_id:challenger,challenged_id:challenged,status:'active',combat_json:'{}',action_seq:0,updated_at:staleAt};
  const DB={prepare(sql){const q={sql,values:[],bind(...values){this.values=values;return this;},
    async first(){
      if(sql.includes('SELECT player_id FROM sessions'))return {player_id:challenger};
      if(sql.includes('SELECT duel_id,player_id,result_json FROM pvp_duel_actions'))return null;
      if(sql.includes('SELECT id,challenger_id,challenged_id,status,combat_json,action_seq,updated_at FROM pvp_duels'))return {...duel};
      return null;
    },
    async run(){calls.push({sql,values:this.values});return {meta:{changes:1}};}
  };return q;},async batch(){throw new Error('expired duel must not write a combat action');}};
  const response=await worker.fetch(new Request('https://api.example/api/pvp/action',{
    method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},
    body:JSON.stringify({duelId:duel.id,actionId:'pvp-idle-action-01',expectedSeq:0,action:'attack'})
  }),{DB});
  assert.equal(response.status,409);
  assert.equal((await response.json()).error,'pvp_duel_idle_expired');
  assert.equal(calls.length,1);
  assert.ok(calls[0].sql.includes("status='active'"));
  assert.equal(calls[0].values[3],calls[0].values[0]-900);
});

test('PvP rejects an action from the player whose turn has not started',async()=>{
  const f=fixture({turn:challenged});
  const r=await call(f,{duelId:f.duel.id,actionId:'pvp-action-0001',expectedSeq:0,action:'attack'});
  assert.equal(r.status,409);
  assert.equal((await r.json()).error,'not_your_turn');
  assert.equal(f.batches,0);
});

test('PvP rejects client-supplied unsupported combat actions',async()=>{
  const f=fixture();
  const r=await call(f,{duelId:f.duel.id,actionId:'pvp-action-0002',expectedSeq:0,action:'setHealth'});
  assert.equal(r.status,400);
  assert.equal((await r.json()).error,'invalid_pvp_action');
  assert.equal(f.batches,0);
});

test('PvP resolves a legal turn on the server and advances the action sequence',async()=>{
  const f=fixture();
  const r=await call(f,{duelId:f.duel.id,actionId:'pvp-action-0003',expectedSeq:0,action:'defend'});
  assert.equal(r.status,200);
  const result=await r.json();
  assert.equal(result.ok,true);
  assert.equal(result.status,'active');
  assert.equal(result.actionSeq,1);
  assert.equal(result.combat.turn,challenged);
  assert.equal(f.duel.action_seq,1);
  assert.equal(f.batches,1);
});

test('PvP leaderboard returns public profiles only and clamps its limit',async()=>{
  worker ||= (await import('../../workers/api/index.js')).default;
  let requestedLimit=0;
  const DB={prepare(sql){const q={values:[],bind(...values){this.values=values;return this;},
    async first(){if(sql.includes('SELECT player_id FROM sessions'))return {player_id:challenger};if(sql.includes('FROM pvp_ratings r WHERE r.player_id=?'))return {rating:1016,wins:1,losses:0,played:1,rank:1};return null;},
    async all(){if(sql.includes('FROM pvp_ratings r JOIN players')){requestedLimit=q.values[0];return {results:[{public_id:'abc123def456',first_name:'Выживший',username:null,rating:1016,wins:1,losses:0,played:1}]};}return {results:[]};}};
    return q;
  }};
  const r=await worker.fetch(new Request('https://api.example/api/pvp/leaderboard?limit=500',{headers:{authorization:'Bearer '+token}}),{DB});
  assert.equal(r.status,200);
  const result=await r.json();
  assert.equal(requestedLimit,50);
  assert.equal(result.entries[0].rating,1016);
  assert.equal(result.me.rank,1);
  assert.equal(JSON.stringify(result).includes(challenger),false);
});

test('PvP completion awards Elo once and stores the rating in the replay receipt',async()=>{
  worker ||= (await import('../../workers/api/index.js')).default;
  const combat={turn:challenger,round:1,players:{
    [challenger]:{health:100,maxHealth:100,energy:6,stats:{strength:100,defense:0,agility:5}},
    [challenged]:{health:1,maxHealth:100,energy:6,stats:{strength:1,defense:0,agility:5}}
  }};
  const duel={id:'22222222-2222-4222-8222-222222222222',challenger_id:challenger,challenged_id:challenged,status:'active',combat_json:JSON.stringify(combat),action_seq:0};
  let batchSql=[];
  const DB={prepare(sql){const q={sql,values:[],bind(...values){this.values=values;return this;},
    async first(){
      if(sql.includes('SELECT player_id FROM sessions'))return {player_id:challenger};
      if(sql.includes('SELECT duel_id,player_id,result_json FROM pvp_duel_actions'))return null;
      if(sql.includes('SELECT id,challenger_id,challenged_id,status,combat_json,action_seq,updated_at FROM pvp_duels'))return {...duel};
      if(sql.includes('SELECT snapshot_json,revision FROM player_saves'))return {snapshot_json:'{"health":100}',revision:1};
      if(sql.includes('SELECT rating FROM pvp_ratings'))return null;
      return null;
    }};return q;
  },async batch(statements){batchSql=statements;return statements.map(()=>({meta:{changes:1}}));}};
  const original=globalThis.crypto.getRandomValues;
  globalThis.crypto.getRandomValues=function(bytes){bytes[0]=0;return bytes;};
  try{
    const r=await worker.fetch(new Request('https://api.example/api/pvp/action',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({duelId:duel.id,actionId:'pvp-final-action-01',expectedSeq:0,action:'attack'})}),{DB});
    assert.equal(r.status,200);
    const result=await r.json();
    assert.equal(result.status,'completed');
    assert.equal(result.rating.you.before,1000);
    assert.equal(result.rating.you.after,1016);
    assert.equal(result.rating.opponent.after,984);
    assert.equal(batchSql.length,7);
    assert.equal((batchSql[4].sql.match(/\?/g)||[]).length,batchSql[4].values.length,"PvP result INSERT placeholder count must match its bindings");
    assert.match(batchSql[0].sql,/last_action_id/);
    assert.match(batchSql[3].sql,/EXISTS/);
    assert.equal(JSON.parse(batchSql[3].values[4]).rating.you.after,1016);
    assert.match(batchSql[4].sql,/pvp_duel_actions/);
    assert.match(batchSql[5].sql,/ON CONFLICT/);
    assert.match(batchSql[6].sql,/ON CONFLICT/);
  }finally{globalThis.crypto.getRandomValues=original;}
});


test('PvP rematch against the same opponent within 24 hours is unranked',async()=>{
  worker ||= (await import('../../workers/api/index.js')).default;
  const combat={turn:challenger,round:1,players:{
    [challenger]:{health:100,maxHealth:100,energy:6,stats:{strength:100,defense:0,agility:5}},
    [challenged]:{health:1,maxHealth:100,energy:6,stats:{strength:1,defense:0,agility:5}}
  }};
  const duel={id:'33333333-3333-4333-8333-333333333333',challenger_id:challenger,challenged_id:challenged,status:'active',combat_json:JSON.stringify(combat),action_seq:0};
  let batchSql=[];
  const DB={prepare(sql){const q={sql,values:[],bind(...values){this.values=values;return this;},
    async first(){
      if(sql.includes('SELECT player_id FROM sessions'))return {player_id:challenger};
      if(sql.includes('SELECT duel_id,player_id,result_json FROM pvp_duel_actions'))return null;
      if(sql.includes('SELECT id,challenger_id,challenged_id,status,combat_json,action_seq,updated_at FROM pvp_duels'))return {...duel};
      if(sql.includes('SELECT snapshot_json,revision FROM player_saves'))return {snapshot_json:'{"health":100}',revision:1};
      if(sql.includes('SELECT rating FROM pvp_ratings'))return {rating:1000};
      if(sql.includes('SELECT 1 AS recent FROM pvp_duel_results'))return {recent:1};
      return null;
    }};return q;
  },async batch(statements){batchSql=statements;return statements.map(()=>({meta:{changes:1}}));}};
  const original=globalThis.crypto.getRandomValues;
  globalThis.crypto.getRandomValues=function(bytes){bytes[0]=0;return bytes;};
  try{
    const r=await worker.fetch(new Request('https://api.example/api/pvp/action',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({duelId:duel.id,actionId:'pvp-rematch-action-01',expectedSeq:0,action:'attack'})}),{DB});
    assert.equal(r.status,200);
    const result=await r.json();
    assert.equal(result.rating.rated,false);
    assert.equal(result.rating.you.delta,0);
    assert.equal(result.rating.opponent.delta,0);
    assert.equal(batchSql[4].values[7],0);
    assert.equal(batchSql[5].values[1],1000);
    assert.equal(batchSql[6].values[1],1000);
  }finally{globalThis.crypto.getRandomValues=original;}
});

test('PvP history is authenticated and returns no private Telegram identifiers',async()=>{
  worker ||= (await import('../../workers/api/index.js')).default;
  const DB={prepare(sql){const q={values:[],bind(...values){this.values=values;return this;},
    async first(){if(sql.includes('SELECT player_id FROM sessions'))return {player_id:challenger};return null;},
    async all(){return {results:[{duel_id:'44444444-4444-4444-8444-444444444444',winner_id:challenger,loser_id:challenged,winner_rating_before:1000,winner_rating_after:1016,loser_rating_before:1000,loser_rating_after:984,rating_applied:1,created_at:1000,region_id:'station',winner_name:'Игрок 1',loser_name:'Игрок 2'}]};}};
    return q;
  }};
  const r=await worker.fetch(new Request('https://api.example/api/pvp/history?limit=500',{headers:{authorization:'Bearer '+token}}),{DB});
  assert.equal(r.status,200);
  const result=await r.json();
  assert.equal(result.history.length,1);
  assert.equal(result.history[0].result,'win');
  assert.equal(result.history[0].ratingDelta,16);
  assert.equal(result.history[0].ratingApplied,true);
  assert.equal(JSON.stringify(result).includes(challenger),false);
});


function queueFixture({candidate=null,busy=false,lockConflict=false,rating=1030}={}){
  const calls=[],playerId=challenger,now=Math.floor(Date.now()/1000),duelId='33333333-3333-4333-8333-333333333333';
  let queued={rating:1030,joined_at:now,expires_at:now+1800};
  const DB={prepare(sql){const q={sql,values:[],bind(...values){this.values=values;return this;},
    async first(){
      calls.push({kind:'first',sql,values:this.values});
      if(sql.includes('SELECT player_id FROM sessions'))return {player_id:playerId};
      if(sql.includes('SELECT 1 AS busy WHERE EXISTS'))return busy?{busy:1}:null;
      if(sql.includes('SELECT snapshot_json FROM player_saves'))return {snapshot_json:'{"health":100,"level":5}'};
      if(sql.includes('SELECT rating FROM pvp_ratings'))return {rating};
      if(sql.includes('SELECT joined_at FROM pvp_duel_queue'))return {joined_at:now};
      if(sql.includes('SELECT q.player_id,q.rating,p.first_name,s.snapshot_json FROM pvp_duel_queue'))return candidate;
      if(lockConflict&&sql.includes('INSERT OR IGNORE INTO pvp_duels'))throw new Error('pvp_player_engaged');
      if(sql.includes('INSERT OR IGNORE INTO pvp_duels'))return candidate?{id:duelId}:null;
      if(sql.includes('SELECT rating,joined_at,expires_at FROM pvp_duel_queue'))return queued;
      if(sql.includes('SELECT COUNT(*) AS total,SUM'))return {total:1,position:1};
      if(sql.includes('SELECT COUNT(*) AS total FROM pvp_duel_queue'))return {total:1};
      return null;
    },
    async run(){calls.push({kind:'run',sql,values:this.values});return {meta:{changes:1}};}
  };return q;}};
  return {DB,calls,duelId,now};
}
async function queueCall(f,path,body,method){
  worker ||= (await import('../../workers/api/index.js')).default;
  return worker.fetch(new Request('https://api.example'+path,{
    method:method|| (body===undefined?'GET':'POST'),
    headers:{authorization:'Bearer '+token,'content-type':'application/json'},
    ...(body===undefined?{}:{body:JSON.stringify(body)})
  }),{DB:f.DB});
}

test('PvP matchmaking requires authentication and validates the selected region',async()=>{
  worker ||= (await import('../../workers/api/index.js')).default;
  const unauth=await worker.fetch(new Request('https://api.example/api/pvp/queue/join',{method:'POST',headers:{'content-type':'application/json'},body:'{}'}),{DB:{}});
  assert.equal(unauth.status,401);
  const f=queueFixture();
  const invalid=await queueCall(f,'/api/pvp/queue/join',{regionId:'unknown'});
  assert.equal(invalid.status,400);
  assert.equal((await invalid.json()).error,'invalid_pvp_region');
});

test('PvP matchmaking filters the Elo window with an indexable range',async()=>{
  const f=queueFixture({candidate:{player_id:challenged,rating:1010,first_name:'Сталкер',snapshot_json:'{"health":90}'}});
  const r=await queueCall(f,'/api/pvp/queue/join',{regionId:'factory'});
  assert.equal(r.status,201);
  const candidate=f.calls.find(call=>call.kind==='first'&&call.sql.includes('pvp_duel_queue q JOIN players'));
  assert.ok(candidate);
  assert.ok(candidate.sql.includes('q.rating BETWEEN ? AND ?'));
  assert.ok(!candidate.sql.includes('ABS(q.rating-?)<=?'));
  assert.equal(candidate.values[2],880);
  assert.equal(candidate.values[3],1180);
  assert.equal(candidate.values[4],1030);
});

test('PvP matchmaking queues a healthy available player when no candidate is found',async()=>{
  const f=queueFixture();
  const r=await queueCall(f,'/api/pvp/queue/join',{regionId:'park'});
  assert.equal(r.status,200);
  const result=await r.json();
  assert.equal(result.status,'queued');
  assert.equal(result.rating,1030);
  assert.ok(f.calls.some(call=>call.kind==='run'&&call.sql.includes('INSERT INTO pvp_duel_queue')));
  assert.ok(f.calls.some(call=>call.kind==='first'&&call.sql.includes('pvp_duel_queue q JOIN players')));
});

test('PvP matchmaking pairs queued players through the existing pending duel workflow',async()=>{
  const f=queueFixture({candidate:{player_id:challenged,rating:1010,first_name:'Сталкер',snapshot_json:'{"health":90}'}});
  const r=await queueCall(f,'/api/pvp/queue/join',{regionId:'factory'});
  assert.equal(r.status,201);
  const result=await r.json();
  assert.equal(result.status,'matched');
  assert.equal(result.duel.status,'pending');
  assert.equal(result.duel.targetName,'Сталкер');
  const insert=f.calls.find(call=>call.kind==='first'&&call.sql.includes('INSERT OR IGNORE INTO pvp_duels'));
  assert.ok(insert);
  assert.match(insert.sql,/NOT EXISTS/);
  assert.equal(insert.values.length,(insert.sql.match(/\?/g)||[]).length);
  assert.ok(f.calls.some(call=>call.kind==='run'&&call.sql.includes('DELETE FROM pvp_duel_queue')));
});

test('PvP matchmaking rejects players already busy in an expedition or duel',async()=>{
  const f=queueFixture({busy:true});
  const r=await queueCall(f,'/api/pvp/queue/join',{regionId:'station'});
  assert.equal(r.status,409);
  assert.equal((await r.json()).error,'pvp_player_busy');
});

test('PvP matchmaking queue can be inspected and cancelled by its owner',async()=>{
  const f=queueFixture();
  const status=await queueCall(f,'/api/pvp/queue',undefined,'GET');
  assert.equal(status.status,200);
  const data=await status.json();
  assert.equal(data.status,'queued');
  assert.equal(data.queue.position,1);
  const cancelled=await queueCall(f,'/api/pvp/queue/cancel',{});
  assert.equal(cancelled.status,200);
  assert.ok(f.calls.some(call=>call.kind==='run'&&call.sql.includes('DELETE FROM pvp_duel_queue WHERE player_id=?')));
});


test('PvP matchmaking skips defeated and corrupt candidate saves',async()=>{
  for(const snapshot_json of ['{"health":0}','{broken-json']){
    const f=queueFixture({candidate:{player_id:challenged,rating:1010,first_name:'Сталкер',snapshot_json}});
    const r=await queueCall(f,'/api/pvp/queue/join',{regionId:'station'});
    assert.equal(r.status,200);
    assert.equal((await r.json()).status,'queued');
    assert.equal(f.calls.some(call=>call.kind==='first'&&call.sql.includes('INSERT OR IGNORE INTO pvp_duels')),false);
    assert.ok(f.calls.some(call=>call.kind==='run'&&call.sql.includes('DELETE FROM pvp_duel_queue WHERE player_id=?')));
  }
});


test('PvP matchmaking handles a concurrent player-lock conflict without creating a duel',async()=>{
  const f=queueFixture({candidate:{player_id:challenged,rating:1010,first_name:'Сталкер',snapshot_json:'{"health":90}'},lockConflict:true});
  const r=await queueCall(f,'/api/pvp/queue/join',{regionId:'factory'});
  assert.equal(r.status,200);
  const result=await r.json();
  assert.equal(result.status,'queued');
  assert.equal(result.matchmakingRetry,true);
  assert.equal(f.calls.some(call=>call.kind==='run'&&call.sql.includes('DELETE FROM pvp_duel_queue WHERE player_id IN (?,?)')),false);
});


test('PvP matchmaking preserves a legitimate zero Elo rating',async()=>{
  const f=queueFixture({rating:0});
  const r=await queueCall(f,'/api/pvp/queue/join',{regionId:'station'});
  assert.equal(r.status,200);
  const result=await r.json();
  assert.equal(result.status,'queued');
  assert.equal(result.rating,0);
});

test('PvP turn deadline passes control to the opponent after fifteen seconds',async()=>{
  worker ||= (await import('../../workers/api/index.js')).default;
  const combat={turn:challenger,round:1,turnDeadlineAt:1,players:{
    [challenger]:{health:100,maxHealth:100,energy:3,stats:{strength:10,defense:4,agility:5}},
    [challenged]:{health:100,maxHealth:100,energy:2,stats:{strength:9,defense:5,agility:4}}
  }};
  const duel={id:'11111111-1111-4111-8111-111111111111',challenger_id:challenger,challenged_id:challenged,status:'active',combat_json:JSON.stringify(combat),action_seq:0,updated_at:Math.floor(Date.now()/1000)};
  let persisted=null;
  const DB={prepare(sql){const q={values:[],bind(...v){this.values=v;return this;},async first(){
    if(sql.includes('SELECT player_id FROM sessions'))return {player_id:challenger};
    if(sql.includes('SELECT duel_id,player_id,result_json FROM pvp_duel_actions'))return null;
    if(sql.includes('SELECT id,challenger_id,challenged_id,status,combat_json,action_seq,updated_at FROM pvp_duels'))return {...duel};
    return null;
  },async run(){
    if(sql.includes('UPDATE pvp_duels SET combat_json')){persisted=JSON.parse(this.values[0]);duel.combat_json=this.values[0];duel.action_seq++;return {meta:{changes:1}};}
    return {meta:{changes:0}};
  }};return q;}};
  const response=await worker.fetch(new Request('https://api.example/api/pvp/action',{
    method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},
    body:JSON.stringify({duelId:duel.id,expectedSeq:0,action:'attack',actionId:'timeout-test-0001'})
  }),{DB});
  assert.equal(response.status,409);
  assert.equal((await response.json()).error,'pvp_turn_expired');
  assert.equal(persisted.turn,challenged);
  assert.equal(persisted.lastAction.action,'timeout');
  assert.ok(persisted.turnDeadlineAt>Math.floor(Date.now()/1000));
});

test('public player profile returns calculated power and equipped combat details',async()=>{
  worker ||= (await import('../../workers/api/index.js')).default;
  const snapshot={level:8,playerClass:'soldier',health:90,skills:{power:2,guard:1},equipment:{body:'jacket',head:null},artifacts:[{uid:'art-1',name:'Пульс',rarity:'rare',bonus:{strength:2},icon:'✦'}],equippedArtifact:'art-1',shelter:{medbay:1}};
  const DB={prepare(sql){const q={values:[],bind(...v){this.values=v;return this;},async first(){
    if(sql.includes('SELECT player_id FROM sessions'))return {player_id:challenger};
    if(sql.includes('FROM players p JOIN player_saves'))return {public_id:'abcdef123456',first_name:'Тестовый',username:null,snapshot_json:JSON.stringify(snapshot)};
    if(sql.includes('SELECT wins,losses,played,rating'))return {wins:4,losses:2,played:6,rating:1042};
    return null;
  }};return q;}};
  const response=await worker.fetch(new Request('https://api.example/api/player/profile?publicId=abcdef123456',{headers:{authorization:'Bearer '+token}}),{DB});
  assert.equal(response.status,200);
  const {profile}=await response.json();
  assert.equal(profile.publicId,'abcdef123456');
  assert.equal(profile.playerClass,'soldier');
  assert.ok(profile.power>0);
  assert.equal(profile.stats.strength,12);
  assert.equal(profile.gear[0].itemId,'jacket');
  assert.equal(profile.artifact.name,'Пульс');
  assert.equal(profile.duels.wins,4);
});


test('generated location equipment contributes server-side combat stats by region and rarity',async()=>{
  const {serverGeneratedGearBonus}=await import('../../workers/api/index.js');
  assert.deepEqual(serverGeneratedGearBonus('gear_station_body_common_1'),{defense:2,agility:1});
  assert.deepEqual(serverGeneratedGearBonus('gear_factory_body_legendary_3'),{defense:20,health:15});
  assert.deepEqual(serverGeneratedGearBonus('gear_station_weapon_common_1'),null);
  assert.deepEqual(serverGeneratedGearBonus('gear_park_head_divine_1'),null);
});

test('PvP matchmaking waits for both participants to accept before starting combat',async()=>{
  worker ||= (await import('../../workers/api/index.js')).default;
  const consent={challenger:false,challenged:false};
  const duel={id:'11111111-1111-4111-8111-111111111111',challenger_id:challenger,challenged_id:challenged,status:'pending',created_at:Math.floor(Date.now()/1000),combat_json:JSON.stringify({matchmakingConsent:consent})};
  let persisted=null,saveQueries=0;
  const DB={prepare(sql){const q={values:[],bind(...v){this.values=v;return this;},async first(){
    if(sql.includes('SELECT player_id FROM sessions'))return {player_id:challenger};
    if(sql.includes('SELECT id,challenger_id,challenged_id,region_id,status,created_at,combat_json FROM pvp_duels'))return {...duel};
    if(sql.includes('SELECT combat_json FROM pvp_duels'))return {combat_json:duel.combat_json};
    if(sql.includes('SELECT snapshot_json FROM player_saves')){saveQueries++;return {snapshot_json:'{}'};}
    return null;
  },async run(){
    if(sql.includes("UPDATE pvp_duels SET combat_json=json_set")){const value=JSON.parse(duel.combat_json);value.matchmakingConsent[this.values[0]]=true;duel.combat_json=JSON.stringify(value);persisted=value;return {meta:{changes:1}};}
    return {meta:{changes:1}};
  }};return q;}};
  const response=await worker.fetch(new Request('https://api.example/api/pvp/respond',{
    method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},
    body:JSON.stringify({duelId:duel.id,accept:true})
  }),{DB});
  assert.equal(response.status,200);
  const result=await response.json();
  assert.equal(result.status,'waiting');
  assert.equal(!!persisted.matchmakingConsent.challenger,true);
  assert.equal(!!persisted.matchmakingConsent.challenged,false);
  assert.equal(saveQueries,0,'combat snapshots are not loaded until both players consent');
});

test('matchmaking duel requires explicit acceptance from both players',async()=>{
  worker ||= (await import('../../workers/api/index.js')).default;
  const duel={id:'77777777-7777-4777-8777-777777777777',challenger_id:challenger,challenged_id:challenged,region_id:'station',status:'pending',created_at:Math.floor(Date.now()/1000),combat_json:JSON.stringify({matchmakingConsent:{challenger:false,challenged:false}})};
  let currentPlayer=challenger;
  const DB={prepare(sql){const q={values:[],bind(...values){this.values=values;return this;},
    async first(){
      if(sql.includes('SELECT player_id FROM sessions'))return {player_id:currentPlayer};
      if(sql.includes('SELECT id,challenger_id,challenged_id,region_id,status,created_at,combat_json'))return {...duel};
      if(sql.includes('SELECT combat_json FROM pvp_duels'))return {combat_json:duel.combat_json};
      if(sql.includes('SELECT snapshot_json FROM player_saves'))return {snapshot_json:JSON.stringify({health:100,level:5,playerClass:'scout',equipment:{},skills:{},artifacts:[]})};
      if(sql.includes('SELECT player_id FROM (SELECT ? AS player_id UNION ALL SELECT ?)'))return null;
      return null;
    },
    async run(){
      if(sql.includes('SET combat_json=json_set')){const consent=JSON.parse(duel.combat_json).matchmakingConsent;consent[this.values[0]]=true;duel.combat_json=JSON.stringify({matchmakingConsent:consent});return {meta:{changes:1}};}
      if(sql.includes('SET status=\'active\',combat_json=?')){duel.status='active';duel.combat_json=this.values[0];return {meta:{changes:1}};}
      return {meta:{changes:1}};
    }
  };return q;}};
  const respond=async(player,accept)=>{currentPlayer=player;return worker.fetch(new Request('https://api.example/api/pvp/respond',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({duelId:duel.id,accept})}),{DB});};
  const first=await respond(challenger,true);
  assert.equal(first.status,200);
  assert.equal((await first.json()).status,'waiting');
  assert.equal(!!JSON.parse(duel.combat_json).matchmakingConsent.challenger,true);
  const second=await respond(challenged,true);
  assert.equal(second.status,200);
  assert.equal((await second.json()).status,'active');
  assert.equal(duel.status,'active');
});


test('PvP applies generated gear critical, double-strike and counterattack traits',async()=>{
  const f=fixture();
  const combat=JSON.parse(f.duel.combat_json);
  combat.players[challenger].stats.gearEffects={critChance:100,critDamage:50,doubleChance:100};
  combat.players[challenged].stats.gearEffects={counterChance:100,damageReduction:0};
  f.duel.combat_json=JSON.stringify(combat);
  const originalRandom=crypto.getRandomValues;
  crypto.getRandomValues=bytes=>{bytes[0]=0;return bytes;};
  try{
    const response=await call(f,{duelId:f.duel.id,actionId:'pvp-gear-effects-0001',expectedSeq:0,action:'attack'});
    assert.equal(response.status,200);
    const result=await response.json();
    assert.match(result.notice,/КРИТ/);
    assert.match(result.notice,/ДВОЙНОЙ УДАР/);
    assert.match(result.notice,/Контратака/);
    const saved=JSON.parse(f.duel.combat_json);
    assert.ok(saved.players[challenger].health<100,'counterattack damages the attacker');
    assert.ok(saved.players[challenged].health<100,'critical and double strike damage the defender');
  }finally{crypto.getRandomValues=originalRandom;}
});
