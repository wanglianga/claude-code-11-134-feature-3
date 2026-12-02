// 真实浏览器端到端验证脚本（可选开发依赖，不属于应用运行时，也不进入 Docker 构建）。
//
// 用法：
//   终端 A：npm run preview            （默认 http://127.0.0.1:4173）
//   终端 B（在任意独立目录安装 playwright，避免污染本工程依赖）：
//     mkdir -p /tmp/wb-e2e && cd /tmp/wb-e2e && npm init -y && npm i playwright@1.49.1
//     npx playwright install chromium   # 国内可设 PLAYWRIGHT_DOWNLOAD_HOST=https://cdn.npmmirror.com/binaries/playwright
//     cp /workspace/134/e2e/browser-check.mjs ./browser-check.mjs
//     node browser-check.mjs
//
// 环境变量：WB_URL（默认 http://127.0.0.1:4173）、WB_SHOT_DIR（默认 /tmp/wb-e2e/shots）、
// CHROME_BIN（指定 chromium/headless_shell；不设则用 Playwright 安装的浏览器）。
// 无 root 的 Debian 容器若缺系统库，可 apt-get download <pkg> + dpkg-deb -x 解压后用
// LD_LIBRARY_PATH 注入（本任务交付验证即采用该方式）。
import { chromium } from 'playwright';
import fs from 'node:fs';

const BASE = process.env.WB_URL || 'http://127.0.0.1:4173';
const SHOT_DIR = process.env.WB_SHOT_DIR || '/tmp/wb-e2e/shots';
fs.mkdirSync(SHOT_DIR, { recursive: true });

