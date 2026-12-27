// Offline real Kitchen markup/styles/tables renderer with an in-memory Firebase stand-in.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright';
const read = path => fs.readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const passthrough = new Map([
    ['/Admin/index.html','text/html'], ['/Admin/style.css','text/css'],
    ['/Admin/mobile-overrides.css','text/css'], ['/Admin/kitchen-queue.css','text/css'],
    ['/Admin/js/features/tables.js','text/javascript'],
]);
const firebase = `
const time = Date.now();
const mk = (n,status,type,source,extra = {}) => ({orderId:n, status,type,source, createdAt:time-60000, items:[{name:'Masala dosa',qty:2,size:'Large',addons:['Chutney']}], ...extra});
const data={orders:{
    new1:mk('FH-1001','Placed','Online','WA'),
    prep1:mk('FH-1002','Confirmed','Pickup','APP',{orderMode:'pickup'}),
    readyDine:mk('FH-1003','Ready','Dine-in','QR',{tableId:'t1'}),
    readyPickup:mk('FH-1004','Ready','Pickup','APP',{orderMode:'pickup',paymentStatus:'Pending'}),
    readyDelivery:mk('FH-1005','Ready','Online','WA'),
    readyCounter:mk('FH-1007','Ready','Walk-in','POS'),
    readyUnknown:mk('FH-1008','Ready','Unclassified','unknown'),
    old1:mk('FH-1006','Delivered','Online','WA'),
},tables:{t1:{ id:'t1',number:'4',status:'occupied' }},tableSessions:{},tableRequests:{}};
const listeners = [];
const value = p => p.split('/').filter(Boolean).reduce((out,k) => out?.[k], data);
const snap = p => ({val:() => value(p),exists:() => value(p) != null});
const publish = p => listeners.filter(l=>l.p===p || p.startsWith(l.p+'/')).forEach(l=>l.cb(snap(l.p)));
window.__writes=[];
window.__refreshOrders=()=>publish('orders');
export const Outlet={current:'fixture',ref:p=>p}; export const BUSINESS_ID=()=> 'fixture-business';
export const ref=(_db,p)=>p, query=p=>p, orderByChild=()=>null, limitToLast=()=>null, startAt=()=>null;
export const get=async p=>snap(p);
export const onValue=(p,cb)=>{listeners.push({p,cb}); cb(snap(p)); return ()=>{};};
export const isConnected=()=>true, onConnectionChange=()=>()=>{};
export const runTransaction=async (p,fn)=>{
  const row = fn(structuredClone(value(p)));
  if(!row) return {committed:false};
  assertPath(p); data.orders[p.split('/')[1]]=row;
  window.__writes.push({p,status:row.status});
  publish(p); return {committed:true};
};
function assertPath(p){if(!/^orders\\/[^/]+$/.test(p))throw Error('unexpected fixture write '+p);}
export const set=async()=>{throw Error('unexpected set');},update=async()=>{throw Error('unexpected update');};
export const remove=async()=>{throw Error('unexpected remove');},push=async()=>{throw Error('unexpected push');};
`;
const modules = {
    '/Admin/js/firebase.js':firebase,
    '/Admin/js/state.js':'export const state={ordersMap:new Map()};',
    '/Admin/js/ui-utils.js':'export const showToast=()=>{},showConfirm=()=>{},showDeleteConfirm=()=>{};',
    '/Admin/js/features/printing.js':'export const printOrderReceipt=()=>{};',
    '/Admin/js/utils.js':`export const haptic=()=>{},logAudit=()=>{},gateManualDiscountPin=()=>{},gateManagerPin=()=>{},playNotificationSound=()=>{};
    export const escapeHtml=x=>String(x??'').replace(/[<>"']/g,'_'); export const formatOrderId=x=>String(x);`,
    '/Admin/js/ui.js':'export const loadLucide=async()=>{}; export const canAccessTab=tab=>tab === "orders" && window.__orderAccess !== false;',
    '/Admin/js/features/discount-evaluator.js':'export const evaluateDiscount=()=>{},recordDiscountUsage=()=>{},getAllDiscounts=()=>({}),getEligibleOffersForDisplay=()=>[];',
    '/Admin/js/utils/qr.js':'export const qrDataUri=()=>"";',
};
const mainSource = read('Admin/js/main.js');
const uiSource = read('Admin/js/ui.js');
// Keep the production router actions and role gates pinned while the isolated
// test substitutes auth/session startup and uses a harmless action logger.
assert.match(mainSource, /case 'advanceTableOrder': if \(e.target.closest\('#tab-tables'\)\) break;.*window\.__tables\?\.advanceOrder/);
assert.match(mainSource, /case 'openOrderDrawer':.*openOrderDrawer\(id\)/);
assert.match(uiSource, /case 'live':\s*\{\s*const \{ loadTableManagement \} = await mod\('tables'\)/);
const browser = await chromium.launch(process.env.KDS_TEST_CHROME==='1'?{channel:'chrome'}:{});
try {
    for (const width of [320,390,1366]) {
        const page = await browser.newPage({viewport:{width,height:800},reducedMotion:'reduce'});
        const errors = [], external = [];
        page.on('pageerror',err=>errors.push(err.message));
        await page.route('**/*',r=>{
            const url = new URL(r.request().url());
            if (url.hostname !== 'fixture.test') { external.push(url.hostname); return r.abort(); }
            if (modules[url.pathname]) return r.fulfill({contentType:'text/javascript',body:modules[url.pathname]});
            if (passthrough.has(url.pathname)) return r.fulfill({contentType:passthrough.get(url.pathname),body:read(url.pathname.slice(1))});
            return r.abort();
        });
        await page.goto('http://fixture.test/Admin/index.html');
        await page.evaluate(async ()=>{
            document.getElementById('initial-loader')?.remove();
            document.getElementById('authOverlay')?.remove();
            for (let n=document.getElementById('tab-live');n&&n!==document.documentElement;n=n.parentElement) {
                n.classList.remove('hidden');
                if (getComputedStyle(n).display==='none') n.style.display='block';
            }
            window.__opened=[];
            const {loadTableManagement}=await import('/Admin/js/features/tables.js');
            loadTableManagement();
            document.addEventListener('click',event=>{
                if (!event.target.closest('#tab-live')) return;
                const a=event.target.closest('[data-action]');
                if (a?.dataset.action==='advanceTableOrder') window.__tables.advanceOrder(a.dataset.id,a.dataset.next);
                if (a?.dataset.action==='openOrderDrawer'||a?.dataset.action==='openTableDrawerByOrder') window.__opened.push([a.dataset.action,a.dataset.id||a.dataset.orderId]);
            });
        });
        const root=page.locator('#tab-live');
        const stage=n=>root.locator('[data-kds-stage="'+n+'"]');
        const button=n=>root.locator('button[data-kds-view="'+n+'"]');
        const card=id=>root.locator('[data-kds-order="'+id+'"]');
        await card('readyDelivery').waitFor();
        assert.equal(await button('all').innerText().then(s=>s.replace(/\s/g,'')), 'All7');
        assert.equal(await button('new').innerText().then(s=>s.replace(/\s/g,'')), 'New1');
        assert.equal(await button('preparing').innerText().then(s=>s.replace(/\s/g,'')), 'Preparing1');
        assert.equal(await button('ready').innerText().then(s=>s.replace(/\s/g,'')), 'Ready5');
        assert.equal(await card('old1').count(),0);
        assert.equal(await page.evaluate(()=>window.__writes.length),0);
        await button('ready').focus(); await page.keyboard.press('Enter');
        assert.equal(await button('ready').getAttribute('aria-pressed'),'true');
        assert(!await stage('new').isVisible()); assert(!await stage('preparing').isVisible());
        assert.match(await card('readyDine').innerText(),/Table 4/i);
        assert.equal(await card('readyDelivery').locator('[data-next="Served"]').count(),0);
        assert.equal(await card('readyPickup').locator('[data-next="Served"]').count(),0);
        assert.equal(await card('readyDine').locator('[data-next="Served"]').count(),1);
        await card('readyPickup').getByRole('button',{name:/Open pickup order/}).click();
        await card('readyDelivery').getByRole('button',{name:/Open delivery order/}).click();
        await card('readyCounter').getByRole('button',{name:/Open counter order/}).click();
        await card('readyUnknown').getByRole('button',{name:/^Open order for order/}).click();
        assert.deepEqual(await page.evaluate(()=>window.__opened),[['openOrderDrawer','readyPickup'],['openOrderDrawer','readyDelivery'],['openOrderDrawer','readyCounter'],['openOrderDrawer','readyUnknown']]);
        assert.equal(await page.evaluate(()=>window.__writes.length),0);
        await button('all').click();
        const next=card('new1').getByRole('button',{name:/Confirm order/});
        assert((await next.boundingBox()).height>=44);
        await next.focus();
        await page.evaluate(()=>{ window.__previousFocus=document.activeElement; window.__refreshOrders(); });
        await page.waitForFunction(()=>!window.__previousFocus.isConnected && document.activeElement?.getAttribute('aria-label')==='Confirm order for order FH-1001');
        await page.keyboard.press('Enter');
        await page.waitForFunction(()=>window.__writes.length===1);
        await stage('preparing').locator('[data-kds-order="new1"]').waitFor();
        assert.deepEqual(await page.evaluate(()=>window.__writes),[{p:'orders/new1',status:'Confirmed'}]);
        assert.equal(await root.locator('.kitchen-card').count(),7);
        const bounds = await root.evaluate(el=>{
            const left=el.getBoundingClientRect().left,right=el.getBoundingClientRect().right;
            return [...el.querySelectorAll('button')].every(b=>!b.offsetWidth|| (b.getBoundingClientRect().left>=left-1 && b.getBoundingClientRect().right<=right+1));
        });
        assert(bounds,'queue buttons fit their view at '+width+'px');
        if(width<900) assert.equal(await stage('ready').locator('[data-kds-col]').evaluate(el=>getComputedStyle(el).overflowY),'visible');
        await page.evaluate(()=>{window.__orderAccess=false;window.__refreshOrders();});
        await card('readyPickup').getByText('Ready for the front counter or dispatch team').waitFor();
        assert.equal(await card('readyPickup').locator('[data-action]').count(),0,'no new order drawer for Kitchen-only role');
        assert.equal(await card('readyDelivery').locator('[data-action]').count(),0,'no dispatch action for Kitchen-only role');
        assert.equal(await card('readyDine').locator('[data-next="Served"]').count(),1);
        assert.deepEqual(errors,[]);
        assert(!external.some(x=>/firebaseio|firebasedatabase|razorpay/i.test(x)),'no live DB or payment network attempts');
        await page.close();
    }
    console.log('PASS: Kitchen queue 320/390/1366px, counts, keyboard, fulfilment routes, controls, no external data, one synthetic transition.');
} finally { await browser.close(); }
