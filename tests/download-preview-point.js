// 回归用例：预览弹层下载图标坐标定位（download.js 的 previewDownloadPoints / pickDownloadPoint）。
// 场景取自 2026-10-23 现场：弹层图标不在可访问 DOM 里，旧逻辑按「弹层 right-40/top+26」硬猜，
// 会点到空白或其它图标（本次现场点到了没有反应的位置，40 秒无下载记录）。
// 这里构造「下载图标不在 right-40、而 right-40 处是关闭按钮」的坑位，断言能选中真正的下载图标。
const path = require('node:path');
const fs = require('node:fs');
const { chromium } = require('playwright-core');
const { executablePath } = require('./browser');

const projectRoot = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(projectRoot, 'content/download.js'), 'utf8');
const start = source.indexOf('const TOOLBAR_LABELS');
// 注意：不能用 'function previewDownloadPoint'（会先命中 previewDownloadPoints）
const end = source.indexOf('function previewDownloadPoint()');
if (start < 0 || end < 0) { console.error('FAIL: 无法从源码截取坐标定位函数'); process.exit(1); }
const fnSource = source.slice(start, end);

const pageHtml = `<!doctype html><html><body style="margin:0">
  <div id="popup" style="position:fixed;left:0;top:0;width:1200px;height:800px;background:#fff">
    <div id="toolbar" style="display:flex;gap:16px;position:absolute;top:6px;right:20px;align-items:center">
      <button id="btn-full" style="width:52px;height:26px">全屏</button>
      <button id="btn-print" style="width:52px;height:26px">打印</button>
      <!-- 下载图标：无文本，只有 class/aria-label；故意不放在弹层 right-40 处 -->
      <i id="icon-download" class="iconfont icon-download" aria-label="下载" style="display:inline-block;width:24px;height:24px;background:#333"></i>
      <!-- 关闭按钮：正好落在旧逻辑的 right-40 位置 -->
      <button id="btn-close" style="width:28px;height:26px">关闭</button>
    </div>
    <div style="position:absolute;top:60px;left:0;width:100%;height:700px">简历预览区</div>
  </div>
  <script>
    // 占位：确保 elementFromPoint 命中的是可见元素
  </script>
</body></html>`;

