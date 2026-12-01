// 岗位设置：两级视图（岗位卡片列表 → 岗位编辑），独立拥有列表、表单、同步、保存和删除。
// 同步：经后台自动跳转 BOSS「职位管理」，抓取「开放中」岗位卡片预填基础信息，用户只需补 JD 与匹配规则。
(function(global){
  'use strict';
  global.BossSettings ||= {};
  // 每岗位默认匹配规则模板（由 model-settings.js 从 lib/constants.js 注入）
  global.BossSettings.defaultMatchRule = () => global.BossSettings.DEFAULT_MATCH_RULE || global.DEFAULT_MATCH_RULE || '';
  global.BossSettings.createJobs=function({els,$,addLog,saveAll,scheduleSave}){
  let positions=[];
  let editId='';

  function currentForm(){
    return {id:els.select.value||('job-'+Date.now()),name:els.name.value.trim(),salary:els.salary.value.trim(),
      location:els.location.value.trim(),minYears:Number(els.years.value)||0,degree:els.degree.value,
      ageMin:Number(els.ageMin.value)||null,ageMax:Number(els.ageMax.value)||null,jd:els.jd.value.trim(),
      matchRule:els.matchRule.value.trim(),status:'开放中'};
  }

  function fill(job){
    const j=job||{};
    els.name.value=j.name||'';els.salary.value=j.salary||'';els.location.value=j.location||'';
    els.years.value=j.minYears||'';els.degree.value=j.degree||'';els.ageMin.value=j.ageMin||'';
    els.ageMax.value=j.ageMax||'';els.jd.value=j.jd||'';els.matchRule.value=j.matchRule||global.BossSettings.defaultMatchRule();
  }

  // ========== 一级：岗位卡片列表 ==========
  function cardMeta(job){
    return [job.location||'—',job.minYears?(job.minYears+'年以上'):'经验不限',job.degree||'学历不限',job.salary||'薪资面议','全职']
      .join('  ');
  }
  // 岗位完善度：JD 未填 → 待补充；JD 已填但规则仍是默认模板 → 可微调；都已配置 → 完成。
  function jobReadiness(job){
    if(!job.jd)return 'missing';
    const rule=(job.matchRule||'').trim(),def=global.BossSettings.defaultMatchRule().trim();
    return rule&&rule!==def?'ready':'partial';
  }
  function renderJobCards(){
    els.jobCards.replaceChildren();
    if(els.jobTodoBanner){
      const todo=positions.filter(job=>jobReadiness(job)!=='ready').length;
      els.jobTodoBanner.classList.toggle('hidden',!positions.length||!todo);
      if(positions.length&&todo){
        els.jobTodoBanner.textContent=`还有 ${todo} 个岗位待补充：点击岗位卡片，粘贴 JD 并按需调整匹配规则，模型筛选会更准`;
      }
    }
    if(!positions.length){
      const empty=document.createElement('div');empty.className='empty';
      empty.textContent='暂无岗位。点击「同步岗位信息」从 BOSS 职位管理导入。';els.jobCards.appendChild(empty);return;
    }
    for(const job of positions){
      const readiness=jobReadiness(job);
      const card=document.createElement('button');card.type='button';card.className='job-card';
      if(readiness==='missing')card.classList.add('todo');
      const head=document.createElement('div');head.className='job-card-head';
      const name=document.createElement('span');name.className='job-card-name';name.textContent=job.name||'未命名岗位';
      head.appendChild(name);
      if(job.urgent){const tag=document.createElement('i');tag.className='job-card-urgent';tag.textContent='急';head.appendChild(tag);}
      const status=document.createElement('span');status.className='job-card-status'+(job.status==='开放中'?' open':'');
      status.textContent=job.status||'开放中';head.appendChild(status);
      const meta=document.createElement('div');meta.className='job-card-meta';meta.textContent=cardMeta(job);
      card.append(head,meta);
      if(readiness==='missing'){
        // 缺 JD：卡片高亮为待办态，附醒目 CTA 引导点击补充。
        const cta=document.createElement('span');cta.className='job-card-cta';
        cta.textContent='点击补充岗位详情与匹配规则 →';
        card.appendChild(cta);
      }else{
        const jdHint=document.createElement('div');jdHint.className='job-card-jd'+(readiness==='ready'?' done':'');
        jdHint.textContent=readiness==='ready'
          ?'✓ JD 与匹配规则已配置'
          :'JD 已配置 · 匹配规则为默认模板，可点击微调';
        card.appendChild(jdHint);
      }
      card.addEventListener('click',()=>openEditor(job.id));
      els.jobCards.appendChild(card);
    }
  }

  function showListView(){
    els.listView.classList.remove('hidden');els.editView.classList.add('hidden');
    renderJobCards();renderDownloadFilter();
  }
  function openEditor(id){
    editId=id;els.select.value=id;
    fill(positions.find(job=>job.id===id));
    const job=positions.find(x=>x.id===id);
    els.jobEditTitle.textContent=job&&job.name?`编辑岗位：${job.name}`:'编辑岗位';
    els.editView.classList.remove('hidden');els.listView.classList.add('hidden');
  }

  // ========== 下载岗位过滤（迁移自运行面板） ==========
  function renderDownloadFilter(){
    const select=els.downloadJobFilter,previous=select.value;
    select.replaceChildren();
    const all=document.createElement('option');all.value='';all.textContent='全部岗位';select.appendChild(all);
    for(const job of positions){
      if(!job||!job.name)continue;
      const option=document.createElement('option');option.value=job.name;option.textContent=job.name;
      select.appendChild(option);
    }
    select.value=positions.some(job=>job&&job.name===previous)?previous:'';
  }

  // ========== 同步岗位信息（经后台跳转职位管理抓取） ==========
  let syncing=false;
  // 同步日志：同步过程的关键步骤直接显示在岗位设置面板里，方便现场排查。
  function syncLog(message,level='info'){
    const line=document.createElement('div');line.className=`sync-line ${level}`;
    line.textContent=`${new Date().toLocaleTimeString('zh-CN',{hour12:false})} ${message}`;
    els.syncLog.appendChild(line);
    while(els.syncLog.children.length>30)els.syncLog.firstChild.remove();
    els.syncLog.scrollTop=els.syncLog.scrollHeight;
  }
  async function syncFromBoss(){
    if(syncing)return;
    syncing=true;els.syncJobs.disabled=true;
    els.syncHint.textContent='正在跳转 BOSS「职位管理」并抓取岗位…';
    syncLog('开始同步：自动跳转 BOSS「职位管理」…');
    try{
      const response=await chrome.runtime.sendMessage({type:MSG.SYNC_JOB_LIST});
      if(!response?.ok){
        syncLog(`同步失败：${response?.error||'未知原因'}`,'error');
        throw new Error(response?.error||'同步失败');
      }
      const jobs=Array.isArray(response.data?.jobs)?response.data.jobs:[];
      if(!jobs.length){
        syncLog('职位管理页未抓到「开放中」岗位','warn');
        addLog('职位管理页未抓到「开放中」岗位，请确认页面上有开放中的职位','warn');return 0;
      }
      let added=0,updated=0;
      for(const job of jobs){
        if(!job.name)continue;
        const index=positions.findIndex(x=>x.name===job.name);
        if(index>=0){positions[index]={...positions[index],...job,matchRule:positions[index].matchRule||global.BossSettings.defaultMatchRule(),jd:positions[index].jd||''};updated++;}
        else{positions.push({id:'job-'+Date.now()+'-'+Math.random().toString(36).slice(2,7),...job,matchRule:global.BossSettings.defaultMatchRule(),jd:''});added++;}
      }
      await saveAll({selectedPositionId:els.select.value});
      showListView();
      syncLog(`同步完成：抓到 ${jobs.length} 个岗位，新增 ${added} 个，更新 ${updated} 个`,'success');
      addLog(`同步完成：新增 ${added} 个岗位，更新 ${updated} 个；请点击岗位补充 JD 与匹配规则`,'success');
      return added;
    }catch(e){
      syncLog(`同步岗位失败：${e.message}`,'error');
      addLog('同步岗位失败：'+e.message,'error');return 0;
    }
    finally{syncing=false;els.syncJobs.disabled=false;els.syncHint.textContent='自动跳转 BOSS「职位管理」，抓取开放中岗位';}
  }

  // ========== 保存 / 删除 ==========
  async function savePosition(){
    const job=currentForm();if(!job.name){addLog('请填写岗位名称','warn');return false;}
    const index=positions.findIndex(x=>x.id===job.id);if(index>=0)positions[index]=job;else positions.push(job);
    await saveAll({selectedPositionId:job.id});addLog('岗位资料已保存','success');
    showListView();return true;
  }

  async function removePosition(){
    const id=els.select.value;if(!id)return;
    positions=positions.filter(x=>x.id!==id);els.select.value='';fill(null);
    await saveAll({selectedPositionId:''});addLog('岗位已删除','warn');
    showListView();
  }

  // ========== 兼容旧入口 ==========
  function renderPositions(selectedId){els.select.value=selectedId||'';}
  function load(saved){
    positions=Array.isArray(saved.positions)?saved.positions.map(job=>({matchRule:global.BossSettings.defaultMatchRule(),...job})):[];
    els.select.value=saved.selectedPositionId&&positions.some(x=>x.id===saved.selectedPositionId)?saved.selectedPositionId:'';
    showListView();
  }

  els.syncJobs.addEventListener('click',syncFromBoss);
  $('back-to-jobs').addEventListener('click',showListView);
  $('restore-job-rule').addEventListener('click',()=>{els.matchRule.value=global.BossSettings.defaultMatchRule();scheduleSave();addLog('已恢复本岗位默认匹配规则','success');});
  els.select.addEventListener('change',()=>{fill(positions.find(x=>x.id===els.select.value));scheduleSave();});
  $('save-position').addEventListener('click',savePosition);
  $('delete-position').addEventListener('click',removePosition);

  return {currentForm,fill,renderPositions,savePosition,removePosition,load,showListView,openEditor,renderDownloadFilter,
    get positions(){return positions;}};
  };
})(globalThis);
