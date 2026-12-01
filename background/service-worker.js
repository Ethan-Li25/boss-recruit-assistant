/**
 * BOSS直聘简历自动下载插件 — 后台服务工作者
 * 职责:
 * 1. 中转 Edge 侧边栏 ↔ content script 的消息
 * 2. 下载时重命名文件 (chrome.downloads.onDeterminingFilename, 下载前重命名)
 * 3. 维护工作流状态和下载历史
 */

// 导入共享常量 (service worker 使用 importScripts)
importScripts('../lib/constants.js', 'model-api.js', 'downloads.js');

const IS_MICROSOFT_EDGE = /\bEdg\//.test(self.navigator?.userAgent || '');

// ==================== 全局状态 ====================

const WorkflowState = {
  workflowKind: null,
  phase: PHASE.IDLE,
  running: false,
  scannedCount: 0,
  matchedCount: 0,
  skippedCount: 0,
  failedCount: 0,
  downloadedCount: 0,
  totalConversations: 0,
  logs: [],
  downloadHistory: [],
  activeTabId: null,
  resume: false,          // 本次启动是否为「继续/续跑」
  processedNames: new Set(), // 已处理过的会话标识 (name|jobName), 用于断点续跑
  maxDownloadCount: 0,    // 下载上限 (0=不限制), 达到后自动停止
  downloadFilters: null   // 下载过滤条件 {jobName,dateFrom,dateTo} (CR-2), null 表示不过滤
};

// CDP 调试会话状态（用于发可信点击，触发 BOSS 下载按钮）
const CdpState = {
  attachedTabId: null,   // 已 attach 的标签页 id
  attaching: false       // 是否正在 attach（防并发）
};

// 确保 chrome.debugger 已 attach 到目标标签页（幂等）。
async function ensureDebuggerAttached(tabId) {
  if (typeof chrome.debugger === 'undefined') {
    throw new Error('当前浏览器不支持 debugger 权限，请确认扩展已重新加载并授予调试权限');
  }
  if (CdpState.attachedTabId === tabId) return true;
  if (CdpState.attachedTabId) {
    // 换标签页：先 detach 旧的
    await detachDebugger(CdpState.attachedTabId).catch(() => {});
  }
  try {
    await chrome.debugger.attach({ tabId }, '1.3');
    CdpState.attachedTabId = tabId;
    return true;
  } catch (e) {
    // 已 attach 过（同 tab 重复 attach 会报 "Another debugger is already attached"）
    if (/already attached/i.test(e.message || '')) {
      CdpState.attachedTabId = tabId;
      return true;
    }
    throw e;
  }
}

async function detachDebugger(tabId) {
  if (!tabId || typeof chrome.debugger === 'undefined') return;
  try {
    await chrome.debugger.detach({ tabId });
  } catch (e) { /* 未 attach 或已断开 */ }
  if (CdpState.attachedTabId === tabId) CdpState.attachedTabId = null;
}

// 通过 CDP 发送可信点击：先 press 后 release 一套完整鼠标事件。
// 返回是否成功。BOSS 下载按钮只认真实激活，这套事件 isTrusted=true。
// 打印拦截：在主世界临时替换 window.print。content script 运行在隔离世界，
// 改不到页面的 window.print，必须通过 scripting.executeScript(world:'MAIN') 注入。
async function setPrintGuard(tabId, enabled) {
  await chrome.scripting.executeScript({
    target: { tabId },
    world: 'MAIN',
    func: on => {
      if (on) {
        if (!window.__bossPrintGuard) {
          window.__bossPrintGuard = { original: window.print, calls: 0 };
          window.print = function () { window.__bossPrintGuard.calls++; };
        }
      } else if (window.__bossPrintGuard) {
        window.print = window.__bossPrintGuard.original || function () {};
        window.__bossPrintGuard = null;
      }
    },
    args: [!!enabled]
  });
  return true;
}

async function getPrintGuardCalls(tabId) {
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    world: 'MAIN',
    func: () => (window.__bossPrintGuard ? window.__bossPrintGuard.calls : -1)
  });
  return results?.[0]?.result ?? -1;
}

async function cdpClick(tabId, x, y, button = 'left') {
  await ensureDebuggerAttached(tabId);
  const base = { button, clickCount: 1 };
  const moved = { ...base, type: 'mouseMoved', x, y };
  const pressed = { ...base, type: 'mousePressed', x, y, buttons: 1 };
  const released = { ...base, type: 'mouseReleased', x, y, buttons: 0 };
  for (const params of [moved, pressed, released]) {
    await chrome.debugger.sendCommand(
      { tabId },
      'Input.dispatchMouseEvent',
      params
    );
  }
  return true;
}

