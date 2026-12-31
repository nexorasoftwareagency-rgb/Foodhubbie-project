import {auth, db, ref, get, query, orderByChild, startAt, endBefore, Outlet, BUSINESS_ID, isConnected} from '../firebase.js';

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
    if (!bill || bill.paymentStatus!=='Paid' || bill.settlementReview ||
        ![total,reward,due].every(valid) || (bill.totalDue!=null && paise(bill.totalDue)!==due) ||
        entries.some(e=>!valid(paise(e?.amount))) ||
        (entries.length && entries.reduce((s,e)=>s+paise(e.amount),0)!==due) ||
        (event && !['refund','void'].includes(event.kind))) {
        row.warning='Excluded · check payment record';
        return row;
    }
    if(event?.kind==='refund') row[channel(event.method)]=-due;
    else if(entries.length) for(const e of entries) row[channel(e.method)]+=sign*paise(e.amount);
    else row[channel(bill.paymentMethod)]=sign*due;
    row.reward=sign*reward;
    row.net=sign*due;
    if (row.Other) row.warning='Confirm method';
    if (!valid(tax) || tax>total || (lines.length && lines.reduce((s,t)=>s+paise(t?.amount),0)!==tax))
        row.warning+=(row.warning?' · ':'')+'Check tax lines';
    else row.tax=sign*tax;
    return row;
}

export function reconcile(receipts,orders,events,originals={}) {
    const rows=[];
    const covered=new Set();
    for(const [id,r] of Object.entries(receipts)) {
        for(const key of Object.values(r.keys||{})) covered.add(key);
        covered.add(r.anchor);
        rows.push(receiptRow(id,r.issuedAt,r.bill?.tableNo?'Table':'Counter / Admin',r.bill));
    }
    for(const [key,o] of Object.entries(orders)) {
        if(o.receiptId || covered.has(key)) continue;
        const rider=o.paymentCollected && (o.riderId || o.assignedRider);
        if(/cancel|refund|void|walkout/i.test(o.status) || (o.sessionId && (o.tableId || o.source==='QR'))) {
            rows.push({...logRow(key,o.paidAt,'Legacy','review'),warning:'Excluded · check original bill'});
        } else {
            const row=receiptRow(key,o.paidAt,rider?'Rider':'Legacy',o);
            if(rider)row.rider=String(o.riderId||o.assignedRider);
            rows.push(row);
        }
    }
    for(const [id,event] of Object.entries(events)) {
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
    const [receipts,orders,events,isoOrders]=await Promise.all([
        range(path('receiptArchive'),'issuedAt'),range(Outlet.ref('orders'),'paidAt'),range(path('receiptAdjustments'),'at'),
        get(query(Outlet.ref('orders'),orderByChild('paidAt'),startAt(new Date(first).toISOString()),endBefore(new Date(end).toISOString()))).then(s=>s.val()||{})
    ]);
    check();
    const originals={};
    const missing=Object.keys(events).filter(id=>!receipts[id]);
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
    return reconcile(receipts,orders,events,originals);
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

function renderClosing(host,result,date) {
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
    if(!rows.length) { add(host,'p','No timestamped payments or corrections for this day.'); return; }
    const handovers=new Map();
    for(const r of rows)if(r.rider && r.Cash) handovers.set(r.rider,(handovers.get(r.rider)||0)+r.Cash);
    if(handovers.size){
        const list=add(host,'details','','margin:10px 0');
        add(list,'summary','Rider cash by collector · '+handovers.size,'cursor:pointer;font-weight:600');
        for(const [id,value] of handovers)add(list,'p',id+' · '+money(value),'overflow-wrap:anywhere');
    }
    const fields=add(host,'div','',grid);
    for(const [title,expected] of [['Counter cash counted',t.Cash-riderCash],['Rider cash handed in',riderCash],['UPI net received',t.UPI]]) {
        const label=add(fields,'label',title,'font-size:13px;font-weight:600');
        const input=add(label,'input','','display:block;padding:9px;width:100%;min-width:0;box-sizing:border-box;border:1px solid #bccbc8;border-radius:8px;margin:5px 0;background:white;color:#19332d');
        input.inputMode='decimal'; input.placeholder='0.00'; input.autocomplete='off';
        const output=add(label,'output','');
        input.oninput=()=>{output.textContent=variance(input.value,expected);output.style.color=output.textContent==='Matches'?'#146347':'#994315';};
    }
    add(host,'p','Compare sales only. Exclude opening cash and account separately for payouts. Counts stay on this screen and reset on refresh.','font-size:12px');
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
    <p style="font-size:13px">Includes archived payments, dated rider collections and corrections on their recorded day. Older orders without a payment timestamp are excluded. UPI amounts are recorded by staff.</p>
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
            renderClosing(host,result,day);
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
