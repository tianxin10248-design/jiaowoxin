const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function makeStorage() {
  const data=Object.create(null);
  return Object.defineProperties(data,{
    getItem:{value:k=>data[k]??null},setItem:{value:(k,v)=>{data[k]=v}},
    removeItem:{value:k=>{delete data[k]}}
  });
}

function page(fetch, localStorage=makeStorage()) {
  const html = fs.readFileSync(path.join(__dirname, '心理中心智能体交互原型.html'), 'utf8');
  const elements = new Map();
  const listeners = {};
  const document = {
    querySelector(id) {
      if (!elements.has(id)) elements.set(id, {select(){},addEventListener(){}, replaceChildren(){},showModal(){this.open=true},close(){this.open=false},querySelector(){}});
      return elements.get(id);
    },
    getElementById(){},
    addEventListener(name, handler) { listeners[name] = handler; },
  };
  const context = vm.createContext({document, FormData:class {get(){return elements.get('#historyName')?.value}},
    crypto:require('node:crypto').webcrypto, localStorage, sessionStorage:makeStorage(),
    location:{protocol:'http:'}, window:{scrollTo(){},addEventListener(name,handler){
      const previous=listeners[name];
      listeners[name]=event=>{previous?.(event);handler(event)};
    }},
    AbortController, setTimeout, clearTimeout, TextDecoder, fetch:(url,options)=>url==='/api/status'?new Promise(()=>{}):fetch(url,options)});
  const run = script => vm.runInContext(script, context);
  run(html.split('<script>')[1].split('</script>')[0]);
  const click = (action,id) => listeners.click({target:{closest:()=>({dataset:{action,id}})}});
  click('acceptConsent');
  run('serviceReady=modelReady=true');
  return {run, click, listeners, confirm:()=>run('form.onsubmit({preventDefault(){}})')};
}

function stream(...events) {
  return new Response(events.map(event => JSON.stringify(event)).join('\n'));
}

test('history is temporary by default, saved chats can be renamed, resumed and deleted', async () => {
  const storage=makeStorage(), sent=[];
  const reply=async (url,options)=>{
    sent.push(JSON.parse(options.body).turns);
    return stream({type:'final',result:{reply:'测试回答',facts:[{text:'不保留的小结'}]}});
  };
  const first=page(reply,storage);
  await first.run("sendToModel('第一段')");
  const id=first.run('state.chatId');
  assert.equal(first.run('chatHistory.size'),1);
  assert.equal(page(reply,storage).run('chatHistory.size'),0);
  first.click('chatHistory');
  first.click('saveChat',id);
  await first.confirm();
  first.click('renameChat',id);
  first.run("document.querySelector('#historyName').value='  复习计划  '");
  await first.confirm();
  first.click('newChat');
  await first.run("sendToModel('另一段')");
  assert.doesNotMatch(JSON.stringify(storage),/另一段|不保留的小结/);
  const next=page(reply,storage);
  next.click('chatHistory');
  assert.equal(next.run('chatHistory.size'),1);
  assert.match(next.run('app.innerHTML'),/复习计划/);
  next.click('openChat',id);
  await next.run("sendToModel('继续')");
  assert.deepEqual(sent.at(-1).slice(1).map(m=>m.text),['第一段','测试回答','继续']);
  next.click('chatHistory');
  next.click('deleteChat',id);
  await next.confirm();
  assert.equal(next.run('state.messages.length'),1);
  assert.equal(page(reply,storage).run('chatHistory.size'),0);
});

test('deleting a chat during streaming cancels only that request and cannot resurrect it',async ()=>{
  let finish, signal;
  const storage=makeStorage();
  const {run,click,confirm}=page(async (url,options)=>{
    if(!signal){
      signal=options.signal;
      return stream({type:'final',result:{reply:'已完成'}});
    }
    signal=options.signal;
    return new Promise(resolve=>{finish=resolve});
  },storage);
  run("setConsent(true,true);state.archive.push('单独的小结')");
  await run("sendToModel('已保存')");
  const id=run('state.chatId');
  const pending=run("sendToModel('生成中')");
  assert.equal(Object.keys(storage).length,1);
  assert.doesNotMatch(JSON.stringify(storage),/生成中|单独的小结/);
  click('chatHistory');
  click('deleteChat',id);
  await confirm();
  assert.ok(signal.aborted);
  finish(stream({type:'final',result:{reply:'延迟的回复'}}));
  await pending;
  assert.ok(run('!state.controller.signal.aborted && state.archive.length===1 && state.messages.length===1 && !chatHistory.size'));
  assert.equal(Object.keys(storage).length,0);
});

