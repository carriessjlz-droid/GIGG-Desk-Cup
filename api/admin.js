import { send, fail, allow, requireAdmin, guard, body, nid } from './_lib/http.js';
import { db } from './_lib/db.js';
import { getSnapshot, invalidate, clientState, meOf } from './_lib/snapshot.js';
import { matchOf, teamOf, teamName, needOf, ratingUpdate, baseRatings, stageUsed, STAGES, STAGE_ORDER } from './_lib/engine.js';

/* ---------- 录完赛果后该切到哪一场 ----------
   默认按场次顺序往后走。同一轮次里如果有人临时离场、被跳过了，
   不会立刻把人吸回去，而是等本轮其它场次打完再回来补齐；
   本轮全部结束后才进入下一轮次。 */
const stageRank = s => STAGE_ORDER.indexOf(s);
const idNum = x => Number(String(x.id).slice(1)) || 0;

/* 演练赛导入时，ID / 编号 / 人名 都能认 */
function resolveTeamId(snap, v) {
  const s = String(v == null ? '' : v).trim();
  if (!s) return null;
  if (teamOf(snap, s)) return s;
  const low = s.toLowerCase();
  const hit = snap.teams.find(t =>
    String(t.name).toLowerCase() === low || t.code === s || t.country === s);
  return hit ? hit.id : null;
}

/* 演练赛两张表还没建时，给一句人话，而不是把 schema cache 报错丢给使用者 */
function dbError(e, what) {
  const m = String((e && e.message) || '');
  if (/practice_matches|practice_adjustments|schema cache/i.test(m)) {
    return `${what}失败：请先在 Supabase 执行 sql/migrate-practice.sql`;
  }
  return `${what}失败：${m}`;
}

function nextMatchAfter(matches, done) {
  const rest = matches.filter(x => x.id !== done.id && x.status !== 'done');

  // 1) 同轮次里排在本场之后的、最近的未完场次
  const ahead = rest
    .filter(x => x.stage === done.stage && idNum(x) > idNum(done))
    .sort((a, b) => idNum(a) - idNum(b))[0];
  if (ahead) return ahead;

  // 2) 同轮次里前面被跳过、还没打的（本轮收尾时补回来）
  const backfill = rest
    .filter(x => x.stage === done.stage)
    .sort((a, b) => idNum(a) - idNum(b))[0];
  if (backfill) return backfill;

  // 3) 进入下一轮次
  return rest
    .filter(x => stageRank(x.stage) > stageRank(done.stage))
    .sort((a, b) => stageRank(a.stage) - stageRank(b.stage) || idNum(a) - idNum(b))[0] || null;
}

/**
 * POST /api/admin — 管理员的全部写操作
 * body: { action, ... }
 * 每个 action 成功后都返回新的完整快照，前端直接替换 state。
 */
