/* ============================================================
 * repo.js — 数据库 → 快照对象（与前端 state 同构）
 * 所有 numeric 字段在这里统一转成 JS number
 * ============================================================ */
import { db } from './db.js';
import { baseRatings } from './engine.js';

const num = (v, d) => (v == null ? (d == null ? null : d) : Number(v));
const ms = v => (v ? new Date(v).getTime() : null);
const iso = v => (v ? new Date(v).toISOString() : null);

export async function loadSnapshot() {
  const [pl, ma, be, fu, ad, se, pm, pa] = await Promise.all([
    db.from('players').select('*'),
    db.from('matches').select('*'),
    db.from('bets').select('*').order('created_at'),
    db.from('futures').select('*').order('created_at'),
    db.from('adjustments').select('*').order('created_at'),
    db.from('settings').select('*').eq('id', 1).maybeSingle(),
    /* 演练赛两张表在跑过 migrate-practice.sql 之前不存在：容忍缺失，当作空 */
    db.from('practice_matches').select('*').order('seq'),
    db.from('practice_adjustments').select('*').order('created_at')
  ]);

  for (const [name, r] of [['players', pl], ['matches', ma], ['bets', be], ['futures', fu], ['adjustments', ad], ['settings', se]]) {
    if (r.error) throw new Error(`读取 ${name} 失败：${r.error.message}`);
  }

  const settingsRow = se.data || {};

  /* 演练赛赛果 + 手动调整 */
  const practice = (pm.error ? [] : (pm.data || [])).map(p => ({
    id: p.id,
    a: p.a || null,
    b: p.b || null,
    format: num(p.format, 3),
    result: { a: num(p.result_a, 0), b: num(p.result_b, 0) },
    note: p.note || '',
    ts: ms(p.created_at)
  }));

  const practiceAdjustments = (pa.error ? [] : (pa.data || [])).map(a => ({
    id: a.id,
    teamId: a.player_id,
    delta: num(a.delta, 0),
    note: a.note || '',
    ts: ms(a.created_at)
  }));

  const teams = (pl.data || [])
    .map(p => ({
      id: p.id,
      code: String(p.id).replace(/^T/, ''),
      name: p.name,
      country: p.country,
      flag: p.flag,
      sort: num(p.sort, 0),
      role: p.role || 'player',
      username: p.username || null,
      authId: p.auth_id || null,
      rating: num(p.rating, 1500)
    }))
    .sort((x, y) => (x.sort - y.sort) || String(x.id).localeCompare(String(y.id)));

  /* 初始战力：从 1500 起按录入顺序全量重算，再叠加手动调整 */
  const base = baseRatings(teams.map(t => t.id), practice, practiceAdjustments, num(settingsRow.k, 32));
  teams.forEach(t => { t.baseRating = Math.round((base[t.id] == null ? 1500 : base[t.id]) * 100) / 100; });

  const matches = (ma.data || [])
    .map(m => ({
      id: m.id,
      stage: m.stage,
      format: num(m.format, 3),
      a: m.a || null,
      b: m.b || null,
      status: m.status || 'idle',
      duration: num(m.duration, 30),
      remainSec: m.remain_sec == null ? null : num(m.remain_sec),
      locksAt: ms(m.locks_at),
      result: (m.result_a == null || m.result_b == null) ? null : { a: num(m.result_a), b: num(m.result_b) },
      ratingDelta: num(m.rating_delta),
      finishedAt: ms(m.finished_at),
      bets: []
    }))
    .sort((x, y) => Number(String(x.id).slice(1)) - Number(String(y.id).slice(1)));

  const byMatch = {};
  matches.forEach(m => { byMatch[m.id] = m; });
  (be.data || []).forEach(b => {
    const m = byMatch[b.match_id];
    if (!m) return;                       // 场次已删，孤儿注单直接忽略
    m.bets.push({
      id: b.id,
      bettorId: b.bettor_id,
      marketId: b.market_id,
      amount: num(b.amount, 0),
      odds: num(b.odds, 2),
      ts: ms(b.created_at)
    });
  });

  return {
    settings: {
      countdown: num(settingsRow.countdown, 30),
      minOdds: num(settingsRow.min_odds, 1),
      k: num(settingsRow.k, 32),
      initialChips: num(settingsRow.initial_chips, 1000),
      sound: settingsRow.sound !== false,
      showProb: settingsRow.show_prob !== false,
      activeMatchId: settingsRow.active_match || matches[0] && matches[0].id || 'S1'
    },
    teams,
    matches,
    adjustments: (ad.data || []).map(a => ({
      id: a.id, teamId: a.player_id, delta: num(a.delta, 0), note: a.note || '', ts: ms(a.created_at)
    })),
    practice,
    practiceAdjustments,
    futures: {
      bets: (fu.data || []).map(b => ({
        id: b.id, teamId: b.team_id, bettorId: b.bettor_id,
        amount: num(b.amount, 0), odds: num(b.odds, 2), ts: ms(b.created_at)
      }))
    }
  };
}

/* ---------- 写操作小工具 ---------- */
export async function must(promise, what) {
  const r = await promise;
  if (r.error) throw new Error(`${what}：${r.error.message}`);
  return r.data;
}

export { num, ms, iso };
