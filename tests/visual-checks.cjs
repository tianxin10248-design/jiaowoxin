const assert=require('node:assert/strict');
const action=require('./chat-controls.cjs');
async function flower(page){
  return page.locator('svg.visual[aria-hidden=true]').evaluate(svg=>{
    const style=getComputedStyle(svg),matrix=new DOMMatrix(style.transform);
    const stops=[...svg.querySelectorAll('.petal-fill stop')];
    const petals=[...svg.querySelectorAll('path,ellipse')];
    return {scale:Math.hypot(matrix.a,matrix.b),rotation:matrix.b,
      duration:style.transitionDuration,color:getComputedStyle(stops[2]).stopColor,
      fade:stops.map(stop=>Number(getComputedStyle(stop).stopOpacity)),
      shapes:petals.map(p=>p.getAttribute('d')||p.tagName),stroke:getComputedStyle(petals[0]).stroke,
      offset:new DOMMatrix(getComputedStyle(petals[0]).transform).f,
      glow:svg.querySelector('circle')?Number(getComputedStyle(svg.querySelector('circle')).opacity):0};
  });
}

const choose=(page,id)=>page.check(`.visual-picker input[value="${id}"]`);
const selected=page=>page.inputValue('.visual-picker input:checked');
async function checkMood(page){
  assert.equal(await selected(page),'sakura');
  assert.deepEqual(await page.locator('.visual-picker input').evaluateAll(nodes=>nodes.map(n=>n.value)),['sakura','photinia']);
  assert.ok((await page.locator('.visual-picker').boundingBox()).width<=152);
  const shapes={sakura:await checkLevels(page)};
  await page.fill('[name=note]','保留草稿');
  await page.press('#level','End');
  await page.click('#feelings label:first-child');
  await choose(page,'photinia');
  assert.equal(await page.inputValue('#level'),'7');
  assert.equal(await page.inputValue('[name=note]'),'保留草稿');
  assert.equal(await page.locator('#feelings :checked').count(),1);
  await page.fill('[name=note]','');
  // Breathing keeps the five original ellipses, mood uses a growing cluster.
  shapes.photinia=Array(5).fill('ellipse');
  for(const colorScheme of ['dark','light']){
    await page.emulateMedia({colorScheme,reducedMotion:'reduce'});
    await page.press('#level','Home');
    const petal=page.locator('.spray .floret').last();
    let previous=0;
    for(const n of [1,1,2,3,4,5,5]){
      const sizes=await page.locator('.spray .blossom').evaluateAll(nodes=>
        nodes.map(node=>new DOMMatrix(getComputedStyle(node).transform).a));
      assert.equal(sizes.filter(x=>x>0).length,n);
      assert.ok(sizes.at(-1)>previous);
      previous=sizes.at(-1);
      await page.press('#level','ArrowRight');
    }
    assert.equal(await page.locator('.spray .floret').count(),25);
    const ratio=await petal.evaluate(el=>{
      const box=el.getBBox();
      return box.width*new DOMMatrix(getComputedStyle(el).transform).a/box.height;
    });
    assert.ok(ratio>.5 && ratio<.62);
    await page.press('#level','Home');
    assert.equal(await page.locator('.spray .blossom').evaluateAll(nodes=>
      nodes.filter(node=>node.getBoundingClientRect().width>0).length),1);
  }
  return shapes;
}

async function checkLevels(page){
  const neutral=await flower(page);
  assert.equal(neutral.shapes.length,5);
  assert.equal(new Set(neutral.shapes).size,1);
  assert.ok(neutral.shapes.every(d=>d.startsWith('M')));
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
  await page.waitForFunction(()=>document.querySelector('svg.visual').getAnimations().length===0);
  assert.ok((await flower(page)).rotation<0);
  await page.emulateMedia({reducedMotion:'reduce'});
  return neutral.shapes;
}

async function checkBreath(page,now,shapes){
  const click=name=>action(page,name);
  // The selection survived the intervening save, page reload and navigation.
  assert.equal(await selected(page),'photinia');
  await page.clock.install({time:new Date(now)});
  await page.clock.pauseAt(new Date(now+5000));
  for(const style of ['sakura','photinia']){
    await choose(page,style);
    await cycle(page,click,style,shapes[style]);
  }
  await page.clock.resume();
  await page.emulateMedia({reducedMotion:'reduce'});
  console.log('PASS sakura and photinia, preference, 7 levels, light/dark, 4-7-8 and reduced motion');
}

async function cycle(page,click,style,shapes){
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
    if(reduced){
      assert.deepEqual(mid,start);
      const alternate=style==='sakura'?'photinia':'sakura';
      await choose(page,alternate);
      assert.equal(await page.locator('.v-orbit .'+alternate).count(),1);
      assert.equal(await page.innerText('#seconds'),'2 秒');
      assert.equal(await page.innerText('[data-action=breathe]'),'暂停');
      await choose(page,style);
      assert.deepEqual(await flower(page),mid);
    }
    else assert.ok(mid.scale>start.scale&&mid.rotation>start.rotation);
    await click('breathe');
    const paused=await at(5000,'吸气');
    assert.equal(paused.scale,mid.scale);
    assert.equal(paused.rotation,mid.rotation);
    await click('breathe');
    const full=await at(2000,'屏息');
    assert.equal(await page.innerText('#seconds'),'7 秒');
    assert.ok(full.scale>mid.scale);
    if(style==='photinia'){
      assert.ok(full.offset<mid.offset);
      if(reduced)assert.ok(full.glow>0);
    }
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
}

module.exports={checkMood,checkBreath};
