/* VEK GAMES ONLINE — Telegram identity + one-time legacy save backup. */
(function () {
  'use strict';
  const apiBase = String(window.VEK_API_BASE || '').replace(/\/$/, '');
  const tg = window.Telegram?.WebApp, storageKey = 'vek-online-session-v1';
  const status = document.createElement('div');
  status.id = 'onlineStatus'; status.className = 'online-status'; status.textContent = 'СЕТЬ: ЛОКАЛЬНЫЙ РЕЖИМ';
  const top = document.querySelector('.top');
  const importButton = document.createElement('button');
  importButton.type = 'button'; importButton.className = 'online-import-btn'; importButton.textContent = 'ИМПОРТ ПРОГРЕССА'; importButton.hidden = true;
  if (top) top.append(status, importButton);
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
      window.VEK_ONLINE = { connected: true, player: session.player, cloudSave: me.cloudSave || null };
      window.dispatchEvent(new CustomEvent('vek-online-ready', { detail: window.VEK_ONLINE }));
    } catch (error) {
      setStatus(error.message === 'server_not_configured' ? 'СЕТЬ: СЕРВЕР НЕ НАСТРОЕН' : 'СЕТЬ: ОФЛАЙН · ПРОГРЕСС ЛОКАЛЬНО', 'local');
      window.VEK_ONLINE = { connected: false, error: error.message };
    }
  }
  connect();
})();