test('automatic save failure keeps a temporary copy and shows a warning',async ()=>{
  const storage={setItem(){throw new Error('quota')}};
  const {run}=page(async()=>stream({type:'final',result:{reply:'已完成'}}),storage);
  run('setConsent(true,true)');
  await run("sendToModel('临时提问')");
  assert.ok(run("!chatHistory.get(state.chatId).saved && state.messages.at(-1).text==='已完成'"));
  assert.match(run('state.historyError'),/本轮仅在本页保留/);
});

test('withdrawal aborts all three requests and isolates late results after re-consent', async () => {
  const requests = [];
  const {run, click} = page((url, {signal}) => new Promise(resolve => requests.push({url, signal, resolve})));
  run("state.assessmentResult={id:'phq9'};schoolFilters.name='测试';state.archive.push('旧档案')");
  const pending = run("Promise.all([sendToModel('旧提问'),explainAssessment(),querySchoolData()])");
  assert.equal(requests.length, 3);
  click('declineConsent');
  assert.ok(requests.every(r => r.signal.aborted));
  click('acceptConsent');
  for (const {url, resolve} of requests) {
    resolve(url.includes('chat') ? stream({type:'final',result:{reply:'旧回复'}}) :
      Response.json({counselors:[],filters:{name:'旧筛选'},explanations:{phq9:'旧解读'}}));
  }
  await pending;
  assert.ok(run("!schoolLoading && !schoolData && !schoolFilters.name && !aiAssessmentGuides"));
  assert.ok(run("!state.archive.length && !state.assessmentResult && state.messages.length===1 && !state.error"));
});

test('help persists across follow-up until dismissed and suppresses recommendations', async () => {
  const {run, click} = page(async () => stream({type:'final',result:{
    reply:'测试', hotline:false, tool:{kind:'slots'}, guidance:[{kind:'recommend'}]}}));
  await run("sendToModel('我不想活了')");
  await run("sendToModel('然后呢')");
  assert.ok(run("state.hotlineNotice && !state.guidance.length && !state.messages.some(m=>m.schoolConsult)"));
  assert.match(run('app.innerHTML'), /dismissNotice/);
  click('dismissNotice');
  assert.ok(run('!state.hotlineNotice'));
  await run("sendToModel('查看排班')");
  assert.ok(run('state.messages.at(-1).schoolConsult'));
});

test('failed stream removes preview and restores draft', async () => {
  const {run} = page(async () => stream({type:'delta',text:'临时内容'}, {type:'error',error:'重试'}));
  await run("sendToModel('测试输入')");
  assert.ok(run("state.messages.length===1 && !state.streamText && !state.pending && state.draft==='测试输入'"));
  assert.doesNotMatch(run('app.innerHTML'), /临时内容/);
});

test('public guide timeout restores controls and shows fallback', async () => {
  let submit, timeout;
  const button = {};
  const result = {};
  const form = {addEventListener(name, callback){submit=callback;}};
  const elements = {'#result':result, '#ask':form, '#ask .primary':button,'#question':{value:'测试',style:{},addEventListener(){}}, '.chips':{addEventListener(){}}};
  const context = {AbortController, document:{querySelector:id=>elements[id], querySelectorAll:()=>[button]},
    setTimeout(callback){timeout=callback;},clearTimeout(){},
    fetch:(url,{signal})=>new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason)))};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'web/guide.js'),'utf8'), context);
  const pending = submit({preventDefault(){}});
  assert.ok(button.disabled);
  assert.equal(button.textContent,'查询中…');
  timeout();
  await pending;
  assert.equal(button.disabled,false);
  assert.equal(button.textContent,'提问');
  assert.match(result.textContent,/交我办/);
});

test('cleared summary remains editable, saved archive survives', () => {
  const {run} = page();
  for (const n of [1,2,3]) {
    run("state.fields=labels.map((_,i)=>({text:'',edited:i<"+n+"}));state.archive=[{text:'原档案'}]");
    assert.match(run('summary()'), /data-action="edit"/);
    assert.doesNotMatch(run('summary()'), /data-action="save"/);
    assert.equal(run('state.archive[0].text'), '原档案');
  }
});

