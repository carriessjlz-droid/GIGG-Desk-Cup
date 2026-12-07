import { send, fail, allow, requireUser, guard } from './_lib/http.js';
import { getSnapshot, clientState, meOf } from './_lib/snapshot.js';

/**
 * GET /api/state — 整场赛事的完整快照（含全部注单与赔率）
 * 所有登录者看到的是同一份数据；能做什么由前端按角色裁剪、由服务端强制校验。
 */
export default guard(async (req, res) => {
  if (!allow(req, res, ['GET'])) return;

  const who = await requireUser(req);
  if (who.error) return fail(req, res, who.error, who.msg);

  const snap = await getSnapshot();
  const now = Date.now();
  return send(req, res, 200, {
    ok: true,
    serverNow: now,
    me: meOf(snap, who.player),
    state: clientState(snap, now)
  });
});
