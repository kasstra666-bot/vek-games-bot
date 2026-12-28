const { test } = require('node:test');
const assert = require('node:assert/strict');
const { webcrypto } = require('node:crypto');
globalThis.crypto ||= webcrypto;

let worker;
const playerId = '424242';
function combatFixture() {
  const token = 'combat-test-session';
  const state = { health:100, level:1, xp:0, credits:20, playerClass:'scout', skills:{}, equipment:{}, inventory:{medkit:1}, shelter:{medbay:0} };
  const run = {
    id:'run-combat-0001', region_id:'station', task_index:0,
    encounter_json:JSON.stringify({name:'Туннельный мародёр',hp:80,maxHp:80,attack:7,agility:8,skill:'ambush',rarity:'common'}),
    combat_json:null, action_seq:0, last_action_id:null, status:'active'
  };
  let revision = 1, batchCalls = 0;
  const DB = {
    prepare(sql) {
      const statement = { sql, values:[], bind(...values){this.values=values;return this;},
        async first() {
          if (sql.includes('SELECT player_id FROM sessions')) return {player_id:playerId};
          if (sql.includes('SELECT id, region_id, task_index, encounter_json, combat_json')) return run.id===statement.values[0] ? {...run} : null;
          if (sql.includes('SELECT snapshot_json, revision')) return {snapshot_json:JSON.stringify(state),revision};
          return null;
        },
        async run(){return {meta:{changes:1}};}
      };
      return statement;
    },
    async batch(statements) {
      batchCalls++;
      const save=statements[0], exp=statements[1];
      if (Number(save.values[3])!==revision || run.status!=='active' || Number(run.action_seq)!==Number(save.values[6])) return [{meta:{changes:0}},{meta:{changes:0}}];
      Object.assign(state,JSON.parse(save.values[0])); revision++;
      run.combat_json=exp.values[0]; run.last_action_id=exp.values[1]; run.status=exp.values[2]; run.action_seq++;
      return [{meta:{changes:1}},{meta:{changes:1}}];
    }
  };
  return {token,state,run,DB,get batchCalls(){return batchCalls;}};
}
async function action(fixture, body) {
  worker ||= (await import('../../workers/api/index.js')).default;
  const response = await worker.fetch(new Request('https://api.example/api/expeditions/action',{
    method:'POST',
    headers:{authorization:'Bearer '+fixture.token,'content-type':'application/json'},
    body:JSON.stringify(body)
  }),{DB:fixture.DB});
  if (response.status >= 500) throw new Error(await response.text());
  return response;
}

test('server combat accepts a legal action and persists combat and player state',async()=>{
  const f=combatFixture();
  const response=await action(f,{runId:f.run.id,actionId:'action-0001',expectedSeq:0,action:'surge'});
  assert.equal(response.status,200);
  const result=await response.json();
  assert.equal(result.ok,true);
  assert.equal(result.actionSeq,1);
  assert.equal(result.cloudSave.revision,2);
  assert.equal(result.combat.nextDamageBoost,1.5);
  assert.equal(f.run.action_seq,1);
  assert.equal(f.run.last_action_id,'action-0001');
  assert.equal(f.batchCalls,1);
});

test('repeating the same action id returns its saved result without applying twice',async()=>{
  const f=combatFixture();
  const body={runId:f.run.id,actionId:'action-0002',expectedSeq:0,action:'surge'};
  const first=await action(f,body);
  assert.equal(first.status,200);
  const second=await action(f,body);
  assert.equal(second.status,200);
  const replay=await second.json();
  assert.equal(replay.replayed,true);
  assert.equal(replay.cloudSave.revision,2);
  assert.equal(f.run.action_seq,1);
  assert.equal(f.batchCalls,1);
});

test('server rejects stale action sequence and unknown combat action',async()=>{
  const f=combatFixture();
  const stale=await action(f,{runId:f.run.id,actionId:'action-0003',expectedSeq:1,action:'attack'});
  assert.equal(stale.status,409);
  assert.equal((await stale.json()).error,'stale_action');
  const invalid=await action(f,{runId:f.run.id,actionId:'action-0004',expectedSeq:0,action:'setHealth'});
  assert.equal(invalid.status,400);
  assert.equal((await invalid.json()).error,'invalid_combat_action');
  assert.equal(f.batchCalls,0);
});

test('server rejects combat requests without a valid session',async()=>{
  worker ||= (await import('../../workers/api/index.js')).default;
  const response=await worker.fetch(new Request('https://api.example/api/expeditions/action',{method:'POST',headers:{'content-type':'application/json'},body:'{}'}),{DB:{}});
  assert.equal(response.status,401);
});

