/**
 * BOSS直聘简历自动下载插件 — 内容脚本
 *
 * 执行流程 (对应用户目标流程):
 * 1. 定位到「沟通」页面 (确认已在聊天页, 等待聊天区就绪)
 * 2. 点击上方「已获取简历」标签
 * 3. 监测左侧会话列表 (MutationObserver + 滚动加载, 收集全部会话)
 * 4. 遍历会话列表:
 *    打开求职者对话 → 查找简历预览 → 点击预览上的下载按钮
 *    → 下载前请求重命名 → 下载 → 下一个会话
 * 直到遍历完所有会话或用户点击停止
 *
 * 职责:
 * - 与 service worker / 侧边栏通信 (PING 心跳 / 进度 / 日志 / 下载重命名请求)
 *
 * 注意: BOSS直聘使用 Vue.js 动态渲染，class 名可能随时变化
 * 本脚本采用多策略匹配 + 文本内容匹配 + MutationObserver 实现
 */

'use strict';

(function () {
  // ==================== 防重复注入 guard ====================
  if (window.__BOSS_DOWNLOAD_LOADED__) return;
  window.__BOSS_DOWNLOAD_LOADED__ = true;

  const SCRIPT_VERSION = '3.12.0';

  function downloadConversationKey(el,candidate=extractCandidateInfo(el)) {
    const id=el.getAttribute('data-geek-id')||el.getAttribute('data-uid')||el.getAttribute('data-id');
    return id?`conversation:${id}`:`${candidate.name || '未知'}|${candidate.jobName || ''}`;
  }

// BOSS 的附件简历入口通常是 <a href="真实文件地址">，点它下载需要真实用户激活；
// 扩展已弃用 CDP 可信点击（合成事件 isTrusted=false，下载不会落盘），因此
// 能拿到直链时直接交给后台下载。只有确实是按钮/脚本触发时才走点击。
function findDirectDownloadUrl(el) {
  if (!el) return null;
  const anchor = el.tagName === 'A' ? el : el.closest?.('a[href]');
  const raw = anchor?.getAttribute('href') || '';
  if (!raw || /^(javascript:|data:|#)/i.test(raw)) return null;
  let url;
  try { url = new URL(raw, location.href); } catch (e) { return null; }
  const trustedHost = host => host === 'zhipin.com' || host.endsWith('.zhipin.com');
  // blob 只能存在于页面上下文：先确认它属于 BOSS，再走「页面内转存」路径。
  if (url.protocol === 'blob:') {
    const originHost = (() => { try { return new URL(url.origin).hostname.toLowerCase(); } catch (e) { return ''; } })();
    return trustedHost(originHost) ? { kind: 'blob', url: url.href } : null;
  }
  if (!/^https?:$/.test(url.protocol)) return null;
  const host = url.hostname.toLowerCase();
  if (!trustedHost(host)) return null;
  // 排除跳回聊天/详情页的普通链接：必须是文件地址或带下载意图。
  const looksLikeFile = /\.(pdf|docx?|wps|zip|rar|rtf|txt)(\?|$)/i.test(url.pathname + url.search);
  const hasDownloadHint = anchor.hasAttribute('download') || /(?:^|\/)(?:download|file|attachment|attach|resume)(?:[/?._-]|$)/i.test(url.pathname);
  return looksLikeFile || hasDownloadHint ? { kind: 'http', url: url.href } : null;
}

// 预览弹层内提取附件文件 URL。
// 现场取证（19:11 真实环境）：点「附件简历」打开全屏预览弹层，顶部 3 个图标按钮
// （新窗口/打印/下载）都没有 href，合成点击无法触发下载；但弹层内嵌着文件本体
// （iframe 内嵌 PDF 查看器，顶部可见文件 URL）。直接把文件 URL 交给后台
// chrome.downloads.download，完全绕开「点击需要用户激活」的限制。
function findPreviewFileUrl(debug) {
  const trustedHost = host => host === 'zhipin.com' || host.endsWith('.zhipin.com');
  const seen = [];
  const tryUrl = raw => {
    if (!raw || typeof raw !== 'string') return null;
    if (/^(javascript:|data:|#)/i.test(raw)) return null;
    let url;
    try { url = new URL(raw, location.href); } catch (e) { return null; }
    if (!/^https?:$/.test(url.protocol)) return null;
    if (!trustedHost(url.hostname.toLowerCase())) return null;
    const looksLikeFile = /\.(pdf|docx?|wps|zip|rar|rtf|txt)(\?|$)/i.test(url.pathname + url.search)
      || /(?:^|\/)(?:download|file|attachment|attach|resume)(?:[/?._-]|$)/i.test(url.pathname);
    if (!looksLikeFile) return null;
    if (!seen.includes(url.href)) seen.push(url.href);
    return url.href;
  };
  // ① 所有 iframe：不筛尺寸（预览 iframe 可能被外层缩放容器包住），
  //    跨域 iframe 的 src 属性本身 content script 也能读。
  for (const frame of document.querySelectorAll('iframe')) {
    const hit = tryUrl(frame.getAttribute('src') || '');
    if (hit) return hit;
    // 同源 iframe 内层还可能再嵌文件查看器
    try {
      const doc = frame.contentDocument;
      if (doc) {
        for (const inner of doc.querySelectorAll('iframe,embed,object,a[href]')) {
          const innerHit = tryUrl(inner.getAttribute('src') || inner.getAttribute('data') || inner.getAttribute('href') || '');
          if (innerHit) return innerHit;
        }
      }
    } catch (e) { /* 跨域 iframe contentDocument 不可访问，src 已在上面读过 */ }
  }
  // ② embed / object / 任意带文件特征 src/data-src/data-url/href 的元素
  for (const el of document.querySelectorAll('embed,object,[data-src],[data-url],[download]')) {
    const hit = tryUrl(el.getAttribute('src') || el.getAttribute('data') || el.getAttribute('data-src') || el.getAttribute('data-url') || el.getAttribute('href') || '');
    if (hit) return hit;
  }
  // ③ 兜底：全局扫 HTML 里的文件地址（Vue 渲染的弹层即使 canvas 化，
  //    文件 URL 一般也会出现在某个属性或注入的 style/script 里）。
  const html = document.documentElement.outerHTML;
  const matches = html.match(/https?:\/\/[^"'\s\\<>]+?\.(?:pdf|docx?|wps|rtf)(?:\?[^"'\s\\<>]*)?/gi) || [];
  for (const raw of matches) {
    const hit = tryUrl(raw);
    if (hit) return hit;
  }
  if (debug) log(`未在弹层内提取到文件 URL；扫描到的候选地址：${seen.length ? seen.join(' | ') : '无'}（页面 HTML 中文件链接 ${matches.length} 处）`, LOG_LEVEL.WARN);
  return null;
}

// blob 附件无法交给后台下载：页面内带权限读成字节，再以 data: URL 触发一次下载，
// 文件名直接按「岗位-姓名-日期」给好，不依赖后台重命名监听。
async function downloadBlobInPage(blobUrl, candidate) {
  const response = await fetch(blobUrl);
  if (!response.ok) throw new Error(`读取附件失败 HTTP ${response.status}`);
  const blob = await response.blob();
  if (blob.size > 12 * 1024 * 1024) throw new Error('附件过大，改由浏览器直接保存');
  const buffer = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let i = 0; i < buffer.length; i += 8192) binary += String.fromCharCode.apply(null, buffer.subarray(i, i + 8192));
  const extension = (blob.type || '').includes('pdf') ? 'pdf' : '';
  const fileName = typeof buildFilename === 'function'
    ? buildFilename(candidate.jobName, candidate.name, `resume.${extension}`)
    : `简历-${candidate.name || ''}`;
  const link = document.createElement('a');
  link.href = `data:${blob.type || 'application/octet-stream'};base64,${btoa(binary)}`;
  link.download = fileName;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  setTimeout(() => link.remove(), 10000);
  return fileName;
}

// 部分会话点「下载」后不会立刻落盘，而是先弹一个二次确认框。
  // 无人处理这个弹窗时，后台永远收不到下载记录，表现就是「点了但没下载」。
  function findDownloadConfirmButton() {
    const shells = Array.from(document.querySelectorAll('div,section,aside'))
      .filter(el => isVisible(el) && /dialog|modal|popup|mask|layer|confirm|tip/i.test(typeof el.className === 'string' ? el.className : ''))
      .filter(el => { const r = el.getBoundingClientRect(); return r.width > 120 && r.height > 60; });
    if (!shells.length) return null;
    const labels = ['确认下载', '立即下载', '下载附件', '保存到本地', '确定下载'];
    for (const shell of shells) {
      const btn = findButtonByText(shell, labels);
      if (btn) return btn;
    }
    return null;
  }

  async function downloadOnce(candidate,button) {
    const requestId=await sendRenameRequest(candidate);
    // 已点过的秒数，用于分级提示与二次确认处理。
    let waited=0;
    let confirmedDialog=false;
    const warned=new Set();
    // 坐标点击失败时的备用落点（最多再试 2 个）；clickPoint 用于失败取证。
    let altPoints=[];
    let clickedPoint=null;
    let altAttempts=0;
    let weakEvidence=false;
    let popupCheckAt=0;
    let printGuardOn=false;
    let printCheckAt=0;
    let printHandled=false;
    try {
      // 优先直链下载：点击需要真实用户激活，合成事件点不动 BOSS 的下载按钮。
      let directStarted=false;
    let directDebug=true;
    const startDirect=async target=>{
        // 先看按钮本身是否带直链；没有再从预览弹层内提取文件 URL
        // （现场取证：预览内嵌 iframe 的 src 就是简历文件地址，走后台下载最稳）。
        const found=findDirectDownloadUrl(target)||findPreviewFileUrl(directDebug);
        if(directDebug){directDebug=false;}
        if(!found)return false;
        if(found.kind==='blob'){
          const fileName=await downloadBlobInPage(found.url,candidate);
          log(`附件是页面内链接，已在页面内转存并保存：${fileName}`,LOG_LEVEL.INFO);
        }else{
          const response=await BossDOM.message({type:MSG.DOWNLOAD_FROM_URL,data:{
            requestId,url:found.url,
            jobName:candidate.jobName,
            candidateName:candidate.name,
            originalFilename:candidate.originalFilename||''
          }}).catch(error=>({ok:false,error:error.message}));
          if(!response?.ok){
            log(`直链下载不可用（${response?.error||'未知原因'}），改为点击下载按钮`,LOG_LEVEL.WARN);
            return false;
          }
          log(`已改为由扩展直接下载该附件：${response.fileName}`,LOG_LEVEL.INFO);
        }
        directStarted=true;
        return true;
      };
      await startDirect(button);
      if(!directStarted){
        // 判断 button 是否真是「下载图标」：若是弹层容器/大尺寸元素，
        // 说明 DOM 定位失败（canvas 弹层图标不可见），改按弹层顶部工具栏
        // 最右侧图标的绝对坐标做可信点击（WorkBuddy 成功经验）。
        // 落点选择必须「看证据」，不能盲信 findPreviewDownloadButton：
        // 现场（蒋睿会话）它把弹层右上角关闭 X 当成了下载按钮 (1493,27)，
        // 点下去弹层直接关闭，40 秒等不到下载还漏掉一份简历。
        // 这里把 DOM 定位点与工具栏推导坐标放在一起，按落点元素证据打分择优。
        let clickTarget = button;
        const domPoint = (() => {
          try {
            if (!button || !button.getBoundingClientRect) return null;
            const r = button.getBoundingClientRect();
            if (!r.width || !r.height) return null;
            return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), why: 'DOM 定位到的下载按钮' };
          } catch (e) { return null; }
        })();
        const allPoints = [...(domPoint ? [domPoint] : []), ...previewDownloadPoints()];
        const pick = pickDownloadPoint(allPoints);
        if (pick) {
          clickTarget = { x: pick.chosen.x, y: pick.chosen.y };
          clickedPoint = clickTarget;
          altPoints = pick.alternates.map(p => ({ x: p.x, y: p.y, why: p.why }));
          const viaDom = domPoint && Math.abs(pick.chosen.x - domPoint.x) <= 2 && Math.abs(pick.chosen.y - domPoint.y) <= 2;
          // 没有「下载/保存」文案或 aria 支撑，说明只是位置猜的：后面允许更早放弃。
          weakEvidence = pick.chosen.score < 60;
          log(`下载落点 ${pointLabel(pick.chosen.info)}（${pick.chosen.why}）${viaDom ? '' : '；DOM 定位点证据不足已改用工具栏坐标'}`, viaDom ? LOG_LEVEL.INFO : LOG_LEVEL.WARN);
        } else if (domPoint) {
          clickTarget = domPoint; clickedPoint = domPoint;
          log(`工具栏未取到可用落点，退回 DOM 定位点 (${domPoint.x},${domPoint.y})`, LOG_LEVEL.WARN);
        }
        // 预览弹层里「打印」和「下载」图标几乎一样（都无文案），落点一旦踩到打印，
        // 浏览器会弹出打印预览把整个工作流卡死。点击前在主世界临时屏蔽 window.print，
        // 点击后再还原；真被调用过就说明踩错了，立刻换落点。
        await BossDOM.message({type:MSG.PRINT_GUARD,data:{enabled:true}}).catch(()=>null);
        printGuardOn=true;
        await simulateClick(clickTarget,0.5);
        log('已点击下载，等待浏览器确认保存完成…',LOG_LEVEL.INFO);
      }
      const started=Date.now();
      while(Date.now()-started<45000){
        if(ContentState.stopRequested)throw new Error('已停止');
        const result=await BossDOM.message({type:MSG.DOWNLOAD_STATUS,data:{requestId}});
        if(!result?.ok)throw new Error(result?.error||'无法确认下载状态');
        if(result.state==='complete'){
          log(`文件已保存: ${result.fileName}`,LOG_LEVEL.SUCCESS);
          ContentState.downloadedCount++;

          const key=candidate.conversationKey||`${candidate.name || '未知'}|${candidate.jobName || ''}`;
          ContentState.processedNames.add(key);
          await BossDOM.message({type:MSG.CONVERSATION_PROCESSED,data:{key}});
          return;
        }
        if(result.state==='interrupted')throw new Error(`浏览器下载中断：${result.error||'未知原因'}`);
        waited=Math.round((Date.now()-started)/1000);
        // 入口可能是 javascript:void(0)，点一次之后才生成真实 href；
        // 因此 5~12 秒无下载记录时先重新取一次直链，再考虑点确认框。
        if(!directStarted&&waited>=5&&waited<12){
          const recovered=await startDirect(button).catch(()=>false);
          if(recovered)continue;
        }
        // 「附件简历」右上角带下拉箭头：点击后弹出的是下拉菜单（内含「下载」选项）
        // 而不是直接下载。5~12 秒无下载记录时在菜单里找「下载」并点击。
        if(!confirmedDialog&&waited>=5&&waited<12){
          const menuDownload=findButtonByText(document,['下载附件简历','下载简历','附件下载']);
          if(menuDownload&&menuDownload!==button){
            log(`「附件简历」弹出的是下拉菜单，点击菜单里的「${(menuDownload.textContent||'').trim().slice(0,12)}」`,LOG_LEVEL.INFO);
            await simulateClick(menuDownload,0.5);
          }
        }
        // 5 秒仍无下载记录：多半是弹了二次确认框，替他点掉。
        if(!confirmedDialog&&waited>=5&&waited<12){
          const confirm=findDownloadConfirmButton();
          if(confirm){
            confirmedDialog=true;
            log('检测到下载二次确认框，点击「确认」继续下载',LOG_LEVEL.WARN);
            await simulateClick(confirm,0.5);
          }
        }
        // 踩到「打印」的自愈：window.print 已被替换成计数桩，计数增长即说明落点是打印。
        // 打印预览已被拦下（不会卡住浏览器），立刻换备用落点重试。
        if(!directStarted&&!printHandled&&waited>=1&&waited>=printCheckAt){
          printCheckAt=waited+1;
          const guard=await BossDOM.message({type:MSG.PRINT_GUARD_STATUS}).catch(()=>null);
          if(guard?.ok&&Number(guard.calls)>0){
            printHandled=true;
            log('落点实际是「打印」按钮，打印预览已被拦截（不会卡住工作流），改换落点',LOG_LEVEL.WARN);
            const next=altPoints.shift();
            if(next){
              altAttempts++;clickedPoint={x:next.x,y:next.y};
              log(`改按备用坐标 (${next.x},${next.y})（${next.why||'备用落点'}）重新点击`,LOG_LEVEL.WARN);
              await simulateClick({x:next.x,y:next.y},0.5).catch(()=>{});
            }else{
              throw new Error('下载落点误中「打印」按钮，且无可用备用落点，已跳过该会话（打印预览已被拦截，无需手动关闭）');
            }
          }
        }
        // 弹层被点掉却没有任何下载记录：说明落点根本不是下载图标（现场多见为关闭 X）。
        // 这种情况不必等满 45 秒，立刻判失败进入下一个会话，避免卡住和漏下载。
        if(!directStarted&&waited>=5&&waited>=popupCheckAt){
          popupCheckAt=waited+2;
          // 弹层消失但可能是弹了下载确认框，此时交给下面的确认框逻辑处理。
          if(!findPreviewContainer()&&!findDownloadConfirmButton()){
            await delay(800);
            const recheck=await BossDOM.message({type:MSG.DOWNLOAD_STATUS,data:{requestId}}).catch(()=>null);
            if(recheck?.ok&&recheck.state==='complete')continue;
            throw new Error(`点击后预览弹层被关闭且未产生下载记录（落点 ${clickedPoint?`(${clickedPoint.x},${clickedPoint.y})`:'未知'} 不是下载图标），已跳过该会话`);
          }
        }
        // 落点证据不足（只靠位置猜）且备用点用完仍无下载：提前收尾，不再空等 45 秒。
        if(!directStarted&&weakEvidence&&!altPoints.length&&waited>=18){
          throw new Error(`未确认下载：落点 ${clickedPoint?`(${clickedPoint.x},${clickedPoint.y})`:'未知'} 缺少下载标识证据，已提前结束该会话以避免长时间空等`);
        }
        // 坐标点击 12 秒仍无下载：换备用落点再点一次（弹层图标位置推算有偏差时救一次）。
        if(!directStarted&&altPoints.length&&altAttempts<2&&waited>=12&&waited<=30){
          const next=altPoints.shift();
          altAttempts++;
          clickedPoint={x:next.x,y:next.y};
          log(`首次落点未产生下载，换备用坐标 (${next.x},${next.y})（${next.why||'备用落点'}）再可信点击一次`,LOG_LEVEL.WARN);
          await simulateClick({x:next.x,y:next.y},0.5).catch(()=>{});
        }
        // 分级提示：让现场日志能直接区分「浏览器拦截」「点了没反应」「仍在保存中」。
        // 用标记集合而不是秒数相等判断，否则 500ms 轮询会重复打印同一条。
        for(const mark of [10,25,40]){
          if(waited>=mark&&!warned.has(mark)){
            warned.add(mark);
            // 坐标点击时优先取证「那个坐标上到底有什么元素」，这比按钮容器信息有用得多。
            const what=clickedPoint?`，实际落点 ${pointLabel(elementInfoAt(clickedPoint.x,clickedPoint.y))}`
              :(button?`，点击目标是 <${(button.tagName||'').toLowerCase()} class="${String(button.className||'').slice(0,50)}" text="${(button.textContent||'').trim().slice(0,12)}">`:'');
            log(`点击后已 ${mark} 秒仍未产生浏览器下载记录（${confirmedDialog?'已点过确认框':'页面无确认框'}${what}）；若浏览器顶部出现「是否允许下载」提示，请选择允许后重跑`,LOG_LEVEL.WARN);
            break;
          }
        }
        await delay(500);
      }
      throw new Error('下载结果未确认（浏览器可能拦截了自动下载多个文件，或文件仍在保存中），已跳过该会话，避免重复下载或错配姓名');
    }catch(error){
      error.downloadUncertain=true;
      throw error;
    }finally{
      // 还原页面原本的 window.print（无论成功/失败都必须还原，避免影响用户后续操作）。
      if(printGuardOn)await BossDOM.message({type:MSG.PRINT_GUARD,data:{enabled:false}}).catch(()=>{});
      await BossDOM.message({type:MSG.CANCEL_DOWNLOAD_REQUEST,data:{requestId}}).catch(()=>{});
    }
  }

  // ==================== 全局状态 ====================

  const ContentState = {
    running: false,
    phase: PHASE.IDLE,
    scannedCount: 0,        // 已扫描(遍历)会话数
    skippedCount: 0,        // 无简历跳过的会话数
    failedCount: 0,         // 处理失败数
    downloadedCount: 0,     // 已下载简历数
    totalConversations: 0,  // 会话总数
    stopRequested: false,
    resume: false,          // 本次是否为续跑
    processedNames: new Set(), // 已处理会话标识 (name|jobName), 续跑时跳过
    maxDownloadCount: 0,    // 下载上限 (0=不限制), 达到后自动停止
    filters: null           // 下载过滤条件 {jobName,dateFrom,dateTo} (CR-2), null 表示不过滤
  };

  let listObserver = null;

  // ==================== 工具函数 ====================

  function delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  function log(message, level) {
    level = level || LOG_LEVEL.INFO;
    try {
      chrome.runtime.sendMessage({
        type: MSG.LOG,
        data: { message, level, timestamp: formatTime() }
      }).catch(() => {});
    } catch (e) { /* noop */ }

    const prefix = '[BOSS简历下载]';
    if (level === LOG_LEVEL.ERROR) console.error(prefix, message);
    else if (level === LOG_LEVEL.WARN) console.warn(prefix, message);
    else if (level === LOG_LEVEL.SUCCESS) console.log(prefix, message);
    else console.log(prefix, message);
  }

  function reportProgress() {
    try {
      chrome.runtime.sendMessage({
        type: MSG.PROGRESS,
        data: {
          phase: ContentState.phase,
          scannedCount: ContentState.scannedCount,
          skippedCount: ContentState.skippedCount,
          failedCount: ContentState.failedCount,
          downloadedCount: ContentState.downloadedCount,
          totalConversations: ContentState.totalConversations
        }
      }).catch(() => {});
    } catch (e) { /* noop */ }
  }

  function isVisible(el) {
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  /**
   * 按文本内容查找元素 (BOSS 使用动态 class, 文本匹配最稳定)
   * 优先返回「包含目标文本的最短文本元素」(即最深/最具体元素),
   * 避免匹配到包含该文本的父容器 (如整个标签栏)。
   */
  function findByText(text, tag = '*', parent = document) {
    const nodes = parent.querySelectorAll(tag);
    let best = null;
    let bestLen = Infinity;
    for (const el of nodes) {
      const t = el.textContent.trim();
      if (t.includes(text) && isVisible(el) && t.length < bestLen) {
        bestLen = t.length;
        best = el;
      }
    }
    return best;
  }

  function findElement(selectors, root = document) {
    if (!Array.isArray(selectors)) selectors = [selectors];
    for (const sel of selectors) {
      try {
        const el = root.querySelector(sel);
        if (el && isVisible(el)) return el;
      } catch (e) { /* 忽略非法选择器 */ }
    }
    return null;
  }

  function findElements(selectors, root = document) {
    if (!Array.isArray(selectors)) selectors = [selectors];
    for (const sel of selectors) {
      try {
        const list = root.querySelectorAll(sel);
        if (list && list.length) {
          return Array.from(list).filter(el => isVisible(el));
        }
      } catch (e) { /* 忽略非法选择器 */ }
    }
    return [];
  }

  async function waitForElement(selectors, root = document, timeout = 10000) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      if (ContentState.stopRequested) throw new Error('已停止');
      const el = findElement(selectors, root);
      if (el) return el;
      await delay(300);
    }
    return null;
  }

  async function waitFor(condition, timeout = 10000, interval = 300) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      if (ContentState.stopRequested) throw new Error('已停止');
      try {
        const result = condition();
        if (result) return result;
      } catch (e) { /* 忽略条件执行错误 */ }
      await delay(interval);
    }
    return null;
  }

  /**
   * 在 el 内(或 el 本身)找到最可能是「真正可点击」的目标:
   * 优先 cursor:pointer 的元素, 其次 a/button, 其次姓名/头像/内容区。
   * 关键: BOSS 的 click 处理器绑定在内层元素上, 点最外层容器事件不会命中它。
   */
  function resolveClickTarget(el) {
    if (!el) return null;
    try {
      // 1) 自身或后代有 cursor:pointer 的, 取最深(最具体)那个
      const all = [el].concat(Array.from(el.querySelectorAll('*')));
      let best = null;
      for (const c of all) {
        let pointer = false;
        try { pointer = getComputedStyle(c).cursor === 'pointer'; } catch (e) { /* noop */ }
        if (pointer) best = c; // 后续命中的更深
      }
      if (best) return best;
    } catch (e) { /* noop */ }

    // 2) 常见可点击标签/结构
    try {
      const named = el.querySelector('a[href], button, [role="button"], [class*="name"], [class*="avatar"], [class*="content"], [class*="title"], [class*="info"]');
      if (named) return named;
    } catch (e) { /* noop */ }

    return el;
  }

  function highlight(el) {
    try {
      const oldOutline = el.style.outline;
      el.style.outline = '2px solid rgba(0, 194, 147, 0.6)';
      setTimeout(() => { el.style.outline = oldOutline; }, 500);
    } catch (e) { /* noop */ }
  }

  /**
   * 模拟点击。fractionX 控制横向点击位置比例 (0=最左, 1=最右, 默认 0.5 中心)。
   * 对「附件简历」这类右侧带下拉箭头的按钮, 传 fractionX≈0.3 点到文字主体, 避开箭头。
   *
   * 可信点击 (CDP)：BOSS 的下载按钮只认真实用户激活（isTrusted=true），
   * 合成事件点不动它。这里先尝试通过 chrome.debugger (CDP) 发可信鼠标点击；
   * 若 CDP 不可用（权限未授予/被用户手动打开 DevTools 抢占），降级到本地合成事件。
   * 本函数只保证"事件已派发到目标元素"，不保证页面已响应；
   * 调用方必须按效果核验（下载看下载状态、标签看选中态、弹层看显隐）。
   */
  async function simulateClick(el, fractionX = 0.5) {
    if (!el) return false;

    // 坐标对象（{x,y}）：直接可信点击，不走 DOM 定位（canvas 弹层图标不可见时用）
    if (typeof el === 'object' && Number.isFinite(el.x) && Number.isFinite(el.y)) {
      const ok = await trustedClick(el, fractionX);
      return ok;
    }

    try { el.scrollIntoView({ block: 'center' }); } catch (e) { /* noop */ }
    await delay(250);

    // 定位真正可点击的目标
    let target = resolveClickTarget(el);
    if (!target) target = el;

    // 用坐标命中点修正: 取该点最上层元素
    try {
      const r = target.getBoundingClientRect();
      const hit = document.elementFromPoint(
        r.left + r.width * fractionX,
        r.top + r.height / 2
      );
      if (hit && (target === hit || target.contains(hit) || hit.contains(target))) {
        target = hit;
      }
    } catch (e) { /* noop */ }

    // 优先 CDP 可信点击（能触发 BOSS 下载）；失败降级合成事件
    const cdpResult = await trustedClick(target, fractionX);
    highlight(target);
    return cdpResult;
  }

  // 预览弹层顶部工具栏标签：全屏/打印等按钮其实在可访问 DOM 里有文本，
  // 下载图标没有文本，只能靠「已知按钮的相邻位置」推算。
  const TOOLBAR_LABELS = ['全屏', '打印', '下载', '新窗口', '打开', '切图', '旋转', '放大', '缩小', '保存'];
  // 明确不是下载的控制：全屏/打印/切图/关闭…。关闭按钮尤其危险——
  // 现场（蒋睿会话）就把它当下载按钮点了 (1493,27)，弹层直接关掉、白等 40 秒；
  // 打印按钮同样致命（会把工作流卡在打印预览里），必须按图标名/class 一并排除。
  // 判据同时覆盖文案、aria、class 与 SVG <use> 的图标名（#icon-print 之类）。
  const NON_DOWNLOAD_HINT = /全屏|打印|新窗口|打开|切图|旋转|放大|缩小|关闭|更多|收起|全选|close|×|✕|print|printer|fullscreen|fallback|rotate|zoom|expand|open-new/i;
  const DOWNLOAD_HINT = /下载|保存|download|save/i;

  /**
   * 返回某个绝对坐标上「实际点到的元素」信息，用于点击前校验与点击后取证。
   * 现场日志里「点了 (x,y) 但没下载」最难排查的就是不知道点到了什么，
   * 这里把元素的 tag/class/text/aria 一并带出来。
   */
  function elementInfoAt(x, y) {
    try {
      const el = document.elementFromPoint(x, y);
      if (!el) return null;
      const rect = el.getBoundingClientRect();
      const clsOf = node => (typeof node.className === 'string' ? node.className : (node.getAttribute && node.getAttribute('class')) || '');
      // 图标按钮常把 svg/use 放在最上层：aria-label/title 通常挂在 2~3 层父节点上，
      // 只看叶子元素会读不到「下载」，证据就丢了。
      let aria = '';
      // 图标按钮常把 svg/use 放在最上层：aria-label/title 通常挂在 2~3 层父节点上，
      // 只看叶子元素会读不到「下载」，证据就丢了。
      for (let node = el, depth = 0; node && depth < 4 && !aria; node = node.parentElement, depth++) {
        aria = (node.getAttribute && (node.getAttribute('aria-label') || node.getAttribute('title'))) || '';
      }
      // SVG 图标的真实身份在 <use> 的 href 里（#icon-print / #icon-download），
      // 这是最可靠、最不受文案变化影响的判据。
      // <use href="#icon-download"> 既可能是命中元素本身或祖先，也可能躺在 <svg> 子节点里
      // （elementFromPoint 命中的是 svg 容器），两个方向都要找。
      const iconFrom = node => {
        if (!node) return '';
        const href = (node.getAttribute && (node.getAttribute('href') || node.getAttribute('xlink:href'))) || '';
        if (href) return href.replace(/^#/, '');
        const use = node.querySelector && node.querySelector('use');
        const useHref = use && (use.getAttribute('href') || use.getAttribute('xlink:href'));
        return useHref ? useHref.replace(/^#/, '') : '';
      };
      let iconName = '';
      for (let node = el, depth = 0; node && depth < 3 && !iconName; node = node.parentElement, depth++) {
        iconName = iconFrom(node);
      }
      return {
        x, y, el,
        tag: (el.tagName || '').toLowerCase(),
        cls: clsOf(el).slice(0, 50),
        text: (el.innerText || el.textContent || '').trim().slice(0, 12),
        aria,
        iconName,
        clsChain: [clsOf(el), clsOf(el.parentElement || el)].join(' ').slice(0, 100),
        width: Math.round(rect.width),
        height: Math.round(rect.height)
      };
    } catch (e) { return null; }
  }

  function pointLabel(info) {
    if (!info) return '(该坐标无元素)';
    return `(${info.x},${info.y})→<${info.tag} class="${info.cls}" text="${info.text}"${info.aria ? ` aria="${info.aria.slice(0, 12)}"` : ''} ${info.width}x${info.height}>`;
  }

  /**
   * 预览弹层顶部工具栏里下载图标的候选坐标（按可信度从高到低）。
   * 之前只按「弹层 right-40 / top+26」硬猜，实测会点到空白处或别的图标。
   * 现在改为多源推导：
   *   ① 顶部条内文本/aria 明确是「下载/保存」的元素；
   *   ② 「全屏/打印」等已知按钮的相邻图标位（下载图标无文本，夹在它们旁边）；
   *   ③ 工具栏内最右侧的未识别图标；
   *   ④ 弹层右上角偏移（旧逻辑，兜底）。
   * 返回 [{x,y,why}]，调用方再用 elementFromPoint 逐个校验落点。
   */
  function previewDownloadPoints() {
    const container = findPreviewContainer();
    if (!container) return [];
    const r = container.getBoundingClientRect();
    const topLimit = r.top + Math.min(160, Math.max(80, r.height * 0.2));
    const meta = el => ({
      text: (el.innerText || el.textContent || '').trim().slice(0, 12),
      aria: [el.getAttribute && el.getAttribute('aria-label'), el.getAttribute && el.getAttribute('title'), el.getAttribute && el.getAttribute('name')]
        .filter(Boolean).join(' ').slice(0, 24)
    });
    const points = [];
    const push = (x, y, why) => {
      x = Math.round(x); y = Math.round(y);
      if (x <= 0 || y <= 0 || x >= window.innerWidth || y >= window.innerHeight) return;
      if (points.some(p => Math.abs(p.x - x) < 8 && Math.abs(p.y - y) < 8)) return;
      points.push({ x, y, why });
    };
    // 顶部条内的小尺寸可见元素（图标/按钮）
    const strip = [...container.querySelectorAll('button,[role="button"],[class*="btn"],[class*="icon"],i,span,a,div')]
      .filter(el => {
        if (!isVisible(el)) return false;
        const rect = el.getBoundingClientRect();
        return rect.width >= 10 && rect.height >= 10 && rect.width <= 160 && rect.height <= 90 &&
          rect.top >= r.top - 10 && rect.top <= topLimit;
      });
    // ① 明确标注下载/保存
    for (const el of strip) {
      const m = meta(el);
      if (/下载|保存|download|save/i.test(m.text + ' ' + m.aria)) {
        const rect = el.getBoundingClientRect();
        push(rect.left + rect.width / 2, rect.top + rect.height / 2, '顶部条内标注下载/保存的元素');
      }
    }
    // ①b 顶部条内每个小图标的中心都作为候选（最终按落点证据打分）：
    // 截图里的工具栏是「新窗口 / 打印 / 下载」三个无文案图标，只有逐个取样才不会漏。
    for (const el of strip) {
      const rect = el.getBoundingClientRect();
      if (rect.width > 80 || rect.height > 80) continue;
      push(rect.left + rect.width / 2, rect.top + rect.height / 2, '顶部条内图标');
    }
    // ② 已知功能按钮（全屏/打印）的相邻图标位：下载图标无文本，夹在其左右
    const labeled = strip.filter(el => { const m = meta(el); return TOOLBAR_LABELS.some(l => m.text.includes(l) || m.aria.includes(l)); });
    for (const el of labeled) {
      const rect = el.getBoundingClientRect();
      const cy = rect.top + rect.height / 2;
      push(rect.right + 22, cy, `${meta(el).text || '已知按钮'}右侧相邻图标`);
      push(rect.right + 44, cy, `${meta(el).text || '已知按钮'}右侧第二个图标`);
      push(rect.left - 22, cy, `${meta(el).text || '已知按钮'}左侧相邻图标`);
    }
    // ③ 工具栏内最右侧未识别图标
    const toolbar = labeled.length ? labeled[0].parentElement : null;
    if (toolbar) {
      const children = [...toolbar.children]
        .filter(el => isVisible(el) && el.getBoundingClientRect().width >= 10)
        .sort((a, b) => b.getBoundingClientRect().left - a.getBoundingClientRect().left);
      for (const el of children) {
        const m = meta(el);
        if (NON_DOWNLOAD_HINT.test(m.text) || NON_DOWNLOAD_HINT.test(m.aria)) continue;
        const rect = el.getBoundingClientRect();
        push(rect.left + rect.width / 2, rect.top + rect.height / 2, '工具栏最右侧未识别图标');
        break;
      }
    }
    // ④ 弹层右上角偏移（旧逻辑兜底）
    for (const dx of [30, 50, 70, 90]) for (const dy of [26, 40]) push(r.right - dx, r.top + dy, '弹层右上角偏移');
    return points;
  }

  /**
   * 从候选坐标里挑一个「真的落在小图标上」的点：
   * 先用 elementFromPoint 看该坐标下是什么元素，跳过空白、弹层底板、
   * 以及「打印/全屏/关闭」等明确不是下载的按钮，避免点错图标白等 40 秒。
   */
  function pickDownloadPoint(points) {
    const scored = [];
    for (const p of points) {
      const info = elementInfoAt(p.x, p.y);
      if (!info) continue;
      // 证据 = 文案 + aria + SVG 图标名 + class 链。图标名（#icon-print / #icon-download）
      // 是最可靠的判据：BOSS 的图标按钮普遍没有文案，只看 text/aria 会把打印认成下载。
      const evidence = `${info.text} ${info.aria} ${info.iconName || ''} ${info.clsChain || info.cls}`;
      // 关闭/打印/全屏等按钮一律排除，避免点了弹层被关掉或弹出打印预览。
      if (NON_DOWNLOAD_HINT.test(evidence)) continue;
      // 弹层底板/大容器不算图标
      if (info.width > 120 || info.height > 120) continue;
      let score = 0;
      if (DOWNLOAD_HINT.test(evidence)) score += 100;
      if (/icon|btn|button/i.test(info.clsChain || info.cls) || info.tag === 'button' || info.tag === 'i') score += 20;
      if (info.width <= 60 && info.height <= 60) score += 10;
      scored.push({ x: p.x, y: p.y, why: p.why, info, score });
    }
    if (!scored.length) return null;
    scored.sort((a, b) => b.score - a.score);
    return { chosen: scored[0], alternates: scored.slice(1, 3) };
  }

  function previewDownloadPoint() {
    const pick = pickDownloadPoint(previewDownloadPoints());
    return pick ? { x: pick.chosen.x, y: pick.chosen.y } : null;
  }

  /**
   * 可信点击。分两种用法：
   *  - 传元素 (el)：按元素矩形中心/指定比例算坐标
   *  - 传坐标对象 ({x,y})：直接用绝对坐标（预览弹层图标无法 DOM 定位时用）
   * 返回 true=已发可信点击；false=CDP 不可用或坐标无效。
   */
  async function trustedClick(target, fractionX = 0.5) {
    try {
      let x, y;
      if (target && typeof target === 'object' && Number.isFinite(target.x) && Number.isFinite(target.y)) {
        // 坐标对象：直接用
        x = Math.round(target.x);
        y = Math.round(target.y);
      } else if (target && target.getBoundingClientRect) {
        const rect = target.getBoundingClientRect();
        x = Math.round(rect.left + rect.width * fractionX);
        y = Math.round(rect.top + rect.height / 2);
      } else {
        return false;
      }
      if (x <= 0 || y <= 0) return false;
      const resp = await BossDOM.message({ type: MSG.CDP_CLICK, data: { x, y } }, 8000)
        .catch(() => null);
      if (resp && resp.ok) {
        log(`可信点击已发送 (${x},${y})`, LOG_LEVEL.INFO);
        return true;
      }
      // CDP 未就绪：降级合成事件（不可信，BOSS 下载按钮不会响应，但普通按钮可能响应）
      if (target && target.dispatchEvent && !Number.isFinite(target.x)) {
        BossDOM.dispatchSyntheticClick(target);
      }
      return false;
    } catch (e) {
      try { if (target && target.dispatchEvent && !Number.isFinite(target.x)) BossDOM.dispatchSyntheticClick(target); } catch (e2) { /* noop */ }
      return false;
    }
  }

  /**
   * 按文本定位元素并本地点击（原 CDP Runtime.evaluate + dispatchMouseEvent 的本地化版本）。
   * 返回是否成功; 每次都会日志记录「点到了什么」。
   * 只保证已派发点击，是否生效由调用方按效果核验。
   */
  async function clickByText(texts, opts = {}) {
    try {
      const found = await BossDOM.clickByText(texts, opts);
      if (found) {
        log(`[文本点击] ${found.text} <${found.tag} class="${found.cls}"> (${found.x},${found.y})`, LOG_LEVEL.INFO);
        return true;
      }
      // quiet: 某些点击是"有则点、没有就跳过"的可选步骤，失败不该刷告警。
      if (!opts.quiet) log(`[文本点击失败] 未找到：${(Array.isArray(texts) ? texts : [texts]).join(' / ')}`, LOG_LEVEL.WARN);
      return false;
    } catch (e) {
      log(`[文本点击异常] ${e.message}`, LOG_LEVEL.WARN);
      return false;
    }
  }

  function debugDumpLeftCandidates() {
    const lines = [`当前URL: ${window.location.href}`];

    for (const sel of SELECTORS.conversationList) {
      try {
        const el = document.querySelector(sel);
        if (el) lines.push(`会话列表容器命中: ${sel} → <${el.tagName.toLowerCase()} class="${String(el.className).slice(0, 80)}">`);
      } catch (e) { /* noop */ }
    }
    for (const sel of SELECTORS.conversationItem) {
      try {
        const n = document.querySelectorAll(sel).length;
        if (n > 0) lines.push(`会话项选择器命中: ${sel} → ${n} 个`);
      } catch (e) { /* noop */ }
    }

    const fallback = findConversationItemsFallback();
    lines.push(`兜底会话项命中: ${fallback.length} 个`);
    // 输出兜底命中的前若干项 + 其 class, 便于回填 SELECTORS.conversationItem
    for (const el of fallback.slice(0, 10)) {
      lines.push(`  候选: <${el.tagName.toLowerCase()} class="${String(el.className || '').slice(0, 60)}">(${Math.round(el.getBoundingClientRect().height)}px, ${(el.textContent || '').trim().slice(0, 20)})`);
    }

    const msgArea = findElement(SELECTORS.chatMessageArea);
    lines.push(`消息区域命中: ${msgArea ? '<' + msgArea.tagName.toLowerCase() + ' class="' + String(msgArea.className).slice(0, 60) + '">' : '未找到'}`);

    log(lines.join('\n'), LOG_LEVEL.WARN);
  }

  // ==================== 会话信息提取 ====================

  function extractCandidateInfo(item) {
    let name = '';
    let jobName = '';

    // 1. 优先读取独立姓名，头像 alt 可能只是“头像”。
    name=(item.querySelector('.name,.candidate-name,[class*="user-name"],[class*="nickname"],[class*="realname"]')?.textContent||'').trim();
    const avatar = item.querySelector('img');
    if (!name && avatar) {
      name = (avatar.getAttribute('alt') || avatar.getAttribute('title') || '').trim();
    }
    if(!name){
      const labelled=item.querySelector('[data-geek-name],[data-name],[aria-label],[title]');
      name=labelled?.getAttribute('data-geek-name')||labelled?.getAttribute('data-name')||labelled?.getAttribute('aria-label')||labelled?.getAttribute('title')||'';
    }

    // 2. 姓名元素 (含 name / user-name / nickname 等 class)
    if (!name) {
      const nameEl = item.querySelector('[class*="name"], [class*="user-name"], [class*="nickname"], [class*="realname"]');
      if (nameEl) name = nameEl.textContent.trim();
    }

    // 3. 岗位元素 (职位标签, 如「售前技术支持」; 含 job / position / post 等 class)
    const jobEl = item.querySelector('[class*="job"], [class*="position"], [class*="post"]');
    if (jobEl) {
      const t = jobEl.textContent.trim();
      // 过滤明显不是岗位的兜底误命中 (行业/时间/附加信息)
      if (t && t.length <= 30 && !/^\d|^\(|行业|微信|项目|年/.test(t)) {
        jobName = t;
      }
    }

    // 4. 兜底: 按行拆解 (通常第一行为姓名, 第二行为岗位)
    if (!name || !jobName) {
      const lines = (item.innerText || item.textContent || '').split('\n').map(s => s.trim()).filter(Boolean);
      if (!name && lines.length) name = lines[0].slice(0, 30);
      if (!jobName && lines.length > 1) {
        const guess = lines[1];
        if (guess.length <= 30 && !/^\d|^\(|行业|微信|项目|年/.test(guess)) {
          jobName = guess.slice(0, 40);
        }
      }
    }

    return { name:BossDOM.candidateName(name), jobName };
  }

  // ==================== CR-2 下载过滤：岗位 + 日期范围 ====================

  // 会话列表项的时间通常显示在独立元素里，也可能直接混在内联文本的末行。
  function extractConversationTime(item) {
    const preferred=item.querySelector('[class*="time"],[class*="date"],time');
    if(preferred){
      const text=(preferred.textContent||'').trim();
      if(text&&text.length<=20)return text;
    }
    const lines=(item.innerText||item.textContent||'').split('\n').map(s=>s.trim()).filter(Boolean);
    for(let i=lines.length-1;i>=0;i--){
      const line=lines[i];
      if(line.length<=20&&/昨天|今天|前天|周[一二三四五六日天]|\d{1,2}月\d{1,2}日|\d{1,2}:\d{2}|\d{4}-\d{1,2}-\d{1,2}|\d{1,2}-\d{1,2}/.test(line))return line;
    }
    return '';
  }

  // 把列表里的相对/简写时间文案归一化为 YYYY-MM-DD；无法解析返回 null（调用方按「放行并记 warn」处理）。
  function parseConversationDate(text,base=new Date()) {
    const value=String(text||'').trim();
    if(!value)return null;
    const midnight=d=>{const x=new Date(d);x.setHours(0,0,0,0);return x;};
    const pad=n=>String(n).padStart(2,'0');
    const fmt=d=>`${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`;
    const today=midnight(base);
    const dayMs=86400000;
    if(/今天/.test(value))return fmt(today);
    if(/昨天/.test(value))return fmt(new Date(today.getTime()-dayMs));
    if(/前天/.test(value))return fmt(new Date(today.getTime()-2*dayMs));
    // 只显示「HH:MM」表示今天
    if(/^\d{1,2}:\d{2}$/.test(value))return fmt(today);
    const weekdays={'日':0,'一':1,'二':2,'三':3,'四':4,'五':5,'六':6,'天':0};
    const weekMatch=value.match(/周([一二三四五六日天])/);
    if(weekMatch){
      // 列表里的「周三」指不晚于今天的最近一次该星期
      const target=weekdays[weekMatch[1]];
      for(let offset=0;offset<7;offset++){
        const candidate=new Date(today.getTime()-offset*dayMs);
        if(candidate.getDay()===target)return fmt(candidate);
      }
      return null;
    }
    const fullMatch=value.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
    if(fullMatch)return `${fullMatch[1]}-${pad(+fullMatch[2])}-${pad(+fullMatch[3])}`;
    const monthDay=value.match(/(\d{1,2})月(\d{1,2})日/);
    if(monthDay){
      const month=+monthDay[1],day=+monthDay[2];
      if(month<1||month>12||day<1||day>31)return null;
      let year=base.getFullYear();
      if(midnight(new Date(year,month-1,day)).getTime()>today.getTime())year-=1; // 跨年时列表中是去年的日期
      return `${year}-${pad(month)}-${pad(day)}`;
    }
    const dashMatch=value.match(/(?:^|\D)(\d{1,2})-(\d{1,2})(?:\D|$)/);
    if(dashMatch){
      const month=+dashMatch[1],day=+dashMatch[2];
      if(month<1||month>12||day<1||day>31)return null;
      let year=base.getFullYear();
      if(midnight(new Date(year,month-1,day)).getTime()>today.getTime())year-=1;
      return `${year}-${pad(month)}-${pad(day)}`;
    }
    return null;
  }

  function jobNameMatches(actualJobName,filterJobName) {
    if(!filterJobName)return true;
    const normalize=value=>String(value||'').replace(/\s+/g,'').toLowerCase();
    const actual=normalize(actualJobName),wanted=normalize(filterJobName);
    if(!actual||!wanted)return false;
    return actual===wanted||actual.includes(wanted)||wanted.includes(actual);
  }

  // 过滤发生在列表扫描之后、逐个处理之前；被过滤掉的会话计入 skippedCount。
  function applyConversationFilters(conversations,filters) {
    if(!filters||(!filters.jobName&&!filters.dateFrom&&!filters.dateTo))return {kept:conversations,unparsed:0};
    const kept=[];
    let unparsed=0;
    for(const item of conversations){
      const cand=extractCandidateInfo(item);
      if(filters.jobName&&!jobNameMatches(cand.jobName,filters.jobName))continue;
      if(filters.dateFrom||filters.dateTo){
        const timeText=extractConversationTime(item);
        const parsed=parseConversationDate(timeText);
        if(!parsed){
          unparsed++;
          log(`未能识别会话时间（${timeText||'无时间文本'}），按放行处理：${cand.name||'未知'}`,LOG_LEVEL.WARN);
        }else{
          if(filters.dateFrom&&parsed<filters.dateFrom)continue;
          if(filters.dateTo&&parsed>filters.dateTo)continue;
        }
      }
      kept.push(item);
    }
    return {kept,unparsed};
  }

  function usableCandidateName(name) {
    return !!name&&name.length<=30&&!/^(?:昨天|今天|前天|\d{1,2}月\d{1,2}日|\d{1,2}:\d{2}|未知|头像|简历)$/.test(name)&&
      !/主动沟通的人|提醒牛人回复|使用AI来帮你|\.(?:pdf|docx?)$/i.test(name);
  }

  function readCandidateNameFromChat() {
    const candidates=document.querySelectorAll('.chat-header .name,.chat-info .name,.chat-title .name,.geek-name,.candidate-name,[class*="user-name"]');
    for(const el of candidates){
      if(!isVisible(el))continue;
      const rect=el.getBoundingClientRect();
      // 只认右侧详情区顶部（聊天头部）；页面中下部的姓名元素可能是推荐卡片或旧内容残留。
      if(rect.left<window.innerWidth*.45||rect.top>window.innerHeight*.35)continue;
      const name=BossDOM.candidateName(el.innerText||el.textContent);
      if(usableCandidateName(name))return name;
    }
    return '';
  }

  /**
   * 从会话详情的「沟通职位」信息提取岗位名称。
   * 会话右上区域形如: 沟通职位：售前技术支持（行业头部…）
   * 提取「沟通职位」后面的值作为文件名中的职位名称。
   */
  function readJobNameFromChat() {
    const w = window.innerWidth;
    const candidates = document.querySelectorAll('div, span, p, li, a');
    for (const el of candidates) {
      if (!isVisible(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.left < w * 0.45) continue; // 只看右侧详情区
      const text = (el.textContent || '').trim();
      if (!text.includes('沟通职位')) continue;
      const m = text.match(/沟通职位[：:]\s*([^\s（(，,]{1,30})/);
      if (m && m[1]) return m[1].trim();
      const m2 = text.match(/沟通职位\s*([^\s（(，,]{1,30})/);
      if (m2 && m2[1]) return m2[1].trim();
    }
    // 兜底: SELECTORS.jobName
    const el = findElement(SELECTORS.jobName);
    if (el) {
      const text = el.textContent.trim();
      if (text && text.length < 60) return text;
    }
    return '';
  }

  // 左侧深色导航菜单文本 (兜底排除用, 避免把菜单项当会话)
  // 注意: 「沟通」与「互动」是两个不同菜单项, 「已获取简历」在「沟通」页里
  const LEFT_MENU_TEXTS = [
    '职位管理', '推荐牛人', '搜索', '沟通', '意向沟通',
    '互动', '牛人管理', '道具', '项目外包', '更多'
  ];

  // 中间列表上方的筛选标签/工具文本 (兜底排除用)
  const FILTER_TAB_TEXTS = [
    '全部', '新招呼', '沟通中', '已约面', '已获取简历',
    '已交换电话', '已交换微信', '收藏', '添加自定义标签', '未读', '批量'
  ];

  /**
   * 兜底: 在中间列表区域按「行结构」特征查找会话项
   * 三栏布局: 左(深色导航) | 中(联系人列表) | 右(聊天区)
   * 会话项特征: 位于中间列、含头像/姓名/岗位/时间/附加信息
   */
  function findConversationItemsFallback() {
    const rows = [];
    const all = document.querySelectorAll('div, a, li');
    for (const el of all) {
      if (!isVisible(el)) continue;
      const rect = el.getBoundingClientRect();
      // 排除最左侧深色导航栏 (约前 12% 宽) 与右侧聊天区 (约后 55% 宽)
      if (rect.left < window.innerWidth * 0.12) continue;
      if (rect.left > window.innerWidth * 0.55) continue;
      if (rect.bottom < 0 || rect.top > window.innerHeight) continue;
      const h = rect.height;
      if (h < 40 || h > 180) continue;
      const text = (el.textContent || '').trim();
      if (!text || text.length > 200) continue;
      if (LEFT_MENU_TEXTS.some(m => text.startsWith(m))) continue;
      if (FILTER_TAB_TEXTS.some(m => text.startsWith(m))) continue;
      if (rows.some(r => r.contains(el))) continue;
      rows.push(el);
    }
    return rows;
  }

  function getConversationItems() {
    // 合并「配置选择器命中」与「结构兜底命中」, 确保带红标(未读)的会话也不漏
    const bySelector = findElements(SELECTORS.conversationItem);
    const fallback = findConversationItemsFallback();
    const candidates = bySelector.concat(fallback).filter(el=>!el.closest('#boss-resume-overlay')&&!/主动沟通的人|使用AI来帮你|提醒牛人回复/.test(el.textContent||''));

    // 去重: 若元素被其它已收录元素包含, 保留最外层
    const merged = [];
    for (const el of candidates) {
      if (merged.some(m => m.contains(el))) continue; // 内层, 跳过
      for (let i = merged.length - 1; i >= 0; i--) {
        if (el.contains(merged[i])) merged.splice(i, 1); // el 更外层, 移除内层
      }
      merged.push(el);
    }
    return merged;
  }

  function findConversationListContainer() {
    const bySelector = findElement(SELECTORS.conversationList);
    if (bySelector) return bySelector;

    const items = getConversationItems();
    if (items.length >= 1) {
      let container = items[0].parentElement;
      while (container && container !== document.body && !items.every(it => container.contains(it))) {
        container = container.parentElement;
      }
      return container;
    }
    return null;
  }

  // ==================== 步骤 3: 监测会话列表 ====================

  async function waitForConversationListStable(timeout = 15000) {
    const start = Date.now();
    let lastCount = -1;
    let stableRounds = 0;

    let observer = null;
    const listContainer = findConversationListContainer();
    if (listContainer) {
      observer = new MutationObserver(() => {
        const count = getConversationItems().length;
        if (count !== lastCount) {
          lastCount = count;
          stableRounds = 0;
        }
      });
      observer.observe(listContainer, { childList: true, subtree: true });
    }

    try {
      while (Date.now() - start < timeout) {
        if (ContentState.stopRequested) throw new Error('已停止');

        const items = getConversationItems();
        const count = items.length;

        if (count > 0 && count === lastCount) {
          stableRounds++;
          if (stableRounds >= 2) return items;
        } else {
          stableRounds = 0;
        }
        lastCount = count;
        await delay(600);
      }
      return getConversationItems();
    } finally {
      if (observer) observer.disconnect();
    }
  }

  async function scrollConversationListToLoadAll(container) {
    if (!container) return;

    let lastHeight = -1;
    let stableCount = 0;
    const maxScrolls = 40;

    for (let i = 0; i < maxScrolls; i++) {
      if (ContentState.stopRequested) break;

      container.scrollTop = container.scrollHeight;
      await delay(randomDelay(DELAY.SCAN_MIN, DELAY.SCAN_MAX));

      if (findByText('没有更多')) {
        log('会话列表已到底部 (没有更多)', LOG_LEVEL.INFO);
        break;
      }

      const currentHeight = container.scrollHeight;
      if (currentHeight === lastHeight) {
        stableCount++;
        if (stableCount >= 2) break;
      } else {
        stableCount = 0;
        lastHeight = currentHeight;
      }
    }

    container.scrollTop = container.scrollHeight;
  }

  // ==================== 步骤 1: 定位到沟通页面 ====================

  /**
   * 查找左侧深色导航里的「沟通」菜单项 (排除「意向沟通」「沟通中」「互动」)
   * 匹配文本: "沟通" 或 "沟通362"(带未读角标), 返回最短(最具体)文本元素。
   */
  function findChatNavItem() {
    const candidates = document.querySelectorAll('a, li, div, span');
    let best = null;
    let bestLen = Infinity;
    for (const el of candidates) {
      if (!isVisible(el)) continue;
      const rect = el.getBoundingClientRect();
      if (rect.left > window.innerWidth * 0.3) continue; // 只看左侧
      const raw = (el.textContent || '').trim();
      const compact = raw.replace(/\s+/g, '');
      if (!/^沟通\d*$/.test(compact)) continue; // 沟通 / 沟通362
      if (raw.length < bestLen) { bestLen = raw.length; best = el; }
    }
    return best;
  }

  /**
   * 向上找到最近的「可点击」祖先 (a / li / button / role=button / cursor:pointer)
   * 点击文本 span 可能不触发导航, 改点其可点击祖先更可靠。
   */
  function closestClickable(el) {
    let node = el;
    while (node && node !== document.body && node !== document.documentElement) {
      const tag = node.tagName || '';
      if (/^(A|LI|BUTTON)$/.test(tag)) return node;
      try {
        if (node.getAttribute && (node.getAttribute('role') === 'button' || node.getAttribute('role') === 'link')) return node;
        if (getComputedStyle(node).cursor === 'pointer') return node;
      } catch (e) { /* noop */ }
      node = node.parentElement;
    }
    return el;
  }

  /**
   * 步骤1: 确认已在「沟通」页面。
   * 不做导航——由用户在开始前先点左侧「沟通」进入 (弹窗 UI 已有提示)。
   * 若不在沟通页, 直接返回 false 终止, 提示用户先点「沟通」。
   */
  async function ensureOnCommunicationPage() {
    ContentState.phase = PHASE.SWITCHING;
    reportProgress();

    log('步骤1/5: 确认在「沟通」页面', LOG_LEVEL.INFO);
    await delay(500);

    if (!window.location.href.includes('zhipin.com/web/chat')) {
      log('当前不在「沟通」页面，请先点击左侧「沟通」按钮进入沟通页后再开始', LOG_LEVEL.ERROR);
      return false;
    }

    // 等待聊天区就绪 (输入框/消息区)
    const chatReady = await waitFor(
      () => findElement(SELECTORS.chatEditor) || findElement(SELECTORS.chatMessageArea),
      6000,
      400
    );
    if (chatReady) {
      log('聊天区域已就绪', LOG_LEVEL.SUCCESS);
    } else {
      log('聊天区域未检测到, 继续后续步骤', LOG_LEVEL.INFO);
    }
    return true;
  }

  // ==================== 步骤 2: 点击「已获取简历」标签 ====================

  async function clickTabByName(tabName) {
    const tab = findByText(tabName, 'div, span, a, li, button');
    if (tab) {
      const isActive = tab.classList.contains('active') ||
        tab.classList.contains('selected') ||
        tab.getAttribute('aria-selected') === 'true';
      if (isActive) return true;
    }

    // 调试浏览器按文本点击标签 (更可靠)
    const clicked = await clickByText([tabName], { tag: 'div, span, a, li, button' });
    if (clicked) {
      await delay(randomDelay(DELAY.SWITCH_MIN, DELAY.SWITCH_MAX));
      return true;
    }

    // 兜底: 本地元素点击
    if (tab) {
      await simulateClick(tab);
      await delay(randomDelay(DELAY.SWITCH_MIN, DELAY.SWITCH_MAX));
      return true;
    }
    return false;
  }

  async function gotoAcquiredResumeTab() {
    log('步骤2/5: 点击上方「已获取简历」标签', LOG_LEVEL.INFO);

    const clicked = await clickTabByName('已获取简历');
    if (clicked) {
      log('已切换到「已获取简历」标签', LOG_LEVEL.SUCCESS);
      return;
    }

    const tab = findElement(SELECTORS.acquiredResumeTab);
    if (tab) {
      await simulateClick(tab);
      await delay(randomDelay(DELAY.SWITCH_MIN, DELAY.SWITCH_MAX));
      log('已切换到「已获取简历」标签 (选择器)', LOG_LEVEL.SUCCESS);
      return;
    }

    log('未找到「已获取简历」标签, 请确认已进入沟通页面', LOG_LEVEL.WARN);
  }

  // ==================== 简历识别 / 预览 / 下载 ====================

  /**
   * 按按钮文本查找可点击元素 (中文文本匹配, 不依赖 class)
   * 返回「包含目标文本的最短文本元素」(最深/最具体)。
   */
  function findButtonByText(root, texts) {
    const nodes = root.querySelectorAll('button, a, div, span, [role="button"], [class*="btn"], [class*="button"], [class*="click"]');
    let best = null;
    let bestLen = Infinity;
    for (const el of nodes) {
      if (!isVisible(el)) continue;
      // 排除悬浮提示容器（popover/tooltip/tip）：现场取证 19:16 曾把
      // <div class="popover icon-content popover-bottom" text="下载"> 这个
      // 下载图标的 tooltip 提示误当成按钮点击，白等 40 秒。
      const cls = typeof el.className === 'string' ? el.className : '';
      if (/popover|tooltip|\btip\b|hint/i.test(cls)) continue;
      const t = el.textContent.trim();
      if (!t || t.length > 20) continue;
      if (!texts.some(txt => t === txt || t.includes(txt))) continue;
      if (t.length < bestLen) { bestLen = t.length; best = el; }
    }
    return best;
  }

  /**
   * 查找「附件简历」入口按钮 (会话右上角紫色按钮, 用户确认的下载入口)
   * 优先级: 右上角「附件简历」→ 聊天里的「点击预览附件简历」
   */
  function findAttachmentResumeButton() {
    return findButtonByText(document, ['附件简历', '点击预览附件简历', '预览附件简历', '预览简历']);
  }

  /**
   * 接受附件简历 (若系统提示「是否同意接收附件简历」仍待处理)
   */
  function findAcceptButton() {
    return findButtonByText(document, ['同意', '接收']);
  }

  function findResumeCardInMessage() {
    const msgArea = findElement(SELECTORS.chatMessageArea);
    if (msgArea) {
      const card = findElement(SELECTORS.resumeCard, msgArea);
      if (card) return card;
    }
    // 兜底: 在整个右半屏区域查找简历卡片 (不依赖 chatMessageArea 的真实 class)
    const cards = findElements(SELECTORS.resumeCard, document);
    const w = window.innerWidth;
    return cards.find(el => el.getBoundingClientRect().left > w * 0.45) || null;
  }

  /**
   * 诊断: 当右侧找不到简历卡片时, 打印右半屏含「简历/附件/文件/下载/预览」关键字的元素及其 class,
   * 便于把真实简历卡片的选择器回填到 SELECTORS.resumeCard。
   */
  function debugDumpRightResume() {
    const lines = ['右侧区域简历/附件候选元素: '];
    const w = window.innerWidth;
    const all = document.querySelectorAll('div, a, span, button, img');
    const seen = new Set();
    let count = 0;
    for (const el of all) {
      if (!isVisible(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.left < w * 0.45) continue;
      const cls = String(el.className || '');
      const text = (el.textContent || '').trim().slice(0, 20);
      if (!/(resume|简历|附件|文件|预览|下载|download|file|attach|预览)/i.test(cls + ' ' + text)) continue;
      const key = `${el.tagName}|${cls}|${text}`;
      if (seen.has(key)) continue;
      seen.add(key);
      lines.push(`  <${el.tagName.toLowerCase()} class="${cls.slice(0, 70)}">(${Math.round(r.height)}px, ${text})`);
      if (++count >= 20) break;
    }
    if (!count) lines.push('  (未发现含简历/附件/文件/下载/预览关键字的元素)');
    log(lines.join('\n'), LOG_LEVEL.WARN);
  }

  /**
   * 查找预览容器 (含同源 iframe 内)
   */
  function findPreviewContainer() {
    const direct = findElement(SELECTORS.previewContainer);
    if (direct) return direct;

    const frames = document.querySelectorAll('iframe');
    for (const frame of frames) {
      try {
        const doc = frame.contentDocument;
        if (!doc) continue;
        const el = findElement(SELECTORS.previewContainer, doc);
        if (el) return el;
      } catch (e) { /* 跨域 iframe 不可访问 */ }
    }
    return heuristicPreviewContainer();
  }

  /**
   * 新版全屏简历预览弹层的启发式识别。
   * 现场取证（19:16 真实环境）：点「附件简历」打开的全屏弹层不带
   * resume-preview/modal/drawer 等旧类名，旧选择器全部落空导致
   * openResumePreview 误判「弹层没打开」→ 走错兜底 → 40 秒白等。
   * 新版弹层的稳定特征：
   *   ① 加载中显示「正在加载简历」文案；
   *   ② 加载完成后工具栏出现「切图」按钮（name=open-fallback-tip）；
   *   ③ 或本身是宽>50% 视口的 fixed 大容器，内含 ≥3 个 icon 子元素。
   */
  function heuristicPreviewContainer() {
    // ① 加载中：文案节点的最近大容器
    const loading = Array.from(document.querySelectorAll('div,span,p'))
      .find(el => isVisible(el) && /正在加载简历/.test(el.textContent || ''));
    if (loading) return loading.closest('div[class]') || loading.parentElement;

    // ② 「切图」按钮所在弹层
    const cutBtn = document.querySelector('button[name="open-fallback-tip"]');
    if (cutBtn && isVisible(cutBtn)) {
      const shell = cutBtn.closest('div[class]');
      if (shell) {
        const r = shell.getBoundingClientRect();
        if (r.width > window.innerWidth * 0.3) return shell;
      }
    }

    // ③ 大尺寸 fixed 容器内含多个图标
    for (const el of document.querySelectorAll('body > div')) {
      const style = getComputedStyle(el);
      if (!/fixed|absolute/.test(style.position)) continue;
      const r = el.getBoundingClientRect();
      if (r.width < window.innerWidth * 0.5 || r.height < window.innerHeight * 0.5) continue;
      const icons = el.querySelectorAll('[class*="icon"]').length;
      if (icons >= 3) return el;
    }
    return null;
  }

  /**
   * 在预览容器(或同源 iframe)内查找下载按钮。
   * 用户确认: 预览弹层顶部有 3 个按钮, 最右侧是下载按钮。
   * 策略: ① 文本「下载/保存」优先; ② 顶部按钮行「最右侧」按钮兜底。
   *
   * 注意: 兜底「最右侧按钮」只在确认预览容器存在时使用——
   * 之前在 document 全页面范围兜底, 会把右侧工具栏图标或「附件简历∨」
   * 自己误判成下载按钮 (class 都含 btn/icon), 导致点了个寂寞还白等 40 秒。
   */
  function findPreviewDownloadButton() {
    const container = findPreviewContainer();

    // 1) 有预览容器: 在容器内文本优先, 其次容器内顶部最右按钮
    if (container) {
      const byText = findButtonByText(container, ['下载', '保存', '下载简历', '下载附件']);
      if (byText) return byText;
      // 现场取证：弹层顶部工具栏 3 个图标（新窗口↗/打印🖨/下载⬇），最右是下载；
      // 但「切图」按钮竖排在弹层最右缘且 top 也小，按「最右」会误选它，必须排除。
      const buttons = Array.from(container.querySelectorAll('button, [role="button"], [class*="btn"], [class*="button"], [class*="icon"], i, svg, span'))
        .filter(isVisible)
        .filter(el => el.getAttribute('name') !== 'open-fallback-tip' && !/切图|旋转|放大|缩小|打印/.test(el.textContent || ''))
        .filter(el => {
          const cls = typeof el.className === 'string' ? el.className : (el.getAttribute('class') || '');
          return !/popover|tooltip|\btip\b/i.test(cls);
        })
        .filter(el => {
          // 关闭 X 比下载图标更靠右，是最容易被误选的元素（蒋睿会话就点到了它）。
          const cls = typeof el.className === 'string' ? el.className : (el.getAttribute('class') || '');
          const aria = [el.getAttribute('aria-label'), el.getAttribute('title')].filter(Boolean).join(' ');
          const text = (el.textContent || '').trim();
          return !/close|关闭|×|✕/i.test(`${cls} ${aria}`) && text !== '×' && text !== '✕';
        })
        .filter(el => {
          // 日志取证：弹层 wrapper（boss-popup__wrapper/boss-dialog）会被当「按钮」选出来，
          // 点容器本身毫无意义。只接受小尺寸元素（图标按钮宽高都不超过 120px）。
          const r = el.getBoundingClientRect();
          return r.width <= 120 && r.height <= 120 && r.width > 0;
        });
      let cr;
      try { cr = container.getBoundingClientRect(); } catch (e) { cr = null; }
      const topButtons = cr
        ? buttons.filter(b => (b.getBoundingClientRect().top - cr.top) < 120)
        : buttons;
      const group = topButtons.length ? topButtons : buttons;
      // 有「下载/保存」标识的优先；没有标识时退回最右，但已排除关闭 X。
      const evidence = group.filter(el => /下载|保存|download|save/i.test(
        `${el.textContent || ''} ${el.getAttribute('aria-label') || ''} ${el.getAttribute('title') || ''}`
      ));
      const pool = evidence.length ? evidence : group;
      let rightmost = pool[0];
      for (const b of pool) {
        if (!rightmost || b.getBoundingClientRect().left > rightmost.getBoundingClientRect().left) rightmost = b;
      }
      // 都定不到时返回容器本身：下载流程会改走「工具栏坐标 + 落点证据」路径，不会直接判失败。
      return rightmost || findElement(SELECTORS.previewDownloadBtn) || container;
    }

    // 2) 没有预览容器: 只认全页面上文本明确是「下载/保存」的按钮,
    //    不再做位置兜底 (那是误报的来源)。
    return findButtonByText(document, ['下载简历', '下载附件', '附件下载', '下载附件简历', '保存到本地']);
  }

  /**
   * 关闭预览弹层: 点击弹窗右上角的「X」关闭按钮 (真实鼠标点击)。
   * 策略: ① 按文本「×/✕/关闭」调试点击; ② class/aria-label 含 close 的按钮;
   * ③ 兜底 Esc。
   */
  async function closePreview() {
    // 1) 预览容器内优先
    const container = findPreviewContainer();
    const root = container || document;

    // 2) class/aria-label 含 close 的关闭按钮 (弹窗右上角 X 的常见特征)
    try {
      const closeBtn = root.querySelector('[class*="close"], [class*="Close"], [aria-label*="关闭"], [aria-label*="close"], [aria-label*="Close"]');
      if (closeBtn && isVisible(closeBtn)) {
        await simulateClick(closeBtn);
        return;
      }
    } catch (e) { /* noop */ }

    // 3) 文本「关闭 / × / ✕」调试浏览器点击
    const byText = findButtonByText(root, ['关闭', '×', '✕']);
    if (byText) {
      await clickByText(['关闭', '×', '✕']);
      return;
    }

    // 4) 兜底 Esc
    try {
      document.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true
      }));
    } catch (e) { /* noop */ }
  }

  /**
   * 发送重命名请求 (必须在点击下载「之前」调用, 保证队列顺序)
   */
  async function sendRenameRequest(candidate) {
    const requestId=crypto.randomUUID();
    const response=await BossDOM.message({
        type: MSG.RENAME_DOWNLOAD,
        data: {
          requestId,
          jobName: candidate.jobName,
          candidateName: candidate.name,
          originalFilename: ''
        }
      });
    if(!response?.ok)throw new Error(response?.error||'下载重命名准备失败');
    return requestId;
  }

  /**
   * 右半屏区域内容签名 (不依赖 chatMessageArea 的真实 class)
   * 用右侧区域叶子文本 + 图片数量作为「内容是否切换」的依据。
   * 未选中联系人时右侧是「未选中联系人/列表只展示近30天」, 打开对话后变为消息内容。
   */
  function rightPanelSignature() {
    const w = window.innerWidth;
    const parts = [];
    let imgCount = 0;
    const seen = new Set();
    const nodes = document.querySelectorAll('div, span, p, a, img');
    for (const n of nodes) {
      if (!isVisible(n)||n.closest('#boss-resume-overlay')) continue;
      const r = n.getBoundingClientRect();
      if (r.left < w * 0.45) continue;
      if (n.tagName === 'IMG') { imgCount++; continue; }
      if (n.children && n.children.length) continue; // 只取叶子文本
      const t = (n.textContent || '').trim();
      if (!t) continue;
      const key = t.slice(0, 30);
      if (seen.has(key)) continue;
      seen.add(key);
      parts.push(key);
    }
    return imgCount + '|' + parts.slice(0, 40).join('|');
  }

  /**
   * 等待右侧内容切换完成 (解决旧会话 DOM 仍存在导致的错配竞态)
   */
  async function waitForConversationSwitch(prevSignature, timeout = 8000, expectedName = '') {
    return waitFor(() => {
      if (rightPanelSignature() !== prevSignature) return true;
      // 相邻会话的右栏文本差异很小（同一岗位、相似话术）时签名可能不变，
      // 此时用聊天头部姓名确认已切到目标会话，避免误判为“未打开”而跳过。
      if (expectedName) {
        const header = readCandidateNameFromChat();
        if (header && header === expectedName) return true;
      }
      return false;
    }, timeout, 300);
  }

  /**
   * 打开附件简历预览: 点击右上角「附件简历」按钮 (或聊天里的「点击预览附件简历」)
   */
  async function openResumePreview() {
    // 1) 点「附件简历」按钮 (全程调试浏览器模拟点击)
    let clicked = await clickByText(['附件简历'], { fractionX: 0.3 });
    if (!clicked) {
      const attachBtn = findAttachmentResumeButton();
      if (!attachBtn) {
        log('未找到「附件简历」入口按钮', LOG_LEVEL.WARN);
        return false;
      }
      log(`点击「${(attachBtn.textContent || '').trim().slice(0, 12)}」...`, LOG_LEVEL.INFO);
      await simulateClick(attachBtn, 0.3);
    }
    await delay(600);

    // 2) 多数会话点击「附件简历」后预览直接打开；先安静等待，避免对不存在的下拉「预览」按钮报错刷屏。
    let appeared = await waitFor(
      () => findPreviewContainer() || findPreviewDownloadButton(),
      6000,
      300
    );
    if (appeared) return true;

    // 3) 兜底: 部分会话会先弹出下拉选项，需要再点一次「预览」类选项（没有则静默跳过）。
    const option = await waitFor(
      () => findButtonByText(document, ['预览附件简历', '预览简历', '查看简历', '在线预览', '预览']),
      2500,
      200
    );
    if (option) {
      await clickByText(['预览附件简历', '预览简历', '查看简历', '在线预览', '预览'], { quiet: true });
      await delay(randomDelay(DELAY.DOWNLOAD_MIN, DELAY.DOWNLOAD_MAX));
      // 4) 等待预览出现 (弹层 / 同源 iframe / 下载按钮)
      appeared = await waitFor(
        () => findPreviewContainer() || findPreviewDownloadButton(),
        10000,
        300
      );
    }
    return !!appeared;
  }

  /**
   * 兜底: 直接点击「下载」按钮
   */
  async function tryDirectDownload(candidate) {
    const btn = findButtonByText(document, ['下载', '下载简历', '下载附件']);
    if (!btn) return false;

    await downloadOnce(candidate,btn);
    log('已点击下载按钮', LOG_LEVEL.INFO);
    await delay(randomDelay(DELAY.DOWNLOAD_MIN, DELAY.DOWNLOAD_MAX));
    return true;
  }

  /**
   * 处理单个会话: 打开对话 → 查找简历 → 预览 → 点击预览下载按钮 → 重命名下载
   */
  async function processConversation(conversation, index, total) {
    if (ContentState.stopRequested) return 'stopped';

    const candidate = extractCandidateInfo(conversation);
    const hadName=usableCandidateName(candidate.name);
    candidate.conversationKey=downloadConversationKey(conversation,candidate);
    const prevSignature = rightPanelSignature();
    const wasSelected=BossDOM.selected(conversation);

    log(`[${index}/${total}] 打开会话: ${candidate.name || '未知'}${candidate.jobName ? ' · ' + candidate.jobName : ''}`, LOG_LEVEL.INFO);

    await simulateClick(conversation);
    await delay(randomDelay(DELAY.SWITCH_MIN, DELAY.SWITCH_MAX));

    // 等待右侧内容切换, 避免读到上一个会话的简历卡片
    let switched = (wasSelected&&BossDOM.selected(conversation))||await waitForConversationSwitch(prevSignature, 6000, candidate.name);
    if (!switched) {
      // 第一次没点中: 直接点会话项内真正可点击的元素 (cursor:pointer / 姓名头像)
      log('首次点击未打开会话, 尝试点击内层可点击元素...', LOG_LEVEL.WARN);
      await simulateClick(resolveClickTarget(conversation) || conversation);
      await delay(randomDelay(DELAY.SWITCH_MIN, DELAY.SWITCH_MAX));
      switched = await waitForConversationSwitch(prevSignature, 6000, candidate.name);
    }
    if (!switched) {
      throw new Error(`${candidate.name}：未确认会话切换，取消下载，避免保存上一人的简历`);
    }
    await delay(500);

    // 岗位名称优先取会话详情中的「沟通职位」信息 (用于文件命名)
    const chatJob = readJobNameFromChat();
    if (chatJob) {
      candidate.jobName = chatJob;
      log(`沟通职位: ${chatJob}`, LOG_LEVEL.INFO);
    }
    // 姓名以打开会话前从列表项解析的结果为准（与日志一致、不依赖聊天区）；
    // 聊天区头部可能残留上一个会话的姓名（Vue 复用 DOM），仅作兜底。
    // 聊天区姓名只作兜底：与列表名不同时静默采用列表名，不再输出无关提示。
    const chatName=readCandidateNameFromChat();
    if(!hadName&&chatName){
      candidate.name=chatName;
    }
    if(!usableCandidateName(candidate.name))throw new Error('已打开会话，但未读取到可用姓名，取消下载以免把日期或提示文字写入文件名');
    if(!hadName)candidate.conversationKey=downloadConversationKey(conversation,candidate);
    if(ContentState.processedNames.has(candidate.conversationKey)){
      ContentState.skippedCount++;log(`已下载过 ${candidate.name}，跳过重复会话`,LOG_LEVEL.INFO);return 'skipped';
    }

    // 0) 若有「同意」接收附件简历的待处理提示, 先点击同意
    const acceptBtn = findAcceptButton();
    if (acceptBtn) {
      log('检测到「同意」接收附件简历, 点击同意...', LOG_LEVEL.INFO);
      await simulateClick(acceptBtn);
      await delay(randomDelay(DELAY.SWITCH_MIN, DELAY.SWITCH_MAX));
    }

    // 1) 打开附件简历预览 (点击右上角「附件简历」或聊天里的「点击预览附件简历」)
    const previewOpened = await openResumePreview();
    if (!previewOpened) {
      // 兜底: 直接点击「下载」按钮
      const direct = await tryDirectDownload(candidate);
      if (direct) {
        await closePreview();
        log(`直接下载完成: ${candidate.name || '未知'}`, LOG_LEVEL.SUCCESS);
        reportProgress();
        await delay(randomDelay(DELAY.AFTER_MIN, DELAY.AFTER_MAX));
        return 'downloaded';
      }
      ContentState.failedCount++;
      log('未能打开附件简历预览, 且无直接下载按钮', LOG_LEVEL.ERROR);
      debugDumpRightResume();
      reportProgress();
      return 'failed';
    }

    // 2) 在预览上查找下载按钮
    const downloadBtn = findPreviewDownloadButton();
    if (!downloadBtn) {
      ContentState.failedCount++;
      log('预览中未找到下载按钮', LOG_LEVEL.ERROR);
      debugDumpRightResume();
      reportProgress();
      await closePreview();
      return 'failed';
    }

    // 3) 下载前重命名 → 点击下载 (优先调试浏览器按文本点击, 兜底用位置最右按钮)
    await downloadOnce(candidate,downloadBtn);
    await closePreview();
    log(`下载完成: ${candidate.name || '未知'}`, LOG_LEVEL.SUCCESS);
    reportProgress();
    // 下载成功后也停留一下, 避免「点开-下载-立刻下一个」的固定节奏。
    await delay(randomDelay(DELAY.AFTER_MIN, DELAY.AFTER_MAX));

    return 'downloaded';
  }

  /**
 * 风控提示检测：现场反馈曾因下载过于密集触发 BOSS 安全机制导致账号受限。
 * 与牛人触达/主动回复的 guard 保持一致——一旦出现验证或「操作频繁」提示立即停手，
 * 继续点击只会让限制加重。每份下载前后各查一次。
 */
function assertNoRiskSignal() {
  if (ContentState.stopRequested) return;
  if (location.href.includes('_security_check')) {
    ContentState.stopRequested=true;throw new Error('检测到安全验证，已停止本轮下载。请手动完成验证后再重新开始。');
  }
  const text = (document.body?.innerText || '').slice(0, 4000);
  if (/安全验证|滑块验证|图形验证|关闭验证|刷新验证|请完成验证/.test(text)) {
    ContentState.stopRequested=true;throw new Error('检测到安全验证提示，已停止本轮下载。请手动完成验证后再重新开始。');
  }
  if (/操作频繁|请稍后再试|今日次数已达上限|稍后重试|开聊权益不足|账号异常/.test(text)) {
    ContentState.stopRequested=true;throw new Error('检测到「操作频繁」等平台限制提示，已停止本轮下载，避免账号被限制。');
  }
}

/**
   * 拟人停顿: 现场反馈曾触发 BOSS 安全机制导致账号受限,
   * 因此每个会话之间都插入「长短不一 + 偶发滚动/长休息」的等待, 不再是固定节奏。
   */
  async function humanPause(index) {
    assertNoRiskSignal();
    // 1) 轻微滚动页面, 模拟人在看列表 (约 1/3 概率)
    if (Math.random() < 0.35) {
      try {
        const scroller = document.querySelector('.chat-list,[class*="list-scroll"],.chat-content') || document.scrollingElement;
        const top = scroller?.scrollTop || 0;
        scroller.scrollTop = top + Math.round((Math.random() * 160 - 80));
        await delay(randomDelay(400, 1400));
      } catch (e) { /* noop */ }
    }
    // 2) 会话间基础等待
    await delay(randomDelay(DELAY.ACCEPT_MIN, DELAY.ACCEPT_MAX));
    // 3) 每 4 份安排一次长休息, 拉大整体操作密度差异
    if ((index + 1) % 4 === 0) {
      const long = randomDelay(DELAY.BATCH_BREAK_MIN, DELAY.BATCH_BREAK_MAX);
      log(`已处理 ${index + 1} 个会话, 暂停 ${Math.round(long / 1000)} 秒以降低操作密度`, LOG_LEVEL.INFO);
      await delay(long);
      assertNoRiskSignal();
    }
  }

  /**
   * 步骤4: 遍历会话列表, 逐个下载简历
   */
  async function processAllConversations(conversations) {
    const total = conversations.length;
    log(`步骤4/5: 开始遍历 ${total} 个会话并下载简历${ContentState.resume ? ' (续跑)' : ''}`, LOG_LEVEL.INFO);

    let skippedResume = 0;
    for (let i = 0; i < total; i++) {
      if (ContentState.stopRequested) {
        log('收到停止指令, 提前结束遍历', LOG_LEVEL.WARN);
        break;
      }

      // 下载上限检查: 达到后停止遍历 (与 SW 层检查互为兜底)
      if (ContentState.maxDownloadCount > 0 && ContentState.downloadedCount >= ContentState.maxDownloadCount) {
        log(`已达到下载上限 ${ContentState.maxDownloadCount} 份, 停止遍历剩余会话`, LOG_LEVEL.SUCCESS);
        ContentState.stopRequested = true;
        break;
      }

      const conversation = conversations[i];
      const cand = extractCandidateInfo(conversation);
      const key = downloadConversationKey(conversation,cand);

      // 续跑: 跳过已处理过的会话
      if (ContentState.processedNames.has(key)) {
        skippedResume++;
        log(`[${i + 1}/${total}] 已处理, 跳过: ${cand.name || '未知'}`, LOG_LEVEL.INFO);
        ContentState.scannedCount = i + 1;
        reportProgress();
        continue;
      }

      ContentState.phase = PHASE.DOWNLOADING;
      reportProgress();

      try {
        await processConversation(conversation, i + 1, total);
      } catch (err) {
        if (ContentState.stopRequested || err.message === '已停止') {
          log('收到停止指令, 提前结束遍历', LOG_LEVEL.WARN);
          break;
        }
        ContentState.failedCount++;
        log(`处理会话出错: ${err.message}`, LOG_LEVEL.ERROR);
        if(err.downloadUncertain){
          // 下载结果未确认：常见于浏览器拦截「自动下载多个文件」，或文件仍在写入磁盘。
          // 此时不能重复点击下载，但也不应中断整轮，记为失败后继续下一个会话。
          log('未确认该会话的下载结果（浏览器可能拦截了自动下载多个文件，或文件仍在保存中），记为失败并继续下一个会话；如页面顶部出现下载拦截提示，请选择「允许」后重跑',LOG_LEVEL.WARN);
        }
      }

      // 下载确认完成时即记录断点，即使后续关闭预览失败也不会重复保存。

      ContentState.scannedCount = i + 1;
      reportProgress();

      // 下载上限检查: 下载完成后再校验一次, 避免多下一份
      if (ContentState.maxDownloadCount > 0 && ContentState.downloadedCount >= ContentState.maxDownloadCount) {
        log(`已达到下载上限 ${ContentState.maxDownloadCount} 份, 停止遍历剩余会话`, LOG_LEVEL.SUCCESS);
        ContentState.stopRequested = true;
        break;
      }

      // 会话间停顿, 降低风控概率
      await humanPause(i);
    }

    if (!ContentState.stopRequested) {
      log(`遍历完成: 下载 ${ContentState.downloadedCount} / 跳过 ${ContentState.skippedCount} / 失败 ${ContentState.failedCount} / 共 ${total}${skippedResume ? ' (续跑跳过 ' + skippedResume + ')' : ''}`, LOG_LEVEL.SUCCESS);
    }
  }

  // ==================== 岗位列表抓取（供岗位设置同步） ====================

  // 在页面上下文抓取「职位管理」的开放中岗位卡片。
  // 职位列表渲染在 zhipin 自己的 iframe（web/frame/job_v2）里，主 frame 只有顶部导航；
  // job_v2 帧内还可能再嵌套 srcdoc/子 iframe，因此按 BFS 递归遍历所有同源文档。
  // 现场诊断：旧版只扫一层 iframe 且把「外层容器」当卡片 —— 容器首行是「全部」筛选页签，
  // 薪资行又要求必须带空格，导致「候选:1/岗位:0」。修复：
  //   ① 递归遍历嵌套 iframe；② 候选从最内层往外逐个解析（同名去重）；
  //   ③ 岗位名在循环里逐行甄别，不合格的行跳过而不是整卡作废；
  //   ④ 薪资改为全文匹配，不再要求薪资行必须含空格；
  //   ⑤ 诊断输出候选卡文本样例，便于后续定位页面结构变化。
  function scrapeJobListInPage() {
    const clean = s => String(s || '').replace(/\s+/g, ' ').trim();
    const KEYWORDS = /开放中|待开放|已关闭|审核未通过|看过我|已看过|沟通过|已投|全部|编辑|关闭|发布职位|招聘规范|职位管理|解锁更多/;
    // 推广/运营横幅（如「想要更多优先曝光机会吗？」）也会带「开放中」绿点，必须显式排除。
    const PROMO = /曝光|优先|机会|开通|增值|会员|立即|领取|更多|推广|广告|吗[?？]/;
    const isPromoName = s => !s || PROMO.test(s) || /[?？]$/.test(s);
    // 岗位名特征：中文/字母/数字/常见符号组合，长度 2~30，不含空白分隔的多段统计
    const isJobName = s => /^[\u4e00-\u9fa5A-Za-z0-9/（）()·+【】\[\]\-、]+$/.test(s) && s.length >= 2 && s.length <= 30;
    const SALARY_RE = /\d+\s*-\s*\d+K|面议|元\/月/;
    const STATS_RE = /看.?.?过|沟通过|已投/;

    const parseDoc = doc => {
      if (!doc || !doc.body) return { jobs: [], bodyLen: 0, hasOpen: false, cardCount: 0, cardNames: [], cardSample: '' };
      const bodyText = (doc.body.innerText || '').replace(/\s+/g, '');
      // 「开放中」+ 统计文案或薪资特征即视为候选卡片；上限放宽到 2000 字，
      // 兼容把页签栏 + 多张岗位卡包在一起的外层容器。
      const candidates = [...doc.querySelectorAll('div,li,section,article')].filter(el => {
        const t = (el.innerText || '').replace(/\s+/g, '');
        return t.length > 10 && t.length < 2000 && t.includes('开放中') && (STATS_RE.test(t) || SALARY_RE.test(t));
      });
      const domDepth = el => { let d = 0, n = el; while (n.parentElement) { d++; n = n.parentElement; } return d; };
      const parseCard = card => {
        const lines = (card.innerText || '').split('\n').map(clean).filter(Boolean);
        let name = '';
        // 岗位名可能和「急」徽标挤在同一行（如「新媒体运营 急」），先剥掉尾部徽标词再校验。
        for (const raw of lines) {
          const line = raw.replace(/\s+(急|新|热招|荐|HOT|hot)$/, '').trim();
          if (!line || /^\d+$/.test(line) || KEYWORDS.test(line) || line === '急' || !isJobName(line)) continue;
          name = line; break;
        }
        if (!name || isPromoName(name)) return null;
        const text = lines.join(' ');
        // 真实岗位卡必有薪资特征（x-yK/面议/元每月）；推广横幅没有，据此兜底过滤。
        // 不再要求薪资行必须含空格 —— 新版 UI 薪资可能是独立行「15-25K」。
        const salaryMatch = /\d+\s*-\s*\d+K|面议/.exec(text);
        if (!salaryMatch) return null;
        // 岗位信息行（如「西安 | 3-5年 | 本科 | 5-6K | 全职」或旧版「杭州 3-5年 本科 15-25K」）。
        // 必须在这一行内定位工作地点：早期版本从整卡所有词里取第一个非特征词，
        // 会把卡片里的碎片词（如「竞」）误当城市，出现「工作地点=竞」。
        const infoLine = lines.find(line =>
          line !== name && !KEYWORDS.test(line) && line.length <= 80 &&
          /(\d+\s*-\s*\d+\s*年|\d+\s*-\s*\d+K|面议)/.test(line)
        ) || '';
        const segments = infoLine ? infoLine.split(/[|｜]/).map(clean).filter(Boolean) : [];
        const parts = segments.length > 1 ? segments : (infoLine ? infoLine.split(/\s+/) : []);
        const salaryTok = parts.find(p => /\d+\s*-\s*\d+K|面议/.test(p));
        const yearsTok = parts.find(p => /\d+\s*-\s*\d+\s*年/.test(p) && !/K/.test(p));
        const degreeTok = parts.find(p => /^(初中|高中|中专|大专|本科|硕士|博士|学历不限)/.test(p));
        const isMeta = p => p === salaryTok || p === yearsTok || p === degreeTok ||
          /^(全职|兼职|实习|急|面议|学历不限)$/.test(p);
        // 地点优先取信息行里第一个非特征段；该行缺失时才回退到整卡词，且要求 >=2 字避免碎片词。
        const location = parts.find(p => !isMeta(p) && p.length >= 2 && p.length <= 12) ||
          lines.filter(l => l !== name && !KEYWORDS.test(l)).join(' ').split(/\s+/)
            .find(t => !isMeta(t) && t.length >= 2 && t.length <= 12 && /^[\u4e00-\u9fa5]/.test(t)) || '';
        return {
          name: name.replace(/(招|急聘|急)$/, ''),
          urgent: lines.some(l => l === '急' || /(^|\s)急$/.test(l)),
          location,
          minYears: yearsTok ? Number(/(\d+)\s*-\s*\d+\s*年/.exec(yearsTok)[1]) : 0,
          degree: degreeTok || '',
          salary: salaryTok ? salaryTok.replace(/\s+/g, '') : salaryMatch[0].replace(/\s+/g, ''),
          jobType: parts.includes('全职') || lines.includes('全职') ? '全职' : '',
          status: '开放中'
        };
      };
      // 从最内层往外解析：内层是真卡片，外层容器兜底；同名岗位靠最终去重丢弃。
      const jobs = [...candidates].sort((a, b) => domDepth(b) - domDepth(a))
        .map(parseCard).filter(job => job && job.name);
      return {
        jobs,
        bodyLen: bodyText.length,
        hasOpen: bodyText.includes('开放中'),
        cardCount: candidates.length,
        cardNames: candidates.map(c => (c.innerText || '').split('\n')[0]).map(clean).slice(0, 10),
        cardSample: candidates.length ? clean((candidates[0].innerText || '').split('\n').slice(0, 6).join('|')).slice(0, 80) : ''
      };
    };

    // BFS 收集主文档 + 所有可访问的同源 iframe（含嵌套），上限 20 个防失控。
    const frames = [{ doc: document, label: '主帧' }];
    for (let i = 0; i < frames.length && frames.length < 20; i++) {
      for (const frame of frames[i].doc.querySelectorAll('iframe')) {
        let child = null;
        try { child = frame.contentDocument; } catch (e) { /* 跨域不可访问 */ }
        if (child) frames.push({ doc: child, label: `iframe(${frame.src ? frame.src.slice(0, 40) : 'srcdoc'})` });
      }
    }
    let jobs = [];
    const diagParts = [];
    for (const { doc, label } of frames) {
      const r = parseDoc(doc);
      jobs = jobs.concat(r.jobs);
      diagParts.push(`${label} ${r.bodyLen} 字/开放中:${r.hasOpen}/候选:${r.cardCount || 0}/岗位:${r.jobs.length}` +
        (r.cardNames && r.cardNames.length ? `(首行:${r.cardNames.join('|')})` : '') +
        (!r.jobs.length && r.cardSample ? `样例:${r.cardSample}` : ''));
    }
    // 去重（按岗位名）
    const seen = new Set();
    const unique = jobs.filter(j => { if (seen.has(j.name)) return false; seen.add(j.name); return true; });
    return { jobs: unique, diag: diagParts.join('；') };
  }

  // ==================== 工作流控制 ====================

  function finishWorkflow(success) {
    ContentState.running = false;
    if (listObserver) {
      listObserver.disconnect();
      listObserver = null;
    }
    // 工作流结束断开调试会话，消除浏览器顶部「正在调试」横幅
    BossDOM.message({ type: MSG.CDP_DETACH }, 3000).catch(() => {});

    if (success) {
      ContentState.phase = PHASE.DONE;
      reportProgress();
      chrome.runtime.sendMessage({
        type: MSG.WORKFLOW_COMPLETE,
        data: {
          scannedCount: ContentState.scannedCount,
          skippedCount: ContentState.skippedCount,
          failedCount: ContentState.failedCount,
          downloadedCount: ContentState.downloadedCount
        }
      }).catch(() => {});
    } else {
      ContentState.phase = PHASE.IDLE;
      reportProgress();
      log('工作流已停止', LOG_LEVEL.WARN);
    }
  }

  /**
   * 主工作流 (五步):
   * 1. 定位沟通页面  2. 切换「已获取简历」标签  3. 监测会话列表
   * 4. 遍历下载(打开对话→预览→下载按钮→重命名→下载)
   */
  async function runWorkflow(data) {
    if (ContentState.running) {
      log('工作流已在运行中', LOG_LEVEL.WARN);
      return { ok: false, error: '工作流已在运行中' };
    }

    const resume = !!(data && data.resume);
    ContentState.running = true;
    ContentState.stopRequested = false;
    ContentState.resume = resume;
    ContentState.processedNames = new Set(data && Array.isArray(data.processedNames) ? data.processedNames : []);
    // 下载上限: 0 或非正数表示不限制
    const maxN = Number(data && data.maxDownloadCount);
    ContentState.maxDownloadCount = Number.isFinite(maxN) && maxN > 0 ? maxN : 0;
    ContentState.scannedCount = 0;
    ContentState.skippedCount = 0;
    ContentState.failedCount = 0;
    ContentState.downloadedCount = 0;
    ContentState.totalConversations = 0;
    ContentState.filters = (data && data.filters && (data.filters.jobName || data.filters.dateFrom || data.filters.dateTo))
      ? {jobName:String(data.filters.jobName||'').trim(),dateFrom:data.filters.dateFrom||'',dateTo:data.filters.dateTo||''}
      : null;

    log(`开始执行简历自动下载工作流 (v${SCRIPT_VERSION}${resume ? ', 续跑' : ''}${ContentState.maxDownloadCount > 0 ? ', 上限 ' + ContentState.maxDownloadCount + ' 份' : ''})`, LOG_LEVEL.INFO);
    if (ContentState.filters) {
      const f = ContentState.filters;
      const range = (f.dateFrom || '不限') + ' ~ ' + (f.dateTo || '不限');
      log(`已启用过滤条件：岗位=${f.jobName || '全部'}，日期=${range}`, LOG_LEVEL.INFO);
    }

    // 点击开始即接管当前页面：attach chrome.debugger 发可信点击，触发 BOSS 下载按钮。
    // 期间浏览器顶部会出现「正在调试此浏览器」横幅，属正常，工作流结束自动断开。
    const cdpReady = await BossDOM.message({ type: MSG.CDP_ATTACH }, 5000).then(r => !!r?.ok).catch(() => false);
    log(cdpReady
      ? '已接管当前页面（可信点击调试会话已建立，浏览器顶部会出现调试横幅，属正常）'
      : '调试会话建立失败，将降级为合成点击（BOSS 下载按钮可能无法触发）', cdpReady ? LOG_LEVEL.INFO : LOG_LEVEL.WARN);

    try {
      // 步骤1: 确认在「沟通」页面 (不在则终止, 提示用户先点「沟通」)
      const onChatPage = await ensureOnCommunicationPage();
      if (!onChatPage) {
        finishWorkflow(false);
        return { ok: false, error: '请先点击左侧「沟通」进入沟通页' };
      }
      if (ContentState.stopRequested) { finishWorkflow(false); return { ok: true }; }

      // 步骤2: 点击「已获取简历」标签
      await gotoAcquiredResumeTab();
      if (ContentState.stopRequested) { finishWorkflow(false); return { ok: true }; }

      // 步骤3: 监测左侧会话列表
      ContentState.phase = PHASE.SCANNING;
      reportProgress();
      log('步骤3/5: 开始监测「已获取简历」会话列表', LOG_LEVEL.INFO);

      let stableItems = await waitForConversationListStable();
      if (stableItems.length === 0) {
        log('列表为空, 尝试滚动加载后重试', LOG_LEVEL.WARN);
        const emptyContainer = findConversationListContainer();
        if (emptyContainer) await scrollConversationListToLoadAll(emptyContainer);
        stableItems = await waitForConversationListStable(10000);
      }

      if (stableItems.length === 0) {
        debugDumpLeftCandidates();
        log('「已获取简历」列表中没有会话', LOG_LEVEL.WARN);
        finishWorkflow(true);
        return { ok: true };
      }

      // 滚动加载全部会话
      const listContainer = findConversationListContainer();
      if (listContainer) {
        await scrollConversationListToLoadAll(listContainer);
      }

      let conversations = getConversationItems();
      ContentState.totalConversations = conversations.length;
      reportProgress();
      log(`获取到 ${conversations.length} 个会话`, LOG_LEVEL.INFO);

      // CR-2: 列表扫描完成后、逐个下载之前执行过滤
      if (ContentState.filters) {
        const {kept, unparsed} = applyConversationFilters(conversations, ContentState.filters);
        const filteredOut = conversations.length - kept.length;
        if (filteredOut > 0) {
          ContentState.skippedCount += filteredOut;
          log(`过滤后剩余 ${kept.length} 个会话，跳过 ${filteredOut} 个不符合条件的会话`, LOG_LEVEL.INFO);
        }
        if (unparsed > 0) log(`其中 ${unparsed} 个会话未能识别时间，已按放行处理`, LOG_LEVEL.WARN);
        conversations = kept;
        ContentState.totalConversations = conversations.length;
        reportProgress();
        if (!conversations.length) {
          log('没有符合过滤条件的会话，无需下载', LOG_LEVEL.WARN);
          finishWorkflow(true);
          return { ok: true };
        }
      }

      if (ContentState.stopRequested) { finishWorkflow(false); return { ok: true }; }

      // 步骤4: 遍历会话, 逐个下载
      await processAllConversations(conversations);

      if (ContentState.stopRequested) {
        finishWorkflow(false);
        return { ok: true };
      }

      finishWorkflow(true);
      return { ok: true };
    } catch (err) {
      ContentState.running = false;
      if (listObserver) {
        listObserver.disconnect();
        listObserver = null;
      }
      ContentState.phase = PHASE.ERROR;
      reportProgress();
      log(`工作流出错: ${err.message}`, LOG_LEVEL.ERROR);
      chrome.runtime.sendMessage({
        type: MSG.WORKFLOW_ERROR,
        data: { message: err.message }
      }).catch(() => {});
      return { ok: false, error: err.message };
    }
  }

  // ==================== 消息监听 ====================

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || !message.type) return true;

    switch (message.type) {

      // 后台用它检测本脚本是否已在当前标签页存活 (未存活则重新注入)
      case MSG.PING:
        sendResponse({ ok: true });
        return false;

      case MSG.START_WORKFLOW:
        // 立即确认收到, 工作流异步执行; 避免 SW 阻塞等待整个工作流结束
        sendResponse({ ok: true });
        runWorkflow(message.data).catch(err => {
          ContentState.running = false;
          log(`工作流异常: ${err.message}`, LOG_LEVEL.ERROR);
        });
        return false;

      case MSG.STOP_WORKFLOW:
        ContentState.stopRequested = true;
        log('收到停止指令, 停止工作流', LOG_LEVEL.WARN);
        sendResponse({ ok: true });
        break;

      // 岗位设置同步：在页面上下文直接读「职位管理」的开放中岗位卡片。
      // 职位列表渲染在 zhipin 自己的 iframe 里，主 frame 只有顶部导航（约 67 字），
      // 用 chrome.scripting.executeScript(allFrames) 又会被脚本序列化问题阻断（Error a）。
      // 因此走常驻 content script 直接遍历 document + iframe.contentDocument 抓取。
      case MSG.SYNC_JOB_LIST:
        sendResponse({ ok: true, data: scrapeJobListInPage() });
        return false;

      default: return false;
    }
    return true;
  });

  // ==================== 标记加载完成 ====================

  window.__BOSS_RESUME_DOWNLOADER_LOADED__ = true;
  console.log(`[BOSS简历下载] content script 已加载 v${SCRIPT_VERSION}`);
})();
