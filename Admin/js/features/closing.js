import {auth, db, ref, get, set, serverTimestamp, query, orderByChild, startAt, endBefore, Outlet, BUSINESS_ID, isConnected} from '../firebase.js';

import {state} from '../state.js';
import {roleLevel} from '../ui.js';
const allowed = () => !!(state.adminData?.isSuper || state.adminData?.isSupreme || roleLevel(state.adminData?.role)>=1);
const paise = n => n == null || typeof n==='boolean' || String(n).trim()==='' ? NaN : Math.round(Number(n)*100);
const money = n => (n<0?'−':'')+'₹'+(Math.abs(n)/100).toLocaleString('en-IN',{minimumFractionDigits:2,maximumFractionDigits:2});
const valid = n => Number.isSafeInteger(n) && n>=0;
const methods = ['Cash','UPI','Card','Other'];
const channel = name => methods.find(m=>m.toLowerCase()===String(name).trim().toLowerCase()) || 'Other';
const today = () => new Date(Date.now()+19800000).toISOString().slice(0,10);
const scope = () => [BUSINESS_ID(),Outlet.current,auth.currentUser?.uid].join('/');
const logRow = (id,at,source,kind) => ({id,at,source,kind,Cash:0,UPI:0,Card:0,Other:0,reward:0,tax:0,net:0,warning:''});

function receiptRow(id,at,source,bill,event) {
    const row=logRow(id,at,source,event?.kind||'payment');
    const total=paise(bill?.total);
    const reward=Number(bill?.loyaltyTender?.amountPaise ?? paise(bill?.loyaltyTender?.amount??0));
    const due=total-reward;
    const entries=Object.values(bill?.paymentEntries||{});
    const tax=paise(bill?.tax??0);
    const lines=Object.values(bill?.taxItems||{});
    const sign=event?-1:1;
    const refund=event?.kind==='partial' || event?.kind==='refund';
    const deposit=!event ? Number(bill?.depositPaise||0) : 0;
    const moved=refund ? (event.amount??due) : due-deposit;
    if (!bill || bill.paymentStatus!=='Paid' || bill.settlementReview ||
        ![total,reward,due,deposit,moved].every(valid) || moved>due || (deposit && (entries.length!==2 || paise(entries[0]?.amount)!==deposit)) || (bill.totalDue!=null && paise(bill.totalDue)!==due) ||
        entries.some(e=>!valid(paise(e?.amount))) ||
        (entries.length && entries.reduce((s,e)=>s+paise(e.amount),0)!==due) ||
        (event && !['refund','void','partial'].includes(event.kind))) {
        row.warning='Excluded · check payment record';
        return row;
    }
    if(refund) row[channel(event.method)]=-moved;
    else if(deposit){row.kind='balance';row[channel(entries[1].method)]=moved;}
    else if(entries.length) for(const e of entries) row[channel(e.method)]+=sign*paise(e.amount);
    else row[channel(bill.paymentMethod)]=sign*due;
    row.reward=event?.kind==='partial'?0:sign*reward;
    row.net=sign*moved;
    if(event?.kind==='partial'){
        row.warning='Partial refund · review tax and loyalty separately';
        return row;
    }
    if (row.Other) row.warning='Confirm method';
    if (!valid(tax) || tax>total || (lines.length && lines.reduce((s,t)=>s+paise(t?.amount),0)!==tax))
        row.warning+=(row.warning?' · ':'')+'Check tax lines';
    else row.tax=sign*tax;
    return row;
}

