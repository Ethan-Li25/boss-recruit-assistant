// 下载事务与命名独立实现；由调度器传入消息，使用浏览器下载 API。
let pendingRenames = [];
const downloadRequests = new Map();
const RENAME_TTL = 30000; // 单条待重命名请求有效期 30s

// ==================== 由扩展直接发起下载 ====================

// 只有 BOSS 自己的域名才能作为下载源，避免被页面引导去下载任意地址。
function trustedDownloadUrl(value) {
  try {
    const url = new URL(String(value || ''));
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    const host = url.hostname.toLowerCase();
    if (host === 'zhipin.com' || host.endsWith('.zhipin.com')) return url.href;
    return null;
  } catch (err) { return null; }
}

/**
 * 直接用 URL 下载附件简历。
 * 页面上的下载按钮往往只是 <a href="...">，点击它需要真实用户激活；
 * 而 chrome.downloads.download() 由扩展后台发起不需要激活，因此更稳。
 * 下载 id 会写回 downloadRequests，页面侧原有的 DOWNLOAD_STATUS 轮询照常工作。
 */
async function startUrlDownload(data, tabId) {
  const url = trustedDownloadUrl(data?.url);
  if (!url) return { ok: false, error: '下载地址不是 BOSS 站点文件，已放弃直接下载' };
  const requestId = data?.requestId;
  if (!requestId) return { ok: false, error: '缺少下载请求标识' };
  const newFilename = buildFilename(data.jobName, data.candidateName, url);
  let downloadId;
  try {
    downloadId = await chrome.downloads.download({ url, filename: newFilename, conflictAction: 'uniquify' });
  } catch (err) {
    return { ok: false, error: `直接下载失败：${err.message}` };
  }
  downloadRequests.set(requestId, {
    ts: Date.now(),
    tabId,
    downloadId,
    entry: {
      fileName: newFilename,
      originalName: data.originalFilename || '',
      candidateName: data.candidateName || '',
      jobName: data.jobName || '',
      url,
      downloadId
    }
  });
  // 已经用掉的待重命名条目移出队列，避免下次 onDeterminingFilename 重复消费。
  pendingRenames = pendingRenames.filter(item => item.requestId !== requestId);
  return { ok: true, downloadId, fileName: newFilename };
}

// ==================== 下载重命名 ====================

/**
 * 入队一条待重命名请求。
 * content script 在点击下载按钮「之前」调用, 保证队列顺序与下载顺序一致。
 */
function enqueueRename(data, tabId) {
  if (!data) return;
  const now = Date.now();
  // 清掉过期项
  pendingRenames = pendingRenames.filter(r => now - r.ts <= RENAME_TTL);
  pendingRenames.push({
    requestId: data.requestId,
    tabId,
    jobName: data.jobName,
    candidateName: data.candidateName,
    originalFilename: data.originalFilename || '',
    ts: now
  });
  if (pendingRenames.length > 20) pendingRenames.shift();
  for(const [key,value] of downloadRequests)if(now-value.ts>300000)downloadRequests.delete(key);
  downloadRequests.set(data.requestId,{
    ts:now,
    tabId,
    state:'pending',
    // 重命名没命中时靠这些字段补登记文件名，不能丢。
    candidateName:data.candidateName,
    jobName:data.jobName,
    originalFilename:data.originalFilename||''
  });
}

async function getDownloadStatus(requestId, tabId) {
  const request = downloadRequests.get(requestId);
  if (!request || request.tabId !== tabId) return {ok: false, error: '下载请求不存在或已过期'};
  // 重命名监听没有命中（Edge 去掉了 referrer、用户手动点过下载、blob 链接等）时，
  // 文件其实可能已经存下来了，只是没绑上 downloadId。
  // 这里回查本请求发出之后的下载记录，确认后补登记，避免误报「下载结果未确认」。
  if (request.downloadId == null && request.adopted !== true) {
    const matched = await findUnboundDownload(request);
    if (matched) {
      request.downloadId = matched.id;
      request.adopted = true;
      request.entry = {
        fileName: matched.finalFilename || matched.filename || matched.url || '',
        originalName: matched.filename || '',
        candidateName: request.candidateName || '',
        jobName: request.jobName || '',
        url: matched.url,
        downloadId: matched.id,
        size: matched.fileSize || 0
      };
    }
  }
  if (request.downloadId == null) return {ok: true, state: 'pending'};
  const [item] = await chrome.downloads.search({id: request.downloadId});
  if (!item) return {ok: false, error: '浏览器中未找到对应下载'};
  if (item.state === 'complete' && !request.recorded) {
    request.recorded = true;
    recordDownloadHistory(request.entry);
  }
  return {ok: true, state: item.state, error: item.error, fileName: request.entry?.fileName};
}

