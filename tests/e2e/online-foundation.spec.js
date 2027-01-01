const { test, expect } = require('@playwright/test');

test.beforeEach(async ({ page }) => {
  await page.route('**/api/player/tutorial/complete', async route => {
    const payload = route.request().postDataJSON() || {};
    const snapshot = await page.evaluate(() => ({ ...state, tutorialCompleted: true, tutorialStep: 0 }));
    await route.fulfill({ json: {
      ok: true,
      snapshot,
      cloudSave: { schemaVersion: 1, revision: Number(payload.expectedRevision) || 1, updatedAt: 1 }
    }});
  });
});

test('online bootstrap waits for Telegram and does not expose a local-import path', async ({ page }) => {
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto('/');
  await expect(page.locator('#onlineStatus')).toContainText('ОЖИДАНИЕ TELEGRAM');
  await expect(page.locator('#home')).toBeVisible();
  await expect(page.locator('#credits')).not.toBeEmpty();
  await expect(page.locator('.online-import-btn')).toHaveCount(0);
  expect(pageErrors).toEqual([]);
});





test('Telegram trading terminal can escrow and cancel a shared market listing', async ({ page }) => {
  await page.route('https://telegram.org/js/telegram-web-app.js', route => route.fulfill({
    contentType:'application/javascript',
    body:'window.Telegram = { WebApp: { initData: "signed-market-data", ready() {}, expand() {} } };'
  }));
  await page.route('**/api/auth/telegram', route => route.fulfill({
    json:{ok:true,token:'market-token',expiresAt:Math.floor(Date.now()/1000)+3600,player:{id:'market-player'}}
  }));
  let revision=1,listed=false,cancelled=false;
  let snapshot={credits:100,xp:0,level:1,health:100,playerClass:'scout',classSelectionConfirmed:true,skillPoints:0,skills:{},
    inventory:{jacket:1,medkit:1,cell:2,scrap:5,fabric:3},equipment:{},shelter:{},shelterStaffProgress:{},
    artifacts:[],claimedMiniTasks:[],miniTaskBaselines:{runs_1:0},
    story:{chapter:1,step:0,clues:[],decisions:{},decisionIds:{},rewardsClaimed:[],completed:false}};
  await page.route('**/api/player/me', route => route.fulfill({json:{ok:true,cloudSave:{schemaVersion:1,revision,updatedAt:1},snapshot}}));
  let releaseStaleSave,staleSaveStarted=false;
  const staleSaveGate=new Promise(resolve=>{releaseStaleSave=resolve;});
  await page.route('**/api/player/save', async route => {
    staleSaveStarted=true;
    await staleSaveGate;
    await route.fulfill({json:{ok:true,schemaVersion:1,revision:1,updatedAt:1,snapshot:{...snapshot,inventory:{...snapshot.inventory,scrap:3}}}});
  });
  await page.route('**/api/market/listings', route => route.fulfill({json:{ok:true,listings:listed&&!cancelled?[{id:'market-listing-0001',itemId:'scrap',quantity:2,unitPrice:15,sellerTag:'ОПЕРАТИВНИК-AB123',mine:true}]:[],maxActiveListings:10,maxQuantity:99,maxUnitPrice:100000}}));
  let createPayload=null,cancelPayload=null;
  await page.route('**/api/market/listings/create', async route => {
    createPayload=route.request().postDataJSON();listed=true;snapshot={...snapshot,inventory:{...snapshot.inventory,scrap:3}};revision++;
    await route.fulfill({json:{ok:true,listing:{id:'market-listing-0001',itemId:'scrap',quantity:2,unitPrice:15,mine:true},snapshot,cloudSave:{schemaVersion:1,revision,updatedAt:revision}}});
  });
  await page.route('**/api/market/listings/cancel', async route => {
    cancelPayload=route.request().postDataJSON();cancelled=true;snapshot={...snapshot,inventory:{...snapshot.inventory,scrap:5}};revision++;
    await route.fulfill({json:{ok:true,listingId:'market-listing-0001',returned:2,snapshot,cloudSave:{schemaVersion:1,revision,updatedAt:revision}}});
  });
  await page.goto('/');
  await page.getByRole('button',{name:'Пропустить'}).click();
  await expect(page.locator('#onlineStatus')).toContainText('СЕТЬ:');
  await page.evaluate(()=>{show('shop');showShopTab('market')});
  await expect.poll(()=>staleSaveStarted).toBe(true);
  await page.locator('#marketItemId').selectOption('scrap');
  await page.locator('#marketQuantity').fill('2');
  await page.locator('#marketUnitPrice').fill('15');
  await page.getByRole('button',{name:'ВЫСТАВИТЬ ЛОТ'}).click();
  await expect.poll(()=>createPayload).toEqual({itemId:'scrap',quantity:2,unitPrice:15,expectedRevision:1});
  await expect(page.locator('#playerMarketListings')).toContainText('ТВОЙ ЛОТ');
  await page.getByRole('button',{name:'СНЯТЬ'}).click();
  await expect.poll(()=>cancelPayload).toEqual({listingId:'market-listing-0001',expectedRevision:2});
  releaseStaleSave();
  await expect(page.locator('#marketResult')).toContainText('Список предложений и облачный баланс синхронизированы.');
  const final=await page.evaluate(()=>({scrap:state.inventory.scrap,revision:window.VEK_ONLINE.cloudSave.revision}));
  expect(final.scrap).toBe(5);
  expect(final.revision).toBe(3);
});

test('Telegram city map displays the persistent shared world and active regional events', async ({ page }) => {
  await page.route('https://telegram.org/js/telegram-web-app.js', route => route.fulfill({
    contentType:'application/javascript',
    body:'window.Telegram = { WebApp: { initData: "signed-world-data", ready() {}, expand() {} } };'
  }));
  await page.route('**/api/auth/telegram', route => route.fulfill({
    json:{ok:true,token:'world-token',expiresAt:Math.floor(Date.now()/1000)+3600,player:{id:'world-player'}}
  }));
  const starter={credits:100,xp:0,level:1,health:100,playerClass:'scout',classSelectionConfirmed:true,skillPoints:0,skills:{},
    inventory:{jacket:1,medkit:1,cell:2,scrap:4,fabric:3},equipment:{},shelter:{},shelterStaffProgress:{},
    artifacts:[],claimedMiniTasks:[],miniTaskBaselines:{runs_1:0},
    story:{chapter:1,step:0,clues:[],decisions:{},decisionIds:{},rewardsClaimed:[],completed:false}};
  await page.route('**/api/player/me', route => route.fulfill({json:{ok:true,cloudSave:{schemaVersion:1,revision:1,updatedAt:1},snapshot:starter}}));
  await page.route('**/api/expeditions/active', route => route.fulfill({json:{ok:true,expedition:null}}));
  let presenceCalls=0;
  await page.route('**/api/world/presence', route => {presenceCalls++;return route.fulfill({json:{ok:true,onlineCount:7}});});
  await page.route('**/api/world/state', route => route.fulfill({json:{ok:true,cycleSeconds:21600,updatedAt:2,onlineCount:7,regions:[
    {region_id:'station',stability:72,threat:28,salvage_pressure:20,active_players:2,top_contributors:[{rank:1,firstName:'Ирма',influence:8},{rank:2,firstName:'Янек',influence:3},{rank:3,firstName:'Механик',influence:2}],my_contribution:{rank:4,influence:1},event_id:'signal_echo',event_title:'Эхо на частоте',event_description:'Под платформами повторяется неизвестный сигнал.',event_expires_at:21600},
    {region_id:'market',stability:52,threat:48,salvage_pressure:45,active_players:0,event_id:'black_exchange',event_title:'Чёрный обмен',event_description:'Ночной рынок открыл тайники.',event_expires_at:21600},
    {region_id:'park',stability:38,threat:62,salvage_pressure:65,active_players:0,event_id:'spore_bloom',event_title:'Споровое цветение',event_description:'Споры накрыли зелёную зону.',event_expires_at:21600},
    {region_id:'factory',stability:24,threat:76,salvage_pressure:80,active_players:1,event_id:'reactor_leak',event_title:'Утечка реактора',event_description:'В промышленном секторе растёт радиация.',event_expires_at:21600}
  ]}}));
  await page.goto('/');
  await expect(page.locator('#onlineStatus')).toContainText('СЕТЬ:');
  await expect.poll(()=>presenceCalls).toBeGreaterThan(0);
  await expect(page.locator('#sharedWorldState')).toContainText('АКТИВНЫЕ ОПЕРАТИВНИКИ · 7');
  await expect(page.locator('#sharedWorldState')).toContainText('В ЭКСПЕДИЦИИ · 2');
  await expect(page.locator('#sharedWorldState')).toContainText('ВКЛАД В ТЕКУЩЕЕ СОБЫТИЕ');
  await expect(page.locator('#sharedWorldState')).toContainText('1. Ирма');
  await expect(page.locator('#sharedWorldState')).toContainText('ВАШ ВКЛАД · МЕСТО 4');
  await page.evaluate(()=>{window.dispatchEvent(new Event('pagehide'));window.dispatchEvent(new Event('pageshow'));});
  await expect.poll(()=>presenceCalls).toBeGreaterThan(1);
  await page.evaluate(()=>show('worldmap'));
  await expect(page.locator('#sharedWorldState')).toContainText('УГРОЗА 76%');
  await expect(page.locator('#sharedWorldState')).toContainText('Утечка реактора');
});