test('profile upgrades saved summaries and scores only after an explicit save', () => {
  const store=makeStorage();
  const key='jiaowoxin_student_profile_v1';
  store[key]=JSON.stringify({archive:[{text:'实验 <b>笔记</b>',savedAt:'2026/12/05 13:20'}],
    assessmentHistory:[{id:'gad7',counts:[7],totals:[0]}],joined:true,
    roomBooking:{roomId:'letian',time:'周四 15:00'}});
  const old=store[key];
  const {run,click}=page(undefined,store);
  assert.equal(store[key],old);
  assert.equal(run('state.joined'),true);
  assert.equal(run('state.roomBooking.time'),'周四 15:00');
  assert.equal(run('state.assessmentHistory.length'),1);
  assert.match(run('archive()'),/实验 &lt;b&gt;笔记&lt;\/b&gt;/);
  run("updateRecord('checkin',{uid:chatId(),savedAt:Date.now(),mood:5,emotions:[],tags:[],note:'仅本机'})");
  click('declineConsent');
  assert.ok(run('!state.archive.length&&!state.checkins.length&&!state.assessmentHistory.length&&!state.profileRaw&&!state.joined&&!state.roomBooking'));
  click('acceptConsent');
  assert.equal(run("allRecords().length"),3);
  assert.equal(run("state.checkins[0].note"),'仅本机');
  assert.ok(run("state.joined && state.roomBooking.time==='周四 15:00'"));
  assert.equal(JSON.parse(store[key]).schemaVersion,2);
  assert.doesNotMatch(store[key],/messages|chatHistory|answers/);
});

test('campus intentions and V1 entries survive each other, with two different clearing scopes',async()=>{
  const store=makeStorage();
  const a=page(undefined,store);
  const key=a.run('profileStorageKey');
  a.run("updateRecord('checkin',{uid:chatId(),savedAt:Date.now(),mood:4,note:'仅本人回顾'})");
  a.click('join');
  await a.confirm();
  a.run("changeProfile({roomBooking:{roomId:'letian',time:'周四 15:00'}})");
  const b=page(undefined,store);
  assert.ok(b.run("state.joined && state.roomBooking && state.checkins[0].note==='仅本人回顾'"));
  b.click('clearProfile');
  await b.confirm();
  a.listeners.storage({key});
  assert.ok(a.run('state.joined && state.roomBooking && !allRecords().length'));
  assert.doesNotMatch(store[key],/仅本人回顾/);
  a.run("updateRecord('checkin',{uid:chatId(),savedAt:Date.now(),mood:3})");
  a.click('clearLocalProfile');
  await a.confirm();
  b.listeners.storage({key});
  assert.ok(b.run('!state.joined && !state.roomBooking && !allRecords().length'));
  assert.equal(store[key],undefined);
});

test('all five assessment types persist aggregate results without individual answers',()=>{
  const store=makeStorage();
  const {run}=page(undefined,store);
  run(`for(const [id,scale] of Object.entries(questionnaires)){
    const draft={id,answers:scale.items.map(()=>0),difficulty:null};
    updateRecord('assessment',{uid:chatId(),savedAt:Date.now(),...scoreQuestionnaire(draft)});
  }`);
  assert.doesNotMatch(store.jiaowoxin_student_profile_v1,/answers/);
  const reloaded=page(undefined,store);
  assert.equal(reloaded.run('state.assessmentHistory.length'),5);
  assert.match(reloaded.run('assessmentHistory()'),/ORVIS/);
});

test('a stale tab cannot restore a deleted record or overwrite malformed storage',()=>{
  const store=makeStorage();
  const {run}=page(undefined,store);
  const add="updateRecord('checkin',{uid:chatId(),savedAt:Date.now(),mood:3})";
  run(add);
  const second=page(undefined,store);
  second.run("changeProfile({},'records')");
  assert.throws(()=>run(add),/其他页面/);
  assert.equal(store.jiaowoxin_student_profile_v1,undefined);
  store.jiaowoxin_student_profile_v1='{';
  const corrupted=page(undefined,store);
  assert.throws(()=>corrupted.run(add),/无法读取/);
  assert.throws(()=>corrupted.run('changeProfile({joined:true})'),/无法读取/);
  assert.equal(store.jiaowoxin_student_profile_v1,'{');
});