// debugger 事件监听：用户手动打开 DevTools 会 detach，需清掉状态避免误判
if (typeof chrome.debugger !== 'undefined' && chrome.debugger && typeof chrome.debugger.onDetach?.addListener === 'function') {
  chrome.debugger.onDetach.addListener((source, reason) => {
    if (source.tabId === CdpState.attachedTabId) CdpState.attachedTabId = null;
  });
}

// 归一化下载过滤条件: 只保留有效字段, 全空返回 null (即不过滤)
function normalizeDownloadFilters(raw) {
  const jobName = String(raw?.jobName || '').trim();
  const dateFrom = /^\d{4}-\d{2}-\d{2}$/.test(raw?.dateFrom || '') ? raw.dateFrom : '';
  const dateTo = /^\d{4}-\d{2}-\d{2}$/.test(raw?.dateTo || '') ? raw.dateTo : '';
  if (!jobName && !dateFrom && !dateTo) return null;
  return {jobName, dateFrom, dateTo};
}

// 待重命名的下载信息队列 (FIFO)
// 每个元素: { jobName, candidateName, originalFilename, ts }
// content script 在点击下载前发送 RENAME_DOWNLOAD 入队,
// 下载触发时 onDeterminingFilename 按 FIFO 取出配对。

// ==================== 初始化 ====================

async function init() {
  await configureSidePanel();

  // 从 storage 恢复下载历史
  try {
    const result = await chrome.storage.local.get(STORAGE_KEYS.DOWNLOAD_HISTORY);
    if (result[STORAGE_KEYS.DOWNLOAD_HISTORY]) {
      WorkflowState.downloadHistory = result[STORAGE_KEYS.DOWNLOAD_HISTORY];
    }
  } catch (e) {
    console.warn('[BOSS Resume Downloader] 恢复下载历史失败:', e);
  }

}

// MV3 事件监听必须同步注册，不能等待存储读取或侧栏初始化。
chrome.downloads.onDeterminingFilename.addListener(handleDeterminingFilename);

async function configureSidePanel() {
  if (!chrome.sidePanel) return;
  try {
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  } catch (e) {
    console.warn('[BOSS Recruitment Assistant] 配置 Edge 侧边栏失败:', e);
  }
}

