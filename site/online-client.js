/* VEK GAMES ONLINE — Telegram identity, legacy backup and guarded server combat bridge. */
(function () {
  'use strict';
  const apiBase = String(window.VEK_API_BASE || '').replace(/\/$/, '');
  const tg = window.Telegram?.WebApp, storageKey = 'vek-online-session-v1';
  const status = document.createElement('div');
  status.id = 'onlineStatus'; status.className = 'online-status'; status.textContent = 'СЕТЬ: ЛОКАЛЬНЫЙ РЕЖИМ';
  const top = document.querySelector('.top'); if (top) top.appendChild(status);
  const setStatus = (text, mode) => { status.textContent = text; status.dataset.mode = mode || 'local'; };
  let session = null, combatReady = false, activeExpedition = null, baselineState = null;
  const baselineKey = 'vek-online-baseline-v1';
  function playerState(snapshot) { const value = { ...(snapshot || {}) }; delete value.chosenRegion; delete value.activeRun; delete value.selectedTaskIndex; return value; }
  function storeBaseline(snapshot) { baselineState = JSON.stringify(playerState(snapshot)); try { sessionStorage.setItem(baselineKey, baselineState); } catch {} }
  async function request(path, token, payload) {
    const headers = { 'content-type': 'application/json' }; if (token) headers.authorization = 'Bearer ' + token;
    const result = await fetch(apiBase + path, { method: payload ? 'POST' : 'GET', headers, body: payload ? JSON.stringify(payload) : undefined });
    const data = await result.json().catch(() => ({})); if (!result.ok) throw new Error(data.error || 'network_error'); return data;
  }
  const api = {
    async startExpedition(regionId, taskIndex) {
      if (!combatReady || !session?.token) throw new Error('server_combat_not_ready');
      const result = await request('/api/expeditions/start', session.token, { regionId, taskIndex });
      activeExpedition = { runId: result.runId, regionId: result.regionId, taskIndex: result.taskIndex, enemy: result.enemy, combat: null, actionSeq: 0 };
      return result;
    },
    async submitCombatAction(runId, actionId, expectedSeq, action) {
      if (!session?.token) throw new Error('session_missing');
      const result = await request('/api/expeditions/action', session.token, { runId, actionId, expectedSeq, action });
      if (activeExpedition?.runId === runId) { activeExpedition.combat = result.combat; activeExpedition.actionSeq = result.actionSeq; }
      if (result.status !== 'active') activeExpedition = null;
      return result;
    },
    async getActiveExpedition() {
      if (!session?.token) throw new Error('session_missing');
      const result = await request('/api/expeditions/active', session.token);
      activeExpedition = result.expedition || null;
      return activeExpedition;
    },
    async abandonExpedition(runId) {
      if (!session?.token) throw new Error('session_missing');
      const result = await request('/api/expeditions/abandon', session.token, { runId });
      if (activeExpedition?.runId === runId) activeExpedition = null;
      return result;
    },
    disableCombat() { combatReady = false; if (window.VEK_ONLINE) window.VEK_ONLINE.combatReady = false; },
    matchesBaseline(snapshot) { return !baselineState || JSON.stringify(playerState(snapshot)) === baselineState; },
    acceptLocalState(snapshot) { storeBaseline(snapshot); },
    getActiveExpedition: () => api.getActiveExpedition()
  };
  async function connect() {
    if (!tg?.initData) { setStatus('СЕТЬ: ОЖИДАНИЕ TELEGRAM', 'local'); return; }
    setStatus('СЕТЬ: ПРОВЕРКА ДОСТУПА', 'pending');
    try {
      try { session = JSON.parse(sessionStorage.getItem(storageKey) || 'null'); } catch {}
      if (!session?.token || Number(session.expiresAt) <= Math.floor(Date.now() / 1000)) {
        session = await request('/api/auth/telegram', null, { initData: tg.initData });
        sessionStorage.setItem(storageKey, JSON.stringify(session));
      }
      const me = await request('/api/player/me', session.token);
      let migratedNow = false;
      if (!me.cloudSave) {
        let legacy = null; try { legacy = JSON.parse(localStorage.getItem('vek-demo-save') || 'null'); } catch {}
        if (legacy && typeof legacy === 'object' && !Array.isArray(legacy)) {
          const migration = await request('/api/player/migrate', session.token, { schemaVersion: 1, snapshot: legacy });
          migratedNow = !!migration.migrated;
          if (migratedNow) storeBaseline(legacy);
          setStatus(migratedNow ? 'СЕТЬ: ПРОГРЕСС СКОПИРОВАН' : 'СЕТЬ: ОБЛАЧНАЯ КОПИЯ УЖЕ ЕСТЬ', 'online');
        } else setStatus('СЕТЬ: АККАУНТ СОЗДАН', 'online');
      } else setStatus('СЕТЬ: ОБЛАЧНАЯ КОПИЯ НАЙДЕНА', 'online');
      try { activeExpedition = await api.getActiveExpedition(); } catch { activeExpedition = null; }
      const local = (() => { try { return JSON.parse(localStorage.getItem('vek-demo-save') || 'null'); } catch { return null; } })();
      if (!baselineState) { try { baselineState = sessionStorage.getItem(baselineKey); } catch {} }
      const localMatchesBaseline = !!(baselineState && local && JSON.stringify(playerState(local)) === baselineState);
      const resumable = !!(activeExpedition && local?.activeRun?.serverRunId === activeExpedition.runId && localMatchesBaseline);
      combatReady = (migratedNow && !local?.activeRun) || resumable;
      if (resumable) setStatus('СЕТЬ: СЕРВЕРНЫЙ БОЙ ВОССТАНОВЛЕН', 'online');
      window.VEK_ONLINE = { ...api, connected: true, combatReady, player: session.player, cloudSave: me.cloudSave || null, activeExpedition };
      window.dispatchEvent(new CustomEvent('vek-online-ready', { detail: window.VEK_ONLINE }));
    } catch (error) {
      setStatus(error.message === 'server_not_configured' ? 'СЕТЬ: СЕРВЕР НЕ НАСТРОЕН' : 'СЕТЬ: ОФЛАЙН · ПРОГРЕСС ЛОКАЛЬНО', 'local');
      window.VEK_ONLINE = { connected: false, combatReady: false, error: error.message };
    }
  }
  connect();
})();
