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

// Work only from the original snapshot. A later refund has its own dated record.
function receiptAmounts(bill) {
    const cents=v=>v==null || typeof v==='boolean' || String(v).trim()==='' ? NaN : Math.round(Number(v)*100);
    const valid=n=>Number.isSafeInteger(n) && n>=0;
    const total=cents(bill.total),tax=cents(bill.tax??0);
    const reward=bill.loyaltyTender?.amountPaise??cents(bill.loyaltyTender?.amount??0);
    const entries=Object.values(bill.paymentEntries||{}).map(e=>[e?.method==='UPI'?'Online (UPI)':e?.method||'Payment',cents(e?.amount)]);
    const received=entries.length?entries.reduce((n,[,p])=>n+p,0):total-reward;
    const lines=Object.values(bill.taxItems||{}).map(t=>cents(t?.amount));
    const check=bill.paymentStatus!=='Paid' || bill.settlementReview || ![total,reward,received].every(valid) ||
        entries.some(([,p])=>!valid(p)) || received+reward!==total ||
        (bill.totalDue!=null && cents(bill.totalDue)!==received);
    const checkTax=!valid(tax) || tax>total || lines.some(p=>!valid(p)) || (lines.length>0 && lines.reduce((n,p)=>n+p,0)!==tax);
    if(!entries.length && received>0)entries.push([bill.paymentMethod==='UPI'?'Online (UPI)':bill.paymentMethod||'Payment',received]);
    return {total,reward,received,entries,check,checkTax,tax};
}

function receiptCard(id,record,amounts,open,adjust){
    const {bill}=record;
    const {total,reward,received,entries,check,checkTax,tax}=amounts;
    const money=p=>Number.isSafeInteger(p)&&p>=0?'₹'+(p/100).toFixed(2):'—';
    const el=(tag,value,css)=>{
        const node=document.createElement(tag);
        node.textContent=value;
        node.style.cssText='min-width:0;overflow-wrap:anywhere;'+css;
        return node;
    };
    const row=el('article','','padding:12px;border:1px solid #dbe4ec;border-radius:12px;margin-top:10px;background:#fff;color:#142d3a;font-size:14px;line-height:1.45;font-variant-numeric:tabular-nums');
    const flex='display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:6px 14px';
    const header=el('div','',flex);
    const date=new Date(record.issuedAt).toLocaleString('en-IN',{timeZone:'Asia/Kolkata',dateStyle:'medium',timeStyle:'short'});
    const group=String(bill.orderId||'').split(' / ')[1];
    const title=bill.tableNo?'Table '+bill.tableNo+(group?' · Group '+group:''):bill.orderId||'Counter';
    header.append(el('strong',title,'font-size:16px'),el('strong',check?'Check payment':reward&&!received?'Paid with loyalty':'Received '+money(received),
        'font-size:16px;color:'+(check?'#92400e':'#07654e')));
    const methods=entries.filter(([,p])=>p>0).map(([m,p])=>m+' '+money(p));
    if(reward) methods.push('Loyalty '+money(reward));
    row.append(header,el('div',date+' IST · '+id,'font-size:12px;color:#475569;margin:4px 0'),
        el('div',methods.join('  ·  '),'font-weight:600;color:#24495c'));
    const details=el('details','','margin:4px 0');
    const summary=el('summary',checkTax?'Check tax breakdown':'Bill breakdown · '+money(total),
        'cursor:pointer;min-height:44px;padding:11px 0;box-sizing:border-box;color:'+(checkTax?'#92400e':'#164e83')+';font-weight:600');
    details.append(summary);
    const parts=[['Items',bill.subtotal],['Discount',bill.discount],['Service charge',bill.serviceCharge],['Delivery',bill.deliveryFee],['Tax',bill.tax]];
    for(const [name,value] of parts){
        if(!value)continue;
        const line=el('div','',flex+';margin-bottom:5px');
        line.append(el('span',name,''),el('span',(name==='Discount'?'−':'')+money(Math.round(Number(value)*100)),''));
        details.append(line);
    }
    details.append(el('div','Original bill '+money(total)+' · Orders '+Object.values(record.keys||{}).join(', '),'font-weight:600;margin:6px 0'));
    if(check||checkTax)details.append(el('p','Compare the original receipt with Payments and GST records before making a correction.','color:#92400e'));
    const actions=el('div','',flex);
    const view=el('button','View receipt','');
    view.type='button';view.className='btn-secondary';view.onclick=open;
    view.setAttribute('aria-label','View receipt '+id);
    for(const button of [view,adjust]){
        button.style.cssText+=';min-height:44px;flex:1 1 116px;min-width:0;white-space:normal;overflow-wrap:anywhere;padding:8px';
        actions.append(button);
    }
    row.append(details,actions);
    return row;
}

export function initArchive() {
    const panel=document.getElementById('receiptArchivePanel');
    if (!panel || panel.dataset.ready) return;
    panel.dataset.ready='1';
    const form=panel.querySelector('form'), input=form.querySelector('input');
    const status=panel.querySelector('[role=status]'), rows=panel.querySelector('[data-results]');
    const more=panel.querySelector('[data-older]');
    input.style.fontSize='16px';
    input.style.minHeight='44px';
    input.style.minWidth='0';
    input.style.flexBasis='160px';
    form.querySelector('button').style.minHeight='44px';
    more.style.minHeight='44px';
    const hint=document.createElement('p');
    hint.style.cssText='font-size:13px;line-height:1.5;color:#475569;margin:8px 0';
    hint.textContent='Original payments are shown before refunds. Use Adjustments to check corrections or record money already returned.';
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
                const amounts=receiptAmounts(bill);
                const searchable=[id,bill.orderId,...Object.values(record.keys||{}),bill.tableNo,bill.paymentMethod,bill.claimBy,bill.total,
                    ...amounts.entries.map(e=>e[0]),...[amounts.total,amounts.received,amounts.reward,...amounts.entries.map(e=>e[1])].map(p=>(p/100).toFixed(2))];
                if(!searchable.join(' ').toLowerCase().includes(number.toLowerCase().replace(/^₹\s*/,'')))continue;
                const open=()=>{if(expected===scope())openArchived(id).catch(()=>showToast('Receipt unavailable. Check your connection or access.','warning'));};
                rows.append(receiptCard(id,record,amounts,open,adjustmentButton(id,record)));
            }
            status.textContent=rows.childElementCount ? rows.childElementCount+(rows.childElementCount===1?' matching receipt':' matching receipts') : more.hidden && number ? 'No matching receipt. Try another number or clear the search.' : more.hidden ? 'No saved receipts found. For older orders use Payment Tracking below.' : 'No match on these pages. Load older receipts to continue.';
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
