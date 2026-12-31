const money = p => '₹' + (p / 100).toFixed(2);
const paise = value => Math.round(value * 100);

export function reviewCollection(entries, label, reserved = false) {
    const amount = method => entries.filter(e => e.method === method).reduce((s,e) => s + paise(e.amount), 0);
    const cash = amount('Cash'), upi = amount('UPI');
    const total = entries.reduce((s,e) => s + paise(e.amount), 0);
    if (!Number.isSafeInteger(total) || cash + upi !== total || cash < 0 || upi < 0)
        throw Error('Review the payment amounts and method.');
    if (document.querySelector('dialog.fh-collection')) return null;
    const d = document.createElement('dialog');
    d.className = 'fh-collection';
    d.setAttribute('aria-labelledby','fh-collect-heading');
    d.innerHTML = `
    <style>
      dialog.fh-collection {box-sizing:border-box;margin:auto;width:min(402px,94vw);max-height:92dvh;overflow:auto;padding:20px;border:none;border-radius:20px;background:#fff;color:#192b36;box-shadow:0 14px 60px #12243733;font:15px/1.45 system-ui}
      .fh-collection::backdrop{background:#10233488}
      .fh-collection .pair{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin:10px 0}
      .fh-collection button{flex:auto;min-height:42px;padding:8px;border:0;border-radius:10px;background:#edf2f5;color:#192b36;font:600 14px system-ui;cursor:pointer}
      .fh-collection button.finish{background:#146347;color:white}
      .fh-collection button:disabled{opacity:.45;cursor:default}
      .fh-collection input[type=text]{box-sizing:border-box;width:100%;margin-top:5px;border:1px solid #94a5b2;border-radius:10px;padding:10px;font:600 21px system-ui}
      .fh-collection output{display:block;padding:12px;background:#ebf7f2;color:#08533a;border-radius:10px;font-weight:700}
    </style>
    <strong id="fh-collect-heading"></strong>
    <div class="pair">To collect <b style="font-size:26px">${money(total)}</b></div>
    ${cash ? `<label>Cash received · due ${money(cash)}<input autofocus type="text" autocomplete="off" inputmode="decimal" placeholder="0.00"></label>
      <div class="pair" data-notes></div><output aria-live="polite">Enter cash or choose Exact</output>` : ''}
    ${upi ? `<p>UPI · <b>${money(upi)}</b><br>Manual entry. Check your merchant app for the credit.</p>
      <label><input type="checkbox"> I see the UPI payment in the merchant account</label>` : ''}
    ${!total ? '<p>Fully covered. No payment needed.</p>' : ''}
    <div class="pair" style="margin:20px 0 0"><button class="back" type="button">${reserved ? 'Cancel & release' : 'Back'}</button>
    <button type="button" class="finish">${total ? 'Payment received' : 'Complete sale'}</button></div>`;
    d.querySelector('strong').textContent = label;
    const input = d.querySelector('input[type=text]');
    const checked = d.querySelector('input[type=checkbox]');
    const output = d.querySelector('output');
    const finish = d.querySelector('.finish');
    function refresh() {
        const value = input?.value.trim() || '';
        const received = !cash ? 0 : /^\d{1,10}(?:\.\d{1,2})?$/.test(value) ? paise(Number(value)) : NaN;
        const change = received - cash;
        finish.disabled = !(change >= 0) || (!!upi && !checked.checked);
        if (cash) {
            output.textContent = !value ? 'Enter cash or choose Exact' : !Number.isFinite(change) ? 'Use up to two decimal places' :
                change < 0 ? 'Still due ' + money(-change) : 'Return change ' + money(change);
            output.style.color = change >= 0 ? '#08533a' : '#964117';
        }
        return received;
    }
    if (cash) {
        const notes = new Set([cash,...[10000,50000,100000].map(n=>Math.ceil(cash/n)*n)]);
        for (const n of notes) {
            const b = document.createElement('button');
            b.type = 'button';
            b.textContent = n === cash ? 'Exact' : '₹'+ n/100;
            b.onclick = () => { input.value = (n/100).toFixed(2); refresh(); };
            d.querySelector('[data-notes]').append(b);
        }
    }
    d.oninput = refresh;
    d.onkeydown = e => e.stopPropagation();
    refresh();
    return new Promise(resolve => {
        const cancel = () => end(null);
        function end(result) {
            document.removeEventListener('switchOutlet',cancel);
            d.close();
            d.remove();
            resolve(result);
        }
        d.oncancel = cancel;
        d.querySelector('button.back').onclick = cancel;
        finish.onclick = () => {
            const received = refresh();
            if (!finish.disabled) end({
                ...(cash ? {cashReceivedPaise:received,changePaise:received-cash} : {}),
                ...(upi ? {upiManual:true} : {})
            });
        };
        document.addEventListener('switchOutlet',cancel);
        document.body.append(d);
        d.showModal();
    });
}

export function receiptActions(record, table, warn) {
    const pos = table == null;
    const parent = pos ? document.getElementById('walkinCartItems')?.parentElement : document.getElementById('tab-tables');
    if (!parent) return;
    const id = pos ? 'lastPosReceipt' : 'lastTableReceipt';
    document.getElementById(id)?.remove();
    const bar = document.createElement('div');
    bar.id = id;
    bar.style.cssText = 'display:flex;flex-wrap:wrap;align-items:center;gap:6px;background:#ebf7f2;color:#08533a;padding:10px;border-radius:12px;margin-bottom:8px;font-size:14px;flex-shrink:0';
    const title = document.createElement('strong');
    const c = record.bill.collection;
    title.textContent = (pos ? 'Sale saved' : 'Table '+table+' paid') + ' · ' + money(paise(record.bill.total)) +
        (c?.changePaise != null ? ' · Change '+money(c.changePaise) : '');
    bar.append(title);
    function action(text, fn) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'btn-secondary';
        button.textContent = text;
        button.onclick = fn;
        bar.append(button);
    }
    action(pos ? 'Print again' : 'Print receipt', async () => {
        try {
            const printing = await import('./printing.js');
            if (bar.isConnected) printing.showArchivedReceipt(record.id,record,true,true);
        } catch { warn('Payment saved. Reprint from Payments.', 'warning'); }
    });
    action('Preview', async () => {
        try {
            const history = await import('./receipt-history.js');
            if (bar.isConnected) await history.openArchived(record.id);
        } catch { warn('Payment saved. Check Payments for the receipt.', 'warning'); }
    });
    action(pos ? 'Next sale' : 'Done', () => {
        bar.remove();
        if (pos) document.getElementById('walkinDishSearch')?.focus();
    });
    parent.prepend(bar);
}
document.addEventListener('switchOutlet',()=>{
    document.getElementById('lastPosReceipt')?.remove();
    document.getElementById('lastTableReceipt')?.remove();
});