test('winning against an ordinary enemy grants server rewards exactly once',async()=>{
  const f=combatFixture();
  f.run.encounter_json=JSON.stringify({name:'Повреждённый дрон',hp:1,maxHp:1,attack:7,agility:8,skill:'ambush',rarity:'common'});
  let result=null,winningBody=null;
  for(let seq=0;seq<10;seq++){
    winningBody={runId:f.run.id,actionId:'action-reward-'+seq,expectedSeq:seq,action:'attack'};
    const first=await action(f,winningBody);
    assert.equal(first.status,200);
    result=await first.json();
    if(result.status==='completed')break;
  }
  assert.equal(result.status,'completed');
  assert.ok(result.reward);
  const creditsAfterWin=f.state.credits;
  const xpAfterWin=f.state.xp;
  const inventoryAfterWin={...f.state.inventory};
  assert.ok(creditsAfterWin>20);
  assert.ok(xpAfterWin>0);
  const batchesAfterWin=f.batchCalls;
  const replay=await action(f,winningBody);
  assert.equal(replay.status,200);
  assert.equal((await replay.json()).replayed,true);
  assert.equal(f.state.credits,creditsAfterWin);
  assert.equal(f.state.xp,xpAfterWin);
  assert.deepEqual(f.state.inventory,inventoryAfterWin);
  assert.equal(f.batchCalls,batchesAfterWin);
});

test('ordinary combat victory advances expedition, story and shelter staff progression',async()=>{
  const f=combatFixture();
  f.run.encounter_json=JSON.stringify({name:'Повреждённый дрон',hp:1,maxHp:1,attack:1,agility:1,skill:'ambush',rarity:'common'});
  f.state.runs=4;
  f.state.shelterStaff={engineer:true,quartermaster:true,scout:true};
  f.state.shelterStaffProgress={
    engineer:{progress:2,rank:0},quartermaster:{progress:2,rank:0},scout:{progress:2,rank:0}
  };
  f.state.story={chapter:1,step:1,clues:[],choice:null,decisions:{},decisionIds:{},rewardsClaimed:[],completed:false};
  let result=null;
  for(let seq=0;seq<10;seq++){
    const response=await action(f,{runId:f.run.id,actionId:'action-progression-'+seq,expectedSeq:seq,action:'attack'});
    assert.equal(response.status,200);
    result=await response.json();
    if(result.status==='completed')break;
  }
  assert.equal(result.status,'completed');
  assert.equal(f.state.runs,5);
  assert.equal(f.state.story.step,2);
  assert.equal(f.state.story.clues.length,1);
  assert.deepEqual(f.state.shelterStaffProgress.quartermaster,{progress:0,rank:1});
  assert.deepEqual(f.state.shelterStaffProgress.scout,{progress:0,rank:1});
  assert.deepEqual(f.state.shelterStaffProgress.engineer,{progress:2,rank:0});
});

test('ordinary factory combat victory advances engineer staff progression',async()=>{
  const f=combatFixture();
  f.run.region_id='factory';
  f.run.encounter_json=JSON.stringify({name:'Повреждённый дрон',hp:1,maxHp:1,attack:1,agility:1,skill:'ambush',rarity:'common'});
  f.state.shelterStaff={engineer:true};
  f.state.shelterStaffProgress={engineer:{progress:2,rank:0}};
  let result=null;
  for(let seq=0;seq<10;seq++){
    const response=await action(f,{runId:f.run.id,actionId:'action-engineer-'+seq,expectedSeq:seq,action:'attack'});
    assert.equal(response.status,200);
    result=await response.json();
    if(result.status==='completed')break;
  }
  assert.equal(result.status,'completed');
  assert.deepEqual(f.state.shelterStaffProgress.engineer,{progress:0,rank:1});
});

test('server-authoritative stealth avoidance preserves the non-boss escape mechanic',async()=>{
  const f=combatFixture();
  const response=await action(f,{runId:f.run.id,actionId:'action-avoid-0001',expectedSeq:0,action:'avoid'});
  assert.equal(response.status,200);
  const result=await response.json();
  assert.equal(result.status,'abandoned');
  assert.equal(result.combat.avoided,true);
  assert.equal(result.combat.lost,undefined);
  assert.equal(result.combat.energy,2);
  assert.equal(result.combat.turns,0);
  assert.ok(f.state.health<100&&f.state.health>=1);
  assert.equal(f.state.credits,20);
  assert.equal(f.state.xp,0);
  assert.equal(f.run.status,'abandoned');
});

