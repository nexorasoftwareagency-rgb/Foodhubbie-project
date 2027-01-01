/**
 * FOODHUBBIE ERP | RECEIPT TEMPLATES
 * Standardized templates for order printing.
 */

// Local copy — this file is a classic script (no ESM imports).
// Same logic as Admin/js/utils.js formatOrderId.
function _fmtOrderId(id) {
    return window.ReceiptTemplates.escapeHtml(String(id || 'N/A'));
}

window.ReceiptTemplates = {
    paperWidth() {
        try { return window.localStorage.getItem('fh:receipt:mm') === '58' ? 58 : 80; }
        catch { return 80; }
    },
    paperStyle(mm = this.paperWidth()) {
        const small = mm === 58;
        return `<style id="receipt-paper">
            html { font-size:${small ? 13 : 16}px }
            body { margin:0 auto; box-sizing:border-box; max-width:${small ? 58 : 80}mm;
                width:100%; padding:4mm 3mm; overflow-wrap:anywhere }
            tr, .summary-row, .qr-section { break-inside:avoid }
            td:first-child { padding-right:3px !important }
            td:last-child:not([colspan]) { overflow-wrap:anywhere }
            table { table-layout:fixed }
            th:last-child { width:31% !important }
            th,td { overflow-wrap:anywhere; font-variant-numeric:tabular-nums }
            .summary-row > span { min-width:0; max-width:100% }
            .paid-methods { border-block:2px solid; padding:5px 0; margin:7px 0; break-inside:avoid }
            .paid-methods .summary-row { font-weight:900;font-size:1.06rem;margin:2px 0 }
            .qr-code { max-width:100%; height:auto; object-fit:contain }
            .qr-sample { border:1px dashed; padding:10px 4px; margin:8px auto; font-weight:bold; break-inside:avoid }
            ${small ? "th,td { font-size:11px }" : ""}
            .summary-row span:last-child { max-width:100% }
            .grand-total { font-size:1.1rem }
            .summary-row > span:first-child { overflow-wrap:anywhere }
            .paid-methods .summary-row > span:last-child { flex-shrink:0 }
            @media print { body { margin-left:0 } }
        </style>`;
    },
    fitPaper(html, mm) {
        return html.replace(/<style id="receipt-paper">[\s\S]*?<\/style>/,'')
            .replace('</head>',()=>this.paperStyle(mm)+'</head>');
    },
    mountPaperPicker(frame, onChange) {
        const id = frame.id + 'Paper';
        let label = document.getElementById(id);
        if (!label) {
            label = document.createElement('label');
            label.id = id;
            label.style.cssText='display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;margin:8px auto;max-width:320px;font:600 13px system-ui;color:#334155';
            label.innerHTML='Paper on this device <select style="padding:8px;border:1px solid #94a3b8;border-radius:8px;background:white;color:inherit"><option value="58">58 mm</option><option value="80">80 mm</option></select>';
            frame.before(label);
        }
        const select = label.querySelector('select');
        select.value = String(this.paperWidth());
        select.onchange = () => {
            try { window.localStorage.setItem('fh:receipt:mm',select.value); }
            catch { select.value=String(this.paperWidth()); }
            onChange(Number(select.value));
        };
    },
    // Use the amounts on the original orders. Never apply today's rates to an old bill.
    tableOrder(orders, bill, info) {
        const active = orders.filter(o => o && o.status !== 'Cancelled');
        if (!active.length || orders.some(o=>!o || o.total == null && o.status !== 'Cancelled')) throw Error('Incomplete table bill');
        const sum = key => active.reduce((s,o)=>s+Math.round(Number(o[key] || 0)*100),0)/100;
        const items = active.flatMap(o=>Object.values(o.items || o.cart || {}));
        const paid = bill.paidAmount != null && (bill.status === 'paid' || bill.status === 'closed' || !!bill.paidAt);
        const discount = Number(paid ? bill.discount || 0 : info.discount || 0);
        const expected = Math.max(0,Math.round((sum('total')-discount)*100)/100);
        const total = paid ? Number(bill.paidAmount) : expected;
        const taxes = active.flatMap(o=>Array.isArray(o.taxItems)?o.taxItems:[]);
        const tax = sum('tax');
        const exact = Math.round(taxes.reduce((s,t)=>s+Number(t.amount),0)*100) === Math.round(tax*100);
        return {
            orderId:info.id, tableNo:info.number, type:'Dine-in', createdAt:info.openedAt,
            items, total, subtotal:items.reduce((s,i)=>s+Number(i.qty||i.quantity||1)*Number(i.price||0),0),
            tax, taxItems:exact ? taxes : [], taxName:'Tax', serviceCharge:sum('serviceCharge'),
            discount:sum('discount')+discount, discountLabel:paid ? bill.discountLabel : info.discountLabel,
            customerName:info.name || 'Table '+info.number, phone:info.phone || '',
            paymentStatus:paid ? 'Paid' : 'Unpaid', paidAt:paid ? bill.paidAt : null,
            paymentEntries:paid ? bill.paymentEntries : [], paymentMethod:paid ? bill.paymentMethod : '',
            loyaltyTender:paid ? bill.loyaltyTender : info.reward, receiptCopy:!!info.copy,
            settlementReview:Math.abs(total-expected)>.005 || active.some(o=>(o.paymentStatus==='Paid')!==paid ||
                /walkout|refund|void/i.test([o.paymentStatus,o.status].join(' '))) || (!paid && bill.loyaltyPending && !info.reward)
        };
    },
    /**
     * Generates HTML for a thermal receipt (58mm/80mm)
     * @param {Object} order Standardized order object
     * @param {Object} store Store settings (name, address, etc)
     * @param {Boolean} isReprint Whether this is a reprint
     * @returns {String} Full HTML document string
     */
    generateThermalReceipt: function(order, store, isReprint = false) {
        const r2 = n => Math.round((Number(n) || 0) * 100) / 100;
        // Combo lines carry BOTH the menu (original) line value and the baked
        // combo price. Billing standard: itemise at original price, then show
        // combo savings as an explicit deduction, so the arithmetic reconciles.
        const lineOrig = i => {
            const orig = Number(i.comboOriginal || i.comboLineOriginal || 0);
            const paid = r2(Number(i.price || 0) * Number(i.quantity || 0));
            return orig > paid ? r2(orig) : paid;
        };
        const itemTotal = r2(order.items.reduce((s, i) => s + lineOrig(i), 0));
        const comboSavings = r2(order.items.reduce((s, i) => s + Math.max(0, lineOrig(i) - r2(Number(i.price || 0) * Number(i.quantity || 0))), 0));
        const discount = r2(order.discount || 0);
        const paise = value => Math.round(Number(value) * 100);
        const money = value => '₹' + (value / 100).toFixed(2);
        const total = paise(order.total);
        const reward = Number(order.loyaltyTender?.amountPaise ?? paise(order.loyaltyTender?.amount || 0));
        const due = order.totalDue == null ? total - reward : paise(order.totalDue);
        const state = String(order.paymentStatus || '').toLowerCase();
        const terminal = [state, String(order.status || '').toLowerCase()].find(s => /^(cancelled|canceled|void|voided|refunded|partially refunded|walkout)$/.test(s));
        const paid = state === 'paid';
        const entries = Object.values(order.paymentEntries || {});
        const received = entries.reduce((sum,e)=>sum+paise(e.amount),0);
        const review = order.settlementReview || ![total,reward,due].every(n=>Number.isSafeInteger(n)&&n>=0)
            || due + reward !== total || entries.some(e=>!Number.isSafeInteger(paise(e.amount)) || paise(e.amount)<0)
            || (paid && entries.length && received !== due) || (!paid && received > due)
            || (!paid && (order.paidAt || !['','unpaid','pending','partial','partially paid'].includes(state)))
            || (!paid && /partial/.test(state) && !entries.length);
        const balance = paid ? 0 : due - received;
        const collect = !terminal && !review && !paid && balance > 0;
        const heading = terminal ? terminal.toUpperCase() : review ? 'CHECK PAYMENT RECORD' : paid ? 'PAYMENT RECEIPT · PAID' :
            !balance ? 'AWAITING CONFIRMATION' : received ? 'PARTIALLY PAID' : 'CUSTOMER BILL · UNPAID';
        const row = (key,value)=>`<div class="summary-row"><span>${this.escapeHtml(key)}</span><span>${this.escapeHtml(value)}</span></div>`;
        const tender = (method,amount) => {
            const key=String(method || '').trim();
            const label=/^cash$/i.test(key)?'Cash':/^upi$/i.test(key)?'Online (UPI)':/^online$/i.test(key)?'Online':key || 'Received';
            return row(label,money(amount));
        };
        const tenders=entries.length ? entries.filter(e=>paise(e.amount)>0).map(e=>tender(e.method,paise(e.amount))).join('') :
            paid && due ? tender(order.paymentMethod,due) : '';
        const paidTime = paid && order.paidAt ? new Date(order.paidAt) : null;
        const subtotalNet = r2(Number(order.subtotal != null ? order.subtotal : itemTotal) - discount);

        let itemsHtml = '';
        let curComboId = null;
        order.items.forEach(i => {
            const cid = i.comboId || '';
            if (cid && cid !== curComboId) {
                itemsHtml += `<tr><td colspan="3" class="bold" style="padding:6px 0 2px; font-size:0.85rem;">COMBO: ${this.escapeHtml(i.comboName || 'Combo')} 🎉</td></tr>`;
            }
            curComboId = cid || null;
            itemsHtml += `
            <tr>
                <td style="padding: 4px 0;">
                    ${cid ? '   ↳ ' : ''}${this.escapeHtml(i.name)} ${i.size && i.size !== "Regular" ? `<br><small style="font-size:0.7rem; opacity:0.8;">(${this.escapeHtml(i.size)})</small>` : ""}
                </td>
                <td style="text-align:center;">${i.quantity}</td>
                <td style="text-align:right;">${lineOrig(i).toFixed(2)}</td>
            </tr>
            ` + (i.addon ? `<tr><td colspan="3" style="padding:0 0 4px; font-size:0.7rem; opacity:0.8;">   — ${this.escapeHtml(i.addon)}</td></tr>` : '');
        });
        itemsHtml += `<tr><td colspan="3" style="border-top:1px dashed #000;"></td></tr>`;

        // Generate dynamic feedback link using base URL from settings or default
        const baseUrl = store.reviewUrl || `https://menu.foodhubbie.in/feedback`;
        const feedbackUrl = `${baseUrl}${baseUrl.includes('?') ? '&' : '?'}order=${encodeURIComponent(order.orderId)}&outlet=${encodeURIComponent(window.currentOutlet || 'default')}`;
        const qrUrl = `https://api.qrserver.com/v1/create-qr-code/?size=150x150&data=${encodeURIComponent(feedbackUrl)}`;

        return `
            <!DOCTYPE html>
            <html>
            <head>
                <title>Bill - ${_fmtOrderId(order.orderId)}</title>
                <style>
                    @page { margin: 0; }
                body { overflow-wrap:anywhere; }
                tr, .grand-total, .qr-section { break-inside:avoid; }
                .summary-row { gap:4px; flex-wrap:wrap; }
                .summary-row span:last-child { margin-left:auto; text-align:right; }
                /* The selected roll determines font size even in a wider preview frame. */
                    * { box-sizing: border-box; -webkit-print-color-adjust: exact; }
                    body { 
                        font-family: 'Courier New', Courier, monospace; 
                        width: 100%; 
                        max-width: 80mm; 
                        margin: 0 auto; 
                        padding: 5mm 3mm;
                        color: #000;
                        line-height: 1.2;
                        font-size: 12px;
                    }
                    .center { text-align: center; }
                    .bold { font-weight: bold; }
                    .mt-5 { margin-top: 5px; }
                    .mt-10 { margin-top: 10px; }
                    .mb-5 { margin-bottom: 5px; }
                    .hr { border-top: 1px dashed #000; margin: 6px 0; }
                    
                    .store-name { font-size: 1.5rem; font-weight: 900; margin: 0; letter-spacing: 1px; }
                    .store-entity { font-size: 0.8rem; text-transform: uppercase; margin-bottom: 2px; }
                    .address-text { font-size: 0.75rem; margin: 5px 0; max-width: 90%; margin-left: auto; margin-right: auto; }
                    
                    table { width: 100%; border-collapse: collapse; margin-top: 5px; }
                    th { border-bottom: 1px dashed #000; padding: 5px 0; border-top: 1px dashed #000; font-size: 0.7rem; text-transform: uppercase; }
                    td { vertical-align: top; font-size: 0.85rem; }
                    
                    .summary { margin-top: 8px; }
                    .summary-row { display: flex; justify-content: space-between; margin-bottom: 3px; font-size: 0.9rem; }
                    .grand-total { 
                        font-size: 1.2rem; 
                        border-top: 1px double #000; 
                        border-bottom: 1px double #000; 
                        padding: 6px 0; 
                        margin-top: 8px;
                        font-weight: 900;
                    }
                    
                    .qr-section { margin-top: 20px; border: 1px solid #000; padding: 10px; border-radius: 8px; }
                    .qr-code { width: 120px; height: 120px; margin-bottom: 5px; }
                    .qr-text { font-size: 0.7rem; font-weight: bold; }
                    
                    .footer { font-size: 0.75rem; margin-top: 20px; border-top: 1px dashed #000; padding-top: 10px; }
                    .reprint-tag { background: #000; color: #fff; padding: 2px 8px; font-size: 0.7rem; display: inline-block; margin-bottom: 5px; }
                </style>
            ${this.paperStyle()}
            </head>
            <body>
                <div class="center">
                ${order.receiptCopy ? '<div class="reprint-tag bold">DUPLICATE COPY</div>' : ''}
                    
                    <div class="bold">${order.receiptNumber ? 'Receipt '+this.escapeHtml(order.receiptNumber) : ''}</div>
                    ${order.archived ? '<div>Original settlement · Later adjustments excluded</div>' : ''}
                    ${order.reconstructed ? '<div>Reconstructed from order records</div>' : ''}
                    <!-- Store Branding -->
                    ${(!store.config || store.config.showStoreName !== false) ? `
                        ${store.entityName ? `<div class="store-entity bold">${this.escapeHtml(store.entityName)}</div>` : ''}
                        <h1 class="store-name">${this.escapeHtml(store.storeName || 'Our Restaurant')}</h1>
                    ` : ''}
                    
                    ${(!store.config || store.config.showAddress !== false) ? `<div class="address-text">${this.escapeHtml(store.address || '')}</div>` : ''}
                    
                    ${(!store.config || (store.config.showGSTIN !== false && store.gstin)) ? `<div class="bold" style="font-size:0.75rem;">GSTIN: ${this.escapeHtml(store.gstin || '')}</div>` : ''}
                    ${(!store.config || (store.config.showFSSAI !== false && store.fssai)) ? `<div style="font-size:0.7rem;">FSSAI: ${this.escapeHtml(store.fssai || '')}</div>` : ''}
                    
                    <div class="hr"></div>
                <div class="bold" style="font-size:1rem;border:2px solid;padding:6px 2px">${heading}</div>
                    <div class="hr"></div>
                </div>

                <div style="font-size: 0.8rem;">
                    <div class="summary-row"><span>ORDER: #${_fmtOrderId(order.orderId)}</span> <span>${this.escapeHtml(order.time || '')}</span></div>
                <div class="summary-row"><span>DATE: ${this.escapeHtml(order.date || '')}</span><span>${this.escapeHtml(order.type || '')}</span></div>
                ${order.tableNo ? row('Table',String(order.tableNo)) : ''}
                </div>
                
                <div class="hr"></div>

                <table>
                    <thead>
                        <tr>
                            <th style="text-align:left;">Item Description</th>
                            <th style="text-align:center; width: 15%;">Qty</th>
                            <th style="text-align:right; width: 25%;">Amount</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${itemsHtml}
                    </tbody>
                </table>

                <div class="hr"></div>
                
                <div class="summary">
                    <div class="summary-row">
                        <span>Items Count:</span>
                        <span>${order.items.reduce((sum, i) => sum + i.quantity, 0)}</span>
                    </div>
                    <div class="summary-row">
                        <span>Item Total:</span>
                        <span>₹${itemTotal.toFixed(2)}</span>
                    </div>
                    ${comboSavings > 0 ? `<div class="summary-row" style="color:#047857;"><span class="bold">Combo Savings 🎉:</span> <span class="bold">-₹${comboSavings.toFixed(2)}</span></div>` : ''}
                    ${discount > 0 ? `<div class="summary-row"><span class="bold">Discount${order.discountLabel ? ` (${this.escapeHtml(order.discountLabel)})` : ''}:</span> <span class="bold">-₹${discount.toFixed(2)}</span></div>` : ''}
                    ${(comboSavings > 0 || discount > 0) ? `<div class="summary-row"><span>Subtotal (net):</span> <span>₹${subtotalNet.toFixed(2)}</span></div>` : ''}
                    ${order.taxItems && Array.isArray(order.taxItems) && order.taxItems.length > 0 ? order.taxItems.map(t => `<div class="summary-row"><span>${this.escapeHtml(t.name)} (${Number(t.rate)}%):</span> <span>₹${Number(t.amount).toFixed(2)}</span></div>`).join('') : (order.tax > 0 ? `<div class="summary-row"><span>${this.escapeHtml(order.taxName || 'Tax')}:</span> <span>₹${Number(order.tax).toFixed(2)}</span></div>` : '')}
                    ${order.deliveryFee > 0 ? `<div class="summary-row"><span>Delivery:</span> <span>₹${Number(order.deliveryFee).toFixed(2)}</span></div>` : ''}
                    ${order.serviceCharge > 0 ? `<div class="summary-row"><span>${this.escapeHtml(order.serviceChargeName || 'Service Charge')}${order.serviceChargeRate ? ` (${Number(order.serviceChargeRate)}%)` : ''}:</span> <span>₹${Number(order.serviceCharge).toFixed(2)}</span></div>` : ''}
                    
                ${row('Bill total',money(total))}
                ${!terminal && !review ? `
                    ${reward && (!paid || due) ? row('Loyalty redeemed',money(reward)) : ''}
                    ${paid ? '<div class="paid-methods">'+(tenders || row(reward?'Paid with loyalty':'No payment required',money(reward)))+'</div>' : tenders}
                    ${paid && Number.isSafeInteger(order.collection?.cashReceivedPaise) ?
                        row('Cash tendered',money(order.collection.cashReceivedPaise)) + row('Change',money(order.collection.changePaise)) : ''}
                    ${paid && order.collection?.upiManual ? row('UPI check','Manual') : ''}
                    ${paidTime && Number.isFinite(+paidTime) ? row('Paid',paidTime.toLocaleString('en-IN',{timeZone:'Asia/Kolkata',dateStyle:'short',timeStyle:'short'})) : ''}
                    ${!paid && balance>0 ? '<div class="summary-row grand-total bold"><span>AMOUNT TO PAY</span><span>'+money(balance)+'</span></div>' : ''}
                ` : '<div class="center bold">Do not collect against this copy</div>'}
                </div>

                <div class="mt-10" style="font-size: 0.85rem;">
                    ${order.customerName ? `<div class="bold">Customer: ${this.escapeHtml(order.customerName)}</div>` : ''}
                    ${order.phone && order.phone !== "Walk-in" ? `<div>Contact: ${this.escapeHtml(order.phone)}</div>` : ''}
                    ${order.customerNote ? `<div style="margin-top:8px; padding: 8px; border: 1px dashed #000; font-size: 0.7rem; line-height:1.4;"><strong>NOTE:</strong> ${this.escapeHtml(order.customerNote)}</div>` : ''}
                </div>



                ${order.testPrint && collect && store.config?.showQR && store.paymentQR ? '<div class="center qr-sample">Payment QR · Sample only</div>' : ''}
                ${order.testPrint && paid && !terminal && !review && store.config?.showFeedbackQR ? '<div class="center qr-sample">Feedback QR · Sample only</div>' : ''}
                <!-- PAYMENT QR SECTION -->
                ${(collect && !order.testPrint && store.config && store.config.showQR !== false && store.paymentQR) ? `
                <div class="qr-section center" style="border-style: dashed; margin-top: 15px;">
                    <img class="qr-code" src="${this.escapeHtml(store.paymentQR)}" alt="Payment QR">
                    <div class="qr-text">SCAN TO PAY ONLINE</div>
                    <div style="font-size:0.6rem; margin-top:2px;">Fast & Secure Digital Payment</div>
                </div>` : ''}

                <!-- FEEDBACK QR SECTION -->
                ${(paid && !terminal && !review && !order.testPrint && store.config && store.config.showFeedbackQR !== false) ? `
                <div class="qr-section center">
                    <img class="qr-code" src="${qrUrl}" alt="Feedback QR">
                    <div class="qr-text">SCAN TO GIVE FEEDBACK</div>
                    <div style="font-size:0.6rem; margin-top:2px;">How was your visit?</div>
                </div>` : ''}

                <div class="footer center">
                    ${store.config?.showWifiInfo ? '<div>Guest Wi-Fi · Ask staff for access</div>' : ''}
                    ${store.config?.showSocial && store.instagram ? '<div>Instagram: '+this.escapeHtml(store.instagram)+'</div>' : ''}
                    ${store.config?.showSocial && store.facebook ? '<div>Facebook: '+this.escapeHtml(store.facebook)+'</div>' : ''}
                    ${order.claimBy ? `<div class="bold" style="font-size:0.7rem; margin-top:6px;">By ${this.escapeHtml(order.claimBy)}</div>` : ''}
                    ${(!store.config || store.config.showTagline !== false) ? `<div class="bold">${this.escapeHtml(store.tagline || 'Thank You! Visit Again')}</div>` : ''}
                    ${(!store.config || store.config.showPoweredBy !== false) ? `
                    <div style="margin-top:5px; font-size: 0.65rem; opacity:0.7;">
                        ${this.escapeHtml(store.poweredBy || 'Powered by FoodHubbie')}
                    </div>` : ''}
                    <div style="font-size: 0.6rem; margin-top:5px;">*** This is a computer generated bill ***</div>
                </div>
            </body>
            </html>
        `;
    },

    escapeHtml: function(text) {
        if (!text) return "";
        const map = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' };
        return text.toString().replace(/[&<>"']/g, m => map[m]);
    }
};
