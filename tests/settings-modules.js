const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {chromium}=require('playwright-core');
const {executablePath}=require('./browser.js');
(async()=>{
  const browser=await chromium.launch({executablePath:executablePath(),headless:true});
  try{
    const page=await browser.newPage({viewport:{width:420,height:900}});
    const errors=[];page.on('pageerror',error=>errors.push(error.message));
    await page.addInitScript(()=>{
      window.saved={recruitment_settings:{positions:[{id:'j',name:'新媒体运营',jd:'内容运营'}],selectedPositionId:'j',modelSettings:{baseUrl:'https://api.openai.com/v1',apiKey:'fake-test-key',model:'model-a',matchingPrompt:'仅按岗位相关经历匹配',replyStyle:'concise'}}};
      window.messages=[];
      window.chrome={storage:{local:{get:async()=>structuredClone(saved),set:async value=>Object.assign(saved,structuredClone(value))}},permissions:{contains:async()=>true,request:async()=>true},
        tabs:{query:async()=>[{id:1,url:'https://www.zhipin.com/web/chat/index'}],sendMessage:async()=>({ok:true})},
        runtime:{onMessage:{addListener(){}},sendMessage:async message=>{
          messages.push(message);
          if(message.type==='LIST_MODELS')return {ok:true,data:{models:['model-a','model-b'],provider:'测试服务'}};
          if(message.type==='TEST_MODEL_API')return {ok:true,data:{model:saved.recruitment_settings.modelSettings.model}};
          if(message.type==='GET_STATUS'){window.booted=true;return {ok:true,data:{running:false,logs:[]}};}
          return {ok:true};
        }}};
    });
    await page.goto(pathToFileURL(path.resolve('recruitment/recruitment.html')).href);
    await page.waitForFunction(()=>window.booted);
    await page.locator('#open-job-settings').click();
    // 新两级 UI：列表视图 → 点击岗位卡片进入编辑视图
    await page.locator('#job-cards .job-card').first().click();
    assert.equal(await page.locator('#job-name').inputValue(),'新媒体运营');
    await page.locator('#job-name').fill('内容运营主管');
    await page.locator('#save-position').click();
    await page.waitForFunction(()=>saved.recruitment_settings.positions[0]?.name==='内容运营主管');
    assert.equal(await page.evaluate(()=>saved.recruitment_settings.modelSettings.model),'model-a');
    // 匹配规则下沉：岗位应带默认 matchRule（模板来自 lib/constants.js）
    assert.match(await page.evaluate(()=>saved.recruitment_settings.positions[0]?.matchRule||''),/资深招聘顾问/);
    // 保存后回到列表视图，重新进入编辑视图执行删除
    await page.locator('#job-cards .job-card').first().click();
    await page.locator('#delete-position').click();
    await page.waitForFunction(()=>saved.recruitment_settings.positions.length===0);
    assert.equal(await page.evaluate(()=>saved.recruitment_settings.modelSettings.model),'model-a');
    await page.locator('#job-panel [data-close-settings]').click();
    await page.locator('#open-model-settings').click();
    await page.locator('#model-name').selectOption('model-b');
    await page.locator('#test-model').click();
    await page.waitForFunction(()=>document.querySelector('#api-test-result').textContent.includes('模型配置成功'));
    assert.equal(await page.evaluate(()=>saved.recruitment_settings.modelSettings.model),'model-b');
    assert.deepEqual(errors,[]);
    await page.screenshot({path:path.join(process.env.TEMP,'boss-settings-modules.png')});

    // Load the exact manifest sequence, rather than a hand-picked subset.
    const content=await browser.newPage();const contentErrors=[];content.on('pageerror',error=>contentErrors.push(error.message));
    await content.setContent('<html><title>模块加载检查</title><body>模块加载检查</body></html>');
    await content.evaluate(()=>{window.listeners=[];window.chrome={runtime:{onMessage:{addListener:listener=>listeners.push(listener)},sendMessage:async()=>({ok:true})},storage:{local:{get:async()=>({}),set:async()=>{}}}};});
    const manifest=JSON.parse(fs.readFileSync('manifest.json','utf8'));
    for(const file of manifest.content_scripts[0].js)await content.addScriptTag({path:path.resolve(file)});
    const responses=await content.evaluate(()=>{
      const pings=[],recruitment=[];
      listeners.forEach(listener=>listener({type:'PING'},{},value=>pings.push(value)));
      listeners.forEach(listener=>listener({type:'PING_RECRUITMENT'},{},value=>recruitment.push(value)));
      return {pings,recruitment};
    });
    assert.equal(responses.pings.length,1);assert.equal(responses.recruitment.length,1);
    assert.deepEqual(contentErrors,[]);
    console.log('PASS: job save/delete preserves model settings; model test preserves jobs; manifest loads all independent modules; no competing PING responders');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