test('summary suggestion appears on the third completed turn only, never on support turns',async()=>{
  const {run,click}=page(async()=>stream({type:'final',result:{reply:'模拟回答'}}));
  for(let i=1;i<=4;i++){
    await run("sendToModel('模拟问题')");
    assert.equal(run('!!summaryPrompt()'),i===3);
    if(i===3){click('skipSummary');assert.equal(run('summaryPrompt()'),'');}
  }
  click('newChat');
  assert.equal(run('summaryPrompt()'),'');
  await run("sendToModel('模拟问题')");
  await run("sendToModel('模拟问题')");
  await run("sendToModel('我不想活了')");
  assert.equal(run('summaryPrompt()'),'');
});

test('memo includes only selected records and last 14 calendar days, with explicit clipping',()=>{
  const {run}=page();
  const rhythm=run(`memoRhythmText([
    {date:'2026-12-18',tags:['十五天前'],mood:1},
    {date:'2026-12-19',tags:['实验'],mood:2,note:'随记'},
    {date:'2027-01-01',tags:['实验','学习'],mood:4},
    {date:'2027-01-01',tags:['学习'],mood:5},
    {date:'2027-01-02',tags:['明天'],mood:1}
  ], new Date(2027,0,1))`);
  assert.match(rhythm,/打卡 2 天/);
  assert.match(rhythm,/12\/19/);
  assert.doesNotMatch(rhythm,/十五天前|明天|随记/);
  assert.equal(run("buildMemo([],[],'','').text"),'');
  const memo=run("buildMemo([{text:'长'.repeat(4500)},{text:'短小结'}],[],'','面谈重点')");
  assert.match(memo.text,/短小结/);
  assert.match(memo.text,/面谈重点/);
  assert.match(memo.message,/节选/);
});

test('campus links distinguish school services from local intentions and past events', () => {
  const {run,click}=page();
  for(const screen of ['features','groupWorkshops','myActivities','library','wellnessRooms','myBookings','schoolDirectory']){
    run("state.screen='"+screen+"';render()");
    const html=run('app.innerHTML');
    assert.doesNotMatch(html,/虚构|演示|模拟|毕业选择工作坊|参考时段|选择此时段|报名成功|预约成功/);
    if(['groupWorkshops','myActivities','library'].includes(screen)){
      assert.match(html,/上海交通大学心理咨询中心.*当期通知报名/s);
      assert.match(html,/写意曼陀罗之觉察情绪.*已结束.*href="https:\/\/mp\.weixin\.qq\.com\/s\/8KNVfuDrtZhoR7Q_5VxSMQ"/s);
    }
    if(['myBookings','schoolDirectory'].includes(screen)){
      assert.match(html,/交我办.*心理咨询.*href="https:\/\/cps\.sjtu\.edu\.cn\/#\/student\/zixun"/s);
    }
    if(screen==='wellnessRooms'){
      assert.match(html,/交我办.*心理中心前台.*sac\.sjtu\.edu\.cn.*不显示实时余量/s);
      assert.equal((html.match(/data-action="bookRoom"/g)||[]).length,7);
    }
  }
  click('join');
  assert.match(run("document.querySelector('#dialogBody').innerHTML"),/仅在当前浏览器保存，不会向学校提交/);
  assert.ok(run('!state.joined'));
});

test('local activity can be withdrawn and room and handoff appear together', async () => {
  const {run, click} = page();
  run("changeProfile({joined:true,roomBooking:{roomId:'letian',time:'周四'}});state.handoff={title:'人工协助意向',status:'pending'}");
  click('myActivities');
  assert.match(run('app.innerHTML'), /未向学校提交/);
  assert.match(run('app.innerHTML'), /leaveWorkshop/);
  assert.match(run('app.innerHTML'),/意向已保存在本机，未向学校提交/);
  click('leaveWorkshop');
  assert.ok(run('dialog.open && state.joined'));
  click('close');
  assert.ok(run('state.joined'));
  click('leaveWorkshop');
  await run('form.onsubmit({preventDefault(){}})');
  assert.ok(run('!state.joined'));
  assert.match(run('personalOverview()'), /乐天.*周四.*人工协助意向/s);
});

test('local handoff and room can be removed independently after confirmation', async () => {
  const {run,click}=page();
  run("changeProfile({roomBooking:{roomId:'letian',time:'周四'}});state.handoff={title:'人工协助意向',status:'pending'}");
  click('myBookings');
  assert.match(run('app.innerHTML'),/仅本页保存.*未向学校提交/);
  assert.doesNotMatch(run('app.innerHTML'),/等待中|办理进度|已接单/);
  for(const action of ['cancelHandoff','cancelRoom']){
    click(action);
    click('close');
    assert.ok(run('state.roomBooking'));
    if(action==='cancelHandoff')assert.ok(run('state.handoff'));
    click(action);
    await run('form.onsubmit({preventDefault(){}})');
    assert.equal(run('state.handoff'),null);
    assert.equal(run('!!state.roomBooking'),action==='cancelHandoff');
  }
});

