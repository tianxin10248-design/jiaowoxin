// Run from repository root with Playwright and Chromium. No live network or credentials.
const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');
const {readFileSync} = require('node:fs');
const origin = 'https://admin.test';
const template = '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
  '<link rel="stylesheet" href="/console.css"><main id="console"></main><script src="/console.js"></script></html>';

async function exercise(browser,width,role){
  const context = await browser.newContext({viewport:{width,height:820},colorScheme:width===320?'dark':'light'});
  try {
    const page = await context.newPage();
    const calls=[], errors=[];
    let admin = {authenticated:true, domain:'admin', actor:'a'.repeat(64), role, now:1000,
      csrf:'synthetic-csrf', preview:true, warning:0, idle:1210, absolute:8200, expires:1210};
    let hold=null;
    page.setDefaultTimeout(6000);
    page.on('pageerror',e=>errors.push(e.message));
    page.on('console',message=>{if(message.type()==='error')errors.push(message.text())});
    await context.route('**/*',async route=>{
      const req=route.request(), url=new URL(req.url());
      if(url.origin!==origin){errors.push('Unexpected origin');return route.abort()}
      const endpoint=url.pathname;
      if(endpoint==='/console')return route.fulfill({contentType:'text/html',body:template});
      if(endpoint==='/')return route.fulfill({contentType:'text/html',body:'<p>后台登录</p>'});
      if(['/console.css','/console.js'].includes(endpoint))return route.fulfill({path:path.resolve('campus/web/'+endpoint.slice(1))});
      if(endpoint==='/favicon.ico')return route.fulfill({status:204});
      if(endpoint==='/api/session')return route.fulfill({json:admin});
      const body=req.method()==='POST'?req.postDataJSON():null;
      if(body && req.headers()['x-csrf-token']!==admin.csrf)errors.push('Missing CSRF token');
      calls.push({endpoint,body});
      if(endpoint==='/api/renew'){
        admin={...admin,idle:1900,expires:1900};
        return route.fulfill({json:{ok:true}});
      }
      if(endpoint==='/api/admin/action')return route.fulfill({json:{pending:body.action.startsWith('request')}});
      if(endpoint==='/api/admin/audit')return route.fulfill({json:{events:[
        {time:900,trace:'abc',result:'ok',event:'<b>login</b>',actor:'test',ticket:'A1',extra:'unapproved'}
      ]}});
      if(endpoint==='/api/admin/status')return route.fulfill({json:{notice:'维护',model:false,directory:'测试',sync:'未接入'}});
      if(endpoint==='/api/admin/settings'){
        if(hold)await hold;
        return route.fulfill({json:{ok:true}});
      }
      if(endpoint==='/auth/logout')return route.fulfill({json:{redirect:origin+'/'}});
      errors.push('Unexpected path '+endpoint);
      return route.abort();
    });
    await page.goto(origin+'/console');
    const one=selector=>page.locator(selector);
    const text=()=>one('main').innerText();
    const overflow=async()=>assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth),0);
    const primary='form button[type=submit]';
    const ticket='input[name=ticket]';
    await one('#renew:enabled').waitFor();
    assert.equal(await one('#staff').count(),Number(role==='security'));
    assert.equal(await one('#settings').count(),Number(role==='ops'));
    assert.equal(await one('#export').count(),Number(role==='audit'));
    await overflow();
    await one('#renew').click();
    await one('#deadline').waitFor({state:'hidden'});
    assert.deepEqual(calls.find(c=>c.endpoint==='/api/renew').body,{});
    if(role==='security'){
      await one('#operation').selectOption('request_role');
      await one(ticket).fill('CASE-1');
      await one('[name=subject]').fill('b'.repeat(64));
      await one('[name=until]').fill('2030-12-30T12:00');
      await one(primary).click();
      await one('dialog button[value=cancel]').click();
      assert.equal(calls.filter(c=>c.endpoint==='/api/admin/action').length,0);
      await one(primary).click();
      await one('#approve').click();
      await page.getByText(/申请已提交/).waitFor();
      assert.equal(calls.at(-1).body.data.subject,'b'.repeat(64));
      assert.equal(calls.at(-1).body.action,'request_role');
      await one('#operation').selectOption('recover');
      await one(ticket).fill('CASE-2');
      await one('[name=subject]').fill('c'.repeat(64));
      await one('input[name=verified]').check();
      await one(primary).click();
      await one('#approve').click();
      await page.getByText('操作已完成。').waitFor();
      assert.equal(calls.at(-1).body.data.verified,true);
      await one('#logout').click();
      await page.waitForURL(origin+'/');
      assert.deepEqual(calls.at(-1),{endpoint:'/auth/logout',body:{}});
    }else if(role==='audit'){
      await one('#load').click();
      await one('td').first().waitFor();
      assert.ok((await text()).includes('<b>login</b>'));
      assert.equal(await one('td b').count(),0);
      await overflow();
      await one(ticket).fill('EXPORT-1');
      await one('button[value=request]').click();
      await page.getByText(/申请已提交/).waitFor();
      await one('button[value=download]').click();
      const pending=page.waitForEvent('download');
      await one('#approve').click();
      const download=await pending;
      assert.ok(!readFileSync(await download.path(),'utf8').includes('unapproved'));
      assert.deepEqual(calls.at(-1),{endpoint:'/api/admin/audit',body:{ticket:'EXPORT-1'}});
      admin={...admin,absolute:1200,expires:1200};
      await page.reload();
      await page.getByText(/本次会话不可续期/).waitFor();
      assert.equal(await one('#renew').isVisible(),false);
      await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true})));
      assert.ok(!(await text()).includes('login'));
      admin={...admin,domain:'student'};
      await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
      await page.getByText(/后台身份未核实/).waitFor();
      assert.equal(await one('#load').count(),0);
    }else{
      await one('textarea:enabled').waitFor();
      assert.equal(await one('textarea').inputValue(),'维护');
      await one('textarea').fill('测试中');
      let release;
      hold=new Promise(resolve=>{release=resolve});
      const pending=page.waitForRequest(req=>req.url().endsWith('/api/admin/settings'));
      await one('#settings button').click();
      await one('#approve').click();
      await pending;
      await page.evaluate(()=>new BroadcastChannel('jwx-campus').postMessage('reset'));
      await page.getByText(/后台登录状态已变更/).waitFor();
      release();
      assert.equal(await one('textarea').count(),0);
      assert.ok(!(await text()).includes('测试中'));
    }
    assert.deepEqual(errors,[]);
    console.log('OK campus console',role,width);
  } finally {await context.close();}
}

(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_PATH});
  try{
    for(const width of [1280,320])for(const role of ['security','ops','audit'])await exercise(browser,width,role);
  } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
