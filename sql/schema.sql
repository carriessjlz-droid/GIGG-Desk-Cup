-- ============================================================
-- 桌面足球积分联赛 · 数据库结构（Supabase / PostgreSQL）
-- 在 Supabase Dashboard → SQL Editor 里整段执行一次即可
-- ------------------------------------------------------------
-- 设计原则：
--   · 所有表开启 RLS 且不建任何策略 → anon / authenticated 无法直连读表
--   · 全部读写只能经过 Vercel Functions（服务端持 service_role 密钥）
--   · 赔率不落库，每次现算（同一套 engine.js），避免赛果变更后赔率表过期
-- ============================================================

-- ---------- 参赛者（20 人 + 管理员） ----------
create table if not exists public.players (
  id          text primary key,              -- 'T01'…'T22'（T13 / T16 已退出，编号不复用）
  name        text not null,
  country     text not null,
  flag        text not null,                 -- 国旗文件名，如 'eg' / 'gb-eng'
  sort        int  not null default 0,
  role        text not null default 'player' check (role in ('player', 'admin')),
  username    text unique,                   -- 登录账号（内部邮箱 @desk-cup.local 的前缀）
  auth_id     uuid unique,                   -- 绑定 auth.users.id
  rating      numeric not null default 1500, -- Elo 战力
  created_at  timestamptz not null default now()
);

-- ---------- 19 场比赛 ----------
create table if not exists public.matches (
  id           text primary key,             -- 'S1'…'S19'
  stage        text not null,                -- R1 / PLAY / QF / SF / F
  format       int  not null,                -- 1 / 3 / 5 局制
  a            text references public.players(id),
  b            text references public.players(id),
  status       text not null default 'idle' check (status in ('idle', 'betting', 'locked', 'done')),
  duration     int  not null default 120,    -- 倒计时秒数
  remain_sec   int,                          -- 暂停时冻结的剩余秒数（null = 跟随 duration）
  locks_at     timestamptz,                  -- 服务器封盘时刻（权威，下注时校验）
  result_a     int,
  result_b     int,
  rating_delta numeric,                      -- 本场对 A 方战力的增量（撤销赛果用）
  finished_at  timestamptz
);

-- ---------- 当场注单 ----------
create table if not exists public.bets (
  id          text primary key,
  match_id    text not null references public.matches(id) on delete cascade,
  bettor_id   text not null references public.players(id),
  market_id   text not null,
  amount      int  not null check (amount > 0),
  odds        numeric not null,              -- 下注瞬间的赔率快照（服务端写入，不信前端）
  created_at  timestamptz not null default now()
);
create index if not exists bets_match_idx  on public.bets(match_id);
create index if not exists bets_bettor_idx on public.bets(bettor_id);

-- ---------- 冠军盘注单 ----------
create table if not exists public.futures (
  id          text primary key,
  team_id     text not null references public.players(id),
  bettor_id   text not null references public.players(id),
  amount      int  not null check (amount > 0),
  odds        numeric not null,
  created_at  timestamptz not null default now()
);
create index if not exists futures_bettor_idx on public.futures(bettor_id);

-- ---------- 人工调分流水 ----------
create table if not exists public.adjustments (
  id          text primary key,
  player_id   text not null references public.players(id),
  delta       int  not null,
  note        text not null default '',
  created_at  timestamptz not null default now()
);

-- ---------- 全局设置（只有一行） ----------
create table if not exists public.settings (
  id             int primary key default 1 check (id = 1),
  countdown      int     not null default 120,
  min_odds       numeric not null default 1,
  k              int     not null default 32,
  initial_chips  int     not null default 1000,
  sound          boolean not null default true,
  show_prob      boolean not null default true,
  active_match   text    not null default 'S1'
);
insert into public.settings (id) values (1) on conflict (id) do nothing;

-- ---------- RLS：开启但不建策略 = 客户端一律无权限 ----------
alter table public.players     enable row level security;
alter table public.matches     enable row level security;
alter table public.bets        enable row level security;
alter table public.futures     enable row level security;
alter table public.adjustments enable row level security;
alter table public.settings    enable row level security;

revoke all on public.players, public.matches, public.bets,
              public.futures, public.adjustments, public.settings
  from anon, authenticated;
