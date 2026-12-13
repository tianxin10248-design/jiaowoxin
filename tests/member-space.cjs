// Independent workspace. All network traffic, including model and account data, is synthetic.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {chromium}=require('playwright');
const html=fs.readFileSync('心理中心智能体交互原型.html','utf8')
  .replace('<script>','<link rel="stylesheet" href="/assets/space.css"><link rel="stylesheet" href="/assets/review.css">'+
    '<script nonce="test">function boot(localStorage,sessionStorage,fetch,campus){')
  .replace('</script>','}</script><script defer src="/assets/review.js"></script><script defer src="/assets/space.js"></script>');

async function navigation(page,width,guestOnly=false){
  await page.setViewportSize({width,height:820});
  const layout=await page.evaluate(()=>{
    const selectors='.brand,.dock button,#spaceGuest a,#spaceHelp,#spaceExit,#chatForm';
    const controls=[...document.querySelectorAll(selectors)].map(el=>{
      const {left,right,top,bottom}=el.getBoundingClientRect();
      return {left,right,top,bottom,hit:el.contains(document.elementFromPoint((left+right)/2,(top+bottom)/2))};
    });
    return {controls,overflow:document.documentElement.scrollWidth-innerWidth};
  });
  assert.equal(layout.overflow,0);
  assert.equal(layout.controls.length,guestOnly?7:9);
  for(const [i,box] of layout.controls.entries()){
    assert.ok(box.hit,'unreachable control '+i+' at '+width);
    for(const other of layout.controls.slice(i+1)){
      assert.ok(box.left>=other.right||box.right<=other.left||box.top>=other.bottom||box.bottom<=other.top,
        'overlapping controls at '+width);
    }
  }
}

