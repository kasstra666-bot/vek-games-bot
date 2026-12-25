/* VEK GAMES ONLINE — Telegram identity + guarded legacy save import. */
(function () {
  'use strict';
  const apiBase = String(window.VEK_API_BASE || '').replace(/\/$/, '');
  const tg = window.Telegram?.WebApp, storageKey = 'vek-online-session-v1';
  const status = document.createElement('div');
  status.id = 'onlineStatus'; status.className = 'online-status'; status.textContent = 'СЕТЬ: ЛОКАЛЬНЫЙ РЕЖИМ';
  const top = document.querySelector('.top');
  const importButton = document.createElement('button');
  importButton.type = 'button'; importButton.className = 'online-import-btn';
  importButton.textContent = 'ИМПОРТ ПРОГРЕССА'; importButton.hidden = true;
  if (top) top.append(status, importButton);
  const setStatus = (text, mode) => { status.textContent = text; status.dataset.mode = mode || 'local'; };
  async function request(path, token, payload) {
    const headers = { 'content-type': 'application/json' };
    if (token) headers.authorization = 'Bearer ' + token;
    const result = await fetch(apiBase + path, { method: payload ? 'POST' : 'GET', headers, body: payload ? JSON.stringify(payload) : undefined });
    const data = await result.json().catch(() => ({}));
    if (!result.ok) throw new Error(data.error || 'network_error');
    return data;
  }
  async function connect() {
    if (!tg?.initData) { setStatus('СЕТЬ: ОЖИДАНИЕ TELEGRAM', 'local'); return; }
    setStatus('СЕТЬ: ПРОВЕРКА ДОСТУПА', 'pending');
    try {
      let session = null;
      try { session = JSON.parse(sessionStorage.getItem(storageKey) || 'null'); } catch {}
      if (!session?.token || Number(session.expiresAt) <= Math.floor(Date.now() / 1000)) {
        session = await request('/api/auth/telegram', null, { initData: tg.initData });
        sessionStorage.setItem(storageKey, JSON.stringify(session));
      }
      const me = await request('/api/player/me', session.token);
      let cloudSave = me.cloudSave || null;
      if (!cloudSave) {
        let legacy = null;
        try { legacy = JSON.parse(localStorage.getItem('vek-demo-save') || 'null'); } catch {}
        if (legacy && typeof legacy === 'object' && !Array.isArray(legacy)) {
          const migration = await request('/api/player/migrate', session.token, { schemaVersion: 1, snapshot: legacy });
          cloudSave = migration.cloudSave || null;
          setStatus(migration.migrated ? 'СЕТЬ: ПРОГРЕСС СКОПИРОВАН' : 'СЕТЬ: ОБЛАЧНАЯ КОПИЯ УЖЕ ЕСТЬ', 'online');
        } else setStatus('СЕТЬ: АККАУНТ СОЗДАН', 'online');
      } else setStatus('СЕТЬ: ОБЛАЧНАЯ КОПИЯ НАЙДЕНА', 'online');

      const hasLocalSave = () => {
        try { const value = JSON.parse(localStorage.getItem('vek-demo-save') || 'null'); return !!(value && typeof value === 'object' && !Array.isArray(value)); }
        catch { return false; }
      };
      const canImport = !!(cloudSave && Number(cloudSave.revision) === 1 && hasLocalSave());
      importButton.hidden = !canImport;
      importButton.disabled = false;
      importButton.onclick = async () => {
        if (importButton.disabled || importButton.hidden) return;
        if (!window.confirm('Импортировать текущее локальное сохранение в облако? Это одноразовый перенос. Он доступен только до начала серверных экспедиций и не удаляет локальную копию.')) return;
        let local = null;
        try { local = JSON.parse(localStorage.getItem('vek-demo-save') || 'null'); } catch {}
        if (!local || typeof local !== 'object' || Array.isArray(local)) return;
        importButton.disabled = true;
        try {
          const imported = await request('/api/player/import-local', session.token, { schemaVersion: 1, snapshot: local });
          cloudSave = imported.cloudSave || cloudSave;
          importButton.hidden = true;
          setStatus('СЕТЬ: ЛОКАЛЬНЫЙ ПРОГРЕСС ПЕРЕНЕСЁН', 'online');
          window.VEK_ONLINE = { ...window.VEK_ONLINE, cloudSave };
          window.dispatchEvent(new CustomEvent('vek-online-save-imported', { detail: { cloudSave } }));
        } catch (error) {
          importButton.disabled = false;
          importButton.hidden = true;
          setStatus(error.message === 'cloud_save_advanced' || error.message === 'server_progress_exists' || error.message === 'cloud_save_conflict'
            ? 'СЕТЬ: ОБЛАЧНЫЙ ПРОГРЕСС УЖЕ ИЗМЕНЁН' : 'СЕТЬ: ИМПОРТ НЕ ВЫПОЛНЕН', 'local');
        }
      };
      window.VEK_ONLINE = { connected: true, player: session.player, cloudSave };
      window.dispatchEvent(new CustomEvent('vek-online-ready', { detail: window.VEK_ONLINE }));
    } catch (error) {
      setStatus(error.message === 'server_not_configured' ? 'СЕТЬ: СЕРВЕР НЕ НАСТРОЕН' : 'СЕТЬ: ОФЛАЙН · ПРОГРЕСС ЛОКАЛЬНО', 'local');
      window.VEK_ONLINE = { connected: false, error: error.message };
    }
  }
  connect();
})();
