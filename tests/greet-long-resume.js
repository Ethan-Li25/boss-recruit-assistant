// 现场反馈回归：长简历只读到三四百字就交给模型（截图里 46 岁、10 年经验的候选人只读到 308/365 字）。
// 两个原因：
//   ① 读取等待条件太松——文本短暂稳定（两次轮询之间没变化）就被当成加载完成，而正文还在分批渲染；
//   ② 补全用的滚动容器识别太窄——只认 overflow:auto|scroll，撞上 BOSS 的自定义滚动就一个候选都找不到，
//      于是根本没有滚动过，只拿到首屏。
// 本用例模拟：正文分 4 批渲染、滚动容器 overflow:hidden 且只响应 wheel 事件。
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright-core');
const { executablePath } = require('./browser.js');

const SECTIONS = [
  '个人优势：十多年财务与预算管理经验，擅长全面预算、报表体系搭建与成本管控。',
  '工作经历',
  '1. 某某集团公司 财务总监：统筹全面预算、资金计划与财务团队管理。',
  '2. 某某实业有限公司 财务经理：负责报表体系、成本核算与分析。',
  '3. 某某制造有限公司 会计主管：负责应收应付与税务申报。',
  '项目经历',
  '1. 集团全面预算体系建设：担任负责人，搭建预算模型与滚动预测机制。',
  '2. 财务共享中心上线：负责流程梳理与系统切换。',
  '教育经历',
  '某财经学院 会计学 本科'
];

