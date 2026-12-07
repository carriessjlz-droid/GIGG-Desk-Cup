/* ============================================================
 * data.js — 22 支参赛球队、赛制模板、盘口定义
 * ============================================================ */

/* 球队单位：一个 tab 内包含 编号 / 人名 / 国家 / 国旗 */
const TEAMS = [
  { code: '01', name: 'Shawn',   country: '埃及',     flag: 'eg' },
  { code: '02', name: 'Lin Jing', country: '墨西哥',  flag: 'mx' },
  { code: '03', name: 'Bradley', country: '阿根廷',   flag: 'ar' },
  { code: '04', name: 'Danny',   country: '比利时',   flag: 'be' },
  { code: '05', name: 'Tian',    country: '哥伦比亚', flag: 'co' },
  { code: '06', name: 'Abby',    country: '法国',     flag: 'fr' },
  { code: '07', name: 'Sicheng', country: '巴拉圭',   flag: 'py' },
  { code: '08', name: 'Penny',   country: '葡萄牙',   flag: 'pt' },
  { code: '09', name: 'Clarice', country: '德国',     flag: 'de' },
  { code: '10', name: 'Terence', country: '巴西',     flag: 'br' },
  { code: '11', name: 'Jin Ling', country: '加拿大',  flag: 'ca' },
  { code: '12', name: 'Rick',    country: '摩洛哥',   flag: 'ma' },
  { code: '13', name: 'Yanni',   country: '瑞士',     flag: 'ch' },
  { code: '14', name: 'Nick',    country: '美国',     flag: 'us' },
  { code: '15', name: 'Yu',      country: '荷兰',     flag: 'nl' },
  { code: '16', name: 'Rai',     country: '英格兰',   flag: 'gb-eng' },
  { code: '17', name: 'Bright',  country: '西班牙',   flag: 'es' },
  { code: '18', name: 'Carrie',  country: '挪威',     flag: 'no' },
  { code: '19', name: 'Lexi',    country: '瑞典',     flag: 'se' },
  { code: '20', name: 'Evan',    country: '奥地利',   flag: 'at' },
  { code: '21', name: 'Kailin',  country: '克罗地亚', flag: 'hr' },
  { code: '22', name: 'Tang Ju', country: '日本',     flag: 'jp' }
].map(t => ({ ...t, id: 'T' + t.code }));

/* 赛段定义：
 * R1    淘汰赛首轮  S1–S11  三局两胜   11 场 → 11 人晋级
 * PLAY  抢位赛      S12–S14 一球定胜    3 场 → 3 人淘汰，剩 8 人
 * QF    八强赛      S15–S18 五局三胜    4 场
 * SF    半决赛      S19–S20 五局三胜    2 场
 * F     决赛        S21     五局三胜    1 场
 */
const STAGES = {
  R1:   { key: 'R1',   label: '淘汰赛 · 首轮', short: '首轮', tag: 'S1–S11',   format: 3, desc: '三局两胜 · 败者淘汰' },
  PLAY: { key: 'PLAY', label: '抢位赛',        short: '抢位', tag: 'S12–S14',  format: 1, desc: '一球定胜负 · 6 席 3 场' },
  QF:   { key: 'QF',   label: '八强赛',        short: '八强', tag: 'S15–S18',  format: 5, desc: '五局三胜 · 败者淘汰' },
  SF:   { key: 'SF',   label: '半决赛',        short: '四强', tag: 'S19–S20',  format: 5, desc: '五局三胜 · 败者淘汰' },
  F:    { key: 'F',    label: '决赛',          short: '决赛', tag: 'S21',      format: 5, desc: '五局三胜 · 无三四名决赛' }
};

const STAGE_ORDER = ['R1', 'PLAY', 'QF', 'SF', 'F'];