const results = [];
function check(name, cond, extra = '') {
  results.push({ name, ok: !!cond, extra: String(extra) });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ::  ' + extra : ''}`);
  if (!cond) process.exitCode = 1;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const launchOpts = {
  headless: true,
  args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--force-color-profile=srgb'],
};
if (process.env.CHROME_BIN) launchOpts.executablePath = process.env.CHROME_BIN;
const browser = await chromium.launch(launchOpts);
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const page = await context.newPage();

const consoleErrors = [];
page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
page.on('pageerror', (e) => consoleErrors.push('PAGEERROR: ' + e.message));

const wbCall = (fn, ...args) => page.evaluate(({ fn, args }) => window.__WB__[fn](...args), { fn, args });
const state = async () => page.evaluate(() => window.__WB__.getState());
const visibleId = async () => page.evaluate(() => window.__WB__.getVisibleCueId());

async function waitSettledTime(targetMs, timeout = 6000) {
  await page.waitForFunction(
    (target) => {
      const s = window.__WB__.getState();
      return Math.abs(s.timeMs - target) <= 3 || s.seeking === false;
    },
    targetMs,
    { timeout },
  );
  await sleep(250);
}

async function loadSampleFresh() {
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('[data-testid=welcome-overlay]', { timeout: 15000 });
  await page.click('[data-testid=welcome-sample]');
  await page.waitForFunction(
    () => { const s = window.__WB__?.getState(); return s && s.cues.length === 2 && s.durationMs > 4000; },
    null, { timeout: 90000 },
  );
  await page.waitForFunction(() => window.__WB__.getState().fontReady === true, null, { timeout: 15000 });
  await sleep(500);
}

// 明确构造组合字符文本：c a f e + U+0301（一个字素簇） 世 界 => 6 字素
const COMBO_TEXT = 'cafe\u0301世界';
const COMBO_LEFT = 'cafe\u0301';

try {
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-testid=welcome-overlay]', { timeout: 15000 });
  check('欢迎页渲染', await page.locator('[data-testid=welcome-overlay]').isVisible());

  await page.click('[data-testid=welcome-sample]');
  await page.waitForFunction(
    () => { const s = window.__WB__?.getState(); return s && s.cues.length === 2 && s.durationMs > 4000; },
    null, { timeout: 90000 },
  );
  let st = await state();
  check('示例 A/B 时间数值',
    st.cues.map((c) => [c.id, c.startMs, c.endMs]).join('|') === 'cue-A,0,1000|cue-B,2000,3000',
    JSON.stringify(st.cues));
  await page.waitForFunction(() => window.__WB__.getState().fontReady === true, null, { timeout: 15000 });
  st = await state();
  check('字体就绪状态', st.fontReady === true);

  await sleep(800);
  await page.screenshot({ path: `${SHOT_DIR}/01-sample-t0.png` });

  const canvasInk = async () => page.evaluate(() => {
    const c = document.querySelector('[data-testid=subtitle-canvas]');
    const ctx = c.getContext('2d');
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let ink = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i] > 10) ink++;
    return ink;
  });
  const inkAt0 = await canvasInk();
  check('t=0 Canvas 绘制字幕（非透明像素>500）', inkAt0 > 500, `ink=${inkAt0}`);

  await wbCall('seek', 990); await waitSettledTime(990);
  check('t=990 显示 A', (await visibleId()) === 'cue-A', `vis=${await visibleId()}`);

  await wbCall('seek', 1000);
  await page.waitForSelector('[data-testid=seeking-badge]', { state: 'detached', timeout: 6000 }).catch(() => {});
  await sleep(400);
  st = await state();
  const visAt1000 = await visibleId();
  check('恰到出点 t=1000：A 消失（start<=t<end）',
    st.timeMs >= 1000 ? visAt1000 === null : visAt1000 === 'cue-A',
    `timeMs=${st.timeMs} vis=${visAt1000}`);
  const activeRowAt1000 = await page.locator('[data-testid=cue-row].active').getAttribute('data-cue-id').catch(() => null);
  check('出点后句表无高亮残留', activeRowAt1000 === visAt1000, `row=${activeRowAt1000} vis=${visAt1000}`);
  const inkAt1000 = await canvasInk();
  check('出点后 Canvas 清空（无字幕像素）', inkAt1000 < 200, `ink=${inkAt1000}`);
  await page.screenshot({ path: `${SHOT_DIR}/02-at-end-boundary.png` });

  await wbCall('seek', 2005); await waitSettledTime(2005);
  check('t=2005 显示 B', (await visibleId()) === 'cue-B');
  const rowB = await page.locator('[data-testid=cue-row].active').getAttribute('data-cue-id');
  check('句表高亮与画面一致（B）', rowB === 'cue-B', `row=${rowB}`);
  await page.screenshot({ path: `${SHOT_DIR}/03-b-at-2005.png` });

  await wbCall('seek', 3005); await waitSettledTime(3005);
  check('t=3005 B 已出', (await visibleId()) === null);

  await wbCall('seek', 500);
  await wbCall('seek', 2500);
  await page.waitForFunction(() => {
    const s = window.__WB__.getState();
    return s.timeMs >= 2400 && !s.seeking;
  }, null, { timeout: 8000 });
  await sleep(300);
  check('快速跳句后稳定在 B（无 A 残留）', (await visibleId()) === 'cue-B', `time=${(await state()).timeMs}`);
  check('seek 完成后定位标记消失', (await page.locator('[data-testid=seeking-badge]').count()) === 0);

  st = await state();
  if (st.playing) { await wbCall('togglePlay'); await sleep(300); }
  check('测试前置：播放器已暂停', (await state()).playing === false);

  const track = page.locator('[data-testid=track]');
  const tb = await track.boundingBox();
  const dur = (await state()).durationMs;
  const xFor = (ms) => tb.x + (ms / dur) * tb.width;
  const yMid = tb.y + tb.height / 2;
  await page.mouse.move(xFor(400), yMid);
  await page.mouse.down();
  for (const m of [800, 1400, 2000, 2500]) { await page.mouse.move(xFor(m), yMid, { steps: 3 }); await sleep(40); }
  await page.mouse.up();
  await sleep(500);
  check('暂停中拖时间到 2500 → 画面/高亮为 B', (await visibleId()) === 'cue-B', `vis=${await visibleId()} time=${(await state()).timeMs}`);

  await wbCall('seek', 0); await waitSettledTime(0);
  await wbCall('togglePlay');
  await sleep(1600);
  st = await state();
  check('播放时 currentTime 真实前进（>1200ms）', st.timeMs > 1200, `time=${st.timeMs}`);
  await page.screenshot({ path: `${SHOT_DIR}/04-playing-a.png` });
  await wbCall('togglePlay');
  await sleep(200);

  // 真实鼠标拖 A → 夹紧预演 → 确认
  await wbCall('seek', 0); await waitSettledTime(0);
  const ab = await page.locator('[data-testid=cue-block][data-cue-id=cue-A]').boundingBox();
  const grabX = ab.x + ab.width / 2, grabY = ab.y + ab.height / 2;
  const targetX = xFor(3000);
  await page.mouse.move(grabX, grabY); await page.mouse.down();
  for (const frac of [0.15, 0.35, 0.55, 0.75, 1]) {
    await page.mouse.move(grabX + (targetX - grabX) * frac, grabY, { steps: 4 });
    await sleep(60);
  }
  await sleep(300); await page.mouse.up();
  await page.waitForSelector('[data-testid=drag-dialog]', { timeout: 5000 });
  check('松开后弹出拖动预演确认框', await page.locator('[data-testid=drag-dialog]').isVisible());
  const clampA = await page.locator(`[data-testid=new-time-cue-A]`).textContent();
  check('默认夹紧预演 A 为 1000–2000', clampA.trim() === '1000–2000', `got="${clampA}"`);
  check('夹紧预演仅 1 条受影响句（B 不动）', (await page.locator('[data-testid=preview-row]').count()) === 1);
  await page.screenshot({ path: `${SHOT_DIR}/05-clamp-dialog.png` });
  await page.click('[data-testid=drag-confirm]');
  await page.waitForSelector('[data-testid=drag-dialog]', { state: 'detached', timeout: 5000 });
  st = await state();
  check('夹紧提交后 A=[1000,2000) B=[2000,3000)',
    st.cues[0].id === 'cue-A' && st.cues[0].startMs === 1000 && st.cues[0].endMs === 2000 &&
    st.cues[1].startMs === 2000 && st.cues[1].endMs === 3000,
    JSON.stringify(st.cues.map((c) => [c.id, c.startMs, c.endMs])));
  check('提交后修订号 +1', st.revision === 2, `rev=${st.revision}`);
  // 真实撤销按钮
  await page.click('[data-testid=btn-undo]');
  await sleep(300);
  st = await state();
  check('顶栏撤销按钮回到原始 A=[0,1000)', st.cues[0].startMs === 0 && st.revision === 1, `rev=${st.revision} a0=${st.cues[0].startMs}`);

  // API 精确核验两路规范数值（各自重载干净示例）
  await loadSampleFresh();
  const r1 = await page.evaluate(() => window.__WB__.drag('cue-A', 2500, 'clamp'));
  check('API 夹紧精确结果 A[1000,2000) B 不变',
    r1.ok && r1.cues[0].startMs === 1000 && r1.cues[0].endMs === 2000 &&
    r1.cues[1].startMs === 2000 && r1.cues[1].endMs === 3000, JSON.stringify(r1.cues));

  await loadSampleFresh();
  const r2 = await page.evaluate(() => window.__WB__.drag('cue-A', 2500, 'cascade'));
  check('API 联动精确结果 A[2500,3500) B[3500,4500)',
    r2.ok && r2.cues[0].startMs === 2500 && r2.cues[0].endMs === 3500 &&
    r2.cues[1].startMs === 3500 && r2.cues[1].endMs === 4500, JSON.stringify(r2.cues));
  await page.evaluate(() => window.__WB__.undo());
  await sleep(300);
  check('API 撤销后回到原始 A/B', (await state()).cues[0].startMs === 0);

  // 真实 UI 拖动 + 切换联动 + 确认（校验预览与提交一致、不变量）
  const tb2 = await page.locator('[data-testid=track]').boundingBox();
  const xFor2 = (ms) => tb2.x + (ms / dur) * tb2.width;
  const ab2 = await page.locator('[data-testid=cue-block][data-cue-id=cue-A]').boundingBox();
  const g2x = ab2.x + ab2.width / 2, g2y = ab2.y + ab2.height / 2;
  const tX = xFor2(3000);
  await page.mouse.move(g2x, g2y); await page.mouse.down();
  for (const frac of [0.2, 0.5, 0.8, 1]) {
    await page.mouse.move(g2x + (tX - g2x) * frac, g2y, { steps: 4 }); await sleep(50);
  }
  await page.mouse.up();
  await page.waitForSelector('[data-testid=drag-dialog]', { timeout: 5000 });
  await page.click('[data-testid=strategy-cascade]');
  await sleep(200);
  const previewCascade = await page.evaluate(() =>
    [...document.querySelectorAll('[data-testid=preview-row]')].map((tr) => ({
      id: tr.getAttribute('data-cue-id'),
      nt: tr.querySelector(`[data-testid="new-time-${tr.getAttribute('data-cue-id')}"]`)?.textContent.trim(),
    })));
  check('联动预览列出 2 条受影响句', previewCascade.length === 2, JSON.stringify(previewCascade));
  const parse = (s) => s.split('–').map(Number);
  const aPrev = parse(previewCascade.find((p) => p.id === 'cue-A').nt);
  const bPrev = parse(previewCascade.find((p) => p.id === 'cue-B').nt);
  check('联动预览保持时长/相邻/不超末端',
    aPrev[1] - aPrev[0] === 1000 && bPrev[1] - bPrev[0] === 1000 && aPrev[1] === bPrev[0] && bPrev[1] <= 5000,
    JSON.stringify(previewCascade));
  await page.screenshot({ path: `${SHOT_DIR}/06-cascade-dialog.png` });
  await page.click('[data-testid=drag-confirm]');
  await page.waitForSelector('[data-testid=drag-dialog]', { state: 'detached' });
  st = await state();
  const aNow = st.cues.find((c) => c.id === 'cue-A');
  const bNow = st.cues.find((c) => c.id === 'cue-B');
  check('联动提交结果与预览表一致',
    aNow.startMs === aPrev[0] && aNow.endMs === aPrev[1] && bNow.startMs === bPrev[0] && bNow.endMs === bPrev[1],
    `preview=${JSON.stringify(previewCascade)} now=${JSON.stringify([[aNow.startMs, aNow.endMs], [bNow.startMs, bNow.endMs]])}`);

  // 组合字符拆分：重载干净示例（A 回到 [0,1000)），用显式转义文本
  await loadSampleFresh();
  await page.evaluate((t) => window.__WB__.setText('cue-A', t), COMBO_TEXT);
  await sleep(200);
  await page.evaluate(() => window.__WB__.openSplit('cue-A'));
  await page.waitForSelector('[data-testid=split-dialog]', { timeout: 5000 });
  const chipCount = await page.locator('[data-testid=grapheme-chip]').count();
  check('拆分对话框字素芯片数=6（c a f e+组合记号 世 界）', chipCount === 6, `chips=${chipCount}`);
  await page.click('[data-testid=boundary-gap][data-boundary="4"]');
  await page.fill('[data-testid=split-ms-input]', '500');
  await sleep(150);
  const leftText = await page.locator('[data-testid=split-left-text]').textContent();
  const rightText = await page.locator('[data-testid=split-right-text]').textContent();
  check('拆分预览左段含完整组合簇（cafe+U+0301）', leftText === COMBO_LEFT, `left=${JSON.stringify(leftText)} expected=${JSON.stringify(COMBO_LEFT)}`);
  check('拆分预览右段为世界', rightText === '世界', `right=${JSON.stringify(rightText)}`);
  const confirmDisabled = await page.locator('[data-testid=split-confirm]').isDisabled();
  check('双约束合法时确认按钮可用', confirmDisabled === false);
  await page.screenshot({ path: `${SHOT_DIR}/07-split-dialog.png` });
  await page.click('[data-testid=split-confirm]');
  await page.waitForSelector('[data-testid=split-dialog]', { state: 'detached' });
  st = await state();
  check('拆分后轨为 3 句：两子句在 500ms 相邻且覆盖原 A[0,1000)，B 仍在 [2000,3000)',
    st.cues.length === 3 &&
    st.cues[0].startMs === 0 && st.cues[0].endMs === 500 &&
    st.cues[1].startMs === 500 && st.cues[1].endMs === 1000 &&
    st.cues[2].id === 'cue-B' && st.cues[2].startMs === 2000 && st.cues[2].endMs === 3000,
    JSON.stringify(st.cues.map((c) => [c.id, c.startMs, c.endMs])));
  const splitKids = st.cues.filter((c) => c.text.includes('cafe'));
  check('组合簇未被拆开（子句文本=cafe+U+0301）', splitKids.length === 1 && splitKids[0].text === COMBO_LEFT,
    JSON.stringify(splitKids.map((c) => c.text)));

  // 合并相邻子句（真实按钮）
  const leftKidId = st.cues.find((c) => c.text.includes('cafe'))?.id;
  await page.locator(`[data-testid=cue-row][data-cue-id="${leftKidId}"] [data-testid=btn-merge-row]`).click();
  await sleep(300);
  st = await state();
  const merged = st.cues.find((c) => c.text.includes('\n'));
  check('合并以换行连接两段原文', !!merged && merged.text === `${COMBO_LEFT}\n世界`, JSON.stringify(merged?.text));

  // 导出真实下载
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 15000 }),
    page.click('[data-testid=btn-export]'),
  ]);
  const dlPath = await download.path();
  const pkg = JSON.parse(fs.readFileSync(dlPath, 'utf8'));
  check('导出包格式与修订绑定',
    pkg.format === 'cc-subtitle-workbench/package' && pkg.schemaVersion === 1 && pkg.revision === st.revision,
    `rev=${pkg.revision} live=${st.revision}`);
  check('导出包含显示参数与测量说明',
    pkg.display.fontSize === 46 && pkg.display.aspect === '16:9' && !!pkg.display.box &&
    pkg.measurement.engine === 'canvas2d-measureText');
  check('导出包句子时间/原文与当前修订一致',
    pkg.cues.length === st.cues.length &&
    pkg.cues.every((c, i) => c.startMs === st.cues[i].startMs && c.endMs === st.cues[i].endMs && c.text === st.cues[i].text),
    `pkg=${pkg.cues.length} live=${st.cues.length}`);
  check('导出包 publishable=true', pkg.validation.publishable === true);
  fs.copyFileSync(dlPath, `${SHOT_DIR}/export-package.json`);
  const apiPkg = await page.evaluate(() => window.__WB__.exportPackage());
  check('API 导出包含断行布局行', Array.isArray(apiPkg.cues[0].layout.lines) && apiPkg.cues[0].layout.lineCount >= 1);

  // IndexedDB 恢复
  await sleep(900);
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('[data-testid=welcome-overlay]', { timeout: 15000 });
  await page.waitForSelector('[data-testid=recovery-card]', { timeout: 8000 });
  check('重载后出现 IndexedDB 工程恢复卡片', await page.locator('[data-testid=recovery-card]').isVisible());
  await page.screenshot({ path: `${SHOT_DIR}/08-recovery.png` });
  await page.click('[data-testid=btn-recover]');
  await page.waitForSelector('[data-testid=btn-export]', { timeout: 15000 });
  await page.waitForFunction(() => window.__WB__?.getState().cues.length >= 2, null, { timeout: 10000 });
  st = await state();
  check('恢复后字幕条数/文本与离开前一致', st.cues.length === 2 && st.cues.some((c) => c.text.includes('\n')),
    JSON.stringify(st.cues.map((c) => c.text)));
  await page.waitForFunction(() => window.__WB__.getState().durationMs > 4000, null, { timeout: 15000 });
  check('恢复后媒体 Blob 从 IndexedDB 还原且时长正确', (await state()).durationMs > 4000);
  await page.screenshot({ path: `${SHOT_DIR}/09-recovered-workspace.png` });

  // 恢复后新增一条再用撤销按钮回退（恢复载入会重置撤销栈）
  const revBeforeAdd = (await state()).revision;
  await page.click('[data-testid=btn-add-cue]');
  await sleep(300);
  st = await state();
  check('恢复后新增字幕产生新修订', st.revision === revBeforeAdd + 1 && st.cues.length === 3, `rev=${st.revision}`);
  await page.click('[data-testid=btn-undo]');
  await sleep(300);
  st = await state();
  check('撤销按钮回退新增（条数与修订复原）', st.revision === revBeforeAdd && st.cues.length === 2,
    `rev=${st.revision} n=${st.cues.length}`);

  // ================= 逐词计时（卡拉OK） =================
  const loadKaraoke = async () => {
    await page.evaluate(() => window.__WB__.wtLoadSample());
    await page.waitForFunction(
      () => {
        const s = window.__WB__?.getState();
        return s && s.cues.length === 1 && s.cues[0].id === 'cue-K' && s.durationMs > 4000;
      },
      null, { timeout: 90000 },
    );
    await page.waitForFunction(() => window.__WB__.getState().fontReady === true, null, { timeout: 15000 });
    await sleep(400);
  };
  const wtGet = async () => page.evaluate((id) => window.__WB__.wtGet(id), 'cue-K');
  const wtHL = async (t) => page.evaluate(({ id, t }) => window.__WB__.wtHighlightAt(id, t), { id: 'cue-K', t });

  await loadKaraoke();
  let wt = await wtGet();
  check('逐词示例：整句[0,2000) 三段（词/空白/词）与固定区间',
    wt.parent.join(',') === '0,2000' &&
    wt.timing.segments.map((s) => `${s.kind}:${s.startMs}-${s.endMs}`).join('|') === 'word:0-500|space:500-800|word:800-1600',
    JSON.stringify(wt.timing.segments));
  const idA = wt.timing.segments[0].id;
  const idGap = wt.timing.segments[1].id;
  const idB = wt.timing.segments[2].id;

  check('t=499 亮 A；t=500 无高亮（A 半开出点+静默开始）', (await wtHL(499)) === idA && (await wtHL(500)) === null);
  check('t=700 静默间隙不亮任何词', (await wtHL(700)) === null);
  check('t=800 精确亮 B；t=1600 句尾静默无高亮', (await wtHL(800)) === idB && (await wtHL(1600)) === null);

  // 画布 data-active-segment 与高亮纯函数同源
  await wbCall('seek', 700); await waitSettledTime(700);
  check('画布 t=700 无命中词属性', (await page.locator('[data-testid=subtitle-canvas]').getAttribute('data-active-segment')) === '');
  check('getState t=700 activeSegmentId=null', (await state()).activeSegmentId === null);
  await wbCall('seek', 800); await waitSettledTime(800);
  check('画布 t=800 命中 B（卡拉OK着色）',
    (await page.locator('[data-testid=subtitle-canvas]').getAttribute('data-active-segment')) === idB);
  check('getState t=800 activeSegmentId=B', (await state()).activeSegmentId === idB);
  await page.screenshot({ path: `${SHOT_DIR}/10-karaoke-b-highlight.png` });

  // 拖动空档右边界到 900：B 开始 900、结束保持 1600（时长 700）
  let mv = await page.evaluate(() => window.__WB__.wtMoveBoundary('cue-K', 2, 900));
  check('拖空档右边界到 900 成功', mv.ok === true, JSON.stringify(mv));
  wt = await wtGet();
  check('修改后空档 [500,900)（400ms）',
    wt.timing.segments[1].startMs === 500 && wt.timing.segments[1].endMs === 900);
  check('B 变为 [900,1600)（结束保持 1600，时长 700ms）',
    wt.timing.segments[2].startMs === 900 && wt.timing.segments[2].endMs === 1600 &&
    wt.timing.segments[2].endMs - wt.timing.segments[2].startMs === 700);
  check('拖动后 t=899 仍静默、t=900 亮 B', (await wtHL(899)) === null && (await wtHL(900)) === idB);

  // 真实鼠标拖动面板共享边界手柄 900 → 1000
  await page.evaluate((id) => window.__WB__.setSelected(id), 'cue-K');
  await page.waitForSelector('[data-testid=wt-panel]', { timeout: 5000 });
  await page.locator('[data-testid=wt-strip]').scrollIntoViewIfNeeded();
  await sleep(200);
  const stripBox = await page.locator('[data-testid=wt-strip] .wt-strip').boundingBox();
  const h2 = await page.locator('[data-testid=wt-boundary][data-boundary-index="2"]').boundingBox();
  const xAtK = (ms) => stripBox.x + (ms / 2000) * stripBox.width;
  await page.mouse.move(h2.x + 3, h2.y + h2.height / 2);
  await page.mouse.down();
  for (const frac of [0.3, 0.6, 1]) await page.mouse.move(h2.x + 3 + (xAtK(1000) - (h2.x + 3)) * frac, h2.y + h2.height / 2, { steps: 3 });
  await page.mouse.up();
  await sleep(200);
  wt = await wtGet();
  check('真实鼠标拖共享边界：空档[500,1000) B[1000,1600)',
    wt.timing.segments[1].endMs === 1000 && wt.timing.segments[2].startMs === 1000 &&
    wt.timing.segments[2].endMs === 1600, JSON.stringify(wt.timing.segments.map((s) => [s.startMs, s.endMs])));

  // 显式区间留空档：B 入点拖后，空档不被伸长；交叠被拒绝
  let sr = await page.evaluate(() => window.__WB__.wtSetRange('cue-K', window.__WB__.wtGet('cue-K').timing.segments[2].id, { startMs: 1100 }));
  check('显式区间编辑成功且相邻空档保持不变', sr.ok && (await wtGet()).timing.segments[1].endMs === 1000);
  check('显式空档 [1000,1100) 不高亮', (await wtHL(1050)) === null);
  const invalidRange = await page.evaluate(() => window.__WB__.wtSetRange('cue-K', window.__WB__.wtGet('cue-K').timing.segments[2].id, { startMs: 400 }));
  check('与相邻词交叠被拒绝', invalidRange.ok === false && /交叠/.test(invalidRange.error), invalidRange.error);

  // 边界数组：含空档时输入禁用；恢复连续后可派生
  check('含空档时边界数组输入禁用', (await page.locator('[data-testid=wt-boundary-input]').isDisabled()) === true);
  const bb = await page.evaluate(() => window.__WB__.wtApplyBoundaries('cue-K', [0, 500, 800, 1600]));
  check('边界数组恢复连续区间（共享边界表示）', bb.ok === true, JSON.stringify(bb));
  wt = await wtGet();
  check('派生后三段连续且 B=[800,1600)',
    wt.timing.segments.map((s) => `${s.startMs}-${s.endMs}`).join('|') === '0-500|500-800|800-1600');
  const badBoundary = await page.evaluate(() => window.__WB__.wtApplyBoundaries('cue-K', [0, 500, 500, 1600]));
  check('非严格递增边界数组被拒绝', badBoundary.ok === false);

  // 词拆分：用户必须给新的内部时刻 + 字素边界
  await loadKaraoke();
  await page.evaluate((id) => window.__WB__.setText(id, 'hello world'), 'cue-K');
  await sleep(200);
  wt = await wtGet();
  check('改字后整体进入待重新计时（pending）', wt.timing.status === 'pending');
  const helloSeg = wt.timing.segments[0];
  const fillTiming = await page.evaluate(() => window.__WB__.wtApplyBoundaries('cue-K', [0, 700, 1200, 2000]));
  check('重新计时：3 片边界数组应用成功', fillTiming.ok === true, JSON.stringify(fillTiming));
  const splitOk = await page.evaluate(({ id, sid }) => window.__WB__.wtSplit(id, sid, 2, 300), { id: 'cue-K', sid: helloSeg.id });
  check('拆词：hello 在字素边界 2、时刻 300 拆为 he/llo', splitOk.ok === true, JSON.stringify(splitOk));
  wt = await wtGet();
  check('拆分后两词在 300ms 连续且身份稳定（左片保留原 id）',
    wt.timing.segments[0].text === 'he' && wt.timing.segments[1].text === 'llo' &&
    wt.timing.segments[0].id === helloSeg.id &&
    wt.timing.segments[0].endMs === 300 && wt.timing.segments[1].startMs === 300);
  const splitBad1 = await page.evaluate(({ id, sid }) => window.__WB__.wtSplit(id, sid, 0, 300), { id: 'cue-K', sid: helloSeg.id });
  check('拆词拒绝非内部字素边界', splitBad1.ok === false);

  // 合并相邻词且中间有静默 → 内部停顿标记，不伪造连续高亮
  await loadKaraoke();
  const mergeR = await page.evaluate(({ id, a, b }) => window.__WB__.wtMerge(id, a, b), { id: 'cue-K', a: idA, b: idB });
  check('A/B 合并成功（吸收空白段）', mergeR.ok === true, JSON.stringify(mergeR));
  wt = await wtGet();
  const mergedSeg = wt.timing.segments[0];
  check('合并词文本为 A B 且停顿标记 [500,800) 保留',
    mergedSeg.text === 'A B' && JSON.stringify(mergedSeg.pauses) === JSON.stringify([{ startMs: 500, endMs: 800 }]));
  check('停顿区间 t=500/700 不高亮，t=800 仍亮合并词',
    (await wtHL(500)) === null && (await wtHL(700)) === null && (await wtHL(800)) === mergedSeg.id);

  // 文字变更身份复用 + 重复同词不继承
  await loadKaraoke();
  const before = await wtGet();
  await page.evaluate((id) => window.__WB__.setText(id, 'A C'), 'cue-K');
  await sleep(200);
  wt = await wtGet();
  const keptA = wt.timing.segments.find((s) => s.text === 'A');
  const newC = wt.timing.segments.find((s) => s.text === 'C');
  check('身份复用：A 身份与时标保留', keptA.id === before.timing.segments[0].id && keptA.startMs === 0 && keptA.endMs === 500);
  check('变化词 C 为新身份且未计时，整句 pending', newC.id !== before.timing.segments[2].id && newC.timed === false && wt.timing.status === 'pending');
  await page.evaluate((id) => window.__WB__.setText(id, 'B X'), 'cue-K');
  await sleep(200);
  wt = await wtGet();
  check('重复同词不继承另一处时标：句首 B 是新的未计时词片',
    wt.timing.segments[0].text === 'B' && wt.timing.segments[0].timed === false &&
    wt.timing.segments[0].id !== before.timing.segments[2].id);

  // 组合字符与跨词粘贴：词片仍按字素边界完整覆盖原文
  await page.evaluate((id) => window.__WB__.setText(id, 'café 世界 alpha'), 'cue-K');
  await sleep(200);
  wt = await wtGet();
  check('组合字符/跨词粘贴后词片拼接恰好覆盖原文一次',
    wt.timing.segments.map((s) => s.text).join('') === 'café 世界 alpha' &&
    wt.timing.segments[0].graphemeEnd - wt.timing.segments[0].graphemeStart === 4);

  // 删除词：'A B' → 'A'，剩余词保留身份与时标，被删词片与空白段消失且覆盖完整
  await loadKaraoke();
  const beforeDel = await wtGet();
  await page.evaluate((id) => window.__WB__.setText(id, 'A'), 'cue-K');
  await sleep(200);
  wt = await wtGet();
  check('删除词后只保留 A（身份/时标不变），覆盖仍完整且可发布',
    wt.timing.segments.length === 1 &&
    wt.timing.segments[0].id === beforeDel.timing.segments[0].id &&
    wt.timing.segments[0].startMs === 0 && wt.timing.segments[0].endMs === 500 &&
    wt.timing.segments.map((s) => s.text).join('') === 'A' &&
    wt.timing.status === 'resolved');

  // 父句缩短 → 范围校验失败、pending、导出被阻止
  await loadKaraoke();
  const shortR = await page.evaluate((id) => window.__WB__.commitTime(id, { endMs: 1000 }), 'cue-K');
  check('父句缩短提交成功', shortR === null, JSON.stringify(shortR));
  let issues = await page.evaluate((id) => window.__WB__.wtValidate(id), 'cue-K');
  check('缩短后词时标校验报告问题（未解决不发布）', Array.isArray(issues) && issues.length > 0, JSON.stringify(issues));
  let wtPkg = await page.evaluate(() => window.__WB__.exportPackage());
  check('未解决词时标阻止发布 publishable=false',
    wtPkg.validation.publishable === false && wtPkg.validation.wordTimingIssueCueIds.includes('cue-K'));

  // 旧预览晚到：修订变化后旧预览令牌判定过期
  await loadKaraoke();
  const token = await page.evaluate((id) => window.__WB__.wtCapturePreview(id), 'cue-K');
  await page.evaluate(() => window.__WB__.wtSetRange('cue-K', window.__WB__.wtGet('cue-K').timing.segments[2].id, { endMs: 1500 }));
  const stale = await page.evaluate((t) => window.__WB__.wtIsPreviewStale(t), token);
  check('旧预览晚到：修订变化后旧令牌过期', stale === true);
  const token2 = await page.evaluate((id) => window.__WB__.wtCapturePreview(id), 'cue-K');
  check('新预览令牌未过期', (await page.evaluate((t) => window.__WB__.wtIsPreviewStale(t), token2)) === false);

  // 面板与时间轴可视化联动
  await loadKaraoke();
  await page.evaluate((id) => window.__WB__.setSelected(id), 'cue-K');
  await page.waitForSelector('[data-testid=wt-panel]', { timeout: 5000 });
  check('逐词面板渲染 3 个词片行', (await page.locator('[data-testid=wt-seg-row]').count()) === 3);
  check('时间轴字幕块内渲染词片迷你条（3 个 pip）',
    (await page.locator('[data-testid=cue-word-strip]').count()) === 1 &&
    (await page.locator('[data-testid=cue-word-pip]').count()) === 3);
  check('状态徽标为已解决', (await page.locator('[data-testid=wt-status]').textContent()).includes('已解决'));
  await wbCall('seek', 800); await waitSettledTime(800);
  check('迷你条命中 pip 与画布高亮同段',
    (await page.locator('[data-testid=cue-word-pip].pip-hit').getAttribute('data-seg-id')) === idB);
  await page.screenshot({ path: `${SHOT_DIR}/11-karaoke-panel.png` });

  // 已解决时导出包含词时标且可发布
  wtPkg = await page.evaluate(() => window.__WB__.exportPackage());
  check('已解决词时标随包导出且 publishable=true',
    wtPkg.validation.publishable === true &&
    wtPkg.cues[0].wordTiming &&
    wtPkg.cues[0].wordTiming.segments.length === 3 &&
    wtPkg.wordTimingRule.speechRecognition === 'none' &&
    wtPkg.wordTimingRule.gapsNeverHighlight === true,
    JSON.stringify(wtPkg.validation));

  // 刷新后从 IndexedDB 恢复：词片身份与区间一并还原
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('[data-testid=welcome-overlay]', { timeout: 15000 });
  await page.waitForSelector('[data-testid=recovery-card]', { timeout: 8000 });
  await page.click('[data-testid=btn-recover]');
  await page.waitForFunction(() => window.__WB__?.getState()?.cues?.length === 1, null, { timeout: 15000 });
  const restored = await page.evaluate((id) => window.__WB__.wtGet(id), 'cue-K');
  check('重载恢复后逐词计时完整还原（3 片、区间与状态一致）',
    restored && restored.timing.segments.length === 3 &&
    restored.timing.segments.map((s) => `${s.kind}:${s.startMs}-${s.endMs}`).join('|') === 'word:0-500|space:500-800|word:800-1600' &&
    restored.timing.status === 'resolved',
    JSON.stringify(restored?.timing?.segments));
} catch (err) {
  check('E2E 执行无异常', false, err?.stack || String(err));
  await page.screenshot({ path: `${SHOT_DIR}/error.png` }).catch(() => {});
} finally {
  await sleep(500);
  const realErrors = consoleErrors.filter((e) => !/Failed to load resource|favicon|404|dbus|DBus|bus\.cc|Floss|VizNull|sandbox_linux/i.test(e));
  check('浏览器控制台无未预期错误', realErrors.length === 0, realErrors.slice(0, 5).join(' || '));
  await browser.close();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n==== E2E SUMMARY: ${results.length - failed.length}/${results.length} passed ====`);
  process.exit(failed.length === 0 ? 0 : 1);
}
