// 现场反馈回归：处理到第三位起，反复出现「简历内容与上一位完全相同」。
// 根因是读取条件太松——只要文本里出现「工作经历」就立刻采用，
// 而上一位的简历正文里同样有这些章节词，于是姓名已更新、正文还是旧的就被读走了。
// 修复后必须等到「内容不再是上一位」才采用。
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright-core');
const { executablePath } = require('./browser.js');

const RESUME_A = '个人优势：企业培训讲师，五年课程开发与现场授课经验。工作经历：某企业管理咨询公司培训讲师，负责课程开发与培训效果分析。教育经历：西安财经大学本科。求职期望：企业培训讲师岗位。';
const RESUME_B = '个人优势：品牌新媒体运营负责人，四年抖音与小红书账号运营经验。工作经历：某文旅集团新媒体运营主管，负责账号矩阵与内容生产。教育经历：西北大学新闻学本科。求职期望：新媒体运营岗位。';

(async () => {
  const browser = await chromium.launch({ executablePath: executablePath(), headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 760 } });
  const consoleIssues = [];
  page.on('console', (message) => { if (['warning', 'error'].includes(message.type())) consoleIssues.push(`${message.type()}: ${message.text()}`); });
  await page.setContent(`<!doctype html><html><head><meta charset="utf-8"><title>牛人触达弹层内容延迟刷新</title><style>
    body{margin:0;font:14px Arial;background:#f4f7fa}.route{height:50px;padding:15px;background:white}.candidate-card-wrap{margin:30px;width:300px;padding:24px;background:white}.mask{display:none;position:fixed;inset:0;background:#0008}.resume-detail{display:none;position:fixed;left:220px;top:20px;width:760px;height:650px;padding:35px;background:white;overflow:auto}.profile-close{display:none;position:fixed;right:28px;top:18px;width:38px;height:38px;border:0;border-radius:50%;font-size:24px}.greet{position:absolute;right:24px;top:70px;padding:10px 40px}.copy{line-height:1.8;white-space:pre-wrap}
  </style></head><body>
    <div class="route">推荐牛人</div>
    <div class="candidate-card-wrap"><div class="name">张三</div><div>企业培训讲师，五年课程开发经验</div></div>
    <div class="candidate-card-wrap"><div class="name">王敏</div><div>新媒体运营，四年账号运营经验</div></div>
    <div class="mask"></div>
    <section class="resume-detail"><div class="geek-name"></div><div class="copy">加载中…</div><button class="greet">打招呼</button></section>
    <button class="profile-close" title="关闭">×</button>
  </body></html>`);

  await page.evaluate(({resumeA,resumeB}) => {
    window.__events = [];
    window.__modelNames = [];
    window.__greetCount = 0;
    const parts = [...document.querySelectorAll('.mask,.resume-detail,.profile-close')];
    let pending = null;
    let previousName = '';
    document.querySelectorAll('.candidate-card-wrap').forEach((card) => card.addEventListener('click', () => {
      const name = card.querySelector('.name').textContent.trim();
      const next = name === '张三' ? resumeA : resumeB;
      // 关键模拟：弹层姓名立刻更新，但正文要 3 秒后才换成新内容——
      // 中间这段时间正文仍是上一位的，读取必须继续等，不能拿旧的交差。
      document.querySelector('.geek-name').textContent = name;
      document.querySelector('.copy').textContent = previousName ? (previousName === '张三' ? resumeA : resumeB) : '加载中…';
      document.querySelector('.greet').textContent = '打招呼';
      parts.forEach((el) => { el.style.display = 'block'; el.style.opacity = '1'; el.style.pointerEvents = ''; el.removeAttribute('aria-hidden'); });
      clearTimeout(pending);
      pending = setTimeout(() => { document.querySelector('.copy').textContent = next; }, 3000);
      previousName = name;
    }));
    document.querySelector('.greet').addEventListener('click', () => { window.__greetCount++; document.querySelector('.greet').textContent = '继续沟通'; });
    document.querySelector('.profile-close').addEventListener('click', () => parts.forEach((el) => { el.style.display = 'none'; }));
    window.chrome = {
      runtime: {
        sendMessage: async (message) => {
          window.__events.push(message);
          if (message.type === 'MODEL_DECISION') {
            window.__modelNames.push({ name: message.data.candidateName, text: message.data.candidateText });
            return { ok: true, data: { jobId: 'job-1', score: 88, action: 'invite', reason: '经验匹配', reply: '', requestResume: false } };
          }
          return { ok: true };
        },
        onMessage: { addListener(listener) { window.__recruitmentListener = listener; } }
      },
      storage: { local: { get: async () => ({}), set: async () => {} } }
    };
  }, {resumeA:RESUME_A,resumeB:RESUME_B});
  await page.addScriptTag({ path: path.resolve('lib/constants.js') });
  await page.addScriptTag({ path: path.resolve('content/greet.js') });
  await page.addScriptTag({ path: path.resolve('content/reply.js') });
  await page.addScriptTag({ path: path.resolve('content/recruitment.js') });
  await page.evaluate(() => window.__recruitmentListener({ type: 'START_RECRUITMENT', data: {
    mode: 'greet', position: { id: 'job-1', name: '企业培训讲师', jd: '企业培训、课程开发' }, threshold: 60, batchLimit: 2
  } }, {}, () => {}));

  await page.waitForFunction(() => window.__events.some((event) => event.type === 'WORKFLOW_COMPLETE'), null, { timeout: 120000 });
  const result = await page.evaluate(() => ({
    modelCalls: window.__modelNames.length,
    texts: window.__modelNames.map(item => item.text),
    names: window.__modelNames.map(item => item.name),
    greetCount: window.__greetCount,
    workflowError: window.__events.some((event) => event.type === 'WORKFLOW_ERROR'),
    skipLogs: window.__events.filter((event) => event.type === 'LOG' && /跳过该候选人/.test(event.data?.message || '')).map((event) => event.data.message),
    completed: window.__events.find((event) => event.type === 'WORKFLOW_COMPLETE')?.data
  }));
  assert.equal(result.workflowError, false, '内容延迟刷新不应导致工作流报错');
  assert.equal(result.modelCalls, 2, `两位候选人都应调用模型，实际 ${result.modelCalls}`);
  assert.deepEqual(result.skipLogs, [], `不应出现「简历内容与上一位完全相同」的跳过：${JSON.stringify(result.skipLogs)}`);
  assert.ok(result.texts[0].includes('企业培训讲师'), '第一位应读到本人简历');
  assert.ok(result.texts[1].includes('新媒体运营'), `第二位必须等到本人正文刷新，不能拿到上一位的内容：${result.texts[1].slice(0, 60)}`);
  assert.ok(!result.texts[1].includes('课程开发'), '第二位不能混入上一位的简历内容');
  assert.equal(result.greetCount, 2);
  assert.equal(result.completed.actedCount, 2);
  assert.equal(result.completed.skippedCount, 0);
  assert.deepEqual(consoleIssues, []);
  console.log(JSON.stringify({modelCalls:result.modelCalls,secondHead:result.texts[1].slice(0,40),acted:result.completed.actedCount}));
  await browser.close();
})().catch((error) => { console.error(error); process.exitCode = 1; });