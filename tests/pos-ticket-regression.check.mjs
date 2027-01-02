import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read = name => readFileSync('Admin/js/features/'+name+'.js','utf8');
const pos = read('pos'), tables = read('tables'), orders = read('orders');
const section = (text, from, end) => {
    const i = text.indexOf(from), j = text.indexOf(end, i+from.length);
    assert.ok(i>=0 && j>i, from);
    return text.slice(i,j);
};
const moduleText = read('pos-table');
const db = {};
let fail = '', seq = 0;
const {claim,place} = Function('get','set','child','push','update','runTransaction',
    section(moduleText,'const changed','export async function sendTicket')+';return {claim:claimTable,place}')(
    async path=>({val:()=>db[path]}), async (path,data)=>{db[path]=data;},
    (base,path)=>base+path,()=>({key:'id'+ ++seq}),
    async (path,data)=>{
        if (path===fail) throw Error('write failed');
        if (path==='/') for (const [key,v] of Object.entries(data)) db[path+key]=v;
        else Object.assign(db[path],data);
    },
    async (path,fn)=>{
        const out=fn(db[path]);
        if (!out) return {committed:false};
        db[path]=out;
        return {committed:true};
    });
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
db['/tables/t']=row;
const ticket={orderId:'one',subtotal:100,tax:5,serviceCharge:0,total:105};
const send=(t,orderId,gid)=>place('/',{id:'t',t,gid},{...ticket,orderId},'9876543210',()=>{});
fail='/';
await assert.rejects(send(row,'failed'),/write failed/);
assert.equal(db['/tables/t'].status,'free');
fail='none';
await send(row,'one');
const busy=db['/tables/t'], sid=busy.currentSession, session='/tableSessions/'+sid;
const gid=db['/orders/one'].orderGroupId;
assert.equal(db['/orders/one'].status,'Placed');
assert.equal(db['/orders/one'].paymentStatus,'Pending');
assert.equal(db['/tableSessionsContact/'+sid].customerPhone,'9876543210');
assert.ok(!JSON.stringify([db[session],db['/orders/one']]).includes('9876543210'));
await assert.rejects(send(row,'stale'),/changed/);
db[session].orderGroups.second={status:'active',orders:[]};
await send(busy,'two','second');
assert.deepEqual(db[session].orders,['one','two']);
assert.deepEqual(db[session].orderGroups[gid].orders,['one']);
assert.deepEqual(db[session].orderGroups.second.orders,['two']);
assert.equal(db[session].grandTotal,210);
fail='/orders/three';
await assert.rejects(send(busy,'three',gid),/write failed/);
assert.equal(db[session].grandTotal,210);
assert.deepEqual(db[session].orders,['one','two']);
assert.equal(db['/orders/three'],null);
db[session].orderGroups.second.status='paid';
await assert.rejects(send(busy,'four','second'),/changed/);
db[session].status='billing';
await assert.rejects(send(busy,'five',gid),/changed/);
assert.equal(db[session].grandTotal,210);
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
assert.doesNotMatch(pos,/walkinTableNo|claimPaidTable|posSettled/);
console.log('POS offer, table contention, usage logging and KDS checks passed.');
