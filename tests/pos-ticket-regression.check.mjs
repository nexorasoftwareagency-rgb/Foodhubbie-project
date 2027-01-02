import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read = name => readFileSync('Admin/js/features/'+name+'.js','utf8');
const pos = read('pos'), tables = read('tables'), orders = read('orders');
const section = (text, from, end) => {
    const i = text.indexOf(from), j = text.indexOf(end, i+from.length);
    assert.ok(i>=0 && j>i, from);
    return text.slice(i,j);
};
const claim = Function('return '+section(pos,'function claimPaidTable','/**'))();
const row = {number:'03',capacity:4,token:'sample',status:'free',area:'garden'};
const take = claim(row,'sid');
const {updatedAt,...occupied}=take(null);
assert.ok(updatedAt>0);
assert.deepEqual(occupied,{...row,status:'occupied',currentSession:'sid'});
assert.equal(take(null),undefined);
for (const patch of [{status:'occupied'},{currentSession:'another'},{active:false},{token:'changed'},{number:'04'}])
    assert.equal(take({...row,...patch}),undefined);
assert.equal(take({...row,capacity:6}).capacity,6);
assert.equal(row.status,'free');
const matches = Function('return '+section(pos,'function matchesCoupon','export async function applyWalkinCoupon'))();
const auto = { type:'global' };
assert.equal(matches({discount:auto},'YAY99'),false);
assert.equal(matches({allApplied:[auto,{type:'coupon',couponCode:'YAY99'}]},'yay99'),true);
const state={};
const pin = Function('state','ui','document','renderWalkinCart','Date',
    'const collectingSale=false;'+section(pos,'let lastPreset;', 'function matchesCoupon').replace('export ','')+';return setPinnedDiscount')(
    state,{showToast(){}},{getElementById:()=>null},async()=>{}, {now:()=>time});
let time=1000;
for (const delta of [0,226,161,142,149,131,126,420]) { time+=delta;pin('offer'); }
assert.equal(state.walkinPinnedDiscountId,'offer');
time+=600;pin('offer');
assert.equal(state.walkinPinnedDiscountId,null);
const writes=[];
const record = Function('Outlet','set','push','runTransaction','console',
    'return '+section(read('discount-evaluator'),'async function recordDiscountUsage','\n}')+'\n}')(
    {ref:p=>p},async(path,value)=>writes.push({path,value}),()=>({key:'usage'}),
    async(ref,fn)=>({committed:!!fn(null)}),{warn(){}});
await record({discountId:'offer',orderId:'example',amountGiven:21,channel:'pos'});
assert.equal(writes[0].path,'discountsUsage/usage');
assert.equal(writes[0].value.amountGiven,21);
assert.equal(writes[0].value.orderId,'example');
assert.doesNotMatch(tables,/_syncCustomersFromOrders|_syncCustomerFromOrder/);
assert.match(tables,/paid\.paymentStatus !== 'Paid'/);
assert.match(orders,/await get\(Outlet.ref\('orders\/' \+ id\)\)/);
assert.match(pos,/orders: \[orderId\]/);
console.log('POS offer, table contention, usage logging and KDS checks passed.');