test('Telegram artifact equipment and shelter staff decisions are cloud-authoritative', async ({ page }) => {
  await page.route('https://telegram.org/js/telegram-web-app.js', route => route.fulfill({
    contentType:'application/javascript',
    body:'window.Telegram = { WebApp: { initData: "signed-shelter-data", ready() {}, expand() {} } };'
  }));
  await page.route('**/api/auth/telegram', route => route.fulfill({
    json:{ok:true,token:'shelter-token',expiresAt:Math.floor(Date.now()/1000)+3600,player:{id:'shelter-player'}}
  }));
  let revision=1;
  let snapshot={credits:1000,xp:0,level:1,health:100,playerClass:'scout',classSelectionConfirmed:true,skillPoints:0,skills:{},
    inventory:{jacket:1,medkit:1,cell:8,scrap:15,fabric:10,circuit:2,herb:5},equipment:{},shelter:{},
    shelterStaff:{engineer:false,medic:false,quartermaster:false,scout:false},
    shelterStaffProgress:{engineer:{progress:0,rank:0},medic:{progress:0,rank:0},quartermaster:{progress:0,rank:0},scout:{progress:0,rank:0}},
    shelterStaffStories:{engineer:{stage:0,completed:false,choice:null},medic:{stage:0,completed:false,choice:null},quartermaster:{stage:0,completed:false,choice:null},scout:{stage:0,completed:false,choice:null}},
    shelterStaffBonds:{},artifacts:[{uid:'artifact-cloud-1',rarity:'rare',bonus:{agility:2},passive:'xp',passiveValue:6}],equippedArtifact:null,
    story:{chapter:1,step:0,clues:[],decisions:{},decisionIds:{},rewardsClaimed:[],completed:false},log:[]};
  await page.route('**/api/player/me', route => route.fulfill({json:{ok:true,cloudSave:{schemaVersion:1,revision,updatedAt:1},snapshot}}));
  const requests=[];
  await page.route('**/api/player/artifact/equip', async route => {
    const body=route.request().postDataJSON();requests.push({path:'artifact',body});
    snapshot={...snapshot,equippedArtifact:body.uid};revision++;
    await route.fulfill({json:{ok:true,equippedArtifact:body.uid,snapshot,cloudSave:{schemaVersion:1,revision,updatedAt:revision}}});
  });
  await page.route('**/api/player/staff/hire', async route => {
    const body=route.request().postDataJSON();requests.push({path:'hire',body});
    const costs={engineer:{credits:110,scrap:10,circuit:2},medic:{credits:100,fabric:8,herb:4}};
    const cost=costs[body.staffId];const inventory={...snapshot.inventory};for(const [key,value] of Object.entries(cost)){if(key==='credits')snapshot.credits-=value;else inventory[key]-=value;}
    snapshot={...snapshot,inventory,shelterStaff:{...snapshot.shelterStaff,[body.staffId]:true}};
    revision++;
    await route.fulfill({json:{ok:true,staffId:body.staffId,snapshot,cloudSave:{schemaVersion:1,revision,updatedAt:revision}}});
  });
  await page.route('**/api/player/staff/story', async route => {
    const body=route.request().postDataJSON();requests.push({path:'story',body});
    snapshot={...snapshot,shelterStaffStories:{...snapshot.shelterStaffStories,[body.staffId]:{stage:1,completed:false,choice:null}}};
    revision++;
    await route.fulfill({json:{ok:true,staffId:body.staffId,story:snapshot.shelterStaffStories[body.staffId],snapshot,cloudSave:{schemaVersion:1,revision,updatedAt:revision}}});
  });
  await page.route('**/api/player/staff/relation', async route => {
    const body=route.request().postDataJSON();requests.push({path:'relation',body});
    snapshot={...snapshot,shelterStaffBonds:{...snapshot.shelterStaffBonds,'engineer-medic':{bond:3,resolved:true,choice:body.choice}},
      inventory:{...snapshot.inventory,scrap:snapshot.inventory.scrap+3}};
    revision++;
    await route.fulfill({json:{ok:true,key:body.key,choice:body.choice,snapshot,cloudSave:{schemaVersion:1,revision,updatedAt:revision}}});
  });
  await page.goto('/');
  await expect(page.locator('#onlineStatus')).toContainText('СЕРВЕРНЫЙ ПЕРСОНАЖ ПОЛУЧЕН');
  await page.evaluate(async()=>{
    await equipArtifact('artifact-cloud-1');
    await hireShelterStaff('engineer');
    await hireShelterStaff('medic');
    await advanceShelterStory('engineer');
    await resolveShelterRelation('engineer-medic','power');
  });
  expect(requests.map(x=>x.path)).toEqual(['artifact','hire','hire','story','relation']);
  expect(requests.map(x=>x.body.expectedRevision)).toEqual([1,2,3,4,5]);
  const result=await page.evaluate(()=>({artifact:state.equippedArtifact,staff:state.shelterStaff,story:state.shelterStaffStories.engineer,bond:state.shelterStaffBonds['engineer-medic'],scrap:state.inventory.scrap}));
  expect(result.artifact).toBe('artifact-cloud-1');
  expect(result.staff.engineer).toBe(true);
  expect(result.staff.medic).toBe(true);
  expect(result.story.stage).toBe(1);
  expect(result.bond.resolved).toBe(true);
  expect(result.scrap).toBe(8);
});

test('Telegram survivor objective reward is claimed and hydrated from the server', async ({ page }) => {
  await page.route('https://telegram.org/js/telegram-web-app.js', route => route.fulfill({
    contentType:'application/javascript',
    body:'window.Telegram = { WebApp: { initData: "signed-objective-data", ready() {}, expand() {} } };'
  }));
  await page.route('**/api/auth/telegram', route => route.fulfill({
    json:{ok:true,token:'objective-token',expiresAt:Math.floor(Date.now()/1000)+3600,player:{id:'objective-player'}}
  }));
  const starter={credits:100,xp:0,level:1,health:100,playerClass:'scout',classSelectionConfirmed:true,skillPoints:0,skills:{},
    inventory:{jacket:1,medkit:1,cell:2,scrap:4,fabric:3},equipment:{},shelter:{},shelterStaffProgress:{},
    artifacts:[],runs:1,bossesDefeated:0,claimedMiniTasks:[],miniTaskBaselines:{runs_1:0},
    story:{chapter:1,step:0,clues:[],decisions:{},decisionIds:{},rewardsClaimed:[],completed:false},log:[]};
  await page.route('**/api/player/me', route => route.fulfill({json:{ok:true,cloudSave:{schemaVersion:1,revision:3,updatedAt:1},snapshot:starter}}));
  let claimPayload=null;
  await page.route('**/api/player/objectives/claim', async route => {
    claimPayload=route.request().postDataJSON();
    await route.fulfill({json:{ok:true,objective:{id:'runs_1',number:1,title:'Следопыт руин · этап 1',coins:8,xp:2,skillPoints:0,milestone:false,final:false},
      revision:4,updatedAt:2,cloudSave:{schemaVersion:1,revision:4,updatedAt:2},
      snapshot:{...starter,credits:108,xp:2,claimedMiniTasks:['runs_1'],miniTaskBaselines:{runs_2:1},log:['Мини-задание 1/100 выполнено']}}});
  });
  await page.goto('/');
  await expect(page.locator('#onlineStatus')).toContainText('СЕРВЕРНЫЙ ПЕРСОНАЖ ПОЛУЧЕН');
  await page.evaluate(async()=>{await claimMiniTask('runs_1')});
  await expect.poll(()=>claimPayload).toEqual({taskId:'runs_1',expectedRevision:3});
  await expect(page.locator('#credits')).toHaveText('108');
  await expect(page.locator('#homeMiniCount')).toContainText('1 / 100');
});

test('online client no longer exposes a local-save import control', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(() => ({
    statusExists: !!document.getElementById('onlineStatus'),
    importButtons: document.querySelectorAll('.online-import-btn').length,
    clientSource: [...document.scripts].find(script => script.src.includes('online-client.js'))?.src || ''
  }));
  expect(result.statusExists).toBeTruthy();
  expect(result.importButtons).toBe(0);
  expect(result.clientSource).toContain('online-client.js');
});


test('Telegram UI hydrates from the cloud snapshot and routes class selection to the server', async ({ page }) => {
  await page.route('https://telegram.org/js/telegram-web-app.js', route => route.fulfill({
    contentType: 'application/javascript',
    body: 'window.Telegram = { WebApp: { initData: "signed-test-init-data", ready() {}, expand() {} } };'
  }));
  await page.route('**/api/auth/telegram', route => route.fulfill({
    json: { token: 'test-token', expiresAt: Math.floor(Date.now() / 1000) + 3600, player: { id: '424242' } }
  }));
  await page.route('**/api/player/me', route => route.fulfill({
    json: { ok: true, cloudSave: { schemaVersion: 1, revision: 4, updatedAt: 1 }, snapshot: {
      credits: 100, xp: 0, level: 1, health: 100, playerClass: 'scout', classSelectionConfirmed: false,
      skillPoints: 0, skills: {}, inventory: { jacket: 1, medkit: 1, cell: 2, scrap: 4, fabric: 3 }
    } }
  }));
  let classPayload = null;
  await page.route('**/api/player/class/select', async route => {
    classPayload = route.request().postDataJSON();
    await route.fulfill({ json: { ok: true, playerClass: 'soldier', health: 120, classChangedAt: Date.now(), revision: 5,
      snapshot: { credits: 100, xp: 0, level: 1, health: 120, playerClass: 'soldier', classChangedAt: Date.now(),
        classSelectionConfirmed: true, skillPoints: 0, skills: {}, inventory: { jacket: 1, medkit: 1, cell: 2, scrap: 4, fabric: 3 } } } });
  });
  await page.addInitScript(() => localStorage.setItem('vek-demo-save', JSON.stringify({ credits: 999999, level: 99, inventory: { core: 999 } })));
  await page.goto('/');
  await expect(page.locator('#onlineStatus')).toContainText('ПЕРСОНАЖ ПОЛУЧЕН');
  await page.evaluate(() => setClass('soldier'));
  await expect.poll(() => classPayload).toEqual({ playerClass: 'soldier', expectedRevision: 4 });
  const result = await page.evaluate(() => ({
    playerClass: window.VEK_ONLINE.snapshot.playerClass,
    revision: window.VEK_ONLINE.cloudSave.revision,
    credits: document.querySelector('#credits')?.textContent
  }));
  expect(result).toEqual({ playerClass: 'soldier', revision: 5, credits: '100' });
  const localSave = await page.evaluate(() => JSON.parse(localStorage.getItem('vek-demo-save')));
  expect(localSave).toEqual({ credits: 999999, level: 99, inventory: { core: 999 } });
});

