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

function closedTableEligible(record,order,session,id) {
    const bill=record.bill;
    const keys=Object.values(record.keys||{}), orders=Object.values(session?.orders||{});
    const amount=documentAmount(bill);
    const entries=Object.values(bill.paymentEntries||{});
    return keys.length===1 && keys[0]===record.anchor && orders.length===1 && orders[0]===record.anchor &&
        order?.receiptId===id && order.status==='Served' && order.paymentStatus==='Paid' &&
        order.tableId && order.tableId===session?.tableId && order.sessionId===bill.orderId &&
        session.status==='closed' && !session.orderGroups && session.paidAmount===bill.total &&
        !order.riderId && !order.assignedRider && !order.partialRefundPaise && !order.loyaltyTableSession &&
        !order.loyaltyTender && !session.loyaltyTender && !bill.loyaltyTender && !bill.settlementReview &&
        bill.paymentStatus==='Paid' && Number.isSafeInteger(amount) && amount>0 &&
        Math.round((Number(order.total)-Number(session.discount||0))*100)===amount &&
        entries.length>0 && entries.every(e=>e && Number.isFinite(e.amount) && e.amount>=0) &&
        entries.reduce((sum,e)=>sum+Math.round(e.amount*100),0)===amount;
}

async function refundTarget(record,id,prior,expected){
    const order=(await get(Outlet.ref('orders/'+record.anchor))).val();
    check(expected);
    if(!order?.tableId){
        if(!record.bill.tableNo && refundable(record,order,id) && (order.partialRefundPaise||0)===(prior?.amount||0))
            return {label:'Order '+record.anchor};
        throw Error('Use a paid, delivered order without a rider or redeemed reward. Check any previous refunds first.');
    }
    const sid=order.sessionId;
    if(prior || !sid || !/^[A-Za-z0-9_-]+$/.test(sid) || record.keys?.length!==1)
        throw Error('This table needs manual review. Only single-order closed bills can be refunded here.');
    const session=(await get(Outlet.ref('tableSessions/'+sid))).val();
    check(expected);
    if(!closedTableEligible(record,order,session,id))
        throw Error('Check Tables. The session must be closed with one matching paid order, no split groups and no redeemed reward.');
    return {sessionId:sid,label:'Table '+(record.bill.tableNo||order.tableId)+' · Full refund only. The table stays closed.'};
}

function promptAdjustment(kind,label,maximum=0,prior=null,closed=false) {
    const refund=kind==='refund';
    const d=document.createElement('dialog');
    d.setAttribute('aria-label',refund?'Record refund':'Void payment');
    d.style.cssText='width:min(92vw,420px);box-sizing:border-box;margin:auto;border:0;border-radius:16px;padding:20px;color:#152e37;background:white;box-shadow:0 10px 70px #13263655;font:15px/1.5 system-ui';
    d.innerHTML=`<strong style="font-size:18px">${refund?'Record refund':'Reopen bill'}</strong>
      <p style="overflow-wrap:anywhere"></p>
      ${refund?'<label>Returned via <select required style="width:100%;padding:9px"><option value="">Choose method</option><option>Cash</option><option>UPI</option></select></label>':''}
      <label style="display:block;margin-top:12px">Reason · 5–160 characters<textarea rows="3" maxlength="160" placeholder="Explain the correction. Omit personal details." style="box-sizing:border-box;width:100%;padding:9px"></textarea></label>
      <label style="display:block;margin:12px 0"><input type="checkbox"> ${refund?'I already returned the full amount. This record will not transfer money.':'I checked that no money remains collected. This will reopen the bill.'}</label>
      <div style="display:flex;flex-wrap:wrap;gap:10px"><button type="button" class="btn-secondary">Back</button>
      <button type="button" class="btn-primary" disabled>${refund?'Record refund':'Approve void'}</button></div>`;
    d.querySelector('p').textContent=label;
    const [back,save]=d.querySelectorAll('button'), reason=d.querySelector('textarea'), method=d.querySelector('select');
    const checkBox=d.querySelector('input');
    let input;
    if(refund && maximum) {
        const field=document.createElement('label');
        field.textContent=closed?'Full amount returned':prior?'Remaining refund (full balance)':'Amount returned · up to '+money(maximum);
        input=document.createElement('input');
        input.inputMode='decimal';input.value=(maximum/100).toFixed(2);
        input.readOnly=closed || !!prior;
        input.style.cssText='box-sizing:border-box;padding:10px;width:100%;margin:6px 0';
        field.append(input);
        d.querySelector('p').after(field);
        checkBox.parentElement.lastChild.textContent=' I returned this amount. No money will move. Partial refunds require tax and loyalty review.';
        if(closed)checkBox.parentElement.lastChild.textContent=' I already returned the full amount. This records the refund without transferring money or reopening the table.';
        input.oninput=method.onchange=()=>{checkBox.checked=false;save.disabled=true;};
    }
    const amount=()=>input && /^\d{1,10}(?:\.\d{1,2})?$/.test(input.value.trim())?Math.round(Number(input.value)*100):0;
    const ready=()=>reason.value.trim().length>=5 && (!refund || method.value) && checkBox.checked &&
        (!input || (amount()>0 && amount()<=maximum && (!(prior || closed) || amount()===maximum)));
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
        save.onclick=()=>{if(ready()) done({kind,reason:reason.value.trim(),...(refund?{method:method.value}:{}),...(input?{amount:amount(),prior:prior?.amount||0}:{})});};
        document.body.append(d);
        d.showModal();
    });
}

