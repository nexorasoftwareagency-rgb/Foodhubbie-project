import {auth, db, ref, get, update, serverTimestamp, Outlet, tenantPath, BUSINESS_ID, isConnected} from '../firebase.js';
import {escapeHtml, showToast, logAudit} from '../utils.js';

const money = p => '₹'+(p/100).toFixed(2);
const scope = () => [BUSINESS_ID(),Outlet.current,auth.currentUser?.uid].join('/');
const ledger = id => 'receiptAdjustments/'+BUSINESS_ID()+'/'+Outlet.current+'/'+id;
const check = expected => {
    if (!isConnected() || !auth.currentUser || scope() !== expected) throw Error('Reconnect and check the active outlet.');
};
const manager = a => !!a && !a.isDemo && (a.isSuper || a.isSupreme || /^(admin|owner|manager)$/i.test(a.role));
async function approver() {
    return manager((await get(ref(db,'admins/'+auth.currentUser.uid))).val());
}
function documentAmount(bill) {
    return Math.round(Number(bill.total)*100)-Number(bill.loyaltyTender?.amountPaise||0);
}
function refundable(record,order,id) {
    const b=record.bill, amount=documentAmount(b);
    const entries=Object.values(b.paymentEntries||{});
    return record.keys?.length===1 && record.keys[0]===record.anchor && order?.receiptId===id &&
        order.status==='Delivered' && order.paymentStatus==='Paid' && !order.tableId && !order.assignedRider &&
        !order.riderId && !order.loyaltyTender && !b.loyaltyTender && !b.settlementReview &&
        amount>0 && amount===Math.round(order.total*100) && amount===Math.round((order.totalDue??order.total)*100) &&
        (!entries.length || entries.reduce((s,e)=>s+Math.round(e.amount*100),0)===amount);
}

function promptAdjustment(kind,label) {
    const refund=kind==='refund';
    const d=document.createElement('dialog');
    d.setAttribute('aria-label',refund?'Record full refund':'Void payment');
    d.style.cssText='width:min(92vw,420px);box-sizing:border-box;margin:auto;border:0;border-radius:16px;padding:20px;color:#152e37;background:white;box-shadow:0 10px 70px #13263655;font:15px/1.5 system-ui';
    d.innerHTML=`<strong style="font-size:18px">${refund?'Record full refund':'Reopen bill'}</strong>
      <p style="overflow-wrap:anywhere"></p>
      ${refund?'<label>Returned via <select required style="width:100%;padding:9px"><option value="">Choose method</option><option>Cash</option><option>UPI</option></select></label>':''}
      <label style="display:block;margin-top:12px">Reason · 5–160 characters<textarea rows="3" maxlength="160" placeholder="Explain the correction. Omit personal details." style="box-sizing:border-box;width:100%;padding:9px"></textarea></label>
      <label style="display:block;margin:12px 0"><input type="checkbox"> ${refund?'I already returned the full amount. This record will not transfer money.':'I checked that no money remains collected. This will reopen the bill.'}</label>
      <div style="display:flex;flex-wrap:wrap;gap:10px"><button type="button" class="btn-secondary">Back</button>
      <button type="button" class="btn-primary" disabled>${refund?'Record refund':'Approve void'}</button></div>`;
    d.querySelector('p').textContent=label;
    const [back,save]=d.querySelectorAll('button'), reason=d.querySelector('textarea'), method=d.querySelector('select');
    const ready=()=>reason.value.trim().length>=5 && (!refund || method.value) && d.querySelector('input').checked;
    d.oninput=()=>{save.disabled=!ready();};
    d.onkeydown=e=>e.stopPropagation();
    return new Promise(resolve=>{
        const cancel=()=>done(null);
        function done(value){
            document.removeEventListener('switchOutlet',cancel);
            d.close(); d.remove(); resolve(value);
        }
        document.addEventListener('switchOutlet',cancel);
        d.oncancel=back.onclick=cancel;
        save.onclick=()=>{if(ready()) done({kind,reason:reason.value.trim(),...(refund?{method:method.value}:{})});};
        document.body.append(d);
        d.showModal();
    });
}

async function commit(id,details,changes,expected) {
    check(expected);
    const patch={};
    for (const [key,value] of Object.entries(changes)) patch[tenantPath(Outlet.current,key)]=value;
    patch[ledger(id)]={...details,at:serverTimestamp(),actor:auth.currentUser.uid};
    await update(ref(db),patch);
    if(scope()===expected) void logAudit('Payments',details.kind+' recorded for '+id,id);
}

