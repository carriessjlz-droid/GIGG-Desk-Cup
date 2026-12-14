/* ============================================================
 * engine.js（服务端）— 与 public/assets/js/engine.js 完全同一套算法
 * ------------------------------------------------------------
 * ⚠ 盘口定义 MARKETS / 赛段 STAGES 若改动，必须与
 *   public/assets/js/data.js 同步修改，否则前后端赔率会对不上。
 *
 * 与离线版的区别：这里全部是纯函数，输入是「快照对象」而不是全局 state，
 * 所以既能给玩家算赔付，也能在服务端校验余额。
 * ============================================================ */

export const BASE_RATING = 1500;
const SCALE = 400;
export const MAX_ODDS = 99;
export const MIN_BET = 10;
export const BET_STEP = 10;

/* ---------- 赛段 ---------- */
export const STAGES = {
  R1: { key: 'R1', label: '淘汰赛 · 首轮', short: '首轮', tag: 'S1–S10', format: 3, desc: '三局两胜 · 败者淘汰' },
  PLAY: { key: 'PLAY', label: '抢位赛', short: '抢位', tag: 'S11–S12', format: 1, desc: '一球定胜负 · 4 席 2 场' },
  QF: { key: 'QF', label: '八强赛', short: '八强', tag: 'S13–S16', format: 5, desc: '五局三胜 · 败者淘汰' },
  SF: { key: 'SF', label: '半决赛', short: '四强', tag: 'S17–S18', format: 5, desc: '五局三胜 · 败者淘汰' },
  F: { key: 'F', label: '决赛', short: '决赛', tag: 'S19', format: 5, desc: '五局三胜 · 无三四名决赛' }
};
export const STAGE_ORDER = ['R1', 'PLAY', 'QF', 'SF', 'F'];
export const FORMAT_LABEL = { 1: '一球定胜', 3: '三局两胜', 5: '五局三胜' };
export const FORMAT_SHORT = { 1: 'BO1', 3: 'BO3', 5: 'BO5' };

/* ---------- 盘口定义 ----------
 * kind: win / score / total
 * tpl  单行文案；{A}{B} 会替换为人名
 */
export const MARKETS = {
  1: [
    { id: 'WIN_A', kind: 'win', side: 'A', tpl: '{A} 胜' },
    { id: 'WIN_B', kind: 'win', side: 'B', tpl: '{B} 胜' }
  ],
  3: [
    { id: 'WIN_A', kind: 'win', side: 'A', tpl: '{A} 胜' },
    { id: 'WIN_B', kind: 'win', side: 'B', tpl: '{B} 胜' },
    { id: 'A_20', kind: 'score', a: 2, b: 0, tpl: '{A} 2:0' },
    { id: 'A_21', kind: 'score', a: 2, b: 1, tpl: '{A} 2:1' },
    { id: 'B_02', kind: 'score', a: 0, b: 2, tpl: '{B} 2:0' },
    { id: 'B_12', kind: 'score', a: 1, b: 2, tpl: '{B} 2:1' }
  ],
  5: [
    { id: 'WIN_A', kind: 'win', side: 'A', tpl: '{A} 胜' },
    { id: 'WIN_B', kind: 'win', side: 'B', tpl: '{B} 胜' },
    { id: 'A_30', kind: 'score', a: 3, b: 0, tpl: '{A} 3:0' },
    { id: 'A_31', kind: 'score', a: 3, b: 1, tpl: '{A} 3:1' },
    { id: 'A_32', kind: 'score', a: 3, b: 2, tpl: '{A} 3:2' },
    { id: 'B_03', kind: 'score', a: 0, b: 3, tpl: '{B} 3:0' },
    { id: 'B_13', kind: 'score', a: 1, b: 3, tpl: '{B} 1:3' },
    { id: 'B_23', kind: 'score', a: 2, b: 3, tpl: '{B} 2:3' },
    { id: 'T_3', kind: 'total', games: 3, tpl: '总盘数 3 局' },
    { id: 'T_4', kind: 'total', games: 4, tpl: '总盘数 4 局' },
    { id: 'T_5', kind: 'total', games: 5, tpl: '总盘数 5 局' }
  ]
};

export const marketDefs = format => MARKETS[format] || [];
export const needOf = format => (format === 1 ? 1 : format === 3 ? 2 : 3);

/* ---------- 基础数学 ---------- */
const comb = (n, k) => {
  if (k < 0 || k > n) return 0;
  let r = 1;
  for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i;
  return Math.round(r);
};

export const pGame = (ratingA, ratingB) =>
  1 / (1 + Math.pow(10, ((Number(ratingB) || BASE_RATING) - (Number(ratingA) || BASE_RATING)) / SCALE));

