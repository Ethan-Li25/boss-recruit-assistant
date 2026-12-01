// 现场回归：BOSS 简历弹层是一整块大面板，整块文本实测可达 1 万字以上（相似职位、推荐牛人等区块
// 一并被读进来），直接发给模型会稳定触发 45 秒请求超时并让整轮停摆。
// 牛人触达必须在读取阶段裁掉尾部非简历区块，并把送给模型的文本限制在合理长度。
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright-core');
const { executablePath } = require('./browser.js');

(async () => {
  const browser = await chromium.launch({ executablePath: executablePath(), headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 760 } });
  const consoleIssues = [];
  page.on('console', (message) => { if (['warning', 'error'].includes(message.type())) consoleIssues.push(`${message.type()}: ${message.text()}`); });
  await page.setContent(`<!doctype html><html><head><meta charset="utf-8"><title>牛人触达超长简历裁剪测试</title><style>
    body{margin:0;font:14px Arial;background:#f4f7fa}.route{height:50px;padding:15px;background:white}.candidate-card-wrap{margin:30px;width:300px;padding:24px;background:white}.mask{display:none;position:fixed;inset:0;background:#0008}.resume-detail{display:none;position:fixed;left:220px;top:20px;width:760px;height:650px;padding:35px;background:white;overflow:auto}.profile-close{display:none;position:fixed;right:28px;top:18px;width:38px;height:38px;border:0;border-radius:50%;font-size:24px}.greet{position:absolute;right:24px;top:70px;padding:10px 40px}.copy{line-height:1.8;white-space:pre-wrap}
  </style></head><body>
    <div class="route">推荐牛人</div>
    <div class="candidate-card-wrap"><div class="name">王梓健</div><div>企业培训讲师，八年课程开发与现场授课经验</div></div>
    <div class="mask"></div>
    <section class="resume-detail"><div class="geek-name">王梓健</div><div class="copy">加载中…</div><button class="greet">打招呼</button></section>
    <button class="profile-close" title="关闭">×</button>
  </body></html>`);

  await page.evaluate(() => {
    window.__events = [];
    window.__modelTexts = [];
    // 简历正文 + 尾部一屏「相似职位推荐」，模拟真实弹层面板混入大量无关区块。
    const noise = Array.from({length: 300}, (_, i) => `NOISE_${String(i).padStart(4, '0')} 相似职位推荐：某公司某岗位，负责相关工作，要求本科及以上学历。`).join('\n');
    window.__resumeText = [
      '个人优势：企业培训与课程开发八年经验，擅长课程体系搭建与现场授课。',
      '工作经历',
      '1. 某大型企业培训中心的培训讲师，负责课程开发、客户赋能与培训效果分析。',
      '2. 某咨询公司的课程顾问，负责客户沟通与方案落地。',
      '项目经历',
      '1. 企业内训体系建设项目，担任负责人，完成课程搭建、现场授课与学员评估。',
      '教育经历',
      '西安财经大学 人力资源管理 本科',
      '相似职位推荐',
      noise
    ].join('\n');
    const parts = [...document.querySelectorAll('.mask,.resume-detail,.profile-close')];
    document.querySelector('.candidate-card-wrap').addEventListener('click', () => {
      document.querySelector('.copy').textContent = window.__resumeText;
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
            window.__modelTexts.push(message.data.candidateText);
            return { ok: true, data: { jobId: 'job-1', score: 88, action: 'invite', reason: '经验匹配', reply: '', requestResume: false } };
          }
          return { ok: true };
        },
        onMessage: { addListener(listener) { window.__recruitmentListener = listener; } }
      },
      storage: { local: { get: async () => ({}), set: async () => {} } }
    };
  });
  await page.addScriptTag({ path: path.resolve('lib/constants.js') });
  await page.addScriptTag({ path: path.resolve('content/greet.js') });
  await page.addScriptTag({ path: path.resolve('content/reply.js') });
  await page.addScriptTag({ path: path.resolve('content/recruitment.js') });
  await page.evaluate(() => window.__recruitmentListener({ type: 'START_RECRUITMENT', data: {
    mode: 'greet', position: { id: 'job-1', name: '企业培训讲师', jd: '企业培训、课程开发' }, threshold: 60, batchLimit: 1
  } }, {}, () => {}));

  try {
    await page.waitForFunction(() => window.__events.some((event) => event.type === 'WORKFLOW_COMPLETE') || window.__events.some((event) => event.type === 'WORKFLOW_ERROR'), null, { timeout: 60000 });
  } catch (e) {
    const dump = await page.evaluate(() => window.__events.map((event) => event.type === 'LOG' ? `LOG:${event.data?.message}` : event.type).slice(-25));
    throw new Error(`工作流未在 60 秒内结束，最后事件：\n${dump.join('\n')}`);
  }
  const result = await page.evaluate(() => ({
    rawLength: window.__resumeText.length,
    sent: window.__modelTexts[0] || '',
    modelCalls: window.__modelTexts.length,
    workflowError: window.__events.some((event) => event.type === 'WORKFLOW_ERROR'),
    completed: window.__events.find((event) => event.type === 'WORKFLOW_COMPLETE')?.data
  }));
  console.log(JSON.stringify({rawLength:result.rawLength,sentLength:result.sent.length,head:result.sent.slice(0,200),hasNoise:result.sent.includes('NOISE_')}));
  assert.ok(result.rawLength > 10000, `模拟的弹层原始文本应超过 1 万字，实际 ${result.rawLength}`);
  assert.equal(result.workflowError, false, '超长简历不应导致工作流报错');
  assert.equal(result.modelCalls, 1);
  assert.ok(result.sent.length <= 8000, `送给模型的简历应不超过 8000 字，实际 ${result.sent.length}`);
  assert.ok(result.sent.length > 120, `裁剪后仍应保留简历正文，实际只剩 ${result.sent.length} 字`);
  assert.ok(result.sent.includes('工作经历'), '裁剪后必须保留简历正文');
  assert.ok(result.sent.includes('西安财经大学'), '裁剪后必须保留教育经历');
  assert.ok(!result.sent.includes('NOISE_'), '「相似职位推荐」等非简历区块必须被裁掉');
  assert.equal(result.completed.actedCount, 1);
  assert.equal(result.completed.failedCount, 0);
  assert.deepEqual(consoleIssues, []);
  console.log(JSON.stringify({rawLength:result.rawLength,sentLength:result.sent.length,acted:result.completed.actedCount}));
  await browser.close();
})().catch((error) => { console.error(error); process.exitCode = 1; });