export async function prepareVoid(label) {
    const expected=scope();
    check(expected);
    if(!await approver()) throw Error('An admin or manager must approve a void.');
    check(expected);
    const details=await promptAdjustment('void',label);
    if(!details) return null;
    return async (changes,orders) => {
        check(expected);
        const paid=orders.filter(o=>o.status!=='Cancelled');
        const id=paid[0]?.receiptId;
        if(!id || paid.some(o=>o.receiptId!==id || o.paymentStatus!=='Paid'))
            throw Error('Open one paid bill with an archived receipt. Review legacy or mixed bills in Payments.');
        const record=(await get(ref(db,'receiptArchive/'+BUSINESS_ID()+'/'+Outlet.current+'/'+id))).val();
        if(record?.keys?.length!==paid.length || paid.some(o=>!record.keys.includes(o.id))) throw Error('Receipt and order list differ.');
        for(const o of paid) {
            const fields={status:'Served',paymentStatus:'Unpaid',receiptId:null,adjustedReceiptId:id,paidAt:null,
                paymentMethod:null,paymentEntries:null,paymentDetails:null,discount:0,discountLabel:null,discountId:null,
                discountSource:null,updatedAt:serverTimestamp()};
            for(const [k,v] of Object.entries(fields)) changes['orders/'+o.id+'/'+k]=v;
        }
        await commit(id,details,changes,expected);
    };
}

async function previewAdjustment(id,record,event,expected) {
    const {showReceiptPreview}=await import('./printing.js');
    check(expected);
    const esc=v=>escapeHtml(String(v));
    const html=`<!doctype html><html><head><meta charset="utf-8"><style>body{max-width:72mm;margin:auto;font:14px/1.5 monospace;overflow-wrap:anywhere}h2{border-bottom:1px dashed;padding-bottom:8px}</style></head>
      <body><strong>${esc(record.store?.storeName||'')}</strong><h2>${event.kind==='refund'?'REFUND RECORDED':'PAYMENT VOIDED'}</h2>
      <p>Original receipt<br>${esc(id)}</p><p>${esc(new Date(event.at).toLocaleString('en-IN',{timeZone:'Asia/Kolkata'}))} IST</p>
      <strong>${money(documentAmount(record.bill))} ${esc(event.method||'')}</strong><p>${esc(event.reason)}</p>
      <p>Adjustment copy · No amount to pay</p></body></html>`;
    showReceiptPreview(html,event.kind+'-'+id);
}

export function adjustmentButton(id,record) {
    const b=document.createElement('button'), expected=scope();
    b.type='button'; b.className='btn-secondary btn-small'; b.textContent='Adjustments';
    b.setAttribute('aria-label','Adjustments for '+id);
    b.onclick=async()=>{
        b.disabled=true;
        let saved=false;
        try {
            check(expected);
            const event=(await get(ref(db,ledger(id)))).val();
            check(expected);
            if(event) return await previewAdjustment(id,record,event,expected);
            if(!await approver()) return showToast('No adjustment. Only a manager or admin can record a refund.','info');
            check(expected);
            const order=(await get(Outlet.ref('orders/'+record.anchor))).val();
            check(expected);
            if(!refundable(record,order,id)) return showToast('No adjustment. Full refunds require one delivered, paid order without a table, rider or reward. Use Tables to void a table payment.','info');
            const details=await promptAdjustment('refund',money(documentAmount(record.bill))+' · Order '+record.anchor+' · '+id);
            if(!details) return;
            check(expected);
            const key='orders/'+record.anchor+'/';
            await commit(id,details,{[key+'status']:'Refunded',[key+'paymentStatus']:'Refunded',
                [key+'adjustedReceiptId']:id,[key+'refundedAt']:serverTimestamp(),[key+'updatedAt']:serverTimestamp()},expected);
            saved=true;
            if(scope()!==expected)return;
            b.textContent='Refund copy';
            showToast('Refund recorded. Original receipt preserved.','success');
            const copy=(await get(ref(db,ledger(id)))).val();
            if(copy) await previewAdjustment(id,record,copy,expected);
        } catch {
            showToast(saved?'Refund recorded. Reopen Adjustments for the copy.':'Check access and refresh the receipt before retrying. Do not return money twice.','warning');
        } finally { b.disabled=false; }
    };
    return b;
}
