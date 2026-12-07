/* ============================================================
 * cloud.js — 登录态与接口调用（不依赖任何前端库）
 * ------------------------------------------------------------
 * 直接用 Supabase Auth 的 REST 接口，省掉 supabase-js，
 * 页面保持「零构建、零依赖」。
 *   POST /auth/v1/token?grant_type=password
 *   POST /auth/v1/token?grant_type=refresh_token
 *   PUT  /auth/v1/user
 *   POST /auth/v1/logout
 * ============================================================ */

const Cloud = (function () {
  const KEY = 'desk-cup.session.v2';
  let cfg = null;
  let session = null;
  let skew = 0;                 // 服务器时间 − 本机时间（毫秒），用来对齐倒计时

  const now = () => Date.now() + skew;
  const getSkew = () => skew;

  /* ---------- 本地会话 ---------- */
  function readSession() {
    try {
      const raw = localStorage.getItem(KEY);
      if (!raw) return null;
      const s = JSON.parse(raw);
      if (!s || !s.access_token) return null;
      return s;
    } catch { return null; }
  }

  function writeSession(s) {
    session = s;
    try {
      if (s) localStorage.setItem(KEY, JSON.stringify(s));
      else localStorage.removeItem(KEY);
    } catch { /* 隐私模式下可能写不进去，忽略 */ }
  }

  function setSession(data) {
    if (!data || !data.access_token) return null;
    const prev = session || {};
    writeSession({
      access_token: data.access_token,
      refresh_token: data.refresh_token || prev.refresh_token || null,
      expires_at: Date.now() + (Number(data.expires_in) || 3600) * 1000,
      user: data.user || prev.user || null
    });
    return session;
  }

  /* ---------- 配置 ---------- */
  async function config() {
    if (cfg) return cfg;
    const res = await fetch('/api/config', { headers: { accept: 'application/json' } });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.msg || '读取站点配置失败');
    if (!data.url || !data.anonKey) throw new Error('站点还没有配置 SUPABASE_URL / SUPABASE_ANON_KEY');
    cfg = data;
    return cfg;
  }

  const emailOf = username => `${String(username || '').trim().toLowerCase()}@${(cfg && cfg.emailDomain) || 'desk-cup.local'}`;

  function authMsg(data) {
    const code = String((data && (data.error_code || data.code)) || '');
    const raw = String((data && (data.msg || data.error_description || data.message)) || '');
    if (code === 'invalid_credentials' || /invalid login credentials/i.test(raw)) return '账号或密码不对';
    if (code === 'email_not_confirmed' || /not confirmed/i.test(raw)) return '账号还没激活，请联系管理员';
    if (/rate limit|too many|over_request/i.test(code + raw)) return '尝试太频繁，等一分钟再试';
    if (code === 'user_not_found') return '账号或密码不对';
    return raw || '登录失败';
  }

  async function readJson(res) {
    const txt = await res.text();
    try { return txt ? JSON.parse(txt) : {}; } catch { return { msg: txt }; }
  }

  /* ---------- 登录 / 登出 ---------- */
  async function signIn(username, password) {
    const c = await config();
    const res = await fetch(`${c.url}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: { apikey: c.anonKey, 'content-type': 'application/json' },
      body: JSON.stringify({ email: emailOf(username), password: String(password || '') })
    });
    const data = await readJson(res);
    if (!res.ok) throw new Error(authMsg(data));
    setSession(data);
    return session;
  }

  async function refresh() {
    if (!session || !session.refresh_token) throw new Error('登录已过期，请重新登录');
    const c = await config();
    const res = await fetch(`${c.url}/auth/v1/token?grant_type=refresh_token`, {
      method: 'POST',
      headers: { apikey: c.anonKey, 'content-type': 'application/json' },
      body: JSON.stringify({ refresh_token: session.refresh_token })
    });
    const data = await readJson(res);
    if (!res.ok) { writeSession(null); throw new Error('登录已过期，请重新登录'); }
    setSession(data);
    return session;
  }

  async function token() {
    if (!session) throw new Error('请先登录');
    // 提前 90 秒续期，避免请求打到一半过期
    if (session.expires_at && Date.now() > session.expires_at - 90000) await refresh();
    return session.access_token;
  }

  async function signOut() {
    const s = session;
    writeSession(null);
    if (!s || !cfg) return;
    try {
      await fetch(`${cfg.url}/auth/v1/logout`, {
        method: 'POST',
        headers: { apikey: cfg.anonKey, authorization: 'Bearer ' + s.access_token }
      });
    } catch { /* 网络不通也无所谓，本地已清干净 */ }
  }

  /** 改密码；成功后把 user_metadata.must_change 置 false */
  async function changePassword(newPwd) {
    const c = await config();
    const t = await token();
    const meta = Object.assign({}, (session.user && session.user.user_metadata) || {}, { must_change: false });
    const res = await fetch(`${c.url}/auth/v1/user`, {
      method: 'PUT',
      headers: { apikey: c.anonKey, authorization: 'Bearer ' + t, 'content-type': 'application/json' },
      body: JSON.stringify({ password: String(newPwd), data: meta })
    });
    const data = await readJson(res);
    if (!res.ok) {
      const raw = String(data.msg || data.error_description || data.message || '');
      if (/weak|length|characters/i.test(raw)) throw new Error('密码太短，至少 6 位');
      if (/same|should be different/i.test(raw)) throw new Error('新密码不能和旧密码一样');
      throw new Error(raw || '修改密码失败');
    }
    if (session) {
      session.user = Object.assign({}, session.user, data);
      writeSession(session);
    }
    return data;
  }

  /* ---------- 业务接口 ---------- */
  async function api(path, payload, retried) {
    let t;
    try {
      t = await token();
    } catch (e) {
      throw e;
    }
    const headers = { authorization: 'Bearer ' + t, accept: 'application/json' };
    if (payload) headers['content-type'] = 'application/json';

    const res = await fetch(path, {
      method: payload ? 'POST' : 'GET',
      headers,
      body: payload ? JSON.stringify(payload) : undefined
    });

    if (res.status === 401 && !retried) {
      await refresh();                       // 过期就续一次再打
      return api(path, payload, true);
    }

    const data = await readJson(res);
    if (typeof data.serverNow === 'number') skew = data.serverNow - Date.now();
    if (!res.ok) {
      const err = new Error(data.msg || `请求失败（${res.status}）`);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  return {
    config, emailOf, signIn, signOut, refresh, changePassword, api,
    now, getSkew,
    get session() { return session; },
    get user() { return session && session.user; },
    restore() { session = readSession(); return session; },
    get loggedIn() { return !!(session && session.access_token); }
  };
})();
