const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

let messageListener;
const requests = [];
const timers = [];
const settings = {
  modelSettings: {
    baseUrl: 'https://api.openai.com/v1',
    apiKey: 'test-key',
    model: 'model-a',
    matchingPrompt: '按岗位要求匹配',
    replyPrompt: '生成简洁回复'
  }
};

const context = {
  console,
  URL,
  AbortController,
  setTimeout: (handler, delay, ...rest) => {timers.push(delay);return setTimeout(handler, delay, ...rest);},
  clearTimeout,
  importScripts(...files) {for(const file of files)vm.runInContext(fs.readFileSync(path.resolve('background',file),'utf8'),context,{filename:file});},
  navigator: {userAgent: 'Edg/153'},
  fetch: async (url, options = {}) => {
    requests.push({url, options, body: options.body ? JSON.parse(options.body) : null});
    if (url.endsWith('/models')) return new Response(JSON.stringify({data:[{id:'model-b'},{id:'model-a'}]}), {status:200});
    if (requests.filter(item => item.url.endsWith('/chat/completions')).length === 1) {
      return new Response(JSON.stringify({error:{message:'response_format json_schema unsupported'}}), {status:400});
    }
    return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({
      jobId:'job-1',score:88,action:'invite',reason:'技能匹配',reply:'你好，想邀请你沟通。',requestResume:true
    })}}]}), {status:200});
  },
  chrome: {
    sidePanel: {setPanelBehavior: async () => {}},
    downloads: {onDeterminingFilename:{addListener(){}}},
    storage: {local:{
      get: async key => key === 'recruitment_settings' ? {recruitment_settings:settings} : {},
      set: async () => {}
    }},
    runtime: {
      onMessage:{addListener(listener){messageListener=listener;}},
      onInstalled:{addListener(){}},onStartup:{addListener(){}},
      sendMessage:async()=>({}),getURL:value=>value,lastError:null
    },
    notifications:{create(){}},
    tabs:{onRemoved:{addListener(){}}},scripting:{},debugger:{},permissions:{}
  }
};
context.self = context;
vm.createContext(context);
vm.runInContext(fs.readFileSync('background/service-worker.js','utf8'), context, {filename:'background/service-worker.js'});

function send(message, sender = {}) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('message timeout')), 2000);
    messageListener(message, sender, value => {clearTimeout(timeout);resolve(value);});
  });
}

(async () => {
  const listed = await send({type:context.MSG.LIST_MODELS});
  assert.equal(listed.ok, true);
  assert.deepEqual([...listed.data.models], ['model-a','model-b']);
  assert.equal(listed.data.provider, 'OpenAI');

  const decision = await send({type:context.MSG.MODEL_DECISION,data:{
    mode:'reply',candidateName:'李娜',candidateText:'3 年课程开发经验',threshold:60,
    jobs:[{id:'job-1',name:'IT 培训讲师',jd:'课程开发'}]
  }},{tab:{url:'https://www.zhipin.com/web/chat'}});
  assert.equal(decision.ok, true);
  assert.equal(decision.data.score, 88);
  assert.equal(decision.data.jobId, 'job-1');
  const chats = requests.filter(item => item.url.endsWith('/chat/completions'));
  assert.equal(chats.length, 2);
  assert.equal(chats[0].body.response_format.type, 'json_schema');
  assert.equal(chats[1].body.response_format.type, 'json_object');
  const shortBudget = Math.max(...timers);
  assert.equal(shortBudget, 45000, `短文本应沿用 45 秒超时，实际 ${shortBudget}`);

  // 现场回归：弹层面板整块文本可达上万字，发给模型前必须限长，超时也要随长度放宽。
  const huge = '工作经历：企业培训与课程开发。'.repeat(700); // 约 1.2 万字
  assert.ok(huge.length > 10000, '构造的长文本应超过 1 万字');
  const longDecision = await send({type:context.MSG.MODEL_DECISION,data:{
    mode:'greet',candidateName:'王梓健',candidateText:huge,threshold:60,
    jobs:[{id:'job-1',name:'IT 培训讲师',jd:'课程开发'}]
  }},{tab:{url:'https://www.zhipin.com/web/geek/recommend'}});
  assert.equal(longDecision.ok, true);
  const longChats = requests.filter(item => item.url.endsWith('/chat/completions'));
  const sent = JSON.parse(longChats[longChats.length - 1].body.messages[1].content);
  assert.ok(sent.candidateText.length <= 8000, `发给模型的简历应不超过 8000 字，实际 ${sent.candidateText.length}`);
  const longBudget = Math.max(...timers);
  assert.ok(longBudget > 45000 && longBudget <= 90000, `长文本应放宽超时（期望 45~90 秒），实际 ${longBudget}`);

  const tested = await send({type:context.MSG.TEST_MODEL_API});
  assert.equal(tested.ok, true);
  assert.equal(tested.data.model, 'model-a');
  assert.equal(tested.data.score, 88);
  console.log(JSON.stringify({models:listed.data.models,provider:listed.data.provider,decision:decision.data,tested:tested.data,chatAttempts:requests.filter(item => item.url.endsWith('/chat/completions')).length,sentChars:sent.candidateText.length,shortBudget,longBudget}));
})().catch(error => {console.error(error);process.exitCode=1;});
