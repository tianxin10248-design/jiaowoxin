// Run from the repository root with node tests/member-gate.cjs.
// A simulated server rotates CSRF tokens on every change of identity.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');
const origin = 'https://member.example';
const shell = '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/assets/gate.css"><main id="gate"></main><dialog id="confirm"></dialog><script src="/assets/gate.js"></script>';
const credentials = {username:'Forest_4-test',password:'sample password'};

async function exercise(browser,width,height,guestOnly=false) {
  const origin=guestOnly?'http://10.116.3.38:8080':'https://member.example';
  const context = await browser.newContext({
    viewport:{width,height},serviceWorkers:'block',colorScheme:width===375?'dark':'light'
  });
  const page = await context.newPage(), errors=[], posts=[];
  page.setDefaultTimeout(4500);
  page.on('pageerror',err=>errors.push(err.message));
  const now = Math.floor(Date.now()/1000);
  let changes=0, updateTerms=false;
  const initial=()=>({independent:true,guestOnly,domain:'student',authenticated:false,guest:false,
    csrf:'test-'+(++changes),version:'core1',modelVersion:'remote1',modelAvailable:true,
    preview:false,guide:'',hotline:'',now,expires:now+1800,idle:now+1800,absolute:now+3600});
  let state=initial();
  await context.route('**/*',async route=>{
    const req=route.request();
    const url=new URL(req.url());
    const api=url.pathname;
    if (url.origin!==origin || url.search) {errors.push('unexpected URL');return route.abort();}
    if (req.method()==='GET') {
      if (['/','/account'].includes(api)) return route.fulfill({body:shell,contentType:'text/html'});
      if (api==='/space') return route.fulfill({body:'next'});
      if (api==='/api/session') return route.fulfill({json:state});
      if (api==='/favicon.ico') return route.fulfill({status:204});
      if (['/assets/gate.css','/assets/gate.js'].includes(api))
        return route.fulfill({path:path.resolve('campus/web',path.basename(api))});
    }
    if (req.method()==='POST') {
      if (req.headers()['x-csrf-token']!==state.csrf) errors.push('stale token at '+api);
      if (req.headers()['content-type']!=='application/json') errors.push('invalid media type');
      const data=req.postDataJSON();
      posts.push({api,data});
      if (api==='/auth/guest') {
        state={...state,csrf:'guest-'+(++changes),authenticated:true,guest:true,core:false,model:false};
        if (updateTerms) state.version='core2';
      } else if (api==='/auth/register' || api==='/auth/login') {
        if (data.password!==credentials.password)
          return route.fulfill({status:401,json:{detail:'笔名或密码不正确。'}});
        state={...initial(),authenticated:true,core:api==='/auth/login',model:false};
      } else if (api==='/api/consent') {
        state={...state,csrf:'consent-'+(++changes),core:true,model:data.model};
      } else if (api==='/api/model') {
        state={...state,model:data.enabled};
      } else if (api==='/api/withdraw') {
        state={...state,core:false,model:false,withdrawn:true,jobs:[{status:'pending',created:now}]};
      } else if (api==='/auth/logout' || api==='/auth/close') {
        state=initial();
        return route.fulfill({json:{redirect:'https://other.example/'}});
      } else errors.push('unexpected write '+api);
      return route.fulfill({json:{ok:true}});
    }
    errors.push('unexpected read '+api);
    return route.abort();
  });

  const action=id=>page.locator('[data-action="'+id+'"]:visible').first();
  const click=id=>action(id).click();
  const dialog=page.locator('dialog');
  const goto=async(url='/')=>{await page.goto(origin+url);await page.locator('h1').waitFor();};
  const space=()=>page.waitForURL(origin+'/space');
  const signIn=async(password=credentials.password)=>{
    await page.fill('#username',credentials.username);
    await page.fill('#password',password);
    await page.press('#password','Enter');
  };
  const check=async name=>{
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth),0,width+' overflow '+name);
    assert.doesNotMatch(await page.locator('body').innerText(),/统一登录|统一认证|退出学校|虚构身份|本机预览|公开指南/);
    assert.doesNotMatch(await page.title(),/学校|预览/);
    assert.equal(await page.evaluate(()=>localStorage.length+sessionStorage.length),0);
    assert.deepEqual(errors,[]);
    if (process.env.UI_SNAPSHOTS) {
      fs.mkdirSync(process.env.UI_SNAPSHOTS,{recursive:true});
      await page.screenshot({path:path.join(process.env.UI_SNAPSHOTS,'member-'+width+'-'+name+'.jpg'),fullPage:true});
    }
  };
  try {
    await goto();
    if(guestOnly){
      for(const hash of ['#login','#register']){
        await goto('/account'+hash);
        assert.equal(await page.locator('#username,#password,[data-action=login],[data-action=register]').count(),0);
      }
      assert.match(await page.innerText('body'),/登录和注册需使用 HTTPS 账号页，暂未开放/);
      for(const accountOrigin of ['http://unsafe.example','https://a@b.example','javascript:alert(1)']){
        state.accountOrigin=accountOrigin;
        await goto();
        assert.equal(await page.locator('.member-links a').count(),0);
      }
      state.accountOrigin='https://member.example';
      await goto('/account#login');
      for(const mode of ['login','register']){
        assert.equal(await page.locator('a[href="https://member.example/account#'+mode+'"]').count(),1);
      }
      assert.equal(await page.locator('input[type=password]').count(),0);
      delete state.accountOrigin;
      state.modelRecipient='DeepSeek 官方服务（Flash）';
      await goto();
      assert.match(await page.innerText('body'),/DeepSeek 官方服务/);
      await click('privacy');
      assert.match(await dialog.innerText(),/HTTP/);
      assert.match(await dialog.innerText(),/DeepSeek 官方服务/);
      assert.doesNotMatch(await dialog.innerText(),/致远一号/);
      await click('cancel');
      await click('guest');
      await page.getByText(/请先确认是否同意/).waitFor();
      assert.deepEqual(posts,[]);
      await page.check('#core');
      await page.check('#model');
      await click('guest');
      await space();
      assert.deepEqual(posts.map(p=>p.api),['/auth/guest','/api/consent']);
      await goto('/account');
      assert.equal(await page.locator('[data-action=login],[data-action=register],input[type=password]').count(),0);
      assert.match(await page.innerText('body'),/体验与隐私/);
      await check('campus-guest');
      await click('logout');
      await action('guest').waitFor();
      assert.deepEqual(posts.at(-1),{api:'/auth/logout',data:{}});
      assert.deepEqual(errors,[]);
      console.log('OK campus guest gate',width);
      return;
    }
    await check('welcome');
    for (const id of ['guest','login','register']) {
      const bounds=await action(id).boundingBox();
      assert.ok(bounds.y+Math.floor(bounds.height)<=height,id+' falls below the initial viewport');
    }
    assert.equal(await page.isChecked('#core'),false);
    assert.equal(await page.isChecked('#model'),false);
    assert.match(await page.locator('body').innerText(),/致远一号/);
    await click('privacy');
    assert.match(await dialog.innerText(),/16 条消息/);
    await click('cancel');
    await click('help');
    await dialog.locator('a[href^="tel:"]').waitFor();
    await page.keyboard.press('Escape');
    await click('guest');
    await page.getByText(/请先确认是否同意/).waitFor();
    assert.deepEqual(posts,[]);
    await page.check('#core');
    await click('guest');
    await space();
    assert.deepEqual(posts,[
      {api:'/auth/guest',data:{}},
      {api:'/api/consent',data:{core:true,model:false,version:'core1',modelVersion:'remote1'}}
    ]);

    await goto('/account');
    await check('guest');
    assert.equal(await action('close').count(),0);
    assert.equal(await action('withdraw').count(),0);
    await click('enable');
    await click('model');
    await action('disable').waitFor();
    assert.deepEqual(posts.at(-1),{api:'/api/model',data:{enabled:true,version:'remote1'}});
    await click('disable');
    await action('enable').waitFor();
    assert.deepEqual(posts.at(-1),{api:'/api/model',data:{enabled:false,version:'remote1'}});
    await goto('/account#login');
    assert.equal(await page.locator('#password').getAttribute('autocomplete'),'current-password');
    await click('return');
    await click('register');
    await check('register');
    assert.equal(await page.locator('#password').getAttribute('autocomplete'),'new-password');
    const before=posts.length;
    await page.fill('#username','中文');
    await page.fill('#password',credentials.password);
    await click('member-submit');
    await page.getByRole('alert').filter({hasText:'笔名'}).waitFor();
    await signIn('short');
    await page.getByRole('alert').filter({hasText:'长度'}).waitFor();
    assert.equal(posts.length,before);
    await goto('/account#register');
    await signIn();
    await action('consent').waitFor();
    assert.deepEqual(posts.at(-1),{api:'/auth/register',data:credentials});
    assert.equal(await page.isChecked('#model'),false);
    assert.equal(await page.isChecked('#core'),false);
    await check('consent');
    await page.check('#core');
    await page.check('#model');
    await click('consent');
    await space();
    assert.deepEqual(posts.at(-1),{api:'/api/consent',data:{core:true,model:true,version:'core1',modelVersion:'remote1'}});
    await goto('/account');
    await check('account');
    await click('logout');
    await action('guest').waitFor();
    assert.deepEqual(posts.at(-1),{api:'/auth/logout',data:{}});
    await click('login');
    await signIn('incorrect password');
    await page.getByText('笔名或密码不正确。').waitFor();
    assert.equal(await page.inputValue('#password'),'');
    await page.fill('#password',credentials.password);
    await page.evaluate(()=>dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true})));
    assert.equal(await page.locator('#password').count(),0);
    await page.evaluate(()=>dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
    await signIn();
    await space();
    assert.deepEqual(posts.at(-1),{api:'/auth/login',data:credentials});
    await goto('/account');
    await click('withdraw');
    await click('remove');
    await action('review').waitFor();
    assert.deepEqual(posts.at(-1),{api:'/api/withdraw',data:{confirm:true}});
    await click('close');
    await check('close');
    await page.fill('#close-password',credentials.password);
    await page.keyboard.press('Escape');
    await page.locator('#close-password').waitFor({state:'detached'});
    await click('close');
    await page.fill('#close-password',credentials.password);
    await click('verify');
    await action('guest').waitFor();
    assert.deepEqual(posts.at(-1),{api:'/auth/close',data:{password:credentials.password}});

    updateTerms=true;
    await page.check('#core');
    await page.check('#model');
    await click('guest');
    await page.getByText(/已更新，请重新确认/).waitFor();
    assert.equal(posts.at(-1).api,'/auth/guest');
    assert.equal(await page.isChecked('#model'),false);
    await click('logout');
    await action('guest').waitFor();
    updateTerms=false;
    await page.check('#core');
    await page.check('#model');
    await click('guest');
    await space();
    assert.equal(posts.at(-1).data.model,true);
    state={...initial(),modelAvailable:false};
    await goto();
    assert.equal(await page.isDisabled('#model'),true);
    await page.check('#core');
    await click('guest');
    await space();
    assert.equal(posts.at(-1).data.model,false);
    assert.deepEqual(errors,[]);
    console.log('OK member gate',width+'×'+height);
  } finally { await context.close(); }
}
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_PATH});
  try {
    for(const dimensions of [[1360,840],[375,812],[320,700]]) await exercise(browser,...dimensions);
    for(const dimensions of [[1360,840],[375,812]]) await exercise(browser,...dimensions,true);
  } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
