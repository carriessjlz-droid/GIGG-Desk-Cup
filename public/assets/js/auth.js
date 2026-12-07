/* ============================================================
 * auth.js — 登录闸门 / 首次改密 / 退出
 * 只有通过这里，App 才会继续初始化
 * ============================================================ */

const Auth = (function () {
  const gateEl = () => document.getElementById('gate');
  let resolveLogin = null;

  function show(html) {
    const g = gateEl();
    if (!g) return;
    g.hidden = false;
    g.innerHTML = html;
    document.body.classList.add('is-gated');
  }

  function hide() {
    const g = gateEl();
    if (g) { g.hidden = true; g.innerHTML = ''; }
    document.body.classList.remove('is-gated');
  }

  function err(msg) {
    const e = document.querySelector('.gate-err');
    if (e) { e.textContent = msg || ''; e.classList.toggle('on', !!msg); }
  }

  /* ---------- 登录界面 ---------- */
  function paintLogin(prefill) {
    show(`
      <div class="gate-card">
        <div class="gate-mark">
          <svg viewBox="0 0 48 48" aria-hidden="true">
            <circle cx="24" cy="24" r="21" fill="none" stroke="currentColor" stroke-width="2.4"/>
            <path d="M24 9l7 5-2.7 8.3h-8.6L17 14z" fill="currentColor"/>
            <path d="M8.4 27.6l6.9-5 6.6 4.8-2.6 8.1-8.2.6z" fill="currentColor" opacity=".55"/>
            <path d="M39.6 27.6l-6.9-5-6.6 4.8 2.6 8.1 8.2.6z" fill="currentColor" opacity=".55"/>
            <path d="M24 39.5l-4.2-6.6 4.2-3.1 4.2 3.1z" fill="currentColor"/>
          </svg>
          <div><b>DESK CUP</b><small>桌面足球积分联赛</small></div>
        </div>
        <form id="gate-form" autocomplete="on">
          <label class="gate-field">
            <span>账号</span>
            <input id="gate-user" name="username" type="text" autocapitalize="off" autocorrect="off"
                   spellcheck="false" autocomplete="username" placeholder="比如 shawn" value="${prefill || ''}">
          </label>
          <label class="gate-field">
            <span>密码</span>
            <input id="gate-pass" name="password" type="password" autocomplete="current-password" placeholder="初始密码找管理员要">
          </label>
          <p class="gate-err"></p>
          <button class="btn primary gate-go" type="submit">登录</button>
        </form>
        <p class="gate-tip">账号由管理员统一发放 · 第一次登录会让你改密码</p>
      </div>`);

    const form = document.getElementById('gate-form');
    const user = document.getElementById('gate-user');
    const pass = document.getElementById('gate-pass');
    const btn = form.querySelector('button[type="submit"]');

    form.addEventListener('submit', async e => {
      e.preventDefault();
      const u = user.value.trim();
      if (!u) { user.focus(); return err('请输入账号'); }
      if (!pass.value) { pass.focus(); return err('请输入密码'); }
      btn.disabled = true;
      btn.textContent = '登录中…';
      err('');
      try {
        await Cloud.signIn(u, pass.value);
        await Store.load();
        hide();
        if (resolveLogin) { const r = resolveLogin; resolveLogin = null; r(true); }
      } catch (ex) {
        err(ex.message || '登录失败');
        btn.disabled = false;
        btn.textContent = '登录';
        pass.select();
      }
    });

    setTimeout(() => (prefill ? pass : user).focus(), 60);
  }

  function waitLogin(prefill) {
    paintLogin(prefill);
    return new Promise(resolve => { resolveLogin = resolve; });
  }

  /* ---------- 首次改密 ---------- */
  function paintChangePwd() {
    show(`
      <div class="gate-card">
        <h2>设置新密码</h2>
        <p class="gate-lead">初始密码只能用一次，先给自己设一个记得住的。</p>
        <form id="pwd-form" autocomplete="off">
          <label class="gate-field">
            <span>新密码</span>
            <input id="np1" type="password" autocomplete="new-password" placeholder="至少 6 位">
          </label>
          <label class="gate-field">
            <span>再输一次</span>
            <input id="np2" type="password" autocomplete="new-password" placeholder="确认一遍">
          </label>
          <p class="gate-err"></p>
          <button class="btn primary gate-go" type="submit">保存并进入</button>
        </form>
        <p class="gate-tip">忘记密码不要紧，管理员可以帮你重置</p>
      </div>`);

    const form = document.getElementById('pwd-form');
    const p1 = document.getElementById('np1');
    const p2 = document.getElementById('np2');
    const btn = form.querySelector('button[type="submit"]');

    form.addEventListener('submit', async e => {
      e.preventDefault();
      if (p1.value.length < 6) { p1.focus(); return err('密码至少 6 位'); }
      if (p1.value !== p2.value) { p2.focus(); return err('两次输入不一致'); }
      btn.disabled = true;
      btn.textContent = '保存中…';
      err('');
      try {
        await Cloud.changePassword(p1.value);
        hide();
        UI.toast('密码已更新', 'ok');
        if (resolveLogin) { const r = resolveLogin; resolveLogin = null; r(true); }
      } catch (ex) {
        err(ex.message || '修改失败');
        btn.disabled = false;
        btn.textContent = '保存并进入';
      }
    });
    setTimeout(() => p1.focus(), 60);
  }

  /* ---------- 致命错误 ---------- */
  function fatal(msg) {
    show(`
      <div class="gate-card">
        <h2>连不上服务器</h2>
        <p class="gate-lead">${UI.esc(msg || '请检查网络后重试')}</p>
        <button class="btn primary gate-go" id="gate-retry">重试</button>
        <button class="btn ghost gate-go" id="gate-out" style="margin-top:8px">退出登录</button>
      </div>`);
    document.getElementById('gate-retry').addEventListener('click', () => location.reload());
    document.getElementById('gate-out').addEventListener('click', () => logout());
  }

  /* ---------- 闸门 ---------- */
  async function gate(mode) {
    Cloud.restore();

    if (Cloud.loggedIn) {
      try {
        await Store.load();
      } catch (e) {
        if (e.status === 401) {
          await Cloud.signOut();
        } else {
          fatal(e.message);
          return false;
        }
      }
    }

    if (!Cloud.loggedIn) {
      const ok = await waitLogin('');
      if (!ok) return false;
    }

    const meta = (Cloud.user && Cloud.user.user_metadata) || {};
    if (meta.must_change) {
      await new Promise(resolve => {
        paintChangePwd();
        const h = setInterval(() => {
          const g = gateEl();
          if (g && g.hidden) { clearInterval(h); resolve(); }
        }, 150);
      });
    }

    // 管理员页面只给管理员
    if (mode === 'admin' && !Store.isAdmin) {
      location.replace('/');
      return false;
    }

    hide();
    return true;
  }

  async function logout() {
    Store.stopPolling();
    await Cloud.signOut();
    location.href = '/';
  }

  return { gate, logout, fatal };
})();
