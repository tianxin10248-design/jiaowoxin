// From the repo root: node tests/gate-ui.cjs. No requests leave these isolated contexts.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');

const origin = 'https://student.example';
const shell = '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/gate.css"><main id="gate"></main><dialog id="confirm"></dialog><script src="/gate.js"></script>';
const snapshots = process.env.UI_SNAPSHOTS;
async function exercise(browser,width,height) {
  const context = await browser.newContext({
    viewport:{width,height},serviceWorkers:'block',colorScheme:width===320?'dark':'light',
    reducedMotion:'reduce',timezoneId:'Asia/Shanghai'
  });
  const page = await context.newPage(), errors=[], posts=[];
  page.setDefaultTimeout(4000);
  page.on('pageerror',err=>errors.push(err.message));
  const now=Math.floor(Date.now()/1000);
  let state = {authenticated:false,domain:'student',preview:true,csrf:'synthetic',
    shared:false,guide:'https://guide.example/',hotline:'https://support.example/',
    version:'core1',modelVersion:'remote1',core:false,model:false,modelAvailable:true,
    now,expires:now+1800,idle:now+1800,absolute:now+7200};
  let failure=0;
  await context.route('**/*',async route=>{
    const request=route.request();
    const url=new URL(request.url());
    if(url.origin!==origin) {errors.push('unexpected origin');return route.abort()}
    if(request.method()==='GET'){
      if(url.pathname==='/'||url.pathname==='/account')return route.fulfill({body:shell,contentType:'text/html'});
      if(['/space','/console','/school-test'].includes(url.pathname))return route.fulfill({body:'next'});
      if(['/gate.js','/gate.css'].includes(url.pathname))return route.fulfill({path:path.resolve('campus/web'+url.pathname)});
      if(url.pathname==='/api/session')return route.fulfill({json:state});
      if(url.pathname==='/favicon.ico')return route.fulfill({status:204});
    }
    if(request.method()==='POST') {
      assert.equal(request.headers()['x-csrf-token'],state.csrf);
      const data=request.postDataJSON(), api=url.pathname;
      posts.push({api,data});
      if(failure)return route.fulfill({status:failure,json:{detail:'测试期间暂时不可用'}});
      if(['/auth/start','/auth/logout','/auth/close'].includes(api))return route.fulfill({json:{redirect:'/school-test'}});
      if(api==='/api/withdraw')state={...state,core:false,model:false,withdrawn:true,jobs:[{status:'pending',created:now}]};
      else if(api==='/api/consent')state={...state,core:true,model:data.model,withdrawn:false};
      else if(api==='/api/model')state={...state,model:data.enabled};
      else if(api==='/api/renew')state={...state,idle:now+1800,expires:now+1800};
      else if(api!=='/api/review')errors.push('unexpected write');
      return route.fulfill({json:{}});
    }
    errors.push('unexpected route');return route.abort();
  });
  const action=(id,root=page)=>root.locator('[data-action="'+id+'"]:visible').first();
  const click=(id,root)=>action(id,root).click();
  const dialog=page.locator('dialog');
  const goto=async(url='/')=>{await page.goto(origin+url);await page.locator('h1').waitFor()};
  const check=async name=>{
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth),0,width+' overflow '+name);
    assert.ok(await action('help').isVisible());
    assert.deepEqual(errors,[]);
    assert.equal(await page.evaluate(()=>localStorage.length+sessionStorage.length),0);
    if(snapshots) {
      fs.mkdirSync(snapshots,{recursive:true});
      await page.screenshot({path:path.join(snapshots,'gate-'+width+'-'+name+'.jpg'),quality:86,fullPage:true});
    }
  };
  try {
    await page.clock.install({time:new Date(now*1000)});
    await goto('/#help');
    await dialog.locator('a[href^="tel:"]').waitFor();
    await page.keyboard.press('Escape');
    await goto('/?view=https://other.example');
    await check('welcome');
    assert.equal(await page.locator('.copy h1').innerText(),'心里的话，\n可以慢慢说。');
    assert.equal(await page.locator('.preview').count(),1);
    assert.match(await page.locator('.login .preview').innerText(),/虚构身份.*远程模型/);
    const copy = await page.locator('.copy').boundingBox();
    const login = await page.locator('.login').boundingBox();
    assert.ok(width>800 ? copy.x+copy.width<=login.x : copy.y+copy.height<=login.y);
    const enter = await action('login').boundingBox();
    const skip = await action('guest').boundingBox();
    assert.equal(enter.width,skip.width);
    assert.ok(enter.x+enter.width<=skip.x || enter.y+enter.height<=skip.y);
    await action('help').focus();await page.keyboard.press('Enter');
    await dialog.locator('a[href="https://support.example/"]').waitFor();
    await page.keyboard.press('Escape');
    await click('privacy');
    assert.match(await dialog.innerText(),/真实姓名/);
    await click('cancel');
    await click('guest');
    const external=page.locator('footer a').first();
    assert.equal(await external.getAttribute('href'),'https://guide.example/');
    assert.equal(await external.getAttribute('target'),'_blank');
    assert.match(await external.getAttribute('rel'),/noreferrer/);
    await click('return');
    assert.equal(posts.length,0);
    await page.locator('#shared').check();
    failure=503;
    await click('login');
    await page.getByRole('alert').filter({hasText:'暂时不可用'}).waitFor();
    assert.deepEqual(posts.at(-1),{api:'/auth/start',data:{shared:true,view:'home'}});
    assert.equal(posts.length,1);
    failure=0;
    await click('login');
    await page.waitForURL(origin+'/school-test');

    state={...state,authenticated:true,shared:true};
    state.hasCoreConsent=true;
    await goto('/account');
    await page.getByText(/核心服务协议已更新/).waitFor();
    await action('withdraw').waitFor();
    state.hasCoreConsent=false;
    await goto();
    assert.equal(await page.locator('#core').isChecked(),false);
    assert.equal(await page.locator('#model').isChecked(),false);
    await check('consent');
    assert.ok(await page.locator('.status .preview').isVisible());
    assert.equal((await action('consent').boundingBox()).width,(await action('account').boundingBox()).width);
    await click('consent');
    await page.getByRole('alert').filter({hasText:'请先确认'}).waitFor();
    await page.locator('#core').check();
    await click('consent');
    await page.waitForURL(origin+'/space');
    assert.deepEqual(posts.at(-1),{api:'/api/consent',data:{core:true,model:false,version:'core1',modelVersion:'remote1'}});
    state={...state,expires:now+140,idle:now+140};
    await goto('/account');
    await check('account');
    await click('renew');
    await action('renew').waitFor({state:'hidden'});
    assert.deepEqual(posts.at(-1),{api:'/api/renew',data:{}});
    const beforePoll=posts.length;
    state={...state,warning:now+300};
    await page.clock.fastForward(31000);
    await page.getByText(/校方资格同步暂时中断/).waitFor();
    assert.equal(posts.length,beforePoll);
    state={...state,warning:0};
    await click('enable');
    await click('model');
    await action('disable').waitFor();
    assert.deepEqual(posts.at(-1),{api:'/api/model',data:{enabled:true,version:'remote1'}});
    await click('disable');
    await action('enable').waitFor();
    await click('withdraw');
    assert.equal(await dialog.locator(':focus').getAttribute('data-action'),'cancel');
    await click('cancel');
    assert.ok(state.core);
    await click('withdraw');
    await click('remove');
    await action('review').waitFor();
    assert.deepEqual(posts.at(-1),{api:'/api/withdraw',data:{confirm:true}});
    await check('restricted');
    await click('review');
    await page.getByText('已提交核查申请。').waitFor();
    await goto('/');
    await action('sign').waitFor();
    assert.equal(await page.locator('#core').count(),0);
    await click('sign');
    assert.equal(await page.locator('#core').isChecked(),false);
    await click('account');
    await page.waitForURL(origin+'/account');
    await click('close');
    await click('verify');
    await page.waitForURL(origin+'/school-test');
    assert.deepEqual(posts.at(-1),{api:'/auth/close',data:{confirm:true}});

    state={...state,expires:now+120,absolute:now+150,idle:now+120};
    await goto('/account');
    await page.getByText(/本次会话不可续期/).waitFor();
    assert.equal(await action('renew').count(),0);
    state={...state,absolute:now+3600,warning:now+290};
    await goto('/account');
    await page.getByText(/本次会话不可续期/).waitFor();
    assert.equal(await action('renew').count(),0);
    state={...state,authenticated:false};
    assert.equal(await page.evaluate(()=>{
      dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true}));
      return document.querySelector('#content').textContent;
    }), '');
    await page.evaluate(()=>dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
    await action('login').waitFor();
    assert.ok(await page.locator('#shared').isDisabled());
    assert.ok(await page.locator('#shared').isChecked());
    state={...state,authenticated:true,domain:'admin'};
    await page.evaluate(()=>{let bc=new BroadcastChannel('jwx-campus');bc.postMessage('reset');bc.close()});
    await page.getByText('返回后台').waitFor();
    assert.equal(await action('withdraw').count(),0);
    failure=401;
    await click('logout');
    await page.getByText('需要重新验证').waitFor();
    await click('help');
    await page.locator('dialog a[href="https://support.example/"]').waitFor();
    await click('cancel');
    failure=0;
    await click('retry');
    await page.getByText('返回后台').waitFor();
    await click('logout');
    await page.waitForURL(origin+'/school-test');
    assert.deepEqual(posts.at(-1),{api:'/auth/logout',data:{}});
    await page.goto(origin+'/');
    await page.waitForURL(origin+'/console');
    state={...state,authenticated:false,domain:'student',guide:'https://guide.example/?data=unexpected'};
    await goto('/');
    assert.equal(await page.locator('footer a').count(),0);
    await page.evaluate(()=>dispatchEvent(new Event('offline')));
    await page.getByText('需要重新验证').waitFor();
    await click('help');
    await page.locator('dialog a[href="https://support.example/"]').waitFor();
    await click('cancel');
    assert.deepEqual(errors,[]);
    console.log('OK campus gate',width+'×'+height);
  } finally { await context.close(); }
}

(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_PATH});
  try {
    for(const dimensions of [[1280,850],[375,812],[320,700]])await exercise(browser,...dimensions);
  } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1});
