'use strict';
function createWellbeing(api){
  const {app,state:s,campus,esc,icon,button:b,go,modal,render,chatId,updateRecord,changeProfile,
    localDay,profileTime,questionnaires,assessmentScore,assessmentResult,post,notice,empty,visuals}=api;
  const device=campus.device,local=device.extras;
  const levels=['','非常不愉快','不愉快','略有不适','平静中性','略有愉悦','愉快','非常愉快'];
  const words=[
    '绝望 痛苦 无助 恐惧 透支 崩溃 孤独 自责 委屈 麻木',
    '焦虑 紧绷 透支 委屈 自责 孤独 挫败 迷茫 烦躁 难过',
    '担心 疲惫 纠结 失落 不安 无聊 迷茫 紧张 烦躁 遗憾',
    '平静 淡然 放空 专注 犹豫 若有所思 好奇 无感',
    '轻松 满足 好奇 期待 舒适 安心 松弛 欣慰 被理解 有动力',
    '安心 开心 充实 感激 自信 有成就感 被支持 松弛 充满希望 喜悦',
    '幸福 欢欣 兴奋 感动 自豪 开心 感激 充满希望 有成就感 被支持'
  ];
  const tags='考试测验 论文实验 答辩展示 赶DDL 拖延卡住 熬夜睡不好 精力不错 运动放松 独处充电 导学沟通 宿舍同伴 亲密关系 升学求职 家庭';
  const level=x=>x.level||[0,1,3,4,5,7][x.mood];
  const describe=x=>[x.mode==='day'?'今日整体':'此刻感受',levels[level(x)],...x.emotions,...x.tags,x.custom].filter(Boolean).join(' · ');
  const photo=x=>local.photos[x.uid]?`<img src="${esc(local.photos[x.uid])}" alt="这次记录的配图">`:'';
  let last='',message='',filter='both',report=null,request=null;
  function warm(rows,inReport=false){
    const choices=rows.filter(x=>x.happyMoment||local.photos[x.uid]);
    const others=choices.filter(x=>x.uid!==last);
    const pick=others[Math.floor(Math.random()*others.length)]||choices[0];
    last=pick?.uid;
    return `<h2>${inReport?'值得记住的瞬间':'温暖回顾'}</h2>${pick?`<small>${profileTime(pick.savedAt)}</small>${photo(pick)}
      <p>${esc(pick.happyMoment)}</p>${choices.length>1?b(inReport?'换一个瞬间':'换一条','another'):''}`:
      '<p>把让你微笑的一件小事留在这里，以后再来看看。</p>'}`;
  }
  const chips=(key,list)=>list.split(' ').map(word=>`<label><input type="checkbox" name="${key}" value="${word}">${word}</label>`).join('');
  function checkin(){
    return `${message?notice(message):''}<div class="v-two"><form id="moment" class="v-card" autocomplete="off">
      <div class="v-tabs"><label><input type="radio" name="mode" value="now" checked>此刻感受</label><label><input type="radio" name="mode" value="day">今日整体</label></div>
      <div class="feel" data-level="4" data-visual="${visuals.current()}">${visuals.graphic('mood')}
      <output for="level">${levels[4]}</output>
      <input type="range" min="1" max="7" step="1" value="4" name="level" id="level" aria-label="感受程度" aria-valuetext="${levels[4]}">
      <div><small>非常不愉快</small><small>非常愉快</small></div></div>
      ${visuals.picker()}
      <fieldset data-limit="2"><legend>哪些词最贴切？ <small>最多两项</small></legend><div class="v-tags" id="feelings">${chips('emotions',words[3])}</div><small role="status"></small></fieldset>
      <fieldset><legend>和什么有关？</legend><div class="v-tags">${chips('tags',tags)}
      <label><input type="checkbox" id="customToggle">＋ 自定义</label></div>
      <input type="text" name="custom" aria-label="自定义事件" hidden disabled maxlength="32" placeholder="写一个自己的事件标签"></fieldset>
      <label>记一件开心或感恩的事<textarea name="happyMoment" rows="2" maxlength="120" placeholder="比如，回宿舍时刚好看到了晚霞"></textarea></label>
      <label class="v-file">${icon('plus')} 添加图片<input type="file" accept="image/png,image/jpeg,image/webp" id="picture"></label>
      <div id="preview"></div><label>随记 <small>选填</small><textarea name="note" rows="2" maxlength="500"></textarea></label>
      <p role="alert"></p><button type="submit" class="primary">完成打卡</button></form>
      <aside><div class="v-card warmth">${warm(s.checkins)}</div>
        <section class="v-card"><h2>打卡记录</h2>${s.checkins.map(x=>`<details><summary>${profileTime(x.savedAt)} · ${levels[level(x)]}</summary>
        <p>${esc(describe(x))}</p><p>${esc(x.happyMoment)}</p>${photo(x)}<p>${esc(x.note)}</p>${b('删除','removeEntry',{id:x.uid})}</details>`).join('')||empty('从这一次开始记录')}</section></aside></div>`;
  }
  async function compress(file){
    if(!/^image\/(jpeg|png|webp)$/.test(file.type)||file.size>15*1024*1024)throw Error();
    const img=await createImageBitmap(file);
    const canvas=document.createElement('canvas'),scale=Math.min(1,800/Math.max(img.width,img.height));
    canvas.width=Math.max(1,Math.round(img.width*scale));canvas.height=Math.max(1,Math.round(img.height*scale));
    const ctx=canvas.getContext('2d');
    ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.drawImage(img,0,0,canvas.width,canvas.height);img.close();
    return canvas.toDataURL('image/jpeg',.7);
  }
  function wireCheckin(f){
    const slider=f.querySelector('#level'),area=f.querySelector('.feel'),input=f.querySelector('#picture');
    const alert=f.querySelector('[role=alert]'),preview=f.querySelector('#preview'),done=f.querySelector('[type=submit]');
    let image='',version=0;
    slider.oninput=()=>{
      const n=+slider.value;
      slider.setAttribute('aria-valuetext',levels[n]);area.querySelector('output').textContent=levels[n];
      area.dataset.level=slider.value;
      f.querySelector('#feelings').innerHTML=chips('emotions',words[n-1]);
    };
    f.querySelector('#customToggle').onchange=e=>{
      const field=f.elements.custom;
      field.hidden=field.disabled=!e.target.checked;field.required=!field.hidden;
      if(!field.hidden)field.focus();
    };
    input.onchange=async()=>{
      const token=++version,file=input.files[0];
      image='';preview.replaceChildren();alert.textContent='';
      if(!file)return;
      done.disabled=true;
      try{
        const data=await compress(file);
        if(token!==version||!f.isConnected)return;
        image=data;
        preview.innerHTML=`<img alt="图片预览" src="${data}"><button type="button">移除图片</button>`;
        preview.querySelector('button').onclick=()=>{image='';input.value='';preview.replaceChildren()};
      }catch{input.value='';alert.textContent='请选择 15 MB 以内的 JPEG、PNG 或 WebP 图片。'}
      finally{if(token===version)done.disabled=false}
    };
    f.onsubmit=e=>{
      e.preventDefault();
      if(done.disabled)return;
      const data=new FormData(f),n=Number(data.get('level')),savedAt=Date.now(),uid=chatId();
      const item={uid,savedAt,date:localDay(savedAt),level:n,mood:[0,1,2,2,3,4,5,5][n],mode:data.get('mode'),
        tags:data.getAll('tags'),emotions:data.getAll('emotions'),custom:(data.get('custom')||'').trim(),
        note:data.get('note').trim(),happyMoment:data.get('happyMoment').trim()};
      if(image)local.photos[uid]=image;
      try{updateRecord('checkin',item)}
      catch(err){delete local.photos[uid];alert.textContent=err.message;return}
      message=device.save||!campus.guest?'打卡完成，已自动保存':'打卡完成，已暂存到本页';
      go('checkin');
    };
  }
  // Numeric x coordinates preserve irregular gaps. Shapes and the data table also distinguish series.
  function chart(series,max,steps){
    const points=series.flatMap(x=>x.rows).sort((a,b)=>a[0]-b[0]);
    if(!points.length)return empty('这段时间还没有记录');
    const from=points[0][0],to=points.at(-1)[0];
    const x=t=>from===to?270:44+(t-from)/(to-from)*450,y=v=>189-v/max*165;
    const dates=[...new Set(points.map(([time])=>time))];
    const ticks=dates.filter((t,i)=>i===0||i===dates.length-1||(i===Math.floor(dates.length/2)&&x(t)>150&&x(t)<390));
    const labels=t=>localDay(from)===localDay(to)&&from!==to?profileTime(t).slice(-5):localDay(t).slice(5);
    const sameTime=from===to&&series.length===2&&series.every(d=>d.rows.length);
    const pointX=(t,i)=>x(t)+(sameTime?(i?7:-7):0);
    return `<div class="legend">${series.map(({name,color},i)=>`<span><b style="color:${color}">${i?'◆':'●'}</b> ${name}</span>`).join('')}</div>
    <svg class="v-chart" viewBox="0 0 540 230" role="img" aria-label="变化趋势，详细分值见下方数据">
      ${steps.map(v=>`<path d="M40 ${y(v)} H505" stroke="currentColor" stroke-opacity=".19" stroke-dasharray="4 5"/><text x="7" y="${y(v)+5}">${v}</text>`).join('')}
      ${ticks.map(t=>`<text text-anchor="middle" x="${x(t)}" y="220">${labels(t)}</text>`).join('')}
      ${series.map(({rows,color},i)=>`<polyline fill="none" stroke="${color}" stroke-width="3.5" stroke-linejoin="round" points="${rows.map(([t,v])=>x(t)+','+y(v)).join(' ')}"/>
      ${rows.map(([t,v])=>`<rect x="-5" y="-5" width="10" height="10" rx="${i?1:5}" transform="translate(${pointX(t,i)} ${y(v)}) rotate(${i*45})" fill="${color}" stroke="var(--white)"><title>${profileTime(t)} · ${v}</title></rect>`).join('')}`).join('')}</svg>
      <details><summary>查看趋势数据</summary>${series.map(d=>d.rows.map(([t,v])=>`<p>${profileTime(t)} · ${d.name} · ${v}</p>`).join('')).join('')}</details>`;
  }
  function scores(){
    const items=s.assessmentHistory;
    const series=[['gad7','焦虑 GAD-7','#167e77'],['phq9','抑郁 PHQ-9','#9365c8']];
    const graph=series.filter(([id])=>filter==='both'||filter===id).map(([id,name,color])=>({name,color,
      rows:items.filter(x=>x.id===id).map(x=>[x.savedAt,x.totals[0]]).sort((a,b)=>a[0]-b[0])}));
    const big=items.find(x=>x.id==='ipip50');
    const history=list=>list.map(r=>`<details><summary>${esc(questionnaires[r.id].title)} · ${profileTime(r.savedAt)}</summary>
      ${assessmentResult(r)}${b('删除结果','removeEntry',{id:r.uid})}</details>`).join('');
    return `<div class="v-card"><h2>自评趋势</h2><div class="v-tabs">${[['both','综合对比'],...series].map(([id,name])=>b(name,'series',{id,active:id===filter})).join('')}</div>
      ${chart(graph,filter==='gad7'?21:27,filter==='gad7'?[0,5,10,15,21]:[0,5,10,15,20,27])}
      <small>自评分数仅作自我观察，不作诊断</small>
      ${history(items.filter(r=>['gad7','phq9'].includes(r.id)&&['both',r.id].includes(filter)))}</div>
      <div class="v-card"><h2>大五人格 · IPIP-50</h2>${big?questionnaires.ipip50.dimensions.map((d,i)=>`<label class="v-bar">${esc(d)}<progress value="${big.totals[i]}" max="50"></progress>${big.totals[i]} / 50</label>`).join(''):empty('还没有人格测评记录')}
      ${history(items.filter(r=>r.id==='ipip50'))}</div>
      ${history(items.filter(r=>!['gad7','phq9','ipip50'].includes(r.id)))}`;
  }
  const kinds={mood:'打卡状态与情境',moment:'开心或感恩时刻',summary:'今日小结',score:'测评结果'};
  const names={overview:'这段时间的你',pattern:'AI 发现的小规律',growth:'看见自己的成长',next:'下一步可以试试',closing:'写给你的一句话'};
  const dayNumber=t=>Date.parse(localDay(t))/86400000;
  let selectedDay='',month='';
  const onDay=(list,day)=>list.filter(x=>x.savedAt&&localDay(x.savedAt)===day).sort((a,b)=>b.savedAt-a.savedAt);
  function daily(edit){
    const today=localDay(Date.now());
    const entry=edit||onDay(s.archive,today)[0];
    const day=entry?localDay(entry.savedAt):today;
    const canUpdate=!edit&&s.messages.some(x=>x.who==='学生'&&x.sentAt&&localDay(x.sentAt)===day);
    return `<form id="summaryForm" class="v-card daily" data-day="${day}" data-uid="${entry?.uid||''}">
      <small>${day} · 每天一份</small><h2>留给自己的几句话</h2>
      <textarea name="concern" aria-label="小结内容" rows="9" maxlength="1800" required placeholder="今天，有什么想留下来？">${esc(entry?.text||'')}</textarea>
      <p role="status">${canUpdate?'仅整理当前对话今天的发言，保存前可以自由修改。':entry?'':'今天还没有这段对话的发言，可以先写几句。'}</p>
      <div class="row"><button type="submit" class="primary">保存小结</button>
      ${canUpdate?'<button type="button" id="refreshDay">用本次对话更新</button>':''}
      ${entry?b('删除','removeEntry',{id:entry.uid}):''}</div></form>`;
  }
  function wireDaily(form){
    const {uid,day}=form.dataset, field=form.elements.concern,out=form.querySelector('[role=status]');
    const refresh=form.querySelector('#refreshDay');
    async function generate(){
      const texts=s.messages.filter(x=>x.who==='学生'&&x.sentAt&&localDay(x.sentAt)===day).map(x=>x.text).slice(-16);
      if(!texts.length)return;
      refresh.disabled=true;
      const before=field.value;
      let text='',label='';
      if(campus.model&&campus.modelAvailable&&!s.hotlineNotice){
        out.textContent='正在整理今天的发言…';
        try{
          const answer=await post('/api/daily',{texts},s.controller.signal);
          if(typeof answer.text==='string'&&answer.text.trim()){text=answer.text;label='AI 草稿 · 仅参考本次对话今天的发言，请核对后保存。'}
        }catch{}
      }
      refresh.disabled=false;
      if(!form.isConnected||field.value!==before)return;
      if(!text&&before){out.textContent='暂时无法生成，已保留原文。';return}
      field.value=text||texts.join('\n').slice(-1800);
      out.textContent=label||'本地摘录 · 仅使用你今天在本次对话里的原话。';
    }
    if(refresh){
      refresh.onclick=()=>{if(!field.value||confirm('用本次对话更新草稿？保存后将替换今日小结。'))generate()};
      if(!uid)generate();
    }
    form.onsubmit=ev=>{
      ev.stopPropagation();ev.preventDefault();
      const text=field.value.trim();
      if(!text){out.textContent='请先写下想保留的内容。';return}
      if(!uid&&localDay(Date.now())!==day){out.textContent='日期已变化，请重新打开今日小结。';return}
      const current=s.archive.find(x=>x.uid===uid);
      if(uid&&!current){out.textContent='原小结已删除。';return}
      const savedAt=current?.savedAt||Date.now();
      const item={uid:uid||chatId(),daily:true,savedAt,updatedAt:Date.now(),text,emotions:[],tags:[],suds:null,
        concern:'',impact:'',goal:'',thoughts:'',strengths:'',nextStep:'',editedByUser:true,nextStepHelpful:false,chatId:null,sources:[[],[],[]]};
      try{
        updateRecord('summary',item,!!uid);
        selectedDay=day;month=day.slice(0,7);go('myRecords');
      }catch(err){out.textContent=err.message}
    };
  }
  function moodBoard(){
    const today=localDay(Date.now());
    if(!month)month=today.slice(0,7);
    const start=new Date(month+'-01T12:00:00');
    const n=new Date(start.getFullYear(),start.getMonth()+1,0).getDate();
    let count=0;
    const cells=Array.from({length:n},(_,i)=>{
      const key=month+'-'+String(i+1).padStart(2,'0'), entries=onDay(s.checkins,key);
      const entry=entries.find(x=>x.mode==='day')||entries[0];
      const summary=onDay(s.archive,key).length,score=onDay(s.assessmentHistory,key).length;
      if(entry)count++;
      return `<button data-action="pickDay" data-id="${key}" aria-pressed="${key===selectedDay}" aria-label="${key} ${entry?levels[level(entry)]:''}${summary?' 有小结':''}${score?' 有测评':''}" ${entry?'style="--tint:var(--mood-'+level(entry)+')"':''}>
        <span>${i+1}</span><small>${summary?'●':''}${score?'◆':''}</small></button>`;
    }).join('');
    const checks=s.checkins.filter(x=>dayNumber(Date.now())-dayNumber(x.savedAt)<30&&x.savedAt<=Date.now());
    const tags=new Map();
    for(const x of checks)for(const t of new Set([...x.tags,x.custom].filter(Boolean))){
      if(!tags.has(t))tags.set(t,Array(8).fill(0));
      tags.get(t)[level(x)]++;
    }
    const sum=arr=>arr.reduce((a,b)=>a+b,0);
    const bars=[...tags].sort((a,b)=>sum(b[1])-sum(a[1])).slice(0,3).map(([tag,values])=>{
      const total=sum(values);
      return `<h3>${esc(tag)} · ${total} 次</h3><div class="mood-stack">${values.map((v,i)=>v?`<i style="flex:${v};background:var(--mood-${i})"></i>`:'').join('')}</div>
      <small>${values.map((v,i)=>v?levels[i]+' '+v+' 次（'+Math.round(100*v/total)+'%）':'').filter(Boolean).join(' · ')}</small>`;
    }).join('');
    const detail=selectedDay?[
      ...onDay(s.checkins,selectedDay).map(x=>`<p>${esc(describe(x))}</p><p>${esc([x.note,x.happyMoment].filter(Boolean).join(' · '))}</p>`),
      ...onDay(s.archive,selectedDay).map(x=>`<h3>今日小结</h3><p>${esc(x.text)}</p>${b('编辑','editSummary',{id:x.uid})}`),
      ...onDay(s.assessmentHistory,selectedDay).map(x=>`<p>${esc(questionnaires[x.id].title)} · ${esc(assessmentScore(x))}</p>`)
    ].join(''):'';
    return `<div class="mood-board" data-visual="${visuals.current()}"><section class="v-card"><h2>情绪月历</h2>
      <div class="month-nav">${b('‹','moveMonth',{id:'-1'})}<strong>${month}</strong>${b('›','moveMonth',{id:'1'})+b('今天','pickDay',{id:today})}</div>
      <div class="mood-days">${[...'一二三四五六日'].map(t=>'<small>'+t+'</small>').join('')}${'<i></i>'.repeat((start.getDay()+6)%7)}${cells}</div>
      <small>打卡 ${count} 天　● 小结　◆ 测评</small>
      <div class="mood-key">${levels.slice(1).map((label,i)=>`<small style="--tint:var(--mood-${i+1})">${label}</small>`).join('')}</div>
      ${selectedDay?'<h3>'+selectedDay+'</h3>'+(detail||empty('当天没有记录')):''}</section>
      <section class="v-card"><h2>情境与状态分布</h2><small>近 30 天 · 最常记录的三个情境</small>
      ${checks.length>=3&&bars?bars:empty('近 30 天打卡满 3 次，并至少选过一个情境，就能看到分布。')}</section></div>`;
  }
  function profile(){
    return moodBoard()+`<div class="v-card"><h2>生成我的成长报告</h2>
      <form id="range"><div class="v-tabs">${[7,14,30].map(n=>`<label><input type="radio" name="days" value="${n}" ${n===7?'checked':''}>近 ${n} 天</label>`).join('')}</div>
      <details><summary>参与分析的数据范围</summary>${Object.entries(kinds).map(([key,name])=>`<label class="v-choice"><input type="checkbox" checked name="scope" value="${key}">${name}</label>`).join('')}</details>
      ${campus.reviewAvailable?`<label class="v-choice"><input type="checkbox" name="authorized">我同意将所选类别的文字和分数发送至${esc(campus.modelRecipient||'已配置模型')}生成 AI 报告，不含图片、随记和聊天原文。</label>`:'<small>AI 未开启，可先查看本地回顾。</small>'}
      <button class="primary" type="submit">帮我回顾最近的状态</button><p role="alert"></p></form>
      ${local.reports.map(x=>`<div class="row">${b(profileTime(x.date)+' · '+x.days+' 天'+(x.sections?' AI 报告':'本地回顾'),'openReport',{id:x.uid})+b('删除','removeReport',{id:x.uid})}</div>`).join('')}
      ${campus.reviews.map(x=>`<details><summary>过往回顾 · ${esc(x.start)} 至 ${esc(x.end)}</summary>${x.invalid?'关联记录已更改':(x.parts||[]).map(p=>`<p>${esc(p.text)}</p>`).join('')}</details>`).join('')}</div>
      <section class="v-card"><h2>已保存的小结</h2>${s.archive.map(x=>`<div class="v-summary"><label class="v-choice"><input type="checkbox" name="export" value="${x.uid}">选入导出 · ${profileTime(x.savedAt)}</label>
        <details><summary>${esc(x.text.split('\n')[0].slice(0,40))}</summary><p>${esc(x.text)}</p>
        <div class="row">${b('编辑','editSummary',{id:x.uid})+b('删除','removeEntry',{id:x.uid})}</div></details></div>`).join('')||empty('在对话中整理的小结会出现在这里。')}
        ${s.archive.length?b(icon('backup')+' 导出所选小结','exportSummaries'):''}</section>`;
  }
  function materials(date,days,scope){
    const rows=[];
    function add(x,kind,text){
      const day=dayNumber(date)-dayNumber(x.savedAt);
      if(!scope.includes(kind)||x.savedAt>date||day>=days||day<0)return;
      rows.push({uid:x.uid,stamp:x.updatedAt||x.savedAt,day,kind,text,savedAt:x.savedAt});
    }
    for(const x of s.checkins){
      add(x,'mood',describe(x));
      if(x.happyMoment||local.photos[x.uid])add(x,'moment',x.happyMoment);
    }
    for(const x of s.archive)add(x,'summary',x.text);
    for(const x of s.assessmentHistory)add(x,'score',questionnaires[x.id].title+' · '+assessmentScore(x));
    return rows.sort((a,b)=>b.savedAt-a.savedAt);
  }
  function refsFor(rows){
    return rows.map(({uid,stamp,kind})=>({uid,stamp,kind}));
  }
  function resolve(r){
    const rows=materials(r.date,r.days,r.scope);
    const lookup=new Map(rows.map(x=>[x.kind+x.uid,x]));
    return r.refs.map(ref=>lookup.get(ref.kind+ref.uid)).filter((row,i)=>row&&row.stamp===r.refs[i].stamp);
  }
  function removeStale(){
    const count=local.reports.length+Object.keys(local.photos).length;
    local.reports=local.reports.filter(x=>resolve(x).length===x.refs.length);
    for(const uid of Object.keys(local.photos))if(!s.checkins.some(x=>x.uid===uid))delete local.photos[uid];
    if(count!==local.reports.length+Object.keys(local.photos).length)device.persist();
  }
  async function generate(days,scope,authorized){
    request?.abort();
    const job=request=new AbortController(),date=Date.now(),rows=materials(date,days,scope);
    const r={date,days,scope,uid:chatId(),refs:refsFor(rows),authorized};
    report=r;
    go('report');
    // Keep source indices in the same order locally and on the wire. Never send UIDs or files.
    const send=rows.flatMap((x,index)=>x.text?[{index,row:{day:x.day,kind:x.kind,text:Array.from(x.text).slice(0,600).join('')}}]:[]).slice(0,120);
    r.limited=rows.filter(x=>x.text).length>120||rows.some(x=>Array.from(x.text).length>600);
    if(!send.length||new Set(send.map(x=>x.row.day)).size<2){
      r.reason='记录还不到两天，暂不推断变化规律。可以等另一天有了新记录再回来。';
    }else if(!authorized||!campus.reviewAvailable){
      r.reason='本次仅在本机整理，未发送给 AI。';
    }else{
      try{
        const result=await post('/api/reflection',{days,scope,authorized:true,rows:send.map(x=>x.row)},job.signal);
        if(job.signal.aborted)return;
        const checked={};
        for(const key of Object.keys(names)){
          const part=result.sections[key];
          checked[key]={text:part.text,refs:part.refs.map(i=>send[i].index)};
        }
        r.sections=checked;
      }catch{r.reason='AI 暂时未能生成可靠的报告。以下为本地记录，可以稍后重新生成。'}
    }
    if(job.signal.aborted)return;
    request=null;render();
  }
  const getSamples=(rows,kind)=>s.checkins.filter(x=>rows.some(row=>row.kind===kind&&row.uid===x.uid));
  function reportView(){
    if(request)return '<p role="status">正在整理这段时间的记录…</p>';
    const r=report,rows=resolve(r),moods=getSamples(rows,'mood'),moments=getSamples(rows,'moment');
    const evidence=list=>`<details class="evidence"><summary>查看原始记录</summary>${list.map(x=>`<p>${profileTime(x.savedAt)} · ${kinds[x.kind]}<br>${esc(x.text)}</p>`).join('')}</details>`;
    const section=key=>{
      const part=r.sections?.[key];
      if(!part)return '';
      return `<section><h2>${names[key]}</h2><p>${esc(part.text)}</p>${evidence(part.refs.map(i=>rows[i]))}</section>`;
    };
    const trend=moods.length?chart([{name:'感受程度 · 1 至 7',color:'#217d73',rows:moods.map(x=>[x.savedAt,level(x)]).reverse()}],7,[1,4,7]):'';
    const from=new Date(r.date);from.setDate(from.getDate()-r.days+1);
    return `<article id="report" class="v-card"><small>${localDay(from)} 至 ${localDay(r.date)} · ${r.sections?'AI 成长报告':'本地回顾'}</small>
      ${r.sections?section('overview'):`<h2>这段时间的你</h2><p>${esc(r.reason)}</p>${rows.length?Object.entries(kinds).filter(([k])=>rows.some(x=>x.kind===k)).map(([k,label])=>`<p>${label} · ${rows.filter(x=>x.kind===k).length} 条</p>`).join('')+evidence(rows):empty('这段时间没有符合范围的记录。')}`}
      ${trend?'<section><h2>情绪变化</h2>'+trend+'</section>':''}
      ${section('pattern')+section('growth')}
      ${r.scope.includes('moment')?`<section class="warmth">${warm(moments,true)}</section>`:''}
      ${section('next')+section('closing')}${r.limited&&r.sections?'<p>本次分析使用最近 120 条文字记录，每条最多取前 600 字。</p>':''}
      <small>仅供自我观察，不作诊断。${r.sections?'AI 内容可能有误，可展开核对记录。':''}</small></article>
      <div class="row report-actions">${b('重新生成','regenerate')+(!rows.length?'':(local.reports.some(x=>x.uid===r.uid)?notice(device.save?'已保存':'已暂存'):b('保存报告','keepReport',{primary:true}))+b('导出 PDF','printReport'))}</div>
      ${rows.length?'<small>导出时在打印窗口选择“存储为 PDF”。不包含展开的原始记录。</small>':''}`;
  }
  function page(){
    switch(s.screen){
      case 'checkin':return checkin();
      case 'myAssess':return scores();
      case 'myRecords':return profile();
      case 'report':return reportView();
      default:return empty('请从侧栏选择一个项目');
    }
  }
  function leave(screen){
    if(screen==='report'){request?.abort();report=request=null}
    if(screen==='checkin')message='';
    if(screen==='myAssess')filter='both';
  }
  function mount(){
    const editor=app.querySelector('.daily');if(editor)wireDaily(editor);
    const form=app.querySelector('#moment');
    if(form)wireCheckin(form);
    const range=app.querySelector('#range');
    if(range)range.onsubmit=e=>{
      e.preventDefault();
      const data=new FormData(range),scope=data.getAll('scope');
      if(!scope.length){range.querySelector('[role=alert]').textContent='请选择至少一类记录。';return}
      generate(Number(data.get('days')),scope,data.has('authorized'));
    };
  }
  function act(action,id,el){
    switch(action){
      case 'pickDay':case 'moveMonth':{
        if(action==='pickDay'){selectedDay=id;month=id.slice(0,7)}
        else{const date=new Date(month+'-01T12:00:00');date.setMonth(date.getMonth()+Number(id));month=localDay(+date).slice(0,7);selectedDay=''}
        app.querySelector('.mood-board').outerHTML=moodBoard();break;
      }
      case 'series':filter=id;render();break;
      case 'another':el.closest('.warmth').innerHTML=warm(report?getSamples(resolve(report),'moment'):s.checkins,!!report);break;
      case 'editSummary':s.recordUid=id;go('recordEdit');break;
      case 'removeEntry':{
        const key=['checkins','assessmentHistory','archive'].find(k=>s[k].some(x=>x.uid===id));
        modal('删除这条记录？','<p>关联的配图和本机成长报告也会移除，删除后无法恢复。</p>','确认删除',()=>{
          changeProfile({[key]:s[key].filter(x=>x.uid!==id)});
          removeStale();device.persist();message='';
          if(['summary','recordEdit'].includes(s.screen))s.screen='myRecords';
        });break;
      }
      case 'exportSummaries':{
        const selected=[...app.querySelectorAll('[name=export]:checked')].map(x=>x.value);
        const text=s.archive.filter(x=>selected.includes(x.uid)).map(x=>profileTime(x.savedAt)+'\n'+x.text).join('\n\n');
        if(!text){modal('请选择小结','<p>仅导出勾选的小结。</p>');break}
        const a=document.createElement('a');
        a.download='交我心-对话小结.txt';a.href=URL.createObjectURL(new Blob([text],{type:'text/plain;charset=utf-8'}));
        a.click();setTimeout(()=>URL.revokeObjectURL(a.href),30000);break;
      }
      case 'regenerate':
        if(report.authorized&&!report.reopened)generate(report.days,report.scope,true);
        else if(report.reopened){
          const {days,scope}=report;
          go('myRecords');
          const range=app.querySelector('#range');
          range.elements.days.value=String(days);
          for(const input of range.querySelectorAll('[name=scope]'))input.checked=scope.includes(input.value);
        }
        else generate(report.days,report.scope,false);
        break;
      case 'keepReport':
        if(!local.reports.some(x=>x.uid===report.uid)){
          local.reports.unshift({...report,authorized:false});
          device.persist();
        }
        render();break;
      case 'openReport':{
        const saved=local.reports.find(x=>x.uid===id);
        report={...saved,reopened:true};go('report');break;
      }
      case 'removeReport':
        modal('删除成长报告？','<p>原始记录会保留。</p>','确认删除',()=>{local.reports=local.reports.filter(x=>x.uid!==id);device.persist()});break;
      case 'printReport':window.print();break;
      default:return false;
    }
    return true;
  }
  if(!s.profileError)removeStale();
  return {daily,page,mount,act,leave,removeStale,reset(){request?.abort();report=request=null;message='';last=''}};
}
