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
  const essayTitle='我们为什么会感到疲惫？从心理学看大学生的心理健康';
  const essay=`<article class="v-read essay">
    <img src="/assets/evening.svg" alt="夕阳落在校园的窗边，一位同学坐在书桌前休息">
    <small>心理健康　/　科普综述　·　阅读约 4 分钟</small><h1>${essayTitle}</h1>
    <p>晚自习结束，你合上电脑，回想今天，好像也没做多少事情。可走到寝室门口，连和室友聊两句的力气都没有了。躺下来，脑子里还转着明天要交的作业。</p>
    <p>有时，累来自一件没做完的事。有时，累来自一整天都在担心自己落后。看见这种差别，或许能帮我们找到更合适的休息方式。</p>
    <h2>01　心理健康意味着什么？</h2>
    <p>很多人习惯用「有没有心理疾病」来判断一个人是否心理健康。我们还可以留意更具体的事。最近遇到压力时，能找到办法缓一缓吗？有可以放心说话的人吗？还能享受原本喜欢的事情吗？</p>
    <p>心理状态良好的人也会经历焦虑、悲伤、愤怒和失落。适当的紧张有时提醒我们关注重要的事情，悲伤也可能让我们看见，自己多么珍惜一段关系。</p>
    <strong>允许情绪存在，是认识自己的开始。</strong>
    <h2>02　哪些因素在影响我们？</h2>
    <p>Campbell 等人在 2022 年发表了一篇系统综述，纳入了 31 项有关英国高校学生的研究。个人经历、人际关系和社会支持都与学生的心理健康有关。多数研究只观察了特定时间点，无法据此断定某个人疲惫的原因。</p>
    <h3>学业压力与自我评价</h3>
    <p>室友拿到了实习，朋友圈里有人刚发了论文。你拿自己的整整一天，去和别人精心挑选的几分钟比较。再看手里刚被退回的报告，很容易把「这一段没写清楚」想成「我什么都做不好」。</p>
    <p>试着把这两句话写下来。哪一句能让你知道下一步可以做什么？也许你只需要找助教确认一个概念，或者请同学帮你读一下开头。</p>
    <h3>孤独感与归属感</h3>
    <p>一天里回复了几十条消息，晚上仍然可能感到孤独。上面的综述发现，社会支持和归属感与较好的心理状态相关。有时候，我们需要的只是一个可以安心说「今天过得有点难」的地方。</p>
    <h3>压力持续时，身体也会有反应</h3>
    <p>赶进度时，有人睡不着，有人容易烦躁，也有人反复读同一页书却很难集中注意力。疲惫也可能有身体方面的原因。如果持续不缓解，或伴随身体不适，可以向医生咨询。</p>
    <h2>03　我需要更多支持吗？</h2>
    <ul><li><b>持续时间</b>　最近有多少天都这样？休息以后有变化吗？</li>
    <li><b>情绪强度</b>　有没有一些时刻，已经很难独自承受？</li>
    <li><b>生活影响</b>　学习、睡眠、饮食或与人相处受到影响了吗？</li></ul>
    <p>如果困扰持续存在，或已经明显影响生活，可以考虑寻求专业支持。心理测评可以帮助你观察变化，不能代替专业诊断。</p>
    <h2>04　今晚，从一件小事开始</h2>
    <h3>给今天留下一句话</h3>
    <p>「今天开完组会，我有点紧绷。回寝室的路上，和朋友一起走了一段，轻松了些。」不用每次都分析原因。积累一段时间后，可以看看哪些感受反复出现，什么时刻让你觉得自在。</p>
    <h3>给自己一段真正的休息</h3>
    <p>列出明早要做的第一件事，就先把清单合上。到楼下散散步，听一首完整的曲子，或者只是靠在椅背上，看看窗外的天色。</p>
    <h3>让别人知道你需要什么</h3>
    <p>想找人说话时，可以把请求说得很小、很具体。「你今晚方便陪我走十分钟吗？我想把最近的事讲一讲，先听听就好。」也可以在心理咨询中讨论学业压力、人际困扰和未来选择。</p>
    <strong>你不必等到情况非常严重，才有资格寻求帮助。</strong>
    <p>在关注自己走了多远的同时，也请记得关心一下，走到这里的自己，最近过得怎么样。</p>
    <footer><h3>参考文献与延伸阅读</h3>
    <a target="_blank" rel="noreferrer" href="https://doi.org/10.1186/s12889-022-13943-x">Campbell et al. (2022). Factors that influence mental health of university and college students in the UK. BMC Public Health, 22, 1778 ↗</a>
    <a target="_blank" rel="noreferrer" href="${sources[1]}">NIMH · I’m So Stressed Out! Fact Sheet ↗</a>
    <a target="_blank" rel="noreferrer" href="${sources[0]}">NIMH · Caring for Your Mental Health ↗</a>
    <small>本文仅供自我了解和学习参考。</small></footer></article>`;
  const player=`<section class="lake"><small>原创钢琴　/　01:36</small><h2>湖边的晚风</h2>
    <audio preload="metadata" id="piano" src="/assets/lake.mp3"></audio>
    <div class="lake-controls"><button id="pianoPlay" type="button">播放</button>
    <label>音量 <input type="range" min="0" max="100" value="48" id="pianoVolume"></label>
    <button type="button" aria-pressed="false" id="pianoLoop">循环</button></div>
    <progress id="pianoProgress" max="96" value="0" aria-label="播放进度"></progress>
    <small id="pianoStatus" role="status"></small></section>
    <small class="credit">采样与混音 · <a href="https://github.com/sfzinstruments/SalamanderGrandPiano" target="_blank" rel="noreferrer">Alexander Holm · Salamander Grand Piano</a>（<a href="https://creativecommons.org/licenses/by/3.0/" target="_blank" rel="noreferrer">CC BY 3.0</a>）</small>`;
  function mount(){
    const piano=app.querySelector('#piano');
    if(!piano)return;
    const play=app.querySelector('#pianoPlay'),loop=app.querySelector('#pianoLoop'),volume=app.querySelector('#pianoVolume');
    const adjust=()=>{piano.volume=volume.valueAsNumber/100};
    volume.oninput=adjust;adjust();
    play.onclick=async()=>{
      if(!piano.paused){piano.pause();return}
      silence();
      try{await piano.play()}catch{if(piano.isConnected)app.querySelector('#pianoStatus').textContent='请检查浏览器的音频权限。'}
    };
    piano.onplay=()=>play.textContent='暂停';
    piano.onpause=()=>play.textContent=piano.ended?'播放':'继续';
    piano.ontimeupdate=()=>{if(piano.isConnected)app.querySelector('#pianoProgress').value=piano.currentTime};
    loop.onclick=()=>{piano.loop=!piano.loop;loop.setAttribute('aria-pressed',String(piano.loop))};
  }
  function page(){
    if(s.screen==='scienceArticle'){
      if(selected===-1)return essay;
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
      ${topic==='全部'?b('<img src="/assets/evening.svg" alt=""><span><small>心理健康 · 本期精选 · 4 分钟</small><strong>'+essayTitle+'</strong>读一读 ↗</span>','featured'):''}
      <div class="v-grid">${articles.map(([kind,title,,lead],i)=>topic==='全部'||topic===kind?b(cover(i)+`<small>${kind}</small><strong>${title}</strong><span>${lead}</span>`,'read',{id:String(i)}):'').join('')}</div>`;
    return tabs+player+`<div class="v-two"><section class="v-card breath"><h2>4-7-8 呼吸</h2>
      <div class="v-orbit" data-stage="ready" data-visual="${visuals.current()}">${visuals.graphic('breath')}<div><strong id="phase" aria-live="polite">准备</strong><span id="seconds" role="timer">4 秒</span></div></div>
      ${visuals.picker()}
      <p>吸气 4 秒 · 屏息 7 秒 · 呼气 8 秒</p>
      <div class="row">${b('开始','breathe',{primary:true})+b('重置','restart')}</div><small>保持舒适，如有不适可随时停下，自然呼吸。</small></section>
      <section class="v-card sounds"><h2>${icon('audio')} 自然音景</h2><p>每段 30 分钟，可与呼吸引导同时播放。</p>
      ${['轻柔白噪音','雨落窗边','远岸潮汐','林间低风'].map((name,i)=>b(name,'sound',{id:String(i),active:false})).join('')}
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
    app.querySelector('#piano')?.pause();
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
    {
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
    app.querySelector('#piano')?.pause();
    cancelTick();start=null;elapsed=0;silence();
    const btn=app.querySelector('[data-action=breathe]');
    if(btn){btn.textContent='开始';tick()}
  }
  function act(action,id,el){
    switch(action){
      case 'topic':topic=id;go('psychoEducation');break;
      case 'featured':selected=-1;go('scienceArticle');break;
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
  return {page,cover,stop,act,mount};
}
