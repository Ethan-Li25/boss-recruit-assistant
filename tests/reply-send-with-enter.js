const assert = require('node:assert/strict');
const path = require('node:path');
const reject=process.argv.includes('--reject');
const { chromium } = require('playwright-core');
const { executablePath } = require('./browser.js');

let browserRef=null;
(async () => {
  const browser = await chromium.launch({
    executablePath: executablePath(),
    headless: true
  });
  browserRef=browser;
  const page = await browser.newPage({ viewport: { width: 1280, height: 760 } });
  const consoleIssues = [];
  page.on('console', message => {
    if (['warning', 'error'].includes(message.type())) consoleIssues.push(`${message.type()}: ${message.text()}`);
  });
  await page.setContent(`<!doctype html><html><head><meta charset="utf-8"><title>BOSS 主动回复测试</title><style>
    body{margin:0;font:14px Arial;color:#1f2937;background:#f3f6fa}.tabs{height:54px;background:#fff;display:flex;align-items:center;padding:0 30px;gap:24px}.tabs button{border:0;background:#fff;padding:12px}.layout{display:grid;grid-template-columns:300px 1fr;height:706px}.session-list{background:#fff;border-right:1px solid #e5e7eb;padding:18px}.session-item{height:76px;border-radius:10px;padding:14px;background:#f4f8ff}.name{font-weight:700}.chat-panel{display:flex;flex-direction:column;padding:24px;position:relative}.chat-tools{display:flex;justify-content:flex-end;gap:8px;margin-bottom:8px}.chat-tools button{padding:8px 14px}.composer-tools{position:absolute;left:34px;bottom:28px;z-index:2}.composer-tools button{padding:6px 14px}.request-resume-decoy{position:fixed;left:440px;top:-200px}.chat-wrap{flex:1;background:white;border-radius:14px;padding:24px}.message-row{display:flex;align-items:flex-end;gap:10px;margin:12px 0}.message-row.self{justify-content:flex-end}.avatar{width:34px;height:34px;border-radius:50%;background:#69a7ff}.bubble{max-width:65%;padding:12px 16px;border-radius:12px;background:#eef2f7}.self .bubble{background:#dcecff}.editor{margin-top:16px;min-height:96px;background:#fff;border-radius:14px;padding:18px 90px 18px 18px;outline:none}.send-btn{position:absolute;right:42px;bottom:66px;border:0;border-radius:5px;background:#00bebd;color:#fff;padding:8px 24px}.hint{color:#94a3b8;margin-top:8px}.portal-mask{display:none;position:fixed;z-index:9;inset:0;background:rgba(15,23,42,.55)}.profile-main{display:none;position:fixed;z-index:10;left:15%;top:20px;width:55%;height:320px;padding:28px 44px;overflow:auto;background:#fff}.profile-side{display:none;position:fixed;z-index:10;left:70%;right:8%;top:20px;bottom:20px;padding:60px 24px;border-left:1px solid #e5e7eb;background:#fff}.profile-side button{width:100%;padding:12px;background:#fff;border:1px solid #00bebd;color:#00a9a8}.resume-spacer{height:500px}.lazy-education{display:none}.ask-layer{display:none;position:fixed;z-index:11;left:420px;bottom:130px;width:260px;background:#fff;border:1px solid #cbd5e1;padding:24px}.toast{position:fixed;z-index:12;top:30px;left:50%;background:#eef2f7;padding:9px 16px;border-radius:20px}
  </style></head><body><span style="position:absolute;left:-9999px">chat</span>
    <div class="tabs"><button role="tab">新招呼 1</button><button role="tab">沟通中</button></div><button class="request-resume-decoy">求简历</button>
    <div class="layout"><div class="session-list"><div role="listitem" class="session-item" data-uid="1"><div class="name">李娜</div><div>IT培训讲师 · 想了解岗位</div></div></div>
    <div class="chat-panel"><div class="chat-tools"><button class="resume-btn-online">在线简历</button></div><div class="chat-wrap"><div class="message-row candidate"><div class="avatar"></div><div class="bubble">您好，我有企业培训和课程开发经验，想了解岗位。</div></div></div>
    <div class="editor" contenteditable="true"></div><div class="composer-tools"><button class="request-resume">求简历</button></div><div class="hint">发送按钮由真实 input 事件动态显示</div></div></div>
    <div class="portal-mask"></div><section class="profile-main"><canvas width="700" height="1200"></canvas></section><aside class="profile-side"><button class="continue-chat">继续沟通</button></aside>
    <div class="ask-layer"><p>确定向牛人索取简历吗？</p><button>取消</button><button class="confirm-request">确定</button></div>
  </body></html>`);

  await page.evaluate(reject => {
    window.__unsuitableClicks=0;
    const unsuitable=document.createElement('button');unsuitable.textContent='不合适';unsuitable.style.cssText='position:fixed;right:20px;top:5px';
    unsuitable.onclick=()=>{window.__unsuitableClicks++;document.querySelector('.session-item').remove();};document.body.appendChild(unsuitable);
    window.__testEvents = [];
    document.querySelector('[role="tab"]').addEventListener('click',event=>event.currentTarget.setAttribute('aria-selected','true'));
    window.__sendButtonShown = false;
    window.__sendButtonClicked = false;
    window.__nativeInsertSucceeded = false;
    window.__resumeOpened = false;
    window.__continueClicked = false;
    window.__findClickCount = 0;
    window.__findClickTexts = [];
    window.__requestConfirmed = false;
    window.__requestInitialTargeted = false;
    window.__requestClicks = 0;
    window.__typeCount = 0;
    window.__insertChunks = 0;
    window.__enterCount = 0;
    window.__messageSentAt = 0;
    window.__requestClickedAt = 0;
    const editor = document.querySelector('.editor');
    const resumeParts = [...document.querySelectorAll('.portal-mask,.profile-main,.profile-side')];
    const requestDialog = document.querySelector('.ask-layer');
    document.querySelector('.resume-btn-online').addEventListener('click', () => {
      window.__resumeOpened = true;resumeParts.forEach(el => { el.style.display = 'block'; });
      setTimeout(() => window.dispatchEvent(new MessageEvent('message', {
        origin: location.origin,
        data: { type: 'IFRAME_DONE', data: { abstractData: {
          geekBaseInfo: { name: '李娜' },
          geekWorkExpList: [{ startYearMonStr: '2021.01', endYearMonStr: '至今', company: '某企业管理公司', positionName: '培训讲师', workYearDesc: '三年' }],
          geekProjExpList: [{ projectName: '企业内训体系建设', projectRole: '负责人', projectDesc: '完成课程体系搭建、现场授课、学员评估和培训效果复盘。' }],
          geekEduExpList: [{ school: '西安财经大学', startDateDesc: '2017', endDateDesc: '2021', degreeName: '本科', major: '人力资源管理' }]
        } } }
      })), 180);
    });
    document.querySelector('.continue-chat').addEventListener('click', () => { window.__continueClicked = true; resumeParts.forEach(el => { el.style.display = 'none'; }); });
    document.querySelector('.request-resume').addEventListener('click', () => {
      window.__requestClicks++;
      window.__requestClickedAt = performance.now();
      if (window.__requestClicks === 1) window.__requestInitialTargeted = true;
      // 模拟"首次点击页面未响应"：只有重新定位后的点击才真正打开确认弹窗，
      // 用于覆盖 reply.js 的按文本重新定位兜底分支。
      if (window.__requestClicks < 2) return;
      requestDialog.style.display = 'block';
    });
    document.querySelector('.confirm-request').addEventListener('click', () => {
      window.__requestConfirmed = true;
      requestDialog.style.display = 'none';
      const toast = document.createElement('div');toast.className = 'toast';toast.textContent = '简历请求已发送';document.body.appendChild(toast);
    });
    editor.addEventListener('input', () => {
      let send = document.querySelector('.send-btn');
      const hasText = (editor.innerText || editor.textContent || '').trim().length > 0;
      if (hasText && !send) {
        send = document.createElement('button');
        send.className = 'send-btn';
        send.textContent = '发送';
        send.addEventListener('click', () => {
          window.__sendButtonClicked = true;
          window.__messageSentAt = performance.now();
          const request = document.querySelector('.request-resume');
          request.disabled = true;
          setTimeout(() => { request.disabled = false; }, 2800);
          const text = editor.innerText || editor.textContent || '';
          const row = document.createElement('div');
          row.className = 'message-row self item-myself';
          row.innerHTML = `<div class="bubble"></div><div class="avatar"></div>`;
          row.querySelector('.bubble').textContent = text;
          document.querySelector('.chat-wrap').appendChild(row);
          editor.textContent = '';
          editor.dispatchEvent(new InputEvent('input', { bubbles: true }));
        });
        document.querySelector('.chat-panel').appendChild(send);
        window.__sendButtonShown = true;
      } else if (!hasText && send) {
        send.remove();
      }
    });
    window.chrome = {
      runtime: {
        sendMessage: async message => {
          window.__testEvents.push(message);
          if (message.type === 'MODEL_DECISION') return { ok: true, data: {
            jobId: 'job-1', score: reject?45:92, action: reject?'reject':'invite', reason: reject?'经验暂不匹配':'经验与岗位高度匹配',
            reply: reject?'李娜你好，感谢关注，目前岗位要求与您的经历暂不匹配，祝求职顺利。':'你好李娜，你的企业培训和课程开发经验与岗位很匹配，想邀请你进一步沟通。',
            requestResume: true
          }};
          return { ok: true };
        },
        onMessage: { addListener(listener) { window.__recruitmentListener = listener; } }
      },
      storage: { local: { get: async () => ({}), set: async () => {} } }
    };
  },reject);
  await page.addScriptTag({ path: path.resolve('lib/constants.js') });
  await page.addScriptTag({ path: path.resolve('content/greet.js') });
  await page.addScriptTag({ path: path.resolve('content/reply.js') });
  await page.addScriptTag({ path: path.resolve('content/recruitment.js') });

  // 无 CDP 后点击/输入都在页面本地完成，不再产生 DEBUGGER_* 消息；
  // 改为在页面侧对本地能力和原生命令埋点，观察实际走了哪条路径。
  await page.evaluate(() => {
    const findByText = BossDOM.findByText.bind(BossDOM);
    BossDOM.findByText = (texts, opts) => {
      window.__findClickCount++;
      window.__findClickTexts.push(...(Array.isArray(texts) ? texts : [texts]));
      return findByText(texts, opts);
    };
    const typeText = BossDOM.typeText.bind(BossDOM);
    BossDOM.typeText = (el, text) => { window.__typeCount++; return typeText(el, text); };
    const pressEnter = BossDOM.pressEnter.bind(BossDOM);
    BossDOM.pressEnter = el => { window.__enterCount++; return pressEnter(el); };
    const execCommand = document.execCommand.bind(document);
    document.execCommand = (commandId, ...rest) => {
      const ok = execCommand(commandId, ...rest);
      // 拟人输入会按 1~4 字的小段多次调用 insertText，这里统计段数而不是次数。
      if (commandId === 'insertText') { window.__nativeInsertSucceeded = !!ok; window.__insertChunks++; }
      return ok;
    };
  });

  await page.evaluate(() => {
    const config = {
      mode: 'reply',
      position: { id: 'job-1', name: 'IT培训讲师', jd: '企业培训 课程开发 讲师' },
      positions: [{ id: 'job-1', name: 'IT培训讲师', jd: '企业培训 课程开发 讲师' }],
      threshold: 0,
      batchLimit: 1
    };
    window.__recruitmentListener({ type: 'START_RECRUITMENT', data: config }, {}, () => {});
  });

  try {
    await page.waitForSelector('.send-btn', { state: 'visible', timeout: 30000 });
  } catch (error) {
    console.error(JSON.stringify(await page.evaluate(() => window.__testEvents)));
    throw error;
  }
  await page.screenshot({
    path: path.join(process.env.TEMP, 'reply-trusted-input-button-visible.png'),
    fullPage: true
  });

  try {
    await page.waitForFunction(() => window.__testEvents.some(event => event.type === 'WORKFLOW_COMPLETE'), null, { timeout: 25000 });
  } catch (error) {
    console.error(JSON.stringify(await page.evaluate(() => window.__testEvents)));
    throw error;
  }
  const result = await page.evaluate(() => ({
    typeCount: window.__typeCount,
    insertChunks: window.__insertChunks,
    enterCount: window.__enterCount,
    sendButtonShown: window.__sendButtonShown,
    sendButtonClicked: window.__sendButtonClicked,
    nativeInsertSucceeded: window.__nativeInsertSucceeded,
    resumeOpened: window.__resumeOpened,
    continueClicked: window.__continueClicked,
    findClickCount: window.__findClickCount,
    findClickTexts: window.__findClickTexts,
    requestConfirmed: window.__requestConfirmed,
    requestInitialTargeted: window.__requestInitialTargeted,
    requestDelay: window.__requestClickedAt - window.__messageSentAt,
    modelSawResume: window.__testEvents.some(event => event.type === 'MODEL_DECISION' && event.data.candidateText.includes('课程体系搭建') && event.data.candidateText.includes('西安财经大学')),
    completed: window.__testEvents.find(event => event.type === 'WORKFLOW_COMPLETE')?.data,
    editorText: document.querySelector('.editor').innerText,
    outgoing: document.querySelector('.message-row.self .bubble')?.textContent || '',
    requestClicks: window.__requestClicks,
    failure: window.__testEvents.filter(event => event.type === 'WORKFLOW_ERROR').map(event => event.data?.message || event.data)[0] || null
  }));
  // 先打印再断言：任何一条断言失败时都能拿到完整现场数据。
  console.log(JSON.stringify(result));
  // 拟人输入：文本按小段经原生 insertText 写入（BossDOM.typeText 仅作兜底）
  assert.ok(result.insertChunks >= 1, `应通过原生 insertText 逐段输入，实际 ${result.insertChunks} 段`);
  assert.ok(result.typeCount <= 1, '兜底整段输入最多调用一次');
  assert.equal(result.enterCount, 0);
  assert.equal(result.sendButtonShown, true);
  assert.equal(result.sendButtonClicked, true);
  assert.equal(result.nativeInsertSucceeded, true);
  assert.equal(result.resumeOpened, true);
  assert.equal(result.continueClicked, true);
  assert.equal(result.findClickCount, reject?0:1);
  assert.deepEqual(result.findClickTexts, reject?[]:['求简历', '请求简历']);
  assert.equal(result.requestConfirmed, !reject);
  assert.equal(result.requestInitialTargeted, !reject);
  if(!reject)assert.ok(result.requestDelay >= 2500, `求简历点击过早：${result.requestDelay}ms`);
  assert.equal(result.modelSawResume, true);
  assert.equal(result.completed.actedCount, 1);
  assert.equal(result.completed.failedCount, 0);
  assert.equal(result.editorText.trim(), '');
  assert.match(result.outgoing, /李娜/);
  assert.equal(await page.evaluate(()=>window.__unsuitableClicks),0);
  assert.equal(await page.locator('.session-item').count(),1);
  if(reject)assert.match(result.outgoing,/暂不匹配/);
  assert.equal(await page.title(), 'BOSS 主动回复测试');
  assert.equal(await page.locator('body').innerText().then(text => /webpack|vite|application error/i.test(text)), false);
  assert.deepEqual(consoleIssues, []);

  await page.screenshot({
    path: path.join(process.env.TEMP, reject?'reply-decline-without-tag.png':'reply-trusted-input-send-button.png'),
    fullPage: true
  });
  await browser.close();
})().catch(async error => {
  console.error(error);
  process.exitCode = 1;
  // 断言失败也必须关掉浏览器，否则进程挂住（全量套件会卡死）
  try { await browserRef?.close(); } catch (e) { /* noop */ }
});