export function reconcile(receipts,orders,events,originals={},deposits={},partials={}) {
    const rows=[];
    const covered=new Set();
    for(const [id,r] of Object.entries(receipts)) {
        for(const key of Object.values(r.keys||{})) covered.add(key);
        covered.add(r.anchor);
        rows.push(receiptRow(id,r.issuedAt,r.bill?.tableNo?'Table':'Counter / Admin',r.bill));
    }
    for(const [key,o] of Object.entries(orders)) {
        if(o.receiptId) {
            const linked=receipts[o.receiptId]||originals[o.receiptId];
            if(!linked || (linked.anchor!==key && !Object.values(linked.keys||{}).includes(key))) {
                rows.push({...logRow(key,o.paidAt,'Archive','review'),warning:'Excluded · missing or mismatched receipt '+o.receiptId});
            }
            continue;
        }
        if(covered.has(key)) continue;
        const rider=o.paymentCollected && (o.riderId || o.assignedRider);
        const method=String(o.paymentMethod||'').trim().toUpperCase();
        if(o.paymentCollected && (!rider || (o.status && o.status!=='Delivered') ||
            !['CASH','UPI','CARD','COVERED','LOYALTY'].includes(method) ||
            Object.values(o.paymentEntries||{}).some(e=>String(e?.method||'').toUpperCase()!==method))) {
            rows.push({...logRow(key,o.paidAt,'Rider','review'),warning:'Excluded · verify collector, delivery and payment method'});
        } else if(/cancel|refund|void|walkout/i.test(o.status) || (o.sessionId && (o.tableId || o.source==='QR'))) {
            rows.push({...logRow(key,o.paidAt,'Legacy','review'),warning:'Excluded · check original bill'});
        } else {
            const row=receiptRow(key,o.paidAt,rider?'Rider':'Legacy',o);
            if(rider)row.rider=String(o.riderId||o.assignedRider);
            rows.push(row);
        }
    }
    for(const [id,event] of Object.entries(deposits)){
        const row=logRow(id,event.at,'Counter / Admin','deposit');
        if(valid(event.amount) && ['Cash','UPI'].includes(event.method))row.net=row[event.method]=event.amount;
        else row.warning='Excluded · check deposit';
        rows.push(row);
    }
    for(const [id,event] of [...Object.entries(partials),...Object.entries(events)]) {
        const original=receipts[id]||originals[id];
        rows.push(receiptRow(id,event.at,original?.bill?.tableNo?'Table':'Counter / Admin',original?.bill,event));
    }
    rows.sort((a,b)=>a.at-b.at || a.id.localeCompare(b.id));
    const totals=logRow('','','','');
    for(const row of rows) for(const key of [...methods,'reward','tax','net']) totals[key]+=row[key];
    const riderCash=rows.filter(r=>r.source==='Rider').reduce((sum,r)=>sum+r.Cash,0);
    return {rows,totals,riderCash,issues:rows.filter(r=>r.warning).length};
}

export async function loadClosing(from,to) {
    const expected=scope();
    const first=Date.parse(from+'T00:00:00+05:30'), end=Date.parse(to+'T00:00:00+05:30')+86400000;
    if(!Number.isFinite(first) || !Number.isFinite(end) || first>=end) throw Error('Choose a valid date range.');
    function check(){
        if(!allowed() || !isConnected() || !auth.currentUser || expected!==scope()) throw Error('Check your connection and outlet.');
    }
    check();
    const path=key=>ref(db,key+'/'+BUSINESS_ID()+'/'+Outlet.current);
    const range=async (root,key)=> (await get(query(root,orderByChild(key),startAt(first),endBefore(end)))).val()||{};
    const [deposits,partials,receipts,orders,events,isoOrders]=await Promise.all([
        range(path('orderDeposits'),'at'),range(path('partialRefunds'),'at'),
        range(path('receiptArchive'),'issuedAt'),range(Outlet.ref('orders'),'paidAt'),range(path('receiptAdjustments'),'at'),
        get(query(Outlet.ref('orders'),orderByChild('paidAt'),startAt(new Date(first).toISOString()),endBefore(new Date(end).toISOString()))).then(s=>s.val()||{})
    ]);
    check();
    const originals=Object.create(null);
    // paidAt can precede the archive timestamp across midnight. Check the link
    // but count the payment only on the archive's issue date.
    const links=[...Object.values(orders),...Object.values(isoOrders)].map(o=>o.receiptId)
        .filter(id=>typeof id==='string' && /^RCP-[A-Za-z0-9_-]{20}$/.test(id));
    const missing=[...new Set([...Object.keys(events),...Object.keys(partials),...links])].filter(id=>!receipts[id]);
    for(let i=0;i<missing.length;i+=12){
        check();
        await Promise.all(missing.slice(i,i+12).map(async id=>{
            originals[id]=(await get(ref(db,'receiptArchive/'+BUSINESS_ID()+'/'+Outlet.current+'/'+id))).val();
        }));
    }
    check();
    for(const [id,o] of Object.entries(isoOrders)) {
        const at=Date.parse(o.paidAt);
        if(at>=first && at<end)orders[id]={...o,paidAt:at};
    }
    return reconcile(receipts,orders,events,originals,deposits,partials);
}

