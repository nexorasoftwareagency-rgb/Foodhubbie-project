import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';

const source = readFileSync('Admin/js/features/notifications.js', 'utf8');
const card = source.slice(source.indexOf('export function freshPlacedOrder'), source.indexOf('/**\n * ADD NOTIFICATION')).replaceAll('export function', 'function');
const browser = await chromium.launch();
try {
  for (const width of [1366, 320]) {
    const page = await browser.newPage({viewport:{width,height:597}});
    await page.setContent('<main>Orders</main>');
    await page.clock.install();
    await page.addScriptTag({content:`
      const formatOrderId = id => id;
      const escapeHtml = value => { const n=document.createElement('span'); n.textContent=value; return n.innerHTML; };
      ${card}
      document.addEventListener('click', e => {document.body.dataset.last = e.target.dataset.action + ':' + e.target.dataset.id;});
    `});
    const cases = await page.evaluate(() => {
      const now = Date.now();
      const sample = {status:'Placed', createdAt:now, customerName:'<img src=x>', tableNo:'01', total:767.8, items:[{name:'Pizza',qty:2}]};
      showOrderCard(sample,'one');
      showOrderCard(sample,'two');
      return [{},{status:'Delivered'},{createdAt:now-86400000},{createdAt:now-130000},{training:true},{source:'TRAINING'},{createdAt:null},{status:'Pending'}]
        .map(patch => freshPlacedOrder({...sample,...patch},now-300000,now));
    });
    assert.deepEqual(cases,[true,false,false,false,false,false,false,false]);
    const el = page.locator('#fh-order-card');
    await page.clock.fastForward(13000);
    assert.equal(await el.count(),1);
    // The installed clock continues after fastForward.
    assert.equal(await el.locator('img').count(),0);
    assert.match(await el.innerText(),/767\.80/);
    assert.match(await el.innerText(),/2 × Pizza/);
    assert.equal(await el.locator('small').innerText(),'+1 more');
    const box = await el.boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= width && box.y >= 0 && box.y + box.height <= 597);
    assert.ok(width > 600 ? box.y < 100 : box.y > 100 && box.y + box.height <= 530);
    await el.getByText('View order').click();
    await page.waitForSelector('[data-id="two"]');
    assert.equal(await page.locator('body').getAttribute('data-last'),'openOrderDrawer:one');
    await el.getByText('Print').click();
    await el.waitFor({state:'detached'});
    assert.equal(await page.locator('body').getAttribute('data-last'),'printReceiptById:two');
    await page.close();
  }
  const p=await browser.newPage();
  const read=file=>readFileSync(file,'utf8');
  const html=read('Admin/index.html');
  const banner=html.split('// A network interface')[1].split('</script>')[0];
  await p.setContent('<div class="hidden" id="connectionBanner"><span></span></div><div id="promoKillWidgetStatus"></div>');
  await p.addScriptTag({content:'//'+banner});
  const sync=p.locator('#connectionBanner');
  await p.evaluate(()=>{window.updateConnectionIndicator(true); window.updateConnectionIndicator(false);});
  assert.match(await sync.innerText(),/Reconnecting/);
  await p.evaluate(()=>window.updateConnectionIndicator(true));
  assert.match(await sync.innerText(),/restored/);
  const promo=read('Admin/js/features/promotions.js');
  await p.addScriptTag({content:'let _promoEnabledLocal=true,_killSwitchLocal=false; const isConnected=()=>true;'+promo.slice(promo.indexOf('function _renderPromoStatus()'),promo.indexOf('function _anyActive()'))});
  const line=p.locator('#promoKillWidgetStatus');
  await p.evaluate(()=>{window._botOnline=false;_renderPromoStatus();});
  assert.match(await line.innerText(),/Waiting/);
  await p.evaluate(()=>{window._botOnline=true;_renderPromoStatus();});
  assert.match(await line.innerText(),/Check campaigns/);
  await p.evaluate(()=>{_killSwitchLocal=true;_renderPromoStatus();});
  assert.match(await line.innerText(),/PAUSED/);
  await p.route('https://test.invalid/**',route=>route.fulfill({contentType:'text/html',body:'<main></main>'}));
  await p.goto('https://test.invalid/?planPayment=fh_'+'a'.repeat(32));
  const billing=read('Admin/js/features/plan-billing.js');
  await p.addScriptTag({content:`
    const planState=()=>({status:'active'}), purchaseQuote=()=>({amountPaise:100}),rupees=String;
    const api=async path=>{ if(path!=='/confirm')throw Error('Unexpected endpoint'); return {status:window.result||'PENDING'}; };
    ${billing.slice(billing.indexOf('export function renderPlanBilling')).replace('export ','')}
    renderPlanBilling(document.querySelector('main'),{planAccess:{version:2,plan:'starter',ledgerEnabled:true}});
  `});
  await p.getByText('Check payment',{exact:true}).waitFor();
  assert.equal(await p.locator('[data-plan-buy]:enabled').count(),0);
  await p.evaluate(()=>window.result='PAID');
  await p.getByText('Check payment',{exact:true}).click();
  assert.match(await p.locator('[data-plan-status]').innerText(),/confirmed/);
  assert.ok(!p.url().includes('planPayment'));
  await p.close();
} finally { await browser.close(); }
