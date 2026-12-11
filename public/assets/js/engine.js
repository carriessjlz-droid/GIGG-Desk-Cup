/* ============================================================
 * engine.js — 战力 / 胜率 / 赔率 / 结算 的全部算法
 * ------------------------------------------------------------
 * 1) 战力：每队初始 1500，采用带盘差加权的 Elo。
 *    只使用场上比赛数据（赛果 + 局分），不引入任何外部先验。
 * 2) 单局胜率：p = 1 / (1 + 10^((Rb - Ra)/400))
 *    → 战力差 400 时，强队单局胜率约 91%
 * 3) 系列赛胜率：由单局胜率按二项分布累加（BO3 / BO5），
 *    单场（抢位赛）直接用 p。
 * 4) 赔率：公平赔率 = 1 / 概率，舍去零头只留一位小数（1:5.68→1:5.6，偏低不偏高），
 *    庄家无抽水，赔率即返还倍数（下注 10 于 1:2.5 → 返还 25）。
 * 5) 比分盘 / 总盘数的概率，全部由同一 p 的二项分布推导。
 * ============================================================ */

const Engine = (function () {
  const BASE_RATING = 1500;
  const SCALE = 400;
  const MAX_ODDS = 99;

  /* 赛事奖励积分：赢一场按赛段加分（完全由赛果推导，改赛果自动重算，不会重复加）
     首轮 +50 → 抢位 +100 → 八强 / 半决赛 / 决赛各 +200 */
  const STAGE_BONUS = { R1: 50, PLAY: 100, QF: 200, SF: 200, F: 200 };
  const stageBonus = stage => STAGE_BONUS[stage] || 0;

  /* ---------- 基础数学 ---------- */
  const comb = (n, k) => {
    if (k < 0 || k > n) return 0;
    let r = 1;
    for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i;
    return Math.round(r);
  };

  /** A 对 B 的单局胜率 */
  function pGame(ratingA, ratingB) {
    return 1 / (1 + Math.pow(10, (ratingB - ratingA) / SCALE));
  }

  /** 需要赢 need 局时（BO2*need-1），A 赢下整个系列赛的概率 */
  function seriesWin(p, need) {
    if (need <= 1) return p;
    let s = 0;
    const q = 1 - p;
    for (let k = 0; k < need; k++) {
      s += comb(need - 1 + k, k) * Math.pow(p, need) * Math.pow(q, k);
    }
    return s;
  }

  /** 系列赛以 x:y 结束的概率（x/y 为局分） */
  function scoreProb(p, need, x, y) {
    if (need <= 1) return x > y ? p : 1 - p;
    if (x === y) return 0;
    const winGames = Math.max(x, y);
    const loseGames = Math.min(x, y);
    if (winGames !== need || loseGames >= need) return 0;
    const pw = x > y ? p : 1 - p;
    const pl = 1 - pw;
    return comb(need - 1 + loseGames, loseGames) * Math.pow(pw, need) * Math.pow(pl, loseGames);
  }

  /** 某赛制所有可能的终局比分 */
  function outcomes(need) {
    if (need <= 1) return [[1, 0], [0, 1]];
    const list = [];
    for (let w = 0; w < need; w++) list.push([need, w], [w, need]);
    return list;
  }

  /* ---------- 盘口命中判定 ---------- */
  function marketHits(m, a, b) {
    switch (m.kind) {
      case 'win': return m.side === 'A' ? a > b : b > a;
      case 'score': return m.a === a && m.b === b;
      case 'total': return a + b === m.games;
      default: return false;
    }
  }

  /** 命中全部盘口 id 列表（一场比赛可能有多个盘口同时命中） */
  function winningMarkets(format, a, b) {
    return (MARKETS[format] || []).filter(m => marketHits(m, a, b)).map(m => m.id);
  }

  /* ---------- 概率 & 赔率 ---------- */
  function marketProb(m, p, need) {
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
  function toOdds(prob, minOdds) {
    const min = Math.max(1, Number(minOdds) || 1);
    if (!(prob > 0)) return MAX_ODDS;
    // +1e-9 抵消 1/0.2 = 4.999… 这类浮点误差，避免 1:5 被截成 1:4.9
    const o = Math.floor((1 / prob) * 10 + 1e-9) / 10;
    return Math.min(MAX_ODDS, Math.max(min, o));
  }

  /** 生成某场比赛的完整盘口表（含概率与赔率） */
  function board(ratingA, ratingB, format, minOdds) {
    const p = pGame(ratingA, ratingB);
    const need = format === 1 ? 1 : format === 3 ? 2 : 3;
    return (MARKETS[format] || []).map(m => {
      const prob = marketProb(m, p, need);
      return {
        id: m.id,
        kind: m.kind,
        prob,
        fair: prob > 0 ? 1 / prob : Infinity,
        odds: toOdds(prob, minOdds)
      };
    });
  }

  /** 盘口返还率：Σ(1/赔率)，无抽水时理论值 100%，取整后会略有浮动 */
  function payoutRatio(list) {
    return list.reduce((s, x) => s + 1 / x.odds, 0);
  }

  /* ---------- 战力更新 ---------- */
  const FORMAT_K = { 1: 0.75, 3: 1, 5: 1.25 };
  /* 局分差系数：正式赛 1.2，演练赛 0.12（与服务端一致） */
  const MARGIN_COEF = 1.2;
  const PRACTICE_COEF = 0.12;

  /**
   * 计算一场比赛结束后的战力变化（不修改入参）
   * @returns {{delta:number, ratingA:number, ratingB:number, expectA:number}}
   */
  function ratingUpdate(ratingA, ratingB, format, a, b, k, coef) {
    const need = format === 1 ? 1 : format === 3 ? 2 : 3;
    const p = pGame(ratingA, ratingB);
    const expectA = seriesWin(p, need);
    const scoreA = a > b ? 1 : 0;
    const margin = Math.abs(a - b);
    const c = coef == null ? MARGIN_COEF : Number(coef);
    const kEff = (Number(k) || 32) * (FORMAT_K[format] || 1) * (1 + c * (margin - 1));
    const delta = kEff * (scoreA - expectA);
    return {
      delta,
      ratingA: ratingA + delta,
      ratingB: ratingB - delta,
      expectA
    };
  }

  /** 演练赛 → 初始战力：从 1500 起按顺序全量重算，再叠加手动调整 */
  function baseRatings(teamIds, practice, adjustments, k) {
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

  /** 反向撤销一场比赛的战力影响 */
  function undoRating(ratingA, ratingB, delta) {
    return { ratingA: ratingA - delta, ratingB: ratingB + delta };
  }

  /* ---------- 结算 ---------- */
  /**
   * 一场比赛的结算明细
   * @param match  比赛对象（含 bets / result）
   * @param nameOf id → 人名
   */
  function settle(match, nameOf) {
    const { a, b } = match.result || {};
    const hits = new Set(winningMarkets(match.format, a, b));
    const rows = (match.bets || []).map(bet => {
      const win = hits.has(bet.marketId);
      return {
        ...bet,
        bettorName: nameOf(bet.bettorId),
        win,
        payout: win ? Math.round(bet.amount * bet.odds) : 0,
        profit: win ? Math.round(bet.amount * bet.odds) - bet.amount : -bet.amount
      };
    });
    const stake = rows.reduce((s, r) => s + r.amount, 0);
    const payout = rows.reduce((s, r) => s + r.payout, 0);
    const byPerson = {};
    rows.forEach(r => {
      const k = r.bettorId;
      byPerson[k] = byPerson[k] || { bettorId: k, name: r.bettorName, stake: 0, payout: 0, count: 0, hits: 0 };
      byPerson[k].stake += r.amount;
      byPerson[k].payout += r.payout;
      byPerson[k].count += 1;
      if (r.win) byPerson[k].hits += 1;
    });
    return {
      rows,
      people: Object.values(byPerson)
        .map(x => ({ ...x, net: x.payout - x.stake }))
        .sort((x, y) => y.net - x.net),
      stake,
      payout,
      net: payout - stake,
      hits: rows.filter(r => r.win).length,
      winningMarkets: [...hits]
    };
  }

  return {
    BASE_RATING, SCALE, STAGE_BONUS, stageBonus,
    MARGIN_COEF, PRACTICE_COEF,
    comb, pGame, seriesWin, scoreProb, outcomes, marketHits, winningMarkets,
    marketProb, toOdds, board, payoutRatio,
    ratingUpdate, undoRating, baseRatings, settle
  };
})();
