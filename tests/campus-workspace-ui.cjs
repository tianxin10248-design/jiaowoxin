// Student workspace shell tests. Routes, identities, records and clock are isolated fixtures.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {chromium}=require('playwright');
const origin='https://student.invalid';
const html=fs.readFileSync('心理中心智能体交互原型.html','utf8')
  .replace('<script>','<link rel="stylesheet" href="/assets/space.css"><script nonce="fixture">function boot(localStorage,sessionStorage,fetch,campus){')
  .replace('</script>','}</script><script defer src="/assets/space.js"></script>');
const deferred=()=>{
  let unlock;
  const pending=new Promise(resolve=>{unlock=resolve});
  return {pending,unlock};
};
const now=Math.floor(Date.now()/1000);

// Fixed or overlaid buttons can cover one another without causing any document overflow.
async function checkNavigation(page,width){
  await page.setViewportSize({width,height:820});
  await page.waitForSelector(width<=900?'#chatMenu':'.history-rail');
  const layout=await page.evaluate(()=>{
    const controls=document.querySelector('#chatMenu')?'.brand-lockup,#chatMenu,#spaceHelp':'.brand-lockup,.dock button,#spaceHelp,#spaceExit';
    const boxes=Array.from(document.querySelectorAll(controls),el=>{
      const {left,right,top,bottom}=el.getBoundingClientRect();
      const hit=document.elementFromPoint((left+right)/2,(top+bottom)/2);
      return {left,right,top,bottom,reachable:el.contains(hit)};
    });
    return {boxes,overflow:document.documentElement.scrollWidth-innerWidth};
  });
  assert.equal(layout.overflow,0,'page overflow at '+width);
  assert.equal(layout.boxes.length,width<=900?3:6);
  for(const [index,box] of layout.boxes.entries()){
    assert.ok(box.reachable,'covered control '+index+' at '+width);
    for(const other of layout.boxes.slice(index+1)){
      assert.ok(box.right<=other.left||other.right<=box.left||box.bottom<=other.top||other.bottom<=box.top,
        'header / navigation overlap at '+width);
    }
  }
  if(width<760){
    const composer=await page.locator('#chatForm').boundingBox();
    assert.ok(composer.y+composer.height<=820,'composer below viewport at '+width);
    const longChat=await page.locator('#timeline').evaluate(log=>{
      const filler=document.createElement('div');
      filler.textContent='多轮对话的内容。'.repeat(500);
      log.append(filler);
      const scrollable=log.scrollHeight>log.clientHeight;
      const bottom=document.querySelector('#chatForm').getBoundingClientRect().bottom;
      filler.remove();
      return {scrollable,bottom};
    });
    assert.ok(longChat.scrollable&&longChat.bottom<=820,'long chat pushes composer out of view at '+width);
  }
}

