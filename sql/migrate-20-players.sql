-- ============================================================
-- 名单调整：22 人 → 20 人（移除 Yanni / Rai）
--   赛程：首轮 11 场 → 10 场，抢位赛 3 场 → 2 场，总 21 → 19 场
-- ------------------------------------------------------------
-- 在 Supabase Dashboard → SQL Editor 里整段执行一次。
--
-- ⚠ 前提：尚未录入任何赛果。本脚本会重建全部 19 场，
--   现有「当场注单」会随旧赛程一起被级联清空（冠军盘注单保留，
--   只删掉这两位相关的）。两人的账号、余额、注单、调分全部消失。
-- ============================================================

begin;

-- ---------- 0. 执行前先看一眼要动的人 ----------
select id, name, username, rating from public.players where id in ('T13', 'T16');

-- ---------- 1. 冠军盘注单：他们押的 + 别人押他们的 ----------
delete from public.futures
 where bettor_id in ('T13', 'T16')
    or team_id   in ('T13', 'T16');

-- ---------- 2. 当场注单 ----------
delete from public.bets where bettor_id in ('T13', 'T16');

-- ---------- 3. 人工调分流水 ----------
delete from public.adjustments where player_id in ('T13', 'T16');

-- ---------- 4. 解除对阵引用（外键没有级联，必须先置空） ----------
update public.matches set a = null where a in ('T13', 'T16');
update public.matches set b = null where b in ('T13', 'T16');

-- ---------- 5. 删人 ----------
delete from public.players where id in ('T13', 'T16');

-- ---------- 6. 重建赛程：19 场连续编号 ----------
-- 会级联删除全部旧 matches 及其 bets（前提是还没开赛）
delete from public.matches;

insert into public.matches (id, stage, format) values
  ('S1','R1',3), ('S2','R1',3), ('S3','R1',3), ('S4','R1',3), ('S5','R1',3),
  ('S6','R1',3), ('S7','R1',3), ('S8','R1',3), ('S9','R1',3), ('S10','R1',3),
  ('S11','PLAY',1), ('S12','PLAY',1),
  ('S13','QF',5), ('S14','QF',5), ('S15','QF',5), ('S16','QF',5),
  ('S17','SF',5), ('S18','SF',5),
  ('S19','F',5);

-- ---------- 7. 当前场次回到 S1 ----------
update public.settings set active_match = 'S1' where id = 1;

commit;

-- ---------- 8. 删掉两人的登录账号 ----------
-- 不删的话他们仍能用初始密码登录，只是没有 plays 记录（登录会失败但会残留在 auth 列表里）。
-- 如果你的 LOGIN_EMAIL_DOMAIN 不是默认的 desk-cup.local，改一下下面的域名。
delete from auth.users
 where email in ('yanni@desk-cup.local', 'rai@desk-cup.local');

-- ---------- 9. 验收 ----------
select
  (select count(*) from public.players) as players,     -- 期望 20
  (select count(*) from public.matches) as matches,     -- 期望 19
  (select count(*) from public.bets)    as bets,        -- 开赛前应为 0
  (select count(*) from public.futures) as futures,     -- 其余人的冠军盘注单保留
  (select count(*) from public.players where id in ('T13','T16')) as removed;  -- 期望 0