export function closingReport({rows,issues}) {
    const result=methods.map(method=>{
        const entries=rows.filter(r=>r[method]);
        const sum=arr=>arr.reduce((s,r)=>s+r[method],0)/100;
        return [method,entries.length,sum(entries.filter(r=>r[method]>0)),sum(entries.filter(r=>r[method]<0)),sum(entries)];
    }).filter(r=>r[1]);
    if(issues) result.push(['Check in Daily closing',issues,null,null,null]);
    return {columns:['Method','Entries','Received','Corrections','Net'],rows:result,colTypes:['text','num','money','money','money']};
}

function variance(raw,expected){
    if(!raw.trim()) return '';
    if(!/^-?\d{1,10}(?:\.\d{1,2})?$/.test(raw.trim())) return 'Enter a valid amount';
    const delta=paise(raw)-expected;
    return delta===0?'Matches':(delta>0?'Over ':'Short ')+money(Math.abs(delta));
}

function countLines(result){
    const {totals:t,riderCash,rows}=result;
    const riders=new Map();
    for(const r of rows) if(r.rider && r.Cash) riders.set(r.rider,(riders.get(r.rider)||0)+r.Cash);
    return [
        ['Counter cash counted',t.Cash-riderCash],
        ['UPI net received',t.UPI],
        ...[...riders].sort(([a],[b])=>a.localeCompare(b)).map(([id,n])=>['Cash handed in · '+id,n])
    ];
}

function closingSave(host,fields,result,date,add){
    const context=scope();
    const area=add(host,'div','','margin:12px 0');
    const path='dailyClosings/'+BUSINESS_ID()+'/'+Outlet.current+'/'+date;
    const status=add(area,'p','Loading saved counts…','font-size:13px');
    status.setAttribute('role','status');
    const current=()=>area.isConnected && context===scope() && allowed();
    const history=add(area,'div','','overflow-wrap:anywhere');
    const values=[...fields.querySelectorAll('input')];
    const lines=countLines(result);
    const note=add(area,'textarea','','box-sizing:border-box;padding:10px;width:100%;border-radius:8px');
    note.maxLength=200;
    note.placeholder='Explain differences or changes to a saved count';
    note.setAttribute('aria-label','Closing note');
    const confirm=add(area,'label','','display:block;margin:10px 0');
    const box=add(confirm,'input','');
    box.type='checkbox';
    confirm.append(' I checked the counter, UPI and all rider amounts shown.');
    const save=add(area,'button','Save closing','margin:6px 0');
    save.className='btn-primary';save.type='button';save.disabled=true;
    let version=0, ready=false;
    function review(){
        const counts=values.map((v,i)=>({label:lines[i][0],expected:lines[i][1],actual:paise(v.value)}));
        const invalid=values.some((v,i)=>!/^\-?\d{1,10}(?:\.\d{1,2})?$/.test(v.value.trim()) || (i>1 && counts[i].actual<0));
        const reason=version>0 || counts.some(c=>c.expected!==c.actual) || result.issues>0;
        save.disabled=!ready || invalid || !box.checked || (reason && note.value.trim().length<5);
        if(ready) status.textContent=invalid?'Enter every count, including zero.':reason && note.value.trim().length<5?
            'Add a note of at least five characters for a correction or discrepancy.':box.checked?'Ready to save. Previous counts will remain available.':'Check the amounts and confirm below.';
        return counts;
    }
    fields.addEventListener('input',()=>{box.checked=false;review();});
    note.oninput=box.onchange=review;
    async function load(){
        const revisions=(await get(ref(db,path))).val()||{};
        if(!current())return;
        const items=Object.values(revisions).sort((a,b)=>b.version-a.version);
        version=items[0]?.version||0;
        history.replaceChildren();
        add(history,'strong',items.length?'Closing history · '+date:'No saved closing for '+date);
        for(const item of items){
            const d=add(history,'details','','padding:9px 0');
            add(d,'summary','Version '+item.version+' · '+new Date(item.at).toLocaleString('en-IN',{timeZone:'Asia/Kolkata'})+' IST · Net '+money(item.net),'cursor:pointer');
            add(d,'p','Recorded by '+item.actor+' · '+item.entries+' entries · Tax '+money(item.tax)+' · Rewards '+money(item.reward));
            for(const line of Object.values(item.counts||{})){
                add(d,'p',line.label+' · Expected '+money(line.expected)+' · Counted '+money(line.actual)+' · '+variance((line.actual/100).toFixed(2),line.expected));
            }
            if(item.note)add(d,'p',item.note);
        }
        if(version && (items[0].net!==result.totals.net || items[0].entries!==result.rows.length ||
            items[0].tax!==result.totals.tax || items[0].reward!==result.totals.reward ||
            items[0].card!==result.totals.Card || items[0].other!==result.totals.Other || items[0].issues!==result.issues || JSON.stringify(Object.values(items[0].counts||{}).map(c=>[c.label,c.expected]))!==JSON.stringify(lines)))
            add(history,'p','Payments have changed since the last closing. Review the new totals.','color:#97470a');
        save.textContent=version?'Save revised closing':'Save closing';
        ready=true;review();
    }
    save.onclick=async()=>{
        const counts=review();
        if(!current() || save.disabled)return;
        const record={version:version+1,actor:auth.currentUser.uid,at:serverTimestamp(),net:result.totals.net,
            tax:result.totals.tax,reward:result.totals.reward,entries:result.rows.length,counts,note:note.value.trim(),
            card:result.totals.Card,other:result.totals.Other,issues:result.issues};
        ready=false;save.disabled=true;
        for(const el of [...values,note,box])el.disabled=true;
        status.textContent='Rechecking payments…';
        try {
            const fresh=await loadClosing(date,date);
            if(!current())return;
            if(JSON.stringify(fresh.rows)!==JSON.stringify(result.rows) || !isConnected()) {
                status.textContent='Payments or connection changed. Refresh before saving.';return;
            }
            await set(ref(db,path+'/v'+record.version),record);
            if(!current())return;
            box.checked=false;note.value='';
            await load();
            status.textContent='Closing saved · Version '+record.version;
        } catch {
            status.textContent='Refresh and check closing history before retrying. Another manager may have saved a revision.';
        } finally {
            for(const el of [...values,note,box])el.disabled=false;
        }
    };
    load().catch(()=>{status.textContent='Saved counts unavailable. Check manager access and refresh.';});
}