test('questionnaire language and optional checklists follow the selected instrument', () => {
  const {run}=page();
  const questions=id=>run("startQuestionnaire('"+id+"');questionnairePage()");
  const checklist=questions('onet60');
  assert.match(checklist,/<p lang="en">Read/);
  assert.match(checklist,/type="checkbox"/);
  assert.doesNotMatch(checklist,/required/);
  const ipip=questions('ipip50')+run("Array.from({length:6},(_,i)=>{state.questionnaire.step=i+1;return questionnairePage()}).join('')");
  assert.equal((ipip.match(/<legend>\d+\. <span lang="zh-CN">/g)||[]).length,50);
  assert.equal((ipip.match(/lang="zh-CN">非常不贴切/g)||[]).length,50);
  assert.match(ipip,/我是派对中的灵魂人物。/);
  assert.match(ipip,/我总是充满想法。/);
  assert.doesNotMatch(ipip,/zh-Hant|貼|對|會|覺|總|緒|壓|靈|鬱|難|說|間|責|語|當|們|想像/);
  assert.equal(run("questionnaires.ipip50.dimensions[4]"),'智性／想象力');
  assert.match(questions('orvis'),/lang="en"/);
});

test('explicit saves survive reload and withdrawal, clearing propagates without deleting chat', async () => {
  const storage=makeStorage();
  const {run,click,listeners}=page(undefined,storage);
  run("state.fields=[{text:'已核对的小结'}];state.draft='私人草稿';state.handoff={title:'人工协助意向',status:'pending'}");
  const confirm=()=>run('form.onsubmit({preventDefault(){}})');
  run("updateRecord('summary',{...currentSummary(),uid:chatId(),savedAt:Date.now()})");
  click('join');
  await confirm();
  run("state.assessmentResult=scoreQuestionnaire({id:'gad7',answers:Array(7).fill(1),difficulty:0})");
  click('saveQuestionnaire');
  assert.doesNotMatch(Object.values(storage).join(''),/私人草稿|人工协助意向|answers|messages/);
  const other=page(undefined,storage);
  assert.ok(other.run('state.archive.length===1 && state.joined && state.assessmentHistory[0].totals[0]===7'));
  other.click('declineConsent');
  assert.equal(other.run('state.archive.length'),0);
  other.click('acceptConsent');
  assert.equal(other.run('state.archive.length'),1);
  other.click('clearLocalProfile');
  await other.run('form.onsubmit({preventDefault(){}})');
  listeners.storage({key:run('profileStorageKey')});
  assert.ok(run("!state.joined && !state.archive.length && !state.assessmentHistory.length && state.draft==='私人草稿' && state.handoff"));
  assert.equal(Object.keys(storage).length,0);
});

test('saved chats and local profile records survive independent deletion and cross-tab changes', async () => {
  const storage=makeStorage();
  const reply=async()=>stream({type:'final',result:{reply:'测试回答'}});
  const a=page(reply,storage), b=page(reply,storage);
  a.run("setConsent(true,true);changeProfile({joined:true})");
  await a.run("sendToModel('历史消息')");
  const key=a.run('chatPrefix+state.chatId');
  b.listeners.storage({key});
  b.listeners.storage({key:b.run('profileStorageKey')});
  assert.ok(b.run('state.joined && chatHistory.size===1'));
  b.click('clearLocalProfile');
  await b.confirm();
  assert.ok(page(reply,storage).run('!state.joined && chatHistory.size===1'));
  b.run("changeProfile({joined:true})");
  b.click('clearChats');
  await b.confirm();
  a.listeners.storage({key});
  assert.ok(a.run('!state.chatId && state.messages.length===1 && state.joined'));
  assert.ok(page(reply,storage).run('state.joined && !chatHistory.size'));
});

