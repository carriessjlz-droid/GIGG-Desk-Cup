import { createClient } from '@supabase/supabase-js';

const url = process.env.SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const anonKey = process.env.SUPABASE_ANON_KEY;

export const configured = !!(url && serviceKey);

if (!configured) {
  console.error('[db] 缺少 SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY 环境变量');
}

/* 没配齐时给一个占位地址，让模块能正常加载；
   真正发请求时才会失败，错误信息会被 guard 转成 JSON 返回，
   前端 /api/config 也会因此提示「站点还没有配置」 */
const SAFE_URL = url || 'http://127.0.0.1:54321';
const SAFE_KEY = serviceKey || 'service-role-not-configured';

/** 服务端专用客户端（service_role，绕过 RLS）。只在 Functions 里使用，永不下发到浏览器 */
export const db = createClient(SAFE_URL, SAFE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
});

export const publicConfig = { url, anonKey };
export const MIN_BET = 10;
export const BET_STEP = 10;
