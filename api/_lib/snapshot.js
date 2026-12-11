/* ============================================================
 * snapshot.js — 快照缓存 + 下发给浏览器的 state
 * ------------------------------------------------------------
 * 22 个人同时每 2~3 秒轮询一次，如果每次都整套查库，
 * Supabase 免费额度（5GB 出网）会很快烧完。
 * 这里做两件事：
 *   1) 同一实例内缓存 900ms，同一秒内的多次请求只查一次库
 *   2) 响应走 gzip（几千条注单的 JSON 压缩率约 90%）
 * ============================================================ */
import { loadSnapshot } from './repo.js';

const TTL = 900;
let cache = { at: 0, snap: null };
let inflight = null;

export async function getSnapshot() {
  if (cache.snap && Date.now() - cache.at < TTL) return cache.snap;
  if (inflight) return inflight;                  // 并发请求合并成一次查库
  inflight = (async () => {
    try {
      const snap = await loadSnapshot();
      cache = { at: Date.now(), snap };
      return snap;
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

export function invalidate() {
  cache = { at: 0, snap: null };
}

/** 倒计时到点但状态还没被管理员改写时，对外一律表现为已封盘 */
function effStatus(m, now) {
  if (m.status === 'betting' && m.locksAt && now >= m.locksAt) return 'locked';
  return m.status;
}

function timerOf(m, now) {
  const st = effStatus(m, now);
  if (st === 'done' || st === 'locked') {
    return { duration: m.duration, remaining: 0, running: false, endsAt: null, custom: false };
  }
  if (st === 'betting' && m.locksAt) {
    return {
      duration: m.duration,
      remaining: Math.max(0, (m.locksAt - now) / 1000),
      running: true,
      endsAt: m.locksAt,
      custom: false
    };
  }
  return {
    duration: m.duration,
    remaining: m.remainSec != null ? m.remainSec : m.duration,
    running: false,
    endsAt: null,
    custom: false
  };
}

/** 快照 → 浏览器可用 state（结构与离线版 localStorage 里的完全一致）
 *  注意：全部深拷贝一层，浏览器端改动不会污染缓存里的快照 */
export function clientState(snap, now = Date.now()) {
  return {
    version: 1,
    settings: { ...snap.settings },
    teams: snap.teams.map(t => ({ ...t })),
    matches: snap.matches.map(m => ({
      id: m.id,
      stage: m.stage,
      format: m.format,
      a: m.a,
      b: m.b,
      status: effStatus(m, now),
      bets: m.bets.map(b => ({ ...b })),
      timer: timerOf(m, now),
      result: m.result ? { ...m.result } : null,
      ratingDelta: m.ratingDelta,
      finishedAt: m.finishedAt
    })),
    adjustments: snap.adjustments.map(a => ({ ...a })),
    practice: (snap.practice || []).map(p => ({ ...p, result: p.result ? { ...p.result } : null })),
    practiceAdjustments: (snap.practiceAdjustments || []).map(a => ({ ...a })),
    futures: { bets: snap.futures.bets.map(b => ({ ...b })) },
    activeMatchId: snap.settings.activeMatchId
  };
}

/** 当前登录者看到的最小身份信息 */
export function meOf(snap, player) {
  const t = snap.teams.find(x => x.id === player.id) || {};
  return {
    id: player.id,
    name: player.name,
    country: player.country,
    flag: player.flag,
    role: player.role || 'player',
    isAdmin: player.role === 'admin',
    username: player.username || null
  };
}
