'use strict';
// Independent student entry. Reuse the signed transport, scoring, and summary editor.
function createStudio(api){
  const {app,campus,state:s,esc,icon,button:b,render,modal,ready,chatHistory,orderedChats,
    switchChat,storeChat,chatKeys,localStorage,student,chatId,assessmentLibrary,assessmentResult,
    questionnairePage,questionnaires,updateRecord,changeProfile,summary,profileTime,
    campusRooms,schoolConsultSource,campusLink,hasDirectory,renderSchoolData,helpPage}=api;
  const device=campus.device, local=device.extras;
  const compact=matchMedia('(max-width:900px)');
  const nav=[
    ['plus','开启新对话','newChat'],['heart','30 秒微打卡','checkin'],
    ['clipboard','心理测评','assessment'],['group','心理咨询','schoolDirectory'],['heart','心理团辅','groups'],
    ['book','心理科普与放松','psychoEducation'],['compass','校内空间与求助','wellnessRooms']
  ];
  const desk=campus.careRole==='admin'?'管理后台':campus.careRole==='counselor'?'咨询师工作台':'';

  const mine=['mine','我的','mine'];
  const titles=Object.fromEntries([...nav,mine].map(([,label,id])=>[id,label]));
  Object.assign(titles,{feedback:'意见与问题反馈',myAssess:'我的测评',myRecords:'个人心理档案',privacy:'数据与隐私',
    summary:'今日小结',recordEdit:'编辑今日小结',questionnaire:'填写问卷',assessmentResult:'测评结果',
    campusHelp:'校内空间与求助',relaxAudio:'心理科普与放松',report:'我的成长报告',archived:'已归档对话'});
  const parents={feedback:'mine',summary:'home',recordEdit:'myRecords',myRecords:'mine',myAssess:'mine',privacy:'mine',
    archived:'privacy',report:'myRecords',questionnaire:'assessment',assessmentResult:'assessment',
    scienceArticle:'psychoEducation'};
  const group=()=>({feedback:'mine',campusHelp:'wellnessRooms',relaxAudio:'psychoEducation',scienceArticle:'psychoEducation',
    questionnaire:'assessment',assessmentResult:'assessment',myAssess:'mine',myRecords:'mine',privacy:'mine',
    archived:'mine',report:'mine',recordEdit:'mine'})[s.screen]||s.screen;
  const notice=text=>`<p role="status" class="auto-note">${esc(text)}</p>`;
  const empty=text=>`<p class="v-empty">${esc(text)}</p>`;
  const post=async(path,body,signal)=>{
    const response=await api.fetch(path,{method:'POST',signal,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    if(!response.ok)throw Error('服务暂不可用');
    return response.json();
  };
  const visuals=createVisuals(device);
  const tools={...api,post,notice,empty,go,visuals};
  const care=typeof createCare==='function'&&campus.careRole?createCare(tools):null;
  if(desk){
    s.screen='careDesk';
    titles.careDesk=care.heading();
    const brand=document.querySelector('.bar .brand');
    brand.textContent='交我心';
    const suffix=document.createElement('span');
    suffix.className='care-role';
    suffix.textContent=desk;
    brand.append(suffix);
  }
  const services=()=>care?.slot()||'';
  const reading=createReading(tools), wellbeing=createWellbeing(tools);
  let collapsed=false,menu='',dead=false,scoreNotice='',oldScreen='',historyTop=0;
  document.body.classList.add('v2');
  const toggle=document.createElement('button');
  toggle.id='railToggle';
  toggle.innerHTML=icon('sidebar');
  toggle.setAttribute('aria-controls','rail');
  document.querySelector('.bar').prepend(toggle);
  function drawer(open){
    const mobile=compact.matches;
    document.body.classList.toggle('folded',mobile?!open:collapsed);
    document.body.classList.toggle('drawer-open',mobile&&open);
    toggle.setAttribute('aria-expanded',String(mobile?open:!collapsed));
    toggle.setAttribute('aria-label',toggle.ariaExpanded==='true'?'收起侧栏':'展开侧栏');
    const main=app.querySelector('.v-main');
    if(main)main.inert=mobile&&open;
    if(mobile&&open)app.querySelector('#rail button')?.focus();
  }
  toggle.onclick=()=>{if(!compact.matches)collapsed=!collapsed;drawer(toggle.ariaExpanded!=='true')};
  compact.onchange=()=>drawer(false);
  campus.hide=()=>{drawer(false);reading.stop()};
  function history(){
    return orderedChats().filter(x=>!x.archived).map(x=>`<div class="v-history-item ${x.id===s.chatId?'current':''}">
      ${b(esc(x.title),'openChat',{id:x.id})}
      <button type="button" data-action="more" data-id="${x.id}" aria-expanded="${menu===x.id}" aria-label="${esc(x.title)}的更多操作">···</button>
      ${menu===x.id?`<div class="v-menu">${b('重命名','renameChat',{id:x.id})}${b('归档','archiveChat',{id:x.id})}${b('删除','deleteChat',{id:x.id})}</div>`:''}</div>`).join('')||'<small>还没有对话</small>';
  }
  function refreshHistory(){
    const el=app.querySelector('.v-history');
    if(el)el.innerHTML=history();
  }
  function rail(){
    if(desk){
      const icons={overview:'features',dashboard:'features',calendar:'clipboard',agenda:'history',
        bookings:'bookmark',people:'mine',queue:'shield',events:'group',library:'book',notes:'chat'};
      const links=Object.entries(care.pages).map(([id,label])=>
        b(icon(icons[id])+label,'careDesk',{id,active:care.heading()===label})).join('');
      return `<nav id="rail" aria-label="${desk}"><div class="v-links">${links}</div></nav>
        <button class="v-scrim" aria-label="关闭侧栏" data-action="fold"></button>`;
    }
    const link=([symbol,label,id])=>b(icon(symbol)+label,id,{active:group()===id});
    return `<nav id="rail" aria-label="主导航"><div class="v-links">${nav.map(link).join('')}</div>
      <small class="v-label">历史对话</small><div class="v-history">${history()}</div>
      <div class="v-user">${link(mine)}</div></nav>
      <button class="v-scrim" aria-label="关闭侧栏" data-action="fold"></button>`;
  }
  function chat({schoolReply,matchedHelp,starterChips,quickReplies}){
    const blank=s.messages.length===1;
    const rows=s.messages.slice(1).map(item=>`<div class="v-msg ${item.who==='学生'?'from-me':''}"><span class="sr-only">${item.who}</span>${esc(item.text)}${item.schoolConsult&&!s.hotlineNotice?schoolReply(item===s.messages.at(-1)?s.schoolMatches:null):matchedHelp(item)}</div>`).join('');
    return `<section class="v-chat ${blank?'blank':''}">
      ${blank?`<div class="v-welcome"><div class="petals" aria-hidden="true"><i></i><i></i><i></i></div>
        <h1>今天，想聊些什么？</h1></div>`:''}
      <div id="timeline" role="log" aria-label="对话记录">${rows}${s.pending?`<div class="v-msg" id="streamReply">${esc(s.streamText||'正在回复…')}</div>`:''}</div>
      ${s.hotlineNotice?'<div class="notice">如果此刻需要支持，请联系身边可信任的人。'+b('人工求助方式','urgent')+'</div>':''}
      ${s.error||s.historyError?`<p class="notice" role="alert">${esc(s.error||s.historyError)}</p>`:''}
      ${!blank&&!s.pending&&!s.suppressSuggestions?quickReplies():''}
      <form id="chatForm" class="v-compose">
        <textarea rows="2" id="chat" aria-label="输入想说的话" maxlength="600" autocomplete="off" spellcheck="false" placeholder="${ready()?'从一件小事说起…':'如需紧急支持，请说明当前情况'}" required>${esc(s.draft)}</textarea>
        <div>${b(icon('book')+'今日小结','summary')}<button class="primary" type="submit" aria-label="发送" ${s.pending?'disabled':''}>${icon('up')}</button></div>
      </form>
      ${ready()?starterChips():`<small class="v-caption">AI 对话未开启，目前仅提供紧急求助提示。${campus.modelAvailable?'<a href="/account">前往设置</a>':''}</small>`}
      </section>`;
  }
  function localTitle(text){
    const words=Array.from((text||'').replace(/[^\u3400-\u9fff]/g,'')).slice(0,12).join('');
    return words.length>=6?words:words?words+'与最近的心情':'聊聊最近的心情';
  }
  async function nameChat(entry){
    try{
      const {title}=await post('/api/title',{text:entry.messages[0].text});
      if(dead||chatHistory.get(entry.id)!==entry||!/^[\u3400-\u9fff]{6,12}$/.test(title))return;
      storeChat({...entry,title});
      refreshHistory();
    }catch{/* Keep the local title on revocation, timeout or malformed response. */}
  }
  function pages(count){
    const page=s.schoolPage||0,n=Math.ceil(count/6);
    const step=(label,to)=>`<button data-action="teacherPage" data-id="${to}" ${to<0||to>=n?'disabled':''}>${label}</button>`;
    return n<2?'':`<div class="v-pages">${step('上一页',page-1)}<span>第 ${page+1} / ${n} 页</span>${step('下一页',page+1)}</div>`;
  }
  function directory(el){
    const detail=el.querySelector('.school-profile');
    if(detail){
      el.replaceChildren(detail);
      return;
    }
    const note=el.querySelector('.school-data-note');
    if(note)note.textContent=note.textContent.includes('已过期')?'排班已过期，名额与地点请以学校官网为准。':'排班仅供参考，名额与地点请以学校官网为准。';
    el.querySelectorAll('.school-filter-panel>p,#schoolDateHint,.school-booking-notes').forEach(x=>x.remove());
    el.querySelector('[name=date]')?.removeAttribute('aria-describedby');
    const hint=el.querySelector('#schoolModeHint');
    if(hint)hint.classList.add('sr-only');
    const filter=el.querySelector('form');
    if(filter){
      filter.onchange=e=>{if(e.target.name!=='name')filter.requestSubmit()};
      filter.oninput=e=>{
        if(e.target.name!=='name'||e.isComposing)return;
        clearTimeout(filter.delay);
        filter.delay=setTimeout(()=>{if(filter.isConnected)filter.requestSubmit()},550);
      };
    }
  }
  function minePage(){
    return `<div class="v-mine">${[['book','myRecords','情绪月历、今日小结与成长报告'],['clipboard','myAssess','分数趋势与人格维度'],['lock','privacy','归档、清理与知情同意'],['chat','feedback','提交功能建议或报告问题']].map(([i,k,desc])=>b(icon(i)+`<span><strong>${titles[k]}</strong><small>${desc}</small></span>`+icon('arrow'),k)).join('')}</div>`;
  }
  function privacy(){
    const mode=device.save?(campus.guest?'保存在当前浏览器。其他使用此浏览器的人也可能看到，退出后仍保留。':'本机加密保存，除图片及新报告外同步至账号。'):(campus.guest?'仅在本页暂存，刷新或退出即清空。':'同步至账号，本次不读写本机记录。图片和新报告仅在本页暂存。');
    return `<div class="v-card v-privacy">${b('查看已归档对话','archived')+b('清空全部历史对话','wipeChats')+b(campus.guest?(device.save?'清空本机记录':'清空本页记录'):(device.save?'清空本机及账号记录':'清空账号及本页记录'),'wipeAll')}
      <details><summary>隐私与知情同意</summary><p>完整对话、微打卡、测评结果及已存的小结${mode}逐题答案不保存。清理浏览器数据可能导致本机内容无法找回。</p>
      <p>同意使用 AI 后，聊天和自动命名使用对话内容。报告仅使用你另行授权的类别，不发送图片。可随时在设置中关闭 AI。</p>
      <a href="/account">管理账号与授权</a><details><summary>量表来源与许可</summary>${Object.values(questionnaires).map(q=>`<p>${esc(q.attribution)} · ${campusLink(q.source,'题本来源')} ${q.license?campusLink(q.license,'许可'):''}</p>`).join('')}</details></details>
      ${campus.guest&&!campus.guestOnly?'<a href="/account#login">登录账号</a><a href="/account#register">注册账号</a>':''}</div>`;
  }
  function content(){
    switch(s.screen){
      case 'home':return student();
      case 'mine':return minePage();
      case 'privacy':return privacy();
      case 'archived':return orderedChats().filter(x=>x.archived).map(x=>`<div class="v-card"><h3>${esc(x.title)}</h3><div class="row">${b('恢复到侧栏','archiveChat',{id:x.id})+b('彻底删除','deleteChat',{id:x.id})}</div></div>`).join('')||empty('还没有归档的对话');
      case 'assessment':return assessmentLibrary();
      case 'questionnaire':return questionnairePage();
      case 'assessmentResult':return notice(scoreNotice)+assessmentResult(s.assessmentResult);
      case 'summary':return wellbeing.daily();
      case 'recordEdit':return wellbeing.daily(s.archive.find(x=>x.uid===s.recordUid));
      case 'careDesk':case 'groups':case 'feedback':return services();
      case 'psychoEducation':case 'relaxAudio':return services()+reading.page();
      case 'schoolDirectory':return services()+(hasDirectory?'<div id="schoolData"></div>':campusLink('https://cps.sjtu.edu.cn/','前往学校预约平台'));
      case 'campusHelp':case 'wellnessRooms':
        return `<div class="v-tabs">${b('校内功能空间','wellnessRooms',{active:s.screen==='wellnessRooms'})+b('求助导航','campusHelp',{active:s.screen==='campusHelp'})}</div>`+
          (s.screen==='campusHelp'?helpPage():`<p>闵行校区 · 学生中心大楼四层 A 区</p><p>在「交我办」搜索“心理咨询”，或前往心理中心前台预约。${campusLink(schoolConsultSource,'校方预约指引')}</p><div class="v-grid">${campusRooms.map((x,i)=>`<article class="v-card room">${reading.cover(i,true)}<h2>${x.name}</h2><p>${x.detail}</p></article>`).join('')}</div>`);
      default:return reading.page()??wellbeing.page();
    }
  }
  function draw(){
    reading.stop();
    if(oldScreen!==s.screen)wellbeing.leave(oldScreen);
    oldScreen=s.screen;
    historyTop=app.querySelector('.v-history')?.scrollTop||0;
    const back=parents[s.screen];
    const body=content();
    return rail()+`<div class="v-main" data-screen="${s.screen}">${s.screen==='home'?body:`<section class="v-page">
      ${back?b(icon('back')+(titles[back]||'对话'),back):''}
      ${titles[s.screen]?`<h1 tabindex="-1">${titles[s.screen]}</h1>`:''}
      ${s.profileError?notice(s.profileError):''}${body}</section>`}</div>`;
  }
  function mount(){
    drawer(false);
    if(!desk)app.querySelector('.v-history').scrollTop=historyTop;
    if(s.screen==='schoolDirectory')renderSchoolData();
    care?.mount();reading.mount();wellbeing.mount();visuals.mount(app);
    document.title=(titles[s.screen]||'交我心')+' · 校园心理服务';
  }
  function go(screen){
    s.screen=screen;
    menu='';
    render(screen==='home'?'chat':undefined);
    window.scrollTo(0,0);
    if(screen!=='home')app.querySelector('h1')?.focus({preventScroll:true});
  }
  function saveScore(score){
    try{
      updateRecord('assessment',{...score,uid:chatId(),savedAt:Date.now()});
      scoreNotice=device.save||!campus.guest?'已自动保存':'已暂存到本页';
    }catch(e){scoreNotice=e.message}
  }
  function wipe(all){
    modal(all?'清空全部记录':'清空全部历史对话',`<p>将删除包括已归档在内的所有对话${all?'、小结、测评、打卡、图片及成长报告':'，单独保存的小结仍会保留'}。${campus.guest?'':'同步的账号记录也会删除。'}此操作无法恢复。</p>`,'确认清空',async()=>{
      if(all){
        local.photos={};local.reports=[];
        wellbeing.reset();changeProfile({},'all');
        s.assessmentResult=s.questionnaire=null;
      }
      switchChat();
      for(const key of chatKeys())localStorage.removeItem(key);
      chatHistory.clear();
      if(device.save&&campus.guest&&!await device.persist())throw Error('本机清空未完成，请核对存储空间或其他标签页后重试。');
    });
  }
  function act(action,id,el){
    if(dead)return true;
    if(action!=='more'&&menu){menu='';refreshHistory()}
    switch(action){
      case 'more':
        menu=menu===id?'':id;refreshHistory();
        app.querySelector('.v-menu')?.scrollIntoView({block:'nearest'});break;
      case 'fold':drawer(false);toggle.focus();break;
      case 'newChat':switchChat();go('home');break;
      case 'archiveChat':{
        const x=chatHistory.get(id);
        try{
          storeChat({...x,archived:!x.archived});
          if(s.chatId===id)switchChat();
          render();
        }catch(e){modal('未能更新',esc(e.message))}
        break;
      }
      case 'wipeAll':case 'wipeChats':wipe(action==='wipeAll');break;
      case 'teacherPage':{
        s.schoolPage=Number(id);
        renderSchoolData();
        const first=app.querySelector('.profile-links button');
        first?.focus({preventScroll:true});first?.scrollIntoView({block:'start'});break;
      }
      case 'schoolConsult':case 'slots':go('schoolDirectory');break;
      case 'assessment':
        go(action);
        if(!local.intro){
          modal('开始测评前','<p>自评用于了解近期状态，不作诊断。答案仅在本页计分，结果将自动保存。</p>','知道了',()=>{local.intro=true;device.persist()},false);
        }break;
      case 'careDesk':
        if(desk && care.selectPage(id)){titles.careDesk=care.heading();go('careDesk')}
        break;
      case 'groups':case 'feedback':case 'home':case 'summary':case 'privacy':case 'mine':case 'archived':case 'myRecords':
      case 'myAssess':case 'checkin':case 'psychoEducation':case 'wellnessRooms':case 'campusHelp':
      case 'relaxAudio':case 'schoolDirectory':go(action);break;
      default:return reading.act(action,id,el)||wellbeing.act(action,id,el);
    }
    return true;
  }
  document.addEventListener('keydown',event=>{
    if(dead||event.key!=='Escape'||document.querySelector('dialog[open]'))return;
    if(menu){menu='';refreshHistory()}
    else if(compact.matches){drawer(false);toggle.focus()}
  },{signal:s.controller.signal});
  return {act,draw,mount,chat,visit:care?.visit,sourcesChanged:wellbeing.removeStale,saveScore,localTitle,nameChat,refreshHistory,pages,directory,
    destroy(){dead=true;toggle.remove();compact.onchange=null;reading.stop();wellbeing.reset();device.close?.();local.photos={};local.reports=[]}};
}

// One device preference for both screens. Changing it leaves the form and breath clock mounted.
function createVisuals(device){
  const styles=[['sakura','樱花'],['photinia','石楠花']];
  const current=()=>styles.some(([id])=>id===device.extras.visualStyle)?device.extras.visualStyle:'sakura';
  function picker(){
    return `<div class="visual-picker" role="radiogroup" aria-label="微打卡与呼吸图形样式">
      ${styles.map(([id,label])=>`<label><input type="radio" name="visualStyle" value="${id}" ${current()===id?'checked':''}>
        <span>${label}</span></label>`).join('')}
    </div>`;
  }
  function photiniaSpray(){
    // Local coordinates keep each flower anchored as the petals unfurl.
    const leaves=[[151,98,-128,1.07],[144,93,-87,.93],[158,95,-62,1.24],
      [177,99,-26,1.14],[181,104,12,1.22],[161,108,38,1.04],
      [148,106,147,1.02],[142,99,176,1.21],[165,100,-112,1.02]];
    const flowers=[[75,113,21,16,.79],[234,76,24,-14,.61],[177,51,29,8,.43],
      [115,78,44,-19,.21],[178,114,55,12,-.5]];
    const repeat=(n,draw)=>Array.from({length:n},(_,i)=>draw(i)).join('');
    return `<svg class="visual photinia spray" viewBox="0 0 320 190" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="spray-leaf" x2="1" y2=".4">
          <stop stop-color="#354f89"/><stop offset=".62" stop-color="#567cb5"/><stop offset="1" stop-color="#82c1d2"/>
        </linearGradient>
        <linearGradient id="spray-ivory" x1=".45" y1="1" x2=".65" y2="0">
          <stop stop-color="#f5db9f"/><stop offset=".38" stop-color="#fff9ea"/><stop offset="1" stop-color="#fffefa"/>
        </linearGradient>
        <g id="spray-blade">
          <path d="M0 0Q25 -33 79 0Q33 27 0 0" fill="url(#spray-leaf)" stroke="#98bbcf"/>
          <path d="M3 0Q37 -3 74 0M25 -1l13 -9M41 -1l10 8" fill="none" stroke="#ffedd0" stroke-width="1.15"/>
        </g>
        <g id="spray-heart">
          <circle r="7" fill="#efb947"/>
          ${repeat(10,i=>`<g transform="rotate(${i*36})"><path d="M0 0Q-2 -6 0 -13" stroke="#ce902c" fill="none" stroke-width="1.25"/>
            <circle cy="-13" r="1.9" fill="#b77c29"/></g>`)}
          <circle r="4" fill="#ffed91"/>
        </g>
      </defs>
      <g class="foliage">
        ${leaves.map(([x,y,a,s])=>`<use href="#spray-blade" transform="translate(${x} ${y}) rotate(${a}) scale(${s})"/>`).join('')}
      </g>
      ${flowers.map(([x,y,r,a,start])=>`<g class="sprig" style="--dx:${(160-x)*.54}px;--dy:${(95-y)*.54}px">
        <g transform="translate(${x} ${y}) rotate(${a}) scale(${r/50})">
        <g class="blossom" style="--start:${start}">
          ${repeat(5,i=>`<g transform="rotate(${i*72})"><path class="floret" fill="url(#spray-ivory)" stroke="#c8b894" stroke-width="1"
            d="M0 2C-4 -9 -17 -22 -16 -36C-15 -46 -8 -50 1 -50C11 -50 17 -44 17 -35C17 -21 6 -12 0 2Z"/></g>`)}
          <use href="#spray-heart"/>
        </g>
      </g></g>`).join('')}
      <g class="glints" fill="#e8b04a">
        ${[[69,46,6],[81,36,3],[264,127,6],[251,139,3],[135,157,4]].map(([x,y,s])=>
          `<path transform="translate(${x} ${y}) scale(${s})" d="M0 -1Q.1 -.1 .85 0Q.1 .1 0 1Q-.1 .1 -.85 0Q-.1 -.1 0 -1"/>`).join('')}
      </g>
    </svg>`;
  }
  function graphic(id){
    const style=current();
    if(style==='photinia'&&id==='mood')return photiniaSpray();
    const round=style==='photinia';
    const petal=round?'<ellipse cy="-48" rx="43" ry="57"/>':
      '<path d="M0 -90 C6 -90 10 -102 23 -102 C44 -102 55 -79 50 -55 C45 -31 21 -1 0 4 C-21 -1 -45 -31 -50 -55 C-55 -79 -44 -102 -23 -102 C-10 -102 -6 -90 0 -90Z"/>';
    return `<svg class="visual ${style}" viewBox="-120 -120 240 240" aria-hidden="true" focusable="false">
      <defs><radialGradient class="petal-fill" id="petals-${id}" gradientUnits="userSpaceOnUse" cx="0" cy="0" r="108">
        <stop offset="0" stop-opacity=".84"/>
        <stop offset=".27" stop-opacity=".72"/>
        <stop offset=".59" stop-opacity=".59"/>
        <stop offset="1" stop-opacity=".32"/>
      </radialGradient>
      ${round?`<radialGradient id="dawn-${id}">
        <stop offset="0" stop-color="#fffbe0"/>
        <stop offset=".38" stop-color="#ffe9a1" stop-opacity=".78"/>
        <stop offset="1" stop-color="#ffc865" stop-opacity="0"/>
      </radialGradient>`:''}</defs>
      <g fill="url(#petals-${id})" stroke="none">
        ${Array.from({length:5},(_,i)=>`<g transform="rotate(${72*i})">${petal}</g>`).join('')}
      </g>
      ${round?`<circle r="42" fill="url(#dawn-${id})"/>`:''}
    </svg>`;
  }
  function mount(app){
    const picker=app.querySelector('.visual-picker');
    if(!picker)return;
    const view=app.querySelector('.feel,.v-orbit');
    picker.onchange=event=>{
      device.extras.visualStyle=event.target.value;
      view.dataset.visual=current();
      view.querySelector('.visual').outerHTML=graphic(view.matches('.feel')?'mood':'breath');
      device.persist();
    };
  }
  return {current,picker,graphic,mount};
}
