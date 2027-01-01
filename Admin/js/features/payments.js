/**
 * PAYMENTS TAB — mob-data-table (plain HTML, no Tabulator)
 * Called from orders.js renderOrders() when activeTab === 'payments'.
 */

import { escapeHtml, formatOrderId } from '../utils.js';

import {instalmentDue,recordInstalment} from './instalments.js';
import {state} from '../state.js';

let _payData = [];
let _paySortField = 'createdAt', _paySortDir = 'desc';

function _badgePayment(pm) {
    const p = String(pm || '—');
    const cls = p.toLowerCase() === 'upi' ? 'upi' : (p.toLowerCase() === 'cash' ? 'cash' : 'cod');
    return `<span class="mob-badge mob-badge-pay-${cls}">${escapeHtml(p)}</span>`;
}

function _badgeStatus(status) {
    const s = status || 'Placed';
    const low = s.toLowerCase();
    const cls = s === 'Paid' ? 'delivered' : low === 'cancelled' ? 'cancelled' : 'pending';
    return `<span class="mob-badge mob-badge-status-${cls}">${escapeHtml(s)}</span>`;
}

function formatDateTime(ts) {
    const d = new Date(ts);
    if (isNaN(d.getTime())) return '\u2014';
    return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', timeZone: 'Asia/Kolkata' })
        + ' ' + d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' });
}

function collectionNote(o) {
    if (/refund|cancel|void|walkout/i.test([o.status,o.paymentStatus].join(' '))) return '';
    const entries=Object.values(o.paymentEntries||{});
    if (o.paymentStatus==='Paid' && Number.isSafeInteger(o.partialRefundPaise) && o.partialRefundPaise>0)
        return 'Returned ₹'+(o.partialRefundPaise/100).toFixed(2)+' · Review tax and loyalty';
    if (o.paymentStatus==='Paid' || (!entries.length && !/partial/i.test(o.paymentStatus))) return '';
    const total=Math.round(Number(o.total)*100);
    const reward=Number(o.loyaltyTender?.amountPaise??Math.round(Number(o.loyaltyTender?.amount||0)*100));
    const due=total-reward;
    const parts=entries.map(e=>Math.round(Number(e?.amount)*100));
    const received=parts.reduce((a,b)=>a+b,0);
    if(!parts.length || ![total,reward,due,received,...parts].every(n=>Number.isSafeInteger(n)&&n>=0)
        || received>due || (o.totalDue!=null && Math.round(o.totalDue*100)!==due) || o.paidAt || o.paymentCollected)
        return 'Check payment record';
    return 'Received ₹'+(received/100).toFixed(2)+' · '+(due===received?'Awaiting confirmation':'Due ₹'+((due-received)/100).toFixed(2));
}

let payFilter='all';
const rupees=n=>'₹'+(n/100).toLocaleString('en-IN',{minimumFractionDigits:2,maximumFractionDigits:2});

