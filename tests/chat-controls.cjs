// The mobile chat keeps navigation off the message canvas.
module.exports=async function clickAction(page,action){
  const control=page.locator('[data-action="'+action+'"]:visible').first();
  if(await page.isVisible('#railToggle')&&!await control.isVisible()&&await page.locator('#rail [data-action="'+action+'"]').count()){
    await page.click('#railToggle');
  }
  if(await page.isVisible('#chatMenu')&&!await control.isVisible()){
    await page.click('#chatMenu');
    return page.locator('#chatDrawer [data-action="'+action+'"]').first().click();
  }
  return control.click();
};
