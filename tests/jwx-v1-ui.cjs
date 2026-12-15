// Run from the repository root with Playwright available: node tests/jwx-v1-ui.cjs
// CHROME_PATH optionally selects a system Chromium. UI_SNAPSHOTS is a directory.
const assert = require('node:assert/strict');
const path = require('node:path');
const {chromium} = require('playwright');

const html = path.resolve(process.cwd(), '心理中心智能体交互原型.html');
const origin = 'http://localhost';
const note = '私密便签仅供自己查看';
const reply = '我们可以先把今天最紧迫的一件事列出来。';
const nextStep = '明天用十分钟列出实验材料';
const strengths = '我能把任务拆分成小步骤';
const facts = ['学业压力', '休息少', '想梳理'].map(text => ({text, sources:[1]}));

async function inspect(browser, width, height) {
  const context = await browser.newContext({
    viewport:{width, height}, reducedMotion:'reduce', serviceWorkers:'block'
  });
  const page = await context.newPage();
  const scenario = `${width}×${height}`;
  page.setDefaultTimeout(5000);
  const errors = [];
  const requests = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {
    if (message.type() === 'error') errors.push(message.text());
  });
  // Intercept all browser requests, including requests made in new tabs.
  await page.context().route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === origin) {
      switch (url.pathname) {
        case '/': return route.fulfill({path:html});
        case '/favicon.ico': return route.fulfill({status:204});
        case '/api/status': return route.fulfill({json:{configured:true, model:'local-fixture'}});
        case '/api/school-consultation':
        case '/api/school-consultation/query':
          return route.fulfill({json:{schedule_expired:true, counselors:[], filters:{}, booking_notes:[]}});
        case '/api/chat/stream':
          requests.push(request.postDataJSON());
          return route.fulfill({
            contentType:'application/x-ndjson; charset=utf-8',
            body:JSON.stringify({type:'final', result:{reply, facts}})+'\n'
          });
      }
    }
    errors.push('Unexpected request: '+url.href);
    return route.abort();
  });

  const action = (name, scope = page) => scope.locator(`[data-action="${name}"]:visible`).first();
  const click = (name,scope) => scope?action(name,scope).click():require('./chat-controls.cjs')(page,name);
  const timeline = page.locator('#profileTimeline');
  const checkin = timeline.locator('details[data-kind=checkin]');
  const summary = timeline.locator('details[data-kind=summary]');
  const confirm = page.locator('dialog[open] #confirmButton');
  const chatReply = page.locator('#timeline .msg').filter({hasText:reply});
  async function check(name) {
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert.equal(overflow, 0, `${scenario} ${name} overflow`);
    assert.deepEqual(errors, [], `${scenario} ${name} browser errors`);
    if (process.env.UI_SNAPSHOTS) {
      const file = `v1-${name}-${width}.jpg`;
      await page.screenshot({path:path.join(process.env.UI_SNAPSHOTS, file), quality:85});
    }
  }
  async function choose(form, name, value) {
    const input = form.locator(`input[name="${name}"][value="${value}"]`);
    await input.waitFor({state:'attached'});
    if (!await input.isChecked()) {
      const label = input.locator('xpath=ancestor::label[1]');
      if (await label.count()) await label.click();
      else await input.check();
    }
    assert.ok(await input.isChecked(), scenario+' selection '+value);
  }
  async function records() {
    await click('mine');
    await click('myRecords');
  }
  async function expand(entry, expected) {
    await entry.waitFor();
    if (!await entry.evaluate(node => node.open)) await entry.locator('summary').first().click();
    const content = await entry.innerText();
    for (const text of expected) assert.ok(content.includes(text), scenario+' missing '+text);
  }
  async function helpfulState() {
    const button = summary.locator('[data-action=helpfulStep]');
    if (!await button.count()) {
      assert.match(await summary.innerText(), /有用/);
      return 'marked';
    }
    return button.evaluate(node => [node.getAttribute('aria-pressed'), node.innerText, node.disabled]);
  }
  async function verifyHistory(name) {
    await click('mine');
    await click('chatHistory');
    const saved = page.locator('[data-action=openChat]');
    await saved.waitFor();
    assert.equal(await saved.count(), 1, scenario+' saved conversation count');
    await saved.click();
    await chatReply.waitFor();
    const student = await page.locator('#timeline .msg.student').innerText();
    assert.match(student, /紧绷/);
    assert.match(student, /论文实验/);
    assert.ok(!student.includes(note), scenario+' note leaked into chat history');
    await check(name);
  }
  async function verifyMemo() {
    // Stub the two browser APIs so this test never touches the system clipboard or printer.
    await page.evaluate(() => {
      window.memoCalls = {copies:[], prints:0};
      Object.defineProperty(navigator, 'clipboard', {
        configurable:true,
        value:{async writeText(text) { window.memoCalls.copies.push(text); }}
      });
      window.print = () => { window.memoCalls.prints++; };
    });
    await click('memo');
    const builder = page.locator('#memoBuilder');
    const preview = builder.locator('#memoPreview');
    const focus = builder.locator('#memoFocus');
    const topic = '想先聊聊开题前的紧张感';
    const controls = builder.locator('.memo-actions button');
    async function verifyEmpty() {
      assert.equal(await preview.textContent(), '', scenario+' empty memo preview');
      assert.equal(await focus.inputValue(), '');
      assert.equal(await builder.locator('input:checked').count(), 0);
      assert.equal(await controls.count(), 4);
      assert.ok(await controls.evaluateAll(buttons => buttons.every(button => button.disabled)));
    }
    async function download(name, extension) {
      const [file] = await Promise.all([page.waitForEvent('download'), click(name, builder)]);
      assert.equal(path.extname(file.suggestedFilename()), extension);
      const chunks = [];
      for await (const chunk of await file.createReadStream()) chunks.push(chunk);
      return Buffer.concat(chunks).toString('utf8');
    }

    await verifyEmpty();
    await focus.fill(topic);
    assert.ok((await preview.textContent()).includes(topic));
    assert.ok(!(await preview.textContent()).includes(nextStep));
    await builder.locator('input[name=memoSummary]').check();
    assert.ok((await preview.textContent()).includes(nextStep));
    assert.ok(!(await preview.textContent()).includes('GAD-7'));
    await builder.locator('input[name=memoAssessment]').check();
    assert.match(await preview.textContent(), /GAD-7.*0 \/ 21/);
    assert.ok(!(await preview.textContent()).includes('常见情境'));
    await builder.locator('#memoRhythm').check();
    await preview.waitFor();
    const text = await preview.textContent();
    for (const fragment of [topic, nextStep, '近 14 天', '常见情境', '论文实验']) {
      assert.ok(text.includes(fragment), scenario+' missing memo content '+fragment);
    }
    assert.ok(!text.includes(note), 'Private note leaked into memo');
    await check('memo');

    await click('memoCopy', builder);
    assert.deepEqual(await page.evaluate(() => window.memoCalls.copies), [text]);
    assert.equal(await download('memoTxt', '.txt'), text);
    const markdown = await download('memoMd', '.md');
    assert.match(markdown, /^# /);
    assert.equal(markdown.slice(2).replace(/^    /gm, ''), text, 'Markdown differs from preview');

    await click('memoPrint', builder);
    assert.equal(await page.evaluate(() => window.memoCalls.prints), 1);
    await page.emulateMedia({media:'print'});
    try {
      assert.ok(await preview.isVisible(), scenario+' missing printable memo');
      assert.equal(await preview.innerText(), text);
      assert.equal(await builder.locator('button:visible, input:visible, textarea:visible').count(), 0);
      const pdf = await page.pdf({format:'A4', preferCSSPageSize:true});
      // Chromium writes each page as a /Page object, distinct from the /Pages tree.
      const pages = pdf.toString('latin1').match(/\/Type\s*\/Page\b/g) || [];
      assert.equal(pages.length, 1, scenario+' memo PDF page count');
    } finally {
      await page.emulateMedia({media:'screen'});
    }
    await click('memoReset', builder);
    await verifyEmpty();
    assert.equal(requests.length, 1, 'Memo actions must stay local');
    await check('memo-reset');
    await records();
  }

  async function verifyAssessmentAndEditing() {
    await click('features');
    await click('assessment');
    await page.locator('[data-action=startQuestionnaire][data-id=gad7]').click();
    const questions=page.locator('#questionnaireForm');
    for(let i=0;i<7;i++)await questions.locator('input[name=q'+i+'][value="0"]').check();
    await questions.locator('button[type=submit]').click();
    const savedScores=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('jiaowoxin_student_profile_v1')).assessmentHistory);
    assert.equal((await savedScores()).length,0);
    await click('saveQuestionnaire');
    const scores=await savedScores();
    assert.equal(scores.length,1);
    assert.ok(scores[0].savedAt && !Object.hasOwn(scores[0],'answers'));
    await page.reload();
    await records();
    const score=timeline.locator('details[data-kind=assessment]');
    await expand(score,['GAD-7','0 / 21']);
    assert.equal(await timeline.locator('details[data-kind]').count(),3);
    await page.locator('[data-action=recordFilter][data-id=checkin]').click();
    await page.selectOption('#recordTag','论文实验');
    assert.equal(await timeline.locator('details[data-kind]').count(),1);
    await expand(checkin,[note]);
    await click('editRecord',checkin);
    await page.locator('#checkinForm [name=note]').fill(note+' <b>修改</b>');
    await page.locator('#checkinForm button[type=submit]').click();
    await expand(checkin,['<b>修改</b>']);
    assert.equal(await checkin.locator('b').count(),0);
    await expand(summary,[nextStep]);
    await click('editRecord',summary);
    await page.fill('#summaryForm [name=thoughts]','试着写下担心的事情');
    const slider=page.locator('#summaryForm [name=suds]');
    await slider.press('End');
    await slider.press('Home');
    await page.locator('#summaryForm button[type=submit]').click();
    await expand(summary,['本人确认稿','试着写下担心的事情','主观困扰度：0 / 10',nextStep]);
    assert.equal(await summary.locator('[data-action=helpfulStep]').getAttribute('aria-pressed'),'true');
    await check('edited');
  }

  try {
    await page.goto(origin+'/');
    await page.locator('#autoSaveChats').check();
    await click('acceptConsent');
    await records();
    await click('checkin');
    const form = page.locator('#checkinForm');
    await choose(form, 'mood', '2');
    await choose(form, 'emotions', '紧绷');
    await choose(form, 'tags', '论文实验');
    await form.locator('textarea[name=note]').fill(note);
    await check('checkin');
    await form.locator('button[type=submit]').click();
    await checkin.waitFor();
    assert.equal(requests.length, 0, 'Saving a check-in must stay local');
    assert.equal(await checkin.evaluate(node => node.open), false, 'Check-in starts collapsed');
    await check('timeline');
    await expand(checkin, ['紧绷', '论文实验', note]);
    await check('checkin-details');
    await click('chatCheckin', checkin);
    await confirm.waitFor();
    assert.equal(requests.length, 0, 'Sharing requires explicit confirmation');
    await confirm.click();
    await chatReply.waitFor();
    assert.equal(requests.length, 1);
    const turn = requests[0].turns.at(-1);
    assert.equal(turn.role, 'student');
    assert.match(turn.text, /紧绷/);
    assert.match(turn.text, /论文实验/);
    assert.ok(!JSON.stringify(requests[0]).includes(note), 'Private note leaked into model payload');
    await check('chat');

    await click('summary');
    const summaryForm = page.locator('#summaryForm');
    await summaryForm.locator('[name=nextStep]').fill(nextStep);
    await summaryForm.locator('[name=strengths]').fill(strengths);
    await choose(summaryForm, 'emotions', '紧绷');
    await check('summary');
    await summaryForm.locator('button[type=submit]').click();
    await expand(summary, [nextStep, strengths, '紧绷']);
    const before = await helpfulState();
    await click('helpfulStep', summary);
    await expand(summary, [nextStep]);
    const marked = await helpfulState();
    assert.notDeepEqual(marked, before, 'Marking a step as helpful must update its state');
    await check('helpful');

    await page.reload();
    await records();
    await expand(checkin, ['紧绷', '论文实验', note]);
    await expand(summary, [nextStep, strengths, '紧绷']);
    assert.deepEqual(await helpfulState(), marked, 'Helpful state must persist');
    await check('restored');
    await verifyHistory('history');

    await verifyAssessmentAndEditing();
    await verifyMemo();
    // Deleting a check-in must invalidate a memo open in another tab.
    const other=await page.context().newPage();
    other.setDefaultTimeout(5000);
    await other.goto(origin+'/');
    for(const action of ['acceptConsent','mine','myRecords','memo']){
      await require('./chat-controls.cjs')(other,action);
    }
    await other.locator('#memoRhythm').check();
    assert.match(await other.locator('#memoPreview').textContent(),/论文实验/);
    await other.locator('#memoFocus').fill('还在整理的话题');
    await click('features');
    await click('groupWorkshops');
    await click('join');
    await confirm.click();
    await click('features');
    await click('wellnessRooms');
    await click('bookRoom');
    await page.locator('dialog select[name=weekday]').selectOption({label:'周四'});
    await page.locator('dialog input[name=time]').fill('15:00');
    await confirm.click();
    await other.waitForFunction(()=>state.joined && state.roomBooking?.time==='周四 15:00');
    const draft=await other.locator('#memoPreview').textContent();
    assert.match(draft,/还在整理的话题/);
    assert.doesNotMatch(draft,/周四 15:00|团辅意向/);
    await records();
    assert.equal(await timeline.locator('details[data-kind]').count(),3);
    await expand(checkin,[note]);
    await click('deleteRecord',checkin);
    await confirm.click();
    await confirm.waitFor({state:'hidden'});
    assert.equal(await checkin.count(),0);
    await other.locator('#profileTimeline').waitFor();
    assert.equal(await other.locator('#memoBuilder,details[data-kind=checkin]').count(),0);
    await other.close();
    assert.equal(await timeline.locator('details[data-kind]').count(),2);
    await click('clearProfile');
    await confirm.click();
    await confirm.waitFor({state:'hidden'});
    await page.reload();
    await records();
    assert.equal(await timeline.locator('details[data-kind]').count(), 0, 'Deleted entries returned');
    await check('cleared');
    await click('mine');
    await click('myBookings');
    assert.match(await page.locator('main').innerText(),/周四 15:00/);
    await click('mine');
    await click('myActivities');
    await action('leaveWorkshop').waitFor();
    await click('mine');
    await click('clearLocalProfile');
    await confirm.click();
    await confirm.waitFor({state:'hidden'});
    assert.equal(await page.evaluate(()=>localStorage.getItem('jiaowoxin_student_profile_v1')),null);
    await verifyHistory('history-after-clear');
    assert.equal(requests.length, 1, 'Only confirmed sharing may call the model');
    console.log('OK profile and chat history', scenario);
  } finally {
    await context.close();
  }
}

(async () => {
  const browser = await chromium.launch({executablePath:process.env.CHROME_PATH});
  try {
    for (const view of [[1280,850], [375,812]]) await inspect(browser, ...view);
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