function paymentView(o) {
    const review={group:'review',note:'Check payment record',amount:0};
    const other={group:'other',amount:0,note:''};
    if (/refund|cancel|void|walkout/i.test([o.status,o.paymentStatus].join(' '))) return other;
    if(o.settlementReview || o.partialRefundPaise) return {...review,note:collectionNote(o)||review.note};
    if(o.tableId || o.source==='QR' || /dine[ -]?in/i.test(o.type)) return {...other,note:o.paymentStatus==='Paid'?'':'Settle in Tables'};
    const gross=Math.round(Number(o.total)*100);
    const reward=Number(o.loyaltyTender?.amountPaise??Math.round(Number(o.loyaltyTender?.amount??0)*100));
    const due=gross-reward;
    const entries=Object.values(o.paymentEntries||{});
    const valid=n=>Number.isSafeInteger(n)&&n>=0;
    if(o.total==null || String(o.total).trim()==='' || ![gross,reward,due].every(valid) ||
        (o.totalDue!=null && Math.round(Number(o.totalDue)*100)!==due) ||
        entries.some(e=>e?.amount==null || !valid(Math.round(Number(e.amount)*100)))) return review;
    const rider=o.riderId || o.assignedRider;
    const who='Rider · '+(o.riderName || rider);
    if(o.paymentStatus==='Paid'){
        if(entries.length && entries.reduce((s,e)=>s+Math.round(e.amount*100),0)!==due) return review;
        const paidDate=new Date(o.paidAt);
        const dated=(typeof o.paidAt==='number' || typeof o.paidAt==='string') && paidDate.getTime()>0;
        if(!o.receiptId && !dated) return {...review,note:'Paid · Missing payment date. Check records before closing. Do not collect again.'};
        if(!o.paymentCollected) return dated?{...other,note:'Paid '+formatDateTime(o.paidAt)+' IST'}:other;
        if(!rider || !o.paidAt || o.receiptId || o.status!=='Delivered') return review;
        const method=String(o.paymentMethod||'').trim().toUpperCase();
        if(!due) return {...other,note:'Fully covered'};
        if(!['CASH','CARD','UPI'].includes(method) || entries.some(e=>String(e.method).toUpperCase()!==method))return review;
        return method==='CASH'?{group:'cash',amount:due,note:who+' · Cash '+rupees(due)}:{...other,note:who+' · '+method};
    }
    if(o.paidAt || o.paymentCollected || o.receiptId || !['Partial','Pending','Unpaid'].includes(o.paymentStatus||'Pending'))return review;
    const amount=instalmentDue(o);
    if(amount) return {group:'due',amount,note:collectionNote(o)||'Due '+rupees(amount)};
    if(entries.length || o.depositPaise || o.paymentStatus==='Partial')return review;
    if(o.status!=='Delivered') return other;
    if(!due) return {...review,note:'No cash due · confirm settlement'};
    if(rider) return {...review,note:who+' · Verify '+rupees(due)+' before collecting'};
    return {group:'due',amount:due,note:'Due '+rupees(due)+' · Open Orders to settle'};
}

function collectionFilters(tbody,views){
    const container=tbody.closest('.mob-table-scroll');
    if(!container)return;
    let panel=document.getElementById('collectionFilters');
    if(!panel){
        panel=document.createElement('section');
        panel.id='collectionFilters';
        panel.style.cssText='padding:0 14px 12px;color:#23433d';
        panel.innerHTML='<div role="group" aria-label="Payment filters" style="display:flex;gap:8px;flex-wrap:wrap"></div><p style="font-size:12px;line-height:1.5;margin:8px 0 0"></p>';
        container.before(panel);
        for(const key of ['all','due','cash','review']){
            const button=document.createElement('button');
            button.type='button';
            button.dataset.filter=key;
            button.onclick=()=>{payFilter=key;_renderPayTable();};
            panel.firstElementChild.append(button);
        }
    }
    const labels={all:'All',due:'Outstanding',cash:'Rider cash',review:'Review'};
    for(const button of panel.querySelectorAll('button')){
        const key=button.dataset.filter;
        const items=key==='all'?views:views.filter(v=>v.group===key);
        const selected=key===payFilter;
        button.setAttribute('aria-pressed',String(selected));
        button.style.cssText='flex:1 1 128px;border:1px solid #ccdcd5;border-radius:12px;padding:10px;text-align:left;min-height:46px;font:600 13px system-ui;cursor:pointer;'+(selected?'background:#104c40;color:white':'background:white;color:#21453b');
        button.textContent=labels[key]+' ('+items.length+')';
        if(key==='cash'||key==='due'){
            const value=document.createElement('strong');
            value.style.cssText='display:block;font-size:17px;margin-top:3px';
            value.textContent=rupees(items.reduce((s,v)=>s+v.amount,0));
            button.append(value);
        }
    }
    const from=document.getElementById('orderFrom')?.value,to=document.getElementById('orderTo')?.value;
    panel.lastElementChild.textContent='Loaded orders only'+(from&&to?' · '+from+' to '+to+' IST':'')+' · Up to 500 by order date. Outstanding covers delivered balances. Compare rider cash by payment date in Daily closing.';
}

