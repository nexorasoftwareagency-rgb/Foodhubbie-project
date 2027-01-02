import fs from 'node:fs';
import assert from 'node:assert/strict';
const read=f=>fs.readFileSync('Admin/js/features/'+f+'.js','utf8').replace(/^import .*$/gm,'').replaceAll('export function','function');
const code = read('notifications').split('/**\n * ADD NOTIFICATION')[0] + read('dashboard-attention');
const test = new Function('document',`

const state={adminData:{},currentActiveTab:'dashboard'}, Outlet={ref:x=>x};
let feed, sounds=0, stops=0, allow=true;
const canAccessTab=()=>allow, playNotificationSound=()=>sounds++, formatOrderId=id=>id;
const escapeHtml=s=>String(s).replaceAll('<','&lt;');
const onValue=(ref,cb)=>{feed=v=>cb({val:()=>v});return ()=>stops++};

${code}

const card=()=>document.querySelector('#fh-order-card'), banner=document.querySelector('button');
let n=0;function ok(v){if(!v)throw Error('assertion '+(n+1));n++}
syncAttention();syncAttention();
const req={tableNumber:'<img src=x>',type:'water',createdAt:Date.now(),status:'pending'};
feed({old:{...req,createdAt:1}});ok(!card()&&!banner.hidden);
feed({x:req});ok(sounds===1&&card().innerText.includes('Water requested'));ok(!card().querySelector('img'));
ok(card().querySelector('[data-tab]').dataset.tab==='tables');
feed({x:req});ok(sounds===1);
showOrderCard({orderId:'abc',total:234},'abc');ok(card().innerText.includes('New order'));
dismissOrderCard('abc');ok(card().innerText.includes('Customer request'));
feed({x:{...req,status:'resolved'}});ok(!card()&&banner.hidden);
orderAttention('abc',{status:'Confirmed',training:true},'Placed');ok(!card());
orderAttention('abc',{status:'Confirmed'},'Placed');ok(card().innerText.includes('Order accepted')&&sounds===2);
ok(card().querySelector('[data-tab]').dataset.tab==='live');
orderAttention('abc',{status:'Confirmed'},'Confirmed');ok(sounds===2);
orderAttention('abc',{status:'Ready'},'Confirmed');ok(!card());
feed({z:{...req,type:'bill'}});ok(card().innerText.includes('Bill requested'));
state.currentActiveTab='tables';syncAttention();ok(!card()&&stops===1&&banner.hidden);
state.currentActiveTab='dashboard';allow=false;syncAttention();feed({x:req});ok(!card());

return n;`);
let current;
const banner = {};
const document = {
    body: { appendChild(node) { current = node; } },
    getElementById: id => id === 'fhPendingRequests' ? banner : current,
    querySelector: selector => selector === 'button' ? banner : selector.endsWith('small') ? null : current,
    createElement: () => ({
        setAttribute() {}, remove() { current = null; },
        get innerText() { return this.innerHTML + this.title; },
        querySelectorAll() { return []; },
        querySelector(selector) {
            if (selector === 'img') return this.innerHTML.includes('<img');
            if (selector === '[data-tab]') return {dataset:{tab:this.innerHTML.match(/data-tab="([^"]+)"/)[1]}};
            return this;
        },
        set textContent(text) { this.title = text; }
    })
};
assert.equal(test(document), 16);
console.log('16 dashboard attention checks passed');

