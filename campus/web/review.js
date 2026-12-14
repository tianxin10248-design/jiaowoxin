// Ephemeral, campus-only review panel. Nothing in this file writes to browser storage.
'use strict';
function createGrowthReview({app,campus,esc,icon,modal,localDay,profileTime,summaryFields,moodOptions,
                             questionnaires,allRecords,assessmentScore,visible,locate,chat}){
  const titles={summary:'对话小结',method:'试过有用的方法',happy:'开心时刻',note:'一句话随记',assessment:'测评结果'};
  const modes={example:'示例回顾',remote:'AI 回顾',local:'个人回顾',fallback:'原文回顾'};
  const field={note:'note',happy:'happyMoment',method:'nextStep'};
  const panel=()=>document.getElementById('growthReview');
  const checked=yes=>yes?'checked':'';
  const btn=(action,text,value='',style='')=>`<button type="button" data-review="${action}" data-value="${esc(value)}" class="${style}">${text}</button>`;
  const privacy='姓名、地点和经历细节可能仍能识别个人。请先检查，已发出的内容无法撤回。';
  const blank=()=>({step:'closed',days:7,stats:true,chosen:new Map(),suggest:false,selection:null,
    message:'',manifest:null,draft:null,proof:'',edits:{},busy:null,saved:false,openGroups:new Set()});
  let view=blank();

  function reset(){
    view.busy?.abort();
    view=blank();
  }
  function conceal(){
    if(view.busy)cancel();
  }
  function range(){
    const today=new Date(), start=new Date(today.getFullYear(),today.getMonth(),today.getDate()-view.days+1);
    return {start:localDay(start),end:localDay(today)};
  }
  function inRange(){
    const {start,end}=range();
    return allRecords().filter(({item})=>item.savedAt&&localDay(item.savedAt)>=start&&localDay(item.savedAt)<=end);
  }
  function choices(){
    const groups=Object.fromEntries(Object.keys(titles).map(key=>[key,[]]));
    const checks=[];
    function add(item,kind,key=field[kind]){
      const text=kind==='assessment'?assessmentScore(item):item[key];
      if(!text?.trim())return;
      const id=[kind,item.uid,key].join('-');
      const label=kind==='assessment'?questionnaires[item.id].title:kind==='summary'?summaryFields[key]:titles[kind];
      groups[kind].push({id,uid:item.uid,kind,key,text,label,when:profileTime(item.savedAt)});
    }
    for(const {kind,item} of inRange()){
      if(kind==='checkin'){
        checks.push(item);
        add(item,'happy');add(item,'note');
      }else if(kind==='summary'){
        for(const key of Object.keys(summaryFields)){
          if(key==='nextStep'&&item.nextStepHelpful)add(item,'method');
          else add(item,'summary',key);
        }
      }else if(kind==='assessment')add(item,'assessment');
    }
    return {groups,checks};
  }

  // Match deletions in code points (including emoji). Raw edits are never posted.
  function retained(original,copy){
    if(!copy.trim())throw Error('有一条副本已删空。请取消勾选，或恢复需要的文字。');
    const source=Array.from(original);
    let next=0;
    const keep=[];
    for(const character of Array.from(copy.trim())){
      const i=source.indexOf(character,next);
      if(i===-1)throw Error('副本只能删减。请去掉新增文字，或点「恢复原文」重新选择。');
      if(keep.length&&i===next)keep[keep.length-1][1]++;
      else keep.push([i,i+1]);
      next=i+1;
    }
    return keep;
  }
  function selection(statsOnly){
    const result={days:view.days,zone:Intl.DateTimeFormat().resolvedOptions().timeZone,
      stats:statsOnly||view.stats,pieces:[],assessments:[],suggest:!statsOnly&&view.suggest};
    const {checks,groups}=choices();
    if(!statsOnly){
      for(const item of Object.values(groups).flat()){
        if(!view.chosen.has(item.id))continue;
        if(item.kind==='assessment')result.assessments.push(item.uid);
        else{
          const copy=view.chosen.get(item.id);
          const piece={kind:item.kind,uid:item.uid,field:item.key};
          if(copy!==item.text)piece.keep=retained(item.text,copy);
          result.pieces.push(piece);
        }
      }
    }
    if(!(result.stats&&checks.length)&&!result.pieces.length&&!result.assessments.length)
      throw Error('请先选一项想回顾的内容。');
    if(result.assessments.length+result.pieces.length>40)throw Error('本次最多选择 40 项，请减少一些记录。');
    if(!result.pieces.length)result.suggest=false;
    return result;
  }
  function row(item){
    const selected=view.chosen.has(item.id);
    const value=selected?view.chosen.get(item.id):item.text;
    return `<div class="gr-option">
      <label><input type="checkbox" data-pick="${item.id}" ${checked(selected)}>
        <span><b>${esc(item.label)}</b> <small>${item.when}</small>
          <span class="gr-text" ${selected&&item.kind!=='assessment'?'hidden':''}>${esc(item.text)}</span></span></label>
      ${item.kind==='assessment'?'':`<div class="gr-copy" ${selected?'':'hidden'}>
        <label>本次副本，可删减<textarea rows="2" autocomplete="off" spellcheck="false" data-copy="${item.id}">${esc(value)}</textarea></label>
        ${btn('restore','恢复原文',item.id,'gr-link')}</div>`}
      </div>`;
  }
  function group(kind,items){
    const count=kind==='summary'?new Set(items.map(item=>item.uid)).size:items.length;
    const hint=count+(kind==='summary'||kind==='assessment'?' 份':' 条')+(kind==='assessment'?' · 仅本人查看':'');
    const head=`<b>${titles[kind]}</b><small>${hint}</small>`;
    if(!count)return `<div class="gr-none">${head}</div>`;
    const n=items.filter(item=>view.chosen.has(item.id)).length;
    return `<details class="gr-group" data-group="${kind}" ${view.openGroups.has(kind)||n?'open':''}>
        <summary>${head}<span>${n?'已选 '+n+' 项':'选择'}</span></summary>
        <div class="gr-options">${items.map(row).join('')}</div></details>`;
  }
  function chooseView(){
    const {groups,checks}=choices();
    const nDays=new Set(checks.map(r=>localDay(r.savedAt))).size;
    const {start,end}=range();
    const empty=!checks.length&&!Object.values(groups).some(items=>items.length);
    return `<div class="row between gr-range"><div class="row" role="group" aria-label="回顾时长">
      ${[7,14,30].map(n=>`<button type="button" data-review="days" data-value="${n}" aria-pressed="${n===view.days}">近 ${n} 天</button>`).join('')}
      </div><small>${start} 至 ${end}，含今天</small></div>
      ${empty?`<div class="gr-empty"><h3>这段时间还没有记录</h3><p>可以换个时间范围，或者先记一下此刻的状态。</p>
        <button type="button" data-action="checkin">去打卡</button></div>`:
      `<label class="gr-stat-choice"><input type="checkbox" data-flag="stats" ${checked(view.stats&&checks.length)} ${checks.length?'':'disabled'}>
        <span><b>打卡概况</b>　${nDays} 天共 ${checks.length} 次
        <small>统计状态和情境，同一天多次打卡分别计入。月历只显示最后一次。</small></span></label>
        <div class="gr-groups">${Object.entries(groups).map(([kind,items])=>group(kind,items)).join('')}</div>
        ${campus.preview||campus.reviewAvailable?`<label class="gr-toggle"><input type="checkbox" data-flag="suggest" ${checked(view.suggest)}>
          根据所选文字，给我一个小建议</label>`:''}
        <p class="gr-hint">${icon('lock')} ${campus.preview?'示例回顾不连接远程模型，请只用虚构记录。':
          !campus.reviewAvailable?'远程回顾未开启。可查看统计和已选原文。':'预览并确认后，模型只收到本次选中的材料。'}测评结果只在本人页面展示。</p>
        <div class="row gr-bottom">${checks.length?btn('stats','只看统计'):''}${btn('preview','预览本次内容','','primary')}</div>`}`;
  }
  function statsText(stats){
    const describe=counts=>Object.entries(counts).map(([key,n])=>key+' '+n+' 次').join('、');
    return `有记录的 ${stats.days} 天里，共打卡 ${stats.count} 次。\n状态分布　${describe(stats.moods)}。`+
      (Object.keys(stats.tags).length?`\n情境分布　${describe(stats.tags)}。`:'');
  }
  function compare(part,index){
    const entries=part.refs[0].uids.map(uid=>index.get(uid));
    const scale=questionnaires[entries[0].id];
    return `<h3>${esc(scale.title)} · 仅本人查看</h3>
      ${scale.dimensions.map((dimension,i)=>`<div class="gr-dimension"><b>${esc(scale.dimensions.length===1?'总分':dimension)}</b>
      ${entries.map(item=>`<div class="row between"><span>${profileTime(item.savedAt)}</span>
      <strong>${item.id==='orvis'?(item.totals[i]/item.counts[i]).toFixed(1)+' 均分':item.totals[i]+' 分'}</strong></div>`).join('')}</div>`).join('')}`;
  }
  const records=()=>new Map(allRecords().map(({item})=>[item.uid,item]));
  function previewView(){
    const m=view.manifest,index=records(),example=m.mode==='example';
    return `<p class="gr-hint">${m.start} 至 ${m.end}</p>
      <p><b>${example?'演示方式':'模型接收方'}</b>　${esc(m.recipient)}</p>
      ${campus.guest?'<p class="gr-hint">仅发送下方所选文字。统计和测评结果留在本页。请勿填写真实隐私信息。</p>':''}
      <h3>${example?'本次示例材料':'本次将发送的全部个人内容'}</h3>
      ${m.materials.map(item=>`<div class="gr-material"><small>${esc(item.label)} · ${esc(item.ref)}</small>
        <div class="gr-text">${esc(item.text??statsText(item))}</div></div>`).join('')}
      ${campus.guest?'':m.localParts.filter(p=>p.kind==='assessment').map(p=>`<div class="gr-material">${compare(p,index)}</div>`).join('')}
      <p class="gr-hint">${m.suggest?'已选择提供一个可选建议。':''}${example?'正式使用时请核对脱敏结果，确认后才会发送。':privacy}</p>
      <div class="row gr-bottom">${btn('back','返回修改')}${campus.guest?btn('local','只在本页整理'):''}${btn('generate',campus.guest?'确认发送并生成':'确认并生成','','primary')}</div>`;
  }

  function selectedQuote(ref,index){
    const source=Array.from(index.get(ref.uids[0])[ref.field]);
    return ref.keep.map(([a,b])=>source.slice(a,b).join('')).join('').trim();
  }
  function evidence(part,index){
    return `<details class="gr-evidence"><summary>查看依据</summary><div>
      ${part.refs.map(ref=>ref.uids.map(uid=>{
        const item=index.get(uid);
        const detail=ref.kind==='stats'?[moodOptions[item.mood],...item.tags].join(' · '):
          ref.kind==='assessment'?assessmentScore(item):item[ref.field];
        const title=ref.kind==='stats'?'微打卡':titles[ref.kind]+(ref.kind==='summary'?' · '+summaryFields[ref.field]:'');
        return `<div class="gr-source"><div class="row between">
            <small>${profileTime(item.savedAt)} · ${esc(title)}</small>${btn('locate','定位原记录',uid,'gr-link')}</div>
          <div class="gr-text">${esc(detail)}</div></div>`;
      }).join('')).join('')}</div></details>`;
  }
  function partText(part,i,index){
    if(Object.hasOwn(view.edits,i))return view.edits[i];
    if(part.text)return part.text;
    if(part.kind==='stats')return statsText(part.stats);
    if(part.kind==='quote')return selectedQuote(part.refs[0],index);
    return '';
  }
  function partView(part,i,index){
    const text=partText(part,i,index);
    if(text===null)return '';
    const type=part.kind,score=type==='assessment';
    const title={stats:'打卡概况',suggestion:'下一步可以试试',observation:'最近在意的事',
      quote:{happy:'想留住的瞬间',method:'你试过的方法',summary:'小结里的话',note:'随记里的话'}[part.refs[0].kind]}[type];
    const editing=view.editing===i;
    const edited=part.edited||Object.hasOwn(view.edits,i);
    return `<article class="gr-part gr-${type}">
      ${score?compare(part,index):`<h3>${title}${edited?'<small>已编辑</small>':''}</h3>
        ${editing?`<label class="gr-edit">改成自己的话<textarea maxlength="600" rows="4" autocomplete="off" data-edit="${i}">${esc(view.newText)}</textarea></label>
          <div class="row">${btn('discardEdit','取消编辑')}${btn('applyEdit','完成编辑',i,'primary')}</div>`:
        `<p class="gr-text">${esc(text)}</p>`}
        ${type==='stats'?'<small>一条打卡可选多个情境，未打卡的日期不作推断。</small>':''}`}
      <div class="gr-foot">${evidence(part,index)}
      ${view.editing==null?`<div class="row gr-actions">
        ${view.saved?'':(!score?btn('edit','编辑',i,'gr-link'):'')+btn('remove','删去这段',i,'gr-link')}
        ${!score&&text.length<=600?btn('chat','选一段聊聊',i,'gr-link'):''}
        ${!score&&text.length>600?'<small>编辑到 600 字内即可带去聊天。</small>':''}</div>`:''}
      </div>
    </article>`;
  }
  function draftView(){
    const draft=view.draft,index=records();
    if(draft.invalid||draft.parts.some(part=>part.refs.some(ref=>ref.uids.some(uid=>!index.has(uid)))))
      return `<p>相关记录已变更，这份回顾已隐藏。</p>${btn('open','重新生成')}${btn('delete','删除回顾',draft.uid)}`;
    const parts=draft.parts.map((p,i)=>partView(p,i,index)).join('');
    const notice=draft.mode==='fallback'?'本次未能得到可核对的归纳，已保留统计或你选中的原文。没有自动重试。':
      draft.mode==='example'?'本机示例，使用固定示例归纳，不连接远程模型。':
      draft.mode==='remote'?'归纳可能有遗漏，请展开依据核对，按你的感受修改。':
      draft.parts.some(p=>p.kind==='quote')?'本次只整理所选原文，没有调用模型。':'本次没有调用模型。';
    return `<p class="gr-hint">${draft.start} 至 ${draft.end}　${view.saved?'已保存 · '+profileTime(draft.savedAt):'草稿 · 尚未保存'}</p>
      <p class="gr-hint">${notice}</p>
      ${parts||'<p>已删去所有段落，你可以重新选择材料。</p>'}
      ${Object.values(view.edits).includes(null)?btn('undo','恢复删去的段落','','gr-link'):''}
      <p class="gr-hint">选一段聊聊只会填入新对话的输入框。${view.saved?'':'离开前请保存想保留的回顾。'}</p>
      <div class="row gr-bottom">${view.saved?btn('delete','删除回顾',draft.uid)+btn('close','返回档案'):
        view.editing==null?btn('back','重新选择')+(parts?btn('save',campus.guest?'暂存回顾':'保存回顾','','primary'):''):''}</div>`;
  }
  function history(){
    const saved=campus.reviews;
    if(!saved.length)return '';
    return `<details class="gr-history" ${view.history?'open':''}><summary>${campus.guest?'本页暂存的回顾':'已保存的回顾'} · ${saved.length}</summary>
      ${saved.map(r=>`<div class="gr-past row between"><div><b>${r.start} 至 ${r.end}</b>
        <small>${r.invalid?'来源已更改或删除，回顾已隐藏':modes[r.mode]+' · '+profileTime(r.savedAt)+' 保存'}</small></div>
        <div class="row">${r.invalid?btn('open','重新生成',r.uid):btn('read','查看回顾',r.uid)}
          ${btn('delete','删除回顾',r.uid,'gr-link')}</div></div>`).join('')}</details>`;
  }
  function content(){
    const message=`<p class="gr-message" role="status" ${view.message?'':'hidden'}>${esc(view.message)}</p>`;
    if(view.step==='closed')return `<button type="button" data-review="open" class="gr-launch">
        ${icon('book')}<span>帮我回顾最近的状态<small>查看打卡统计，或选几段记录整理成回顾</small></span>${icon('arrow')}</button>${message}${history()}`;
    const title={choose:'回顾最近的状态',preview:'核对本次内容',draft:modes[view.draft?.mode]||'个人回顾'}[view.step];
    return `<div class="gr-panel"><div class="row between gr-head"><h2 tabindex="-1">${title}</h2>
        ${btn('close',icon('close')+'关闭','','gr-link')}</div>${message}
      ${view.busy?`<div class="gr-progress" role="status"><span>${view.step==='preview'?'正在整理你确认的材料…':'正在核对选择…'}</span>
        ${btn('cancel','取消')}</div>`:view.step==='choose'?chooseView():view.step==='preview'?previewView():draftView()}
      </div>`;
  }
  function entry(){
    return `<section id="growthReview" aria-label="个人成长回顾">${content()}</section>`;
  }
  function draw(focus=true){
    const node=panel();
    if(!node||!visible())return;
    node.innerHTML=content();
    if(focus){
      const target=node.querySelector('h2,.gr-launch');
      target?.focus({preventScroll:true});
      node.scrollIntoView({block:'start'});
    }
  }
  function announce(message){
    view.message=message;
    const note=panel()?.querySelector('.gr-message');
    if(!note)return;
    note.textContent=message;
    note.hidden=!message;
    if(message)note.scrollIntoView({block:'nearest'});
  }
  function back(message=''){
    Object.assign(view,{step:'choose',message,manifest:null,draft:null,proof:'',busy:null,
      selection:null,edits:{},editing:null,newText:'',saved:false});
    draw();
  }
  function cancel(){
    const remote=view.manifest?.mode==='remote';
    view.busy?.abort();
    back(remote?'已停止生成，选择已保留。已发出的材料无法撤回。':'已取消，选择已保留。');
  }

  // Guest reviews use references to in-memory records. Only confirmed text
  // excerpts enter the network adapter, never the profile or assessment results.
  function guestDraft(pick){
    const index=records(),parts=[];
    const checks=choices().checks;
    if(pick.stats&&checks.length){
      const counts=values=>{
        const result=Object.create(null);
        for(const key of values)result[key]=(result[key]||0)+1;
        return result;
      };
      const stats={count:checks.length,days:new Set(checks.map(r=>localDay(r.savedAt))).size,
        moods:counts(checks.map(r=>moodOptions[r.mood])),tags:counts(checks.flatMap(r=>r.tags))};
      parts.push({kind:'stats',stats,refs:[{kind:'stats',uids:checks.map(r=>r.uid)}]});
    }
    const groups=new Map();
    for(const uid of [...pick.assessments].sort((a,b)=>index.get(a).savedAt-index.get(b).savedAt)){
      const scale=index.get(uid).id;
      if(!groups.has(scale))groups.set(scale,[]);
      groups.get(scale).push(uid);
    }
    for(const uids of groups.values())parts.push({kind:'assessment',refs:[{kind:'assessment',uids}]});
    const materials=pick.pieces.map(({kind,uid,field,keep},i)=>{
      const source=index.get(uid)[field];
      const ref={kind,field,uids:[uid],keep:keep||[[0,Array.from(source).length]]};
      parts.push({kind:'quote',refs:[ref]});
      return {kind,ref:String(i+1),label:titles[kind],text:selectedQuote(ref,index)};
    });
    if(materials.reduce((n,item)=>n+Array.from(item.text).length,0)>8000)
      throw Error('所选文字超过 8000 字，请减少一些内容。');
    const draft={...range(),mode:'local',parts};
    if(!campus.reviewAvailable||!materials.length)return {draft};
    return {...range(),ticket:'in-page',recipient:campus.modelRecipient||'交大「致远一号」',mode:'remote',
      materials,localParts:parts,suggest:pick.suggest};
  }
  async function guestRequest(operation,body,signal){
    if(operation==='preview')return guestDraft(body.selection);
    const selected=view.manifest;
    if(!selected||operation!=='generate')throw Error('请重新选择材料。');
    const result=await campus.reviewRequest('generate',{confirmed:true,suggest:selected.suggest,
      pieces:selected.materials.map(({kind,text})=>({kind,text}))},signal);
    const quotes=selected.localParts.filter(p=>p.kind==='quote');
    const generated=result.parts.map(p=>({...p,refs:p.refs.map(i=>quotes[i].refs[0])}));
    return {draft:{mode:result.mode,start:selected.start,end:selected.end,parts:[...selected.localParts,...generated]}};
  }
  function sourcesChanged(decoded,clear){
    if(clear){campus.reviews=[];return;}
    const before=records(),after=new Map([...decoded.checkins,...decoded.archive,...decoded.assessmentHistory]
      .map(item=>[item.uid,item]));
    campus.reviews=campus.reviews.map(r=>{
      if(r.invalid)return r;
      const changed=r.parts.some(p=>p.refs.some(ref=>ref.uids.some(uid=>
        JSON.stringify(before.get(uid))!==JSON.stringify(after.get(uid)))));
      return changed?{uid:r.uid,start:r.start,end:r.end,invalid:true}:r;
    });
  }

  async function request(operation,body){
    if(view.busy)return;
    const controller=view.busy=new AbortController();
    view.message='';
    draw();
    try{
      const data=await (campus.guest?guestRequest:campus.reviewRequest)(operation,body,controller.signal);
      if(controller.signal.aborted||controller!==view.busy||!visible())return;
      view.busy=null;
      if(data.ticket){
        view.manifest=data;
        view.step='preview';
      }else{
        view.step='draft';
        view.draft=data.draft;
        view.proof=data.proof;
        view.manifest=null;
      }
    }catch(error){
      if(controller!==view.busy||controller.signal.aborted)return;
      return back(error.message);
    }
    draw();
  }
  async function save(){
    if(view.saved||view.busy||view.editing!=null)return;
    if(campus.guest){
      const uid=Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('');
      const parts=view.draft.parts.flatMap((part,i)=>view.edits[i]===null?[]:
        [Object.hasOwn(view.edits,i)?{...part,text:view.edits[i],edited:true}:part]);
      if(!parts.length)return;
      campus.reviews.unshift({...view.draft,uid,parts,savedAt:Date.now()});
      return read(uid,'回顾已暂存到本页。刷新、离开或退出后清空。');
    }
    const body={draft:view.draft,proof:view.proof,changes:view.edits};
    const data=await campus.reviewRequest('save',body);
    if(!visible())return;
    read(data.uid,'已保存到个人心理档案。');
  }
  function read(uid,message=''){
    const draft=campus.reviews.find(r=>r.uid===uid);
    if(!draft||draft.invalid)return;
    reset();
    Object.assign(view,{step:'draft',draft,saved:true,message});
    draw();
  }
  function remove(uid){
    modal('删除这份回顾','<p>删除后无法恢复。原打卡、小结和测评记录都会保留。</p>','确认删除',async()=>{
      if(campus.guest)campus.reviews=campus.reviews.filter(item=>item.uid!==uid);
      else await campus.reviewRequest('delete',{uid});
      reset();
      view.message='回顾已删除。';
      view.history=true;
      draw();
    },false);
  }
  function act(action,value){
    if(view.busy&&!['cancel','close'].includes(action))return;
    const index=Number(value);
    switch(action){
      case 'open':{
        const old=campus.reviews.find(r=>r.uid===value);
        reset();
        if(old)view.days=Math.round((Date.parse(old.end)-Date.parse(old.start))/86400000)+1;
        return back();
      }
      case 'close':{
        const wasSaved=view.saved,remote=view.busy&&view.manifest?.mode==='remote';
        reset();view.history=wasSaved;
        if(remote)view.message='已停止生成，已发出的材料无法撤回。';
        return draw();
      }
      case 'days':
        if(view.days===index)return;
        view.days=index;
        const activeIds=new Set(Object.values(choices().groups).flat().map(row=>row.id));
        for(const key of view.chosen.keys())if(!activeIds.has(key))view.chosen.delete(key);
        return back();
      case 'restore':{
        const item=Object.values(choices().groups).flat().find(row=>row.id===value);
        if(!item)return;
        view.chosen.set(value,item.text);
        panel().querySelector(`[data-copy="${value}"]`).value=item.text;
        return announce('');
      }
      case 'preview':case 'stats':
        view.selection=selection(action==='stats');
        return request('preview',{selection:view.selection});
      case 'local':
        if(!campus.guest||view.step!=='preview'||!view.manifest)return;
        view.draft={mode:'local',start:view.manifest.start,end:view.manifest.end,parts:view.manifest.localParts};
        view.step='draft';
        view.manifest=null;
        return draw();
      case 'generate':
        if(view.step!=='preview'||!view.manifest)return;
        return request('generate',{ticket:view.manifest.ticket,selection:view.selection});
      case 'cancel':return cancel();
      case 'back':return back();
      case 'locate':return locate(value);
      case 'read':return read(value);
      case 'save':return save();
      case 'delete':return remove(value);
      case 'undo':
        for(const key in view.edits)if(view.edits[key]===null)delete view.edits[key];
        return draw(false);
      case 'edit':
        view.editing=index;
        view.newText=partText(view.draft.parts[index],index,records());
        draw(false);
        return panel().querySelector('[data-edit]')?.focus();
      case 'applyEdit':
        if(!view.newText.trim()||view.newText.length>600)return announce('请保留 1 到 600 字，或取消编辑后删去这段。');
        view.edits[index]=view.newText.trim();
        // fall through
      case 'discardEdit':
        view.editing=null;view.newText='';view.message='';
        return draw(false);
      case 'remove':
        view.edits[index]=null;
        return draw(false);
      case 'chat':{
        const item=view.draft.parts[index];
        if(item.kind==='assessment')return;
        const text=partText(item,index,records());
        if(text&&text.length<=600)chat(text);
      }
    }
  }

  app.addEventListener('click',event=>{
    const control=event.target.closest('#growthReview [data-review]');
    if(!control||!visible())return;
    const {review,value}=control.dataset;
    Promise.resolve().then(()=>act(review,value)).catch(error=>announce(error.message));
  });
  app.addEventListener('toggle',event=>{
    const el=event.target;
    if(!el.matches('#growthReview [data-group]'))return;
    if(el.open)view.openGroups.add(el.dataset.group);
    else view.openGroups.delete(el.dataset.group);
  },true);
  app.addEventListener('input',event=>{
    const el=event.target;
    if(!el.closest('#growthReview')||!visible())return;
    const {flag,pick,copy,edit}=el.dataset;
    if(edit!=null){view.newText=el.value;return;}
    if(view.step!=='choose'||view.busy)return;
    if(flag)view[flag]=el.checked;
    if(copy)view.chosen.set(copy,el.value);
    if(pick){
      const box=el.closest('.gr-option'),editor=box.querySelector('.gr-copy');
      if(el.checked)view.chosen.set(pick,editor?.querySelector('textarea').value||'');
      else view.chosen.delete(pick);
      if(editor){
        editor.hidden=!el.checked;
        box.querySelector('.gr-text').hidden=el.checked;
      }
      const group=el.closest('details'),n=group.querySelectorAll('input:checked').length;
      group.querySelector('summary span').textContent=n?'已选 '+n+' 项':'选择';
    }
    announce('');
  });
  campus.refreshReviews=()=>draw(false);
  return {entry,reset,conceal,sourcesChanged};
}
