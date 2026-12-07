// 用 playwright-core 在模拟页面上验证油猴脚本。本机默认用系统 Edge，设置 PW_CHANNEL=bundled 时用自带 Chromium
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');

const scriptPath = path.join(__dirname, '..', 'laplace-100bv-autoclaim.user.js');
const mockBase = 'file:///' + path.join(__dirname, 'mock.html').replace(/\\/g, '/');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
function check(name, ok, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -> ' + detail : ''}`);
  if (!ok) failures++;
}
const flat = (s) => (s || '').replace(/\n/g, ' | ');

async function openPage(browser, query) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(mockBase + query);
  await page.addScriptTag({ content: fs.readFileSync(scriptPath, 'utf8') });
  const read = async (id) => {
    const loc = page.locator('#' + id);
    if ((await loc.count()) === 0) return '';
    return (await loc.first().innerText()).trim();
  };
  const status = async () => ({
    badge: await read('lp100bv-badge'),
    cd: await read('lp100bv-cd'),
    shelf: await read('lp100bv-shelf'),
    today: await read('lp100bv-today'),
    fail: await read('lp100bv-fail'),
    kinds: await read('lp100bv-kinds'),
    ready: await read('lp100bv-ready'),
    locked: await read('lp100bv-locked'),
    items: await read('lp100bv-items'),
    log: await read('lp100bv-log'),
    warn: await read('lp100bv-warn'),
  });
  const panelText = async () => (await page.locator('#lp100bv-panel-box').innerText());
  const toggle = page.locator('#lp100bv-toggle');
  const clicks = () => page.evaluate(() => window.__clicks);
  const count = (arr, name) => arr.filter((c) => c.name === name).length;
  const diag = () => page.evaluate(() => window.__lp100bvDiag());
  return { page, errors, status, panelText, toggle, clicks, count, diag };
}

