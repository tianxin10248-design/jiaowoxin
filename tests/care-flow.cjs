// Called only by competition-flow on its isolated, temporary account database.
const assert=require('node:assert/strict');
const click=require('./chat-controls.cjs');
module.exports=async function careFlow(open,grant){
  const suffix=Date.now().toString(36);
  const owner='Admin_'+suffix, mentor='Lead_'+suffix;
  for(const username of [owner,mentor]){
    const page=await open(1280,'register',username);
    await page.context().close();
  }
  await grant(owner);
  const admin=await open(1280,'login',owner);
  const tab=async(page,name)=>{
    const button=page.locator('#rail [data-action=careDesk][data-id="'+name+'"]');
    if(!await button.isVisible())await page.click('#railToggle');
    await button.click();
    await page.waitForSelector('#care:not([aria-busy])');
  };
  const send=async(page,op)=>{
    await page.click('[data-op="'+op+'"] [type=submit]');
    await page.waitForSelector('#care:not([aria-busy]) [role=status]:not(:empty)');
    const status=await page.innerText('#care [role=status]');
    assert.match(status,/操作成功|已收到/);
  };
  const fit=async page=>assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  await admin.getByRole('heading',{name:'服务概览'}).waitFor();
  assert.equal(await admin.locator('#rail [data-action=newChat],.v-history,.care-tabs').count(),0);
  await tab(admin,'people');
  for(const [k,v] of Object.entries({username:mentor,name:'虚构老师',topics:'生活适应',approach:'人本'})){
    await admin.fill('[data-op=profile] [name='+k+']',v);
  }
  await send(admin,'profile');
  const lead=await open(390,'login',mentor);
  await lead.getByRole('heading',{name:'工作概览'}).waitFor();
  await tab(lead,'calendar');
  await lead.click('[data-care=next]');
  await lead.locator('.care-week input:enabled').first().check();
  await fit(lead);
  await send(lead,'week');
  await tab(admin,'queue');await admin.click('[data-care=approve]');
  await admin.getByText('已发布',{exact:true}).first().waitFor();
  const student=await open(375,'register','Pupil_'+suffix);
  assert.equal(await student.locator('[data-action=careDesk]').count(),0);
  await click(student,'schoolDirectory');
  await student.getByText('预约此时段',{exact:true}).first().click();
  await send(student,'join');
  await student.getByText('已确认',{exact:true}).first().waitFor();await fit(student);
  student.once('dialog',dialog=>dialog.accept());
  await student.click('[data-care=cancel]');
  await student.getByText('已取消',{exact:true}).waitFor();
  await student.getByText('预约此时段',{exact:true}).first().click();
  await send(student,'join');
  await student.getByText('已确认',{exact:true}).first().waitFor();
  await tab(lead,'bookings');
  await lead.waitForSelector('.care-ticket');
  assert.doesNotMatch(await lead.innerText('.care-ticket'),/Pupil_/);
  await click(student,'mine');await click(student,'feedback');
  await student.fill('[data-op=note] textarea','测试反馈 '+suffix);
  await send(student,'note');await tab(admin,'notes');
  await admin.getByText('测试反馈 '+suffix,{exact:true}).waitFor();
  for(const page of [student,lead,admin])await page.context().close();
  console.log('PASS admin, mobile counselor schedule, student booking and anonymous suggestion');
};
