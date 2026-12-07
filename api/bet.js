import { send, fail, allow, requireUser, guard, body, nid } from './_lib/http.js';
import { db } from './_lib/db.js';
import { getSnapshot, invalidate, clientState, meOf } from './_lib/snapshot.js';
import { matchOf, teamOf, boardOf, marketLabel, selfBetBlocked, amountError, balances, marketDefs } from './_lib/engine.js';

/**
 * POST /api/bet
 * body: { matchId, marketId, amount, bettorId? }
 * · 赔率一律由服务端按当前战力现算，前端传来的赔率不采信
 * · 普通玩家只能给自己下注；管理员可代任何人下注
 */
export default guard(async (req, res) => {
  if (!allow(req, res, ['POST'])) return;

  const who = await requireUser(req);
  if (who.error) return fail(req, res, who.error, who.msg);

  const b = body(req);
  const snap = await getSnapshot();
  const now = Date.now();

  /* ---------- 下注人 ---------- */
  let bettorId = who.player.id;
  if (b.bettorId && String(b.bettorId) !== who.player.id) {
    if (!who.isAdmin) return fail(req, res, 403, '只能替自己下注');
    bettorId = String(b.bettorId);
  }
  const bettor = teamOf(snap, bettorId);
  if (!bettor) return fail(req, res, 400, '下注人不存在');

  /* ---------- 场次与封盘 ---------- */
  const m = matchOf(snap, String(b.matchId || ''));
  if (!m) return fail(req, res, 400, '场次不存在');
  if (!m.a || !m.b) return fail(req, res, 400, '这一场还没设定对阵');
  if (m.result || m.status === 'done') return fail(req, res, 400, '本场已结束，停止下注');
  if (m.status === 'locked') return fail(req, res, 400, '已封盘，停止下注');
  if (m.status === 'betting' && m.locksAt && now >= m.locksAt) {
    // 倒计时到点：顺手把状态落库，免得一直挂着 betting
    await db.from('matches').update({ status: 'locked' }).eq('id', m.id).eq('status', 'betting');
    invalidate();
    return fail(req, res, 400, '已封盘，停止下注');
  }

  /* ---------- 盘口 ---------- */
  const marketId = String(b.marketId || '');
  if (!marketDefs(m.format).some(x => x.id === marketId)) return fail(req, res, 400, '盘口无效');
  if (selfBetBlocked(m, marketId, bettorId)) {
    const side = m.a === bettorId ? 'A' : 'B';
    return fail(req, res, 400, `${bettor.name} 是本场 ${side} 方，不能买自己输`);
  }

  const row = boardOf(snap, m).find(x => x.id === marketId);
  if (!row) return fail(req, res, 400, '盘口无效');

  /* ---------- 金额 ---------- */
  const bal = (balances(snap)[bettorId] || 0);
  const chk = amountError(b.amount, bal);
  if (chk.msg) return fail(req, res, 400, chk.msg);

  /* ---------- 落库 ---------- */
  const { error } = await db.from('bets').insert({
    id: nid('B'),
    match_id: m.id,
    bettor_id: bettorId,
    market_id: marketId,
    amount: chk.amt,
    odds: row.odds
  });
  if (error) return fail(req, res, 500, '下注失败：' + error.message);

  invalidate();
  const fresh = await getSnapshot();
  const ts = Date.now();
  return send(req, res, 200, {
    ok: true,
    msg: `${bettor.name} 下注 ${chk.amt} · ${marketLabel(snap, m, marketId)} @1:${row.odds}`,
    serverNow: ts,
    me: meOf(fresh, who.player),
    state: clientState(fresh, ts)
  });
});