test('Telegram skill upgrades use the server snapshot and revision', async ({ page }) => {
  await page.route('https://telegram.org/js/telegram-web-app.js', route => route.fulfill({
    contentType: 'application/javascript',
    body: 'window.Telegram = { WebApp: { initData: "signed-test-init-data", ready() {}, expand() {} } };'
  }));
  await page.route('**/api/auth/telegram', route => route.fulfill({
    json: { token: 'test-token', expiresAt: Math.floor(Date.now() / 1000) + 3600, player: { id: '424242' } }
  }));
  await page.route('**/api/player/me', route => route.fulfill({
    json: { ok: true, cloudSave: { schemaVersion: 1, revision: 7, updatedAt: 1 }, snapshot: {
      credits: 100, xp: 0, level: 1, health: 100, playerClass: 'scout', classSelectionConfirmed: true, tutorialCompleted: true,
      skillPoints: 3, skills: {}, inventory: { jacket: 1, medkit: 1, cell: 2, scrap: 4, fabric: 3 }
    } }
  }));
  let upgradePayload = null;
  await page.route('**/api/player/skills/upgrade', async route => {
    upgradePayload = route.request().postDataJSON();
    await route.fulfill({ json: { ok: true, skillId: 'power', level: 1, skillPoints: 2, revision: 8,
      snapshot: { credits: 100, xp: 0, level: 1, health: 100, playerClass: 'scout', classSelectionConfirmed: true,
        skillPoints: 2, skills: { power: 1 }, inventory: { jacket: 1, medkit: 1, cell: 2, scrap: 4, fabric: 3 } } } });
  });
  await page.goto('/');
  await expect(page.locator('#onlineStatus')).toContainText('ПЕРСОНАЖ ПОЛУЧЕН');
  await page.evaluate(() => show('profile'));
  const assaultBranch = page.locator('details.talent-branch[data-branch="assault"]');
  await assaultBranch.locator('summary').click();
  await expect(assaultBranch).toHaveAttribute('open', '');
  await page.evaluate(() => upgradeSkill('power'));
  await expect.poll(() => upgradePayload).toEqual({ skillId: 'power', expectedRevision: 7 });
  const result = await page.evaluate(() => ({
    level: window.VEK_ONLINE.snapshot.skills.power,
    points: window.VEK_ONLINE.snapshot.skillPoints,
    revision: window.VEK_ONLINE.cloudSave.revision
  }));
  expect(result).toEqual({ level: 1, points: 2, revision: 8 });
  await expect(page.locator('details.talent-branch[data-branch="assault"]')).toHaveAttribute('open', '');
});


test('clean-start Telegram player gets server combat without importing any local save', async ({ page }, testInfo) => {
  const pageErrors=[];
  page.on('pageerror',error=>pageErrors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem('vek-demo-save', JSON.stringify({ credits: 999999, level: 99, inventory: { core: 999 } }));
  });
  await page.route('https://telegram.org/js/telegram-web-app.js', route => route.fulfill({
    contentType:'application/javascript',
    body:'window.Telegram = { WebApp: { initData: "signed-clean-start-data", ready() {}, expand() {} } };'
  }));
  await page.route('**/api/auth/telegram', route => route.fulfill({
    json:{ok:true,token:'clean-start-token',expiresAt:Math.floor(Date.now()/1000)+3600,player:{id:'clean-player'}}
  }));
  const starter={credits:100,xp:0,level:1,health:100,playerClass:'scout',classSelectionConfirmed:true,skillPoints:0,skills:{},inventory:{medkit:1,cell:2,scrap:4,fabric:3},equipment:{},shelter:{},artifacts:[],shelterStaffProgress:{}};
  let tutorialCompleted=false;
  await page.route('**/api/player/me', route => route.fulfill({json:{ok:true,cloudSave:{schemaVersion:1,revision:1,updatedAt:1},snapshot:{...starter,tutorialCompleted}}}));
  await page.route('**/api/player/tutorial/complete', async route => {
    tutorialCompleted=true;
    const payload=route.request().postDataJSON()||{};
    await route.fulfill({json:{ok:true,snapshot:{...starter,tutorialCompleted:true,tutorialStep:0},
      cloudSave:{schemaVersion:1,revision:Number(payload.expectedRevision)||1,updatedAt:1}}});
  });
  await page.route('**/api/expeditions/active', route => route.fulfill({json:{ok:true,expedition:null}}));
  let migrationCalls=0, actionPayload=null, actionCalls=0;
  await page.route('**/api/player/migrate', route => { migrationCalls++; return route.fulfill({status:404,json:{error:'not_found'}}); });
  await page.route('**/api/expeditions/start', route => route.fulfill({json:{
    ok:true,runId:'run-clean-0001',regionId:'station',taskIndex:0,
    enemy:{name:'Туннельный мародёр',hp:40,maxHp:40,attack:7,agility:8,skill:'ambush',rarity:'common'}
  }}));
  const updated={...starter,health:93,xp:23,credits:108,inventory:{...starter.inventory,scrap:5}};
  await page.route('**/api/expeditions/action', async route => {
    actionCalls++;actionPayload=route.request().postDataJSON();
    await new Promise(resolve=>setTimeout(resolve,120));
    await route.fulfill({json:{ok:true,action:'attack',actionSeq:1,status:'completed',notice:'Победа: +23 XP, +8 ₡.',reward:{xp:23,coins:8,drop:'scrap',qty:1},
      combat:{name:'Туннельный мародёр',hp:0,maxHp:40,attack:7,agility:8,skill:'ambush',energy:3,maxEnergy:6,turns:1,defeated:true,reward:{xp:23,coins:8,drop:'scrap',qty:1},enemyStatuses:{},playerStatuses:{}},
      player:{health:93,maxHealth:100,xp:23,level:1,credits:108,inventory:{...starter.inventory,scrap:5}},
      snapshot:updated,cloudSave:{schemaVersion:1,revision:2,updatedAt:2}}});
  });
  await page.route('**/api/player/save', route => route.fulfill({json:{ok:true,schemaVersion:1,revision:2,updatedAt:2,snapshot:updated}}));
  await page.goto('/');
  await expect(page.locator('#onlineStatus')).toContainText('СЕРВЕРНЫЙ ПЕРСОНАЖ ПОЛУЧЕН');
  await expect.poll(()=>page.evaluate(()=>window.VEK_ONLINE?.combatReady)).toBe(true);
  await expect(page.locator('#tutorialOverlay')).toBeVisible();
  await page.getByRole('button',{name:'Пропустить'}).click();
  await expect(page.locator('#tutorialOverlay')).toBeHidden();
  await page.reload();
  await expect(page.locator('#onlineStatus')).toContainText('СЕРВЕРНЫЙ ПЕРСОНАЖ ПОЛУЧЕН');
  await expect(page.locator('#tutorialOverlay')).toHaveCount(0);
  await page.locator('.nav button[data-page="worldmap"]').click();
  await page.getByRole('button',{name:/Открыть экспедиции: Станция/}).click();
  await page.locator('#missionArea .mission-option').first().click();
  await page.getByRole('button',{name:/Вступить в бой/}).click();
  if(testInfo.project.name.includes('mobile')) {
    const finalCommand=page.locator('#missionArea .combat-actions button').last();
    await finalCommand.scrollIntoViewIfNeeded();
    const clearance=await page.evaluate(()=>{
      const button=document.querySelector('#missionArea .combat-actions button:last-child');
      const nav=document.querySelector('.nav');
      const b=button?.getBoundingClientRect(),n=nav?.getBoundingClientRect();
      return {buttonBottom:b?.bottom||0,navTop:n?.top||0,paddingBottom:parseFloat(getComputedStyle(document.querySelector('.app')).paddingBottom)};
    });
    expect(clearance.paddingBottom).toBeGreaterThanOrEqual(116);
    expect(clearance.buttonBottom).toBeLessThanOrEqual(clearance.navTop+1);
  }
  await page.locator('#missionArea').screenshot({path:testInfo.outputPath('combat-before-turn.png'),animations:'disabled'});
  const enemyArtDiagnostics = await page.locator('#missionArea .combat-enemy-art').evaluate(async element => {
    const image = element.querySelector('.combat-enemy-sprite');
    const rect = element.getBoundingClientRect();
    if (image && !image.complete) await new Promise((resolve, reject) => {
      image.addEventListener('load', resolve, { once: true });
      image.addEventListener('error', reject, { once: true });
    });
    const style=image?getComputedStyle(image):null;
    return {className:element.className,artIndex:element.dataset.artIndex,imageSrc:image?.getAttribute('src'),imageComplete:image?.complete,naturalWidth:image?.naturalWidth,naturalHeight:image?.naturalHeight,imageWidth:image?Math.round(image.getBoundingClientRect().width):0,imageHeight:image?Math.round(image.getBoundingClientRect().height):0,opacity:style?.opacity,visibility:style?.visibility,display:style?.display,width:Math.round(rect.width),height:Math.round(rect.height)};
  });
  expect(enemyArtDiagnostics.imageSrc, 'live enemy must use its unique authored local portrait: ' + JSON.stringify(enemyArtDiagnostics)).toBe('./assets/enemies/enemy-01.svg');
  expect(enemyArtDiagnostics.imageComplete).toBeTruthy();
  expect(enemyArtDiagnostics.naturalWidth).toBe(600);
  expect(enemyArtDiagnostics.naturalHeight).toBe(600);
  expect(enemyArtDiagnostics.imageWidth).toBeGreaterThan(40);
  expect(enemyArtDiagnostics.imageHeight).toBeGreaterThan(40);
  if(testInfo.project.name.includes('mobile')) {
    expect(enemyArtDiagnostics.width).toBeLessThanOrEqual(120);
    expect(enemyArtDiagnostics.height).toBeGreaterThanOrEqual(98);
    expect(enemyArtDiagnostics.height).toBeLessThanOrEqual(120);
    expect(Math.abs(enemyArtDiagnostics.height / enemyArtDiagnostics.width - 1)).toBeLessThanOrEqual(.1);
  } else {
    expect(Math.abs(enemyArtDiagnostics.width-enemyArtDiagnostics.height)).toBeLessThanOrEqual(1);
  }
  expect(enemyArtDiagnostics.opacity).toBe('1');
  expect(enemyArtDiagnostics.visibility).toBe('visible');
  await page.locator('#missionArea .combat-enemy-art').screenshot({path:testInfo.outputPath('combat-enemy-art-only.png'),animations:'disabled'});
  const attackButton=page.getByRole('button',{name:/Обычная атака/});
  await attackButton.evaluate(button=>{button.click();button.click();});
  await expect(page.locator('#missionArea')).toContainText('Противник повержен!');
  expect(actionCalls).toBe(1);
  expect(actionPayload).toMatchObject({runId:'run-clean-0001',expectedSeq:0,action:'attack'});
  await page.locator('#missionArea').screenshot({path:testInfo.outputPath('combat-victory.png'),animations:'disabled'});
  await page.getByRole('button',{name:/Продолжить исследование/}).click();
  await expect(page.locator('#missionArea .mission-options')).toBeVisible();
  await expect(page.locator('#missionArea .event-box')).toHaveCount(0);
  expect(migrationCalls).toBe(0);
  const result=await page.evaluate(()=>({credits:document.querySelector('#credits')?.textContent,health:window.VEK_ONLINE.snapshot.health,revision:window.VEK_ONLINE.cloudSave.revision}));
  expect(result).toEqual({credits:'108',health:93,revision:2});
  const legacy=await page.evaluate(()=>JSON.parse(localStorage.getItem('vek-demo-save')));
  expect(legacy.credits).toBe(999999);
  expect(pageErrors).toEqual([]);
});


