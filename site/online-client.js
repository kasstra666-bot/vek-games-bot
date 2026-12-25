/* VEK GAMES ONLINE — Telegram identity + one-time legacy save backup. */
(function () {
  'use strict';
  const apiBase = String(window.VEK_API_BASE || '').replace(/\/$/, '');
  const tg = window.Telegram?.WebApp, storageKey = 'vek-online-session-v1';
  const status = document.createElement('div');
  status.id = 'onlineStatus'; status.className = 'online-status'; status.textContent = 'СЕТЬ: ЛОКАЛЬНЫЙ РЕЖИМ';
  const top = document.querySelector('.top'); if (top) top.appendChild(status);
  const setStatus = (text, mode) => { status.textContent = text; status.dataset.mode = mode || 'local'; };
  async function request(path, token, payload) {
    const headers = { 'content-type': 'application/json' }; if (token) headers.authorization = 'Bearer ' + token;
    const result = await fetch(apiBase + path, { method: payload ? 'POST' : 'GET', headers, body: payload ? JSON.stringify(payload) : undefined });
    const data = await result.json().catch(() => ({})); if (!result.ok) throw new Error(data.error || 'network_error'); return data;
  }
  async function connect() {
    if (!tg?.initData) { setStatus('СЕТЬ: ОЖИДАНИЕ TELEGRAM', 'local'); return; }
    setStatus('СЕТЬ: ПРОВЕРКА ДОСТУПА', 'pending');
    try {
      let session = null; try { session = JSON.parse(sessionStorage.getItem(storageKey) || 'null'); } catch {}
      if (!session?.token || Number(session.expiresAt) <= Math.floor(Date.now() / 1000)) {
        session = await request('/api/auth/telegram', null, { initData: tg.initData });
        sessionStorage.setItem(storageKey, JSON.stringify(session));
      }
      const me = await request('/api/player/me', session.token);
      if (!me.cloudSave) {
        let legacy = null; try { legacy = JSON.parse(localStorage.getItem('vek-demo-save') || 'null'); } catch {}
        if (legacy && typeof legacy === 'object' && !Array.isArray(legacy)) {
          const migration = await request('/api/player/migrate', session.token, { schemaVersion: 1, snapshot: legacy });
          setStatus(migration.migrated ? 'СЕТЬ: ПРОГРЕСС СКОПИРОВАН' : 'СЕТЬ: ОБЛАЧНАЯ КОПИЯ УЖЕ ЕСТЬ', 'online');
        } else setStatus('СЕТЬ: АККАУНТ СОЗДАН', 'online');
      } else setStatus('СЕТЬ: ОБЛАЧНАЯ КОПИЯ НАЙДЕНА', 'online');
      const online = {
        connected: true, player: session.player, cloudSave: me.cloudSave || null,
        request: (path, payload) => request(path, session.token, payload),
        getCloudSave: () => request('/api/player/save', session.token),
        async isProfileInSync() {
          if (!window.VEK_GAME_BRIDGE?.getCombatProfile) return false;
          try {
            const remote = await this.getCloudSave();
            const project = value => {
              const sort = item => Array.isArray(item) ? item.map(sort) : item && typeof item === 'object'
                ? Object.fromEntries(Object.keys(item).sort().map(key => [key, sort(item[key])])) : item;
              const source = value || {};
              return sort({
                health: Number(source.health) || 0, level: Number(source.level) || 1,
                xp: Number(source.xp) || 0, credits: Number(source.credits) || 0,
                playerClass: source.playerClass || 'scout', skills: source.skills || {},
                equipment: source.equipment || {}, inventory: source.inventory || {},
                shelter: source.shelter || {}, artifacts: source.artifacts || [],
                equippedArtifact: source.equippedArtifact || null,
                shelterStaffProgress: source.shelterStaffProgress || {}
              });
            };
            return JSON.stringify(project(remote.snapshot)) === JSON.stringify(project(window.VEK_GAME_BRIDGE.getCombatProfile()));
          } catch { return false; }
        },
        startExpedition: (regionId, taskIndex) => request('/api/expeditions/start', session.token, { regionId, taskIndex }),
        sendCombatAction: (runId, action, expectedSeq, actionId) => request('/api/expeditions/action', session.token, { runId, action, expectedSeq, actionId }),
        getActiveExpedition: () => request('/api/expeditions/active', session.token),
        abandonExpedition: runId => request('/api/expeditions/abandon', session.token, { runId })
      };
      window.VEK_ONLINE = online;
      try {
        const cloud = await online.getCloudSave();
        online.cloudSave = { schemaVersion: cloud.schemaVersion, revision: cloud.revision, updatedAt: cloud.updatedAt };
      } catch (error) {
        online.combatUnavailableReason = error.message;
      }
      if (online.cloudSave) {
        try {
          const active = await online.getActiveExpedition();
          if (active.expedition && window.VEK_GAME_BRIDGE?.resumeServerExpedition) {
            const cloud = await online.getCloudSave();
            window.VEK_GAME_BRIDGE.resumeServerExpedition(active.expedition, cloud.snapshot);
          }
        } catch {}
      }
      window.dispatchEvent(new CustomEvent('vek-online-ready', { detail: window.VEK_ONLINE }));
    } catch (error) {
      setStatus(error.message === 'server_not_configured' ? 'СЕТЬ: СЕРВЕР НЕ НАСТРОЕН' : 'СЕТЬ: ОФЛАЙН · ПРОГРЕСС ЛОКАЛЬНО', 'local');
      window.VEK_ONLINE = { connected: false, error: error.message };
    }
  }
  connect();
})();