// ==================== 消息路由 ====================

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || !message.type) {
    sendResponse({ ok: false, error: '无效消息格式' });
    return true;
  }

  switch (message.type) {
    case MSG.START_WORKFLOW:
      handleStartWorkflow(sender.tab?.id, message.data)
        .then(result => sendResponse(result))
        .catch(err => sendResponse({ ok: false, error: err.message }));
      return true;

    case MSG.START_RECRUITMENT:
      handleStartRecruitment(sender.tab?.id, message.data)
        .then(result => sendResponse(result))
        .catch(err => sendResponse({ ok: false, error: err.message }));
      return true;

    case MSG.MODEL_DECISION:
      handleModelDecision(message.data, sender)
        .then(result => sendResponse({ ok: true, data: result }))
        .catch(err => sendResponse({ ok: false, error: err.message }));
      return true;

    case MSG.TEST_MODEL_API:
      testModelApi()
        .then(result => sendResponse({ ok: true, data: result }))
        .catch(err => sendResponse({ ok: false, error: err.message }));
      return true;

    case MSG.LIST_MODELS:
      listAvailableModels()
        .then(result => sendResponse({ ok: true, data: result }))
        .catch(err => sendResponse({ ok: false, error: err.message }));
      return true;

    case MSG.CONVERSATION_PROCESSED:
      handleConversationProcessed(message.data);
      sendResponse({ ok: true });
      return true;

    case MSG.STOP_WORKFLOW:
      handleStopWorkflow()
        .then(result => sendResponse(result))
        .catch(err => sendResponse({ ok: false, error: err.message }));
      return true;

    case MSG.GET_STATUS:
      sendResponse({
        ok: true,
        data: {
          phase: WorkflowState.phase,
          running: WorkflowState.running,
          workflowKind: WorkflowState.workflowKind,
          scannedCount: WorkflowState.scannedCount,
          matchedCount: WorkflowState.matchedCount || 0,
          skippedCount: WorkflowState.skippedCount,
          failedCount: WorkflowState.failedCount,
          downloadedCount: WorkflowState.downloadedCount,
          totalConversations: WorkflowState.totalConversations,
          maxDownloadCount: WorkflowState.maxDownloadCount,
          logs: WorkflowState.logs.slice(-50),
          downloadHistory: WorkflowState.downloadHistory
        }
      });
      return true;

    case MSG.PROGRESS:
      handleProgressUpdate(message.data);
      sendResponse({ ok: true });
      return true;

    case MSG.LOG:
      handleLog(message.data);
      sendResponse({ ok: true });
      return true;

    case MSG.WORKFLOW_COMPLETE:
      handleWorkflowComplete(message.data);
      sendResponse({ ok: true });
      return true;

    case MSG.WORKFLOW_ERROR:
      handleWorkflowError(message.data);
      sendResponse({ ok: true });
      return true;

    case MSG.RENAME_DOWNLOAD:
      // content script 请求重命名即将触发的下载
      if(!WorkflowState.running || sender.tab?.id !== WorkflowState.activeTabId) {
        sendResponse({ok:false,error:'下载工作流或目标标签页不一致'}); return true;
      }
      enqueueRename(message.data, sender.tab.id);
      sendResponse({ ok: true });
      return true;

    case MSG.DOWNLOAD_STATUS:
      getDownloadStatus(message.data?.requestId, sender.tab?.id)
        .then(sendResponse).catch(error=>sendResponse({ok:false,error:error.message}));
      return true;

    case MSG.CANCEL_DOWNLOAD_REQUEST:
      pendingRenames=pendingRenames.filter(item=>item.requestId!==message.data?.requestId||item.tabId!==sender.tab?.id);
      sendResponse({ok:true});
      return true;

    case MSG.DOWNLOAD_FROM_URL:
      startUrlDownload(message.data, sender.tab?.id)
        .then(sendResponse).catch(error=>sendResponse({ok:false,error:error.message}));
      return true;

    case MSG.CDP_ATTACH:
      ensureDebuggerAttached(message.data?.tabId || sender.tab?.id)
        .then(() => sendResponse({ ok: true }))
        .catch(error => sendResponse({ ok: false, error: error.message }));
      return true;

    case MSG.CDP_CLICK:
      cdpClick(message.data?.tabId || sender.tab?.id, message.data?.x, message.data?.y, message.data?.button || 'left')
        .then(() => sendResponse({ ok: true }))
        .catch(error => sendResponse({ ok: false, error: error.message }));
      return true;

    case MSG.CDP_DETACH:
      detachDebugger(message.data?.tabId || sender.tab?.id)
        .then(() => sendResponse({ ok: true }))
        .catch(error => sendResponse({ ok: false, error: error.message }));
      return true;

    case MSG.PRINT_GUARD:
      setPrintGuard(message.data?.tabId || sender.tab?.id, message.data?.enabled !== false)
        .then(() => sendResponse({ ok: true }))
        .catch(error => sendResponse({ ok: false, error: error.message }));
      return true;

    case MSG.PRINT_GUARD_STATUS:
      getPrintGuardCalls(message.data?.tabId || sender.tab?.id)
        .then(calls => sendResponse({ ok: true, calls }))
        .catch(error => sendResponse({ ok: false, error: error.message }));
      return true;

    case MSG.SYNC_JOB_LIST:
      handleSyncJobList(sender.tab?.id)
        .then(result => sendResponse({ ok: true, data: result }))
        .catch(err => sendResponse({ ok: false, error: err.message }));
      return true;

    default:
      sendResponse({ ok: false, error: '未知消息类型' });
      return true;
  }
});

// ==================== 工作流控制 ====================

