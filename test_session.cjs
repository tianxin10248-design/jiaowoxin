const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function page(fetch, storage=new Map()) {
  const html = fs.readFileSync(path.join(__dirname, '心理中心智能体交互原型.html'), 'utf8');
  const elements = new Map();
  const listeners = {};
  const document = {
    querySelector(id) {
      if (!elements.has(id)) elements.set(id, {addEventListener(){}, replaceChildren(){},showModal(){this.open=true},close(){this.open=false},querySelector(){}});
      return elements.get(id);
    },
    getElementById(){},
    addEventListener(name, handler) { listeners[name] = handler; },
  };
  const localStorage={
    getItem:key=>storage.get(key)??null,
    setItem:(key,value)=>storage.set(key,value),
    removeItem:key=>storage.delete(key)
  };
  const context = vm.createContext({document, localStorage, FormData:class {}, location:{protocol:'http:'},
    window:{scrollTo(){},addEventListener(name,handler){listeners[name]=handler;}},
    AbortController, setTimeout, clearTimeout, TextDecoder, fetch:(url,options)=>url==='/api/status'?new Promise(()=>{}):fetch(url,options)});
  const run = script => vm.runInContext(script, context);
  run(html.split('<script>')[1].split('</script>')[0]);
  const click = action => listeners.click({target:{closest:()=>({dataset:{action}})}});
  click('acceptConsent');
  run('serviceReady=modelReady=true');
  return {run, click, listeners};
}

function stream(...events) {
  return new Response(events.map(event => JSON.stringify(event)).join('\n'));
}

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
  run("persistProfile({joined:true,roomBooking:{roomId:'letian',time:'周四'}});state.handoff={title:'人工协助意向',status:'pending'}");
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
  run("persistProfile({roomBooking:{roomId:'letian',time:'周四'}});state.handoff={title:'人工协助意向',status:'pending'}");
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
  const storage=new Map();
  const {run,click,listeners}=page(undefined,storage);
  run("state.fields=[{text:'已核对的小结'}];state.draft='私人草稿';state.handoff={title:'人工协助意向',status:'pending'}");
  const confirm=()=>run('form.onsubmit({preventDefault(){}})');
  click('save');
  await confirm();
  click('join');
  await confirm();
  run("state.assessmentResult=scoreQuestionnaire({id:'gad7',answers:Array(7).fill(1),difficulty:0})");
  click('saveQuestionnaire');
  assert.doesNotMatch([...storage.values()].join(''),/私人草稿|人工协助意向|answers|messages/);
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
  assert.equal(storage.size,0);
});

test('new chat aborts old stream and keeps saved records', async () => {
  let finish;
  const {run,click}=page(url=>url==='/api/chat/stream'?new Promise(resolve=>{finish=resolve}):Promise.reject(new Error('offline')));
  run("persistProfile({archive:[{text:'之前的小结'}]});state.fields=[{text:'草稿'}]");
  const pending=run("sendToModel('旧对话')");
  run('const previousSignal=state.controller.signal');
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
