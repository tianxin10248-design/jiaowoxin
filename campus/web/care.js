'use strict';
// Operates within the signed v2 workspace. No staff records in the student device cache.
function createCare({app,campus,state,fetch,esc:e}){
  const admin=campus.careRole==='admin', teacher=campus.careRole==='counselor',staff=admin||teacher;
  const pages=admin?{overview:'服务概览',people:'咨询师管理',queue:'排班审核',events:'团辅管理',library:'科普与音乐',notes:'用户反馈'}:
    {dashboard:'工作概览',calendar:'我的排班',agenda:'我的日程',bookings:'预约管理',events:'团辅活动',people:'个人资料'};
  const labels={visit:'工作区访问',home:'对话页',chat:'发送对话',checkin:'微打卡',assessment:'心理测评',schoolDirectory:'心理咨询',
    groups:'心理团辅',psychoEducation:'心理科普',wellnessRooms:'校内空间',mine:'我的',campusHelp:'求助导航',relaxAudio:'放松工具',report:'成长报告',feedback:'意见反馈'};
  const status={pending:'待审核',published:'已发布',approved:'已通过',withdrawn:'已撤下',rejected:'已驳回',
    confirmed:'已确认',screening:'待筛选',declined:'这次未入选',cancelled:'已取消',waiting:'候补中',attended:'已到场'};
  const group=x=>['open','closed'].includes(x.kind);
  const kinds={open:'开放报名',closed:'筛选型封闭团辅',slot:'个体咨询',stop:'停诊'};
  const campuses=['闵行','徐汇','浦东','七宝','其他'], modes=['线下','线上'];
  const fmt=t=>t.replace('T',' ');
  const note=t=>`<p class="care-note">${e(t)}</p>`;
  const card=(title,body)=>`<article class="care-card"><h3>${e(title)}</h3>${body}</article>`;
  const pill=t=>`<span class="care-tag">${e(t)}</span>`;
  const attr=(k,v)=>` ${k}="${e(String(v))}"`;
  const btn=(action,title,id='',primary=false)=>`<button type="button"${attr('data-care',action)}${attr('data-key',id)} class="${primary?'primary':''}">${e(title)}</button>`;
  const submit=title=>`<button type="submit" class="primary">${e(title)}</button>`;
  const form=(action,body,title,id='')=>`<form data-op="${action}"${attr('data-key',id)}>${body}${submit(title)}</form>`;
  const input=(key,label,value='',type='text',props='required maxlength="100"')=>
    `<label>${e(label)}<input name="${key}" type="${type}"${attr('value',value)} ${props}></label>`;
  const area=(key,label,value='',props='maxlength="500"')=>`<label>${e(label)}<textarea name="${key}" rows="3" ${props}>${e(value)}</textarea></label>`;
  const select=(name,label,options,value)=>`<label>${e(label)}<select name="${name}" ${name==='target'?'':'required'}>${options.map(opt=>{
    const [key,text]=Array.isArray(opt)?opt:[opt,opt];
    return `<option${attr('value',key)} ${key===value?'selected':''}>${e(text)}</option>`;
  }).join('')}</select></label>`;
  const row=body=>`<div class="care-row">${body}</div>`;
  const fold=(label,body,open=false)=>`<details ${open?'open':''}><summary>${e(label)}</summary>${body}</details>`;
  const place=(x={},profile=false)=>row(select('campus',profile?'可约校区':'校区',campuses,x.campus)+select('mode','方式',profile?[...modes,'线上及线下']:modes,x.mode));
  const rate=(a,b)=>b?(100*a/b).toFixed(1)+'%':'—';
  const stats=c=>row(pill('报名 '+c.total)+pill('签到 '+c.attended)+pill('有效反馈 '+c.valid)+pill('覆盖率 '+c.coverage+'%')+pill('平均分 '+(c.average??'—')));
  let tab=Object.keys(pages)[0], data, offset=0, last='', draft=null, report=null, insight='', host=null;
  const name=id=>data.teachers.find(x=>x.id===id)?.name||'已离任';
  const mySlots=()=>data.items.filter(x=>x.kind==='slot'&&x.status==='published'&&x.start>data.now);
  const title=x=>x.target&&x.kind==='slot'?'调班':x.title==='个体咨询'?kinds[x.kind]:x.title;
  const when=x=>`${fmt(x.start)} – ${x.end.slice(11)} · ${x.campus} · ${x.room||x.mode}`;
  const itemHeading=x=>row(pill(name(x.teacher))+pill(kinds[x.kind])+pill(status[x.status]))+`<p>${e(when(x))}</p>`+
    (x.target?note('原时段 '+fmt(data.items.find(y=>y.id===x.target)?.start||'')):'')+(x.reason?note('驳回理由 · '+x.reason):'');
  const aiNote=()=>note(campus.model&&data.model?'生成时会向'+campus.modelRecipient+'发送本次输入或汇总资料，请先去除身份信息。草稿需本人核对。':'当前使用本地规则生成草稿，开启并授权模型后可用 AI。');
  const teacherForm=(x={})=>form('profile',(x.id?'':input('username','已核实的注册笔名（绑定工作账号）'))+
    (admin?input('name','公开姓名',x.name):'')+row(input('topics','擅长议题',x.topics)+input('approach','咨询取向',x.approach))+
    place(x,true),x.id?'保存资料':'添加咨询师',x.id);
  function profiles(){
    return (admin?fold('＋ 添加咨询师',teacherForm(),!data.teachers.length):'')+data.teachers.filter(x=>admin||x.id===data.teacher)
      .map(x=>card(x.name,teacherForm(x)+(admin?btn('remove','移除咨询师',x.id):''))).join('');
  }
  function calendar(){
    const day=new Date(data.now.slice(0,10)+'T00:00:00Z');
    day.setUTCDate(day.getUTCDate()-(day.getUTCDay()+6)%7+offset*7);
    const days=Array.from({length:7},(_,i)=>new Date(+day+i*86400000).toISOString().slice(0,10));
    const grid=days.map((d,i)=>`<div><strong>周${'一二三四五六日'[i]}</strong><small>${d.slice(5)}</small>${['09:00','10:00','14:00','15:00','16:00','18:00'].map(t=>{
      const start=d+'T'+t, end=d+'T'+t.slice(0,3)+'50';
      const occupied=data.items.some(x=>['pending','published'].includes(x.status)&&x.start<end&&x.end>start);
      return `<label><input type="checkbox" name="starts" value="${start}" ${start<=data.now||occupied?'disabled':''}><span>${occupied?'已排':t}</span></label>`;
    }).join('')}</div>`).join('');
    const x=draft||{};
    const original=select('target','原时段',[['','新增排班'],...mySlots().map(y=>[y.id,when(y)])],x.target);
    return card('周历报班',row(btn('prev','上一周')+pill(days[0]+' 至 '+days[6])+btn('next','下一周'))+
      form('week',`<div class="care-week">${grid}</div>`+note('北京时间，每次 50 分钟。勾选多个时段可批量申报。')+place(),'提交所选时段'))+
      card('一句话报班或调班',aiNote()+form('parse',input('text','例如，下周三晚有督导停诊，改周四下午线上',x.text),'生成草稿')+
        (draft?note((x.ai?'AI':'本地规则')+' 已生成草稿，请核对原排班、日期、时间与方式。'):'')+
        form('submit',row(original+select('kind','申请',[['slot','新增或调整'],['stop','停诊']],x.kind))+
        input('start','新时段（停诊无需填写）',x.start,'datetime-local','')+place(x),'核对并提交'))+
      '<h3>申报记录</h3>'+list(data.items.filter(x=>!group(x)),x=>card(title(x),itemHeading(x)));
  }
  const list=(arr,fn)=>arr.length?arr.map(fn).join(''):note('暂无记录。');
  const review=x=>x.status!=='pending'||!admin?'':(x.conflict?note(x.conflict):note('时段核验通过 '+(x.suggestion?'· 分配 '+x.suggestion:''))+
    btn('approve','审核通过',x.id,true))+fold('驳回申请',form('reject',input('reason','驳回理由'),'确认驳回',x.id));
  function tickets(x){
    return x.tickets.map(t=>{
      let actions='';
      if(teacher&&t.state==='screening'&&x.start>data.now)actions=btn('accept','通过',t.id,true)+btn('decline','婉拒',t.id);
      if(teacher&&t.state==='confirmed'&&(group(x)?data.now.slice(0,10)===x.start.slice(0,10):data.now>=x.end)&&!x.report)
        actions=btn('attend',group(x)?'签到核销':'标记已完成',t.id,true);
      if(admin&&t.state==='confirmed'&&x.start>data.now)
        actions=fold('取消预约',form('cancel',input('reason','告知学生的取消原因'),'确认取消',t.id));
      return `<div class="care-ticket">${row('编号 '+e(t.id.slice(-8))+' '+pill(status[t.state])+actions)}${t.answer?note('前测 · '+t.answer):''}</div>`;
    }).join('');
  }
  function eventForm(){
    if(admin&&!data.teachers.length)return note('请先在咨询师名录添加带领老师。');
    const leader=admin?select('teacher','带领老师',data.teachers.map(x=>[x.id,x.name])):'';
    return fold(admin?'＋ 直接发布活动':'＋ 申报活动',form('submit',input('title','活动主题')+row(leader+
      select('kind','报名模式',[['open','开放自动确认'],['closed','筛选型封闭团辅']])+input('capacity','人数上限',12,'number','min="1" max="500" required'))+
      row(input('start','开始时间','','datetime-local')+input('end','结束时间','','datetime-local'))+place()+
      input('room','线下场地（线上留空）','','text','maxlength="50"')+
      input('pre','前测问题（选填）','','text','maxlength="150"')+input('post','结束后自动发布的后测问题（选填）','','text','maxlength="150"'),
      admin?'核对并发布':'提交审核'));
  }
  function recap(x){
    if(!x.responses)return '';
    const feedback=fold('匿名反馈与后测',list(x.responses,r=>note([r.gain,r.improve,r.answer].filter(Boolean).join(' · ')||'仅评分')));
    if(x.report)return feedback+card('已归档',note(x.report));
    return feedback+(x.counts.valid?'':fold('设置后测',form('post',input('post','后测问题',x.post),'发布后测',x.id)))+
      aiNote()+btn('review','生成复盘草稿',x.id)+
      (report?.id===x.id?form('archive',stats(report.counts)+note((report.ai?'AI':'本地规则')+' 草稿 · 请核对统计和文字，归档后停止收集反馈。')+
      area('gain','核心收获',report.gain,'required maxlength="900"')+area('pain','痛点',report.pain,'required maxlength="900"')+
      area('next','改进建议',report.next,'required maxlength="900"'),'确认归档',x.id):'');
  }
  function events(){
    return eventForm()+list(data.items.filter(group),x=>card(x.title,itemHeading(x)+note('人数上限 '+x.capacity+' · 前测 '+(x.pre||'无')+' · 后测 '+(x.post||'无'))+
      review(x)+(x.status==='published'?stats(x.counts)+tickets(x)+recap(x):'')));
  }
  function overview(){
    const {hits,consult,group:g}=data.stats;
    const metrics=(label,c)=>card(label,row(pill('报名 '+c.applied)+pill('已确认 '+c.confirmed)+pill('到场 '+c.attended)+
      pill('到场率 '+rate(c.attended,c.confirmed))+pill('反馈率 '+rate(c.valid,c.attended))));
    return row(pill('服务在线')+pill(data.model?'模型已配置':'模型未启用'))+
      card('累计访问与功能使用',`<div class="care-metrics">${Object.entries(labels).map(([k,v])=>`<div><small>${v}</small><strong>${hits[k]||0}</strong></div>`).join('')}</div>`)+
      note('仅统计已结束场次。到场率按已确认人数计算，反馈率按到场人数计算。')+
      metrics('个体咨询',consult)+metrics('团辅活动',g)+aiNote()+btn('analyse','分析运营数据','',true)+(insight?note(insight):'');
  }
  function library(){
    const editor=x=>form('resource',select('kind','资源类型',['文章','音乐'],x.kind)+input('title','标题',x.title)+
      area('content','文章正文或音乐的 HTTPS 链接',x.content,'required maxlength="4000"'),'保存并发布',x.id);
    return fold('＋ 新增资源',editor({}),!data.resources.length)+data.resources.map(x=>card(x.title,editor(x)+btn('unpublish','下架',x.id))).join('');
  }
  function notes(){
    return card('团辅满意度',list(data.items.filter(x=>group(x)&&x.counts.valid),x=>`<h4>${e(x.title)}</h4>`+stats(x.counts)))+
      list(data.notes,x=>card(x.kind,note(x.content)+form('resolve',select('state','处理状态',['待处理','已采纳','已解决'],x.state),'更新状态',x.id)));
  }
  function dashboard(){
    const upcoming=data.items.filter(x=>x.status==='published'&&x.end>data.now);
    const today=upcoming.filter(x=>x.start.slice(0,10)===data.now.slice(0,10));
    const booked=upcoming.filter(x=>!group(x)&&x.tickets.some(t=>t.state==='confirmed'));
    const counts=[['今日剩余日程',today.length],['已预约咨询',booked.length],
      ['待审核申请',data.items.filter(x=>x.status==='pending').length],['近期团辅',upcoming.filter(group).length]];
    return card(name(data.teacher)+' · '+data.now.slice(0,10),
      '<div class="care-metrics">'+counts.map(([k,v])=>`<div><small>${k}</small><strong>${v}</strong></div>`).join('')+'</div>')+
      '<h2>接下来</h2>'+list(upcoming.slice(0,4),x=>card(title(x),itemHeading(x)+
        (group(x)?stats(x.counts):pill(x.left?'可预约':'已预约'))));
  }
  function selectPage(id){
    if(!staff||!Object.hasOwn(pages,id))return false;
    tab=id;draft=report=null;insight='';
    return true;
  }
  function work(){
    const body={dashboard,calendar,people:profiles,events,overview,library,notes,
      queue:()=>list(data.items.filter(x=>!group(x)&&['pending','published'].includes(x.status)).sort((a,b)=>Number(b.status==='pending')-Number(a.status==='pending')),
        x=>card(title(x),itemHeading(x)+review(x)+tickets(x))),
      bookings:()=>list(myAgenda().filter(x=>x.tickets.length),x=>card(title(x),itemHeading(x)+tickets(x))),
      agenda:()=>list(data.items.filter(x=>x.status==='published'&&x.end>data.now),
        x=>card(title(x),itemHeading(x)+(group(x)?stats(x.counts):pill(x.left?'可预约':'已预约'))))};
    function myAgenda(){return data.items.filter(x=>x.status==='published'&&x.kind==='slot')}
    return body[tab]();
  }

  function studentItem(x){
    const t=x.tickets[0];
    const profile=data.teachers.find(y=>y.id===x.teacher);
    let body=itemHeading(x)+(profile?note(profile.topics+' · '+profile.approach):'');
    if(t){
      body+=row(pill(status[t.state])+'编号 '+e(t.id.slice(-8)))+(t.reason?note(t.reason):'');
      if(['confirmed','screening','waiting'].includes(t.state)&&data.now<x.start)body+=btn('cancel','取消报名',t.id);
      if(t.state==='attended'&&data.now>=x.end){
        if(t.responded||x.archived)body+=note(t.responded?'反馈已提交，谢谢你。':'活动已归档。');
        else body+=fold('匿名反馈与后测',form('respond',select('score','满意度',[['5','5 分 · 很满意'],'4','3','2','1'])+
          area('gain','收获（选填）')+area('improve','建议（选填）')+(x.post?area('answer',x.post):'')+
          note('请勿填写可识别信息。反馈不附带报名编号，少人数活动中的细节仍可能被辨认。')+
          (group(x)?'<label class="care-share"><input type="checkbox" name="share">允许将本次文字反馈用于远程模型复盘（可选）</label>':''),'提交匿名反馈',t.id));
      }
    }
    if(!t || (t.state==='cancelled' && x.status==='published' && x.start>data.now)){
      body+=pill('剩余 '+x.left+' / '+x.capacity);
      if(!staff&&!campus.guest&&(group(x)||x.left)){
        const label=x.kind==='closed'?'提交筛选申请':!x.left?'加入候补':group(x)?'确认报名':'确认预约';
        body+=fold(group(x)?'我要报名':'预约此时段',form('join',
          (x.pre?area('answer',x.pre+'（前测，带领老师可见）'):'')+note('提交后生成站内编号。预约记录独立于个人档案，不与学校预约系统自动同步。'),label,x.id));
      }
    }
    return card(title(x),body);
  }
  function studentPage(screen){
    if(screen==='feedback'&&campus.guestOnly)return note('此游客入口与管理服务独立，暂不接收反馈。请在正式服务中提交。');
    if(screen==='feedback')return card('匿名提交',note('不附账号、对话或个人档案。请勿填写姓名、学号或联系方式。')+
      form('note',select('kind','反馈类型',['功能建议','问题反馈'])+area('content','想告诉我们的事','','required maxlength="500"'),'提交反馈'));
    if(['psychoEducation','relaxAudio'].includes(screen)){
      return data.resources.filter(x=>x.kind===(screen==='relaxAudio'?'音乐':'文章')).map(x=>
        fold(x.title,x.kind==='文章'?note(x.content):`<a target="_blank" rel="noopener noreferrer"${attr('href',x.content)}>前往音乐页面 ↗</a>`)).join('');
    }
    const groups=screen==='groups';
    const items=data.items.filter(x=>group(x)===groups&&(x.status==='published'||(!staff&&x.tickets.length)));
    const mine=items.filter(x=>x.tickets.length&&!staff);
    const available=items.filter(x=>x.start>data.now&&(staff||!x.tickets.length));
    return (campus.guest?note('游客可浏览。请使用正式账号报名或预约。'):'')+
      (mine.length?'<h3>我的报名与反馈</h3>'+mine.map(studentItem).join(''):'')+
      row(`<h3>${groups?'近期团辅':'站内咨询时段'}</h3>`+btn('refresh','刷新'))+
      list(available,studentItem)+(groups?'':'<h3>校方咨询师名录与参考排班</h3>');
  }
  async function send(action,fields={}){
    const res=await fetch('/api/care',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...fields,action})});
    const result=await res.json();
    if(!res.ok)throw Error(result.detail||'操作失败，请刷新后重试。');
    return result;
  }
  function visit(page){
    if(labels[page]&&campus.careRole)send('visit',{page}).catch(()=>{});
  }
  function mount(){
    const screen=state.screen;
    if(last!==screen){visit(screen);last=screen;draft=report=null;insight=''}
    const root=host=app.querySelector('#care');
    if(!root)return;
    let busy=false;
    const valid=()=>host===root&&root.isConnected&&!state.controller.signal.aborted;
    const message=(text,error=false)=>{
      const out=root.querySelector('[role=status]');
      out.textContent=text;
      out.classList.toggle('error',error);
      if(text)out.scrollIntoView({block:'nearest'});
    };
    function paint(msg=''){
      root.innerHTML='<p role="status"></p>'+(screen==='careDesk'?work():studentPage(screen));
      if(screen==='careDesk')root.insertAdjacentHTML('afterbegin','<div class="care-tools">'+btn('refresh','刷新')+'</div>');
      message(msg);
    }
    async function run(op,fields={}){
      if(busy||!valid())return;
      busy=true;
      root.setAttribute('aria-busy','true');
      const buttons=[...root.querySelectorAll('button:enabled')];
      buttons.forEach(x=>x.disabled=true);
      try{
        const result=await send(op,fields);
        if(!valid())return;
        if(op==='parse')draft={...result.draft,text:fields.text,ai:result.ai};
        else if(op==='review')report={...result.draft,id:fields.id,ai:result.ai};
        else if(op==='analyse')insight=(result.ai?'AI 分析 · ':'本地统计 · ')+result.draft.analysis;
        else{data=result;draft=report=null;insight=''}
        paint(op==='view'?'':result.draft?'草稿已生成，请核对。':op==='note'?'已收到你的反馈，谢谢。':'操作成功，列表已更新。');
        if(op==='review')root.querySelector('[data-op=archive]')?.scrollIntoView({block:'start'});
        if(op==='parse')root.querySelector('[data-op=submit]')?.scrollIntoView({block:'center'});
      }catch(err){
        if(valid()){
          message(err.message||'暂时无法连接，请稍后重试。',true);
          if(!root.querySelector('button'))root.insertAdjacentHTML('beforeend',btn('refresh','重新加载'));
        }
      }finally{
        busy=false;
        buttons.forEach(x=>x.disabled=false);
        root.removeAttribute('aria-busy');
      }
    }
    root.onclick=ev=>{
      const button=ev.target.closest('[data-care]');
      if(!button||busy)return;
      const {care:op,key:id}=button.dataset;
      if(op==='next'||op==='prev'){offset+=op==='next'?1:-1;paint();return}
      if(op==='refresh'){run('view');return}
      if(['remove','cancel','unpublish','decline','attend'].includes(op)&&!confirm('确认执行「'+button.textContent+'」？'))return;
      if(op==='approve')run('decide',{id,approve:true});
      else run(op,{id});
    };
    root.onsubmit=ev=>{
      ev.preventDefault();ev.stopPropagation();
      const el=ev.target,values=new FormData(el);
      const fields={...Object.fromEntries(values),id:el.dataset.key};
      let op=el.dataset.op;
      if(op==='week')fields.starts=values.getAll('starts');
      if(op==='reject'){op='decide';fields.approve=false}
      if(op==='archive')fields.counts=report.counts;
      if(op==='respond'){fields.share=values.has('share');fields.score=Number(fields.score)}
      if(fields.capacity)fields.capacity=Number(fields.capacity);
      run(op,fields);
    };
    run('view');
  }
  visit('visit');
  return {mount,visit,pages,selectPage,heading:()=>pages[tab],slot:()=>'<div class="care" id="care"><p role="status">正在加载…</p></div>'};
}