(async () => {
  const useBundled = process.env.PW_CHANNEL === 'bundled';
  const browser = await chromium.launch(useBundled ? { headless: true } : { channel: 'msedge', headless: true });

  // ===== 场景 1：正常领取 =====
  let { page, errors, status, panelText, toggle, clicks, count, diag } = await openPage(browser, '');
  await sleep(1500);
  let s = await status();
  check('面板存在', await page.locator('#lp100bv-panel').count() === 1);
  check('默认仅观察模式', s.badge === '仅观察', s.badge);
  check('货架倒计时读取', s.cd === '10:42', s.cd);
  check('货架已领 3 / 6（已领取的格也计入）', s.shelf === '3 / 6', s.shelf);
  check('基础包冷却识别', /基础包/.test(s.items) && /00:0\d 后可领/.test(s.items), flat(s.items));
  check('黄金包锁定', /黄金真实主播包/.test(s.locked) && /等级 400 解锁/.test(s.locked), flat(s.locked));
  check('当前可领列出 3 格', /薯片科技包/.test(s.ready) && /真实主播包/.test(s.ready) && /3D包/.test(s.ready), flat(s.ready));
  check('观察模式无点击', (await clicks()).length === 0);
  check('导航按钮「每日领取」被列为未处理', /1 处「领取」文字无法判定所属卡片/.test(s.warn), s.warn);
  check('Worker 心跳已启用', (await diag()).heartbeat === 'worker', (await diag()).heartbeat);
  check('心跳未导致重复执行（观察模式无点击）', (await clicks()).length === 0);
  check('诊断写明每张卡的归属与依据', (await diag()).items.every((i) => !!i.kindReason), JSON.stringify((await diag()).items.map((i) => i.kindReason)));

  await toggle.click();
  s = await status();
  check('开启后显示运行中', s.badge === '运行中', s.badge);
  await sleep(9000); // 基础包 4 秒冷却 + 货架逐格点击
  let c = await clicks();
  check('货架 3 格各点击 1 次', ['薯片科技包', '真实主播包', '3D 包'].every((n) => count(c, n) === 1), JSON.stringify(c.map((x) => x.name)));
  check('基础包点击 1 次', count(c, '基础包') === 1, JSON.stringify(c.map((x) => x.name)));
  check('黄金包与导航按钮从未被点击', count(c, '黄金') === 0 && count(c, 'NAV') === 0);
  s = await status();
  check('货架全部已领（6 / 6）', s.shelf === '6 / 6', s.shelf);
  check('基础包进入 05:00 冷却', /基础包/.test(s.items) && /0[45]:\d\d 后可领/.test(s.items), flat(s.items));
  check('统计：今日已领 货架 3 / 基础包 1', /货架 3/.test(s.kinds) && /基础 1/.test(s.kinds), flat(s.kinds));
  check('统计：失败 0', s.fail === '0', s.fail);
  check('日志含 4 条成功记录', (s.log.match(/✔ 已领取/g) || []).length === 4, flat(s.log));
  check('日志含点击记录（带类别与名字）', /点击 · \[货架\]/.test(s.log) || /点击 · \[基础\]/.test(s.log), flat(s.log));
  await sleep(6000);
  c = await clicks();
  check('冷却期内基础包不重复点击', count(c, '基础包') === 1 && c.length === 4, JSON.stringify(c.map((x) => x.name)));

  // 关闭自动领取后不再点击
  await toggle.click();
  await page.evaluate(() => {
    const btn = document.querySelectorAll('#shelf .card')[0].querySelector('button');
    btn.disabled = false; btn.innerHTML = '<span>领取</span>';
  });
  await sleep(2500);
  c = await clicks();
  check('关闭后不点击', c.length === 4, JSON.stringify(c.map((x) => x.name)));
  s = await status();
  check('关闭后仍能识别可领', /稀有紫萝传媒包/.test(s.ready), flat(s.ready));
  check('面板文字未被误识别', (await panelText()).split('⚠ 1 处「领取」文字无法判定所属卡片').length - 1 === 1, flat(await panelText()));
  check('场景 1 无脚本异常', errors.length === 0, errors.join(' | '));
  await page.close();

  // ===== 场景 2：点击无效时的重试与暂停 =====
  ({ page, errors, status, panelText, toggle, clicks, count, diag } = await openPage(browser, '?stubborn=1'));
  await sleep(1000);
  s = await status();
  check('场景 2 识别到顽固包', /顽固测试包/.test(s.ready), flat(s.ready));
  await toggle.click();
  await sleep(7000);
  let c1 = await clicks();
  check('重试间隔内顽固包只点 1 次', count(c1, '顽固测试包') === 1, JSON.stringify(c1.map((x) => x.name)));
  await sleep(32000);
  c1 = await clicks();
  check('顽固包共点击 5 次后停止', count(c1, '顽固测试包') === 5, JSON.stringify(c1.map((x) => x.name)));
  const gaps = c1.filter((x) => x.name === '顽固测试包').map((x, i, a) => i ? x.t - a[i - 1].t : 0).slice(1);
  check('重试间隔约 5 秒', gaps.every((g) => g >= 4000 && g <= 7500), JSON.stringify(gaps));
  s = await status();
  check('失败计数 1', s.fail === '1', s.fail);
  check('基础包正常领取不受影响', count(c1, '基础包') === 1, JSON.stringify(c1.map((x) => x.name)));
  await sleep(6000);
  c1 = await clicks();
  check('暂停期内不再点击顽固包', count(c1, '顽固测试包') === 5 && c1.length === 9, JSON.stringify(c1.map((x) => x.name)));
  check('场景 2 无脚本异常', errors.length === 0, errors.join(' | '));
  await page.close();

  // ===== 场景 3：货架上出现同名卡 =====
  ({ page, errors, status, panelText, toggle, clicks, count, diag } = await openPage(browser, '?dup=1'));
  await sleep(1000);
  s = await status();
  check('场景 3 货架仍为 6 格', s.shelf === '3 / 6', s.shelf);
  check('场景 3 共识别 9 张卡', (await diag()).items.length === 9, JSON.stringify((await diag()).items.map((i) => i.name)));
  await toggle.click();
  await sleep(10000);
  c = await clicks();
  check('同名卡各点击 1 次', count(c, '真实主播包') === 1 && count(c, '真实主播包#2') === 1, JSON.stringify(c.map((x) => x.name)));
  s = await status();
  check('同名卡均计为已领', /真实主播包/.test(s.items), flat(s.items));
  check('同名独立卡不误判成黄金', (await diag()).items.filter((i) => i.kind === 'goldReal').length === 1, JSON.stringify((await diag()).items.map((i) => i.name + ':' + i.kind)));
  check('统计：货架 4', /货架 4/.test(s.kinds), flat(s.kinds));
  check('场景 3 无脚本异常', errors.length === 0, errors.join(' | '));
  await page.close();

  // ===== 场景 4：文字和按钮包在内层容器里（真实页面结构），复现「货架认不出来」 =====
  ({ page, errors, status, panelText, toggle, clicks, count, diag } = await openPage(browser, '?inner=1'));
  await sleep(1500);
  s = await status();
  check('内层容器结构下仍识别出 6 格货架', s.shelf === '3 / 6', s.shelf);
  const d4 = await diag();
  check('内层容器结构下仍认得出货架容器', d4.shelfRootDetected === true, JSON.stringify(d4.shelfRoot));
  check('诊断写明 6 张卡归属货架', d4.items.filter((i) => i.kind === 'shelf').length === 6, JSON.stringify(d4.items.map((i) => i.name + ':' + i.kind)));
  check('诊断写明每张卡的归属依据', d4.items.every((i) => !!i.kindReason), JSON.stringify(d4.items.map((i) => i.kindReason)));
  await toggle.click();
  await sleep(9000);
  c = await clicks();
  check('内层容器结构下仍能逐格领取', ['薯片科技包', '真实主播包', '3D 包'].every((n) => count(c, n) === 1) && count(c, '基础包') === 1, JSON.stringify(c.map((x) => x.name)));
  s = await status();
  check('内层容器结构下计数正确', /货架 3/.test(s.kinds) && /基础 1/.test(s.kinds), flat(s.kinds));

  // T4：列表每秒重建，滚动位置不能被重置
  await page.locator('#lp100bv-items').evaluate((el) => { el.scrollTop = 0; });
  await sleep(2500);
  const itemsAfter = await page.locator('#lp100bv-items').evaluate((el) => el.scrollTop);
  check('识别明细滚动位置不被重置', itemsAfter === 0, 'after=' + itemsAfter);
  const logScrollable = await page.locator('#lp100bv-log').evaluate((el) => el.scrollHeight > el.clientHeight + 4);
  await page.locator('#lp100bv-log').evaluate((el) => { el.scrollTop = 0; });
  await sleep(2500);
  const logAfter = await page.locator('#lp100bv-log').evaluate((el) => el.scrollTop);
  check('运行日志滚动位置不被重置', !logScrollable || logAfter === 0, 'scrollable=' + logScrollable + ' after=' + logAfter);
  check('场景 4 无脚本异常', errors.length === 0, errors.join(' | '));
  await page.close();

  // ===== 场景 5：发布版的默认行为（默认仅观察，需手动开启） =====
  ({ page, errors, status, panelText, toggle, clicks, count, diag } = await openPage(browser, '?auto=1'));
  await sleep(1500);
  s = await status();
  check('发布版默认仅观察', s.badge === '仅观察', s.badge);
  check('发布版默认不点击', (await clicks()).length === 0, JSON.stringify((await clicks()).map((x) => x.name)));
  await toggle.click();
  await sleep(9000);
  c = await clicks();
  check('手动开启后开始领取', c.length >= 4, JSON.stringify(c.map((x) => x.name)));
  check('场景 5 无脚本异常', errors.length === 0, errors.join(' | '));
  await page.close();

  // ===== 场景 6：基础包倒计时停在 00:00 不刷新文案（复现「基础包只领到 1 次」） =====
  ({ page, errors, status, panelText, toggle, clicks, count, diag } = await openPage(browser, '?stale=1'));
  await sleep(1000);
  await toggle.click();
  await sleep(22000);
  c = await clicks();
  check('倒计时停在 00:00 时基础包仍能重复领取', count(c, '基础包') >= 3, JSON.stringify(c.map((x) => x.name)));
  s = await status();
  check('基础包计数跟着重复领取增加', /基础 [2-9]/.test(s.kinds) || /基础 [1-9][0-9]/.test(s.kinds), flat(s.kinds));
  check('场景 6 无脚本异常', errors.length === 0, errors.join(' | '));
  await page.close();

  await browser.close();
  console.log(failures ? `\n${failures} 项失败` : '\n全部通过');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