test('Telegram campaign final mission starts a server-authored story boss', async ({ page }, testInfo) => {
  await page.route('https://telegram.org/js/telegram-web-app.js', route => route.fulfill({
    contentType:'application/javascript',
    body:'window.Telegram = { WebApp: { initData: "signed-boss-data", ready() {}, expand() {} } };'
  }));
  await page.route('**/api/auth/telegram', route => route.fulfill({
    json:{ok:true,token:'boss-token',expiresAt:Math.floor(Date.now()/1000)+3600,player:{id:'boss-player'}}
  }));
  const starter={credits:100,xp:0,level:1,health:100,playerClass:'scout',classSelectionConfirmed:true,skillPoints:0,skills:{},
    inventory:{jacket:1,medkit:1,cell:2,scrap:4,fabric:3},equipment:{},shelter:{},shelterStaffProgress:{},
    tutorialCompleted:true,tutorialStep:0,artifacts:[],story:{chapter:1,step:3,clues:['a','b','c'],decisions:{},decisionIds:{},rewardsClaimed:[],completed:false}};
  await page.route('**/api/player/me', route => route.fulfill({json:{ok:true,cloudSave:{schemaVersion:1,revision:3,updatedAt:1},snapshot:starter}}));
  await page.route('**/api/expeditions/active', route => route.fulfill({json:{ok:true,expedition:null}}));
  let startPayload=null;
  await page.route('**/api/expeditions/start', async route => {
    startPayload=route.request().postDataJSON();
    await route.fulfill({json:{ok:true,runId:'boss-run-ui-0001',regionId:'station',taskIndex:2,event:null,
      enemy:{name:'Смотритель Нулевой платформы',hp:110,maxHp:110,attack:9,baseAttack:9,agility:5,skill:'boss_signal',rarity:'divine',
        boss:true,bossRegion:'station',phase:1,statusResistances:{stun:.35,bleed:.15}}}});
  });
  await page.goto('/');
  await expect(page.locator('#onlineStatus')).toContainText('СЕРВЕРНЫЙ ПЕРСОНАЖ ПОЛУЧЕН');
  await expect.poll(()=>page.evaluate(()=>window.VEK_ONLINE?.combatReady)).toBe(true);
  await expect.poll(()=>page.evaluate(()=>state.tutorialCompleted)).toBe(true);
  await page.evaluate(()=>show('adventure'));
  await expect(page.locator('#adventure')).toHaveClass(/active/);
  await page.evaluate(async()=>{chosen='station';await startMission(2)});
  await expect.poll(()=>startPayload).toEqual({regionId:'station',taskIndex:2});
  const combat=await page.evaluate(()=>({boss:activeRun?.combat?.boss,name:activeRun?.combat?.name,artIndex:activeRun?.combat?.artIndex}));
  expect(combat).toEqual({boss:true,name:'Смотритель Нулевой платформы',artIndex:3});
  const bossArt=page.locator('#missionArea .combat-enemy-art.boss-art');
  await expect(bossArt).toBeVisible();
  const renderedBoss=await bossArt.evaluate(el=>{
    const frame=el.getBoundingClientRect(),sprite=el.querySelector('img.combat-boss-sprite');
    const spriteRect=sprite?.getBoundingClientRect();
    return {spriteSource:sprite?.getAttribute('src')||'',spriteDisplay:sprite?getComputedStyle(sprite).display:'missing',spriteWidthRatio:spriteRect? spriteRect.width/frame.width:0,spriteHeightRatio:spriteRect? spriteRect.height/frame.height:0,width:frame.width,height:frame.height,phase:el.dataset.bossPhase,region:el.dataset.bossRegion};
  });
  expect(renderedBoss.spriteSource,'boss must render the dedicated local 12-frame atlas image').toBe('./assets/boss-phase-atlas.svg');
  expect(renderedBoss.spriteDisplay).toBe('block');
  expect(renderedBoss.spriteWidthRatio).toBeGreaterThan(3.7);
  expect(renderedBoss.spriteWidthRatio).toBeLessThan(4.2);
  expect(renderedBoss.spriteHeightRatio).toBeGreaterThan(2.7);
  expect(renderedBoss.spriteHeightRatio).toBeLessThan(3.2);
  expect(renderedBoss.width).toBeGreaterThan(80);
  expect(Number(renderedBoss.phase)).toBeGreaterThanOrEqual(1);
  expect(Number(renderedBoss.phase)).toBeLessThanOrEqual(3);
  expect(['station','market','park','factory']).toContain(renderedBoss.region);
  expect(renderedBoss.height).toBeGreaterThan(80);
  await page.locator('#missionArea').screenshot({path:testInfo.outputPath('boss-combat-before-turn.png'),animations:'disabled'});
});

test('Telegram cloud character with zero health cannot start a local expedition', async ({ page }) => {
  await page.route('https://telegram.org/js/telegram-web-app.js', route => route.fulfill({
    contentType:'application/javascript',
    body:'window.Telegram = { WebApp: { initData: "signed-zero-health-data", ready() {}, expand() {} } };'
  }));
  await page.route('**/api/auth/telegram', route => route.fulfill({
    json:{ok:true,token:'zero-health-token',expiresAt:Math.floor(Date.now()/1000)+3600,player:{id:'zero-health-player'}}
  }));
  const starter={credits:100,xp:0,level:1,health:0,playerClass:'scout',classSelectionConfirmed:true,skillPoints:0,skills:{},inventory:{medkit:0,cell:2,scrap:4,fabric:3},equipment:{},shelter:{},artifacts:[],shelterStaffProgress:{}};
  await page.route('**/api/player/me', route => route.fulfill({json:{ok:true,cloudSave:{schemaVersion:1,revision:1,updatedAt:1},snapshot:starter}}));
  await page.route('**/api/expeditions/active', route => route.fulfill({json:{ok:true,expedition:null}}));
  let startCalls=0;
  await page.route('**/api/expeditions/start', route => {startCalls++;return route.fulfill({json:{ok:true,runId:'must-not-start',enemy:{name:'Туннельный мародёр',hp:40,maxHp:40,attack:7,agility:8,skill:'ambush',rarity:'common'}}});});
  await page.goto('/');
  await expect(page.locator('#onlineStatus')).toContainText('СЕРВЕРНЫЙ ПЕРСОНАЖ ПОЛУЧЕН');
  await expect.poll(()=>page.evaluate(()=>window.VEK_ONLINE?.combatReady)).toBe(true);
  await page.evaluate(async()=>{chosen='station';await startMission(0)});
  await expect(page.locator('#missionArea')).toContainText('Недостаточно здоровья для экспедиции');
  expect(startCalls).toBe(0);
});


