// From the repository root, with Playwright: node tests/campus-flow.cjs
// Set JWX_TEST_MOBILE=1 to use a narrow touch viewport instead of the desktop size.
// Starts an isolated --preview server, never a school login or a real model.
const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const {once} = require('node:events');
const {setTimeout: delay} = require('node:timers/promises');
const {chromium} = require('playwright');

const port = Number(process.env.JWX_TEST_PORT || 8782);
assert.ok(Number.isInteger(port) && port >= 1024 && port <= 65535);
const address = host => 'http://' + host + ':' + port;
const user = address('localhost'), school = address('127.0.0.1');
const admin = address('admin.localhost'), guide = address('guide.localhost');
const origins = new Set([user, school, admin, guide]);
const noteA = '甲的合成随记', noteB = '乙的合成随记', oldNote = '旧版合成随记';
const momentA = '甲在思源湖边看到了合成晚霞';
const old = {
  jiaowoxin_student_profile_v1: JSON.stringify({
    schemaVersion:2, checkins:[{uid:'a'.repeat(32), savedAt:Date.now(), mood:3,
      note:oldNote, emotions:[], tags:[]}], assessmentHistory:[], archive:[]
  }),
  ['jiaowoxin_chat_v1:'+'b'.repeat(32)]:JSON.stringify({title:'旧版合成对话'})
};

async function waitForPreview(proc) {
  const timeout = Date.now()+30000;
  while (Date.now()<timeout) {
    assert.ok(proc.exitCode===null && !proc.signalCode, 'The preview server stopped at startup');
    try {
      const response = await fetch(user+'/api/session',{redirect:'error',signal:AbortSignal.timeout(1000)});
      if (response.ok && (await response.json()).preview === true) return;
    } catch { /* still starting */ }
    await delay(150);
  }
  throw Error('The isolated preview server did not become ready');
}