async function exercise(browser,width) {
  const context=await browser.newContext({viewport:{width,height:820},serviceWorkers:'block',reducedMotion:'reduce'});
  const page=await context.newPage();
  const posts=[],errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(4000);
  const session={domain:'student',authenticated:true,core:true,model:false,modelAvailable:true,guides:false,
    csrf:'mock',binding:'binding-A',loginOrigin:'https://login.invalid',view:'home',preview:true,
    now,idle:now+180,absolute:now+600,expires:now+180,revision:0};
  let data={},pause,conflict=false,first=true;
  await page.clock.install({time:new Date(now*1000)});
  await context.route('**/*',async route=>{
    const request=route.request(),url=new URL(request.url());
    if(url.href==='https://login.invalid/transfer')return route.fulfill({body:'fixture'});
    if(url.origin!==origin){errors.push(url.origin);return route.abort()}
    if(url.pathname==='/space'){
      first=true;
      return route.fulfill({body:html,contentType:'text/html',headers:{
        'Referrer-Policy':'no-referrer',
        'Content-Security-Policy':"default-src 'self'; script-src 'self' 'nonce-fixture'; style-src 'self' 'unsafe-inline'"
      }});
    }
    if(['/assets/space.js','/assets/space.css'].includes(url.pathname)){
      return route.fulfill({path:'campus/web/'+url.pathname.split('/').at(-1)});
    }
    if(url.pathname==='/favicon.ico')return route.fulfill({status:204});
    const headers=request.headers();
    if(!first&&headers['x-workspace']!=='binding-A')errors.push('workspace header missing');
    first=false;
    if(request.method()==='POST'){
      if(headers.origin!==origin)errors.push('missing POST origin '+headers.origin);
      if(headers['x-csrf-token']!==session.csrf)errors.push('CSRF header missing');
      posts.push([url.pathname,request.postDataJSON()]);
    }
    if(pause&&pause.path===url.pathname){const current=pause;pause=null;await current.pending;}
    if(url.pathname==='/api/session')return route.fulfill({json:session});
    if(url.pathname==='/api/status')return route.fulfill({json:{configured:false,offline:true}});
    if(url.pathname==='/api/school-consultation')return route.fulfill({json:{filters:{},counselors:[],booking_notes:[]}});
    if(url.pathname==='/api/chat/stream')return route.fulfill({status:403,json:{error:'关闭'}});
    if(url.pathname==='/api/renew'){
      session.expires=session.idle=now+270;
      return route.fulfill({json:{ok:true}});
    }
    if(url.pathname==='/api/records'){
      if(request.method()==='GET')return route.fulfill({json:{data,revision:session.revision}});
      const body=posts.at(-1)[1];
      if(conflict||body.revision!==session.revision)return route.fulfill({status:409,json:{error:'测试冲突'}});
      data=body.data;
      return route.fulfill({json:{revision:++session.revision}});
    }
    if(url.pathname==='/auth/logout')return route.fulfill({json:{redirect:'https://login.invalid/transfer'}});
    errors.push(url.pathname);return route.abort();
  });
  const click=action=>require('./chat-controls.cjs')(page,action);
  const open=async()=>{
    await page.goto(origin+'/space');
    await page.locator('#app:not([hidden])').waitFor();
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth),0);
  };
  const fill=async()=>{
    await click('checkin');
    await page.locator('label:has(input[name=mood][value="4"])').click();
    await page.fill('textarea[name=note]','合成的随记');
    await page.locator('#checkinForm button[type=submit]').click();
  };
  const verifyCleared=async()=>{
    await page.locator('#spaceCover button:visible').waitFor();
    assert.equal(await page.locator('#app').textContent(),'');
    assert.equal(await page.locator('.dock:visible,#spaceExit:visible').count(),0);
    await page.click('#spaceHelp');
    await page.locator('#spaceSupport[open]').waitFor();
    await page.click('#spaceSupport button');
    assert.deepEqual(errors,[]);
  };
  try{
    await open();
    if(width===1280){
      for(const size of [320,375,390,759,760,816,900,901,1024,1156,1360,width]){
        await checkNavigation(page,size);
      }
    }
    assert.equal(await page.locator('.campus-model-note a,[data-action=starterPrompt]').count(),0);
    assert.equal(await page.locator('.starter-prompts button').count(),3);
    await click('mine');
    assert.ok(await page.locator('.personal-page a[href="/account"]').isVisible());
    await click('features');
    assert.ok(await page.locator('.feature-primary').isVisible());
    await click('home');
    await page.click(width>900?'#consultToggle':'#chatMenu');
    assert.ok(await page.locator(width>900?'#schoolConsult':'#chatDrawer [data-action=schoolConsult]').isVisible());
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#schoolConsult').isVisible(),false);
    await page.fill('#chat','合成的原稿');
    await page.press('#chat','Enter');
    await page.locator('#chatForm + .notice').waitFor();
    assert.equal(await page.inputValue('#chat'),'合成的原稿');
    await page.click('#spaceClock button');
    await page.locator('#spaceClock time').filter({hasText:'4:'}).waitFor();
    assert.deepEqual(posts.at(-1),['/api/renew',{}]);
    const save=deferred();pause={path:'/api/records',...save};
    await fill();
    await page.locator('#spaceSaving').waitFor();
    assert.equal(await page.evaluate(()=>document.querySelector('#app').inert),true);
    assert.equal(await page.locator('#navSlot').evaluate(el=>el.inert),true);
    assert.ok(await page.locator('#spaceExit').isDisabled());
    save.unlock();
    await page.locator('#spaceSaving').waitFor({state:'hidden'});
    assert.equal(session.revision,1);
    assert.ok(JSON.stringify(data).includes('合成的随记'));
    assert.ok(!JSON.stringify(data).includes('合成的原稿'));
    assert.deepEqual(await page.evaluate(()=>[localStorage.length,sessionStorage.length]),[0,0]);
    const visible=deferred();pause={path:'/api/session',...visible};
    await page.evaluate(()=>{
      Object.defineProperty(document,'hidden',{value:true,configurable:true});
      document.dispatchEvent(new Event('visibilitychange'));
      delete document.hidden;
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.locator('#spaceCover').waitFor();
    assert.equal(await page.locator('#app').isVisible(),false);
    assert.equal(await page.locator('.dock').isVisible(),false);
    visible.unlock();
    await page.locator('#app:not([hidden])').waitFor();
    await page.locator('#profileTimeline details[data-kind=checkin]').waitFor();
    const restore=deferred();pause={path:'/api/session',...restore};
    await page.evaluate(()=>{
      dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true}));
      dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}));
    });
    await page.locator('#spaceCover').waitFor();
    assert.equal(await page.locator('#app').isVisible(),false);
    session.binding='binding-B';
    restore.unlock();
    await verifyCleared();
    session.binding='binding-A';
    session.absolute=session.idle;
    await open();
    assert.match(await page.locator('#spaceClock').innerText(),/本次会话不可续期/);
    assert.equal(await page.locator('#spaceClock button').isVisible(),false);
    conflict=true;
    await fill();
    await verifyCleared();
    assert.equal(session.revision,1);
    conflict=false;
    await open();
    await page.evaluate(()=>window.dispatchEvent(new Event('offline')));
    await verifyCleared();
    await open();
    session.revision++;
    await page.evaluate(()=>new BroadcastChannel('jwx-campus').postMessage('records'));
    await verifyCleared();
    await open();
    await page.clock.fastForward(271000);
    await verifyCleared();
    await open();
    if(width>900)await page.click('#spaceExit');
    else await click('drawerLogout');
    await page.waitForURL('https://login.invalid/transfer');
    assert.deepEqual(posts.at(-1),['/auth/logout',{}]);
    assert.deepEqual(errors,[]);
    console.log('OK workspace',width,'save, conflict, revalidation, expiry, offline help and exit');
  }finally{await context.close()}
}
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_PATH});
  try{for(const width of [1280,320])await exercise(browser,width)}
  finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
