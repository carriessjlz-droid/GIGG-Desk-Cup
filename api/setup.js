import { send, fail, guard, body, allow } from './_lib/http.js';
import { db } from './_lib/db.js';

/**
 * POST /api/setup — 一次性初始化（用口令保护，不是常规接口）
 *   1) 给每个有 username 的参赛者建好 Supabase Auth 账号
 *   2) 统一初始密码，登录后强制改密
 *   3) 可选：把某人提升为管理员
 *
 * body: { token, promote?, password? }
 * header 也可以带 x-setup-token
 *
 * 幂等：重复跑不会重复建号，只会把没绑上的补绑。
 */
export default guard(async (req, res) => {
  if (!allow(req, res, ['POST'])) return;

  const secret = String(process.env.SETUP_TOKEN || '');
  if (!secret) return fail(req, res, 400, '还没配置 SETUP_TOKEN 环境变量，先在 Vercel 里加一个随机长口令');

  const b = body(req);
  const given = String((req.headers && req.headers['x-setup-token']) || b.token || '');
  if (given !== secret) return fail(req, res, 401, '初始化口令不对');

  const domain = process.env.LOGIN_EMAIL_DOMAIN || 'desk-cup.local';
  const pwd = String(b.password || process.env.DEFAULT_PASSWORD || 'kickoff2026');

  /* ---------- 现有账号 ---------- */
  const { data: pdata, error: pErr } = await db.from('players').select('*').order('sort');
  if (pErr) return fail(req, res, 500, '读取 players 失败：' + pErr.message);

  const { data: users, error: uErr } = await db.auth.admin.listUsers({ page: 1, perPage: 1000 });
  if (uErr) return fail(req, res, 500, '读取 auth 用户失败：' + uErr.message);
  const byEmail = {};
  (users && users.users ? users.users : []).forEach(u => { byEmail[String(u.email || '').toLowerCase()] = u; });

  const report = [];
  const queue = [];

  for (const p of pdata || []) {
    const username = String(p.username || '').trim().toLowerCase();
    if (!username) { report.push({ player: p.name, username: '', ok: false, msg: '没有设 username' }); continue; }
    if (p.auth_id) { report.push({ player: p.name, username, ok: true, msg: '已绑定' }); continue; }
    queue.push({ p, username, email: `${username}@${domain}` });
  }

  /* 建号是纯网络等待，串行做 22 个会超过 Vercel 单次请求 10 秒的上限（504）。
     这里改成每批 8 个并发 + 7 秒时间预算：预算用完就停下，把剩下的留给下一次调用。
     接口本身幂等，重复调用只会补没做完的部分。 */
  const CHUNK = 8;
  const BUDGET_MS = 7000;
  const startedAt = Date.now();
  let cursor = 0;

  async function makeOne(item) {
    const { p, username, email } = item;
    try {
      let uid = byEmail[email] ? byEmail[email].id : null;
      if (!uid) {
        const { data: created, error: cErr } = await db.auth.admin.createUser({
          email,
          password: pwd,
          email_confirm: true,
          user_metadata: { must_change: true, player_id: p.id, username }
        });
        if (cErr) throw new Error(cErr.message);
        uid = created.user.id;
      }
      const { error: linkErr } = await db.from('players').update({ auth_id: uid }).eq('id', p.id);
      if (linkErr) throw new Error(linkErr.message);
      report.push({ player: p.name, username, ok: true, msg: '新建账号' });
    } catch (e) {
      report.push({ player: item.p.name, username: item.username, ok: false, msg: (e && e.message) || String(e) });
    }
  }

  while (cursor < queue.length && Date.now() - startedAt < BUDGET_MS) {
    const batch = queue.slice(cursor, cursor + CHUNK);
    cursor += batch.length;
    await Promise.all(batch.map(makeOne));
  }
  const remaining = queue.length - cursor;

  /* ---------- 可选：提升管理员 ---------- */
  let promoted = null;
  if (b.promote) {
    const uname = String(b.promote).trim().toLowerCase();
    const { data: hit, error: fErr } = await db.from('players').select('*').eq('username', uname).maybeSingle();
    if (fErr) return fail(req, res, 500, fErr.message);
    if (!hit) return fail(req, res, 400, `找不到 username = ${uname}`);
    const { error: rErr } = await db.from('players').update({ role: 'admin' }).eq('id', hit.id);
    if (rErr) return fail(req, res, 500, rErr.message);
    promoted = hit.name;
  }

  const ok = report.filter(r => r.ok).length;
  const failed = report.filter(r => !r.ok && r.msg !== '没有设 username').length;
  return send(req, res, 200, {
    ok: true,
    msg: `账号初始化：${ok} / ${report.length} 成功${promoted ? `，${promoted} 已设为管理员` : ''}`
      + (remaining ? `；还剩 ${remaining} 个没处理，再点一次这段代码继续` : '')
      + (failed ? `；${failed} 个失败，见 report` : ''),
    remaining,
    domain,
    emailRule: `登录名 + @${domain}`,
    initialPassword: '(环境变量 DEFAULT_PASSWORD，默认 kickoff2026)',
    promoted,
    report
  });
});
