/* VEK GAMES ONLINE — Telegram identity and server-authored character bootstrap. */
(function () {
  'use strict';
  const apiBase = String(window.VEK_API_BASE || '').replace(/\/$/, '');
  const tg = window.Telegram?.WebApp, storageKey = 'vek-online-session-v1';
  const status = document.createElement('div');
  status.id = 'onlineStatus'; status.className = 'online-status'; status.textContent = 'СЕТЬ: ПРОВЕРКА TELEGRAM';
  const top = document.querySelector('.top');
  if (top) top.append(status);
  const setStatus = (text, mode) => { status.textContent = text; status.dataset.mode = mode || 'pending'; };
  async function request(path, token, payload) {
    const headers = { 'content-type': 'application/json' };
    if (token) headers.authorization = 'Bearer ' + token;
    const result = await fetch(apiBase + path, { method: payload ? 'POST' : 'GET', headers, body: payload ? JSON.stringify(payload) : undefined, cache: 'no-store' });
    const data = await result.json().catch(() => ({}));
    if (!result.ok) throw new Error(data.error || 'network_error');
    return data;
  }
  let activeSession = null;
  async function connect() {
    if (!tg?.initData) {
      setStatus('СЕТЬ: ОЖИДАНИЕ TELEGRAM', 'pending');
      window.VEK_ONLINE = { connected: false, ready: false, error: 'telegram_required' };
      return;
    }
    setStatus('СЕТЬ: ПРОВЕРКА ДОСТУПА', 'pending');
    try {
      let session = null;
      try { session = JSON.parse(sessionStorage.getItem(storageKey) || 'null'); } catch {}
      if (!session?.token || Number(session.expiresAt) <= Math.floor(Date.now() / 1000)) {
        session = await request('/api/auth/telegram', null, { initData: tg.initData });
        sessionStorage.setItem(storageKey, JSON.stringify(session));
      }
      activeSession = session;
      const me = await request('/api/player/me', session.token);
      if (!me.snapshot || typeof me.snapshot !== 'object' || Array.isArray(me.snapshot)) throw new Error('server_character_missing');
      window.VEK_ONLINE = { connected: true, ready: true, player: session.player, cloudSave: me.cloudSave, snapshot: me.snapshot, command: async (path, payload) => {\n        if (!activeSession?.token) throw new Error('online_session_missing');\n        const result = await request(path, activeSession.token, payload);\n        if (result.snapshot) window.VEK_ONLINE.snapshot = result.snapshot;\n        if (result.cloudSave) window.VEK_ONLINE.cloudSave = result.cloudSave;\n        window.dispatchEvent(new CustomEvent('vek-online-state', { detail: result }));\n        return result;\n      } };
      setStatus('СЕТЬ: СЕРВЕРНЫЙ ПЕРСОНАЖ ПОЛУЧЕН', 'online');
      window.dispatchEvent(new CustomEvent('vek-online-ready', { detail: window.VEK_ONLINE }));
    } catch (error) {
      window.VEK_ONLINE = { connected: false, ready: false, error: error.message };
      setStatus(error.message === 'server_not_configured' ? 'СЕТЬ: СЕРВЕР НЕ НАСТРОЕН' : 'СЕТЬ: НЕТ СВЯЗИ С СЕРВЕРОМ', 'error');
      window.dispatchEvent(new CustomEvent('vek-online-error', { detail: { error: error.message } }));
    }
  }
  connect();
})();
