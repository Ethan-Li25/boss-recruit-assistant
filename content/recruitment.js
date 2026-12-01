/**
 * BOSS 招聘沟通工作流：推荐牛人触达 + 新招呼自动回复。
 * 运行在扩展 isolated world，仅操作当前已登录的 BOSS 页面，不负责登录或绕过验证。
 */
(function () {
  'use strict';
  if (window.__BOSS_RECRUITMENT_LOADED__) return;
  window.__BOSS_RECRUITMENT_LOADED__ = true;

  const state = {
    running:false, stop:false, mode:'greet', startedAt:0, failures:0,
    scannedCount:0, matchedCount:0, actedCount:0, skippedCount:0, failedCount:0,
    processed:[], dailyBase:0, totalBase:0, config:null
  };
  let resumeFrameCapture=null;
  const sleep = ms => new Promise(r=>setTimeout(r,ms));
  const visible = el => BossDOM.visible(el);

  // BOSS 的聊天页在线简历由同源 iframe + wasm 绘制到 canvas，正文没有 DOM 文本。
  // 渲染完成后 iframe 会向父页面公开发送 IFRAME_DONE.abstractData，其中包含解密后的结构化简历摘要。
  window.addEventListener('message',event=>{
    if(event.origin!==location.origin)return;
    const packet=event.data;
    const abstractData=packet?.type==='IFRAME_DONE'&&packet?.data?.abstractData;
    if(!abstractData||typeof abstractData!=='object')return;
    resumeFrameCapture={time:Date.now(),data:abstractData};
  });

  function documents() {
    const result=[document];
    for(const frame of document.querySelectorAll('iframe')){
      try { if(frame.contentDocument) result.push(frame.contentDocument); } catch(e) { /* cross origin */ }
    }
    return result;
  }

  function all(selector,root) {
    const out=[];
    for(const doc of root?[root]:documents()) out.push(...doc.querySelectorAll(selector));
    return out;
  }

  function byText(texts,root,tags='button,a,span,div,li') {
    const wanted=Array.isArray(texts)?texts:[texts];
    return all(tags,root).find(el=>visible(el)&&wanted.some(t=>(el.innerText||el.textContent||'').trim()===t));
  }

  function normalizedLabel(value) {
    return String(value||'').replace(/[\s·•|｜:：()（）\[\]【】]/g,'').trim();
  }

  function byTextLoose(texts,root,tags='[role="tab"],button,a,li,span,div') {
    const wanted=(Array.isArray(texts)?texts:[texts]).map(normalizedLabel).filter(Boolean);
    const candidates=[];
    const seen=new Set();
    const matchesFilter=text=>wanted.some(value=>{
      if(!text.startsWith(value)) return false;
      const suffix=text.slice(value.length);
      return /^(?:\d+\+?|未读\d*\+?|new\d*\+?)*$/i.test(suffix);
    });
    for(const el of all(tags,root)) {
      if(!visible(el)) continue;
      const text=normalizedLabel(el.innerText||el.textContent||'');
      if(!text||text.length>40||!matchesFilter(text)) continue;
      const semantic=el.closest('button,a,[role="tab"],li');
      const control=semantic&&matchesFilter(normalizedLabel(semantic.innerText||semantic.textContent||''))?semantic:el;
      if(seen.has(control)||!visible(control)) continue;
      seen.add(control);
      const controlText=normalizedLabel(control.innerText||control.textContent||'');
      if(!controlText||controlText.length>50||!matchesFilter(controlText)) continue;
      const exact=wanted.some(value=>controlText===value);
      const isSemantic=control.matches('button,a,[role="tab"]');
      const inTab=!!control.closest('[role="tablist"],[class*="tab"],[class*="filter"],[class*="label-list"],[class*="label-item"]');
      const area=control.getBoundingClientRect().width*control.getBoundingClientRect().height;
      candidates.push({el:control,score:(inTab?0:100)+(isSemantic?0:20)+(exact?0:10)+controlText.length/100+Math.min(area,100000)/100000});
    }
    return candidates.sort((a,b)=>a.score-b.score)[0]?.el||null;
  }

  function visibleReplyFilters() {
    return [...new Set(all('[role="tab"],button,a,li,span')
      .filter(visible).map(el=>(el.innerText||el.textContent||'').replace(/\s+/g,' ').trim())
      .filter(text=>text.length<=30&&/招呼|未读/.test(text)))].slice(0,8);
  }

  function log(message,level='info') {
    chrome.runtime.sendMessage({type:MSG.LOG,data:{workflow:'recruitment',message,level}}).catch(()=>{});
  }

  function progress(phaseText) {
    chrome.runtime.sendMessage({type:MSG.PROGRESS,data:{
      workflow:'recruitment',phase:state.running?'recruiting':PHASE.IDLE,phaseText,
      scannedCount:state.scannedCount,matchedCount:state.matchedCount,
      actedCount:state.actedCount,downloadedCount:state.actedCount,
      skippedCount:state.skippedCount,failedCount:state.failedCount,
      totalConversations:state.config?.batchLimit||0
    }}).catch(()=>{});
  }

  async function persist() {
    const today=new Date().toISOString().slice(0,10);
    const positionKey=currentPositionKey(state.config);
    const saved={
      recordVersion:2,mode:state.mode,date:today,positionName:state.config?.position?.name||'',
      positionKey,
      scannedCount:state.scannedCount,matchedCount:state.matchedCount,
      actedCount:state.actedCount,skippedCount:state.skippedCount,
      failedCount:state.failedCount,processed:state.processed.slice(-500),
      dailyActed:state.dailyBase+state.actedCount,totalActed:state.totalBase+state.actedCount
    };
    await chrome.storage.local.set({[STORAGE_KEYS.RECRUITMENT_STATE]:saved});
  }

  // 牛人触达与主动回复统一使用「全部已保存岗位」做多岗位择优 (DR-3 / CR-1)。
  function activeJobs(config) {
    const positions=Array.isArray(config?.positions)&&config.positions.length?config.positions:[config?.position];
    return positions.filter(job=>job&&job.name);
  }

  function currentPositionKey(config) {
    return activeJobs(config).map(job=>job.name).sort().join('|');
  }

  function guard() {
    const text=documents().map(d=>d.body?.innerText||'').join('\n');
    if(location.href.includes('_security_check')||/安全验证|滑块验证|图形验证|关闭验证|刷新验证/.test(text))
      throw new Error('检测到安全验证，已暂停。请手动完成验证后重新开始。');
    if(/操作频繁|请稍后再试|今日次数已达上限|稍后重试|开聊权益不足/.test(text))
      throw new Error('检测到平台限制或操作频繁提示，已停止本轮操作。');
    if(/\/login|\/signin/.test(location.href)||all('[class*="login-form"],[class*="signin"]').some(visible))
      throw new Error('登录状态已失效，请重新登录后再开始。');
    if(Date.now()-state.startedAt>30*60*1000) throw new Error('本轮已运行 30 分钟，按安全策略自动停止。');
    if(state.stop) throw new Error('__STOP__');
  }

  async function click(el) {
    if(!el) return false;
    return BossDOM.click(el);
  }

  async function waitUntil(check,timeout=6000,interval=200) {
    const started=Date.now();let value;
    while(Date.now()-started<timeout){
      guard();
      try{value=check();if(value)return value;}catch(e){}
      await sleep(interval);
    }
    return null;
  }

  // 现场反馈模型请求 73 秒仍超时：输入体积的大头不是简历，而是「全部已保存岗位的完整 JD」
  // （model-api 最多接受 30 个岗位）。这里按岗位名/JD 与简历的关键词重合度做本地预筛，
  // 只把最可能匹配的若干个交给模型；岗位本来就不多时行为完全不变。
  const MODEL_JOB_LIMIT=8;
  function jobRelevance(job,text){
    const body=String(text||'');
    if(!body)return 0;
    const terms=new Set([job?.name,...String(job?.jd||'').split(/[\s,，、;；/|·]+/)].filter(term=>term&&term.length>=2));
    let hits=0;
    for(const term of terms)if(body.includes(term))hits++;
    return hits;
  }
  function pickJobsForModel(jobs,text){
    if(jobs.length<=MODEL_JOB_LIMIT)return jobs;
    const picked=[...jobs].sort((a,b)=>jobRelevance(b,text)-jobRelevance(a,text)).slice(0,MODEL_JOB_LIMIT);
    log(`已保存 ${jobs.length} 个岗位，按关键词重合度缩减为 ${picked.length} 个再交给模型：${picked.map(job=>job.name).join('、')}`,'info');
    return picked;
  }

  async function modelDecision(candidateText,candidateName) {
    const jobs=activeJobs(state.config);
    if(!jobs.length) throw new Error('没有可用于匹配的岗位，请先在岗位设置中保存至少一个岗位');
    const response=await BossDOM.message({type:MSG.MODEL_DECISION,data:{
      mode:state.mode,candidateName,candidateText,jobs:pickJobsForModel(jobs,candidateText),threshold:state.config.threshold
    }},150000).catch(error=>({ok:false,error:error.message}));
    if(!response?.ok) throw new Error(response?.error||'模型筛选请求失败');
    const decision=response.data||{};
    // 模型返回的最佳岗位优先；未返回 jobId 或 id 不匹配时回退到第一个岗位。
    const job=jobs.find(item=>item.id===decision.jobId)||jobs[0];
    return {...decision,job};
  }

  function candidateName(card) {
    return BossDOM.candidateName(card.querySelector('.name,[class*="name"]')?.textContent||card.innerText.split('\n')[0]||'候选人').slice(0,30);
  }

  function resumePopupOpen(popup) {
    if(!popup?.isConnected||!visible(popup))return false;
    const view=popup.ownerDocument?.defaultView||window;
    const rect=popup.getBoundingClientRect();
    if(rect.right<=0||rect.bottom<=0||rect.left>=view.innerWidth||rect.top>=view.innerHeight)return false;
    let node=popup;
    while(node&&node.nodeType===1){
      const style=view.getComputedStyle(node);
      if(style.display==='none'||style.visibility==='hidden'||style.visibility==='collapse'||
        style.pointerEvents==='none'||Number(style.opacity)<=0.05)return false;
      if(node.getAttribute('aria-hidden')==='true'||node.hidden)return false;
      node=node.parentElement;
    }
    return true;
  }

  function visibleResumePanel() {
    const resumeSections=['期望职位','求职期望','工作经历','项目经验','教育经历','个人优势','技能','资格证书'];
    const resumeSection=/(期望职位|求职期望|工作经历|项目经验|教育经历|个人优势|技能|资格证书)/;
    const textOf=el=>(el?.innerText||el?.textContent||'').replace(/\n{3,}/g,'\n\n').trim();
    const sectionCount=text=>resumeSections.filter(label=>text.includes(label)).length;

    // 与牛人触达保持一致：优先读取 BOSS 自身的简历弹层容器。
    const popupSelector='.dialog-lib-resume,[class*="resume-dialog"],[class*="resume-detail"],[class*="resume-preview"],[class*="resume-container"],[class*="resume-content"],[role="dialog"],[class*="drawer"]';
    const knownPopup=all(popupSelector).filter(el=>{
      const text=textOf(el);
      return resumePopupOpen(el)&&text.length>=120&&sectionCount(text)>=2;
    }).sort((a,b)=>{
      const aText=textOf(a),bText=textOf(b);
      return sectionCount(bText)-sectionCount(aText)||bText.length-aText.length;
    })[0];
    if(knownPopup)return knownPopup;

    // 自动回复页可能把简历正文和右侧操作栏渲染为两个独立 portal；此时直接识别中央正文区域。
    const regionCandidates=[];
    for(const doc of documents()){
      const view=doc.defaultView;
      const vw=view?.innerWidth||window.innerWidth,vh=view?.innerHeight||window.innerHeight;
      for(const el of doc.querySelectorAll('main,article,section,div')){
        if(!resumePopupOpen(el)||el===doc.body||el===doc.documentElement)continue;
        const rect=el.getBoundingClientRect();
        if(rect.width<360||rect.height<Math.min(260,vh*.35)||rect.width>vw*.86)continue;
        if(rect.right<vw*.28||rect.left>vw*.76||rect.bottom<vh*.45||rect.top>vh*.35)continue;
        const text=textOf(el),sections=sectionCount(text);
        if(text.length<120||sections<2)continue;
        const area=rect.width*rect.height;
        regionCandidates.push({el,sections,textLength:text.length,area});
      }
    }
    const resumeRegion=regionCandidates.sort((a,b)=>
      b.sections-a.sections||b.textLength-a.textLength||a.area-b.area
    )[0]?.el;
    if(resumeRegion)return resumeRegion;

    // 兼容正文和按钮仍处于同一弹层树的页面结构。
    const continueControls=all('button,a,span,div').filter(el=>visible(el)&&(el.innerText||el.textContent||'').replace(/\s+/g,'').trim()==='继续沟通');
    for(const control of continueControls){
      let node=control;
      while(node&&node!==node.ownerDocument.body&&node!==node.ownerDocument.documentElement){
        const text=textOf(node);
        const rect=node.getBoundingClientRect();
        if(text.length>120&&resumeSection.test(text)&&rect.width>320&&rect.height>260)return node;
        node=node.parentElement;
      }
    }
    return null;
  }

  // BOSS 简历弹层是一整块大面板，正文之外还挂着「相似职位 / 推荐牛人 / 沟通记录」等区块，
  // 整块 innerText 实测能读到 1 万字以上，直接发给模型必然触发 45 秒请求超时。
  // 这里以简历章节为界裁剪：尾部遇到非简历区块标题即停止，只保留基本信息与工作/项目/教育经历。
  const RESUME_TAIL_MARKS=['相似职位','相似牛人','相似推荐','推荐职位','推荐牛人','猜你喜欢','相关职位',
    '更多牛人','更多职位','查看更多','查看全部','举报原因','举报该用户','常用语','沟通记录','聊天记录','其他牛人','更多推荐'];
  const RESUME_TAIL_RE=new RegExp(`^(?:${RESUME_TAIL_MARKS.join('|')})`);
  const RESUME_MAX_CHARS=8000;
  function trimResumeForModel(text){
    const raw=String(text||'').replace(/\u00a0/g,' ').trim();
    if(!raw)return raw;
    let body=raw;
    if(raw.includes('\n')){
      const kept=[];
      for(const line of raw.split(/\n+/)){
        const item=line.trim();
        if(RESUME_TAIL_RE.test(item))break;
        kept.push(item);
      }
      const joined=kept.join('\n');
      // 裁剪后过短说明判定不可靠，保留原文，避免把正常简历裁坏。
      if(joined.length>=200)body=joined;
    }
    if(body.length>RESUME_MAX_CHARS){
      let cut=-1;
      for(const mark of RESUME_TAIL_MARKS){
        const at=body.indexOf(mark);
        // 尾部区块往往出现在正文中段（150~300 字处），阈值太高会直接漏裁；
        // 这里的下限只用来保住开头的基本信息，最终是否裁剪交给下面的长度校验。
        if(at>80&&(cut<0||at<cut))cut=at;
      }
      // 裁剪点太靠前说明可能误伤正文（标记出现在正文中间），此时只做长度上限保护。
      if(cut>=120)body=body.slice(0,cut);
      if(body.length>RESUME_MAX_CHARS)body=body.slice(0,RESUME_MAX_CHARS);
    }
    return body.trim();
  }

  async function readCompleteResumeText(panel) {
    const lines=[],seen=new Set();
    let previousSnapshot='';
    // canvas/wasm 简历在 DOM 里几乎没有正文（弹层只有姓名、操作按钮和一块画布），
    // 此时滚动毫无意义，还会白等上百秒。先看一眼，连基本文本都没有就直接返回。
    // 阈值刻意压得很低：分批渲染的长简历在首屏阶段可能只有一百来字，不能误伤。
    if((panel.innerText||'').trim().length<40){await sleep(400);return trimResumeForModel((panel.innerText||'').trim());}
    const capture=()=>{
      const text=(panel.innerText||panel.textContent||'').replace(/\n{3,}/g,'\n\n').trim();
      // 滚动分段加载时正文是「追加」，头部（候选人姓名与开头）保持不变；
      // 而弹层换人时整份内容会被替换，头部随之改变。
      // 这时若继续把新旧行拼在一起，就会得到「上一位 + 本位」的混合简历 ——
      // 现场表现为反复出现「简历内容与上一位完全相同」或匹配到错误的人。
      // 因此头部变化时清空已累积的行，重新按新内容累积。
      const head=text.replace(/\s+/g,' ').slice(0,120);
      const previousHead=previousSnapshot.replace(/\s+/g,' ').slice(0,120);
      if(previousSnapshot&&head&&previousHead&&head!==previousHead){lines.length=0;seen.clear();}
      previousSnapshot=text;
      for(const line of text.split('\n').map(item=>item.replace(/\s+/g,' ').trim()).filter(Boolean)){
        if(!seen.has(line)){seen.add(line);lines.push(line);}
      }
      return text;
    };

    // 等待首屏异步区块稳定，避免弹层刚出现就立即读取。
    let previous='',stableRounds=0;
    for(let round=0;round<8&&stableRounds<3;round++){
      await sleep(400);guard();
      const current=capture();
      stableRounds=current===previous&&current.length>40?stableRounds+1:0;
      previous=current;
    }

    // 滚动真实简历正文容器，触发工作/项目/教育等懒加载区块，并汇总各屏文本。
    // 现场反馈长简历只读到三四百字，原因有二：
    //   ① 只按 overflow:auto|scroll 找容器 —— BOSS 的自定义滚动一个都匹配不到；
    //   ② 只看 scrollHeight>clientHeight —— 内容装在 absolute/overflow:hidden 层里时，
    //      scrollHeight 不反映真实内容高度，同样一个候选都找不到。
    // 因此候选放宽为「能真实滚动」或「面积大且有正文」的容器，靠 wheel + scrollTop 双通道推进，
    // 文本不再增长就换下一个候选，直到没有候选能带出更多内容为止。
    const view=panel.ownerDocument.defaultView;
    const scrollers=[panel,...panel.querySelectorAll('div,section,ul,article')]
      .filter(el=>visible(el)&&el.clientHeight>=100&&el.clientHeight<(view?.innerHeight||el.clientHeight)*1.5)
      .map(el=>({el,text:(el.innerText||'').trim().length,scrollable:el.scrollHeight>el.clientHeight+40}))
      .filter(item=>item.scrollable||item.text>30)
      .sort((a,b)=>Number(b.scrollable)-Number(a.scrollable)||b.text-a.text)
      .slice(0,3).map(item=>item.el);
    for(const scroller of scrollers){
      const sizeBefore=lines.join('\n').length;
      const originalTop=scroller.scrollTop;
      scrollResumeArea(scroller,0);
      await sleep(320);capture();
      // 判断能否继续推进的依据是「有没有带出新的正文」，不是 scrollTop：
      // 自定义滚动容器上 scrollTop 恒为 0，但 wheel 照样能把后面的章节加载出来。
      for(let step=0;step<8;step++){
        const before=lines.length;
        const maxTop=Math.max(0,scroller.scrollHeight-scroller.clientHeight);
        scrollResumeArea(scroller,Math.min(maxTop,scroller.scrollTop+Math.max(240,scroller.clientHeight*.6)));
        await sleep(340);guard();capture();
        if(lines.length<=before&&step>=1)break;
      }
      scrollResumeArea(scroller,originalTop);
      // 这个容器确实带出了新内容就收工，否则换下一个候选。
      if(lines.join('\n').length>sizeBefore)break;
    }
    if(!scrollers.length){
      await sleep(700);capture();
    }
    return trimResumeForModel(lines.join('\n'));
  }

  // 滚动到指定位置：同时设置 scrollTop 并派发 wheel 事件。
  // BOSS 这类自定义滚动实现常常只监听 wheel，只改 scrollTop 不会触发懒加载。
  function scrollResumeArea(el,top) {
    try {
      el.scrollTop=top;
      el.dispatchEvent(new Event('scroll',{bubbles:true}));
      el.dispatchEvent(new WheelEvent('wheel',{
        deltaY:Math.max(120,el.clientHeight*.6),deltaMode:0,bubbles:true,cancelable:true
      }));
    } catch (err) { /* 滚动失败不影响其余读取 */ }
  }

  function formatResumeAbstract(data) {
    const labels={
      name:'姓名',startYearMonStr:'开始时间',endYearMonStr:'结束时间',startDateDesc:'开始时间',endDateDesc:'结束时间',
      company:'公司',positionName:'职位',workYearDesc:'工作时长',school:'学校',degreeName:'学历',major:'专业',
      projectName:'项目名称',nameDesc:'名称',roleName:'项目角色',projectRole:'项目角色',projectDesc:'项目描述',
      projectContent:'项目内容',description:'描述',content:'内容',achievement:'成果',responsibility:'职责'
    };
    const blocked=/(?:^id$|id$|encrypt|security|token|url|avatar|tiny|large|status|source|gray|code)/i;
    const entryText=entry=>{
      if(!entry||typeof entry!=='object')return String(entry||'').trim();
      const parts=[];
      const visit=(value,key,depth)=>{
        if(depth>2||value==null||blocked.test(key))return;
        if(typeof value==='string'){
          const text=value.replace(/\s+/g,' ').trim();
          if(text&&text.length<=3000)parts.push(`${labels[key]||key}：${text}`);
        }else if(typeof value==='number'&&labels[key])parts.push(`${labels[key]}：${value}`);
        else if(Array.isArray(value))value.slice(0,30).forEach(item=>visit(item,key,depth+1));
        else if(typeof value==='object')Object.entries(value).forEach(([childKey,child])=>visit(child,childKey,depth+1));
      };
      Object.entries(entry).forEach(([key,value])=>visit(value,key,0));
      return [...new Set(parts)].join('；');
    };
    const lines=[];
    const base=entryText(data.geekBaseInfo);
    if(base)lines.push('基本信息',base);
    const sections=[
      ['工作经历',data.geekWorkExpList],
      ['项目经历',data.geekProjExpList],
      ['教育经历',data.geekEduExpList]
    ];
    for(const [title,list] of sections){
      if(!Array.isArray(list)||!list.length)continue;
      const entries=list.map(entryText).filter(Boolean);
      if(entries.length)lines.push(title,...entries.map((text,index)=>`${index+1}. ${text}`));
    }
    return trimResumeForModel(lines.join('\n'));
  }

  const getResumeCapture=()=>resumeFrameCapture;
  const clearResumeCapture=()=>{resumeFrameCapture=null;};
  const context={state,sleep,visible,documents,all,byText,byTextLoose,visibleReplyFilters,log,progress,persist,guard,click,waitUntil,modelDecision,candidateName,resumePopupOpen,visibleResumePanel,readCompleteResumeText,formatResumeAbstract,getResumeCapture,clearResumeCapture,trimResumeForModel};
  const greetWorkflow=BossRecruitmentModules.greet(context);
  const replyWorkflow=BossRecruitmentModules.reply(context);
  const runGreet=greetWorkflow.runGreet,runReply=replyWorkflow.runReply;

  async function run(config) {
    if(state.running) return;
    const today=new Date().toISOString().slice(0,10);
    const stored=await chrome.storage.local.get(STORAGE_KEYS.RECRUITMENT_STATE);
    const previous=stored[STORAGE_KEYS.RECRUITMENT_STATE]||{};
    const previousPositionKey=previous.positionKey||previous.positionName||'';
    // processed 历史只用于牛人触达防重复打招呼；主动回复每次运行都以会话内消息作为唯一判定。
    const resumeProcessed=config.mode==='greet'&&previous.recordVersion===2&&previous.date===today&&previous.mode===config.mode&&
      previousPositionKey===currentPositionKey(config)&&Array.isArray(previous.processed)
      ? previous.processed : [];
    Object.assign(state,{running:true,stop:false,mode:config.mode,startedAt:Date.now(),failures:0,
      scannedCount:0,matchedCount:0,actedCount:0,skippedCount:0,failedCount:0,
      processed:resumeProcessed,dailyBase:previous.date===today?(previous.dailyActed||0):0,
      totalBase:previous.totalActed||0,config});
    if(resumeProcessed.length) log(`已恢复今日 ${resumeProcessed.length} 条处理记录，将自动跳过重复候选人`);
    const modeLabel=config.mode==='reply'?'自动回复':'牛人触达';
    const jobNames=activeJobs(config).map(job=>job.name);
    progress(modeLabel==='自动回复'?'准备自动回复':'准备牛人触达');
    log(`开始${modeLabel}：${jobNames.join('、')||'未命名岗位'}${jobNames.length>1?`（共 ${jobNames.length} 个岗位，由模型择优）`:''}`);
    try{
      if(config.mode==='reply') await runReply(); else await runGreet();
      state.running=false;await persist();
      chrome.runtime.sendMessage({type:MSG.WORKFLOW_COMPLETE,data:{workflow:'recruitment',
        scannedCount:state.scannedCount,matchedCount:state.matchedCount,actedCount:state.actedCount,
        downloadedCount:state.actedCount,skippedCount:state.skippedCount,failedCount:state.failedCount}}).catch(()=>{});
    }catch(e){
      state.running=false;await persist();
      if(e.message==='__STOP__'){log('工作流已停止','warn');return;}
      chrome.runtime.sendMessage({type:MSG.WORKFLOW_ERROR,data:{workflow:'recruitment',message:e.message}}).catch(()=>{});
    }
  }

  chrome.runtime.onMessage.addListener((message,_sender,sendResponse)=>{
    if(message.type===MSG.PING_RECRUITMENT){sendResponse({ok:true});return false;}
    if(message.type===MSG.START_RECRUITMENT){
      if(state.running){sendResponse({ok:false,error:'招聘沟通工作流正在运行'});return false;}
      sendResponse({ok:true});run(message.data);return false;
    }
    if(message.type===MSG.STOP_WORKFLOW){state.stop=true;sendResponse({ok:true});return false;}
    return false;
  });
})();
