import { auth, db, ref, push, get, update, serverTimestamp, query, orderByKey, endBefore, limitToLast, Outlet, tenantPath, BUSINESS_ID } from '../firebase.js';
import { standardizeOrderData, showToast, logAudit } from '../utils.js';

const scope = () => [BUSINESS_ID(), Outlet.current, auth.currentUser?.uid].join('/');
const path = () => 'receiptArchive/'+BUSINESS_ID()+'/'+Outlet.current;
const validId = id => /^RCP-[A-Za-z0-9_-]{20}$/.test(id);
const active = expected => {
    if (!auth.currentUser || scope() !== expected) throw Error('Account or outlet changed. Check Payments.');
};

function identity(store,display) {
    const result={config:{}};
    for (const key of ['entityName','storeName','address','gstin','fssai','tagline','poweredBy','reviewUrl','instagram','facebook']) {
        if (typeof store[key]==='string') result[key]=store[key];
    }
    for (const key of ['StoreName','Address','GSTIN','FSSAI','Tagline','PoweredBy','WifiInfo','Social','FeedbackQR']) {
        result.config['show'+key] = display['checkShow'+key] ?? !['GSTIN','FSSAI','WifiInfo','Social'].includes(key);
    }
    result.config.showQR=false;
    return result;
}

// Store print fields only. Never retain customer contacts, authentication details or raw HTML.
function snapshot(raw, paidAt) {
    const bill = standardizeOrderData(raw);
    delete bill.phone;
    delete bill.address;
    delete bill.customerNote;
    delete bill.customerName;
    delete bill.receiptCopy;
    delete bill.testPrint;
    bill.paidAt=paidAt;
    if(raw.depositPaise)bill.depositPaise=raw.depositPaise;
    bill.paymentStatus='Paid';
    bill.paymentEntries=Object.values(bill.paymentEntries || {}).map(e=>({method:e.method,amount:Number(e.amount)}));
    if (raw.collection) {
        const {cashReceivedPaise,changePaise,upiManual} = raw.collection;
        const cash = bill.paymentEntries.filter(e=>e.method==='Cash').reduce((s,e)=>s+Math.round(e.amount*100),0);
        bill.collection = {};
        if (cash) {
            if (!Number.isSafeInteger(cashReceivedPaise) || changePaise !== cashReceivedPaise-cash || changePaise < 0)
                throw Error('Review cash and change.');
            Object.assign(bill.collection,{cashReceivedPaise,changePaise});
        }
        if (upiManual === true) bill.collection.upiManual = true;
    }
    bill.taxItems=Object.values(bill.taxItems || {}).map(t=>({name:t.name,rate:t.rate,amount:Number(t.amount)}));
    if (bill.loyaltyTender) bill.loyaltyTender={amountPaise:bill.loyaltyTender.amountPaise ?? Math.round(bill.loyaltyTender.amount*100)};
    if (!bill.items.length || !Number.isFinite(bill.total) || bill.total<0 || bill.settlementReview) throw Error('Check the bill before recording payment.');
    return JSON.parse(JSON.stringify(bill));
}

