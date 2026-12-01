// 主动回复独立工作流；仅通过显式 context 使用公共能力。
(function(global){
  'use strict';
  global.BossRecruitmentModules ||= {};
  global.BossRecruitmentModules.reply=function(context){
  const {state,sleep,visible,documents,all,byText,byTextLoose,visibleReplyFilters,log,progress,persist,guard,click,waitUntil,modelDecision,candidateName,visibleResumePanel,readCompleteResumeText,formatResumeAbstract,getResumeCapture,clearResumeCapture}=context;
  const conversationFilterTexts=['全部','新招呼','沟通中','已约面','已获取简历','已交换电话','已交换微信','收藏','添加自定义标签','未读','批量'];

  function validConversationItem(el) {
    if(!visible(el)) return false;
    const rect=el.getBoundingClientRect();
    if(rect.height<36||rect.height>190||rect.width<100) return false;
    const text=(el.innerText||el.textContent||'').replace(/\s+/g,' ').trim();
    if(text.length<3||text.length>300) return false;
    const compact=text.replace(/\s+/g,'');
    if(conversationFilterTexts.some(label=>compact===label||new RegExp('^'+label+'\\d*\\+?$').test(compact))) return false;
    return true;
  }

  function conversationItems() {
    const configured=typeof SELECTORS!=='undefined'&&Array.isArray(SELECTORS.conversationItem)?SELECTORS.conversationItem:[];
    const selectors=[...configured,'[role="listitem"]','[class*="friend-item"]','[class*="geek-item"]','[class*="session-item"]','[data-geek-id]','[data-uid]'];
    const candidates=all(selectors.join(',')).filter(validConversationItem);
    const containerSelectors=[...(typeof SELECTORS!=='undefined'&&Array.isArray(SELECTORS.conversationList)?SELECTORS.conversationList:[]),
      '[class*="friend-list"]','[class*="geek-list"]','[class*="session-list"]','[class*="user-list"]'];
    for(const doc of documents()) {
      const containers=[...doc.querySelectorAll(containerSelectors.join(','))].filter(visible);
      for(const container of containers) {
        for(const el of container.querySelectorAll('li,a,div')) if(validConversationItem(el)) candidates.push(el);
      }
      if(!containers.length) {
        const width=doc.defaultView?.innerWidth||window.innerWidth;
        for(const el of doc.querySelectorAll('li,a,div')) {
          if(!validConversationItem(el)) continue;
          const rect=el.getBoundingClientRect();
          if(rect.left>=width*.1&&rect.left<=width*.58) candidates.push(el);
        }
      }
    }
    const merged=[];
    for(const el of candidates) {
      if(merged.includes(el)||merged.some(item=>item.contains(el))) continue;
      for(let i=merged.length-1;i>=0;i--) if(el.contains(merged[i])) merged.splice(i,1);
      merged.push(el);
    }
    return merged;
  }

  async function waitForConversationItems(timeout=12000) {
    const started=Date.now();let lastCount=-1,stableRounds=0;
    while(Date.now()-started<timeout) {
      guard();
      const items=conversationItems();
      if(items.length&&items.length===lastCount) {
        stableRounds++;
        if(stableRounds>=2) return items;
      } else stableRounds=0;
      lastCount=items.length;
      await sleep(500);
    }
    return conversationItems();
  }

  function currentChatArea() {
    return all('.chat-wrap,.chat-detail,.chat-content,.message-list,[class*="message-list"],[class*="chat-content"]')
      .filter(el=>visible(el)&&(el.innerText||'').trim().length>0)
      .sort((a,b)=>{
        const ar=a.getBoundingClientRect(),br=b.getBoundingClientRect();
        return br.width*br.height-ar.width*ar.height;
      })[0]||null;
  }

  function messageSender(el,area) {
    let node=el;
    while(node&&node!==area.parentElement) {
      const marker=`${node.className||''} ${node.getAttribute?.('data-from')||''} ${node.getAttribute?.('data-sender')||''} ${node.getAttribute?.('data-owner')||''}`.toLowerCase();
      if(/item-myself|\bmyself\b|message-self|\bmine\b|\bself\b|from-me|\bme\b|recruiter|boss-message/.test(marker)) return 'self';
      if(/item-friend|message-other|\bother\b|candidate|\bgeek\b|from-user|\bleft\b/.test(marker)) return 'candidate';
      if(node===area) break;
      node=node.parentElement;
    }
    const rect=el.getBoundingClientRect(),box=area.getBoundingClientRect();
    if(rect.width<box.width*.9) {
      const center=rect.left+rect.width/2;
      if(center>box.left+box.width*.58) return 'self';
      if(center<box.left+box.width*.42) return 'candidate';
    }
    return 'unknown';
  }

  function avatarReplyState(area) {
    const box=area.getBoundingClientRect();
    const raw=[...area.querySelectorAll('img,[class*="avatar"],[class*="head-img"],[class*="user-head"],[class*="head-photo"]')]
      .filter(visible).map(el=>({el,rect:el.getBoundingClientRect()}))
      .filter(item=>item.rect.width>=16&&item.rect.width<=96&&item.rect.height>=16&&item.rect.height<=96);
    const avatars=[];
    for(const item of raw) {
      const centerX=item.rect.left+item.rect.width/2,centerY=item.rect.top+item.rect.height/2;
      if(avatars.some(existing=>Math.abs(existing.centerX-centerX)<6&&Math.abs(existing.centerY-centerY)<6)) continue;
      avatars.push({el:item.el,centerX,centerY});
    }
    const left=avatars.filter(item=>item.centerX<=box.left+box.width*.42);
    const right=avatars.filter(item=>item.centerX>=box.left+box.width*.58);
    if(!left.length&&!right.length) return null;
    const context=(area.innerText||area.textContent||'').replace(/\n{3,}/g,'\n\n').trim();
    const lines=context.split('\n').map(x=>x.trim()).filter(x=>x&&!/^\d{1,2}:\d{2}$/.test(x));
    const lastCandidateText=lines.slice(-3).join(' ').slice(0,500);
    if(right.length) return {replied:true,context,lastCandidateText:'',
      reason:`检测到 ${right.length} 条右侧招聘方头像发言`,avatarCounts:{left:left.length,right:right.length}};
    return {replied:false,context,lastCandidateText,
      reason:`检测到 ${left.length} 条左侧求职者头像发言，未检测到右侧招聘方发言`,avatarCounts:{left:left.length,right:0}};
  }

  function conversationReplyState() {
    const area=currentChatArea();
    if(!area) return {replied:null,context:'',lastCandidateText:'',reason:'未找到聊天消息区域'};
    const avatarState=avatarReplyState(area);
    if(avatarState) return avatarState;
    const selector='.message-item,.item-myself,.item-friend,[class*="message-item"],[data-from],[data-sender],[data-owner]';
    const entries=[...area.querySelectorAll(selector)].filter(el=>visible(el)&&(el.innerText||el.textContent||'').trim());
    const unique=[];
    for(const el of entries) {
      if(unique.some(item=>item.contains(el))) continue;
      for(let i=unique.length-1;i>=0;i--) if(el.contains(unique[i])) unique.splice(i,1);
      unique.push(el);
    }
    const messages=unique.map(el=>({sender:messageSender(el,area),text:(el.innerText||el.textContent||'').replace(/\s+/g,' ').trim()}));
    if(!messages.length) {
      const text=(area.innerText||area.textContent||'').trim();
      return {replied:null,context:text,lastCandidateText:'',reason:'未识别到可判断发送方的消息气泡'};
    }
    const last=messages[messages.length-1];
    const lastCandidate=[...messages].reverse().find(item=>item.sender==='candidate');
    return {replied:last.sender==='self'?true:(last.sender==='candidate'?false:null),
      context:messages.slice(-12).map(item=>`${item.sender==='self'?'招聘方':(item.sender==='candidate'?'求职者':'未知')}：${item.text}`).join('\n'),
      lastCandidateText:lastCandidate?.text||'',reason:last.sender==='unknown'?'无法判断最后一条消息的发送方':''};
  }

  function onlineResumeButton() {
    const exact=actionButton(['在线简历','查看简历']);
    if(exact)return exact;
    const selectors=typeof SELECTORS!=='undefined'&&Array.isArray(SELECTORS.onlineResumeBtn)?SELECTORS.onlineResumeBtn:[];
    return selectors.length?all(selectors.join(',')).find(el=>visible(el)&&/在线简历|查看简历/.test((el.innerText||el.textContent||'').trim())):null;
  }

  function continueChatButton(root) {
    const preferred=actionButton(['继续沟通'],root);
    if(preferred)return preferred;
    const labels=all('button,a,[role="button"],span,div',root).filter(el=>
      visible(el)&&(el.innerText||el.textContent||'').replace(/\s+/g,'').trim()==='继续沟通'
    );
    const controls=[];
    for(const label of labels){
      const control=label.closest('button,a,[role="button"]')||label;
      if(visible(control)&&!controls.includes(control))controls.push(control);
    }
    return controls.sort((a,b)=>{
      const semanticA=a.matches('button,a,[role="button"]')?0:1;
      const semanticB=b.matches('button,a,[role="button"]')?0:1;
      const ar=a.getBoundingClientRect(),br=b.getBoundingClientRect();
      return semanticA-semanticB||br.left-ar.left;
    })[0]||null;
  }

  function actionButton(texts,root,preferBottom=false) {
    const wanted=Array.isArray(texts)?texts:[texts];
    const controls=[];
    for(const label of all('button,a,[role="button"],span,div',root)){
      if(!visible(label)||!wanted.includes((label.innerText||label.textContent||'').trim()))continue;
      const control=label.closest('button,a,[role="button"]')||label;
      const style=control.ownerDocument.defaultView?.getComputedStyle(control);
      const disabled=control.disabled||control.getAttribute('aria-disabled')==='true'||/(?:^|\s)(?:is-)?disabled(?:\s|$)/i.test(String(control.className||''))||style?.pointerEvents==='none';
      if(visible(control)&&!disabled&&!controls.includes(control))controls.push(control);
    }
    return controls.sort((a,b)=>{
      const semanticA=a.matches('button,a,[role="button"]')?0:1;
      const semanticB=b.matches('button,a,[role="button"]')?0:1;
      const ar=a.getBoundingClientRect(),br=b.getBoundingClientRect();
      const docA=a.ownerDocument,docB=b.ownerDocument;
      const viewA=docA.defaultView,viewB=docB.defaultView;
      const hitA=ar.left>=0&&ar.top>=0&&ar.right<=(viewA?.innerWidth||0)&&ar.bottom<=(viewA?.innerHeight||0)&&(()=>{
        const top=docA.elementFromPoint(ar.left+ar.width/2,ar.top+ar.height/2);
        return !!top&&(top===a||a.contains(top)||top.contains(a));
      })();
      const hitB=br.left>=0&&br.top>=0&&br.right<=(viewB?.innerWidth||0)&&br.bottom<=(viewB?.innerHeight||0)&&(()=>{
        const top=docB.elementFromPoint(br.left+br.width/2,br.top+br.height/2);
        return !!top&&(top===b||b.contains(top)||top.contains(b));
      })();
      return Number(hitB)-Number(hitA)||semanticA-semanticB||(preferBottom?br.top-ar.top:ar.width*ar.height-br.width*br.height);
    })[0]||null;
  }

  function chatEditor(requireInteractable=false) {
    const editors=all('textarea,[contenteditable="true"],.conversation-editor').filter(visible);
    if(!requireInteractable)return editors[0]||null;
    return editors.find(editor=>{
      const rect=editor.getBoundingClientRect();
      const x=Math.max(rect.left+1,Math.min(rect.right-1,rect.left+rect.width/2));
      const y=Math.max(rect.top+1,Math.min(rect.bottom-1,rect.top+rect.height/2));
      const top=editor.ownerDocument.elementFromPoint(x,y);
      return !!top&&(top===editor||editor.contains(top)||top.contains(editor));
    })||null;
  }

  async function readOnlineResumeAndContinue(name) {
    const button=onlineResumeButton();
    if(!button)throw new Error(`${name}：未找到“在线简历”按钮`);
    log(`${name}：正在打开在线简历…`,'info');
    clearResumeCapture();
    const openedAt=Date.now();
    await click(button);
    const source=await waitUntil(()=>{
      if(getResumeCapture()?.time>=openedAt)return {kind:'frame',data:getResumeCapture().data};
      const panel=visibleResumePanel();
      return panel?{kind:'dom',panel}:null;
    },18000);
    if(!source)throw new Error(`${name}：在线简历 canvas 已打开，但未收到 iframe 的结构化简历数据`);
    let resumeText;
    if(source.kind==='frame'){
      resumeText=formatResumeAbstract(source.data);
      log(`${name}：已收到在线简历 iframe 解密后的结构化摘要`,'info');
    }else{
      log(`${name}：已识别 DOM 简历正文，正在等待并滚动读取完整内容…`,'info');
      resumeText=await readCompleteResumeText(source.panel);
    }
    const resumeLabels=['基本信息','个人优势','期望职位','求职期望','工作经历','项目经历','项目经验','教育经历','技能','资格证书'];
    const detectedSections=resumeLabels.filter(label=>resumeText.includes(label));
    const minimumLength=source.kind==='frame'?60:120;
    if(resumeText.length<minimumLength||detectedSections.length<2){
      throw new Error(`${name}：在线简历读取不完整（${resumeText.length} 字，识别到 ${detectedSections.length} 个简历区块），已停止本候选人的模型匹配`);
    }
    const continueButton=continueChatButton(source.panel)||continueChatButton();
    if(!continueButton)throw new Error(`${name}：在线简历中未找到“继续沟通”按钮`);
    await click(continueButton);
    const enteredConversation=await waitUntil(()=>chatEditor(true),8000);
    if(!enteredConversation)throw new Error(`${name}：点击“继续沟通”后未进入可操作的会话栏`);
    await sleep(500);guard();
    const sourceLabel=source.kind==='frame'?'结构化摘要':'DOM 正文';
    log(`${name}：已读取在线简历${sourceLabel} ${resumeText.length} 字（${detectedSections.join('、')}）并进入会话栏`,'success');
    return resumeText;
  }

  function resumeRequestDialog() {
    const prompt=/(?:确定|确认)向.*(?:索取|获取)简历吗|索取简历吗/;
    const candidates=[];
    for(const label of all('p,span,div')){
      if(!visible(label)||!prompt.test((label.innerText||label.textContent||'').replace(/\s+/g,'')))continue;
      let node=label;
      while(node&&node!==node.ownerDocument.body&&node!==node.ownerDocument.documentElement){
        const text=(node.innerText||node.textContent||'').replace(/\s+/g,'');
        const rect=node.getBoundingClientRect();
        if(prompt.test(text)&&actionButton(['确定','确认'],node)&&rect.width>=160&&rect.width<=720&&rect.height>=70&&rect.height<=460){
          candidates.push({el:node,area:rect.width*rect.height});
        }
        node=node.parentElement;
      }
    }
    if(candidates.length)return candidates.sort((a,b)=>a.area-b.area)[0].el;
    const selector='[role="dialog"],[class*="dialog"],[class*="modal"],[class*="popover"],[class*="popper"]';
    return all(selector).find(el=>visible(el)&&prompt.test((el.innerText||el.textContent||'').replace(/\s+/g,'')))||null;
  }

  function resumeRequestSuccessVisible() {
    return documents().some(doc=>/简历请求已发送/.test(doc.body?.innerText||''));
  }

  async function requestResumeAndConfirm(name) {
    if(resumeRequestSuccessVisible())return true;
    log(`${name}：消息发送完成，等待“求简历”按钮解锁…`,'info');
    await sleep(2500);guard();
    const request=await waitUntil(()=>actionButton(['求简历','请求简历'],null,true),5000);
    if(!request)throw new Error(`${name}：模型建议索取简历，但未找到“求简历”按钮`);
    await click(request);
    let dialog=await waitUntil(()=>resumeRequestDialog(),2500);
    if(!dialog){
      log(`${name}：首次点击“求简历”未弹出确认框，正在重新定位并重试点击…`,'info');
      const retry=await BossDOM.clickByText(['求简历','请求简历'],
        {tag:'button,a,[role="button"]',leftMin:0.2,leftMax:0.98,topMin:0.55,topMax:0.99,preferBottom:true}).catch(()=>null);
      if(!retry){
        const current=actionButton(['求简历','请求简历'],null,true);
        if(current)await click(current);
      }
      // 效果核验：以确认弹窗是否出现为准，而非点击本身是否发出。
      dialog=await waitUntil(()=>resumeRequestDialog(),6000);
      if(!dialog&&retry)log(`${name}：重试点击目标 ${retry.tag}.${retry.cls||''}，坐标 (${retry.x}, ${retry.y})`,'warn');
    }
    if(!dialog)throw new Error(`${name}：点击“求简历”后未出现确认弹窗`);
    const confirm=actionButton(['确定','确认'],dialog);
    if(!confirm)throw new Error(`${name}：求简历弹窗中未找到“确定”按钮`);
    await click(confirm);
    const confirmed=await waitUntil(()=>{
      const closed=!dialog.isConnected||!visible(dialog);
      return closed&&resumeRequestSuccessVisible();
    },8000);
    if(!confirmed)throw new Error(`${name}：未同时确认弹窗消失和“简历请求已发送”提示`);
    log(`${name}：已确认简历请求发送成功`,'success');
    return true;
  }

  function editorText(editor) {
    if(editor instanceof HTMLTextAreaElement||editor instanceof HTMLInputElement) return editor.value||'';
    return editor.innerText||editor.textContent||'';
  }

  function sendButton() {
    const selector='button[type="submit"],[class*="send-btn"],[class*="btn-send"],[aria-label*="发送"],[title*="发送"]';
    return all(selector).find(visible)||byText(['发送','发送消息'],null,'button,a,span,div');
  }

  async function waitForSendConfirmation(editor,text,before,timeout=5000) {
    const started=Date.now();
    const signature=String(text||'').replace(/\s+/g,'').slice(0,24);
    while(Date.now()-started<timeout) {
      if(!editor.isConnected||!editorText(editor).trim()) return true;
      const after=(currentChatArea()?.innerText||'').replace(/\s+/g,'');
      if(after!==before&&signature&&after.includes(signature)) return true;
      await sleep(250);
    }
    return false;
  }

  // ==================== 反风控：风控探测 / 拟人节奏 / 拟人输入 ====================
  // 触发人工验证的三大机器特征：①等间隔连续操作 ②全程零鼠标活动 ③整段文本一次性插入。
  // 这里逐一化解，并在任何风控提示出现时立即停手（继续操作只会加重限制）。
  const RISK_HINT=/(安全验证|滑块验证|图形验证|请完成验证|关闭验证|刷新验证|操作频繁|请稍后再试|今日次数已达上限|稍后重试|开聊权益不足|账号异常|异常操作|身份验证|请输入验证码)/;
  const rand=(min,max)=>Math.round(min+Math.random()*Math.max(0,max-min));

  // 是否已请求停止（state.stop 由停止指令或风控命中置位）
  function ContentStopped(){ return !!state.stop; }

  function riskSignal(){
    if(/zhipin\.com\/web\/common\/security|_security_check/.test(location.href))return '页面已跳转到安全验证';
    const text=(document.body?.innerText||'').slice(0,4000);
    const hit=RISK_HINT.exec(text);
    return hit?`平台风控提示「${hit[0]}」`:'';
  }

  function assertNoRisk(where){
    const signal=riskSignal();
    if(!signal)return;
    state.stop=true;
    throw new Error(`${signal}（${where}），已立即停止本轮操作以避免账号被限制；请手动完成验证并稍等片刻后再开始。`);
  }

  // 轻微鼠标移动 + 列表滚动：打破"全程无外设活动"的机器特征（合成事件，无副作用）。
  function idleGesture(){
    try{
      if(Math.random()<0.5){
        const scroller=document.querySelector('[class*="chat-list"],[class*="session-list"],[class*="list-scroll"]')||document.scrollingElement;
        if(scroller)scroller.scrollTop=(scroller.scrollTop||0)+rand(-80,80);
      }
      const x=rand(Math.round(window.innerWidth*0.3),Math.round(window.innerWidth*0.8));
      const y=rand(Math.round(window.innerHeight*0.2),Math.round(window.innerHeight*0.8));
      const target=document.elementFromPoint(x,y)||document.body;
      for(const node of [document,target]){
        node.dispatchEvent(new MouseEvent('mousemove',{bubbles:true,clientX:x,clientY:y}));
      }
    }catch(e){/* 手势失败不影响主流程 */}
  }

  // 打开会话后的"看两眼"停顿
  async function humanOpenPause(){
    assertNoRisk('打开会话后');
    idleGesture();
    await sleep(rand(ANTI_RISK.OPEN_MIN,ANTI_RISK.OPEN_MAX));
  }

  // 会话之间的间隔：基础随机 + 随处理数量递增 + 偶发长空闲 + 每 N 个长休息
  // last=true 表示这是本轮最后一个会话，不必再"慢慢休息"，直接收尾。
  async function humanGap(last=false){
    assertNoRisk('会话间隔');
    if(last||ContentStopped()){
      idleGesture();
      await sleep(rand(600,1400));
      return;
    }
    const factor=Math.min(ANTI_RISK.RAMP_MAX,1+(state.actedCount||0)*ANTI_RISK.RAMP);
    let ms=Math.round(rand(ANTI_RISK.GAP_MIN,ANTI_RISK.GAP_MAX)*factor);
    let why=`已处理 ${state.actedCount} 个`;
    if(state.actedCount>0&&state.actedCount%ANTI_RISK.BATCH_EVERY===0){
      ms+=rand(ANTI_RISK.BATCH_MIN,ANTI_RISK.BATCH_MAX);
      why+=`，触发每 ${ANTI_RISK.BATCH_EVERY} 个的长休息`;
    }else if(Math.random()<ANTI_RISK.IDLE_CHANCE){
      ms+=rand(ANTI_RISK.IDLE_MIN,ANTI_RISK.IDLE_MAX);
      why+='，本次随机长空闲';
    }
    idleGesture();
    if(ms>=12000)log(`反风控：${why}，本次停顿 ${Math.round(ms/1000)} 秒`,'info');
    await sleep(ms);
    idleGesture();
  }

  // 拟人输入：按 1~4 字的小段逐段插入并随机停顿，而不是整段一次 insertText。
  async function humanType(editor,text){
    const body=String(text||'');
    if(!body)return;
    const started=Date.now();
    let index=0;
    while(index<body.length){
      const chunk=body.slice(index,index+(1+Math.floor(Math.random()*4)));
      let inserted=false;
      try{inserted=document.execCommand('insertText',false,chunk);}catch(e){inserted=false;}
      if(!inserted)break;
      index+=chunk.length;
      await sleep(rand(ANTI_RISK.TYPE_MIN,ANTI_RISK.TYPE_MAX));
      if(Date.now()-started>ANTI_RISK.TYPE_BUDGET)break;
    }
    // 剩余部分一次性补齐（拟人输入超预算或 execCommand 不可用时兜底）
    if(index<body.length){
      const rest=body.slice(index);
      let inserted=false;
      try{inserted=document.execCommand('insertText',false,rest);}catch(e){inserted=false;}
      if(!inserted)BossDOM.typeText(editor,rest);
    }
  }

  async function typeText(editor,text) {
    editor.scrollIntoView({block:'center'});
    editor.focus();
    await click(editor);
    editor.focus();

    // 本地输入：拟人逐段插入（触发页面自身的 input 链路，同时避免整段插入的机器特征）。
    await humanType(editor,text);

    // 效果核验：必须以编辑器真实文本为准，不能信任"输入事件已发出"。
    const expected=String(text).replace(/\s+/g,'');
    const started=Date.now();
    while(Date.now()-started<2500) {
      if(editorText(editor).replace(/\s+/g,'').includes(expected)) return;
      await sleep(100);
    }
    throw new Error('消息输入事件已发出，但聊天编辑器未接收文本');
  }

  async function sendText(text) {
    const editor=chatEditor(true)||chatEditor();
    if(!editor) throw new Error('未找到聊天输入框');
    assertNoRisk('发送消息前');
    await typeText(editor,text);
    // 给页面状态管理和发送按钮渲染留出时间。
    await sleep(600);
    const before=(currentChatArea()?.innerText||'').replace(/\s+/g,'');
    const send=sendButton();
    if(send) {
      await click(send);
      if(await waitForSendConfirmation(editor,text,before,3500)) return;
      editor.focus();
    }

    // BOSS 的部分编辑器不显示发送按钮，只接受回车；本地合成 KeyboardEvent 兜底。
    // 是否发送成功统一由 waitForSendConfirmation 按"消息出现在会话中"核验。
    BossDOM.pressEnter(editor);
    if(await waitForSendConfirmation(editor,text,before,5000)){
      assertNoRisk('发送消息后');
      return;
    }

    throw new Error('消息已填写，但未确认发送成功；请保持 BOSS 会话页在当前标签并重试。');
  }

  async function runReply() {
    progress('切换到新招呼');
    if(!/chat/i.test(location.href+document.body.innerText.slice(0,500)))
      throw new Error('请先在 BOSS 直聘打开“沟通”页面，再开始自动回复。');
    const newGreeting=byTextLoose(['新招呼','新的招呼','新打招呼']);
    if(!newGreeting) {
      const filters=visibleReplyFilters();
      throw new Error(`未找到“新招呼”标签${filters.length?`；当前可见：${filters.join('、')}`:'；请确认左侧会话筛选区已加载完成'}`);
    }
    for(let attempt=0;attempt<3;attempt++) {
      const tab=byTextLoose(['新招呼','新的招呼','新打招呼']);
      if(BossDOM.selected(tab))break;
      await click(tab);
      if(await waitUntil(()=>BossDOM.selected(byTextLoose(['新招呼','新的招呼','新打招呼'])),2500))break;
      log('尚未确认“新招呼”标签选中，重新定位标签…','warn');
    }
    if(!BossDOM.selected(byTextLoose(['新招呼','新的招呼','新打招呼'])))
      throw new Error('未确认“新招呼”标签选中，已停止，避免处理其他会话列表');
    await sleep(800);
    log('正在等待“新招呼”会话列表加载…');
    const initialItems=await waitForConversationItems();
    if(!initialItems.length) throw new Error('已切换到“新招呼”，但未加载到会话列表；请确认列表中存在会话，并等待页面加载完成后重试。');
    log(`已加载 ${initialItems.length} 个新招呼会话，开始逐个检查`,'success');
    let loops=0;
    // 是否已回复的唯一判定依据：点开会话查看消息气泡/头像（conversationReplyState），
    // 不依赖历史运行记录；seen 防止本轮重复打开同一会话，sentKeys 防止判定失误导致重复发送。
    // 会话 key 优先用稳定标识（data-geek-id / 会话链接），同名或解析抖动都不会重复处理。
    const seen=new Set();const sentKeys=new Set();
    const keyOf=(el)=>{
      const id=el.getAttribute('data-geek-id')||el.getAttribute('data-uid')||el.getAttribute('data-id');
      if(id)return 'id:'+id;
      const href=el.getAttribute('href')||el.querySelector('a[href]')?.getAttribute('href');
      if(href&&/geek|chat|friend/i.test(href))return 'href:'+href.split('?')[0];
      return 'name:'+candidateName(el);
    };
    while(state.scannedCount<state.config.batchLimit&&loops<state.config.batchLimit*3){
      guard(); loops++;
      const items=conversationItems();
      if(!items.length) break;
      const item=items.find(el=>!seen.has(keyOf(el)));
      if(!item){
        log(`“新招呼”列表已全部遍历完成（本轮检查 ${state.scannedCount} 个会话），运行结束`,'success');
        progress('新招呼已全部遍历');
        break;
      }
      const key=keyOf(item);
      const name=candidateName(item);
      // 打开会话前后各做一次风控探测，命中立即停手（继续点只会加重限制）。
      assertNoRisk('打开会话前');
      await click(item);
      await humanOpenPause();
      guard();
      seen.add(key);
      state.scannedCount++;
      if(sentKeys.has(key)){
        state.skippedCount++;log(`跳过 ${name}：本轮已向该会话发送过消息，不重复发送`,'warn');
        await persist();progress('正在巡检新招呼会话');continue;
      }
      const replyState=conversationReplyState();
      if(replyState.replied===true){
        state.skippedCount++;log(`跳过 ${name}：${replyState.reason}，判定已回复求职者`,'warn');
        await persist();progress('正在巡检新招呼会话');continue;
      }
      if(replyState.replied===null){
        state.skippedCount++;log(`跳过 ${name}：${replyState.reason}，为避免重复发送已安全跳过`,'warn');
        await persist();progress('正在巡检新招呼会话');continue;
      }
      log(`${name}：${replyState.reason}，继续进行岗位匹配`,'info');
      try{
        const conversationText=replyState.context+'\n'+(item.innerText||item.textContent||'');
        const resumeText=await readOnlineResumeAndContinue(name);
        const text=`会话信息：\n${conversationText}\n\n在线简历：\n${resumeText}`;
        log(`${name}：正在结合岗位与在线简历调用模型匹配并生成回复…`,'info');
        const match=await modelDecision(text,name);
        log(`${name}：模型匹配 ${match.job.name}，得分 ${match.score}；${match.reason}`);
        if(match.action==='skip'||(match.action==='invite'&&match.score<state.config.threshold)){
          state.skippedCount++;state.failures=0;
          log(`跳过 ${name}：模型建议不发送消息，或邀约分数低于阈值`,'warn');
          await persist();progress('正在巡检新招呼会话');continue;
        }
        if(!match.reply) throw new Error('模型未生成可发送的回复文案');
        if(match.action==='invite'&&match.score>=state.config.threshold){
          state.matchedCount++;
          await sendText(match.reply);
          sentKeys.add(key); // 消息确认发出后登记：即使会话 key 解析抖动导致重复打开，也只会跳过，绝不重复发送。
          // 是否索取附件简历由模型输出的 requestResume 决定；未返回该字段时按旧行为索取，只有显式 false 才跳过。
          if(match.requestResume===false){
            log(`已向 ${name} 发送个性化邀约；模型不建议索取附件简历，已跳过“求简历”`,'success');
          }else{
            await requestResumeAndConfirm(name);
            log(`已向 ${name} 发送个性化邀约并确认简历请求已发送`,'success');
          }
        }else{
          await sendText(match.reply);
          sentKeys.add(key);
          log(`已根据模型筛选结果向 ${name} 发送婉拒`,'success');
        }
        state.actedCount++;state.failures=0;
      }catch(e){
        state.failures++;state.failedCount++;log(`${name}：${e.message}`,'error');
        if(state.failures>=3) throw new Error('连续 3 次操作失败，已自动停止。');
      }
      await persist();progress('正在巡检新招呼会话');
      // 会话间隔不再固定 3~8 秒：改为随处理数量递增 + 随机抖动 + 偶发长空闲。
      await humanGap(state.scannedCount>=(state.config?.batchLimit||0));
    }
  }

  return {runReply};
  };
})(globalThis);