test('Telegram non-combat expedition event is resolved by the server', async ({ page }) => {
  await page.route('https://telegram.org/js/telegram-web-app.js', route => route.fulfill({
    contentType:'application/javascript',
    body:'window.Telegram = { WebApp: { initData: "signed-event-data", ready() {}, expand() {} } };'
  }));
  await page.route('**/api/auth/telegram', route => route.fulfill({
    json:{ok:true,token:'event-token',expiresAt:Math.floor(Date.now()/1000)+3600,player:{id:'event-player'}}
  }));
  const starter={credits:100,xp:0,level:1,health:100,playerClass:'scout',classSelectionConfirmed:true,skillPoints:0,skills:{},
    inventory:{jacket:1,medkit:1,cell:2,scrap:4,fabric:3},equipment:{},shelter:{medbay:0,generator:0,radio:0,workshop:0},
    shelterStaff:{},shelterStaffProgress:{},shelterStaffStories:{},artifacts:[],runs:0,log:[]};
  await page.route('**/api/player/me', route => route.fulfill({json:{ok:true,cloudSave:{schemaVersion:1,revision:1,updatedAt:1},snapshot:starter}}));
  await page.route('**/api/expeditions/active', route => route.fulfill({json:{ok:true,expedition:null}}));
  let startCalls=0;
  await page.route('**/api/expeditions/start', route => {
    startCalls++;
    return route.fulfill({json:{ok:true,runId:'event-run-000'+startCalls,regionId:'station',taskIndex:0,enemy:null,
      event:{rarity:'common',title:'Брошенный рюкзак',place:'Платформа станции «Эхо»',desc:'У колонны забыли потёртый рюкзак.',choices:[
        ['careful','Проверить рюкзак','Осмотреть находку.'],['search','Вскрыть на месте','Забрать всё ценное.']
      ]},serverAuthoritative:true}});
  });
  let payload=null,eventCalls=0;
  const updated={...starter,credits:112,health:99,xp:17,inventory:{...starter.inventory,cell:3},runs:1};
  await page.route('**/api/expeditions/event/resolve', async route => {
    eventCalls++;payload=route.request().postDataJSON();
    await new Promise(resolve=>setTimeout(resolve,120));
    await route.fulfill({json:{ok:true,status:'completed',choice:'careful',snapshot:updated,
      cloudSave:{schemaVersion:1,revision:2,updatedAt:2},
      outcome:{coins:12,xp:17,damage:1,regen:0,guaranteedItem:'cell',guaranteedQty:1,drop:null,gearDrop:null}}});
  });
  await page.goto('/');
  await expect(page.locator('#onlineStatus')).toContainText('СЕРВЕРНЫЙ ПЕРСОНАЖ ПОЛУЧЕН');
  await expect.poll(()=>page.evaluate(()=>window.VEK_ONLINE?.combatReady)).toBe(true);
  await page.getByRole('button',{name:'Пропустить'}).click();
  await page.locator('.nav button[data-page="worldmap"]').click();
  await page.getByRole('button',{name:/Открыть экспедиции: Станция/}).click();
  await page.locator('#missionArea .mission-option').first().click();
  await expect(page.locator('#missionArea .event-box')).toContainText('Брошенный рюкзак');
  const eventChoice=page.getByRole('button',{name:/Проверить рюкзак/});
  await eventChoice.evaluate(button=>{button.click();button.click();});
  await expect(page.locator('#missionArea')).toContainText('Награда получена');
  expect(eventCalls).toBe(1);
  expect(payload).toMatchObject({runId:'event-run-0001',expectedSeq:0,expectedRevision:1,choiceId:'careful'});
  const result=await page.evaluate(()=>({credits:window.VEK_ONLINE.snapshot.credits,revision:window.VEK_ONLINE.cloudSave.revision}));
  expect(result).toEqual({credits:112,revision:2});
  await expect(page.locator('#missionArea .loot-item .item-art')).toBeVisible();
  await expect(page.locator('#missionArea .loot-item .item-art .item-gear-art svg')).toHaveAttribute('viewBox', '0 0 100 100');
  await page.getByRole('button',{name:'Повторить исследование'}).click();
  await expect.poll(()=>startCalls).toBe(2);
  await expect(page.locator('#missionArea .event-box')).toContainText('Брошенный рюкзак');
});


test('Telegram campaign choice is sent to the server and cloud story snapshot is applied', async ({ page }) => {
  await page.route('https://telegram.org/js/telegram-web-app.js', route => route.fulfill({
    contentType:'application/javascript',
    body:'window.Telegram = { WebApp: { initData: "signed-story-data", ready() {}, expand() {} } };'
  }));
  await page.route('**/api/auth/telegram', route => route.fulfill({
    json:{ok:true,token:'story-token',expiresAt:Math.floor(Date.now()/1000)+3600,player:{id:'story-player'}}
  }));
  const starter={credits:100,xp:0,level:1,health:100,playerClass:'scout',classSelectionConfirmed:true,skillPoints:0,skills:{},
    inventory:{jacket:1,medkit:1,cell:2,scrap:4,fabric:3},equipment:{},shelter:{medbay:0,generator:0,radio:0,workshop:0},
    shelterStaff:{},shelterStaffProgress:{},shelterStaffStories:{},shelterStaffBonds:{},artifacts:[],runs:0,log:[],
    story:{chapter:1,step:4,clues:['Улика 1','Улика 2','Улика 3'],choice:null,decisions:{},decisionIds:{},rewardsClaimed:[1],completed:false,rewardClaimed:true}};
  await page.route('**/api/player/me', route => route.fulfill({json:{ok:true,cloudSave:{schemaVersion:1,revision:7,updatedAt:1},snapshot:starter}}));
  await page.route('**/api/expeditions/active', route => route.fulfill({json:{ok:true,expedition:null}}));
  let payload=null;
  await page.route('**/api/story/action', async route => {
    payload=route.request().postDataJSON();
    const updated={...starter,story:{...starter.story,chapter:2,step:0,decisions:{1:'Передать командиру'},decisionIds:{1:'shared'},choice:null},log:['Сюжетное решение · Глава 1: Передать командиру']};
    await route.fulfill({json:{ok:true,story:updated.story,snapshot:updated,cloudSave:{schemaVersion:1,revision:8,updatedAt:2}}});
  });
  await page.goto('/');
  await expect(page.locator('#onlineStatus')).toContainText('СЕРВЕРНЫЙ ПЕРСОНАЖ ПОЛУЧЕН');
  await expect.poll(()=>page.evaluate(()=>window.VEK_ONLINE?.combatReady)).toBe(true);
  await page.getByRole('button',{name:'Пропустить'}).click();
  await page.locator('.more-nav-trigger').click();
  await page.locator('#moreNav button[data-page="story"]').click();
  await page.getByRole('button',{name:/Передать командиру/}).click();
  await expect(page.locator('#storyContent')).toContainText('Глава II');
  expect(payload).toMatchObject({action:'choice',choiceId:'shared',expectedRevision:7});
  const result=await page.evaluate(()=>({chapter:window.VEK_ONLINE.snapshot.story.chapter,revision:window.VEK_ONLINE.cloudSave.revision}));
  expect(result).toEqual({chapter:2,revision:8});
});


test('Telegram story boss is started and defeated only through the server combat API', async ({ page }) => {
  const pageErrors=[];
  page.on('pageerror',error=>pageErrors.push(error.message));
  await page.route('https://telegram.org/js/telegram-web-app.js',route=>route.fulfill({
    contentType:'application/javascript',
    body:'window.Telegram = { WebApp: { initData: "signed-boss-data", ready() {}, expand() {} } };'
  }));
  await page.route('**/api/auth/telegram',route=>route.fulfill({
    json:{ok:true,token:'boss-token',expiresAt:Math.floor(Date.now()/1000)+3600,player:{id:'boss-player'}}
  }));
  const starter={credits:100,xp:0,level:1,health:100,playerClass:'soldier',classSelectionConfirmed:true,skillPoints:0,skills:{},
    inventory:{medkit:1,cell:2,scrap:4,fabric:3},equipment:{},shelter:{medbay:0},shelterStaffProgress:{scout:{rank:0}},
    shelterStaff:{},shelterStaffStories:{},shelterStaffBonds:{},artifacts:[],runs:0,bossesDefeated:0,log:[],
    story:{chapter:1,step:3,clues:['a','b'],choice:null,decisions:{},decisionIds:{},rewardsClaimed:[],completed:false}};
  await page.route('**/api/player/me',route=>route.fulfill({json:{ok:true,cloudSave:{schemaVersion:1,revision:3,updatedAt:1},snapshot:starter}}));
  await page.route('**/api/expeditions/active',route=>route.fulfill({json:{ok:true,expedition:null}}));
  let startPayload=null,actionPayload=null;
  await page.route('**/api/expeditions/start',async route=>{
    startPayload=route.request().postDataJSON();
    await route.fulfill({json:{ok:true,runId:'story-boss-run-01',regionId:'station',taskIndex:2,event:null,
      enemy:{name:'Смотритель Нулевой платформы',boss:true,bossRegion:'station',hp:100,maxHp:100,attack:8,baseAttack:8,
        agility:5,skill:'boss_signal',rarity:'divine',phase:1,statusResistances:{stun:.35,bleed:.15}}}});
  });
  const reward={xp:125,coins:115,artifact:{uid:'boss-artifact-1',region:'station',name:'Сердце последнего сигнала',rarity:'rare'},regen:0};
  const completed={...starter,credits:215,xp:25,health:100,runs:1,bossesDefeated:1,
    artifacts:[reward.artifact],story:{...starter.story,step:4},log:['Победа над боссом Смотритель Нулевой платформы']};
  await page.route('**/api/expeditions/action',async route=>{
    actionPayload=route.request().postDataJSON();
    await route.fulfill({json:{ok:true,action:'attack',actionSeq:1,status:'completed',notice:'Босс повержен.',effect:'win',reward,
      combat:{name:'Смотритель Нулевой платформы',boss:true,hp:0,maxHp:100,attack:8,baseAttack:8,agility:5,skill:'boss_signal',
        phase:1,energy:5,maxEnergy:6,turns:1,defeated:true,reward},player:{health:100,maxHealth:100,xp:25,level:1,credits:215,inventory:starter.inventory}}});
  });
  await page.route('**/api/player/save',route=>route.fulfill({json:{ok:true,schemaVersion:1,revision:5,updatedAt:2,snapshot:completed}}));
  await page.goto('/');
  await expect(page.locator('#onlineStatus')).toContainText('СЕРВЕРНЫЙ ПЕРСОНАЖ ПОЛУЧЕН');
  await expect.poll(()=>page.evaluate(()=>window.VEK_ONLINE?.combatReady)).toBe(true);
  await page.evaluate(async()=>{const expedition=await window.VEK_ONLINE.startExpedition('station',2);await window.VEK_ONLINE.submitCombatAction(expedition.runId,'boss-action-0001',0,'attack');await window.VEK_ONLINE.refreshCloudSnapshot();});
  expect(startPayload).toMatchObject({regionId:'station',taskIndex:2});
  expect(actionPayload).toMatchObject({runId:'story-boss-run-01',action:'attack',expectedSeq:0});
  const result=await page.evaluate(()=>({bosses:window.VEK_ONLINE.snapshot.bossesDefeated,
    artifact:window.VEK_ONLINE.snapshot.artifacts[0]?.name,storyStep:window.VEK_ONLINE.snapshot.story.step,
    revision:window.VEK_ONLINE.cloudSave.revision}));
  expect(result).toEqual({bosses:1,artifact:'Сердце последнего сигнала',storyStep:4,revision:5});
  expect(pageErrors).toEqual([]);
});