const MATCH_TEMPLATES = (() => {
  const list = [];
  for (let i = 1; i <= 11; i++) list.push({ id: 'S' + i, stage: 'R1', format: 3 });
  for (let i = 12; i <= 14; i++) list.push({ id: 'S' + i, stage: 'PLAY', format: 1 });
  for (let i = 15; i <= 18; i++) list.push({ id: 'S' + i, stage: 'QF', format: 5 });
  for (let i = 19; i <= 20; i++) list.push({ id: 'S' + i, stage: 'SF', format: 5 });
  list.push({ id: 'S21', stage: 'F', format: 5 });
  return list;
})();

/* 盘口定义 ----------------------------------------------------
 * kind: win / score / total
 * tpl  单行文案（结算单、注单等窄处使用）
 * l1   盘口卡片第一行（对阵上下文）  l2 卡片第二行（具体买点，大写强调）
 * {A}{B} 会替换为球队人名
 */
const MARKETS = {
  /* 一球定胜负（单场） */
  1: [
    { id: 'WIN_A', kind: 'win',   side: 'A', tpl: '{A} 胜', l1: '{A} 胜', l2: '' },
    { id: 'WIN_B', kind: 'win',   side: 'B', tpl: '{B} 胜', l1: '{B} 胜', l2: '' }
  ],
  /* 三局两胜 */
  3: [
    { id: 'WIN_A', kind: 'win',   side: 'A', tpl: '{A} 胜', l1: '{A} 胜', l2: '' },
    { id: 'WIN_B', kind: 'win',   side: 'B', tpl: '{B} 胜', l1: '{B} 胜', l2: '' },
    { id: 'A_20',  kind: 'score', a: 2, b: 0, tpl: '{A} 2:0', l1: '{A} vs {B}', l2: '2:0' },
    { id: 'A_21',  kind: 'score', a: 2, b: 1, tpl: '{A} 2:1', l1: '{A} vs {B}', l2: '2:1' },
    { id: 'B_02',  kind: 'score', a: 0, b: 2, tpl: '{B} 2:0', l1: '{A} vs {B}', l2: '0:2' },
    { id: 'B_12',  kind: 'score', a: 1, b: 2, tpl: '{B} 2:1', l1: '{A} vs {B}', l2: '1:2' }
  ],
  /* 五局三胜：独赢 + 六种比分 + 总盘数 */
  5: [
    { id: 'WIN_A', kind: 'win',   side: 'A', tpl: '{A} 胜', l1: '{A} 胜', l2: '' },
    { id: 'WIN_B', kind: 'win',   side: 'B', tpl: '{B} 胜', l1: '{B} 胜', l2: '' },
    { id: 'A_30',  kind: 'score', a: 3, b: 0, tpl: '{A} 3:0', l1: '{A} vs {B}', l2: '3:0' },
    { id: 'A_31',  kind: 'score', a: 3, b: 1, tpl: '{A} 3:1', l1: '{A} vs {B}', l2: '3:1' },
    { id: 'A_32',  kind: 'score', a: 3, b: 2, tpl: '{A} 3:2', l1: '{A} vs {B}', l2: '3:2' },
    { id: 'B_03',  kind: 'score', a: 0, b: 3, tpl: '{B} 3:0', l1: '{A} vs {B}', l2: '0:3' },
    { id: 'B_13',  kind: 'score', a: 1, b: 3, tpl: '{B} 3:1', l1: '{A} vs {B}', l2: '1:3' },
    { id: 'B_23',  kind: 'score', a: 2, b: 3, tpl: '{B} 3:2', l1: '{A} vs {B}', l2: '2:3' },
    { id: 'T_3',   kind: 'total', games: 3, tpl: '总盘数 3 局', l1: '总盘数', l2: '3 局' },
    { id: 'T_4',   kind: 'total', games: 4, tpl: '总盘数 4 局', l1: '总盘数', l2: '4 局' },
    { id: 'T_5',   kind: 'total', games: 5, tpl: '总盘数 5 局', l1: '总盘数', l2: '5 局' }
  ]
};

/* 赛制文案 */
const FORMAT_LABEL = { 1: '一球定胜', 3: '三局两胜', 5: '五局三胜' };
const FORMAT_SHORT = { 1: 'BO1', 3: 'BO3', 5: 'BO5' };
