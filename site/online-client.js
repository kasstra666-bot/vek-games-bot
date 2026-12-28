/* VEK GAMES ONLINE — clean server character and guarded PvE combat bridge. */
(function () {
  'use strict';
  const apiBase = String(window.VEK_API_BASE || '').replace(/\/$/, '');
  const tg = window.Telegram?.WebApp, storageKey = 'vek-online-session-v1';
  const testMode = window.__VEK_TEST_MODE__ === true && (location.hostname === '127.0.0.1' || location.hostname === 'localhost');
  const status = document.createElement('div');
  status.id = 'onlineStatus'; status.className = 'online-status'; status.textContent = 'СЕТЬ: ПРОВЕРКА TELEGRAM';
  const top = document.querySelector('.top');
  if (top) top.append(status);
  const gate = document.createElement('div');
  gate.id = 'onlineGate';
  gate.setAttribute('role', 'dialog');
  gate.setAttribute('aria-modal', 'true');
  gate.style.cssText = 'position:fixed;inset:0;z-index:10000;display:none;align-items:center;justify-content:center;padding:24px;background:radial-gradient(ellipse at 50% 0%,#24385b,#080d18 65%);color:#f3f6ff;text-align:center;';
  const gateCard = document.createElement('section');
  gateCard.style.cssText = 'width:min(100%,420px);padding:28px 22px;border:1px solid #405879;border-radius:20px;background:linear-gradient(145deg,#17243a,#0e1727);box-shadow:0 20px 70px #0009;';
  const gateTitle = document.createElement('h1');
  gateTitle.textContent = 'VEK GAMES · ОБЩИЙ МИР';
  gateTitle.style.cssText = 'font-size:22px;letter-spacing:1px;margin:0 0 12px;';
  const gateMessage = document.createElement('p');
  gateMessage.style.cssText = 'color:#b9c8dc;line-height:1.6;margin:0 0 18px;';
  const gateWidget = document.createElement('div');
  gateWidget.id = 'telegramLoginWidget';
  gateWidget.style.cssText = 'display:flex;justify-content:center;min-height:44px;margin:14px 0 18px;';
  const gateLink = document.createElement('a');
  gateLink.href = 'https://t.me/Vekgame_bot';
  gateLink.textContent = 'ОТКРЫТЬ MINI APP В TELEGRAM';
  gateLink.style.cssText = 'display:inline-block;padding:12px 17px;border-radius:11px;background:linear-gradient(110deg,#70e7f4,#a99aff);color:#08111f;font-weight:900;text-decoration:none;';
  gateCard.append(gateTitle, gateMessage, gateWidget, gateLink);
  gate.append(gateCard);
  if (!testMode) document.body.append(gate);
  function showOnlineGate(message) {
    if (testMode) return;
    gateMessage.textContent = message;
    gate.style.display = 'flex';
  }
  function hideOnlineGate() {
    gate.style.display = 'none';
  }
  const setStatus = (text, mode) => { status.textContent = text; status.dataset.mode = mode || 'pending'; };
  let session = null, baseline = null, activeExpedition = null, combatReady = false, connecting = false, widgetLoaded = false;
  let mutationQueue = Promise.resolve();
  async function request(path, token, payload) {
    const perform = async () => {
      let bodyPayload = payload;
      if (payload && typeof payload === 'object' && Number.isSafeInteger(payload.expectedRevision) &&
          Number.isSafeInteger(api.cloudSave?.revision)) {
        bodyPayload = { ...payload, expectedRevision: api.cloudSave.revision };
      }
      const headers = { 'content-type': 'application/json' };
      if (token) headers.authorization = 'Bearer ' + token;
      const analytics = window.posthog;
      if (analytics) {
        try {
          const distinctId = analytics.get_distinct_id?.();
          if (typeof distinctId === 'string' && /^[A-Za-z0-9_.:-]{8,200}$/.test(distinctId)) {
            headers['x-posthog-distinct-id'] = distinctId;
          }
          const sessionId = analytics.get_session_id?.();
          if (typeof sessionId === 'string' && /^[A-Za-z0-9_.:-]{8,200}$/.test(sessionId)) {
            headers['x-posthog-session-id'] = sessionId;
          }
        } catch {}
      }
      const result = await fetch(apiBase + path, { method: bodyPayload ? 'POST' : 'GET', headers, body: bodyPayload ? JSON.stringify(bodyPayload) : undefined, cache: 'no-store' });
      const data = await result.json().catch(() => ({}));
      if (!result.ok) {
        const error = new Error(data.error || 'network_error');
        error.status = result.status;
        if (result.status === 409 && token && path !== '/api/player/save' &&
            (path.startsWith('/api/player/') || path.startsWith('/api/market/') || path === '/api/story/action' ||
             path === '/api/expeditions/event/resolve' || path === '/api/expeditions/action' || path === '/api/world/contracts/claim')) {
          try {
            const fresh = await request('/api/player/save', token);
            api.snapshot = fresh.snapshot;
            api.cloudSave = { schemaVersion: fresh.schemaVersion, revision: fresh.revision, updatedAt: fresh.updatedAt };
            window.dispatchEvent(new CustomEvent('vek-online-conflict', { detail: {
              snapshot: fresh.snapshot, cloudSave: api.cloudSave, path, reason: data.error || 'revision_conflict'
            }}));
          } catch {}
        }
        throw error;
      }
      const incomingRevision=Number(data.cloudSave?.revision ?? data.revision);
      const currentRevision=Number(api.cloudSave?.revision);
      const staleSnapshot=Number.isSafeInteger(incomingRevision)&&Number.isSafeInteger(currentRevision)&&incomingRevision<currentRevision;
      if(!staleSnapshot){
        if (data.cloudSave && Number.isSafeInteger(incomingRevision)) api.cloudSave = data.cloudSave;
        else if (Number.isSafeInteger(data.revision) && api.cloudSave) api.cloudSave = { ...api.cloudSave, revision: data.revision };
        if (data.snapshot && typeof data.snapshot === 'object') api.snapshot = data.snapshot;
      }
      return data;
    };
    if (!payload) return perform();
    // Combat and expedition-event writes have their own server-side sequence/revision guards.
    // Let them bypass the global profile-mutation queue so unrelated requests cannot add latency.
    if (path === '/api/expeditions/action' || path === '/api/expeditions/event/resolve') return perform();
    const operation = mutationQueue.then(perform, perform);
    mutationQueue = operation.then(() => undefined, () => undefined);
    return operation;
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
    async getCloudSave() {
      const result=await request('/api/player/save',session.token);
      const currentRevision=Number(this.cloudSave?.revision),incomingRevision=Number(result.revision);
      if(Number.isSafeInteger(currentRevision)&&Number.isSafeInteger(incomingRevision)&&incomingRevision<currentRevision){
        return {...result,schemaVersion:this.cloudSave.schemaVersion??result.schemaVersion,revision:currentRevision,updatedAt:this.cloudSave.updatedAt??result.updatedAt,snapshot:this.snapshot,stale:true};
      }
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
      window.dispatchEvent(new CustomEvent('vek-world-state-updated',{detail:result}));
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
    async startExpedition(regionId,taskIndex,options={}) {
      if(!this.combatReady) throw new Error('server_combat_not_ready');
      const payload={regionId,taskIndex};
      if(options?.worldBoss===true)payload.worldBoss=true;
      const result=await request('/api/expeditions/start',session.token,payload);
      activeExpedition={runId:result.runId,regionId:result.regionId,taskIndex:result.taskIndex,enemy:result.enemy,event:result.event||null,combat:null,actionSeq:0,combatFeatures:Array.isArray(result.combatFeatures)?result.combatFeatures:[]};
      this.activeExpedition=activeExpedition;
      return result;
    },
    async resolveExpeditionEvent(runId,actionId,expectedSeq,choiceId) {
      if(!session?.token)throw new Error('session_missing');
      const result=await request('/api/expeditions/event/resolve',session.token,{runId,actionId,expectedSeq,choiceId,expectedRevision:this.cloudSave.revision});
      if(result.snapshot){this.snapshot=result.snapshot;this.cloudSave=result.cloudSave;}
      else {const snapshot=await this.refreshCloudSnapshot();result.snapshot=snapshot;result.cloudSave=this.cloudSave;}
      if(activeExpedition?.runId===runId){activeExpedition=null;this.activeExpedition=null;}
      // World-board refresh is secondary to the expedition result; never hold the action UI open for it.
      void this.refreshWorldState().catch(()=>{});
      return result;
    },
    async submitCombatAction(runId,actionId,expectedSeq,action) {
      if(!session?.token)throw new Error('session_missing');
      const result=await request('/api/expeditions/action',session.token,{runId,actionId,expectedSeq,action});
      if(result.cloudSave)this.cloudSave=result.cloudSave;
      if(activeExpedition?.runId===runId){activeExpedition.combat=result.combat;activeExpedition.actionSeq=result.actionSeq;}
      if(result.status!=='active'){activeExpedition=null;this.activeExpedition=null;}
      return result;
    },
    async getActiveExpedition(runId) {
      const path=runId ? '/api/expeditions/active?runId='+encodeURIComponent(runId) : '/api/expeditions/active';
      const result=await request(path,session.token);
      activeExpedition=result.expedition?.status==='active' ? result.expedition : null;
      this.activeExpedition=activeExpedition;
      return result.expedition||null;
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
  async function finishConnect(authSession, allowWebAppReauth = false) {
    session = authSession;
    try { sessionStorage.setItem(storageKey, JSON.stringify(session)); } catch {}
    let me;
    try {
      me = await request('/api/player/me', session.token);
    } catch (error) {
      if (!allowWebAppReauth || error.message !== 'unauthorized' || !tg?.initData) throw error;
      session = await request('/api/auth/telegram', null, { initData: tg.initData });
      try { sessionStorage.setItem(storageKey, JSON.stringify(session)); } catch {}
      me = await request('/api/player/me', session.token);
    }
    if(!me.snapshot||typeof me.snapshot!=='object'||Array.isArray(me.snapshot))throw new Error('server_character_missing');
    Object.assign(api,{connected:true,ready:true,player:session.player,cloudSave:me.cloudSave,snapshot:me.snapshot});
    window.VEK_ONLINE=api;
    try { await api.getActiveExpedition(); } catch { activeExpedition=null;api.activeExpedition=null; }
    try { await api.refreshWorldState(); } catch { api.worldState=null; }
    hideOnlineGate();
    setStatus('СЕТЬ: СЕРВЕРНЫЙ ПЕРСОНАЖ ПОЛУЧЕН','online');
    startPresenceHeartbeat();
    window.dispatchEvent(new CustomEvent('vek-online-ready',{detail:{...api,snapshot:me.snapshot,activeExpedition}}));
  }
  let presenceTimer=null,presenceBusy=false,presenceListenerInstalled=false;
  function startPresenceHeartbeat(){
    if(!session?.token||typeof document==='undefined')return;
    const heartbeat=async()=>{
      if(!session?.token||document.visibilityState==='hidden'||presenceBusy)return;
      presenceBusy=true;
      try{
        const result=await request('/api/world/presence',session.token,{});
        if(Number.isFinite(Number(result.onlineCount))){
          if(api.worldState){
            api.worldState={...api.worldState,onlineCount:Number(result.onlineCount)};
            window.dispatchEvent(new CustomEvent('vek-world-state-updated',{detail:api.worldState}));
          }
          setStatus('СЕТЬ: ОНЛАЙН · ИГРОКОВ: '+Number(result.onlineCount),'online');
        }
      }catch{}finally{presenceBusy=false;}
    };
    if(presenceTimer!==null)clearInterval(presenceTimer);
    void heartbeat();
    presenceTimer=setInterval(heartbeat,45000);
    if(!presenceListenerInstalled){
      document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')void heartbeat();});
      window.addEventListener('pagehide',()=>{if(presenceTimer!==null){clearInterval(presenceTimer);presenceTimer=null;}});
      window.addEventListener('pageshow',()=>{if(session?.token)startPresenceHeartbeat();});
      presenceListenerInstalled=true;
    }
  }
  function mountTelegramLoginWidget() {
    if(testMode||widgetLoaded||!gateWidget)return;
    widgetLoaded=true;
    const script=document.createElement('script');
    script.async=true;
    script.src='https://telegram.org/js/telegram-widget.js?22';
    script.setAttribute('data-telegram-login','Vekgame_bot');
    script.setAttribute('data-size','large');
    script.setAttribute('data-radius','10');
    script.setAttribute('data-lang','ru');
    script.setAttribute('data-userpic','false');
    script.setAttribute('data-onauth','onTelegramAuth(user)');
    gateWidget.append(script);
  }
  window.onTelegramAuth = async function(user) {
    if(connecting||api.ready||testMode||!user)return;
    connecting=true;
    setStatus('СЕТЬ: ПРОВЕРКА TELEGRAM','pending');
    try {
      const authSession=await request('/api/auth/telegram-widget',null,user);
      await finishConnect(authSession,false);
    } catch(error) {
      showOnlineGate(error.message==='server_not_configured'?'Сервер общего мира ещё не настроен. Попробуйте позже.':'Не удалось подтвердить Telegram-вход. Проверьте соединение и повторите попытку.');
      setStatus(error.message==='server_not_configured'?'СЕТЬ: СЕРВЕР НЕ НАСТРОЕН':'СЕТЬ: ОШИБКА АВТОРИЗАЦИИ','error');
      window.dispatchEvent(new CustomEvent('vek-online-error',{detail:{error:error.message}}));
    } finally { connecting=false; }
  };
  async function connect() {
    if (location.hostname === 'vek-games-dev.kasstra666.workers.dev') {
      if (connecting) return;
      connecting = true;
      setStatus('СЕТЬ: ИЗОЛИРОВАННЫЙ РЕЖИМ РАЗРАБОТКИ', 'pending');
      try {
        try { session = JSON.parse(sessionStorage.getItem(storageKey) || 'null'); } catch {}
        if (!session?.token || Number(session.expiresAt) <= Math.floor(Date.now() / 1000)) {
          let developerId = '';
          try {
            developerId = localStorage.getItem('vek-dev-identity-v1') || '';
            if (!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(developerId)) {
              developerId = crypto.randomUUID();
              localStorage.setItem('vek-dev-identity-v1', developerId);
            }
          } catch { developerId = crypto.randomUUID(); }
          session = await request('/api/auth/dev', null, { developerId });
        }
        await finishConnect(session, false);
      } catch (error) {
        window.VEK_ONLINE = { connected:false, ready:false, combatReady:false, error:error.message };
        showOnlineGate('Разработческая копия не смогла подключиться к своей тестовой базе. Опубликованный игровой мир не затронут.');
        setStatus('DEV: НЕТ СВЯЗИ С ТЕСТОВЫМ СЕРВЕРОМ', 'error');
        window.dispatchEvent(new CustomEvent('vek-online-error', { detail:{ error:error.message } }));
      } finally {
        connecting = false;
      }
      return;
    }
    if(!tg?.initData) {
      try { session=JSON.parse(sessionStorage.getItem(storageKey)||'null'); } catch {}
      if(session?.token&&Number(session.expiresAt)>Math.floor(Date.now()/1000)){
        connecting=true;setStatus('СЕТЬ: ВОССТАНОВЛЕНИЕ БРАУЗЕРНОЙ СЕССИИ','pending');
        try { await finishConnect(session,false);return; }
        catch(error) {
          if(error.message==='unauthorized'||error.message==='session_expired'){
            try{sessionStorage.removeItem(storageKey);}catch{}
            session=null;
          }else{
            showOnlineGate('Не удалось подключиться к серверу. Сохранённая сессия не удалена; проверьте соединение и повторите загрузку.');
            setStatus('СЕТЬ: НЕТ СВЯЗИ С СЕРВЕРОМ','error');
            return;
          }
        } finally { connecting=false; }
      }
      showOnlineGate('Для браузерной версии войдите через Telegram. Персонаж, предметы и награды будут храниться только на сервере. В Mini App авторизация выполняется автоматически.');
      setStatus('СЕТЬ: ОЖИДАНИЕ TELEGRAM','pending');
      window.VEK_ONLINE={connected:false,ready:false,combatReady:false,error:'telegram_required'};
      mountTelegramLoginWidget();
      return;
    }
    if(connecting)return;
    connecting=true;
    setStatus('СЕТЬ: ПРОВЕРКА ДОСТУПА','pending');
    try {
      try { session=JSON.parse(sessionStorage.getItem(storageKey)||'null'); } catch {}
      if(!session?.token||Number(session.expiresAt)<=Math.floor(Date.now()/1000)) {
        session=await request('/api/auth/telegram',null,{initData:tg.initData});
      }
      await finishConnect(session,true);
    } catch(error) {
      window.VEK_ONLINE={connected:false,ready:false,combatReady:false,error:error.message};
      showOnlineGate(error.message==='server_not_configured'?'Сервер общего мира ещё не настроен. Попробуйте позже.':'Не удалось подключиться к серверу. Прогресс не будет сохранён локально. Повторите вход позже.');
      setStatus(error.message==='server_not_configured'?'СЕТЬ: СЕРВЕР НЕ НАСТРОЕН':'СЕТЬ: НЕТ СВЯЗИ С СЕРВЕРОМ','error');
      window.dispatchEvent(new CustomEvent('vek-online-error',{detail:{error:error.message}}));
    } finally { connecting=false; }
  }
  connect();
})();
