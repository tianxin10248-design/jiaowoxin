// Run with Playwright available: node tests/ui-smoke.cjs
// Set CHROME_PATH to use a system Chromium instead of the Playwright bundle.
const assert = require('node:assert/strict');
const {chromium} = require('playwright');
const path = require('node:path');
const root = path.resolve(__dirname, '..');

async function inspect(browser, width, height, colorScheme, enlarged = false) {
  const context = await browser.newContext({
    viewport:{width,height}, colorScheme, reducedMotion:'reduce',
    deviceScaleFactor:width>600 ? 0.65 : 1
  });
  const page = await context.newPage();
  page.setDefaultTimeout(4000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  // Serve only local files. No school or model requests leave the browser.
  const files = {'/':'心理中心智能体交互原型.html','/guide/':'web/index.html',
    '/guide/assets/style.css':'web/style.css','/guide/assets/guide.js':'web/guide.js'};
  await page.context().route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'http://localhost') return route.abort();
    if (files[url.pathname]) return route.fulfill({path:path.join(root,files[url.pathname])});
    if (url.pathname === '/api/status') return route.fulfill({json:{offline:true,hotline_url:width===390?'https://example.org/help':width===320?'tel:000000':''}});
    if (url.pathname === '/guide/api/guide') return route.fulfill({json:{answer:'测试回答',sources:[]}});
    return route.fulfill({json:{observed_on:'2026-12-11',schedule_expired:true,
      counselors:['甲','乙'].map(name=>({name,expertise:'学习',intro:'测试简介'.repeat(15),
        daily_counts:[],slots:[],campuses:[],modes:[]})),filters:{},booking_notes:[]}});
  });
  const click = action => require('./chat-controls.cjs')(page,action);
  const scenario = `${width}×${height} ${colorScheme} ${enlarged?'200%':'100%'}`;
  async function openPage(url) {
    await page.goto(url);
    if (enlarged) await page.addStyleTag({content:'html{font-size:200%}'});
    const actual = await page.evaluate(() => [
      innerWidth, innerHeight, getComputedStyle(document.documentElement).fontSize
    ]);
    assert.deepEqual(actual,[width,height,enlarged?'32px':'16px'],url+' viewport and root font at '+scenario);
  }
  async function check(name) {
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth-innerWidth);
    assert.equal(overflow, 0, name+' overflow at '+scenario);
    if (process.env.UI_SNAPSHOTS) {
      const file = name+width+(enlarged?'-large':'')+'.jpg';
      await page.screenshot({path:path.join(process.env.UI_SNAPSHOTS,file),quality:85});
    }
  }
  await openPage('http://localhost/');
  await check('welcome');
  const copy = await page.locator('.welcome-copy').boundingBox();
  const panel = await page.locator('.consent-panel').boundingBox();
  assert.ok(copy.x+copy.width<=panel.x || copy.y+copy.height<=panel.y, 'Welcome text overlaps consent');
  assert.equal(await page.locator('.scenery, .landscape').count(), 0, 'Minimalist welcome omits lake scenery');
  await page.keyboard.press('Tab');
  assert.equal(await page.locator(':focus-visible').count(),1);
  const consentWidths=await page.locator('.consent-actions button').evaluateAll(nodes=>nodes.map(n=>n.offsetWidth));
  assert.equal(consentWidths[0],consentWidths[1]);
  await click('urgent');
  await page.locator('dialog[open]').waitFor();
  const links=page.locator('dialog .hotline-link');
  assert.equal(await links.count(),[320,390].includes(width)?4:3);
  for(const number of ['12356','021962525','120']){
    assert.equal(await page.locator('dialog a[href="tel:'+number+'"]').count(),1);
  }
  assert.ok((await links.first().boundingBox()).height>=44,scenario+' hotline link target');
  if(width===390)assert.equal(await page.locator('dialog a[href^="https:"]').getAttribute('target'),'_blank');
  if(width===320)assert.equal(await page.locator('dialog a[href="tel:000000"]').count(),1);
  await page.keyboard.press('Escape');
  await page.locator('dialog').waitFor({state:'hidden'});
  assert.equal(await page.locator(':focus').getAttribute('data-action'),'urgent',scenario+' focus after Esc');
  await click('declineConsent');
  await click('reviewConsent');
  await click('acceptConsent');
  await check('home');
  const compact=width<=900;
  const header=page.locator(compact?'.site-header':'.bar [data-action=urgent]');
  const urgentBg=await header.evaluate(el=>getComputedStyle(el).backgroundColor);
  assert.doesNotMatch(urgentBg,/rgba\(.*,\s*0?\.\d+\)|transparent/,scenario+' header help background '+urgentBg);
  if(compact){
    assert.equal(await page.locator('.dock').count(),0);
    assert.ok(await page.locator('.bar [data-action=urgent]').isVisible());
    await page.click('#chatMenu');
    await page.locator('#chatDrawer [data-action=newChat]').waitFor();
    await page.keyboard.press('Escape');
    await page.locator('#chatDrawer').waitFor({state:'detached'});
  } else {
    assert.equal(await page.locator('[data-action=newChat]:visible').count(),1);
    const brandBox=await page.locator('.brand-lockup').boundingBox();
    const dockBox=await page.locator('.dock').boundingBox();
    const helpBox=await page.locator('.bar [data-action=urgent]').boundingBox();
    assert.ok(brandBox.x+brandBox.width<=dockBox.x && dockBox.x+dockBox.width<=helpBox.x,scenario+' desktop header nav overlap');
  }
  const consultToggle=page.locator('#consultToggle');
  assert.equal(await consultToggle.getAttribute('aria-expanded'),'false',scenario+' consult starts collapsed');
  assert.equal(await page.locator('#schoolConsult').isVisible(),false,scenario+' consult panel hidden initially');
  if(width===1280){
    for(const selector of ['.composer [type=submit]','.chat-actions button:visible','#consultToggle']){
      const box=await page.locator(selector).first().boundingBox();
      assert.ok(box.y>=0 && box.y+box.height<=height,selector+' below fold');
    }
    const sendBtn=page.locator('.composer [type=submit]');
    assert.equal(await sendBtn.getAttribute('aria-label'),'发送');
    assert.equal(await sendBtn.evaluate(el=>getComputedStyle(el).borderRadius),'50%','circular send button');
    const idleBg=await sendBtn.evaluate(el=>getComputedStyle(el).backgroundColor);
    const starter=page.locator('.starter-prompts button').first();
    assert.ok(await starter.isVisible(),'starter prompts visible on empty home');
    await starter.click();
    assert.ok((await page.locator('#chat').inputValue()).length>0,'starter fills draft without auto-sending');
    assert.equal(await page.locator('.starter-prompts').isVisible(),false,'starter prompts hide when draft present');
    const activeBg=await sendBtn.evaluate(el=>getComputedStyle(el).backgroundColor);
    assert.notEqual(activeBg,idleBg,'send button activates when typing');
    await page.locator('#chat').fill('');
    assert.ok(await starter.isVisible(),'starter prompts return when draft cleared');
  }
  if(enlarged){
    const sizes=await page.evaluate(()=>[
      parseFloat(getComputedStyle(document.body).fontSize),
      parseFloat(getComputedStyle(document.querySelector('.home-intro h1')).fontSize),
      parseFloat(getComputedStyle(document.querySelector('.msg small')).fontSize)
    ]);
    assert.ok(sizes[0]>=32 && sizes[1]>=46 && sizes[2]>=28,scenario+' enlarged font sizes '+sizes.join(','));
  }
  const officialBooking='https://cps.sjtu.edu.cn/#/student/zixun';
  const notice='https://mp.weixin.qq.com/s/8KNVfuDrtZhoR7Q_5VxSMQ';
  if(compact){
    assert.ok(await page.locator('.home-intro').isHidden());
    const composerBox=await page.locator('.composer').boundingBox();
    assert.ok(composerBox.y+composerBox.height<=height,scenario+' composer below viewport');
    assert.ok((await page.locator('#timeline').boundingBox()).height>height*.6);
    assert.ok(await consultToggle.isHidden());
  }else{
    await consultToggle.click();
    assert.equal(await consultToggle.getAttribute('aria-expanded'),'true',scenario+' consult expands on click');
    assert.equal(await page.locator('#schoolConsult').isVisible(),true,scenario+' consult panel visible');
    await check('home-consult');
    assert.equal(await page.locator('#schoolConsult .school-consult-link').getAttribute('href'),officialBooking);
  }
  if(width===1280){
    const consultLink=await page.locator('.school-consult-link').first().boundingBox();
    const consultRail=await page.locator('.school-consult').boundingBox();
    assert.ok(consultLink.y>=0 && consultLink.y+consultLink.height<=height,'booking link above fold when expanded');
    assert.ok(consultLink.height>=44 && consultLink.width<consultRail.width-20,'booking link is compact, not full-width banner');
    const [linkColor,iconColor]=await page.locator('.school-consult-link').first().evaluate(el=>[
      getComputedStyle(el).color, getComputedStyle(el.querySelector('.icon')).color
    ]);
    assert.equal(iconColor,linkColor,'booking icon inherits button text color');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#schoolConsult').isVisible(),false,'Escape hides consult panel');
    assert.equal(await page.locator(':focus').getAttribute('id'),'consultToggle','Escape returns focus to toggle');
    await consultToggle.click();
  }
  await click('schoolConsult');
  await page.locator('[data-action=viewProfile]').first().waitFor();
  // UI-16: native selects share one linear chevron; the date field explains its format.
  for(const select of await page.locator('#schoolFilterForm select').all()){
    assert.equal(await select.evaluate(el=>getComputedStyle(el).appearance),'none');
    assert.equal(await select.evaluate(el=>getComputedStyle(el.parentElement,'::after').borderRightStyle),'solid');
    // The chevron is anchored to the label's bottom edge, so the select must end there.
    const gap=await select.evaluate(el=>el.parentElement.getBoundingClientRect().bottom-el.getBoundingClientRect().bottom);
    assert.ok(Math.abs(gap)<2,scenario+' chevron outside select: '+gap);
  }
  assert.equal(await page.locator('#schoolFilterForm input[type=date]').getAttribute('aria-describedby'),'schoolDateHint');
  assert.equal(await page.locator('.school-directory .school-consult-link').getAttribute('href'),officialBooking);
  await page.locator('#schoolFilterForm input[name=name]').fill('甲');
  await click('viewProfile');
  await check('profile');
  const back=page.locator('[data-action=closeProfile]');
  assert.equal(await back.locator('svg.icon').count(),1);
  assert.equal((await back.innerText()).trim(),'返回列表');
  assert.ok((await page.locator('.school-profile a').first().boundingBox()).height>=44,scenario+' profile link target');
  assert.equal(await page.locator('.profile-links').isVisible(),width>900);
  assert.match(await page.locator('.school-profile').innerText(),/排班已过期/);
  await click('closeProfile');
  assert.equal(await page.locator('#schoolFilterForm input[name=name]').inputValue(),'甲');
  assert.equal(await page.locator(':focus').getAttribute('data-action'),'viewProfile');
  await click('features');
  await check('features');
  if(width<=759){
    const dockFilter=()=>page.locator('.dock').evaluate(el=>getComputedStyle(el).backdropFilter);
    assert.match(await dockFilter(),/blur/,scenario+' service dock blur');
    await page.emulateMedia({contrast:'more'});
    assert.equal(await dockFilter(),'none',scenario+' service dock with more contrast');
    await page.emulateMedia({contrast:null});
  }
  assert.equal(await page.evaluate(()=>window.scrollY),0,scenario+' features starts at top');
  // UI-20: categories stay distinguishable without colour.
  const categories=await page.locator('.feature-resource-grid button').evaluateAll(cards=>cards.map(card=>
    [card.querySelector('.category')?.textContent,card.querySelector('.category svg path')?.getAttribute('d')]));
  assert.ok(categories.length>=4 && categories.every(([text,d])=>text&&d),scenario+' category icons');
  assert.equal(new Set(categories.map(([text])=>text)).size,new Set(categories.map(([,d])=>d)).size);
  await click('groupWorkshops');
  await check('group');
  assert.equal(await page.evaluate(()=>window.scrollY),0,scenario+' recruitment notice starts at top');
  assert.equal(await page.locator('.service .school-consult-link').getAttribute('href'),notice);
  assert.match(await page.locator('.service').innerText(),/已结束/);
  await click('features');
  await click('wellnessRooms');
  await check('rooms');
  assert.equal(await page.locator('[data-action=bookRoom]').count(),7);
  await click('bookRoom');
  await check('room-intention');
  await page.locator('select[name=weekday]').selectOption({label:'周三'});
  await page.locator('input[name=time]').fill('19:00');
  await page.locator('#confirmButton').click();
  await click('bookingRecords');
  assert.match(await page.locator('.service').innerText(),/期望时间 周三 19:00 .*未向学校提交/);
  await click('cancelRoom');
  await page.locator('#confirmButton').click();
  await page.getByText('暂无意向。').waitFor();
  await click('features');
  await page.locator('[data-action=openScienceArticle]').first().click();
  assert.ok((await page.locator('.science-copy footer a').boundingBox()).height>=44,scenario+' science source target');
  await click('features');
  await click('assessment');
  await check('assessment');
  assert.deepEqual(await page.locator('[data-action=startQuestionnaire]').evaluateAll(nodes=>nodes.map(n=>n.dataset.id)),['phq9','gad7','ipip50']);
  assert.equal(await page.locator('[data-action=assessStart]').count(),0);
  if(width===390){
    await click('startQuestionnaire');
    const next=page.locator('#questionnaireForm [type=submit]');
    await next.click();
    assert.equal(await page.locator('[aria-invalid=true]').count(),8);
    for(let i=0;i<8;i++)await page.locator('input[name=q'+i+']').first().check();
    await next.click();
    assert.match(await page.locator('#assessmentProgress').innerText(),/第 9 题/);
    await page.locator('input[name=q8]').nth(1).check();
    await next.click();
    assert.equal(await page.locator('#assessmentDifficulty [aria-invalid]').count(),1);
    await page.locator('[name=difficulty]').first().check();
    await next.click();
    assert.equal(await page.locator('[data-action=explainAssessment]').count(),0);
    await check('result');
    await click('saveQuestionnaire');
    await page.reload();
    await click('mine');
    await click('myAssess');
    assert.equal(await page.locator('.assessment-group').count(),1);
    const peer=await page.context().newPage();
    peer.setDefaultTimeout(4000);
    await peer.goto('http://localhost/');
    await peer.locator('[data-action=acceptConsent]').click();
    await require('./chat-controls.cjs')(peer,'mine');
    await peer.locator('[data-action=clearLocalProfile]').click();
    await peer.locator('#confirmButton').click();
    await page.getByText('暂时没有保存的测评。').waitFor();
    await peer.close();
  }
  await click('mine');
  await check('mine');
  if(width===1360){
    await click('features');
    await click('relaxAudio');
    await page.clock.install();
    await click('toggleBreathing');
    const stage=page.locator('#breathingStage');
    assert.match(await stage.innerText(),/缓慢吸气/);
    await page.clock.runFor(4000);
    assert.match(await stage.innerText(),/轻轻屏息/);
    await page.clock.runFor(7000);
    assert.match(await stage.innerText(),/缓缓呼气/);
    await page.clock.runFor(8000);
    assert.match(await stage.innerText(),/缓慢吸气/);
    await click('playRelax');
    await page.waitForFunction(()=>document.querySelector('#relaxPlayer').duration===60);
    await click('mine');
    assert.equal(await page.evaluate(()=>breathingTimer),null);
  }
  const recordIcons=await page.locator('.personal-grid .service-heading svg path').evaluateAll(paths=>paths.map(p=>p.getAttribute('d')));
  assert.equal(new Set(recordIcons).size,4,'distinct record icons');
  assert.equal(await page.locator('[data-action=privacyConsent] svg').count(),1);
  if(width<=759){
    const privacy=page.locator('[data-action=privacyConsent]');
    await privacy.evaluate(el=>el.scrollIntoView({block:'end'}));
    const last=await privacy.boundingBox();
    assert.ok(last.y+last.height <= (await page.locator('.dock').boundingBox()).y,scenario+' dock overlap');
  }
  await click('privacyConsent');
  await click('declineConsent');
  assert.equal(await page.locator('.dock').count(),0);
  await openPage('http://localhost/guide/');
  await check('guide');
  assert.equal(await page.locator('header a[target=_blank]').getAttribute('href'),officialBooking);
  assert.equal(await page.locator('aside a[href^="https://mp.weixin.qq.com/"]').getAttribute('href'),notice);
  assert.equal(await page.locator('.vista svg').count(), 0, 'Minimalist guide omits lake scenery');
  assert.equal(await page.locator('.chips button').first().evaluate(el=>getComputedStyle(el).borderTopWidth),'1px');
  const question=page.locator('#question');
  const initial=(await question.boundingBox()).height;
  await question.fill('提问\n'.repeat(18));
  assert.ok((await question.boundingBox()).height>initial);
  await question.fill('');
  assert.equal((await question.boundingBox()).height,initial);
  await page.locator('.chips button').first().click();
  await page.getByText('测试回答').waitFor();
  assert.deepEqual(errors,[]);
  await context.close();
  console.log('OK',scenario);
}

(async()=>{
  const browser = await chromium.launch({executablePath:process.env.CHROME_PATH});
  try {
    // UI-02 checks each width at the default root size, then repeats 375px at 200%.
    for (const view of [
      [320,700,'dark'], [375,812,'light'], [390,844,'light'], [768,1024,'light'],
      [900,900,'light'], [901,900,'light'], [1024,768,'dark'], [1280,800,'light'], [1360,840,'light'], [375,812,'light',true]
    ]) {
      await inspect(browser,...view);
    }
  } finally {
    await browser.close();
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