function renderClosing(host,result,date,historyEnabled=false) {
    const {rows,totals:t,riderCash,issues}=result;
    host.replaceChildren();
    const add=(parent,tag,value,style='')=>{
        const el=document.createElement(tag);
        el.textContent=value;
        el.style.cssText=style;
        parent.append(el);
        return el;
    };
    const grid='display:grid;grid-template-columns:repeat(auto-fit,minmax(min(145px,100%),1fr));gap:10px;margin:12px 0';
    const top=add(host,'div','',grid);
    for(const [title,value] of [['Net collected',t.net],['Counter cash',t.Cash-riderCash],['Rider cash',riderCash],['UPI',t.UPI],['Card',t.Card],['Other',t.Other]]) {
        const card=add(top,'div','','padding:12px;background:#f1f6f5;border-radius:12px;color:#24423c;overflow-wrap:anywhere');
        add(card,'small',title);
        add(card,'strong',money(value),'display:block;font-size:19px;margin-top:4px;font-variant-numeric:tabular-nums');
    }
    add(host,'p',rows.length+' entries · Net rewards '+money(t.reward)+' · Recorded tax after corrections '+money(t.tax),'font-size:13px');
    if(issues) add(host,'p',issues+' entries need review. Check the details before closing.','font-weight:600;color:#9c4210');
    if(!rows.length) add(host,'p','No timestamped payments or corrections for this day.');
    const handovers=new Map();
    for(const r of rows)if(r.rider && r.Cash) handovers.set(r.rider,(handovers.get(r.rider)||0)+r.Cash);
    if(handovers.size){
        const list=add(host,'details','','margin:10px 0');
        add(list,'summary','Rider cash by collector · '+handovers.size,'cursor:pointer;font-weight:600');
        for(const [id,value] of handovers){
            const cash=rows.filter(r=>r.rider===id && r.Cash);
            const group=add(list,'details','','margin:8px 0;padding:10px;background:#f5f8f7;border-radius:10px;overflow-wrap:anywhere');
            add(group,'summary',id+' · '+cash.length+' cash '+(cash.length===1?'order':'orders')+' · '+money(value),'cursor:pointer;font-weight:600');
            for(const r of cash) add(group,'p','#'+r.id+' · '+new Date(r.at).toLocaleTimeString('en-IN',{timeZone:'Asia/Kolkata',hour:'2-digit',minute:'2-digit'})+' · '+money(r.Cash));
        }
    }
    const fields=add(host,'div','',grid);
    for(const [title,expected] of countLines(result)) {
        const label=add(fields,'label',title+' · '+money(expected),'font-size:13px;font-weight:600');
        const input=add(label,'input','','display:block;padding:9px;width:100%;min-width:0;box-sizing:border-box;border:1px solid #bccbc8;border-radius:8px;margin:5px 0;background:white;color:#19332d');
        input.inputMode='decimal'; input.placeholder='0.00'; input.autocomplete='off';
        const output=add(label,'output','');
        input.oninput=()=>{output.textContent=variance(input.value,expected);output.style.color=output.textContent==='Matches'?'#146347':'#994315';};
    }
    add(host,'p','Compare sales only. Exclude opening cash and account separately for payouts. Save the closing to keep these counts.','font-size:12px');
    if(historyEnabled) closingSave(host,fields,result,date,add);
    if(!rows.length)return;
    const detail=add(host,'details','','margin-top:12px');
    add(detail,'summary','Review entries · '+date,'font-weight:600;cursor:pointer');
    const columns=['Receipt or order','Time (IST)','Source','Entry',...methods,'Rewards','Tax','Net','Review'];
    const data=rows.map(r=>[r.id,new Date(r.at).toLocaleTimeString('en-IN',{timeZone:'Asia/Kolkata'}),r.rider?'Rider '+r.rider:r.source,r.kind,...[...methods,'reward','tax','net'].map(k=>(r[k]/100).toFixed(2)),r.warning]);
    const exportBtn=add(host,'button','Export entries CSV','margin-top:12px');
    exportBtn.type='button'; exportBtn.className='btn-secondary';
    exportBtn.onclick=async()=>{
        const expected=scope();
        const {toCsvMatrix}=await import('../../shared/report-export.js');
        if(!allowed() || !exportBtn.isConnected || scope()!==expected)return;
        const records=data.map(row=>row.map((v,i)=>i>=4 && i<=10?Number(v):v));
        const csv=toCsvMatrix(columns,records);
        const a=document.createElement('a');
        a.href=URL.createObjectURL(new Blob(['\ufeff',csv],{type:'text/csv;charset=utf-8'}));
        a.download='closing-'+date+'.csv';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),5000);
    };
    const box=add(detail,'div','','max-height:350px;overflow:auto');
    const table=add(box,'table','','font-size:13px;white-space:nowrap;width:100%');
    for(const row of [columns,...data]){
        const tr=add(table,'tr','');
        for(const v of row)add(tr,row===columns?'th':'td',v,'text-align:left;padding:8px;border-bottom:1px solid #ddd');
    }
}

