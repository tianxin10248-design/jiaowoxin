// Run from the project root with Playwright WebKit and Chromium installed.
// Use a real loopback server: route interception can hide browser-generated headers.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const http=require('node:http');
const {once}=require('node:events');
const {webkit,chromium,devices}=require('playwright');
const html=fs.readFileSync('心理中心智能体交互原型.html','utf8')
  .replace('<script>','<script>function boot(localStorage,sessionStorage,fetch,campus){\n')
  .replace('</script>','\n}</script><script defer src="/assets/review.js"></script><script defer src="/assets/space.js"></script>');
const session={authenticated:true,domain:'student',independent:true,guest:true,guestOnly:true,preview:false,
  binding:'test-binding',csrf:'test-csrf',core:true,model:true,modelAvailable:true,revision:0,
  now:100,idle:1900,expires:1900,absolute:7300,view:'home',directoryAvailable:false};
const posts=[];
const server=http.createServer((req,res)=>{
  const path=new URL(req.url,'http://localhost').pathname;
  const send=(type,body)=>{res.writeHead(200,{'Content-Type':type+'; charset=utf-8','Referrer-Policy':'no-referrer'});res.end(body)};
  const json=data=>send('application/json',JSON.stringify(data));
  if(req.method==='POST')posts.push({path,headers:req.headers});
  req.resume();
  if(path==='/space')return send('text/html',html);
  if(/^\/assets\/(space|review)\.js$/.test(path))return send('text/javascript',fs.readFileSync('campus/web/'+path.split('/').pop()));
  if(path==='/api/session')return json(session);
  if(path==='/api/status')return json({configured:true});
  if(path==='/api/chat/stream')return send('application/x-ndjson',JSON.stringify({type:'final',result:{reply:'测试回复'}})+'\n');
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
        await page.goto(origin+'/space?private=test');
        await page.fill('#chat','想了解学校心理咨询怎么预约');
        await page.click('#chatForm [type=submit]');
        await page.locator('#timeline').getByText('测试回复').waitFor();
        await page.click('#spaceExit');
        await page.waitForURL(origin+'/');
        assert.deepEqual(posts.map(r=>r.path),['/api/chat/stream','/auth/logout']);
        for(const {path,headers} of posts){
          assert.equal(headers.origin,origin,engine.name()+' '+path+' Origin');
          assert.ok(!headers.referer||headers.referer===origin+'/','never disclose path or query');
          assert.equal(headers['x-workspace'],session.binding);
          assert.equal(headers['x-csrf-token'],session.csrf);
        }
        console.log('OK',engine.name(),'chat and logout origins');
      }finally{await browser.close()}
    }
  }finally{server.close()}
})().catch(error=>{console.error(error);process.exitCode=1});
