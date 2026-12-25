/* VEK GAMES ONLINE — clean server character and guarded PvE combat bridge. */
(function () {
  'use strict';
  const apiBase = String(window.VEK_API_BASE || '').replace(/\/$/, '');
  const tg = window.Telegram?.WebApp, storageKey = 'vek-online-session-v1';
  const status = document.createElement('div');
  status.id = 'onlineStatus'; status.className = 'online-status'; status.textContent = 'СЕТЬ: ПРОВЕРКА TELEGRAM';
  const top = document.querySelector('.top');
  if (top) top.append(status);
  const setStatus = (text, mode) => { status.textContent = text; status.dataset.mode = mode || 'pending'; };
  let session = null, baseline = null, activeExpedition = null, combatReady = false;
  async function request(path, token, payload) {
    const headers = { 'content-type': 'application/json' };
    if (token) headers.authorization = 'Bearer ' + token;
    const result = await fetch(apiBase + path, { method: payload ? 'POST' : 'GET', headers, body: payload ? JSON.stringify(payload) : undefined, cache: 'no-store' });
    const data = await result.json().catch(() => ({}));
    if (!result.ok) throw new Error(data.error || 'network_error');
    return data;
  }
  function profile(value) {
    const source = value || {};
    const sort = item => Array.isArray(item) ? item.map(sort) : item && typeof item === 'object'
      ? Object.fromEntries(Object.keys(item).sort().map(key => [key, sort(item[key])])) : item;
    return JSON.stringify(sort({
      health:Number(source.health)||0, level:Number(source.level)||1, xp:Number(source.xp)||0,
      credits:Number(source.credits)||0, playerClass:source.playerClass||'scout',
      skills:source.skills||{}, equipment:source.equipment||{}, inventory:source.inventory||{},
      shelter:source.shelter||{}, artifacts:source.artifacts||[],
      equippedArtifact:source.equippedArtifact||null,
      shelterStaffProgress:source.shelterStaffProgress||{}
    }));
  }
  const api = {
    connected:false, ready:false, combatReady:false, player:null, cloudSave:null, snapshot:null,
    activeExpedition:null,worldState:null,marketListings:[],
    request:(path,payload)=>request(path,session?.token,payload),
    async connectSquadChat(onMessage) {
      if(!session?.token)throw new Error('session_missing');
      const issued=await request('/api/social/squad/chat/ticket',session.token,{});
      const socketUrl=new URL(apiBase+'/api/social/squad/chat/socket',window.location.href);
      socketUrl.protocol=socketUrl.protocol==='https:'?'wss:':'ws:';
      socketUrl.searchParams.set('ticket',issued.ticket);
      const socket=new WebSocket(socketUrl.toString());
      socket.addEventListener('message',event=>{
        try{const payload=JSON.parse(event.data);if(typeof onMessage==='function')onMessage(payload);}catch{}
      });
      await new Promise((resolve,reject)=>{
        const timeout=setTimeout(()=>{try{socket.close();}catch{}reject(new Error('realtime_connection_timeout'));},8000);
        socket.addEventListener('open',()=>{clearTimeout(timeout);resolve();},{once:true});
        socket.addEventListener('error',()=>{clearTimeout(timeout);reject(new Error('realtime_connection_failed'));},{once:true});
      });
      return socket;
    },
    async getCloudSave() {
      const result=await request('/api/player/save',session.token);
      this.cloudSave={schemaVersion:result.schemaVersion,revision:result.revision,updatedAt:result.updatedAt};
      this.snapshot=result.snapshot;
      return result;
    },
    async refreshCloudSnapshot() {
      const result=await this.getCloudSave();
      this.snapshot=result.snapshot;
      return result.snapshot;
    },
    async refreshWorldState() {
      if(!session?.token)throw new Error('session_missing');
      const result=await request('/api/world/state',session.token);
      this.worldState=result;
      return result;
    },
    async refreshMarket() {
      if(!session?.token)throw new Error('session_missing');
      const result=await request('/api/market/listings',session.token);
      this.marketListings=Array.isArray(result.listings)?result.listings:[];
      return this.marketListings;
    },
    async storyAction(action,choiceId) {
      if(!session?.token||!this.cloudSave)throw new Error('session_missing');
      const result=await request('/api/story/action',session.token,{action,choiceId:choiceId||'',expectedRevision:this.cloudSave.revision});
      this.snapshot=result.snapshot;this.cloudSave=result.cloudSave;
      return result;
    },
    async startExpedition(regionId,taskIndex) {
      if(!this.combatReady) throw new Error('server_combat_not_ready');
      const result=await request('/api/expeditions/start',session.token,{regionId,taskIndex});
      activeExpedition={runId:result.runId,regionId:result.regionId,taskIndex:result.taskIndex,enemy:result.enemy,event:result.event||null,combat:null,actionSeq:0};
      this.activeExpedition=activeExpedition;
      return result;
    },
    async resolveExpeditionEvent(runId,actionId,expectedSeq,choiceId) {
      if(!session?.token)throw new Error('session_missing');
      const result=await request('/api/expeditions/event/resolve',session.token,{runId,actionId,expectedSeq,choiceId,expectedRevision:this.cloudSave.revision});
      if(result.snapshot){this.snapshot=result.snapshot;this.cloudSave=result.cloudSave;}
      else {await this.refreshCloudSnapshot();}
      if(activeExpedition?.runId===runId){activeExpedition=null;this.activeExpedition=null;}
      try{await this.refreshWorldState();}catch{}
      return result;
    },
    async submitCombatAction(runId,actionId,expectedSeq,action) {
      if(!session?.token)throw new Error('session_missing');
      const result=await request('/api/expeditions/action',session.token,{runId,actionId,expectedSeq,action});
      if(activeExpedition?.runId===runId){activeExpedition.combat=result.combat;activeExpedition.actionSeq=result.actionSeq;}
      if(result.status!=='active'){activeExpedition=null;this.activeExpedition=null;}
      return result;
    },
    async getActiveExpedition() {
      const result=await request('/api/expeditions/active',session.token);
      activeExpedition=result.expedition||null;this.activeExpedition=activeExpedition;
      return activeExpedition;
    },
    async abandonExpedition(runId) {
      const result=await request('/api/expeditions/abandon',session.token,{runId});
      if(activeExpedition?.runId===runId){activeExpedition=null;this.activeExpedition=null;}
      return result;
    },
    acceptLocalState(snapshot) {
      baseline=profile(snapshot);combatReady=true;this.combatReady=true;
    },
    matchesBaseline(snapshot) { return !!baseline && profile(snapshot)===baseline; },
    disableCombat() { combatReady=false;this.combatReady=false; },
    setStatus
  };
  async function connect() {
    if(!tg?.initData) {
      setStatus('СЕТЬ: ОЖИДАНИЕ TELEGRAM','pending');
      window.VEK_ONLINE={connected:false,ready:false,combatReady:false,error:'telegram_required'};
      return;
    }
    setStatus('СЕТЬ: ПРОВЕРКА ДОСТУПА','pending');
    try {
      try { session=JSON.parse(sessionStorage.getItem(storageKey)||'null'); } catch {}
      if(!session?.token||Number(session.expiresAt)<=Math.floor(Date.now()/1000)) {
        session=await request('/api/auth/telegram',null,{initData:tg.initData});
        sessionStorage.setItem(storageKey,JSON.stringify(session));
      }
      const me=await request('/api/player/me',session.token);
      if(!me.snapshot||typeof me.snapshot!=='object'||Array.isArray(me.snapshot))throw new Error('server_character_missing');
      Object.assign(api,{connected:true,ready:true,player:session.player,cloudSave:me.cloudSave,snapshot:me.snapshot});
      window.VEK_ONLINE=api;
      try { await api.getActiveExpedition(); } catch { activeExpedition=null;api.activeExpedition=null; }
      try { await api.refreshWorldState(); } catch { api.worldState=null; }
      setStatus('СЕТЬ: СЕРВЕРНЫЙ ПЕРСОНАЖ ПОЛУЧЕН','online');
      window.dispatchEvent(new CustomEvent('vek-online-ready',{detail:{...api,snapshot:me.snapshot,activeExpedition}}));
    } catch(error) {
      window.VEK_ONLINE={connected:false,ready:false,combatReady:false,error:error.message};
      setStatus(error.message==='server_not_configured'?'СЕТЬ: СЕРВЕР НЕ НАСТРОЕН':'СЕТЬ: НЕТ СВЯЗИ С СЕРВЕРОМ','error');
      window.dispatchEvent(new CustomEvent('vek-online-error',{detail:{error:error.message}}));
    }
  }
  connect();
})();
