const {test}=require('node:test');
const assert=require('node:assert/strict');
const {webcrypto}=require('node:crypto');
globalThis.crypto ||= webcrypto;
let worker;
const playerId='424242';
function fixture({turnPlayerId=playerId,actionSeq=0,lastActionId=null,lastResultJson=null}={}) {
  const token='pvp-session-token';
  const match={
    id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    challenge_id:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    challenger_id:playerId,opponent_id:'989898',
    state_json:JSON.stringify({players:{
      [playerId]:{id:playerId,name:'Путник',playerClass:'scout',stats:{strength:12,defense:8,agility:7},maxHp:100,hp:100,reduction:0,guard:false},
      '989898':{id:'989898',name:'Смотритель',playerClass:'soldier',stats:{strength:10,defense:10,agility:5},maxHp:110,hp:100,reduction:0,guard:false}
    },round:0,log:[]}),
    turn_player_id:turnPlayerId,action_seq:actionSeq,last_action_id:lastActionId,last_result_json:lastResultJson,status:'active',winner_id:null
  };
  const calls=[];
  const DB={
    prepare(sql){return {sql,values:[],bind(...values){this.values=values;return this;},
      async first(){
        calls.push({kind:'first',sql,values:this.values});
        if(sql.includes('SELECT player_id FROM sessions'))return {player_id:playerId};
        if(sql.includes('SELECT * FROM pvp_matches WHERE id=? AND (challenger_id=? OR opponent_id=?)'))return match.id===this.values[0]&&(match.challenger_id===this.values[1]||match.opponent_id===this.values[1])?{...match}:null;
        if(sql.includes('SELECT result_json FROM pvp_actions'))return null;
        return null;
      },
      async run(){calls.push({kind:'run',sql,values:this.values});return {meta:{changes:1}};}
    };},
    async batch(statements){
      const update=statements[0],v=update.values;
      if(match.status!=='active'||Number(match.action_seq)!==Number(v[9])||match.turn_player_id!==v[10])return [{meta:{changes:0}}];
      match.state_json=v[0];match.turn_player_id=v[1];match.action_seq++;match.last_action_id=v[2];match.last_result_json=v[3];match.status=v[4];match.winner_id=v[5];match.updated_at=v[6];match.finished_at=v[7];
      return Array.from({length:5},()=>({meta:{changes:1}}));
    }
  };
  return {token,match,DB,calls};
}
async function request(f,path,body){
  worker ||= (await import('../../workers/api/index.js')).default;
  return worker.fetch(new Request('https://api.example'+path,{method:body===undefined?'GET':'POST',
    headers:{authorization:'Bearer '+f.token,'content-type':'application/json'},
    ...(body===undefined?{}:{body:JSON.stringify(body)})}),{DB:f.DB});
}
test('PvP requires an authenticated participant and does not reveal Telegram IDs',async()=>{
  const f=fixture();
  const denied=await workerFetch(f);
  assert.equal(denied.status,401);
  const response=await request(f,'/api/pvp/match?id='+f.match.id);
  assert.equal(response.status,200);
  const json=await response.json();
  assert.equal(json.match.you.name,'Путник');
  assert.equal(json.match.opponent.name,'Смотритель');
  assert.equal(JSON.stringify(json).includes(playerId),false);
  assert.equal(JSON.stringify(json).includes('989898'),false);
});
async function workerFetch(f){
  worker ||= (await import('../../workers/api/index.js')).default;
  return worker.fetch(new Request('https://api.example/api/pvp/match?id='+f.match.id),{DB:f.DB});
}
test('PvP accepts only the current player turn and known actions',async()=>{
  const f=fixture({turnPlayerId:'989898'});
  const denied=await request(f,'/api/pvp/match/action',{matchId:f.match.id,actionId:'pvp-action-0001',expectedSeq:0,action:'attack'});
  assert.equal(denied.status,409);
  assert.equal((await denied.json()).error,'not_your_turn');
  const current=fixture();
  const invalid=await request(current,'/api/pvp/match/action',{matchId:current.match.id,actionId:'pvp-action-0002',expectedSeq:0,action:'grantLoot'});
  assert.equal(invalid.status,400);
  assert.equal((await invalid.json()).error,'invalid_pvp_action');
});
test('PvP attack is resolved on the server, advances turn and leaves character saves untouched',async()=>{
  const f=fixture();
  const result=await request(f,'/api/pvp/match/action',{matchId:f.match.id,actionId:'pvp-action-0003',expectedSeq:0,action:'attack'});
  assert.equal(result.status,200);
  const json=await result.json();
  assert.equal(json.actionSeq,1);
  assert.equal(json.status,'active');
  assert.equal(json.winner,null);
  assert.equal(f.match.action_seq,1);
  assert.equal(f.match.turn_player_id,'989898');
  const state=JSON.parse(f.match.state_json);
  assert.ok(state.players['989898'].hp<100);
  assert.equal(f.calls.some(call=>call.sql?.includes('UPDATE player_saves')),false);
});
test('PvP rejects stale and replayed concurrent sequences',async()=>{
  const f=fixture({actionSeq:1});
  const stale=await request(f,'/api/pvp/match/action',{matchId:f.match.id,actionId:'pvp-action-0004',expectedSeq:0,action:'attack'});
  assert.equal(stale.status,409);
  assert.equal((await stale.json()).error,'stale_action');
});