// 找出本请求入队之后才开始、且来自 BOSS 的那次下载（按开始时间取最新一条）。
async function findUnboundDownload(request) {
  if (typeof chrome.downloads?.search !== 'function') return null;
  let items;
  try { items = await chrome.downloads.search({startedAfter: request.ts - 1000}); }
  catch (err) { return null; }
  if (!Array.isArray(items) || !items.length) return null;
  const known = new Set([...downloadRequests.values()].map(item => item.downloadId).filter(id => id != null));
  const startOf = item => {
    const raw = item?.startTimeISO || item?.startTime;
    const time = typeof raw === 'number' ? raw : new Date(raw || 0).getTime();
    return Number.isFinite(time) ? time : 0;
  };
  const isAfterClick = item => startOf(item) >= request.ts - 200;
  const fromBoss = item => {
    const hit = value => { try { return /(^|\/\/)([a-z0-9-]+\.)*zhipin\.com(\/|$)/i.test(String(value || '')); } catch (err) { return false; } };
    return hit(item?.url) || hit(item?.referrer);
  };
  const candidates = items
    .filter(item => item && !known.has(item.id) && isAfterClick(item) && fromBoss(item) && item.state !== 'interrupted')
    .sort((a, b) => startOf(b) - startOf(a));
  return candidates[0] || null;
}

/**
 * 取出队首未过期的重命名请求。
 */
function popPendingRename() {
  const now = Date.now();
  while (pendingRenames.length) {
    const head = pendingRenames.shift();
    if (now - head.ts <= RENAME_TTL) return head;
  }
  return null;
}

/**
 * 下载前重命名 (核心)
 * 使用 chrome.downloads.onDeterminingFilename 在下载开始前直接改文件名,
 * 相比「onCreated 后取消再重下」更可靠: 不重复下载、不依赖签名 URL、无取消竞态。
 *
 * 注意: suggest() 必须同步调用, 因此只做同步计算; 历史记录/通知为 fire-and-forget。
 */
function handleDeterminingFilename(downloadItem, suggest) {
  try {
    // Edge 的跟踪防护可能移除下载 referrer。仅在下载工作流正在运行且
    // 队列中存在 30 秒内的重命名请求时允许空 referrer，避免误改其他下载。
    const bossUrl=value=>{try{const host=new URL(value).hostname;return host==='zhipin.com'||host.endsWith('.zhipin.com');}catch{return false;}};
    const fromBoss = bossUrl(downloadItem.referrer);
    const trustedEdgeFlow =
      !downloadItem.referrer &&
      IS_MICROSOFT_EDGE &&
      WorkflowState.running &&
      WorkflowState.workflowKind === 'download' &&
      pendingRenames.length > 0;
    if (!fromBoss && !trustedEdgeFlow) {
      suggest();
      return;
    }

    const renameInfo = popPendingRename();
    if (!renameInfo) {
      suggest();
      return;
    }

    const newFilename = buildFilename(
      renameInfo.jobName,
      renameInfo.candidateName,
      downloadItem.filename || downloadItem.url
    );

    // 先同步给浏览器新文件名
    suggest({ filename: newFilename, conflictAction: 'uniquify' });

    // 绑定请求和浏览器下载 ID；实际完成后才写入历史。
    const entry={
      fileName: newFilename,
      originalName: downloadItem.filename || '',
      candidateName: renameInfo.candidateName,
      jobName: renameInfo.jobName,
      url: downloadItem.url,
      downloadId: downloadItem.id
    };
    downloadRequests.set(renameInfo.requestId,{ts:Date.now(),tabId:renameInfo.tabId,downloadId:downloadItem.id,entry});
  } catch (err) {
    // 出错时恢复默认文件名
    try { suggest(); } catch (e) { /* noop */ }
    addLog(`下载重命名失败: ${err.message}`, LOG_LEVEL.ERROR);
  }
}

function recordDownloadHistory(entry) {
  const historyEntry = {
    fileName: entry.fileName,
    originalName: entry.originalName,
    candidateName: entry.candidateName,
    jobName: entry.jobName,
    time: formatTime(),
    date: formatDate(),
    size: entry.size || 0,
    downloadId: entry.downloadId || null
  };
  WorkflowState.downloadHistory.push(historyEntry);
  if (WorkflowState.downloadHistory.length > 200) {
    WorkflowState.downloadHistory = WorkflowState.downloadHistory.slice(-200);
  }

  chrome.storage.local.set({
    [STORAGE_KEYS.DOWNLOAD_HISTORY]: WorkflowState.downloadHistory
  }).catch(() => {});

  broadcastToPanel({
    type: MSG.DOWNLOAD_HISTORY_UPDATE,
    data: historyEntry
  });

  addLog(`文件已重命名: ${entry.fileName}`, LOG_LEVEL.SUCCESS);
}

