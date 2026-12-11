/* ============================================================
 * app.js（云端版）— 视图渲染与交互
 * ------------------------------------------------------------
 * 三种运行模式，同一份代码：
 *   body[data-mode="player"]  普通玩家：只能替自己下注，看不到管理按钮
 *   body[data-mode="admin"]   管理员：全部功能（含代下注、录赛果、改设置）
 *   body[data-mode="board"]   投屏：纯只读，隐藏下注台，自动跟随刷新
 * ============================================================ */

const App = (function () {
  const { esc, flag, fmtInt, fmtTime, pct } = UI;

  const MODE = (function () {
    const m = document.body.dataset.mode;
    return m === 'admin' ? 'admin' : m === 'board' ? 'board' : 'player';
  })();
  const IS_ADMIN = MODE === 'admin';
  const IS_BOARD = MODE === 'board';

  let view = 'board';
  const ui = { market: null, bettorId: null, settleId: null, simA: null, simB: null, simFormat: 3,
    champTeam: null, champQuote: null, champBettor: null };
  let bellFired = {};
  let lastSecond = -1;
  /* 开盘提示：谁按了「开始下注」，所有客户端弹一次「下注已开始」 */
  const kickAnnounced = new Set();
  let kickSeeded = false;
  let kickTimer = null;

  const $ = sel => document.querySelector(sel);
  const viewRoot = () => document.getElementById('view');

  /** 服务器时间：本机时钟不准也不会把倒计时算歪 */
  const nowMs = () => (typeof Cloud !== 'undefined' ? Cloud.now() : Date.now());

  /* ============================================================
   * 通用片段
   * ============================================================ */
  function teamShort(t) { return t ? t.name : '待定'; }

  function pillFor(m) { return UI.statusPill(m); }

  /* 盘口卡片：第一行对阵（人名 + 国旗），第二行买点，右侧大号金色赔率
   * 卡片下方直接挂这笔盘口的注单 */
  function marketCell(m, row, locked) {
    const def = Store.marketDefs(m).find(x => x.id === row.id);
    const tA = Store.team(m.a);
    const tB = Store.team(m.b);
    const A = teamShort(tA);
    const B = teamShort(tB);
    const sub = s => String(s || '').replace(/\{A\}/g, A).replace(/\{B\}/g, B);
    const l2 = def ? sub(def.l2 || '') : '';

    /* 这一格押的是哪一方：独赢盘看 side，比分盘看谁先到，总盘数不分边。
       用来给方块上色 —— A 方红、B 方蓝，和赛事看板左右两块同一个色系 */
    const side = !def ? '' : def.side ? def.side
      : (def.kind === 'score' ? (def.a > def.b ? 'A' : 'B') : '');

    /* 名字与国旗绑在一起：对阵型 A 用「名字+旗」、B 用「旗+名字」，向中间的 vs 靠拢 */
    const face = (t, name, order) => {
      if (!t) return `<span class="mk-t">${esc(name)}</span>`;
      return order === 'out'
        ? `<span class="mk-t">${flag(t)}${esc(name)}</span>`
        : `<span class="mk-t">${esc(name)}${flag(t)}</span>`;
    };
    const tpl = def ? (def.l1 || def.tpl) : row.id;
    const both = /\{A\}/.test(tpl) && /\{B\}/.test(tpl);
    /* 「vs」独立成 flex 项：名字过长时两侧各自省略，不会把 B 方整个截掉 */
    const l1 = tpl
      .replace(/\{A\}/g, face(tA, A, both ? 'in' : 'out'))
      .replace(/\{B\}/g, face(tB, B, 'out'))
      .replace(/ vs /g, '<span class="mk-vs">vs</span>');

    const sel = ui.market === row.id;
    const dead = row.odds <= 1;
    const banned = ui.bettorId ? Store.selfBetBlocked(m, row.id, ui.bettorId) : false;
    const mine = (m.bets || []).filter(b => b.marketId === row.id).sort((x, y) => x.ts - y.ts);
    const showProb = Store.state.settings.showProb;
    const canDel = IS_ADMIN && !locked;

    return `<div class="mkt-cell ${sel ? 'sel' : ''}" data-market="${row.id}">
      <button class="mkt ${sel ? 'sel' : ''} ${dead ? 'dead' : ''} ${banned ? 'banned' : ''} ${side ? 'is-' + side.toLowerCase() : ''} ${l2 ? '' : 'is-plain'}" data-act="pick-market" data-market="${row.id}"
        title="公平赔率 1:${row.fair.toFixed(2)} · 命中概率 ${pct(row.prob)}${banned ? ' · 参赛者不可买自己输' : ''}">
        <span class="mkt-l1">${l1}</span>
        <span class="mkt-l2">${esc(l2)}</span>
        <span class="mkt-foot">
          <span class="mkt-val"><span class="mv-k">赔率：</span><em>1</em><i>:</i><b>${row.odds}</b></span>
          ${showProb ? `<span class="mkt-prob">${pct(row.prob, 0)}</span>` : ''}
        </span>
        ${banned ? '<span class="mkt-ban">自家不可买</span>' : ''}
      </button>
      ${mine.length ? `<div class="mkt-bets">${mine.slice(0, 4).map(b => `<div class="mb-row">
        <span class="mb-name">${esc(Store.teamName(b.bettorId))}</span>
        <span class="mb-amt">${fmtInt(b.amount)}</span>
        ${canDel ? `<button class="mb-del" data-act="del-bet" data-match="${m.id}" data-bet="${b.id}" title="删除这笔注单">✕</button>` : ''}
      </div>`).join('')}${mine.length > 4 ? `<div class="mb-row mb-more"><span class="mb-name">还有 ${mine.length - 4} 笔</span></div>` : ''}</div>` : ''}
    </div>`;
  }

  /* 下注台：选中盘口 → 填人 + 金额 → 下注
     玩家模式下「下注人」固定是自己，不可改 */
  function betBar(m, board, canBet, bettor, bal, bets, stake) {
    const sel = board.find(r => r.id === ui.market) || null;
    const selBanned = !!(sel && bettor && Store.selfBetBlocked(m, sel.id, bettor.id));
    const label = sel ? Store.marketLabel(m, sel.id) : '未选择盘口';
    const dis = (canBet && !selBanned) ? '' : 'disabled';
    const why = selBanned ? '参赛者不能买自己输'
      : (!m.a || !m.b) ? '待设定对阵'
        : (m.status === 'done' ? '本场已结束' : '已封盘');
    const me = bettor ? `${flag(bettor)}<span class="pb-name">${esc(bettor.name)}</span><span class="pb-bal">余额 ${fmtInt(bal[bettor.id] || 0)}</span>`
      : '<span class="pb-ph">点击选择</span><span class="pb-bal">' + (Store.state.teams.length || 0) + ' 人</span>';
    return `<div class="bet-bar">
      <div class="bb-head">
        <span class="t">下注台</span>
        <span class="hint">${selBanned ? '这笔盘口是自家的输盘，换一个' : (canBet ? '选中盘口后填下注人与金额' : why)}</span>
        <span class="sec-r">${bets.length} 笔 · 共 ${fmtInt(stake)} 筹码</span>
      </div>
      <form class="bb-form" data-form="bet" autocomplete="off">
        <div class="bb-cell bb-personcell">
          <label>下注人</label>
          ${IS_ADMIN
        ? `<button type="button" class="person-btn ${bettor ? '' : 'is-empty'}" data-act="pick-bettor" ${dis}>${me}</button>`
        : `<div class="person-btn is-fixed">${me}</div>`}
        </div>
        <div class="bb-cell bb-mktcell">
          <label>已选盘口</label>
          <div class="bb-mktbox ${sel && sel.odds > 1 && !selBanned ? '' : 'dead'} ${selBanned ? 'banned' : ''}">
            <span class="bb-mktname" data-bb-label>${esc(label)}</span>
            <span class="bb-mktodds" data-bb-odds>${sel ? '1:' + sel.odds : ''}</span>
          </div>
        </div>
        <div class="bb-cell bb-amtcell">
          <label>金额</label>
          <div class="amount-row">
            <input name="amount" type="number" min="${Store.MIN_BET}" step="${Store.BET_STEP}" inputmode="numeric" placeholder="${Store.BET_STEP} 的倍数" ${dis}>
            <span class="unit">分</span>
          </div>
        </div>
        <div class="bb-cell bb-quickcell">
          <label>快捷</label>
          <div class="quick-row">
            ${[10, 20, 50, 100, 200].map(v => `<button type="button" class="q" data-act="amount" data-val="${v}" ${dis}>${v}</button>`).join('')}
            <button type="button" class="q" data-act="amount" data-val="all" ${dis}>全下</button>
          </div>
        </div>
        <div class="bb-cell bb-gocell">
          <label>&nbsp;</label>
          <button class="btn primary" type="submit" ${dis}>${canBet ? '确认下注' : why}</button>
        </div>
      </form>
    </div>`;
  }

  /* 冠军盘：选队伍 → 报价 → 填人+金额 → 下注。
     结算：押注队伍一被淘汰立刻判负，全集结束后冠军注单按锁定赔率派彩 */
  function champPanel() {
    const fs = Store.futuresState();
    const bets = (Store.state.futures.bets || []).slice().sort((x, y) => y.ts - x.ts);
    const stake = bets.reduce((s, b) => s + b.amount, 0);
    const alive = Store.aliveTeams().length;
    const t = ui.champTeam ? Store.team(ui.champTeam) : null;
    const dead = !!(t && Store.isEliminated(t.id));
    const q = ui.champQuote;
    const fresh = !!(q && t && q.teamId === t.id);
    const bettor = ui.champBettor ? Store.team(ui.champBettor) : null;
    const bal = bettor ? (Store.balances()[bettor.id] || 0) : 0;
    const canBet = !fs.finished && !!t && !dead && fresh;
    const why = fs.finished ? '全集赛程已结束，冠军盘已按决赛胜者结算'
      : dead ? `${t.name} 已被淘汰，止步上一轮`
        : (t && !fresh) ? '队伍已变更，请重新报价'
          : '';

    const rows = bets.map(b => {
      const bt = Store.team(b.teamId);
      const who = Store.team(b.bettorId);
      // 逐笔判断：押注队伍被淘汰即时判负，全集结束再按冠军派彩
      const st = Store.futuresStatus(b.teamId);
      const cls = st.settled ? (st.win ? 'is-win' : 'is-lose') : '';
      const pay = st.win ? Math.round(b.amount * b.odds) : 0;
      return `<div class="cl-row ${cls}" title="${esc(st.why)}">
        <span class="cl-who">${esc(who ? who.name : '—')}</span>
        <span class="cl-team">${bt ? flag(bt) : ''}${esc(bt ? bt.name : '—')}</span>
        <span class="cl-odds">1:${b.odds}</span>
        <span class="cl-amt">${fmtInt(b.amount)}</span>
        <span class="cl-tag">${st.tag}${pay ? ` +${fmtInt(pay)}` : ''}</span>
        ${(st.settled || !IS_ADMIN) ? '' : `<button class="cl-del" data-act="del-futures" data-id="${b.id}" title="删除这笔注单">✕</button>`}
      </div>`;
    }).join('');

    const bettorBox = IS_ADMIN
      ? `<button type="button" class="person-btn ${bettor ? '' : 'is-empty'}" data-act="champ-bettor" ${fs.finished ? 'disabled' : ''}>
           ${bettor
        ? `${flag(bettor)}<span class="pb-name">${esc(bettor.name)}</span><span class="pb-bal">${fmtInt(bal)}</span>`
        : '<span class="pb-ph">点击选择</span><span class="pb-bal">' + (Store.state.teams.length || 0) + ' 人</span>'}
         </button>`
      : `<div class="person-btn is-fixed">${bettor
        ? `${flag(bettor)}<span class="pb-name">${esc(bettor.name)}</span><span class="pb-bal">${fmtInt(bal)}</span>`
        : '<span class="pb-ph">—</span>'}</div>`;

    return `<section class="card champ-card">
      <div class="sec-h">
        <span class="t">冠军盘</span>
        <span class="hint">押注队伍被淘汰即刻结算 · 仍在场 ${alive} 人</span>
        <span class="sec-r">${bets.length} 笔 · 共 ${fmtInt(stake)} 分${fs.pending && fs.settled ? ` · 已结 ${fs.settled}` : ''}</span>
      </div>
      <div class="champ-body">
        <form class="champ-form" data-form="champ" autocomplete="off">
          <div class="cf-cell cf-bettor">
            <label>下注人</label>
            ${bettorBox}
          </div>
          <div class="cf-cell cf-pick">
            <label>队伍 / 人名</label>
            <button type="button" class="person-btn ${t ? '' : 'is-empty'}" data-act="champ-pick">
              ${t
        ? `${flag(t)}<span class="pb-name">${esc(t.name)}</span><span class="pb-bal">${esc(t.country)}</span>`
        : '<span class="pb-ph">选择队伍</span><span class="pb-bal">' + (Store.state.teams.length || 0) + ' 人</span>'}
            </button>
          </div>
          <div class="cf-cell cf-quote">
            <label>报价</label>
            <div class="cq-box">
              <button type="button" class="btn ghost sm" data-act="champ-quote" ${!t || dead || fs.finished ? 'disabled' : ''}>报价</button>
              <span class="cq-val ${fresh ? '' : 'is-empty'}">${fresh
        ? `1:<b>${q.odds}</b><small>${pct(q.prob, 0)}</small>`
        : '—'}</span>
            </div>
          </div>
          <div class="cf-cell cf-amt">
            <label>金额</label>
            <div class="amount-row">
              <input name="champ-amount" type="number" min="${Store.MIN_BET}" step="${Store.BET_STEP}" inputmode="numeric" placeholder="${Store.BET_STEP} 的倍数" ${fs.finished ? 'disabled' : ''}>
              <span class="unit">分</span>
            </div>
          </div>
          <div class="cf-cell cf-quick">
            <label>快捷</label>
            <div class="quick-row">
              ${[10, 20, 50, 100, 200].map(v => `<button type="button" class="q" data-act="champ-amount" data-val="${v}" ${fs.finished ? 'disabled' : ''}>${v}</button>`).join('')}
              <button type="button" class="q" data-act="champ-amount" data-val="all" ${fs.finished ? 'disabled' : ''}>全下</button>
            </div>
          </div>
          <div class="cf-cell cf-go">
            <label>&nbsp;</label>
            <button class="btn primary sm" type="button" data-act="champ-bet" ${canBet ? '' : 'disabled'}>下注</button>
          </div>
        </form>
        ${why ? `<div class="champ-why">${why}</div>` : ''}
        <div class="champ-list">
          ${rows || '<div class="cl-empty">还没有冠军盘注单 · 报价后即可下注</div>'}
        </div>
      </div>
    </section>`;
  }


  /* 右栏：最近赛果 */
  function recentPanel(cur, list, doneCount, total) {
    const allBets = Store.state.matches.reduce((s, m) => s + (m.bets || []).length, 0);
    const allStake = Store.state.matches.reduce((s, m) => s + (m.bets || []).reduce((x, b) => x + b.amount, 0), 0);
    return `<section class="card recent-panel">
      <div class="sec-h">
        <span class="t">最近赛果</span>
        <span class="sec-r">${doneCount} / ${total} 已完赛</span>
      </div>
      ${list.length ? `<div class="rp-list">
        ${list.map(x => {
      const tA = Store.team(x.a), tB = Store.team(x.b);
      const wA = x.result.a > x.result.b;
      return `<button class="rp-item ${x.id === cur.id ? 'cur' : ''}" data-act="settle-match" data-match="${x.id}" title="查看 ${x.id} 结算">
          <span class="rp-id">${x.id}</span>
          <span class="rp-a ${wA ? 'w' : ''}"><span class="rp-n">${esc(tA.name)}</span>${flag(tA)}</span>
          <span class="rp-s">${x.result.a}<i>:</i>${x.result.b}</span>
          <span class="rp-b ${wA ? '' : 'w'}">${flag(tB)}<span class="rp-n">${esc(tB.name)}</span></span>
        </button>`;
    }).join('')}
      </div>` : `<div class="empty small"><p>还没有完赛记录</p><small>录入赛果后自动出现在这里</small></div>`}
      <div class="rp-foot">
        <span>累计注单 <b>${allBets}</b></span>
        <span>累计投注 <b>${fmtInt(allStake)}</b></span>
      </div>
    </section>`;
  }

  /* 右栏 2：全员积分榜（只显示人名与积分） */
  function pointsPanel() {
    const L = Store.ledger();
    const rows = Store.state.teams
      .map(t => ({ t, bal: (L[t.id] || {}).balance || 0 }))
      .sort((a, b) => b.bal - a.bal);
    const total = rows.reduce((s, r) => s + r.bal, 0);
    return `<section class="card live-points">
      <div class="sec-h">
        <span class="t">积分榜</span>
        <span class="sec-r">${rows.length} 人</span>
      </div>
      <div class="lp-list">
        ${rows.map((r, i) => `<button class="lp-row ${i < 3 ? 'top' + (i + 1) : ''}" data-act="goto" data-view="points" title="查看积分榜详情">
          <span class="lp-rk">${i + 1}</span>
          <span class="lp-name">${esc(r.t.name)}</span>
          <span class="lp-pt">${fmtInt(r.bal)}</span>
        </button>`).join('')}
      </div>
      <div class="lp-foot"><span>总积分</span><b>${fmtInt(total)}</b></div>
    </section>`;
  }

  function teamTab(m, side) {
    const id = side === 'a' ? m.a : m.b;
    const t = id ? Store.team(id) : null;
    const other = side === 'a' ? m.b : m.a;
    const canPick = IS_ADMIN && m.status !== 'done';
    if (!t) {
      if (!canPick) return `<div class="tab tab-empty"><span>待定</span></div>`;
      return `<button class="tab tab-add" data-act="pick-side" data-match="${m.id}" data-side="${side}">
        <span class="tab-plus">＋</span>
        <span class="tab-add-txt">选择球队</span>
      </button>`;
    }
    const st = Store.stats(t.id);
    const out = Store.eliminated(t.id);
    const winner = m.status === 'done' && m.result &&
      ((side === 'a' && m.result.a > m.result.b) || (side === 'b' && m.result.b > m.result.a));
    const tag = canPick ? 'button' : 'div';
    const attrs = canPick ? `data-act="pick-side" data-match="${m.id}" data-side="${side}" title="点击更换球队"` : '';
    return `<${tag} class="tab side-${side} ${winner ? 'win' : ''} ${out && m.status === 'done' ? 'lose' : ''}" ${attrs}>
      <span class="tab-flag">${flag(t)}</span>
      <span class="tab-name">${esc(t.name)}</span>
      <span class="tab-country"><b>${esc(t.country)}</b><em>${t.code}</em></span>
      <span class="tab-meta">
        <span class="m-rate">战力 ${fmtInt(t.rating)}</span>
        <span class="m-sep"></span>
        <span>${st.wins}胜${st.losses}负</span>
      </span>
      ${winner ? '<span class="tab-ribbon">WIN</span>' : ''}
      ${out && m.status !== 'done' ? '<span class="tab-out">已淘汰</span>' : ''}
    </${tag}>`;
  }

  function timerCenter(m) {
    const running = m.timer.running;
    let rem = m.timer.remaining;
    if (running && m.timer.endsAt) rem = Math.max(0, (m.timer.endsAt - nowMs()) / 1000);
    const dur = m.timer.duration || 1;
    const ratio = Math.max(0, Math.min(1, rem / dur));

    if (m.status === 'done') {
      return `<div class="center center-done">
        <div class="final-score"><span class="${m.result.a > m.result.b ? 'w' : ''}">${m.result.a}</span><i>:</i><span class="${m.result.b > m.result.a ? 'w' : ''}">${m.result.b}</span></div>
        <div class="final-tag">FINAL · ${m.id}</div>
        ${IS_ADMIN ? `<div class="ctl-row">
          <button class="btn tiny ghost" data-act="open-result" data-match="${m.id}">修改赛果</button>
          <button class="btn tiny gold" data-act="settle-match" data-match="${m.id}">结算</button>
        </div>` : ''}
      </div>`;
    }

    const label = m.status === 'betting' ? (running ? '下注倒计时' : '已暂停') : m.status === 'locked' ? '已封盘' : '待开盘';
    const controls = IS_ADMIN
      ? (m.status === 'locked'
        ? `<button class="btn primary sm" data-act="open-result" data-match="${m.id}">录入赛果</button>
         <button class="btn tiny ghost" data-act="reopen" data-match="${m.id}">重开</button>`
        : `<button class="btn ${m.status === 'betting' && running ? 'ghost' : 'primary'} sm" data-act="${m.status === 'betting' && running ? 'pause' : 'start'}" data-match="${m.id}" ${m.a && m.b ? '' : 'disabled'}>${m.status === 'betting' && running ? '暂停' : (m.timer.remaining < m.timer.duration ? '继续' : '开始下注')}</button>
         <button class="btn tiny ghost" data-act="add30" data-match="${m.id}">+30s</button>
         <button class="btn tiny ghost" data-act="lock" data-match="${m.id}" ${m.a && m.b ? '' : 'disabled'}>封盘</button>`)
      : '';

    return `<div class="center">
      <div class="timer-label ${running ? 'live' : ''}">${label}</div>
      <div class="timer ${running && rem <= 10 ? 'warn' : ''} ${m.status === 'locked' ? 'locked' : ''}" data-timer>${m.status === 'locked' ? '00:00' : fmtTime(rem)}</div>
      <div class="progress"><i data-progress style="width:${(m.status === 'locked' ? 0 : ratio * 100).toFixed(1)}%"></i></div>
      ${controls ? `<div class="ctl-row">${controls}</div>` : ''}
      ${IS_ADMIN ? `<label class="dur-edit">倒计时 <input type="number" min="5" max="3600" step="5" value="${m.timer.duration}" data-act="duration" data-match="${m.id}"> 秒</label>` : ''}
    </div>`;
  }

  /* ============================================================
   * 盘口
   * ============================================================ */
  const mNum = x => Number(String(x.id).slice(1)) || 0;

  /* 轮次进度条：默认按顺序走，谁临时离场就直接点后面的场次跳过去 */
  function stageStrip(m) {
    const same = Store.state.matches
      .filter(x => x.stage === m.stage)
      .sort((a, b) => mNum(a) - mNum(b));
    const doneN = same.filter(x => x.status === 'done').length;
    const left = same.length - doneN;
    const chips = same.map(x => {
      const isDone = x.status === 'done';
      const cur = x.id === m.id;
      const half = !isDone && (x.a || x.b);
      const cls = `ss-chip${isDone ? ' done' : ''}${cur ? ' cur' : ''}${half ? ' half' : ''}`;
      const label = x.id.replace(/^S/, '');
      const tip = isDone ? `${x.id} 已结束` : `${x.id}${x.a && x.b ? '' : ' 对手未定'}`;
      return IS_ADMIN
        ? `<button class="${cls}" data-act="set-active" data-match="${x.id}" title="${tip}">${label}</button>`
        : `<span class="${cls}" title="${tip}">${label}</span>`;
    }).join('');

    /* 本轮还有人没打完，但确实等不了（人走了）→ 允许直接推进到下一轮 */
    const nextStage = STAGE_ORDER[STAGE_ORDER.indexOf(m.stage) + 1];
    let jump = '';
    if (IS_ADMIN && nextStage) {
      const tgt = Store.state.matches
        .filter(x => x.stage === nextStage && x.status !== 'done')
        .sort((a, b) => mNum(a) - mNum(b))[0];
      if (tgt) {
        jump = `<button class="ss-chip ss-next" data-act="next-stage" data-match="${tgt.id}" data-left="${left}"
          title="跳到${STAGES[nextStage].label}">${STAGES[nextStage].short} ›</button>`;
      }
    }

    return `<div class="ss-bar">
      <span class="ss-label">本轮 <b>${doneN}</b>/${same.length}</span>
      <div class="ss-chips">${chips}</div>
      ${jump}
    </div>`;
  }

  function renderBoard() {
    const m = Store.activeMatch();
    const board = Store.boardOf(m);
    if (!board.find(x => x.id === ui.market)) ui.market = board.length ? board[0].id : null;
    // 选中的是「自家的输盘」时，自动挪到第一个可买的盘口
    if (ui.bettorId && ui.market && Store.selfBetBlocked(m, ui.market, ui.bettorId)) {
      const alt = board.find(r => !Store.selfBetBlocked(m, r.id, ui.bettorId));
      if (alt) ui.market = alt.id;
    }
    const bets = (m.bets || []).slice().sort((x, y) => y.ts - x.ts);
    const stake = bets.reduce((s, b) => s + b.amount, 0);
    const bal = Store.balances();
    const A = m.a ? Store.team(m.a) : null;
    const B = m.b ? Store.team(m.b) : null;
    const locked = m.status === 'locked' || m.status === 'done';
    const canBet = !locked && m.a && m.b;

    const sameStage = Store.state.matches.filter(x => x.stage === m.stage);
    const sTotal = sameStage.length;
    const sIdx = sameStage.findIndex(x => x.id === m.id) + 1;

    /* 最近赛果（右栏，纵向） */
    const doneAll = Store.state.matches.filter(x => x.status === 'done' && x.result);
    const recent = doneAll.slice()
      .sort((x, y) => (y.finishedAt || 0) - (x.finishedAt || 0)).slice(0, 12);

    const bettor = ui.bettorId ? Store.team(ui.bettorId) : null;

    return `<div class="board">
      <div class="col-main">

        <section class="card match-card">
          <div class="match-top">
            <div class="match-left">
              <span class="sid">${m.id}</span>
              <span class="stage-name">${STAGES[m.stage].label}</span>
              ${UI.formatBadge(m.format)}
              <span class="stage-desc">${STAGES[m.stage].desc}</span>
            </div>
            <div class="match-right">
              ${pillFor(m)}
              ${IS_ADMIN ? `<span class="step-group">
                <button data-act="step-match" data-dir="-1" title="上一场" ${sIdx <= 1 ? 'disabled' : ''}>‹</button>
                <button data-act="step-match" data-dir="1" title="下一场" ${sIdx >= sTotal ? 'disabled' : ''}>›</button>
              </span>` : ''}
              <span class="m-idx">${STAGES[m.stage].short} 第 ${sIdx} / ${sTotal} 场</span>
            </div>
          </div>

          <div class="scoreboard">
            ${teamTab(m, 'a')}
            ${timerCenter(m)}
            ${teamTab(m, 'b')}
          </div>
          ${MODE === 'board' ? '' : stageStrip(m)}
        </section>

        <section class="card markets-card">
          <div class="sec-h">
            <span class="t">当场盘口</span>
            <span class="hint">${m.format === 1 ? '一球定胜负 · 独赢' : FORMAT_LABEL[m.format] + ' · ' + board.length + ' 个盘口'}</span>
          </div>
          ${board.length
        ? `<div class="mkt-grid" data-cols="${board.length === 13 ? 5 : Math.min(board.length, 6)}">${board.map(r => marketCell(m, r, locked)).join('')}</div>`
        : `<div class="mkt-placeholder">设定对阵双方后自动生成盘口与赔率</div>`}
          ${betBar(m, board, canBet, bettor, bal, bets, stake)}
        </section>

        ${champPanel()}

        <section class="card rank-strip">
          <div class="sec-h">
            <span class="t">战力榜</span>
            <span class="hint">由场上赛果实时推算</span>
            <span class="sec-r">TOP 8 / ${Store.state.teams.length}</span>
          </div>
          <div class="rs-grid">
            ${Store.state.teams.slice().sort((x, y) => y.rating - x.rating).slice(0, 8).map((t, i) => {
          const st = Store.stats(t.id);
          return `<button class="rs-team" data-act="goto" data-view="power">
                <span class="rt-rank ${i === 0 ? 'g' : ''}">${i + 1}</span>
                ${flag(t)}
                <span class="rt-name">${esc(t.name)}<small>${esc(t.country)} · ${st.wins}胜${st.losses}负</small></span>
                <span class="rt-rate">${fmtInt(t.rating)}</span>
              </button>`;
        }).join('')}
          </div>
        </section>
      </div>

      <aside class="col-side">
        ${recentPanel(m, recent, doneAll.length, Store.state.matches.length)}
      </aside>
      <aside class="col-side col-side-2">
        ${pointsPanel()}
      </aside>
    </div>`;
  }

  /* ============================================================
   * 赛程
   * ============================================================ */
  function fixtureRow(m) {
    const tA = m.a ? Store.team(m.a) : null;
    const tB = m.b ? Store.team(m.b) : null;
    const active = m.id === Store.state.activeMatchId;
    const res = m.result ? `${m.result.a}:${m.result.b}` : '';
    const wA = m.result && m.result.a > m.result.b;
    const wB = m.result && m.result.b > m.result.a;
    const cell = (t, side, w) => {
      const inner = t ? `${flag(t)}<span>${esc(t.name)}</span>` : '<span>＋ 选择</span>';
      if (!IS_ADMIN) {
        return `<div class="fx-team ${t ? '' : 'empty'} ${w ? 'win' : ''}">${t ? `${flag(t)}<span>${esc(t.name)}</span>` : '<span>待定</span>'}</div>`;
      }
      return `<button class="fx-team ${t ? '' : 'empty'} ${w ? 'win' : ''}" data-act="pick-side" data-match="${m.id}" data-side="${side}">${inner}</button>`;
    };
    return `<div class="fx-row ${active ? 'active' : ''}">
      ${IS_ADMIN
        ? `<button class="fx-id" data-act="set-active" data-match="${m.id}" title="设为当前场次">${m.id}</button>`
        : `<span class="fx-id is-static">${m.id}</span>`}
      ${UI.formatBadge(m.format)}
      ${cell(tA, 'a', wA)}
      <span class="fx-vs">VS</span>
      ${cell(tB, 'b', wB)}
      <span class="fx-res">${res}</span>
      <span class="fx-status">${pillFor(m)}</span>
      <span class="fx-acts">
        ${IS_ADMIN ? (m.status === 'done'
        ? `<button class="btn tiny ghost" data-act="open-result" data-match="${m.id}">改赛果</button>`
        : `<button class="btn tiny ghost" data-act="open-result" data-match="${m.id}" ${m.a && m.b ? '' : 'disabled'}>录赛果</button>`) : ''}
        ${IS_ADMIN && m.status !== 'idle' ? `<button class="btn tiny ghost" data-act="reset-match" data-match="${m.id}">重置</button>` : ''}
      </span>
    </div>`;
  }

  function renderFixtures() {
    const groups = STAGE_ORDER.map(key => {
      const ms = Store.state.matches.filter(m => m.stage === key);
      const done = ms.filter(m => m.status === 'done').length;
      const filled = ms.reduce((s, m) => s + (m.a ? 1 : 0) + (m.b ? 1 : 0), 0);
      return `<section class="card stage-card">
        <div class="sec-h">
          <span class="stage-tag">${STAGES[key].tag}</span>
          <span class="t">${STAGES[key].label}</span>
          <span class="hint">${STAGES[key].desc} · 同轮不可重复出场</span>
          <span class="sec-r">已排 ${filled}/${ms.length * 2} 人 · ${done}/${ms.length} 完成</span>
        </div>
        <div class="fx-rows">${ms.map(fixtureRow).join('')}</div>
      </section>`;
    }).join('');

    return `<div class="page">
      <div class="page-head">
        <div>
          <h1>赛程与对阵</h1>
          <p>19 场赛事 · 首轮 10 场 → 抢位 2 场 → 八强 4 场 → 半决赛 2 场 → 决赛 1 场${IS_ADMIN ? ' · 点左侧场次编号可切换当前场次' : ''}</p>
        </div>
        <div class="page-acts">
          ${IS_ADMIN ? '<button class="btn ghost" data-act="bulk">批量导入对阵</button>' : ''}
          <button class="btn ghost" data-act="expand-bracket">对阵总览</button>
        </div>
      </div>
      <div class="stage-groups">${groups}</div>
    </div>`;
  }

  /* ============================================================
   * 结算
   * ============================================================ */
  function renderSettle() {
    const done = Store.state.matches.filter(m => m.status === 'done' && m.result);
    if (!done.length) {
      return `<div class="page"><div class="page-head"><div><h1>结算中心</h1><p>录入赛果后自动生成结算单</p></div></div>
        <div class="card pad">${UI.emptyState('还没有已结束的比赛', '在「赛程」中录入赛果，即可一键生成派彩明细')}</div></div>`;
    }
    const id = ui.settleId && done.find(m => m.id === ui.settleId) ? ui.settleId : done[done.length - 1].id;
    const m = Store.match(id);
    const s = Engine.settle(m, Store.teamName);
    const A = Store.team(m.a), B = Store.team(m.b);
    const winner = m.result.a > m.result.b ? A : B;
    const bal = Store.balances();

    const rows = s.rows.slice().sort((x, y) => (y.win - x.win) || (y.amount - x.amount));

    return `<div class="page">
      <div class="page-head">
        <div><h1>结算中心</h1><p>赛果确定后，按下注时锁定的赔率自动派彩</p></div>
        <div class="page-acts">
          <button class="btn ghost" data-act="copy-settle" data-match="${m.id}">复制结算单</button>
          <button class="btn ghost" data-act="export-csv" data-match="${m.id}">导出 CSV</button>
        </div>
      </div>

      <div class="settle-tabs">
        ${done.map(x => `<button class="stab ${x.id === m.id ? 'on' : ''}" data-act="settle-match" data-match="${x.id}">${x.id}</button>`).join('')}
      </div>

      <section class="card settle-hero">
        <div class="sh-teams">
          <div class="sh-team ${m.result.a > m.result.b ? 'w' : ''}">
            ${flag(A)}<div><b>${esc(A.name)}</b><small>${esc(A.country)}</small></div>
          </div>
          <div class="sh-score">${m.result.a}<i>:</i>${m.result.b}</div>
          <div class="sh-team right ${m.result.b > m.result.a ? 'w' : ''}">
            <div><b>${esc(B.name)}</b><small>${esc(B.country)}</small></div>${flag(B)}
          </div>
        </div>
        <div class="sh-win">${esc(winner.name)} 胜 · ${FORMAT_LABEL[m.format]} · 命中盘口：${s.winningMarkets.map(x => Store.marketLabel(m, x)).join('、') || '无'}</div>
      </section>

      <div class="stat-grid">
        <div class="stat"><span>总投注</span><b>${fmtInt(s.stake)}</b></div>
        <div class="stat"><span>派彩总额</span><b class="gold">${fmtInt(s.payout)}</b></div>
        <div class="stat"><span>笔数 / 中奖</span><b>${s.rows.length} / ${s.hits}</b></div>
        <div class="stat"><span>玩家总盈亏</span><b class="${s.net > 0 ? 'pos' : s.net < 0 ? 'neg' : ''}">${s.net > 0 ? '+' : ''}${fmtInt(s.net)}</b></div>
      </div>

      <div class="two-col">
        <section class="card">
          <div class="sec-h"><span class="t">注单明细</span><span class="sec-r">${s.rows.length} 笔</span></div>
          ${s.rows.length ? `<div class="table-wrap"><table class="tbl">
            <thead><tr><th>下注人</th><th>盘口</th><th class="num">赔率</th><th class="num">金额</th><th class="mid">结果</th><th class="num">返还</th></tr></thead>
            <tbody>${rows.map(r => `<tr class="${r.win ? 'hit' : ''}">
              <td>${esc(r.bettorName)}</td>
              <td class="muted">${esc(Store.marketLabel(m, r.marketId))}</td>
              <td class="num">1:${r.odds}</td>
              <td class="num">${fmtInt(r.amount)}</td>
              <td class="mid">${r.win ? '<span class="tag tag-hit">中</span>' : '<span class="tag tag-miss">未中</span>'}</td>
              <td class="num strong">${r.win ? fmtInt(r.payout) : '—'}</td>
            </tr>`).join('')}</tbody>
          </table></div>` : `<div class="pad">${UI.emptyState('本场没有注单', '')}</div>`}
        </section>

        <section class="card">
          <div class="sec-h"><span class="t">按人汇总</span><span class="sec-r">派彩</span></div>
          ${s.people.length ? `<div class="person-list">
            ${s.people.map(p => `<div class="pl-row">
              <span class="pl-name">${esc(p.name)}</span>
              <span class="pl-sub">${p.count} 注 · 投 ${fmtInt(p.stake)}</span>
              <span class="pl-net ${p.net > 0 ? 'pos' : p.net < 0 ? 'neg' : ''}">${p.net > 0 ? '+' : ''}${fmtInt(p.net)}</span>
              <span class="pl-bal">余 ${fmtInt(bal[p.bettorId] || 0)}</span>
            </div>`).join('')}
          </div>` : `<div class="pad">${UI.emptyState('暂无结算数据', '')}</div>`}
        </section>
      </div>
    </div>`;
  }

  /* ============================================================
   * 战力榜
   * ============================================================ */
  function renderPower() {
    const teams = Store.state.teams.slice().sort((a, b) => b.rating - a.rating);
    const bal = Store.balances();
    const max = Math.max(...teams.map(t => t.rating));
    const min = Math.min(...teams.map(t => t.rating));
    const span = Math.max(40, max - min);
    const doneCount = Store.state.matches.filter(m => m.status === 'done').length;
    const totalBets = Store.state.matches.reduce((s, m) => s + m.bets.length, 0);

    const simA = Store.team(ui.simA) || teams[0];
    const simB = Store.team(ui.simB) || teams[1];
    let simBoard = [];
    if (simA && simB && simA.id !== simB.id) {
      simBoard = Engine.board(simA.rating, simB.rating, ui.simFormat, Store.state.settings.minOdds);
    }
    const simDefs = MARKETS[ui.simFormat] || [];

    return `<div class="page">
      <div class="page-head">
        <div><h1>战力榜</h1><p>初始战力均为 1500 · 仅以场上赛果与局分作为数据源</p></div>
        <div class="page-acts">
          <button class="btn ghost" data-act="goto" data-view="board">回到盘口</button>
        </div>
      </div>

      <div class="stat-grid four">
        <div class="stat"><span>已完赛</span><b>${doneCount}<i>/${Store.state.matches.length}</i></b></div>
        <div class="stat"><span>最高战力</span><b class="gold">${fmtInt(max)}</b></div>
        <div class="stat"><span>累计注单</span><b>${totalBets}</b></div>
        <div class="stat"><span>流通筹码</span><b>${fmtInt(Object.values(bal).reduce((a, b) => a + b, 0))}</b></div>
      </div>

      <div class="two-col wide-left">
        <section class="card">
          <div class="sec-h"><span class="t">排名</span><span class="sec-r">战力 / 战绩 / 筹码</span></div>
          <div class="rank-list">
            <div class="rank-head"><span>#</span><span>球队</span><span>战力</span><span>走势</span><span>战绩</span><span>局分</span><span>筹码</span></div>
            ${teams.map((t, i) => {
      const st = Store.stats(t.id);
      const out = Store.eliminated(t.id);
      const w = Math.max(6, ((t.rating - min) / span) * 100);
      return `<div class="rank-row ${i < 3 ? 'top' + (i + 1) : ''}">
                <span class="rk">${i + 1}</span>
                <span class="rk-team">${flag(t)}<b>${esc(t.name)}</b><small>${esc(t.country)}</small>${out ? '<em class="tag tag-out">淘汰</em>' : ''}</span>
                <span class="rk-rate">${fmtInt(t.rating)}</span>
                <span class="rk-bar"><i style="width:${w}%"></i></span>
                <span class="rk-rec">${st.wins}<i>-</i>${st.losses}</span>
                <span class="rk-games">${st.gamesFor}:${st.gamesAgainst}</span>
                <span class="rk-chip">${fmtInt(bal[t.id] || 0)}</span>
              </div>`;
    }).join('')}
          </div>
        </section>

        <section class="card sim-card">
          <div class="sec-h"><span class="t">对局模拟器</span><span class="hint">任意两队，试算全部盘口</span></div>
          <div class="sim-pick">
            <button class="sim-team" data-act="sim-pick" data-side="a">
              ${simA ? `${flag(simA)}<b>${esc(simA.name)}</b><small>${fmtInt(simA.rating)}</small>` : '选择'}
            </button>
            <span class="sim-vs">VS</span>
            <button class="sim-team" data-act="sim-pick" data-side="b">
              ${simB ? `${flag(simB)}<b>${esc(simB.name)}</b><small>${fmtInt(simB.rating)}</small>` : '选择'}
            </button>
          </div>
          <div class="sim-fmt">
            ${[1, 3, 5].map(f => `<button class="seg ${ui.simFormat === f ? 'on' : ''}" data-act="sim-format" data-format="${f}">${FORMAT_LABEL[f]}</button>`).join('')}
          </div>
          ${simBoard.length ? `
          <div class="sim-summary">
            单局胜率 <b>${pct(Engine.pGame(simA.rating, simB.rating), 1)}</b>
            · 系列赛胜率 <b>${pct(Engine.seriesWin(Engine.pGame(simA.rating, simB.rating), ui.simFormat === 1 ? 1 : ui.simFormat === 3 ? 2 : 3), 1)}</b>
          </div>
          <div class="sim-grid">
            ${simBoard.map((r, i) => {
      const def = simDefs.find(x => x.id === r.id);
      return `<div class="sim-mkt ${r.odds <= 1 ? 'dead' : ''}">
                  <span class="sm-lab">${esc(def.tpl.replace('{A}', simA.name).replace('{B}', simB.name))}</span>
                  <span class="sm-odd">1:${r.odds}</span>
                  <span class="sm-prob">${pct(r.prob, 0)} · 公平 1:${r.fair.toFixed(2)}</span>
                </div>`;
    }).join('')}
          </div>` : '<div class="pad muted">选择两支不同球队查看盘口</div>'}
        </section>
      </div>
    </div>`;
  }

  /* ============================================================
   * 积分榜
   * ============================================================ */
  function fmtDT(ts) {
    const d = new Date(ts);
    const p = n => String(n).padStart(2, '0');
    return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  function renderPoints() {
    const L = Store.ledger();
    const rows = Store.state.teams.map(t => {
      const l = L[t.id] || { initial: 0, staked: 0, payout: 0, adjusted: 0, bonus: 0, bets: 0, hits: 0, balance: 0 };
      return { t, st: Store.stats(t.id), ...l };
    }).sort((x, y) => y.balance - x.balance || y.t.rating - x.t.rating);

    const total = rows.reduce((s, r) => s + r.balance, 0);
    const adjTotal = rows.reduce((s, r) => s + r.adjusted, 0);
    const bonusTotal = rows.reduce((s, r) => s + (r.bonus || 0), 0);
    const adjList = (Store.state.adjustments || []).slice().sort((a, b) => b.ts - a.ts);
    const balancing = rows.filter(r => r.adjusted !== 0).length;

    return `<div class="page">
      <div class="page-head">
        <div><h1>积分榜</h1><p>初始 ${fmtInt(Store.state.settings.initialChips)} 分 · 下注扣分 / 派彩加分 · 赢一场另有赛事奖励：首轮 +50、抢位 +100、八强起每场 +200</p></div>
        <div class="page-acts">
          ${IS_ADMIN ? '<button class="btn ghost" data-act="adjust-any">手动调整积分</button>' : ''}
          <button class="btn ghost" data-act="export-points">导出 CSV</button>
        </div>
      </div>

      <div class="stat-grid four">
        <div class="stat"><span>总积分</span><b class="gold">${fmtInt(total)}</b></div>
        <div class="stat"><span>初始积分 / 人</span><b>${fmtInt(Store.state.settings.initialChips)}</b></div>
        <div class="stat"><span>手动调整合计</span><b class="${adjTotal > 0 ? 'pos' : adjTotal < 0 ? 'neg' : ''}">${adjTotal > 0 ? '+' : ''}${fmtInt(adjTotal)}</b></div>
        <div class="stat"><span>调整记录</span><b>${adjList.length}<i>条 / ${balancing} 人</i></b></div>
      </div>

      <div class="two-col wide-left">
        <section class="card">
          <div class="sec-h"><span class="t">排名</span><span class="hint">按下注结算实时更新 · 赛事奖励合计 +${fmtInt(bonusTotal)}</span><span class="sec-r">${rows.length} 人</span></div>
          <div class="table-wrap">
            <table class="tbl pt-tbl">
              <thead><tr>
                <th>#</th><th>球队</th><th class="num">积分</th><th class="mid">战绩</th>
                <th class="num">注单</th><th class="num">投注</th><th class="num">派彩</th><th class="num">赛事</th><th class="num">手动</th><th class="mid">操作</th>
              </tr></thead>
              <tbody>${rows.map((r, i) => `<tr class="${i < 3 ? 'top' + (i + 1) : ''}">
                <td class="pt-rk">${i + 1}</td>
                <td><span class="pt-team">${flag(r.t)}<b>${esc(r.t.name)}</b><small>${esc(r.t.country)}</small></span></td>
                <td class="num strong">${fmtInt(r.balance)}</td>
                <td class="mid muted">${r.st.wins}-${r.st.losses}</td>
                <td class="num muted">${r.bets || '—'}</td>
                <td class="num muted">${r.staked ? fmtInt(r.staked) : '—'}</td>
                <td class="num ${r.payout > r.staked ? 'pos' : ''}">${r.payout ? fmtInt(r.payout) : '—'}</td>
                <td class="num ${r.bonus > 0 ? 'pos' : 'muted'}">${r.bonus ? '+' + fmtInt(r.bonus) : '—'}</td>
                <td class="num ${r.adjusted > 0 ? 'pos' : r.adjusted < 0 ? 'neg' : 'muted'}">${r.adjusted ? (r.adjusted > 0 ? '+' : '') + fmtInt(r.adjusted) : '—'}</td>
                <td class="mid">${IS_ADMIN ? `<button class="btn tiny ghost" data-act="adjust" data-team="${r.t.id}">调整</button>` : ''}</td>
              </tr>`).join('')}</tbody>
            </table>
          </div>
        </section>

        <section class="card">
          <div class="sec-h"><span class="t">积分调整记录</span><span class="hint">加分 / 罚分都会留痕</span><span class="sec-r">${adjList.length} 条</span></div>
          ${adjList.length ? `<div class="adj-list">
            ${adjList.map(a => {
      const t = Store.team(a.teamId);
      return `<div class="adj-row">
                <span class="adj-who">${t ? flag(t) : ''}<b>${esc(t ? t.name : '—')}</b></span>
                <span class="adj-d ${a.delta > 0 ? 'pos' : 'neg'}">${a.delta > 0 ? '+' : ''}${fmtInt(a.delta)}</span>
                <span class="adj-n">${esc(a.note || '手动调整')}</span>
                <span class="adj-time">${fmtDT(a.ts)}</span>
                ${IS_ADMIN ? `<button class="adj-del" data-act="del-adjust" data-id="${a.id}" title="撤销这条调整">✕</button>` : ''}
              </div>`;
    }).join('')}
          </div>` : `<div class="pad">${UI.emptyState('还没有手动调整', '点右上角「手动调整积分」给某人加分或扣分')}</div>`}
        </section>
      </div>
    </div>`;
  }

  /* 手动调整弹窗；teamId 为空时先选人 */
  async function openAdjust(teamId) {
    let id = teamId;
    if (!id) {
      id = await UI.pickTeam({ title: '选择要调整积分的人' });
      if (!id) return;
    }
    const t = Store.team(id);
    if (!t) return;
    const bal = Store.balances()[id] || 0;

    const body = `<div class="adj-modal">
      <div class="am-head">
        ${flag(t)}
        <div><b>${esc(t.name)}</b><small>${esc(t.country)} · 当前积分 ${fmtInt(bal)}</small></div>
      </div>
      <div class="field">
        <label>调整分数</label>
        <div class="amount-row">
          <input id="adj-delta" type="number" step="1" inputmode="numeric" placeholder="正数加，负数扣">
          <span class="unit">分</span>
        </div>
        <div class="quick-row">
          ${[10, 50, 100, -10, -50].map(v => `<button type="button" class="q" data-adj="${v}">${v > 0 ? '+' : ''}${v}</button>`).join('')}
        </div>
      </div>
      <div class="field">
        <label>备注</label>
        <input id="adj-note" class="inp" type="text" maxlength="40" placeholder="如：主持奖励 / 迟到罚分 / 补分">
      </div>
      <p class="am-tip">调整只影响积分，不改变战力与赛果。</p>
    </div>`;

    UI.openModal({
      title: '调整积分',
      size: 'sm',
      body,
      footer: `<button class="btn ghost" data-x="cancel">取消</button>
               <button class="btn primary" data-x="ok">确认调整</button>`,
      onMount(wrap, close) {
        const inp = wrap.querySelector('#adj-delta');
        const note = wrap.querySelector('#adj-note');
        wrap.querySelectorAll('[data-adj]').forEach(b => b.addEventListener('click', () => {
          const cur = Number(inp.value) || 0;
          const add = Number(b.dataset.adj);
          inp.value = cur === 0 ? add : (cur + add);
          inp.focus();
        }));
        const submit = async () => {
          const r = await Store.adjustPoints(id, inp.value, note.value.trim());
          if (!r.ok) return UI.toast(r.msg, 'error');
          close();
          UI.toast(r.msg, 'ok');
        };
        wrap.querySelector('[data-x="ok"]').addEventListener('click', submit);
        wrap.querySelector('[data-x="cancel"]').addEventListener('click', close);
        inp.addEventListener('keydown', e => { if (e.key === 'Enter') submit(); });
        note.addEventListener('keydown', e => { if (e.key === 'Enter') submit(); });
        setTimeout(() => inp.focus(), 40);
      }
    });
  }

  function exportPoints() {
    const L = Store.ledger();
    const rows = Store.state.teams.map(t => ({ t, l: L[t.id] }))
      .sort((x, y) => y.l.balance - x.l.balance);
    const head = ['排名', '人名', '国家', '积分', '初始', '投注', '派彩', '手动调整', '注单数', '命中数'];
    const body = rows.map((r, i) => [
      i + 1, r.t.name, r.t.country, r.l.balance, r.l.initial,
      -r.l.staked, r.l.payout, r.l.adjusted, r.l.bets, r.l.hits
    ]);
    const csv = '\ufeff' + [head, ...body].map(r => r.join(',')).join('\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `points-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  /* ============================================================
   * 我的账户（玩家视角：余额 · 累计投注 · 净输赢 · 全部注单）
   * ============================================================ */
  function renderMine() {
    const me = Store.me;
    if (!me) return '<div class="page"></div>';
    const L = Store.balances();
    const l = Store.ledger()[me.id] || { staked: 0, payout: 0, bets: 0, hits: 0, balance: 0, adjusted: 0, initial: 0 };
    const t = Store.team(me.id);

    const rows = [];
    Store.state.matches.forEach(m => {
      (m.bets || []).forEach(b => {
        if (b.bettorId !== me.id) return;
        const done = m.status === 'done' && m.result;
        const win = done ? Engine.winningMarkets(m.format, m.result.a, m.result.b).includes(b.marketId) : null;
        rows.push({ m, b, done, win, pay: win ? Math.round(b.amount * b.odds) : 0 });
      });
    });
    rows.sort((x, y) => (y.b.ts || 0) - (x.b.ts || 0));

    const futs = ((Store.state.futures && Store.state.futures.bets) || [])
      .filter(b => b.bettorId === me.id).sort((x, y) => y.ts - x.ts);

    const chips = items => items.map(r => {
      const tag = r.done ? (r.win ? '<span class="tag tag-hit">中</span>' : '<span class="tag tag-miss">未中</span>')
        : '<span class="tag tag-wait">待定</span>';
      return `<tr class="${r.win ? 'hit' : ''}">
        <td><span class="my-mid">${r.m.id}</span></td>
        <td class="muted">${esc(Store.marketLabel(r.m, r.b.marketId))}</td>
        <td class="num">1:${r.b.odds}</td>
        <td class="num">${fmtInt(r.b.amount)}</td>
        <td class="mid">${tag}</td>
        <td class="num strong">${r.win ? fmtInt(r.pay) : '—'}</td>
      </tr>`;
    }).join('');

    const futRows = futs.map(b => {
      const bt = Store.team(b.teamId);
      const st = Store.futuresStatus(b.teamId);
      const pay = st.win ? Math.round(b.amount * b.odds) : 0;
      return `<tr class="${st.win ? 'hit' : ''}">
        <td><span class="my-mid">冠军盘</span></td>
        <td class="muted">${bt ? `${flag(bt)}${esc(bt.name)}` : '—'}</td>
        <td class="num">1:${b.odds}</td>
        <td class="num">${fmtInt(b.amount)}</td>
        <td class="mid"><span class="tag ${st.win ? 'tag-hit' : st.settled ? 'tag-miss' : 'tag-wait'}">${st.tag}</span></td>
        <td class="num strong">${pay ? fmtInt(pay) : '—'}</td>
      </tr>`;
    }).join('');

    const all = rows.length + futs.length;
    const settleRows = rows.filter(r => r.done).length + futs.filter(b => Store.futuresStatus(b.teamId).settled).length;

    return `<div class="page">
      <div class="page-head">
        <div>
          <h1>${t ? esc(t.name) : ''} 的账户</h1>
          <p>${t ? `${flag(t)} ${esc(t.country)} · ` : ''}当前余额 ${fmtInt(L[me.id] || 0)} 分 · ${all} 笔注单，已结算 ${settleRows} 笔</p>
        </div>
        <div class="page-acts">
          <button class="btn ghost" data-act="goto" data-view="board">去盘口下注</button>
        </div>
      </div>

      <div class="stat-grid four">
        <div class="stat"><span>余额</span><b class="gold">${fmtInt(L[me.id] || 0)}</b></div>
        <div class="stat"><span>累计投注</span><b>${fmtInt(l.staked)}</b></div>
        <div class="stat"><span>累计派彩</span><b class="pos">${fmtInt(l.payout)}</b></div>
        <div class="stat"><span>净输赢</span><b class="${l.payout - l.staked >= 0 ? 'pos' : 'neg'}">${l.payout - l.staked >= 0 ? '+' : ''}${fmtInt(l.payout - l.staked)}</b></div>
      </div>

      <section class="card">
        <div class="sec-h"><span class="t">每场注单</span><span class="sec-r">${rows.length} 笔</span></div>
        ${rows.length ? `<div class="table-wrap"><table class="tbl my-tbl">
          <thead><tr><th>场次</th><th>盘口</th><th class="num">赔率</th><th class="num">金额</th><th class="mid">结果</th><th class="num">返还</th></tr></thead>
          <tbody>${chips(rows)}</tbody>
        </table></div>` : `<div class="pad">${UI.emptyState('还没有下过注', '在「盘口」页选中一个盘口，填金额即可下注')}</div>`}
      </section>

      <section class="card">
        <div class="sec-h"><span class="t">冠军盘注单</span><span class="hint">押注队伍被淘汰即刻结算</span><span class="sec-r">${futs.length} 笔</span></div>
        ${futs.length ? `<div class="table-wrap"><table class="tbl my-tbl">
          <thead><tr><th>类型</th><th>押注队伍</th><th class="num">赔率</th><th class="num">金额</th><th class="mid">状态</th><th class="num">返还</th></tr></thead>
          <tbody>${futRows}</tbody>
        </table></div>` : `<div class="pad">${UI.emptyState('还没有冠军盘注单', '「盘口」页下方「冠军盘」里选队伍 → 报价 → 下注')}</div>`}
      </section>
    </div>`;
  }

  /* ============================================================
   * 设置
   * ============================================================ */
  function renderSettings() {
    const s = Store.state.settings;
    return `<div class="page">
      <div class="page-head">
        <div><h1>设置</h1><p>赔率与赛制参数 · 数据备份</p></div>
      </div>

      <div class="two-col">
        <section class="card">
          <div class="sec-h"><span class="t">比赛参数</span></div>
          <div class="set-list">
            <div class="set-row">
              <div class="set-info"><b>默认倒计时</b><small>每场开始时使用的秒数</small></div>
              <div class="set-ctl"><input type="number" min="10" max="3600" step="5" value="${s.countdown}" data-set="countdown"><span class="unit">秒</span></div>
            </div>
            <div class="set-row">
              <div class="set-info"><b>最低赔率</b><small>舍去零头到一位小数后的下限。设为 1 时可能出现 1:1（无收益）</small></div>
              <div class="set-ctl"><input type="number" min="1" max="10" step="0.1" value="${s.minOdds}" data-set="minOdds"><span class="unit">倍</span></div>
            </div>
            <div class="set-row">
              <div class="set-info"><b>战力 K 值</b><small>越大越敏感，默认 32</small></div>
              <div class="set-ctl"><input type="number" min="8" max="80" step="2" value="${s.k}" data-set="k"></div>
            </div>
            <div class="set-row">
              <div class="set-info"><b>初始积分</b><small>每人开局积分，改动会即时重算所有人余额</small></div>
              <div class="set-ctl"><input type="number" min="0" max="1000000" step="100" value="${s.initialChips}" data-set="initialChips"><span class="unit">分</span></div>
            </div>
            <div class="set-row">
              <div class="set-info"><b>倒计时结束响铃</b><small>封盘时播放三声铃</small></div>
              <div class="set-ctl"><label class="switch"><input type="checkbox" data-set="sound" ${s.sound ? 'checked' : ''}><i></i></label></div>
            </div>
            <div class="set-row">
              <div class="set-info"><b>盘口显示命中率</b><small>在赔率下方显示百分比</small></div>
              <div class="set-ctl"><label class="switch"><input type="checkbox" data-set="showProb" ${s.showProb ? 'checked' : ''}><i></i></label></div>
            </div>
          </div>
        </section>

        <section class="card">
          <div class="sec-h"><span class="t">数据</span></div>
          <div class="set-list">
            <div class="set-row">
              <div class="set-info"><b>导出当前快照</b><small>JSON 文件，含赛果与全部注单，仅作备份</small></div>
              <div class="set-ctl"><button class="btn ghost sm" data-act="export">导出</button></div>
            </div>
            <div class="set-row">
              <div class="set-info"><b>清空对战阵容</b><small>把全部 19 场的对阵与赛果清掉，方便重新抽签或重新导入；当场注单一并作废，战力与积分保留</small></div>
              <div class="set-ctl"><button class="btn danger sm" data-act="clear-sides">清空</button></div>
            </div>
            <div class="set-row">
              <div class="set-info"><b>清空赛事与注单</b><small>保留设置、账号与对战阵容</small></div>
              <div class="set-ctl"><button class="btn danger sm" data-act="reset-all">重置</button></div>
            </div>
          </div>

          <div class="sec-h"><span class="t">账号</span><span class="hint">有人忘记密码时，一键恢复成初始密码</span><span class="sec-r">${Store.state.teams.length} 个</span></div>
          <div class="acct-list">
            ${Store.state.teams.map(t => `<div class="acct-row">
              <span class="acct-name">${flag(t)}<b>${esc(t.name)}</b><small>${esc(t.username || '未设账号')}${t.role === 'admin' ? ' · 管理员' : ''}</small></span>
              <button class="btn tiny ghost" data-act="reset-pwd" data-username="${esc(t.username || '')}" ${t.username ? '' : 'disabled'}>重置密码</button>
            </div>`).join('')}
          </div>

          <div class="sec-h"><span class="t">算法说明</span></div>
          <div class="algo-note">
            <p><b>战力</b>：每队初始 1500。赛后按 Elo 更新：Δ = K·(结果 − 预期)，K 随赛制加权（一球定胜 ×0.75，BO3 ×1，BO5 ×1.25）并乘以局分差系数（1 + 0.12×(净胜局−1)）。</p>
            <p><b>单局胜率</b>：p = 1 / (1 + 10^((对手战力−我方战力)/400))。</p>
            <p><b>系列赛</b>：由 p 按二项分布累加，BO3 = p²(3−2p)，BO5 = p³(1+3q+6q²)。比分盘、总盘数使用同一 p 的终局比分概率。</p>
            <p><b>赔率</b>：公平赔率 = 1/命中概率，舍去零头只留一位小数（1:5.68 → 1:5.6，永远不向上取），无抽水；下注金额须为 10 的倍数，下注 20 于 1:2.5，命中返还 50。</p>
          </div>
        </section>
      </div>
    </div>`;
  }

  /* ============================================================
   * 渲染入口
   * ============================================================ */
  const VIEWS = { board: renderBoard, fixtures: renderFixtures, settle: renderSettle, points: renderPoints,
    power: renderPower, mine: renderMine, settings: renderSettings };

  /* 轮询每 2.5 秒会整块重绘，必须把正在输入的金额接回去，否则手一抖就清空了 */
  const AMOUNT_SEL = '.bb-form input[name="amount"]';
  const CHAMP_SEL = '.champ-form input[name="champ-amount"]';

  function render() {
    const root = viewRoot();
    const a0 = document.querySelector(AMOUNT_SEL);
    const c0 = document.querySelector(CHAMP_SEL);
    const vA = a0 ? a0.value : '';
    const vC = c0 ? c0.value : '';
    const focusName = document.activeElement && document.activeElement.name;

    const html = (VIEWS[view] || renderBoard)();
    root.innerHTML = html;

    const a1 = document.querySelector(AMOUNT_SEL);
    if (a1 && vA) a1.value = vA;
    const c1 = document.querySelector(CHAMP_SEL);
    if (c1 && vC) c1.value = vC;
    if (focusName === 'amount' && a1 && !a1.disabled) a1.focus();
    if (focusName === 'champ-amount' && c1 && !c1.disabled) c1.focus();

    document.querySelectorAll('#nav button').forEach(b => {
      b.classList.toggle('active', b.dataset.view === view);
    });
    UI.Sound.setEnabled(Store.state.settings.sound);
    updateLiveLabel();
    paintSync();
    tickUI(true);
  }

  function updateLiveLabel() {
    const m = Store.activeMatch();
    const el = document.getElementById('live-label');
    if (!el || !m) return;
    const names = (m.a && m.b) ? `${Store.teamName(m.a)} vs ${Store.teamName(m.b)}` : '待设定对阵';
    el.textContent = `${m.id} · ${names}`;
  }

  /** 右上角的同步状态：几秒前拿到的数据 / 出错信息 */
  function paintSync() {
    const el = document.getElementById('sync-dot');
    if (!el) return;
    const err = Store.lastError;
    const age = Store.lastSync ? Math.max(0, Math.round((Date.now() - Store.lastSync) / 1000)) : -1;
    el.classList.toggle('is-err', !!err);
    el.classList.toggle('is-stale', !err && age > 8);
    const txt = el.querySelector('span');
    if (txt) txt.textContent = err ? err : (age < 0 ? '连接中' : `${age}s 前同步`);
  }

  /* ============================================================
   * 「下注已开始」提示 —— 全局悬浮 tab + 音效
   * 挂在 body 上，不随版面切换消失；玩家停在哪个页面都能看到
   * ============================================================ */
  function showKickBanner(m) {
    if (kickTimer) { clearTimeout(kickTimer); kickTimer = null; }
    const old = document.getElementById('kick-banner');
    if (old) old.remove();

    const a = m.a ? Store.teamName(m.a) : '待定';
    const b = m.b ? Store.teamName(m.b) : '待定';
    const sec = m.timer && m.timer.duration ? m.timer.duration : 0;

    const el = document.createElement('div');
    el.id = 'kick-banner';
    el.className = 'kick-banner';
    el.setAttribute('role', 'status');
    el.innerHTML = `
      <span class="kb-dot"></span>
      <div class="kb-txt">
        <b>下注已开始</b>
        <small>${esc(m.id)} · ${esc(a)} vs ${esc(b)}${sec ? ` · ${sec}s` : ''}</small>
      </div>
      ${IS_BOARD ? '' : '<button class="kb-go">去下注</button>'}
      <button class="kb-x" aria-label="关闭">✕</button>`;
    document.body.appendChild(el);
    requestAnimationFrame(() => el.classList.add('in'));

    const bye = () => {
      if (kickTimer) { clearTimeout(kickTimer); kickTimer = null; }
      el.classList.remove('in');
      setTimeout(() => { if (el.parentNode) el.remove(); }, 240);
    };
    el.querySelector('.kb-x').addEventListener('click', bye);
    const goBtn = el.querySelector('.kb-go');
    if (goBtn) goBtn.addEventListener('click', () => { bye(); if (view !== 'board') go('board'); });
    kickTimer = setTimeout(bye, 7000);
  }

  /* 每份新快照都比一次：某场的倒计时从「没有」变成「有」，就是刚开盘 */
  function checkKickoff() {
    const m = Store.activeMatch();
    if (!m) return;
    const running = !!(m.timer && m.timer.running && m.timer.endsAt);
    const key = m.id + '@' + (running ? m.timer.endsAt : '-');
    // 首屏载入时如果已经在倒计时，算「早就开过了」，不补弹
    if (!kickSeeded) { kickSeeded = true; if (running) kickAnnounced.add(key); return; }
    if (!running || kickAnnounced.has(key)) return;
    kickAnnounced.add(key);
    if (kickAnnounced.size > 200) kickAnnounced.clear();

    // 管理员这台机器在点按钮时就直接放音了，这里不再重复
    if (IS_ADMIN) return;
    UI.Sound.kickoff();
    showKickBanner(m);
  }

  /* 计时：先判超时（任何页面都生效），再更新 DOM */
  function tickUI(force) {
    const m = Store.activeMatch();
    if (!m) return;
    let rem = m.timer.remaining;
    if (m.timer.running && m.timer.endsAt) rem = Math.max(0, (m.timer.endsAt - nowMs()) / 1000);

    if (m.timer.running && rem <= 0 && !bellFired[m.id]) {
      bellFired[m.id] = true;
      UI.Sound.bell();
      flash('停止下注');
      if (IS_ADMIN) lockNow(m.id, true);   // 只有管理员这台机器负责把封盘状态写进库；铃声上面已经响过
      return;
    }
    if (view !== 'board' || m.status === 'done' || m.status === 'locked') return;
    const el = document.querySelector('[data-timer]');
    if (!el) return;
    const txt = fmtTime(rem);
    if (el.textContent !== txt) el.textContent = txt;
    const bar = document.querySelector('[data-progress]');
    if (bar) bar.style.width = Math.max(0, Math.min(1, rem / (m.timer.duration || 1))) * 100 + '%';
    el.classList.toggle('warn', m.timer.running && rem <= 10);
    el.classList.toggle('locked', m.status === 'locked');

    const sec = Math.ceil(rem);
    if (m.timer.running && sec !== lastSecond) {
      if (sec <= 10 && sec > 0) UI.Sound.tick();
      lastSecond = sec;
    }
  }

  /* quiet = 时间到自动封盘时由 tickUI 已经响过铃了，这里不再重复响 */
  async function lockNow(id, quiet) {
    const r = await Store.lockMatch(id);
    if (!r.ok) return;
    if (!quiet) {
      UI.Sound.bell();
      flash('停止下注');
    }
    UI.toast('封盘，停止下注', 'warn');
  }

  function flash(text) {
    const el = document.getElementById('flash');
    el.textContent = text;
    el.classList.remove('on');
    void el.offsetWidth;
    el.classList.add('on');
    setTimeout(() => el.classList.remove('on'), 1600);
  }

  /* ============================================================
   * 交互
   * ============================================================ */
  async function pickSide(matchId, side) {
    const m = Store.match(matchId);
    const other = side === 'a' ? m.b : m.a;
    const used = Store.stageUsed(matchId);
    const id = await UI.pickTeam({
      title: `${matchId} · 选择${side === 'a' ? ' A 方' : ' B 方'}球队`,
      exclude: other,
      aliveOnly: true,
      blocked: used
    });
    if (!id) return;
    const r = await Store.setSide(matchId, side, id);
    if (r && r.ok === false) UI.toast(r.msg, 'error');
  }

  async function pickBettor() {
    // 下注人任何时候都是全名单可选（淘汰了也能下注），且不带国旗
    const id = await UI.pickTeam({ title: '选择下注人', aliveOnly: false, hideFlag: true });
    if (id) { ui.bettorId = id; render(); }
  }

  /* ---------- 冠军盘交互 ---------- */
  async function pickChampTeam() {
    const dead = {};
    Store.state.teams.forEach(t => { if (Store.isEliminated(t.id)) dead[t.id] = 1; });
    const id = await UI.pickTeam({
      title: '选择冠军队伍 / 人名',
      blocked: dead, blockedLabel: '已淘汰'
    });
    if (!id) return;
    if (ui.champTeam !== id) ui.champQuote = null;   // 换队必须重新报价
    ui.champTeam = id;
    render();
  }

  function quoteChamp() {
    const r = Store.quoteChampion(ui.champTeam);
    if (!r.ok) {
      ui.champQuote = null;
      UI.toast(r.msg, 'error');
      render();
      return;
    }
    ui.champQuote = { teamId: ui.champTeam, odds: r.odds, prob: r.prob, field: r.field };
    UI.toast(`${Store.teamName(ui.champTeam)} 冠军赔率 1:${r.odds} · 命中 ${UI.pct(r.prob, 0)}`, 'ok');
    render();
  }

  async function pickChampBettor() {
    const id = await UI.pickTeam({ title: '选择冠军盘下注人', aliveOnly: false, hideFlag: true });
    if (id) { ui.champBettor = id; render(); }
  }

  async function placeChampBet() {
    const inp = document.querySelector('input[name="champ-amount"]');
    const amt = inp ? +inp.value : 0;
    if (Store.allDone()) return UI.toast('赛事已结束，冠军盘已封盘', 'warn');
    if (!ui.champTeam) return UI.toast('请先选择队伍 / 人名', 'warn');
    if (!ui.champQuote || ui.champQuote.teamId !== ui.champTeam) return UI.toast('请先点「报价」', 'warn');
    if (!ui.champBettor) return UI.toast('请选择下注人', 'warn');
    const r = await Store.placeFutures(ui.champTeam, ui.champBettor, amt, ui.champQuote.odds);
    if (!r.ok) {
      // 赔率在这几秒里变了：更新报价，让用户再确认一次
      if (r.code === 'ODDS_CHANGED' && r.odds) {
        ui.champQuote = { teamId: ui.champTeam, odds: r.odds, prob: r.prob, field: r.field };
      }
      return UI.toast(r.msg, 'error');
    }
    UI.toast(r.msg, 'ok');
    if (inp) inp.value = '';
    render();
  }

  function scoreNote(x, y, need) {
    const win = Math.max(x, y), lose = Math.min(x, y);
    if (win === 1) return '一球定胜';
    if (lose === 0) return `直落 ${win} 局`;
    if (lose === win - 1) return '决胜局';
    return `第 ${win + lose} 局结束`;
  }

  function openResultModal(matchId) {
    const m = Store.match(matchId);
    if (!m.a || !m.b) return UI.toast('请先设定对阵双方', 'warn');
    const A = Store.team(m.a), B = Store.team(m.b);
    const need = m.format === 1 ? 1 : m.format === 3 ? 2 : 3;
    const opts = [];
    for (let w = 0; w < need; w++) opts.push([need, w], [w, need]);
    opts.sort((x, y) => (y[0] - y[1]) - (x[0] - x[1]) || y[0] - x[0]);

    const body = `<div class="rm-wrap">
      <div class="rm-head">
        <div class="rm-team">${flag(A)}<b>${esc(A.name)}</b><small>${esc(A.country)}</small></div>
        <div class="rm-vs">VS</div>
        <div class="rm-team">${flag(B)}<b>${esc(B.name)}</b><small>${esc(B.country)}</small></div>
      </div>
      <p class="rm-tip">${FORMAT_LABEL[m.format]} · 选择终局局分</p>
      <div class="rm-groups">
        <div class="rm-group">
          <div class="rg-h">${flag(A)}<span>${esc(A.name)} 获胜</span></div>
          ${opts.filter(([x, y]) => x > y).map(([x, y]) => `<button class="rm-opt" data-a="${x}" data-b="${y}">
            <span class="ro-score">${x}<i>:</i>${y}</span><span class="ro-team">${scoreNote(x, y, need)}</span>
          </button>`).join('')}
        </div>
        <div class="rm-group">
          <div class="rg-h">${flag(B)}<span>${esc(B.name)} 获胜</span></div>
          ${opts.filter(([x, y]) => y > x).map(([x, y]) => `<button class="rm-opt" data-a="${x}" data-b="${y}">
            <span class="ro-score">${x}<i>:</i>${y}</span><span class="ro-team">${scoreNote(x, y, need)}</span>
          </button>`).join('')}
        </div>
      </div>
      ${m.result ? `<p class="rm-warn">修改赛果会自动回滚上一场的战力变化</p>` : ''}
    </div>`;

    const modal = UI.openModal({
      title: `${m.id} 录入赛果`,
      size: 'result',
      body,
      onMount(wrap, close) {
        wrap.querySelectorAll('.rm-opt').forEach(btn => {
          btn.addEventListener('click', async () => {
            const a = +btn.dataset.a, b = +btn.dataset.b;
            btn.disabled = true;
            const r = await Store.saveResult(m.id, a, b);
            close();
            if (!r.ok) return UI.toast(r.msg, 'error');
            UI.Sound.blip();
            UI.toast(r.msg, 'ok');
            setTimeout(() => openSettleQuick(m.id), 180);
          });
        });
      }
    });
    void modal;
  }

  function openSettleQuick(matchId) {
    const m = Store.match(matchId);
    const s = Engine.settle(m, Store.teamName);
    if (!m.bets.length) return;
    const A = Store.team(m.a), B = Store.team(m.b);
    const body = `<div class="quick-settle">
      <div class="qs-score">
        <span class="qs-t">${flag(A)}<em>${esc(A.name)}</em></span>
        <b>${m.result.a} : ${m.result.b}</b>
        <span class="qs-t">${flag(B)}<em>${esc(B.name)}</em></span>
      </div>
      <div class="qs-grid">
        <div><span>注单</span><b>${s.rows.length}</b></div>
        <div><span>总投注</span><b>${fmtInt(s.stake)}</b></div>
        <div><span>派彩</span><b class="gold">${fmtInt(s.payout)}</b></div>
      </div>
      <div class="qs-list">
        ${s.people.map(p => `<div class="qs-row"><span>${esc(p.name)}<small>${p.count} 注</small></span><b class="${p.net > 0 ? 'pos' : 'neg'}">${p.net > 0 ? '+' : ''}${fmtInt(p.net)}</b></div>`).join('')}
      </div>
    </div>`;
    const modal = UI.openModal({
      title: `${m.id} 结算完成`,
      size: 'sm',
      body,
      footer: `<button class="btn ghost" data-x="close">关闭</button>
               <button class="btn primary" data-x="detail">查看完整结算</button>`,
      onMount(wrap, close) {
        wrap.querySelector('[data-x="close"]').addEventListener('click', close);
        wrap.querySelector('[data-x="detail"]').addEventListener('click', () => {
          ui.settleId = m.id;
          go('settle');
          close();
        });
      }
    });
    void modal;
  }

  /* ============================================================
   * 批量导入对阵：Excel 列 A = 场次，B = 选手 A，C = 选手 B
   * ============================================================ */
  let aliasCache = null;
  function teamAliases() {
    if (aliasCache) return aliasCache;
    const list = [];
    Store.state.teams.forEach(t => {
      list.push({ id: t.id, a: t.name.toLowerCase() });
      list.push({ id: t.id, a: String(t.country).toLowerCase() });
      list.push({ id: t.id, a: t.code });
    });
    list.sort((x, y) => y.a.length - x.a.length);
    aliasCache = list;
    return list;
  }

  /* 从任意字符串认出球队（人名 / 国家 / 编号，长别名优先） */
  function findTeamIds(str) {
    const s = String(str || '').toLowerCase();
    const hits = [];
    teamAliases().forEach(al => {
      let i = s.indexOf(al.a);
      while (i >= 0) { hits.push({ id: al.id, start: i, end: i + al.a.length }); i = s.indexOf(al.a, i + 1); }
    });
    hits.sort((x, y) => x.start - y.start || (y.end - y.start) - (x.end - x.start));
    const picked = [];
    let last = -1;
    hits.forEach(h => { if (h.start >= last) { picked.push(h); last = h.end; } });
    const ids = [];
    picked.forEach(p => { if (!ids.includes(p.id)) ids.push(p.id); });
    return ids;
  }

  function teamFromCell(str) {
    const s = String(str == null ? '' : str).trim();
    if (!s) return null;
    const exact = Store.state.teams.find(x => x.name.toLowerCase() === s.toLowerCase());
    if (exact) return exact;
    const ids = findTeamIds(s);
    return ids.length ? Store.team(ids[0]) : null;
  }

  function normMatchId(v) {
    const s = String(v == null ? '' : v).trim();
    if (!s) return null;
    const m = s.match(/^#?\s*S\s*(\d{1,2})$/i) || s.match(/^(\d{1,2})$/);
    if (!m) return null;
    const id = 'S' + Number(m[1]);
    return Store.match(id) ? id : null;
  }

  function isHeaderRow(a, b, c) {
    return /场次|比赛|对阵|match|no\.?|^#$/i.test(a) || /选手|球员|球队|player|team|name/i.test(b + ' ' + c);
  }

  /* 二维表 → 导入项（A 列空则按顺序填入未开始场次） */
  function rowsToEntries(rows) {
    const pending = Store.state.matches.filter(m => m.status !== 'done');
    let cursor = 0;
    const out = [];
    // 同轮次占用表：stage → { teamId: matchId }
    const used = {};
    STAGE_ORDER.forEach(k => { used[k] = {}; });
    Store.state.matches.forEach(x => {
      if (x.a) used[x.stage][x.a] = x.id;
      if (x.b) used[x.stage][x.b] = x.id;
    });

    rows.forEach(cells => {
      const c0 = String(cells[0] == null ? '' : cells[0]).trim();
      const c1 = String(cells[1] == null ? '' : cells[1]).trim();
      const c2 = String(cells[2] == null ? '' : cells[2]).trim();
      if (!c0 && !c1 && !c2) return;
      if (isHeaderRow(c0, c1, c2)) return;
      const raw = [c0, c1, c2].filter(Boolean).join('  |  ');

      let matchId = normMatchId(c0);
      if (!matchId) {
        const slot = pending[cursor];
        if (slot) { matchId = slot.id; cursor++; }
      }
      if (!matchId) { out.push({ ok: false, raw, msg: 'A 列场次无法识别' }); return; }
      if (!c1 || !c2) { out.push({ ok: false, raw, msg: '缺选手 A 或选手 B' }); return; }
      const aT = teamFromCell(c1);
      const bT = teamFromCell(c2);
      if (!aT) { out.push({ ok: false, raw, msg: `认不出选手 A「${c1}」` }); return; }
      if (!bT) { out.push({ ok: false, raw, msg: `认不出选手 B「${c2}」` }); return; }
      if (aT.id === bT.id) { out.push({ ok: false, raw, msg: '双方是同一支球队' }); return; }

      const mm = Store.match(matchId);
      const um = used[mm.stage] || (used[mm.stage] = {});
      const clash = [aT.id, bT.id].find(tid => um[tid] && um[tid] !== matchId);
      if (clash) {
        out.push({ ok: false, raw, msg: `${Store.teamName(clash)} 已在 ${um[clash]} 出场 · 同轮次不可重复` });
        return;
      }
      um[aT.id] = matchId;
      um[bT.id] = matchId;
      Object.keys(um).forEach(tid => {
        if (um[tid] === matchId && tid !== aT.id && tid !== bT.id) delete um[tid];
      });
      out.push({ ok: true, raw, matchId, aT, bT });
    });
    return out;
  }

  function openBulk() {
    const body = `<div class="bulk">
      <div class="bulk-drop" id="bulk-drop">
        <span class="bd-ico">⇪</span>
        <b id="bulk-drop-t">把 Excel 拖进来，或点击选择文件</b>
        <small id="bulk-drop-s">支持 .xlsx / .csv / .txt · 只读第一个工作表</small>
      </div>
      <input type="file" id="bulk-file" accept=".xlsx,.csv,.txt,.tsv" hidden>
      <div class="bulk-cols">
        <span><i>A</i>场次 <code>S1</code></span>
        <span><i>B</i>选手 A</span>
        <span><i>C</i>选手 B</span>
      </div>
      <div id="bulk-result" class="bulk-result"><div class="bulk-hint">选择文件后自动解析并预览，确认无误再点右下角「导入」</div></div>
      <details class="bulk-more">
        <summary>没有 Excel？直接粘贴三列文本</summary>
        <textarea id="bulk-text" class="bulk-area" spellcheck="false" placeholder="S1, Shawn, Lin Jing&#10;S2, Bradley, 墨西哥&#10;S3, Danny, Abby"></textarea>
      </details>
    </div>`;

    let parsed = [];
    const modal = UI.openModal({
      title: '批量导入对阵',
      size: 'bulk',
      body,
      footer: `<button class="btn ghost" data-x="tpl">下载 Excel 模板</button>
               <button class="btn ghost" data-x="cancel">取消</button>
               <button class="btn primary" data-x="apply" disabled>导入 0 场</button>`,
      onMount(wrap, close) {
        const out = wrap.querySelector('#bulk-result');
        const btn = wrap.querySelector('[data-x="apply"]');
        const drop = wrap.querySelector('#bulk-drop');
        const fileIn = wrap.querySelector('#bulk-file');
        const ta = wrap.querySelector('#bulk-text');

        const paint = () => {
          const okRows = parsed.filter(r => r.ok);
          const badRows = parsed.filter(r => !r.ok);
          btn.disabled = !okRows.length;
          btn.textContent = `导入 ${okRows.length} 场`;
          if (!okRows.length && !badRows.length) {
            out.innerHTML = '<div class="bulk-hint">没有可导入的行</div>';
            return;
          }
          out.innerHTML = `<div class="bulk-preview">
            ${okRows.map(r => `<div class="bp-row ok">
              <span class="bp-id">${r.matchId}</span>
              <span>${flag(r.aT)} ${esc(r.aT.name)}</span>
              <span class="bp-vs">VS</span>
              <span>${flag(r.bT)} ${esc(r.bT.name)}</span>
            </div>`).join('')}
            ${badRows.map(r => `<div class="bp-row bad"><span class="bp-id">—</span><span class="bp-err">${esc(r.raw)}（${esc(r.msg)}）</span></div>`).join('')}
          </div>`;
        };

        const apply = rows => { parsed = rowsToEntries(rows); paint(); };

        const readFile = async f => {
          if (!f) return;
          wrap.querySelector('#bulk-drop-t').textContent = f.name;
          wrap.querySelector('#bulk-drop-s').textContent = `${Math.max(1, Math.round(f.size / 1024))} KB · 点击可换文件`;
          drop.classList.add('has');
          try {
            const rows = /\.(csv|txt|tsv)$/i.test(f.name)
              ? XLSX.rowsFromCsv(await f.text())
              : await XLSX.rows(await f.arrayBuffer());
            if (!rows.length) throw new Error('表格是空的');
            apply(rows);
          } catch (err) {
            parsed = [];
            btn.disabled = true;
            btn.textContent = '导入 0 场';
            out.innerHTML = `<div class="bulk-hint err">解析失败：${esc((err && err.message) || err)}</div>`;
          }
        };

        drop.addEventListener('click', () => fileIn.click());
        ['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => {
          e.preventDefault();
          drop.classList.add('over');
        }));
        ['dragleave', 'dragend'].forEach(ev => drop.addEventListener(ev, () => drop.classList.remove('over')));
        drop.addEventListener('drop', e => {
          e.preventDefault();
          drop.classList.remove('over');
          const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
          if (f) readFile(f);
        });
        fileIn.addEventListener('change', e => readFile(e.target.files[0]));
        ta.addEventListener('input', () => apply(XLSX.rowsFromCsv(ta.value)));

        wrap.querySelector('[data-x="tpl"]').addEventListener('click', () => {
          const rows = [['场次', '选手 A', '选手 B']].concat(
            Store.state.matches.map(mm => [mm.id, mm.a ? Store.teamName(mm.a) : '', mm.b ? Store.teamName(mm.b) : ''])
          );
          XLSX.download(rows, '对阵模板.xlsx');
          UI.toast('模板已下载，填好后拖回来即可', 'ok');
        });
        wrap.querySelector('[data-x="cancel"]').addEventListener('click', close);
        btn.addEventListener('click', async () => {
          const rows = parsed.filter(r => r.ok).map(r => ({ matchId: r.matchId, a: r.aT.id, b: r.bT.id }));
          btn.disabled = true;
          const n = await Store.bulkApply(rows);
          close();
          UI.toast(n ? `已导入 ${n} 场对阵` : '没有可导入的对阵', n ? 'ok' : 'warn');
          render();
        });
      }
    });
    void modal;
  }

  function go(v) {
    if (!VIEWS[v]) v = 'board';
    if ((NAV[MODE] || []).length && !(NAV[MODE] || []).some(x => x[0] === v)) v = 'board';
    view = v;
    if (location.hash !== '#/' + v) history.replaceState(null, '', '#/' + v);
    render();
    window.scrollTo({ top: 0, behavior: 'instant' in document.documentElement.style ? 'instant' : 'auto' });
  }

  /* ============================================================
   * 事件绑定
   * ============================================================ */
  const ADMIN_ONLY = new Set([
    'pick-side', 'set-active', 'start', 'pause', 'add30', 'lock', 'reopen',
    'reset-match', 'open-result', 'adjust', 'adjust-any', 'del-adjust', 'del-bet',
    'del-futures', 'bulk', 'reset-all', 'clear-sides', 'reset-pwd', 'step-match', 'next-stage'
  ]);

  function bind() {
    document.addEventListener('click', async e => {
      const el = e.target.closest('[data-act]');
      if (!el) return;
      const act = el.dataset.act;
      const mid = el.dataset.match;
      const m = mid ? Store.match(mid) : null;
      if (ADMIN_ONLY.has(act) && !IS_ADMIN) return;

      switch (act) {
        case 'goto': e.preventDefault(); go(el.dataset.view); break;
        case 'pick-side': e.preventDefault(); await pickSide(mid, el.dataset.side); break;
        case 'pick-bettor': e.preventDefault(); UI.Sound.unlock(); await pickBettor(); break;
        case 'pick-market': selectMarket(el.dataset.market); break;
        case 'set-active': await Store.setActive(mid); go('board'); break;
        case 'start': {
          UI.Sound.unlock();
          const r = await Store.startTimer(mid || Store.state.activeMatchId);
          if (r && r.ok !== false) UI.Sound.kickoff();
          break;
        }
        case 'pause': await Store.pauseTimer(mid || Store.state.activeMatchId); break;
        case 'add30': await Store.addTime(mid || Store.state.activeMatchId, 30); break;
        case 'lock': await lockNow(mid || Store.state.activeMatchId); break;
        case 'reopen': bellFired[mid || Store.state.activeMatchId] = false; await Store.reopenMatch(mid || Store.state.activeMatchId); break;
        case 'reset-match': await confirmReset(mid); break;
        case 'open-result': openResultModal(mid); break;
        case 'settle-match': ui.settleId = mid; go('settle'); break;
        case 'adjust': openAdjust(el.dataset.team); break;
        case 'adjust-any': openAdjust(); break;
        case 'del-adjust': {
          const r = await Store.deleteAdjustment(el.dataset.id);
          UI.toast(r.ok ? '已撤销这条调整' : r.msg, r.ok ? 'ok' : 'error');
          break;
        }
        case 'export-points': exportPoints(); break;
        case 'del-bet': {
          const r = await Store.deleteBet(el.dataset.match, el.dataset.bet);
          if (!r.ok) UI.toast(r.msg, 'error');
          break;
        }
        case 'champ-pick': e.preventDefault(); await pickChampTeam(); break;
        case 'champ-quote': e.preventDefault(); quoteChamp(); break;
        case 'champ-bettor': e.preventDefault(); await pickChampBettor(); break;
        case 'champ-bet': e.preventDefault(); await placeChampBet(); break;
        case 'del-futures': {
          const r = await Store.deleteFutures(el.dataset.id);
          UI.toast(r.ok ? '已删除这笔冠军盘注单' : r.msg, r.ok ? 'ok' : 'error');
          break;
        }
        case 'amount': setAmount(el.dataset.val); break;
        case 'champ-amount': e.preventDefault(); setChampAmount(el.dataset.val); break;
        case 'bulk': openBulk(); break;
        case 'expand-bracket': openBracket(); break;
        case 'export': exportFile(); break;
        case 'reset-all': await resetAll(); break;
        case 'clear-sides': await clearSides(); break;
        case 'reset-pwd': await resetPwd(el.dataset.username); break;
        case 'copy-settle': copySettle(m); break;
        case 'export-csv': exportCsv(m); break;
        case 'sim-pick': await pickSim(el.dataset.side); break;
        case 'sim-format': ui.simFormat = +el.dataset.format; render(); break;
        case 'step-match': await stepMatch(+el.dataset.dir); break;
        case 'next-stage': {
          const left = Number(el.dataset.left) || 0;
          if (left > 0) {
            const okGo = await UI.confirmDialog({
              title: '跳到下一轮',
              text: `本轮还有 ${left} 场没打完，确定直接进入下一轮吗？这几场之后仍可以在赛程页补打。`,
              ok: '继续'
            });
            if (!okGo) return;
          }
          bellFired[mid] = false;
          await Store.setActive(mid);
          break;
        }
        case 'logout': await Auth.logout(); break;
        case 'relogin': location.reload(); break;
        default: break;
      }
    });

    /* 表单 */
    document.addEventListener('submit', async e => {
      const champForm = e.target.closest('[data-form="champ"]');
      if (champForm) { e.preventDefault(); await placeChampBet(); return; }
      const form = e.target.closest('[data-form="bet"]');
      if (!form) return;
      e.preventDefault();
      if (form.dataset.busy === '1') return;
      const m = Store.activeMatch();
      const amount = new FormData(form).get('amount');
      const btn = form.querySelector('button[type="submit"]');
      if (btn) btn.disabled = true;
      form.dataset.busy = '1';
      const r = await Store.placeBet(m.id, ui.bettorId, ui.market, amount);
      form.dataset.busy = '0';
      if (btn) btn.disabled = false;
      if (!r.ok) return UI.toast(r.msg, 'error');
      UI.Sound.blip();
      UI.toast(r.msg, 'ok');
      const inp = document.querySelector('.bb-form input[name="amount"]');
      if (inp) { inp.value = ''; inp.focus(); }
    });

    /* 数字 / 开关设置 */
    document.addEventListener('change', async e => {
      const el = e.target;
      if (el.dataset && el.dataset.act === 'duration') {
        await Store.setDuration(el.dataset.match, +el.value);
        render();
        return;
      }
      if (el.dataset && el.dataset.set) {
        const key = el.dataset.set;
        let v;
        if (el.type === 'checkbox') v = el.checked;
        else v = +el.value;
        const r = await Store.updateSettings({ [key]: v });
        if (r && r.ok === false) return UI.toast(r.msg, 'error');
        if (key === 'sound') UI.Sound.setEnabled(v);
        if (key === 'minOdds' || key === 'showProb' || key === 'countdown') render();
        return;
      }
    });

    /* 快捷键 */
    document.addEventListener('keydown', e => {
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName)) return;
      const m = Store.activeMatch();
      if (!m) return;
      if (e.key === 'f' || e.key === 'F') { toggleProjection(); }
      else if (e.key === ' ' && IS_ADMIN) {
        e.preventDefault();
        if (m.timer.running) Store.pauseTimer(m.id); else Store.startTimer(m.id);
      } else if (e.key === 'ArrowRight' && IS_ADMIN) { stepMatch(1); }
      else if (e.key === 'Escape' && document.body.classList.contains('proj')) { toggleProjection(); }
    });

    const soundBtn = document.getElementById('btn-sound');
    if (soundBtn) soundBtn.addEventListener('click', () => {
      const v = !Store.state.settings.sound;
      Store.updateSettings({ sound: v });
      UI.Sound.setEnabled(v);
      UI.Sound.unlock();
      if (v) UI.Sound.blip();
      soundBtn.textContent = v ? '🔔' : '🔕';
      soundBtn.classList.toggle('off', !v);
    });
    const projBtn = document.getElementById('btn-proj');
    if (projBtn) projBtn.addEventListener('click', toggleProjection);

    document.addEventListener('fullscreenchange', () => {
      if (!document.fullscreenElement && document.body.classList.contains('proj')) {
        document.body.classList.remove('proj');
        const pb = document.getElementById('btn-proj');
        if (pb) pb.textContent = '投屏';
        render();
      }
    });

    setInterval(() => {
      const d = new Date();
      const c = document.getElementById('clock');
      if (c) c.textContent = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
      paintSync();
    }, 1000);
    setInterval(() => tickUI(false), 120);
  }

  function selectMarket(id) {
    const m = Store.activeMatch();
    if (ui.bettorId && Store.selfBetBlocked(m, id, ui.bettorId)) {
      UI.toast(`${Store.teamName(ui.bettorId)} 是本场参赛者，不能买自己输`, 'error');
      return;
    }
    ui.market = id;
    document.querySelectorAll('.mkt-cell').forEach(c => c.classList.toggle('sel', c.dataset.market === id));
    document.querySelectorAll('.mkt').forEach(b => b.classList.toggle('sel', b.dataset.market === id));
    syncBetBar();
    const input = document.querySelector('.bb-form input[name="amount"]');
    if (input && !input.disabled) input.focus();
  }

  /* 只更新下注台里的「已选盘口」，避免整页重绘打断输入 */
  function syncBetBar() {
    const m = Store.activeMatch();
    const row = Store.boardOf(m).find(r => r.id === ui.market);
    const lb = document.querySelector('[data-bb-label]');
    const od = document.querySelector('[data-bb-odds]');
    const box = document.querySelector('.bb-mktbox');
    if (lb) lb.textContent = row ? Store.marketLabel(m, ui.market) : '未选择盘口';
    if (od) od.textContent = row ? '1:' + row.odds : '';
    if (box) box.classList.toggle('dead', !row || row.odds <= 1);
  }

  function setAmount(v) {
    const input = document.querySelector('.bb-form input[name="amount"]');
    if (!input) return;
    if (v === 'all') {
      const bal = ui.bettorId ? (Store.balances()[ui.bettorId] || 0) : 0;
      // 金额必须是 10 的倍数，全下时向下取整到整十，余下的零头留在账上
      const all = Math.floor(bal / Store.BET_STEP) * Store.BET_STEP;
      input.value = all > 0 ? all : '';
      if (!ui.bettorId) UI.toast('请先选择下注人', 'warn');
    } else {
      input.value = v;
    }
    input.focus();
  }

  /** 冠军盘的快捷金额档：整十向下取整，余额零头不填进去 */
  function setChampAmount(v) {
    const input = document.querySelector('.champ-form input[name="champ-amount"]');
    if (!input) return;
    if (v === 'all') {
      const bal = ui.champBettor ? (Store.balances()[ui.champBettor] || 0) : 0;
      const all = Math.floor(bal / Store.BET_STEP) * Store.BET_STEP;
      input.value = all > 0 ? all : '';
      if (!ui.champBettor) UI.toast('请先选择下注人', 'warn');
    } else {
      input.value = v;
    }
    input.focus();
  }

  async function pickSim(side) {
    const id = await UI.pickTeam({ title: '选择模拟球队' });
    if (!id) return;
    if (side === 'a') { ui.simA = id; if (ui.simB === id) ui.simB = null; }
    else { ui.simB = id; if (ui.simA === id) ui.simA = null; }
    render();
  }

  async function confirmReset(id) {
    const ok = await UI.confirmDialog({
      title: '重置 ' + id,
      text: '将清空本场注单与赛果，并回滚该场对战力造成的影响。',
      danger: true, ok: '重置'
    });
    if (!ok) return;
    delete bellFired[id];
    const r = await Store.resetMatch(id);
    UI.toast(r.ok ? `${id} 已重置` : r.msg, r.ok ? 'ok' : 'error');
  }

  async function resetAll() {
    const ok = await UI.confirmDialog({
      title: '清空全部赛事',
      text: '所有赛果与注单都会被永久删除，战力回到 1500。账号与阵容保留。',
      danger: true, ok: '全部清空'
    });
    if (!ok) return;
    const r = await Store.resetAll();
    UI.toast(r.ok ? '已重置' : r.msg, r.ok ? 'ok' : 'error');
  }

  async function clearSides() {
    const ok = await UI.confirmDialog({
      title: '清空对战阵容',
      text: '19 场的对阵与赛果会被清空，当场注单也一并作废（投注的积分会退回）。战力、积分调整、冠军盘和账号都保留。清完可以在「赛程」里重新选择对手或批量导入。',
      danger: true, ok: '清空阵容'
    });
    if (!ok) return;
    const r = await Store.clearSides();
    UI.toast(r.ok ? '已清空对阵' : r.msg, r.ok ? 'ok' : 'error');
  }

  async function resetPwd(username) {
    if (!username) return;
    const ok = await UI.confirmDialog({
      title: '重置密码',
      text: `把 ${username} 的密码恢复成初始密码，并强制下次登录时改密。`,
      ok: '重置'
    });
    if (!ok) return;
    const r = await Store.resetPassword(username);
    UI.toast(r.msg, r.ok ? 'ok' : 'error');
  }

  function exportFile() {
    const blob = new Blob([Store.exportJSON()], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `desk-cup-snapshot-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  function copySettle(m) {
    if (!m || !m.result) return;
    const s = Engine.settle(m, Store.teamName);
    const A = Store.team(m.a), B = Store.team(m.b);
    const lines = [
      `【${m.id}】${A.name}(${A.country}) ${m.result.a}:${m.result.b} ${B.name}(${B.country})`,
      `${FORMAT_LABEL[m.format]} · 命中盘口：${s.winningMarkets.map(x => Store.marketLabel(m, x)).join('、')}`,
      `总投注 ${s.stake} · 派彩 ${s.payout}`,
      '—'.repeat(18)
    ];
    s.rows.slice().sort((x, y) => y.payout - x.payout).forEach(r => {
      lines.push(`${r.bettorName}｜${Store.marketLabel(m, r.marketId)}｜1:${r.odds}｜${r.amount} → ${r.win ? '返还 ' + r.payout : '未中'}`);
    });
    lines.push('—'.repeat(18));
    s.people.forEach(p => lines.push(`${p.name}：${p.net >= 0 ? '+' : ''}${p.net}`));
    const txt = lines.join('\n');
    const fallback = () => {
      const ta = document.createElement('textarea');
      ta.value = txt;
      ta.style.cssText = 'position:fixed;top:-999px;left:-999px;';
      document.body.appendChild(ta);
      ta.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      ta.remove();
      UI.toast(ok ? '结算单已复制到剪贴板' : '复制失败，请手动选择文本', ok ? 'ok' : 'error');
    };
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(txt).then(() => UI.toast('结算单已复制到剪贴板', 'ok'), fallback);
    } else fallback();
  }

  function exportCsv(m) {
    if (!m || !m.result) return;
    const s = Engine.settle(m, Store.teamName);
    const head = ['场次', '下注人', '盘口', '赔率', '金额', '结果', '返还'];
    const rows = s.rows.map(r => [m.id, r.bettorName, Store.marketLabel(m, r.marketId), '1:' + r.odds, r.amount, r.win ? '中' : '未中', r.payout]);
    const csv = '\ufeff' + [head, ...rows].map(r => r.join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `settle-${m.id}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  function openBracket() {
    const cols = STAGE_ORDER.map(key => {
      const ms = Store.state.matches.filter(m => m.stage === key);
      return `<div class="br-col">
        <div class="br-col-h"><b>${STAGES[key].label}</b><small>${STAGES[key].tag}</small></div>
        ${ms.map(m => {
        const A = m.a ? Store.team(m.a) : null, B = m.b ? Store.team(m.b) : null;
        const done = m.status === 'done';
        return `<div class="br-match ${done ? 'done' : ''}">
            <div class="br-m ${done && m.result.a > m.result.b ? 'w' : ''}"><i class="br-fl">${A ? flag(A) : ''}</i><span>${A ? esc(A.name) : '待定'}</span><b>${done ? m.result.a : ''}</b></div>
            <div class="br-m ${done && m.result.b > m.result.a ? 'w' : ''}"><i class="br-fl">${B ? flag(B) : ''}</i><span>${B ? esc(B.name) : '待定'}</span><b>${done ? m.result.b : ''}</b></div>
          </div>`;
      }).join('')}
      </div>`;
    }).join('');
    const modal = UI.openModal({ title: '对阵总览', size: 'bracket', body: `<div class="bracket">${cols}</div>` });
    void modal;
  }

  /* 同轮次步进：默认还是按 S1→S2→… 的顺序，
     谁临时离场就按 › 跳过那一场，先把后面的打掉，本轮收尾时再补回来 */
  async function stepMatch(dir) {
    const cur = Store.match(Store.state.activeMatchId) || Store.state.matches[0];
    if (!cur) return;
    const same = Store.state.matches
      .filter(x => x.stage === cur.stage)
      .sort((a, b) => mNum(a) - mNum(b));
    const i = same.findIndex(x => x.id === cur.id);
    const target = same[i + dir];
    if (!target) {
      UI.toast(dir > 0
        ? `${STAGES[cur.stage].label}已经是最后一场`
        : `${STAGES[cur.stage].label}已经是第一场`, 'warn');
      return;
    }
    bellFired[target.id] = false;
    await Store.setActive(target.id);
  }

  function toggleProjection() {
    const on = document.body.classList.toggle('proj');
    if (on) {
      document.documentElement.requestFullscreen?.().catch(() => { });
    } else if (document.fullscreenElement) {
      document.exitFullscreen?.().catch(() => { });
    }
    document.getElementById('btn-proj').textContent = on ? '退出投屏' : '投屏';
  }

  /* ============================================================
   * 启动
   * ============================================================ */
  const NAV = {
    admin: [['board', '盘口'], ['settle', '结算中心'], ['fixtures', '赛程'], ['points', '积分榜'], ['power', '战力榜'], ['settings', '设置']],
    player: [['board', '盘口'], ['mine', '我的账户'], ['settle', '结算中心'], ['fixtures', '赛程'], ['points', '积分榜'], ['power', '战力榜']],
    board: [['board', '盘口'], ['fixtures', '赛程'], ['points', '积分榜'], ['power', '战力榜']]
  };

  function buildNav() {
    const nav = document.getElementById('nav');
    if (!nav) return;
    nav.innerHTML = (NAV[MODE] || NAV.player)
      .map(([v, label]) => `<button data-act="goto" data-view="${v}" class="${v === view ? 'active' : ''}">${label}</button>`)
      .join('');
  }

  function paintHeader() {
    const chip = document.getElementById('user-chip');
    if (chip && Store.me) {
      const t = Store.team(Store.me.id);
      chip.innerHTML = `${t ? flag(t) : ''}<b>${esc(Store.me.name)}</b>${Store.me.isAdmin ? '<em>管理员</em>' : ''}`;
      chip.classList.add('on');
    }
    const btn = document.getElementById('btn-sound');
    if (btn) {
      btn.textContent = Store.state.settings.sound ? '🔔' : '🔕';
      btn.classList.toggle('off', !Store.state.settings.sound);
    }
    if (MODE === 'board') document.body.classList.add('board-mode');
  }

  async function init() {
    const ok = await Auth.gate(MODE);
    if (!ok) return;

    if (!Store.loaded) {
      try {
        await Store.load();
      } catch (e) {
        Auth.fatal(e.message);
        return;
      }
    }

    // 非管理员：下注人永远是自己，不能改
    if (!IS_ADMIN) {
      ui.bettorId = Store.me ? Store.me.id : null;
      ui.champBettor = Store.me ? Store.me.id : null;
    }

    Store.subscribe((s, meta) => {
      checkKickoff();
      // 轮询回来如果一份数据都没变，就别重绘（省得页面一直闪）
      if (meta && meta.force === false) { paintSync(); return; }
      render();
    });
    bind();
    paintHeader();
    buildNav();

    const h = location.hash.replace(/^#\/?/, '');
    if (VIEWS[h] && (NAV[MODE] || []).some(x => x[0] === h)) view = h;

    render();
    Store.startPolling(MODE === 'admin' ? 2000 : 2500);
  }

  return { init, go, render };
})();

document.addEventListener('DOMContentLoaded', App.init);
