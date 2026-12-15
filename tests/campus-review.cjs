// End-to-end regression against the temporary, model-free campus preview.
const assert=require('node:assert/strict');
const {run}=require('./campus-flow.cjs');
const {setTimeout:delay}=require('node:timers/promises');

async function exercise(browser,origin,width,identity){
  const context=await browser.newContext({viewport:{width,height:880},hasTouch:width<700,
    isMobile:width<700,colorScheme:width===320?'dark':'light',timezoneId:'Asia/Shanghai',reducedMotion:'reduce',serviceWorkers:'block'});
  context.setDefaultTimeout(8500);
  const errors=[],requests=[],models=[];
  const page=await context.newPage();
  context.on('page',p=>p.on('pageerror',e=>errors.push(e.message)));
  page.on('pageerror',e=>errors.push(e.message));
  const auth='http://127.0.0.1:'+new URL(origin).port;
  let pause=false;
  await context.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(![origin,auth].includes(url.origin)){
      errors.push('unexpected external request');return route.abort();
    }
    if(url.pathname.startsWith('/api/chat')||url.pathname.includes('/completions'))models.push(url.pathname);
    if(url.pathname.startsWith('/api/review/')){
      requests.push(url.pathname.split('/').pop());
      if(pause&&url.pathname.endsWith('generate')){
        await delay(500);
        return route.abort().catch(()=>{});
      }
    }
    return route.continue();
  });
  const action=(name,p=page)=>p.locator('[data-action="'+name+'"]:visible').first();
  const click=name=>action(name).click();
  const panel=page.locator('#growthReview');
  const button=(name,parent=panel)=>parent.locator('[data-review="'+name+'"]').first();
  const review=name=>button(name).click();
  const heading=panel.locator('h2');
  const fit=async p=>{
    assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth-innerWidth),0);
    assert.deepEqual(errors,[]);
  };
  const shot=async name=>{
    await fit(page);
    if(process.env.JWX_REVIEW_SHOTS){
      await panel.screenshot({path:process.env.JWX_REVIEW_SHOTS+'/review-'+width+'-'+name+'.png'});
    }
  };
  async function enter(p=page){
    await p.locator('#chatMenu:visible,[data-action=mine]:visible').first().waitFor();
    await require('./chat-controls.cjs')(p,'mine');await action('myRecords',p).click();
    await p.locator('#growthReview').waitFor();
  }
  async function group(kind){
    const el=panel.locator('[data-group="'+kind+'"]');
    if(!await el.evaluate(d=>d.open))await el.locator('summary').click();
    return el;
  }
  const choose=async kind=>(await group(kind)).locator('input').first().check();
  const opened=async text=>heading.filter({hasText:text}).waitFor();
  const original='今天准备组会，想留着这句话';
  const mine='给自己留一点整理思路的时间';
  try{
    await page.goto(origin+'/');
    await click('login');
    await page.locator('button[name=identity][value="'+identity+'"]').click();
    await page.locator('#chatMenu:visible,#core:visible,[data-action=sign]:visible,[data-action=space]:visible,[data-action=mine]:visible').first().waitFor();
    if(await action('sign').isVisible())await click('sign');
    if(await page.locator('#core').isVisible()){
      await page.check('#core');await click('consent');
    }else if(await action('space').isVisible())await click('space');
    await enter();
    await review('open');
    await panel.getByText('这段时间还没有记录').waitFor();
    assert.equal(requests.length,0);
    await review('close');

    const session=await (await context.request.get(origin+'/api/session')).json();
    const now=session.now*1000;
    const seed={schemaVersion:2,checkins:[0,0,1,1,2,3,9,22].map((day,i)=>({
      uid:String(i+1).repeat(32),savedAt:now-86400000*day-i*1000,date:'2026-12-10',mood:i%5+1,
      tags:['论文实验','运动放松'],emotions:[],happyMoment:i===0?'收到同学的热豆浆':'',
      note:i===0?original:i===1?'不要选我':''
    })),archive:[0,2].map((day,i)=>({
      uid:(i?'b':'a').repeat(32),savedAt:now-day*86400000,chatId:null,sources:[[],[],[]],suds:null,
      editedByUser:true,emotions:[],tags:[],concern:'担心组会',nextStep:'列出要问的问题',nextStepHelpful:true,
      thoughts:'',impact:'',goal:'',strengths:'',
      text:'主要困扰：担心组会\n我打算先试的一小步：列出要问的问题（试过，有点用）'
    })),assessmentHistory:[{uid:'c'.repeat(32),savedAt:now,id:'phq9',counts:[9],totals:[6]},
      {uid:'d'.repeat(32),savedAt:now-86400000,id:'phq9',counts:[9],totals:[5]}]};
    const response=await context.request.post(origin+'/api/records',{headers:{Origin:origin,
      'X-CSRF-Token':session.csrf,'X-Workspace':session.binding},data:{revision:session.revision,
      data:{jiaowoxin_student_profile_v1:JSON.stringify(seed)}}});
    assert.ok(response.ok());
    await page.reload();await enter();
    await review('open');
    assert.equal(await panel.locator('input:checked').count(),1);
    assert.match(await panel.innerText(),/4 天共 6 次/);
    await shot('choose');
    for(const [days,n] of [[14,7],[30,8],[7,6]]){
      await panel.locator('[data-review=days][data-value="'+days+'"]').click();
      assert.ok((await panel.innerText()).includes('共 '+n+' 次'));
    }
    await review('stats');
    await opened('个人回顾');
    assert.match(await panel.innerText(),/论文实验 6 次/);
    assert.ok(await panel.locator('article.gr-stats').evaluate(el=>
      el.querySelector('.gr-text').clientWidth>el.clientWidth*0.85),'Stats must fit a full line');
    assert.deepEqual(requests,['preview']);
    await review('back');
    await panel.locator('input[data-flag=stats]').uncheck();
    const scores=await group('assessment');
    for(const checkbox of await scores.locator('input').all())await checkbox.check();
    await review('preview');
    await opened('个人回顾');
    assert.equal(await panel.locator('.gr-assessment').count(),1);
    assert.equal(await panel.locator('.gr-assessment [data-review=chat]').count(),0);
    assert.match(await panel.innerText(),/5 分[\s\S]+6 分/);
    assert.deepEqual(requests,['preview','preview']);
    await review('close');
    await review('open');await choose('note');
    const copy=panel.locator('[data-group=note] [data-copy]:visible').first();
    await copy.fill('添加额外信息');await review('preview');
    await panel.getByText(/副本只能删减/).waitFor();
    await copy.fill('今天准备组会');
    await choose('summary');await choose('happy');await choose('method');await choose('assessment');
    await panel.locator('[data-flag=suggest]').check();
    await review('preview');await opened('核对本次内容');
    assert.match(await panel.innerText(),/今天准备组会/);
    assert.doesNotMatch(await panel.innerText(),/不要选我|想留着这句话/);
    await shot('preview');
    await click('maskProfile');
    assert.equal(await panel.count(),0);
    assert.doesNotMatch(await page.locator('body').textContent(),/收到同学的热豆浆|今天准备组会/);
    await click('maskProfile');
    await opened('核对本次内容');
    pause=true;
    await review('generate');await review('cancel');
    await opened('回顾最近的状态');
    assert.equal(await copy.inputValue(),'今天准备组会');
    await delay(600);
    pause=false;
    await review('preview');await opened('核对本次内容');
    await review('generate');await opened('示例回顾');
    await shot('draft');
    const observation=panel.locator('.gr-observation');
    await observation.locator('.gr-evidence summary').click();
    assert.match(await observation.innerText(),/担心组会/);
    await button('locate',observation).click();
    await page.locator('#profileTimeline [open][data-kind=summary]').waitFor();
    await button('edit',observation).click();
    await observation.locator('textarea').fill(mine);
    await review('applyEdit');
    assert.match(await observation.innerText(),/已编辑/);
    await button('remove',panel.locator('.gr-suggestion')).click();
    assert.equal(await panel.locator('.gr-suggestion').count(),0);
    await review('save');
    await panel.getByText('已保存到个人心理档案。').waitFor();
    await review('close');
    await page.reload();await enter();
    await panel.locator('.gr-history summary').click();await review('read');
    assert.match(await observation.innerText(),/给自己留一点整理思路的时间/);
    await button('chat',observation).click();
    assert.equal(await page.locator('#chat').inputValue(),mine);
    assert.equal(models.length,0);
    await enter();
    await panel.locator('.gr-history summary').click();
    await review('read');
    await click('maskProfile');
    assert.ok(!(await page.locator('body').textContent()).includes(mine));
    await click('maskProfile');
    const peer=await context.newPage();
    await peer.goto(origin+'/space');await enter(peer);
    await peer.locator('.gr-history summary').click();
    await peer.locator('[data-review=read]').click();
    await peer.getByText(mine).waitFor();
    const first=page.locator('#profileTimeline details[data-kind=checkin]').first();
    await first.locator('summary').first().click();
    assert.ok((await first.innerText()).includes(original));
    await first.locator('[data-action=deleteRecord]').click();
    await page.locator('#confirmButton').click();
    await panel.locator('.gr-history summary').click();
    await panel.getByText(/来源已更改或删除/).waitFor();
    await peer.locator('#spaceCover').getByText(/记录已在其他页面更新/).waitFor();
    assert.ok(!(await peer.locator('body').textContent()).includes(mine));
    await peer.close();
    await review('delete');await page.locator('#confirmButton').click();
    await panel.getByText('回顾已删除。').waitFor();
    assert.equal(await panel.locator('.gr-history').count(),0);
    await review('open');await review('stats');await opened('个人回顾');await review('save');
    await panel.getByText('已保存到个人心理档案。').waitFor();
    await click('clearProfile');await page.locator('#confirmButton').click();
    await page.locator('#app:not([inert]) .gr-launch').waitFor();
    await page.reload();await enter();
    assert.equal(await panel.locator('.gr-history').count(),0);
    assert.deepEqual(models,[]);
    assert.equal(await page.evaluate(()=>localStorage.length+sessionStorage.length),0);
    await fit(page);
    console.log('PASS '+width+'px · choose, redact, confirm, cancel, source, edit, save, chat draft, hide, cross-tab clear');
  }catch(error){
    if(errors.length)console.error(errors);
    throw error;
  }finally{await context.close();}
}
run(async(browser,origin)=>{
  await exercise(browser,origin,1280,'student-a');
  await exercise(browser,origin,375,'student-b');
  await exercise(browser,origin,320,'student-a');
}).catch(error=>{
  console.error(error.stack?.replace(/\?[^\s]*/g,'?...'));
  process.exitCode=1;
});
