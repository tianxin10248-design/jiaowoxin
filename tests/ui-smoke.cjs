// Run with Playwright available: node tests/ui-smoke.cjs
// Set CHROME_PATH to use a system Chromium instead of the Playwright bundle.
const assert = require('node:assert/strict');
const {chromium} = require('playwright');
const path = require('node:path');
const root = path.resolve(__dirname, '..');

async function inspect(browser, width, height, colorScheme, enlarged = false) {
  const page = await browser.newPage({
    viewport:{width,height}, colorScheme, reducedMotion:'reduce',
    deviceScaleFactor:width>600 ? 0.65 : 1
  });
  page.setDefaultTimeout(4000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  // Serve only local files. No school or model requests leave the browser.
  const files = {'/':'心理中心智能体交互原型.html','/guide/':'web/index.html',
    '/guide/assets/style.css':'web/style.css','/guide/assets/guide.js':'web/guide.js'};
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'http://localhost') return route.abort();
    if (files[url.pathname]) return route.fulfill({path:path.join(root,files[url.pathname])});
    if (url.pathname === '/api/status') return route.fulfill({json:{offline:true}});
    if (url.pathname === '/guide/api/guide') return route.fulfill({json:{answer:'测试回答',sources:[]}});
    return route.fulfill({json:{counselors:[],filters:{},booking_notes:[]}});
  });
  const click = action => page.locator('[data-action="'+action+'"]').first().click();
  const scenario = `${width}×${height} ${colorScheme} ${enlarged?'200%':'100%'}`;
  async function openPage(url) {
    await page.goto(url);
    if (enlarged) await page.addStyleTag({content:'html{font-size:200%}'});
    const actual = await page.evaluate(() => [
      innerWidth, innerHeight, getComputedStyle(document.documentElement).fontSize
    ]);
    assert.deepEqual(actual,[width,height,enlarged?'32px':'16px'],url+' viewport and root font at '+scenario);
  }
  async function check(name) {
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth-innerWidth);
    assert.equal(overflow, 0, name+' overflow at '+scenario);
    if (process.env.UI_SNAPSHOTS) {
      const file = name+width+(enlarged?'-large':'')+'.jpg';
      await page.screenshot({path:path.join(process.env.UI_SNAPSHOTS,file),quality:85});
    }
  }
  await openPage('http://localhost/');
  await check('welcome');
  const copy = await page.locator('.welcome-copy').boundingBox();
  const panel = await page.locator('.consent-panel').boundingBox();
  assert.ok(copy.x+copy.width<=panel.x || copy.y+copy.height<=panel.y, 'Welcome text overlaps consent');
  if (width<=900) assert.ok(panel.y-copy.y-copy.height>=100, 'Missing campus artwork');
  await page.keyboard.press('Tab');
  assert.equal(await page.locator(':focus-visible').count(),1);
  await click('urgent');
  await page.locator('dialog[open]').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('dialog').waitFor({state:'hidden'});
  await click('declineConsent');
  await click('reviewConsent');
  await click('acceptConsent');
  await check('home');
  await click('features');
  await check('features');
  await click('assessment');
  await check('assessment');
  await click('mine');
  await check('mine');
  await click('privacyConsent');
  await click('declineConsent');
  assert.equal(await page.locator('.dock').count(),0);
  await openPage('http://localhost/guide/');
  await check('guide');
  await page.locator('.chips button').first().click();
  await page.getByText('测试回答').waitFor();
  assert.deepEqual(errors,[]);
  await page.close();
  console.log('OK',scenario);
}

(async()=>{
  const browser = await chromium.launch({executablePath:process.env.CHROME_PATH});
  try {
    // UI-02 checks each width at the default root size, then repeats 375px at 200%.
    for (const view of [
      [320,700,'dark'], [375,812,'light'], [390,844,'light'], [768,1024,'light'],
      [1024,768,'dark'], [1280,800,'light'], [1360,840,'light'], [375,812,'light',true]
    ]) {
      await inspect(browser,...view);
    }
  } finally {
    await browser.close();
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
