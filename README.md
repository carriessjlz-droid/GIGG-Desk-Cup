# DESK CUP · 多人版部署说明

离线单机版（根目录 `index.html`）保持不变。这个 `online/` 目录是**联网版**：
20 个人各自用账号登录、各自下注；管理员有独立后台，可以代任何人下注、看所有人注单。

技术栈：**Supabase**（Postgres + 登录）+ **Vercel**（静态站 + Serverless 函数）。
两者免费额度对 20 人、一场赛事完全够用，**不需要绑卡、不需要付费**。

---

## 一、三个入口

| 地址 | 谁用 | 能做什么 |
| --- | --- | --- |
| `/` | 20 个参赛者 | 看板、下注（只能给自己下）、冠军盘、我的注单、赛程、结算、积分榜 |
| `/admin` | 管理员 | 以上全部 + 代任何人下注、设对阵、开盘/封盘、录赛果、删注单、调分、改设置、重置密码 |
| `/board` | 投屏 / 大屏 | 纯只读，没有下注台，每 2.5 秒自动刷新 |

> `/admin` 只有 `role = admin` 的账号能进，普通账号打开会被自动送回 `/`。

---

## 二、一次性部署（约 20 分钟）

### 1. 建 Supabase 项目

1. 打开 <https://supabase.com>，用 GitHub 或邮箱注册，点 **New project**。
2. Region 选 **Southeast Asia (Singapore)**（离香港最近）。
3. 建好后进 **Project Settings → API**，抄下三样东西：
   - `Project URL`（形如 `https://abcd1234.supabase.co`）
   - `anon public` key
   - `service_role` secret key（⚠️ 这个只填到 Vercel 环境变量里，别写进任何前端文件）

### 2. 建表 + 灌初始数据

进 **SQL Editor**，按顺序把这两个文件整段粘贴执行：

1. `sql/schema.sql` —— 建 6 张表，全部开启 RLS 且不给任何策略（浏览器端直连读不到任何数据）
2. `sql/seed.sql` —— 20 名参赛者（带登录账号）+ 19 场赛程

执行完可以在 **Table Editor** 里看到 `players` 有 20 行、`matches` 有 19 行。

### 3. 部署到 Vercel

1. 打开 <https://vercel.com>，注册后用 **Add New → Project** 导入这个仓库。
2. **Root Directory 选 `online`**（很重要，别选仓库根目录）。
3. Framework Preset 选 **Other**，Build Command 留空。
4. 展开 **Environment Variables**，照 `.env.example` 填 6 个变量：

   | 变量 | 值 |
   | --- | --- |
   | `SUPABASE_URL` | 你的 Project URL |
   | `SUPABASE_ANON_KEY` | anon public key |
   | `SUPABASE_SERVICE_ROLE_KEY` | service_role secret key |
   | `LOGIN_EMAIL_DOMAIN` | `desk-cup.local`（默认值，可不动） |
   | `DEFAULT_PASSWORD` | 自己定一个初始密码，比如 `kickoff2026` |
   | `SETUP_TOKEN` | 随便一串长随机字符，比如 `k7Qm2xR9-tSetup-2026` |

5. 点 **Deploy**，等 30 秒拿到域名，形如 `https://desk-cup-xxxx.vercel.app`。

### 4. 初始化 20 个账号（只做一次）

在浏览器里打开 <https://你的域名/api/setup> 会被拒绝（只收 POST），用下面任一方式触发：

**方式 A：命令行（推荐）**

```bash
curl -X POST https://你的域名/api/setup \
  -H "content-type: application/json" \
  -H "x-setup-token: 你填的 SETUP_TOKEN" \
  -d "{\"promote\":\"shawn\"}"
```

`promote` 填你自己的账号名，会把这个账号设成管理员。返回的 JSON 里 `report` 会列出 20 个人的建号结果，全是 `ok: true` 就成功了。

**方式 B：浏览器控制台** —— 打开任意页面，F12 → Console：

```js
fetch('/api/setup', {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-setup-token': '你填的 SETUP_TOKEN' },
  body: JSON.stringify({ promote: 'shawn' })
}).then(r => r.json()).then(console.log);
```

> 这一步做三件事：给每个有 `username` 的人建 Supabase Auth 账号、绑到 `players.auth_id`、把人设成管理员。
> **幂等**：重复跑不会重复建号，只会补绑漏掉的。

### 5. 登录试一下

打开域名，用 `shawn` + `DEFAULT_PASSWORD` 登录 → 会强制你设新密码 → 进 `/admin` 确认能看到全部功能。

---

## 三、账号怎么发给 20 个人

登录邮箱是 `账号名@desk-cup.local` 这种内部格式，域名不存在也收不到信，**不需要真邮箱**。
每个人只要知道两件事：**账号名** + **初始密码**。

账号名在 `seed.sql` 里已经按人名定好了（`shawn`、`linjing`、`bradley`… 见 `players.username`）。
要改账号名，直接改 `players.username`，再跑一次 `/api/setup` 给新账号建号。

**忘记密码**：管理员进 `/admin` → 设置 → 账号 → 点对应人的「重置密码」，
密码回到 `DEFAULT_PASSWORD`，下次登录强制改。**全程不需要动 Supabase 后台。**

---

## 四、日常怎么用