async function handleStartWorkflow(tabId, data) {
  if (WorkflowState.running) {
    return { ok: false, error: '工作流正在运行中' };
  }

  const resume = !!(data && data.resume);
  WorkflowState.resume = resume;
  WorkflowState.workflowKind = 'download';

  // 下载上限: 0 或非正数表示不限制
  const maxDownloadCount = Number(data && data.maxDownloadCount);
  WorkflowState.maxDownloadCount = Number.isFinite(maxDownloadCount) && maxDownloadCount > 0 ? maxDownloadCount : 0;
  WorkflowState.downloadFilters = normalizeDownloadFilters(data && data.filters);

  // 1. 定位目标标签页: 优先当前活动标签, 其次任意 zhipin 标签
  let targetTabId = tabId;
  if (targetTabId) {
    try {
      const senderTab = await chrome.tabs.get(targetTabId);
      if (!senderTab.url?.includes('zhipin.com')) targetTabId = null;
    } catch (e) { targetTabId = null; }
  }
  if (!targetTabId) {
    const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (activeTab && activeTab.url && activeTab.url.includes('zhipin.com')) {
      targetTabId = activeTab.id;
    }
  }
  if (!targetTabId) {
    const tabs = await chrome.tabs.query({ url: 'https://www.zhipin.com/*' });
    if (tabs.length === 0) {
      return { ok: false, error: '未找到BOSS直聘页面，请先在浏览器中打开 zhipin.com 并登录招聘者账号' };
    }
    targetTabId = tabs[0].id;
  }

  WorkflowState.activeTabId = targetTabId;
  WorkflowState.phase = PHASE.SWITCHING;
  WorkflowState.running = true;
  WorkflowState.scannedCount = 0;
  WorkflowState.matchedCount = 0;
  WorkflowState.skippedCount = 0;
  WorkflowState.failedCount = 0;
  WorkflowState.downloadedCount = 0;
  WorkflowState.totalConversations = 0;
  WorkflowState.logs = [];
  pendingRenames = [];
  if (!resume) {
    WorkflowState.processedNames.clear();
  }

  addLog(resume ? '继续执行简历下载工作流 (续跑)...' : '开始执行简历自动下载工作流', LOG_LEVEL.INFO);
  addLog('正在自动跳转到 BOSS「沟通」页面...', LOG_LEVEL.INFO);
  await navigateTabAndWait(targetTabId, 'https://www.zhipin.com/web/chat/index', 20000);

  // 循环握手：等待 content script 就绪并启动
  addLog('正在等待 BOSS直聘页面稳定并注入 Content Script...', LOG_LEVEL.INFO);
  const startResult = await ensureContentScriptReady(targetTabId, 45000);

  if (!startResult.ok) {
    WorkflowState.phase = PHASE.ERROR;
    WorkflowState.running = false;
    const reason = await diagnoseStartupFailure(targetTabId, startResult.error);
    addLog(`启动工作流失败: ${reason}`, LOG_LEVEL.ERROR);
    return { ok: false, error: reason };
  }

  addLog('Content Script 已就绪，工作流已启动', LOG_LEVEL.SUCCESS);
  return { ok: true };
}

async function handleStartRecruitment(tabId, data) {
  if (WorkflowState.running) return { ok: false, error: '已有工作流正在运行，请先停止后重试' };
  if (!data || !['greet', 'reply'].includes(data.mode)) {
    return { ok: false, error: '招聘沟通配置不完整' };
  }
  // 多岗位择优 (CR-1): positions 为空时回退到单个当前岗位
  const recruitJobs = (Array.isArray(data.positions) && data.positions.length ? data.positions : [data.position])
    .filter(job => job && job.name);
  if (!recruitJobs.length) return { ok: false, error: '未配置可用岗位，请先在岗位设置中保存岗位' };
  await getModelSettings();

  let targetTabId = tabId;
  if (targetTabId) {
    try {
      const senderTab = await chrome.tabs.get(targetTabId);
      if (!senderTab.url?.includes('zhipin.com')) targetTabId = null;
    } catch (e) { targetTabId = null; }
  }
  if (!targetTabId) {
    const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (active?.url?.includes('zhipin.com')) targetTabId = active.id;
  }
  if (!targetTabId) {
    const tabs = await chrome.tabs.query({ url: 'https://www.zhipin.com/*' });
    targetTabId = tabs[0]?.id;
  }
  if (!targetTabId) return { ok: false, error: '未找到 BOSS直聘页面，请先打开并登录招聘者账号' };

  Object.assign(WorkflowState, {
    workflowKind: 'recruitment', activeTabId: targetTabId, running: true,
    phase: PHASE.SWITCHING, scannedCount: 0, matchedCount: 0,
    skippedCount: 0, failedCount: 0, downloadedCount: 0,
    totalConversations: Math.min(50, Math.max(1, Number(data.batchLimit) || 10)),
    maxDownloadCount: 0, logs: []
  });
  addLog(`正在启动${data.mode === 'reply' ? '招呼回复' : '牛人触达'}工作流`, LOG_LEVEL.INFO, 'recruitment');
  // 前置页面自动跳转：牛人触达 → 推荐牛人页；招呼回复 → 沟通页
  const targetUrl = data.mode === 'reply' ? 'https://www.zhipin.com/web/chat/index' : 'https://www.zhipin.com/web/chat/recommend';
  addLog(`正在自动跳转到 ${data.mode === 'reply' ? 'BOSS「沟通」页' : 'BOSS「推荐牛人」页'}...`, LOG_LEVEL.INFO, 'recruitment');
  await navigateTabAndWait(targetTabId, targetUrl, 20000);

  try {
    await chrome.scripting.executeScript({
      target: { tabId: targetTabId },
      files: ['lib/constants.js', 'content/greet.js', 'content/reply.js', 'content/recruitment.js']
    });
  } catch (e) {
    WorkflowState.running = false;
    return { ok: false, error: `页面脚本注入失败：${e.message}` };
  }

  let lastError = '页面脚本未响应';
  for (let i = 0; i < 20; i++) {
    try {
      const ping = await chrome.tabs.sendMessage(targetTabId, { type: MSG.PING_RECRUITMENT });
      if (ping?.ok) {
        const started = await chrome.tabs.sendMessage(targetTabId, { type: MSG.START_RECRUITMENT, data });
        if (started?.ok) {
          WorkflowState.phase = 'recruiting';
          addLog('招聘沟通工作流已启动', LOG_LEVEL.SUCCESS, 'recruitment');
          return { ok: true };
        }
        lastError = started?.error || '启动指令未确认';
        break;
      }
    } catch (e) { lastError = e.message; }
    await delay(200);
  }
  WorkflowState.running = false;
  WorkflowState.phase = PHASE.ERROR;
  return { ok: false, error: lastError };
}

