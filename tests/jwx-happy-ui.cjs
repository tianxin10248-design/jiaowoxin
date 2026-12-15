// Run with Playwright from the repository root: node tests/jwx-happy-ui.cjs.
// Temporary contexts only. No browser traffic leaves the test, including the chat request.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');

const origin = 'http://localhost';
const html = path.resolve('心理中心智能体交互原型.html');
const snapshots = process.env.UI_SNAPSHOTS;
const prompts = [
  [5,'记一件开心的小事','今天，有没有一件让你开心的小事？'],
  [4,'记一个舒服的瞬间','今天，有没有哪个瞬间让你觉得很自在？'],
  [3,'记一件还不错的小事','今天，有没有一件还不错的小事？'],
  [2,'记一个松了口气的瞬间','今天，有没有哪一刻让你稍微松了口气？'],
  [1,'记一个温暖的瞬间','有没有一刻，你觉得有人在支持你？']
];
const note = '实验还没跑通，有点担心明天的组会。';
const moments = [
  '室友绕路来接我，还带了一杯热豆浆。',
  '今天绕路去了思源湖，整片晚霞都倒映在水面上。',
  '朋友递来一张纸条，上面写着 <b>加油</b>。'
];
const draft = '图书馆里刚好有个靠窗的位置。';
const reply = '谢谢你告诉我。';
const click = (root,name) => root.viewportSize?require('./chat-controls.cjs')(root,name):root.locator('[data-action="'+name+'"]:visible').first().click();
const checkins = page => page.evaluate(()=>JSON.parse(localStorage.getItem('jiaowoxin_student_profile_v1')||'{}').checkins || []);
const entry = (page,uid) => page.locator('#record-'+uid);
async function records(page) {
  await click(page,'mine');
  await click(page,'myRecords');
  await page.locator('#profileTimeline').waitFor();
}
async function expand(row) {
  if (!await row.evaluate(node=>node.open)) await row.locator('summary').first().click();
  // A native <details> delivers its toggle event asynchronously.
  if (await row.locator('.entry-moment').count()) await row.locator('.entry-moment .quote').waitFor();
}
function privateTextAbsent(text) {
  for (const word of [note,...moments,draft]) assert.ok(!text.includes(word),'Unexpected private text');
}

