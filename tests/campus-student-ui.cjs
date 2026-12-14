// Isolated fixture for the student script inside boot(). No real browser storage,
// accounts, model calls, calendar data, downloads, clipboard access or printing.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {chromium} = require('playwright');
const html = fs.readFileSync('心理中心智能体交互原型.html','utf8')
  .replace('<script>', '<script>function boot(localStorage,sessionStorage,fetch,campus){')
  .replace('</script>', () => [
    'window.screenNow=()=>state.screen;',
    'window.testScore=(needsSupport)=>{state.assessmentResult=scoreQuestionnaire({id:"phq9",answers:Array(8).fill(0).concat([Number(needsSupport)]),difficulty:2});state.screen="assessmentResult";render();};',
    'window.writeAnotherRecord=()=>changeProfile({joined:true});',
    '} boot(saved, transient, mock, config);</script>',
  ].join('\n'));

async function exercise(browser,width,enabled){
  const context=await browser.newContext({viewport:{width,height:820},reducedMotion:'reduce',serviceWorkers:'block'});
  const page=await context.newPage(),errors=[];
  page.setDefaultTimeout(4000);
  page.on('pageerror',e=>errors.push(e.message));
  await context.route('**/*',route=>route.request().url()==='https://student.invalid/'
    ?route.fulfill({contentType:'text/html',body:html}):route.abort());
  await context.addInitScript(enabled=>{
    const memory=()=>Object.defineProperties(Object.create(null),{
      getItem:{value(key){return this[key]??null}},
      setItem:{value(key,val){this[key]=val}},
      removeItem:{value(key){delete this[key]}},
    });
    window.reads=[];
    for(const name of ['sessionStorage','localStorage']){
      Object.defineProperty(window,name,{get(){reads.push(name);throw Error('Unexpected storage access')}});
    }
    window.config={model:enabled,modelAvailable:true,preview:false,guides:true,view:enabled?'mine':'unsafe'};
    window.saved=memory();
    window.transient=memory();
    transient.setItem('jiaowoxin-informed-consent-v6','accepted');
    saved.setItem('jiaowoxin_chat_v1:'+'a'.repeat(32),JSON.stringify({
      title:'模拟回顾',updated:Date.now(),hotline:false,
      messages:[{who:'学生',text:'不应自动转发的过往问题'},{who:'助手',text:'上轮示例回答'}],
    }));
    window.copies=[];
    Object.defineProperty(navigator,'clipboard',{value:{async writeText(text){copies.push(['copy',text])}}});
    HTMLAnchorElement.prototype.click=function(){copies.push(['file',this.download])};
    window.print=()=>copies.push(['print',document.querySelector('#memoPreview').classList.contains('print-ready')]);
    window.calls=[];
    window.mock=async (url,opts)=>{
      if(url==='/api/status')return Response.json({configured:enabled,offline:true});
      if(url==='/api/school-consultation')return Response.json({counselors:[],filters:{},booking_notes:[]});
      if(url!=='/api/chat/stream')throw Error('Unexpected endpoint '+url);
      const turns=JSON.parse(opts.body).turns;
      calls.push(turns);
      const text=turns.at(-1).text;
      if(text==='中断'){
        await new Promise(resolve=>opts.signal.addEventListener('abort',()=>{window.aborted=true;resolve()}));
      }
      if(text==='保留原稿')return Response.json({error:'不允许'},{status:403});
      const result={reply:'合成答复',hotline:!enabled,guidance:[],tool:null};
      return new Response(JSON.stringify({type:'final',result})+'\n');
    };
  },enabled);
  const byAction=name=>page.locator('[data-action="'+name+'"]:visible').first();
  const click=name=>byAction(name).click();
  const screen=()=>page.locator('main').innerText();
  const send=async text=>{await page.fill('#chat',text);await page.press('#chat','Enter')};
  const confirm=()=>page.click('dialog[open] #confirmButton');
  try{
    await page.goto('https://student.invalid/');
    assert.equal(await page.evaluate(()=>screenNow()),enabled?'mine':'home');
    assert.equal(await page.locator('a[href="/account"]').count(),1);
    assert.doesNotMatch(await screen(),/本机记录|使用前知情同意|撤回同意并退出/);
    if(enabled){
      await click('home');
      assert.equal(await page.locator('.campus-model-note').count(),0);
      assert.equal(await page.locator('[data-action=starterPrompt]').count(),3);
      assert.equal(await page.isVisible('#campusPrivacy'),false);
      assert.equal(await page.isVisible('.history-rail'),true);
    }
    await click('chatHistory');
    assert.match(await screen(),/自动保存新对话到账号/);
    await page.check('#autoSaveChats');
    assert.equal(await page.evaluate(()=>transient.getItem('jiaowoxin-informed-consent-v6')),'accepted');
    await click('openChat');
    assert.deepEqual(await page.evaluate(()=>calls),[]);
    if(width>900)assert.doesNotMatch(await screen(),/请勿填写本人或他人的真实姓名、联系方式等可识别信息/);
    else assert.match(await screen(),/请勿填写本人或他人的真实姓名、联系方式等可识别信息/);
    if(!enabled)assert.match(await screen(),/重新开启/);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth),0);
    await send('保留原稿');
    await page.locator('#chatForm + .notice').waitFor();
    assert.equal(await page.inputValue('#chat'),'保留原稿');
    assert.equal(await page.evaluate(()=>calls[0].length),enabled?4:1);
    await send(enabled?'继续聊天':'我现在无法保证自己的安全');
    await page.getByText('合成答复',{exact:false}).first().waitFor();
    if(!enabled)await byAction('dismissNotice').waitFor();
    await click('mine');
    await click('myRecords');
    assert.equal(await page.locator('#backupFile,#backupPanel,[data-action=toggleBackup]').count(),0);
    assert.doesNotMatch(await screen(),/本机|当前浏览器/);
    await page.evaluate(()=>testScore(false));
    assert.equal(await page.locator('[data-action=explainAssessment]').count(),enabled?1:0);
    await page.evaluate(()=>testScore(true));
    assert.equal(await page.locator('[data-action=explainAssessment]').count(),0);
    await click('saveQuestionnaire');
    await page.evaluate(()=>writeAnotherRecord());
    const results=await page.evaluate(()=>JSON.parse(saved.jiaowoxin_student_profile_v1).assessmentHistory);
    assert.deepEqual(Object.keys(results[0]).sort(),['counts','id','savedAt','totals','uid']);
    await click('myRecords');
    await click('memo');
    await page.fill('#memoFocus','仅选面谈重点');
    for(const act of ['memoCopy','memoTxt','memoMd','memoPrint']){
      const before=await page.evaluate(()=>copies.length);
      await click(act);
      assert.match(await page.locator('#dialogBody').innerText(),/共用设备请清理下载文件、打印件与剪贴板/);
      await click('close');
      assert.equal(await page.evaluate(()=>copies.length),before);
      await click(act);await confirm();
      assert.equal(await page.evaluate(()=>copies.length),before+1);
      assert.equal(await page.inputValue('#memoFocus'),'仅选面谈重点');
    }
    const copies=await page.evaluate(()=>window.copies);
    assert.match(copies[0][1],/仅选面谈重点/);
    assert.doesNotMatch(copies[0][1],/不应自动转发|PHQ/);
    assert.deepEqual(copies[3],['print',true]);
    await click('home');await send('中断');
    await page.waitForFunction(()=>calls.at(-1)?.at(-1).text==='中断');
    await page.evaluate(()=>config.clear());
    await page.waitForFunction(()=>window.aborted);
    assert.equal(await screen(),'');
    assert.equal(await page.locator('.dock').count(),0);
    assert.deepEqual(await page.evaluate(()=>reads),[]);
    assert.deepEqual(errors,[]);
    console.log('OK campus student, history, assessment, memo and reset',width,'model',enabled);
  }finally{await context.close()}
}
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_PATH});
  try{
    await exercise(browser,1280,true);
    await exercise(browser,375,false);
  }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
