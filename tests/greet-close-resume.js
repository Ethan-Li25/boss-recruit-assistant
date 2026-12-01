const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright-core');
const { executablePath } = require('./browser.js');
const autoClose = process.argv.includes('--auto-close');
const transitionResidue = process.argv.includes('--transition-residue');
const shellResidue = process.argv.includes('--shell-residue');
const reject = process.argv.includes('--reject');

(async () => {
  const browser = await chromium.launch({
    executablePath: executablePath(),
    headless: true
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 760 } });
  const consoleIssues = [];
  page.on('console', message => {
    if (['warning', 'error'].includes(message.type())) consoleIssues.push(`${message.type()}: ${message.text()}`);
  });
  await page.setContent(`<!doctype html><html><head><meta charset="utf-8"><title>牛人触达关闭简历测试</title><style>
    body{margin:0;font:14px Arial;background:#f4f7fa}.route{height:50px;padding:15px;background:white}.candidate-card-wrap{margin:30px;width:300px;padding:24px;background:white}.mask{display:none;position:fixed;inset:0;background:#0008}.resume-detail{display:none;position:fixed;left:220px;top:20px;width:760px;height:650px;padding:35px;background:white;overflow:auto}.profile-close{display:none;position:fixed;right:28px;top:18px;width:38px;height:38px;border:0;border-radius:50%;font-size:24px}.greet{position:absolute;right:24px;top:70px;padding:10px 40px}.copy{line-height:1.8}
  </style></head><body>
    <div class="route">推荐牛人</div>
    <div class="candidate-card-wrap"><div class="name">李娜</div><div>企业培训讲师，三年课程开发和现场授课经验</div></div>
    ${transitionResidue||shellResidue?'<div class="candidate-card-wrap"><div class="name">王敏</div><div>企业培训讲师，五年课程开发和客户赋能经验</div></div>':''}
    <div class="mask"></div>
    <section class="resume-detail"><div class="copy">个人优势：企业培训、课程开发、现场授课和培训复盘经验丰富。工作经历：某企业管理公司培训讲师，负责课程体系搭建、员工培训、客户赋能以及培训效果分析。教育经历：西安财经大学人力资源管理本科。资格证书：企业培训师。求职期望：企业培训讲师岗位，希望长期从事人才发展工作。</div><button class="greet">打招呼</button></section>
    <button class="profile-close" title="关闭">×</button>
  </body></html>`);

  await page.evaluate(({shouldAutoClose,shouldLeaveTransitionResidue,shouldLeaveShellResidue,reject}) => {
    window.__events = [];
    window.__greetCount = 0;
    window.__closeCount = 0;
    window.__actionSequence = [];
    const parts = [...document.querySelectorAll('.mask,.resume-detail,.profile-close')];
    document.querySelectorAll('.candidate-card-wrap').forEach(card=>card.addEventListener('click', () => parts.forEach(el => {
      document.querySelector('.greet').textContent='打招呼';
      if(el===parts[0])window.__actionSequence.push('open');
      el.style.display = 'block';
      el.style.opacity = '1';
      el.style.pointerEvents = '';
      el.removeAttribute('aria-hidden');
    })));
    document.querySelector('.greet').addEventListener('click', () => {
      window.__actionSequence.push(`greet:${getComputedStyle(document.querySelector('.resume-detail')).opacity==='0'?'closed':'open'}`);
      window.__greetCount++;
      document.querySelector('.greet').textContent='继续沟通';
      if (shouldAutoClose) setTimeout(() => parts.forEach(el => { el.style.display = 'none'; }), 300);
    });
    document.querySelector('.profile-close').addEventListener('click', () => {
      window.__actionSequence.push(`close:${getComputedStyle(document.querySelector('.resume-detail')).opacity==='0'?'closed':'open'}`);
      window.__closeCount++;
      if(shouldLeaveShellResidue){
        // 模拟 BOSS 已移除遮罩和右上角关闭按钮，但仍保留有宽高的简历正文节点。
        document.querySelector('.resume-detail').style.pointerEvents = 'none';
        document.querySelector('.mask').style.display = 'none';
        document.querySelector('.profile-close').style.display = 'none';
      }else if(shouldLeaveTransitionResidue){
        document.querySelector('.resume-detail').style.opacity = '0';
        document.querySelector('.resume-detail').setAttribute('aria-hidden','true');
        document.querySelector('.mask').style.display = 'none';
        document.querySelector('.profile-close').style.display = 'none';
      }else parts.forEach(el => { el.style.display = 'none'; });
    });
    window.chrome = {
      runtime: {
        sendMessage: async message => {
          window.__events.push(message);
          if(message.type==='LOG'&&/已确认简历弹窗关闭/.test(message.data?.message||'')){
            const style=getComputedStyle(document.querySelector('.resume-detail'));
            window.__actionSequence.push(`closed:${style.display==='none'||style.visibility==='hidden'||style.pointerEvents==='none'||Number(style.opacity)<=.05?'yes':'no'}`);
          }
          if (message.type === 'MODEL_DECISION') {
            window.__actionSequence.push(`model:${getComputedStyle(document.querySelector('.resume-detail')).opacity==='0'?'closed':'open'}`);
            return { ok: true, data: {
              jobId: 'job-1', score: reject?45:92, action: reject?'reject':'invite', reason: reject?'岗位契合不足':'培训经验匹配', reply: '', requestResume: false
            }};
          }
          return { ok: true };
        },
        onMessage: { addListener(listener) { window.__recruitmentListener = listener; } }
      },
      storage: { local: { get: async () => ({}), set: async () => {} } }
    };
  }, {shouldAutoClose:autoClose,shouldLeaveTransitionResidue:transitionResidue,shouldLeaveShellResidue:shellResidue,reject});
  await page.addScriptTag({ path: path.resolve('lib/constants.js') });
  await page.addScriptTag({ path: path.resolve('content/greet.js') });
  await page.addScriptTag({ path: path.resolve('content/reply.js') });
  await page.addScriptTag({ path: path.resolve('content/recruitment.js') });
  await page.evaluate(limit => window.__recruitmentListener({ type: 'START_RECRUITMENT', data: {
    mode: 'greet', position: { id: 'job-1', name: '企业培训讲师', jd: '企业培训、课程开发' }, threshold: 60, batchLimit: limit
  } }, {}, () => {}), transitionResidue||shellResidue?2:1);

  if(reject) await page.waitForFunction(() => window.__closeCount===1&&window.__events.some(event=>event.type==='LOG'&&/已确认简历弹窗关闭/.test(event.data?.message||'')), null, { timeout: 15000 });
  else await page.waitForFunction(() => window.__events.some(event => event.type === 'WORKFLOW_COMPLETE'), null, { timeout: transitionResidue||shellResidue?45000:20000 });
  const result = await page.evaluate(() => ({
    greetCount: window.__greetCount,
    closeCount: window.__closeCount,
    actionSequence: window.__actionSequence,
    popupVisible: (()=>{const style=getComputedStyle(document.querySelector('.resume-detail'));return style.display!=='none'&&style.visibility!=='hidden'&&style.pointerEvents!=='none'&&Number(style.opacity)>.05;})(),
    completed: window.__events.find(event => event.type === 'WORKFLOW_COMPLETE')?.data,
    closeLog: window.__events.some(event => event.type === 'LOG' && /简历弹窗已自动关闭|已确认简历弹窗关闭/.test(event.data?.message || ''))
  }));
  const expectedCount=reject?0:(transitionResidue||shellResidue?2:1);
  assert.equal(result.greetCount, expectedCount);
  assert.equal(result.closeCount, autoClose ? 0 : (reject?1:expectedCount));
  assert.equal(result.popupVisible, false);
  if(reject){
    assert.deepEqual(result.actionSequence,['open','model:open','close:open','closed:yes']);
  }else{
    assert.equal(result.completed.actedCount, expectedCount);
    assert.equal(result.completed.failedCount, 0);
    const expectedSingle=autoClose?['open','model:open','greet:open']:['open','model:open','greet:open','close:open','closed:yes'];
    if(transitionResidue||shellResidue)assert.deepEqual(result.actionSequence,[...expectedSingle,...expectedSingle]);
    else assert.deepEqual(result.actionSequence,expectedSingle);
  }
  if (!autoClose) assert.equal(result.closeLog, true);
  assert.deepEqual(consoleIssues, []);
  console.log(JSON.stringify(result));
  await browser.close();
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
