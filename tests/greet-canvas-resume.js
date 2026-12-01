const assert=require('node:assert/strict');
const path=require('node:path');
const {chromium}=require('playwright-core');
const {executablePath}=require('./browser.js');
(async()=>{
  const browser=await chromium.launch({executablePath:executablePath(),headless:true});
  try{
    const page=await browser.newPage({viewport:{width:1280,height:760}});
    await page.route('https://www.zhipin.com/**',route=>route.fulfill({contentType:'text/html',body:'<html></html>'}));
    await page.goto('https://www.zhipin.com/web/recommend');
    const errors=[];page.on('pageerror',error=>errors.push(error.message));
    await page.setContent(`<html><head><title>无正文简历弹层回归</title><style>
      .candidate-card-wrap{width:280px;height:90px;background:#eef;margin:10px}.resume-dialog{display:none;position:fixed;left:320px;top:40px;width:620px;height:600px;background:white;z-index:8}
      iframe{width:100%;height:100%;border:0}.tools{display:none;position:fixed;left:950px;top:50px;z-index:10}.tools button{display:block;margin:12px;padding:14px}
      </style></head><body>推荐牛人
      <div class="candidate-card-wrap" data-geek-id="1"><span class="name">韩可</span><p>新媒体运营，内容策划与账号运营</p></div>
      <div class="candidate-card-wrap" data-geek-id="2"><span class="name">李娜</span><p>新媒体运营，内容策划与账号运营</p></div>
      <section class="resume-dialog"><iframe title="在线简历"></iframe></section><aside class="tools"><button class="close" title="关闭">×</button><button class="greet">打招呼</button></aside></body></html>`);
    await page.evaluate(()=>{
      window.events=[];window.sent=[];window.opened=[];window.closedCandidates=[];
      const dialog=document.querySelector('.resume-dialog'),tools=document.querySelector('.tools');let name='';
      document.querySelectorAll('.candidate-card-wrap').forEach(card=>card.onclick=()=>{
        name=card.querySelector('.name').textContent;opened.push(name);dialog.style.display='block';tools.style.display='block';document.querySelector('.greet').textContent='打招呼';
        const data={geekBaseInfo:{name},geekWorkExpList:[{company:'某内容公司',positionName:'新媒体运营',description:'独立负责账号内容策划、拍摄剪辑、投放复盘，三年工作经验，多次实现内容增长目标。'}],geekEduExpList:[{school:'某大学',degreeName:'本科',major:'传播学'}]};
        document.querySelector('iframe').srcdoc='<canvas width="600" height="550"></canvas><script>parent.postMessage('+JSON.stringify({type:'IFRAME_DONE',data:{abstractData:data}})+',parent.location.origin);<\/script>';
      });
      document.querySelector('.greet').onclick=event=>{sent.push(name);event.target.textContent='继续沟通';};
      document.querySelector('.close').onclick=()=>{closedCandidates.push(name);dialog.style.display='none';tools.style.display='none';};
      window.chrome={runtime:{onMessage:{addListener(listener){window.listener=listener;}},sendMessage:async message=>{
        events.push(message);
        if(message.type==='MODEL_DECISION')return {ok:true,data:{jobId:'j',score:90,action:'invite',reason:'岗位相关经历匹配'}};
        return {ok:true};
      }},storage:{local:{get:async()=>({}),set:async()=>{}}}};
    });
    for(const file of ['lib/constants.js','content/greet.js','content/reply.js','content/recruitment.js'])await page.addScriptTag({path:path.resolve(file)});
    await page.evaluate(()=>listener({type:'START_RECRUITMENT',data:{mode:'greet',position:{id:'j',name:'新媒体运营'},batchLimit:2,threshold:60}},{},()=>{}));
    await page.waitForFunction(()=>events.some(event=>['WORKFLOW_COMPLETE','WORKFLOW_ERROR'].includes(event.type)),null,{timeout:45000});
    const result=await page.evaluate(()=>({sent,opened,closed:closedCandidates,models:events.filter(event=>event.type==='MODEL_DECISION').map(event=>({name:event.data.candidateName,text:event.data.candidateText})),complete:events.find(event=>event.type==='WORKFLOW_COMPLETE')?.data,error:events.find(event=>event.type==='WORKFLOW_ERROR')?.data}));
    assert.deepEqual(result.sent,['韩可','李娜'],JSON.stringify({result,errors}));assert.deepEqual(result.closed,result.sent);
    assert.equal(result.complete?.actedCount,2);assert.equal(result.complete?.failedCount,0);
    for(const model of result.models){assert.match(model.text,/工作经历/);assert.ok(model.text.includes(model.name));}
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify(result));
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