async function exercise(browser) {
  const mobile=process.env.JWX_TEST_MOBILE==='1';
  const context = await browser.newContext({
    viewport:mobile?{width:375,height:812}:{width:1280,height:850},isMobile:mobile,hasTouch:mobile,
    timezoneId:'Asia/Shanghai', reducedMotion:'reduce',
    serviceWorkers:'block', storageState:{cookies:[],origins:[{
      origin:user,localStorage:Object.entries(old).map(([name,value])=>({name,value}))
    }]}
  });
  const errors = [];
  context.setDefaultTimeout(6500);
  context.on('page',p=>p.on('pageerror',err=>errors.push(err.name)));
  context.on('console',m=>{if(m.text()==='legacy-access')errors.push('legacy storage access')});
  // Observe old browser records without replacing their values or the HTTP API.
  await context.addInitScript(() => {
    for(const operation of ['getItem','setItem','removeItem','clear','key']) {
      const native = Storage.prototype[operation];
      Storage.prototype[operation] = function(key,...args) {
        if(['clear','key'].includes(operation)||String(key).startsWith('jiaowoxin'))
          console.warn('legacy-access');
        return native.call(this,key,...args);
      };
    }
  });
  await context.route('**/*',async route=>{
    const request=route.request(), url = new URL(request.url());
    if(!origins.has(url.origin)) {
      errors.push('unexpected network destination'); return route.abort();
    }
    if(url.origin===guide) {
      if(await request.headerValue('cookie')) errors.push('cookie on public guide');
      if(await request.headerValue('referer') && request.isNavigationRequest()) errors.push('referrer on guide');
    }
    if([noteA,noteB,oldNote,momentA].some(text=>decodeURI(url.href).includes(text)))errors.push('note in URL');
    const body=request.postData()||'';
    if(body.includes(oldNote))errors.push('legacy note transmitted');
    if((url.origin!==user||url.pathname!=='/api/records')&&body.includes(momentA))
      errors.push('personal check-in appeared outside the owner archive');
    return route.continue();
  });
  const page = await context.newPage();
  const action = (name,root=page)=>root.locator('[data-action="'+name+'"]:visible').first();
  const click = (name,root)=>action(name,root).click();
  const popup = page.locator('#confirm[open]');
  const entries = page.locator('#profileTimeline details[data-kind=checkin]');
  const locationIs = (origin,path)=>url=>url.origin===origin && url.pathname===path;
  let commonDevice=false;
  async function login(identity,p=page,shared=false) {
    await action('login',p).waitFor();
    await p.locator('.preview').waitFor();
    if(shared) {
      await p.locator('#shared').check();
      commonDevice=true;
    }
    await click('login',p);
    const choice=p.locator('button[name="identity"][value="'+identity+'"]');
    await choice.waitFor();
    assert.ok(new URL(p.url()).origin===school,'Preview authentication uses a separate host');
    if(commonDevice) assert.match(await p.locator('main p').innerText(),/重新验证身份/);
    await choice.click();
  }
  async function space(first=false) {
    if(first) {
      await page.locator('#core:visible,[data-action=sign]:visible').first().waitFor();
      if(await action('sign').isVisible()) await click('sign');
      assert.ok(!await page.isChecked('#core') && !await page.isChecked('#model'));
      await page.check('#core');
      await click('consent');
    } else {
      await page.locator('[data-action=mine]:visible,[data-action=space]:visible').first().waitFor();
      if(await action('space').isVisible()) await click('space');
    }
    await page.waitForURL(locationIs(user,'/space'));
    await action('mine').waitFor();
  }
  async function account() {
    await click('mine');
    await page.locator('a[href="/account"]:visible').first().click();
    await page.waitForURL(locationIs(user,'/account'));
    await action('withdraw').waitFor();
  }
  async function checkRecords(note) {
    await click('mine'); await click('myRecords');
    await page.locator('#moodCalendar').waitFor();
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth - innerWidth),0);
    assert.equal(await page.locator('#backupPanel,#backupFile,[data-action=toggleBackup]').count(),0);
    assert.doesNotMatch(await page.locator('body').innerText(),/JSON/i);
    assert.equal(await entries.count(),note?1:0);
    if(note) {
      assert.ok(!(await entries.first().innerText()).includes(momentA));
      await entries.first().locator('summary').first().click();
      assert.ok((await entries.first().innerText()).includes(note),'Only the owner sees the saved note');
      if(note===noteA) await entries.first().locator('.entry-moment .quote').waitFor();
      assert.equal((await entries.first().innerText()).includes(momentA),note===noteA);
    }
    const text=await page.locator('body').textContent();
    for(const other of [noteA,noteB,oldNote].filter(m=>m!==note))
      assert.ok(!text.includes(other),'An unrelated record appeared');
    assert.equal(await page.evaluate(()=>sessionStorage.length),0);
    assert.deepEqual(await page.evaluate(()=>({...localStorage})),old);
    assert.deepEqual(errors,[]);
  }
  async function save(note) {
    await click('checkin');
    const form=page.locator('#checkinForm');
    await form.waitFor();
    assert.ok(!await page.locator('#happyCard').isVisible());
    assert.ok(!(await page.locator('body').textContent()).includes(momentA));
    await form.locator('input[name=mood][value="4"]').locator('xpath=ancestor::label[1]').click();
    if(note===noteA) {
      await form.locator('#happyToggle').click();
      await form.locator('#happyMoment').fill('  '+momentA+'　');
      await form.locator('#happyToggle').click();
    }
    await form.locator('textarea[name=note]').fill(note);
    const [response] = await Promise.all([
      page.waitForResponse(r=>(r.request().postData()||'').includes(note)),
      form.locator('button[type=submit]').click()
    ]);
    assert.ok(response.ok(),'The preview server must accept the check-in');
    if(note===noteA) {
      const snapshot=response.request().postDataJSON().data;
      const profile=JSON.parse(snapshot.jiaowoxin_student_profile_v1);
      assert.equal(profile.checkins[0].happyMoment,momentA);
    }
    await response.finished();
    await entries.first().waitFor();
  }
  async function checkMoment(owner) {
    await click('checkin');
    await page.locator('#checkinForm').waitFor();
    const card=page.locator('#happyCard');
    assert.equal(await card.isVisible(),owner);
    assert.ok(!(await page.locator('body').textContent()).includes(momentA));
    if(owner) {
      await card.locator('#happyRecall').click();
      await card.locator('#happyQuote').waitFor();
      assert.equal((await card.locator('#happyQuote').textContent()).trim(),momentA);
      assert.ok(!(await card.innerText()).includes(noteA));
    }
  }
  async function logout() {
    await click('logout');
    await action('login').waitFor();
    assert.ok(new URL(page.url()).origin===user);
    await page.getByText(/学校统一认证退出尚未确认/).waitFor();
    await page.getByRole('link',{name:'退出学校统一认证'}).waitFor();
  }
  async function openGuide() {
    const [publicPage] = await Promise.all([
      page.waitForEvent('popup'),page.locator('footer a[target="_blank"]').first().click()
    ]);
    await publicPage.waitForURL(locationIs(guide,'/'));
    await publicPage.locator('h1').waitFor();
    assert.ok(await publicPage.evaluate(()=>!window.opener&&!document.referrer));
    await publicPage.locator('#question').fill('怎么预约学校心理咨询？');
    await publicPage.locator('#ask .primary').click();
    await publicPage.locator('#result p').waitFor();
    assert.ok((await publicPage.locator('#result p').innerText()).length>0);
    await publicPage.close();
  }
  try {
    await page.goto(user+'/');
    await click('guest'); await openGuide(); await click('return');
    await login('cancel'); await action('login').waitFor();
    await page.getByText('已取消认证。').waitFor();
    await login('inactive'); await action('login').waitFor();
    await page.getByText(/本次学校认证未完成/).waitFor();
    await login('student-a',page,true);
    await space(true); await checkRecords(); await save(noteA);
    await account(); await openGuide();
    await click('enable'); await click('model',popup);
    await action('disable').waitFor();
    await page.reload();
    await click('disable'); await action('enable').waitFor();
    await logout();
    console.log('PASS guest, guide, initial consent, check-in, model opt-in/out and sign-out');

    await login('student-b'); await space(true);
    await checkRecords(); await save(noteB); await account(); await logout();
    await login('student-a'); await space();
    await checkRecords(noteA);
    await checkMoment(true);
    console.log('PASS account separation, re-login, private happy moment, calendar and no legacy imports');

    const staff=await context.newPage();
    await staff.goto(admin+'/');
    await login('no-mfa',staff); await action('login',staff).waitFor();
    await login('security-a',staff);
    await staff.waitForURL(locationIs(admin,'/console'));
    await staff.locator('#console .heading h1').waitFor();
    assert.ok(!(await staff.locator('body').textContent()).includes(noteA));
    assert.ok(!(await staff.locator('body').textContent()).includes(momentA));

    await page.reload(); await space();
    await checkRecords(noteA);
    const earlierTab=await context.newPage();
    await earlierTab.goto(user+'/space');
    await click('mine',earlierTab); await click('myRecords',earlierTab);
    const exposed=earlierTab.locator('#profileTimeline details[data-kind=checkin]');
    await exposed.locator('summary').click();
    assert.ok((await exposed.innerText()).includes(noteA));
    await account();
    await click('withdraw'); await click('cancel',popup); await action('withdraw').waitFor();
    await click('withdraw'); await click('remove',popup);
    await action('review').waitFor();
    await earlierTab.locator('#spaceCover .row').waitFor();
    assert.equal(await earlierTab.locator('#app').textContent(),'');
    await earlierTab.close();
    await logout(); await login('student-a');
    await action('review').waitFor();
    await space(true); await checkRecords();
    await checkMoment(false);
    await account(); await logout();
    await login('student-b'); await space();
    await checkRecords(noteB);
    await checkMoment(false);
    console.log('PASS force reauthentication, MFA rejection, cross-tab withdrawal and clean re-consent');
    await staff.locator('#logout').click();
    await staff.waitForURL(locationIs(admin,'/'));
    await action('login',staff).waitFor();
    await staff.close();
    await page.reload(); await space();
    await checkRecords(noteB); await logout();
    assert.deepEqual(errors,[]);
    console.log('PASS independent staff sign-out, unaffected peer and direct student sign-out');
  } finally {
    await context.close();
  }
}

