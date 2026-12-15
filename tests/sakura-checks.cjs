const assert=require('node:assert/strict');
const action=require('./chat-controls.cjs');
async function flower(page){
  return page.locator('svg.sakura[aria-hidden=true]').evaluate(svg=>{
    const style=getComputedStyle(svg),matrix=new DOMMatrix(style.transform);
    const stops=[...svg.querySelectorAll('radialGradient stop')];
    const petals=[...svg.querySelectorAll('path')];
    return {scale:Math.hypot(matrix.a,matrix.b),rotation:matrix.b,
      duration:style.transitionDuration,color:getComputedStyle(stops[2]).stopColor,
      fade:stops.map(stop=>Number(getComputedStyle(stop).stopOpacity)),
      shapes:petals.map(path=>path.getAttribute('d')),stroke:getComputedStyle(petals[0]).stroke};
  });
}

async function checkMood(page){
  const neutral=await flower(page);
  assert.equal(neutral.shapes.length,5);
  assert.equal(new Set(neutral.shapes).size,1);
  assert.equal(neutral.stroke,'none');
  assert.ok(neutral.fade.every((v,i)=>v>0&&v<(neutral.fade[i-1]??1)));
  for(const colorScheme of ['dark','light']){
    await page.emulateMedia({colorScheme,reducedMotion:'reduce'});
    await page.press('#level','Home');
    const colors=new Set();
    let last=0;
    for(let i=1;i<=7;i++){
      if(i>1)await page.press('#level','ArrowRight');
      const f=await flower(page);
      assert.equal(f.rotation,0);
      assert.equal(f.duration,'0s');
      assert.ok(f.scale>last);
      assert.equal(await page.getAttribute('#level','aria-valuetext'),await page.innerText('.feel output'));
      colors.add(f.color);last=f.scale;
    }
    assert.equal(colors.size,7);
  }
  await page.emulateMedia({reducedMotion:'no-preference'});
  await page.press('#level','Home');
  const moving=await flower(page);
  assert.notEqual(moving.duration,'0s');
  await page.waitForFunction(()=>document.querySelector('.sakura').getAnimations().length===0);
  assert.ok((await flower(page)).rotation<0);
  await page.emulateMedia({reducedMotion:'reduce'});
  return neutral.shapes;
}

async function checkBreath(page,now,shapes){
  const click=name=>action(page,name);
  await page.clock.install({time:new Date(now)});
  await page.clock.pauseAt(new Date(now+5000));
  for(const reducedMotion of ['reduce','no-preference']){
    await page.emulateMedia({reducedMotion});
    const reduced=reducedMotion==='reduce';
    const at=async(ms,label)=>{
      if(ms)await page.clock.fastForward(ms);
      assert.equal(await page.innerText('#phase'),label);
      const f=await flower(page);
      if(reduced)assert.equal(f.rotation,0);
      return f;
    };
    await click('breathe');
    const start=await at(0,'吸气');
    assert.deepEqual(start.shapes,shapes);
    const mid=await at(2000,'吸气');
    if(reduced)assert.deepEqual(mid,start);
    else assert.ok(mid.scale>start.scale&&mid.rotation>start.rotation);
    await click('breathe');
    assert.deepEqual(await at(5000,'吸气'),mid);
    await click('breathe');
    const full=await at(2000,'屏息');
    assert.equal(await page.innerText('#seconds'),'7 秒');
    assert.ok(full.scale>mid.scale);
    const held=await at(6000,'屏息');
    assert.equal(held.scale,full.scale);
    assert.equal(held.rotation,full.rotation);
    const out=await at(1000,'呼气');
    const closing=await at(4000,'呼气');
    if(reduced){
      assert.deepEqual(closing,out);
      assert.equal(new Set([mid.color,full.color,out.color]).size,3);
    }else{
      assert.equal(out.scale,full.scale);
      assert.ok(closing.scale<full.scale&&closing.scale>start.scale);
    }
    assert.equal((await at(4000,'吸气')).scale,start.scale);
    await click('restart');
    await at(1000,'准备');
  }
  await page.clock.resume();
  await page.emulateMedia({reducedMotion:'reduce'});
  console.log('PASS five-petal SVG, 7 levels, light/dark, 4-7-8 timing, pause, reset and reduced motion');
}

module.exports={checkMood,checkBreath};
