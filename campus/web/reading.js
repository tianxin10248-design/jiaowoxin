'use strict';
function createReading({app,state:s,button:b,go,icon,visuals}){
  const sources=[
    "https://www.nimh.nih.gov/health/topics/caring-for-your-mental-health",
    "https://www.nimh.nih.gov/health/publications/so-stressed-out-fact-sheet",
    "https://www.nhs.uk/every-mind-matters/mental-wellbeing-tips/self-help-cbt-techniques/tackling-your-to-do-list/",
    "https://www.nhs.uk/every-mind-matters/mental-wellbeing-tips/self-help-cbt-techniques/tackling-your-worries/",
    "https://www.nhs.uk/every-mind-matters/lifes-challenges/maintaining-healthy-relationships-and-mental-wellbeing/",
    "https://www.who.int/news-room/questions-and-answers/item/stress",
    "https://www.nhs.uk/every-mind-matters/mental-health-issues/sleep/",
    "https://www.nimh.nih.gov/health/publications/depression"
];
  // Original campus scenarios and exercises, with further reading at the end of each article.
  const articles=[
    ['作息','熄灯之后，大脑还在赶进度',6,'用一个可重复的收尾动作，把学习和休息分开。',
      '给明天留一个起点','寝室熄灯后，刚才那道没算完的题还在脑子里转。试着在合上电脑前，把问题和明早要试的第一步写在同一张纸上。比如“第三步符号有疑问，明天先查讲义第七页”。',
      '从起床时间开始','挑一个多数日子都能做到的起床时间，周末也尽量接近。睡前留一点安静的空当，调暗灯光，放下手机。可以先试一周，看看白天的精神如何。如果睡眠问题持续干扰生活，可以向医生咨询。'],
    ['学习','考试前，把紧张放回日程里',1,'先识别自己的压力信号，再给复习留出休息的间隔。',
      '紧张在提醒你什么','临近考试，读了几遍还是记不住，肩膀也不自觉地绷起来。停下来写两行，刚刚发生了什么，身体有什么感觉。记下它们，能帮你看见哪些场景让压力升高。',
      '为这一晚做减法','选一组错题，写下今晚最想弄懂的一个问题。做完后离开书桌走一圈，给睡觉留足时间。若考试结束后焦虑依旧频繁打断日常生活，值得和咨询师谈谈。'],
    ['学习','迟迟没开工，先试五分钟',2,'把任务缩小到能立刻做出的一个动作。',
      '找到最难跨出的那一步','“写完综述”里藏着许多决定，要选范围、找论文、整理观点。现在只打开一篇摘要，圈出它回答的问题，给自己五分钟。计时结束再决定要不要继续。',
      '留意什么条件更适合你','试着换一个时间或地点。有人早上更容易读论文，有人坐在有同伴的图书馆更能集中。记下这次哪些条件帮了忙，也给今天安排一件喜欢的小事。'],
    ['关系','开组会，怎样说清卡住的地方',4,'让对方听到具体困难，也给彼此一个核对理解的机会。',
      '把进展和请求写在一起','担心被问进度时，可以提前准备三句。“基线结果已经复现。新数据上波动很大。我想确认，下一步优先查数据还是调参数？”具体的问句有助于把讨论落到当下的选择上。',
      '散会前再确认一次','听完建议后，用自己的话复述一遍，“我理解这周先检查数据，下次带两组结果来，对吗？”如果一时组织不好语言，也可以会后用简短文字核对。'],
    ['情绪','低落持续了一阵，何时寻求帮助',7,'留意变化持续了多久，以及它怎样影响生活。',
      '看见和平时不同的地方','以前喜欢的活动突然提不起兴致，上课也很难集中，睡眠和食欲可能跟着变化。一次问卷很难说明全部情况。把这些变化何时开始、哪部分生活受到影响写下来，会让求助时的描述更具体。',
      '不需要等待某个分数','低落或兴趣减退持续两周左右，或已经影响学习、吃饭和照顾自己，建议联系专业人员。任何时候都可以更早求助。若此刻有伤害自己的危险，请尽快让可信任的人陪伴并联系当地紧急服务。'],
    ['关系','室友的作息和我不一样',4,'选一个平静的时刻，谈具体影响和能试行的约定。',
      '先把事实说清楚','半夜的键盘声让你睡不着，白天却又怕提起来伤和气。可以选一个双方都不赶时间的下午，描述最近几晚发生了什么、自己受到了什么影响，再听听室友的时间安排。',
      '给约定一个试用期','例如商量工作日十一点后戴耳机，把通话挪到走廊。过几天主动问问效果。如果反复沟通仍让你不安，可以请辅导员或宿舍管理老师协助。'],
    ['情绪','脑子里总在想“万一”',3,'把能行动的事和暂时无法确定的事分开。',
      '约一段担心的时间','路上突然担心面试失败，先在纸上记一个关键词，给自己约十分钟专门想它。眼前先回到正在做的事，感受脚步和周围的声音。',
      '从担心里找出一个动作','到了约好的时间，读一遍清单。“路线不熟”可以查地图，“结果一定不好”眼下无法验证。给前者安排时间，给后者留一句“现在还不知道”。时间到了，做一件能把注意力带回当下的小事。'],
    ['作息','忙起来，也给日常留几个支点',5,'用规律的小事帮自己找回一点可预期的节奏。',
      '观察被挤掉的日常','赶项目的时候，午饭一再推后，和朋友散步的时间也被取消。试着回想上周，有哪些原本让你舒服的小事悄悄消失了？从里面挑一件最容易恢复的。',
      '和已有的安排连起来','下课后和同学一起吃午饭，或在晚饭后沿操场走一小段。日程变化时允许调整。过几天看看，哪些安排容易坚持，哪些需要别人一起帮忙。'],
    ['关系','很想陪朋友，又有点累了',4,'说出自己能提供的陪伴，也给自己留一点空间。',
      '先问对方需要什么','朋友又在深夜发来长消息，可以先问“你希望我听一听，还是一起想办法？”听完一段后试着复述，让对方有机会纠正你理解错的部分。',
      '把时间边界说出来','“我现在可以陪你聊一刻钟，明天午饭后还能再联系。”把能做到的事情说清楚。如果情况超出你的能力，可以一起寻找专业支持。照顾自己的休息也很重要。'],
    ['学习','一天结束，总觉得做得不够',0,'把已经做过的努力也放进今天的记录。',
      '清单之外也有进展','今天没有写完计划的章节，却排除了一个错误、约好了访谈，还按时吃了晚饭。试着写下其中一件，补一句它需要怎样的耐心或勇气。',
      '为明天排一次顺序','圈出最需要处理的一件事，再写下可以往后放的两件。遇到新的请求时，先看自己的时间再答复。睡前也可以想想，今天谁或什么事让你感到一点支持。']
  ];
  const reducedMotion=matchMedia('(prefers-reduced-motion: reduce)');
  let topic='全部',selected=0,frame,timerId,elapsed=0,start=null,ctx=null,endTimer;
  // Pictograms identify the seven spaces without presenting illustrations as site photos.
  const roomShapes=[
    'M160 25v-9m0 79v9m-35-44h-10m80 0h10m-69-24-7-7m55 55 7 7m-55-7-7 7m55-55 7-7M183 60a23 23 0 1 1-46 0a23 23 0 1 1 46 0',
    'M177 30a33 33 0 1 0 17 48 34 34 0 0 1-17-48ZM193 26v16m-8-8h16',
    'M160 91Q125 63 160 20Q195 63 160 91ZM159 91Q122 91 118 47Q138 52 144 63M161 91Q198 91 202 47Q182 52 176 63',
    'M160 21l9 25 29 2-22 18 7 26-23-15-23 15 7-26-22-18 29-2ZM115 23v14m-7-7h14',
    'M119 80h82l-7 15h-68ZM142 80V40m0 0q12-18 24-8v22q-10-10-24-2M165 80q12-40 26 0',
    'M115 60h14l8-23 13 46 12-56 12 61 10-43 8 15h13',
    'M119 62a41 41 0 0 1 82 0M119 60h13v28h-13zM188 60h13v28h-13zM145 67v-9m10 15V49m10 32V41m10 28V53'
  ];
  function cover(i,room=false){
    const colors=['#7972b5','#cf8756','#518979','#6683af','#9a719d','#c67877','#528998'];
    if(room)return `<div class="v-cover" aria-hidden="true" style="--tone:${colors[i]}"><svg viewBox="0 0 320 120">
      <path d="M0 108Q88 50 173 107T320 70V130H0" opacity=".24"/>
      <circle fill="#fff" opacity=".55" cx="160" cy="60" r="55"/>
      <path d="${roomShapes[i]}" fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/></svg></div>`;
    return `<div class="v-cover" aria-hidden="true" style="--tone:${colors[i%7]}"><svg viewBox="0 0 320 120" preserveAspectRatio="xMidYMid slice">
      <circle cx="${70+(i*67)%190}" cy="50" r="${22+i%3*7}" fill="#fff9dd"/>
      <path d="M0 84 Q80 ${i%2?30:130} 155 74 T320 63V130H0" opacity=".32"/>
      <path d="M0 ${55+5*i} Q85 130 191 77 T340 95V130H0" opacity=".63"/>
      <path d="M0 107 Q105 68 195 105 T335 82V130H0" opacity=".86"/>
      <path d="M157 35q5 0 7 5q3-6 9-7m8-7q4 0 6 4q2-4 7-5" stroke="currentColor" fill="none" stroke-width="2" stroke-linecap="round"/></svg></div>`;
  }
  function page(){
    if(s.screen==='scienceArticle'){
      const [kind,title,ref,lead,h1,p1,h2,p2]=articles[selected];
      const url=sources[ref];
      return `<article class="v-read">${cover(selected)}<small>${kind} · 约 2 分钟</small><h1>${title}</h1><strong>${lead}</strong>
        <h2>${h1}</h2><p>${p1}</p><h2>${h2}</h2><p>${p2}</p>
        <footer>参考资料 · <a target="_blank" rel="noopener noreferrer" href="${url}">${new URL(url).hostname} · ${url.split('/').filter(Boolean).at(-1).replaceAll('-',' ')} ↗</a></footer></article>`;
    }
    const relax=s.screen==='relaxAudio';
    if(!relax&&s.screen!=='psychoEducation')return;
    const tabs=`<div class="v-tabs">${b('心理科普','psychoEducation',{active:!relax})+b('呼吸与放松音频','relaxAudio',{active:relax})}</div>`;
    if(!relax)return tabs+`<div class="v-tags">${['全部',...new Set(articles.map(a=>a[0]))].map(t=>b(t,'topic',{id:t,active:t===topic})).join('')}</div>
      <div class="v-grid">${articles.map(([kind,title,,lead],i)=>topic==='全部'||topic===kind?b(cover(i)+`<small>${kind}</small><strong>${title}</strong><span>${lead}</span>`,'read',{id:String(i)}):'').join('')}</div>`;
    return tabs+`<div class="v-two"><section class="v-card breath"><h2>4-7-8 呼吸</h2>
      <div class="v-orbit" data-stage="ready" data-visual="${visuals.current()}">${visuals.graphic('breath')}<div><strong id="phase" aria-live="polite">准备</strong><span id="seconds" role="timer">4 秒</span></div></div>
      ${visuals.picker()}
      <p>吸气 4 秒 · 屏息 7 秒 · 呼气 8 秒</p>
      <div class="row">${b('开始','breathe',{primary:true})+b('重置','restart')}</div><small>保持舒适，如有不适可随时停下，自然呼吸。</small></section>
      <section class="v-card sounds"><h2>${icon('audio')} 自然音景</h2><p>每段 30 分钟，可与呼吸引导同时播放。</p>
      ${['轻柔白噪音','雨落窗边','远岸潮汐','林间低风','晚安和弦'].map((name,i)=>b(name,'sound',{id:String(i),active:false})).join('')}
      <label>音量<input type="range" id="volume" min="0" max="100" value="22"></label><small role="status" id="soundStatus"></small></section></div>`;
  }
  function cancelTick(){
    cancelAnimationFrame(frame);
    clearTimeout(timerId);
  }
  function tick(){
    const t=((elapsed+(start===null?0:performance.now()-start))/1000)%19;
    const orbit=app.querySelector('.v-orbit');
    if(!orbit)return;
    const stage=start===null && elapsed===0?'ready':t<4?'inhale':t<11?'hold':'exhale';
    if(orbit.dataset.stage!==stage){
      orbit.dataset.stage=stage;
      orbit.querySelector('#phase').textContent={ready:'准备',inhale:'吸气',hold:'屏息',exhale:'呼气'}[stage];
    }
    const timer=orbit.querySelector('#seconds'),seconds=Math.ceil((t<4?4:t<11?11:19)-t)+' 秒';
    if(timer.textContent!==seconds)timer.textContent=seconds;
    const progress=t<4?t/4:t<11?1:(19-t)/8;
    const open=(1-Math.cos(Math.PI*progress))/2;
    orbit.style.setProperty('--progress',open);
    if(start===null)return;
    // Static phases only need a refresh at the next countdown boundary.
    if(reducedMotion.matches||stage==='hold'){
      timerId=setTimeout(tick,Math.ceil((Math.floor(t)+1-t)*1000));
    }else frame=requestAnimationFrame(tick);
  }
  function silence(){
    clearTimeout(endTimer);
    ctx?.close();ctx=null;
    for(const btn of app.querySelectorAll('[data-action=sound]'))btn.setAttribute('aria-pressed','false');
    const status=app.querySelector('#soundStatus');
    if(status)status.textContent='';
  }
  function sound(i,el){
    const playing=el.ariaPressed==='true';
    silence();
    if(playing)return;
    const audio=ctx=new AudioContext(), gain=audio.createGain(),slider=app.querySelector('#volume');
    const level=()=>Number(slider.value)/250;
    gain.gain.value=0;gain.gain.linearRampToValueAtTime(level(),1+audio.currentTime);
    slider.oninput=()=>gain.gain.setTargetAtTime(level(),audio.currentTime,.08);
    gain.connect(audio.destination);
    const wave=(hz,amount,target)=>{
      const osc=audio.createOscillator(),amp=audio.createGain();
      osc.frequency.value=hz;amp.gain.value=amount;
      osc.connect(amp).connect(target);osc.start();
    };
    if(i===4){
      [130.81,196,246.94,293.66,392].forEach((hz,n)=>{
        const amp=audio.createGain();amp.gain.value=.095;
        wave(.046+n*.009,.085,amp.gain);wave(hz,1,amp);amp.connect(gain);
      });
    }else{
      const buffer=audio.createBuffer(1,audio.sampleRate*12,audio.sampleRate);
      const data=buffer.getChannelData(0);
      for(let j=0;j<data.length;j++)data[j]=Math.random()*2-1;
      const src=audio.createBufferSource(),filter=audio.createBiquadFilter();
      src.buffer=buffer;src.loop=true;
      filter.type=i===1?'bandpass':'lowpass';filter.frequency.value=[16000,2400,720,360][i];
      if(i>0)wave([0,.17,.09,.053][i],filter.frequency.value*.55,filter.frequency);
      src.connect(filter).connect(gain);src.start();
    }
    el.ariaPressed='true';
    app.querySelector('#soundStatus').textContent='正在播放 · 再次点按停止';
    endTimer=setTimeout(silence,1800000);
  }
  function stop(){
    cancelTick();start=null;elapsed=0;silence();
    const btn=app.querySelector('[data-action=breathe]');
    if(btn){btn.textContent='开始';tick()}
  }
  function act(action,id,el){
    switch(action){
      case 'topic':topic=id;go('psychoEducation');break;
      case 'read':selected=Number(id);go('scienceArticle');break;
      case 'breathe':
        if(start===null){start=performance.now();el.textContent='暂停';tick()}
        else{elapsed+=performance.now()-start;start=null;cancelTick();el.textContent='继续'}
        break;
      case 'restart':cancelTick();start=null;elapsed=0;tick();app.querySelector('[data-action=breathe]').textContent='开始';break;
      case 'sound':try{sound(Number(id),el)}catch{silence();app.querySelector('#soundStatus').textContent='音频未能开始，请检查浏览器播放权限。'}break;
      default:return false;
    }
    return true;
  }
  return {page,cover,stop,act,mount(){}};
}