/**
 * 记录单个会话处理完成 (用于断点续跑)
 */
function handleConversationProcessed(data) {
  if (!data || !data.key) return;
  WorkflowState.processedNames.add(data.key);
}

/**
 * 循环握手：在 timeoutMs 内反复执行「检查 URL → files 注入 → 短重试 START」，
 * 并携带「自动刷新页面」兜底。
 *
 * 注入策略说明（经过多轮实测确认）：
 * - func + eval 注入：被 BOSS直聘页面 CSP (script-src 无 unsafe-eval) 拦截，不可用
 * - manifest content_scripts 自动注入：最可靠，但只在页面加载时触发一次
 * - files 方式 executeScript 注入：在部分环境下静默失败（不报错但脚本未执行）
 *
 * constants.js 与 content.js 均带防重复守卫, 重复注入幂等。
 */
async function ensureContentScriptReady(tabId, timeoutMs = 45000) {
  const startTime = Date.now();
  let lastError = 'PING 握手超时 (无响应)';
  let injectedOnce = false;
  let attemptedReload = false;

  while (Date.now() - startTime < timeoutMs) {
    // 1. 检查标签页状态
    try {
      const tab = await chrome.tabs.get(tabId);
      // 页面正在加载/导航中: 等待, 不要误判
      if (tab.status === 'loading') {
        await delay(400);
        continue;
      }
      if (tab.url && !tab.url.includes('zhipin.com')) {
        return { ok: false, error: `标签页已不在 BOSS直聘页面 (当前: ${tab.url})` };
      }
    } catch (e) {
      return { ok: false, error: '目标标签页已关闭，请重新打开 BOSS直聘页面后重试' };
    }

    // 2. files 注入尝试 (幂等, 不触发页面 CSP)
    try {
      await chrome.scripting.executeScript({
        target: { tabId },
        files: ['lib/constants.js', 'content/download.js']
      });
      injectedOnce = true;
    } catch (injectErr) {
      lastError = `注入失败: ${injectErr.message}`;
    }

    // 3. 短重试 START
    const result = await sendStartWithRetry(tabId, 8, 200);
    if (result.ok) {
      return { ok: true };
    }
    lastError = result.error;

    // 4. files 注入后仍未响应 → 自动刷新页面触发 manifest 自动注入
    if (injectedOnce && !attemptedReload) {
      const probe = await injectDiagnosticProbe(tabId);
      if (probe && !probe.loaded) {
        attemptedReload = true;
        addLog('Content Script 注入未生效，正在自动刷新页面以触发自动注入...', LOG_LEVEL.WARN);
        try {
          await chrome.tabs.reload(tabId);
          lastError = '已自动刷新页面，等待自动注入';
          await delay(2000);
          continue;
        } catch (reloadErr) {
          lastError = `自动刷新页面失败: ${reloadErr.message}`;
        }
      }
    }

    await delay(300);
  }

  return {
    ok: false,
    error: injectedOnce
      ? `注入后 content script 仍未响应 (${lastError})${attemptedReload ? '，已尝试自动刷新页面但自动注入未生效' : ''}，请手动刷新 BOSS直聘聊天页面后重试`
      : `无法注入 content script (${lastError})，请刷新 BOSS直聘聊天页面后重试`
  };
}

