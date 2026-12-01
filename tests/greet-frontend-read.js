// 现场反馈回归：BOSS 简历弹层是异步渲染的（先骨架/残留上一份，过几秒才渲染出本人正文）。
// 牛人触达必须按时间轴等前台弹层渲染出本人姓名后再读取，不得把上一份简历当成新简历。
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright-core');
const { executablePath } = require('./browser.js');

const RESUME_A = '个人优势：企业培训讲师，五年课程开发、现场授课与培训复盘经验，擅长课程体系搭建。工作经历：某企业管理咨询公司培训讲师，负责课程开发、客户赋能与培训效果分析。教育经历：西安财经大学人力资源管理本科。资格证书：企业培训师。求职期望：企业培训讲师岗位。';
const RESUME_B = '个人优势：品牌新媒体运营负责人，四年抖音与小红书账号运营经验，擅长短视频选题策划、脚本撰写与投放复盘。工作经历：某文旅集团新媒体运营主管，负责账号矩阵搭建、内容生产与粉丝增长。教育经历：西北大学新闻学本科。求职期望：新媒体运营岗位。';

(async () => {
  const browser = await chromium.launch({ executablePath: executablePath(), headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 760 } });
  const consoleIssues = [];
  page.on('console', (message) => { if (['warning', 'error'].includes(message.type())) consoleIssues.push(`${message.type()}: ${message.text()}`); });
  await page.setContent(`<!doctype html><html><head><meta charset="utf-8"><title>牛人触达前台延迟渲染读取测试</title><style>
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
    window.__greetCount = 0;
    window.__modelCalls = 0;
    window.__renderDelay = 1800; // 模拟 BOSS 弹层正文异步渲染耗时
    const parts = [...document.querySelectorAll('.mask,.resume-detail,.profile-close')];
    let pending = null;
    document.querySelectorAll('.candidate-card-wrap').forEach((card) => card.addEventListener('click', () => {
      const name = card.querySelector('.name').textContent.trim();
      const resume = name === '张三' ? resumeA : resumeB;
      // 弹层先出现（骨架 + 可能残留上一份内容），正文若干秒后才渲染出来。
      document.querySelector('.copy').textContent = '加载中…';
      document.querySelector('.geek-name').textContent = '';
      document.querySelector('.greet').textContent = '打招呼';
      parts.forEach((el) => { el.style.display = 'block'; el.style.opacity = '1'; el.style.pointerEvents = ''; el.removeAttribute('aria-hidden'); });
      clearTimeout(pending);
      pending = setTimeout(() => {
        document.querySelector('.geek-name').textContent = name;
        document.querySelector('.copy').textContent = resume;
      }, window.__renderDelay);
    }));
    document.querySelector('.greet').addEventListener('click', () => {
      window.__greetCount++;
      document.querySelector('.greet').textContent = '继续沟通';
    });
    document.querySelector('.profile-close').addEventListener('click', () => parts.forEach((el) => { el.style.display = 'none'; }));
    window.chrome = {
      runtime: {
        sendMessage: async (message) => {
          window.__events.push(message);
          if (message.type === 'MODEL_DECISION') {
            window.__modelCalls++;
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

  await page.waitForFunction(() => window.__events.some((event) => event.type === 'WORKFLOW_COMPLETE'), null, { timeout: 90000 });
  const result = await page.evaluate(() => ({
    modelCalls: window.__modelCalls,
    greetCount: window.__greetCount,
    workflowError: window.__events.some((event) => event.type === 'WORKFLOW_ERROR'),
    skipLogs: window.__events.filter((event) => event.type === 'LOG' && /跳过|未能打开新的简历弹层|完全相同/.test(event.data?.message || '')).map((event) => event.data.message),
    readLogs: window.__events.filter((event) => event.type === 'LOG' && /已读取简历正文/.test(event.data?.message || '')).map((event) => event.data.message),
    completed: window.__events.find((event) => event.type === 'WORKFLOW_COMPLETE')?.data
  }));
  assert.equal(result.workflowError, false, '延迟渲染不应导致工作流报错');
  assert.deepEqual(result.skipLogs, [], `不应有候选人被跳过: ${JSON.stringify(result.skipLogs)}`);
  assert.equal(result.readLogs.length, 2, `两位候选人都应读到前台简历正文: ${JSON.stringify(result.readLogs)}`);
  assert.equal(result.modelCalls, 2);
  assert.equal(result.greetCount, 2);
  assert.equal(result.completed.actedCount, 2);
  assert.equal(result.completed.skippedCount, 0);
  assert.equal(result.completed.failedCount, 0);
  assert.deepEqual(consoleIssues, []);
  console.log(JSON.stringify(result));
  await browser.close();
})().catch((error) => { console.error(error); process.exitCode = 1; });
