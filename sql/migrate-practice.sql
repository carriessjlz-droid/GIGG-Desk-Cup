-- ============================================================
-- 演练赛（练习赛）+ 默认读秒 30 秒
-- 在 Supabase Dashboard → SQL Editor 里整段执行一次
-- ------------------------------------------------------------
-- 作用：
--   1) 新增 practice_matches / practice_adjustments 两张表
--   2) 把默认倒计时改成 30 秒，并把还没开打的场次一并改掉
-- 说明：初始战力不落库，每次由演练赛赛果全量重算，
--       所以增删任何一条记录都能自动对齐，不会出现累计误差。
-- ============================================================

begin;

-- ---------- 演练赛赛果 ----------
create table if not exists public.practice_matches (
  id          text primary key,                    -- 'PM1'…
  seq         bigserial,                           -- 录入顺序，重算时按这个顺序跑
  a           text references public.players(id) on delete cascade,
  b           text references public.players(id) on delete cascade,
  format      int  not null default 3 check (format in (1, 3, 5)),
  result_a    int  not null,
  result_b    int  not null,
  note        text not null default '',
  created_at  timestamptz not null default now()
);
create index if not exists practice_matches_seq_idx on public.practice_matches(seq);

-- ---------- 初始战力的人工调整 ----------
create table if not exists public.practice_adjustments (
  id          text primary key,
  player_id   text not null references public.players(id) on delete cascade,
  delta       int  not null,
  note        text not null default '',
  created_at  timestamptz not null default now()
);

alter table public.practice_matches      enable row level security;
alter table public.practice_adjustments  enable row level security;
revoke all on public.practice_matches, public.practice_adjustments from anon, authenticated;

-- ---------- 默认读秒 120 → 30 ----------
alter table public.settings alter column countdown set default 30;
alter table public.matches  alter column duration  set default 30;

update public.settings set countdown = 30 where id = 1;

-- 只改还没开打的场次；已经开盘/已结束的保持原样
update public.matches
   set duration = 30,
       remain_sec = null
 where status = 'idle'
   and duration is distinct from 30;

commit;

-- ---------- 验收 ----------
-- select (select count(*) from public.practice_matches)      as 演练场次,
--        (select count(*) from public.practice_adjustments)  as 手动调整,
--        (select count(*) from public.players)               as 人数,
--        (select count(*) from public.matches where duration = 30) as 已改30秒场次;