function delay(ms) {
  return new Promise(r => setTimeout(r, ms));
}

// ==================== 页面自动跳转 ====================

// 把目标标签页导航到指定 URL 并等待加载完成（超时不算失败，交由后续注入握手兜底）。
async function navigateTabAndWait(tabId, url, timeoutMs = 20000) {
  const targetPath = url.replace(/^https?:\/\/[^/]+/, '');
  let current = '';
  try { current = (await chrome.tabs.get(tabId)).url || ''; } catch (e) { return false; }
  if (!current.includes(targetPath)) {
    try { await chrome.tabs.update(tabId, { url }); } catch (e) { return false; }
  }
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const tab = await chrome.tabs.get(tabId);
      if (tab.status === 'complete' && (tab.url || '').includes(targetPath)) return true;
    } catch (e) { return false; }
    await delay(300);
  }
  return false;
}

// ==================== 同步岗位信息（职位管理 → 开放中岗位） ====================

const JOB_LIST_URL = 'https://www.zhipin.com/web/chat/job/list';

async function handleSyncJobList(senderTabId) {
  // 1. 定位 BOSS 标签页（优先发起方，其次活动标签，最后任意 BOSS 页）
  let tabId = senderTabId;
  const isBoss = url => typeof url === 'string' && url.includes('zhipin.com');
  if (tabId) { try { if (!isBoss((await chrome.tabs.get(tabId)).url)) tabId = null; } catch (e) { tabId = null; } }
  if (!tabId) {
    const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (active && isBoss(active.url)) tabId = active.id;
  }
  if (!tabId) {
    const tabs = await chrome.tabs.query({ url: 'https://www.zhipin.com/*' });
    tabId = tabs[0]?.id;
  }
  if (!tabId) throw new Error('未找到 BOSS直聘页面，请先在浏览器中打开 zhipin.com');

  // 2. 自动跳转职位管理页并等待加载
  addLog('正在自动跳转到 BOSS「职位管理」…', 'info');
  const navigated = await navigateTabAndWait(tabId, JOB_LIST_URL, 20000);
  if (!navigated) throw new Error('职位管理页面加载失败，请手动打开「职位管理」后重试');

  // 3. 通过常驻 content script 在页面上下文抓取（职位列表在 iframe 里，
  //    executeScript(allFrames) 会因脚本序列化问题报「Error a」；content script
  //    直接遍历 document + iframe.contentDocument，最稳）。
  //    带重试（Vue/iframe 渲染晚于 load 事件）。
  let scraped = null;
  let lastDiag = '';
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      const resp = await chrome.tabs.sendMessage(tabId, { type: MSG.SYNC_JOB_LIST });
      if (resp?.ok && resp.data) {
        scraped = resp.data;
        if (scraped.jobs?.length) break;
        lastDiag = scraped.diag || '';
      } else {
        lastDiag = resp?.error || 'content script 未响应';
      }
    } catch (e) {
      lastDiag = e.message || String(e);
      // content script 未就绪：先注入再重试
      try {
        await chrome.scripting.executeScript({ target: { tabId }, files: ['lib/constants.js', 'content/download.js'] });
      } catch (e2) { /* 已注入则忽略 */ }
    }
    // job_v2 iframe 内岗位卡片渲染较慢，间隔放宽到 1.5s（共约 9s 等待窗口）
    await delay(1500);
  }
  const list = scraped?.jobs || [];
  if (!list.length) {
    addLog(`职位管理抓取到 0 个岗位。诊断：${lastDiag || '抓取脚本执行失败'}`, LOG_LEVEL.WARN);
    throw new Error(`未抓到开放中岗位。${lastDiag ? '诊断：' + lastDiag : ''}。若页面正常显示岗位，请把这条诊断日志发给开发者`);
  }
  addLog(`已从职位管理抓取到 ${list.length} 个开放中岗位`, LOG_LEVEL.SUCCESS);
  return { jobs: list, tabId };
}

async function handleStopWorkflow() {
  WorkflowState.running = false;
  WorkflowState.phase = PHASE.IDLE;

  if (WorkflowState.activeTabId) {
    try {
      await chrome.tabs.sendMessage(WorkflowState.activeTabId, { type: MSG.STOP_WORKFLOW });
    } catch (e) { /* 标签可能已关闭 */ }
  }

  // 停止时断开调试会话，消除浏览器顶部「正在调试」横幅
  await detachDebugger(WorkflowState.activeTabId).catch(() => {});

  addLog('工作流已停止', LOG_LEVEL.WARN);
  return { ok: true };
}