test('Telegram network page exposes a private contact code and supports sending friend requests', async ({ page }) => {
  await page.route('https://telegram.org/js/telegram-web-app.js', route => route.fulfill({contentType:'application/javascript',body:'window.Telegram = { WebApp: { initData: "signed-social-data", ready() {}, expand() {} } };'}));
  await page.route('**/api/auth/telegram', route => route.fulfill({json:{ok:true,token:'social-token',expiresAt:Math.floor(Date.now()/1000)+3600,player:{id:'social-player',publicId:'a1b2c3d4e5f6'}}}));
  const starter={credits:100,xp:0,level:1,health:100,playerClass:'scout',classSelectionConfirmed:true,skillPoints:0,skills:{},inventory:{jacket:1,medkit:1,cell:2,scrap:4,fabric:3},equipment:{},shelter:{},shelterStaffProgress:{},artifacts:[],claimedMiniTasks:[],miniTaskBaselines:{runs_1:0},story:{chapter:1,step:0,clues:[],decisions:{},decisionIds:{},rewardsClaimed:[],completed:false}};
  await page.route('**/api/player/me',route=>route.fulfill({json:{ok:true,cloudSave:{schemaVersion:1,revision:1,updatedAt:1},snapshot:starter}}));
  await page.route('**/api/expeditions/active',route=>route.fulfill({json:{ok:true,expedition:null}}));
  let sent=null;
  await page.route('**/api/social/overview',route=>route.fulfill({json:{ok:true,profile:{publicId:'a1b2c3d4e5f6'},friends:[{publicId:'onlinefriend01',firstName:'Ворон',online:true,level:8,playerClass:'scout'},{publicId:'offlinefriend1',firstName:'Пепел',online:false,level:3,playerClass:'medic'}],incoming:[],outgoing:sent?[{publicId:'0f1e2d3c4b5a',firstName:'Сана'}]:[]}}));
  await page.route('**/api/social/friends/request',async route=>{sent=route.request().postDataJSON();await route.fulfill({status:201,json:{ok:true,status:'pending',publicId:sent.publicId}});});
  await page.goto('/');
  await page.getByRole('button',{name:'Пропустить'}).click();
  await page.locator('.more-nav-trigger').click();
  await page.locator('#moreNav button[data-page="network"]').click();
  await expect(page.locator('#socialOwnCode')).toContainText('a1b2c3d4e5f6');
  await expect(page.locator('#socialFriends')).toContainText('Ворон');
  await expect(page.locator('#socialFriends')).toContainText('В СЕТИ');
  await expect(page.locator('#socialFriends')).toContainText('Пепел');
  await expect(page.locator('#socialFriends')).toContainText('НЕ В СЕТИ');
  await page.locator('#friendCodeInput').fill('0f1e2d3c4b5a');
  await page.locator('#friendRequestButton').click();
  await expect(page.locator('#socialStatus')).toContainText('ЗАПРОС ОТПРАВЛЕН');
  expect(sent).toEqual({publicId:'0f1e2d3c4b5a'});
  await expect(page.locator('#socialOutgoing')).toContainText('Сана');
});


test('Telegram squad panel starts a shared assault and submits a server-authoritative action',async({page})=>{
  await page.route('https://telegram.org/js/telegram-web-app.js',route=>route.fulfill({contentType:'application/javascript',body:'window.Telegram = { WebApp: { initData: "signed-squad-data", ready() {}, expand() {} } };'}));
  await page.route('**/api/auth/telegram',route=>route.fulfill({json:{ok:true,token:'squad-token',expiresAt:Math.floor(Date.now()/1000)+3600,player:{id:'squad-player'}}}));
  let revision=1,assault=null,startPayload=null,actionPayload=null,eventPayload=null;
  let snapshot={credits:100,xp:0,level:1,health:100,playerClass:'soldier',classSelectionConfirmed:true,skillPoints:0,skills:{},inventory:{medkit:1,scrap:4},equipment:{},shelter:{},shelterStaffProgress:{},artifacts:[],claimedMiniTasks:[],miniTaskBaselines:{runs_1:0},story:{chapter:1,step:0,clues:[],decisions:{},decisionIds:{},rewardsClaimed:[],completed:false}};
  const squad={id:7,name:'Пепел',leader:true,members:[{publicId:'aaaaaaaaaaaa',firstName:'Командир',role:'leader',level:1,playerClass:'soldier',online:true}]};
  await page.route('**/api/player/me',route=>route.fulfill({json:{ok:true,cloudSave:{schemaVersion:1,revision,updatedAt:revision},snapshot}}));
  await page.route('**/api/player/save',route=>route.fulfill({json:{ok:true,schemaVersion:1,revision,updatedAt:revision,snapshot}}));
  await page.route('**/api/expeditions/active',route=>route.fulfill({json:{ok:true,expedition:null}}));
  await page.route('**/api/social/overview',route=>route.fulfill({json:{ok:true,profile:{publicId:'aaaaaaaaaaaa'},friends:[],incoming:[],outgoing:[]}}));
  await page.route('**/api/social/squad',route=>route.fulfill({json:{ok:true,squad,invitations:[]}}));
  await page.route('**/api/social/squad/assault',route=>route.fulfill({json:{ok:true,assault}}));
  await page.route('**/api/social/squad/assault/start',async route=>{
    startPayload=route.request().postDataJSON();
    assault={runId:'squad-run-0001',regionId:'market',taskIndex:0,combat:{name:'Неоновый рейдер',hp:40,maxHp:40},actionSeq:0,status:'active',members:[{publicId:'aaaaaaaaaaaa',firstName:'Командир',status:'active',online:true,contribution:0,health:100,energy:6,self:true},{publicId:'bbbbbbbbbbbb',firstName:'Разведчик',status:'active',online:false,contribution:0,health:90,energy:6,self:false}]};
    await route.fulfill({json:{ok:true,assault}});
  });
  await page.route('**/api/social/squad/assault/action',async route=>{
    actionPayload=route.request().postDataJSON();revision++;
    snapshot={...snapshot,credits:110,xp:10,health:98};
    assault={...assault,combat:{...assault.combat,hp:0},actionSeq:1,status:'active',stageType:'intermission',taskIndex:0,members:[{...assault.members[0],contribution:40,health:98,energy:5},assault.members[1]]};
    await route.fulfill({json:{ok:true,status:'active',stageType:'intermission',actionSeq:1,notice:'ЦЕЛЬ УНИЧТОЖЕНА',reward:{shares:[{firstName:'Командир',xp:8,credits:8},{firstName:'Разведчик',xp:2,credits:2}]},snapshot,cloudSave:{schemaVersion:1,revision,updatedAt:revision}}});
  });
  await page.route('**/api/social/squad/assault/advance',async route=>{
    assault={...assault,stageType:'event',event:{rarity:'common',title:'СЛЕДЫ В ТУННЕЛЕ',place:'НИЖНЯЯ ПЛАТФОРМА',desc:'У стены найден запечатанный контейнер.',choices:[['careful','ПРОВЕРИТЬ','Осмотреть замок и забрать содержимое безопасно.'],['search','ВСКРЫТЬ','Открыть контейнер силой.']]},combat:{},taskIndex:1,actionSeq:2,status:'active'};
    await route.fulfill({json:{ok:true,assault}});
  });
  await page.route('**/api/social/squad/assault/event/resolve',async route=>{
    eventPayload=route.request().postDataJSON();revision++;snapshot={...snapshot,xp:15,credits:115};
    assault={...assault,stageType:'intermission',event:{...assault.event,lastResult:true},actionSeq:3,status:'active'};
    await route.fulfill({json:{ok:true,status:'active',stageType:'intermission',actionSeq:3,outcome:{xp:10,coins:5},reward:{shares:[{firstName:'Командир',xp:7,credits:4},{firstName:'Разведчик',xp:3,credits:1}]},snapshot,cloudSave:{schemaVersion:1,revision,updatedAt:revision}}});
  });
  await page.goto('/');
  await page.getByRole('button',{name:'Пропустить'}).click();
  await page.locator('.more-nav-trigger').click();
  await page.locator('#moreNav button[data-page="network"]').click();
  await expect(page.locator('#squadAssaultPanel')).toBeVisible();
  await expect(page.locator('#squadContent')).toContainText('В СЕТИ');
  await page.locator('#squadAssaultRegion').selectOption('market');
  await page.getByRole('button',{name:'НАЧАТЬ ВЫЛАЗКУ'}).click();
  await expect.poll(()=>startPayload).toEqual({regionId:'market',taskIndex:0});
  await expect(page.locator('#squadAssaultContent')).toContainText('Командир · ТЫ · В СЕТИ');
  await expect(page.locator('#squadAssaultContent')).toContainText('Разведчик · НЕТ СВЯЗИ');
  await page.getByRole('button',{name:'АТАКА · 1'}).click();
  await expect.poll(()=>actionPayload).toMatchObject({runId:'squad-run-0001',expectedSeq:0,action:'attack'});
  await expect(page.locator('#squadAssaultContent')).toContainText('ЦЕЛЬ УНИЧТОЖЕНА');
  await expect(page.locator('#squadAssaultContent')).toContainText('РАСПРЕДЕЛЕНИЕ ДОБЫЧИ · ПО ВКЛАДУ');
  await expect(page.locator('#squadAssaultContent')).toContainText('+8 XP · +8 ₡');
  await expect(page.locator('#squadAssaultContent')).toContainText('+2 XP · +2 ₡');
  await page.getByRole('button',{name:'ПРОДОЛЖИТЬ МАРШРУТ'}).click();
  await expect(page.locator('#squadAssaultContent')).toContainText('СЛЕДЫ В ТУННЕЛЕ');
  await page.getByRole('button',{name:/ПРОВЕРИТЬ/}).click();
  await expect.poll(()=>eventPayload).toMatchObject({runId:'squad-run-0001',expectedSeq:2,choiceId:'careful'});
  await expect(page.locator('#squadAssaultContent')).toContainText('ЭТАП ЗАВЕРШЁН');
  await expect(page.locator('#squadAssaultContent')).toContainText('+7 XP · +4 ₡');
  await expect(page.locator('#squadAssaultContent')).toContainText('+3 XP · +1 ₡');
});

