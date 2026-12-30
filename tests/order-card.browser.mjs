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
    assert.equal(await el.count(),1);
    assert.equal(await el.locator('img').count(),0);
    assert.match(await el.innerText(),/767\.80/);
    assert.match(await el.innerText(),/2 × Pizza/);
    assert.equal(await el.locator('small').innerText(),'+1 more');
    const box = await el.boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= width && box.y >= 0 && box.y + box.height <= 597);
    assert.ok(width > 600 ? box.y < 100 : box.y > 200);
    await el.getByText('View order').click();
    await page.waitForSelector('[data-id="two"]');
    assert.equal(await page.locator('body').getAttribute('data-last'),'openOrderDrawer:one');
    await el.getByText('Print').click();
    await el.waitFor({state:'detached'});
    assert.equal(await page.locator('body').getAttribute('data-last'),'printReceiptById:two');
    await page.close();
  }
} finally { await browser.close(); }
