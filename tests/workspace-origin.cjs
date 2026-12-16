// Run from the project root with Playwright WebKit and Chromium installed.
// Use a real loopback server: route interception can hide browser-generated headers.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const http=require('node:http');
const {once}=require('node:events');
const {webkit,chromium,devices}=require('playwright');
const resources=require('../campus_resources.json');
const html=fs.readFileSync('心理中心智能体交互原型.html','utf8')
  .replace('<script>','<link rel="stylesheet" href="/assets/space.css"><script>function boot(localStorage,sessionStorage,fetch,campus){\n')
  .replace('</script>','\n}</script><script defer src="/assets/review.js"></script><script defer src="/assets/space.js"></script>');
const session={authenticated:true,domain:'student',independent:true,guest:true,guestOnly:true,preview:false,
  binding:'test-binding',csrf:'test-csrf',core:true,model:true,modelAvailable:true,revision:0,
  now:100,idle:1900,expires:1900,absolute:7300,view:'home',directoryAvailable:false};
const posts=[];
let selection=[];
const server=http.createServer((req,res)=>{
  const path=new URL(req.url,'http://localhost').pathname;
  const send=(type,body)=>{res.writeHead(200,{'Content-Type':type+'; charset=utf-8','Referrer-Policy':'no-referrer'});res.end(body)};
  const json=data=>send('application/json',JSON.stringify(data));
  if(req.method==='POST')posts.push({path,headers:req.headers});
  req.resume();
  if(path==='/space')return send('text/html',html);
  if(path==='/assets/space.css')return send('text/css',fs.readFileSync('campus/web/space.css'));
  if(/^\/assets\/(space|review)\.js$/.test(path))return send('text/javascript',fs.readFileSync('campus/web/'+path.split('/').pop()));
  if(path==='/api/session')return json(session);
  if(path==='/api/status')return json({configured:session.model,resources});
  if(path==='/api/chat/stream')return send('application/x-ndjson',JSON.stringify({type:'final',result:{reply:'测试回复',resources:selection}})+'\n');
  if(path==='/auth/logout')return json({redirect:'/'});
  if(path==='/')return send('text/html','done');
  res.writeHead(404);res.end();
});

(async()=>{
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  try{
    for(const engine of [webkit,chromium]){
      posts.length=0;
      const browser=await engine.launch(engine===chromium?{executablePath:process.env.CHROME_PATH}:{});
      try{
        const page=await browser.newPage({...devices['iPhone 13']});
        page.setDefaultTimeout(6000);
        session.model=true;
        selection=['housing','housing','https://example.org'];
        await page.goto(origin+'/space?private=test');
        await page.waitForSelector('#chatMenu');
        assert.ok((await page.locator('#chatForm').boundingBox()).height<=60);
        assert.equal(await page.locator('#campusPrivacy,.dock').count(),0);
        assert.ok(await page.locator('#timeline').evaluate(el=>el.clientHeight>innerHeight*.65));
        await page.click('#chatMenu');
        await page.locator('#chatDrawer[open]').waitFor();
        await page.mouse.click(375,250);
        await page.locator('#chatDrawer').waitFor({state:'detached'});
        await page.fill('#chat','我和室友关系不好');
        await page.click('#chatForm [type=submit]');
        await page.locator('#timeline').getByText('测试回复').waitFor();
        const cards=page.locator('#timeline .help-topic');
        assert.equal(await cards.count(),1);
        assert.match(await cards.innerText(),/辅导员/);
        assert.equal(await cards.getAttribute('open'),null);
        await cards.locator('summary').click();
        assert.ok(await cards.locator('a[href="mailto:sjtuyq@sjtu.edu.cn"]').isVisible());
        await page.click('#chatMenu');
        await page.click('#chatDrawer [data-action=campusHelp]');
        await page.waitForSelector('.help-list .help-topic');
        assert.equal(await page.locator('.help-topic').count(),6);
        assert.equal(await page.locator('.help-topic[open]').first().getAttribute('data-resource'),'housing');
        await page.click('.page-top button');
        await page.waitForSelector('#chat');
        selection=['aid','network'];
        await page.fill('#chat','生活费不够，校园网也连不上');
        await page.click('#chatForm [type=submit]');
        await page.waitForSelector('#timeline [data-resource=aid]');
        assert.equal(await cards.count(),3);
        await page.click('#timeline [data-resource=aid] summary');
        await page.waitForSelector('a[href="tel:021-54742584"]');
        await page.setViewportSize({width:1360,height:870});
        const toggle=page.locator('.rail-toggle');
        await toggle.waitFor();
        if(!await page.isVisible('a[href="tel:021-54742584"]'))await page.click('#timeline [data-resource=aid] summary');
        const panel=page.locator('#historyPanel');
        const form=page.locator('#chatForm');
        const draft='保留未发送的草稿';
        await page.fill('#chat',draft);
        const initialWidth=(await form.boundingBox()).width;
        assert.equal(await toggle.getAttribute('aria-expanded'),'true');
        await toggle.click();
        assert.equal(await toggle.getAttribute('aria-label'),'展开历史对话');
        assert.equal(await panel.isVisible(),false);
        assert.ok((await form.boundingBox()).width>initialWidth);
        assert.ok(await page.isVisible('.history-rail [data-action=newChat]'));
        assert.equal(await page.inputValue('#chat'),draft);
        assert.ok(await page.isVisible('a[href="tel:021-54742584"]'));
        await page.setViewportSize({width:390,height:844});
        await page.waitForSelector('#chatMenu');
        assert.equal(await toggle.count(),0);
        await page.setViewportSize({width:901,height:850});
        await toggle.waitFor();
        assert.equal(await toggle.getAttribute('aria-expanded'),'false');
        await toggle.press('Enter');
        assert.equal(await toggle.getAttribute('aria-label'),'收起历史对话');
        assert.ok(await panel.locator('.recent-chat[aria-current=true]').isVisible());
        assert.equal(await page.inputValue('#chat'),draft);
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
        await page.setViewportSize({width:390,height:844});
        await page.waitForSelector('#chatMenu');
        session.model=false;
        await page.reload();
        await require('./chat-controls.cjs')(page,'features');
        await page.click('.help-launch');
        assert.equal(await page.locator('[data-action=helpChat]').count(),0);
        for(const size of [320,390,1280]){
          await page.setViewportSize({width:size,height:850});
          for(const item of resources){
            const card=page.locator('[data-resource="'+item.id+'"]');
            await card.locator('summary').click();
            const link=card.locator('.help-links a').first();
            assert.equal(await link.getAttribute('href'),item.url);
            assert.ok(await link.isVisible());
            assert.ok(await card.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
            await card.locator('summary').click();
          }
          assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
        }
        await page.click('.page-top button');
        await page.waitForSelector('.help-launch');
        await page.click('#spaceExit');
        await page.waitForURL(origin+'/');
        assert.deepEqual(posts.map(r=>r.path),['/api/chat/stream','/api/chat/stream','/auth/logout']);
        for(const {path,headers} of posts){
          assert.equal(headers.origin,origin,engine.name()+' '+path+' Origin');
          assert.ok(!headers.referer||headers.referer===origin+'/','never disclose path or query');
          assert.equal(headers['x-workspace'],session.binding);
          assert.equal(headers['x-csrf-token'],session.csrf);
        }
        console.log('OK',engine.name(),'chat, six resource cards, manual navigation and logout origins');
      }finally{await browser.close()}
    }
  }finally{server.close()}
})().catch(error=>{console.error(error);process.exitCode=1});
