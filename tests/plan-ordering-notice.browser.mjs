import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { createTrial } from '../shared/plan-access.js';
const ui = readFileSync(new URL('../Admin/js/ui.js',import.meta.url),'utf8');
const notice = ui.slice(ui.indexOf('export function renderOrderingPlanNotice'),ui.indexOf('let planDeadlineTimer;')).replace('export function','function');
const access = readFileSync(new URL('../shared/plan-access.js',import.meta.url),'utf8').replaceAll('export ','');
const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined,headless:true,args:['--no-sandbox']});
try {
 const page=await browser.newPage({viewport:{width:390,height:844}});
 await page.setContent('<main><div id="tab-tables"><div id="existing-tables">Existing tables</div></div><div id="tab-customer-app"></div><div data-settings-section="qr-menu-offer"></div><div id="tab-costs"><button data-plan-buy="growth">Pay growth</button></div></main>');
 await page.addScriptTag({content:access+'\n'+notice+'\nwindow.state={};window.allowCosts=true;window.canAccessTab=()=>window.allowCosts;window.switchTab=async tab=>window.navigated=tab;window.renderNotices=()=>["tables","customer-app","qr-menu-offer"].forEach(renderOrderingPlanNotice);'});
 const trial=createTrial(Date.now()-6*86400000);
 await page.evaluate(a=>{window.state.planAccess=a;window.renderNotices()},trial);
 assert.equal(await page.locator('[data-ordering-plan-notice]').count(),3);
 for (const selector of ['#tab-tables','#tab-customer-app','[data-settings-section="qr-menu-offer"]']) {
  const el=page.locator(selector);
  assert.match(await el.locator('[data-ordering-plan-notice]').innerText(),/paused[\s\S]*five-day free trial has ended[\s\S]*₹300\/month \+ 1%[\s\S]*₹1,000/);
 }
 assert.equal(await page.locator('#existing-tables').isVisible(),true);
 await page.getByRole('button',{name:'Activate Growth'}).first().click();
 assert.equal(await page.evaluate(()=>window.navigated),'costs');
 await page.evaluate(()=>{window.allowCosts=false;window.renderNotices()});
 assert.equal(await page.getByRole('button',{name:'Activate Growth'}).count(),0);
 assert.match(await page.locator('#tab-customer-app').innerText(),/Ask your restaurant owner/);
 await page.evaluate(()=>{window.state.planAccess.plan='growth';window.state.planAccess.paidUntil=Date.now()+1000000;window.renderNotices()});
 assert.equal(await page.locator('[data-ordering-plan-notice][role="alert"]').count(),0);
 assert.match(await page.locator('#tab-customer-app').innerText(),/Growth[\s\S]*1%/);
 await page.evaluate(()=>{window.state.planAccess=null;window.renderNotices()});
 assert.equal(await page.locator('[data-ordering-plan-notice]').count(),0);
 console.log('PASS mobile QR/App notice, precise price, Growth CTA navigation, owner guidance, read/history access, active Growth and legacy');
} finally {await browser.close()}
