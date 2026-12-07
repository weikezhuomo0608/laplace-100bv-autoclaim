// ==UserScript==
// @name         LAPLACE 100BV 市场自动领取
// @namespace    https://github.com/weikezhuomo0608
// @version      0.7.2
// @description  自动领取 LAPLACE 100BV 活动页面的货架卡包与基础包（非官方脚本）。默认仅观察，需在面板手动开启；面板可折叠、可拖动；锁屏后仍可运行。
// @match        https://laplace.live/100bv*
// @grant        GM_setValue
// @grant        GM_getValue
// @run-at       document-idle
// @noframes
// @license      MIT
// @homepageURL  https://github.com/weikezhuomo0608/laplace-100bv-autoclaim
// @supportURL   https://github.com/weikezhuomo0608/laplace-100bv-autoclaim/issues
// @downloadURL  https://raw.githubusercontent.com/weikezhuomo0608/laplace-100bv-autoclaim/main/laplace-100bv-autoclaim.user.js
// @updateURL    https://raw.githubusercontent.com/weikezhuomo0608/laplace-100bv-autoclaim/main/laplace-100bv-autoclaim.user.js
// ==/UserScript==

(() => {
  'use strict';

  /* ======================================================================
   *  可调参数（想改行为基本只看这里）
   * ==================================================================== */
  const TICK_MS = 1000;            // 扫描页面的间隔（毫秒）
  const CLICK_GAP_MS = 700;        // 两次点击之间的最小间隔
  const RETRY_MS = 5000;           // 点击后多久还没反应，判定为「没生效」并重试
  const MAX_RETRY = 5;             // 同一个卡包最多重试几次
  const COOL_MS = 60000;           // 失败后暂停多久再试这个卡包
  const MAX_CONSEC_FAIL = 6;       // 连续失败多少个后自动停止（防疯狂误点）
  const INCLUDE_GOLD = true;       // 是否领取普通黄金包
  const INCLUDE_GOLD_REAL = true;  // 是否领取「黄金真实主播包」
  const AUTO_START = false;        // 新用户默认仅观察，需在面板手动开启自动领取
  const HIGHLIGHT = true;          // 是否给识别到的卡片描边
  const CROSS_TAB_SKIP_MS = 0;     // 跨标签页去重：0=关闭；多开同一账号可设 5000
  const TOAST_WINDOW_MS = 2500;    // 只认「点击之后这段时间内」出现的页面提示
  const SHELF_SLOTS_MAX = 6;       // 货架格数上限：真实页面可能把基础包等固定卡放在同一容器里
  const CLAIM_HOLD_MS = 300000;    // 领成功后，同一张卡在本轮内不再重复点击
  const LOG_KEEP = 60;             // 日志最多保留多少条
  const LOG_SHOW = 8;              // 面板里显示最近多少条

  // 卡包分类关键词（按顺序匹配，先命中先用）
  const KIND_RULES = [
    { kind: 'goldReal', re: /黄金.{0,6}真实|真实.{0,6}黄金/ },   // 必须同时含「黄金」和「真实」，普通「真实主播包」不算
    { kind: 'gold',     re: /黄金/ },
    { kind: 'basic',    re: /(基础|新手|每日|普通|免费|签到|福利)/ },
  ];
  const SHELF_TEXT_RE = /\d+\s*张/;        // 货架卡包的文案特征「N 张」
  const PACK_NAME_RE  = /(包|礼盒|盲盒|扭蛋|宝箱)/;  // 像「卡包」的证据
  const CARD_STATE_RE = /(\d+\s*张)|可领取|已领取|领取成功|后可领|解锁|锁定|售罄|已结束|冷却/;
  const NAV_SEL = 'header, nav, [role="navigation"], footer';
  /* ==================================================================== */

  const TAG = '[100BV 领取]';
  const PANEL_ID = 'lp100bv-panel';

  const ICON_RE = /[\u200b\ufeff✓✔√🔒🔓⏰⏱⏲⏳⌛\u{1F550}-\u{1F55B}]/gu;
  const strip = (s) => (s || '').replace(ICON_RE, '').replace(/\s+/g, '');
  const norm = (s) => (s || '').replace(ICON_RE, ' ').replace(/\s+/g, ' ').trim();
  const CLICKABLE = 'button, [role="button"], a, [class*="btn"], [class*="button"]';
  const TOAST_SEL = '[role="alert"],[role="status"],[class*="toast"],[class*="Toast"],[class*="snackbar"],[class*="notification"],[class*="message"],[class*="Message"],[class*="alert"],[class*="tip"]';
  const TOAST_OK_RE = /领取成功|成功领取|已领取|已放入|获得/;
  const TOAST_ERR_RE = /失败|错误|不足|已售罄/;
  const isVisible = (el) => !!(el && (el.offsetWidth || el.offsetHeight || el.getClientRects().length));

  /* ------------------------------ 持久化 ------------------------------ */
  const store = {
    get(k, d) {
      try {
        if (typeof GM_getValue === 'function') {
          const v = GM_getValue(k);
          if (v !== undefined) return v;
        }
      } catch (e) { /* 退回 localStorage */ }
      try {
        const raw = localStorage.getItem('lp100bv_' + k);
        return raw === null ? d : JSON.parse(raw);
      } catch (e) { return d; }
    },
    set(k, v) {
      try {
        if (typeof GM_setValue === 'function') { GM_setValue(k, v); return; }
      } catch (e) { /* 退回 localStorage */ }
      try { localStorage.setItem('lp100bv_' + k, JSON.stringify(v)); } catch (e) { /* ignore */ }
    },
  };

  /* ------------------------------ 运行状态 ---------------------------- */
  let enabled = store.get('enabled', AUTO_START);
  let collapsed = store.get('collapsed', false);
  let stopped = false;
  let consecFail = 0;
  let lastClickAt = 0;
  let lastClicked = null;          // 最近一次点开的卡包
  let lastTickAt = 0;
  let lastSeenAny = Date.now();    // 页面刚载入时不要立刻报「未识别到卡包」
  let warnedNoItem = false;
  let lastSkipped = [];

  const registry = new Map();      // 卡片元素 -> 条目
  let shelfRoot = null;           // 记住货架容器：货架卡片被领完后不会把别的卡误判成货架
  const crossClaims = new Map();   // nameKey -> 时间戳（其他标签页刚点过）
  const stats = { shelf: 0, basic: 0, gold: 0, goldReal: 0, fail: 0, day: new Date().toDateString() };
  const logs = [];

  // 当日统计持久化：刷新页面不再归零
  (function restoreStats() {
    const s = store.get('stats', null);
    if (s && typeof s === 'object' && s.day === stats.day) {
      stats.shelf = s.shelf || 0; stats.basic = s.basic || 0;
      stats.gold = s.gold || 0; stats.goldReal = s.goldReal || 0; stats.fail = s.fail || 0;
    }
  })();
  function saveStats() {
    store.set('stats', {
      day: stats.day, shelf: stats.shelf, basic: stats.basic,
      gold: stats.gold, goldReal: stats.goldReal, fail: stats.fail,
    });
  }

  function log(msg) {
    const time = new Date().toLocaleTimeString('zh-CN', { hour12: false });
    const type = msg.charAt(0) === '✔' ? 'ok' : (msg.charAt(0) === '✘' ? 'err' : (msg.charAt(0) === '⚠' ? 'warn' : 'info'));
    logs.push({ time: time, msg: msg, type: type });
    while (logs.length > LOG_KEEP) logs.shift();
    console.log(TAG, msg);
    renderLog();
  }

  function resetDay() {
    const d = new Date().toDateString();
    if (stats.day !== d) {
      stats.day = d; stats.shelf = 0; stats.basic = 0;
      stats.gold = 0; stats.goldReal = 0; stats.fail = 0;
      saveStats();
    }
  }

  function setEnabled(v, quiet) {
    enabled = !!v;
    stopped = false;
    consecFail = 0;
    store.set('enabled', enabled);
    if (!enabled) for (const e of registry.values()) { e.pending = false; e.attempts = 0; }
    if (!quiet) log(enabled ? '▶ 自动领取已开启' : '⏸ 自动领取已关闭（仅观察）');
  }

  function kindEnabled(kind) {
    if (kind === 'gold') return INCLUDE_GOLD;
    if (kind === 'goldReal') return INCLUDE_GOLD_REAL;
    return true;
  }

  /* =========================== 页面识别 =========================== */

  function isClaimLabel(t) {
    if (!t || t.length > 8) return false;
    if (!t.includes('领取')) return false;
    if (t.includes('已')) return false;   // 已领取 / 已领取过
    return t.endsWith('领取');
  }

  // 已领的按钮（「已领取」「✓ 已领取」）。这类卡也要纳入识别，否则货架格子会从列表里消失
  function isDoneLabel(t) {
    if (!t || t.length > 12) return false;
    if (!t.includes('领取') && !t.includes('已领')) return false;
    return !isClaimLabel(t);
  }

  // 容器内「最内层」的领取类按钮（可点的「领取」和已领的「已领取」都算）
  function actionButtons(el) {
    const out = [];
    const all = el.querySelectorAll(CLICKABLE);
    for (const e of all) {
      const t = strip(e.textContent);
      if (!isClaimLabel(t) && !isDoneLabel(t)) continue;
      let inner = false;
      for (const c of e.querySelectorAll(CLICKABLE)) {
        const ct = strip(c.textContent);
        if (isClaimLabel(ct) || isDoneLabel(ct)) { inner = true; break; }
      }
      if (!inner) out.push(e);
    }
    return out;
  }
  const actionBtnCount = (el) => actionButtons(el).length;

  // 从卡片文案里抽名字：去掉数字、倒计时、状态词等易变部分
  function extractName(text) {
    let t = text;
    t = t.replace(/\d{1,2}\s*[:：]\s*\d{2}/g, ' ');           // 05:00
    t = t.replace(/\d+\s*(?:分钟|秒)(?:后)?/g, ' ');
    t = t.replace(/\d+\s*张卡?/g, ' ');                       // N 张 / N 张卡
    t = t.replace(/[×xX*]\s*\d+/g, ' ');                        // ×N
    t = t.replace(/[\u4e00-\u9fa5A-Za-z]{0,4}\s*\d{1,4}\s*解锁/g, ' ');   // 等级 400 解锁
    t = t.replace(/已领取过|已领取|领取成功|现在可领取|现在可领|现在领取|立即可领取|立即可领|立即领取|可领取|再领取|再领|可领|未解锁|解锁中|需解锁|锁定|冷却中|冷却|售罄|已结束|结束后|后可领取|后可领|后可/g, ' ');
    t = t.replace(/领取/g, ' ');
    t = t.replace(/[|:：、,，.。!！?？~～·・\-—_/\\()（）\[\]【】<>《》"'"']/g, ' ');
    const segs = t.split(/\s+/).map((s) => s.trim()).filter(Boolean);
    // 保留含中文的片段，以及「3D」「Lv5」这类字母+数字混排
    const keep = segs.filter((s) => /[\u4e00-\u9fa5]/.test(s) || (/[A-Za-z]/.test(s) && /\d/.test(s)));
    const pool = keep.length ? keep : segs;
    let name = pool.slice(0, 2).join('').slice(0, 18);
    name = name.replace(/(卡卡|包包|礼礼|盒盒)/g, (m) => m[0]);
    return name;
  }

  // 向上找所属卡片。必须像一张卡：名字像卡包，或文案带卡包状态词。
  // 认不出来就返回 null —— 宁可漏领，也不误点「每日领取」之类无关按钮。
  function findCard(btn) {
    let el = btn.parentElement;
    for (let i = 0; i < 12 && el && el !== document.body; i++, el = el.parentElement) {
      const t = norm(el.innerText || el.textContent || '');
      if (!t) continue;
      if (t.length > 400) break;
      if (el.closest(NAV_SEL)) return null;      // 导航栏里的「领取」不是卡包
      if (actionBtnCount(el) !== 1) continue;
      const name = extractName(t);
      if (!name) continue;
      if (!PACK_NAME_RE.test(name) && !CARD_STATE_RE.test(t)) continue;
      return { el, t, name };
    }
    return null;
  }

  function kindOf(it, inGrid) {
    const name = it.name || '';
    const text = it.text || '';
    // 名字像「基础包 / 新手包」且没写「N 张」=> 基础包，即使它排在货架里
    const basicName = KIND_RULES.some((r) => r.kind === 'basic' && r.re.test(name));
    if (basicName && !SHELF_TEXT_RE.test(text)) return 'basic';
    // 位置优先：摆在货架格子里的就是货架卡，哪怕这一格摆的是「黄金真实主播包」，
    // 货架永远是 6 格，不能因为某格摆的是黄金包就把货架算少一格。
    if (inGrid) return 'shelf';
    // 不在货架里的，才按名字分类
    for (const rule of KIND_RULES) {
      if (!rule.re.test(name)) continue;
      if (rule.kind === 'basic' && SHELF_TEXT_RE.test(text)) break;  // 写着「N 张」的算货架
      return rule.kind;
    }
    if (SHELF_TEXT_RE.test(text)) return 'shelf';
    return 'basic';
  }

  function collect() {
    const skipped = [];
    const items = [];
    const seen = new Set();
    let node;
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while ((node = walker.nextNode())) {
      const raw = node.nodeValue || '';
      if (!raw.includes('领取') && !raw.includes('已领')) continue;
      const parent = node.parentElement;
      if (!parent || parent.closest('#' + PANEL_ID)) continue;   // 跳过脚本自己的面板
      const label = strip(raw);
      const claimable = isClaimLabel(label);
      const done = isDoneLabel(label);
      if (!claimable && !done) continue;
      const btn = parent.closest(CLICKABLE);
      if (!btn) { skipped.push(label); continue; }
      if (seen.has(btn)) continue;
      seen.add(btn);
      const card = findCard(btn);
      if (!card) { skipped.push(label); continue; }
      items.push({ btn, el: card.el, text: card.t, name: card.name, claimable: claimable });
    }

    // T5① 找货架容器：
    // 页面里文字和按钮常常包在内层容器里（.col / .card-content），按「内层容器」
    // 分组的话每张卡各自成组，货架整体永远认不出来。换个办法：对每个按钮向上找
    // 第一个「装着 ≥2 个领取按钮」的祖先，把它当候选；票数最多的那个就是货架容器。
    const vote = new Map();
    for (const it of items) {
      let el = it.btn.parentElement;
      for (let i = 0; i < 8 && el; i++, el = el.parentElement) {
        if (actionBtnCount(el) >= 2) { vote.set(el, (vote.get(el) || 0) + 1); break; }
      }
    }
    let grid = null;
    let best = -1;
    for (const [el, v] of vote) {
      const score = v * 1000 + actionBtnCount(el);
      if (score > best) { best = score; grid = el; }
    }
    if (grid) shelfRoot = grid;
    else if (shelfRoot && !shelfRoot.isConnected) shelfRoot = null;

    for (const it of items) {
      it.kind = kindOf(it, !!(shelfRoot && shelfRoot.contains(it.el)));
    }
    return { items, skipped };
  }

  // 判断卡片当前状态
  function classifyState(text, btn, hasBtn) {
    const t = norm(text || '');
    if (!t) return { state: 'unknown' };
    if (/已领取|领取成功/.test(t)) return { state: 'done' };
    // 「等级 400 解锁」「Lv.400 解锁」「未解锁」… 都算没解锁；「已解锁」不算
    if (/(?<!已)解锁|锁定|售罄|已结束|未开放/.test(t)) {
      const m = t.match(/([\u4e00-\u9fa5A-Za-z]{0,6}\s*\d{1,4}\s*解锁)/);
      return { state: 'locked', text: m ? m[1] : '' };
    }
    let m = t.match(/(\d{1,2})\s*[:：]\s*(\d{2})\s*后可领取?/);
    if (!m) {
      const anyTime = t.match(/(\d{1,2})\s*[:：]\s*(\d{2})/);
      if (anyTime && /可领|冷却|刷新|分钟后/.test(t)) m = anyTime;
    }
    if (m) {
      const total = (+m[1] * 60 + +m[2]);
      // 00:00 表示倒计时已经结束。有些站点的倒计时停在 00:00 不再刷新文案，
      // 如果把它当成「冷却中」，这张卡就永远不会被再领取、计数也永远停在 1。
      // 所以 00:00 时不判冷却，改为按按钮的实际状态决定能不能领。
      if (total > 0) return { state: 'cooldown', waitMs: total * 1000, text: m[1] + ':' + m[2] };
    }
    if (!hasBtn) return { state: 'done' };        // 领取按钮没了 => 已经领走
    if (btn && (btn.disabled || btn.getAttribute('aria-disabled') === 'true' || btn.classList.contains('disabled'))) {
      return { state: 'disabled' };
    }
    return { state: 'ready' };
  }

  function readCountdown() {
    const body = document.body.innerText || '';
    let m = body.match(/货架[^\n]{0,16}?(\d{1,2}:\d{2})/);
    if (m) return m[1];
    m = body.match(/(\d{1,2}:\d{2})[^\n]{0,12}?(?:货架|刷新)/);
    return m ? m[1] : '—';
  }

  /* =========================== 状态机 =========================== */

  function makeEntry(it) {
    return {
      el: it.el, btn: it.btn, name: it.name, kind: it.kind, text: it.text,
      state: 'ready', info: null,
      pending: false, attempts: 0, lastClick: 0, coolUntil: 0, claimed: false, claimedAt: 0, claimedKind: null,
      nameKey: it.name,
    };
  }

  function refreshEntry(e, it) {
    const prev = e.state;
    e.btn = it.btn; e.name = it.name; e.kind = it.kind; e.text = it.text;
    e.info = classifyState(it.text, it.btn, !!it.btn);
    e.state = e.info.state;
    e.nameKey = e.name;
    const inShelf = !!(shelfRoot && shelfRoot.contains(e.el));
    // 摆在货架格子里的，一律算货架（哪怕名字是黄金包）
    if (inShelf) {
      e.kind = 'shelf';
    } else if (e.prevKind === 'shelf' && e.kind !== 'shelf' && !/(基础|新手|每日|普通|免费|签到|福利)/i.test(e.name)) {
      e.kind = 'shelf';   // 本来就是货架卡，保持不变，免得今日计数在两个桶之间来回跳
    } else if (e.kind === 'basic' && (e.prevKind === 'gold' || e.prevKind === 'goldReal')) {
      if (!/(基础|新手|每日|普通|免费|签到|福利)/i.test(e.name)) e.kind = e.prevKind;
    }
    e.prevKind = e.kind;
    // 只有「领完了又变可领」才算新的一轮，单纯的禁用/锁定不清零重试次数
    if (e.state === 'ready' && (prev === 'done' || prev === 'cooldown')) {
      e.pending = false; e.attempts = 0; e.coolUntil = 0; e.claimed = false;
    }
  }

  // 直接读卡片元素的实时文案刷新状态。
  // 领取后按钮会被移除或改成「已领取」，卡片就不再出现在扫描结果里，
  // 只靠扫描结果刷新状态会让领取永远结算不了 —— 所以这里以元素为准。
  function refreshLive(e) {
    if (!e.el.isConnected) { e.state = 'vanished'; return; }
    e.text = norm(e.el.innerText || e.el.textContent || '');
    const btn = actionButtons(e.el).find((b) => isClaimLabel(strip(b.textContent)));
    if (btn) e.btn = btn;
    e.info = classifyState(e.text, e.btn, !!btn);
    e.state = e.info.state;
    // 已经领过、但卡片文案还没变 -> 本轮不再点它，防止重复领取/重复计数
    if (e.claimed && (e.state !== 'ready' || Date.now() - e.claimedAt > CLAIM_HOLD_MS)) {
      e.claimed = false;
    }
  }

  // 把当前扫描结果并入登记表；元素被重建时按同名接管，点击次数不丢
  function updateRegistry(items) {
    const used = new Set();
    const nameCount = {};
    for (const it of items) {
      const k = it.kind + '|' + it.name;
      nameCount[k] = (nameCount[k] || 0) + 1;
    }
    for (const it of items) {
      let e = registry.get(it.el);
      if (!e) {
        // 同名且元素已失联的旧记录接管（保留点击次数与待结算状态）
        const cands = [...registry.values()].filter(
          (c) => !used.has(c) && !c.el.isConnected && c.name === it.name
        );
        if (cands.length === 1 && nameCount[it.kind + '|' + it.name] === 1) {
          e = cands[0];
          registry.delete(e.el);
          e.el = it.el; e.btn = it.btn;
        }
      }
      if (!e) e = makeEntry(it);
      registry.set(it.el, e);
      refreshEntry(e, it);
      used.add(e);
    }
    const orphans = [];
    for (const [el, e] of registry) {
      if (used.has(e)) continue;
      if (el.isConnected) continue;
      if (e.pending) { orphans.push(e); continue; }
      registry.delete(el);
    }
    return orphans;
  }

  function success(e) {
    e.pending = false;
    e.attempts = 0;
    e.coolUntil = 0;
    consecFail = 0;
    const kind = e.claimedKind || e.kind;   // T5② 用点击时确定的归属
    stats[kind] = (stats[kind] || 0) + 1;
    saveStats();
    e.claimed = true;
    e.claimedAt = Date.now();
    log('✔ 已领取 · ' + cardLabel(e));
  }

  function giveUp(e, now) {
    e.pending = false;
    e.attempts = 0;
    e.coolUntil = now + COOL_MS;
    stats.fail++;
    consecFail++;
    saveStats();
    log('✘ ' + cardLabel(e) + ' 多次点击未生效，暂停 ' + Math.round(COOL_MS / 1000) + ' 秒');
    if (consecFail >= MAX_CONSEC_FAIL && enabled) {
      setEnabled(false, true);
      stopped = true;
      log('⏸ 连续失败过多，已自动停止，点面板可重新开启');
    }
  }

  // 结算上一次点击
  function settle(orphans, onPage) {
    for (const e of registry.values()) {
      if (!e.pending) continue;
      if (e.state === 'done' || e.state === 'cooldown') { success(e); continue; }
      if (e.state === 'ready') continue;             // 还显示可领 -> 由 tryClick 决定是否重试
      if (e.state === 'vanished') continue;          // 卡片整个消失 -> 交给下面的 orphan 分支
      if (e.state === 'unknown') continue;           // 还没渲染出来 -> 等下一轮
      // 锁定/禁用：不放弃这次点击，继续等结果；等重试用尽再判定失败（见 tryClick）
    }
    // 卡片元素整个消失（领取后被移除）=> 视为已领取。
    // 但同名卡片还在的话只是页面重渲染，不算领到了。
    if (onPage) {
      const alive = new Set([...registry.values()].filter((e) => e.el.isConnected).map((e) => e.name));
      for (const e of orphans) {
        if (!e.pending) continue;
        if (alive.has(e.name)) continue;
        e.pending = false;
        success(e);
      }
    }
  }

  function tryClick(now) {
    if (now - lastClickAt < CLICK_GAP_MS) return;
    for (const e of registry.values()) {
      if (!kindEnabled(e.kind)) continue;
      if (!e.btn || !e.btn.isConnected || !isVisible(e.btn)) {
        // 按钮没了：如果还在待结算且重试用尽，就记一次失败
        if (e.pending && now - e.lastClick >= RETRY_MS && e.attempts >= MAX_RETRY) giveUp(e, now);
        continue;
      }
      if (now < e.coolUntil) continue;
      const crossAt = crossClaims.get(e.nameKey) || 0;
      if (crossAt && now - crossAt < CROSS_TAB_SKIP_MS) continue;
      if (e.pending) {
        if (now - e.lastClick < RETRY_MS) continue;
        // 重试用尽，或已经等了足够久还没有结果，都判定为没生效
        if (e.attempts >= MAX_RETRY || now - e.lastClick >= MAX_RETRY * RETRY_MS) { giveUp(e, now); continue; }
        if (e.state !== 'ready') continue;   // 状态还没定（禁用/锁定/未渲染），继续等
        doClick(e, now);
        return;
      }
      if (e.state !== 'ready') continue;
      if (e.claimed) continue;    // 本轮已经领过了
      doClick(e, now);
      return;   // 一拍只点一个
    }
  }

  function doClick(e, now) {
    const btn = e.btn;
    try { btn.scrollIntoView({ block: 'nearest', behavior: 'instant' }); } catch (err) { /* ignore */ }
    e.claimedKind = e.kind;      // T5② 点击时确定归属，之后不随文案变化
    fireClick(btn);
    e.lastClick = now;
    e.attempts++;
    e.pending = true;
    lastClickAt = now;
    lastClicked = e;
    log('点击 · ' + cardLabel(e) + '（第 ' + e.attempts + ' 次）');
    try { if (bc) bc.postMessage({ type: 'click', nameKey: e.nameKey }); } catch (err) { /* ignore */ }
  }

  // 先派发按下/抬起事件，再触发 click，兼容只监听鼠标事件的组件
  function fireClick(btn) {
    const r = btn.getBoundingClientRect();
    const opts = {
      bubbles: true, cancelable: true, composed: true, button: 0,
      clientX: r.left + r.width / 2, clientY: r.top + r.height / 2,
    };
    const PE = typeof PointerEvent === 'function' ? PointerEvent : MouseEvent;
    for (const pair of [['pointerdown', PE], ['mousedown', MouseEvent], ['pointerup', PE], ['mouseup', MouseEvent]]) {
      try { btn.dispatchEvent(new pair[1](pair[0], opts)); } catch (err) { /* ignore */ }
    }
    try { btn.click(); } catch (err) { /* ignore */ }
  }

  /* --------------------------- 页面提示（toast） --------------------------- */
  // 只认「点击之后 TOAST_WINDOW_MS 内出现」的提示，且只结算刚点的那一个卡包，
  // 避免页面上无关的提示（关注成功、升级成功…）造成假成功。
  const toastSeen = new Map();   // 文本 -> 首次出现时间
  function scanToasts(now) {
    const ok = [];
    const err = [];
    const alive = new Set();
    for (const el of document.querySelectorAll(TOAST_SEL)) {
      if (el.closest('#' + PANEL_ID)) continue;
      const t = norm(el.textContent || '');
      if (!t || t.length > 40) continue;
      if (!TOAST_OK_RE.test(t) && !TOAST_ERR_RE.test(t)) continue;
      alive.add(t);
      if (toastSeen.has(t)) continue;           // 同一条提示只认一次
      toastSeen.set(t, now);
      const gap = now - lastClickAt;
      if (gap < -300 || gap > TOAST_WINDOW_MS) continue;   // 不是我们这次点击引发的
      if (TOAST_ERR_RE.test(t)) err.push(t); else ok.push(t);
    }
    for (const t of [...toastSeen.keys()]) if (!alive.has(t)) toastSeen.delete(t);
    return { ok, err };
  }

  function handleToasts(fresh) {
    for (const t of fresh.err) {
      log('⚠ 页面提示：' + t);
      const e = lastClicked;
      if (e && e.pending) {
        e.pending = false;
        e.attempts = 0;
        e.coolUntil = Date.now() + COOL_MS;
        stats.fail++;
        consecFail++;
        saveStats();
      }
    }
    for (const t of fresh.ok) {
      const e = lastClicked;
      if (e && e.pending) success(e);      // 领成功由 success() 统一记一行日志
      else log('✔ 页面提示：' + t);
    }
  }

  /* ------------------------------ 跨标签页 ------------------------------ */
  let bc = null;
  try {
    if (typeof BroadcastChannel === 'function') {
      bc = new BroadcastChannel('lp100bv');
      bc.onmessage = (ev) => {
        const d = ev && ev.data;
        if (!d || d.type !== 'click' || !d.nameKey) return;
        crossClaims.set(d.nameKey, Date.now());
        for (const [k, ts] of crossClaims) if (Date.now() - ts > 60000) crossClaims.delete(k);
      };
    }
  } catch (err) { bc = null; }

  /* ------------------------------ 描边 ------------------------------ */
  function highlight() {
    if (!HIGHLIGHT) return;
    const color = {
      ready: '#4ade80', cooldown: '#facc15', done: 'rgba(160,160,160,0.6)',
      locked: '#f87171', disabled: '#f87171', excluded: '#f87171', unknown: '#8a8a8a',
    };
    for (const e of registry.values()) {
      if (!e.el.isConnected) continue;
      const c = color[e.state] || '#ffffff';
      if (e.el.dataset.lpMark !== c) {
        e.el.dataset.lpMark = c;
        e.el.style.outline = '1px dashed ' + c;
        e.el.style.outlineOffset = '2px';
      }
    }
  }

    /* ============================== 面板 ============================== */
  const C = {
    bg: 'rgba(16,20,16,0.96)',
    line: 'rgba(255,255,255,0.09)',
    fg: '#e8efe8',
    muted: '#9aaba0',
    dim: '#6f7f6f',
    ok: '#5fd97f',
    warn: '#f2c14e',
    err: '#f2777a',
    info: '#7cc0ff',
  };
  const KIND_STYLE = {
    shelf: { bg: 'rgba(95,217,127,0.13)', fg: '#79dd99', label: '货架' },
    basic: { bg: 'rgba(124,192,255,0.13)', fg: '#8fcbff', label: '基础' },
    gold: { bg: 'rgba(242,193,78,0.15)', fg: '#f0c568', label: '黄金' },
    goldReal: { bg: 'rgba(255,150,80,0.15)', fg: '#ffa86a', label: '真实黄金' },
  };
  const STATE_STYLE = {
    ready: { fg: C.ok, label: '可领取' },
    done: { fg: C.dim, label: '已领取' },
    cooldown: { fg: C.warn, label: '冷却中' },
    locked: { fg: C.err, label: '未解锁' },
    disabled: { fg: C.dim, label: '按钮禁用' },
    unknown: { fg: C.dim, label: '未渲染' },
    excluded: { fg: C.dim, label: '已排除' },
  };
  const LOG_COLOR = { ok: C.ok, err: C.err, warn: C.warn, info: C.muted };
  const MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

  function mk(tag, style, text) {
    const n = document.createElement(tag);
    n.style.boxSizing = 'border-box';
    if (style) Object.assign(n.style, style);
    if (text !== undefined && text !== null) n.textContent = text;
    return n;
  }

  function chip(text, bg, fg) {
    return mk('span', {
      display: 'inline-block', padding: '2px 7px', borderRadius: '6px', margin: '0 4px 4px 0',
      fontSize: '11px', lineHeight: '1.5', whiteSpace: 'nowrap', maxWidth: '100%',
      overflow: 'hidden', textOverflow: 'ellipsis', background: bg, color: fg,
    }, text);
  }

  function sectionLabel(text) {
    const wrap = mk('div', {
      fontSize: '10px', color: C.dim, letterSpacing: '1px', margin: '10px 0 5px',
      display: 'flex', justifyContent: 'space-between', alignItems: 'center',
    });
    wrap.append(mk('span', null, text), mk('span', { opacity: '0.85' }, ''));
    wrap.right = wrap.lastChild;
    return wrap;
  }

  const style = document.createElement('style');
  style.textContent = '@keyframes lp100bv-pulse{0%,100%{opacity:1}50%{opacity:.45}}';
  document.head.appendChild(style);

  const panel = mk('div', {
    position: 'fixed', right: '14px', bottom: '14px', zIndex: '2147483647',
    color: C.fg, textAlign: 'left',
  });
  panel.id = PANEL_ID;
  // 站点的全局样式可能覆盖字体/配色，这里用 !important 钉死，避免面板被串色
  panel.style.setProperty('font', '12px/1.5 system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif', 'important');
  panel.style.setProperty('color', C.fg, 'important');
  panel.style.setProperty('text-align', 'left', 'important');
  panel.style.setProperty('letter-spacing', 'normal', 'important');
  panel.style.setProperty('word-spacing', 'normal', 'important');
  panel.style.setProperty('text-indent', '0', 'important');
  panel.style.setProperty('font-variant-numeric', 'tabular-nums', 'important');

  /* ---------- 收起后只留一个小按钮 ---------- */
  const fab = mk('button', {
    display: 'none', width: '54px', height: '54px', borderRadius: '16px', cursor: 'pointer',
    flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '4px',
    background: C.bg, color: C.fg, border: '1px solid ' + C.line,
    boxShadow: '0 6px 20px rgba(0,0,0,0.55)', font: '10px/1 system-ui, sans-serif', padding: '0',
  });
  fab.type = 'button';
  fab.style.setProperty('font-family', 'inherit', 'important');
  const fabDot = mk('span', { width: '10px', height: '10px', borderRadius: '50%', background: C.ok, display: 'block' });
  fab.append(fabDot, mk('span', null, '100BV'));

  /* ---------- 展开后的面板 ---------- */
  const box = mk('div', {
    width: '330px', maxWidth: 'calc(100vw - 28px)', background: C.bg,
    border: '1px solid ' + C.line, borderRadius: '14px',
    maxHeight: 'calc(100vh - 28px)', overflowX: 'hidden', overflowY: 'auto',
    boxShadow: '0 12px 36px rgba(0,0,0,0.55)', backdropFilter: 'blur(10px)',
  });
  box.id = PANEL_ID + '-box';
  box.style.setProperty('background', C.bg, 'important');
  box.style.setProperty('color', C.fg, 'important');
  box.style.setProperty('border', '1px solid ' + C.line, 'important');
  box.style.setProperty('border-radius', '14px', 'important');
  box.style.setProperty('box-shadow', '0 12px 36px rgba(0,0,0,0.55)', 'important');
  box.style.setProperty('font-family', 'system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif', 'important');
  box.style.setProperty('font-size', '12px', 'important');
  box.style.setProperty('line-height', '1.5', 'important');

  const head = mk('div', {
    display: 'flex', alignItems: 'center', gap: '8px', padding: '9px 12px',
    cursor: 'move', userSelect: 'none', touchAction: 'none',
    background: 'rgba(255,255,255,0.035)', borderBottom: '1px solid ' + C.line,
  });
  const headDot = mk('span', { width: '8px', height: '8px', borderRadius: '50%', background: C.ok, flex: '0 0 auto' });
  const headBadge = mk('span', {
    fontSize: '10px', padding: '2px 8px', borderRadius: '999px', whiteSpace: 'nowrap',
    background: 'rgba(95,217,127,0.14)', color: C.ok,
  }, '运行中');
  headBadge.id = 'lp100bv-badge';
  const foldBtn = mk('button', {
    width: '22px', height: '22px', lineHeight: '1', padding: '0', cursor: 'pointer',
    background: 'rgba(255,255,255,0.06)', color: C.muted, border: '1px solid ' + C.line,
    borderRadius: '6px', fontSize: '12px', flex: '0 0 auto',
  }, '－');
  foldBtn.type = 'button';
  foldBtn.style.setProperty('font-family', 'inherit', 'important');
  head.append(headDot, mk('div', { fontWeight: '600', fontSize: '12px', letterSpacing: '0.2px', flex: '1' }, '100BV 自动领取'), headBadge, foldBtn);

  const body = mk('div', { padding: '10px 12px 0' });

  const tileRow = mk('div', { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px' });
  function tile(label, id) {
    const t = mk('div', {
      background: 'rgba(255,255,255,0.04)', border: '1px solid ' + C.line,
      borderRadius: '9px', padding: '6px 9px',
    });
    const v = mk('div', { fontSize: '15px', fontWeight: '600', marginTop: '1px', fontVariantNumeric: 'tabular-nums' }, '—');
    v.id = id;
    t.append(mk('div', { fontSize: '10px', color: C.dim }, label), v);
    return t;
  }
  const tileCountdown = tile('货架刷新', 'lp100bv-cd');
  const tileShelf = tile('货架已领', 'lp100bv-shelf');
  const tileToday = tile('今日领取', 'lp100bv-today');
  const tileFail = tile('失败', 'lp100bv-fail');
  tileRow.append(tileCountdown, tileShelf, tileToday, tileFail);

  const kindLine = mk('div', {
    padding: '9px 0 0', fontSize: '11px', color: C.muted,
    display: 'flex', flexWrap: 'wrap', gap: '10px',
  });
  kindLine.id = 'lp100bv-kinds';

  const warnEl = mk('div', { fontSize: '11px', color: C.warn, marginTop: '6px', display: 'none' });
  warnEl.id = 'lp100bv-warn';

  const readyLabel = sectionLabel('当前可领');
  const readyChips = mk('div', {});
  readyChips.id = 'lp100bv-ready';

  const lockLabel = sectionLabel('未解锁');
  const lockList = mk('div', {});
  lockList.id = 'lp100bv-locked';

  const itemsLabel = sectionLabel('识别明细');
  const itemsList = mk('div', {
    maxHeight: '132px', overflowY: 'auto', scrollbarWidth: 'thin', scrollbarColor: 'rgba(255,255,255,0.18) transparent',
  });
  itemsList.id = 'lp100bv-items';

  body.append(tileRow, kindLine, warnEl, readyLabel, readyChips, lockLabel, lockList, itemsLabel, itemsList);

  const btnRow = mk('div', { padding: '12px 12px 10px', display: 'flex', gap: '6px' });
  const toggleBtn = mk('button', {
    flex: '1', padding: '6px 10px', cursor: 'pointer', borderRadius: '8px',
    border: '1px solid rgba(242,119,122,0.5)', background: 'rgba(242,119,122,0.16)',
    color: '#ffb3b5', font: '12px system-ui, sans-serif',
  }, '关闭自动领取');
  toggleBtn.type = 'button';
  toggleBtn.id = 'lp100bv-toggle';
  toggleBtn.style.setProperty('font-family', 'inherit', 'important');
  const diagBtn = mk('button', {
    padding: '6px 12px', cursor: 'pointer', borderRadius: '8px',
    border: '1px solid ' + C.line, background: 'rgba(255,255,255,0.06)',
    color: C.muted, font: '12px system-ui, sans-serif',
  }, '复制诊断');
  diagBtn.type = 'button';
  diagBtn.style.setProperty('font-family', 'inherit', 'important');
  const resetBtn = mk('button', {
    padding: '6px 10px', cursor: 'pointer', borderRadius: '8px',
    border: '1px solid ' + C.line, background: 'rgba(255,255,255,0.04)',
    color: C.dim, font: '12px system-ui, sans-serif',
  }, '清零');
  resetBtn.type = 'button';
  resetBtn.style.setProperty('font-family', 'inherit', 'important');
  btnRow.append(toggleBtn, diagBtn, resetBtn);

  const logLabel = sectionLabel('运行日志');
  const logList = mk('div', {
    maxHeight: '116px', overflowY: 'auto', scrollbarWidth: 'thin', scrollbarColor: 'rgba(255,255,255,0.18) transparent',
    borderTop: '1px solid ' + C.line, paddingTop: '6px', marginTop: '10px',
  });
  logList.id = 'lp100bv-log';

  box.append(head, body, btnRow, logLabel, logList);
  panel.append(fab, box);
  document.body.appendChild(panel);

  /* --------------------------- 折叠 / 展开 --------------------------- */
  function applyCollapse() {
    fab.style.display = collapsed ? 'flex' : 'none';
    box.style.display = collapsed ? 'none' : 'block';
  }
  foldBtn.addEventListener('click', (ev) => {
    ev.stopPropagation();
    collapsed = true;
    store.set('collapsed', true);
    applyCollapse();
  });
  fab.addEventListener('click', () => {
    collapsed = false;
    store.set('collapsed', false);
    applyCollapse();
  });

  /* ------------------------------ 拖动 ------------------------------ */
  const savedPos = store.get('pos', null);
  if (savedPos && typeof savedPos.left === 'number') {
    // 位置可能来自另一块屏幕/更大的窗口，夹回当前窗口内，免得面板找不回来
    const maxX = Math.max(4, (window.innerWidth || 1280) - 70);
    const maxY = Math.max(4, (window.innerHeight || 800) - 50);
    panel.style.left = Math.max(4, Math.min(maxX, savedPos.left)) + 'px';
    panel.style.top = Math.max(4, Math.min(maxY, savedPos.top)) + 'px';
    panel.style.right = 'auto';
    panel.style.bottom = 'auto';
  }
  let drag = null;
  panel.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0) return;
    if (ev.target.closest('button')) return;
    const r = panel.getBoundingClientRect();
    drag = { px: ev.clientX, py: ev.clientY, left: r.left, top: r.top };
    try { panel.setPointerCapture(ev.pointerId); } catch (err) { /* ignore */ }
    ev.preventDefault();
  });
  panel.addEventListener('pointermove', (ev) => {
    if (!drag) return;
    const x = Math.max(4, Math.min(window.innerWidth - 70, drag.left + ev.clientX - drag.px));
    const y = Math.max(4, Math.min(window.innerHeight - 50, drag.top + ev.clientY - drag.py));
    panel.style.left = x + 'px';
    panel.style.top = y + 'px';
    panel.style.right = 'auto';
    panel.style.bottom = 'auto';
  });
  const endDrag = (ev) => {
    if (!drag) return;
    drag = null;
    try { panel.releasePointerCapture(ev.pointerId); } catch (err) { /* ignore */ }
    store.set('pos', { left: parseFloat(panel.style.left) || 0, top: parseFloat(panel.style.top) || 0 });
  };
  panel.addEventListener('pointerup', endDrag);
  panel.addEventListener('pointercancel', endDrag);

  /* ------------------------------ 渲染 ------------------------------ */
  // 同名的卡包（货架上可能出现多个一样的包）加上序号，日志与列表才分得清
  function displayName(e) {
    const same = [...registry.values()].filter((x) => x.name === e.name);
    if (same.length <= 1) return e.name;
    return e.name + ' #' + (same.indexOf(e) + 1);
  }

  // 日志/诊断里的卡包标识：类别 + 名字
  function cardLabel(e) {
    const k = KIND_STYLE[e.kind] || KIND_STYLE.shelf;
    return '[' + k.label + '] ' + displayName(e);
  }

  // 这张卡为什么算成这一类（诊断用）
  function kindReason(e) {
    if (shelfRoot && shelfRoot.contains(e.el)) return '位于货架容器内';
    if (/(基础|新手|每日|普通|免费|签到|福利)/i.test(e.name)) return '名字含基础类关键词';
    if (/黄金.{0,6}真实|真实.{0,6}黄金/.test(e.name)) return '名字含真实黄金关键词';
    if (/黄金/.test(e.name)) return '名字含黄金关键词';
    if (SHELF_TEXT_RE.test(e.text || '')) return '文案含「N 张」';
    return '默认按基础包处理';
  }

  function kindLabel(k) {
    return (KIND_STYLE[k] || KIND_STYLE.shelf).label;
  }

  function stateText(e) {
    if (e.state === 'cooldown') return (e.info && e.info.text ? e.info.text + ' 后可领' : '冷却中');
    if (e.state === 'locked') return (e.info && e.info.text ? e.info.text : '未解锁');
    return (STATE_STYLE[e.state] || STATE_STYLE.unknown).label;
  }

  function itemRow(e) {
    const row = mk('div', { display: 'flex', alignItems: 'center', gap: '6px', padding: '3px 0', fontSize: '11.5px', lineHeight: '1.6' });
    const k = KIND_STYLE[e.kind] || KIND_STYLE.shelf;
    row.append(chip(k.label, k.bg, k.fg));
    const disp = displayName(e);
    const nm = mk('div', { flex: '1', minWidth: '0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, disp);
    nm.title = disp;
    const st = STATE_STYLE[e.state] || STATE_STYLE.unknown;
    row.append(nm, mk('div', { color: st.fg, fontSize: '10.5px', whiteSpace: 'nowrap', flex: '0 0 auto' }, stateText(e)));
    return row;
  }

  function renderStatus() {
    const entries = [...registry.values()].filter((e) => e.el.isConnected);
    const kindCount = { shelf: 0, basic: 0, gold: 0, goldReal: 0 };
    const ready = [];
    const locked = [];
    for (const e of entries) {
      kindCount[e.kind] = (kindCount[e.kind] || 0) + 1;
      if (e.state === 'locked') locked.push(e);
      else if (e.state === 'ready' && kindEnabled(e.kind)) ready.push(e);
    }
    tileCountdown.lastChild.textContent = readCountdown();
    // T3：按货架槽位统计，已领取的格也算进去（不是「当前还能处理的卡」数）
    // 货架格数：只算归属货架的卡（底部的基础包、黄金真实主播包等固定卡不算），
    // 并且以 6 为上限，避免真实页面把这些固定卡和货架格放进同一容器时算成 7、8 格
    const shelfSlots = entries.filter((e) => e.kind === 'shelf');
    const slotCount = Math.min(shelfSlots.length, SHELF_SLOTS_MAX);
    const shelfDone = shelfSlots.filter((e) => e.state === 'done' || e.state === 'cooldown').length;
    tileShelf.lastChild.textContent = slotCount ? (Math.min(shelfDone, slotCount) + ' / ' + slotCount) : '—';
    tileToday.lastChild.textContent = String(stats.shelf + stats.basic + stats.gold + stats.goldReal);
    tileFail.lastChild.textContent = String(stats.fail);
    tileFail.lastChild.style.color = stats.fail ? C.err : C.fg;

    // T3：分类行显示「今日已领次数」，不是当前识别到几张
    kindLine.textContent = '';
    kindLine.append(mk('span', { color: C.dim }, '今日已领'));
    for (const key of ['shelf', 'basic', 'gold', 'goldReal']) {
      const k = KIND_STYLE[key];
      const s = mk('span', { whiteSpace: 'nowrap' });
      s.append(mk('span', { color: C.dim }, k.label + ' '), mk('span', { color: k.fg, fontWeight: '600' }, String(stats[key] || 0)));
      kindLine.append(s);
    }

    warnEl.style.display = lastSkipped.length ? 'block' : 'none';
    warnEl.textContent = lastSkipped.length ? ('⚠ ' + lastSkipped.length + ' 处「领取」文字无法判定所属卡片，未处理（可点「复制诊断」查看）') : '';

    readyChips.textContent = '';
    if (ready.length) {
      for (const e of ready) readyChips.append(chip(displayName(e), 'rgba(95,217,127,0.12)', C.ok));
    } else {
      readyChips.append(mk('span', { fontSize: '11px', color: C.dim }, '暂无'));
    }

    lockLabel.style.display = locked.length ? 'flex' : 'none';
    lockList.textContent = '';
    for (const e of locked) lockList.append(itemRow(e));

    // T4：列表每秒重建，滚动位置必须保留；只有本来就在底部才跟着往下走
    const itemsAtBottom = itemsList.scrollTop + itemsList.clientHeight >= itemsList.scrollHeight - 4;
    const itemsScroll = itemsList.scrollTop;
    itemsList.textContent = '';
    for (const e of entries) itemsList.append(itemRow(e));
    if (itemsAtBottom) itemsList.scrollTop = itemsList.scrollHeight;
    else itemsList.scrollTop = itemsScroll;
    const age = lastTickAt ? Math.max(0, Math.round((Date.now() - lastTickAt) / 1000)) : 0;
    itemsLabel.right.textContent = age > 8 ? ('⚠ ' + age + 's 未刷新') : (entries.length ? entries.length + ' 项' : '');
    itemsLabel.right.style.color = age > 8 ? C.warn : C.dim;

    const runText = stopped ? '已停止' : (enabled ? '运行中' : '仅观察');
    const color = stopped ? C.err : (enabled ? C.ok : C.dim);
    headBadge.textContent = runText;
    headBadge.style.color = color;
    headBadge.style.background = stopped ? 'rgba(242,119,122,0.16)' : (enabled ? 'rgba(95,217,127,0.15)' : 'rgba(255,255,255,0.07)');
    headDot.style.background = color;
    headDot.style.animation = enabled && !stopped ? 'lp100bv-pulse 1.8s infinite' : 'none';
    fabDot.style.background = color;
    fabDot.style.animation = headDot.style.animation;
    fab.title = '100BV 自动领取：' + runText + '（点击展开）';

    toggleBtn.textContent = enabled ? '关闭自动领取' : '开启自动领取';
    toggleBtn.style.background = enabled ? 'rgba(242,119,122,0.16)' : 'rgba(95,217,127,0.16)';
    toggleBtn.style.borderColor = enabled ? 'rgba(242,119,122,0.5)' : 'rgba(95,217,127,0.5)';
    toggleBtn.style.color = enabled ? '#ffb3b5' : '#9ff0b8';
  }

  function renderLog() {
    // T4：日志同理，只有已经在底部时才自动跟随
    const atBottom = logList.scrollTop + logList.clientHeight >= logList.scrollHeight - 4;
    const keep = logList.scrollTop;
    logList.textContent = '';
    for (const l of logs.slice(-LOG_SHOW)) {
      const row = mk('div', { display: 'flex', gap: '6px', fontSize: '11px', lineHeight: '1.6', alignItems: 'flex-start' });
      row.append(mk('span', { color: C.dim, fontFamily: MONO, flex: '0 0 auto' }, l.time));
      row.append(mk('span', { flex: '1', minWidth: '0', wordBreak: 'break-word', color: LOG_COLOR[l.type] || C.muted }, l.msg));
      logList.append(row);
    }
    if (atBottom) logList.scrollTop = logList.scrollHeight;
    else logList.scrollTop = keep;
  }

  toggleBtn.addEventListener('click', () => {
    setEnabled(!enabled);
    tick();
  });

  diagBtn.addEventListener('click', () => {
    copyText(JSON.stringify(diagnostics(), null, 2));
  });

  // 今日统计清零（3 秒内再点第二下才生效，避免误触）
  let resetArmed = 0;
  resetBtn.addEventListener('click', () => {
    const now = Date.now();
    if (now - resetArmed > 3000) {
      resetArmed = now;
      resetBtn.textContent = '确认清零';
      setTimeout(() => {
        if (resetArmed && Date.now() - resetArmed >= 3000) { resetArmed = 0; resetBtn.textContent = '清零'; }
      }, 3100);
      return;
    }
    resetArmed = 0;
    resetBtn.textContent = '清零';
    stats.shelf = 0; stats.basic = 0; stats.gold = 0; stats.goldReal = 0; stats.fail = 0;
    saveStats();
    log('今日统计已清零');
  });

  function diagnostics() {
    return {
      url: location.href,
      heartbeat,
      enabled,
      stopped,
      countdown: readCountdown(),
      shelfRootDetected: !!shelfRoot,
      shelfSlots: Math.min([...registry.values()].filter((e) => e.kind === 'shelf').length, SHELF_SLOTS_MAX),
      shelfRoot: shelfRoot ? String(shelfRoot.className || shelfRoot.id || shelfRoot.tagName).slice(0, 80) : null,
      stats: { shelf: stats.shelf, basic: stats.basic, gold: stats.gold, goldReal: stats.goldReal, fail: stats.fail },
      items: [...registry.values()].map((e) => ({
        name: e.name, kind: e.kind, kindReason: kindReason(e),
        inShelf: !!(shelfRoot && shelfRoot.contains(e.el)),
        state: e.state, pending: e.pending, attempts: e.attempts,
        cardText: (e.text || '').slice(0, 120),
        btnClass: e.btn ? String(e.btn.className).slice(0, 120) : null,
        btnTag: e.btn ? e.btn.tagName : null,
        btnText: e.btn ? norm(e.btn.textContent).slice(0, 40) : null,
      })),
      claimTextNotHandled: lastSkipped,
    };
  }

  function copyText(text) {
    const done = () => log('诊断信息已复制到剪贴板');
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, () => fallbackCopy(text, done));
    } else {
      fallbackCopy(text, done);
    }
  }

  function fallbackCopy(text, done) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (err) { /* ignore */ }
    ta.remove();
    if (ok) done();
    else { console.log(TAG, text); log('复制失败，诊断信息已输出到控制台（F12）'); }
  }

/* ============================== 主循环 ============================== */
  function tick() {
    lastTickAt = Date.now();
    resetDay();
    let scan = { items: [], skipped: [] };
    try { scan = collect(); } catch (e) { console.warn(TAG, e); }
    lastSkipped = scan.skipped;

    if (scan.items.length) {
      lastSeenAny = Date.now();
      if (warnedNoItem) warnedNoItem = false;
    } else if (Date.now() - lastSeenAny > 30000 && !warnedNoItem) {
      warnedNoItem = true;
      log('未识别到卡包，可能不在 100BV 市场页');
    }

    const orphans = updateRegistry(scan.items);
    for (const e of registry.values()) refreshLive(e);
    const fresh = scanToasts(Date.now());
    if (fresh.ok.length || fresh.err.length) handleToasts(fresh);
    settle(orphans, scan.items.length > 0);
    if (enabled && !stopped) tryClick(Date.now());
    highlight();
    renderStatus();
  }

  /* ------------------------------ 心跳 ------------------------------ */
  let heartbeat = 'timer';
  let lastRunAt = 0;
  function heartbeatTick() {
    const now = Date.now();
    if (now - lastRunAt < TICK_MS / 2) return;
    lastRunAt = now;
    try { tick(); } catch (e) { console.warn(TAG, e); }
  }
  try {
    const workerSrc = 'setInterval(function () { postMessage(1); }, ' + TICK_MS + ');';
    const workerUrl = URL.createObjectURL(new Blob([workerSrc], { type: 'text/javascript' }));
    const worker = new Worker(workerUrl);
    worker.onmessage = heartbeatTick;
    worker.onerror = (e) => {
      console.warn(TAG, 'Worker 心跳异常，退回普通定时器', (e && e.message) || e);
      heartbeat = 'timer';
      try { worker.terminate(); } catch (err) { /* ignore */ }
    };
    heartbeat = 'worker';
  } catch (e) {
    console.warn(TAG, 'Worker 心跳不可用，退回普通定时器', e);
  }
  setInterval(heartbeatTick, TICK_MS);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) heartbeatTick(); });
  heartbeatTick();

  // 调试入口（只读）：控制台执行 __lp100bvDiag() 可查看识别结果
  (typeof unsafeWindow !== 'undefined' ? unsafeWindow : window).__lp100bvDiag = () => diagnostics();

  applyCollapse();
  log(enabled ? '脚本已加载，自动领取已开启。' : '脚本已加载，当前仅观察，面板可手动开启。');
})();
