import {auth,db,get,ref,update,serverTimestamp,Outlet,BUSINESS_ID,tenantPath,isConnected} from '../firebase.js';
import {confirmPlanUsage} from './plan-usage.js';
import {showToast,logAudit} from '../utils.js';

export function instalmentDue(o){
    if(!o || o.settlementReview || o.status!=='Delivered' || o.paymentCollected || o.paidAt || o.receiptId || o.assignedRider ||
        o.riderId || o.tableId || o.source==='QR' || /dine[ -]?in/i.test(o.type) || o.loyaltyTender || o.partialRefundPaise)return null;
    const total=Math.round(Number(o.total)*100);
    if(!Number.isSafeInteger(total) || total<2 || (o.totalDue!=null && Math.round(o.totalDue*100)!==total))return null;
    const entries=Object.values(o.paymentEntries||{});
    if(o.paymentStatus==='Partial'){
        if(entries.length!==1 || !Number.isSafeInteger(o.depositPaise) || o.depositPaise<=0 || o.depositPaise>=total ||
            !['Cash','UPI'].includes(entries[0]?.method) || o.depositPaise!==Math.round(entries[0].amount*100))return null;
        return total-o.depositPaise;
    }
    return !o.depositPaise && !entries.length && ['Unpaid','Pending'].includes(o.paymentStatus||'Pending')?total:null;
}

function ask(id,due,balance,full=false){
    const fixed=balance || full;
    const d=document.createElement('dialog');
    d.style.cssText='width:min(390px,92vw);margin:auto;box-sizing:border-box;padding:20px;border:none;color:#18303b;border-radius:15px;box-shadow:0 12px 70px #152e3766;font:15px/1.5 system-ui';
    d.innerHTML=`<strong></strong><p>Outstanding ₹${(due/100).toFixed(2)}</p>
        <label>Amount received<input type="text" inputmode="decimal" style="padding:10px;width:100%;box-sizing:border-box"></label>
        <p><label>Received via <select><option value="">Choose method</option><option>Cash</option><option>UPI</option></select></label></p>
        <output aria-live="polite"></output>
        <p><label><input type="checkbox"> I checked the cash or merchant credit. This records an external payment.</label></p>
        <button class="btn-secondary" type="button">Back</button>
        <button class="btn-primary" type="button" disabled>${full?'Record payment':balance?'Settle balance':'Record deposit'}</button>`;
    d.querySelector('strong').textContent=(full?'Full payment · ':balance?'Balance · ':'Deposit · ')+id;
    const [input,confirmed]=d.querySelectorAll('input'), method=d.querySelector('select');
    const [back,save]=d.querySelectorAll('button');
    if(fixed){input.readOnly=true;input.value=(due/100).toFixed(2);}
    const amount=()=>/^\d{1,10}(?:\.\d{1,2})?$/.test(input.value.trim())?Math.round(Number(input.value)*100):0;
    function review(){
        const n=amount(),ok=n>0 && (fixed?n===due:n<due);
        d.querySelector('output').textContent=ok?'Remaining ₹'+((due-n)/100).toFixed(2):'Enter a deposit below the total. Settle the rest in one payment.';
        save.disabled=!ok || !method.value || !confirmed.checked;
    }
    input.oninput=method.onchange=()=>{confirmed.checked=false;review();};
    confirmed.onchange=review;
    review();
    d.onkeydown=e=>e.stopPropagation();
    return new Promise(resolve=>{
        const cancel=()=>end(null);
        function end(result){
            document.removeEventListener('switchOutlet',cancel);
            d.close();d.remove();resolve(result);
        }
        d.oncancel=back.onclick=cancel;
        save.onclick=()=>{review();if(!save.disabled)end({amount:amount(),method:method.value});};
        document.addEventListener('switchOutlet',cancel);
        document.body.append(d);d.showModal();
    });
}

let busy=false;
export async function recordInstalment(id,full=false){
    if(busy)return;
    busy=true;
    const path=Outlet.ref('orders').toString(),uid=auth.currentUser?.uid;
    const active=()=>isConnected() && uid && uid===auth.currentUser?.uid && path===Outlet.ref('orders').toString();
    try{
        if(!active())throw Error();
        const depositPath='orderDeposits/'+BUSINESS_ID()+'/'+Outlet.current+'/'+id;
        const order=(await get(Outlet.ref('orders/'+id))).val();
        const due=instalmentDue(order);
        if(!due || !active())throw Error();
        const balance=order.paymentStatus==='Partial';
        if(full && balance)throw Error();
        const details=await ask(order.orderId||id,due,balance,full);
        if(!details)return;
        const latest=(await get(Outlet.ref('orders/'+id))).val();
        if(!active() || instalmentDue(latest)!==due || latest.paymentStatus!==order.paymentStatus ||
            latest.orderId!==order.orderId || latest.depositPaise!==order.depositPaise ||
            JSON.stringify(latest.paymentEntries)!==JSON.stringify(order.paymentEntries))throw Error();
        const key=tenantPath(Outlet.current,'orders/'+id);
        const entry={method:details.method,amount:details.amount/100};
        if(!balance && !full){
            await update(ref(db),{
                [depositPath]:{...details,actor:uid,at:serverTimestamp()},
                [key+'/paymentEntries']:[entry],[key+'/paymentStatus']:'Partial',
                [key+'/depositPaise']:details.amount,[key+'/updatedAt']:serverTimestamp()
            });
        } else {
            const deposit=(await get(ref(db,depositPath))).val();
            if(!active() || (full ? deposit!=null : (!deposit || deposit.amount!==order.depositPaise ||
                deposit.method!==Object.values(order.paymentEntries)[0].method)))throw Error();
            const {recordOrderPayment}=await import('./receipt-history.js');
            if(!active())throw Error();
            await recordOrderPayment(id,latest,{paymentEntries:full?[entry]:[{method:deposit.method,amount:deposit.amount/100},entry],
                paymentStatus:'Paid',paymentMethod:full || deposit.method===entry.method?entry.method:deposit.method+' + '+entry.method,
                paidAt:serverTimestamp(),updatedAt:serverTimestamp()},path);
        }
        if(active()){
            if ((full || balance) && order.source!=='POS') void confirmPlanUsage(id);
            showToast(full?'Payment recorded. Open Receipt history for the paid copy.':balance?'Balance recorded. Open Receipt history for the paid copy.':'Deposit recorded. View bill for the outstanding amount.','success');
            void logAudit('Payments',full?'Full payment recorded':balance?'Balance recorded':'Deposit recorded',id);
        }
    }catch{showToast('Check access and refresh Payments before retrying. Do not collect twice.','warning');}
    finally{busy=false;}
}
