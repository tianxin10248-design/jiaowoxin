// From the repository root: node tests/jwx-v2-ui.cjs (Playwright + Chromium).
// All contexts are disposable. Every request is intercepted. Only synthetic data is used.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');
const origin = 'http://localhost';
const html = path.resolve('心理中心智能体交互原型.html');
const snapshots = process.env.UI_SNAPSHOTS;
const today = '2026-12-12';
const note = '仅在自己的档案里查看的随记';
const happyMoment = '散步时看见晚霞';
const smallStep = '按章节把答辩材料拆成小段';
const concern = '下周的实验展示还没准备好';

async function inspect(browser,width,height){
  const context = await browser.newContext({
    viewport:{width,height}, reducedMotion:'reduce', serviceWorkers:'block',
    timezoneId:'Asia/Shanghai', colorScheme:width===320?'dark':'light'
  });
  const page = await context.newPage();
  const errors = [];
  const scenario = width+'×'+height;
  page.setDefaultTimeout(5000);
  page.on('pageerror',e=>errors.push(e.message));
  page.on('console',m=>{if(m.type()==='error')errors.push(m.text());});
  await context.route('**/*',route=>{
    const request=route.request(), url=new URL(request.url());
    if(url.origin===origin && request.method()==='GET'){
      switch(url.pathname){
        case '/':return route.fulfill({path:html});
        case '/favicon.ico':return route.fulfill({status:204});
        case '/api/status':return route.fulfill({json:{configured:true,model:'local-fixture'}});
        case '/api/school-consultation':
          return route.fulfill({json:{schedule_expired:true,counselors:[],filters:{},booking_notes:[]}});
      }
    }
    if(url.origin===origin && url.pathname==='/api/school-consultation/query' && request.method()==='POST'){
      const {text,filters}=request.postDataJSON();
      if(text==='' && Object.values(filters).every(value=>value==='')){
        return route.fulfill({json:{schedule_expired:true,counselors:[],filters:{},booking_notes:[]}});
      }
    }
    errors.push('Unexpected request: '+request.method()+' '+url.href);
    return route.abort();
  });
  const action=(name,id)=>page.locator('[data-action="'+name+'"]'+(id?'[data-id="'+id+'"]':'')+':visible').first();
  const click=async(name,id)=>id?action(name,id).click():require('./chat-controls.cjs')(page,name);
  const calendar=page.locator('#moodCalendar');
  const entries=page.locator('#profileTimeline details[data-kind]');
  const kinds=()=>entries.evaluateAll(nodes=>nodes.map(n=>n.dataset.kind).sort());
  const care=page.locator('#careCard');
  async function records(){
    await click('mine');
    await click('myRecords');
    await calendar.waitFor();
  }
  async function check(name){
    const overflow=await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
    assert.equal(overflow,0,scenario+' '+name+' overflow');
    assert.deepEqual(errors,[],scenario+' '+name+' browser errors');
    if(snapshots){
      fs.mkdirSync(snapshots,{recursive:true});
      await page.screenshot({path:path.join(snapshots,'v2-'+name+'-'+width+'.jpg'),quality:87,fullPage:true});
    }
  }
  async function checkCoverAndBackup(fixture){
    const confirm=page.locator('dialog[open] #confirmButton');
    const input=page.locator('#backupFile');
    const loadFile=async(buffer,title)=>{
      await input.setInputFiles({name:'档案.json',mimeType:'application/json',buffer});
      await page.locator('dialog[open] #dialogTitle').filter({hasText:title}).waitFor();
    };
    const draft='还没保存的面谈想法';
    await click('memo');
    await page.locator('#memoFocus').fill(draft);
    await page.locator('#memoRhythm').check();
    await click('maskProfile');
    assert.equal(await page.locator('#memoBuilder').count(),0);
    assert.ok(!(await page.locator('main').textContent()).includes(draft));
    await click('maskProfile');
    assert.equal(await page.locator('#memoFocus').inputValue(),draft);
    assert.ok(await page.locator('#memoRhythm').isChecked());
    assert.ok((await page.locator('#memoPreview').innerText()).includes(draft));
    await records();
    const savedEntry=page.locator('#record-'+fixture.summaryId);
    await savedEntry.locator('summary').first().click();
    await savedEntry.locator('[data-action=editRecord]').click();
    const value=page.locator('#summaryForm [name=concern]');
    await value.fill(draft);
    await click('maskProfile');
    assert.equal(await value.count(),0);
    await click('maskProfile');
    assert.equal(await value.inputValue(),draft);
    await records();
    assert.equal(await page.evaluate(()=>localStorage.getItem(profileStorageKey)),fixture.raw);

    await click('maskProfile');
    await page.reload();
    await click('mine');
    assert.ok(!(await page.locator('main').textContent()).includes('GAD-7'));
    await click('myAssess');
    assert.equal(await page.locator('.masked-view').count(),1);
    await click('mine');
    await click('myRecords');
    assert.equal(await calendar.count(),0);
    assert.equal(await page.locator('#backupFile').count(),0);
    await click('maskProfile');
    await click('toggleBackup');
    await click('backupExport');
    assert.match(await page.locator('#dialogBody').innerText(),/开心时刻.*私密文字.*未加密/);
    const download=page.waitForEvent('download');
    await confirm.click();
    const file=await download;
    assert.match(file.suggestedFilename(),/\.json$/);
    const bytes=await fs.promises.readFile(await file.path());
    const backup=JSON.parse(bytes.toString());
    assert.equal(backup.version,2);
    assert.equal(backup.checkins.length,5);
    assert.deepEqual(backup.checkins.map(item=>item.happyMoment),[happyMoment,'','','','']);
    assert.equal(backup.archive.length,2);
    assert.equal(backup.assessmentHistory.length,2);
    assert.ok(!bytes.toString().includes(draft));
    assert.doesNotMatch(bytes.toString(),/chatId|messages|answers|sources|joined|roomBooking/);
    await click('toggleBackup');
    await loadFile(bytes,'没有需要导入的记录');
    assert.match(await page.locator('#dialogBody').innerText(),/重复 9 条/);
    await click('close');
    assert.equal(await page.evaluate(()=>localStorage.getItem(profileStorageKey)),fixture.raw);
    const legacy={...backup,version:1,checkins:backup.checkins.map(({happyMoment,...item})=>item)};
    await loadFile(Buffer.from(JSON.stringify(legacy)),'没有需要导入的记录');
    assert.match(await page.locator('#dialogBody').innerText(),/重复 8 条，冲突 1 条/);
    await click('close');
    assert.equal(await page.evaluate(()=>localStorage.getItem(profileStorageKey)),fixture.raw);

    await click('clearProfile');
    await confirm.click();
    assert.equal(await entries.count(),0);
    assert.equal(await care.count(),0);
    await click('toggleBackup');
    await loadFile(Buffer.from('{"format":"corrupt"}'),'无法读取备份');
    await click('close');
    await loadFile(bytes,'导入档案备份');
    assert.match(await page.locator('#dialogBody').innerText(),/可新增 9 条/);
    await click('close');
    assert.equal(await entries.count(),0,'cancelled import should have no effect');
    await loadFile(bytes,'导入档案备份');
    await confirm.click();
    await page.reload();
    await records();
    assert.equal(await entries.count(),9);
    assert.ok(await care.isVisible());
    assert.equal(await page.evaluate(()=>state.checkins[0].happyMoment),happyMoment);
    assert.ok((await page.locator('#profileTimeline').textContent()).includes(note));
    assert.equal(await page.locator('#record-'+fixture.summaryId).count(),1);
    await click('dismissCare');
    await records();
    assert.equal(await care.count(),0);

    // An older method must open the right record even past the first page.
    await page.evaluate(()=>{
      const more=Array.from({length:32},(_,i)=>({uid:chatId(),savedAt:Date.now()-i*1000,mood:4}));
      changeProfile({checkins:more.concat(state.checkins)});
    });
    await records();
    assert.equal(await entries.count(),30);
    await click('recordPage','1');
    assert.equal(await entries.count(),11);
    await click('recordFilter','summary');
    assert.equal(await entries.count(),2);
    await click('calendarDay','2026-12-08');
    await page.locator('#helpfulActions summary').click();
    await click('locateSummary',fixture.summaryId);
    assert.equal(await entries.count(),11);
    assert.ok(await savedEntry.evaluate(node=>node.open));
    await check('past-method');
  }
  try{
    await page.clock.setFixedTime(new Date(today+'T17:30:00+08:00'));
    await page.goto(origin+'/');
    await click('acceptConsent');
    await records();
    assert.equal(await entries.count(),0);
    assert.equal(await care.count(),0);
    await check('empty');

    const fixture=await page.evaluate(({note,happyMoment,smallStep,concern})=>{
      const stamp=day=>new Date('2026-'+day+':00+08:00').getTime();
      const summaryId=chatId();
      const checkin=(date,mood,tag,emotion)=>({
        uid:chatId(),savedAt:stamp(date),mood,tags:[tag],emotions:[emotion],note
      });
      const score=(date,total)=>({
        uid:chatId(),savedAt:stamp(date),id:'gad7',totals:[total],counts:[7],difficulty:0,needsSupport:false
      });
      changeProfile({
        checkins:[
          {...checkin('12-12T14:00',2,'论文实验','紧绷'),happyMoment},
          checkin('12-11T10:00',1,'论文实验','透支'),
          checkin('12-10T08:30',2,'论文实验','紧绷'),
          checkin('12-08T09:10',4,'运动放松','安心'),
          checkin('11-29T09:00',5,'运动放松','愉快')
        ],
        archive:[
          {uid:summaryId,savedAt:stamp('12-12T14:20'),concern,nextStep:smallStep,nextStepHelpful:true},
          {uid:chatId(),savedAt:stamp('12-08T18:40'),concern:'准备材料',nextStep:'没有勾选的小行动',nextStepHelpful:false}
        ],
        assessmentHistory:[score('12-12T15:00',7),score('12-06T09:00',11)]
      });
      return {summaryId,raw:localStorage.getItem(profileStorageKey)};
    },{note,happyMoment,smallStep,concern});
    await page.reload();
    await records();
    assert.equal(await entries.count(),9);
    assert.equal(await page.locator('#profileTimeline details[data-kind][open]').count(),0);
    assert.equal(await care.isVisible(),true);
    assert.equal(await calendar.locator('[data-action=calendarDay][data-id^="2026-12-"]').count(),31);
    assert.match(await page.locator('#contextInsights').innerText(),/论文实验/);
    assert.match(await page.locator('#scoreInsights').innerText(),/11\s*→\s*7/);
    assert.equal(await page.locator('#scoreInsights svg polyline').count(),1);
    const methods=page.locator('#helpfulActions details');
    assert.equal(await methods.locator('[data-action=locateSummary]').count(),1);
    assert.ok((await methods.textContent()).includes(smallStep));
    assert.ok(!(await methods.textContent()).includes('没有勾选的小行动'));
    await check('overview');

    await click('calendarDay',today);
    assert.deepEqual(await kinds(),['assessment','checkin','summary']);
    const heading=await page.locator('#timelineHeading').boundingBox();
    const top=await page.locator('.page-top').boundingBox();
    assert.ok(heading.y>=top.y+top.height-1 && heading.y+heading.height<=height-70,'timeline heading should be in view');
    await check('day');
    await click('calendarDay',today);
    assert.equal(await entries.count(),9,'toggling the same date should restore all records');
    await click('calendarPrev');
    await click('calendarDay','2026-11-29');
    assert.deepEqual(await kinds(),['checkin']);
    await click('calendarNext');
    await action('calendarDay',today).waitFor();
    await click('calendarPrev');
    await click('calendarToday');
    await action('calendarDay',today).waitFor();

    // The original summary must still be reachable when the current date filter excludes it.
    await click('calendarDay','2026-12-08');
    assert.deepEqual(await kinds(),['checkin','summary']);
    if(!await methods.evaluate(node=>node.open))await methods.locator('summary').click();
    await click('locateSummary',fixture.summaryId);
    const original=page.locator('#record-'+fixture.summaryId);
    assert.equal(await original.evaluate(node=>node.open),true);
    assert.ok((await original.innerText()).includes(concern));
    await check('method');

    await click('maskProfile');
    await action('maskProfile').waitFor();
    const masked=await page.locator('main').innerText();
    for(const text of [note,smallStep,concern,'论文实验','紧绷','GAD-7']){
      assert.ok(!masked.includes(text),scenario+' private data visible under mask: '+text);
    }
    assert.ok(!(await care.isVisible()));
    assert.equal(await page.locator('#profileTimeline details[data-kind]:visible').count(),0);
    await check('masked');
    await click('maskProfile');
    await calendar.waitFor();
    assert.ok(await care.isVisible());
    assert.equal(await page.evaluate(()=>localStorage.getItem(profileStorageKey)),fixture.raw);
    for(const [id,target] of [
      ['relaxAudio','#breathingStage'],['phq9','#questionnaireForm'],
      ['gad7','#questionnaireForm'],['schoolDirectory','.school-directory']
    ]){
      await care.locator('[data-action=careRoute][data-id="'+id+'"]').click();
      await page.locator(target).waitFor();
      if(id==='gad7'||id==='phq9'){
        const label=await page.locator('main').innerText();
        assert.ok(label.includes(id==='gad7'?'GAD-7':'PHQ-9'));
      }
      await records();
    }
    assert.equal(await page.evaluate(()=>localStorage.getItem(profileStorageKey)),fixture.raw);
    await checkCoverAndBackup(fixture);
    assert.deepEqual(errors,[],scenario+' no activity should send profile data');
    console.log('OK V2 calendar, care, trends, methods, draft privacy and JSON restore',scenario);
  }finally{
    await context.close();
  }
}

(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_PATH});
  try{
    for(const [width,height] of [[1280,850],[375,812],[320,700]])await inspect(browser,width,height);
  }finally{
    await browser.close();
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