async function commit(id,details,changes,expected) {
    check(expected);
    const patch={};
    for (const [key,value] of Object.entries(changes)) patch[tenantPath(Outlet.current,key)]=value;
    patch[details.kind==='partial'?partialPath(id):ledger(id)]={...details,at:serverTimestamp(),actor:auth.currentUser.uid};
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

const partialPath=id=>'partialRefunds/'+BUSINESS_ID()+'/'+Outlet.current+'/'+id;
async function previewAdjustment(id,record,event,expected,prior=null) {
    const {showReceiptPreview}=await import('./printing.js');
    check(expected);
    const esc=v=>escapeHtml(String(v));
    const html=`<!doctype html><html><head><meta charset="utf-8"><style>body{max-width:72mm;margin:auto;font:14px/1.5 monospace;overflow-wrap:anywhere}h2{border-bottom:1px dashed;padding-bottom:8px}</style></head>
      <body><strong>${esc(record.store?.storeName||'')}</strong><h2>${event.kind==='partial'?'PARTIAL REFUND':event.kind==='refund'?'REFUND RECORDED':'PAYMENT VOIDED'}</h2>
      <p>Original receipt<br>${esc(id)}</p><p>${esc(new Date(event.at).toLocaleString('en-IN',{timeZone:'Asia/Kolkata'}))} IST</p>
      ${prior?'<p>Earlier refund '+money(prior.amount)+' '+esc(prior.method)+' · '+esc(prior.reason)+'</p>':''}<strong>${money(event.amount??documentAmount(record.bill))} ${esc(event.method||'')}</strong><p>${esc(event.reason)}</p>
      ${event.kind==='void'?'':'<p>Total returned '+money((prior?.amount||0)+(event.amount??documentAmount(record.bill)))+'</p><p>Remaining refundable '+money(Math.max(0,documentAmount(record.bill)-(prior?.amount||0)-(event.amount??documentAmount(record.bill))))+'</p>'}
      ${event.sessionId?'<p>Table '+esc(record.bill.tableNo||'')+' · Session remains closed</p>':''}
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
            const [event,prior]=await Promise.all([ledger(id),partialPath(id)].map(async path=>(await get(ref(db,path))).val()));
            check(expected);
            if(event) return await previewAdjustment(id,record,event,expected,prior);
            if(prior && !b.dataset.balance){
                b.dataset.balance='1';
                b.textContent='Review balance';
                return await previewAdjustment(id,record,prior,expected);
            }
            if(!await approver()) return showToast('No adjustment. Only a manager or admin can record a refund.','info');
            check(expected);
            const target=await refundTarget(record,id,prior,expected).catch(error=>{showToast(error.message,'warning');return null;});
            if(!target)return;
            const maximum=documentAmount(record.bill)-(prior?.amount||0);
            if(!Number.isSafeInteger(maximum)||maximum<=0)throw Error();
            const details=await promptAdjustment('refund',target.label+' · '+id+(prior?' · Already returned '+money(prior.amount):''),maximum,prior,!!target.sessionId);
            if(!details) return;
            check(expected);
            const current=await refundTarget(record,id,prior,expected);
            if(current.sessionId!==target.sessionId)throw Error();
            if(target.sessionId)details.sessionId=target.sessionId;
            const key='orders/'+record.anchor+'/';
            const partial=details.amount<maximum;
            if(partial)details.kind='partial';
            await commit(id,details,partial?{[key+'partialRefundPaise']:details.amount,[key+'updatedAt']:serverTimestamp()}:{[key+'status']:'Refunded',[key+'paymentStatus']:'Refunded',
                [key+'adjustedReceiptId']:id,[key+'refundedAt']:serverTimestamp(),[key+'updatedAt']:serverTimestamp()},expected);
            saved=true;
            if(scope()!==expected)return;
            b.textContent=partial?'Review balance':'Refund copy';
            if(partial)b.dataset.balance='1';
            showToast(partial?'Partial refund recorded. Review tax and loyalty separately.':'Refund recorded. Original receipt preserved. Check loyalty history for any earned points.','success');
            const copy=(await get(ref(db,partial?partialPath(id):ledger(id)))).val();
            if(copy) await previewAdjustment(id,record,copy,expected,prior);
        } catch {
            showToast(saved?'Refund recorded. Reopen Adjustments for the copy.':'Check access and refresh the receipt before retrying. Do not return money twice.','warning');
        } finally { b.disabled=false; }
    };
    return b;
}
