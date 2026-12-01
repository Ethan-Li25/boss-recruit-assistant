const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
let renameListener,messageListener;
const downloads=new Map();
const downloadCalls=[];
let downloadSeq=100;
const context={console,URL,AbortController,setTimeout,clearTimeout,importScripts(...files){for(const file of files)vm.runInContext(fs.readFileSync(path.resolve('background',file),'utf8'),context,{filename:file});},navigator:{userAgent:'Edg/153'},
  chrome:{
    sidePanel:{setPanelBehavior:async()=>{}},
    downloads:{onDeterminingFilename:{addListener(listener){assert.equal(renameListener,undefined);renameListener=listener;}},
    download:async({url,filename})=>{const id=++downloadSeq;downloadCalls.push({url,filename});downloads.set(id,{id,state:'complete',url,filename,finalFilename:filename,startTime:Date.now(),referrer:''});return id;},
    search:async(q={})=>{
      if(q.id!=null)return[downloads.get(q.id)].filter(Boolean);
      return[...downloads.values()].filter(item=>q.startedAfter==null||(item.startTime||0)>=q.startedAfter);
    }},
    storage:{local:{get:async()=>({}),set:async()=>{}}},
    runtime:{onMessage:{addListener(listener){messageListener=listener;}},onInstalled:{addListener(){}},onStartup:{addListener(){}},sendMessage:async()=>({}),getURL:x=>x},
    tabs:{onRemoved:{addListener(){}},sendMessage:async()=>{}},notifications:{create(){}},debugger:{},scripting:{},permissions:{}
  }
};
context.self=context;vm.createContext(context);
vm.runInContext(fs.readFileSync('background/service-worker.js','utf8'),context);
assert.equal(typeof renameListener,'function','MV3 listener must register synchronously');
const send=(type,data,tabId=7)=>new Promise(resolve=>messageListener({type,data},{tab:{id:tabId}},resolve));
(async()=>{
  vm.runInContext("Object.assign(WorkflowState,{running:true,workflowKind:'download',activeTabId:7})",context);
  assert.equal((await send('RENAME_DOWNLOAD',{requestId:'wrong',candidateName:'错误'},8)).ok,false);
  await send('RENAME_DOWNLOAD',{requestId:'first',candidateName:'兰晶晶',jobName:'IT培训讲师'});
  let suggested;
  renameListener({id:1,referrer:'https://zhipin.com.evil.test/',filename:'unrelated.pdf'},value=>suggested=value);
  assert.equal(suggested,undefined,'unrelated download must not consume rename request');
  renameListener({id:2,referrer:'https://www.zhipin.com/web/geek/chat',filename:'original.pdf',url:'https://www.zhipin.com/a.pdf'},value=>suggested=value);
  assert.match(suggested.filename,/^IT培训讲师-兰晶晶-\d{8}\.pdf$/);
  assert.equal(vm.runInContext('WorkflowState.downloadHistory.length',context),0);
  downloads.set(2,{id:2,state:'in_progress'});
  assert.equal((await send('DOWNLOAD_STATUS',{requestId:'first'})).state,'in_progress');
  downloads.set(2,{id:2,state:'complete'});
  assert.equal((await send('DOWNLOAD_STATUS',{requestId:'first'})).state,'complete');
  await send('DOWNLOAD_STATUS',{requestId:'first'});
  assert.equal(vm.runInContext('WorkflowState.downloadHistory.length',context),1,'record a completed download only once');
  await send('RENAME_DOWNLOAD',{requestId:'cancelled',candidateName:'不应重命名'});
  await send('CANCEL_DOWNLOAD_REQUEST',{requestId:'cancelled'});
  renameListener({id:3,referrer:'https://www.zhipin.com',filename:'unchanged.pdf'},value=>suggested=value);
  assert.equal(suggested,undefined);
  await send('RENAME_DOWNLOAD',{requestId:'failed',candidateName:'中断测试'});
  renameListener({id:4,referrer:'',filename:'resume.pdf'},()=>{});
  downloads.set(4,{id:4,state:'interrupted',error:'NETWORK_FAILED'});
  assert.equal((await send('DOWNLOAD_STATUS',{requestId:'failed'})).state,'interrupted');
  assert.equal(vm.runInContext('WorkflowState.downloadHistory.length',context),1);
  // 现场回归：重命名监听没触发（Edge 去掉 referrer / blob 链接 / 用户手动允许过）时，
  // 文件其实已经存下来了。必须靠「请求发出之后、本次会话」的时间窗回查认领，
  // 不能一直返回 pending 让页面侧误判为「下载结果未确认」。
  await send('RENAME_DOWNLOAD',{requestId:'adopted',candidateName:'周敏',jobName:'财务经理'});
  downloads.set(9,{id:9,state:'complete',filename:'resume-9.pdf',finalFilename:'周敏简历.pdf',
    url:'https://www.zhipin.com/resume/9.pdf',referrer:'https://www.zhipin.com/web/geek/chat',
    startTime:Date.now(),fileSize:2048});
  const adopted=await send('DOWNLOAD_STATUS',{requestId:'adopted'});
  assert.equal(adopted.state,'complete','未绑定重命名时应回查并认领已产生的下载');
  assert.equal(adopted.fileName,'周敏简历.pdf','认领后应带上真实文件名');
  assert.equal(vm.runInContext('WorkflowState.downloadHistory.length',context),2,'兜底认领的下载同样要记历史');
  // 反例：早于本次请求的旧下载不得被认领，否则会把上一位的简历算到这一位头上。
  await send('RENAME_DOWNLOAD',{requestId:'stale',candidateName:'陈旧'});
  downloads.set(10,{id:10,state:'complete',filename:'old.pdf',url:'https://www.zhipin.com/resume/10.pdf',startTime:Date.now()-120000});
  assert.equal((await send('DOWNLOAD_STATUS',{requestId:'stale'})).state,'pending','本次请求之前的下载不能被认领');
  assert.equal(vm.runInContext('WorkflowState.downloadHistory.length',context),2,'误认领会写错历史，必须拦住');
  // 现场回归：BOSS 的下载按钮需要真实用户激活，合成点击不会落盘。
  // 能拿到 <a href> 时必须由扩展后台直接下载，并接入同一套状态轮询与命名。
  const direct=await send('DOWNLOAD_FROM_URL',{requestId:'direct',url:'https://www.zhipin.com/resume/file/abc.pdf',candidateName:'李白',jobName:'IT培训讲师'});
  assert.equal(direct.ok,true,'BOSS 域名的文件直链应由扩展直接下载');
  assert.match(direct.fileName,/^IT培训讲师-李白-\d{8}\.pdf$/,'直链下载同样要按岗位-姓名-日期命名');
  assert.equal(downloadCalls.length,1);
  assert.equal(downloadCalls[0].url,'https://www.zhipin.com/resume/file/abc.pdf');
  assert.equal((await send('DOWNLOAD_STATUS',{requestId:'direct'})).state,'complete','直链下载要能被原有轮询识别为完成');
  assert.equal(vm.runInContext('WorkflowState.downloadHistory.length',context),3,'直链下载完成后也要记历史');
  // 非 BOSS 域名的地址必须拒绝，不能被页面引导去下载任意文件。
  const foreign=await send('DOWNLOAD_FROM_URL',{requestId:'foreign',url:'https://example.com/evil.exe',candidateName:'外站'});
  assert.equal(foreign.ok,false,'非 BOSS 地址必须拒绝');
  assert.match(foreign.error,/不是 BOSS/);
  assert.equal(downloadCalls.length,1,'被拒绝的请求不能触发实际下载');
  // blob / javascript 无法交给后台，必须明确失败而不是静默等待。
  const blob=await send('DOWNLOAD_FROM_URL',{requestId:'blob',url:'blob:https://www.zhipin.com/1234',candidateName:'内联'});
  assert.equal(blob.ok,false,'blob 链接不能直接交给后台下载');
  // Response headers arrive, but body never finishes. The same timeout must abort body reading.
  context.fetch=async(_url,{signal})=>({text:()=>new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(Object.assign(new Error('aborted'),{name:'AbortError'}))))});
  const started=Date.now();
  await assert.rejects(vm.runInContext("openAiFetch('https://example.test',{},50)",context),/超时/);
  assert.ok(Date.now()-started<1000);
  console.log('PASS: synchronous listener, first filename, one history record, unrelated/wrong-tab isolation, cancellation, interrupted download, response-body timeout');
})().catch(error=>{console.error(error);process.exitCode=1;});