async function run(test=exercise) {
  // Only drive the fresh server started by this test. Preview uses temporary state.
  const probe = require('node:net').createServer().listen(port,'127.0.0.1');
  await once(probe,'listening');
  await new Promise(resolve=>probe.close(resolve));
  const proc=spawn(process.env.JWX_PYTHON || '.venv/bin/python',
    ['start_campus.py','--preview','--port',String(port)],
    {stdio:'ignore',env:{PATH:process.env.PATH,PYTHONDONTWRITEBYTECODE:'1'}});
  await once(proc,'spawn');
  const done=once(proc,'exit');
  let browser;
  try {
    await waitForPreview(proc);
    browser=await chromium.launch({
      executablePath:process.env.CHROME_PATH || undefined,
      args:['--host-resolver-rules=MAP admin.localhost 127.0.0.1, MAP guide.localhost 127.0.0.1, MAP localhost 127.0.0.1']
    });
    await test(browser,user);
  } finally {
    if(proc.exitCode===null && !proc.signalCode)proc.kill('SIGTERM');
    await browser?.close();
    await done;
  }
}
module.exports={run};
if(require.main===module)run().catch(error=>{
  // Never print callback parameters, cookies, or credentials.
  console.error(String(error.message).split('\n')[0].replace(/\?[^\s]*/g,'?...'),
    error.stack?.split('\n').filter(s=>s.includes('campus-flow.cjs:')).join('\n'));
  process.exitCode=1;
});
