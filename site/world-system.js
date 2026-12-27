/* VEK GAMES — persistent city consequences & post-campaign operations */
(function(){
'use strict';
if(typeof state==='undefined'||typeof regions==='undefined')return;
const baseRefresh=refresh,baseRenderStory=renderStory,baseRenderShop=renderShop,baseCurrentShopProducts=currentShopProducts,baseStartMission=startMission,baseResolveEvent=resolveEvent,baseContinueAfterCombat=continueAfterCombat;
function ensureWorldOps(){
 const w=state.worldOps&&typeof state.worldOps==='object'?state.worldOps:{};
 w.contracts=w.contracts&&typeof w.contracts==='object'?w.contracts:{};
 ['station','market','park','factory'].forEach(id=>{
  const c=w.contracts[id]&&typeof w.contracts[id]==='object'?w.contracts[id]:{};
  w.contracts[id]={runs:Math.max(0,Number(c.runs)||0),bossDone:!!c.bossDone,cycle:Math.max(0,Number(c.cycle)||0)};
 });
 state.worldOps=w;
 return w;
}
function storyId(ch){return state.story?.decisionIds?.[ch]||null}
function worldProfile(){
 const ending=state.story?.finalEnding||null,first=storyId(1),trade=storyId(2),park=storyId(3);
 return {
  station:{title:first==='shared'?'Архив командира':first==='hidden'?'Тихий канал Леи':'Нестабильная связь',detail:first==='shared'?'Командование систематизировало найденные записи.':'Лея поддерживает независимый канал связи.',tone:first?'secured':'unknown'},
  market:{title:trade==='deal'?'Торговые маршруты открыты':trade==='help'?'Рынок под контролем жителей':'Поставки неустойчивы',detail:trade==='deal'?'Шрам обеспечивает поставки и знает обходные пути.':trade==='help'?'Жители делятся припасами, но старые торговцы ушли в тень.':'На рынке ещё нет устойчивой сети снабжения.',tone:trade==='deal'?'secured':'unstable'},
  park:{title:park==='preserve'?'Биокупол сохранён':park==='contain'?'Биокупол изолирован':'Экосистема нестабильна',detail:park==='preserve'?'Чистая вода и лечебные растения доступны, но мутации остаются.':park==='contain'?'Заражение сдержано. Чистая вода стала редкостью.':'Заросли продолжают меняться без контроля.',tone:park==='preserve'?'living':park==='contain'?'sealed':'unknown'},
  factory:{title:ending==='shutdown'?'Ядро отключено':ending==='rewrite'?'Протокол переписан':ending==='merge'?'Заключён союз с VEK':'Ядро ожидает решения',detail:ending==='shutdown'?'Город свободен, но энергосеть требует ручного восстановления.':ending==='rewrite'?'VEK подчиняется согласию людей и поддерживает инфраструктуру.':ending==='merge'?'Система помогает восстанавливать районы под наблюдением убежища.':'Под фабрикой всё ещё работает вычислительное ядро.',tone:ending==='shutdown'?'dark':ending?'secured':'unknown'}
 };
}
function marketFactor(){
 let factor=1;
 if(storyId(2)==='deal')factor*=.88;
 if(state.story?.finalEnding==='rewrite')factor*=.96;
 if(state.story?.finalEnding==='merge')factor*=.92;
 return Math.max(.75,factor);
}
function regionFactor(id){
 let reward=1,risk=1;
 if(id==='market'&&storyId(2)==='deal'){reward*=1.12;risk*=.92}
 if(id==='market'&&storyId(2)==='help'){reward*=1.04}
 if(id==='park'&&storyId(3)==='preserve'){reward*=1.15;risk*=1.08}
 if(id==='park'&&storyId(3)==='contain'){reward*=.92;risk*=.78}
 if(state.story?.finalEnding==='shutdown'&&id==='factory'){reward*=1.18;risk*=1.15}
 if(state.story?.finalEnding==='rewrite'&&id==='factory'){reward*=1.08;risk*=.88}
 if(state.story?.finalEnding==='merge'&&id==='factory'){reward*=1.22;risk*=.82}
 return {reward,risk};
}
function renderWorldStatus(){
 const map=document.getElementById('worldmap');if(!map)return;
 let host=document.getElementById('worldSituation');
 if(!host){const frame=map.querySelector('.city-map-frame');if(!frame)return;host=document.createElement('div');host.id='worldSituation';host.className='world-situation';frame.insertAdjacentElement('afterend',host)}
 const p=worldProfile();
 host.innerHTML='<div class="world-situation-head"><div><small>VEK // СЕТЬ НАБЛЮДЕНИЯ</small><b>Состояние районов</b></div><span>'+(state.story?.completed?'ПОСЛЕ КАМПАНИИ':'ОБНОВЛЯЕТСЯ')+'</span></div><div class="world-district-grid">'+Object.entries(p).map(([id,x])=>'<article class="world-district '+x.tone+'"><div><small>'+({station:'01 · МЕТРО',market:'02 · НЕОН-МАРКЕТ',park:'03 · ПАРК',factory:'04 · ФАБРИКА'}[id])+'</small><b>'+x.title+'</b></div><p>'+x.detail+'</p></article>').join('')+'</div><p class="world-situation-note">Состояние районов отражает решения оперативника и меняет снабжение, риск и награды экспедиций.</p>';
}
function contractData(id){
 const c=ensureWorldOps().contracts[id],names={station:'Эхо под землёй',market:'Контрабандный коридор',park:'Живой периметр',factory:'Последний энергоблок'};
 return {id,c,name:names[id],need:2,coins:150+c.cycle*35,xp:95+c.cycle*20,item:{station:'signalCrystal',market:'holoChip',park:'bioSample',factory:'core'}[id]};
}
function renderOperationsBoard(){
 const root=document.getElementById('storyContent');if(!root||!state.story?.completed)return;
 let section=document.getElementById('postCampaignBoard');
 const entries=['station','market','park','factory'].map(id=>{
  const d=contractData(id),ready=d.c.runs>=d.need&&!d.c.bossDone,done=d.c.bossDone;
  const progress=Math.min(d.need,d.c.runs),pct=Math.round(progress/d.need*100);
  const label=done?'ОХОТА ЗАВЕРШЕНА':ready?'ЦЕЛЬ ОБНАРУЖЕНА':'РАЗВЕДКА РАЙОНА';
  const action=done?'<button class="operation-claim" onclick="claimWorldContract(\''+id+'\')">Сдать отчёт · '+d.coins+' ₡</button>':ready?'<button class="operation-hunt" onclick="launchWorldHunt(\''+id+'\')">⚔ Начать охоту на босса</button>':'<button class="operation-open" onclick="openRegionFromMap(\''+id+'\')">Открыть район · '+progress+'/'+d.need+'</button>';
  return '<article class="operation-card '+(done?'complete':ready?'ready':'')+'"><div class="operation-card-top"><small>ПРОТОКОЛ '+String(['station','market','park','factory'].indexOf(id)+1).padStart(2,'0')+' · ЦИКЛ '+(d.c.cycle+1)+'</small><span>'+label+'</span></div><h3>'+d.name+'</h3><p>'+(done?'Босс повержен. Данные и трофей готовы к передаче.':ready?'Разведка завершена. Координаты цели подтверждены.':'Проведи две успешные экспедиции в районе, чтобы обнаружить след босса.')+'</p><div class="operation-progress"><i style="width:'+(done?100:ready?100:pct)+'%"></i></div><div class="operation-reward">НАГРАДА: '+d.coins+' ₡ · '+d.xp+' XP · '+(itemInfo[d.item]?.name||d.item)+'</div>'+action+'</article>';
 }).join('');
 if(!section){section=document.createElement('section');section.id='postCampaignBoard';root.appendChild(section)}section.className='post-campaign-board';section.innerHTML='<div class="operations-heading"><small>VEK // ПОСЛЕ КАМПАНИИ</small><h2>Директивы восстановления</h2><p>Город не восстановится сам. Разведывай районы, выявляй новые угрозы и устраняй их источники. Каждая директива повторяется с растущей наградой.</p></div><div class="operation-grid">'+entries+'</div><div class="operations-foot">ОПЕРАЦИОННЫЙ ЖУРНАЛ · ПРОГРЕСС СОХРАНЯЕТСЯ АВТОМАТИЧЕСКИ</div>';
}
function launchWorldHunt(id){
 if(!state.story?.completed||!regions[id])return;
 const c=ensureWorldOps().contracts[id];if(c.runs<2||c.bossDone)return;
 state.worldOps.huntRegion=id;
 if(!VEK_TEST_MODE){const online=window.VEK_ONLINE;if(!online?.ready||!online.connected){state.worldOps.huntRegion=null;return}online.worldBossRegion=id;}
 else save();
 show('adventure');chosen=id;selectedTaskIndex=null;renderRegionMissions();
 const hint=document.getElementById('missionArea');if(hint)hint.insertAdjacentHTML('afterbegin','<div class="world-hunt-alert">⚠ КООРДИНАТЫ ЦЕЛИ ПОДТВЕРЖДЕНЫ · ВЫБЕРИ ЛЮБУЮ ТОЧКУ ДЛЯ ПЕРЕХВАТА БОССА</div>');
}
async function claimWorldContract(id){
 if(!state.story?.completed||!regions[id])return;
 const d=contractData(id);if(d.c.runs<d.need||!d.c.bossDone)return;
 if(!VEK_TEST_MODE){
  const online=window.VEK_ONLINE;if(!online?.ready||!online.connected||!online.cloudSave)return;
  try{
   const result=await online.request('/api/world/contracts/claim',{regionId:id,expectedRevision:online.cloudSave.revision});
   online.snapshot=result.snapshot;online.cloudSave=result.cloudSave;applyOnlineSnapshot(result.snapshot);online.acceptLocalState(state);
   refresh();renderOperationsBoard();show('story');
  }catch(error){const status=document.getElementById('worldContractStatus');if(status)status.textContent='СЕРВЕР НЕ ПОДТВЕРДИЛ НАГРАДУ: '+(error.message||'ошибка сети');}
  return;
 }
 state.credits+=d.coins;addExperience(d.xp);state.inventory[d.item]=(Number(state.inventory[d.item])||0)+1;
 d.c.runs=0;d.c.bossDone=false;d.c.cycle++;
 state.log.unshift('Директива закрыта: '+d.name+' · +'+d.coins+' ₡, +'+d.xp+' XP, '+(itemInfo[d.item]?.name||d.item)+'.');
 state.log=state.log.slice(0,6);save();refresh();show('story');
}
window.launchWorldHunt=launchWorldHunt;window.claimWorldContract=claimWorldContract;
currentShopProducts=function(){
 return baseCurrentShopProducts().map(p=>({...p,price:Math.max(1,Math.round(p.price*marketFactor()))}));
};
startMission=async function(index){
 const hunt=state.worldOps?.huntRegion===chosen,regionId=chosen;
 if(hunt&&!VEK_TEST_MODE&&window.VEK_ONLINE)window.VEK_ONLINE.worldBossRegion=regionId;
 await baseStartMission(index);
 if(hunt&&VEK_TEST_MODE&&activeRun&&regionId){
  const b=bossCatalog[regionId],scale=enemyLevelScale(),hp=Math.round((b.hp+regions[regionId].difficulty*10)*scale),attack=Math.round((b.attack+regions[regionId].difficulty)*scale);
  activeRun.worldBoss=true;activeRun.storyBoss=false;activeRun.bossEvent=true;
  activeRun.event={rarity:'divine',title:'Контрактная цель обнаружена',place:regions[regionId].name,desc:'Разведка завершена. '+b.name+' вышел из укрытия. Уничтожь цель и вернись за наградой директивы.',choices:[]};
  activeRun.combat={name:b.name,maxHp:hp,hp,attack,baseAttack:attack,agility:5,rarity:'divine',phase:1,enemySkill:({station:'precision',market:'frenzy',park:'toxic',factory:'fortify'})[regionId],artIndex:({station:3,market:7,park:11,factory:15})[regionId],energy:2,maxEnergy:6,turns:0,boss:true,bossRegion:regionId,statusResistances:({station:{stun:.35,bleed:.15},market:{bleed:.4,stun:.2},park:{poison:.65,bleed:.2},factory:{poison:.35,bleed:.5,stun:.5}})[regionId],pending:true,defending:false,defeated:false,lost:false,avoided:false};
  renderRegionMissions();
 }
 if(state.worldOps)state.worldOps.huntRegion=null;
 if(hunt&&window.VEK_ONLINE)window.VEK_ONLINE.worldBossRegion=null;
 if(VEK_TEST_MODE)save();
 renderOperationsBoard();
};
resolveEvent=async function(choice){
 const id=chosen,before=Number(state.runs)||0,r=id?regions[id]:null,original=r?{coins:r.coins,xp:r.xp,risk:r.risk}:null,fx=id?regionFactor(id):{reward:1,risk:1};
 try{
  if(VEK_TEST_MODE&&r&&original){r.coins=original.coins.map(v=>Math.max(1,Math.round(v*fx.reward)));r.xp=original.xp.map(v=>Math.max(1,Math.round(v*fx.reward)));r.risk=Math.max(1,Math.round(original.risk*fx.risk))}
  await baseResolveEvent(choice);
 }finally{if(VEK_TEST_MODE&&r&&original){r.coins=original.coins;r.xp=original.xp;r.risk=original.risk}}
 if(VEK_TEST_MODE&&id&&Number(state.runs)>before&&state.story?.completed){
  const c=ensureWorldOps().contracts[id];if(!c.bossDone)c.runs=Math.min(2,c.runs+1);
  save();
 }
 renderOperationsBoard();
};
continueAfterCombat=async function(){
 const id=chosen,won=!!activeRun?.combat?.defeated&&!!activeRun?.combat?.boss&&!!activeRun?.worldBoss;
 await baseContinueAfterCombat();
 if(VEK_TEST_MODE&&won&&id){const c=ensureWorldOps().contracts[id];c.bossDone=true;state.log.unshift('Контрактная цель устранена: '+regions[id].name+'. Вернись в архив директив за наградой.');state.log=state.log.slice(0,6);save();refresh();show('story')}
 renderOperationsBoard();
};
renderShop=function(){baseRenderShop()};
renderStory=function(){baseRenderStory();renderOperationsBoard()};
refresh=function(){baseRefresh();renderWorldStatus();renderOperationsBoard()};
document.addEventListener('DOMContentLoaded',function(){ensureWorldOps();renderWorldStatus();renderOperationsBoard()});
ensureWorldOps();
const initial=renderWorldStatus;
renderStory();renderOperationsBoard();initial();
})();