const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function page(fetch) {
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
  const context = vm.createContext({document, FormData:class {}, location:{protocol:'http:'}, window:{scrollTo(){}},
    AbortController, setTimeout, clearTimeout, TextDecoder, fetch:(url,options)=>url==='/api/status'?new Promise(()=>{}):fetch(url,options)});
  const run = script => vm.runInContext(script, context);
  run(html.split('<script>')[1].split('</script>')[0]);
  const click = action => listeners.click({target:{closest:()=>({dataset:{action}})}});
  click('acceptConsent');
  run('serviceReady=modelReady=true');
  return {run, click};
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

test('local activity can be withdrawn and room and handoff appear together', async () => {
  const {run, click} = page();
  run("state.joined=true;state.roomBooking={roomId:'letian',time:'周四'};state.handoff={title:'人工协助意向',status:'pending'}");
  click('myActivities');
  assert.match(run('app.innerHTML'), /未向学校提交/);
  assert.match(run('app.innerHTML'), /leaveWorkshop/);
  assert.match(run('app.innerHTML'),/本页意向已保存，未向学校提交/);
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
  run("state.roomBooking={roomId:'letian',time:'周四'};state.handoff={title:'人工协助意向',status:'pending'}");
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
  assert.match(questions('ipip50'),/lang="zh-Hant">非常不貼切/);
  assert.match(questions('orvis'),/lang="en"/);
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
