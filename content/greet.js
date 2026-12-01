// 牛人触达独立工作流；仅通过显式 context 使用公共能力。
(function(global){
  'use strict';
  global.BossRecruitmentModules ||= {};
  global.BossRecruitmentModules.greet=function(context){
  const {state,sleep,visible,all,log,progress,persist,guard,click,waitUntil,modelDecision,candidateName,resumePopupOpen,visibleResumePanel,readCompleteResumeText,formatResumeAbstract,getResumeCapture,clearResumeCapture,trimResumeForModel}=context;
  // 推荐列表里会混入运营推广位（例如「当前职位已可升级曝光效果 / 去升级」），
  // 这类元素不是候选人：点它不会打开简历弹层，工作流会走到「未确认本次简历弹层打开」把整轮打断。
  // 因此只保留能解析出候选人姓名的卡片，推广位/广告位静默跳过，只读推荐牛人信息。
  const PROMO_HINT=/(?:去升级|立即升级|升级曝光|曝光效果|曝光量|投递量|投递简历数|购买|套餐|会员|付费|充值|优惠|领取|广告|推广|联系客服|官方活动|卡券|余额|免费领)/;
  function candidateCardName(card){
    const el=card.querySelector('.geek-name,.candidate-name,.name,[class*="name"]');
    const name=BossDOM.candidateName(el?.textContent||'');
    // 真实姓名（含「张女士」这类脱敏名）都在 12 字以内；推广位的长标题不满足。
    return name&&name.length<=12?name:'';
  }

  // 「热推牛人推荐」这类聚合分组卡：右上角有「查看更多」，左下角有「推荐理由 / 近N天浏览过N位牛人」。
  // 它不是普通推荐牛人条目，点击只会展开分组而不是打开候选人简历，因此整卡跳过。
  const GROUP_HINT=/(?:推荐理由|查看更多|近\s*\d+\s*天浏览过|热推牛人推荐|推荐牛人推荐)/;
  function isGroupRecommendCard(el){
    // 只看自身与近两层祖先；遇到列表容器即停止，避免整张列表被下面的分组卡文本牵连。
    for(let node=el,depth=0;node&&node!==node.ownerDocument?.body&&depth<=2;node=node.parentElement,depth++){
      if(depth&&node.matches?.('ul,ol,[class*="list-wrap"],[class*="list-box"],[class*="listBox"]'))break;
      if(GROUP_HINT.test(node.innerText||''))return true;
    }
    return false;
  }

  function recommendationCards() {
    const selectors='.candidate-card-wrap,[class*="candidate-card"],[class*="recommend-card"],.card-list-wrap li';
    return all(selectors).filter(visible).filter(el=>(el.innerText||'').trim().length>15)
      .filter(el=>!PROMO_HINT.test(el.innerText||'')&&candidateCardName(el))
      .filter(el=>!isGroupRecommendCard(el));
  }

  // 推荐列表的常驻卡片同样含「期望职位 / 工作经历」等简历字样，只按文本匹配会把列表卡片
  // 误判成弹层，导致工作流一启动就反复尝试关闭并不存在的弹窗。
  // 因此额外要求节点具备弹层特征：自身/近祖是 fixed 定位（且 z-index 较高）或带弹层类名。
  function isPopupShell(el){
    const view=el.ownerDocument?.defaultView||window;
    const style=view.getComputedStyle(el);
    const cls=typeof el.className==='string'?el.className:'';
    if(/dialog|modal|popup|drawer|resume/i.test(cls)&&/fixed|absolute/.test(style.position))return true;
    for(let node=el,depth=0;node&&depth<6;node=node.parentElement,depth++){
      const s=view.getComputedStyle(node);
      if(s.position==='fixed'&&(Number.parseInt(s.zIndex,10)||0)>=10)return true;
      if(node!==el&&/dialog|modal|popup|drawer/i.test(typeof node.className==='string'?node.className:''))return true;
    }
    return false;
  }

  function resumePopupCandidates() {
    const selector='.dialog-lib-resume,[class*="resume-dialog"],[class*="resume-detail"],[class*="resume-preview"],[role="dialog"]';
    const candidates=all(selector).filter(el=>resumePopupOpen(el)&&isPopupShell(el)&&
      (/(个人优势|求职期望|期望职位|工作经历|项目经历|项目经验|教育经历)/.test(el.innerText||el.textContent||'')||
       [...el.querySelectorAll('iframe,canvas')].some(frame=>resumePopupOpen(frame))));
    // 推荐页也会采用 iframe/canvas 简历，弹层有尺寸但没有可搜索的正文。
    for(const surface of all('iframe,canvas')) {
      if(!resumePopupOpen(surface))continue;
      const r=surface.getBoundingClientRect();
      if(r.width<300||r.height<200)continue;
      const knownShell=surface.closest(selector);
      let fixedShell=null;
      for(let node=surface;node&&node!==node.ownerDocument.body;node=node.parentElement){
        if(node.ownerDocument.defaultView.getComputedStyle(node).position==='fixed'){fixedShell=node;break;}
      }
      if(!knownShell&&!fixedShell&&!/resume|\/cv\b/i.test(surface.getAttribute('src')||''))continue;
      const shell=knownShell||fixedShell||surface;
      const frame=surface.ownerDocument.defaultView.frameElement;
      if(candidates.some(candidate=>candidate.contains(surface)||(frame&&candidate.contains(frame))))continue;
      if(!candidates.includes(shell)&&resumePopupOpen(shell))candidates.push(shell);
    }
    const inferred=visibleResumePanel();
    if(!candidates.length&&resumePopupOpen(inferred)&&isPopupShell(inferred))candidates.push(inferred);
    // 多层弹窗使用相同 z-index 时，后插入 DOM 的弹层位于最上方。
    return candidates.map((el,index)=>({el,index,z:Number.parseInt(el.ownerDocument.defaultView.getComputedStyle(el).zIndex,10)||0}))
      .sort((a,b)=>b.z-a.z||b.index-a.index).map(item=>item.el);
  }

  function activeResumePopup() {
    return resumePopupCandidates()[0]||null;
  }

  // 弹层已打开但读不到简历正文（空壳 / 正文渲染失败 / 无查看权限）时，
  // resumePopupCandidates 要求命中简历章节或含 iframe/canvas，会识别不到它，
  // 于是 greetOne 抛错终止整轮。这里放宽为「只看弹层壳是否打开」，
  // 用于改走「关闭 + 跳过」，而不是终止。
  // 含 iframe/canvas 的弹层正文由 wasm 绘制，没有 DOM 文本属于正常，不算空壳。
  function openPopupShell(){
    const selector='.dialog-lib-resume,[class*="resume-dialog"],[class*="resume-detail"],[class*="resume-preview"],[role="dialog"],[class*="drawer"]';
    return all(selector).filter(el=>resumePopupOpen(el)&&isPopupShell(el))
      .map((el,index)=>({el,index,z:Number.parseInt(el.ownerDocument.defaultView.getComputedStyle(el).zIndex,10)||0}))
      .sort((a,b)=>b.z-a.z||b.index-a.index).map(item=>item.el)[0]||null;
  }

  // 列表卡片与简历弹层顶部都显示同一套姓名（脱敏名也是一致的），
  // 因此用「弹层里写着谁的姓名」判断该弹层属于谁，比内容指纹更可靠。
  function popupMatchesName(el,name){
    if(!el||!name)return false;
    const title=el.querySelector('.geek-name,.candidate-name,.name,[class*="user-name"]')?.textContent;
    if(title&&BossDOM.candidateName(title)===name)return true;
    return (el.innerText||el.textContent||'').replace(/\s+/g,'').includes(name);
  }

  // 在前台可见的弹层里找写着本人姓名的那个（最上层优先）。
  function findPopupFor(name){
    return resumePopupCandidates().find(el=>popupMatchesName(el,name))||null;
  }

  // 页面里可能同时存在上一位候选人的残留弹层，优先取内容已经刷新的那个。
  function freshResumePopup(){
    if(!lastResumeDigest)return null;
    for(const el of resumePopupCandidates()){
      const text=el?.innerText||el?.textContent||'';
      if(text.length<200)continue;
      if(digestOf(text)!==lastResumeDigest)return el;
    }
    return null;
  }

  // BOSS 关闭简历时可能保留原 DOM，只通过 opacity、visibility、aria-hidden 或位移隐藏。
  // 仅检查宽高会把这种残留节点误判成仍在显示，导致关闭流程反复等待。

  function resumeCloseButton(popup) {
    // BOSS 的关闭按钮常是空文本的图标（class 含 close/dialog-close），尺寸也可能偏大，
    // 因此文本、aria-label、title、class 任一命中即可，尺寸与位置条件一并放宽。
    const selector='button,a,i,span,div,[role="button"],[aria-label*="关闭"],[title*="关闭"],[class*="close"],[class*="Close"]';
    const popupRect=popup?.getBoundingClientRect();
    const width=popup?.ownerDocument?.defaultView?.innerWidth||window.innerWidth;
    const candidates=[];
    for(const el of all(selector)){
      if(!resumePopupOpen(el))continue;
      const rect=el.getBoundingClientRect();
      if(rect.width<8||rect.height<8||rect.width>160||rect.height>160)continue;
      const text=(el.innerText||el.textContent||'').replace(/\s+/g,'').trim();
      const hint=`${text} ${el.getAttribute('aria-label')||''} ${el.getAttribute('title')||''} ${typeof el.className==='string'?el.className:''}`;
      if(!/(?:^|\s)(?:×|✕|✖|关闭)(?:$|\s)|close/i.test(hint))continue;
      // 含「关闭」文本的可能是整行提示语，长度过长时按关闭按钮处理不可靠。
      if(text.length>6)continue;
      const inside=popup&&(popup.contains(el)||el.contains(popup));
      const nearPopup=popupRect&&rect.top<=popupRect.top+220&&rect.right>=popupRect.right-220;
      const nearViewport=rect.top<=300&&rect.right>=width*.5;
      if(!inside&&!nearPopup&&!nearViewport)continue;
      candidates.push({el,score:(inside?0:nearPopup?100:200)+Math.max(0,rect.top)+(width-rect.right)/10});
    }
    return candidates.sort((a,b)=>a.score-b.score)[0]?.el||null;
  }

  // 按文本点击右上角关闭：content 侧判定不可见/被遮挡时，仍在本地按文本再试一次。
  async function closePopupByText() {
    try{
      const found=await BossDOM.clickByText(['×','✕','✖','关闭'],
        {topMax:.35,leftMin:.45,fractionX:.5});
      return !!found;
    }catch(e){return false;}
  }

  // 真实页面确认：弹层右上角的 × 常是无文本、class 不含 close 的图标按钮，
  // 按文本/类名找不到时，按「弹层右上角 70px 内的小尺寸可点击元素」兜底识别。
  function resumeCloseButtonLoose(popup){
    const rect=popup?.getBoundingClientRect();
    if(!rect)return null;
    const candidates=[];
    for(const el of all('button,a,i,span,div,[role="button"]')){
      if(!resumePopupOpen(el))continue;
      const r=el.getBoundingClientRect();
      if(r.width<10||r.width>64||r.height<10||r.height>64)continue;
      const cx=r.left+r.width/2,cy=r.top+r.height/2;
      if(cx<rect.right-70||cx>rect.right+8||cy<rect.top-8||cy>rect.top+70)continue;
      const text=(el.innerText||el.textContent||'').replace(/\s+/g,'').trim();
      if(text.length>2)continue; // 避免点到「打招呼」等文字按钮
      const style=el.ownerDocument.defaultView.getComputedStyle(el);
      const clickable=/pointer/.test(style.cursor||'')||el.matches('button,a,[role="button"]')||el.closest('button,a,[role="button"]');
      if(!clickable)continue;
      candidates.push({el,score:(rect.right-cx)+(rect.top-cy)+r.width/4});
    }
    return candidates.sort((a,b)=>a.score-b.score)[0]?.el||null;
  }

  // 兜底点击：仅当元素被弹层内部结构遮挡时，直接对元素派发合成点击
  // （遮挡对 dispatchEvent 无影响，命中谁由元素本身决定，无需坐标）。
  // 若元素已隐藏或已被页面替换则不硬点：点了也不会生效，还可能误触别的控件。
  // 真实是否生效仍由调用方按效果核验（如弹层是否消失）。
  async function clickOrCoordinate(el){
    if(!el)return false;
    try{await click(el);return true;}
    catch(e){
      if(!/遮挡/.test(e?.message||''))return false;
      try{BossDOM.dispatchSyntheticClick(el);return true;}
      catch(_){return false;}
    }
  }

  function resumeActionButton(labels,popup) {
    const wanted=Array.isArray(labels)?labels:[labels];
    const popupRect=popup?.getBoundingClientRect();
    const candidates=[];
    for(const label of all('button,a,[role="button"],span,div')){
      if(!visible(label)||!wanted.includes((label.innerText||label.textContent||'').replace(/\s+/g,'').trim()))continue;
      const control=label.closest('button,a,[role="button"]')||label;
      if(!visible(control))continue;
      const rect=control.getBoundingClientRect();
      const inside=popup&&(popup.contains(control)||control.contains(popup));
      const inPopupArea=popupRect&&rect.left>=popupRect.left-24&&rect.right<=popupRect.right+360&&
        rect.top>=popupRect.top-24&&rect.top<=popupRect.top+300;
      if(!inside&&!inPopupArea)continue;
      const semantic=control.matches('button,a,[role="button"]');
      candidates.push({el:control,score:(inside?0:100)+(semantic?0:10)+rect.top/100+(popupRect?Math.abs(popupRect.right-rect.right)/1000:0)});
    }
    return candidates.sort((a,b)=>a.score-b.score)[0]?.el||null;
  }

  async function closeResume(name='',openedPopup=null) {
    let popup=resumePopupOpen(openedPopup)?openedPopup:activeResumePopup();
    if(!popup)return;
    if(await waitUntil(()=>!resumePopupOpen(popup)&&!activeResumePopup(),450,100)) {
      log(`${name?name+'：':''}简历弹窗已自动关闭，继续处理下一位候选人`);
      return;
    }
    progress('正在关闭简历弹窗');
    let attemptedClose=false;
    for(let attempt=0;attempt<3;attempt++) {
      guard();
      if(!resumePopupOpen(popup)&&!activeResumePopup())return;
      popup=activeResumePopup()||popup;
      let closed=false;
      const close=resumeCloseButton(popup)||resumeCloseButtonLoose(popup);
      if(close){
        attemptedClose=true;
        try{
          log(`${name?name+'：':''}正在关闭简历弹窗（第 ${attempt+1} 次）`);
          closed=await clickOrCoordinate(close);
        }catch(e){ log(`${name?name+'：':''}关闭按钮点击失败：${e.message}`,'warn'); }
      }else{
        // 右上角按钮被页面重建或 DOM 判定不可见时，用调试浏览器按文本点击（不受 content 侧可见性判定影响）。
        log(`${name?name+'：':''}未找到可用的关闭按钮，尝试按文本点击右上角关闭（第 ${attempt+1} 次）`,'warn');
        closed=await closePopupByText();
        if(closed)attemptedClose=true;
        if(!closed){
          // 既找不到关闭按钮、按文本也点不到：通常弹层已经关掉只剩残留节点，Esc 兜底后不再空转。
          document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',code:'Escape',keyCode:27,which:27,bubbles:true,cancelable:true}));
          await sleep(600);
          break;
        }
      }
      if(!closed){
        // 最后兜底 Esc（v3.4.5 同款策略）。
        document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',code:'Escape',keyCode:27,which:27,bubbles:true,cancelable:true}));
      }
      // 关闭按钮可能被 Vue 重建，按钮消失不能证明整个弹窗关闭。
      if(await waitUntil(()=>!resumePopupOpen(popup)&&!activeResumePopup(),3500,150)) {
        log(`${name?name+'：':''}已确认简历弹窗关闭，继续处理下一位候选人`,'info');
        closeFailureStreak=0;
        return;
      }
    }
    // 不再因单次关闭失败终止整轮：下一位候选人打开前会再次尝试关闭，
    // 串人风险由打开后的弹窗姓名校验拦截（姓名不一致时该候选人会被跳过并终止）。
    // 只有确实执行过关闭动作仍未消失才算失败；连关闭按钮都找不到时多半是残留节点，不累计。
    if(attemptedClose)closeFailureStreak++;
    else closeFailureStreak=0;
    log(`${name?name+'：':''}点击关闭后简历弹窗仍未确认消失${attemptedClose?`（连续第 ${closeFailureStreak} 位）`:''}，继续处理下一位候选人`,'warn');
  }

  function recommendationKey(card) {
    const id=card.getAttribute('data-geek-id')||card.getAttribute('data-uid')||card.getAttribute('data-id')||
      card.querySelector('a[href*="geek"]')?.getAttribute('href');
    return id?'geek:'+id:'card:'+candidateName(card)+'|'+(card.innerText||'').replace(/\s+/g,' ').slice(0,240);
  }

  // 连续多份简历弹窗都关不掉时，页面大概率残留了遮挡层，继续点击只会全部失败。
  let closeFailureStreak=0;

  // 本轮已处理过的候选人姓名（列表 DOM 会在操作后重写，仅靠 key 可能拦不住重复）。
  let processedNames=new Set();

  // 上一位候选人简历正文的特征片段：列表未真正切换时，新打开的弹层内容会与上一份完全相同。
  let lastResumeDigest='';

  // 最近一次读取的内容来源：弹层 DOM 正文，还是接口结构化摘要（只读日志用）。
  let lastReadSource='';
  // 最近一次读取的 DOM 文本是否真的是简历正文（canvas 场景为 false）。
  let lastDomIsResume=false;

  // 上一位候选人的姓名：用于校验读到的简历到底属于谁。
  let lastCandidateName='';

  // 连续多次打开的都是同一份简历，说明页面未刷新/点击无效，继续空跑没有意义。
  let switchMissStreak=0;

  // 模型接口异常（超时/连不上）的连续次数：模型侧问题不应连累整轮，但连续多次要停下来提示。
  let modelIssueStreak=0;

  // 连续点击卡片都打不开简历弹层的次数：列表中混入了推广位等非候选人元素时用它兜底。
  let noPopupStreak=0;

  // 指纹取「去空白后的长度 + 前 120 字」：来源快照（原始 innerText）与最终正文
  // （去重行再拼接）格式不同，只比较前 120 字 + 长度可保证两者对同一份简历算出同一指纹。
  const digestOf=(text)=>{
    const plain=(text||'').replace(/\s+/g,'');
    return `${plain.length}|${plain.slice(0,120)}`;
  };

  // 打招呼后卡片文本会变（出现「已沟通」等状态），无稳定 ID 时旧的 key 失效，
  // 因此用 ID 精确匹配 + 姓名前缀兜底，避免对同一个人重复发起招呼。
  function alreadyProcessed(name,key,card){
    if(state.processed.includes(key))return true;
    const id=card?.getAttribute?.('data-geek-id')||card?.getAttribute?.('data-uid')||card?.getAttribute?.('data-id');
    if(id&&state.processed.includes('geek:'+id))return true;
    return state.processed.some(item=>typeof item==='string'&&item.startsWith(`card:${name}|`));
  }

  // greetOne 的一次性包装：统一登记姓名，保证同一个人每轮只处理一次。
  async function greetOneOnce(card){
    const name=candidateName(card);
    if(name&&processedNames.has(name))return false;
    const result=await greetOne(card);
    if(name)processedNames.add(name);
    return result;
  }

  // 读取不到简历属于单点失败：确认关闭弹层后跳过该候选人，继续处理下一位；
  // 只有弹层关不掉（可能串人）才终止整轮。
  async function skipCandidate(name,key,popup,reason){
    log(`${name}：${reason}，尝试关闭弹层后跳过该候选人`,'warn');
    try{await closeResume(name,popup);}catch(closeError){
      throw new Error(`${name}：${reason}，且弹窗无法关闭（${closeError.message}）；已停止，避免错开下一份简历`);
    }
    state.scannedCount++;state.skippedCount++;
    state.processed.push(key);await persist();
    progress('正在处理推荐牛人');
  }

  const RESUME_SECTION_RE=/(个人优势|求职期望|期望职位|工作经历|项目经历|项目经验|教育经历|技能|资格证书)/;
  // 简历的尾部章节：出现它们基本说明正文已经加载完整，用于判断「只读到首屏」的读不全问题。
  const RESUME_TAIL_SECTION_RE=/(教育经历|项目经历|项目经验|自我评价|技能特长|资格证书|获奖情况|工作技能)/;
  const RESUME_SECTION_NAMES=['个人优势','求职期望','期望职位','工作经历','项目经历','项目经验','教育经历','技能特长','资格证书'];

  // 日志里带上章节清单与开头摘要：既能确认「读到的确实是这一位」，
  // 也能一眼看出是不是只加载了首屏（缺教育/项目等尾部章节）。
  function describeResumeSections(text) {
    const body=String(text||'');
    const found=RESUME_SECTION_NAMES.filter(section=>body.includes(section));
    const head=body.replace(/\s+/g,' ').trim().slice(0,24);
    const parts=[`（开头：${head}…）`];
    parts.push(found.length?`识别到章节：${found.join('、')}`:'未识别到简历章节标题');
    if(!found.some(section=>/教育经历|项目经历|项目经验|资格证书|技能特长/.test(section)))
      parts.push('缺少教育/项目等尾部章节，可能未读全');
    return parts.join('，');
  }

  // 弹层正文渲染在同源 iframe 时，visibleResumePanel 看不到内部文档，这里直接取正文文本。
  // 页面可能残留上一位候选人的 iframe，因此优先读当前弹层内部的 iframe。
  function readFrameResumeText(preferred){
    const collect=(frames)=>{
      let best='';
      for(const frame of frames){
        // 只统计仍在显示的 iframe：关闭后的弹层可能保留 iframe，里面是上一位的简历。
        if(!resumePopupOpen(frame))continue;
        try{
          const doc=frame.contentDocument;
          // 只用 innerText：canvas/wasm 简历的 iframe 里只有 <canvas> 和注入用的 <script>，
          // 若回退 textContent 会把脚本源码（含 postMessage 的整段 JSON）当成简历正文喂给模型。
          const text=(doc?.body?.innerText||'').replace(/\s+/g,' ').trim();
          if(text.length>best.length)best=text;
        }catch(e){ /* 跨域 iframe 无法读取，忽略 */ }
      }
      return best;
    };
    if(preferred){
      const inside=collect([...preferred.querySelectorAll('iframe')]);
      if(inside.length>=200)return inside;
    }
    return collect(all('iframe'));
  }

  // BOSS 简历弹层是左右分栏：左栏是简历正文，右栏是操作区
  //（收藏/转发/举报/不合适/查看联系方式/经历概况 + 打招呼按钮）。
  // 直接读整个弹层会把这些操作文案当成简历内容喂给模型，必须先定位左栏正文容器。
  const RESUME_BODY_SECTION_RE=/(个人优势|期望职位|求职期望|工作经历|项目经历|项目经验|教育经历)/;
  const RESUME_OPS_HINT=/(不合适|举报|查看联系方式|转发|收藏|经历概[况览]|立即沟通|继续沟通)/;
  function resumeBodyRoot(popup){
    if(!popup)return null;
    let best=null;
    for(const el of [popup,...popup.querySelectorAll('div,section,main,article')]){
      if(!visible(el))continue;
      const text=el.innerText||'';
      // 阈值 60（原为 200）：canvas 渲染时左栏正文常常只有一两百字（优势 + 时间线），
      // 200 的旧阈值会把真正的左栏整段过滤掉，退回整个弹层 → 右栏「收藏/转发/举报
      // /不合适/经历概览」全被当成简历（2026-10-23 现场：刘帅帅、王佳鑫两份都中招）。
      if(text.length<60)continue;
      if(!RESUME_BODY_SECTION_RE.test(text))continue;
      const hasOps=RESUME_OPS_HINT.test(text);
      // 含操作区的容器一律让位给纯正文容器；同样干净时取文本更多的那个。
      if(!best||(Number(hasOps)<Number(best.hasOps))||(hasOps===best.hasOps&&text.length>best.text.length))
        best={el,text,hasOps};
    }
    return best?.el||null;
  }

  // 列表卡片本身就是稳定的 DOM 来源：姓名、年龄、年限、学历、期望职位、优势摘要、
  // 标签，以及完整的工作经历时间线（公司 + 职位 + 时间段）和教育院校。
  // 弹层正文在 canvas 上读不到时，这些信息可以顶上，比右栏操作区噪音有用得多。
  function cardResumeText(card){
    const text=(card?.innerText||'').replace(/\r/g,'').trim();
    if(!text)return '';
    return stripResumeOpsNoise(text);
  }

  // 弹层正文在 canvas 上时，DOM 里剩下的只有右栏操作区与「经历概况」的公司时间线。
  // 直接把这些当简历会得到「收藏 转发 举报 不合适 打招呼 经历概览 …」这种垃圾文本，
  // 所以先剔除操作区噪音，只保留「公司 职位 时间 年限」这类仍有价值的信息。
  // 注意「经历概览」这个字：BOSS 右栏标题现场是「经历概览」（览），早期代码写的是
  // 「经历概况」（况），一字之差导致整段右栏公司时间线漏网。这里两个字都覆盖。
  const RESUME_OPS_NOISE=/(收藏|转发|举报|不合适|查看联系方式|经历概[况览]|打招呼|继续沟通|立即沟通|在线沟通|推荐|最新|筛选|投递|感兴趣|求简历|交换电话|交换微信|发消息|全屏|打印|下载简历|分享|备注|标签|人才库)/;
  function stripResumeOpsNoise(text){
    const lines=String(text||'').split('\n').map(line=>line.trim()).filter(Boolean);
    return lines.filter(line=>!RESUME_OPS_NOISE.test(line)).join('\n');
  }

  // 以可靠来源（接口结构化摘要）为主体，把 DOM 里补充到的信息去重追加。
  function mergeResumeTexts(base,extra,limit=8000){
    const main=String(base||'').trim();
    const supplement=String(extra||'').trim();
    if(!supplement)return main;
    if(!main)return supplement.slice(0,limit);
    const seen=new Set(main.split('\n').map(line=>line.trim()).filter(Boolean));
    const add=[];
    for(const line of supplement.split('\n').map(line=>line.trim()).filter(Boolean)){
      if(seen.has(line))continue;
      seen.add(line);add.push(line);
      // 追加行数上限放宽到 60：之前 12 行会把教育经历等尾部信息整段截掉
      //（实测弹层正文 13 行处正好是教育院校，被丢后模型判断不到学历背景）。
      if(add.length>=60)break;
    }
    return add.length?`${main}\n${add.join('\n')}`.slice(0,limit):main;
  }

  // 前台可见文本：正文栏优先，其次弹层整体，最后弹层内同源 iframe 文档。
  function frontendResumeText(popup){
    const bodyRoot=resumeBodyRoot(popup);
    // 没有定位到左栏正文（canvas 渲染）时，弹层 DOM 里只剩右栏操作区，
    // 先把操作区噪音整行剔除再使用，避免把「收藏/转发/举报」当成简历正文。
    const target=bodyRoot||popup;
    let own=((target?.innerText||target?.textContent)||'').replace(/\s+/g,' ').trim();
    if(!bodyRoot)own=stripResumeOpsNoise(own);
    if(own.length>=200)return own;
    const frame=readFrameResumeText(popup);
    return frame.length>own.length?frame:own;
  }

  // 按时间轴从前台读取简历：点击后弹层逐步渲染，这里先等「长度达标 + 文本稳定」，
  // 再滚动懒加载区块补全（与下载简历读取同一思路，只取前台页面内容，不依赖后台接口）。
  async function readFrontendResume(popup,name,openedAt,lastDigest='',cardText=''){
    let stable=0,previous='',ready='',staleRounds=0,emptyRounds=0;
    let structuredText='';
    // 上一位的正文还留在弹层里没被换掉时，姓名可能已经更新、内容却仍是旧的。
    // 因此这里不只等「渲染完成」，还要等「内容不再是上一位」。
    const isStale=text=>!!lastDigest&&digestOf(text)===lastDigest;
    for(let round=0;round<50;round++){
      guard();
      // canvas/wasm 简历没有 DOM 正文：iframe 会回传一份结构化摘要。
      // 现场实测这份摘要只有两百字上下（基本信息 + 工作经历条目），**不是完整简历**，
      // 所以这里只把它记为候选，不再直接返回——否则后面的滚动补全永远不会执行。
      const capture=openedAt!=null?getResumeCapture():null;
      if(capture&&capture.time>=openedAt&&capture.data){
        const structured=formatResumeAbstract(capture.data);
        if(structured.length>structuredText.length&&!isStale(structured))structuredText=structured;
      }
      const current=frontendResumeText(popup);
      // DOM 里读不到正文（纯 canvas 渲染）时，若已经拿到摘要就别再空等 20 秒。
      if(current.length<40)emptyRounds++;else emptyRounds=0;
      if(structuredText&&emptyRounds>=4){
        log(`${name}：弹层正文不在 DOM 中（canvas 渲染），仅有接口结构化摘要可用`,'info');
        break;
      }
      const stale=isStale(current);
      if(stale)staleRounds++;else staleRounds=0;
      if(!stale&&current.length>ready.length)ready=current;
      // 文本不再变化即视为这一屏渲染完成；命中的还是上一位内容就继续等，
      // 最多等 8 秒，避免两人简历真的相同时空转。
      if(current.length>=40&&current===previous){
        stable++;
        // 简历正文是分批渲染的：短暂稳定（两次轮询之间没变化）往往只加载了首屏三四百字。
        // 因此要求至少稳定 3 轮（1.2 秒），且命中尾部章节（教育/项目/自我评价等）才算加载完；
        // 没有章节标题时最多等到稳定 8 轮（3.2 秒）再采用。
        if(!stale&&stable>=3&&(RESUME_TAIL_SECTION_RE.test(current)||stable>=8)){ready=current;break;}
        if(stale&&staleRounds>20){
          log(`${name}：弹层正文 ${Math.round(staleRounds*0.4)} 秒仍是上一位内容，按现有内容继续处理`,'warn');
          ready=ready||current;break;
        }
      }else stable=0;
      previous=current;
      await sleep(400);
    }
    // 再滚动一遍真实简历正文容器，把工作/项目/教育等懒加载区块补齐。
    // 只在左栏正文里滚动与累积，避免把右栏操作文案混进简历。
    const full=await readCompleteResumeText(resumeBodyRoot(popup)||popup);
    // 来源判定：DOM 文本里没有任何简历章节词，说明左栏正文在 canvas 上，
    // DOM 里只有右栏操作区与经历概况。这时**不能按长度择优**——
    // 上一轮就是这样让三百多字的右栏噪音战胜了两百字的接口摘要。
    // 正确做法：以接口结构化摘要为主体，DOM 清洗后作为补充。
    // 判断 DOM 文本是不是真简历：有章节词**且**不含右栏操作区文案。
    // 只按章节词判断会把「右栏『经历概览』里带『工作经历』字样」误判成正文，
    // 于是未清洗的整弹层文本被并入，操作区噪音又回来了。
    const hasOpsNoise=RESUME_OPS_HINT.test(full||'')||RESUME_OPS_HINT.test(ready||'');
    const domIsResume=(RESUME_BODY_SECTION_RE.test(full||'')||RESUME_BODY_SECTION_RE.test(ready||''))&&!hasOpsNoise;
    lastDomIsResume=domIsResume;
    // 无论是否判定为正文，都再洗一遍操作区文案（真正的简历正文里不会有「收藏/举报」）。
    const domClean=stripResumeOpsNoise(domIsResume?full:(full||''));
    // 三源合并（按可靠度排序）：
    //   1) 列表卡片文本 —— 普通 DOM，含姓名/年龄/学历/期望/优势/完整经历时间线，稳定可读；
    //   2) 接口结构化摘要 —— 弹层 iframe 回传，含工作经历描述与教育专业；
    //   3) 弹层右栏「经历概况」—— 与卡片时间线高度重复，只在前两者都缺时才用。
    const cardPart=String(cardText||'').trim();
    const structPart=String(structuredText||'').trim();
    // DOM 里确实是简历正文（含章节词）时也要并入：不能只在卡片/摘要都空时才兜底，
    // 否则列表卡片只有 30 字摘要时会盖住弹层里两三百字的完整正文。
    const domPart=domIsResume?String(domClean||'').trim():''; // domClean 已清洗操作区噪音
    const body=mergeResumeTexts(mergeResumeTexts(cardPart,structPart),domPart);
    const best=body||domClean||(ready||full||'');
    lastReadSource=cardPart&&structPart?'列表卡片 + 接口结构化摘要（弹层正文在 canvas 上）'
      :cardPart?'列表卡片（弹层正文在 canvas 上）'
      :structPart?'接口结构化摘要（弹层正文不在 DOM 中）'
      :'弹层可见正文（已滚动补全）';
    const text=trimResumeForModel(best);
    if(text.length<120&&name)log(`${name}：弹层正文加载较慢，仅读到 ${text.length} 字，继续按已读内容处理`,'warn');
    return text;
  }


  // 打招呼后 BOSS 需要数秒才把按钮换成「继续沟通」，不同页面的已沟通态文案也不一致；
  // 只要「打招呼」按钮消失或出现任意已沟通态文案，即视为招呼已发出。
  const GREET_SENT_LABELS=['继续沟通','已沟通','继续交流','继续聊天','发消息','已打招呼'];
  function greetSentConfirmed(popup){
    if(!resumeActionButton(['打招呼'],popup))return true;
    return !!resumeActionButton(GREET_SENT_LABELS,popup);
  }

  async function greetOne(card) {
    const name=candidateName(card),key=recommendationKey(card);
    if(alreadyProcessed(name,key,card)) return false;
    if(activeResumePopup())await closeResume();
    const nameEl=card.querySelector('.name,[class*="name"]')||card;
    const hadOpenPopup=!!activeResumePopup();
    // 每次打开前清空上一份 iframe 结构化摘要，避免读到上一位候选人的简历。
    clearResumeCapture();
    const openedAt=Date.now();
    await click(nameEl);
    // 时间轴：优先等前台渲染出「写着本人姓名」的弹层（弹层加载慢，最长等 12 秒）；
    // 若点击前页面本就没有弹层，那么出现的任意可见弹层只可能是本次打开的，不必等姓名。
    // canvas/wasm 简历无 DOM 正文，靠 iframe 回传的结构化摘要识别（见 readFrontendResume）。
    let emptySince=0;
    const found=await waitUntil(()=>{
      if(getResumeCapture()?.time>=openedAt){
        const shell=activeResumePopup()||openPopupShell();
        if(shell)return {popup:shell,unreadable:false};
      }
      const named=findPopupFor(name);
      if(named)return {popup:named,unreadable:false};
      if(!hadOpenPopup){const any=activeResumePopup();if(any)return {popup:any,unreadable:false};}
      // 弹层已打开却迟迟没有可读正文，且里面也不是 wasm 画布：判定为空壳，
      // 提前结束等待（否则要空等满 20 秒），改走「关闭 + 跳过」。
      const shell=openPopupShell();
      if(shell&&!shell.querySelector('iframe,canvas')){
        const now=Date.now();
        if(!emptySince)emptySince=now;
        else if(now-emptySince>=4000)return {popup:shell,unreadable:true};
      }else emptySince=0;
      return null;
    },12000,300);
    let popup=found?.popup||null;
    let unreadable=found?.unreadable===true;
    if(!popup){
      popup=await waitUntil(()=>activeResumePopup(),8000);
      if(!popup){
        const shell=openPopupShell();
        if(shell){popup=shell;unreadable=true;}
      }
    }
    if(!popup){
      // 点击后没有任何弹层：多半是列表里混入的推广位/广告位等非候选人元素。
      // 按单点失败处理——跳过该元素继续下一位，不再直接终止整轮；连续多次才判定页面异常。
      noPopupStreak++;
      state.skippedCount++;
      log(`${name}：点击卡片后没有打开简历弹层（可能是列表中的推广位或非候选人元素），已跳过该元素`,'warn');
      if(noPopupStreak>=3)
        throw new Error(`连续 ${noPopupStreak} 次点击候选人卡片都没有打开简历弹层（页面结构可能已变化）；已停止本轮，请刷新推荐牛人页面后重新开始`);
      return false;
    }
    noPopupStreak=0;
    // 弹层确实打开了但读不到简历正文：关闭并跳过该候选人，继续处理下一位，不终止整轮。
    if(unreadable){await skipCandidate(name,key,popup,'简历弹层已打开但未识别到可读正文');return false;}
    await sleep(700);guard();
    const popupName=BossDOM.candidateName(popup.querySelector('.geek-name,.candidate-name,.name,[class*="user-name"]')?.textContent);
    // 姓名不一致说明残留的是上一位的弹层：关闭它并跳过本人，不再终止整轮。
    if(popupName&&popupName!==name){await skipCandidate(name,key,popup,`弹窗姓名(${popupName})与列表不一致`);return false;}
    // 弹层正文是分批渲染的（先骨架后正文，工作/项目/教育还可能懒加载），
    // 因此这里做宽松等待：只要前台读到足够长度且文本连续几轮不再变化，就采用，
    // 最长等 20 秒；之后再由 readCompleteResumeText 滚动补全剩余区块。
    const text=await readFrontendResume(popup,name,openedAt,lastResumeDigest,cardResumeText(card));
    if(text.length<60){await skipCandidate(name,key,popup,`简历内容不足 60 字（仅读到 ${text.length} 字），按无效简历处理`);return false;}
    // 姓名校验：读到的内容写着上一位的姓名却不含本人姓名，说明读到的是残留弹层。
    if(lastDomIsResume&&lastCandidateName&&text.includes(lastCandidateName)&&!text.includes(name)){
      switchMissStreak++;
      await skipCandidate(name,key,popup,`读到的仍是上一位(${lastCandidateName})的简历`);
      if(switchMissStreak>=3)
        throw new Error('连续 3 次读到的都是上一位候选人的简历（页面未刷新），已停止本轮；请刷新推荐牛人页面后重新开始');
      return false;
    }
    // 混合文本：正文同时出现上一位与本人姓名，说明滚动补全把旧弹层的行也累积进来了。
    // 这种内容会让模型拿两份简历去匹配一个人，必须丢掉而不是继续用。
    // 注意：正文在 canvas 上时，读到的只是右栏公司时间线，里面可能同时出现列表里的其他候选人
    // （如推荐位），那不是混合文本，判定只对真正的简历正文生效。
    if(lastDomIsResume&&lastCandidateName&&text.includes(lastCandidateName)&&text.includes(name)){
      switchMissStreak++;
      await skipCandidate(name,key,popup,`简历正文同时含有上一位(${lastCandidateName})与本人的内容，属于混合文本，已丢弃重读`);
      if(switchMissStreak>=3)
        throw new Error('连续 3 次读到的简历都是混合内容（页面未刷新），已停止本轮；请刷新推荐牛人页面后重新开始');
      return false;
    }
    // 未真正切换到下一位时弹层内容会与上一份一模一样，直接跳过，避免重复打招呼。
    const digest=digestOf(text);
    if(lastResumeDigest&&digest===lastResumeDigest){
      switchMissStreak++;
      await skipCandidate(name,key,popup,'简历内容与上一位完全相同，未能打开新的简历弹层');
      if(switchMissStreak>=3)
        throw new Error('连续 3 次打开的都是同一份简历（点击未生效或页面未刷新），已停止本轮；请刷新推荐牛人页面后重新开始');
      return false;
    }
    switchMissStreak=0;
    // 打印「含上一位」这类日志前，先把上一轮的姓名暂存，避免被下面覆盖成本人姓名，
    // 导致日志里「含上一位」恒等于「含本人」而误报「可能混合」。
    const prevCandidateName=lastCandidateName;
    lastResumeDigest=digest;
    lastCandidateName=name;
    log(`${name}：已读取简历正文 ${text.length} 字（来源：${lastReadSource}）${describeResumeSections(text)}`,'info');
    // 把真正读到的内容摊开给使用者核对：来源弹层的姓名、正文里是否含本人姓名，
    // 再给一段 300 字左右的摘要——过去只能看到一个字数，无法判断读到的到底是谁、读全没有。
    // 弹层姓名在 canvas 场景下取不到是正常的（正文不在 DOM），不要当作异常。
    log(`${name}：读取来源=${popupName?`当前前台弹层（弹层姓名「${popupName}」）`:'当前前台弹层（canvas 渲染，弹层姓名不可读，属正常）'}；`
      +`正文含本人姓名「${name}」：${text.includes(name)?'是':'否'}；`
      +`含上一位「${prevCandidateName||'无'}」：${prevCandidateName&&prevCandidateName!==name&&text.includes(prevCandidateName)?'是（可能混合）':'否'}`,'info');
    // 直接输出与送给模型完全一致的完整简历内容，便于逐字核对读到的到底是谁、是否读全。
    log(`${name}：简历完整内容（与模型一致，共 ${text.length} 字）→\n${text}`,'info');
    log(`${name}：正在调用模型筛选简历…`,'info');
    const heartbeat=setInterval(()=>log(`${name}：仍在等待模型筛选结果…`),15000);
    let match;
    try { match=await modelDecision(text,name); } finally { clearInterval(heartbeat); }
    guard();
    if(!resumePopupOpen(popup))throw new Error(`${name}：模型匹配完成前简历弹窗已关闭`);
    state.scannedCount++;
    log(`${name}：模型匹配 ${match.job.name}，得分 ${match.score}；${match.reason}`);
    if(match.action==='invite'&&match.score>=state.config.threshold){
      state.matchedCount++;
      const button=resumeActionButton(['打招呼'],popup);
      const continued=resumeActionButton(['继续沟通'],popup);
      if(!button&&continued){
        state.skippedCount++; log(`跳过 ${name}：当前简历显示“继续沟通”，此前已打过招呼`,'warn');
      }else{
        if(!button)throw new Error(`${name}：未找到“打招呼”按钮`);
        try{
          await clickOrCoordinate(button);
        }catch(e){
          // 点击被遮挡/目标移动时禁止补点；先确认按钮是否已变为已沟通态，已变说明招呼实际已发出。
          const already=await waitUntil(()=>greetSentConfirmed(popup),8000,300);
          if(!already)throw new Error(`${name}：${e.message}；且未确认按钮状态变化，不重复点击，请核实发送结果`);
          log(`${name}：打招呼按钮状态已更新，按已发送处理`,'warn');
        }
        // 按钮文案切换有延迟（BOSS 常在数秒后才换成「继续沟通」），延长等待并轮询；
        // 仍未确认时不重复点击，也不中断整轮，按已发送处理并继续下一位。
        const confirmed=await waitUntil(()=>greetSentConfirmed(popup),15000,300);
        if(!confirmed)log(`${name}：暂未检测到打招呼按钮变为“继续沟通”，按已发送处理并继续下一位（不重复点击），请在沟通列表核实`,'warn');
        state.actedCount++; log(`已向 ${name} 发起招呼`,'success');
      }
    } else { state.skippedCount++; log(`跳过 ${name}：模型建议 ${match.action}，或分数低于阈值`,'warn'); }
    state.processed.push(key);
    await persist();
    await closeResume(name,popup); progress('正在处理推荐牛人');
    return true;
  }

  async function runGreet() {
    progress('检查推荐牛人页面');
    if(!/recommend|推荐牛人/i.test(location.href+document.body.innerText.slice(0,500)))
      throw new Error('请先在 BOSS 直聘打开“推荐牛人”页面，再开始牛人触达。');
    let idle=0;
    processedNames=new Set();
    lastResumeDigest='';
    lastCandidateName='';
    switchMissStreak=0;
    noPopupStreak=0;
    modelIssueStreak=0;
    while(state.actedCount<state.config.batchLimit&&idle<3){
      guard(); const cards=recommendationCards(); let handled=0;
      for(const card of cards){
        guard(); if(state.actedCount>=state.config.batchLimit) break;
        if(closeFailureStreak>=3) throw new Error('连续 3 位候选人的简历弹窗都无法关闭（页面可能残留遮挡层）；已停止，请手动关闭页面弹层后重新开始');
        try{if(await greetOneOnce(card)){handled++;state.failures=0;}else continue;}catch(e){
          if(e.message==='__STOP__') throw e;
          // 失败的卡片本轮不再重试：否则（例如模型超时）下一轮又点开同一张卡，
          // 读到的还是同一份简历，反而被「内容与上一位完全相同」误判跳过，白白浪费一位。
          const failedName=candidateName(card);
          if(failedName)processedNames.add(failedName);
          // 模型侧异常（超时、连不上、返回异常）不代表操作链路坏了：
          // 现场反馈「多次模型超时 → 连续 3 次失败 → 整轮停摆」，这里改为跳过本人继续下一位，
          // 只有连续多次模型异常才停，并明确提示去查模型服务而不是插件。
          if(/模型 API 请求超时|无法连接模型|模型 API 返回|模型未返回|模型返回的结构|模型 API 配置/.test(e.message)){
            modelIssueStreak++;
            state.skippedCount++;
            log(`${failedName?failedName+'：':''}模型接口异常（${e.message}），已跳过该候选人并继续下一位`,'warn');
            try{await closeResume();}catch(cleanupError){/* 关闭失败不阻断模型异常的处理 */}
            if(modelIssueStreak>=5)
              throw new Error(`模型接口连续 ${modelIssueStreak} 次无响应（${e.message}）；已停止本轮，请先确认模型 API 可用、模型响应正常，再重新开始（已处理过的候选人不会重复打招呼）`);
            state.failures=0;
            continue;
          }
          state.failures++;state.failedCount++;log(e.message,'error');
          // 关闭流程本身失败时不再次点击同一关闭按钮，避免在同一候选人上循环卡死。
          if(!/简历.*(?:仍在显示|未消失)/.test(e.message)){
            try{await closeResume();}catch(cleanupError){throw new Error(cleanupError.message);}
          }
          if(/简历.*(?:仍在显示|未消失)|未确认按钮变为|响应超时|未确认本次简历弹窗打开|已停止本轮/.test(e.message))throw e;
          if(state.failures>=3) throw new Error('连续 3 次操作失败，已自动停止。');
        }
        const n=state.actedCount;
        if(n>=state.config.batchLimit)break;
        progress('等待处理下一位候选人');
        // 反风控：间隔随已打招呼数量递增（最高 2.2 倍）+ 随机抖动 + 偶发长空闲，
        // 不再用「固定档位 5s/8s/12s」这种机器节奏。
        const factor=Math.min(ANTI_RISK.RAMP_MAX,1+n*ANTI_RISK.RAMP);
        let wait=Math.round((ANTI_RISK.GAP_MIN+Math.random()*(ANTI_RISK.GAP_MAX-ANTI_RISK.GAP_MIN))*factor);
        if(n>0&&n%ANTI_RISK.BATCH_EVERY===0)wait+=Math.round(ANTI_RISK.BATCH_MIN+Math.random()*(ANTI_RISK.BATCH_MAX-ANTI_RISK.BATCH_MIN));
        else if(Math.random()<ANTI_RISK.IDLE_CHANCE)wait+=Math.round(ANTI_RISK.IDLE_MIN+Math.random()*(ANTI_RISK.IDLE_MAX-ANTI_RISK.IDLE_MIN));
        if(wait>=12000)log(`反风控：已打招呼 ${n} 位，本次停顿 ${Math.round(wait/1000)} 秒`,'info');
        await sleep(wait);
      }
      idle=handled?0:idle+1;
      if(state.actedCount>=state.config.batchLimit)break;
      const scroller=all('.card-list-wrap,[class*="card-list"]').find(el=>el.scrollHeight>el.clientHeight);
      if(scroller) scroller.scrollTop+=Math.max(500,scroller.clientHeight*.8); else window.scrollBy(0,700);
      await sleep(1800);
    }
  }

  return {runGreet,greetOne,activeResumePopup,closeResume};
  };
})(globalThis);
