// Only JWX_TEST_LIVE=1 authorizes synthetic examples to be sent to the school model.
const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const {once} = require('node:events');
const {mkdtemp,rm} = require('node:fs/promises');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {setTimeout:delay} = require('node:timers/promises');
const {chromium} = require('playwright');
const live = process.env.JWX_TEST_LIVE === '1';
const port = Number(process.env.JWX_TEST_PORT || 33894);
assert.ok(Number.isInteger(port) && port >= 1024 && port <= 65535);
const origin = 'http://127.0.0.1:' + port;
const note = '今天在图书馆复习完了课程，准备给自己放个假';
const moment = '在湖边看见了小鸭子';
const synthetic = 'Only-a-test-password-499';
const click = (page,action) => page.locator('[data-action="'+action+'"]:visible').first().click();

async function run(){
  const dir = await mkdtemp(join(tmpdir(),'jwx-integration-'));
  const problems = [];
  let browser, proc, done;
  async function start(){
    const env = {...process.env};
    for (const key of ['JWX_MASTER_KEY','JWX_ORIGIN','JWX_DATA_DIR','JWX_CAMPUS_FORWARD_POLICY']) delete env[key];
    proc = spawn(process.env.JWX_PYTHON || '.venv/bin/python',
      ['start_competition.py','--port',String(port),'--directory','--data-dir',dir,...(live?['--school-model']:[])],
      {env,stdio:['ignore','ignore','inherit']});
    done = once(proc,'exit');
    for(let i=0;i<180;i++){
      if(proc.exitCode!==null)break;
      const status = await fetch(origin+'/api/session').catch(()=>null);
      if(status?.ok){
        const session = await status.json();
        assert.ok(session.independent && !session.preview);
        assert.equal(session.modelAvailable,live);
        return;
      }
      await delay(200);
    }
    throw Error('Could not start the test instance');
  }
  async function stop(){
    if(proc && proc.exitCode===null && !proc.signalCode)proc.kill('SIGTERM');
    if(done)await done;
  }
  async function open(width,mode,name){
    const context = await browser.newContext({viewport:{width,height:870},isMobile:width<700,
      hasTouch:width<700,timezoneId:'Asia/Shanghai',reducedMotion:'reduce'});
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    page.on('pageerror',err=>problems.push(err.message));
    await page.goto(origin+'/');
    if(mode!=='guest'){
      await click(page,mode);
      await page.fill('#username',name);
      await page.fill('#password',synthetic);
      await click(page,'member-submit');
    }
    if(mode!=='login'){
      await page.check('#core');
      assert.equal(await page.isChecked('#model'),false);
      if(live)await page.check('#model');
      await click(page,mode==='guest'?'guest':'consent');
    }
    await page.waitForURL(origin+'/space');
    await page.locator('#chat').waitFor();
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
    assert.equal(await page.isVisible('#spaceGuest'),mode==='guest');
    return page;
  }
  async function ask(page){
    const text='快期末了，我坐下复习就会分心，有什么简单的办法让我开始？';
    const pending=page.waitForResponse(r=>r.url().endsWith('/api/chat/stream'),{timeout:90000});
    await page.fill('#chat',text);
    await page.press('#chat','Enter');
    const response=await pending;
    assert.equal(response.status(),200);
    const final=(await response.text()).trim().split('\n').map(JSON.parse).at(-1);
    assert.equal(final.type,'final');
    assert.ok(final.result.reply.length>5);
    await page.getByText(final.result.reply.slice(0,8),{exact:false}).last().waitFor();
    console.log('School model stream rendered, characters:',final.result.reply.length);
  }
  async function records(page){
    await click(page,'mine');await click(page,'myRecords');
    await page.locator('#moodCalendar').waitFor();
    return page.locator('#profileTimeline details[data-kind=checkin]');
  }
  try{
    await start();
    browser=await chromium.launch({executablePath:process.env.CHROME_PATH||undefined});
    const guest=await open(375,'guest');
    if(live) await ask(guest);
    await click(guest,'checkin');
    await guest.locator('#dialog[open] .guest-actions').waitFor();
    await click(guest,'close');
    await guest.click('#spaceExit');await guest.waitForURL(origin+'/');
    await guest.context().close();

    const a=await open(1360,'register','First_A');
    await click(a,'checkin');
    await a.click('label:has(input[name=mood][value="4"])');
    await a.click('#happyToggle');
    await a.fill('#happyMoment',moment);
    await a.fill('#checkinForm textarea[name=note]',note);
    const saved=a.waitForResponse(r=>r.url().endsWith('/api/records') && (r.request().postData()||'').includes(note));
    await a.click('#checkinForm button[type=submit]');
    const confirmed=await saved;
    assert.equal(confirmed.status(),200);
    const snapshot=confirmed.request().postDataJSON().data;
    assert.equal(JSON.parse(snapshot.jiaowoxin_student_profile_v1).checkins[0].happyMoment,moment);
    await confirmed.finished();
    await a.context().close();
    await stop();
    console.log('Saved to isolated database. Restarting service.');
    await start();

    const b=await open(390,'register','Second_B');
    assert.equal(await (await records(b)).count(),0);
    assert.ok(!(await b.locator('body').textContent()).includes(note));
    const again=await open(390,'login','first_a');
    const rows=await records(again);
    assert.equal(await rows.count(),1);
    await rows.first().locator('summary').first().click();
    await rows.first().locator('.entry-moment .quote').waitFor();
    const visible=await rows.first().innerText();
    assert.ok(visible.includes(note) && visible.includes(moment));
    assert.equal(await again.evaluate(()=>localStorage.length+sessionStorage.length),0);
    if(live){
      const panel=again.locator('#growthReview');
      const review=key=>panel.locator('[data-review="'+key+'"]').first().click();
      await review('open');
      const group=panel.locator('[data-group=note]');
      if(!await group.evaluate(e=>e.open))await group.locator('summary').click();
      await group.locator('input').first().check();
      await review('preview');
      await panel.getByText('核对本次内容').first().waitFor();
      assert.ok(!(await panel.innerText()).includes(moment));
      const pending=again.waitForResponse(r=>r.url().endsWith('/api/review/generate'),{timeout:90000});
      await review('generate');
      const result=await pending;
      assert.equal(result.status(),200);
      const {draft}=await result.json();
      console.log('Growth review mode:',draft.mode);
      assert.ok(['remote','fallback'].includes(draft.mode));
      await review('save');
      await panel.getByText('已保存到个人心理档案。').waitFor();
    }
    assert.deepEqual(problems,[]);
    console.log('PASS guest, registration, isolation, restart, fresh browser login, check-in & happy moment');
  }finally{
    await browser?.close();
    await stop();
    await rm(dir,{recursive:true,force:true});
  }
}
run().catch(e=>{console.error(e);process.exitCode=1});