test('new chat aborts old stream and keeps saved records', async () => {
  let finish;
  const {run,click}=page(url=>url==='/api/chat/stream'?new Promise(resolve=>{finish=resolve}):Promise.reject(new Error('offline')));
  run("changeProfile({archive:[{text:'之前的小结'}]});state.fields=[{text:'草稿'}]");
  const pending=run("sendToModel('旧对话')");
  run('const previousSignal=state.chatController.signal');
  click('newChat');
  await run('form.onsubmit({preventDefault(){}})');
  finish(stream({type:'final',result:{reply:'延迟返回'}}));
  await pending;
  assert.ok(run('previousSignal.aborted && state.messages.length===1 && !state.pending && !state.fields.length && state.archive.length===1'));
});

test('AI assessment failure preserves local result, announces warm notice and restores retry', async () => {
  let rejectFetch;
  const {run} = page(() => new Promise((_, reject) => { rejectFetch = reject; }));
  run("state.assessmentResult={id:'gad7',totals:[6],counts:[7],difficulty:1,needsSupport:false};state.screen='assessmentResult';render()");
  const pending = run('explainAssessment()');
  assert.match(run('app.innerHTML'), /<button type="button" disabled>解读中…<\/button>/);
  rejectFetch(new Error('服务繁忙'));
  await pending;
  const html = run('app.innerHTML');
  assert.match(html, /6 \/ 21/);
  assert.match(html, /<p class="notice" role="alert">服务繁忙<\/p>/);
  assert.match(html, /重试 AI 解读/);
});

test('care uses only the last check-in each day, requires today and stops at gaps across years',()=>{
  const {run}=page();
  run(`const now=new Date(2027,0,2,18);
    const entry=(day,hour,mood)=>({kind:'checkin',item:{savedAt:new Date(2027,0,day,hour).getTime(),mood}});
    const low=[entry(2,9,2),entry(0,8,1),entry(1,8,2)];
    const count=items=>recentLowDays(profileDays(items),now);`);
  assert.equal(run('count(low)'),3);
  assert.equal(run('count(low.slice(1))'),0);
  assert.equal(run('count([low[0],low[1],entry(2,7,1)])'),1);
  assert.equal(run('count([entry(1,20,5),...low])'),1);
  assert.equal(run('count([...low,entry(2,12,3)])'),0);
  assert.equal(run('count([...low,entry(0,6,4),entry(3,3,1)])'),3);
  assert.equal(run('count([...low,entry(-1,9,2),entry(-2,12,2),entry(-3,8,1)])'),5);
  assert.match(run('profileCare(profileDays(low),now)'),/careCard/);
  assert.equal(run('state.careDismissed=localDay(now);profileCare(profileDays(low),now)'),'');
  assert.equal(run('state.careDismissed="";state.profileMasked=true;profileCare(profileDays(low),now)'),'');
});

