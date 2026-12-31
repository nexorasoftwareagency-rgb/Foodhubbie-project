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
    const p = (pm || '—');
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
    const parts=entries.map(e=>Math.round(Number(e.amount)*100));
    const received=parts.reduce((a,b)=>a+b,0);
    if(!parts.length || ![total,reward,due,received,...parts].every(n=>Number.isSafeInteger(n)&&n>=0)
        || received>due || (o.totalDue!=null && Math.round(o.totalDue*100)!==due) || o.paidAt || o.paymentCollected)
        return 'Check payment record';
    return 'Received ₹'+(received/100).toFixed(2)+' · '+(due===received?'Awaiting confirmation':'Due ₹'+((due-received)/100).toFixed(2));
}

function _renderPayTable() {
    const tbody = document.getElementById('payDataTableBody');
    const countEl = document.getElementById('payTableCount');
    if (!tbody) return;

    if (countEl) countEl.textContent = `${_payData.length} payment${_payData.length === 1 ? '' : 's'}`;

    const sorted = [..._payData].sort((a, b) => {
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
        const admin=state.adminData;
        const canCollect=admin && !admin.isDemo && (admin.isSuper || admin.isSupreme || /^(owner|manager|admin)$/i.test(admin.role));
        const id = o.orderId || o.id || 'N/A';
        return `<tr>
            <td>
                <div class="mob-td-strong">${formatDateTime(o.createdAt)}</div>
                <button type="button" class="btn-secondary btn-small" data-action="printReceiptById" data-id="${escapeHtml(id)}">View bill #${escapeHtml(id)}</button>
                ${canCollect && instalmentDue(o)?`<button type="button" class="btn-secondary btn-small" data-deposit="${escapeHtml(o.id||id)}">${o.depositPaise?'Settle balance':'Record deposit'}</button>`:''}
            </td>
            <td>
                <div class="mob-td-strong">${escapeHtml(o.customerName || 'Guest')}</div>
                <div class="mob-td-sub">${escapeHtml(o.phone || '')}</div>
            </td>
            <td>${_badgePayment(o.paymentMethod)}</td>
            <td>${_badgeStatus(o.status==='Cancelled' ? 'Cancelled' : o.paymentStatus==='Refunded' ? 'Refunded' : o.paymentCollected && o.paymentStatus !== 'Paid' ? 'Check collection' : o.paymentStatus || 'Pending')}<div class="mob-td-sub">${collectionNote(o)}</div></td>
            <td><span class="mob-outlet-chip">${escapeHtml((o.outlet || 'pizza').toUpperCase())}</span></td>
            <td class="mob-th-right"><span class="mob-td-total">\u20B9${Number(o.total || 0).toLocaleString('en-IN')}</span></td>
        </tr>`;
    }).join('');
}

function _initPayTable() {
    const table = document.getElementById('payDataTable');
    if (!table || table.dataset.wired) return;
    table.dataset.wired = '1';
    table.addEventListener('click',e=>{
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
