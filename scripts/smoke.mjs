import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import iconv from 'iconv-lite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixtureDir = path.join(root, 'fixtures', '书库');
const shotDir = path.join(root, 'screenshots');
fs.mkdirSync(shotDir, { recursive: true });

const libDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jiaoyue-lib-'));
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jiaoyue-data-'));
fs.cpSync(fixtureDir, libDir, { recursive: true });

const results = [];
function check(name, condition, detail = '') {
  const ok = !!condition;
  results.push({ name, ok });
  const line = `${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`;
  if (ok) console.log(line);
  else console.error(line);
}

const statePath = path.join(userDataDir, 'state.json');
function readState() {
  try {
    return JSON.parse(fs.readFileSync(statePath, 'utf8'));
  } catch {
    return null;
  }
}
/** 新版书籍 id 为 “目录名@路径哈希”，按目录名找到进度键 */
function bookKeyOf(state, dirName) {
  return Object.keys(state?.books ?? {}).find((key) => key.startsWith(`${dirName}@`));
}

async function waitFor(fn, { timeout = 6000, interval = 120, label = 'condition' } = {}) {
  const started = Date.now();
  let last;
  while (Date.now() - started < timeout) {
    try {
      last = await fn();
      if (last) return last;
    } catch (error) {
      last = error;
    }
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
  throw new Error(`Timed out waiting for ${label} (last=${typeof last === 'string' ? last : JSON.stringify(last)})`);
}

async function clickEditorParagraph(page, index = 0) {
  const rect = await page.evaluate((i) => {
    const root =
      document.querySelector('[data-testid="editor-flow"]') ||
      document.querySelector('[data-testid="flow-prose"]');
    const ps = root ? root.querySelectorAll('p') : [];
    const p = ps[Math.min(i, ps.length - 1)];
    if (!p) return null;
    const r = p.getBoundingClientRect();
    return { x: r.left, y: r.top };
  }, index);
  if (!rect) throw new Error('editor paragraph not found');
  await page.mouse.click(rect.x + 46, rect.y + 14);
  await page.waitForTimeout(180);
}

async function placeCaretAtEnd(page) {
  await page.evaluate(() => {
    const root =
      document.querySelector('[data-testid="editor-flow"]') ||
      document.querySelector('[data-testid="flow-prose"]');
    if (!root) return;
    root.focus();
    const ps = root.querySelectorAll('p');
    const last = ps[ps.length - 1];
    const range = document.createRange();
    range.selectNodeContents(last);
    range.collapse(false);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  });
  await page.waitForTimeout(150);
}

function bakNames(book, base) {
  return fs
    .readdirSync(path.join(libDir, book))
    .filter((name) => name.startsWith(`${base}-v`) && name.endsWith('.bak'))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
}

function launchApp({ libRoot = libDir, dataDir = userDataDir } = {}) {
  const env = {
    ...process.env,
    JIAOYUE_LIBRARY_ROOT: libRoot,
    JIAOYUE_USER_DATA: dataDir,
    JIAOYUE_DISABLE_GPU: '1',
  };
  delete env.ELECTRON_RUN_AS_NODE;
  return electron.launch({
    executablePath: path.join(root, 'node_modules', 'electron', 'dist', 'electron'),
    args: [root, '--no-sandbox', '--ozone-platform=x11', '--disable-gpu'],
    env,
    cwd: root,
    timeout: 60000,
  });
}

const pageErrors = [];
const consoleErrors = [];

let app;
try {
  app = await launchApp();
  let page = await app.firstWindow({ timeout: 30000 });
  const hookPage = (target) => {
    target.on('pageerror', (error) => pageErrors.push(error.message));
    target.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(message.text());
    });
  };
  hookPage(page);

  await page.waitForSelector('[data-testid="shelf-app"]', { timeout: 20000 });
  await page.waitForTimeout(700);

  /* ---------- 1. 书架扫描 ---------- */
  const cardCount = await page.locator('[data-testid="book-card"]').count();
  check('书架扫描出 3 部作品', cardCount === 3, `cards=${cardCount}`);
  const titles = await page.locator('.book-card .book-title').allInnerTexts();
  check(
    '书名与章节数正确',
    ['雾港来信', '南山旧事', '长夜行舟'].every((title) => titles.includes(title)),
    titles.join(' / '),
  );
  const statValues = (await page.locator('.stat b').allInnerTexts()).map((text) => text.trim());
  check(
    '统计条：3 部 / 12 章 / 已读 0 / 定稿 4 / 定稿后改动 0',
    JSON.stringify(statValues) === JSON.stringify(['3', '12', '0', '4', '0']),
    statValues.join(','),
  );
  const wugangMeta = await page
    .locator('[data-testid="book-card"][data-book-dir="雾港来信"] .book-meta')
    .innerText();
  check('雾港来信为分章 TXT · 5 章', /分章 TXT · 5 章/.test(wugangMeta), wugangMeta);
  const nanshanMeta = await page
    .locator('[data-testid="book-card"][data-book-dir="南山旧事"] .book-meta')
    .innerText();
  check('南山旧事为分章 MD · 4 章', /分章 MD · 4 章/.test(nanshanMeta), nanshanMeta);
  const finalBadge = await page
    .locator('[data-testid="book-card"][data-book-dir="南山旧事"] .bp-row')
    .innerText();
  check('南山旧事识别出 3 章定稿', /定稿\s*3/.test(finalBadge), finalBadge.replace(/\s+/g, ' '));

  await page.screenshot({ path: path.join(shotDir, '05-书架-1500.png') });

  /* ---------- 2. 宽屏书架 ---------- */
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].setContentSize(2560, 1600, false);
  });
  await page.waitForTimeout(500);
  const shelfCols = await page.evaluate(
    () => getComputedStyle(document.querySelector('.book-grid')).gridTemplateColumns.split(' ').length,
  );
  check('2560 宽窗口书架为 3 列', shelfCols === 3, `cols=${shelfCols}`);
  await page.screenshot({ path: path.join(shotDir, '01-书架-2560.png') });

  /* ---------- 3. 打开书：自动三页 + 章末已读 ---------- */
  await page.locator('[data-testid="book-card"][data-book-dir="雾港来信"]').click();
  await page.waitForSelector('[data-testid="review-app"]');
  await page.waitForSelector('[data-testid="page"]', { timeout: 10000 });
  await page.waitForTimeout(900);
  const heading1 = (await page.locator('[data-testid="chapter-heading"]').innerText()).replace(/\s+/g, ' ');
  check('默认打开第一章 雪夜来信', heading1.includes('第一章 雪夜来信'), heading1);
  const activeSeg1 = (await page.locator('.seg-item.active').innerText()).trim();
  check('2560 宽窗口自动选择三页', activeSeg1 === '三页', activeSeg1);
  const autoFlagActive = await page.locator('[data-testid="auto-flag"]').evaluate((el) => el.classList.contains('active'));
  check('“自动”标记处于激活状态', autoFlagActive);
  const ch1Read = await page
    .locator('[data-testid="chapter-item"][data-chapter-id="第一章 雪夜来信.txt"]')
    .getAttribute('data-read');
  check('单页章节滚到章末后自动标为已读', ch1Read === 'true', `data-read=${ch1Read}`);

  /* ---------- 4. 长章节三页排版 ---------- */
  await page.locator('[data-testid="chapter-item"][data-chapter-id="第二章 旧钟楼.txt"]').click();
  await waitFor(
    async () => (await page.locator('[data-testid="chapter-heading"]').innerText()).includes('第二章 旧钟楼'),
    { label: '第二章 heading' },
  );
  await waitFor(async () => (await page.locator('[data-testid="page"]').count()) === 3, {
    label: '3 visible pages',
  });
  await page.waitForTimeout(500);
  const heading2 = (await page.locator('[data-testid="chapter-heading"]').innerText()).replace(/\s+/g, ' ');
  const pages2560 = Number((heading2.match(/本章共 (\d+) 页/) ?? [])[1] ?? 0);
  check('第二章在 2560 宽窗口分页为 3 页', pages2560 === 3, heading2);
  check('三页并排时没有空白占位页', (await page.locator('[data-testid="blank-page"]').count()) === 0);
  const overflow2560 = await page.evaluate(() => {
    const pages = document.querySelector('[data-testid="pages"]');
    const flow = document.querySelector('[data-testid="editor-flow"]');
    if (!pages || !flow) return { ok: false, reason: 'missing nodes' };
    const pr = pages.getBoundingClientRect();
    const fr = flow.getBoundingClientRect();
    const styles = getComputedStyle(pages);
    const pageH = Number.parseFloat(styles.getPropertyValue('--page-h'));
    const footerH = Number.parseFloat(styles.getPropertyValue('--footer-h'));
    return {
      ok:
        Math.abs(fr.height - (pageH - footerH)) <= 1 &&
        Math.abs(fr.left - pr.left) <= 1 &&
        Math.abs(fr.top - pr.top) <= 1 &&
        Math.abs(fr.width - pr.width) <= 1 &&
        fr.right <= pr.right + 1 &&
        fr.bottom <= pr.bottom - footerH + 1,
      pageH: Math.round(pageH),
      footerH: Math.round(footerH),
      flowH: Math.round(fr.height),
      flowLeft: Math.round(fr.left),
      pagesLeft: Math.round(pr.left),
      flowW: Math.round(fr.width),
      pagesW: Math.round(pr.width),
      paragraphs: flow.querySelectorAll('p').length,
    };
  });
  check('三页正文多栏文本流与纸页同宽，且止于页脚上方（不压页脚）', overflow2560.ok && overflow2560.paragraphs >= 10, JSON.stringify(overflow2560));
  await page.screenshot({ path: path.join(shotDir, '02-审阅-2560.png') });

  /* ---------- 5. 缩窄窗口自动降为双页 ---------- */
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].setContentSize(1500, 960, false);
  });
  await page.waitForTimeout(700);
  const activeSeg2 = (await page.locator('.seg-item.active').innerText()).trim();
  check('1500 宽窗口自动降为双页', activeSeg2 === '双页', activeSeg2);
  const heading2b = (await page.locator('[data-testid="chapter-heading"]').innerText()).replace(/\s+/g, ' ');
  const pages1500 = Number((heading2b.match(/本章共 (\d+) 页/) ?? [])[1] ?? 0);
  check('1500 宽窗口下第二章重新分页为更多页（>3）', pages1500 > 3, `pages=${pages1500}`);
  const visible1500 = await page.locator('[data-testid="page"]').count();
  check('双页模式显示 2 张纸页', visible1500 === 2, `visible=${visible1500}`);
  await page.screenshot({ path: path.join(shotDir, '03-审阅-1500.png') });

  /* ---------- 6. 缩放（并持久化） ---------- */
  const fontBefore = await page.evaluate(() => Number.parseFloat(getComputedStyle(document.querySelector('.prose')).fontSize));
  await page.locator('[data-testid="zoom-in"]').click();
  await page.locator('[data-testid="zoom-in"]').click();
  await page.waitForTimeout(700);
  const zoomLabel = (await page.locator('[data-testid="zoom-value"]').innerText()).trim();
  const fontAfter = await page.evaluate(() => {
    const node = document.querySelector('[data-testid="editor-flow"]');
    return node ? Number.parseFloat(getComputedStyle(node).fontSize) : 0;
  });
  const headingZoom = (await page.locator('[data-testid="chapter-heading"]').innerText()).replace(/\s+/g, ' ');
  const pagesZoom = Number((headingZoom.match(/本章共 (\d+) 页/) ?? [])[1] ?? 0);
  check('放大到 120% 后字号变大且重新分页', zoomLabel === '120%' && fontAfter > fontBefore && pagesZoom > pages1500, `zoom=${zoomLabel}, font ${fontBefore}→${fontAfter}, pages ${pages1500}→${pagesZoom}`);
  await waitFor(async () => readState()?.zoom === 1.2, { label: 'state zoom=1.2' });
  check('缩放比例写入 state.json', readState()?.zoom === 1.2);
  await page.locator('[data-testid="zoom-value"]').click();
  await page.waitForTimeout(600);
  await waitFor(async () => readState()?.zoom === 1, { label: 'state zoom=1' });
  const fontReset = await page.evaluate(() => Number.parseFloat(getComputedStyle(document.querySelector('.prose')).fontSize));
  check('点击百分比恢复 100%', (await page.locator('[data-testid="zoom-value"]').innerText()).trim() === '100%' && Math.abs(fontReset - fontBefore) < 0.01, `font=${fontReset}`);

  /* ---------- 7. 翻页 / 章末已读 / 筛选 ---------- */
  await page.keyboard.press('End');
  await page.waitForTimeout(800);
  const ch2Read = await page
    .locator('[data-testid="chapter-item"][data-chapter-id="第二章 旧钟楼.txt"]')
    .getAttribute('data-read');
  check('End 跳到章末后第二章自动记为已读', ch2Read === 'true', `data-read=${ch2Read}`);
  const lastPageVisible = await page.locator('[data-testid="page"]').last().innerText();
  check('末屏显示最后一页', lastPageVisible.includes(`第 ${pages1500} / ${pages1500} 页`), lastPageVisible.split('\n').pop());
  await page.keyboard.press('Home');
  await page.waitForTimeout(300);
  const firstPageVisible = await page.locator('[data-testid="page"]').first().innerText();
  check('Home 回到第 1 页', firstPageVisible.includes(`第 1 / ${pages1500} 页`));
  await page.locator('.filter[data-filter="unread"]').click();
  await page.waitForTimeout(150);
  const unreadItems = await page.locator('[data-testid="chapter-item"]').count();
  check('“未读”筛选只显示 3 章', unreadItems === 3, `count=${unreadItems}`);
  await page.locator('.filter[data-filter="final"]').click();
  await page.waitForTimeout(150);
  const finalItems = await page.locator('[data-testid="chapter-item"]').count();
  check('“定稿”筛选只显示 1 章', finalItems === 1, `count=${finalItems}`);
  await page.locator('.filter[data-filter="all"]').click();
  await page.waitForTimeout(150);

  /* ---------- 8. 右键切换已读 + Ctrl 上下切章 ---------- */
  const third = page.locator('[data-testid="chapter-item"][data-chapter-id="第三章 名单上的名字.txt"]');
  await third.click({ button: 'right' });
  await waitFor(async () => (await third.getAttribute('data-read')) === 'true', { label: 'right-click mark read' });
  check('右键把未读章切换为已读', true);
  await third.click({ button: 'right' });
  await waitFor(async () => (await third.getAttribute('data-read')) === 'false', { label: 'right-click mark unread' });
  check('再次右键切回未读', true);
  await page.keyboard.press('Control+ArrowDown');
  await waitFor(
    async () => (await page.locator('[data-testid="chapter-heading"]').innerText()).includes('第三章 名单上的名字'),
    { label: 'Ctrl+ArrowDown to chapter 3' },
  );
  check('Ctrl+↓ 切换到下一章', true);
  await page.keyboard.press('Control+ArrowUp');
  await waitFor(
    async () => (await page.locator('[data-testid="chapter-heading"]').innerText()).includes('第二章 旧钟楼'),
    { label: 'Ctrl+ArrowUp to chapter 2' },
  );
  check('Ctrl+↑ 切换回上一章', true);
  await page.waitForTimeout(300);

  /* ---------- 9. 手动页数与极窄窗口 ---------- */
  await page.locator('.seg-item[data-mode="1"]').click();
  await page.waitForTimeout(500);
  const segManual = (await page.locator('.seg-item.active').innerText()).trim();
  const visibleManual = await page.locator('[data-testid="page"]').count();
  check('手动切到单页后只显示 1 页', segManual === '单页' && visibleManual === 1, `${segManual}, visible=${visibleManual}`);
  await page.locator('[data-testid="auto-flag"]').click();
  await page.waitForTimeout(500);
  const segAutoBack = (await page.locator('.seg-item.active').innerText()).trim();
  check('点击“自动”恢复自动双页', segAutoBack === '双页', segAutoBack);
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].setContentSize(1180, 860, false);
  });
  await page.waitForTimeout(700);
  const segNarrow = (await page.locator('.seg-item.active').innerText()).trim();
  check('1180 窄窗口自动降为单页', segNarrow === '单页', segNarrow);
  await page.screenshot({ path: path.join(shotDir, '04-审阅-1180-单页.png') });
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].setContentSize(1500, 960, false);
  });
  await page.waitForTimeout(700);
  check('恢复 1500 后自动回到双页', (await page.locator('.seg-item.active').innerText()).trim() === '双页');

  /* ---------- 9b. 流式模式（连续纵向滚动） ---------- */
  const ch2Item = page.locator('[data-testid="chapter-item"][data-chapter-id="第二章 旧钟楼.txt"]');
  await ch2Item.click({ button: 'right' });
  await waitFor(async () => (await ch2Item.getAttribute('data-read')) === 'false', { label: 'mark ch2 unread for flow test' });
  await page.locator('.seg-item[data-mode="flow"]').click();
  await page.waitForSelector('[data-testid="flow-sheet"]', { timeout: 6000 });
  await page.waitForTimeout(500);
  const segFlow = (await page.locator('.seg-item.active').innerText()).trim();
  check('切到“流式”后分段按钮高亮流式', segFlow === '流式', segFlow);
  check('流式模式不再输出分页纸页与空白页', (await page.locator('[data-testid="page"]').count()) === 0 && (await page.locator('[data-testid="blank-page"]').count()) === 0);
  const pagesMetaFlow = (await page.locator('[data-testid="chapter-pages"]').innerText()).trim();
  check('顶栏显示“流式滚动”而非页数', pagesMetaFlow.includes('流式滚动'), pagesMetaFlow);
  const flowMetrics = await page.evaluate(() => {
    const el = document.querySelector('[data-testid="flow-scroll"]');
    const sheet = document.querySelector('[data-testid="flow-sheet"]');
    const prose = document.querySelector('[data-testid="flow-prose"]');
    return {
      scrollable: el.scrollHeight - el.clientHeight > 40,
      sheetW: Math.round(sheet.getBoundingClientRect().width),
      paragraphs: prose.querySelectorAll('p').length,
      proseSize: Number.parseFloat(getComputedStyle(prose).fontSize),
    };
  });
  check('流式容器可纵向滚动且单栏长页渲染段落', flowMetrics.scrollable && flowMetrics.paragraphs > 2, JSON.stringify(flowMetrics));
  check('流式栏宽按阅读栏封顶（≤860px）', flowMetrics.sheetW <= 860 && flowMetrics.sheetW >= 600, `w=${flowMetrics.sheetW}`);
  await page.waitForTimeout(700);
  check('刚进入流式（未滚到章末）不会被误标已读', (await ch2Item.getAttribute('data-read')) === 'false');
  const flowStateMid = await page.evaluate(() => {
    const el = document.querySelector('[data-testid="flow-scroll"]');
    el.scrollTop = Math.round((el.scrollHeight - el.clientHeight) / 2);
    return el.scrollTop;
  });
  await page.waitForTimeout(450);
  const flowMid = await page.evaluate(() => ({
    pill: document.querySelector('[data-testid="flow-progress"]').textContent.replace(/\s+/g, ' ').trim(),
    width: document.querySelector('[data-testid="flow-progress"] b').style.width,
  }));
  check(
    '滚到一半时进度条与百分比同步（1–99%）',
    flowStateMid > 0 && /(\d+)%/.test(flowMid.pill) && Number(flowMid.pill.match(/(\d+)%/)[1]) > 1 && Number(flowMid.pill.match(/(\d+)%/)[1]) < 100,
    `${flowMid.pill} / bar=${flowMid.width}`,
  );
  check('滚到中途仍保持未读', (await ch2Item.getAttribute('data-read')) === 'false');
  await page.screenshot({ path: path.join(shotDir, '08-审阅-1500-流式.png') });
  await page.locator('[data-testid="chapter-heading"]').click();
  await page.keyboard.press('End');
  await page.waitForTimeout(900);
  const flowEnd = await page.evaluate(() => ({
    pill: document.querySelector('[data-testid="flow-progress"]').textContent.replace(/\s+/g, ' ').trim(),
    top: Math.round(document.querySelector('[data-testid="flow-scroll"]').scrollTop),
    max: document.querySelector('[data-testid="flow-scroll"]').scrollHeight - document.querySelector('[data-testid="flow-scroll"]').clientHeight,
  }));
  check('按 End 滚到章末且进度显示 100%', flowEnd.pill.includes('100%') && flowEnd.max - flowEnd.top <= 2, JSON.stringify(flowEnd));
  await waitFor(async () => (await ch2Item.getAttribute('data-read')) === 'true', { timeout: 5000, label: 'flow end auto read' });
  check('流式滚到章末停留后自动记为已读', true);
  await page.screenshot({ path: path.join(shotDir, '09-流式-章末-1500.png') });
  await page.keyboard.press('PageUp');
  await page.waitForTimeout(350);
  const flowUpTop = await page.evaluate(() => Math.round(document.querySelector('[data-testid="flow-scroll"]').scrollTop));
  check('流式模式下 PageUp / 方向键可向上滚动', flowUpTop < flowEnd.top, `scrollTop ${flowEnd.top}→${flowUpTop}`);
  const flowSizeBefore = await page.evaluate(() => Number.parseFloat(getComputedStyle(document.querySelector('[data-testid="flow-prose"]')).fontSize));
  await page.locator('[data-testid="zoom-in"]').click();
  await page.locator('[data-testid="zoom-in"]').click();
  await page.waitForTimeout(350);
  const flowSizeAfter = await page.evaluate(() => Number.parseFloat(getComputedStyle(document.querySelector('[data-testid="flow-prose"]')).fontSize));
  check('流式模式下缩放会改变正文字号', flowSizeAfter > flowSizeBefore * 1.1, `${flowSizeBefore}px→${flowSizeAfter}px`);
  await page.locator('[data-testid="zoom-value"]').click();
  await page.waitForTimeout(300);
  // 切回自动再切回流式：应回到顶部
  await page.locator('[data-testid="auto-flag"]').click();
  await page.waitForSelector('[data-testid="page"]', { timeout: 5000 });
  await page.waitForTimeout(400);
  check('流式切回“自动”恢复纸页分页', (await page.locator('.seg-item.active').innerText()).trim() === '双页' && (await page.locator('[data-testid="page"]').count()) === 2);
  await page.locator('.seg-item[data-mode="flow"]').click();
  await page.waitForSelector('[data-testid="flow-sheet"]', { timeout: 5000 });
  await page.waitForTimeout(500);
  const flowReset = await page.evaluate(() => ({
    top: Math.round(document.querySelector('[data-testid="flow-scroll"]').scrollTop),
    pill: document.querySelector('[data-testid="flow-progress"]').textContent.replace(/\s+/g, ' ').trim(),
  }));
  check('重新进入流式从章首开始（滚动位置归零）', flowReset.top === 0 && /0%|\s0%/.test(flowReset.pill), JSON.stringify(flowReset));
  check('state.json 持久化 pageMode = flow', readState()?.pageMode === 'flow', `pageMode=${readState()?.pageMode}`);
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].setContentSize(2560, 1600, false);
  });
  await page.waitForTimeout(700);
  const flowWide = await page.evaluate(() => Math.round(document.querySelector('[data-testid="flow-sheet"]').getBoundingClientRect().width));
  check('2560 宽屏下流式栏宽仍封顶 860px 居中', flowWide <= 860 && flowWide >= 820, `w=${flowWide}`);
  await page.screenshot({ path: path.join(shotDir, '10-流式-2560.png') });
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].setContentSize(1500, 960, false);
  });
  await page.waitForTimeout(600);
  await page.locator('[data-testid="auto-flag"]').click();
  await page.waitForSelector('[data-testid="page"]', { timeout: 5000 });
  await page.waitForTimeout(500);
  check('流式测试后切回自动双页并恢复页数显示', (await page.locator('.seg-item.active').innerText()).trim() === '双页' && (await page.locator('[data-testid="chapter-pages"]').innerText()).includes('页'), (await page.locator('[data-testid="chapter-heading"]').innerText()).replace(/\s+/g, ' '));
  const stateAfterFlow = readState();
  check('流式测试后 state.json 恢复 pageMode = auto', stateAfterFlow?.pageMode === 'auto', `pageMode=${stateAfterFlow?.pageMode}`);

  /* ---------- 10. 外部修改文件 → 自动刷新 ---------- */
  const chapter2Path = path.join(libDir, '雾港来信', '第二章 旧钟楼.txt');
  const marker = '【外部自动刷新标记：潮声在石阶下面退了第三次】';
  const wordsBefore = Number((heading2b.match(/([\d,]+)\s*字/) ?? [])[1]?.replace(/,/g, '') ?? 0);
  fs.appendFileSync(chapter2Path, `\n\n守钟人把那张纸重新折好时，窗外的雾已经薄了一层。${marker}\n`, 'utf8');
  await waitFor(async () => (await page.locator('[data-testid="notice"]').count()) > 0, {
    timeout: 8000,
    label: 'external change notice',
  });
  const noticeText = await page.locator('[data-testid="notice"]').innerText();
  check('外部追加正文后显示“正文已自动刷新”提示', noticeText.includes('自动刷新'), noticeText.split('\n')[0]);
  const headingAfterChange = (await page.locator('[data-testid="chapter-heading"]').innerText()).replace(/\s+/g, ' ');
  const wordsAfter = Number((headingAfterChange.match(/([\d,]+)\s*字/) ?? [])[1]?.replace(/,/g, '') ?? 0);
  check('外部改动后字数重新统计', wordsAfter > wordsBefore && wordsBefore > 0, `字数 ${wordsBefore}→${wordsAfter}；${headingAfterChange}`);
  await page.keyboard.press('End');
  await waitFor(
    async () =>
      page.evaluate((target) => {
        const pages = document.querySelector('[data-testid="pages"]');
        const flow = document.querySelector('[data-testid="editor-flow"]');
        if (!pages || !flow) return false;
        const ps = Array.from(flow.querySelectorAll('p'));
        const node = ps.find((p) => (p.textContent ?? '').includes(target));
        if (!node) return false;
        const box = pages.getBoundingClientRect();
        const rect = node.getBoundingClientRect();
        return (
          rect.left >= box.left - 2 &&
          rect.right <= box.right + 2 &&
          rect.top >= box.top - 2 &&
          rect.bottom <= box.bottom + 2
        );
      }, marker),
    { timeout: 5000, label: 'marker visible on last page' },
  );
  check('翻到末页可看到外部追加的新段落（正文已自动刷新）', true);
  await page.keyboard.press('Home');
  await page.waitForTimeout(250);

  const newChapterPath = path.join(libDir, '雾港来信', '第六章 潮汐之后.txt');
  fs.writeFileSync(newChapterPath, '潮水退去以后，码头上只剩下一排湿脚印。\n', 'utf8');
  await waitFor(async () => (await page.locator('[data-testid="chapter-item"]').count()) === 6, {
    timeout: 8000,
    label: 'new chapter appears in sidebar',
  });
  check('外部新增章节文件后章节栏自动出现第六章', true);
  fs.rmSync(newChapterPath);
  await waitFor(async () => (await page.locator('[data-testid="chapter-item"]').count()) === 5, {
    timeout: 8000,
    label: 'removed chapter disappears from sidebar',
  });
  check('外部删除章节文件后章节栏自动移除', true);

  /* ---------- 11. 返回书架 / 设置 / 搜索 / 导航 ---------- */
  await page.locator('.back-btn').click();
  await page.waitForSelector('[data-testid="shelf-app"]');
  await page.waitForTimeout(400);
  const activePill = await page.locator('.book-card.active .pill-now').innerText();
  check('书架高亮上次阅读的书并显示“上次读到 · 第二章 旧钟楼”', activePill.includes('第二章 旧钟楼'), activePill);
  const wugangRead = await page
    .locator('[data-testid="book-card"][data-book-dir="雾港来信"] .bp-row')
    .innerText();
  check('书架进度同步为已读 2 / 5 章', /已读\s*2\s*\/\s*5/.test(wugangRead), wugangRead.replace(/\s+/g, ' '));

  await page.locator('[data-testid="open-settings"]').click();
  await page.waitForSelector('.modal');
  const modalPath = await page.locator('.mrow code').innerText();
  check('设置弹窗显示书库路径', modalPath === libDir, modalPath);
  await page.locator('.modal .btn-ghost', { hasText: '重新扫描' }).click();
  await waitFor(async () => (await page.locator('[data-testid="notice"]').innerText()).includes('已重新扫描书库'), {
    label: 'rescan notice',
  });
  check('设置内“重新扫描”可用', true);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(250);
  check('Esc 关闭设置弹窗', (await page.locator('.modal').count()) === 0);

  await page.locator('.nav-item[data-nav="search"]').click();
  await page.waitForTimeout(200);
  check('点击“全书搜索”后搜索框获得焦点', await page.evaluate(() => document.activeElement?.getAttribute('aria-label') === '搜索书名或章节名'));
  await page.locator('.search-box input').fill('旧钟楼');
  await page.waitForTimeout(250);
  const searchCards = await page.locator('[data-testid="book-card"]').count();
  const hitsText = await page.locator('.book-hits').innerText();
  check('搜索“旧钟楼”只命中雾港来信并标出章节', searchCards === 1 && hitsText.includes('第二章 旧钟楼'), `${searchCards} / ${hitsText}`);
  await page.locator('.search-box input').fill('不存在的书名');
  await page.waitForTimeout(250);
  check('无结果时显示空状态', (await page.locator('[data-testid="shelf-empty"]').count()) === 1);
  await page.locator('[data-testid="shelf-empty"] .btn-ghost', { hasText: '清空搜索' }).click();
  await page.waitForTimeout(200);
  await page.locator('.nav-item[data-nav="final"]').click();
  await page.waitForTimeout(250);
  const finalCards = await page.locator('[data-testid="book-card"]').count();
  check('“定稿归档”只列出有定稿的作品（2 部）', finalCards === 2, `cards=${finalCards}`);
  await page.locator('.nav-item[data-nav="recent"]').click();
  await page.waitForTimeout(250);
  const recentCards = await page.locator('[data-testid="book-card"]').allInnerTexts();
  check('“最近审阅”按最近打开排序（雾港来信）', recentCards.length === 1 && recentCards[0].includes('雾港来信'), `cards=${recentCards.length}`);
  await page.locator('.nav-item[data-nav="shelf"]').click();
  await page.waitForTimeout(300);

  /* ---------- 12. 重启后已读状态与位置保留 ---------- */
  const stateBeforeClose = readState();
  const wgKeyBeforeClose = bookKeyOf(stateBeforeClose, '雾港来信');
  check(
    'state.json：lastBookId 与每本书的 lastChapterId 已保存',
    !!wgKeyBeforeClose &&
      stateBeforeClose?.lastBookId === wgKeyBeforeClose &&
      stateBeforeClose?.books?.[wgKeyBeforeClose]?.lastChapterId === '第二章 旧钟楼.txt',
    `${stateBeforeClose?.lastBookId} / ${stateBeforeClose?.books?.[wgKeyBeforeClose]?.lastChapterId}`,
  );
  check(
    'state.json：第一章、第二章已读',
    stateBeforeClose?.books?.[wgKeyBeforeClose]?.read?.['第一章 雪夜来信.txt'] === true &&
      stateBeforeClose?.books?.[wgKeyBeforeClose]?.read?.['第二章 旧钟楼.txt'] === true,
  );
  await app.close();
  app = null;
  await new Promise((resolve) => setTimeout(resolve, 400));

  app = await launchApp();
  page = await app.firstWindow({ timeout: 30000 });
  hookPage(page);
  await page.waitForSelector('[data-testid="shelf-app"]', { timeout: 20000 });
  await page.waitForTimeout(600);
  const pillAfterRestart = await page.locator('.book-card.active .pill-now').innerText();
  check('重启后书架仍高亮上次阅读位置', pillAfterRestart.includes('第二章 旧钟楼'), pillAfterRestart);
  const progressAfterRestart = await page
    .locator('[data-testid="book-card"][data-book-dir="雾港来信"] .bp-row')
    .innerText();
  check('重启后已读进度保留（2 / 5 章）', /已读\s*2\s*\/\s*5/.test(progressAfterRestart), progressAfterRestart.replace(/\s+/g, ' '));
  const statsAfterRestart = (await page.locator('.stat b').allInnerTexts()).map((text) => text.trim());
  check('重启后统计条已读为 2', statsAfterRestart[2] === '2', statsAfterRestart.join(','));
  await page.screenshot({ path: path.join(shotDir, '06-重启后书架-1500.png') });

  await page.locator('[data-testid="book-card"][data-book-dir="雾港来信"]').click();
  await page.waitForSelector('[data-testid="page"]', { timeout: 10000 });
  await waitFor(
    async () => (await page.locator('[data-testid="chapter-heading"]').innerText()).includes('第二章 旧钟楼'),
    { label: 'reopen at last chapter' },
  );
  check('重启后点击书本直接回到上次读到的第二章', true);
  const thirdAfterRestart = await page
    .locator('[data-testid="chapter-item"][data-chapter-id="第三章 名单上的名字.txt"]')
    .getAttribute('data-read');
  check('重启后第三章仍为未读', thirdAfterRestart === 'false', `data-read=${thirdAfterRestart}`);
  const readCountText = await page.locator('.pc-row b').innerText();
  check('审阅页进度显示 2 / 5 章', /2\s*\/\s*5/.test(readCountText.replace(/\s+/g, ' ')), readCountText.replace(/\s+/g, ' '));
  await page.waitForTimeout(600);
  await page.screenshot({ path: path.join(shotDir, '07-重启后审阅-1500.png') });

  /* ---------- 13. 正文直接编辑 / 备份 / 冲突 / 流式编辑 / 编码保留 ---------- */
  const ch4Path = path.join(libDir, '雾港来信', '第四章 潮汐表.txt');
  const ch4Item = page.locator('[data-testid="chapter-item"][data-chapter-id="第四章 潮汐表.txt"]');
  await ch4Item.click();
  await waitFor(
    async () => (await page.locator('[data-testid="chapter-heading"]').innerText()).includes('第四章 潮汐表'),
    { label: 'open ch4' },
  );
  await page.waitForSelector('[data-testid="editor-flow"]', { timeout: 8000 });
  await page.waitForTimeout(500);
  check(
    '纸页模式正文为可编辑区域（contenteditable）',
    await page.evaluate(
      () => document.querySelector('[data-testid="editor-flow"]')?.getAttribute('contenteditable') === 'true',
    ),
  );
  check(
    '未编辑时保存状态为“可编辑”',
    (await page.locator('[data-testid="save-state"]').getAttribute('data-status')) === 'idle',
    await page.locator('[data-testid="save-status"]').innerText(),
  );

  const ch4Original = fs.readFileSync(ch4Path);
  const markerA = '【审稿批注】';
  await clickEditorParagraph(page, 0);
  await page.keyboard.press('Home');
  await page.keyboard.type(markerA);
  await page.waitForTimeout(250);
  check(
    '输入后显示“未保存 · Ctrl S 保存”，保存按钮变为可用',
    (await page.locator('[data-testid="save-state"]').getAttribute('data-status')) === 'dirty' &&
      (await page.locator('[data-testid="save-status"]').innerText()).includes('未保存') &&
      !(await page.locator('[data-testid="save-btn"]').isDisabled()),
    await page.locator('[data-testid="save-status"]').innerText(),
  );
  const editorText1 = await page.evaluate(
    () => document.querySelector('[data-testid="editor-flow"]').textContent,
  );
  check('正文编辑区出现输入的内容', editorText1.includes(markerA));
  await page.screenshot({ path: path.join(shotDir, '11-编辑-未保存-1500.png') });

  // 已取消自动保存：长时间停顿不写盘、不产生备份
  await page.waitForTimeout(2200);
  check(
    '已取消自动保存：停顿 2 秒以上磁盘不变、不产生备份，仍为未保存',
    Buffer.compare(fs.readFileSync(ch4Path), ch4Original) === 0 &&
      bakNames('雾港来信', '第四章 潮汐表').length === 0 &&
      (await page.locator('[data-testid="save-state"]').getAttribute('data-status')) === 'dirty',
    await page.locator('[data-testid="save-status"]').innerText(),
  );

  // 点击顶栏“保存”按钮才写入并备份
  await page.locator('[data-testid="save-btn"]').click();
  await waitFor(
    async () => {
      const status = await page.locator('[data-testid="save-state"]').getAttribute('data-status');
      const notice = await page.locator('[data-testid="notice"]').innerText().catch(() => '');
      return status === 'saved' && notice.includes('已保存');
    },
    { timeout: 8000, label: 'manual save ch4 v1' },
  );
  const ch4TextV1 = fs.readFileSync(ch4Path, 'utf8');
  check(
    '点击“保存”后：最新正文写入原 txt',
    ch4TextV1.includes(markerA) && ch4TextV1.split('\n')[0].startsWith(markerA),
    ch4TextV1.split('\n')[0].slice(0, 30),
  );
  check(
    '保存结果保留原文空行分段与结尾换行',
    ch4TextV1.includes('\n\n') && ch4TextV1.endsWith('\n') && !ch4TextV1.startsWith('\ufeff'),
  );
  const bakV1 = path.join(libDir, '雾港来信', '第四章 潮汐表-v1.bak');
  check(
    '保存前备份原稿为 第四章 潮汐表-v1.bak，字节与原稿完全一致',
    fs.existsSync(bakV1) && Buffer.compare(fs.readFileSync(bakV1), ch4Original) === 0,
  );
  const saveLabelV1 = await page.locator('[data-testid="save-status"]').innerText();
  check(
    '顶部状态显示已保存与备份版本 v1',
    saveLabelV1.includes('已保存') && saveLabelV1.includes('备份 v1'),
    saveLabelV1,
  );
  const noticeV1 = await page.locator('[data-testid="notice"]').innerText();
  check(
    '保存提示条写明备份文件名与最新正文',
    noticeV1.includes('已保存') &&
      noticeV1.includes('第四章 潮汐表-v1.bak') &&
      noticeV1.includes('旧备份不覆盖'),
    noticeV1.replace(/\n/g, ' / '),
  );
  const countV1 = Number(
    ((await page.locator('[data-testid="chapter-heading"]').innerText()).match(/([\d,]+)\s*字/) ?? [])[1]
      ?.replace(/,/g, '') ?? 0,
  );
  const countOrig = [...ch4Original.toString('utf8')].filter((ch) => !/\s/.test(ch)).length;
  check('保存后字数统计自动更新', countV1 === countOrig + [...markerA].length, `${countOrig}→${countV1}`);
  check('备份文件不会出现在章节列表中', (await page.locator('[data-testid="chapter-item"]').count()) === 5);
  await page.screenshot({ path: path.join(shotDir, '12-已保存-备份-1500.png') });

  /* 13b. Ctrl+S 第二次保存 → v2；旧备份不覆盖 */
  const afterV1Bytes = fs.readFileSync(ch4Path);
  await clickEditorParagraph(page, 0);
  await page.keyboard.press('Home');
  await page.keyboard.type('第二次修改');
  await page.waitForTimeout(120);
  await page.keyboard.press('Control+s');
  await waitFor(
    async () => {
      const label = await page.locator('[data-testid="save-status"]').innerText();
      return (
        (await page.locator('[data-testid="save-state"]').getAttribute('data-status')) === 'saved' &&
        label.includes('备份 v2')
      );
    },
    { timeout: 6000, label: 'manual save v2' },
  );
  const bakV2 = path.join(libDir, '雾港来信', '第四章 潮汐表-v2.bak');
  const ch4TextV2 = fs.readFileSync(ch4Path, 'utf8');
  check(
    'Ctrl+S 立即保存并生成第二版备份 第四章 潮汐表-v2.bak',
    ch4TextV2.includes('第二次修改') && fs.existsSync(bakV2),
  );
  check(
    'v2 备份等于第一次保存后的正文，v1 仍是原稿（旧备份不覆盖）',
    fs.existsSync(bakV2) &&
      Buffer.compare(fs.readFileSync(bakV2), afterV1Bytes) === 0 &&
      Buffer.compare(fs.readFileSync(bakV1), ch4Original) === 0,
  );
  await page.keyboard.press('Control+s');
  await page.waitForTimeout(450);
  check(
    '无改动时再按 Ctrl+S 不产生多余备份',
    bakNames('雾港来信', '第四章 潮汐表').length === 2,
    bakNames('雾港来信', '第四章 潮汐表').join(', '),
  );

  /* 13c. 长章节：光标跟随翻屏 + Esc 退出编辑后键盘翻页 */
  const ch2Item2 = page.locator('[data-testid="chapter-item"][data-chapter-id="第二章 旧钟楼.txt"]');
  await ch2Item2.click();
  await waitFor(
    async () => (await page.locator('[data-testid="chapter-heading"]').innerText()).includes('第二章 旧钟楼'),
    { label: 'open ch2 for edit' },
  );
  await page.waitForSelector('[data-testid="editor-flow"]', { timeout: 8000 });
  await page.waitForTimeout(600);
  const ch2Path = path.join(libDir, '雾港来信', '第二章 旧钟楼.txt');
  const ch2OriginalBytes = fs.readFileSync(ch2Path);
  await clickEditorParagraph(page, 0);
  check(
    '点击纸页正文后焦点进入编辑区',
    await page.evaluate(() => document.activeElement?.getAttribute('data-testid') === 'editor-flow'),
  );
  await placeCaretAtEnd(page);
  await page.waitForTimeout(200);
  const tailMarker = '【末尾补记】';
  await page.keyboard.type(tailMarker);
  await page.waitForTimeout(500);
  const caretVisible = await page.evaluate(() => {
    const pages = document.querySelector('[data-testid="pages"]').getBoundingClientRect();
    const selection = window.getSelection();
    const rect = selection && selection.rangeCount ? selection.getRangeAt(0).getBoundingClientRect() : null;
    if (!rect) return { ok: false, reason: 'no caret rect' };
    return {
      ok:
        rect.left >= pages.left - 2 &&
        rect.right <= pages.right + 2 &&
        rect.top >= pages.top - 2 &&
        rect.bottom <= pages.bottom + 2,
      caret: { l: Math.round(rect.left), r: Math.round(rect.right), t: Math.round(rect.top) },
      pages: { l: Math.round(pages.left), r: Math.round(pages.right) },
      visible: Array.from(document.querySelectorAll('[data-testid="page"]')).map(
        (el) => Number(el.getAttribute('data-page-index')) + 1,
      ),
    };
  });
  check('在章末输入时自动翻到光标所在末屏（光标保持可见）', caretVisible.ok, JSON.stringify(caretVisible));
  await page.keyboard.press('Escape');
  await page.waitForTimeout(250);
  check(
    'Esc 退出编辑焦点（方向键交还给翻页）',
    await page.evaluate(
      () => !document.activeElement?.isContentEditable && document.activeElement?.tagName === 'BODY',
    ),
  );
  await page.keyboard.press('Home');
  await page.waitForTimeout(450);
  const firstPageIdxAfterHome = await page.locator('[data-testid="page"]').first().getAttribute('data-page-index');
  check('退出编辑后 Home 键回到第 1 页', firstPageIdxAfterHome === '0', `idx=${firstPageIdxAfterHome}`);
  await page.waitForTimeout(600);
  check(
    '失焦（退出编辑）不会自动保存：仍为未保存、磁盘未变、无备份',
    (await page.locator('[data-testid="save-state"]').getAttribute('data-status')) === 'dirty' &&
      Buffer.compare(fs.readFileSync(ch2Path), ch2OriginalBytes) === 0 &&
      bakNames('雾港来信', '第二章 旧钟楼').length === 0,
    await page.locator('[data-testid="save-status"]').innerText(),
  );

  /* 13c-2. 有未保存修改时切章：弹出确认条（取消 / 保存并继续 / 放弃并继续） */
  await page.locator('[data-testid="chapter-item"][data-chapter-id="第四章 潮汐表.txt"]').click();
  await waitFor(async () => (await page.locator('[data-testid="pending-leave-bar"]').count()) === 1, {
    label: 'pending leave bar',
  });
  const pendingText = await page.locator('[data-testid="pending-leave-bar"]').innerText();
  check(
    '有未保存修改时切章 → 弹出确认条而非自动保存',
    pendingText.includes('未保存的修改') && pendingText.includes('第四章 潮汐表'),
    pendingText.replace(/\s+/g, ' ').slice(0, 90),
  );
  check(
    '确认条出现期间仍停留在第二章，磁盘文件未被改写',
    (await page.locator('[data-testid="chapter-heading"]').innerText()).includes('第二章 旧钟楼') &&
      Buffer.compare(fs.readFileSync(ch2Path), ch2OriginalBytes) === 0,
  );
  await page.screenshot({ path: path.join(shotDir, '16-未保存-切换确认-1500.png') });
  await page.locator('[data-testid="pending-cancel"]').click();
  await page.waitForTimeout(220);
  check(
    '点“取消”留在当前章，草稿与未保存状态保留',
    (await page.locator('[data-testid="pending-leave-bar"]').count()) === 0 &&
      (await page.locator('[data-testid="save-state"]').getAttribute('data-status')) === 'dirty' &&
      (await page.locator('[data-testid="chapter-heading"]').innerText()).includes('第二章 旧钟楼'),
  );
  await page.locator('[data-testid="chapter-item"][data-chapter-id="第四章 潮汐表.txt"]').click();
  await waitFor(async () => (await page.locator('[data-testid="pending-leave-bar"]').count()) === 1, {
    label: 'pending leave bar again',
  });
  await page.locator('[data-testid="pending-save"]').click();
  await waitFor(
    async () =>
      (await page.locator('[data-testid="chapter-heading"]').innerText()).includes('第四章 潮汐表') &&
      (await page.locator('[data-testid="pending-leave-bar"]').count()) === 0,
    { timeout: 8000, label: 'save and switch to ch4' },
  );
  const ch2BaksBeforeFlow = bakNames('雾港来信', '第二章 旧钟楼');
  check(
    '点“保存并继续”：先保存第二章并备份原稿，再切到第四章',
    ch2BaksBeforeFlow.length === 1 &&
      fs.readFileSync(ch2Path, 'utf8').includes(tailMarker) &&
      Buffer.compare(
        fs.readFileSync(path.join(libDir, '雾港来信', ch2BaksBeforeFlow[0])),
        ch2OriginalBytes,
      ) === 0,
    ch2BaksBeforeFlow.join(', '),
  );

  /* 13d. 外部修改冲突：保留本地修改并覆盖 */
  await ch4Item.click();
  await waitFor(
    async () => (await page.locator('[data-testid="chapter-heading"]').innerText()).includes('第四章 潮汐表'),
    { label: 'reopen ch4 for conflict' },
  );
  await page.waitForSelector('[data-testid="editor-flow"]', { timeout: 8000 });
  await page.waitForTimeout(500);
  await placeCaretAtEnd(page);
  await page.keyboard.type('LOCAL-ALPHA');
  fs.appendFileSync(ch4Path, '\n\n外部程序追加：EXTERNAL-ALPHA\n', 'utf8');
  await waitFor(async () => (await page.locator('[data-testid="conflict-bar"]').count()) === 1, {
    timeout: 6000,
    label: 'conflict bar appears',
  });
  check(
    '编辑中磁盘被外部修改 → 弹出冲突提示条，状态为“有外部改动”',
    (await page.locator('[data-testid="save-state"]').getAttribute('data-status')) === 'conflict',
  );
  const editorDuringConflict = await page.evaluate(
    () => document.querySelector('[data-testid="editor-flow"]').textContent,
  );
  const diskDuringConflict = fs.readFileSync(ch4Path);
  check(
    '冲突时编辑器保留本地修改、磁盘保持外部版本',
    editorDuringConflict.includes('LOCAL-ALPHA') &&
      !editorDuringConflict.includes('EXTERNAL-ALPHA') &&
      diskDuringConflict.toString('utf8').includes('EXTERNAL-ALPHA') &&
      !diskDuringConflict.toString('utf8').includes('LOCAL-ALPHA'),
  );
  await page.waitForTimeout(2100);
  check(
    '冲突未处理期间不会自动保存覆盖磁盘',
    Buffer.compare(fs.readFileSync(ch4Path), diskDuringConflict) === 0 &&
      (await page.locator('[data-testid="conflict-bar"]').count()) === 1,
  );
  await page.screenshot({ path: path.join(shotDir, '13-冲突-提示条-1500.png') });
  const bakBeforeOverwrite = bakNames('雾港来信', '第四章 潮汐表');
  await page.locator('[data-testid="conflict-overwrite"]').click();
  await waitFor(
    async () =>
      (await page.locator('[data-testid="conflict-bar"]').count()) === 0 &&
      (await page.locator('[data-testid="save-state"]').getAttribute('data-status')) === 'saved',
    { timeout: 8000, label: 'overwrite resolves conflict' },
  );
  const afterOverwriteText = fs.readFileSync(ch4Path, 'utf8');
  const bakAfterOverwrite = bakNames('雾港来信', '第四章 潮汐表');
  const newBakName = bakAfterOverwrite.find((name) => !bakBeforeOverwrite.includes(name));
  check(
    '选择“保留我的修改并覆盖”：本地正文覆盖磁盘',
    afterOverwriteText.includes('LOCAL-ALPHA') && !afterOverwriteText.includes('EXTERNAL-ALPHA'),
  );
  check(
    '覆盖前先把磁盘上的外部版本备份为新的 .bak',
    !!newBakName &&
      Buffer.compare(
        fs.readFileSync(path.join(libDir, '雾港来信', newBakName)),
        diskDuringConflict,
      ) === 0,
    `${newBakName ?? 'none'} (${bakAfterOverwrite.join(', ')})`,
  );
  const labelAfterOverwrite = await page.locator('[data-testid="save-status"]').innerText();
  check(
    '覆盖保存后状态显示已保存与新备份版本',
    labelAfterOverwrite.includes('已保存') && labelAfterOverwrite.includes('备份 v'),
    labelAfterOverwrite,
  );

  /* 13e. 外部修改冲突：载入磁盘版本 */
  const bakBeforeLoad = bakNames('雾港来信', '第四章 潮汐表');
  await placeCaretAtEnd(page);
  await page.keyboard.type('LOCAL-BETA');
  fs.appendFileSync(ch4Path, '\n\n外部程序追加：EXTERNAL-BETA\n', 'utf8');
  await waitFor(async () => (await page.locator('[data-testid="conflict-bar"]').count()) === 1, {
    timeout: 6000,
    label: 'conflict bar appears again',
  });
  const diskSecondConflict = fs.readFileSync(ch4Path);
  const editorBeforeLoad = await page.evaluate(
    () => document.querySelector('[data-testid="editor-flow"]').textContent,
  );
  check(
    '第二次冲突：本地草稿含 LOCAL-BETA，磁盘含 EXTERNAL-BETA',
    editorBeforeLoad.includes('LOCAL-BETA') && diskSecondConflict.toString('utf8').includes('EXTERNAL-BETA'),
  );
  await page.locator('[data-testid="conflict-load-disk"]').click();
  await waitFor(
    async () =>
      (await page.locator('[data-testid="conflict-bar"]').count()) === 0 &&
      (await page.locator('[data-testid="save-state"]').getAttribute('data-status')) !== 'conflict',
    { timeout: 6000, label: 'load disk resolves conflict' },
  );
  await page.waitForTimeout(350);
  const editorAfterLoad = await page.evaluate(
    () => document.querySelector('[data-testid="editor-flow"]').textContent,
  );
  const statusAfterLoad = await page.locator('[data-testid="save-state"]').getAttribute('data-status');
  check(
    '选择“载入磁盘版本”：正文换成磁盘内容，本地修改被放弃',
    editorAfterLoad.includes('EXTERNAL-BETA') &&
      !editorAfterLoad.includes('LOCAL-BETA') &&
      editorAfterLoad.includes('LOCAL-ALPHA'),
    editorAfterLoad.slice(-64).replace(/\n/g, ' / '),
  );
  check(
    '载入磁盘版本后不再是编辑中/冲突状态，磁盘文件未被改写',
    (statusAfterLoad === 'idle' || statusAfterLoad === 'saved') &&
      Buffer.compare(fs.readFileSync(ch4Path), diskSecondConflict) === 0,
    `status=${statusAfterLoad}`,
  );
  check(
    '载入磁盘版本不会产生新备份',
    JSON.stringify(bakNames('雾港来信', '第四章 潮汐表')) === JSON.stringify(bakBeforeLoad),
  );

  /* 13f. 流式模式同样可以直接编辑并备份 */
  await ch2Item2.click();
  await waitFor(
    async () => (await page.locator('[data-testid="chapter-heading"]').innerText()).includes('第二章 旧钟楼'),
    { label: 'reopen ch2 for flow edit' },
  );
  await page.waitForSelector('[data-testid="editor-flow"]', { timeout: 8000 });
  await page.waitForTimeout(500);
  const ch2BeforeFlow = fs.readFileSync(path.join(libDir, '雾港来信', '第二章 旧钟楼.txt'));
  await page.locator('.seg-item[data-mode="flow"]').click();
  await page.waitForSelector('[data-testid="flow-prose"]', { timeout: 6000 });
  await page.waitForTimeout(500);
  check(
    '流式模式正文同样为可编辑区域',
    await page.evaluate(
      () => document.querySelector('[data-testid="flow-prose"]')?.getAttribute('contenteditable') === 'true',
    ),
  );
  await clickEditorParagraph(page, 0);
  await page.keyboard.press('Home');
  const flowMarker = '【流式批注】';
  await page.keyboard.type(flowMarker);
  await page.waitForTimeout(300);
  check(
    '流式模式输入后显示“未保存 · Ctrl S 保存”',
    (await page.locator('[data-testid="save-state"]').getAttribute('data-status')) === 'dirty' &&
      (await page.locator('[data-testid="save-status"]').innerText()).includes('未保存'),
    await page.locator('[data-testid="save-status"]').innerText(),
  );
  await page.waitForTimeout(1900);
  check(
    '流式模式同样不会自动保存（停顿后仍为未保存、磁盘未变）',
    (await page.locator('[data-testid="save-state"]').getAttribute('data-status')) === 'dirty' &&
      Buffer.compare(fs.readFileSync(path.join(libDir, '雾港来信', '第二章 旧钟楼.txt')), ch2BeforeFlow) === 0,
  );
  await page.locator('[data-testid="save-btn"]').click();
  await waitFor(
    async () => (await page.locator('[data-testid="save-state"]').getAttribute('data-status')) === 'saved',
    { timeout: 8000, label: 'flow manual save' },
  );
  const ch2AfterFlow = fs.readFileSync(path.join(libDir, '雾港来信', '第二章 旧钟楼.txt'), 'utf8');
  const ch2BaksAfterFlow = bakNames('雾港来信', '第二章 旧钟楼');
  const newFlowBak = ch2BaksAfterFlow.find((name) => !ch2BaksBeforeFlow.includes(name));
  check(
    '流式模式修改写回原 txt 并生成新备份（旧备份不覆盖）',
    ch2AfterFlow.includes(flowMarker) &&
      !!newFlowBak &&
      Buffer.compare(fs.readFileSync(path.join(libDir, '雾港来信', newFlowBak)), ch2BeforeFlow) === 0,
    `${newFlowBak ?? 'none'}; ${ch2BaksAfterFlow.join(', ')}`,
  );
  const flowTextAfterSave = await page.evaluate(
    () => document.querySelector('[data-testid="flow-prose"]').textContent,
  );
  check('流式正文保存后保持编辑内容', flowTextAfterSave.includes(flowMarker));
  const lastBackupText = await page.locator('[data-testid="last-backup"]').innerText();
  check(
    '状态栏显示最近一次原稿备份文件名',
    !!newFlowBak && lastBackupText.includes(newFlowBak),
    lastBackupText.replace(/\s+/g, ' '),
  );
  await page.screenshot({ path: path.join(shotDir, '14-流式编辑-1500.png') });
  await page.locator('[data-testid="auto-flag"]').click();
  await page.waitForSelector('[data-testid="editor-flow"]', { timeout: 6000 });
  await page.waitForTimeout(600);
  const pagedTextAfterFlow = await page.evaluate(
    () => document.querySelector('[data-testid="editor-flow"]').textContent,
  );
  check(
    '流式切回自动纸页后正文包含全部批注（DOM 按最新正文重建）',
    pagedTextAfterFlow.includes(flowMarker) && pagedTextAfterFlow.includes(tailMarker),
  );

  /* 13g. 编码保留：GB18030 + CRLF，以及 UTF-8 BOM + CRLF */
  const gbkText = '旧书页在灯下泛黄。\r\n\r\n墨迹有些晕开，却仍看得清。\r\n';
  const gbkPath = path.join(libDir, '雾港来信', '第六章 编码测试.txt');
  const gbkOriginal = iconv.encode(gbkText, 'gb18030');
  fs.writeFileSync(gbkPath, gbkOriginal);
  const gbkItem = page.locator('[data-testid="chapter-item"][data-chapter-id="第六章 编码测试.txt"]');
  await waitFor(async () => (await gbkItem.count()) === 1, { timeout: 8000, label: 'gbk chapter appears' });
  await gbkItem.click();
  await waitFor(
    async () => (await page.locator('[data-testid="chapter-heading"]').innerText()).includes('第六章 编码测试'),
    { label: 'open gbk chapter' },
  );
  await page.waitForSelector('[data-testid="editor-flow"]', { timeout: 8000 });
  await page.waitForTimeout(500);
  const gbkLabel = await page.locator('[data-testid="save-state"]').innerText();
  check('GB18030 章节识别原编码并显示在顶栏', gbkLabel.includes('GB18030'), gbkLabel.replace(/\s+/g, ' '));
  await clickEditorParagraph(page, 0);
  await page.keyboard.press('Home');
  const gbkMarker = '【编码校订】';
  await page.keyboard.type(gbkMarker);
  await page.locator('[data-testid="save-btn"]').click();
  await waitFor(
    async () => (await page.locator('[data-testid="save-state"]').getAttribute('data-status')) === 'saved',
    { timeout: 8000, label: 'gbk save' },
  );
  const gbkSaved = fs.readFileSync(gbkPath);
  const gbkDecoded = iconv.decode(gbkSaved, 'gb18030');
  const gbkBackup = path.join(libDir, '雾港来信', '第六章 编码测试-v1.bak');
  check(
    'GB18030 文件按原编码写回（不是 UTF-8）',
    !gbkSaved.equals(Buffer.from(gbkDecoded, 'utf8')) &&
      gbkSaved.includes(iconv.encode(gbkMarker, 'gb18030')) &&
      gbkDecoded.includes(gbkMarker),
    `bytes=${gbkSaved.length}`,
  );
  check(
    'GB18030 文件保留 CRLF 换行',
    gbkDecoded.includes('\r\n') && !gbkDecoded.replace(/\r\n/g, '').includes('\n'),
  );
  check(
    'GB18030 原稿备份为原始 GBK 字节',
    fs.existsSync(gbkBackup) && Buffer.compare(fs.readFileSync(gbkBackup), gbkOriginal) === 0,
  );

  const bomText = '雨停之后，石阶上留着薄薄一层水光。\r\n\r\n她想，明天该把旧伞修一修了。\r\n';
  const bomPath = path.join(libDir, '雾港来信', '第七章 BOM测试.md');
  const bomOriginal = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(bomText, 'utf8')]);
  fs.writeFileSync(bomPath, bomOriginal);
  const bomItem = page.locator('[data-testid="chapter-item"][data-chapter-id="第七章 BOM测试.md"]');
  await waitFor(async () => (await bomItem.count()) === 1, { timeout: 8000, label: 'bom chapter appears' });
  await bomItem.click();
  await waitFor(
    async () => (await page.locator('[data-testid="chapter-heading"]').innerText()).includes('第七章 BOM测试'),
    { label: 'open bom chapter' },
  );
  await page.waitForSelector('[data-testid="editor-flow"]', { timeout: 8000 });
  await page.waitForTimeout(500);
  const bomLabel = await page.locator('[data-testid="save-state"]').innerText();
  check('UTF-8 BOM 章节识别原编码', bomLabel.includes('UTF-8 BOM'), bomLabel.replace(/\s+/g, ' '));
  await clickEditorParagraph(page, 0);
  await page.keyboard.press('Home');
  const bomMarker = '【BOM批注】';
  await page.keyboard.type(bomMarker);
  await page.locator('[data-testid="save-btn"]').click();
  await waitFor(
    async () => (await page.locator('[data-testid="save-state"]').getAttribute('data-status')) === 'saved',
    { timeout: 8000, label: 'bom save' },
  );
  const bomSaved = fs.readFileSync(bomPath);
  const bomBackup = path.join(libDir, '雾港来信', '第七章 BOM测试-v1.bak');
  const bomTextSaved = bomSaved.subarray(3).toString('utf8');
  check(
    'UTF-8 BOM 保存后保留 BOM 与 CRLF，不重复写入 BOM',
    bomSaved[0] === 0xef &&
      bomSaved[1] === 0xbb &&
      bomSaved[2] === 0xbf &&
      bomTextSaved.includes(bomMarker) &&
      bomTextSaved.includes('\r\n') &&
      !bomTextSaved.replace(/\r\n/g, '').includes('\n') &&
      !bomTextSaved.includes('\ufeff'),
  );
  check(
    'UTF-8 BOM 原稿备份字节完全一致',
    fs.existsSync(bomBackup) && Buffer.compare(fs.readFileSync(bomBackup), bomOriginal) === 0,
  );

  /* 13h. 修改已定稿章节 → 章节栏提示“定稿后有修改” */
  const ch1Item = page.locator('[data-testid="chapter-item"][data-chapter-id="第一章 雪夜来信.txt"]');
  await ch1Item.click();
  await waitFor(
    async () => (await page.locator('[data-testid="chapter-heading"]').innerText()).includes('第一章 雪夜来信'),
    { label: 'open ch1' },
  );
  await page.waitForSelector('[data-testid="editor-flow"]', { timeout: 8000 });
  await page.waitForTimeout(500);
  check('已定稿章节打开时带“定”印', (await ch1Item.locator('.seal').count()) === 1);
  await clickEditorParagraph(page, 0);
  await page.keyboard.press('Home');
  await page.keyboard.type('【定稿后修订】');
  await page.locator('[data-testid="save-btn"]').click();
  await waitFor(
    async () => (await page.locator('[data-testid="save-state"]').getAttribute('data-status')) === 'saved',
    { timeout: 8000, label: 'ch1 save' },
  );
  await waitFor(async () => (await ch1Item.innerText()).includes('定稿后有修改'), {
    timeout: 8000,
    label: 'finalized stale mark',
  });
  check(
    '修改已定稿章节并保存后，章节栏提示“定稿后有修改”',
    (await ch1Item.locator('.seal.stale').count()) === 1,
    (await ch1Item.innerText()).replace(/\s+/g, ' '),
  );

  /* ---------- 14. 版本历史：回退一步 / 选择版本恢复 / 放弃草稿 / 未保存确认 ---------- */
  const rollbackName = '第八章 回退测试.txt';
  const rollbackPath = path.join(libDir, '雾港来信', rollbackName);
  const rollbackBase = '第八章 回退测试';
  const rollbackV0 = Buffer.from('第一版正文。\n\n这是最初的原稿。\n', 'utf8');
  fs.writeFileSync(rollbackPath, rollbackV0);
  const rollbackItem = page.locator(
    `[data-testid="chapter-item"][data-chapter-id="${rollbackName}"]`,
  );
  await waitFor(async () => (await rollbackItem.count()) === 1, {
    timeout: 8000,
    label: 'rollback chapter appears',
  });
  await rollbackItem.click();
  await waitFor(
    async () => (await page.locator('[data-testid="chapter-heading"]').innerText()).includes('第八章 回退测试'),
    { label: 'open rollback chapter' },
  );
  await page.waitForSelector('[data-testid="editor-flow"]', { timeout: 8000 });
  await page.waitForTimeout(500);
  check(
    '新章节初始没有历史版本，“历史”按钮无角标',
    (await page.locator('[data-testid="version-count"]').count()) === 0,
  );

  // 保存两次 → 生成 v1、v2
  await clickEditorParagraph(page, 0);
  await page.keyboard.press('Home');
  await page.keyboard.type('【编辑一】');
  await page.locator('[data-testid="save-btn"]').click();
  await waitFor(
    async () => {
      const status = await page.locator('[data-testid="save-state"]').getAttribute('data-status');
      const backup = await page.locator('[data-testid="last-backup"]').innerText().catch(() => '');
      return status === 'saved' && backup.includes('-v1.bak');
    },
    { timeout: 8000, label: 'rollback save v1' },
  );
  const rbV1 = fs.readFileSync(rollbackPath);
  check(
    '第一次保存：正文含编辑一，备份 v1 等于最初原稿',
    rbV1.toString('utf8').includes('【编辑一】') &&
      Buffer.compare(
        fs.readFileSync(path.join(libDir, '雾港来信', `${rollbackBase}-v1.bak`)),
        rollbackV0,
      ) === 0,
  );

  await clickEditorParagraph(page, 0);
  await page.keyboard.press('Home');
  await page.keyboard.type('【编辑二】');
  await page.locator('[data-testid="save-btn"]').click();
  await waitFor(
    async () => {
      const label = await page.locator('[data-testid="save-status"]').innerText();
      return (
        (await page.locator('[data-testid="save-state"]').getAttribute('data-status')) === 'saved' &&
        label.includes('备份 v2')
      );
    },
    { timeout: 8000, label: 'rollback save v2' },
  );
  const rbV2 = fs.readFileSync(rollbackPath);
  check(
    '第二次保存：备份 v2 等于第一次保存后的正文，v1 仍是最初原稿',
    Buffer.compare(
      fs.readFileSync(path.join(libDir, '雾港来信', `${rollbackBase}-v2.bak`)),
      rbV1,
    ) === 0 &&
      Buffer.compare(
        fs.readFileSync(path.join(libDir, '雾港来信', `${rollbackBase}-v1.bak`)),
        rollbackV0,
      ) === 0,
  );
  await waitFor(
    async () => (await page.locator('[data-testid="version-count"]').innerText().catch(() => '')) === '2',
    { timeout: 5000, label: 'version badge 2' },
  );
  check('保存后“历史”按钮角标显示 2 个备份', true);

  // 未保存草稿时打开历史面板 → 列表、预览、选择版本
  await placeCaretAtEnd(page);
  await page.keyboard.type('【未保存草稿】');
  await waitFor(
    async () => (await page.locator('[data-testid="save-state"]').getAttribute('data-status')) === 'dirty',
    { label: 'draft dirty before history' },
  );
  await page.locator('[data-testid="history-open"]').click();
  await page.waitForSelector('[data-testid="history-panel"]', { timeout: 6000 });
  await waitFor(async () => (await page.locator('[data-testid="history-item"]').count()) === 2, {
    timeout: 6000,
    label: 'history list 2 items',
  });
  const histItems = await page
    .locator('[data-testid="history-item"]')
    .evaluateAll((els) =>
      els.map((el) => ({ v: el.getAttribute('data-version'), text: el.innerText.replace(/\s+/g, ' ') })),
    );
  check(
    '历史面板列出 v2、v1（版本号倒序）并显示当前磁盘版本',
    histItems.length === 2 &&
      histItems[0].v === '2' &&
      histItems[1].v === '1' &&
      (await page.locator('[data-testid="history-current"]').count()) === 1,
    JSON.stringify(histItems),
  );
  check(
    '有未保存修改时历史面板显示提醒与“放弃修改”入口',
    (await page.locator('[data-testid="history-dirty-bar"]').count()) === 1 &&
      (await page.locator('[data-testid="revert-draft"]').count()) === 1,
  );
  await waitFor(
    async () => {
      const text = await page.locator('[data-testid="history-preview-body"]').innerText();
      return text.includes('第一版正文') && text.includes('编辑一') && !text.includes('编辑二');
    },
    { label: 'preview latest v2' },
  );
  const rollbackLabel = await page.locator('[data-testid="history-rollback"]').innerText();
  check(
    '默认预览最新备份 v2，“回退一步”指向 v2',
    rollbackLabel.includes('回退一步') && rollbackLabel.includes('v2'),
    rollbackLabel,
  );
  await page.locator('[data-testid="history-item"][data-version="1"]').click();
  await waitFor(
    async () => {
      const text = await page.locator('[data-testid="history-preview-body"]').innerText();
      return text.includes('第一版正文') && !text.includes('编辑一');
    },
    { timeout: 5000, label: 'preview v1' },
  );
  check('点选 v1 可预览旧版本正文（不含之后的编辑）', true);
  await page.screenshot({ path: path.join(shotDir, '15-版本历史-1500.png') });

  // 回退一步：顶部按钮 → 二次确认 → 恢复 v2（磁盘原内容备份为 v3）
  await page.locator('[data-testid="history-rollback"]').click();
  await waitFor(async () => (await page.locator('[data-testid="history-confirm"]').count()) === 1, {
    label: 'rollback confirm bar',
  });
  const confirmText = await page.locator('[data-testid="history-confirm"]').innerText();
  check(
    '恢复前需确认，并提示未保存修改会丢弃、当前版本会先备份',
    confirmText.includes('未保存的修改会被丢弃') && confirmText.includes('备份'),
    confirmText.replace(/\s+/g, ' ').slice(0, 90),
  );
  await page.screenshot({ path: path.join(shotDir, '17-版本恢复-确认-1500.png') });
  await page.locator('[data-testid="history-confirm-ok"]').click();
  await waitFor(
    async () =>
      (await page.locator('[data-testid="history-panel"]').count()) === 0 &&
      (await page.locator('[data-testid="save-state"]').getAttribute('data-status')) === 'saved',
    { timeout: 8000, label: 'rollback restored' },
  );
  const rbAfterRollback = fs.readFileSync(rollbackPath);
  const rbBaksAfterRollback = bakNames('雾港来信', rollbackBase);
  check(
    '回退一步：正文恢复为上一版（不含编辑二与草稿），磁盘与 v2 字节一致',
    Buffer.compare(rbAfterRollback, rbV1) === 0 &&
      !rbAfterRollback.toString('utf8').includes('未保存草稿') &&
      !rbAfterRollback.toString('utf8').includes('编辑二'),
    rbAfterRollback.toString('utf8').replace(/\n/g, ' / '),
  );
  check(
    '回退前先把被替换的版本备份为 v3，v1 / v2 未被覆盖',
    rbBaksAfterRollback.length === 3 &&
      Buffer.compare(
        fs.readFileSync(path.join(libDir, '雾港来信', `${rollbackBase}-v3.bak`)),
        rbV2,
      ) === 0 &&
      Buffer.compare(
        fs.readFileSync(path.join(libDir, '雾港来信', `${rollbackBase}-v1.bak`)),
        rollbackV0,
      ) === 0 &&
      Buffer.compare(
        fs.readFileSync(path.join(libDir, '雾港来信', `${rollbackBase}-v2.bak`)),
        rbV1,
      ) === 0,
    rbBaksAfterRollback.join(', '),
  );
  const rbEditorText = await page.evaluate(
    () => document.querySelector('[data-testid="editor-flow"]').textContent,
  );
  check(
    '编辑器 DOM 已重载为恢复后的正文，未保存草稿被丢弃',
    rbEditorText.includes('编辑一') && !rbEditorText.includes('编辑二'),
  );
  const rollbackNotice = await page.locator('[data-testid="notice"]').innerText();
  check(
    '提示条说明已恢复版本及恢复前备份文件名',
    rollbackNotice.includes('已恢复为版本 v2') && rollbackNotice.includes('-v3.bak'),
    rollbackNotice.replace(/\n/g, ' / '),
  );

  // 再次回退一步：回到包含编辑二的版本（v3 内容），当前版本备份为 v4
  await page.locator('[data-testid="history-open"]').click();
  await page.waitForSelector('[data-testid="history-panel"]', { timeout: 6000 });
  await waitFor(async () => (await page.locator('[data-testid="history-item"]').count()) === 3, {
    timeout: 6000,
    label: 'history list 3 items',
  });
  await page.locator('[data-testid="history-rollback"]').click();
  await waitFor(async () => (await page.locator('[data-testid="history-confirm-ok"]').count()) === 1, {
    label: 'rollback confirm 2',
  });
  await page.locator('[data-testid="history-confirm-ok"]').click();
  await waitFor(
    async () =>
      (await page.locator('[data-testid="history-panel"]').count()) === 0 &&
      (await page.locator('[data-testid="save-state"]').getAttribute('data-status')) === 'saved',
    { timeout: 8000, label: 'rollback again' },
  );
  check(
    '再次回退一步：回到包含编辑二的版本，当前版本被备份为 v4',
    Buffer.compare(fs.readFileSync(rollbackPath), rbV2) === 0 &&
      bakNames('雾港来信', rollbackBase).length === 4 &&
      Buffer.compare(
        fs.readFileSync(path.join(libDir, '雾港来信', `${rollbackBase}-v4.bak`)),
        rbV1,
      ) === 0,
  );

  // 选择任意版本：恢复 v1（最初原稿）→ 当前内容备份为 v5
  await page.locator('[data-testid="history-open"]').click();
  await page.waitForSelector('[data-testid="history-panel"]', { timeout: 6000 });
  await waitFor(async () => (await page.locator('[data-testid="history-item"]').count()) === 4, {
    timeout: 6000,
    label: 'history list 4 items',
  });
  await page.locator('[data-testid="history-item"][data-version="1"]').click();
  await waitFor(
    async () => (await page.locator('[data-testid="history-preview-body"]').innerText()).includes('第一版正文'),
    { label: 'preview v1 again' },
  );
  await page.locator('[data-testid="history-restore"]').click();
  await waitFor(async () => (await page.locator('[data-testid="history-confirm"]').count()) === 1, {
    label: 'restore confirm',
  });
  const restoreConfirm = await page.locator('[data-testid="history-confirm"]').innerText();
  check(
    '无未保存修改时确认提示不再提“会被丢弃”',
    !restoreConfirm.includes('会被丢弃'),
    restoreConfirm.replace(/\s+/g, ' '),
  );
  await page.locator('[data-testid="history-confirm-ok"]').click();
  await waitFor(
    async () =>
      (await page.locator('[data-testid="history-panel"]').count()) === 0 &&
      (await page.locator('[data-testid="save-state"]').getAttribute('data-status')) === 'saved',
    { timeout: 8000, label: 'restore v1' },
  );
  const rbBaksAfterV1 = bakNames('雾港来信', rollbackBase);
  check(
    '选择指定版本 v1 恢复：原文件字节与最初原稿完全一致',
    Buffer.compare(fs.readFileSync(rollbackPath), rollbackV0) === 0,
    fs.readFileSync(rollbackPath, 'utf8').replace(/\n/g, ' / '),
  );
  check(
    '恢复 v1 前把当时的正文备份为 v5；v1–v4 全部保留未被覆盖',
    rbBaksAfterV1.length === 5 &&
      Buffer.compare(
        fs.readFileSync(path.join(libDir, '雾港来信', `${rollbackBase}-v5.bak`)),
        rbV2,
      ) === 0 &&
      Buffer.compare(
        fs.readFileSync(path.join(libDir, '雾港来信', `${rollbackBase}-v1.bak`)),
        rollbackV0,
      ) === 0,
    rbBaksAfterV1.join(', '),
  );
  const rbEditorAfterV1 = await page.evaluate(
    () => document.querySelector('[data-testid="editor-flow"]').textContent,
  );
  check(
    '编辑器显示最初原稿内容',
    rbEditorAfterV1.includes('第一版正文') && !rbEditorAfterV1.includes('编辑一'),
  );

  // 再恢复磁盘已一致的 v1：不改写、不产生新备份
  await page.locator('[data-testid="history-open"]').click();
  await page.waitForSelector('[data-testid="history-panel"]', { timeout: 6000 });
  await waitFor(
    async () => (await page.locator('[data-testid="history-item"][data-version="1"]').count()) === 1,
    { timeout: 6000, label: 'history v1 item' },
  );
  await page.locator('[data-testid="history-item"][data-version="1"]').click();
  await waitFor(async () => (await page.locator('[data-testid="history-restore"]').count()) === 1, {
    label: 'restore btn',
  });
  await page.locator('[data-testid="history-restore"]').click();
  await waitFor(async () => (await page.locator('[data-testid="history-confirm-ok"]').count()) === 1, {
    label: 'restore confirm same',
  });
  await page.locator('[data-testid="history-confirm-ok"]').click();
  await waitFor(async () => (await page.locator('[data-testid="history-panel"]').count()) === 0, {
    timeout: 6000,
    label: 'restore same closes',
  });
  await page.waitForTimeout(350);
  const sameNotice = await page.locator('[data-testid="notice"]').innerText();
  check(
    '恢复与磁盘内容一致的版本：不改写文件、不产生新备份',
    bakNames('雾港来信', rollbackBase).length === 5 && sameNotice.includes('已经是版本 v1'),
    sameNotice.replace(/\n/g, ' / '),
  );

  // 历史面板内“放弃修改，恢复磁盘版本”
  await clickEditorParagraph(page, 0);
  await page.keyboard.press('Home');
  await page.keyboard.type('【临时草稿】');
  await waitFor(
    async () => (await page.locator('[data-testid="save-state"]').getAttribute('data-status')) === 'dirty',
    { label: 'dirty for revert' },
  );
  await page.locator('[data-testid="history-open"]').click();
  await page.waitForSelector('[data-testid="history-panel"]', { timeout: 6000 });
  await waitFor(async () => (await page.locator('[data-testid="revert-draft"]').count()) === 1, {
    label: 'revert btn',
  });
  await page.locator('[data-testid="revert-draft"]').click();
  await waitFor(
    async () =>
      (await page.locator('[data-testid="save-state"]').getAttribute('data-status')) !== 'dirty' &&
      (await page.locator('[data-testid="history-dirty-bar"]').count()) === 0,
    { timeout: 5000, label: 'revert draft done' },
  );
  const rbAfterRevert = await page.evaluate(
    () => document.querySelector('[data-testid="editor-flow"]').textContent,
  );
  check(
    '放弃未保存修改：编辑器恢复磁盘版本，磁盘未被改写、无新备份',
    rbAfterRevert.includes('第一版正文') &&
      !rbAfterRevert.includes('临时草稿') &&
      Buffer.compare(fs.readFileSync(rollbackPath), rollbackV0) === 0 &&
      bakNames('雾港来信', rollbackBase).length === 5,
  );
  await page.locator('[data-testid="history-close"]').click();
  await page.waitForTimeout(250);

  // 有未保存修改时切章 → 放弃修改并继续（不写盘、不产生备份）
  await clickEditorParagraph(page, 0);
  await page.keyboard.press('Home');
  await page.keyboard.type('【放弃的草稿】');
  await waitFor(
    async () => (await page.locator('[data-testid="save-state"]').getAttribute('data-status')) === 'dirty',
    { label: 'dirty before discard' },
  );
  await page.locator('[data-testid="chapter-item"][data-chapter-id="第四章 潮汐表.txt"]').click();
  await waitFor(async () => (await page.locator('[data-testid="pending-leave-bar"]').count()) === 1, {
    label: 'pending bar for discard',
  });
  await page.locator('[data-testid="pending-discard"]').click();
  await waitFor(
    async () =>
      (await page.locator('[data-testid="chapter-heading"]').innerText()).includes('第四章 潮汐表') &&
      (await page.locator('[data-testid="pending-leave-bar"]').count()) === 0,
    { timeout: 8000, label: 'discard and switch' },
  );
  check(
    '点“放弃修改并继续”：切换章节，未保存草稿不写盘且不产生备份',
    Buffer.compare(fs.readFileSync(rollbackPath), rollbackV0) === 0 &&
      bakNames('雾港来信', rollbackBase).length === 5,
  );

  // 重新打开该章：放弃的草稿未残留
  await rollbackItem.click();
  await waitFor(
    async () => (await page.locator('[data-testid="chapter-heading"]').innerText()).includes('第八章 回退测试'),
    { label: 'reopen rollback chapter' },
  );
  await page.waitForSelector('[data-testid="editor-flow"]', { timeout: 8000 });
  await page.waitForTimeout(450);
  const rbReopenText = await page.evaluate(
    () => document.querySelector('[data-testid="editor-flow"]').textContent,
  );
  check(
    '重新打开章节仍为最初原稿（放弃的草稿未残留）',
    rbReopenText.includes('第一版正文') &&
      !rbReopenText.includes('放弃的草稿') &&
      !rbReopenText.includes('临时草稿'),
  );

  /* ---------- 15. 定稿：复制到 定稿/ 文件夹 / 再次点击替换 / 定稿后仍可修改 ---------- */
  const finalBtn = page.locator('[data-testid="finalize-btn"]');
  const rollbackFinalPath = path.join(libDir, '雾港来信', '定稿', rollbackName);
  const readNotice = async () =>
    (await page.locator('[data-testid="notice"]').innerText().catch(() => '')).replace(/\n/g, ' / ');

  check(
    '未定稿章节：定稿按钮可用，文案为“定稿”',
    !(await finalBtn.isDisabled()) &&
      (await finalBtn.getAttribute('data-finalized')) === 'false' &&
      (await finalBtn.innerText()).trim() === '定稿',
    (await finalBtn.innerText()).trim(),
  );
  const chaptersBeforeFinal = await page.locator('[data-testid="chapter-item"]').count();
  const finalBaksBefore = bakNames('雾港来信', rollbackBase).length;
  await finalBtn.click();
  await waitFor(
    async () =>
      (await readNotice()).includes('已定稿') &&
      (await rollbackItem.locator('.seal').count()) === 1 &&
      (await finalBtn.getAttribute('data-finalized')) === 'true',
    { timeout: 8000, label: 'finalize created' },
  );
  const createdNotice = await readNotice();
  check(
    '首次定稿：提示已复制到 定稿/ 文件夹，章节栏出现“定”印',
    createdNotice.includes('已定稿') &&
      createdNotice.includes(`定稿/${rollbackName}`) &&
      createdNotice.includes('仍可继续修改'),
    createdNotice,
  );
  check(
    '定稿副本与原章文件字节完全一致；只复制不改写原章，也不产生 .bak',
    fs.existsSync(rollbackFinalPath) &&
      fs.statSync(rollbackFinalPath).isFile() &&
      Buffer.compare(fs.readFileSync(rollbackFinalPath), fs.readFileSync(rollbackPath)) === 0 &&
      bakNames('雾港来信', rollbackBase).length === finalBaksBefore,
  );
  check(
    '定稿副本不会出现在章节列表里（章节数不变）',
    (await page.locator('[data-testid="chapter-item"]').count()) === chaptersBeforeFinal,
  );
  await page.screenshot({ path: path.join(shotDir, '18-定稿-已复制-1500.png') });

  // 再次点击“已定稿”：正文未变 → 不重复写入
  const finalMtime1 = fs.statSync(rollbackFinalPath).mtimeMs;
  await page.waitForTimeout(120);
  check(
    '定稿后按钮变为“已定稿”（仍可点击）',
    (await finalBtn.innerText()).trim() === '已定稿' && !(await finalBtn.isDisabled()),
    (await finalBtn.innerText()).trim(),
  );
  await finalBtn.click();
  await waitFor(async () => (await readNotice()).includes('定稿副本已是最新'), {
    timeout: 6000,
    label: 'finalize unchanged notice',
  });
  check(
    '再次点击“定稿”且正文未变：提示副本已是最新，不重写副本、不产生备份',
    fs.statSync(rollbackFinalPath).mtimeMs === finalMtime1 &&
      bakNames('雾港来信', rollbackBase).length === finalBaksBefore,
    `mtime ${finalMtime1}→${fs.statSync(rollbackFinalPath).mtimeMs}`,
  );

  // 定稿后仍可继续修改：保存后提示“定稿后有修改”，按钮变为“重新定稿”
  await clickEditorParagraph(page, 0);
  await page.keyboard.press('Home');
  await page.keyboard.type('【定稿后再改】');
  await page.locator('[data-testid="save-btn"]').click();
  await waitFor(
    async () =>
      (await page.locator('[data-testid="save-state"]').getAttribute('data-status')) === 'saved' &&
      (await rollbackItem.innerText()).includes('定稿后有修改'),
    { timeout: 8000, label: 'stale after edit' },
  );
  check(
    '定稿后仍可修改：保存后章节栏提示“定稿后有修改”，按钮变为“重新定稿”',
    (await rollbackItem.locator('.seal.stale').count()) === 1 &&
      (await finalBtn.innerText()).trim() === '重新定稿' &&
      (await finalBtn.getAttribute('data-stale')) === 'true',
    (await finalBtn.innerText()).trim(),
  );
  check(
    '“定稿后有修改”时：正文已更新，定稿副本仍是旧内容',
    fs.readFileSync(rollbackPath, 'utf8').includes('【定稿后再改】') &&
      !fs.readFileSync(rollbackFinalPath, 'utf8').includes('【定稿后再改】'),
  );
  await page.screenshot({ path: path.join(shotDir, '19-定稿后有修改-1500.png') });

  // 再次点击定稿 → 用当前正文替换“定稿/”中已存在的副本
  const staleDisk = fs.readFileSync(rollbackPath);
  await finalBtn.click();
  await waitFor(
    async () =>
      (await readNotice()).includes('已重新定稿') &&
      !(await rollbackItem.innerText()).includes('定稿后有修改'),
    { timeout: 8000, label: 'refinalize replaced' },
  );
  const replacedNotice = await readNotice();
  check(
    '再次按定稿（重新定稿）：定稿副本被替换为当前正文',
    replacedNotice.includes('已重新定稿') &&
      replacedNotice.includes(`定稿/${rollbackName}`) &&
      replacedNotice.includes('旧定稿副本已被覆盖') &&
      Buffer.compare(fs.readFileSync(rollbackFinalPath), staleDisk) === 0,
    replacedNotice,
  );
  check(
    '重新定稿后恢复实心“定”印、去掉“定稿后有修改”，原章文件未被改动',
    (await rollbackItem.locator('.seal').count()) === 1 &&
      (await rollbackItem.locator('.seal.stale').count()) === 0 &&
      (await finalBtn.innerText()).trim() === '已定稿' &&
      Buffer.compare(fs.readFileSync(rollbackPath), staleDisk) === 0,
  );
  await page.screenshot({ path: path.join(shotDir, '20-定稿-再次点击替换-1500.png') });

  /* 15b. 有未保存修改时点击“定稿”：先保存（备份原稿），再复制最新正文 */
  const ch4FinalPath = path.join(libDir, '雾港来信', '定稿', '第四章 潮汐表.txt');
  await ch4Item.click();
  await waitFor(
    async () => (await page.locator('[data-testid="chapter-heading"]').innerText()).includes('第四章 潮汐表'),
    { label: 'open ch4 for dirty finalize' },
  );
  await page.waitForSelector('[data-testid="editor-flow"]', { timeout: 8000 });
  await page.waitForTimeout(500);
  const ch4BaksBeforeFinal = bakNames('雾港来信', '第四章 潮汐表');
  const ch4DiskBeforeFinal = fs.readFileSync(ch4Path);
  await clickEditorParagraph(page, 0);
  await page.keyboard.press('Home');
  await page.keyboard.type('【先保存再定稿】');
  await waitFor(
    async () => (await page.locator('[data-testid="save-state"]').getAttribute('data-status')) === 'dirty',
    { label: 'ch4 dirty for finalize' },
  );
  check(
    '点击定稿前：未保存的修改尚未写盘，定稿副本还没生成',
    !fs.existsSync(ch4FinalPath) &&
      Buffer.compare(fs.readFileSync(ch4Path), ch4DiskBeforeFinal) === 0 &&
      bakNames('雾港来信', '第四章 潮汐表').length === ch4BaksBeforeFinal.length,
  );
  await finalBtn.click();
  await waitFor(
    async () =>
      (await readNotice()).includes('已定稿') &&
      (await page.locator('[data-testid="save-state"]').getAttribute('data-status')) === 'saved' &&
      (await ch4Item.locator('.seal').count()) === 1,
    { timeout: 10000, label: 'dirty finalize saves then copies' },
  );
  const ch4FinalNotice = await readNotice();
  const ch4BaksAfterFinal = bakNames('雾港来信', '第四章 潮汐表');
  const ch4NewBak = ch4BaksAfterFinal.find((name) => !ch4BaksBeforeFinal.includes(name));
  check(
    '有未保存修改时点击定稿：先保存并备份原稿，再复制最新正文',
    !!ch4NewBak &&
      ch4FinalNotice.includes('原稿已备份为') &&
      ch4FinalNotice.includes(ch4NewBak) &&
      ch4BaksAfterFinal.length === ch4BaksBeforeFinal.length + 1 &&
      Buffer.compare(
        fs.readFileSync(path.join(libDir, '雾港来信', ch4NewBak)),
        ch4DiskBeforeFinal,
      ) === 0,
    ch4FinalNotice,
  );
  check(
    '定稿副本与保存后的原章字节一致（含刚输入的内容）',
    fs.readFileSync(ch4Path, 'utf8').includes('【先保存再定稿】') &&
      fs.existsSync(ch4FinalPath) &&
      Buffer.compare(fs.readFileSync(ch4FinalPath), fs.readFileSync(ch4Path)) === 0,
  );

  /* 15c. 书目录下原本没有“定稿/”文件夹：首次定稿自动创建 */
  await page.locator('.back-btn').click();
  await page.waitForSelector('[data-testid="shelf-app"]');
  await page.waitForTimeout(400);
  await page.locator('[data-testid="book-card"][data-book-dir="长夜行舟"]').click();
  await page.waitForSelector('[data-testid="editor-flow"]', { timeout: 8000 });
  await page.waitForTimeout(500);
  const changyeDir = path.join(libDir, '长夜行舟');
  const cyFirstId = '第一章 启程.txt';
  const cyItem = page.locator(`[data-testid="chapter-item"][data-chapter-id="${cyFirstId}"]`);
  await cyItem.click();
  await waitFor(
    async () => (await page.locator('[data-testid="chapter-heading"]').innerText()).includes('第一章 启程'),
    { label: 'open 长夜行舟 first chapter' },
  );
  check('长夜行舟初始没有 定稿/ 文件夹', !fs.existsSync(path.join(changyeDir, '定稿')));
  await finalBtn.click();
  await waitFor(
    async () =>
      (await readNotice()).includes('已定稿') &&
      fs.existsSync(path.join(changyeDir, '定稿', cyFirstId)) &&
      (await cyItem.locator('.seal').count()) === 1,
    { timeout: 8000, label: 'finalize creates 定稿 dir' },
  );
  check(
    '首次定稿自动新建“定稿”文件夹并复制章节，章节数不变',
    Buffer.compare(
      fs.readFileSync(path.join(changyeDir, '定稿', cyFirstId)),
      fs.readFileSync(path.join(changyeDir, cyFirstId)),
    ) === 0 &&
      (await page.locator('[data-testid="chapter-item"]').count()) === 3,
  );

  /* 15d. 冲突未处理时不允许定稿；载入磁盘版本后可重新定稿替换副本 */
  await page.locator('.back-btn').click();
  await page.waitForSelector('[data-testid="shelf-app"]');
  await page.waitForTimeout(400);
  await page.locator('[data-testid="book-card"][data-book-dir="雾港来信"]').click();
  await waitFor(
    async () => (await page.locator('[data-testid="chapter-heading"]').innerText()).includes('第四章 潮汐表'),
    { timeout: 8000, label: 'reopen ch4 in 雾港来信' },
  );
  await page.waitForSelector('[data-testid="editor-flow"]', { timeout: 8000 });
  await page.waitForTimeout(500);
  const ch4FinalBeforeConflict = fs.readFileSync(ch4FinalPath);
  await clickEditorParagraph(page, 0);
  await page.keyboard.press('Home');
  await page.keyboard.type('LOCAL-FINAL-BLOCK');
  fs.appendFileSync(ch4Path, '\n\n外部程序追加：EXTERNAL-FINAL\n', 'utf8');
  await waitFor(async () => (await page.locator('[data-testid="conflict-bar"]').count()) === 1, {
    timeout: 6000,
    label: 'conflict for finalize guard',
  });
  await finalBtn.click();
  await waitFor(async () => (await readNotice()).includes('冲突未处理'), {
    timeout: 4000,
    label: 'finalize blocked by conflict notice',
  });
  const ch4DiskDuringConflict = fs.readFileSync(ch4Path);
  check(
    '冲突未处理时点击定稿：被拦截并提示，不写定稿副本、不改动磁盘',
    Buffer.compare(fs.readFileSync(ch4FinalPath), ch4FinalBeforeConflict) === 0 &&
      ch4DiskDuringConflict.toString('utf8').includes('EXTERNAL-FINAL') &&
      !ch4DiskDuringConflict.toString('utf8').includes('LOCAL-FINAL-BLOCK'),
    await readNotice(),
  );
  await page.locator('[data-testid="conflict-load-disk"]').click();
  await waitFor(
    async () =>
      (await page.locator('[data-testid="conflict-bar"]').count()) === 0 &&
      (await page.evaluate(() => document.querySelector('[data-testid="editor-flow"]').textContent)).includes(
        'EXTERNAL-FINAL',
      ),
    { timeout: 6000, label: 'load disk after conflict' },
  );
  await waitFor(
    async () => (await finalBtn.getAttribute('data-stale')) === 'true',
    { timeout: 6000, label: 'stale after external change' },
  );
  check(
    '外部修改载入后：定稿副本落后，按钮变为“重新定稿”',
    (await ch4Item.innerText()).includes('定稿后有修改') &&
      (await finalBtn.innerText()).trim() === '重新定稿',
    (await ch4Item.innerText()).replace(/\s+/g, ' '),
  );
  await finalBtn.click();
  await waitFor(
    async () =>
      (await readNotice()).includes('已重新定稿') &&
      !(await ch4Item.innerText()).includes('定稿后有修改'),
    { timeout: 8000, label: 'refinalize after external load' },
  );
  check(
    '重新定稿把定稿副本替换为载入后的当前正文',
    Buffer.compare(fs.readFileSync(ch4FinalPath), ch4DiskDuringConflict) === 0 &&
      (await finalBtn.innerText()).trim() === '已定稿',
  );

  /* ---------- 16. 改书名：在书目录里写 title.txt，不改目录名 ---------- */
  await page.locator('.back-btn').click();
  await page.waitForSelector('[data-testid="shelf-app"]');
  await page.waitForTimeout(450);
  const wgCard = page.locator('[data-testid="book-card"][data-book-dir="雾港来信"]');
  const wgTitlePath = path.join(libDir, '雾港来信', 'title.txt');
  const wgMetaBeforeRename = (await wgCard.locator('.book-meta').innerText()).replace(/\s+/g, ' ');
  const wgChapterCount = Number(wgMetaBeforeRename.match(/(\d+)\s*章/)?.[1] ?? 0);

  await wgCard.locator('[data-testid="rename-book"]').click();
  await page.waitForSelector('[data-testid="rename-dialog"]', { timeout: 4000 });
  const renamePrefill = await page.locator('[data-testid="rename-input"]').inputValue();
  const renameHint0 = await page.locator('[data-testid="rename-hint"]').innerText();
  check(
    '书卡铅笔按钮打开改书名弹窗，预填当前书名并提示写入 title.txt',
    renamePrefill === '雾港来信' && renameHint0.includes('title.txt') && renameHint0.includes('雾港来信'),
    `${renamePrefill} | ${renameHint0}`,
  );
  await page.screenshot({ path: path.join(shotDir, '21-改书名-弹窗-1500.png') });

  await page.locator('[data-testid="rename-input"]').fill('雾港来信·修订版');
  await page.locator('[data-testid="rename-save"]').click();
  await waitFor(
    async () =>
      (await page.locator('[data-testid="rename-dialog"]').count()) === 0 &&
      (await wgCard.locator('.book-title').innerText()) === '雾港来信·修订版',
    { timeout: 6000, label: 'rename 雾港来信 saved' },
  );
  const renameSavedNotice = await readNotice();
  check(
    '保存书名：书卡显示新书名，提示已写入 title.txt、目录名不变',
    renameSavedNotice.includes('书名已改为《雾港来信·修订版》') &&
      renameSavedNotice.includes('title.txt') &&
      renameSavedNotice.includes('目录名保持不变'),
    renameSavedNotice,
  );
  check(
    '书目录里生成 title.txt（仅一行新书名），文件夹名仍为“雾港来信”',
    fs.existsSync(wgTitlePath) &&
      fs.readFileSync(wgTitlePath, 'utf8').trim() === '雾港来信·修订版' &&
      fs.statSync(path.join(libDir, '雾港来信')).isDirectory(),
  );
  const wgMetaAfterRename = (await wgCard.locator('.book-meta').innerText()).replace(/\s+/g, ' ');
  const wgDirAfterRename = await wgCard.locator('[data-testid="book-dir"]').innerText();
  check(
    '改书名不算章节、不产生备份：章节数与字数不变，书卡标注目录原名',
    wgChapterCount >= 5 &&
      wgMetaAfterRename === wgMetaBeforeRename &&
      wgDirAfterRename.includes('雾港来信') &&
      fs.readdirSync(path.join(libDir, '雾港来信')).every((name) => !name.startsWith('title.txt-v')),
    `${wgMetaBeforeRename} -> ${wgMetaAfterRename} | ${wgDirAfterRename}`,
  );
  const renamedShelfTitles = await page.locator('.book-card .book-title').allInnerTexts();
  check(
    '书架卡按新书名展示并参与排序（旧目录名不再作为书名出现）',
    renamedShelfTitles.includes('雾港来信·修订版') && !renamedShelfTitles.includes('雾港来信'),
    renamedShelfTitles.join(' / '),
  );

  await wgCard.click();
  await page.waitForSelector('[data-testid="review-app"]', { timeout: 8000 });
  await page.waitForTimeout(500);
  const renamedSideTitle = await page.locator('.book-head-info h2').innerText();
  const renamedCrumb = await page.locator('.crumb b').innerText();
  check(
    '打开书后：侧栏书名与面包屑显示新书名，章节数不变',
    renamedSideTitle === '雾港来信·修订版' &&
      renamedCrumb === '雾港来信·修订版' &&
      (await page.locator('[data-testid="chapter-item"]').count()) === wgChapterCount,
    `${renamedSideTitle} / ${renamedCrumb} / ${await page.locator('[data-testid="chapter-item"]').count()} vs ${wgChapterCount}`,
  );

  fs.writeFileSync(wgTitlePath, '雾港来信·外部改名\n', 'utf8');
  await waitFor(
    async () => (await page.locator('.book-head-info h2').innerText()) === '雾港来信·外部改名',
    { timeout: 8000, label: 'external title.txt refresh' },
  );
  check(
    '外部程序修改 title.txt 后，已打开的书名自动刷新',
    (await page.locator('.crumb b').innerText()) === '雾港来信·外部改名',
  );

  await page.locator('.back-btn').click();
  await page.waitForSelector('[data-testid="shelf-app"]');
  await page.waitForTimeout(400);
  check(
    '回到书架显示外部改后的书名',
    (await wgCard.locator('.book-title').innerText()) === '雾港来信·外部改名',
  );

  await wgCard.locator('[data-testid="rename-book"]').click();
  await page.waitForSelector('[data-testid="rename-dialog"]', { timeout: 4000 });
  await page.locator('[data-testid="rename-input"]').fill('');
  const emptyTitleHint = await page.locator('[data-testid="rename-hint"]').innerText();
  check('书名留空时提示将删除 title.txt、恢复目录名', emptyTitleHint.includes('恢复显示目录名'), emptyTitleHint);
  await page.locator('[data-testid="rename-save"]').click();
  await waitFor(
    async () =>
      (await page.locator('[data-testid="rename-dialog"]').count()) === 0 &&
      (await wgCard.locator('.book-title').innerText()) === '雾港来信' &&
      !fs.existsSync(wgTitlePath),
    { timeout: 6000, label: 'reset title by empty' },
  );
  check(
    '清空书名保存：删除 title.txt，恢复显示目录名并去掉目录原名标注',
    (await wgCard.locator('[data-testid="book-dir"]').count()) === 0 &&
      (await readNotice()).includes('已恢复显示目录名《雾港来信》'),
    await readNotice(),
  );

  const cyCard = page.locator('[data-testid="book-card"][data-book-dir="长夜行舟"]');
  await cyCard.locator('[data-testid="rename-book"]').click();
  await page.waitForSelector('[data-testid="rename-dialog"]', { timeout: 4000 });
  await page.locator('[data-testid="rename-input"]').fill('长夜行舟');
  const sameNameHint = await page.locator('[data-testid="rename-hint"]').innerText();
  await page.locator('[data-testid="rename-save"]').click();
  await waitFor(async () => (await page.locator('[data-testid="rename-dialog"]').count()) === 0, {
    timeout: 6000,
    label: 'save same-as-dir title',
  });
  check(
    '书名与目录名相同：不生成 title.txt，仍显示目录名',
    sameNameHint.includes('当前就是目录名') &&
      !fs.existsSync(path.join(libDir, '长夜行舟', 'title.txt')) &&
      (await cyCard.locator('.book-title').innerText()) === '长夜行舟',
    sameNameHint,
  );

  const nsCard = page.locator('[data-testid="book-card"][data-book-dir="南山旧事"]');
  await nsCard.locator('[data-testid="rename-book"]').click();
  await page.waitForSelector('[data-testid="rename-dialog"]', { timeout: 4000 });
  await page.locator('[data-testid="rename-input"]').fill('不应保存的名字');
  await page.keyboard.press('Escape');
  await waitFor(async () => (await page.locator('[data-testid="rename-dialog"]').count()) === 0, {
    timeout: 4000,
    label: 'escape closes rename dialog',
  });
  check(
    '改书名弹窗按 Esc 取消：不写 title.txt，书名不变',
    !fs.existsSync(path.join(libDir, '南山旧事', 'title.txt')) &&
      (await nsCard.locator('.book-title').innerText()) === '南山旧事',
  );

  /* 16f. 作品目录名就叫“正文”：添加目录后改名，title.txt 建在 正文/ 里 */
  const zhengwenDir = path.join(libDir, '正文');
  fs.mkdirSync(zhengwenDir, { recursive: true });
  fs.writeFileSync(path.join(zhengwenDir, '第一章 开端.txt'), '第一章 开端\n\n正文从这里开始。\n', 'utf8');
  await waitFor(
    async () => (await page.locator('[data-testid="book-card"][data-book-dir="正文"]').count()) === 1,
    { timeout: 8000, label: 'new book dir 正文 appears' },
  );
  const zwCard = page.locator('[data-testid="book-card"][data-book-dir="正文"]');
  check(
    '新增名为“正文”的作品目录：自动出现在书架，初始书名即目录名',
    (await zwCard.locator('.book-title').innerText()) === '正文' &&
      (await zwCard.locator('.book-meta').innerText()).includes('1 章'),
  );
  await zwCard.locator('[data-testid="rename-book"]').click();
  await page.waitForSelector('[data-testid="rename-dialog"]', { timeout: 4000 });
  await page.locator('[data-testid="rename-input"]').fill('长夜将明');
  await page.locator('[data-testid="rename-save"]').click();
  await waitFor(
    async () =>
      (await page.locator('[data-testid="rename-dialog"]').count()) === 0 &&
      (await zwCard.locator('.book-title').innerText()) === '长夜将明',
    { timeout: 6000, label: 'rename 正文 to 长夜将明' },
  );
  await page.waitForTimeout(300);
  const zwTitlePath = path.join(zhengwenDir, 'title.txt');
  check(
    '“正文”目录改名：title.txt 建在 正文/ 里，目录名仍是“正文”，章节数仍为 1',
    fs.existsSync(zwTitlePath) &&
      fs.readFileSync(zwTitlePath, 'utf8').trim() === '长夜将明' &&
      fs.existsSync(zhengwenDir) &&
      (await zwCard.locator('.book-meta').innerText()).includes('1 章') &&
      (await zwCard.locator('[data-testid="book-dir"]').innerText()).includes('正文'),
  );
  await page.screenshot({ path: path.join(shotDir, '22-改书名-正文目录-1500.png') });

  await zwCard.click();
  await page.waitForSelector('[data-testid="editor-flow"]', { timeout: 8000 });
  await page.waitForTimeout(450);
  check(
    '打开“正文”目录改名的作品：书名显示“长夜将明”，title.txt 不进入章节列表（仍 1 章）',
    (await page.locator('.book-head-info h2').innerText()) === '长夜将明' &&
      (await page.locator('[data-testid="chapter-item"]').count()) === 1 &&
      (await page.locator('[data-testid="chapter-heading"]').innerText()).includes('第一章 开端'),
  );
  await page.locator('.back-btn').click();
  await page.waitForSelector('[data-testid="shelf-app"]');
  await page.waitForTimeout(400);

  const searchInput = page.locator('.search-box input');
  await searchInput.fill('长夜将明');
  await page.waitForTimeout(300);
  const searchHitTitles = await page.locator('.book-card .book-title').allInnerTexts();
  check(
    '按新书名搜索能命中，按旧目录名“正文”不再命中',
    searchHitTitles.length === 1 && searchHitTitles[0] === '长夜将明',
    searchHitTitles.join(' / '),
  );
  await searchInput.fill('正文');
  await page.waitForTimeout(300);
  check(
    '搜索“正文”不会把改过名的作品翻出来',
    (await page.locator('.book-card').count()) === 0,
    (await page.locator('.book-card .book-title').allInnerTexts()).join(' / '),
  );
  await searchInput.fill('');
  await page.waitForTimeout(250);

  await app.close();
  app = null;

  /* 16g. 书库文件夹本身就是作品目录（名字也叫“正文”）：书名写到该目录的 title.txt */
  const selfParent = fs.mkdtempSync(path.join(os.tmpdir(), 'jiaoyue-self-'));
  const selfLib = path.join(selfParent, '正文');
  const selfData = fs.mkdtempSync(path.join(os.tmpdir(), 'jiaoyue-selfdata-'));
  try {
    fs.mkdirSync(selfLib, { recursive: true });
    fs.writeFileSync(
      path.join(selfLib, '第一章 起笔.txt'),
      '第一章 起笔\n\n把作品文件夹直接添加为书库的情形。\n',
      'utf8',
    );
    app = await launchApp({ libRoot: selfLib, dataDir: selfData });
    page = await app.firstWindow({ timeout: 30000 });
    hookPage(page);
    await page.waitForSelector('[data-testid="shelf-app"]', { timeout: 20000 });
    await page.waitForTimeout(700);
    const selfCard = page.locator('[data-testid="book-card"][data-book-dir="正文"]');
    check(
      '把名为“正文”的作品文件夹直接添加为书库：书架识别为 1 部作品《正文》',
      (await page.locator('[data-testid="book-card"]').count()) === 1 &&
        (await selfCard.locator('.book-title').innerText()) === '正文',
    );
    await selfCard.locator('[data-testid="rename-book"]').click();
    await page.waitForSelector('[data-testid="rename-dialog"]', { timeout: 4000 });
    await page.locator('[data-testid="rename-input"]').fill('山河故人');
    await page.locator('[data-testid="rename-save"]').click();
    await waitFor(
      async () =>
        (await page.locator('[data-testid="rename-dialog"]').count()) === 0 &&
        (await selfCard.locator('.book-title').innerText()) === '山河故人',
      { timeout: 6000, label: 'rename root self book' },
    );
    await page.waitForTimeout(300);
    const selfTitlePath = path.join(selfLib, 'title.txt');
    check(
      '目录即书库时改名：title.txt 写在该目录里，章节数不变，书卡标注目录原名',
      fs.existsSync(selfTitlePath) &&
        fs.readFileSync(selfTitlePath, 'utf8').trim() === '山河故人' &&
        (await selfCard.locator('.book-meta').innerText()).includes('1 章') &&
        (await selfCard.locator('[data-testid="book-dir"]').innerText()).includes('正文'),
    );
    await page.screenshot({ path: path.join(shotDir, '23-改书名-目录即作品-1500.png') });
    await selfCard.click();
    await page.waitForSelector('[data-testid="editor-flow"]', { timeout: 8000 });
    await page.waitForTimeout(450);
    check(
      '打开后显示书名《山河故人》，title.txt 不进入章节列表（仍 1 章）',
      (await page.locator('.book-head-info h2').innerText()) === '山河故人' &&
        (await page.locator('[data-testid="chapter-item"]').count()) === 1 &&
        (await page.locator('[data-testid="chapter-heading"]').innerText()).includes('第一章 起笔'),
    );
    await app.close();
    app = null;
  } finally {
    fs.rmSync(selfParent, { recursive: true, force: true });
    fs.rmSync(selfData, { recursive: true, force: true });
  }

  /* ---------- 17. 多书库：追加目录不清空书架 + 从书库移除（不删文件） ---------- */
  const readStateFrom = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'));
  const multiA = fs.mkdtempSync(path.join(os.tmpdir(), 'jiaoyue-multiA-'));
  const multiB = fs.mkdtempSync(path.join(os.tmpdir(), 'jiaoyue-multiB-'));
  const multiC = fs.mkdtempSync(path.join(os.tmpdir(), 'jiaoyue-multiC-'));
  const multiData = fs.mkdtempSync(path.join(os.tmpdir(), 'jiaoyue-multidata-'));
  try {
    fs.cpSync(fixtureDir, multiA, { recursive: true });
    const bYuanPath = path.join(multiB, '远山集', '第一章 山门.txt');
    const bYuanText = '第一章 山门\n\n远山集正文。\n';
    fs.mkdirSync(path.join(multiB, '远山集'), { recursive: true });
    fs.writeFileSync(bYuanPath, bYuanText, 'utf8');
    const bWgPath = path.join(multiB, '雾港来信', '第一章 另一座城.txt');
    const bWgText = '第一章 另一座城\n\n另一书库的同名作品《雾港来信》。\n';
    fs.mkdirSync(path.join(multiB, '雾港来信'), { recursive: true });
    fs.writeFileSync(bWgPath, bWgText, 'utf8');
    const cBookDir = path.join(multiC, '白鹭洲');
    fs.mkdirSync(cBookDir, { recursive: true });
    fs.writeFileSync(path.join(cBookDir, '第一章 白鹭.txt'), '第一章 白鹭\n\n白鹭洲正文。\n', 'utf8');

    app = await launchApp({ libRoot: multiA, dataDir: multiData });
    page = await app.firstWindow({ timeout: 30000 });
    hookPage(page);
    await page.waitForSelector('[data-testid="shelf-app"]', { timeout: 20000 });
    await page.waitForTimeout(700);
    const multiNotice = async () =>
      (await page.locator('[data-testid="notice"]').innerText().catch(() => '')).replace(/\n/g, ' / ');
    const shelfCards = page.locator('[data-testid="book-card"]');
    const sidebarRoots = page.locator('[data-testid="sidebar-library-root"]');
    const setDialogPaths = (paths) =>
      app.evaluate(({ dialog }, value) => {
        globalThis.__jyDialogPaths = value;
        dialog.showOpenDialog = async () => {
          const next = globalThis.__jyDialogPaths;
          if (!next) return { canceled: true, filePaths: [] };
          return { canceled: false, filePaths: next };
        };
      }, paths);

    const multiState0 = readStateFrom(multiData);
    check(
      '多书库初始：state.json 写入 libraryRoots 数组与 librariesInitialized，removedBooks 为空',
      JSON.stringify(multiState0.libraryRoots) === JSON.stringify([path.resolve(multiA)]) &&
        multiState0.librariesInitialized === true &&
        Array.isArray(multiState0.removedBooks) &&
        multiState0.removedBooks.length === 0 &&
        multiState0.libraryRoot === undefined,
      JSON.stringify(multiState0.libraryRoots),
    );
    check(
      '单书库时书架 3 部、侧栏只列 1 个目录、不显示“书库 · 名”来源标注',
      (await shelfCards.count()) === 3 &&
        (await sidebarRoots.count()) === 1 &&
        (await page.locator('[data-testid="book-source"]').count()) === 0,
      `cards=${await shelfCards.count()} roots=${await sidebarRoots.count()}`,
    );

    /* 17a. 追加第二个书库目录：原书架不清空，两个目录的书合并显示 */
    await setDialogPaths([multiB]);
    await page.locator('[data-testid="add-library"]').click();
    await waitFor(async () => (await shelfCards.count()) === 5, { timeout: 8000, label: 'add second library root' });
    await waitFor(async () => (await multiNotice()).includes('已添加书库'), { label: 'add library notice' });
    const addNotice = await multiNotice();
    check(
      '追加第二个书库：书架 3 → 5 部，原书架未被清空，提示已添加并报总数',
      addNotice.includes(`已添加书库：${path.basename(multiB)}`) &&
        addNotice.includes('书架现有 5 部作品'),
      addNotice,
    );
    const multiState1 = readStateFrom(multiData);
    check(
      'state.json：libraryRoots 追加为两个目录（不清空原目录）',
      JSON.stringify(multiState1.libraryRoots) ===
        JSON.stringify([path.resolve(multiA), path.resolve(multiB)]) &&
        multiState1.removedBooks.length === 0,
      JSON.stringify(multiState1.libraryRoots),
    );
    const wgCards = page.locator('[data-testid="book-card"][data-book-dir="雾港来信"]');
    const wgFromB = page.locator(
      `[data-testid="book-card"][data-book-dir="雾港来信"][data-book-root="${multiB}"]`,
    );
    check(
      '两个书库合并显示：同名《雾港来信》各算一部（id 不同），第二书库的《远山集》出现',
      (await wgCards.count()) === 2 &&
        (await wgFromB.count()) === 1 &&
        (await page.locator('[data-testid="book-card"][data-book-dir="远山集"]').count()) === 1 &&
        (await wgCards.first().getAttribute('data-book-id')) !==
          (await wgFromB.getAttribute('data-book-id')),
      `雾港来信卡片=${await wgCards.count()}`,
    );
    const sourceTexts = await page.locator('[data-testid="book-source"]').allInnerTexts();
    const sourceTitles = await page
      .locator('[data-testid="book-source"]')
      .evaluateAll((els) => els.map((el) => el.getAttribute('title')));
    check(
      '多书库时每张书卡标注来源书库（悬停路径为所属目录）',
      sourceTexts.length === 5 &&
        sourceTexts.every((text) => /^书库 · /.test(text)) &&
        sourceTitles.includes(multiA) &&
        sourceTitles.includes(multiB),
      sourceTexts.join(' / '),
    );
    const sidebarRootTitles = await sidebarRoots.evaluateAll((els) => els.map((el) => el.getAttribute('title')));
    check(
      '侧栏书库卡片显示 2 个目录与“已连接 2 个书库 · 监听中”',
      (await sidebarRoots.count()) === 2 &&
        sidebarRootTitles.includes(multiA) &&
        sidebarRootTitles.includes(multiB) &&
        (await page.locator('[data-testid="library-card"]').innerText()).includes('已连接 2 个书库'),
      sidebarRootTitles.join(' | '),
    );
    const shelfRootOrder = await shelfCards.evaluateAll((els) =>
      els.map((el) => el.getAttribute('data-book-root')),
    );
    check(
      '追加书库目录后：新目录的作品排在原有书架之后（按加入时间先后，不按书名重排）',
      shelfRootOrder.length === 5 &&
        shelfRootOrder.slice(0, 3).every((root) => root === path.resolve(multiA)) &&
        shelfRootOrder.slice(3).every((root) => root === path.resolve(multiB)),
      shelfRootOrder.join(' | '),
    );
    await page.screenshot({ path: path.join(shotDir, '25-多书库书架-1500.png') });

    await setDialogPaths([multiA]);
    await page.locator('[data-testid="add-library"]').click();
    await waitFor(async () => (await multiNotice()).includes('所选文件夹已经在书库里'), {
      timeout: 6000,
      label: 'duplicate add notice',
    });
    const dupNotice = await multiNotice();
    check(
      '重复添加已在书库里的目录：提示已在书库里，书架与目录列表不变',
      dupNotice.includes(path.resolve(multiA)) &&
        (await shelfCards.count()) === 5 &&
        JSON.stringify(readStateFrom(multiData).libraryRoots) ===
          JSON.stringify([path.resolve(multiA), path.resolve(multiB)]),
      dupNotice,
    );
    await setDialogPaths(null);
    await page.locator('[data-testid="add-library"]').click();
    await page.waitForTimeout(500);
    check(
      '在添加对话框中取消：书架与目录列表不变，按钮恢复可点',
      (await shelfCards.count()) === 5 &&
        (await page.locator('[data-testid="add-library"]').isEnabled()) &&
        JSON.stringify(readStateFrom(multiData).libraryRoots) ===
          JSON.stringify([path.resolve(multiA), path.resolve(multiB)]),
    );

    /* 17b. 从书库移除作品：只隐藏不删文件，设置里可重新加入 */
    const yuanCard = page.locator('[data-testid="book-card"][data-book-dir="远山集"]');
    await yuanCard.locator('[data-testid="remove-book"]').click();
    await page.waitForSelector('[data-testid="remove-confirm-dialog"]', { timeout: 4000 });
    const confirmText = await page.locator('[data-testid="remove-confirm-dialog"]').innerText();
    check(
      '从书库移除：先弹确认框，说明不删磁盘文件且可重新加入',
      confirmText.includes('移除《远山集》？') &&
        confirmText.includes(path.join(multiB, '远山集')) &&
        confirmText.includes('不会删除磁盘上的任何文件') &&
        confirmText.includes('重新加入') &&
        confirmText.includes('移除（不删文件）'),
      confirmText.replace(/\n/g, ' / '),
    );
    await page.screenshot({ path: path.join(shotDir, '26-从书库移除确认-1500.png') });
    await page.locator('[data-testid="remove-confirm-cancel"]').click();
    await waitFor(async () => (await page.locator('[data-testid="remove-confirm-dialog"]').count()) === 0, {
      label: 'remove confirm cancel closes',
    });
    check(
      '移除确认框点取消：书架与 state.json 均不变',
      (await shelfCards.count()) === 5 &&
        (await yuanCard.count()) === 1 &&
        readStateFrom(multiData).removedBooks.length === 0,
    );

    await yuanCard.locator('[data-testid="remove-book"]').click();
    await page.waitForSelector('[data-testid="remove-confirm-dialog"]', { timeout: 4000 });
    await page.locator('[data-testid="remove-confirm-ok"]').click();
    await waitFor(
      async () =>
        (await page.locator('[data-testid="remove-confirm-dialog"]').count()) === 0 &&
        (await shelfCards.count()) === 4,
      { timeout: 8000, label: 'remove book 远山集' },
    );
    await waitFor(async () => (await multiNotice()).includes('已从书库移除《远山集》'), {
      label: 'remove book notice',
    });
    const removeNotice = await multiNotice();
    check(
      '从书架移除《远山集》：卡片 5 → 4，提示未删除文件；磁盘章节文件原样保留',
      removeNotice.includes('未删除文件') &&
        fs.existsSync(bYuanPath) &&
        fs.readFileSync(bYuanPath, 'utf8') === bYuanText &&
        fs.existsSync(bWgPath),
      removeNotice,
    );
    const multiState2 = readStateFrom(multiData);
    const removedEntry = multiState2.removedBooks[0];
    check(
      '移除记录写入 state.json.removedBooks（路径/书名/所属目录），书库目录列表不变',
      multiState2.removedBooks.length === 1 &&
        removedEntry.path === path.resolve(multiB, '远山集') &&
        removedEntry.title === '远山集' &&
        removedEntry.root === path.resolve(multiB) &&
        JSON.stringify(multiState2.libraryRoots) ===
          JSON.stringify([path.resolve(multiA), path.resolve(multiB)]),
      JSON.stringify(removedEntry),
    );

    await page.locator('[data-testid="open-settings"]').click();
    await page.waitForSelector('[data-testid="settings-modal"]', { timeout: 4000 });
    await page.waitForTimeout(250);
    const rootItems = page.locator('[data-testid="library-root-item"]');
    const rootItemA = page.locator(`[data-testid="library-root-item"][data-root="${multiA}"]`);
    const rootItemB = page.locator(`[data-testid="library-root-item"][data-root="${multiB}"]`);
    const removedItems = page.locator('[data-testid="removed-book-item"]');
    const rootItemsText = (await rootItems.allInnerTexts()).join(' || ').replace(/\s+/g, ' ');
    check(
      '设置弹窗：列出 2 个书库目录与各目录作品数（A 3 部 / B 1 部），并列出“已移除作品”',
      (await rootItems.count()) === 2 &&
        (await rootItemA.innerText()).includes('3 部作品') &&
        (await rootItemB.innerText()).includes('1 部作品') &&
        (await removedItems.count()) === 1 &&
        (await removedItems.first().innerText()).includes('远山集') &&
        (await removedItems.first().getAttribute('data-path')) === path.resolve(multiB, '远山集') &&
        (await page.locator('.removed-hint').innerText()).includes('只从书架隐藏'),
      rootItemsText,
    );
    await page.screenshot({ path: path.join(shotDir, '27-书库设置-多目录与已移除-1500.png') });
    await page.locator('[data-testid="restore-book"]').click();
    await waitFor(
      async () =>
        (await removedItems.count()) === 0 &&
        (await shelfCards.count()) === 5 &&
        (await multiNotice()).includes('已重新加入《远山集》'),
      { timeout: 8000, label: 'restore book 远山集' },
    );
    check(
      '在设置里“重新加入”：已移除记录清除、书架恢复 5 部，提示文件未改动/进度保留',
      (await multiNotice()).includes('文件未改动') &&
        readStateFrom(multiData).removedBooks.length === 0 &&
        fs.readFileSync(bYuanPath, 'utf8') === bYuanText,
      await multiNotice(),
    );
    await page.locator('[data-testid="settings-close"]').click();
    await waitFor(async () => (await page.locator('[data-testid="settings-modal"]').count()) === 0, {
      label: 'settings closed',
    });

    /* 17c. 阅读进度在移除 / 重新加入后保留 */
    await yuanCard.click();
    await page.waitForSelector('[data-testid="review-app"]', { timeout: 8000 });
    await page.waitForTimeout(500);
    await page.locator('.back-btn').click();
    await page.waitForSelector('[data-testid="shelf-app"]');
    await page.waitForTimeout(400);
    const progressState = readStateFrom(multiData);
    const yuanKey = bookKeyOf(progressState, '远山集');
    const yuanProgress = yuanKey ? JSON.parse(JSON.stringify(progressState.books[yuanKey])) : null;
    check(
      '打开第二书库的《远山集》后生成阅读进度（新 id = 目录名@路径哈希）',
      !!yuanKey && yuanKey !== '远山集' && yuanProgress !== null && typeof yuanProgress.lastOpenedAt === 'number',
      `${yuanKey} | ${JSON.stringify(yuanProgress)}`,
    );
    await yuanCard.locator('[data-testid="remove-book"]').click();
    await page.waitForSelector('[data-testid="remove-confirm-dialog"]', { timeout: 4000 });
    await page.locator('[data-testid="remove-confirm-ok"]').click();
    await waitFor(
      async () =>
        (await page.locator('[data-testid="remove-confirm-dialog"]').count()) === 0 &&
        (await shelfCards.count()) === 4,
      { timeout: 8000, label: 'remove 远山集 again' },
    );
    const stateAfterRemove2 = readStateFrom(multiData);
    check(
      '移除作品不动 state.json 里的阅读进度（books 键与内容原样保留），仅清空指向它的上次审阅',
      !!yuanKey &&
        JSON.stringify(stateAfterRemove2.books[yuanKey]) === JSON.stringify(yuanProgress) &&
        stateAfterRemove2.removedBooks.length === 1 &&
        stateAfterRemove2.lastBookId !== yuanKey,
      `lastBookId=${stateAfterRemove2.lastBookId}`,
    );
    await page.locator('[data-testid="open-settings"]').click();
    await page.waitForSelector('[data-testid="settings-modal"]', { timeout: 4000 });
    await page.locator('[data-testid="restore-book"]').click();
    await waitFor(
      async () =>
        (await page.locator('[data-testid="removed-book-item"]').count()) === 0 &&
        (await shelfCards.count()) === 5,
      { timeout: 8000, label: 'restore 远山集 again' },
    );
    const stateAfterRestore2 = readStateFrom(multiData);
    check(
      '重新加入后阅读进度仍保留（books 进度键内容不变）',
      !!yuanKey &&
        stateAfterRestore2.removedBooks.length === 0 &&
        JSON.stringify(stateAfterRestore2.books[yuanKey]) === JSON.stringify(yuanProgress),
    );
    await page.locator('[data-testid="settings-close"]').click();
    await waitFor(async () => (await page.locator('[data-testid="settings-modal"]').count()) === 0, {
      label: 'settings closed 2',
    });

    /* 17d. 移除书库目录：只从列表移除，不删文件；该目录的移除记录一并清除 */
    await wgFromB.locator('[data-testid="remove-book"]').click();
    await page.waitForSelector('[data-testid="remove-confirm-dialog"]', { timeout: 4000 });
    await page.locator('[data-testid="remove-confirm-ok"]').click();
    await waitFor(
      async () =>
        (await page.locator('[data-testid="remove-confirm-dialog"]').count()) === 0 &&
        (await shelfCards.count()) === 4,
      { timeout: 8000, label: 'remove B 雾港来信' },
    );
    await page.locator('[data-testid="open-settings"]').click();
    await page.waitForSelector('[data-testid="settings-modal"]', { timeout: 4000 });
    await page.waitForTimeout(200);
    check(
      '第二书库移除同名《雾港来信》后：设置显示 B 目录剩《远山集》1 部作品、已移除 1 项',
      (await page.locator(`[data-testid="library-root-item"][data-root="${multiB}"]`).innerText()).includes('1 部作品') &&
        (await page.locator('[data-testid="removed-book-item"]').count()) === 1,
    );
    await page
      .locator(`[data-testid="library-root-item"][data-root="${multiB}"] [data-testid="remove-library-root"]`)
      .click();
    await page.waitForSelector('[data-testid="remove-confirm-dialog"]', { timeout: 4000 });
    const rootConfirmText = await page.locator('[data-testid="remove-confirm-dialog"]').innerText();
    check(
      '移除书库目录：确认框说明只从列表移除、不删文件，并显示目录路径',
      rootConfirmText.includes('移除书库目录？') &&
        rootConfirmText.includes(multiB) &&
        rootConfirmText.includes('不会删除磁盘上的任何文件') &&
        rootConfirmText.includes('移除目录（不删文件）'),
      rootConfirmText.replace(/\n/g, ' / '),
    );
    await page.locator('[data-testid="remove-confirm-cancel"]').click();
    await waitFor(async () => (await page.locator('[data-testid="remove-confirm-dialog"]').count()) === 0, {
      label: 'root remove cancel',
    });
    check(
      '取消移除目录：目录与作品仍在（2 个目录 / 4 部作品）',
      (await page.locator('[data-testid="library-root-item"]').count()) === 2 &&
        (await shelfCards.count()) === 4 &&
        readStateFrom(multiData).removedBooks.length === 1,
    );
    await page
      .locator(`[data-testid="library-root-item"][data-root="${multiB}"] [data-testid="remove-library-root"]`)
      .click();
    await page.waitForSelector('[data-testid="remove-confirm-dialog"]', { timeout: 4000 });
    await page.locator('[data-testid="remove-confirm-ok"]').click();
    await waitFor(
      async () =>
        (await page.locator('[data-testid="remove-confirm-dialog"]').count()) === 0 &&
        (await shelfCards.count()) === 3 &&
        (await page.locator('[data-testid="library-root-item"]').count()) === 1,
      { timeout: 8000, label: 'remove library root B' },
    );
    await waitFor(async () => (await multiNotice()).includes('已从书库列表移除目录'), {
      label: 'remove root notice',
    });
    const rootRemoveNotice = await multiNotice();
    const stateAfterRootRemove = readStateFrom(multiData);
    check(
      '移除第二书库目录：该目录作品从书架隐藏，提示未删除任何文件，state 只保留第一目录并清掉该目录的移除记录',
      rootRemoveNotice.includes(multiB) &&
        rootRemoveNotice.includes('未删除任何文件') &&
        JSON.stringify(stateAfterRootRemove.libraryRoots) === JSON.stringify([path.resolve(multiA)]) &&
        stateAfterRootRemove.removedBooks.length === 0,
      rootRemoveNotice,
    );
    check(
      '移除目录不删磁盘文件：第二书库的章节文件原样保留，重新加入该目录即可再见',
      fs.readFileSync(bYuanPath, 'utf8') === bYuanText && fs.readFileSync(bWgPath, 'utf8') === bWgText,
    );
    await page.locator('[data-testid="settings-close"]').click();
    await waitFor(async () => (await page.locator('[data-testid="settings-modal"]').count()) === 0, {
      label: 'settings closed 3',
    });

    /* 17e. 移除全部目录 → 空状态；再一次添加多个目录恢复 */
    await page.locator('[data-testid="open-settings"]').click();
    await page.waitForSelector('[data-testid="settings-modal"]', { timeout: 4000 });
    await page
      .locator(`[data-testid="library-root-item"][data-root="${multiA}"] [data-testid="remove-library-root"]`)
      .click();
    await page.waitForSelector('[data-testid="remove-confirm-dialog"]', { timeout: 4000 });
    await page.locator('[data-testid="remove-confirm-ok"]').click();
    await waitFor(
      async () =>
        (await page.locator('[data-testid="remove-confirm-dialog"]').count()) === 0 &&
        (await shelfCards.count()) === 0 &&
        (await page.locator('[data-testid="library-root-item"]').count()) === 0,
      { timeout: 8000, label: 'remove last library root' },
    );
    check(
      '移除全部书库目录：书架清空、设置提示还没有书库文件夹、state 为空目录列表且仍视为已初始化，磁盘文件全在',
      (await page.locator('.root-empty').innerText()).includes('还没有添加书库文件夹') &&
        JSON.stringify(readStateFrom(multiData).libraryRoots) === JSON.stringify([]) &&
        readStateFrom(multiData).librariesInitialized === true &&
        fs.existsSync(path.join(multiA, '雾港来信', '第一章 雪夜来信.txt')) &&
        fs.existsSync(path.join(multiA, '南山旧事')) &&
        fs.existsSync(path.join(multiA, '长夜行舟')),
    );
    await page.locator('[data-testid="settings-close"]').click();
    await waitFor(async () => (await page.locator('[data-testid="settings-modal"]').count()) === 0, {
      label: 'settings closed 4',
    });
    await page.waitForSelector('[data-testid="shelf-empty"]', { timeout: 4000 });
    const emptyText = await page.locator('[data-testid="shelf-empty"]').innerText();
    const sidebarText = await page.locator('[data-testid="library-card"]').innerText();
    check(
      '无书库时的空状态：说明可添加多个书库文件夹，侧栏显示“尚未添加书库”，提供“添加书库文件夹”按钮',
      emptyText.includes('还没有添加书库文件夹') &&
        emptyText.includes('已有书架不会被清空') &&
        sidebarText.includes('尚未添加书库') &&
        (await page.locator('[data-testid="empty-add-library"]').count()) === 1,
      sidebarText.replace(/\n/g, ' / '),
    );
    await page.screenshot({ path: path.join(shotDir, '28-移除全部书库-空状态-1500.png') });

    await setDialogPaths([multiA, multiB]);
    await page.locator('[data-testid="empty-add-library"]').click();
    await waitFor(
      async () => (await shelfCards.count()) === 5 && (await multiNotice()).includes('已添加 2 个书库目录'),
      { timeout: 8000, label: 're-add two library roots' },
    );
    const readdNotice = await multiNotice();
    check(
      '从空状态一次添加 2 个书库目录：书架恢复 5 部，提示“已添加 2 个书库目录”，state 记录两个目录（含曾被移除的同名书）',
      readdNotice.includes('书架现有 5 部作品') &&
        JSON.stringify(readStateFrom(multiData).libraryRoots) ===
          JSON.stringify([path.resolve(multiA), path.resolve(multiB)]) &&
        (await page.locator('[data-testid="book-card"][data-book-dir="雾港来信"]').count()) === 2 &&
        (await page.locator('[data-testid="book-card"][data-book-dir="远山集"]').count()) === 1,
      readdNotice,
    );

    await setDialogPaths([multiC, multiA]);
    await page.locator('[data-testid="add-library"]').click();
    await waitFor(
      async () => (await shelfCards.count()) === 6 && (await multiNotice()).includes('已添加书库'),
      { timeout: 8000, label: 'add root C with duplicate A' },
    );
    const addCNotice = await multiNotice();
    check(
      '一次选择“新目录 + 已在书库的目录”：只追加新目录（跳过重复），书架 5 → 6 部',
      addCNotice.includes(`已添加书库：${path.basename(multiC)}`) &&
        addCNotice.includes('书架现有 6 部作品') &&
        JSON.stringify(readStateFrom(multiData).libraryRoots) ===
          JSON.stringify([path.resolve(multiA), path.resolve(multiB), path.resolve(multiC)]) &&
        (await page.locator('[data-testid="book-card"][data-book-dir="白鹭洲"]').count()) === 1,
      addCNotice,
    );

    /* 17f. 重启后多书库、移除记录、同名书都保留 */
    const blzCard = page.locator('[data-testid="book-card"][data-book-dir="白鹭洲"]');
    await blzCard.locator('[data-testid="remove-book"]').click();
    await page.waitForSelector('[data-testid="remove-confirm-dialog"]', { timeout: 4000 });
    await page.locator('[data-testid="remove-confirm-ok"]').click();
    await waitFor(
      async () =>
        (await page.locator('[data-testid="remove-confirm-dialog"]').count()) === 0 &&
        (await shelfCards.count()) === 5,
      { timeout: 8000, label: 'remove 白鹭洲' },
    );
    check(
      '在第三书库移除《白鹭洲》：书架 6 → 5，章节文件仍在',
      fs.existsSync(path.join(cBookDir, '第一章 白鹭.txt')) && readStateFrom(multiData).removedBooks.length === 1,
    );
    await app.close();
    app = null;
    app = await launchApp({ libRoot: multiA, dataDir: multiData });
    page = await app.firstWindow({ timeout: 30000 });
    hookPage(page);
    await page.waitForSelector('[data-testid="shelf-app"]', { timeout: 20000 });
    await page.waitForTimeout(700);
    const restartedState = readStateFrom(multiData);
    check(
      '重启后多书库保留：3 个目录、书架 5 部（已移除的《白鹭洲》仍隐藏），第二书库同名书仍在',
      (await page.locator('[data-testid="book-card"]').count()) === 5 &&
        (await page.locator('[data-testid="sidebar-library-root"]').count()) === 3 &&
        (await page.locator('[data-testid="book-card"][data-book-dir="白鹭洲"]').count()) === 0 &&
        (await page.locator(`[data-testid="book-card"][data-book-root="${multiB}"]`).count()) === 2 &&
        JSON.stringify(restartedState.libraryRoots) ===
          JSON.stringify([path.resolve(multiA), path.resolve(multiB), path.resolve(multiC)]) &&
        restartedState.removedBooks.length === 1 &&
        restartedState.removedBooks[0].path === path.resolve(cBookDir),
      JSON.stringify(restartedState.libraryRoots),
    );
    await page.locator('[data-testid="open-settings"]').click();
    await page.waitForSelector('[data-testid="settings-modal"]', { timeout: 4000 });
    const restartedRemoved = page.locator('[data-testid="removed-book-item"]');
    check(
      '重启后设置弹窗保留 3 个书库目录与已移除的《白鹭洲》，可重新加入',
      (await page.locator('[data-testid="library-root-item"]').count()) === 3 &&
        (await restartedRemoved.count()) === 1 &&
        (await restartedRemoved.first().innerText()).includes('白鹭洲') &&
        (await page.locator('[data-testid="restore-book"]').count()) === 1,
    );
    await page.locator('[data-testid="settings-close"]').click();
    await app.close();
    app = null;
  } finally {
    await app?.close().catch(() => {});
    app = null;
    fs.rmSync(multiA, { recursive: true, force: true });
    fs.rmSync(multiB, { recursive: true, force: true });
    fs.rmSync(multiC, { recursive: true, force: true });
    fs.rmSync(multiData, { recursive: true, force: true });
  }

  /* 17g. 旧版 state.json（单 libraryRoot + 以目录名为键的进度）自动迁移 */
  const legacyLib = fs.mkdtempSync(path.join(os.tmpdir(), 'jiaoyue-legacy-'));
  const legacyAlt = fs.mkdtempSync(path.join(os.tmpdir(), 'jiaoyue-legacyalt-'));
  const legacyData = fs.mkdtempSync(path.join(os.tmpdir(), 'jiaoyue-legacydata-'));
  try {
    fs.cpSync(fixtureDir, legacyLib, { recursive: true });
    fs.mkdirSync(path.join(legacyAlt, '干扰书'), { recursive: true });
    fs.writeFileSync(path.join(legacyAlt, '干扰书', '第一章 干扰.txt'), '第一章 干扰\n\n不应出现。\n', 'utf8');
    fs.writeFileSync(
      path.join(legacyData, 'state.json'),
      JSON.stringify(
        {
          version: 1,
          libraryRoot: legacyLib,
          lastBookId: '雾港来信',
          pageMode: 'flow',
          zoom: 1.1,
          books: {
            雾港来信: {
              read: { '第一章 雪夜来信.txt': true, '第二章 旧钟楼.txt': true },
              lastChapterId: '第二章 旧钟楼.txt',
              lastOpenedAt: 1700000000000,
            },
          },
        },
        null,
        2,
      ),
      'utf8',
    );
    app = await launchApp({ libRoot: legacyAlt, dataDir: legacyData });
    page = await app.firstWindow({ timeout: 30000 });
    hookPage(page);
    await page.waitForSelector('[data-testid="shelf-app"]', { timeout: 20000 });
    await page.waitForTimeout(700);
    const migrated = readStateFrom(legacyData);
    const migratedKey = bookKeyOf(migrated, '雾港来信');
    check(
      '旧版 state.json 迁移：libraryRoot → libraryRoots 数组，librariesInitialized=true 且不再写旧字段',
      JSON.stringify(migrated.libraryRoots) === JSON.stringify([path.resolve(legacyLib)]) &&
        migrated.librariesInitialized === true &&
        migrated.libraryRoot === undefined,
      JSON.stringify({ roots: migrated.libraryRoots, legacyField: migrated.libraryRoot }),
    );
    check(
      '启动参数 JIAOYUE_LIBRARY_ROOT 不会覆盖已初始化的书库，另一目录的书不出现',
      (await page.locator('[data-testid="book-card"]').count()) === 3 &&
        (await page.locator('[data-testid="book-card"][data-book-dir="干扰书"]').count()) === 0,
    );
    check(
      '旧进度键（目录名）迁移到新 id（目录名@路径哈希）：已读/位置/上次打开时间原样保留',
      !!migratedKey &&
        migratedKey.startsWith('雾港来信@') &&
        migrated.books['雾港来信'] === undefined &&
        migrated.books[migratedKey].read['第一章 雪夜来信.txt'] === true &&
        migrated.books[migratedKey].read['第二章 旧钟楼.txt'] === true &&
        migrated.books[migratedKey].lastChapterId === '第二章 旧钟楼.txt' &&
        migrated.books[migratedKey].lastOpenedAt === 1700000000000 &&
        migrated.lastBookId === migratedKey &&
        migrated.pageMode === 'flow' &&
        migrated.zoom === 1.1,
      `${migratedKey} / lastBookId=${migrated.lastBookId} / pageMode=${migrated.pageMode}`,
    );
    const legacyStats = (await page.locator('.stat b').allInnerTexts()).map((text) => text.trim());
    check(
      '迁移后书架统计已读 = 2，不丢进度',
      legacyStats[0] === '3' && legacyStats[2] === '2',
      legacyStats.join(','),
    );
    const legacyCard = page.locator('[data-testid="book-card"][data-book-dir="雾港来信"]');
    const legacyProgressText = (
      await legacyCard.locator('.bp-row').innerText()
    ).replace(/\s+/g, ' ');
    const legacyPill = await legacyCard.locator('.pill-now').innerText();
    check(
      '迁移后书卡：已读 2 / 5 章，并高亮“上次读到 · 第二章 旧钟楼”',
      /已读\s*2\s*\/\s*5/.test(legacyProgressText) && legacyPill.includes('第二章 旧钟楼'),
      `${legacyProgressText} | ${legacyPill}`,
    );
    await legacyCard.click();
    await page.waitForSelector('[data-testid="review-app"]', { timeout: 8000 });
    await page.waitForTimeout(600);
    const legacyActive = await page
      .locator('[data-testid="chapter-item"][data-active="true"]')
      .getAttribute('data-chapter-id')
      .catch(() => null);
    const legacyReadCount = await page.locator('[data-testid="chapter-item"][data-read="true"]').count();
    check(
      '打开旧进度作品：续读章节为上次的第二章，已读标记保留 2 章',
      legacyActive === '第二章 旧钟楼.txt' && legacyReadCount === 2,
      `active=${legacyActive} read=${legacyReadCount}`,
    );
    await app.close();
    app = null;
  } finally {
    await app?.close().catch(() => {});
    app = null;
    fs.rmSync(legacyLib, { recursive: true, force: true });
    fs.rmSync(legacyAlt, { recursive: true, force: true });
    fs.rmSync(legacyData, { recursive: true, force: true });
  }

  /* ---------- 18. 书架按添加时间先后排序 ---------- */
  const orderLib = fs.mkdtempSync(path.join(os.tmpdir(), 'jiaoyue-order-'));
  const orderData = fs.mkdtempSync(path.join(os.tmpdir(), 'jiaoyue-orderdata-'));
  try {
    const mkOrderBook = (name) => {
      fs.mkdirSync(path.join(orderLib, name), { recursive: true });
      fs.writeFileSync(
        path.join(orderLib, name, '第一章 开端.txt'),
        `第一章 开端\n\n${name} 的正文。\n`,
        'utf8',
      );
    };
    const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    // 故意让“创建顺序”与“按书名排序”不一致：先建《乙书》，再建《甲书》，最后建《丙书》
    mkOrderBook('乙书');
    await pause(40);
    mkOrderBook('甲书');
    await pause(40);
    mkOrderBook('丙书');

    app = await launchApp({ libRoot: orderLib, dataDir: orderData });
    page = await app.firstWindow({ timeout: 30000 });
    hookPage(page);
    await page.waitForSelector('[data-testid="shelf-app"]', { timeout: 20000 });
    await page.waitForTimeout(700);
    const shelfTitles = async () => page.locator('.book-card .book-title').allInnerTexts();
    check(
      '书架按加入时间先后排序：已有作品按目录创建先后（乙、甲、丙），不按书名重排',
      JSON.stringify(await shelfTitles()) === JSON.stringify(['乙书', '甲书', '丙书']),
      (await shelfTitles()).join(' / '),
    );
    const orderState0 = JSON.parse(fs.readFileSync(path.join(orderData, 'state.json'), 'utf8'));
    const addedKeys0 = Object.keys(orderState0.bookAddedAt ?? {});
    check(
      'state.json.bookAddedAt 记录每本书首次加入书架的时间戳（按作品目录绝对路径）',
      addedKeys0.length === 3 &&
        addedKeys0.includes(path.resolve(orderLib, '乙书')) &&
        addedKeys0.includes(path.resolve(orderLib, '甲书')) &&
        addedKeys0.includes(path.resolve(orderLib, '丙书')) &&
        addedKeys0.every(
          (key) => typeof orderState0.bookAddedAt[key] === 'number' && orderState0.bookAddedAt[key] > 0,
        ),
      JSON.stringify(orderState0.bookAddedAt),
    );

    // 运行时往书库新放一本《丁书》（按书名应排最前），应追加在书架末尾
    mkOrderBook('丁书');
    await waitFor(async () => (await shelfTitles()).length === 4, { timeout: 8000, label: 'watcher adds 丁书' });
    check(
      '新加入书库的《丁书》排在书架最后（不按书名插到最前）',
      JSON.stringify(await shelfTitles()) === JSON.stringify(['乙书', '甲书', '丙书', '丁书']),
      (await shelfTitles()).join(' / '),
    );
    const orderState1 = JSON.parse(fs.readFileSync(path.join(orderData, 'state.json'), 'utf8'));
    const addedAtFirst = orderState1.bookAddedAt[path.resolve(orderLib, '乙书')];
    const addedAtDing = orderState1.bookAddedAt[path.resolve(orderLib, '丁书')];
    check(
      '新书的时间戳晚于原有作品，已有作品的时间戳保持不变',
      addedAtDing > addedAtFirst &&
        orderState1.bookAddedAt[path.resolve(orderLib, '甲书')] === addedAtFirst &&
        orderState1.bookAddedAt[path.resolve(orderLib, '丙书')] === addedAtFirst,
      `${addedAtFirst} -> ${addedAtDing}`,
    );
    await page.screenshot({ path: path.join(shotDir, '29-书架-按添加时间排序-1500.png') });

    // 改书名不改加入顺序
    const yiCard = page.locator('[data-testid="book-card"][data-book-dir="乙书"]');
    await yiCard.locator('[data-testid="rename-book"]').click();
    await page.waitForSelector('[data-testid="rename-dialog"]', { timeout: 4000 });
    await page.locator('[data-testid="rename-input"]').fill('书山有路');
    await page.locator('[data-testid="rename-save"]').click();
    await waitFor(
      async () =>
        (await page.locator('[data-testid="rename-dialog"]').count()) === 0 &&
        (await yiCard.locator('.book-title').innerText()) === '书山有路',
      { timeout: 6000, label: 'rename 乙书 to 书山有路' },
    );
    check(
      '改书名后位置不变（仍排第一），排序只看加入时间',
      JSON.stringify(await shelfTitles()) === JSON.stringify(['书山有路', '甲书', '丙书', '丁书']),
      (await shelfTitles()).join(' / '),
    );

    // 移除后重新加入：回到原来的位置（保留首次加入时间）
    const jiaCard = page.locator('[data-testid="book-card"][data-book-dir="甲书"]');
    await jiaCard.locator('[data-testid="remove-book"]').click();
    await page.waitForSelector('[data-testid="remove-confirm-dialog"]', { timeout: 4000 });
    await page.locator('[data-testid="remove-confirm-ok"]').click();
    await waitFor(
      async () =>
        (await page.locator('[data-testid="remove-confirm-dialog"]').count()) === 0 &&
        (await shelfTitles()).length === 3,
      { timeout: 8000, label: 'remove 甲书' },
    );
    check(
      '移除《甲书》后书架剩三本，顺序不变',
      JSON.stringify(await shelfTitles()) === JSON.stringify(['书山有路', '丙书', '丁书']),
      (await shelfTitles()).join(' / '),
    );
    await page.locator('[data-testid="open-settings"]').click();
    await page.waitForSelector('[data-testid="settings-modal"]', { timeout: 4000 });
    await page.locator('[data-testid="restore-book"]').click();
    await waitFor(
      async () =>
        (await page.locator('[data-testid="removed-book-item"]').count()) === 0 &&
        (await shelfTitles()).length === 4,
      { timeout: 8000, label: 'restore 甲书' },
    );
    check(
      '重新加入《甲书》后回到原来的位置（保留首次加入时间）',
      JSON.stringify(await shelfTitles()) === JSON.stringify(['书山有路', '甲书', '丙书', '丁书']),
      (await shelfTitles()).join(' / '),
    );
    await page.locator('[data-testid="settings-close"]').click();
    await waitFor(async () => (await page.locator('[data-testid="settings-modal"]').count()) === 0, {
      label: 'order settings closed',
    });

    await app.close();
    app = null;
    app = await launchApp({ libRoot: orderLib, dataDir: orderData });
    page = await app.firstWindow({ timeout: 30000 });
    hookPage(page);
    await page.waitForSelector('[data-testid="shelf-app"]', { timeout: 20000 });
    await page.waitForTimeout(700);
    check(
      '重启后按添加时间排序保持不变',
      JSON.stringify(await shelfTitles()) === JSON.stringify(['书山有路', '甲书', '丙书', '丁书']),
      (await shelfTitles()).join(' / '),
    );
    await app.close();
    app = null;
  } finally {
    await app?.close().catch(() => {});
    app = null;
    fs.rmSync(orderLib, { recursive: true, force: true });
    fs.rmSync(orderData, { recursive: true, force: true });
  }

  check('渲染进程无未捕获异常', pageErrors.length === 0, pageErrors.join(' | '));
  check('控制台无 error 日志', consoleErrors.length === 0, consoleErrors.join(' | '));
} catch (error) {
  check('测试流程未中断', false, error instanceof Error ? error.message : String(error));
  console.error(error);
  try {
    await app?.close();
  } catch {
    // ignore
  }
} finally {
  fs.rmSync(libDir, { recursive: true, force: true });
  fs.rmSync(userDataDir, { recursive: true, force: true });
}

const passed = results.filter((item) => item.ok).length;
console.log(`\n=== ${passed} / ${results.length} 项通过 ===`);
if (passed !== results.length) process.exit(1);
