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
        if(sql.includes('SELECT id,challenger_id,challenged_id,status,combat_json,action_seq FROM pvp_duels'))return q.values[0]===duel.id&&(q.values[1]===challenger||q.values[1]===challenged)?{...duel}:null;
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
async function call(f,body){
  worker ||= (await import('../../workers/api/index.js')).default;
  return worker.fetch(new Request('https://api.example/api/pvp/action',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(body)}),{DB:f.DB});
}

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
      if(sql.includes('SELECT id,challenger_id,challenged_id,status,combat_json,action_seq FROM pvp_duels'))return {...duel};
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
    assert.equal((batchSql[4].sql.match(/\\?/g)||[]).length,batchSql[4].values.length,"PvP result INSERT placeholder count must match its bindings");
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
      if(sql.includes('SELECT id,challenger_id,challenged_id,status,combat_json,action_seq FROM pvp_duels'))return {...duel};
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