export function seriesWin(p, need) {
  if (need <= 1) return p;
  let s = 0;
  const q = 1 - p;
  for (let k = 0; k < need; k++) s += comb(need - 1 + k, k) * Math.pow(p, need) * Math.pow(q, k);
  return s;
}

export function scoreProb(p, need, x, y) {
  if (need <= 1) return x > y ? p : 1 - p;
  if (x === y) return 0;
  const winGames = Math.max(x, y);
  const loseGames = Math.min(x, y);
  if (winGames !== need || loseGames >= need) return 0;
  const pw = x > y ? p : 1 - p;
  const pl = 1 - pw;
  return comb(need - 1 + loseGames, loseGames) * Math.pow(pw, need) * Math.pow(pl, loseGames);
}

export function outcomes(need) {
  if (need <= 1) return [[1, 0], [0, 1]];
  const list = [];
  for (let w = 0; w < need; w++) list.push([need, w], [w, need]);
  return list;
}

/* ---------- 盘口 ---------- */
export function marketHits(m, a, b) {
  switch (m.kind) {
    case 'win': return m.side === 'A' ? a > b : b > a;
    case 'score': return m.a === a && m.b === b;
    case 'total': return a + b === m.games;
    default: return false;
  }
}

export const winningMarkets = (format, a, b) =>
  marketDefs(format).filter(m => marketHits(m, a, b)).map(m => m.id);

export function marketProb(m, p, need) {
  switch (m.kind) {
    case 'win':
      return m.side === 'A' ? seriesWin(p, need) : 1 - seriesWin(p, need);
    case 'score':
      return scoreProb(p, need, m.a, m.b);
    case 'total': {
      let s = 0;
      outcomes(need).forEach(([x, y]) => {
        if (x + y === m.games) s += scoreProb(p, need, x, y);
      });
      return s;
    }
    default: return 0;
  }
}

/** 公平赔率 → 舍去零头只留一位小数（1:5.68→1:5.6），含最低赔率保护 */
export function toOdds(prob, minOdds) {
  const min = Math.max(1, Number(minOdds) || 1);
  if (!(prob > 0)) return MAX_ODDS;
  // +1e-9 抵消 1/0.2 = 4.999… 这类浮点误差，避免 1:5 被截成 1:4.9
  const o = Math.floor((1 / prob) * 10 + 1e-9) / 10;
  return Math.min(MAX_ODDS, Math.max(min, o));
}

export function board(ratingA, ratingB, format, minOdds) {
  const p = pGame(ratingA, ratingB);
  const need = needOf(format);
  return marketDefs(format).map(m => {
    const prob = marketProb(m, p, need);
    return { id: m.id, kind: m.kind, prob, fair: prob > 0 ? 1 / prob : Infinity, odds: toOdds(prob, minOdds) };
  });
}

export const payoutRatio = list => list.reduce((s, x) => s + 1 / x.odds, 0);

/* ---------- 战力 ---------- */
const FORMAT_K = { 1: 0.75, 3: 1, 5: 1.25 };

/* 局分差系数：正式赛用 0.6（横扫比苦战略重，但不至于一场球盖过整个演练赛的差距），
   演练赛用 0.12（更保守，避免练习赛把初始战力顶太高） */
export const MARGIN_COEF = 0.6;
export const PRACTICE_COEF = 0.12;

export function ratingUpdate(ratingA, ratingB, format, a, b, k, coef) {
  const need = needOf(format);
  const p = pGame(ratingA, ratingB);
  const expectA = seriesWin(p, need);
  const scoreA = a > b ? 1 : 0;
  const margin = Math.abs(a - b);
  const c = coef == null ? MARGIN_COEF : Number(coef);
  const kEff = (Number(k) || 32) * (FORMAT_K[format] || 1) * (1 + c * (margin - 1));
  const delta = kEff * (scoreA - expectA);
  return { delta, ratingA: ratingA + delta, ratingB: ratingB - delta, expectA };
}

/* ============================================================
 * 演练赛 → 初始战力
 * ------------------------------------------------------------
 * 不做增量存储，每次从 1500 起按录入顺序全量重跑一遍，
 * 所以增删改任何一条演练赛赛果，所有人的初始战力都会自动对齐。
 * 最后再叠加该选手的手动调整。
 * ============================================================ */
export function baseRatings(teamIds, practice, adjustments, k) {
  const out = {};
  (teamIds || []).forEach(id => { out[id] = BASE_RATING; });
  (practice || []).forEach(p => {
    if (!p || !p.a || !p.b || !p.result) return;
    if (out[p.a] == null || out[p.b] == null) return;
    const u = ratingUpdate(out[p.a], out[p.b], p.format || 3, p.result.a, p.result.b, k, PRACTICE_COEF);
    out[p.a] = u.ratingA;
    out[p.b] = u.ratingB;
  });
  (adjustments || []).forEach(a => {
    if (out[a.teamId] != null) out[a.teamId] += Number(a.delta) || 0;
  });
  return out;
}

