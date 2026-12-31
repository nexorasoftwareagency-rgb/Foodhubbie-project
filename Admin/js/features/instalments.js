import {auth,db,get,ref,update,serverTimestamp,Outlet,BUSINESS_ID,tenantPath,isConnected} from '../firebase.js';
import {showToast,logAudit} from '../utils.js';

export function instalmentDue(o){
    if(!o || o.status!=='Delivered' || o.paymentCollected || o.paidAt || o.receiptId || o.assignedRider ||
        o.riderId || o.tableId || o.source==='QR' || o.loyaltyTender || o.partialRefundPaise)return null;
    const total=Math.round(Number(o.total)*100);
    if(!Number.isSafeInteger(total) || total<2 || (o.totalDue!=null && Math.round(o.totalDue*100)!==total))return null;
    const entries=Object.values(o.paymentEntries||{});
    if(o.paymentStatus==='Partial'){
        if(entries.length!==1 || !Number.isSafeInteger(o.depositPaise) || o.depositPaise<=0 || o.depositPaise>=total ||
            o.depositPaise!==Math.round(entries[0].amount*100))return null;
        return total-o.depositPaise;
    }
    return !o.depositPaise && !entries.length && ['Unpaid','Pending'].includes(o.paymentStatus||'Pending')?total:null;
}

function ask(id,due,balance){
    const d=document.createElement('dialog');
    d.style.cssText='width:min(390px,92vw);margin:auto;box-sizing:border-box;padding:20px;border:none;color:#18303b;border-radius:15px;box-shadow:0 12px 70px #152e3766;font:15px/1.5 system-ui';
    d.innerHTML=`<strong></strong><p>Outstanding ₹${(due/100).toFixed(2)}</p>
        <label>Amount received<input type="text" inputmode="decimal" style="padding:10px;width:100%;box-sizing:border-box"></label>
        <p><label>Received via <select><option value="">Choose method</option><option>Cash</option><option>UPI</option></select></label></p>
        <output aria-live="polite"></output>
        <p><label><input type="checkbox"> I checked the cash or merchant credit. This records an external payment.</label></p>
        <button class="btn-secondary" type="button">Back</button>
        <button class="btn-primary" type="button" disabled>${balance?'Settle balance':'Record deposit'}</button>`;
    d.querySelector('strong').textContent=(balance?'Balance · ':'Deposit · ')+id;
    const [input,confirmed]=d.querySelectorAll('input'), method=d.querySelector('select');
    const [back,save]=d.querySelectorAll('button');
    if(balance){input.readOnly=true;input.value=(due/100).toFixed(2);}
    const amount=()=>/^\d{1,10}(?:\.\d{1,2})?$/.test(input.value.trim())?Math.round(Number(input.value)*100):0;
    function review(){
        const n=amount(),ok=n>0 && (balance?n===due:n<due);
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
export async function recordInstalment(id){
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
        const details=await ask(id,due,balance);
        if(!details)return;
        if(!active())throw Error();
        const key=tenantPath(Outlet.current,'orders/'+id);
        const entry={method:details.method,amount:details.amount/100};
        if(!balance){
            await update(ref(db),{
                [depositPath]:{...details,actor:uid,at:serverTimestamp()},
                [key+'/paymentEntries']:[entry],[key+'/paymentStatus']:'Partial',
                [key+'/depositPaise']:details.amount,[key+'/updatedAt']:serverTimestamp()
            });
        } else {
            const deposit=(await get(ref(db,depositPath))).val();
            if(!active() || deposit?.amount!==order.depositPaise || deposit.method!==Object.values(order.paymentEntries)[0].method)throw Error();
            const {recordOrderPayment}=await import('./receipt-history.js');
            if(!active())throw Error();
            await recordOrderPayment(id,order,{paymentEntries:[{method:deposit.method,amount:deposit.amount/100},entry],
                paymentStatus:'Paid',paymentMethod:deposit.method===entry.method?entry.method:deposit.method+' + '+entry.method,
                paidAt:serverTimestamp(),updatedAt:serverTimestamp()},path);
        }
        if(active()){
            showToast(balance?'Balance recorded. Open Receipt history for the paid copy.':'Deposit recorded. View bill for the outstanding amount.','success');
            void logAudit('Payments',balance?'Balance recorded':'Deposit recorded',id);
        }
    }catch{showToast('Check access and refresh Payments before retrying. Do not collect twice.','warning');}
    finally{busy=false;}
}
