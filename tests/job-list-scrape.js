// 回归用例：岗位同步抓取（scrapeJobListInPage）。
// 复刻 2026-10-23 现场故障的页面结构（外层容器首行「全部」+ 嵌套 iframe +
// 独立薪资行），同时覆盖旧版「薪资与城市同行」格式，确认两种结构都能抓全字段。
const path = require('node:path');
const fs = require('node:fs');
const { chromium } = require('playwright-core');
const { executablePath } = require('./browser');

const projectRoot = path.resolve(__dirname, '..');

// 从 download.js 源码里截取 scrapeJobListInPage 函数体做独立验证
const source = fs.readFileSync(path.join(projectRoot, 'content/download.js'), 'utf8');
const start = source.indexOf('function scrapeJobListInPage');
const end = source.indexOf('// ==================== 工作流控制');
if (start < 0 || end < 0) { console.error('FAIL: 无法从源码截取函数'); process.exit(1); }
const fnSource = source.slice(start, end);

const innerHtml = `<!doctype html><html><body>
  <div class="tabs">全部 开放中 待开放 已关闭</div>
  <!-- 现场卡片（截图 2）：岗位名 + 急徽标 + 统计列 + 竖线分栏信息行；
       埋入「竞」碎片词复现「工作地点=竞」的误抓 -->
  <div class="job-card">
    <div class="job-name">新媒体运营 <span class="badge">急</span></div>
    <div class="job-metrics"><span>373</span><span>159</span><span>2</span></div>
    <div class="job-metrics-label">看过我</div>
    <div class="job-metrics-label">沟通过</div>
    <div class="job-metrics-label">感兴趣</div>
    <div class="job-hint">竞</div>
    <div class="job-info">西安 | 3-5年 | 本科 | 5-6K | 全职</div>
    <div class="job-status">开放中</div>
    <div class="job-actions">编辑 关闭</div>
  </div>
  <div class="job-card">
    <div class="job-name">财务总监/VP</div>
    <div class="job-hint">竞</div>
    <div class="job-info">西安 | 5-10年 | 本科 | 5-7K | 全职</div>
    <div class="job-status">开放中</div>
    <div class="job-stats">看过我 137</div>
  </div>
  <!-- 旧版结构：薪资独立行 -->
  <div class="job-card">
    <div class="job-name">售前技术支持</div>
    <div class="job-info">杭州 3-5年 本科</div>
    <div class="job-salary">15-25K</div>
    <div class="job-status">开放中</div>
    <div class="job-stats">看过我 12</div>
  </div>
  <!-- 旧版结构：薪资与信息同行 -->
  <div class="job-card">
    <div class="job-name">测试工程师</div>
    <div class="job-info">上海 1-3年 大专 10-15K</div>
    <div class="job-status">开放中</div>
    <div class="job-stats">已看过 3</div>
  </div>
</body></html>`;

const outerHtml = `<!doctype html><html><body>
  <div class="wrap">全部 开放中
    <iframe id="f" srcdoc=""></iframe>
  </div>
  <script>
    // 复刻现场：job_v2 帧内再嵌一个 srcdoc 子帧承载真实岗位列表
    const doc = document.getElementById('f').contentDocument;
    doc.open(); doc.write(${JSON.stringify(innerHtml)}); doc.close();
  </script>
</body></html>`;

(async () => {
  const browser = await chromium.launch({ executablePath: executablePath(), headless: true });
  const page = await browser.newPage();
  await page.setContent(outerHtml);
  await page.waitForTimeout(300);
  const result = await page.evaluate(`(function(){ ${fnSource} return scrapeJobListInPage(); })()`);
  console.log('diag:', result.diag);
  console.log('jobs:', JSON.stringify(result.jobs, null, 1));
  const names = result.jobs.map(j => j.name);
  const byName = name => result.jobs.find(j => j.name === name);
  const xian = byName('新媒体运营');
  const cfo = byName('财务总监/VP');
  const preSales = byName('售前技术支持');
  const qa = byName('测试工程师');
  const checks = {
    count: names.length,
    xian: xian && [xian.location, xian.minYears, xian.degree, xian.salary].join('/'),
    cfo: cfo && [cfo.location, cfo.minYears, cfo.degree, cfo.salary].join('/'),
    preSales: preSales && [preSales.location, preSales.minYears, preSales.degree, preSales.salary].join('/'),
    qa: qa && [qa.location, qa.minYears, qa.degree, qa.salary].join('/')
  };
  const ok = checks.count === 4 &&
    checks.xian === '西安/3/本科/5-6K' &&
    checks.cfo === '西安/5/本科/5-7K' &&
    checks.preSales === '杭州/3/本科/15-25K' &&
    checks.qa === '上海/1/大专/10-15K';
  console.log('checks:', JSON.stringify(checks));
  console.log(ok ? 'PASS: 四种卡片结构（竖线分栏/旧版同行/独立薪资行/急徽标）字段均正确' : 'FAIL: 岗位数量或字段不符');
  await browser.close();
  process.exit(ok ? 0 : 1);
})().catch(e => { console.error('ERROR:', e.message); process.exit(1); });
