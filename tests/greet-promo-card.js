// 现场反馈回归：推荐牛人列表里会混入运营推广位（例如「当前职位已可升级曝光效果 / 去升级」）。
// 推广位不是候选人，点击它不会打开简历弹层，工作流必须静默跳过它，只读取推荐牛人信息；
// 旧实现会把它当成候选人，走到「未确认本次简历弹窗打开」而终止整轮。
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright-core');
const { executablePath } = require('./browser.js');

const RESUME_A = '个人优势：企业培训讲师，五年课程开发、现场授课与培训复盘经验，擅长课程体系搭建。工作经历：某企业管理咨询公司培训讲师，负责课程开发、客户赋能与培训效果分析。教育经历：西安财经大学人力资源管理本科。求职期望：企业培训讲师岗位。';
const RESUME_B = '个人优势：品牌新媒体运营负责人，四年抖音与小红书账号运营经验，擅长短视频选题策划与投放复盘。工作经历：某文旅集团新媒体运营主管，负责账号矩阵搭建与粉丝增长。教育经历：西北大学新闻学本科。求职期望：新媒体运营岗位。';

(async () => {
  const browser = await chromium.launch({ executablePath: executablePath(), headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 760 } });
  const consoleIssues = [];
  page.on('console', (message) => { if (['warning', 'error'].includes(message.type())) consoleIssues.push(`${message.type()}: ${message.text()}`); });
  await page.setContent(`<!doctype html><html><head><meta charset="utf-8"><title>牛人触达推广位跳过测试</title><style>
    body{margin:0;font:14px Arial;background:#f4f7fa}.route{height:50px;padding:15px;background:white}.candidate-card-wrap{margin:30px;width:300px;padding:24px;background:white}.card-list-wrap{margin:30px;width:640px;padding:8px;list-style:none;background:#fff}.card-list-wrap li{padding:18px 16px}.promo-btn{float:right;padding:6px 22px;background:#f66;color:#fff}.recommend-group{margin:30px;width:640px;padding:12px;background:#fff}.recommend-group .candidate-card-wrap{margin:8px 0;width:auto}.group-head{font-weight:bold}.group-more{float:right;color:#f66}.group-reason{color:#f66}.mask{display:none;position:fixed;inset:0;background:#0008}.resume-detail{display:none;position:fixed;left:220px;top:20px;width:760px;height:650px;padding:35px;background:white;overflow:auto}.profile-close{display:none;position:fixed;right:28px;top:18px;width:38px;height:38px;border:0;border-radius:50%;font-size:24px}.greet{position:absolute;right:24px;top:70px;padding:10px 40px}.copy{line-height:1.8;white-space:pre-wrap}
  </style></head><body>
    <div class="route">推荐牛人</div>
    <div class="candidate-card-wrap"><div class="name">张三</div><div>企业培训讲师，五年课程开发经验</div></div>
    <ul class="card-list-wrap">
      <li id="promo-1"><span>当前职位已可升级曝光效果</span><p>您的职位曝光率未满43小时，可升级曝光效果，预计增加简历曝光人数</p><button class="promo-btn">去升级</button></li>
      <li id="promo-2"><span class="promo-name">曝光升级卡</span><p>立即升级曝光权益，解锁更多牛人推荐与主动沟通权益</p><button class="promo-btn">去升级</button></li>
      <li class="recommend-group">
        <div class="group-head">热推牛人推荐<span class="group-more">查看更多 &gt;</span></div>
        <div class="candidate-card-wrap" id="group-inner-1"><div class="name">席*</div><div>招商，26岁，四年，本科，离职/随时到岗</div></div>
        <div class="group-reason">推荐理由：近14天浏览过8位牛人</div>
      </li>
    </ul>
    <div class="recommend-group" id="group-outer">
      <div class="group-head">热推牛人推荐<span class="group-more">查看更多 &gt;</span></div>
      <div class="candidate-card-wrap" id="group-inner-2"><div class="name">卢*</div><div>招商，37岁，十年，本科，离职/随时到岗</div></div>
      <div class="group-reason">推荐理由：近14天浏览过8位牛人</div>
    </div>
    <div class="candidate-card-wrap"><div class="name">王敏</div><div>新媒体运营，四年账号运营经验</div></div>
    <div class="mask"></div>
    <section class="resume-detail"><div class="geek-name"></div><div class="copy">加载中…</div><button class="greet">打招呼</button></section>
    <button class="profile-close" title="关闭">×</button>
  </body></html>`);

  await page.evaluate(({resumeA,resumeB}) => {
    window.__events = [];
    window.__greetCount = 0;
    window.__modelCalls = 0;
    window.__promoClicks = 0;
    window.__groupClicks = 0;
    const parts = [...document.querySelectorAll('.mask,.resume-detail,.profile-close')];
    document.querySelectorAll('.candidate-card-wrap').forEach((card) => card.addEventListener('click', () => {
      const name = card.querySelector('.name').textContent.trim();
      document.querySelector('.geek-name').textContent = name;
      document.querySelector('.copy').textContent = name === '张三' ? resumeA : resumeB;
      document.querySelector('.greet').textContent = '打招呼';
      parts.forEach((el) => { el.style.display = 'block'; el.style.opacity = '1'; el.style.pointerEvents = ''; el.removeAttribute('aria-hidden'); });
    }));
    // 推广位即使被点到也不会打开简历弹层，与真实页面一致。
    document.querySelectorAll('.card-list-wrap li').forEach((promo) => promo.addEventListener('click', () => { window.__promoClicks++; }));
    // 分组卡（热推牛人推荐）里的候选人同样不该被点击。
    document.querySelectorAll('[id^="group-inner"]').forEach((inner) => inner.addEventListener('click', () => { window.__groupClicks++; }));
    document.querySelector('.greet').addEventListener('click', () => { window.__greetCount++; document.querySelector('.greet').textContent = '继续沟通'; });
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
    promoClicks: window.__promoClicks,
    groupClicks: window.__groupClicks,
    modelCalls: window.__modelCalls,
    greetCount: window.__greetCount,
    workflowError: window.__events.some((event) => event.type === 'WORKFLOW_ERROR'),
    workflowErrorLog: window.__events.find((event) => event.type === 'WORKFLOW_ERROR')?.data?.message || '',
    skipLogs: window.__events.filter((event) => event.type === 'LOG' && /跳过该元素|未打开简历弹层|推广位/.test(event.data?.message || '')).map((event) => event.data.message),
    readLogs: window.__events.filter((event) => event.type === 'LOG' && /已读取简历正文/.test(event.data?.message || '')).map((event) => event.data.message),
    completed: window.__events.find((event) => event.type === 'WORKFLOW_COMPLETE')?.data
  }));
  assert.equal(result.promoClicks, 0, '推广位不该被点击');
  assert.equal(result.groupClicks, 0, '热推牛人推荐分组卡里的候选人不该被点击');
  assert.ok(!result.readLogs.some((line) => /席\*|卢\*/.test(line)), `分组卡候选人应被跳过：${JSON.stringify(result.readLogs)}`);
  assert.equal(result.workflowError, false, `推广位与分组卡不应导致工作流报错：${result.workflowErrorLog}`);
  assert.deepEqual(result.skipLogs, [], `推广位与分组卡应静默跳过，不计入跳过：${JSON.stringify(result.skipLogs)}`);
  assert.equal(result.readLogs.length, 2, `两位候选人都应读到前台简历正文：${JSON.stringify(result.readLogs)}`);
  assert.equal(result.modelCalls, 2);
  assert.equal(result.greetCount, 2);
  assert.equal(result.completed.actedCount, 2);
  assert.equal(result.completed.skippedCount, 0);
  assert.equal(result.completed.failedCount, 0);
  assert.deepEqual(consoleIssues, []);
  console.log(JSON.stringify(result));
  await browser.close();
})().catch((error) => { console.error(error); process.exitCode = 1; });