test('accepting a PvP challenge creates a frozen-stat match and reserves both players',async()=>{
  const challengeId='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const challenge={id:challengeId,challenger_id:'989898',target_id:playerId,status:'pending',expires_at:Math.floor(Date.now()/1000)+300};
  let match=null,accepted=false,lockSql='';
  const snapshot={playerClass:'scout',health:100,skills:{},equipment:{},artifacts:[],shelter:{}};
  const DB={
    prepare(sql){return {sql,values:[],bind(...values){this.values=values;return this;},
      async first(){
        if(sql.includes('SELECT player_id FROM sessions'))return {player_id:playerId};
        if(sql.includes('SELECT id,challenger_id,target_id,status,expires_at FROM pvp_challenges'))return {...challenge};
        if(sql.includes('SELECT id FROM pvp_matches WHERE status=') )return null;
        if(sql.includes('SELECT * FROM pvp_matches WHERE challenge_id=?'))return match;
        return null;
      },
      async all(){
        if(sql.includes('SELECT p.telegram_id,p.first_name,s.snapshot_json'))return {results:[
          {telegram_id:'989898',first_name:'Смотритель',snapshot_json:JSON.stringify(snapshot)},
          {telegram_id:playerId,first_name:'Путник',snapshot_json:JSON.stringify(snapshot)}
        ]};
        return {results:[]};
      },
      async run(){return {meta:{changes:1}};}
    };},
    async batch(statements){
      assert.match(statements[0].sql,/INSERT OR IGNORE INTO pvp_matches/);
      lockSql=statements[1].sql;
      assert.match(lockSql,/INSERT OR IGNORE INTO pvp_active_players/);
      assert.match(statements[2].sql,/UPDATE pvp_challenges SET status='accepted'/);
      const values=statements[0].values;
      match={id:values[0],challenge_id:values[1],challenger_id:values[2],opponent_id:values[3],state_json:values[4],turn_player_id:values[5],action_seq:0,status:'active',winner_id:null};
      accepted=true;challenge.status='accepted';
      return statements.map(()=>({meta:{changes:1}}));
    }
  };
  worker ||= (await import('../../workers/api/index.js')).default;
  const response=await worker.fetch(new Request('https://api.example/api/pvp/challenge/respond',{
    method:'POST',headers:{authorization:'Bearer '+ 'pvp-session-token','content-type':'application/json'},
    body:JSON.stringify({challengeId,accept:true})
  }),{DB});
  assert.equal(response.status,201);
  const body=await response.json();
  assert.equal(body.match.status,'active');
  assert.equal(body.match.turnPlayerId,'opponent');
  assert.equal(accepted,true);
  assert.ok(lockSql.includes('pvp_active_players'));
  assert.equal(JSON.stringify(body).includes(playerId),false);
});

test('PvP surrender ends the duel and assigns the opponent as winner',async()=>{
  const f=fixture();
  const result=await request(f,'/api/pvp/match/action',{matchId:f.match.id,actionId:'pvp-surrender-01',expectedSeq:0,action:'surrender'});
  assert.equal(result.status,200);
  const body=await result.json();
  assert.equal(body.status,'completed');
  assert.equal(body.winner,'opponent');
  assert.match(body.notice,/сдался/i);
  assert.equal(f.match.winner_id,'989898');
  assert.equal(f.match.turn_player_id,playerId);
});