1. **开场前**：管理员进 `/admin` → 赛程 → 批量导入对阵（Excel 列 A 场次 / B 选手 A / C 选手 B）。
2. **开盘**：看板页点「开始下注」，20 人各自在 `/` 上选盘口、填金额、确认。
3. **封盘**：倒计时归零自动封盘（管理员那台机器负责写库），也可以手动点「封盘」。
   封盘后服务端会拒绝一切下注请求，不只是界面上灰掉。

   > **有人临时离场怎么办**：盘口页比分牌下方有一条「本轮 x/y」进度条，直接点后面任一场次就能跳过去先打；
   > 被跳过的场次会在本轮其它场都打完后自动切回来补齐。
   > 如果那个人彻底不来了，点进度条最右侧的「下一轮 ›」直接推进（会提示本轮还剩几场没打）。
   > 也可以在「赛程」页点场次编号随时切换当前场次。

4. **录赛果**：`/admin` → 录赛果 → 选终局局分 → 战力自动更新、注单自动派彩。
5. **投屏**：把 `/board` 全屏投出来，别人下注 2~3 秒内就会出现在大屏上。

---

## 五、免费额度够不够

| 项目 | 免费额度 | 20 人一场赛事的实际用量 |
| --- | --- | --- |
| Supabase 数据库 | 500 MB | 20 人 × 几百注 ≈ 几百 KB |
| Supabase 出网 | 5 GB / 月 | 已做 gzip（JSON 压缩约 10 倍）+ 900ms 服务端缓存 |
| Vercel 函数 | 100 万次 / 月 | 20 人 × 2.5 秒轮询 ≈ 3 万次 / 小时 |
| Vercel 带宽 | 100 GB / 月 | 页面本身只有几百 KB |

一句话：**一场赛事（6 小时左右）连免费额度的零头都用不到**。
轮询间隔在 `store.js` 里可以调（管理员页 2 秒、玩家页 2.5 秒），嫌费流量就改大。

> ⚠️ **登录频率**：Supabase 默认限制同一 IP 每 5 分钟 30 次登录。
> 如果 20 个人同时在场馆同一个 Wi-Fi 下扎堆登录，可能撞上限。
> 解决：Supabase → **Authentication → Rate Limits** 把 email 登录上限调高（免费版可调）。

---

## 六、安全设计（为什么不怕被人扒数据）

1. **数据库层**：6 张表全部 `enable row level security`，且**一条策略都不建**，
   再 `revoke all ... from anon, authenticated`。拿 anon key 直连 Supabase 也读不到任何一行。
2. **接口层**：所有读写都走 `/api/*`，函数在服务端持 `service_role`。 `service_role` 只在 Vercel 环境变量里，永不下发浏览器。
3. **赔率不可信前端**：下注时服务端按当前战力现算赔率，前端传什么都会被忽略。
4. **封盘权威**：以 `matches.locks_at`（服务器时间）为准，倒计时到点后服务端直接拒绝下注，与界面状态无关。
5. **越权防护**：普通账号调管理接口一律 403；替自己以外的人下注一律 403；余额不足、不是 10 的倍数、买自己输，全部服务端拦。
6. **首登强制改密**：初始密码在 `user_metadata.must_change` 上打标，登录后不给改完不让进。

---

## 七、几点提醒

- **站名**：「世界杯 / World Cup」是 FIFA 的注册商标，公开站点用了会有商标风险。
  这版已经把标题改成中性的 **DESK CUP**（`public/*.html` 的 `<title>` 和 `app.js` 顶栏文案），想换别的名字自己改。
- **不要出现充值入口**：这套系统只有虚拟积分，**不能兑换、不能购买、不能提现**，
  这样它就只是内部娱乐的竞猜游戏，不涉及支付与博彩经营。
- **别公开分享链接给 20 人以外的人**：已经加了 `x-robots-tag: noindex`，搜索引擎不会收录；
  想再严一点，可以在 Vercel 开 Password Protection，或者把域名只发给内部群。
- **数据备份**：`/admin` → 设置 → 导出，可以随时把当前全部赛果与注单存成 JSON。

---

## 八、文件结构

```
online/
├── api/                     Vercel Serverless Functions（6 个）
│   ├── _lib/
│   │   ├── db.js            service_role 客户端 + 公开配置
│   │   ├── engine.js        Elo / 二项分布 / 盘口 / 冠军盘（与前端同算法）
│   │   ├── http.js          JSON + gzip 响应、鉴权、异常兜底
│   │   ├── repo.js          数据库 → 快照
│   │   └── snapshot.js      快照缓存 + 下发结构
│   ├── config.js            GET  登录前配置（url / anon key）
│   ├── state.js             GET  整场赛事快照
│   ├── bet.js               POST 当场下注
│   ├── champ.js             POST 冠军盘报价 / 下注
│   ├── admin.js             POST 管理员全部写操作
│   └── setup.js             POST 一次性初始化账号
├── public/
│   ├── index.html           玩家页
│   ├── admin.html           管理后台
│   ├── board.html           投屏页
│   └── assets/
│       ├── css/style.css
│       ├── flags/*.svg      22 面国旗
│       └── js/
│           ├── data.js      20 人 / 赛制 / 盘口定义（⚠️ 与 api/_lib/engine.js 同步）
│           ├── engine.js    战力 · 胜率 · 赔率
│           ├── cloud.js     Supabase 登录 + 接口调用（零依赖）
│           ├── store.js     云端 state + 全部动作
│           ├── auth.js      登录闸门 / 首登改密
│           ├── ui.js        弹层 / 选择器 / 音效
│           ├── xlsx.js      零依赖 Excel 读写
│           └── app.js       视图渲染
├── sql/
│   ├── schema.sql
│   └── seed.sql
├── .env.example
├── package.json
└── vercel.json
```

---

## 九、本地预览（可选）

```bash
cd online
npm i -g vercel      # 只需一次
cp .env.example .env.local   # 填上真实的值
vercel dev           # 打开 http://localhost:3000
```

`vercel dev` 会同时跑静态站和 `/api`，行为和线上一致。
