const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright-core');
const { executablePath } = require('./browser.js');

// Browser plugin not available. Reuse the repository's headless Edge/Playwright harness.
// Flow: select the correct list -> operate one candidate -> confirm result -> close -> next.
(async()=>{
  const browser=await chromium.launch({executablePath:executablePath(),headless:true});
  try {
    const page=await browser.newPage({viewport:{width:1280,height:760}});
    await page.route('https://www.zhipin.com/**',route=>route.fulfill({contentType:'text/html',body:'<html></html>'}));
    await page.goto('https://www.zhipin.com/web/geek/chat');
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.setContent(`<html><head><title>工作流回归测试</title><style>
      body{font:16px Arial}.candidate-card-wrap{height:65px;width:300px;background:#eee;margin:8px}
      .resume-detail{position:fixed;left:360px;top:70px;width:600px;height:510px;background:#eafffa;z-index:10;padding:20px;display:none}
      .profile-close{position:fixed;right:20px;top:20px;width:42px;height:42px;z-index:12;display:none}
      .old{opacity:0;pointer-events:none;position:fixed;top:0;left:0}
      .chat-item{margin-left:180px;width:290px;height:70px;background:#eee;margin-top:10px}.preview{position:fixed;right:20px;top:90px}
      </style></head><body><h1>推荐牛人 · 沟通流程回归</h1>
      <button role="tab" id="new"><span>新招呼</span> 6</button><button role="tab" class="active" id="all">全部</button>
      ${Array.from({length:6},(_,i)=>`<div class="candidate-card-wrap" data-geek-id="${i}"><span class="name">候选人${i} 刚刚活跃</span><p>企业培训讲师，课程开发与现场授课经验丰富</p></div>`).join('')}
      <section class="resume-detail"><h2 class="candidate-name"></h2><p>${'个人优势：课程开发与企业培训。工作经历：企业讲师负责人才培养与教学实施。教育经历：本科人力资源专业。'.repeat(4)}</p><button class="greet">打招呼</button><button class="old">继续沟通</button></section>
      <button class="profile-close" title="关闭">×</button></body></html>`);
    await page.evaluate(()=>{
      window.events=[];window.greetings=[];window.closeAttempts=0;window.current=-1;
      const popup=document.querySelector('.resume-detail');
      document.querySelectorAll('.candidate-card-wrap').forEach((card,i)=>card.onclick=()=>{
        if(getComputedStyle(popup).display!=='none')throw new Error('Previous popup remains open');
        window.current=i;popup.style.display='block';
        popup.querySelector('.candidate-name').textContent='候选人'+i;
        popup.querySelector('.greet').textContent='打招呼';
        document.querySelector('.profile-close').style.display='block';
      });
      popup.querySelector('.greet').onclick=event=>{greetings.push(current);event.target.textContent='继续沟通';};
      function close(){
        closeAttempts++;
        if(current===3&&!window.replaced){
          window.replaced=true;
          const old=document.querySelector('.profile-close'),fresh=old.cloneNode(true);
          old.replaceWith(fresh);fresh.onclick=close;return;
        }
        popup.style.display='none';document.querySelector('.profile-close').style.display='none';
      }
      document.querySelector('.profile-close').onclick=close;
      document.querySelector('#new').onclick=()=>{document.querySelector('#all').className='';document.querySelector('#new').className='active';};
      window.chrome={runtime:{onMessage:{addListener(){}},sendMessage:async message=>{
        events.push(message);
        if(message.type==='MODEL_DECISION')return {ok:true,data:{jobId:'j',score:90,action:'invite',reason:'匹配'}};
        // 测试环境没有真实 chrome.debugger：CDP 可信点击必须走失败降级（合成事件）
        if(message.type==='CDP_CLICK')return {ok:false,error:'测试环境无 debugger'};
        return {ok:true};
      }},storage:{local:{get:async()=>({}),set:async()=>{}}}};
    });
    await page.addScriptTag({path:path.resolve('lib/constants.js')});
    await page.addScriptTag({path:path.resolve('content/greet.js')});
    await page.addScriptTag({path:path.resolve('content/reply.js')});
    let source=fs.readFileSync('content/recruitment.js','utf8');
    source=source.replace(/\}\)\(\);\s*$/,`window.testRecruitment={...greetWorkflow,...replyWorkflow,state,byTextLoose,click};})();`);
    await page.addScriptTag({content:source});
    const result=await page.evaluate(async()=>{
      const api=testRecruitment;
      Object.assign(api.state,{running:true,startedAt:Date.now(),config:{position:{id:'j',name:'培训讲师'},threshold:60,batchLimit:0}});
      await api.runReply().catch(error=>{if(!/会话列表/.test(error.message))throw error;});
      if(!BossDOM.selected(document.querySelector('#new')))throw new Error('Wrong tab');
      for(const card of document.querySelectorAll('.candidate-card-wrap'))await api.greetOne(card);
      return {greetings,closeAttempts,acted:api.state.actedCount,skipped:api.state.skippedCount,popupOpen:!!api.activeResumePopup()};
    });
    assert.deepEqual(result.greetings,[0,1,2,3,4,5]);
    assert.equal(result.closeAttempts,7);assert.equal(result.acted,6);assert.equal(result.skipped,0);assert.equal(result.popupOpen,false);

    // The first list entry is a promotional card; two DOM rows refer to the same person.
    await page.setContent(`<html><head><title>简历下载回归测试</title><style>
      body{font:16px Arial}.legacy-row{margin-left:180px;width:320px;height:76px;background:#eef;margin-top:12px}.preview{position:fixed;left:720px;top:80px}
      </style></head><body><h1>简历下载 · 提示卡排除与单次下载</h1><div class="chat-list">
      <div class="chat-item"><span class="name">主动沟通的人3人未回复 使用AI来帮你追聊，提醒牛人回复</span></div>
      <div class="legacy-row active"><strong>兰晶晶</strong><div>IT培训讲师</div><time>昨天</time></div>
      <div class="legacy-row"><strong>兰晶晶</strong><div>IT培训讲师</div><time>昨天</time></div></div>
      <button class="resume-btn-file" style="position:fixed;left:800px;top:30px">附件简历</button>
      <div class="resume-preview preview" style="display:none"><button id="download">下载</button></div>
      <button class="close" style="display:none;position:fixed;right:20px;top:20px">关闭</button></body></html>`);
    await page.evaluate(()=>{
      window.downloadClicks=0;window.requests=[];window.polls=0;window.ready=false;
      document.querySelector('.resume-btn-file').onclick=()=>{document.querySelector('.resume-preview').style.display='block';document.querySelector('.close').style.display='block';};
      document.querySelector('.close').onclick=()=>{document.querySelector('.resume-preview').style.display='none';document.querySelector('.close').style.display='none';};
      document.querySelector('#download').onclick=()=>{if(!ready)throw new Error('Rename not ready');downloadClicks++;};
      chrome.runtime.sendMessage=async message=>{
        if(message.type==='RENAME_DOWNLOAD'){await new Promise(r=>setTimeout(r,100));ready=true;requests.push(message.data);return {ok:true};}
        if(message.type==='DOWNLOAD_STATUS')return {ok:true,state:++polls<3?'in_progress':'complete',fileName:'IT培训讲师-兰晶晶-20260927.pdf'};
        // 测试环境没有真实 chrome.debugger：CDP 可信点击必须走失败降级（合成事件）
        if(message.type==='CDP_CLICK')return {ok:false,error:'测试环境无 debugger'};
        return {ok:true};
      };
    });
    source=fs.readFileSync('content/download.js','utf8');
    source=source.replace(/\}\)\(\);\s*$/,`window.testDownload={getConversationItems,extractCandidateInfo,downloadOnce,processAllConversations,ContentState,processConversation};})();`);
    await page.addScriptTag({content:source});
    const downloadResult=await page.evaluate(async()=>{
      const api=testDownload,rows=api.getConversationItems();
      const candidate=api.extractCandidateInfo(rows[0]);
      await api.processAllConversations(rows);
      return {names:rows.map(api.extractCandidateInfo).map(item=>item.name),candidate,downloadClicks,requests,polls,downloaded:api.ContentState.downloadedCount,failed:api.ContentState.failedCount};
    });
    assert.deepEqual(downloadResult.names,['兰晶晶','兰晶晶']);
    assert.equal(downloadResult.downloadClicks,1);assert.equal(downloadResult.requests.length,1);assert.equal(downloadResult.polls,3);
    assert.equal(downloadResult.requests[0].candidateName,'兰晶晶');
    assert.equal(downloadResult.downloaded,1);assert.equal(downloadResult.failed,0);
    // Failed switching must never reach a download (the old conversation remains visible).
    const failedSwitch=await page.evaluate(async()=>{
      document.querySelector('.active').classList.remove('active');
      const native=setTimeout;window.setTimeout=(fn,ms)=>native(fn,Math.min(ms,10));
      try {await testDownload.processConversation(testDownload.getConversationItems()[1],2,2);return '';}
      catch(error){return error.message;}finally{window.setTimeout=native;}
    });
    assert.match(failedSwitch,/未确认会话切换/);
    assert.equal(await page.evaluate(()=>downloadClicks),1);
    // Use a real browser mouse event to prove iframe coordinates land on its button.
    await page.evaluate(()=>{
      const frame=document.createElement('iframe');frame.id='frame-test';
      frame.style.cssText='position:fixed;left:650px;top:220px;width:350px;height:180px;border:4px solid teal';
      frame.srcdoc='<button style="margin:30px" onclick="document.body.dataset.trusted=event.isTrusted">iframe 新招呼</button>';
      document.body.appendChild(frame);
    });
    await page.frameLocator('#frame-test').locator('button').waitFor();
    // 无 CDP 后不再有坐标消息可抓，改为直接取 BossDOM 换算出的顶层视口坐标再真实点击。
    const coordinates=await page.evaluate(()=>{
      const point=BossDOM.resolvePoint(document.querySelector('#frame-test').contentDocument.querySelector('button'));
      return {x:point.x,y:point.y};
    });
    await page.mouse.click(coordinates.x,coordinates.y);
    assert.equal(await page.frameLocator('#frame-test').locator('body').getAttribute('data-trusted'),'true');
    await page.evaluate(()=>{document.querySelector('#frame-test').remove();});
    const blocked=await page.evaluate(async()=>{
      const mask=document.createElement('div');mask.style.cssText='position:fixed;inset:0;z-index:999;background:#0003';document.body.appendChild(mask);
      try{await BossDOM.click(document.querySelector('.resume-btn-file'));return '';}
      catch(error){return error.message;}finally{mask.remove();}
    });
    assert.match(blocked,/遮挡/);
    assert.deepEqual(errors,[]);
    const screenshot=path.join(process.env.TEMP,'boss-workflow-regressions.png');
    await page.screenshot({path:screenshot});
    console.log(JSON.stringify({result,downloadResult,failedSwitch,iframeTrustedClick:true,blocked,consoleErrors:errors,screenshot}));
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