test('production browser entry is blocked until Telegram online authentication', async ({ page }) => {
  await page.route('https://telegram.org/**', route => route.fulfill({
    status: 200,
    contentType: 'application/javascript',
    body: ''
  }));
  await page.goto('/');
  await expect(page.locator('#onlineGate')).toBeVisible();
  await expect(page.locator('#onlineGate')).toContainText('Для браузерной версии войдите через Telegram.');
  await expect(page.locator('#onlineGate a')).toHaveAttribute('href', 'https://t.me/Vekgame_bot');
  await expect(page.locator('#onlineStatus')).toContainText('ОЖИДАНИЕ TELEGRAM');
});

test('browser Telegram login widget opens a server-backed character session', async ({ page }) => {
  await page.route('https://telegram.org/**', route => route.fulfill({
    status: 200,
    contentType: 'application/javascript',
    body: ''
  }));
  let authPayload = null;
  await page.route('**/api/auth/telegram-widget', async route => {
    authPayload = route.request().postDataJSON();
    await route.fulfill({ json: {
      ok: true,
      token: 'browser-login-session',
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
      player: { id: '424242', publicId: 'abcdef123456', firstName: 'Browser' }
    }});
  });
  await page.route('**/api/player/me', route => route.fulfill({ json: {
    ok: true,
    playerId: '424242',
    cloudSave: { schemaVersion: 1, revision: 1, updatedAt: 1234 },
    snapshot: { level: 1, xp: 0, credits: 100, health: 100, playerClass: 'scout', inventory: {}, equipment: {}, skills: {}, shelter: {}, shelterStaffProgress: {}, artifacts: [] }
  }}));
  await page.route('**/api/expeditions/active', route => route.fulfill({ json: { expedition: null } }));
  await page.route('**/api/world/state', route => route.fulfill({ json: { ok: true, cycleSeconds: 21600, regions: [] } }));
  await page.goto('/');
  await expect(page.locator('#onlineGate')).toBeVisible();
  await expect(page.locator('#telegramLoginWidget script')).toHaveAttribute('data-telegram-login', 'Vekgame_bot');
  await page.evaluate(() => window.onTelegramAuth({
    id: 424242, first_name: 'Browser', username: 'browser_user',
    auth_date: Math.floor(Date.now() / 1000), hash: 'mocked-by-api-route'
  }));
  await expect(page.locator('#onlineGate')).toBeHidden();
  await expect(page.locator('#onlineStatus')).toContainText('СЕРВЕРНЫЙ ПЕРСОНАЖ ПОЛУЧЕН');
  expect(authPayload).toMatchObject({ id: 424242, first_name: 'Browser', username: 'browser_user' });
});


test('post-campaign contract launches a server-authorized regional boss hunt',async({page})=>{
  const pageErrors=[];page.on('pageerror',error=>pageErrors.push(error.message));
  await page.route('https://telegram.org/js/telegram-web-app.js',route=>route.fulfill({
    contentType:'application/javascript',
    body:'window.Telegram = { WebApp: { initData: "signed-world-contract-data", ready() {}, expand() {} } };'
  }));
  await page.route('**/api/auth/telegram',route=>route.fulfill({json:{
    ok:true,token:'world-contract-token',expiresAt:Math.floor(Date.now()/1000)+3600,player:{id:'world-contract-player'}
  }}));
  const snapshot={credits:100,xp:0,level:1,health:100,playerClass:'soldier',classSelectionConfirmed:true,skillPoints:0,skills:{},
    inventory:{medkit:1,scrap:4,fabric:3},equipment:{},shelter:{},shelterStaffProgress:{},artifacts:[],tutorialCompleted:true,
    worldOps:{contracts:{station:{runs:2,bossDone:false,cycle:0},market:{runs:0,bossDone:false,cycle:0},park:{runs:0,bossDone:false,cycle:0},factory:{runs:0,bossDone:false,cycle:0}}},
    story:{chapter:4,step:0,clues:[],decisions:{},decisionIds:{},rewardsClaimed:[],completed:true,finalEnding:'rewrite'}};
  await page.route('**/api/player/me',route=>route.fulfill({json:{ok:true,cloudSave:{schemaVersion:1,revision:4,updatedAt:1},snapshot}}));
  await page.route('**/api/expeditions/active',route=>route.fulfill({json:{ok:true,expedition:null}}));
  await page.route('**/api/world/state',route=>route.fulfill({json:{ok:true,cycleSeconds:21600,onlineCount:1,regions:[]}}));
  let startPayload=null;
  await page.route('**/api/expeditions/start',async route=>{
    startPayload=route.request().postDataJSON();
    await route.fulfill({json:{ok:true,runId:'world-hunt-run-0001',regionId:'station',taskIndex:0,event:null,
      enemy:{name:'Смотритель Нулевой платформы',hp:180,maxHp:180,attack:12,baseAttack:12,agility:5,skill:'boss_signal',
        rarity:'divine',boss:true,worldBoss:true,bossRegion:'station',phase:1,statusResistances:{stun:.35,bleed:.15}}}});
  });
  await page.goto('/');
  await expect(page.locator('#onlineStatus')).toContainText('СЕРВЕРНЫЙ ПЕРСОНАЖ ПОЛУЧЕН');
  await page.evaluate(()=>show('story'));
  await expect(page.locator('#postCampaignBoard')).toContainText('ЦЕЛЬ ОБНАРУЖЕНА');
  await page.locator('#postCampaignBoard .operation-hunt').first().click();
  await page.locator('#missionArea .mission-option').first().click();
  await expect.poll(()=>startPayload).toMatchObject({regionId:'station',taskIndex:0,worldBoss:true});
  await expect(page.locator('#missionArea')).toContainText('Смотритель Нулевой платформы');
  expect(pageErrors).toEqual([]);
});

test('post-campaign contract claim is server-backed and refreshes the board',async({page})=>{
  await page.route('https://telegram.org/js/telegram-web-app.js',route=>route.fulfill({
    contentType:'application/javascript',
    body:'window.Telegram = { WebApp: { initData: "signed-world-claim-data", ready() {}, expand() {} } };'
  }));
  await page.route('**/api/auth/telegram',route=>route.fulfill({json:{
    ok:true,token:'world-claim-token',expiresAt:Math.floor(Date.now()/1000)+3600,player:{id:'world-claim-player'}
  }}));
  let revision=8;
  let snapshot={credits:100,xp:0,level:1,health:100,playerClass:'soldier',classSelectionConfirmed:true,skillPoints:0,skills:{},
    inventory:{},equipment:{},shelter:{},shelterStaffProgress:{},artifacts:[],tutorialCompleted:true,
    worldOps:{contracts:{station:{runs:2,bossDone:true,cycle:1},market:{runs:0,bossDone:false,cycle:0},park:{runs:0,bossDone:false,cycle:0},factory:{runs:0,bossDone:false,cycle:0}}},
    story:{chapter:4,step:0,clues:[],decisions:{},decisionIds:{},rewardsClaimed:[],completed:true,finalEnding:'rewrite'}};
  await page.route('**/api/player/me',route=>route.fulfill({json:{ok:true,cloudSave:{schemaVersion:1,revision,updatedAt:1},snapshot}}));
  await page.route('**/api/expeditions/active',route=>route.fulfill({json:{ok:true,expedition:null}}));
  await page.route('**/api/world/state',route=>route.fulfill({json:{ok:true,cycleSeconds:21600,onlineCount:1,regions:[]}}));
  let claimPayload=null;
  await page.route('**/api/world/contracts/claim',async route=>{
    claimPayload=route.request().postDataJSON();revision++;
    snapshot={...snapshot,credits:285,xp:15,inventory:{signalCrystal:1},
      worldOps:{...snapshot.worldOps,contracts:{...snapshot.worldOps.contracts,station:{runs:0,bossDone:false,cycle:2}}}};
    await route.fulfill({json:{ok:true,regionId:'station',reward:{coins:185,xp:115,itemId:'signalCrystal',quantity:1},
      snapshot,cloudSave:{schemaVersion:1,revision,updatedAt:revision}}});
  });
  await page.goto('/');
  await expect(page.locator('#onlineStatus')).toContainText('СЕРВЕРНЫЙ ПЕРСОНАЖ ПОЛУЧЕН');
  await page.evaluate(()=>show('story'));
  await expect(page.locator('#postCampaignBoard')).toContainText('ОХОТА ЗАВЕРШЕНА');
  await page.locator('#postCampaignBoard .operation-claim').first().click();
  await expect.poll(()=>claimPayload).toEqual({regionId:'station',expectedRevision:8});
  await expect(page.locator('#postCampaignBoard')).toContainText('РАЗВЕДКА РАЙОНА');
  await expect(page.locator('#postCampaignBoard')).toContainText('0/2');
  await expect(page.locator('#credits')).toHaveText('285');
  await expect(page.locator('#postCampaignBoard .operation-claim')).toHaveCount(0);
});


test('mobile first tap waits for cloud bootstrap and starts the expedition exactly once', async ({ page }, testInfo) => {
  test.skip(!testInfo.project.name.includes('mobile'), 'Touch regression is exercised in the mobile Chromium project.');
  await page.route('https://telegram.org/js/telegram-web-app.js', route => route.fulfill({
    contentType:'application/javascript',
    body:'window.Telegram = { WebApp: { initData: "signed-mobile-first-tap", ready() {}, expand() {} } };'
  }));
  await page.route('**/api/auth/telegram', route => route.fulfill({
    json:{ok:true,token:'mobile-first-tap-token',expiresAt:Math.floor(Date.now()/1000)+3600,player:{id:'mobile-first-tap-player'}}
  }));
  const starter={credits:100,xp:0,level:1,health:100,playerClass:'scout',classSelectionConfirmed:true,skillPoints:0,skills:{},
    inventory:{jacket:1,medkit:1,cell:2,scrap:4,fabric:3},equipment:{},shelter:{},shelterStaffProgress:{},
    artifacts:[],tutorialCompleted:true};
  let releaseMe,meStarted=false,startCalls=0;
  const meGate=new Promise(resolve=>{releaseMe=resolve;});
  await page.route('**/api/player/me',async route=>{
    meStarted=true;
    await meGate;
    await route.fulfill({json:{ok:true,cloudSave:{schemaVersion:1,revision:1,updatedAt:1},snapshot:starter}});
  });
  await page.route('**/api/expeditions/active',route=>route.fulfill({json:{ok:true,expedition:null}}));
  await page.route('**/api/expeditions/start',async route=>{
    startCalls++;
    await route.fulfill({json:{ok:true,runId:'mobile-first-tap-run',regionId:'station',taskIndex:0,
      enemy:{name:'Туннельный мародёр',hp:40,maxHp:40,attack:7,agility:8,skill:'ambush',rarity:'common'},
      combatFeatures:['stealthAvoid']}});
  });
  await page.goto('/');
  await expect.poll(()=>meStarted).toBe(true);
  await page.locator('.nav button[data-page="worldmap"]').tap();
  await page.getByRole('button',{name:/Открыть экспедиции: Станция/}).tap();
  const mission=page.locator('#missionArea .mission-option').first();
  await expect(mission).toBeVisible();
  await mission.tap();
  await expect(page.locator('.mission-start-status')).toContainText('Синхронизация с сервером');
  releaseMe();
  await expect(page.locator('#missionArea')).toContainText('Туннельный мародёр');
  await expect.poll(()=>startCalls).toBe(1);
  expect(await page.locator('#missionArea .mission-option').count()).toBe(0);
});

