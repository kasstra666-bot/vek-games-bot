const { test } = require('node:test');
const assert = require('node:assert/strict');
const { webcrypto } = require('node:crypto');
globalThis.crypto ||= webcrypto;
let worker;
const player='pvp-profile-owner',opponent='pvp-profile-opponent',token='pvp-profile-session';
test('public PvP profile returns power, class, generated gear and stats without Telegram IDs',async()=>{
 worker ||= (await import('../../workers/api/index.js')).default;
 const snapshot={level:12,playerClass:'soldier',health:110,equipment:{body:'gear_factory_body_legendary_3'},skills:{power:2,guard:1},artifacts:[],shelter:{medbay:1}};
 const DB={prepare(sql){const q={values:[],bind(...values){this.values=values;return this;},async first(){
  if(sql.includes('SELECT player_id FROM sessions'))return {player_id:player};
  if(sql.includes('SELECT p.public_id,p.first_name,p.username,s.snapshot_json'))return {public_id:'abcdef123456',first_name:'Сталкер',username:'stalker',snapshot_json:JSON.stringify(snapshot),rating:1120,wins:4,losses:2,played:6};
  return null;
 }};return q;}};
 const response=await worker.fetch(new Request('https://api.example/api/pvp/profile?publicId=abcdef123456',{headers:{authorization:'Bearer '+token}}),{DB});
 assert.equal(response.status,200);
 const result=await response.json(),profile=result.profile;
 assert.equal(profile.publicId,'abcdef123456');
 assert.equal(profile.playerClass,'soldier');
 assert.ok(profile.power>0);
 assert.equal(profile.equipment.body.rarity,'legendary');
 assert.match(profile.equipment.body.name,/Титановый/);
 assert.ok(profile.stats.defense>0);
 assert.equal(JSON.stringify(result).includes(player),false);
});
test('PvP matchmaking consent waits until both participants accept',async()=>{
 worker ||= (await import('../../workers/api/index.js')).default;
 const duelId='11111111-1111-4111-8111-111111111111',calls=[];
 const DB={prepare(sql){const q={values:[],bind(...values){this.values=values;return this;},async first(){
  if(sql.includes('SELECT player_id FROM sessions'))return {player_id:player};
  if(sql.includes('SELECT id,challenger_id,challenged_id,region_id,status,created_at,challenger_accepted,challenged_accepted'))return {id:duelId,challenger_id:player,challenged_id:opponent,region_id:'station',status:'pending',created_at:Math.floor(Date.now()/1000),challenger_accepted:0,challenged_accepted:0};
  if(sql.includes('SELECT challenger_accepted,challenged_accepted'))return {challenger_accepted:1,challenged_accepted:0};
  return null;
 },async run(){calls.push({sql,values:this.values});return {meta:{changes:1}};}};return q;}};
 const response=await worker.fetch(new Request('https://api.example/api/pvp/respond',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({duelId,accept:true})}),{DB});
 assert.equal(response.status,200);
 const result=await response.json();
 assert.equal(result.status,'waiting');
 assert.equal(result.acceptedByYou,true);
 assert.ok(calls.some(call=>call.sql.includes('challenger_accepted=1')));
});
test('PvP server rejects an action after its fifteen-second turn deadline',async()=>{
 worker ||= (await import('../../workers/api/index.js')).default;
 const now=Math.floor(Date.now()/1000),duelId='22222222-2222-4222-8222-222222222222';
 const duel={id:duelId,challenger_id:player,challenged_id:opponent,status:'active',combat_json:JSON.stringify({turn:player,players:{[player]:{health:100,energy:6},[opponent]:{health:100,energy:6}}}),action_seq:0,updated_at:now-16,turn_started_at:now-16};
 const DB={prepare(sql){const q={values:[],bind(...values){this.values=values;return this;},async first(){
  if(sql.includes('SELECT player_id FROM sessions'))return {player_id:player};
  if(sql.includes('SELECT duel_id,player_id,result_json FROM pvp_duel_actions'))return null;
  if(sql.includes('SELECT id,challenger_id,challenged_id,status,combat_json,action_seq,updated_at,turn_started_at'))return duel;
  return null;
 },async run(){throw new Error('expired action must not write');}};return q;}};
 const response=await worker.fetch(new Request('https://api.example/api/pvp/action',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({duelId,actionId:'pvp-deadline-action-01',expectedSeq:0,action:'attack'})}),{DB});
 assert.equal(response.status,409);
 assert.equal((await response.json()).error,'turn_expired');
});
