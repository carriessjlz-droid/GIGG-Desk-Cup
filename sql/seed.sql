-- ============================================================
-- 初始数据：22 名参赛者 + 21 场赛程
-- 在 schema.sql 之后执行一次；重复执行不会产生重复行
-- ============================================================

insert into public.players (id, name, country, flag, sort, username) values
  ('T01', 'Shawn',   '埃及',      'eg',      1, 'shawn'),
  ('T02', 'Lin Jing','墨西哥',    'mx',      2, 'linjing'),
  ('T03', 'Bradley', '阿根廷',    'ar',      3, 'bradley'),
  ('T04', 'Danny',   '比利时',    'be',      4, 'danny'),
  ('T05', 'Tian',    '哥伦比亚',  'co',      5, 'tian'),
  ('T06', 'Abby',    '法国',      'fr',      6, 'abby'),
  ('T07', 'Sicheng', '巴拉圭',    'py',      7, 'sicheng'),
  ('T08', 'Penny',   '葡萄牙',    'pt',      8, 'penny'),
  ('T09', 'Clarice', '德国',      'de',      9, 'clarice'),
  ('T10', 'Terence', '巴西',      'br',     10, 'terence'),
  ('T11', 'Jin Ling','加拿大',    'ca',     11, 'jinling'),
  ('T12', 'Rick',    '摩洛哥',    'ma',     12, 'rick'),
  ('T13', 'Yanni',   '瑞士',      'ch',     13, 'yanni'),
  ('T14', 'Nick',    '美国',      'us',     14, 'nick'),
  ('T15', 'Yu',      '荷兰',      'nl',     15, 'yu'),
  ('T16', 'Rai',     '英格兰',    'gb-eng', 16, 'rai'),
  ('T17', 'Bright',  '西班牙',    'es',     17, 'bright'),
  ('T18', 'Carrie',  '挪威',      'no',     18, 'carrie'),
  ('T19', 'Lexi',    '瑞典',      'se',     19, 'lexi'),
  ('T20', 'Evan',    '奥地利',    'at',     20, 'evan'),
  ('T21', 'Kailin',  '克罗地亚',  'hr',     21, 'kailin'),
  ('T22', 'Tang Ju', '日本',      'jp',     22, 'tangju')
on conflict (id) do nothing;

insert into public.matches (id, stage, format) values
  ('S1','R1',3), ('S2','R1',3), ('S3','R1',3), ('S4','R1',3), ('S5','R1',3), ('S6','R1',3),
  ('S7','R1',3), ('S8','R1',3), ('S9','R1',3), ('S10','R1',3), ('S11','R1',3),
  ('S12','PLAY',1), ('S13','PLAY',1), ('S14','PLAY',1),
  ('S15','QF',5), ('S16','QF',5), ('S17','QF',5), ('S18','QF',5),
  ('S19','SF',5), ('S20','SF',5),
  ('S21','F',5)
on conflict (id) do nothing;

-- 指定管理员：把你要管理后台的那个人的 role 改成 admin（账号名见 username 列）
-- 例：update public.players set role = 'admin' where username = 'shawn';