// ==================== 状态更新处理 ====================

function handleProgressUpdate(data) {
  if (!data) return;
  if (data.phase !== undefined) WorkflowState.phase = data.phase;
  if (data.scannedCount !== undefined) WorkflowState.scannedCount = data.scannedCount;
  if (data.skippedCount !== undefined) WorkflowState.skippedCount = data.skippedCount;
  if (data.matchedCount !== undefined) WorkflowState.matchedCount = data.matchedCount;
  if (data.failedCount !== undefined) WorkflowState.failedCount = data.failedCount;
  if (data.downloadedCount !== undefined) WorkflowState.downloadedCount = data.downloadedCount;
  if (data.totalConversations !== undefined) WorkflowState.totalConversations = data.totalConversations;

  // 下载上限检查: 达到后自动停止 (由 SW 统一发起, content script 也有一层兜底)
  if (
    WorkflowState.running &&
    WorkflowState.workflowKind === 'download' &&
    WorkflowState.maxDownloadCount > 0 &&
    WorkflowState.downloadedCount >= WorkflowState.maxDownloadCount
  ) {
    addLog(`已达到下载上限 ${WorkflowState.maxDownloadCount} 份, 自动停止工作流`, LOG_LEVEL.SUCCESS);
    handleStopWorkflow().catch(() => {});
    return;
  }

  broadcastToPanel({
    type: MSG.PROGRESS,
    data: {
      phase: WorkflowState.phase,
      scannedCount: WorkflowState.scannedCount,
      skippedCount: WorkflowState.skippedCount,
      failedCount: WorkflowState.failedCount,
      downloadedCount: WorkflowState.downloadedCount,
      totalConversations: WorkflowState.totalConversations
      ,workflow: data.workflow || WorkflowState.workflowKind
      ,phaseText: data.phaseText
      ,matchedCount: WorkflowState.matchedCount || 0
      ,actedCount: data.actedCount !== undefined ? data.actedCount : WorkflowState.downloadedCount
    }
  });
}

function handleLog(data) {
  addLog(data.message, data.level || LOG_LEVEL.INFO, data.workflow);
}

function handleWorkflowComplete(data) {
  WorkflowState.running = false;
  WorkflowState.phase = PHASE.DONE;
  detachDebugger(WorkflowState.activeTabId).catch(() => {});
  const scanned = data?.scannedCount ?? WorkflowState.scannedCount;
  const downloaded = data?.downloadedCount ?? WorkflowState.downloadedCount;
  const skipped = data?.skippedCount ?? WorkflowState.skippedCount;
  const failed = data?.failedCount ?? WorkflowState.failedCount;
  const recruitment = data?.workflow === 'recruitment' || WorkflowState.workflowKind === 'recruitment';
  const msg = recruitment
    ? `本轮完成：检查${scanned}人，执行${data?.actedCount ?? downloaded}次（跳过${skipped}，失败${failed}）`
    : `全部完成! 扫描${scanned}个会话, 下载${downloaded}份简历 (跳过${skipped}, 失败${failed})`;
  addLog(msg, LOG_LEVEL.SUCCESS, recruitment ? 'recruitment' : 'download');
  showNotification(recruitment ? '招聘沟通完成' : '简历下载完成', msg);
  broadcastToPanel({
    type: MSG.WORKFLOW_COMPLETE,
    data: { ...(data || {}), workflow: recruitment ? 'recruitment' : 'download' }
  });
}

function handleWorkflowError(data) {
  WorkflowState.running = false;
  WorkflowState.phase = PHASE.ERROR;
  detachDebugger(WorkflowState.activeTabId).catch(() => {});
  addLog(`工作流错误: ${data?.message || '未知错误'}`, LOG_LEVEL.ERROR, data?.workflow);
  broadcastToPanel({
    type: MSG.WORKFLOW_ERROR,
    data: { ...(data || {}), workflow: data?.workflow || WorkflowState.workflowKind }
  });
}

function addLog(message, level, workflow) {
  const entry = {
    message,
    level: level || LOG_LEVEL.INFO,
    timestamp: formatTime(),
    workflow: workflow || WorkflowState.workflowKind
  };
  WorkflowState.logs.push(entry);
  if (WorkflowState.logs.length > 200) {
    WorkflowState.logs = WorkflowState.logs.slice(-200);
  }
  broadcastToPanel({ type: MSG.LOG, data: entry });
}

// ==================== 工具函数 ====================