const inFlight=new Set();
export async function saveSettlement(raw, keys, changes, create=false, guard=null) {
    if (!Array.isArray(keys) || !keys.length || new Set(keys).size!==keys.length ||
        keys.some(key=>typeof key!=='string' || !key || /[.#$\[\]\/]/.test(key)) || (create && keys.length!==1))
        throw Error('Check the order list before settling.');
    const locks=keys.map(key=>scope()+'/'+key);
    if(locks.some(key=>inFlight.has(key))) throw Error('Payment in progress. Check Payments before retrying.');
    locks.forEach(key=>inFlight.add(key));
    try {
        return await commitSettlement(raw,keys,changes,create,guard);
    } finally {
        locks.forEach(key=>inFlight.delete(key));
    }
}

async function commitSettlement(raw, keys, changes, create, guard) {
    const expected=scope(), actor=auth.currentUser?.uid;
    active(expected);
    const id='RCP-'+push(ref(db,path())).key;
    const [shop,display] = await Promise.all([get(Outlet.ref('settings/Store')),get(Outlet.ref('settings/Display'))]);
    active(expected);
    if (guard && !guard()) throw Error('Bill changed. Review before collecting.');
    const store=identity(shop.val()||{},display.val()||{});
    const issuedAt=serverTimestamp();
    const bill=snapshot(raw,issuedAt);
    if (raw.counterStaffUid) {
        const {resolveOperatorClaim}=await import('./printing.js');
        bill.claimBy=await resolveOperatorClaim(raw.counterStaffUid);
        active(expected);
        if (guard && !guard()) throw Error('Bill changed. Review before collecting.');
    }
    // The archive rule checks the anchor's previous payment state. Devices
    // displaying the same group in different orders must agree on that key.
    const record={actor,issuedAt,bill,store,anchor:[...keys].sort()[0],keys,version:1};
    const patch={};
    for (const [field,value] of Object.entries(changes)) patch[tenantPath(Outlet.current,field)]=value;
    for (const key of keys) {
        const order=tenantPath(Outlet.current,'orders/'+key);
        if (create) patch[order]={...raw,receiptId:id};
        else patch[order+'/receiptId']=id;
    }
    patch[path()+'/'+id]=record;
    await update(ref(db),patch);
    return {id,store,bill:{...bill,paidAt:Date.now()}};
}

export async function recordOrderPayment(key,order,changes,expected) {
    if (expected!==Outlet.ref('orders').toString()) throw Error('Outlet changed. Check Payments.');
    const patch=Object.fromEntries(Object.entries(changes).map(([k,v])=>['orders/'+key+'/'+k,v]));
    return saveSettlement({...order,...changes,orderId:order.orderId||key},[key],patch);
}

export async function openArchived(id) {
    const expected=scope();
    if (!validId(id)) throw Error('Invalid receipt number');
    const record=(await get(ref(db,path()+'/'+id))).val();
    active(expected);
    if (!record) throw Error('Receipt unavailable');
    const {showArchivedReceipt}=await import('./printing.js');
    active(expected);
    showArchivedReceipt(id,record,true);
    void logAudit('Receipts','Opened archived copy '+id,id);
}

export function initArchive() {
    const panel=document.getElementById('receiptArchivePanel');
    if (!panel || panel.dataset.ready) return;
    panel.dataset.ready='1';
    const form=panel.querySelector('form'), input=form.querySelector('input');
    const status=panel.querySelector('[role=status]'), rows=panel.querySelector('[data-results]');
    const more=panel.querySelector('[data-older]');
    const hint=document.createElement('p');
    hint.style.cssText='font-size:13px;line-height:1.5;color:#475569;margin:8px 0';
    hint.textContent='Open a receipt for the original payment. Choose Adjustments to view a correction or record a partial or full refund already returned to the guest.';
    rows.before(hint);
    let cursor=null, sequence=0;
    const reset=()=>{
        sequence++;
        rows.replaceChildren();
        status.textContent='';
        cursor=null;
        more.hidden=true;
        input.value='';
    };
    async function load(older=false) {
        const number=input.value.trim(), expected=scope();
        if (!older) {reset();input.value=number;}
        const request=++sequence;
        more.hidden=true;
        status.textContent='Finding receipts…';
        try {
            const root=ref(db,path());
            const exact=validId(number);
            const lookup=exact ? ref(db,path()+'/'+number) : query(root,orderByKey(),...(cursor?[endBefore(cursor)]:[]),limitToLast(26));
            const [snap,{adjustmentButton}]=await Promise.all([get(lookup),import('./adjustments.js')]);
            if (request!==sequence || expected!==scope()) return;
            const data=exact ? (snap.exists()?[[number,snap.val()]]:[]) : Object.entries(snap.val()||{}).sort(([a],[b])=>a>b?-1:1);
            more.hidden=data.length<=25;
            for (const [id,record] of data.slice(0,25)) {
                cursor=id;
                const bill=record.bill;
                const methods=Object.values(bill.paymentEntries||{}).map(e=>e.method).join(' + ')||bill.paymentMethod||'';
                const detail=[id,bill.orderId,...(record.keys||[]),bill.tableNo,methods,bill.claimBy,bill.total].join(' ').toLowerCase();
                if (!detail.includes(number.toLowerCase())) continue;
                const button=document.createElement('button');
                button.type='button';
                button.style.cssText='display:flex;align-items:center;text-align:left;gap:12px;width:100%;padding:14px 4px;border:0;border-bottom:1px solid #e2e8f0;background:white;cursor:pointer;color:#182337;font:inherit';
                const label=document.createElement('span'), amount=document.createElement('strong');
                label.style.cssText='flex:1;min-width:0;overflow-wrap:anywhere;font-size:13px;line-height:1.6';
                const title=document.createElement('strong');
                title.textContent=id;
                label.append(title,document.createElement('br'),new Date(record.issuedAt).toLocaleString('en-IN',{timeZone:'Asia/Kolkata',dateStyle:'medium',timeStyle:'short'})+' · '+(bill.tableNo?'Table '+bill.tableNo:bill.orderId)+' · '+methods);
                amount.textContent='₹'+Number(bill.total).toFixed(2)+' ›';
                button.append(label,amount);
                button.onclick=()=>{if(expected===scope())openArchived(id).catch(()=>showToast('Receipt unavailable. Check your connection or access.','warning'));};
                const row=document.createElement('div');
                row.style.cssText='display:flex;align-items:center;gap:8px;flex-wrap:wrap;border-bottom:1px solid #e2e8f0;padding:5px 0';
                button.style.flex='1 1 220px';
                button.style.borderBottom='none';
                row.append(button,adjustmentButton(id,record));
                rows.append(row);
            }
            status.textContent=rows.childElementCount ? rows.childElementCount+' matching receipts' : more.hidden ? 'No saved receipts found. For older orders use Payment Tracking below.' : 'No match on these pages. Load older receipts to continue.';
        } catch {
            if(request===sequence) status.textContent='Could not load receipts. Check your connection and outlet access.';
        }
    }
    panel.ontoggle=()=>{if(panel.open)load();else reset();};
    form.onsubmit=e=>{e.preventDefault();load();};
    more.onclick=()=>load(true);
    const clear=()=>{reset();panel.open=false;};
    document.addEventListener('switchOutlet',clear);
    document.addEventListener('tenantResolved',clear);
    if(panel.open)load();
}