test('avoid encounter abandons the server expedition and the duplicate bottom exit is removed', async ({ page }) => {
  await page.route('https://telegram.org/js/telegram-web-app.js', route => route.fulfill({
    contentType:'application/javascript',
    body:'window.Telegram = { WebApp: { initData: "signed-abandon-on-avoid", ready() {}, expand() {} } };'
  }));
  await page.route('**/api/auth/telegram', route => route.fulfill({
    json:{ok:true,token:'abandon-on-avoid-token',expiresAt:Math.floor(Date.now()/1000)+3600,player:{id:'abandon-on-avoid-player'}}
  }));
  const starter={credits:100,xp:0,level:1,health:100,playerClass:'scout',classSelectionConfirmed:true,skillPoints:0,skills:{},
    inventory:{jacket:1,medkit:1,cell:2,scrap:4,fabric:3},equipment:{},shelter:{},shelterStaffProgress:{},
    artifacts:[],tutorialCompleted:true};
  await page.route('**/api/player/me',route=>route.fulfill({json:{ok:true,cloudSave:{schemaVersion:1,revision:1,updatedAt:1},snapshot:starter}}));
  await page.route('**/api/expeditions/active',route=>route.fulfill({json:{ok:true,expedition:null}}));
  await page.route('**/api/expeditions/start',route=>route.fulfill({json:{ok:true,runId:'abandon-on-avoid-run',regionId:'station',taskIndex:0,
    enemy:{name:'Туннельный мародёр',hp:40,maxHp:40,attack:7,agility:8,skill:'ambush',rarity:'common'},combatFeatures:['stealthAvoid']}}));
  let abandonCalls=0,abandonPayload=null;
  await page.route('**/api/expeditions/abandon',async route=>{
    abandonCalls++;abandonPayload=route.request().postDataJSON();
    await route.fulfill({json:{ok:true,status:'abandoned'}});
  });
  page.on('dialog',dialog=>dialog.accept());
  await page.goto('/');
  await expect(page.locator('#onlineStatus')).toContainText('СЕРВЕРНЫЙ ПЕРСОНАЖ ПОЛУЧЕН');
  await page.locator('.nav button[data-page="worldmap"]').click();
  await page.getByRole('button',{name:/Открыть экспедиции: Станция/}).click();
  await page.locator('#missionArea .mission-option').first().click();
  await expect(page.getByRole('button',{name:/Избежать встречи/})).toBeVisible();
  await expect(page.getByRole('button',{name:/Покинуть текущую вылазку/})).toHaveCount(0);
  await page.getByRole('button',{name:/Избежать встречи/}).click();
  await expect(page.locator('#missionArea .mission-options')).toBeVisible();
  expect(abandonCalls).toBe(1);
  expect(abandonPayload).toEqual({runId:'abandon-on-avoid-run'});
});

test('post-campaign shop displays the exact story-adjusted price charged by the server', async ({ page }) => {
  await page.route('https://telegram.org/js/telegram-web-app.js', route => route.fulfill({
    contentType:'application/javascript',
    body:'window.Telegram = { WebApp: { initData: "signed-discount-shop-data", ready() {}, expand() {} } };'
  }));
  await page.route('**/api/auth/telegram', route => route.fulfill({
    json:{ok:true,token:'discount-shop-token',expiresAt:Math.floor(Date.now()/1000)+3600,player:{id:'discount-shop-player'}}
  }));
  let revision=1,expectedPrice=0,purchase=null;
  let snapshot={credits:5000,xp:0,level:10,health:100,playerClass:'scout',classSelectionConfirmed:true,skillPoints:0,skills:{},
    inventory:{jacket:1,medkit:1,cell:2,scrap:4,fabric:3},equipment:{},shelter:{},shelterStaffProgress:{},
    artifacts:[],claimedMiniTasks:[],miniTaskBaselines:{runs_1:0},tutorialCompleted:true,
    story:{chapter:4,step:3,clues:[],decisions:{},decisionIds:{2:'deal'},finalEnding:'rewrite',rewardsClaimed:[],completed:true}};
  await page.route('**/api/player/me',route=>route.fulfill({json:{ok:true,cloudSave:{schemaVersion:1,revision,updatedAt:1},snapshot}}));
  await page.route('**/api/expeditions/active',route=>route.fulfill({json:{ok:true,expedition:null}}));
  await page.route('**/api/player/shop/buy',async route=>{
    purchase=route.request().postDataJSON();
    const itemId=purchase.itemId;
    snapshot={...snapshot,credits:snapshot.credits-expectedPrice,inventory:{...snapshot.inventory,[itemId]:(snapshot.inventory[itemId]||0)+1},
      shopHour:Math.floor(Date.now()/3600000),shopPurchases:{[itemId]:1}};
    revision++;
    await route.fulfill({json:{ok:true,itemId,price:expectedPrice,snapshot,cloudSave:{schemaVersion:1,revision,updatedAt:revision}}});
  });
  await page.goto('/');
  await expect(page.locator('#onlineStatus')).toContainText('СЕРВЕРНЫЙ ПЕРСОНАЖ ПОЛУЧЕН');
  const selected=await page.evaluate(()=>{
    const item=currentShopProducts()[0];let factor=1;
    if(state.story?.decisionIds?.[2]==='deal')factor*=.88;
    if(state.story?.finalEnding==='rewrite')factor*=.96;
    if(state.story?.finalEnding==='merge')factor*=.92;
    return {id:item.id,expected:Math.max(1,Math.round(item.price*Math.max(.75,factor)))};
  });
  expectedPrice=selected.expected;
  await page.evaluate(()=>show('shop'));
  const firstCard=page.locator('.shop-product').first();
  await expect(firstCard.locator('.shop-product-bottom strong')).toHaveText(selected.expected+' ₡');
  await expect(firstCard.locator('.shop-buy-btn')).toContainText('Купить за '+selected.expected+' ₡');
  await firstCard.locator('.shop-buy-btn').click();
  await expect.poll(()=>purchase).toEqual({itemId:selected.id,expectedRevision:1});
  await expect(page.locator('#shopResult')).toContainText('за '+selected.expected+' кредитов');
  const final=await page.evaluate(()=>({credits:state.credits,revision:window.VEK_ONLINE.cloudSave.revision}));
  expect(final.credits).toBe(5000-selected.expected);
  expect(final.revision).toBe(2);
});


test('expedition start recovers the server run when the start response is lost',async({page})=>{
  await page.route('https://telegram.org/js/telegram-web-app.js',route=>route.fulfill({
    contentType:'application/javascript',
    body:'window.Telegram = { WebApp: { initData: "signed-start-recovery", ready() {}, expand() {} } };'
  }));
  await page.route('**/api/auth/telegram',route=>route.fulfill({json:{
    ok:true,token:'start-recovery-token',expiresAt:Math.floor(Date.now()/1000)+3600,player:{id:'start-recovery-player'}
  }}));
  const snapshot={credits:100,xp:0,level:1,health:100,playerClass:'scout',classSelectionConfirmed:true,skillPoints:0,skills:{},
    inventory:{jacket:1,medkit:1,cell:2,scrap:4,fabric:3},equipment:{},shelter:{},shelterStaffProgress:{},artifacts:[],tutorialCompleted:true};
  await page.route('**/api/player/me',route=>route.fulfill({json:{ok:true,cloudSave:{schemaVersion:1,revision:1,updatedAt:1},snapshot}}));
  let activeReads=0,startCalls=0;
  const recovered={runId:'start-recovery-run',regionId:'station',taskIndex:0,
    enemy:{name:'Туннельный мародёр',hp:40,maxHp:40,attack:7,baseAttack:7,agility:8,skill:'ambush',rarity:'common'},
    combat:{name:'Туннельный мародёр',hp:40,maxHp:40,attack:7,baseAttack:7,agility:8,skill:'ambush',rarity:'common',
      energy:2,maxEnergy:6,turns:0,phase:1,enemyStatuses:{},playerStatuses:{}},actionSeq:0,combatFeatures:['stealthAvoid']};
  await page.route('**/api/expeditions/active',async route=>{
    activeReads++;
    await route.fulfill({json:{ok:true,expedition:activeReads===1?null:recovered}});
  });
  await page.route('**/api/expeditions/start',async route=>{
    startCalls++;
    await route.abort('failed');
  });
  await page.goto('/');
  await expect(page.locator('#onlineStatus')).toContainText('СЕРВЕРНЫЙ ПЕРСОНАЖ ПОЛУЧЕН');
  await page.locator('.nav button[data-page="worldmap"]').click();
  await page.getByRole('button',{name:/Открыть экспедиции: Станция/}).click();
  await page.locator('#missionArea .mission-option').first().click();
  await expect(page.locator('#missionArea')).toContainText('Туннельный мародёр');
  await expect.poll(()=>startCalls).toBe(1);
  await expect.poll(()=>activeReads).toBe(2);
  await expect(page.locator('.mission-start-status')).toHaveCount(0);
  await expect(page.locator('#missionArea')).not.toContainText('Сервер не разрешил экспедицию');
});