async function pingContentScript(tabId, maxRetries = 30, intervalMs = 100) {
  for (let i = 0; i < maxRetries; i++) {
    try {
      const resp = await chrome.tabs.sendMessage(tabId, { type: MSG.PING });
      if (resp && resp.ok) {
        return { ok: true };
      }
      if (resp && resp.error) {
        return { ok: false, error: resp.error };
      }
    } catch (e) {
      await new Promise(r => setTimeout(r, intervalMs));
    }
  }
  return { ok: false, error: 'PING 握手超时 (无响应)' };
}

async function sendStartWithRetry(tabId, maxRetries = 30, intervalMs = 150) {
  let lastError = 'START 指令发送超时 (content script 无响应)';
  const payload = {
    type: MSG.START_WORKFLOW,
    data: {
      resume: WorkflowState.resume,
      processedNames: Array.from(WorkflowState.processedNames),
      maxDownloadCount: WorkflowState.maxDownloadCount || 0,
      filters: WorkflowState.downloadFilters
    }
  };
  for (let i = 0; i < maxRetries; i++) {
    try {
      const resp = await chrome.tabs.sendMessage(tabId, payload);
      if (resp && resp.ok) {
        return { ok: true };
      }
      if (resp && resp.error) {
        return { ok: false, error: resp.error };
      }
      lastError = 'content script 返回了无效响应';
    } catch (e) {
      lastError = e.message || String(e);
      await new Promise(r => setTimeout(r, intervalMs));
    }
  }
  return { ok: false, error: lastError };
}

async function diagnoseStartupFailure(tabId, startError) {
  let tabInfo = null;
  try {
    tabInfo = await chrome.tabs.get(tabId);
  } catch (e) {
    return '目标标签页已关闭，请重新打开 BOSS直聘聊天页面后重试';
  }

  if (tabInfo.url && !tabInfo.url.includes('zhipin.com')) {
    return `标签页已不在 BOSS直聘页面 (当前: ${tabInfo.url})，请确认已登录后重试`;
  }

  const ping = await pingContentScript(tabId, 3, 100);
  if (ping.ok) {
    return `Content Script 已就绪但启动指令未送达，请刷新页面后重试 (原始错误: ${startError})`;
  }
  if (ping.error && !ping.error.includes('超时')) {
    return `发送启动指令失败: ${ping.error}`;
  }

  const probe = await injectDiagnosticProbe(tabId);
  if (probe) {
    if (probe.error) {
      return `Content Script 加载失败: ${probe.error}`;
    }
    if (probe.loaded) {
      return `Content Script 已加载但 PING/START 无响应，请刷新页面后重试 (原始错误: ${startError})`;
    }
    const statusDesc = tabInfo.status === 'loading' ? '页面仍在加载中' : `页面已加载 (tab.status=${tabInfo.status})`;
    return `Content Script 未在页面中加载（${statusDesc}, readyState=${probe.readyState}）。请手动刷新 BOSS直聘聊天页面（F5），刷新后扩展会自动注入并可直接点击「开始下载」`;
  }

  if (tabInfo.status === 'loading') {
    return `页面持续加载中（45秒内未稳定），请刷新页面后立即重试。若频繁出现，请确认已登录招聘者账号`;
  }
  return `无法在页面中执行诊断脚本，请刷新页面后重试 (原始错误: ${startError})`;
}

async function injectDiagnosticProbe(tabId) {
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => ({
        loaded: !!window.__BOSS_RESUME_DOWNLOADER_LOADED__,
        error: window.__BOSS_RESUME_ERROR__ || null,
        readyState: document.readyState,
        href: location.href
      })
    });
    return results?.[0]?.result || null;
  } catch (e) {
    return null;
  }
}

function broadcastToPanel(message) {
  chrome.runtime.sendMessage(message).catch(() => {
    // 侧边栏可能未打开，忽略错误
  });
}

function showNotification(title, message) {
  try {
    chrome.notifications.create({
      type: 'basic',
      iconUrl: chrome.runtime.getURL('icons/icon128.png'),
      title,
      message,
      priority: 1
    });
  } catch (e) {
    // notifications 权限可能未授予
  }
}

// ==================== 扩展安装/更新 ====================

chrome.runtime.onInstalled.addListener(async (details) => {
  await init();

  if (details.reason === 'install') {
    addLog('插件已安装，请在BOSS直聘聊天页面使用', LOG_LEVEL.INFO);
  } else if (details.reason === 'update') {
    addLog('插件已更新到最新版本', LOG_LEVEL.INFO);
  }
});

chrome.runtime.onStartup.addListener(() => {
  configureSidePanel();
});

// 服务工作者启动时初始化
init();