(async () => {
  const browser = await chromium.launch({ executablePath: executablePath(), headless: true });
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  await page.setContent(pageHtml);
  await page.waitForTimeout(200);
  const result = await page.evaluate(`(function(){
    ${fnSource}
    // 用例内替换依赖：直接把弹层当作已识别的预览容器
    function findPreviewContainer(){ return document.getElementById('popup'); }
    function isVisible(el){ if(!el) return false; const r = el.getBoundingClientRect(); return r.width>0 && r.height>0; }
    const points = previewDownloadPoints();
    const pick = pickDownloadPoint(points);
    const icon = document.getElementById('icon-download').getBoundingClientRect();
    const close = document.getElementById('btn-close').getBoundingClientRect();
    return {
      pointCount: points.length,
      chosen: pick ? {x:pick.chosen.x, y:pick.chosen.y, why:pick.chosen.why, label:pointLabel(pick.chosen.info)} : null,
      alternates: pick ? pick.alternates.length : 0,
      iconCenter: {x: Math.round(icon.left + icon.width/2), y: Math.round(icon.top + icon.height/2)},
      oldGuess: {x: Math.round(document.getElementById('popup').getBoundingClientRect().right - 40), y: 26},
      oldGuessHitsClose: (function(){
        const r = document.getElementById('popup').getBoundingClientRect();
        const el = document.elementFromPoint(Math.round(r.right-40), 26);
        return !!el && el.id === 'btn-close';
      })()
    };
  })()`);
  console.log(JSON.stringify(result, null, 1));
  const ok = !!result.chosen && Math.abs(result.chosen.x - result.iconCenter.x) <= 6 &&
    Math.abs(result.chosen.y - result.iconCenter.y) <= 6 &&
    result.oldGuessHitsClose === true; // 同时确认旧逻辑的猜测点确实会点错（坑位成立）
  console.log(ok
    ? 'PASS: 选中真正下载图标（旧 right-40 猜测点会误点到关闭按钮，已规避）'
    : 'FAIL: 未选中下载图标或坑位未复现');

  // 场景二：下载图标连 aria-label 都没有（纯图标，最贴近现场 canvas 弹层）
  // 此时只能靠「打印按钮右侧相邻位」推导，断言仍能落在图标上。
  const result2 = await page.evaluate(`(function(){
    ${fnSource}
    document.getElementById('icon-download').removeAttribute('aria-label');
    document.getElementById('icon-download').className = '';
    function findPreviewContainer(){ return document.getElementById('popup'); }
    function isVisible(el){ if(!el) return false; const r = el.getBoundingClientRect(); return r.width>0 && r.height>0; }
    const pick = pickDownloadPoint(previewDownloadPoints());
    const icon = document.getElementById('icon-download').getBoundingClientRect();
    return {
      chosen: pick ? {x:pick.chosen.x, y:pick.chosen.y, why:pick.chosen.why, label:pointLabel(pick.chosen.info)} : null,
      iconCenter: {x: Math.round(icon.left + icon.width/2), y: Math.round(icon.top + icon.height/2)}
    };
  })()`);
  console.log('场景二:', JSON.stringify(result2));
  const ok2 = !!result2.chosen && Math.abs(result2.chosen.x - result2.iconCenter.x) <= 12 &&
    Math.abs(result2.chosen.y - result2.iconCenter.y) <= 12;
  console.log(ok2 ? 'PASS: 无标注纯图标也能通过相邻位定位' : 'FAIL: 纯图标场景未落到下载图标');

  // 场景三（本次现场复现）：findPreviewDownloadButton 把弹层右上角「关闭 X」当成了下载按钮，
  // 传入 domPoint = 关闭按钮中心。断言统一打分后仍选中真正的下载图标，而不是关闭按钮。
  const result3 = await page.evaluate(`(function(){
    ${fnSource}
    function findPreviewContainer(){ return document.getElementById('popup'); }
    function isVisible(el){ if(!el) return false; const r = el.getBoundingClientRect(); return r.width>0 && r.height>0; }
    const closeEl = document.getElementById('btn-close');
    const closeRect = closeEl.getBoundingClientRect();
    const domPoint = {x: Math.round(closeRect.left + closeRect.width/2), y: Math.round(closeRect.top + closeRect.height/2), why:'DOM 定位到的下载按钮'};
    const pick = pickDownloadPoint([domPoint, ...previewDownloadPoints()]);
    const icon = document.getElementById('icon-download').getBoundingClientRect();
    const close = closeEl.getBoundingClientRect();
    const inRect = (p, r) => p.x >= r.left && p.x <= r.right && p.y >= r.top && p.y <= r.bottom;
    return {
      chosen: pick ? {x:pick.chosen.x, y:pick.chosen.y, score:pick.chosen.score, why:pick.chosen.why, label:pointLabel(pick.chosen.info)} : null,
      altCount: pick ? pick.alternates.length : 0,
      hitIcon: pick ? inRect({x:pick.chosen.x,y:pick.chosen.y}, icon) : false,
      hitClose: pick ? inRect({x:pick.chosen.x,y:pick.chosen.y}, close) : false
    };
  })()`);
  console.log('场景三:', JSON.stringify(result3));
  const ok3 = !!result3.chosen && result3.hitIcon === true && result3.hitClose === false;
  console.log(ok3 ? 'PASS: DOM 误给关闭按钮时仍选中下载图标（不再误点关闭）' : 'FAIL: 仍可能点到关闭按钮');

  // 场景四（本次现场截图）：工具栏只有三个无文案 SVG 图标「新窗口 / 打印 / 下载」，
  // 身份只能从 <use href="#icon-print|#icon-download"> 判断。
  // 断言：绝不选中打印图标（误点会把工作流卡在打印预览里）。
  await page.setContent(`<!doctype html><html><body style="margin:0">
    <div id="popup2" style="position:fixed;left:0;top:0;width:1200px;height:800px;background:#fff">
      <div id="toolbar2" style="display:flex;gap:14px;position:absolute;top:8px;right:22px">
        <span class="icon-wrap" style="width:22px;height:22px"><svg width="18" height="18"><use href="#icon-open-new"></use></svg></span>
        <span class="icon-wrap" style="width:22px;height:22px"><svg width="18" height="18"><use href="#icon-print"></use></svg></span>
        <span class="icon-wrap" style="width:22px;height:22px"><svg width="18" height="18"><use href="#icon-download"></use></svg></span>
      </div>
    </div>
  </body></html>`);
  await page.waitForTimeout(200);
  const result4 = await page.evaluate(`(function(){
    ${fnSource}
    function findPreviewContainer(){ return document.getElementById('popup2'); }
    function isVisible(el){ if(!el) return false; const r = el.getBoundingClientRect(); return r.width>0 && r.height>0; }
    const pick = pickDownloadPoint(previewDownloadPoints());
    const rects = [...document.querySelectorAll('#toolbar2 .icon-wrap')].map(el => {
      const r = el.getBoundingClientRect();
      return {href: el.querySelector('use').getAttribute('href'), left:r.left, right:r.right, top:r.top, bottom:r.bottom};
    });
    const hit = pick ? rects.find(r => pick.chosen.x >= r.left - 2 && pick.chosen.x <= r.right + 2 && pick.chosen.y >= r.top - 2 && pick.chosen.y <= r.bottom + 2) : null;
    return {chosen: pick ? {x:pick.chosen.x, y:pick.chosen.y, score:pick.chosen.score, label:pointLabel(pick.chosen.info)} : null, hitIcon: hit ? hit.href : null};
  })()`);
  console.log('场景四:', JSON.stringify(result4));
  const ok4 = result4.hitIcon === '#icon-download';
  console.log(ok4 ? 'PASS: 纯 SVG 图标下按 use href 命中下载图标（不会点成打印）' : 'FAIL: 命中了非下载图标');

  await browser.close();
  process.exit(ok && ok2 && ok3 && ok4 ? 0 : 1);
})().catch(e => { console.error('ERROR:', e.message); process.exit(1); });