test('server rejects stealth avoidance against a boss without changing state',async()=>{
  const f=combatFixture();
  f.run.encounter_json=JSON.stringify({name:'Босс',hp:100,maxHp:100,attack:12,agility:5,skill:'boss_signal',rarity:'divine',boss:true});
  const response=await action(f,{runId:f.run.id,actionId:'action-avoid-boss',expectedSeq:0,action:'avoid'});
  assert.equal(response.status,409);
  assert.equal((await response.json()).error,'boss_cannot_avoid');
  assert.equal(f.run.action_seq,0);
  assert.equal(f.state.health,100);
  assert.equal(f.batchCalls,0);
});

test('server rejects unaffordable heavy attacks without consuming the turn',async()=>{
  const f=combatFixture();
  const response=await action(f,{runId:f.run.id,actionId:'action-heavy-low-energy',expectedSeq:0,action:'heavy'});
  assert.equal(response.status,409);
  assert.equal((await response.json()).error,'insufficient_energy');
  assert.equal(f.run.action_seq,0);
  assert.equal(f.state.health,100);
  assert.equal(f.batchCalls,0);
});

test('defend action costs no energy and still applies its defensive stance',async()=>{
  const f=combatFixture();
  const response=await action(f,{runId:f.run.id,actionId:'action-defend-free',expectedSeq:0,action:'defend'});
  assert.equal(response.status,200);
  const result=await response.json();
  assert.equal(result.ok,true);
  assert.equal(result.combat.defending,false);
  assert.equal(result.combat.playerArmor.turns,1);
  // The action itself is free; the server then restores 2 energy after the enemy turn.
  assert.equal(result.combat.energy,4);
  assert.match(result.notice,/Защитная стойка/);
  assert.equal(result.actionSeq,1);
  assert.equal(f.run.action_seq,1);
  assert.equal(f.batchCalls,1);
});

test('retreat ends the server expedition without granting combat rewards',async()=>{
  const f=combatFixture();
  const response=await action(f,{runId:f.run.id,actionId:'action-retreat-0001',expectedSeq:0,action:'flee'});
  assert.equal(response.status,200);
  const result=await response.json();
  assert.equal(result.status,'abandoned');
  assert.equal(result.combat.lost,true);
  assert.equal(result.reward,null);
  assert.ok(f.state.health<100&&f.state.health>=1);
  assert.equal(f.state.credits,20);
  assert.equal(f.state.xp,0);
  assert.equal(f.run.status,'abandoned');
  assert.equal(f.run.action_seq,1);
});

test('defeat ends the server expedition without a victory reward',async()=>{
  const f=combatFixture();
  f.state.health=1;
  f.run.encounter_json=JSON.stringify({name:'Тяжёлый мутант',hp:80,maxHp:80,attack:50,agility:1,skill:'ambush',rarity:'common'});
  const originalGetRandomValues=crypto.getRandomValues;
  crypto.getRandomValues=bytes=>{bytes.fill(0xffffffff);return bytes;};
  try{
    const response=await action(f,{runId:f.run.id,actionId:'action-defeat-0001',expectedSeq:0,action:'attack'});
    assert.equal(response.status,200);
    const result=await response.json();
    assert.equal(result.status,'abandoned');
    assert.equal(result.combat.lost,true);
    assert.equal(result.reward,null);
    assert.equal(f.state.health,1);
    assert.equal(f.state.credits,20);
    assert.equal(f.state.xp,0);
    assert.equal(f.run.status,'abandoned');
    assert.equal(f.run.action_seq,1);
  }finally{crypto.getRandomValues=originalGetRandomValues;}
});

test('simultaneous requests cannot apply the same combat sequence twice',async()=>{
  const f=combatFixture();
  const body={runId:f.run.id,actionId:'action-race-01',expectedSeq:0,action:'surge'};
  const secondBody={...body,actionId:'action-race-02'};
  const responses=await Promise.all([action(f,body),action(f,secondBody)]);
  assert.deepEqual(responses.map(r=>r.status).sort(),[200,409]);
  assert.equal(f.run.action_seq,1);
  assert.equal(f.batchCalls,1);
  const retry=await action(f,body);
  assert.equal(retry.status,200);
  assert.equal((await retry.json()).replayed,true);
  assert.equal(f.run.action_seq,1);
});


