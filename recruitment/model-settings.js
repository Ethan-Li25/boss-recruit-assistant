// 模型设置：独立拥有默认提示词、模型列表、API 检测和表单事件。
(function(global){
  'use strict';
  global.BossSettings ||= {};
  global.BossSettings.createModels=function({els,addLog,saveAll,scheduleSave}){
  // 默认匹配规则已下沉到每个岗位（模板统一放在 lib/constants.js 的 DEFAULT_MATCH_RULE）
  const DEFAULT_MATCHING_PROMPT = global.DEFAULT_MATCH_RULE || '';
  global.BossSettings.DEFAULT_MATCH_RULE = DEFAULT_MATCHING_PROMPT;
  const DEFAULT_REPLY_PROMPT = `你负责生成个性化匹配回复。在自动回复模式下，根据岗位资料、匹配结果和最近对话，直接生成一条可发送的中文回复。
高匹配时简洁邀请继续沟通，可自然请求附件简历；低匹配时礼貌婉拒。优先回应候选人最后一个问题，不编造岗位资料中没有的信息。
语气专业、友好、自然，不要输出标题、引号、匹配分或内部分析。`;
  const REPLY_STYLE_RULES={
    professional:'回复风格：专业友好。表达自然、清晰、有礼貌，保持适中的信息量，适合大多数岗位。',
    concise:'回复风格：简洁直接。优先使用短句，快速说明匹配点和下一步沟通意向，避免冗长寒暄。',
    warm:'回复风格：热情积极。自然提及候选人的具体亮点，语气亲切、有温度，但不要夸张或过度承诺。',
    formal:'回复风格：稳重正式。措辞克制、严谨、职业化，避免口语化表达，适合管理和专业岗位。'
  };

  const replyStyleInputs=[...document.querySelectorAll('input[name="reply-style"]')];
  function normalizeBaseUrl(value){
    let base=String(value||'').trim().replace(/\/+$/,'');
    base=base.replace(/\/(?:models|responses|chat\/completions)$/i,'');
    try{const url=new URL(base);if(url.hostname==='api.openai.com'&&(!url.pathname||url.pathname==='/'))url.pathname='/v1';return url.toString().replace(/\/+$/,'');}
    catch(e){return base;}
  }

  function currentModelSettings(){
    const replyStyle=replyStyleInputs.find(input=>input.checked)?.value||'professional';
    const replyPrompt=`${DEFAULT_REPLY_PROMPT}\n${REPLY_STYLE_RULES[replyStyle]||REPLY_STYLE_RULES.professional}`;
    els.replyPrompt.value=replyPrompt;
    return {baseUrl:normalizeBaseUrl(els.baseUrl.value),apiKey:els.apiKey.value.trim(),model:els.model.value,
      matchingPrompt:'',replyPrompt,replyStyle};
  }

  function validateModelSettings(requireModel=true){
    const settings=currentModelSettings();
    if(!settings.baseUrl)return '请填写 API 基础地址';
    try{const url=new URL(settings.baseUrl);if(!['http:','https:'].includes(url.protocol))return 'API 基础地址必须使用 HTTP 或 HTTPS';}
    catch(e){return 'API 基础地址格式不正确';}
    if(!settings.apiKey)return '请填写 API 密钥';
    if(requireModel&&!settings.model)return '请先获取并选择可用模型';
    return '';
  }

  async function ensureEndpointPermission(requestIfMissing=true){
    const url=new URL(currentModelSettings().baseUrl);
    if(url.origin==='https://api.openai.com')return true;
    const origin=url.origin+'/*';
    if(await chrome.permissions.contains({origins:[origin]}))return true;
    return requestIfMissing?chrome.permissions.request({origins:[origin]}):false;
  }

  function setModelOptions(models,selected){
    const values=[...new Set((models||[]).map(String).filter(Boolean))].sort((a,b)=>a.localeCompare(b));
    els.model.replaceChildren();
    if(!values.length){
      const option=document.createElement('option');option.value='';option.textContent='未获取到可用模型';els.model.appendChild(option);return;
    }
    for(const id of values){const option=document.createElement('option');option.value=id;option.textContent=id;els.model.appendChild(option);}
    els.model.value=values.includes(selected)?selected:values[0];
  }

  function showApiResult(kind,message){
    els.apiResult.className=`api-result wide ${kind}`;els.apiResult.textContent=message;
  }

  function clearApiResult(){
    els.apiResult.className='api-result hidden wide';els.apiResult.textContent='';
  }

  async function loadModels({requestPermission=true,silent=false}={}){
    const error=validateModelSettings(false);if(error){if(!silent){addLog(error,'warn');showApiResult('error','获取失败：'+error);}return false;}
    const selected=els.model.value;
    try{
      if(!await ensureEndpointPermission(requestPermission)){
        if(!silent){addLog('需要允许访问该 API 地址后才能获取模型','warn');showApiResult('error','获取失败：需要允许访问该 API 地址。');}
        return false;
      }
      await saveAll({selectedPositionId:els.select.value});
      els.loadModels.disabled=true;if(!silent){addLog('正在获取可用模型…');showApiResult('loading','正在获取可用模型…');}
      const result=await chrome.runtime.sendMessage({type:MSG.LIST_MODELS});
      if(!result?.ok)throw new Error(result?.error||'获取模型列表失败');
      setModelOptions(result.data?.models,selected);
      const models=result.data?.models||[];const count=models.length;const provider=result.data?.provider||'OpenAI 兼容 API';
      els.provider.textContent=`已识别：${provider} · ${count} 个模型`;
      await saveAll({selectedPositionId:els.select.value});
      if(!silent){
        if(count){const message=`获取成功：发现 ${count} 个可用模型，当前选择 ${els.model.value}。`;addLog(`已获取 ${count} 个可用模型`,'success');showApiResult('success',message);}
        else{addLog('未获取到可用模型','warn');showApiResult('error','获取完成，但未发现可用模型。请检查 API 地址、密钥权限或服务商配置。');return false;}
      }
      return true;
    }catch(e){
      els.provider.textContent='模型列表获取失败';if(!silent){addLog('获取模型失败：'+e.message,'error');showApiResult('error','获取失败：'+e.message);}return false;
    }finally{els.loadModels.disabled=false;}
  }

  async function testModel(){
    const error=validateModelSettings();if(error){addLog(error,'warn');showApiResult('error','模型配置未完成：'+error);return;}
    try{
      if(!await ensureEndpointPermission()){addLog('未获得访问该 API 地址的权限','warn');showApiResult('error','模型配置失败：未获得访问该 API 地址的权限。');return;}
      await saveAll({selectedPositionId:els.select.value});
      els.testModel.disabled=true;addLog('正在测试 API 连通性…');showApiResult('loading',`正在测试 ${els.model.value} 的连通性…`);
      const result=await chrome.runtime.sendMessage({type:MSG.TEST_MODEL_API});
      if(result?.ok){addLog('API 连通性测试成功','success');showApiResult('success',`模型配置成功：${result.data?.model||els.model.value} 可以正常调用。`);}
      else{const message=result?.error||'API 连通性测试失败';addLog(message,'error');showApiResult('error','模型配置失败：'+message);}
    }catch(e){addLog('API 连通性测试失败：'+e.message,'error');showApiResult('error','模型配置失败：'+e.message);}
    finally{els.testModel.disabled=false;}
  }

  replyStyleInputs.forEach(input=>input.addEventListener('change',()=>{currentModelSettings();scheduleSave();}));
  [els.baseUrl,els.apiKey].forEach(input=>input.addEventListener('change',()=>loadModels({requestPermission:false,silent:true})));
  [els.baseUrl,els.apiKey,els.model].forEach(input=>input.addEventListener('input',clearApiResult));

  els.testModel.addEventListener('click',testModel);
  els.loadModels.addEventListener('click',()=>loadModels({requestPermission:true}));
  [els.baseUrl,els.apiKey,els.model].forEach(input=>input.addEventListener('change',scheduleSave));
  function resetDefaults(){els.replyPrompt.value=DEFAULT_REPLY_PROMPT+'\n'+REPLY_STYLE_RULES.professional;}
  function load(model){
    els.baseUrl.value=normalizeBaseUrl(model.baseUrl||model.endpoint||'https://api.openai.com/v1');els.apiKey.value=model.apiKey||'';
    setModelOptions(model.model?[model.model]:[],model.model||'');
    const savedStyle=REPLY_STYLE_RULES[model.replyStyle]?model.replyStyle:'professional';
    replyStyleInputs.forEach(input=>{input.checked=input.value===savedStyle;});
    els.replyPrompt.value=DEFAULT_REPLY_PROMPT+'\n'+REPLY_STYLE_RULES[savedStyle];
  }
  return {normalizeBaseUrl,currentModelSettings,validateModelSettings,ensureEndpointPermission,setModelOptions,showApiResult,clearApiResult,loadModels,testModel,resetDefaults,load};
  };
})(globalThis);