async function inspect(browser,width,height) {
  const context = await browser.newContext({
    viewport:{width,height}, timezoneId:'Asia/Shanghai', serviceWorkers:'block',
    reducedMotion:'reduce', colorScheme:width===320?'dark':'light'
  });
  context.setDefaultTimeout(5000);
  const scenario = width+'×'+height;
  const errors = [], requests = [];
  context.on('page', p=>p.on('pageerror',e=>errors.push(e.message)));
  await context.route('**/*',route=>{
    const req=route.request(), url=new URL(req.url());
    if (url.origin===origin) {
      switch (req.method()+' '+url.pathname) {
        case 'GET /': return route.fulfill({path:html});
        case 'GET /favicon.ico': return route.fulfill({status:204});
        case 'GET /api/status': return route.fulfill({json:{configured:true,model:'fixture'}});
        case 'GET /api/school-consultation':
        case 'POST /api/school-consultation/query':
          privateTextAbsent(req.postData()||'');
          return route.fulfill({json:{counselors:[],filters:{},booking_notes:[],schedule_expired:true}});
        case 'POST /api/chat/stream':
          requests.push(req.postDataJSON());
          return route.fulfill({contentType:'application/x-ndjson; charset=utf-8',
            body:JSON.stringify({type:'final',result:{reply,facts:[]}})+'\n'});
      }
    }
    errors.push('Unexpected request '+req.method()+' '+url.pathname);
    return route.abort();
  });

  const page = await context.newPage();
  const form = page.locator('#checkinForm');
  const submit = form.locator('button[type=submit]');
  const toggle = page.locator('#happyToggle'), field = page.locator('#happyMoment');
  const card = page.locator('#happyCard'), quote = page.locator('#happyQuote'), recall = page.locator('#happyRecall');
  const journal = form.locator('[name=note]');
  const choose = (name,value) => form.locator('input[name="'+name+'"][value="'+value+'"]').locator('xpath=ancestor::label[1]').click();
  const today = day => new Date('2026-12-'+day+'T15:00:00+08:00');
  async function capture(name) {
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth),0,scenario+' '+name+' overflow');
    assert.deepEqual(errors,[]);
    if (snapshots) {
      fs.mkdirSync(snapshots,{recursive:true});
      await page.evaluate(()=>window.scrollTo(0,0));
      await page.screenshot({path:path.join(snapshots,'happy-'+width+'-'+name+'.jpg'),quality:90,fullPage:true});
      if (name!=='empty') {
        if (width<960) await page.evaluate(()=>window.scrollTo(0,document.body.scrollHeight));
        await page.screenshot({path:path.join(snapshots,'happy-'+width+'-'+name+'-view.jpg'),quality:92});
      }
    }
  }
  async function hiddenQuote() {
    await quote.waitFor({state:'hidden'});
    privateTextAbsent((await card.allTextContents()).join(''));
  }
  async function closedCard() {
    await recall.waitFor();
    assert.match(await recall.innerText(),/回忆一个瞬间/);
    await hiddenQuote();
  }
  async function recallOne(choices) {
    await recall.click();
    await quote.waitFor();
    const text = (await quote.textContent()).trim();
    assert.ok(choices.includes(text),'Must display one of the current records as plain text');
    assert.equal(await quote.locator('b').count(),0);
    assert.doesNotMatch(await card.innerText(),/实验还没跑通|紧绷|论文实验|查看记录|填充示例|编辑|删除/);
    if (choices.length===1) assert.ok(!await recall.isVisible());
    else assert.match(await recall.innerText(),/换一个瞬间/);
    return text;
  }
  async function crossTab() {
    const other = await context.newPage();
    await other.clock.setFixedTime(today(13));
    await other.goto(origin+'/');
    await click(other,'acceptConsent');
    await records(other);
    await page.bringToFront();
    const chosen = await recallOne(moments);
    const original = (await checkins(page)).find(item=>item.happyMoment===chosen);
    const otherForm = other.locator('#checkinForm');
    const row = entry(other,original.uid);
    await expand(row);
    await click(row,'editRecord');
    if (!await other.locator('#happyMoment').isVisible()) await other.locator('#happyToggle').click();
    assert.equal(await other.locator('#happyMoment').inputValue(),chosen);
    await other.locator('#happyMoment').fill('');
    await otherForm.locator('button[type=submit]').click();
    await closedCard();
    const edited = (await checkins(other)).find(item=>item.uid===original.uid);
    assert.equal(edited.note,note);
    assert.equal(edited.happyMoment||'','');
    assert.equal(edited.savedAt,original.savedAt);
    const available = moments.filter(text=>text!==chosen);
    const shown = await recallOne(available);
    const remaining = available.find(text=>text!==shown);
    const target = (await checkins(other)).find(item=>item.happyMoment===shown);
    const deleting = entry(other,target.uid);
    await expand(deleting);
    await click(deleting,'deleteRecord');
    await other.locator('dialog[open] #confirmButton').click();
    await closedCard();
    await recallOne([remaining]);
    await click(other,'clearProfile');
    await other.locator('dialog[open] #confirmButton').click();
    await card.waitFor({state:'hidden'});
    assert.ok(await form.isVisible());
    assert.ok(!await recall.isVisible());
    assert.equal((await checkins(page)).length,0);
    await other.close();
  }

  try {
    await page.clock.setFixedTime(today(11));
    await page.goto(origin+'/');
    await click(page,'acceptConsent');
    await click(page,'checkin');
    assert.ok(!await card.isVisible());
    assert.ok(!await field.isVisible());
    assert.ok((await toggle.innerText()).includes(prompts[0][1]));
    await choose('mood',1);
    assert.ok(!await field.isVisible());
    await capture('empty');
    await submit.click();
    const blank = (await checkins(page))[0];
    assert.equal(blank.mood,1);
    assert.equal(blank.happyMoment||'','');

    await click(page,'checkin');
    assert.ok(!await card.isVisible());
    await toggle.click();
    assert.match(await page.locator('#happyPrompt').innerText(),/今天，有没有一件让你开心的小事？/);
    assert.equal(await field.getAttribute('maxlength'),'120');
    await field.fill('好'.repeat(121));
    assert.equal((await field.inputValue()).length,120);
    await field.fill('  '+moments[0]+'  ');
    for (const [mood,title,prompt] of prompts) {
      await choose('mood',mood);
      assert.ok((await toggle.innerText()).includes(title));
      assert.ok((await page.locator('#happyPrompt').innerText()).includes(prompt));
      assert.equal((await field.inputValue()).trim(),moments[0]);
    }
    await choose('mood',2);
    await choose('emotions','紧绷');
    await choose('tags','论文实验');
    await journal.fill(note);
    await toggle.click();
    assert.ok(!await field.isVisible());
    assert.ok((await form.innerText()).includes('已填，随打卡保存'));
    await toggle.click();
    assert.equal((await field.inputValue()).trim(),moments[0]);
    await toggle.click();
    await click(form,'checkinTalk');
    const confirm=page.locator('dialog[open] #confirmButton');
    await confirm.waitFor();
    const preview=await page.locator('#dialogBody').innerText();
    privateTextAbsent(preview);
    assert.match(preview,/紧绷低落.*论文实验/);
    assert.equal(requests.length,0);
    await confirm.click();
    await page.locator('#timeline .msg').filter({hasText:reply}).waitFor();
    assert.equal(requests.length,1);
    privateTextAbsent(JSON.stringify(requests));
    assert.match(requests[0].turns.at(-1).text,/紧绷低落.*论文实验/);
    const saved=(await checkins(page))[0];
    assert.equal(saved.note,note);
    assert.equal(saved.happyMoment,moments[0]);
    assert.equal(saved.mood,2);
    await page.clock.setFixedTime(today(12));
    await records(page);
    const item=entry(page,saved.uid);
    assert.ok(!await item.evaluate(node=>node.open));
    privateTextAbsent(await item.locator('summary').innerText());
    await expand(item);
    assert.ok((await item.innerText()).includes(moments[0]));
    assert.ok((await item.innerText()).includes(note));
    await click(page,'memo');
    await page.locator('#memoRhythm').check();
    const memo=await page.locator('#memoPreview').innerText();
    assert.match(memo,/论文实验/);
    privateTextAbsent(memo);

    await records(page);
    await click(page,'checkin');
    await closedCard();
    const [left,right]=await Promise.all([form.boundingBox(),card.boundingBox()]);
    if (width>=1000) assert.ok(right.x>=left.x+left.width-1,'Card should sit to the right');
    else assert.ok(right.y>=left.y+left.height-1,'Card should follow the save buttons');
    await choose('mood',2);
    await closedCard();
    await recallOne([moments[0]]);
    assert.match(await card.innerText(),/12\s*月\s*11\s*日/);
    await toggle.click();
    await field.fill(moments[1]);
    await journal.fill(note);
    await capture('single');
    await submit.click();
    await click(page,'checkin');
    await closedCard();
    await choose('mood',5);
    await toggle.click();
    await field.fill(moments[2]);
    await journal.fill(note);
    await submit.click();
    const htmlEntry=entry(page,(await checkins(page))[0].uid);
    await expand(htmlEntry);
    assert.ok((await htmlEntry.innerText()).includes(moments[2]));
    assert.equal(await htmlEntry.locator('b').count(),0);

    await click(page,'checkin');
    await closedCard();
    await choose('mood',1);
    await toggle.click();
    await field.fill(draft);
    await journal.fill(note);
    let last=await recallOne(moments);
    const stored=await checkins(page);
    for (let i=0;i<8;i++) {
      // Measure from immediately before activation, excluding Playwright's auto-scroll.
      const [before,after]=await recall.evaluate(async button=>{
        const y=scrollY;
        button.click();
        await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
        return [y,scrollY];
      });
      assert.equal(after,before,'Switching the quote must not scroll the page');
      const text=(await quote.textContent()).trim();
      assert.ok(moments.includes(text));
      assert.notEqual(text,last);
      assert.equal(await quote.locator('b').count(),0);
      assert.equal(await field.inputValue(),draft);
      assert.equal(await journal.inputValue(),note);
      last=text;
    }
    assert.deepEqual(await checkins(page),stored);
    await capture('multiple');
    await click(page,'maskProfile');
    assert.ok(!await recall.isVisible());
    await hiddenQuote();
    await click(page,'maskProfile');
    await closedCard();
    assert.equal(await field.inputValue(),draft);
    assert.equal(await journal.inputValue(),note);
    await recallOne(moments);
    await click(page,'home');
    assert.equal(await quote.count(),0);
    await click(page,'checkin');
    await closedCard();
    await crossTab();
    assert.equal(requests.length,1);
    assert.deepEqual(errors,[]);
    console.log('OK happy moments, privacy, random recall, editing and multi-tab updates',scenario);
  } finally {
    await context.close();
  }
}

(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_PATH});
  try {
    for (const [width,height] of [[1280,850],[375,812],[320,700]]) await inspect(browser,width,height);
  } finally {
    await browser.close();
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