test('PvP matchmaking reserves both players before removing queue entries',async()=>{
  const now=Math.floor(Date.now()/1000);
  const calls=[];let createdMatch=null;
  const token='queue-session-token';
  const snapshot={playerClass:'scout',health:100,skills:{},equipment:{},artifacts:[],shelter:{}};
  const DB={
    prepare(sql){return {sql,values:[],bind(...values){this.values=values;return this;},
      async first(){
        calls.push({kind:'first',sql,values:this.values});
        if(sql.includes('SELECT player_id FROM sessions'))return {player_id:playerId};
        if(sql.includes("SELECT id FROM pvp_matches WHERE status='active'"))return null;
        if(sql.includes('SELECT rating FROM pvp_ratings'))return {rating:1040};
        if(sql.includes('SELECT snapshot_json FROM player_saves'))return {snapshot_json:JSON.stringify(snapshot)};
        if(sql.includes('SELECT joined_at FROM pvp_matchmaking_queue'))return {joined_at:now-35};
        if(sql.includes('SELECT q.player_id,q.rating'))return {player_id:'989898',rating:1020,first_name:'Смотритель',snapshot_json:JSON.stringify(snapshot)};
        if(sql.includes("SELECT * FROM pvp_matches WHERE id=? AND status='active'"))return createdMatch;
        return null;
      },
      async run(){calls.push({kind:'run',sql,values:this.values});return {meta:{changes:1}};}
    };},
    async batch(statements){
      calls.push({kind:'batch',statements:statements.map(x=>({sql:x.sql,values:x.values}))});
      assert.match(statements[0].sql,/INSERT INTO pvp_challenges/);
      assert.match(statements[1].sql,/INSERT OR IGNORE INTO pvp_matches/);
      assert.match(statements[2].sql,/INSERT OR IGNORE INTO pvp_active_players/);
      assert.match(statements[4].sql,/DELETE FROM pvp_matchmaking_queue/);
      const v=statements[1].values;
      createdMatch={id:v[0],challenge_id:v[1],challenger_id:v[2],opponent_id:v[3],state_json:v[4],turn_player_id:v[5],action_seq:0,status:'active',winner_id:null};
      return statements.map(()=>({meta:{changes:1}}));
    }
  };
  worker ||= (await import('../../workers/api/index.js')).default;
  const response=await worker.fetch(new Request('https://api.example/api/pvp/queue/join',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:'{}'}),{DB});
  assert.equal(response.status,201);
  const result=await response.json();
  assert.equal(result.status,'matched');
  assert.equal(result.match.opponent.name,'Смотритель');
  assert.equal(calls.some(x=>x.kind==='batch'),true);
  const candidateQuery=calls.find(x=>x.kind==='first'&&x.sql.includes('SELECT q.player_id,q.rating'));
  assert.match(candidateQuery.sql,/MAX\(\?,MIN\(600,100\+CAST\(MAX\(0,\?-q\.joined_at\)\/15 AS INTEGER\)\*50\)\)/);
  assert.equal(candidateQuery.values[4],now);
});

test('PvP matchmaking widens the rating window while queued and counts earlier arrivals',async()=>{
  const now=Math.floor(Date.now()/1000),calls=[],token='queue-wait-token';
  const snapshot={playerClass:'scout',health:100,skills:{},equipment:{},artifacts:[],shelter:{}};
  const DB={
    prepare(sql){return {sql,values:[],bind(...values){this.values=values;return this;},
      async first(){
        calls.push({kind:'first',sql,values:this.values});
        if(sql.includes('SELECT player_id FROM sessions'))return {player_id:playerId};
        if(sql.includes("SELECT id FROM pvp_matches WHERE status='active'"))return null;
        if(sql.includes('SELECT rating FROM pvp_ratings'))return {rating:1000};
        if(sql.includes('SELECT snapshot_json FROM player_saves'))return {snapshot_json:JSON.stringify(snapshot)};
        if(sql.includes('SELECT joined_at FROM pvp_matchmaking_queue'))return {joined_at:now-100};
        if(sql.includes('SELECT q.player_id,q.rating'))return null;
        if(sql.includes('SELECT COUNT(*) AS ahead'))return {ahead:2};
        return null;
      },
      async run(){calls.push({kind:'run',sql,values:this.values});return {meta:{changes:1}};}
    };},
    async batch(){throw new Error('A match must not be created without a candidate');}
  };
  worker ||= (await import('../../workers/api/index.js')).default;
  const response=await worker.fetch(new Request('https://api.example/api/pvp/queue/join',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:'{}'}),{DB});
  assert.equal(response.status,200);
  const result=await response.json();
  assert.equal(result.status,'queued');
  assert.equal(result.waitedSeconds,100);
  assert.equal(result.ratingWindow,400);
  assert.equal(result.position,3);
  const candidateQuery=calls.find(x=>x.kind==='first'&&x.sql.includes('SELECT q.player_id,q.rating'));
  assert.equal(candidateQuery.values[3],400);
  const positionQuery=calls.find(x=>x.kind==='first'&&x.sql.includes('SELECT COUNT(*) AS ahead'));
  assert.match(positionQuery.sql,/joined_at<\?/);
});

