(function () {
  'use strict';

  const $ = id => document.getElementById(id);
  const els = {
    select:$('position-select'),name:$('job-name'),salary:$('job-salary'),location:$('job-location'),
    years:$('job-years'),degree:$('job-degree'),ageMin:$('age-min'),ageMax:$('age-max'),jd:$('job-jd'),matchRule:$('job-match-rule'),
    jobCards:$('job-cards'),jobTodoBanner:$('job-todo-banner'),listView:$('job-list-view'),editView:$('job-edit-view'),jobEditTitle:$('job-edit-title'),
    syncJobs:$('sync-jobs'),syncHint:$('job-sync-hint'),syncLog:$('job-sync-log'),
    limit:$('batch-limit'),threshold:$('threshold'),confirm:$('confirm-auto'),start:$('start'),stop:$('stop'),
    badge:$('run-badge'),modeTitle:$('mode-title'),modeDesc:$('mode-desc'),phase:$('phase'),logs:$('logs'),
    jobPanel:$('job-panel'),aiRulesPanel:$('ai-rules-panel'),runStep:$('run-step'),connection:$('connection-text'),
    downloadLimitWrap:$('download-limit-wrap'),downloadLimit:$('download-limit'),batchWrap:$('batch-wrap'),
    thresholdWrap:$('threshold-wrap'),confirmWrap:$('confirm-wrap'),safetyText:$('safety-text'),
    matchedWrap:$('stat-matched-wrap'),labelScanned:$('label-scanned'),labelActed:$('label-acted'),
    baseUrl:$('model-base-url'),apiKey:$('model-api-key'),model:$('model-name'),provider:$('model-provider'),
    replyPrompt:$('reply-prompt'),testModel:$('test-model'),loadModels:$('load-models'),
    apiResult:$('api-test-result')
  };
  Object.assign(els,{
    activeModeLabel:$('active-mode-label'),logModeLabel:$('log-mode-label'),pagePath:$('page-path'),
    settingsBackdrop:$('settings-backdrop'),openJobSettings:$('open-job-settings'),openModelSettings:$('open-model-settings'),stats:$('stats'),
    batchLabel:$('batch-label'),batchHint:$('batch-hint'),
    downloadJobFilter:$('download-job-filter'),
    downloadDateWrap:$('download-date-wrap'),downloadDateFrom:$('download-date-from'),downloadDateTo:$('download-date-to')
  });
  els.replyStyleInputs=[...document.querySelectorAll('input[name="reply-style"]')];
  const MODE_META={
    greet:{order:'1',label:'牛人触达',title:'牛人触达设置',description:'自动跳转推荐牛人页，读取牛人资料，由模型判断是否发起招呼。',page:'开始后自动跳转 → BOSS直聘 · 推荐牛人',start:'开始牛人触达',batchLabel:'打招呼数量',batchHint:'本次最多向多少位候选人打招呼；填写 1–50，达到数量后自动停止。',url:'https://www.zhipin.com/web/chat/recommend'},
    reply:{order:'2',label:'招呼回复',title:'招呼回复设置',description:'自动跳转沟通页，读取新招呼会话与在线简历，由模型生成匹配回复。',page:'开始后自动跳转 → BOSS直聘 · 沟通（新招呼）',start:'开始招呼回复',batchLabel:'回复数量',batchHint:'本次最多回复多少个新招呼会话；填写 1–50，达到数量后自动停止。',url:'https://www.zhipin.com/web/chat/index'},
    download:{order:'3',label:'简历下载',title:'简历下载设置',description:'自动跳转沟通页，扫描已获取简历的会话并下载附件简历。',page:'开始后自动跳转 → BOSS直聘 · 沟通（已获取简历）',start:'开始下载',url:'https://www.zhipin.com/web/chat/index'}
  };
  const logBuckets={greet:[],reply:[],download:[]};
  const progressBuckets={
    greet:{phase:'等待开始',scannedCount:0,matchedCount:0,actedCount:0,skippedCount:0,failedCount:0},
    reply:{phase:'等待开始',scannedCount:0,matchedCount:0,actedCount:0,skippedCount:0,failedCount:0},
    download:{phase:'等待开始',scannedCount:0,matchedCount:0,actedCount:0,skippedCount:0,failedCount:0}
  };
  let mode='greet';
  let saveTimer=null;

  const jobSettings=BossSettings.createJobs({els,$,addLog,saveAll,scheduleSave});
  const modelSettings=BossSettings.createModels({els,addLog,saveAll,scheduleSave});
  const {currentForm,fill,renderPositions,savePosition}=jobSettings;
  const {currentModelSettings,validateModelSettings,ensureEndpointPermission,loadModels}=modelSettings;

  // CR-2 下载过滤：岗位（在岗位设置中选择）+ 日期范围
  function currentDownloadFilters(){
    return {jobName:els.downloadJobFilter.value||'',dateFrom:els.downloadDateFrom.value||'',dateTo:els.downloadDateTo.value||''};
  }

  function validateDownloadFilters(filters){
    if(filters.dateFrom&&filters.dateTo&&filters.dateFrom>filters.dateTo)return '日期范围无效：开始日期晚于结束日期';
    return '';
  }

  async function saveAll(extra={}){
    const value={positions:jobSettings.positions,mode,batchLimit:Number(els.limit.value)||10,threshold:Number(els.threshold.value)||60,
      downloadLimit:Number(els.downloadLimit.value)||0,downloadFilters:currentDownloadFilters(),modelSettings:currentModelSettings(),...extra};
    await chrome.storage.local.set({[STORAGE_KEYS.RECRUITMENT_SETTINGS]:value});
  }

  function scheduleSave(){
    if(typeof chrome==='undefined'||!chrome.storage)return;
    clearTimeout(saveTimer);saveTimer=setTimeout(()=>saveAll({selectedPositionId:els.select.value}).catch(()=>{}),250);
  }

  function setMode(next){
    mode=next;document.querySelectorAll('.mode-card').forEach(x=>x.classList.toggle('active',x.dataset.mode===mode));
    const download=mode==='download';const meta=MODE_META[mode];
    els.downloadLimitWrap.classList.toggle('hidden',!download);
    els.downloadDateWrap.classList.toggle('hidden',!download);
    els.batchWrap.classList.toggle('hidden',download);
    els.thresholdWrap.classList.toggle('hidden',download);els.confirmWrap.classList.toggle('hidden',download);
    els.matchedWrap.classList.toggle('hidden',download);els.stats.classList.toggle('four-columns',download);els.runStep.textContent=meta.order;
    els.modeTitle.textContent=meta.title;els.modeDesc.textContent=meta.description;els.start.textContent=meta.start;
    if(!download){els.batchLabel.textContent=meta.batchLabel;els.batchHint.textContent=meta.batchHint;}
    els.pagePath.textContent=meta.page;els.activeModeLabel.textContent=meta.label;els.logModeLabel.textContent=meta.label;
    els.labelScanned.textContent=download?'已扫描':'已检查';els.labelActed.textContent=download?'已下载':'已执行';
    els.safetyText.textContent=download?'下载文件保存到默认目录，并按「岗位-姓名-日期」重命名。':'候选人资料会发送给配置的模型 API；遇到验证、限流或连续 3 次失败时自动停止。';
    renderProgress();renderLogs();
    scheduleSave();
  }

  function renderLogs(){
    els.logs.replaceChildren();
    const entries=logBuckets[mode];
    if(!entries.length){const empty=document.createElement('div');empty.className='empty';empty.textContent='该功能的运行日志会显示在这里';els.logs.appendChild(empty);return;}
    for(const entry of entries){
      const div=document.createElement('div');div.className='log '+entry.level;
      const time=document.createElement('time');time.textContent=entry.timestamp;
      const value=document.createElement('span');value.textContent=entry.message;div.append(time,value);els.logs.appendChild(div);
    }
    els.logs.scrollTop=els.logs.scrollHeight;
  }

  function addLog(message,level='info',timestamp,targetMode=mode){
    const bucket=logBuckets[targetMode]||logBuckets[mode];
    bucket.push({message,level,timestamp:timestamp||new Date().toLocaleTimeString('zh-CN',{hour12:false})});
    if(bucket.length>100)bucket.splice(0,bucket.length-100);
    if(targetMode===mode)renderLogs();
  }

  function setRunning(value,error=false){
    els.start.disabled=value;els.stop.disabled=!value;els.badge.textContent=value?'运行中':(error?'需处理':'未运行');
    els.badge.className='badge'+(value?' running':(error?' error':''));
    document.querySelectorAll('.mode-card').forEach(button=>{button.disabled=value;});
  }

  function renderProgress(){
    const current=progressBuckets[mode];els.phase.textContent=current.phase;
    const map={scannedCount:'stat-scanned',matchedCount:'stat-matched',actedCount:'stat-acted',skippedCount:'stat-skipped',failedCount:'stat-failed'};
    for(const [key,id] of Object.entries(map))$(id).textContent=current[key]||0;
  }

  function updateProgress(data={}){
    const expected=mode==='download'?'download':'recruitment';if(data.workflow&&data.workflow!==expected)return;
    const current=progressBuckets[mode];
    if(data.phaseText)current.phase=data.phaseText;else if(data.phase){
      const phases={idle:'空闲',switching:'定位页面',scanning:'扫描会话',downloading:'下载简历',recruiting:'招聘沟通中',done:'已完成',error:'出错'};
      current.phase=phases[data.phase]||data.phase;
    }
    if(mode==='download'&&data.downloadedCount!==undefined)data={...data,actedCount:data.downloadedCount};
    for(const key of ['scannedCount','matchedCount','actedCount','skippedCount','failedCount'])if(data[key]!==undefined)current[key]=data[key];
    renderProgress();
  }

  function setConnection(kind,text){
    const dot=els.connection.querySelector('.status-dot')||document.createElement('span');dot.className='status-dot '+kind;
    els.connection.replaceChildren(dot,document.createTextNode(text));
  }

  function closeSettings(){
    els.jobPanel.classList.add('hidden');els.aiRulesPanel.classList.add('hidden');els.settingsBackdrop.classList.add('hidden');
    document.body.classList.remove('settings-open');
    els.openJobSettings.setAttribute('aria-expanded','false');els.openModelSettings.setAttribute('aria-expanded','false');
    jobSettings.renderDownloadFilter(); // 岗位可能刚刚新增/删除，同步下载筛选下拉
  }

  function openSettings(panel,trigger){
    closeSettings();els.settingsBackdrop.classList.remove('hidden');panel.classList.remove('hidden');
    document.body.classList.add('settings-open');
    trigger.setAttribute('aria-expanded','true');panel.querySelector('input,select,textarea,button')?.focus();
  }

  function clearCurrentLogs(){logBuckets[mode].length=0;renderLogs();}

  async function detectConnection(){
    setConnection('checking','正在检测 BOSS 页面…');
    try{
      const [active]=await chrome.tabs.query({active:true,currentWindow:true});
      if(active?.url?.includes('zhipin.com')){
        let ready=false;try{const response=await chrome.tabs.sendMessage(active.id,{type:MSG.PING});ready=!!response?.ok;}catch(e){}
        setConnection('connected',ready?'已连接当前 BOSS 页面':'已找到 BOSS 页面，启动时连接');return;
      }
      const tabs=await chrome.tabs.query({url:'https://www.zhipin.com/*'});
      setConnection(tabs.length?'connected':'disconnected',tabs.length?'已连接后台 BOSS 标签页':'请先打开并登录 BOSS直聘');
    }catch(e){setConnection('disconnected','连接检测失败');}
  }

  async function start(){
    if(mode==='download'){
      const maxDownloadCount=Math.max(0,Number(els.downloadLimit.value)||0);
      const filters=currentDownloadFilters();
      const filterError=validateDownloadFilters(filters);
      if(filterError){addLog(filterError,'warn');return;}
      await chrome.storage.local.set({[STORAGE_KEYS.SETTINGS]:{maxDownloadCount,downloadFilters:filters}});
      await saveAll({selectedPositionId:els.select.value,downloadLimit:maxDownloadCount});
      clearCurrentLogs();addLog('正在连接 BOSS 页面并自动跳转到沟通页…');setRunning(true);
      try{const response=await chrome.runtime.sendMessage({type:MSG.START_WORKFLOW,data:{maxDownloadCount,filters}});if(!response?.ok){setRunning(false,true);addLog(response?.error||'启动失败','error');}}
      catch(e){setRunning(false,true);addLog('启动失败：'+e.message,'error');}return;
    }
    const modelError=validateModelSettings();
    if(modelError){addLog(modelError,'warn');openSettings(els.aiRulesPanel,els.openModelSettings);return;}
    let job=currentForm();
    if(!job.name){addLog('请先选择或填写岗位名称','warn');openSettings(els.jobPanel,els.openJobSettings);return;}
    if(!job.jd)addLog('未填写 JD，模型只能根据现有岗位字段筛选','warn');
    if(!els.confirm.checked)return addLog('请先勾选自动执行确认','warn');
    try{if(!await ensureEndpointPermission())return addLog('未获得访问该 API 地址的权限','warn');}
    catch(e){return addLog('API 地址权限请求失败：'+e.message,'error');}
    if(!await savePosition())return;job=currentForm();
    const limit=Math.min(50,Math.max(1,Number(els.limit.value)||10));
    const config={mode,position:job,positions:jobSettings.positions.length?jobSettings.positions:[job],batchLimit:limit,
      threshold:Math.min(100,Math.max(0,Number(els.threshold.value)||60))};
    clearCurrentLogs();addLog('正在连接 BOSS 页面并自动跳转…');setRunning(true);
    try{const response=await chrome.runtime.sendMessage({type:MSG.START_RECRUITMENT,data:config});if(!response?.ok){setRunning(false,true);addLog(response?.error||'启动失败','error');}}
    catch(e){setRunning(false,true);addLog('启动失败：'+e.message,'error');}
  }

  async function stop(){await chrome.runtime.sendMessage({type:MSG.STOP_WORKFLOW}).catch(()=>{});setRunning(false);addLog('已请求停止','warn');}

  if(typeof chrome!=='undefined'&&chrome.runtime){
    chrome.runtime.onMessage.addListener((message,sender)=>{
      if(sender.tab)return false;
      if(message.type===MSG.PROGRESS)updateProgress(message.data);
      const expected=mode==='download'?'download':'recruitment';
      if(message.type===MSG.LOG&&(!message.data.workflow||message.data.workflow===expected))addLog(message.data.message,message.data.level,message.data.timestamp);
      if(message.type===MSG.WORKFLOW_COMPLETE&&(message.data?.workflow===expected||(mode==='download'&&!message.data?.workflow))){updateProgress(message.data);setRunning(false);}
      if(message.type===MSG.WORKFLOW_ERROR&&(message.data?.workflow===expected||(mode==='download'&&!message.data?.workflow))){setRunning(false,true);progressBuckets[mode].phase=message.data?.message||'工作流异常';renderProgress();}
      return false;
    });
  }

  document.querySelectorAll('.mode-card').forEach(x=>x.addEventListener('click',()=>setMode(x.dataset.mode)));
  els.openJobSettings.addEventListener('click',()=>openSettings(els.jobPanel,els.openJobSettings));
  els.openModelSettings.addEventListener('click',()=>openSettings(els.aiRulesPanel,els.openModelSettings));
  document.querySelectorAll('[data-close-settings]').forEach(button=>button.addEventListener('click',closeSettings));
  els.settingsBackdrop.addEventListener('click',closeSettings);
  els.start.addEventListener('click',start);els.stop.addEventListener('click',stop);
  $('clear-logs').addEventListener('click',clearCurrentLogs);
  function setLogExpanded(expanded){
    els.logs.classList.toggle('expanded',expanded);
    $('toggle-log-expand').textContent=expanded?'收起日志':'展开日志';
    $('toggle-log-expand').setAttribute('aria-expanded',String(expanded));
    document.body.classList.toggle('settings-open',expanded);
    els.logs.scrollTop=els.logs.scrollHeight;
  }
  $('toggle-log-expand').addEventListener('click',()=>setLogExpanded(!els.logs.classList.contains('expanded')));
  $('collapse-log').addEventListener('click',()=>setLogExpanded(false));
  document.addEventListener('keydown',event=>{
    if(event.key!=='Escape')return;
    // 日志展开时按 Escape 只收起日志，不触发设置面板关闭
    if(els.logs.classList.contains('expanded')){setLogExpanded(false);return;}
    closeSettings();
  });
  [els.limit,els.threshold,els.downloadLimit,els.downloadJobFilter,els.downloadDateFrom,els.downloadDateTo]
    .forEach(input=>input.addEventListener('change',scheduleSave));
  (async function init(){
    modelSettings.resetDefaults();
    if(typeof chrome==='undefined'||!chrome.storage){renderPositions('');setMode('greet');return;}
    const result=await chrome.storage.local.get([STORAGE_KEYS.RECRUITMENT_SETTINGS,STORAGE_KEYS.SETTINGS]);
    const s=result[STORAGE_KEYS.RECRUITMENT_SETTINGS]||{};const downloadSettings=result[STORAGE_KEYS.SETTINGS]||{};const model=s.modelSettings||{};
    jobSettings.load(s);
    els.limit.value=s.batchLimit||10;els.threshold.value=s.threshold||60;els.downloadLimit.value=s.downloadLimit??downloadSettings.maxDownloadCount??0;
    const savedFilters=s.downloadFilters||downloadSettings.downloadFilters||{};
    jobSettings.renderDownloadFilter();
    els.downloadJobFilter.value=savedFilters.jobName||'';
    els.downloadDateFrom.value=savedFilters.dateFrom||'';els.downloadDateTo.value=savedFilters.dateTo||'';
    modelSettings.load(model);
    setMode(['download','greet','reply'].includes(s.mode)?s.mode:'greet');
    if(model.apiKey)await loadModels({requestPermission:false,silent:true});
    await detectConnection();setInterval(detectConnection,5000);
    const status=await chrome.runtime.sendMessage({type:MSG.GET_STATUS}).catch(()=>null);
    if(status?.ok){
      if(status.data.running){if(status.data.workflowKind==='download')setMode('download');else if(mode==='download')setMode(s.mode==='reply'?'reply':'greet');}
      updateProgress({...status.data,workflow:status.data.workflowKind});setRunning(!!status.data.running);
      if(status.data.logs?.length){clearCurrentLogs();status.data.logs.filter(x=>!x.workflow||x.workflow===(mode==='download'?'download':'recruitment')).forEach(x=>addLog(x.message,x.level,x.timestamp));}
    }
  })();
})();
