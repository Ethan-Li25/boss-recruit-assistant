// 现场反馈回归（真实运行日志）：弹层左栏正文在 canvas 上，DOM 里只剩右栏操作区，
// 插件把「收藏 转发 举报 不合适 打招呼 经历概览 …」当成了简历正文（300~400 字），
// 而接口结构化摘要（200 字左右，含姓名、学历、工作经历、教育经历）被顶掉了。
// 根因：上一版按「取最长」择优，右栏噪音更长就赢了。
// 本用例要求：正文不在 DOM 时，必须以接口摘要为主体，右栏只做去噪后的补充。
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright-core');
const { executablePath } = require('./browser.js');

const STRUCTURED = [
  '基本信息',
  '姓名：任俊',
  '年龄：55岁',
  '学历：硕士',
  '工作经验：10年以上',
  '工作经历',
  '1. 公司：中建某局；职位：财务经理；描述：全盘账务、税务、内控与资金管理，累计十年以上。',
  '教育经历',
  '1. 学校：西安交通大学；学历：本科+双硕士；专业：会计学'
].join('\n');

(async () => {
  const browser = await chromium.launch({ executablePath: executablePath(), headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 760 } });
  await page.route('https://www.zhipin.com/**', route => route.fulfill({ contentType: 'text/html', body: '<html></html>' }));
  await page.goto('https://www.zhipin.com/web/recommend');
  const consoleIssues = [];
  page.on('console', (message) => { if (['warning', 'error'].includes(message.type())) consoleIssues.push(`${message.type()}: ${message.text()}`); });
  // 左栏是 canvas（无 DOM 文本），右栏是普通 DOM：只有操作区与「经历概况」的公司时间线。
  await page.setContent(`<!doctype html><html><head><meta charset="utf-8"><title>canvas 正文 + 右栏噪音</title><style>
    body{margin:0;font:14px Arial;background:#f4f7fa}.route{height:50px;padding:15px;background:white}
    .candidate-card-wrap{margin:30px;width:300px;padding:24px;background:white}
    .mask{display:none;position:fixed;inset:0;background:#0008}
    .resume-detail{display:none;position:fixed;left:120px;top:20px;width:880px;height:640px;padding:24px;background:white}
    .layout{display:flex;gap:20px}.body-col{flex:1;height:560px}
    .side-col{width:240px;height:560px;border-left:1px solid #eee;padding-left:16px}
    .ops{display:flex;gap:12px;margin-bottom:16px}
    .profile-close{display:none;position:fixed;right:28px;top:18px;width:38px;height:38px;border:0;border-radius:50%;font-size:24px}
    .greet{padding:10px 60px;background:#00a3bd;color:#fff}
  </style></head><body>
    <div class="route">推荐牛人</div>
    <div class="candidate-card-wrap"><div class="name">任俊</div><div>55岁 10年以上 硕士 离职-随时到岗</div>
      <div>期望：西安 · 财务总监/VP</div>
      <div>优势：拥有20年以上国企、民企财务全流程经验</div>
      <div>2023.08 - 至今 陕西隆锦瑞建设工程有限公司 财务总监/VP 3年2个月</div>
      <div>2019.01 - 2023.07 陕西日升建筑劳务有限公司 财务经理 4年7个月</div>
      <div>西安交通大学 会计学 本科+双硕士</div>
      <button>打招呼</button>
    </div>
    <div class="mask"></div>
    <section class="resume-detail">
      <div class="layout">
        <div class="body-col"><canvas id="cv" width="520" height="560"></canvas></div>
        <div class="side-col">
          <div class="ops"><span>收藏</span><span>转发</span><span>举报</span></div>
          <button class="greet">打招呼</button>
          <div class="ops" style="margin-top:16px"><span>不合适</span></div>
          <div>查看联系方式</div>
          <div>经历概况</div>
          <div>陕西隆锦瑞建设工程有限公司 2023.08 - 至今 财务总监/VP 3年2个月</div>
          <div>陕西日升建筑劳务有限公司 2019.01 - 2023.07 财务经理 4年7个月</div>
        </div>
      </div>
    </section>
    <button class="profile-close" title="关闭">×</button>
  </body></html>`);

  await page.evaluate((structured) => {
    window.__events = [];
    window.__modelText = '';
    const parts = [...document.querySelectorAll('.mask,.resume-detail,.profile-close')];
    // 模拟 BOSS 的 iframe 回传：iframe 内部脚本把解密后的结构化摘要 postMessage 给父页面。
    const frame = document.createElement('iframe');
    frame.style.cssText = 'position:absolute;left:-9999px;width:10px;height:10px;border:0';
    document.body.appendChild(frame);
    const abstractData = {
      geekBaseInfo: { name: '任俊', age: '55岁', degree: '硕士', workYearDesc: '10年以上' },
      geekWorkExpList: [{ company: '中建某局', positionName: '财务经理', description: '全盘账务、税务、内控与资金管理，累计十年以上。' }],
      geekEduExpList: [{ school: '西安交通大学', degreeName: '本科+双硕士', major: '会计学' }]
    };
    frame.addEventListener('load', () => {
      frame.srcdoc = '<script>parent.postMessage(' + JSON.stringify({ type: 'IFRAME_DONE', data: { abstractData } }) + ', parent.location.origin);<\/script>';
    });
    document.querySelector('.candidate-card-wrap').addEventListener('click', () => {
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
            return { ok: true, data: { jobId: 'job-1', score: 82, action: 'invite', reason: '经验匹配', reply: '', requestResume: false } };
          }
          return { ok: true };
        },
        onMessage: { addListener(listener) { window.__recruitmentListener = listener; } }
      },
      storage: { local: { get: async () => ({}), set: async () => {} } }
    };
  }, STRUCTURED);
  await page.addScriptTag({ path: path.resolve('lib/constants.js') });
  await page.addScriptTag({ path: path.resolve('content/greet.js') });
  await page.addScriptTag({ path: path.resolve('content/reply.js') });
  await page.addScriptTag({ path: path.resolve('content/recruitment.js') });
  await page.evaluate(() => window.__recruitmentListener({ type: 'START_RECRUITMENT', data: {
    mode: 'greet', position: { id: 'job-1', name: '财务总监/VP', jd: '全面财务管理' }, threshold: 60, batchLimit: 1
  } }, {}, () => {}));

  await page.waitForFunction(() => window.__events.some((event) => event.type === 'WORKFLOW_COMPLETE'), null, { timeout: 120000 });
  const result = await page.evaluate(() => ({
    sent: window.__modelText,
    logs: window.__events.filter((event) => event.type === 'LOG').map((event) => event.data.message),
    workflowError: window.__events.some((event) => event.type === 'WORKFLOW_ERROR'),
    completed: window.__events.find((event) => event.type === 'WORKFLOW_COMPLETE')?.data
  }));
  assert.equal(result.workflowError, false);
  // 右栏操作文案绝不能进简历
  for (const word of ['不合适', '查看联系方式', '举报', '转发', '收藏', '经历概况', '打招呼'])
    assert.ok(!result.sent.includes(word), `右栏操作文案「${word}」不应进入简历正文`);
  // 真正的简历内容（接口摘要）必须在
  assert.ok(result.sent.includes('任俊'), '简历应包含候选人姓名');
  assert.ok(/西安交通大学|会计学/.test(result.sent), '简历应包含教育经历');
  assert.ok(/全盘账务|财务经理/.test(result.sent), '简历应包含工作经历');
  // 右栏「经历概况」里的公司时间线属于有效信息，应当作为补充保留
  assert.ok(result.sent.includes('陕西隆锦瑞建设工程有限公司'), '经历概况中的公司时间线应作为补充保留');
  assert.equal(result.completed.actedCount, 1);
  assert.deepEqual(consoleIssues, []);
  console.log(JSON.stringify({ sentChars: result.sent.length, hasSummary: result.sent.includes('任俊'), hasTimeline: result.sent.includes('陕西隆锦瑞') }));
  await browser.close();
})().catch((error) => { console.error(error); process.exitCode = 1; });