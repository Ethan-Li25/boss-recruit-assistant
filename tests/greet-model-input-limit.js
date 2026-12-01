// 现场反馈回归：模型请求 73 秒仍超时。输入体积的大头不是简历，而是「全部已保存岗位的完整 JD」
// （后台最多接受 30 个岗位）。必须在本地按关键词重合度预筛，只把最可能匹配的若干个交给模型，
// 否则岗位一多，模型既慢又更容易超时。
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright-core');
const { executablePath } = require('./browser.js');

const RESUME = '个人优势：品牌新媒体运营负责人，四年抖音与小红书账号运营经验。工作经历：某文旅集团新媒体运营主管，负责账号矩阵搭建与内容生产。教育经历：西北大学新闻学本科。求职期望：新媒体运营岗位。';
const JOBS = [
  '会计主管', '仓储管理员', '设备维修工', '车间操作员', '物业保安', '外卖骑手',
  '新媒体运营', '短视频编导', '电商客服', '门店店长', '人事专员', '行政前台'
].map((name, index) => ({ id: `job-${index}`, name, jd: `${name}岗位，负责相关工作，要求本科及以上学历，有相关经验优先。` }));

(async () => {
  const browser = await chromium.launch({ executablePath: executablePath(), headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 760 } });
  const consoleIssues = [];
  page.on('console', (message) => { if (['warning', 'error'].includes(message.type())) consoleIssues.push(`${message.type()}: ${message.text()}`); });
  await page.setContent(`<!doctype html><html><head><meta charset="utf-8"><title>模型输入岗位预筛测试</title><style>
    body{margin:0;font:14px Arial;background:#f4f7fa}.route{height:50px;padding:15px;background:white}.candidate-card-wrap{margin:30px;width:300px;padding:24px;background:white}.mask{display:none;position:fixed;inset:0;background:#0008}.resume-detail{display:none;position:fixed;left:220px;top:20px;width:760px;height:650px;padding:35px;background:white;overflow:auto}.profile-close{display:none;position:fixed;right:28px;top:18px;width:38px;height:38px;border:0;border-radius:50%;font-size:24px}.greet{position:absolute;right:24px;top:70px;padding:10px 40px}.copy{line-height:1.8;white-space:pre-wrap}
  </style></head><body>
    <div class="route">推荐牛人</div>
    <div class="candidate-card-wrap"><div class="name">王敏</div><div>新媒体运营，四年账号运营经验</div></div>
    <div class="mask"></div>
    <section class="resume-detail"><div class="geek-name">王敏</div><div class="copy">加载中…</div><button class="greet">打招呼</button></section>
    <button class="profile-close" title="关闭">×</button>
  </body></html>`);

  await page.evaluate((resume) => {
    window.__events = [];
    window.__modelJobs = [];
    const parts = [...document.querySelectorAll('.mask,.resume-detail,.profile-close')];
    document.querySelector('.candidate-card-wrap').addEventListener('click', () => {
      document.querySelector('.copy').textContent = resume;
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
            window.__modelJobs.push(message.data.jobs.map(job => job.name));
            return { ok: true, data: { jobId: message.data.jobs[0]?.id || 'job-6', score: 82, action: 'invite', reason: '经验匹配', reply: '', requestResume: false } };
          }
          return { ok: true };
        },
        onMessage: { addListener(listener) { window.__recruitmentListener = listener; } }
      },
      storage: { local: { get: async () => ({}), set: async () => {} } }
    };
  }, RESUME);
  await page.addScriptTag({ path: path.resolve('lib/constants.js') });
  await page.addScriptTag({ path: path.resolve('content/greet.js') });
  await page.addScriptTag({ path: path.resolve('content/reply.js') });
  await page.addScriptTag({ path: path.resolve('content/recruitment.js') });
  await page.evaluate((jobs) => window.__recruitmentListener({ type: 'START_RECRUITMENT', data: {
    mode: 'greet', positions: jobs, threshold: 60, batchLimit: 1
  } }, {}, () => {}), JOBS);

  await page.waitForFunction(() => window.__events.some((event) => event.type === 'WORKFLOW_COMPLETE'), null, { timeout: 120000 });
  const result = await page.evaluate(() => ({
    sent: window.__modelJobs[0] || [],
    logs: window.__events.filter((event) => event.type === 'LOG').map((event) => event.data.message),
    workflowError: window.__events.some((event) => event.type === 'WORKFLOW_ERROR'),
    completed: window.__events.find((event) => event.type === 'WORKFLOW_COMPLETE')?.data
  }));
  assert.equal(result.workflowError, false);
  assert.equal(result.sent.length, 8, `发给模型的岗位应预筛到 8 个，实际 ${result.sent.length}`);
  assert.ok(result.sent.includes('新媒体运营'), `与简历匹配的岗位必须保留：${JSON.stringify(result.sent)}`);
  // 关键词零重合的岗位之间是并列的，保留原顺序取前 8 个即可，
  // 因此这里只要求「匹配岗位排在最前」，不强制剔除某个具体岗位。
  assert.equal(result.sent[0], '新媒体运营', `匹配度最高的岗位应排第一：${JSON.stringify(result.sent)}`);
  assert.ok(result.logs.some((line) => /缩减为 8 个/.test(line)), `日志应说明岗位缩减：${JSON.stringify(result.logs)}`);
  assert.equal(result.completed.actedCount, 1);
  assert.deepEqual(consoleIssues, []);
  console.log(JSON.stringify({sent: result.sent}));
  await browser.close();
})().catch((error) => { console.error(error); process.exitCode = 1; });