// Exercise the real filter controls with synthetic directory responses only.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {chromium}=require('playwright');
const origin='http://127.0.0.1:8790';
const html=fs.readFileSync('心理中心智能体交互原型.html','utf8')
  .replace('<script>','<link rel="stylesheet" href="/assets/space.css"><link rel="stylesheet" href="/assets/review.css">'+
    '<script nonce="test">function boot(localStorage,sessionStorage,fetch,campus){')
  .replace('</script>','}</script><script defer src="/assets/review.js"></script><script defer src="/assets/space.js"></script>');

async function exercise(browser,width,known){
  const context=await browser.newContext({viewport:{width,height:900},serviceWorkers:'block',reducedMotion:'reduce'});
  const page=await context.newPage(),errors=[],posts=[];
  page.setDefaultTimeout(5000);
  page.on('pageerror',e=>errors.push(e.message));
  const now=Math.floor(Date.now()/1000);
  const session={independent:true,guest:width>600,preview:false,domain:'student',authenticated:true,
    core:true,model:false,modelAvailable:true,guides:false,reviewAvailable:false,view:'home',
    csrf:'synthetic',binding:'synthetic-view',now,idle:now+600,absolute:now+900,expires:now+600,revision:0};
  const people=['合成甲','合成乙','合成丙'].map((name,index)=>({name,expertise:'合成压力资料',intro:'合成简介',
    campuses:index<2?['闵行校区']:[],modes:known&&index<2?[index?'线下':'线上']:[],daily_counts:[],slots:[],
    source_url:'https://cps.sjtu.edu.cn/#/student/counselor?uid=example'}));
  await context.route('**/*',route=>{
    const request=route.request(),url=new URL(request.url()),path=url.pathname;
    const json=value=>route.fulfill({json:value});
    if(url.origin!==origin)return route.abort();
    if(path==='/space')return route.fulfill({contentType:'text/html',body:html,
      headers:{'Content-Security-Policy':"default-src 'self'; script-src 'self' 'nonce-test'; style-src 'self' 'unsafe-inline'"}});
    if(/^\/assets\/(space|review)\.(css|js)$/.test(path))return route.fulfill({path:'campus/web/'+path.split('/').at(-1)});
    if(path==='/favicon.ico')return route.fulfill({status:204});
    if(path==='/api/session')return json(session);
    if(path==='/api/records')return json({data:{},revision:0,reviews:[]});
    if(path==='/api/status')return json({configured:false,guides:false});
    if(['/api/school-consultation','/api/school-consultation/query'].includes(path)){
      const data=request.method()==='POST'?request.postDataJSON():{filters:{}};
      if(request.method()==='POST')posts.push(data);
      const filters={name:'',topic:'',campus:'',mode:'',date:'',...data.filters};
      let rows=people;
      if(filters.name==='不存在')rows=[];
      else if(filters.mode==='线上')rows=[people[0]];
      else if(filters.campus==='闵行校区')rows=people.slice(0,2);
      return json({counselors:rows,filters,booking_notes:[],schedule_expired:true,directory_total:3,
        filter_options:{modes:known?['线上','线下']:[]},unverified_counts:{mode:known?1:3}});
    }
    errors.push('unexpected request '+path);
    return route.abort();
  });
  const apply=async()=>{
    const reply=page.waitForResponse(r=>r.url().endsWith('/api/school-consultation/query'));
    await page.getByRole('button',{name:'筛选资料',exact:true}).click();
    assert.equal((await reply).status(),200);
    await page.locator('#schoolFilterForm').waitFor();
  };
  try{
    await page.goto(origin+'/space');
    await page.locator('#chat').waitFor();
    await require('./chat-controls.cjs')(page,'features');
    await page.locator('[data-action=schoolConsult]').click();
    await page.locator('#schoolFilterForm').waitFor();
    assert.equal(await page.locator('[data-action=viewProfile]').count(),3);
    const mode=page.locator('#schoolFilterForm select[name=mode]');
    assert.equal(await mode.isDisabled(),!known);
    assert.match(await page.locator('#schoolModeHint').innerText(),/尚未核验/);
    if(known){
      await mode.selectOption('线上');
      await apply();
      assert.equal(posts.at(-1).filters.mode,'线上');
      assert.equal(await page.locator('[data-action=viewProfile]').count(),1);
      assert.equal(await mode.isDisabled(),false);
      assert.equal(await mode.locator('option[value="线下"]').isDisabled(),false);
    }else{
      assert.match(await page.locator('#schoolModeHint').innerText(),/可按姓名、主题或校区/);
      await page.locator('#schoolFilterForm select[name=campus]').selectOption('闵行校区');
      await apply();
      assert.equal(posts.at(-1).filters.campus,'闵行校区');
      assert.ok(!posts.at(-1).filters.mode);
      assert.equal(await page.locator('[data-action=viewProfile]').count(),2);
    }
    await page.locator('[data-action=clearSchoolFilters]').click();
    await page.waitForFunction(()=>document.querySelectorAll('[data-action=viewProfile]').length===3);
    await page.locator('#schoolFilterForm input[name=name]').fill('不存在');
    await apply();
    assert.equal(await page.locator('[data-action=viewProfile]').count(),0);
    assert.match(await page.locator('#schoolData .empty').innerText(),/没有匹配结果/);
    assert.equal(await mode.isDisabled(),!known);
    assert.match(await page.locator('.school-data-note').innerText(),/已收录 3 位/);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
    assert.deepEqual(errors,[]);
    console.log('OK consultation filters '+width+'px '+(known?'verified modes':'unverified modes'));
  }finally{await context.close()}
}

(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_PATH});
  try{for(const width of [1360,375])for(const known of [false,true])await exercise(browser,width,known)}
  finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