(async () => {
  const browser = await chromium.launch({ executablePath: executablePath(), headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 760 } });
  const consoleIssues = [];
  page.on('console', (message) => { if (['warning', 'error'].includes(message.type())) consoleIssues.push(`${message.type()}: ${message.text()}`); });
  // 滚动容器：故意不给 overflow:auto/scroll，模拟 BOSS 的自定义滚动。
  await page.setContent(`<!doctype html><html><head><meta charset="utf-8"><title>长简历完整读取测试</title><style>
    body{margin:0;font:14px Arial;background:#f4f7fa}.route{height:50px;padding:15px;background:white}
    .candidate-card-wrap{margin:30px;width:300px;padding:24px;background:white}
    .mask{display:none;position:fixed;inset:0;background:#0008}
    .resume-detail{display:none;position:fixed;left:220px;top:20px;width:760px;height:650px;padding:35px;background:white}
    .profile-close{display:none;position:fixed;right:28px;top:18px;width:38px;height:38px;border:0;border-radius:50%;font-size:24px}
    .greet{position:absolute;right:24px;top:70px;padding:10px 40px}
    .pane{height:420px;overflow:hidden;position:relative}
    .inner{position:absolute;top:0;left:0;right:0}
    .copy{line-height:1.9;white-space:pre-wrap}
  </style></head><body>
    <div class="route">推荐牛人</div>
    <div class="candidate-card-wrap"><div class="name">苗女士</div><div>财务总监，十年以上，本科，离职-随时到岗</div></div>
    <div class="mask"></div>
    <section class="resume-detail"><div class="geek-name">苗女士</div>
      <div class="pane"><div class="inner"><div class="copy">加载中…</div></div></div>
      <button class="greet">打招呼</button>
    </section>
    <button class="profile-close" title="关闭">×</button>
  </body></html>`);

  await page.evaluate((sections) => {
    window.__events = [];
    window.__modelText = '';
    const parts = [...document.querySelectorAll('.mask,.resume-detail,.profile-close')];
    const pane = document.querySelector('.pane');
    const inner = document.querySelector('.inner');
    let rendered = 0;
    window.__renderedSections = 0;
    // 只渲染「已进入视口」的批次：不动滚动条就永远只有首屏内容，
    // 必须真的滚动（wheel）过才会加载后面的章节——这正是现场的读不全场景。
    const renderVisible = () => {
      const top = inner.getBoundingClientRect().top - pane.getBoundingClientRect().top;
      const scrolled = Math.max(0, -top);
      const wanted = Math.min(sections.length, Math.max(3, Math.floor(scrolled / 120) + 3));
      if (wanted <= rendered) return;
      rendered = wanted;
      window.__renderedSections = wanted;
      document.querySelector('.copy').textContent = sections.slice(0, wanted).join('\n');
    };
    window.__renderNext = () => { rendered = 0; renderVisible(); };
    pane.addEventListener('wheel', event => {
      const currentTop = parseFloat(inner.style.top || '0');
      inner.style.top = `${currentTop - event.deltaY * 2}px`;
      setTimeout(renderVisible, 60);
    });
    document.querySelector('.candidate-card-wrap').addEventListener('click', () => {
      inner.style.top = '0px'; rendered = 0; renderVisible();
      document.querySelector('.geek-name').textContent = '苗女士';
      document.querySelector('.greet').textContent = '打招呼';
      parts.forEach((el) => { el.style.display = 'block'; el.style.opacity = '1'; el.style.pointerEvents = ''; el.removeAttribute('aria-hidden'); });
    });
    document.querySelector('.greet').addEventListener('click', () => { document.querySelector('.greet').textContent = '继续沟通'; });
    document.querySelector('.profile-close').addEventListener('click', () => parts.forEach((el) => { el.style.display = 'none'; }));
    window.chrome = {
      runtime: {
        sendMessage: async (message) => {
          window.__events.push(message);
          if (message.type === 'MODEL_DECISION') {
            window.__modelText = message.data.candidateText;
            return { ok: true, data: { jobId: 'job-1', score: 80, action: 'invite', reason: '经验匹配', reply: '', requestResume: false } };
          }
          return { ok: true };
        },
        onMessage: { addListener(listener) { window.__recruitmentListener = listener; } }
      },
      storage: { local: { get: async () => ({}), set: async () => {} } }
    };
  }, SECTIONS);
  await page.addScriptTag({ path: path.resolve('lib/constants.js') });
  await page.addScriptTag({ path: path.resolve('content/greet.js') });
  await page.addScriptTag({ path: path.resolve('content/reply.js') });
  await page.addScriptTag({ path: path.resolve('content/recruitment.js') });
  await page.evaluate(() => window.__recruitmentListener({ type: 'START_RECRUITMENT', data: {
    mode: 'greet', position: { id: 'job-1', name: '财务总监', jd: '全面预算、财务管理' }, threshold: 60, batchLimit: 1
  } }, {}, () => {}));

  await page.waitForFunction(() => window.__events.some((event) => event.type === 'WORKFLOW_COMPLETE'), null, { timeout: 120000 });
  const result = await page.evaluate(() => ({
    renderedSections: window.__renderedSections,
    sent: window.__modelText,
    readLogs: window.__events.filter((event) => event.type === 'LOG' && /已读取简历正文/.test(event.data?.message || '')).map((event) => event.data.message),
    workflowError: window.__events.some((event) => event.type === 'WORKFLOW_ERROR'),
    completed: window.__events.find((event) => event.type === 'WORKFLOW_COMPLETE')?.data
  }));
  assert.equal(result.workflowError, false);
  assert.ok(result.renderedSections >= 4, `必须真的滚动过才能加载尾部章节，实际只渲染了 ${result.renderedSections} 节`);
  assert.ok(result.sent.includes('苗女士') || result.sent.includes('个人优势'), '读到的应是本人简历');
  assert.ok(result.sent.includes('教育经历'), `教育经历属于尾部章节，未读到说明只读了首屏：${result.sent.slice(0, 60)}`);
  assert.ok(result.sent.includes('某财经学院'), '必须读到简历最后的教育背景');
  assert.ok(result.sent.includes('全面预算体系建设'), '必须读到项目经历');
  assert.ok(result.sent.length > 200, `读到的内容明显偏少：${result.sent.length} 字`);
  assert.ok(result.readLogs[0]?.includes('教育经历'), `日志应列出识别到的章节，便于核对是否读全：${result.readLogs[0]}`);
  assert.equal(result.completed.actedCount, 1);
  assert.deepEqual(consoleIssues, []);
  console.log(JSON.stringify({ renderedSections: result.renderedSections, sentChars: result.sent.length, log: result.readLogs[0] }));
  await browser.close();
})().catch((error) => { console.error(error); process.exitCode = 1; });