/* ============================================================
 * 快照级查询（快照结构 = 客户端 state）
 * ============================================================ */
export const teamOf = (s, id) => s.teams.find(t => t.id === id) || null;
export const teamName = (s, id) => (teamOf(s, id) || { name: '—' }).name;
export const matchOf = (s, id) => s.matches.find(m => m.id === id) || null;

const loserOf = m => (!m || !m.result || m.result.a === m.result.b) ? null
  : (m.result.a > m.result.b ? m.b : m.a);

export function championTeamId(s) {
  /* 决赛 = stage 为 F 的那一场（不写死编号，改赛程规模时不用跟着改） */
  const f = s.matches.find(m => m.stage === 'F') || null;
  if (!f || !f.result) return null;
  return loserOf(f) === f.a ? f.b : f.a;
}

export const allDone = s => s.matches.every(m => m.status === 'done' && m.result);

/** 是否已淘汰：输过球即出局；抢位赛是复活赛，只输过首轮且还在抢位赛签表里的不算 */
export function isEliminated(s, teamId) {
  const lost = s.matches.filter(m => m.status === 'done' && m.result
    && (m.a === teamId || m.b === teamId) && loserOf(m) === teamId);
  if (!lost.length) return false;
  if (lost.some(m => m.stage === 'PLAY')) return true;
  const inPlay = s.matches.some(m => m.stage === 'PLAY' && !m.result && (m.a === teamId || m.b === teamId));
  return !(lost.every(m => m.stage === 'R1') && inPlay);
}

export const aliveTeams = s => s.teams.filter(t => !isEliminated(s, t.id));

/** 冠军概率：对存活者的平均 BO5 胜率 ^轮次，再归一化 */
export function champProb(s, teamId, alive) {
  const list = alive || aliveTeams(s);
  if (list.length < 2) return list.some(t => t.id === teamId) ? 1 : 0;
  if (!list.some(t => t.id === teamId)) return 0;
  const rounds = Math.min(4, Math.max(1, Math.ceil(Math.log2(list.length))));
  const raw = list.map(t => {
    let sum = 0;
    list.forEach(o => { if (o.id !== t.id) sum += seriesWin(pGame(t.rating, o.rating), 3); });
    return { id: t.id, v: Math.pow(sum / (list.length - 1), rounds) };
  });
  const total = raw.reduce((acc, x) => acc + x.v, 0) || 1;
  const me = raw.find(x => x.id === teamId);
  return me ? me.v / total : 0;
}

/** 单笔冠军注单的结算状态 */
export function futuresStatus(s, teamId) {
  if (isEliminated(s, teamId)) return { settled: true, win: false, tag: '淘汰', why: '押注队伍已淘汰，注单已结算' };
  const champ = allDone(s) ? championTeamId(s) : null;
  if (champ) {
    const win = teamId === champ;
    return { settled: true, win, tag: win ? '中' : '未中', why: win ? '最终冠军' : '赛事结束未中' };
  }
  return { settled: false, win: false, tag: '待定', why: '等待赛果' };
}

/* ---------- 盘口查询 ---------- */
export function boardOf(s, m) {
  if (!m || !m.a || !m.b) return [];
  const A = teamOf(s, m.a), B = teamOf(s, m.b);
  if (!A || !B) return [];
  return board(A.rating, B.rating, m.format, s.settings.minOdds);
}

export function marketLabel(s, m, id) {
  const def = marketDefs(m.format).find(x => x.id === id);
  if (!def) return id;
  const A = m.a ? teamName(s, m.a) : 'A';
  const B = m.b ? teamName(s, m.b) : 'B';
  return def.tpl.replace('{A}', A).replace('{B}', B);
}

/** 这个盘口命中时是哪一方赢（总盘数这类中性盘返回 null） */
export function marketWinnerSide(def) {
  if (!def) return null;
  if (def.kind === 'win') return def.side || null;
  if (def.kind === 'score') return def.a > def.b ? 'A' : def.b > def.a ? 'B' : null;
  return null;
}

/** 参赛者不能买自己输：命中方 ≠ 自己所在方 */
export function selfBetBlocked(m, marketId, bettorId) {
  if (!m || !marketId || !bettorId) return false;
  const mySide = m.a === bettorId ? 'A' : m.b === bettorId ? 'B' : null;
  if (!mySide) return false;
  const w = marketWinnerSide(marketDefs(m.format).find(x => x.id === marketId));
  return !!w && w !== mySide;
}