export default guard(async (req, res) => {
  if (!allow(req, res, ['POST'])) return;

  const who = await requireAdmin(req);
  if (who.error) return fail(req, res, who.error, who.msg);

  const b = body(req);
  const action = String(b.action || '');

  const upd = (table, patch, col, val) => db.from(table).update(patch).eq(col, val);
  const snapIn = () => getSnapshot();

  const done = async (msg, extra) => {
    invalidate();
    const fresh = await getSnapshot();
    const ts = Date.now();
    return send(req, res, 200, {
      ok: true, msg, serverNow: ts,
      me: meOf(fresh, who.player),
      state: clientState(fresh, ts),
      ...(extra || {})
    });
  };

  switch (action) {

    /* ============================================================
     * 对阵
     * ============================================================ */
    case 'side': {
      const snap = await snapIn();
      const m = matchOf(snap, String(b.matchId || ''));
      if (!m) return fail(req, res, 400, '场次不存在');
      if (m.status === 'done') return fail(req, res, 400, '本场已结束，无法改对阵');
      const side = b.side === 'b' ? 'b' : 'a';
      const teamId = b.teamId ? String(b.teamId) : null;
      if (teamId) {
        if (!teamOf(snap, teamId)) return fail(req, res, 400, '球队不存在');
        const used = stageUsed(snap, m.id);
        delete used[m[side === 'a' ? 'b' : 'a']];
        if (used[teamId]) return fail(req, res, 400, `${teamName(snap, teamId)} 已在 ${used[teamId]} 出场过，本轮不能重复`);
      }
      const changed = m[side] !== teamId;
      const patch = { [side]: teamId, status: 'idle', locks_at: null, remain_sec: null };
      if (teamId && m[side === 'a' ? 'b' : 'a'] === teamId) patch[side === 'a' ? 'b' : 'a'] = null;
      const r = await upd('matches', patch, 'id', m.id);
      if (r.error) return fail(req, res, 500, r.error.message);
      // 换人才作废旧注单（等于把本金退回），同一个队重复选则不动注单
      if (changed) {
        const d = await db.from('bets').delete().eq('match_id', m.id);
        if (d.error) return fail(req, res, 500, d.error.message);
      }
      return done(`已设定 ${m.id} ${side.toUpperCase()} 方`);
    }

    case 'swap': {
      const snap = await snapIn();
      const m = matchOf(snap, String(b.matchId || ''));
      if (!m) return fail(req, res, 400, '场次不存在');
      if (m.status === 'done') return fail(req, res, 400, '本场已结束，无法对调');
      const r = await upd('matches', { a: m.b, b: m.a, status: 'idle', locks_at: null, remain_sec: null }, 'id', m.id);
      if (r.error) return fail(req, res, 500, r.error.message);
      const d = await db.from('bets').delete().eq('match_id', m.id);
      if (d.error) return fail(req, res, 500, d.error.message);
      return done(`${m.id} 对阵已对调`);
    }

    case 'active': {
      const id = String(b.matchId || '');
      const r = await upd('settings', { active_match: id }, 'id', 1);
      if (r.error) return fail(req, res, 500, r.error.message);
      return done(`当前场次 ${id}`);
    }

    case 'bulk': {
      const snap = await snapIn();
      const rows = Array.isArray(b.rows) ? b.rows : [];
      if (!rows.length) return fail(req, res, 400, '没有可导入的对阵');

      // 同轮次占用表（内存里滚动更新，保证同一批里也不冲突）
      const used = {};
      snap.matches.forEach(x => {
        used[x.stage] = used[x.stage] || {};
        if (x.a) used[x.stage][x.a] = x.id;
        if (x.b) used[x.stage][x.b] = x.id;
      });

      let n = 0;
      for (const row of rows) {
        const m = matchOf(snap, String(row.matchId || ''));
        if (!m || m.status === 'done') continue;
        const aId = String(row.a || ''), bId = String(row.b || '');
        if (!aId || !bId || aId === bId) continue;
        if (!teamOf(snap, aId) || !teamOf(snap, bId)) continue;
        const um = used[m.stage] || (used[m.stage] = {});
        if ((um[aId] && um[aId] !== m.id) || (um[bId] && um[bId] !== m.id)) continue;
        const r = await upd('matches', { a: aId, b: bId, status: 'idle', locks_at: null, remain_sec: null }, 'id', m.id);
        if (r.error) continue;
        await db.from('bets').delete().eq('match_id', m.id);
        // 清掉这一场原来的占用，再登记新的
        Object.keys(um).forEach(tid => { if (um[tid] === m.id) delete um[tid]; });
        um[aId] = m.id; um[bId] = m.id;
        m.a = aId; m.b = bId;
        n++;
      }
      return done(`已导入 ${n} 场对阵`);
    }

    /* ============================================================
     * 倒计时
     * ============================================================ */
    case 'start': {
      const snap = await snapIn();
      const m = matchOf(snap, String(b.matchId || ''));
      if (!m) return fail(req, res, 400, '场次不存在');
      if (!m.a || !m.b) return fail(req, res, 400, '请先设定对阵双方');
      if (m.status === 'done') return fail(req, res, 400, '本场已结束');
      const sec = b.seconds ? Math.max(5, Math.min(3600, Math.round(Number(b.seconds)))) : null;
      const duration = sec || m.duration || snap.settings.countdown;
      const remain = sec ? sec : (m.remainSec > 0 ? m.remainSec : duration);
      const locksAt = new Date(Date.now() + remain * 1000).toISOString();
      const r = await upd('matches', {
        status: 'betting', duration, remain_sec: null, locks_at: locksAt
      }, 'id', m.id);
      if (r.error) return fail(req, res, 500, r.error.message);
      return done(`${m.id} 开始下注 · ${remain} 秒`);
    }

    case 'pause': {
      const snap = await snapIn();
      const m = matchOf(snap, String(b.matchId || ''));
      if (!m || !m.locksAt) return fail(req, res, 400, '当前没有在跑的倒计时');
      const remain = Math.max(0, Math.round((m.locksAt - Date.now()) / 1000));
      const r = await upd('matches', { status: 'betting', locks_at: null, remain_sec: remain }, 'id', m.id);
      if (r.error) return fail(req, res, 500, r.error.message);
      return done(`${m.id} 已暂停 · 剩 ${remain} 秒`);
    }

    case 'add-time': {
      const snap = await snapIn();
      const m = matchOf(snap, String(b.matchId || ''));
      if (!m) return fail(req, res, 400, '场次不存在');
      if (m.status === 'done' || m.status === 'locked') return fail(req, res, 400, '已封盘，先重开');
      const delta = Math.round(Number(b.delta) || 0) || 30;
      const patch = m.locksAt
        ? { locks_at: new Date(Math.max(Date.now() + 1000, m.locksAt + delta * 1000)).toISOString() }
        : { remain_sec: Math.max(1, (m.remainSec != null ? m.remainSec : m.duration) + delta) };
      const r = await upd('matches', patch, 'id', m.id);
      if (r.error) return fail(req, res, 500, r.error.message);
      return done(`${m.id} ${delta > 0 ? '+' : ''}${delta} 秒`);
    }

    case 'lock': {
      const snap = await snapIn();
      const m = matchOf(snap, String(b.matchId || ''));
      if (!m) return fail(req, res, 400, '场次不存在');
      const r = await upd('matches', { status: 'locked', locks_at: new Date().toISOString(), remain_sec: 0 }, 'id', m.id);
      if (r.error) return fail(req, res, 500, r.error.message);
      return done(`${m.id} 已封盘`);
    }

    case 'reopen': {
      const snap = await snapIn();
      const m = matchOf(snap, String(b.matchId || ''));
      if (!m) return fail(req, res, 400, '场次不存在');
      if (m.status === 'done') return fail(req, res, 400, '已结束的场次请先撤销赛果');
      const r = await upd('matches', { status: 'idle', locks_at: null, remain_sec: m.duration }, 'id', m.id);
      if (r.error) return fail(req, res, 500, r.error.message);
      return done(`${m.id} 已重开`);
    }

    case 'duration': {
      const snap = await snapIn();
      const m = matchOf(snap, String(b.matchId || ''));
      if (!m) return fail(req, res, 400, '场次不存在');
      const v = Math.max(5, Math.min(3600, Math.round(Number(b.seconds) || 0)));
      const patch = { duration: v };
      if (!m.locksAt && m.status !== 'locked' && m.status !== 'done') patch.remain_sec = v;
      const r = await upd('matches', patch, 'id', m.id);
      if (r.error) return fail(req, res, 500, r.error.message);
      return done('', { silent: true });
    }

    /* ============================================================
     * 赛果
     * ============================================================ */
    case 'result': {
      const snap = await snapIn();
      const m = matchOf(snap, String(b.matchId || ''));
      if (!m) return fail(req, res, 400, '场次不存在');
      if (!m.a || !m.b) return fail(req, res, 400, '对阵不完整');
      const aGames = Math.round(Number(b.a));
      const bGames = Math.round(Number(b.b));
      const need = needOf(m.format);
      const hi = Math.max(aGames, bGames), lo = Math.min(aGames, bGames);
      if (!Number.isFinite(aGames) || !Number.isFinite(bGames) || hi !== need || lo >= need) {
        return fail(req, res, 400, '比分不符合赛制');
      }

      const A = teamOf(snap, m.a), B = teamOf(snap, m.b);
      if (!A || !B) return fail(req, res, 400, '对阵选手缺失');

      // 已有旧赛果 → 先回滚战力
      let ra = A.rating, rb = B.rating;
      if (m.result && m.ratingDelta != null) {
        ra -= m.ratingDelta;
        rb += m.ratingDelta;
      }
      const delta = ratingUpdate(ra, rb, m.format, aGames, bGames, snap.settings.k).delta;
      ra += delta;
      rb -= delta;

      const p1 = await upd('players', { rating: ra }, 'id', A.id);
      if (p1.error) return fail(req, res, 500, p1.error.message);
      const p2 = await upd('players', { rating: rb }, 'id', B.id);
      if (p2.error) return fail(req, res, 500, p2.error.message);

      const r = await upd('matches', {
        result_a: aGames, result_b: bGames, rating_delta: delta,
        status: 'done', locks_at: null, remain_sec: 0,
        finished_at: new Date().toISOString()
      }, 'id', m.id);
      if (r.error) return fail(req, res, 500, r.error.message);

      // 自动切到下一场：同轮次优先往后走，被跳过的留到本轮收尾补齐
      const next = nextMatchAfter(snap.matches, m);
      let tail = '';
      if (next) {
        await upd('settings', { active_match: next.id }, 'id', 1);
        if (next.stage !== m.stage) {
          tail = ` · ${STAGES[next.stage].label} 开打，当前 ${next.id}`;
        } else if (idNum(next) > idNum(m)) {
          tail = ` · 下一场 ${next.id}`;
        } else {
          tail = ` · 本轮还剩 ${next.id} 未打，已切回`;
        }
      }

      return done('赛果已保存，战力已更新' + tail);
    }

    case 'clear-result': {
      const snap = await snapIn();
      const m = matchOf(snap, String(b.matchId || ''));
      if (!m || !m.result) return fail(req, res, 400, '本场还没有赛果');
      if (m.ratingDelta != null && m.a && m.b) {
        const A = teamOf(snap, m.a), B = teamOf(snap, m.b);
        await upd('players', { rating: A.rating - m.ratingDelta }, 'id', A.id);
        await upd('players', { rating: B.rating + m.ratingDelta }, 'id', B.id);
      }
      const r = await upd('matches', {
        result_a: null, result_b: null, rating_delta: null,
        status: 'idle', locks_at: null, remain_sec: m.duration, finished_at: null
      }, 'id', m.id);
      if (r.error) return fail(req, res, 500, r.error.message);
      return done(`${m.id} 赛果已撤销`);
    }

    case 'reset-match': {
      const snap = await snapIn();
      const m = matchOf(snap, String(b.matchId || ''));
      if (!m) return fail(req, res, 400, '场次不存在');
      if (m.result && m.ratingDelta != null && m.a && m.b) {
        const A = teamOf(snap, m.a), B = teamOf(snap, m.b);
        await upd('players', { rating: A.rating - m.ratingDelta }, 'id', A.id);
        await upd('players', { rating: B.rating + m.ratingDelta }, 'id', B.id);
      }
      await db.from('bets').delete().eq('match_id', m.id);
      const r = await upd('matches', {
        result_a: null, result_b: null, rating_delta: null,
        status: 'idle', locks_at: null, remain_sec: m.duration, finished_at: null
      }, 'id', m.id);
      if (r.error) return fail(req, res, 500, r.error.message);
      return done(`${m.id} 已重置`);
    }

    /* ============================================================
     * 注单
     * ============================================================ */
    case 'delete-bet': {
      const id = String(b.betId || '');
      if (!id) return fail(req, res, 400, '缺少注单号');
      const r = await db.from('bets').delete().eq('id', id);
      if (r.error) return fail(req, res, 500, r.error.message);
      return done('注单已删除（本金退回）');
    }

    case 'delete-futures': {
      const id = String(b.betId || '');
      if (!id) return fail(req, res, 400, '缺少注单号');
      const r = await db.from('futures').delete().eq('id', id);
      if (r.error) return fail(req, res, 500, r.error.message);
      return done('冠军盘注单已删除（本金退回）');
    }

    /* ============================================================
     * 积分调整
     * ============================================================ */
    case 'adjust': {
      const snap = await snapIn();
      const teamId = String(b.teamId || '');
      if (!teamOf(snap, teamId)) return fail(req, res, 400, '球队不存在');
      const d = Math.round(Number(b.delta));
      if (!d) return fail(req, res, 400, '请输入非 0 的调整分数');
      const r = await db.from('adjustments').insert({
        id: nid('A'), player_id: teamId, delta: d, note: String(b.note || '').slice(0, 40)
      });
      if (r.error) return fail(req, res, 500, r.error.message);
      return done(`${teamName(snap, teamId)} ${d > 0 ? '+' : ''}${d} 分`);
    }

    case 'del-adjust': {
      const r = await db.from('adjustments').delete().eq('id', String(b.id || ''));
      if (r.error) return fail(req, res, 500, r.error.message);
      return done('已撤销这条调整');
    }

    /* ============================================================
     * 演练赛（练习赛）→ 初始战力
     * ------------------------------------------------------------
     * 初始战力不落库：每次由演练赛赛果从 1500 起全量重算，
     * 所以增删任何一条记录都不会留下累计误差。
     * ============================================================ */
    case 'practice-add': {
      const snap = await snapIn();
      const aId = resolveTeamId(snap, b.a), bId = resolveTeamId(snap, b.b);
      if (!aId || !bId) return fail(req, res, 400, '请选择两位选手');
      if (aId === bId) return fail(req, res, 400, '两位选手不能相同');
      const format = [1, 3, 5].includes(Number(b.format)) ? Number(b.format) : 3;
      const x = Math.round(Number(b.resultA)), y = Math.round(Number(b.resultB));
      const need = needOf(format);
      const hi = Math.max(x, y), lo = Math.min(x, y);
      if (!Number.isFinite(x) || !Number.isFinite(y) || hi !== need || lo >= need) {
        return fail(req, res, 400, '比分不符合赛制');
      }
      const r = await db.from('practice_matches').insert({
        id: nid('PM'), a: aId, b: bId, format, result_a: x, result_b: y,
        note: String(b.note || '').slice(0, 40)
      });
      if (r.error) return fail(req, res, 500, dbError(r.error, '保存演练赛'));
      return done(`已记录 ${teamName(snap, aId)} ${x}:${y} ${teamName(snap, bId)}`);
    }

    case 'practice-del': {
      const id = String(b.id || '');
      if (!id) return fail(req, res, 400, '缺少记录号');
      const r = await db.from('practice_matches').delete().eq('id', id);
      if (r.error) return fail(req, res, 500, dbError(r.error, '删除演练赛'));
      return done('已删除这条演练赛，初始战力已重算');
    }

    case 'practice-clear': {
      const r = await db.from('practice_matches').delete().neq('id', '');
      if (r.error) return fail(req, res, 500, dbError(r.error, '清空演练赛'));
      return done('演练赛已清空，初始战力回到手动调整后的值');
    }

    case 'practice-adjust': {
      const snap = await snapIn();
      const teamId = String(b.teamId || '');
      if (!teamOf(snap, teamId)) return fail(req, res, 400, '选手不存在');
      const d = Math.round(Number(b.delta));
      if (!d) return fail(req, res, 400, '请输入非 0 的调整分数');
      const r = await db.from('practice_adjustments').insert({
        id: nid('PA'), player_id: teamId, delta: d, note: String(b.note || '').slice(0, 40)
      });
      if (r.error) return fail(req, res, 500, dbError(r.error, '调整初始战力'));
      return done(`${teamName(snap, teamId)} 初始战力 ${d > 0 ? '+' : ''}${d}`);
    }

    case 'practice-del-adjust': {
      const r = await db.from('practice_adjustments').delete().eq('id', String(b.id || ''));
      if (r.error) return fail(req, res, 500, dbError(r.error, '撤销调整'));
      return done('已撤销这条初始战力调整');
    }

    case 'practice-import': {
      const snap = await snapIn();
      const rows = Array.isArray(b.rows) ? b.rows : [];
      if (!rows.length) return fail(req, res, 400, '没有可导入的赛果');
      let n = 0, skip = 0;
      for (const row of rows) {
        const aId = resolveTeamId(snap, row.a), bId = resolveTeamId(snap, row.b);
        if (!aId || !bId || aId === bId) { skip++; continue; }
        const format = [1, 3, 5].includes(Number(row.format)) ? Number(row.format) : 3;
        const need = needOf(format);
        const x = Math.round(Number(row.scoreA)), y = Math.round(Number(row.scoreB));
        const hi = Math.max(x, y), lo = Math.min(x, y);
        if (!Number.isFinite(x) || !Number.isFinite(y) || hi !== need || lo >= need) { skip++; continue; }
        const r = await db.from('practice_matches').insert({
          id: nid('PM'), a: aId, b: bId, format, result_a: x, result_b: y,
          note: String(row.note || '').slice(0, 40)
        });
        if (r.error) { skip++; continue; }
        n++;
      }
      if (!n) return fail(req, res, 400, '没有一行能识别，请检查人名与比分');
      return done(`已导入 ${n} 场演练赛` + (skip ? `，${skip} 行被跳过` : ''));
    }

    /* 把当前算出来的初始战力应用到正式赛（开赛前用一次） */
    case 'practice-apply': {
      const snap = await snapIn();
      if (snap.matches.some(m => m.result)) {
        return fail(req, res, 400, '正式赛已有赛果，请先清空赛果再应用初始战力');
      }
      const base = baseRatings(snap.teams.map(t => t.id), snap.practice, snap.practiceAdjustments, snap.settings.k);
      for (const t of snap.teams) {
        const v = Math.round((base[t.id] == null ? 1500 : base[t.id]) * 100) / 100;
        const r = await upd('players', { rating: v }, 'id', t.id);
        if (r.error) return fail(req, res, 500, dbError(r.error, '应用初始战力'));
      }
      return done('已把初始战力应用到正式赛战力');
    }

    /* 重置所有初始战力为 1500：清空演练赛与手动调整 */
    case 'reset-base': {
      const snap = await snapIn();
      await db.from('practice_matches').delete().neq('id', '');
      await db.from('practice_adjustments').delete().neq('id', '');
      const hasResult = snap.matches.some(m => m.result);
      if (!hasResult) {
        for (const t of snap.teams) await upd('players', { rating: 1500 }, 'id', t.id);
      }
      return done(hasResult
        ? '初始战力已重置为 1500（正式赛已有赛果，当前战力未改动）'
        : '初始战力与当前战力都已重置为 1500');
    }

    /* ============================================================
     * 设置
     * ============================================================ */
    case 'settings': {
      const snap = await snapIn();
      const p = b.patch || {};
      const patch = {};
      if (p.countdown != null) patch.countdown = Math.max(5, Math.min(3600, Math.round(Number(p.countdown) || 30)));
      if (p.minOdds != null) patch.min_odds = Math.max(1, Math.min(10, Math.round((Number(p.minOdds) || 1) * 10) / 10));
      if (p.k != null) patch.k = Math.max(8, Math.min(80, Math.round(Number(p.k) || 32)));
      if (p.initialChips != null) patch.initial_chips = Math.max(0, Math.min(1000000, Math.round(Number(p.initialChips) || 0)));
      if (p.sound != null) patch.sound = !!p.sound;
      if (p.showProb != null) patch.show_prob = !!p.showProb;
      if (!Object.keys(patch).length) return fail(req, res, 400, '没有要修改的设置');

      const r = await upd('settings', patch, 'id', 1);
      if (r.error) return fail(req, res, 500, r.error.message);

      // 默认倒计时变化 → 还没开盘的场次一起跟随
      if (patch.countdown != null) {
        await db.from('matches')
          .update({ duration: patch.countdown, remain_sec: null })
          .eq('status', 'idle');
      }
      return done('设置已保存', { silent: true });
    }

    /* 只清「阵容」：全部场次的对阵、赛果、当场注单清掉
       —— 战力回到「初始战力」（演练赛推算值），积分调整、冠军盘、账号、设置都不动 */
    case 'clear-sides': {
      await db.from('bets').delete().neq('id', '');
      const snap = await snapIn();
      for (const m of snap.matches) {
        await upd('matches', {
          a: null, b: null, status: 'idle',
          result_a: null, result_b: null, rating_delta: null,
          locks_at: null, remain_sec: null, finished_at: null
        }, 'id', m.id);
      }
      const base = baseRatings(snap.teams.map(t => t.id), snap.practice, snap.practiceAdjustments, snap.settings.k);
      for (const t of snap.teams) {
        const v = Math.round((base[t.id] == null ? 1500 : base[t.id]) * 100) / 100;
        await upd('players', { rating: v }, 'id', t.id);
      }
      await upd('settings', { active_match: 'S1' }, 'id', 1);
      return done(`已清空 ${snap.matches.length} 场对阵与赛果，当场注单作废；战力已回到初始战力`);
    }

    case 'reset-all': {
      await db.from('bets').delete().neq('id', '');
      await db.from('futures').delete().neq('id', '');
      await db.from('adjustments').delete().neq('id', '');
      const snap = await snapIn();
      for (const t of snap.teams) await upd('players', { rating: 1500 }, 'id', t.id);
      await db.from('matches').update({
        status: 'idle', result_a: null, result_b: null, rating_delta: null,
        locks_at: null, remain_sec: null, finished_at: null
      }).neq('id', '');
      await upd('settings', { active_match: 'S1' }, 'id', 1);
      return done('已清空全部赛事与注单，战力回到 1500');
    }

    /* ============================================================
     * 账号
     * ============================================================ */
    case 'reset-password': {
      const snap = await snapIn();
      const username = String(b.username || '').trim().toLowerCase();
      const target = snap.teams.find(t => (t.username || '').toLowerCase() === username);
      if (!target) return fail(req, res, 400, '找不到这个账号');
      if (!target.authId) return fail(req, res, 400, '这个账号还没初始化，请先跑一次初始化');
      const pwd = String(b.password || process.env.DEFAULT_PASSWORD || 'kickoff2026');
      const r = await db.auth.admin.updateUserById(target.authId, {
        password: pwd, user_metadata: { must_change: true }
      });
      if (r.error) return fail(req, res, 500, r.error.message);
      return send(req, res, 200, { ok: true, msg: `已把 ${target.name} 的密码重置为初始密码` });
    }

    default:
      return fail(req, res, 400, '未知操作：' + action);
  }
});
