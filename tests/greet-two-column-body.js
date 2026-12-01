// 现场反馈回归：BOSS 简历弹层是左右分栏——左栏简历正文，右栏是操作区
// （收藏/转发/举报/不合适/查看联系方式/经历概况 + 打招呼按钮）。
// 之前直接读整个弹层，把右栏操作文案也当成简历内容喂给模型（实测 2302 字里混进了这些）。
// 本用例要求：送模型的文本只包含左栏正文。
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright-core');
const { executablePath } = require('./browser.js');

const OPS_TEXT = '收藏 转发 举报 不合适 查看联系方式 经历概况';

(async () => {
  const browser = await chromium.launch({ executablePath: executablePath(), headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 760 } });
  const consoleIssues = [];
  page.on('console', (message) => { if (['warning', 'error'].includes(message.type())) consoleIssues.push(`${message.type()}: ${message.text()}`); });
  await page.setContent(`<!doctype html><html><head><meta charset="utf-8"><title>简历弹层左右分栏读取测试</title><style>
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
    <div class="candidate-card-wrap"><div class="name">李艳丽</div><div>财务经理/主管，十年以上，本科，离职-随时到岗</div></div>
    <div class="mask"></div>
    <section class="resume-detail">
      <div class="layout">
        <div class="body-col"><div class="copy">加载中…</div></div>
        <div class="side-col">
          <div class="ops"><span>收藏</span><span>转发</span><span>举报</span></div>
          <button class="greet">打招呼</button>
          <div class="ops" style="margin-top:16px"><span>不合适</span></div>
          <div>查看联系方式</div>
          <h4>经历概况</h4>
          <div>北京欢华联合会计师事务所　2018.03 - 2026.10</div>
          <div>陕西信达荣会计师事务所有限公司　财务经理/主管</div>
        </div>
      </div>
    </section>
    <button class="profile-close" title="关闭">×</button>
  </body></html>`);

  await page.evaluate((opsText) => {
    window.__events = [];
    window.__modelText = '';
    const parts = [...document.querySelectorAll('.mask,.resume-detail,.profile-close')];
    const resume = [
      '个人优势：本人重视财务核算事务，熟悉多家企业业务，对公司规章制度提出合理建议，善于沟通，能与供应商有效沟通配合。',
      '期望职位',
      '西安　会计　行业不限　5-8K',
      '工作经历',
      '北京欢华联合会计师事务所有限公司　财务经理/主管　2018.03 - 2026.10',
      '负责会计核算、报表编制、成本核算与预算分析，独立完成月度结账与税务申报。',
      '陕西信达税务师事务所有限责任公司　总账会计　2016.03 - 2018.02',
      '协调税务师完成企业所得税汇算清缴。',
      '项目经历',
      '陕西兴邦税务师事务所有限公司《工具》　税务会计　2016.03 - 2018.02',
      '独立完成各公司账务处理，财务报表编制和纳税申报工作。',
      '教育经历',
      '西安开放技术大学　2003 - 2004　会计学　本科'
    ].join('\n');
    window.__resume = resume;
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
            return { ok: true, data: { jobId: 'job-1', score: 90, action: 'invite', reason: '经验匹配', reply: '', requestResume: false } };
          }
          return { ok: true };
        },
        onMessage: { addListener(listener) { window.__recruitmentListener = listener; } }
      },
      storage: { local: { get: async () => ({}), set: async () => {} } }
    };
  }, OPS_TEXT);
  await page.addScriptTag({ path: path.resolve('lib/constants.js') });
  await page.addScriptTag({ path: path.resolve('content/greet.js') });
  await page.addScriptTag({ path: path.resolve('content/reply.js') });
  await page.addScriptTag({ path: path.resolve('content/recruitment.js') });
  await page.evaluate(() => window.__recruitmentListener({ type: 'START_RECRUITMENT', data: {
    mode: 'greet', position: { id: 'job-1', name: '财务经理', jd: '会计核算、财务管理' }, threshold: 60, batchLimit: 1
  } }, {}, () => {}));

  await page.waitForFunction(() => window.__events.some((event) => event.type === 'WORKFLOW_COMPLETE'), null, { timeout: 120000 });
  const result = await page.evaluate(() => ({
    sent: window.__modelText,
    workflowError: window.__events.some((event) => event.type === 'WORKFLOW_ERROR'),
    completed: window.__events.find((event) => event.type === 'WORKFLOW_COMPLETE')?.data
  }));
  assert.equal(result.workflowError, false);
  assert.ok(result.sent.includes('个人优势'), '左栏正文必须读到');
  assert.ok(result.sent.includes('教育经历'), '左栏尾部章节必须读到');
  assert.ok(result.sent.includes('西安开放技术大学'), '教育背景必须读到');
  for(const word of ['不合适', '查看联系方式', '举报', '转发', '收藏', '经历概况'])
    assert.ok(!result.sent.includes(word), `右栏操作文案「${word}」不应进入简历正文`);
  assert.equal(result.completed.actedCount, 1);
  assert.deepEqual(consoleIssues, []);
  console.log(JSON.stringify({ sentChars: result.sent.length, ops: 'excluded' }));
  await browser.close();
})().catch((error) => { console.error(error); process.exitCode = 1; });