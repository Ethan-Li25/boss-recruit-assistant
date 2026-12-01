// 现场回归（2026-10-23 19:00 真实日志）：canvas 弹层左栏正文很短（一两百字），
// resumeBodyRoot 的 200 字阈值把左栏整段过滤掉 → 退回读整个弹层 →
// 右栏「收藏/转发/举报/不合适/打招呼/经历概览」全进了模型输入。
// 另外「经历概览」的「览」字早期写作「概况」，一字之差让整段右栏漏网。
// 本用例左栏故意只给 ~90 字（含章节标题），右栏按真实文案布局，断言只送左栏。
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright-core');
const { executablePath } = require('./browser.js');

(async () => {
  const browser = await chromium.launch({ executablePath: executablePath(), headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 760 } });
  const consoleIssues = [];
  page.on('console', (message) => { if (['warning', 'error'].includes(message.type())) consoleIssues.push(`${message.type()}: ${message.text()}`); });
  await page.setContent(`<!doctype html><html><head><meta charset="utf-8"><title>短左栏正文读取测试</title><style>
    body{margin:0;font:14px Arial;background:#f4f7fa}.route{height:50px;padding:15px;background:white}
    .candidate-card-wrap{margin:30px;width:300px;padding:24px;background:white}
    .mask{display:none;position:fixed;inset:0;background:#0008}
    .resume-detail{display:none;position:fixed;left:120px;top:20px;width:880px;height:640px;padding:24px;background:white}
    .layout{display:flex;gap:20px}
    .body-col{flex:1;height:560px;overflow:auto}
    .side-col{width:220px;height:560px;border-left:1px solid #eee;padding-left:16px}
    .ops{display:flex;gap:12px;margin-bottom:16px}
    .profile-close{display:none;position:fixed;right:28px;top:18px;width:38px;height:38px;border:0;border-radius:50%;font-size:24px}
    .greet{padding:10px 60px;background:#00a3bd;color:#fff}
    .copy{line-height:1.9;white-space:pre-wrap}
  </style></head><body>
    <div class="route">推荐牛人</div>
    <div class="candidate-card-wrap"><div class="name">秋雨龙</div><div>视频剪辑，7年，本科，离职-随时到岗</div></div>
    <div class="mask"></div>
    <section class="resume-detail">
      <div class="layout">
        <div class="body-col"><div class="copy">加载中…</div></div>
        <div class="side-col">
          <div class="ops"><span>收藏</span><span>转发</span><span>举报</span></div>
          <button class="greet">打招呼</button>
          <div class="ops" style="margin-top:16px"><span>不合适</span></div>
          <div>查看联系方式</div>
          <h4>经历概览</h4>
          <div>野路子文化传媒　2026.01 - 2026.08</div>
          <div>陕西星芒樱花文化传媒　摄影/摄像师</div>
        </div>
      </div>
    </section>
    <button class="profile-close" title="关闭">×</button>
  </body></html>`);

  await page.evaluate(() => {
    window.__events = [];
    window.__modelText = '';
    const parts = [...document.querySelectorAll('.mask,.resume-detail,.profile-close')];
    // 左栏正文刻意很短（约 90 字），复现 canvas 弹层左栏被阈值过滤掉的场景
    const resume = [
      '个人优势：擅长各类题材拍摄剪辑，熟练操作各种摄影设备。',
      '工作经历',
      '野路子文化传媒　剪辑　2026.01 - 2026.08',
      '教育经历',
      '西安建筑科技大学　计算机科学与技术　本科'
    ].join('\n');
    document.querySelector('.candidate-card-wrap').addEventListener('click', () => {
      document.querySelector('.copy').textContent = resume;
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
            return { ok: true, data: { jobId: 'job-1', score: 85, action: 'invite', reason: '经验匹配', reply: '', requestResume: false } };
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
    mode: 'greet', position: { id: 'job-1', name: '视频剪辑', jd: '拍摄剪辑' }, threshold: 60, batchLimit: 1
  } }, {}, () => {}));

  await page.waitForFunction(() => window.__events.some((event) => event.type === 'WORKFLOW_COMPLETE'), null, { timeout: 120000 });
  const result = await page.evaluate(() => ({
    sent: window.__modelText,
    workflowError: window.__events.some((event) => event.type === 'WORKFLOW_ERROR'),
    completed: window.__events.find((event) => event.type === 'WORKFLOW_COMPLETE')?.data
  }));
  assert.equal(result.workflowError, false);
  assert.ok(result.sent.includes('野路子文化传媒'), '左栏工作经历必须读到');
  assert.ok(result.sent.includes('西安建筑科技大学'), '左栏教育经历必须读到');
  for(const word of ['收藏', '转发', '举报', '不合适', '打招呼', '经历概览', '查看联系方式'])
    assert.ok(!result.sent.includes(word), `右栏操作文案「${word}」不应进入简历正文`);
  assert.equal(result.completed.actedCount, 1);
  assert.deepEqual(consoleIssues, []);
  console.log(JSON.stringify({ sentChars: result.sent.length, ops: 'excluded' }));
  await browser.close();
})().catch((error) => { console.error(error); process.exitCode = 1; });
