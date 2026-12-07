/* ============================================================
 * http.js — 统一的请求/响应处理
 * ============================================================ */
import { gzipSync } from 'node:zlib';
import { db, configured } from './db.js';

/** 返回 JSON；体积超过 1KB 自动 gzip（注单多的时候能省 90% 流量） */
export function send(req, res, code, obj) {
  const buf = Buffer.from(JSON.stringify(obj), 'utf8');
  res.statusCode = code;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  const ae = String((req && req.headers && req.headers['accept-encoding']) || '');
  if (buf.length > 1024 && /\bgzip\b/.test(ae)) {
    const z = gzipSync(buf);
    res.setHeader('content-encoding', 'gzip');
    res.setHeader('content-length', z.length);
    res.end(z);
  } else {
    res.setHeader('content-length', buf.length);
    res.end(buf);
  }
}

export const fail = (req, res, code, msg) => send(req, res, code, { ok: false, msg, error: msg });

/** 读 body（Vercel 会自动解析 json，但保险起见兼容字符串） */
export function body(req) {
  const b = req.body;
  if (!b) return {};
  if (typeof b === 'string') {
    try { return JSON.parse(b); } catch { return {}; }
  }
  if (Buffer.isBuffer(b)) {
    try { return JSON.parse(b.toString('utf8')); } catch { return {}; }
  }
  return b;
}

/** 校验登录态，返回 { user, player, isAdmin } 或 { error, msg } */
export async function requireUser(req) {
  if (!configured) return { error: 503, msg: '服务器还没配置 Supabase 环境变量（SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY）' };
  const raw = String((req.headers && req.headers.authorization) || '');
  const token = raw.startsWith('Bearer ') ? raw.slice(7) : '';
  if (!token) return { error: 401, msg: '请先登录' };

  const { data, error } = await db.auth.getUser(token);
  if (error || !data || !data.user) return { error: 401, msg: '登录已失效，请重新登录' };

  const { data: player, error: pErr } = await db
    .from('players').select('*').eq('auth_id', data.user.id).maybeSingle();
  if (pErr) return { error: 500, msg: '读取账号失败：' + pErr.message };
  if (!player) return { error: 403, msg: '这个账号还没有绑定参赛者，请联系管理员' };

  return { user: data.user, player, isAdmin: player.role === 'admin' };
}

export async function requireAdmin(req) {
  const who = await requireUser(req);
  if (who.error) return who;
  if (!who.isAdmin) return { error: 403, msg: '只有管理员能做这个操作' };
  return who;
}

/** 统一的异常兜底，避免把堆栈直接吐给浏览器 */
export function guard(fn) {
  return async (req, res) => {
    try {
      await fn(req, res);
    } catch (e) {
      console.error('[api]', (e && e.stack) || e);
      const msg = String((e && e.message) || e || '服务器错误');
      try { fail(req, res, 500, msg.slice(0, 200)); } catch { /* 响应可能已发出 */ }
    }
  };
}

export const nid = prefix => prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

/** 只允许这些方法 */
export function allow(req, res, methods) {
  if (methods.includes(req.method)) return true;
  fail(req, res, 405, '不支持的请求方式');
  return false;
}