export function initClosing(){
    const archive=document.getElementById('receiptArchivePanel');
    if(!allowed() || !archive || document.getElementById('dailyClosing')) return;
    const panel=document.createElement('details');
    panel.id='dailyClosing';panel.className='mob-card';panel.style.cssText='padding:16px;margin-bottom:12px;min-width:0';
    panel.innerHTML=`<summary style="font-weight:700;cursor:pointer">Daily closing · Cash &amp; UPI</summary>
    <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin:12px 0">
    <label>Payment date (IST) <input type="date" style="padding:8px;border:1px solid #ccd5dc;border-radius:8px"></label>
    <button type="button" class="btn-secondary">Refresh</button></div>
    <p style="font-size:13px">Deposits, balances, rider collections and corrections use the recorded day. Tax is shown on settlement and reversed on full refund. Review partial refunds separately. Older orders without a payment timestamp are excluded. UPI amounts are recorded by staff.</p>
    <div role="status"></div><div data-closing></div>`;
    archive.before(panel);
    const date=panel.querySelector('input'), status=panel.querySelector('[role=status]'), host=panel.querySelector('[data-closing]');
    date.max=date.value=today();
    let version=0;
    async function refresh(){
        const n=++version, day=date.value;
        host.replaceChildren();
        status.textContent='';
        if(!panel.open)return;
        if(!day || day>today()){status.textContent='Choose today or an earlier date.';return;}
        status.textContent='Checking payments…';
        try {
            const result=await loadClosing(day,day);
            if(version!==n)return;
            status.textContent='';
            renderClosing(host,result,day,true);
        }catch{
            if(version===n)status.textContent='Could not load closing. Check access and connection, then refresh.';
        }
    }
    panel.ontoggle=refresh;
    date.onchange=refresh;
    panel.querySelector('button').onclick=refresh;
    const clear=()=>{version++;panel.open=false;host.replaceChildren();status.textContent='';date.value=today();panel.hidden=!allowed();};
    document.addEventListener('switchOutlet',clear);
    document.addEventListener('tenantResolved',clear);
}