test('PvP matchmaking cancellation removes only the authenticated player queue entry',async()=>{
  const calls=[],token='queue-cancel-token';
  const DB={
    prepare(sql){return {sql,values:[],bind(...values){this.values=values;return this;},
      async first(){
        calls.push({kind:'first',sql,values:this.values});
        if(sql.includes('SELECT player_id FROM sessions'))return {player_id:playerId};
        return null;
      },
      async run(){calls.push({kind:'run',sql,values:this.values});return {meta:{changes:1}};}
    };},
  };
  worker ||= (await import('../../workers/api/index.js')).default;
  const response=await worker.fetch(new Request('https://api.example/api/pvp/queue/cancel',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:'{}'}),{DB});
  assert.equal(response.status,200);
  assert.deepEqual(await response.json(),{ok:true,status:'cancelled'});
  const deletion=calls.find(x=>x.kind==='run'&&x.sql.includes('DELETE FROM pvp_matchmaking_queue'));
  assert.ok(deletion);
  assert.deepEqual(deletion.values,[playerId]);
});

test('PvP matchmaking recovers a match created by a concurrent queue request',async()=>{
  const now=Math.floor(Date.now()/1000),token='queue-race-token';
  const snapshot={playerClass:'scout',health:100,skills:{},equipment:{},artifacts:[],shelter:{}};
  const combatant=(id,name)=>({id,name,playerClass:'scout',stats:{strength:10,defense:8,agility:6},maxHp:100,hp:100,reduction:0,guard:false});
  const raceMatch={id:'cccccccc-cccc-4ccc-8ccc-cccccccccccc',status:'active',action_seq:0,
    turn_player_id:playerId,winner_id:null,
    state_json:JSON.stringify({players:{[playerId]:combatant(playerId,'Путник'),'989898':combatant('989898','Смотритель')},round:0,log:[]})};
  const calls=[];
  const DB={
    prepare(sql){return {sql,values:[],bind(...values){this.values=values;return this;},
      async first(){
        calls.push({kind:'first',sql,values:this.values});
        if(sql.includes('SELECT player_id FROM sessions'))return {player_id:playerId};
        if(sql.includes("SELECT id FROM pvp_matches WHERE status='active'"))return null;
        if(sql.includes('SELECT rating FROM pvp_ratings'))return {rating:1000};
        if(sql.includes('SELECT snapshot_json FROM player_saves'))return {snapshot_json:JSON.stringify(snapshot)};
        if(sql.includes('SELECT joined_at FROM pvp_matchmaking_queue'))return {joined_at:now-30};
        if(sql.includes('SELECT q.player_id,q.rating'))return {player_id:'989898',rating:1000,first_name:'Смотритель',snapshot_json:JSON.stringify(snapshot)};
        if(sql.includes("SELECT * FROM pvp_matches WHERE id=? AND status='active'"))return null;
        if(sql.includes('SELECT * FROM pvp_matches WHERE status=\'active\' AND (challenger_id=? OR opponent_id=?)'))return raceMatch;
        return null;
      },
      async run(){return {meta:{changes:1}};}
    };},
    async batch(){return [];}
  };
  worker ||= (await import('../../workers/api/index.js')).default;
  const response=await worker.fetch(new Request('https://api.example/api/pvp/queue/join',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:'{}'}),{DB});
  assert.equal(response.status,200);
  const result=await response.json();
  assert.equal(result.status,'matched');
  assert.equal(result.match.id,raceMatch.id);
  assert.equal(result.replayed,true);
  assert.ok(calls.some(x=>x.sql.includes('ORDER BY updated_at DESC LIMIT 1')));
});
