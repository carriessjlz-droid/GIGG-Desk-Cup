/* ============================================================
 * ui.js — 通用 UI：弹层 / 搜索选择器 / 提示 / 音效 / 小组件
 * ============================================================ */

const UI = (function () {
  const esc = s => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

  const fmtInt = n => (Math.round(Number(n) || 0)).toLocaleString('en-US');
  const fmtTime = sec => {
    const s = Math.max(0, Math.ceil(sec));
    const m = Math.floor(s / 60), r = s % 60;
    return String(m).padStart(2, '0') + ':' + String(r).padStart(2, '0');
  };
  const pct = (p, d = 1) => (p * 100).toFixed(d) + '%';

  function flag(t, cls) {
    if (!t) return `<span class="flag flag-empty ${cls || ''}"></span>`;
    return `<img class="flag ${cls || ''}" src="assets/flags/${t.flag}.svg" alt="${esc(t.country)}" draggable="false">`;
  }

  /* ---------- Toast ---------- */
  function toast(msg, type) {
    const root = document.getElementById('toast-root');
    const el = document.createElement('div');
    el.className = 'toast ' + (type || '');
    el.innerHTML = `<span>${esc(msg)}</span>`;
    root.appendChild(el);
    requestAnimationFrame(() => el.classList.add('in'));
    setTimeout(() => {
      el.classList.remove('in');
      setTimeout(() => el.remove(), 260);
    }, 2600);
  }

  /* ---------- Modal ---------- */
  function openModal(opts) {
    const root = document.getElementById('modal-root');
    const wrap = document.createElement('div');
    wrap.className = 'modal-backdrop';
    wrap.innerHTML = `
      <div class="modal ${opts.size ? 'modal-' + opts.size : ''}" role="dialog" aria-modal="true">
        <div class="modal-head">
          <h3>${esc(opts.title || '')}</h3>
          <button class="icon-btn ghost close" aria-label="关闭">✕</button>
        </div>
        <div class="modal-body">${opts.body || ''}</div>
        ${opts.footer ? `<div class="modal-foot">${opts.footer}</div>` : ''}
      </div>`;
    root.appendChild(wrap);

    const close = () => {
      wrap.classList.add('out');
      setTimeout(() => wrap.remove(), 200);
      document.removeEventListener('keydown', onKey, true);
      if (opts.onClose) opts.onClose();
    };
    const onKey = e => {
      if (e.key === 'Escape') { e.stopPropagation(); close(); }
    };
    wrap.addEventListener('mousedown', e => { if (e.target === wrap) close(); });
    wrap.querySelector('.close').addEventListener('click', close);
    document.addEventListener('keydown', onKey, true);
    requestAnimationFrame(() => wrap.classList.add('in'));
    if (opts.onMount) opts.onMount(wrap, close);
    return { close, root: wrap };
  }

  /* ---------- 搜索式球队选择器 ---------- */
  function pickTeam(opts) {
    const o = opts || {};
    const excluded = () => Array.isArray(o.exclude) ? o.exclude : (o.exclude ? [o.exclude] : []);
    const blockedWhy = t => (o.blocked && o.blocked[t.id]) || '';
    return new Promise(resolve => {
      const list = () => Store.state.teams
        .filter(t => !excluded().includes(t.id))
        .filter(t => !o.aliveOnly || !Store.eliminated(t.id) || blockedWhy(t))
        .sort((x, y) => (o.aliveOnly ? 0 : 0) || x.code.localeCompare(y.code));

      const rowHtml = t => {
        const st = Store.stats(t.id);
        const why = blockedWhy(t);
        const elim = why
          ? `<em class="tag tag-lock">${o.blockedLabel || '本轮已出场'}</em>`
          : (o.aliveOnly ? '' : (Store.eliminated(t.id) ? '<em class="tag tag-out">已淘汰</em>' : ''));
        return `<button class="pick-row ${why ? 'is-blocked' : ''}${o.hideFlag ? ' is-noflag' : ''}" data-team="${t.id}" ${why ? 'disabled' : ''}>
          ${o.hideFlag ? '' : flag(t)}
          <span class="pick-name">${esc(t.name)}<small>${esc(t.country)}${elim}</small></span>
          <span class="pick-meta">${fmtInt(t.rating)}</span>
          <span class="pick-sub">${st.wins}-${st.losses}</span>
        </button>`;
      };

      const m = openModal({
        title: o.title || '选择球队',
        size: 'pick',
        body: `
          <div class="pick-search">
            <input type="text" id="pick-input" placeholder="搜索人名 / 国家 / 编号…" autocomplete="off">
            ${o.aliveOnly ? '<label class="pick-toggle"><input type="checkbox" id="pick-all"> 显示已淘汰</label>' : ''}
            <span class="pick-count" id="pick-count"></span>
          </div>
          <div class="pick-list" id="pick-list"></div>`,
        onMount(wrap, close) {
          const input = wrap.querySelector('#pick-input');
          const box = wrap.querySelector('#pick-list');
          let showAll = false;

          const render = () => {
            const q = input.value.trim().toLowerCase();
            let arr = list();
            if (o.aliveOnly && showAll) arr = Store.state.teams.filter(t => !excluded().includes(t.id));
            if (q) {
              arr = arr.filter(t =>
                t.name.toLowerCase().includes(q) ||
                t.country.toLowerCase().includes(q) ||
                t.code.includes(q));
            }
            box.innerHTML = arr.length
              ? arr.map(rowHtml).join('')
              : '<div class="pick-empty">没有匹配的球队</div>';
            const cnt = wrap.querySelector('#pick-count');
            if (cnt) cnt.textContent = `${arr.length} / ${Store.state.teams.length} 人`;
          };
          input.addEventListener('input', render);
          const all = wrap.querySelector('#pick-all');
          if (all) all.addEventListener('change', () => { showAll = all.checked; render(); });
          box.addEventListener('click', e => {
            const b = e.target.closest('[data-team]:not(.is-blocked)');
            if (!b) return;
            resolve(b.dataset.team);
            close();
          });
          render();
          setTimeout(() => input.focus(), 30);
          wrap.addEventListener('keydown', e => {
            if (e.key === 'Enter') {
              const first = box.querySelector('[data-team]:not(.is-blocked)');
              if (first) { resolve(first.dataset.team); close(); }
            }
          });
          wrap.addEventListener('click', e => {
            if (e.target === wrap) resolve(null);
          });
          wrap.querySelector('.close').addEventListener('click', () => resolve(null));
        }
      });
      // Esc 关闭 → 返回 null
      document.addEventListener('keydown', function escOnce(e) {
        if (e.key === 'Escape') {
          document.removeEventListener('keydown', escOnce, true);
          resolve(null);
        }
      }, true);
      void m;
    });
  }

  /* ---------- 确认框 ---------- */
  function confirmDialog(opts) {
    return new Promise(resolve => {
      const m = openModal({
        title: opts.title || '确认',
        size: 'sm',
        body: `<p class="confirm-text">${opts.text || ''}</p>`,
        footer: `<button class="btn ghost" data-r="0">取消</button>
                 <button class="btn ${opts.danger ? 'danger' : 'primary'}" data-r="1">${esc(opts.ok || '确定')}</button>`,
        onMount(wrap, close) {
          wrap.querySelectorAll('[data-r]').forEach(b => b.addEventListener('click', () => {
            resolve(b.dataset.r === '1');
            close();
          }));
        },
        onClose() { resolve(false); }
      });
      void m;
    });
  }

  /* ---------- 音效 ---------- */
  const Sound = (function () {
    let ctx = null;
    let enabled = true;
    function ac() {
      if (!ctx) {
        const C = window.AudioContext || window.webkitAudioContext;
        if (!C) return null;
        ctx = new C();
      }
      if (ctx.state === 'suspended') ctx.resume();
      return ctx;
    }
    function ding(t0, freq, gain, dur) {
      const c = ac(); if (!c) return;
      const o = c.createOscillator(), g = c.createGain();
      o.type = 'sine'; o.frequency.value = freq;
      o.connect(g); g.connect(c.destination);
      g.gain.setValueAtTime(0, t0);
      g.gain.linearRampToValueAtTime(gain, t0 + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      o.start(t0); o.stop(t0 + dur + 0.05);
    }
    return {
      setEnabled(v) { enabled = !!v; },
      get enabled() { return enabled; },
      unlock() { if (enabled) ac(); },
      tick() {
        if (!enabled) return;
        const c = ac(); if (!c) return;
        const t = c.currentTime;
        ding(t, 1500, 0.06, 0.06);
      },
      bell() {
        if (!enabled) return;
        const c = ac(); if (!c) return;
        const t0 = c.currentTime + 0.02;
        for (let i = 0; i < 3; i++) {
          const t = t0 + i * 0.42;
          ding(t, 1046.5, 0.22, 1.1);
          ding(t, 1568, 0.12, 0.9);
          ding(t, 523.25, 0.16, 1.3);
        }
      },
      blip() {
        if (!enabled) return;
        const c = ac(); if (!c) return;
        ding(c.currentTime, 880, 0.08, 0.12);
      },
      /* 开盘音：「开始下注」上扬三音 + 亮尾音，和封盘的 bell 明显区分 */
      kickoff() {
        if (!enabled) return;
        const c = ac(); if (!c) return;
        const t0 = c.currentTime + 0.02;
        ding(t0, 523.25, 0.20, 0.17);
        ding(t0 + 0.13, 659.25, 0.20, 0.17);
        ding(t0 + 0.26, 783.99, 0.22, 0.22);
        ding(t0 + 0.27, 1046.5, 0.11, 0.62);
        ding(t0 + 0.42, 1567.98, 0.07, 0.44);
      }
    };
  })();

  /* ---------- 小组件 ---------- */
  function formatBadge(format) {
    return `<span class="fmt fmt-${format}">${FORMAT_SHORT[format]}</span>`;
  }

  function statusPill(m) {
    const map = {
      idle: ['待开盘', 'idle'],
      betting: ['下注中', 'live'],
      locked: ['已封盘', 'lock'],
      done: ['已结束', 'done']
    };
    const [txt, cls] = map[m.status] || map.idle;
    return `<span class="pill ${cls}"><i></i>${txt}</span>`;
  }

  function emptyState(text, sub) {
    return `<div class="empty"><div class="empty-ico">⌁</div><p>${esc(text)}</p>${sub ? `<small>${esc(sub)}</small>` : ''}</div>`;
  }

  return { esc, fmtInt, fmtTime, pct, flag, toast, openModal, pickTeam, confirmDialog, Sound, formatBadge, statusPill, emptyState };
})();
