// 现场反馈回归：牛人触达时弹层打开但读不到简历正文，应关闭弹层并跳过该候选人，
// 而不是抛错终止整轮工作流；模型调用不应发生。
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright-core');
const { executablePath } = require('./browser.js');

(async () => {
  const browser = await chromium.launch({ executablePath: executablePath(), headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 760 } });
  const consoleIssues = [];
  page.on('console', (message) => { if (['warning', 'error'].includes(message.type())) consoleIssues.push(`${message.type()}: ${message.text()}`); });
  await page.setContent(`<!doctype html><html><head><meta charset="utf-8"><title>牛人触达空简历跳过测试</title><style>
    body{margin:0;font:14px Arial;background:#f4f7fa}.route{height:50px;padding:15px;background:white}.candidate-card-wrap{margin:30px;width:300px;padding:24px;background:white}.mask{display:none;position:fixed;inset:0;background:#0008}.resume-detail{display:none;position:fixed;left:220px;top:20px;width:760px;height:650px;padding:35px;background:white;overflow:auto}.profile-close{display:none;position:fixed;right:28px;top:18px;width:38px;height:38px;border:0;border-radius:50%;font-size:24px}
  </style></head><body>
    <div class="route">推荐牛人</div>
    <div class="candidate-card-wrap"><div class="name">贾慧</div><div>企业培训讲师，三年课程开发经验</div></div>
    <div class="mask"></div>
    <section class="resume-detail"><div class="copy"></div></section>
    <button class="profile-close" title="关闭">×</button>
  </body></html>`);

  await page.evaluate(() => {
    window.__events = [];
    window.__actionSequence = [];
    const parts = [...document.querySelectorAll('.mask,.resume-detail,.profile-close')];
    document.querySelectorAll('.candidate-card-wrap').forEach((card) => card.addEventListener('click', () => parts.forEach((el) => {
      window.__actionSequence.push('open');
      el.style.display = 'block';
      el.style.opacity = '1';
      el.style.pointerEvents = '';
      el.removeAttribute('aria-hidden');
    })));
    document.querySelector('.profile-close').addEventListener('click', () => {
      window.__actionSequence.push('close:open');
      parts.forEach((el) => { el.style.display = 'none'; });
    });
    window.chrome = {
      runtime: {
        sendMessage: async (message) => {
          window.__events.push(message);
          if (message.type === 'MODEL_DECISION') window.__actionSequence.push('model:open');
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

  await page.waitForFunction(() => window.__events.some((event) => event.type === 'WORKFLOW_COMPLETE'), null, { timeout: 30000 });
  const result = await page.evaluate(() => ({
    actionSequence: window.__actionSequence,
    modelCalls: window.__events.filter((event) => event.type === 'MODEL_DECISION').length,
    workflowError: window.__events.some((event) => event.type === 'WORKFLOW_ERROR'),
    popupVisible: (() => { const style = getComputedStyle(document.querySelector('.resume-detail')); return style.display !== 'none' && Number(style.opacity) > .05; })(),
    completed: window.__events.find((event) => event.type === 'WORKFLOW_COMPLETE')?.data
  }));
  assert.equal(result.modelCalls, 0, '读不到简历时不得调用模型');
  assert.equal(result.workflowError, false, '空简历应被跳过而不是终止工作流');
  assert.equal(result.popupVisible, false, '跳过前必须确认弹层已关闭');
  assert.equal(result.completed.actedCount, 0);
  assert.equal(result.completed.skippedCount, 1);
  assert.equal(result.completed.failedCount, 0);
  assert.ok(result.actionSequence.includes('close:open'), '跳过前应点击关闭按钮');
  assert.deepEqual(consoleIssues, []);
  console.log(JSON.stringify(result));
  await browser.close();
})().catch((error) => { console.error(error); process.exitCode = 1; });