/* ---------- 结算 ---------- */
export function settleMatch(s, m) {
  const { a, b } = m.result || {};
  const hits = new Set(winningMarkets(m.format, a, b));
  const rows = (m.bets || []).map(bet => {
    const win = hits.has(bet.marketId);
    return {
      ...bet,
      bettorName: teamName(s, bet.bettorId),
      win,
      payout: win ? Math.round(bet.amount * bet.odds) : 0,
      profit: win ? Math.round(bet.amount * bet.odds) - bet.amount : -bet.amount
    };
  });
  const byPerson = {};
  rows.forEach(r => {
    byPerson[r.bettorId] = byPerson[r.bettorId] ||
      { bettorId: r.bettorId, name: r.bettorName, stake: 0, payout: 0, count: 0, hits: 0 };
    byPerson[r.bettorId].stake += r.amount;
    byPerson[r.bettorId].payout += r.payout;
    byPerson[r.bettorId].count += 1;
    if (r.win) byPerson[r.bettorId].hits += 1;
  });
  const stake = rows.reduce((acc, r) => acc + r.amount, 0);
  const payout = rows.reduce((acc, r) => acc + r.payout, 0);
  return {
    rows,
    people: Object.values(byPerson).map(x => ({ ...x, net: x.payout - x.stake })).sort((x, y) => y.net - x.net),
    stake, payout, net: payout - stake,
    hits: rows.filter(r => r.win).length,
    winningMarkets: [...hits]
  };
}

/** 赛事奖励积分：赢一场按赛段加分（不是筹码，直接进积分）
 *  首轮 +50 → 抢位 +100 → 八强 / 半决赛 / 决赛各 +200
 *  完全由赛果推导，不落库：改赛果会自动重算，也不会重复加 */
export const STAGE_BONUS = { R1: 50, PLAY: 100, QF: 200, SF: 200, F: 200 };
export const stageBonus = stage => STAGE_BONUS[stage] || 0;

/** 积分账本：初始 + 派彩 − 投注 ± 手动调整 + 赛事奖励（冠军盘被淘汰即判负） */
export function ledger(s) {
  const out = {};
  s.teams.forEach(t => {
    out[t.id] = { initial: s.settings.initialChips, staked: 0, payout: 0, adjusted: 0, bonus: 0, bets: 0, hits: 0, balance: 0 };
  });
  s.matches.forEach(m => {
    (m.bets || []).forEach(b => {
      const r = out[b.bettorId];
      if (!r) return;
      r.staked += b.amount;
      r.bets++;
    });
    if (m.status === 'done' && m.result) {
      settleMatch(s, m).rows.forEach(r => {
        const o = out[r.bettorId];
        if (!o) return;
        o.payout += r.payout;
        if (r.win) o.hits++;
      });
      if (m.result.a !== m.result.b) {
        const win = m.result.a > m.result.b ? m.a : m.b;
        const o = out[win];
        if (o) o.bonus += stageBonus(m.stage);
      }
    }
  });
  (s.adjustments || []).forEach(a => {
    const o = out[a.teamId];
    if (o) o.adjusted += Number(a.delta) || 0;
  });
  ((s.futures && s.futures.bets) || []).forEach(b => {
    const o = out[b.bettorId];
    if (!o) return;
    o.staked += b.amount;
    o.bets++;
    if (futuresStatus(s, b.teamId).win) {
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

export const balances = s => {
  const l = ledger(s);
  const b = {};
  Object.keys(l).forEach(k => { b[k] = l[k].balance; });
  return b;
};

/** 金额校验：整数、必须是 BET_STEP 的倍数、不超余额 */
export function amountError(amount, bal) {
  const amt = Number(amount);
  if (!Number.isFinite(amt) || amt <= 0) return { amt: 0, msg: '请输入有效金额' };
  if (!Number.isInteger(amt)) return { amt, msg: `下注金额须为整数，且是 ${BET_STEP} 的倍数` };
  if (amt < MIN_BET) return { amt, msg: `最少下注 ${MIN_BET} 积分` };
  if (amt % BET_STEP !== 0) return { amt, msg: `下注金额必须是 ${BET_STEP} 的倍数（如 10、20、50）` };
  if (bal != null && amt > bal) return { amt, msg: `筹码不足（余额 ${bal}）` };
  return { amt, msg: '' };
}

/** 同轮次出场限制 */
export function stageUsed(s, matchId) {
  const m = matchOf(s, matchId);
  const out = {};
  if (!m) return out;
  s.matches.forEach(x => {
    if (x.id === m.id || x.stage !== m.stage) return;
    if (x.a) out[x.a] = x.id;
    if (x.b) out[x.b] = x.id;
  });
  return out;
}
