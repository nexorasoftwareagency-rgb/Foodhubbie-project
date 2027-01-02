import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';
const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
const gate=read('Admin/js/plan-experience.js').replaceAll('export ','');
const access=read('shared/plan-access.js').replaceAll('export ','');
const billing=read('Admin/js/features/plan-billing.js').replace(/^import .*$/gm,'').replaceAll('export ','');
const ui=read('Admin/js/ui.js');
assert.match(ui,/if \(!renderOrderingPlanNotice\(tabId\)\) await loadTabData\(tabId\)/);
assert.match(ui,/planMessage && !currentPlanGate\(tabId\)/);
assert.match(read('Admin/js/features/settings.js'),/if \(renderSettingsPlanGate\(tab\)\) return/);
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined,headless:true,args:['--no-sandbox']});
try {
 const page=await browser.newPage({viewport:{width:390,height:844}});
 await page.setContent('<main><section id="gate"><button id="protected">Protected tab controls</button></section><section id="billing"></section></main>');
 await page.addScriptTag({content:access+'\n'+gate+'\n'+billing+'\nconst auth={currentUser:null};window.setup=(type,plan,expired=false,owner=true)=>{const a=createTrial(Date.now()-(expired?6:1)*86400000);Object.assign(a,{plan,paidUntil:Date.now()+86400000});if(plan==="trial") delete a.paidUntil;const g=gateFeature(type,a,planState(a));renderPlanGate(document.querySelector("#gate"),g,{canManage:owner,onActivate:p=>window.product=p,activeStarter:plan==="starter"});};window.draw=(plan)=>{const a=createTrial(Date.now()-86400000);a.plan=plan;if(plan!=="trial")a.paidUntil=Date.now()+86400000;renderPlanBilling(document.querySelector("#billing"),{planAccess:a,planCredits:{growthPaise:0,whatsappPaise:0}});};'});
 for (const [id,label] of [['promotions','Promotional campaigns'],['tables','Table and QR ordering'],['customer-app','Customer App'],['riders','Rider management'],['riderAnalytics','Rider analytics'],['liveTracker','Live delivery tracker'],['loyalty','Loyalty program'],['feedback','Customer feedback'],['website','Restaurant website'],['qr-menu-offer','QR menu and offers'],['delivery-fee','Delivery configuration']]) {
  await page.evaluate(id=>setup(id,'starter'),id);
  assert.equal(await page.locator('#protected').isVisible(),false,id);
  assert.equal(await page.getByRole('heading',{name:label,exact:true}).count(),1,id);
  await page.getByRole('button',{name:'Activate Growth',exact:true}).click();
  assert.equal(await page.evaluate(()=>window.product),'growth');
 }
 // Loyalty remains discoverable to Starter and expired-trial users even with the outlet flag off.
 assert.match(ui,/loyaltyNavVisible\(state\.planAccess, planState\(state\.planAccess\), state\.features\?\.loyalty\)/);
 assert.equal(await page.evaluate(()=>{const a=createTrial(Date.now()-86400000);a.plan='starter';a.paidUntil=Date.now()+86400000;return loyaltyNavVisible(a,planState(a),false)}),true);
 assert.equal(await page.evaluate(()=>{const a=createTrial(Date.now()-6*86400000);return loyaltyNavVisible(a,planState(a),false)}),true);
 assert.equal(await page.evaluate(()=>{const a=createTrial(Date.now()-86400000);a.plan='growth';a.paidUntil=Date.now()+86400000;return loyaltyNavVisible(a,planState(a),false)}),false);
 assert.equal(await page.evaluate(()=>loyaltyNavVisible(null,planState(null),true)),true);
 await page.evaluate(()=>setup('promotions','trial',false));
 assert.equal(await page.locator('#protected').isVisible(),true);
 await page.evaluate(()=>setup('promotions','trial',true));
 assert.equal(await page.locator('#protected').isVisible(),false);
 await page.evaluate(()=>setup('promotions','growth'));
 assert.equal(await page.locator('#protected').isVisible(),true);
 await page.evaluate(()=>setup('tables','trial',false));
 assert.equal(await page.locator('#protected').isVisible(),true);
 await page.evaluate(()=>setup('tables','trial',true));
 assert.equal(await page.locator('#protected').isVisible(),false);
 await page.evaluate(()=>setup('tables','growth'));
 assert.equal(await page.locator('#protected').isVisible(),true);
 await page.evaluate(()=>setup('tables','starter',false,false));
 assert.equal(await page.getByRole('button',{name:'Activate Growth',exact:true}).count(),0);
 assert.match(await page.locator('#gate').innerText(),/restaurant owner/);
 await page.evaluate(()=>setup('chat','growth'));
 assert.match(await page.locator('#gate').innerText(),/separately funded add-on/);
 await page.evaluate(()=>draw('trial'));
 assert.match(await page.locator('#billing').innerText(),/₹300 subscription \+ ₹1,000 initial usage credit/);
 assert.equal(await page.locator('[data-plan-buy]:enabled').count(),0);
 await page.evaluate(()=>draw('starter'));
 assert.match(await page.locator('#billing').innerText(),/No extra monthly fee \+ ₹1,000 initial usage credit/);
 assert.match(await page.locator('#billing').innerText(),/Starter is active/);
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
 await page.setViewportSize({width:1280,height:800});
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
 console.log('PASS: unique Growth feature gates, hidden controls, trial access, owner CTA, independent WhatsApp, exact plan prices and responsive layout');
}finally{await browser.close()}
