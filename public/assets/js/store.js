/* ============================================================
 * store.js（云端版）— 对外 API 与离线版保持一致
 * ------------------------------------------------------------
 * 区别：
 *   · 数据来自服务器快照，不再写 localStorage
 *   · 所有写操作都变成 async，返回 { ok, msg }，成功后整份 state 被替换
 *   · 定时轮询，让别人的注单 / 赛果几秒内出现在自己屏幕上
 * ============================================================ */

const Store = (function () {
  const MIN_BET = 10;
  const BET_STEP = 10;
  const SOUND_KEY = 'desk-cup.sound.v1';

  const listeners = [];
  let state = blank();
  let me = null;
  let lastSync = 0;
  let lastError = '';
  let sig = '';
  let pollTimer = null;
  let busy = false;
  let loaded = false;

  function blank() {
    return {
      version: 1,
      settings: { countdown: 30, minOdds: 1, k: 32, initialChips: 1000, sound: true, showProb: true },
      teams: [],
      matches: [],
      adjustments: [],
      practice: [],
      practiceAdjustments: [],
      futures: { bets: [] },
      activeMatchId: 'S1'
    };
  }

  /* ---------- 设备级偏好（声音开关只影响自己这台设备） ---------- */
  function localSound() {
    try {
      const v = localStorage.getItem(SOUND_KEY);
      return v == null ? true : v === '1';
    } catch { return true; }
  }
  function setLocalSound(v) {
    try { localStorage.setItem(SOUND_KEY, v ? '1' : '0'); } catch { /* 忽略 */ }
  }

  /* ---------- 快照 ---------- */
  function signature(s) {
    return [
      s.activeMatchId,
      s.settings.countdown, s.settings.minOdds, s.settings.k, s.settings.initialChips, s.settings.showProb,
      s.teams.map(t => t.id + ':' + Math.round(t.rating || 0)).join(','),
      s.matches.map(m => [m.id, m.a, m.b, m.status, m.result ? m.result.a + '-' + m.result.b : '', m.timer.endsAt || ''].join('|')).join(','),
      s.matches.reduce((n, m) => n + (m.bets ? m.bets.length : 0), 0),
      (s.futures.bets || []).length,
      (s.adjustments || []).length,
      (s.practice || []).length,
      (s.practiceAdjustments || []).length
    ].join('§');
  }

  function apply(data, opts) {
    let changed = false;
    if (data && data.state) {
      const next = data.state;
      next.settings.sound = localSound();
      const s2 = signature(next);
      changed = s2 !== sig;
      sig = s2;
      state = next;
    }
    if (data && data.me) me = data.me;
    lastSync = Date.now();
    lastError = '';
    if (!opts || opts.render !== false) emit(changed);
    return changed;
  }

  function emit(force) {
    listeners.forEach(fn => fn(state, { force: !!force }));
  }

  /* ---------- 接口 ---------- */
  async function post(path, payload) {
    if (busy) return { ok: false, msg: '上一个操作还在处理，稍等一下' };
    busy = true;
    try {
      const r = await Cloud.api(path, payload);
      apply(r);
      return Object.assign({ ok: true, msg: r.msg || '' }, r);
    } catch (e) {
      if (e.status === 401) return { ok: false, msg: '登录已失效，请重新登录', relogin: true };
      return { ok: false, msg: e.message || '操作失败' };
    } finally {
      busy = false;
    }
  }

  const admin = payload => post('/api/admin', payload);

  /* ---------- 查询（与离线版一致） ---------- */
  const team = id => state.teams.find(t => t.id === id) || null;
  const teamName = id => (team(id) || { name: '—' }).name;
  const match = id => state.matches.find(m => m.id === id) || null;
  const activeMatch = () => match(state.activeMatchId) || state.matches[0] || null;

  function stats(teamId) {
    const s = { played: 0, wins: 0, losses: 0, gamesFor: 0, gamesAgainst: 0, form: [] };
    state.matches.forEach(m => {
      if (m.status !== 'done' || !m.result) return;
      const isA = m.a === teamId, isB = m.b === teamId;
      if (!isA && !isB) return;
      const my = isA ? m.result.a : m.result.b;
      const op = isA ? m.result.b : m.result.a;
      s.played++; s.gamesFor += my; s.gamesAgainst += op;
      if (my > op) { s.wins++; s.form.push('W'); } else { s.losses++; s.form.push('L'); }
    });
    return s;
  }

  const loserOf = m => (!m || !m.result || m.result.a === m.result.b) ? null
    : (m.result.a > m.result.b ? m.b : m.a);

  function championTeamId() {
    const f = state.matches.find(m => m.stage === 'F') || null;
    if (!f || !f.result) return null;
    return loserOf(f) === f.a ? f.b : f.a;
  }

  const allDone = () => state.matches.length > 0 && state.matches.every(m => m.status === 'done' && m.result);

  function isEliminated(teamId) {
    const lost = state.matches.filter(m => m.status === 'done' && m.result
      && (m.a === teamId || m.b === teamId) && loserOf(m) === teamId);
    if (!lost.length) return false;
    if (lost.some(m => m.stage === 'PLAY')) return true;
    const inPlay = state.matches.some(m => m.stage === 'PLAY' && !m.result && (m.a === teamId || m.b === teamId));
    return !(lost.every(m => m.stage === 'R1') && inPlay);
  }

  const eliminated = id => isEliminated(id);
  const aliveTeams = () => state.teams.filter(t => !isEliminated(t.id));

  function champProb(teamId, alive) {
    const list = alive || aliveTeams();
    if (list.length < 2) return list.some(t => t.id === teamId) ? 1 : 0;
    if (!list.some(t => t.id === teamId)) return 0;
    const rounds = Math.min(4, Math.max(1, Math.ceil(Math.log2(list.length))));
    const raw = list.map(t => {
      let sum = 0;
      list.forEach(o => { if (o.id !== t.id) sum += Engine.seriesWin(Engine.pGame(t.rating, o.rating), 3); });
      return { id: t.id, v: Math.pow(sum / (list.length - 1), rounds) };
    });
    const total = raw.reduce((s, x) => s + x.v, 0) || 1;
    const mine = raw.find(x => x.id === teamId);
    return mine ? mine.v / total : 0;
  }

  function futuresStatus(teamId) {
    if (isEliminated(teamId)) return { settled: true, win: false, tag: '淘汰', why: '押注队伍已淘汰，注单已结算' };
    const champ = allDone() ? championTeamId() : null;
    if (champ) {
      const win = teamId === champ;
      return { settled: true, win, tag: win ? '中' : '未中', why: win ? '最终冠军' : '赛事结束未中' };
    }
    return { settled: false, win: false, tag: '待定', why: '等待赛果' };
  }

  function futuresState() {
    const bets = (state.futures && state.futures.bets) || [];
    const done = allDone();
    const settled = bets.filter(b => futuresStatus(b.teamId).settled).length;
    return {
      finished: done,
      champId: done ? championTeamId() : null,
      count: bets.length,
      settled,
      pending: bets.length - settled
    };
  }

  function ledger() {
    const out = {};
    state.teams.forEach(t => {
      out[t.id] = { initial: state.settings.initialChips, staked: 0, payout: 0, adjusted: 0, bonus: 0, bets: 0, hits: 0, balance: 0 };
    });
    state.matches.forEach(m => {
      (m.bets || []).forEach(b => {
        const r = out[b.bettorId];
        if (!r) return;
        r.staked += b.amount;
        r.bets++;
      });
      if (m.status === 'done' && m.result) {
        Engine.settle(m, teamName).rows.forEach(r => {
          const o = out[r.bettorId];
          if (!o) return;
          o.payout += r.payout;
          if (r.win) o.hits++;
        });
        if (m.result.a !== m.result.b) {
          const win = m.result.a > m.result.b ? m.a : m.b;
          const o = out[win];
          if (o) o.bonus += Engine.stageBonus(m.stage);
        }
      }
    });
    (state.adjustments || []).forEach(a => {
      const o = out[a.teamId];
      if (o) o.adjusted += a.delta;
    });
    ((state.futures && state.futures.bets) || []).forEach(b => {
      const o = out[b.bettorId];
      if (!o) return;
      o.staked += b.amount;
      o.bets++;
      if (futuresStatus(b.teamId).win) {
        o.payout += Math.round(b.amount * b.odds);
        o.hits++;
      }
    });
    Object.keys(out).forEach(k => {
      const o = out[k];
      o.balance = o.initial - o.staked + o.payout + o.adjusted + o.bonus;
    });
    return out;
  }

  function balances() {
    const l = ledger();
    const bal = {};
    Object.keys(l).forEach(k => { bal[k] = l[k].balance; });
    return bal;
  }

  function stageUsed(matchId) {
    const m = match(matchId);
    const out = {};
    if (!m) return out;
    state.matches.forEach(x => {
      if (x.id === m.id || x.stage !== m.stage) return;
      if (x.a) out[x.a] = x.id;
      if (x.b) out[x.b] = x.id;
    });
    return out;
  }

  function marketDefs(m) { return MARKETS[m.format] || []; }

  function marketWinnerSide(def) {
    if (!def) return null;
    if (def.kind === 'win') return def.side || null;
    if (def.kind === 'score') return def.a > def.b ? 'A' : def.b > def.a ? 'B' : null;
    return null;
  }

  function selfBetBlocked(m, marketId, bettorId) {
    if (!m || !marketId || !bettorId) return false;
    const mySide = m.a === bettorId ? 'A' : m.b === bettorId ? 'B' : null;
    if (!mySide) return false;
    const w = marketWinnerSide(marketDefs(m).find(x => x.id === marketId));
    return !!w && w !== mySide;
  }

  function boardOf(m) {
    if (!m || !m.a || !m.b) return [];
    const A = team(m.a), B = team(m.b);
    if (!A || !B) return [];
    return Engine.board(A.rating, B.rating, m.format, state.settings.minOdds);
  }

  function marketLabel(m, id) {
    const def = marketDefs(m).find(x => x.id === id);
    if (!def) return id;
    const A = m.a ? teamName(m.a) : 'A';
    const B = m.b ? teamName(m.b) : 'B';
    return def.tpl.replace('{A}', A).replace('{B}', B);
  }

  /** 报价：与服务器同一套算法，本地现算，点下去立刻有数（下注时服务器会复核） */
  function quoteChampion(teamId) {
    const t = team(teamId);
    if (!t) return { ok: false, msg: '请先选择队伍 / 人名' };
    if (isEliminated(teamId)) return { ok: false, msg: `${t.name} 已被淘汰，无法报价` };
    if (allDone()) return { ok: false, msg: '赛事已结束，冠军盘已封盘' };
    const alive = aliveTeams();
    const prob = champProb(teamId, alive);
    const odds = Engine.toOdds(prob, state.settings.minOdds);
    return { ok: true, odds, prob, field: alive.length, msg: `${t.name} 冠军赔率 1:${odds}` };
  }

  /* ---------- 动作（全部走服务器） ---------- */
  const setActive = id => admin({ action: 'active', matchId: id });
  const setSide = (matchId, side, teamId) => admin({ action: 'side', matchId, side, teamId: teamId || null });
  const swapSides = matchId => admin({ action: 'swap', matchId });

  const startTimer = (id, seconds) => admin({ action: 'start', matchId: id, seconds: seconds || null });
  const pauseTimer = id => admin({ action: 'pause', matchId: id });
  const addTime = (id, delta) => admin({ action: 'add-time', matchId: id, delta });
  const setDuration = (id, seconds) => admin({ action: 'duration', matchId: id, seconds });
  const lockMatch = id => admin({ action: 'lock', matchId: id });
  const reopenMatch = id => admin({ action: 'reopen', matchId: id });

  const saveResult = (id, a, b) => admin({ action: 'result', matchId: id, a, b });
  const clearResult = id => admin({ action: 'clear-result', matchId: id });
  const resetMatch = id => admin({ action: 'reset-match', matchId: id });
  const deleteBet = (matchId, betId) => admin({ action: 'delete-bet', matchId, betId });
  const deleteFutures = id => admin({ action: 'delete-futures', betId: id });
  const adjustPoints = (teamId, delta, note) => admin({ action: 'adjust', teamId, delta, note });
  const deleteAdjustment = id => admin({ action: 'del-adjust', id });
  const bulkApply = async rows => {
    const r = await admin({ action: 'bulk', rows });
    const n = /导入 (\d+)/.exec(r.msg || '');
    return r.ok ? Number(n ? n[1] : 0) : 0;
  };
  const resetAll = () => admin({ action: 'reset-all' });
  const clearSides = () => admin({ action: 'clear-sides' });
  const resetPassword = username => admin({ action: 'reset-password', username });

  /* ---------- 演练赛 ---------- */
  const practiceList = () => (state.practice || []).slice();
  const baseOf = teamId => {
    const t = team(teamId);
    return t ? (t.baseRating == null ? 1500 : t.baseRating) : 1500;
  };
  const practiceStats = teamId => {
    let played = 0, wins = 0;
    practiceList().forEach(p => {
      if (!p.result || (p.a !== teamId && p.b !== teamId)) return;
      played++;
      const mine = p.a === teamId ? p.result.a : p.result.b;
      const opp = p.a === teamId ? p.result.b : p.result.a;
      if (mine > opp) wins++;
    });
    return { played, wins, losses: played - wins };
  };

  const addPractice = (a, b, format, x, y, note) =>
    admin({ action: 'practice-add', a, b, format, resultA: x, resultB: y, note: note || '' });
  const deletePractice = id => admin({ action: 'practice-del', id });
  const clearPractice = () => admin({ action: 'practice-clear' });
  const adjustBase = (teamId, delta, note) => admin({ action: 'practice-adjust', teamId, delta, note });
  const deleteBaseAdjust = id => admin({ action: 'practice-del-adjust', id });
  const importPractice = async rows => {
    const r = await admin({ action: 'practice-import', rows });
    const n = /导入 (\d+)/.exec(r.msg || '');
    return r.ok ? Number(n ? n[1] : 0) : 0;
  };
  const applyBase = () => admin({ action: 'practice-apply' });
  const resetBase = () => admin({ action: 'reset-base' });

  const placeBet = (matchId, bettorId, marketId, amount) => post('/api/bet', { matchId, bettorId, marketId, amount });
  const placeFutures = (teamId, bettorId, amount, odds) => post('/api/champ', {
    action: 'bet', teamId, bettorId, amount, expectOdds: odds
  });

  function updateSettings(patch) {
    // 声音开关是设备偏好，不动服务器
    if (Object.keys(patch).length === 1 && patch.sound != null) {
      setLocalSound(!!patch.sound);
      state.settings.sound = !!patch.sound;
      emit(false);
      return Promise.resolve({ ok: true, msg: '' });
    }
    return admin({ action: 'settings', patch });
  }

  /* ---------- 轮询 ---------- */
  /* 标签页在后台时不发请求：二十个人里通常有一半时间页面是挂着的，
     这一条能直接砍掉 40% 以上的函数调用量（Vercel 免费额度只有 100 万/月）。
     切回前台立刻补一次，所以不会出现「看到的是旧数据」 */
  async function poll() {
    try {
      const data = await Cloud.api('/api/state');
      apply(data);
    } catch (e) {
      lastError = e.status === 401 ? '登录已失效' : (e.message || '网络异常');
      emit(false);
    }
  }

  let visBound = false;

  function bindVisibility() {
    if (visBound) return;
    visBound = true;
    document.addEventListener('visibilitychange', () => {
      if (document.hidden || !loaded) return;
      poll();
    });
    /* 从 bfcache 恢复（手机后退/切应用）也要补一次 */
    window.addEventListener('pageshow', e => { if (e.persisted && loaded) poll(); });
  }

  function startPolling(ms) {
    stopPolling();
    const every = ms || 2500;
    bindVisibility();
    pollTimer = setInterval(() => {
      if (document.hidden) return;
      poll();
    }, every);
  }
  function stopPolling() {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = null;
  }

  return {
    get state() { return state; },
    get me() { return me; },
    get isAdmin() { return !!(me && me.isAdmin); },
    get lastSync() { return lastSync; },
    get lastError() { return lastError; },
    get busy() { return busy; },
    get loaded() { return loaded; },
    MIN_BET, BET_STEP,

    subscribe(fn) { listeners.push(fn); },
    emit,

    /** 首次加载：拉一份快照 */
    async load() {
      const data = await Cloud.api('/api/state');
      apply(data, { render: false });
      loaded = true;
      return data;
    },
    refresh: poll,
    startPolling, stopPolling,

    team, teamName, match, activeMatch, stats, eliminated, balances, ledger,
    stageUsed, marketWinnerSide, selfBetBlocked,
    boardOf, marketDefs, marketLabel,
    practiceList, baseOf, practiceStats,
    setActive, setSide, swapSides, startTimer, pauseTimer, addTime, setDuration,
    lockMatch, reopenMatch, placeBet, deleteBet, saveResult, clearResult, resetMatch,
    bulkApply, adjustPoints, deleteAdjustment, resetPassword,
    addPractice, deletePractice, clearPractice, adjustBase, deleteBaseAdjust,
    importPractice, applyBase, resetBase,
    championTeamId, allDone, isEliminated, aliveTeams, champProb,
    quoteChampion, placeFutures, deleteFutures, futuresState, futuresStatus,
    updateSettings, resetAll, clearSides,

    exportJSON() { return JSON.stringify(state, null, 2); }
  };
})();