function _renderPayTable() {
    const tbody = document.getElementById('payDataTableBody');
    const countEl = document.getElementById('payTableCount');
    if (!tbody) return;

    const views=new Map(_payData.map(o=>[o,paymentView(o)]));
    collectionFilters(tbody,[...views.values()]);
    const visible=_payData.filter(o=>payFilter==='all'||views.get(o).group===payFilter);
    if(countEl)countEl.textContent=visible.length+' of '+_payData.length+' orders';
    const sorted = visible.sort((a, b) => {
        let av = a[_paySortField], bv = b[_paySortField];
        if (_paySortField === 'total') { av = Number(av || 0); bv = Number(bv || 0); }
        else if (_paySortField === 'createdAt') { av = new Date(av || 0).getTime(); bv = new Date(bv || 0).getTime(); }
        else { av = String(av || '').toLowerCase(); bv = String(bv || '').toLowerCase(); }
        const cmp = av > bv ? 1 : av < bv ? -1 : 0;
        return _paySortDir === 'asc' ? cmp : -cmp;
    });

    if (sorted.length === 0) {
        tbody.innerHTML = `<tr><td colspan="6" class="mob-table-empty">No payments found.</td></tr>`;
        return;
    }

    tbody.innerHTML = sorted.map(o => {
        const view=views.get(o);
        const admin=state.adminData;
        const canCollect=admin && !admin.isDemo && (admin.isSuper || admin.isSupreme || /^(owner|manager|admin)$/i.test(admin.role));
        const id = o.orderId || o.id || 'N/A';
        return `<tr>
            <td>
                <div class="mob-td-strong">${formatDateTime(o.createdAt)}</div>
                <button type="button" class="btn-secondary btn-small" data-action="printReceiptById" data-id="${escapeHtml(id)}">View bill #${escapeHtml(id)}</button>
                ${canCollect && view.group==='due' && !o.depositPaise && instalmentDue(o)?`<button type="button" class="btn-primary btn-small" data-full="${escapeHtml(o.id||id)}">Record ${rupees(view.amount)}</button>`:''}
                ${canCollect && view.group==='due' && instalmentDue(o)?`<button type="button" class="btn-secondary btn-small" data-deposit="${escapeHtml(o.id||id)}">${o.depositPaise?'Settle balance':'Record deposit'}</button>`:''}
            </td>
            <td>
                <div class="mob-td-strong">${escapeHtml(o.customerName || 'Guest')}</div>
                <div class="mob-td-sub">${escapeHtml(o.phone || '')}</div>
            </td>
            <td>${_badgePayment(o.paymentMethod)}</td>
            <td>${_badgeStatus(o.status==='Cancelled' ? 'Cancelled' : o.paymentStatus==='Refunded' ? 'Refunded' : o.paymentCollected && o.paymentStatus !== 'Paid' ? 'Check collection' : o.paymentStatus || 'Pending')}<div class="mob-td-sub">${escapeHtml(view.note)}</div></td>
            <td><span class="mob-outlet-chip">${escapeHtml(String(o.outlet || state.currentOutlet || '—').toUpperCase())}</span></td>
            <td class="mob-th-right"><span class="mob-td-total">\u20B9${Number(o.total || 0).toLocaleString('en-IN')}</span></td>
        </tr>`;
    }).join('');
}

function _initPayTable() {
    const table = document.getElementById('payDataTable');
    if (!table || table.dataset.wired) return;
    table.dataset.wired = '1';
    table.addEventListener('click',e=>{
        const full=e.target.closest('button[data-full]');
        if(full)return void recordInstalment(full.dataset.full,true);
        const button=e.target.closest('button[data-deposit]');
        if(button)void recordInstalment(button.dataset.deposit);
    });

    const sortEl = table.querySelector(`th[data-sort="${_paySortField}"]`);
    if (sortEl) sortEl.classList.add(`mob-sort-${_paySortDir}`);

    table.querySelectorAll('th[data-sort]').forEach(th => {
        th.addEventListener('click', () => {
            const field = th.dataset.sort;
            if (_paySortField === field) {
                _paySortDir = _paySortDir === 'asc' ? 'desc' : 'asc';
            } else {
                _paySortField = field;
                _paySortDir = field === 'total' || field === 'createdAt' ? 'desc' : 'asc';
            }
            table.querySelectorAll('th[data-sort]').forEach(h => h.classList.remove('mob-sort-asc', 'mob-sort-desc'));
            th.classList.add(_paySortDir === 'asc' ? 'mob-sort-asc' : 'mob-sort-desc');
            _renderPayTable();
        });
    });
}

export function renderPayments(orders) {
    import('./receipt-history.js').then(m=>m.initArchive()).catch(()=>{const s=document.querySelector('#receiptArchivePanel [role=status]');if(s)s.textContent='Refresh to load receipt history.';});
    import('./closing.js').then(m=>m.initClosing()).catch(e=>console.warn('Daily closing unavailable',e));
    _payData = orders || [];
    if (_payData.length > 0 && !document.getElementById('payDataTable')?.dataset.wired) {
        _initPayTable();
    }
    _renderPayTable();
}
