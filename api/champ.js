import { send, fail, allow, requireUser, guard, body, nid } from './_lib/http.js';
import { db } from './_lib/db.js';
import { getSnapshot, invalidate, clientState, meOf } from './_lib/snapshot.js';
import { teamOf, isEliminated, allDone, aliveTeams, champProb, toOdds, amountError, balances } from './_lib/engine.js';

/**
 * POST /api/champ
 * body: { action: 'quote' | 'bet', teamId, amount?, expectOdds?, bettorId? }
 * · quote 只算价不落库
 * · bet 会核对赔率是否仍与报价一致：战力一变就要求重新报价，避免错价成交
 */
export default guard(async (req, res) => {
  if (!allow(req, res, ['POST'])) return;

  const who = await requireUser(req);
  if (who.error) return fail(req, res, who.error, who.msg);

  const b = body(req);
  const snap = await getSnapshot();

  /* ---------- 队伍 ---------- */
  const teamId = String(b.teamId || '');
  const t = teamOf(snap, teamId);
  if (!t) return fail(req, res, 400, '请先选择队伍 / 人名');
  if (isEliminated(snap, teamId)) return fail(req, res, 400, `${t.name} 已被淘汰，不能下注`);
  if (allDone(snap)) return fail(req, res, 400, '赛事已结束，冠军盘已封盘');

  const alive = aliveTeams(snap);
  const prob = champProb(snap, teamId, alive);
  const odds = toOdds(prob, snap.settings.minOdds);

  /* ---------- 报价 ---------- */
  if (b.action !== 'bet') {
    return send(req, res, 200, {
      ok: true,
      teamId, odds, prob, field: alive.length,
      msg: `${t.name} 冠军赔率 1:${odds}`
    });
  }

  /* ---------- 下注 ---------- */
  let bettorId = who.player.id;
  if (b.bettorId && String(b.bettorId) !== who.player.id) {
    if (!who.isAdmin) return fail(req, res, 403, '只能替自己下注');
    bettorId = String(b.bettorId);
  }
  const bettor = teamOf(snap, bettorId);
  if (!bettor) return fail(req, res, 400, '下注人不存在');

  const expect = Math.floor((Number(b.expectOdds) || 0) * 10 + 1e-9) / 10;
  if (!(expect >= 1)) return fail(req, res, 400, '请先点「报价」获取赔率');
  if (expect !== odds) {
    return send(req, res, 200, {
      ok: false, code: 'ODDS_CHANGED', odds, prob, field: alive.length,
      msg: `${t.name} 的赔率已变为 1:${odds}，请确认后重新下注`
    });
  }

  const chk = amountError(b.amount, balances(snap)[bettorId] || 0);
  if (chk.msg) return fail(req, res, 400, chk.msg);

  const { error } = await db.from('futures').insert({
    id: nid('F'),
    team_id: teamId,
    bettor_id: bettorId,
    amount: chk.amt,
    odds
  });
  if (error) return fail(req, res, 500, '下注失败：' + error.message);

  invalidate();
  const fresh = await getSnapshot();
  const ts = Date.now();
  return send(req, res, 200, {
    ok: true,
    msg: `${bettor.name} 冠军盘 ${t.name} ${chk.amt} 分 @1:${odds}`,
    serverNow: ts,
    me: meOf(fresh, who.player),
    state: clientState(fresh, ts)
  });
});