test('all four regional bosses advance through phase two and phase three with escalating attacks',async()=>{
  const originalGetRandomValues=crypto.getRandomValues;
  crypto.getRandomValues=bytes=>{bytes.fill(0);return bytes;};
  const bosses=[
    {region:'station',name:'Смотритель Нулевой платформы',baseAttack:9,moves:['boss_signal','drone_burst']},
    {region:'market',name:'Король Неон-маркета',baseAttack:12,moves:['frenzy','boss_crown']},
    {region:'park',name:'Прародитель мутаций',baseAttack:15,moves:['toxic','boss_spore']},
    {region:'factory',name:'Ядро-колосс Ω',baseAttack:18,moves:['fortify','boss_core']}
  ];
  try{
    for(const boss of bosses){
      const f=combatFixture();
      f.run.region_id=boss.region;
      const enemy={name:boss.name,hp:65,maxHp:100,attack:boss.baseAttack,baseAttack:boss.baseAttack,agility:5,skill:boss.moves[0],rarity:'divine',boss:true,bossRegion:boss.region,worldBoss:false,phase:1,statusResistances:{}};
      f.run.encounter_json=JSON.stringify(enemy);
      f.run.combat_json=JSON.stringify({...enemy,energy:2,maxEnergy:6,turns:0,taskIndex:0,enemyStatuses:{},playerStatuses:{}});
      const phaseTwoResponse=await action(f,{runId:f.run.id,actionId:'boss-phase-two-'+boss.region,expectedSeq:0,action:'attack'});
      assert.equal(phaseTwoResponse.status,200,boss.region+' phase two response');
      const phaseTwo=await phaseTwoResponse.json();
      assert.equal(phaseTwo.combat.phase,2,boss.region+' phase two');
      assert.equal(phaseTwo.combat.skill,boss.moves[0],boss.region+' phase two move');
      assert.equal(phaseTwo.combat.attack,Math.round(boss.baseAttack*1.22),boss.region+' phase two attack');
      assert.match(phaseTwo.notice,/ФАЗА 2/,boss.region+' phase two notice');

      const persisted=JSON.parse(f.run.combat_json);
      persisted.hp=30;
      persisted.phase=2;
      persisted.attack=Math.round(boss.baseAttack*1.22);
      persisted.skill=boss.moves[0];
      f.run.combat_json=JSON.stringify(persisted);
      const phaseThreeResponse=await action(f,{runId:f.run.id,actionId:'boss-phase-three-'+boss.region,expectedSeq:1,action:'attack'});
      assert.equal(phaseThreeResponse.status,200,boss.region+' phase three response');
      const phaseThree=await phaseThreeResponse.json();
      assert.equal(phaseThree.combat.phase,3,boss.region+' phase three');
      assert.equal(phaseThree.combat.skill,boss.moves[1],boss.region+' phase three move');
      assert.equal(phaseThree.combat.attack,Math.round(boss.baseAttack*1.48),boss.region+' phase three attack');
      assert.match(phaseThree.notice,/ФАЗА 3/,boss.region+' phase three notice');
    }
  }finally{crypto.getRandomValues=originalGetRandomValues;}
});