async function exercise(browser,origin,guest,guestOnly=false){
  const opening='最近有些睡不好，想聊聊';
  const followUp='我可以怎么调整睡前的状态？';
  const lookup='你看看哪些老师下周有空？推荐几个老师吧';
  const sampleUrl='https://cps.sjtu.edu.cn/#/student/counselor?uid=example';
  const matches={period:'2026-12-14 至 2026-12-20',note:'仅覆盖工作日',total:30,counselors:[
    {name:'合成甲',description:'学习压力、睡眠困扰',source_url:sampleUrl,
     slot:{date:'2026-12-14',start:'09:40',end:'10:30',campus:'闵行校区'}},
    {name:'合成乙',description:'人际关系',source_url:'https://cps.sjtu.edu.cn.invalid/',slot:null},
    {name:'合成丙',description:'情绪调节与成长',source_url:sampleUrl,slot:null}
  ]};
  const context=await browser.newContext({viewport:{width:375,height:820},serviceWorkers:'block',reducedMotion:'reduce'});
  const page=await context.newPage(),issues=[],posts=[];
  page.on('pageerror',error=>issues.push(error.message));
  page.setDefaultTimeout(4500);
  const now=Math.floor(Date.now()/1000);
  const session={independent:true,guest,guestOnly,preview:false,domain:'student',authenticated:true,core:true,
    model:true,modelAvailable:true,guides:true,reviewAvailable:!guest,view:'home',directoryAvailable:true,
    csrf:'example',binding:'session-one',now,idle:now+600,absolute:now+900,expires:now+600,revision:0};
  let data={},first=true,redirect='/';
  await context.route('**/*',route=>{
    const request=route.request(),url=new URL(request.url()),path=url.pathname;
    const json=value=>route.fulfill({json:value});
    if(url.origin!==origin){issues.push('foreign request '+url.origin);return route.abort()}
    if(path==='/')return route.fulfill({contentType:'text/html',body:'done'});
    if(path==='/space'){
      first=true;
      return route.fulfill({contentType:'text/html',body:html,headers:{
        'Content-Security-Policy':"default-src 'self'; script-src 'self' 'nonce-test'; style-src 'self' 'unsafe-inline'; media-src 'self' blob:"
      }});
    }
    if(/^\/assets\/(space|review)\.(css|js)$/.test(path))return route.fulfill({path:'campus/web/'+path.split('/').at(-1)});
    if(path==='/favicon.ico')return route.fulfill({status:204});
    const headers=request.headers();
    if(!first&&headers['x-workspace']!==session.binding)issues.push('missing binding on '+path);
    first=false;
    const post=request.method()==='POST';
    if(post){
      if(headers['x-csrf-token']!==session.csrf||headers.origin!==origin)issues.push('invalid CSRF on '+path);
      posts.push([path,request.postDataJSON()]);
    }
    if(path==='/api/session')return json(session);
    if(path==='/api/status')return json({configured:session.model,guides:true});
    if(['/api/school-consultation','/api/school-consultation/query'].includes(path)){
      if(!session.directoryAvailable)issues.push('directory request when disabled');
      if(post&&request.postDataJSON().filters?.date==='2026-12-19'){
        return json({counselors:[],filters:{date:'2026-12-19'},directory_total:42,available_modes:[],
          schedule_note:'参考排班未覆盖所选日期，无法判断是否有号。',booking_notes:[]});
      }
      return json({counselors:[{name:'测试老师',expertise:'压力',intro:'合成简介',campuses:[],modes:[],slots:[],daily_counts:[]}],
        filters:{},booking_notes:[],available_modes:[],schedule_expired:true});
    }
    if(path==='/api/chat/stream'){
      const last=request.postDataJSON().turns.at(-1).text;
      const firstTurn=last===opening;
      const result={reply:firstTurn?'合成的对话回复':'合成的后续回复',tool:null,hotline:false,
        guidance:firstTurn?[{kind:'explore',draft:followUp}]:[]};
      if(last===lookup||last==='暂不预约'||last==='求助测试'){
        result.reply=last===lookup?'合成的查找回复':'合成的结束回复';
        result.tool={kind:'slots',matches};
        result.hotline=last==='求助测试';
      }else if(last==='下下周呢？'){
        result.tool={kind:'slots',matches:{period:'',note:'该周不在参考范围内',total:0,counselors:[]}};
      }
      return route.fulfill({body:JSON.stringify({type:'final',result})+'\n'});
    }
    if(path==='/api/records'&&!session.guest){
      if(!post)return json({data,revision:session.revision,reviews:[]});
      const body=posts.at(-1)[1];
      if(body.revision!==session.revision)issues.push('invalid records revision');
      data=body.data;
      return json({revision:++session.revision,reviews:[]});
    }
    if(path==='/auth/logout')return json({redirect});
    issues.push(path);
    return route.abort();
  });
  const click=action=>page.locator('[data-action="'+action+'"]:visible').first().click();
  const send=async text=>{await page.fill('#chat',text);await page.press('#chat','Enter')};
  const open=async()=>{
    await page.goto(origin+'/space');
    await page.waitForSelector('#chat');
    assert.doesNotMatch(await page.innerText('body'),/虚构数据|学校认证|学校登录|模拟登录/);
    assert.equal(await page.isVisible('#spaceGuest'),session.guest);
  };
  const prompt=async action=>{
    await click(action);
    for(const mode of ['login','register'])assert.equal(await page.isVisible('#dialog[open] a[href="/account#'+mode+'"]'),!guestOnly);
    assert.match(await page.innerText('#dialogBody'),/不会转入账号/);
    assert.equal(await page.locator('#checkinForm,#summaryForm,#autoSaveChats,#growthReview,#dialog input').count(),0);
    await click('close');
  };
  const verifyCleared=async()=>{
    await page.evaluate(()=>new BroadcastChannel('jwx-campus').postMessage('reset'));
    await page.waitForSelector('#spaceCover button');
    assert.equal(await page.textContent('#app'),'');
    assert.equal(await page.locator('#spaceGuest:visible,.dock:visible,#spaceExit:visible').count(),0);
    assert.ok(await page.isVisible('#spaceHelp'));
  };
  const noStorage=async()=>assert.deepEqual(await page.evaluate(()=>[localStorage.length,sessionStorage.length]),[0,0]);
  const saved=()=>page.waitForSelector('#spaceSaving',{state:'hidden'});
  try{
    await open();
    if(guest){
      for(const size of [320,360,370,371,390,759,760,900,901,1280,375])await navigation(page,size,guestOnly);
      for(const mode of ['login','register'])assert.equal(await page.isVisible('#spaceGuest a[href="/account#'+mode+'"]'),!guestOnly);
      if(guestOnly){
        session.accountOrigin='https://member.example';
        await open();
        await page.locator('#spaceGuest a[href="/account"]').waitFor();
        delete session.accountOrigin;
        await open();
        assert.equal(await page.locator('#spaceGuest a').count(),0);
      }
    }
    await page.fill('#chat',opening);
    await page.press('#chat','Enter');
    await page.locator('#timeline').getByText('合成的对话回复',{exact:false}).waitFor();
    assert.equal(posts.at(-1)[0],'/api/chat/stream');
    assert.equal(posts.at(-1)[1].turns.at(-1).text,opening);
    const chip=page.locator('.chat-bottom .quick-replies').getByRole('button',{name:followUp,exact:true});
    await chip.waitFor();
    assert.ok(!(await page.innerText('#timeline')).includes(followUp));
    await chip.click();
    await page.locator('#timeline').getByText('合成的后续回复',{exact:false}).waitFor();
    const question=posts.filter(([path])=>path==='/api/chat/stream').at(-1)[1].turns.at(-1);
    assert.equal(question.role,'student');
    assert.equal(question.text,followUp);
    assert.ok((await page.locator('#timeline .msg.student').last().innerText()).includes(followUp));
    assert.equal(await chip.count(),0);
    await send(lookup);
    const card=page.locator('#timeline .msg:last-child .school-matches');
    await card.waitFor();
    const latest=page.locator('#timeline .msg:last-child');
    assert.match(await latest.innerText(),/合成的查找回复/);
    assert.equal(await latest.locator('[data-action=schoolConsult]').count(),1);
    assert.match(await card.innerText(),/2026-12-14 至 2026-12-20.*30 位/s);
    assert.match(await card.innerText(),/非实时.*学校官网.*仅覆盖工作日/s);
    const choices=card.locator('li a');
    assert.equal(await choices.count(),3);
    assert.match(await choices.first().innerText(),/合成甲.*09:40–10:30.*闵行校区.*学习压力/s);
    assert.equal(await choices.first().getAttribute('href'),sampleUrl);
    assert.equal(await choices.nth(1).getAttribute('href'),'https://cps.sjtu.edu.cn/#/student/zixun');
    assert.equal(await choices.nth(1).locator('.match-time').count(),0);
    for(const width of [320,1280,375]){
      await page.setViewportSize({width,height:820});
      assert.ok(await page.locator('#timeline').evaluate(el=>el.scrollWidth<=el.clientWidth));
    }
    if(guest){
      await send('下下周呢？');
      await card.getByText('该周不在参考范围内').waitFor();
      assert.equal(await choices.count(),0);
      assert.doesNotMatch(JSON.stringify(posts.at(-1)),/合成甲|仅覆盖工作日|09:40|counselor\?uid/);
      await send('暂不预约');
      await latest.getByText('合成的结束回复',{exact:false}).waitFor();
      assert.equal(await page.locator('.school-matches').count(),0);
      assert.equal(await latest.locator('[data-action=schoolConsult]').count(),0);
      for(const action of ['chatHistory','checkin','summary'])await prompt(action);
      await click('newChat');
      assert.match(await page.innerText('#dialogBody'),/无法找回/);
      await page.click('#confirmButton');
      assert.ok(!(await page.innerText('#timeline')).includes(opening));
      assert.ok(!(await page.innerText('#timeline')).includes(followUp));
      await send('求助测试');
      await page.locator('.chat-bottom [data-action=urgent]').waitFor();
      assert.equal(await page.locator('.school-consult-reply').count(),0);
      await click('newChat');
      await page.click('#confirmButton');
      await click('toggleConsultPanel');
      assert.match(await page.getAttribute('#schoolConsult .school-consult-link','href'),/^https:\/\/cps\.sjtu\.edu\.cn\//);
      await click('schoolConsult');
      await page.locator('#schoolFilterForm [name=mode]:disabled').waitFor();
      await click('viewProfile');
      assert.equal(await page.innerText('#teacherName'),'测试老师');
      await click('closeProfile');
      await page.fill('#schoolFilterForm [name=date]','2026-12-19');
      await page.click('#schoolFilterForm [type=submit]');
      await page.locator('#schoolData').getByText(/参考排班未覆盖/).waitFor();
      assert.equal(await page.locator('[data-action=viewProfile]').count(),0);
      await click('features');await click('relaxAudio');await click('toggleBreathing');
      await click('features');await click('groupWorkshops');await prompt('join');
      await click('features');await click('wellnessRooms');await prompt('bookRoom');
    }else{
      await click('chatHistory');await click('saveChat');await page.click('#confirmButton');await saved();
      assert.equal(session.revision,1);
      assert.ok(JSON.stringify(data).includes(opening));
      assert.doesNotMatch(JSON.stringify(data),/合成甲|仅覆盖工作日|09:40|counselor\?uid/);
      await open();await click('chatHistory');await click('openChat');
      assert.match(await page.innerText('#timeline'),/合成的对话回复/);
      assert.ok((await page.locator('#timeline .msg.student').nth(1).innerText()).includes(followUp));
      assert.equal(await page.locator('.school-matches').count(),0);
      assert.equal(posts.filter(([path])=>path==='/api/chat/stream').length,3);
      await click('checkin');
      await page.click('label:has(input[name=mood][value="4"])');
      await page.fill('[name=note]','合成的心情记录');
      await page.click('#checkinForm [type=submit]');await saved();
      assert.match(JSON.stringify(data),/合成的心情记录/);
      await page.click('[data-review=open]');
      assert.ok(await page.isVisible('[data-review=preview]'));
    }
    await click('features');await click('assessment');
    if(guest)assert.match(await page.innerText('#app'),guestOnly?/不保存个人记录/:/请先登录或注册/);
    if(guest)for(const width of [320,375]){
      await page.setViewportSize({width,height:728});
      await page.click('[data-action=startQuestionnaire][data-id=phq9]');
      for(let i=0;i<8;i++)await page.check('input[name=q'+i+'][value="0"]');
      await page.click('#questionnaireForm [type=submit]');
      await page.check('input[name=q8][value="1"]');
      await page.check('input[name=difficulty][value="1"]');
      await page.click('#questionnaireForm [type=submit]');
      const bounds=await page.locator('#app [data-action=urgent]').first().boundingBox();
      assert.ok(bounds&&bounds.y>=0&&bounds.y+bounds.height<=728);
      assert.equal(await page.evaluate(()=>window.scrollY),0);
      await click('features');await click('assessment');
    }
    await page.click('[data-action=startQuestionnaire][data-id=gad7]');
    for(let i=0;i<7;i++)await page.check('input[name=q'+i+'][value="0"]');
    await page.click('#questionnaireForm [type=submit]');
    assert.equal(await page.innerText('#app h1'),'测评结果');
    assert.equal(await page.isVisible('[data-action=saveQuestionnaire]'),!guest);
    if(!guest){
      await click('saveQuestionnaire');await saved();
      assert.equal(session.revision,3);
      assert.match(JSON.stringify(data),/gad7/);
    }
    await click('mine');
    assert.ok(await page.isVisible('.personal-page a[href="/account"]'));
    if(guest){
      for(const action of ['chatHistory','myRecords','checkin','myAssess'])await prompt(action);
      assert.equal(session.revision,0);
      await noStorage();
      session.guest=false;
      await verifyCleared();
      session.guest=true;
      session.directoryAvailable=false;
      await open();await click('features');await click('schoolConsult');
      await page.locator('.school-directory a[href^="https://cps.sjtu.edu.cn/"]').waitFor();
      assert.equal(await page.locator('#schoolData').count(),0);
      assert.doesNotMatch(await page.innerText('.school-directory'),/重试读取资料|参考排班/);
      session.directoryAvailable=true;
    }else{
      session.model=false;
      await verifyCleared();
      session.model=true;
    }
    await open();
    await noStorage();
    redirect='https://other.invalid/';
    await page.click('#spaceExit');await page.waitForSelector('#spaceCover button');
    assert.match(await page.innerText('#spaceCover'),/未能确认退出/);
    await open();redirect=guest?'/':origin+'/';
    await page.click('#spaceExit');
    await page.waitForURL(origin+'/');
    assert.deepEqual(posts.at(-1),['/auth/logout',{}]);
    assert.deepEqual(issues,[]);
    console.log('OK independent',guest?'guest':'member',origin);
  }finally{await context.close()}
}

(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_PATH});
  try{
    await exercise(browser,'http://127.0.0.1:8790',true);
    await exercise(browser,'http://localhost:8790',false);
    await exercise(browser,'http://10.116.3.38:8080',true,true);
  }finally{await browser.close()}
})().catch(error=>{console.error(error);process.exitCode=1});
