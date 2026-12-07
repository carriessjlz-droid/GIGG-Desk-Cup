import { send, allow, guard } from './_lib/http.js';
import { publicConfig, MIN_BET, BET_STEP } from './_lib/db.js';

/**
 * GET /api/config — 前端登录前需要的最小配置
 * 只下发 anon key（公开密钥，配合 RLS 使用），绝不涉及 service_role
 */
export default guard(async (req, res) => {
  if (!allow(req, res, ['GET'])) return;
  return send(req, res, 200, {
    ok: true,
    url: publicConfig.url,
    anonKey: publicConfig.anonKey,
    emailDomain: process.env.LOGIN_EMAIL_DOMAIN || 'desk-cup.local',
    minBet: MIN_BET,
    betStep: BET_STEP
  });
});