test('victory over every regional boss grants exactly one guaranteed regional artifact and boss reward',async()=>{
  const originalGetRandomValues=crypto.getRandomValues;
  crypto.getRandomValues=bytes=>{bytes.fill(0);return bytes;};
  const bosses=[
    {region:'station',name:'Смотритель Нулевой платформы',artifact:'Сердце последнего сигнала',stat:'agility'},
    {region:'market',name:'Король Неон-маркета',artifact:'Монета короля теней',stat:'strength'},
    {region:'park',name:'Прародитель мутаций',artifact:'Семя мирового древа',stat:'health'},
    {region:'factory',name:'Ядро-колосс Ω',artifact:'Призма сингулярности',stat:'defense'}
  ];
  try{
    for(const boss of bosses){
      const f=combatFixture();
      f.run.region_id=boss.region;
      f.run.encounter_json=JSON.stringify({name:boss.name,hp:1,maxHp:1,attack:1,baseAttack:1,agility:5,skill:'boss_signal',rarity:'divine',boss:true,bossRegion:boss.region,worldBoss:false,phase:1,statusResistances:{}});
      const body={runId:f.run.id,actionId:'boss-victory-'+boss.region,expectedSeq:0,action:'attack'};
      const response=await action(f,body);
      assert.equal(response.status,200,boss.region+' victory response');
      const result=await response.json();
      assert.equal(result.status,'completed',boss.region+' expedition completion');
      assert.equal(result.combat.defeated,true,boss.region+' boss defeated');
      assert.ok(result.reward,boss.region+' reward object');
      assert.ok(result.reward.artifact,boss.region+' guaranteed artifact');
      assert.equal(result.reward.artifact.region,boss.region);
      assert.equal(result.reward.artifact.name,boss.artifact);
      assert.ok(['common','uncommon','rare','epic','legendary'].includes(result.reward.artifact.rarity));
      assert.ok(Number(result.reward.xp)>0,boss.region+' XP reward');
      assert.ok(Number(result.reward.coins)>0,boss.region+' credit reward');
      assert.ok(Number(result.reward.artifact.bonus?.[boss.stat])>0,boss.region+' regional stat bonus');
      assert.equal(f.state.artifacts.length,1,boss.region+' exactly one artifact');
      assert.equal(f.state.bossesDefeated,1,boss.region+' boss counter');
      assert.equal(f.state.runs,1,boss.region+' completed run counter');
      assert.ok(f.state.xp>0||f.state.level>1,boss.region+' saved XP or level progression');
      assert.ok(f.state.level>1,boss.region+' level progression');
      assert.ok(f.state.credits>20,boss.region+' saved credits');
      assert.equal(f.run.status,'completed',boss.region+' server run status');
      const savedCredits=f.state.credits,savedXp=f.state.xp,savedArtifacts=f.state.artifacts.length;
      const replay=await action(f,body);
      assert.equal(replay.status,200,boss.region+' replay response');
      assert.equal((await replay.json()).replayed,true,boss.region+' replay marker');
      assert.equal(f.state.credits,savedCredits,boss.region+' no duplicate credits');
      assert.equal(f.state.xp,savedXp,boss.region+' no duplicate XP');
      assert.equal(f.state.artifacts.length,savedArtifacts,boss.region+' no duplicate artifact');
      assert.equal(f.state.bossesDefeated,1,boss.region+' no duplicate boss count');
      assert.equal(f.batchCalls,1,boss.region+' no duplicate persistence');
    }
  }finally{crypto.getRandomValues=originalGetRandomValues;}
});

test('server gear slot resolver accepts generated equipment across zones and slots',async()=>{
  const {serverGearSlot}=await import('../../workers/api/index.js');
  for(const zone of ['station','market','park','factory']){
    for(const slot of ['head','body','legs','feet','hands','back']){
      assert.equal(serverGearSlot('gear_'+zone+'_'+slot+'_common_1'),slot);
      assert.equal(serverGearSlot('gear_'+zone+'_'+slot+'_legendary_3'),slot);
    }
  }
  assert.equal(serverGearSlot('jacket'),'body');
  assert.equal(serverGearSlot('gear_station_head_divine_9'),null);
  assert.equal(serverGearSlot('gear_moon_head_common_1'),null);
  assert.equal(serverGearSlot('gear_station_weapon_common_1'),null);
});


test('generated gear variants have different stat profiles and six-piece set effects',async()=>{
  const {serverGeneratedGearBonus,serverGearEffects,serverGearSetBonus}=await import('../../workers/api/index.js');
  const scout=serverGeneratedGearBonus('gear_station_head_rare_1');
  const scavenger=serverGeneratedGearBonus('gear_station_head_rare_2');
  const guard=serverGeneratedGearBonus('gear_station_head_rare_3');
  assert.notDeepEqual(scout,scavenger);
  assert.notDeepEqual(scavenger,guard);
  assert.notDeepEqual(scout,guard);
  const slots=['head','body','legs','feet','hands','back'];
  const full={equipment:Object.fromEntries(slots.map(slot=>[slot,'gear_station_'+slot+'_rare_1']))};
  const partial={equipment:Object.fromEntries(slots.slice(0,5).map(slot=>[slot,'gear_station_'+slot+'_rare_1']))};
  const active=serverGearEffects(full),incomplete=serverGearEffects(partial);
  assert.ok(active.critChance>incomplete.critChance);
  assert.ok(active.doubleChance>incomplete.doubleChance);
  assert.equal(serverGearSetBonus('rare',0).critDamage,15.8);
  assert.ok(active.critDamage>incomplete.critDamage);
  const collector={equipment:Object.fromEntries(slots.map(slot=>[slot,'gear_market_'+slot+'_epic_2']))};
  const collectorEffects=serverGearEffects(collector);
  assert.ok(collectorEffects.lootChance>0);
  assert.ok(collectorEffects.doubleReward>0);
  const guardian={equipment:Object.fromEntries(slots.map(slot=>[slot,'gear_factory_'+slot+'_legendary_3']))};
  const guardianEffects=serverGearEffects(guardian);
  assert.ok(guardianEffects.damageReduction>0);
  assert.ok(guardianEffects.counterChance>0);
  assert.ok(guardianEffects.maxHealthBonus>0);
});