test('leap month aligns Monday-first and includes all kinds without inventing dates',()=>{
  const {run}=page();
  run(`const stamp=new Date(2024,1,29,14).getTime();
    const days=profileDays([
      {kind:'checkin',item:{savedAt:stamp,mood:4}},
      {kind:'checkin',item:{savedAt:stamp-60000,mood:1}},
      {kind:'assessment',item:{savedAt:stamp}},
      {kind:'summary',item:{savedAt:stamp}},
      {kind:'summary',item:{savedAt:0}}]);`);
  assert.equal(run('days.size'),1);
  const html=run('moodCalendar(days,new Date(2024,1,29))');
  assert.equal((html.match(/data-action="calendarDay"/g)||[]).length,29);
  assert.match(html,/2024-02-01"\s+style="grid-column-start:4"/);
  assert.match(html,/2 条微打卡，1 条对话小结，1 条心理测评，最后一次状态为平静/);
  assert.match(html,/mood-4">29<i class="has-entry"/);
  assert.match(html,/本月已打卡 1 天/);
});

test('campus insights count a tag once per entry over 30 local calendar days',()=>{
  const {run}=page();
  run(`state.checkins=[
    {date:'2026-12-03',mood:1,tags:['超出范围']},
    {date:'2027-01-03',mood:2,tags:['未来']},
    {date:'2026-12-04',mood:1,tags:['科研','科研']},
    {date:'2027-01-02',mood:2,tags:['科研','<运动>']}
  ]`);
  assert.equal(run('contextPatterns(state.checkins,new Date(2027,0,2)).length'),0);
  run(`state.checkins.push({date:'2027-01-02',mood:4,tags:['科研','<运动>']})`);
  const rows=JSON.parse(run('JSON.stringify(contextPatterns(state.checkins,new Date(2027,0,2)))'));
  assert.deepEqual(rows,[{tag:'科研',bins:[2,0,1],total:3},{tag:'<运动>',bins:[1,0,1],total:2}]);
  const html=run('profileInsights(new Date(2027,0,2))');
  assert.match(html,/2\/3/);
  assert.match(html,/&lt;运动&gt;/);
  assert.doesNotMatch(html,/超出范围|未来|<运动>/);
});

test('scale comparisons sort dates, skip undated entries and keep dimensions separate',()=>{
  const {run}=page();
  run(`state.assessmentHistory=[
    {id:'gad7',totals:[19],counts:[7],savedAt:0},
    {id:'gad7',totals:[7],counts:[7],savedAt:new Date(2026,3,12).getTime()},
    {id:'phq9',totals:[8],counts:[9],savedAt:new Date(2026,3,13).getTime()}]`);
  assert.equal(run('scoreTrends(state.assessmentHistory).length'),0);
  run(`state.assessmentHistory.push({id:'gad7',totals:[12],counts:[7],savedAt:new Date(2026,3,11).getTime()})`);
  const html=run('scoreInsights()');
  assert.match(html,/12 → 7/);
  assert.match(html,/无日期/);
  assert.doesNotMatch(html,/PHQ-9|19 分/);
  for(const id of ['ipip50','orvis','onet60']){
    run(`state.assessmentHistory=Array.from({length:7},(_,idx)=>({
      ...scoreQuestionnaire({id:'${id}',answers:questionnaires.${id}.items.map(()=>idx%2)}),savedAt:idx+1
    }))`);
    const series=run('scoreInsights()');
    assert.equal((series.match(/<polyline/g)||[]).length,run("questionnaires."+id+".dimensions.length"));
    assert.equal((series.match(/<circle/g)||[]).length,run("questionnaires."+id+".dimensions.length")*6);
    assert.doesNotMatch(series,/NaN|Infinity/);
  }
});

test('helpful steps remain collapsed until requested and are not rendered behind a mask',()=>{
  const {run}=page();
  run(`state.archive=[
    {uid:'legacy-summary-1',nextStep:'明天 <午休>',nextStepHelpful:true,savedAt:2000},
    {uid:'legacy-summary-2',nextStep:'不展示',nextStepHelpful:false,savedAt:4000}]`);
  const html=run('profileInsights()');
  assert.match(html,/<details>/);
  assert.match(html,/明天 &lt;午休&gt;/);
  assert.match(html,/data-action="locateSummary"[^>]+data-id="legacy-summary-1"/);
  assert.doesNotMatch(html,/不展示|<午休>/);
  assert.equal(run('state.profileMasked=true;profileInsights()'),'');
});

test('backup contains opted-in entries only and restores in one confirmed merge',async()=>{
  const a=page();
  a.run(`const privateChat=chatId();
    changeProfile({joined:true,roomBooking:{roomId:'letian',time:'周六'}});
    updateRecord('summary',{uid:chatId(),chatId:privateChat,savedAt:1234,concern:'仅小结',sources:[[1]],nextStep:'散步',nextStepHelpful:true});
    updateRecord('checkin',{uid:chatId(),savedAt:4500,mood:4,note:'随记',happyMoment:'同伴留了一张便签',emotions:['平静']});
    updateRecord('assessment',{uid:chatId(),savedAt:4000,...scoreQuestionnaire({id:'gad7',answers:Array(7).fill(1),difficulty:0})});`);
  const text=a.run('JSON.stringify(makeProfileBackup())');
  assert.equal(JSON.parse(text).version,2);
  assert.equal(JSON.parse(text).checkins[0].happyMoment,'同伴留了一张便签');
  assert.ok(!text.includes(a.run('privateChat')));
  assert.doesNotMatch(text,/chatId|sources|answers|messages|roomBooking|joined/);
  const store=makeStorage(),b=page(undefined,store);
  b.click('myRecords');
  b.run("changeProfile({joined:true});updateRecord('checkin',{uid:chatId(),savedAt:500,mood:5})");
  const file=JSON.stringify([...Buffer.from(text)]);
  const read=()=>b.run('readBackupFile({size:1000,arrayBuffer:async()=>Uint8Array.from('+file+').buffer})');
  await read();
  assert.equal(b.run('allRecords().length'),1);
  assert.match(b.run("document.querySelector('#dialogBody').innerHTML"),/可新增 3 条/);
  await b.confirm();
  const fresh=page(undefined,store);
  assert.ok(fresh.run("state.joined && !state.roomBooking && state.archive[0].nextStepHelpful && !state.archive[0].chatId"));
  assert.equal(fresh.run('state.assessmentHistory[0].totals[0]'),7);
  assert.equal(fresh.run('state.checkins[0].note'),'随记');
  assert.equal(fresh.run('state.checkins[0].happyMoment'),'同伴留了一张便签');
  const before=store.jiaowoxin_student_profile_v1;
  await read();
  assert.match(b.run("document.querySelector('#dialogBody').innerHTML"),/重复 3 条/);
  assert.equal(store.jiaowoxin_student_profile_v1,before);
  fresh.run("updateRecord('checkin',{...state.checkins[0],note:'本机修改'},true)");
  const plan=fresh.run('planBackupImport(decodeBackup('+JSON.stringify(text)+'))');
  assert.equal(plan.conflicts,1);
  assert.equal(plan.added,0);
  assert.equal(fresh.run("state.checkins[0].note"),'本机修改');
});

test('v1 backups migrate only after exact validation and v2 conflicts never overwrite local moments',()=>{
  const store=makeStorage(), first=page(undefined,store);
  const v1={format:'jiaowoxin-profile',version:1,exportedAt:5000,archive:[],assessmentHistory:[],
    checkins:[{uid:'a'.repeat(32),savedAt:4100,updatedAt:4200,mood:2,note:'旧随记',emotions:[],tags:[]}]};
  const decode=file=>'decodeBackup('+JSON.stringify(JSON.stringify(file))+')';
  const plan=file=>'planBackupImport('+decode(file)+')';
  const record=v1.checkins[0];
  assert.throws(()=>first.run(decode({...v1,checkins:[{...record,happyMoment:'旧版不应含新字段'}]})));
  assert.throws(()=>first.run(decode({...v1,checkins:[{...record,note:undefined}]})));
  first.run('mergeBackup('+plan(v1)+')');
  const {run}=page(undefined,store);
  assert.equal(run('state.checkins[0].happyMoment'),'');
  assert.equal(run('state.checkins[0].note'),'旧随记');
  assert.equal(run(plan(v1)).repeated,1);
  const v2=JSON.parse(run('JSON.stringify(makeProfileBackup())'));
  assert.deepEqual(v2.checkins[0],{...record,happyMoment:''});
  assert.equal(run(plan(v2)).repeated,1);
  v2.checkins[0].happyMoment='好'.repeat(120);
  assert.equal(run(decode(v2)).checkins[0].happyMoment.length,120);
  v2.checkins[0].happyMoment='  备份里的开心时刻  ';
  assert.equal(run(decode(v2)).checkins[0].happyMoment,'备份里的开心时刻');
  run('changeProfile({checkins:[{...state.checkins[0],happyMoment:"本机的开心时刻"}]})');
  for(const file of [v1,v2]){
    const result=run(plan(file));
    assert.equal(result.conflicts,1);
    assert.equal(result.added+result.repeated,0);
    run('mergeBackup('+plan(file)+')');
    assert.equal(run('state.checkins[0].happyMoment'),'本机的开心时刻');
  }
});

test('invalid backups fail as a whole and stale reads never show a preview',async()=>{
  const {run,click}=page();
  click('myRecords');
  run("updateRecord('checkin',{uid:chatId(),savedAt:Date.now(),mood:2,note:'随记'})");
  const original=run('state.profileRaw');
  for(const edit of [
    'f.version=3','f.checkins[0].mood=0','f.checkins[0].chatId=chatId()','f.checkins[0].tags=[123]',
    'f.checkins[0].happyMoment=7','f.checkins[0].happyMoment="长".repeat(121)',
    'f.assessmentHistory.push({id:"phq9"})','f.checkins.push(f.checkins[0])','f.checkins[0].savedAt=-1',
    'f.archive=undefined','f.joined=true'
  ])assert.throws(()=>run('(()=>{const f=makeProfileBackup();'+edit+';decodeBackup(JSON.stringify(f));})()'));
  const pending=run(`let finishRead;
    readBackupFile({size:9,arrayBuffer:()=>new Promise(resolve=>{finishRead=resolve})})`);
  run('state.profileMasked=true;resetBackup();finishRead(new ArrayBuffer(0))');
  await pending;
  assert.ok(run("!dialog.open && !backupPanel()"));
  assert.equal(run('state.profileRaw'),original);
});
