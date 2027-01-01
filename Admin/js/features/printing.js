import { Outlet, get, query, orderByChild, equalTo, limitToLast } from '../firebase.js';
import { updateStatus } from './orders.js';
import { standardizeOrderData, showToast, formatOrderId, logAudit } from '../utils.js';
import { getRoles } from '../ui.js';

/**
 * Receipt claim: "By {Role} — {Name}" of the ORDER's operator.
 * Record-driven only — never the printer's identity: '' when the order has
 * no counterStaffUid (legacy/QR) or no resolvable record → line omitted.
 */
export async function resolveOperatorClaim(staffUid) {
    if (!staffUid) return '';
    try {
        let rec = (await get(Outlet.staff(staffUid))).val();
        if (!rec || rec.isActive === false) rec = (await get(Outlet.ref(`admins/${staffUid}`))).val();
        const name = rec?.displayName || rec?.name || '';
        const role = rec?.role || '';
        const label = getRoles()[String(role).toLowerCase().trim()]?.name || role;
        return (name && label) ? `${label} — ${name}` : '';
    } catch (e) {
        console.warn('[Print] Operator claim resolve failed:', e);
        return '';
    }
}

let _jspdfLoaded = false;
let _jspdfPromise = null;

export function loadJSPDF() {
    if (_jspdfLoaded) return Promise.resolve();
    if (_jspdfPromise) return _jspdfPromise;

    _jspdfPromise = new Promise((resolve, reject) => {
        const script1 = document.createElement('script');
        script1.src = 'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js';
        script1.crossOrigin = 'anonymous';
        script1.onload = () => {
            const script2 = document.createElement('script');
            script2.src = 'https://cdnjs.cloudflare.com/ajax/libs/jspdf-autotable/3.5.23/jspdf.plugin.autotable.min.js';
            script2.crossOrigin = 'anonymous';
            script2.onload = () => {
                _jspdfLoaded = true;
                resolve();
            };
            script2.onerror = reject;
            document.head.appendChild(script2);
        };
        script1.onerror = reject;
        document.head.appendChild(script1);
    });

    return _jspdfPromise;
}

// ==== MINIMAL REPORT CHROME (start) ====
// Professional A4 report kit: white bg, hairlines, neutral ink, no gradient/badge art.
// Pure jsPDF drawing — node-smoke-testable by extracting between the CHROME markers.
const R_INK = [15, 23, 42];
const R_MUTED = [100, 116, 139];
const R_FAINT = [148, 163, 184];
const R_LINE = [226, 232, 240];

/** Eyebrow title + date, report name headline, meta line(s), hairline. Returns KPI y. */
export function reportHead(doc, { title, subtitle, meta, meta2 }) {
    const pw = doc.internal.pageSize.getWidth(), M = 14;
    doc.setFont('helvetica', 'bold'); doc.setFontSize(7);
    doc.setTextColor(...R_FAINT);
    doc.text(String(title || '').toUpperCase(), M, 16, { charSpace: 1.2 });
    doc.setFont('helvetica', 'normal'); doc.setFontSize(7);
    doc.text(new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }), pw - M, 16, { align: 'right' });
    let sz = 17;
    doc.setFont('helvetica', 'bold'); doc.setTextColor(...R_INK); doc.setFontSize(sz);
    const w = doc.getTextWidth(String(subtitle || ''));
    if (w > pw - 2 * M) sz = Math.max(11, sz * (pw - 2 * M) / w);
    doc.setFontSize(sz);
    doc.text(String(subtitle || ''), M, 27);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(8);
    doc.setTextColor(...R_MUTED);
    doc.text(String(meta || ''), M, 33.5);
    if (meta2) doc.text(String(meta2), M, 38.5);
    doc.setDrawColor(...R_LINE); doc.setLineWidth(0.3);
    const ruleY = meta2 ? 43 : 39;
    doc.line(M, ruleY, pw - M, ruleY);
    return ruleY + 6;
}

/** 4 hairline KPI cards (white fill, no shadow). Returns section-gap y. */
export function reportKpis(doc, kpis, y) {
    const pw = doc.internal.pageSize.getWidth(), M = 14, gap = 6, cardH = 24;
    const cardW = (pw - 2 * M - 3 * gap) / 4;
    (kpis || []).forEach(([label, value], i) => {
        const x = M + i * (cardW + gap);
        doc.setFillColor(255, 255, 255);
        doc.setDrawColor(...R_LINE); doc.setLineWidth(0.25);
        doc.roundedRect(x, y, cardW, cardH, 2.5, 2.5, 'FD');
        doc.setFont('helvetica', 'bold'); doc.setFontSize(6.5);
        doc.setTextColor(...R_FAINT);
        doc.text(String(label), x + 5, y + 8.5, { charSpace: 0.4 });
        doc.setFontSize(11.5); doc.setTextColor(...R_INK);
        doc.text(String(value), x + 5, y + 18);
    });
    return y + cardH + 8;
}

/** Ink tick + section label, muted count right. Returns table startY. */
export function reportSection(doc, { label, right, y }) {
    const pw = doc.internal.pageSize.getWidth(), M = 14;
    doc.setFillColor(...R_INK);
    doc.rect(M, y, 3.5, 6, 'F');
    doc.setFont('helvetica', 'bold'); doc.setFontSize(9.5);
    doc.setTextColor(...R_INK);
    doc.text(String(label || ''), M + 6, y + 4.5, { charSpace: 0.5 });
    if (right) {
        doc.setFont('helvetica', 'normal'); doc.setFontSize(8);
        doc.setTextColor(140, 136, 130);
        doc.text(String(right), pw - M, y + 4.5, { align: 'right' });
    }
    return y + 12;
}

/** Continuation-page header for autoTable didDrawPage (pages >= 2). */
export function reportContinued(doc, label, storeName) {
    const pw = doc.internal.pageSize.getWidth(), M = 14;
    doc.setFillColor(255, 255, 255);
    doc.rect(0, 0, pw, 20, 'F');
    doc.setFont('helvetica', 'bold'); doc.setFontSize(8.5);
    doc.setTextColor(...R_INK);
    doc.text(String(label || ''), M, 9);
    doc.setFontSize(7.5); doc.setTextColor(...R_MUTED);
    doc.text(String(storeName || ''), M, 14.5);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5);
    doc.setTextColor(...R_FAINT);
    doc.text('Continued', pw - M, 12, { align: 'right' });
    doc.setDrawColor(...R_LINE); doc.setLineWidth(0.3);
    doc.line(M, 18, pw - M, 18);
}

/** Footer post-pass: hairline + store left, Page X of Y right. */
export function reportFoot(doc, storeName) {
    const pw = doc.internal.pageSize.getWidth();
    const ph = doc.internal.pageSize.getHeight();
    const M = 14;
    const total = doc.getNumberOfPages();
    for (let p = 1; p <= total; p++) {
        doc.setPage(p);
        doc.setDrawColor(...R_LINE); doc.setLineWidth(0.3);
        doc.line(M, ph - 14, pw - M, ph - 14);
        doc.setFont('helvetica', 'normal'); doc.setFontSize(7);
        doc.setTextColor(...R_FAINT);
        doc.text(String(storeName || ''), M, ph - 9);
        doc.text(`Page ${p} of ${total}`, pw - M, ph - 9, { align: 'right' });
    }
}
// ==== MINIMAL REPORT CHROME (end) ====



// Receipt preview state
let _previewWidth = 80, _previewHtml = null, _previewReceiptId = null;

/**
 * Main function to print an order receipt
 * @param {Object} rawOrder - The raw order data from Firebase
 * @param {Boolean} isReprint - Whether this is a reprint (affects template branding)
 */
export function showArchivedReceipt(id,record,copy,direct=false) {
    const bill=record.bill;
    const order={...bill,receiptNumber:id,receiptCopy:copy,archived:copy,
        items:Object.values(bill.items || {}).map(i=>({...i,quantity:Number(i.quantity)}))};
    const html=window.ReceiptTemplates.generateThermalReceipt(order,{...record.store,paymentQR:''},copy);
    if(copy && !direct) showReceiptPreview(html,id);
    else {
        printWithIframe(html,id);
        void logAudit('Receipts','Print requested '+id);
    }
}
document.addEventListener('switchOutlet',closeReceiptPreview);
export async function printOrderReceipt(rawOrder, isReprint = false) {
    console.time('[Print] Receipt Generation');
    if (isReprint && rawOrder.receiptId && rawOrder.paymentStatus==='Paid' && !/refund|cancel|void/i.test(rawOrder.status)) {
        return (await import('./receipt-history.js')).openArchived(rawOrder.receiptId);
    }
    const o = standardizeOrderData(rawOrder);
    if (o && isReprint && o.paymentStatus==='Paid') o.reconstructed=true;
    if (!o) return;

    const outlet = Outlet.current, business = window.currentBusinessId;
    const settingsCache = {};

    let store = {
        entityName: "",
        storeName: "Our Restaurant",
        address: "",
        gstin: "",
        fssai: "",
        tagline: "THANK YOU",
        poweredBy: "Powered by FoodHubbie",
        config: {
            showStoreName: true,
            showAddress: true,
            showGSTIN: false,
            showFSSAI: false,
            showTagline: true,
            showPoweredBy: true,
            showQR: true,
            showFeedbackQR: true
        }
    };

    try {
        {
            const [storeSnap, dispSnap] = await Promise.all([
                get(Outlet.ref("settings/Store")),
                get(Outlet.ref("settings/Display"))
            ]);
            
            settingsCache.store = storeSnap.exists() ? storeSnap.val() : {};
            settingsCache.display = dispSnap.exists() ? dispSnap.val() : {};

        }

        if (settingsCache.store) {
            store = { ...store, ...settingsCache.store };
        }

        if (settingsCache.display) {
            const disp = settingsCache.display;
            const mapping = {
                'checkShowStoreName': 'showStoreName',
                'checkShowAddress': 'showAddress',
                'checkShowGSTIN': 'showGSTIN',
                'checkShowFSSAI': 'showFSSAI',
                'checkShowTagline': 'showTagline',
                'checkShowPoweredBy': 'showPoweredBy',
                'checkShowQR': 'showQR',
                'checkShowWifiInfo': 'showWifiInfo',
                'checkShowSocial': 'showSocial',
                'checkShowFeedbackQR': 'showFeedbackQR'
            };

            Object.entries(mapping).forEach(([checkKey, targetKey]) => {
                if (disp[checkKey] !== undefined) {
                    store.config[targetKey] = disp[checkKey];
                }
            });
        }
    } catch (e) {
        console.warn("Could not load settings for print:", e);
    }



    // ReceiptTemplates is globally defined in receipt-templates.js
    if (!window.ReceiptTemplates) {
        console.error("ReceiptTemplates not found!");
        showToast("Printing templates not loaded. Please refresh.", "error");
        return;
    }

    o.claimBy = o.claimBy || await resolveOperatorClaim(rawOrder.counterStaffUid);
    if (outlet !== Outlet.current || business !== window.currentBusinessId) return;
    const html = window.ReceiptTemplates.generateThermalReceipt(o, store, isReprint);
    


    // Show preview for user-initiated reprints; print directly for auto-prints
    if (isReprint) {
        showReceiptPreview(html);
    } else {
        printWithIframe(html);
    }
    console.timeEnd('[Print] Receipt Generation');
}

/** Fast desktop-friendly print using hidden iframe (avoids popup lag) */
let printGeneration=0;
document.addEventListener('switchOutlet',()=>{
    printGeneration++;
    document.getElementById('fhPrintWarning')?.remove();
});
function printWithIframe(html,id=null) {
    const generation=printGeneration;
    function warn(message) {
        document.getElementById('fhPrintWarning')?.remove();
        const warning=document.createElement('div');
        warning.id='fhPrintWarning';
        warning.setAttribute('role','alert');
        warning.textContent=message+(id?' Open the saved copy. Do not take payment again. ':' Check the order before printing again. ');
        if(id){
            const retry=document.createElement('button');
            retry.type='button';
            retry.textContent='View copy';
            retry.onclick=()=>{
                warning.remove();
                if(generation===printGeneration) showReceiptPreview(html,id);
            };
            warning.append(retry);
        }
        const close=document.createElement('button');
        close.type='button';
        close.textContent='Dismiss';
        close.onclick=()=>warning.remove();
        warning.append(close);
        document.body.append(warning);
    }
    const iframe = document.createElement('iframe');
    iframe.style.position = 'fixed';
    iframe.style.width = (html.match(/id="receipt-paper">[\s\S]*?max-width:(58|80)mm/)?.[1] || 80)+'mm';
    iframe.style.height = '0';
    iframe.style.border = '0';
    document.body.appendChild(iframe);

    const doc = iframe.contentWindow.document;
    doc.open();
    doc.write(html);
    doc.close();

    const images = Array.from(doc.images);
    Promise.race([Promise.allSettled(images.map(img=>img.decode())), new Promise(resolve=>setTimeout(resolve,3500))]).then(() => {
        if(generation!==printGeneration){iframe.remove();return;}
        if (images.some(img=>!img.naturalWidth)) {
            iframe.remove();
            warn('QR image unavailable. Check the connection.');
            return;
        }
        try {
            iframe.contentWindow.focus();
            iframe.contentWindow.print();
            document.getElementById('fhPrintWarning')?.remove();
        } catch (e) {
            console.error("Iframe print error:", e);
            warn('Print dialog failed.');
        }
        setTimeout(() => document.body.removeChild(iframe), 1000);
    });
}

/**
 * RECEIPT PREVIEW MODAL — Inline responsive renderer
 * Renders receipt HTML directly into modal (no iframe scaling hacks),
 * fills viewport, maintains 80mm aspect ratio.
 */
export function showReceiptPreview(html,id=null) {
    _previewReceiptId=id;
    _previewHtml = html;
    const modal = document.getElementById('receiptPreviewModal');
    const frame = document.getElementById('receiptPreviewFrame');
    if (!modal || !frame) {
        printWithIframe(html);
        return;
    }

    const render = mm => {
        _previewWidth = mm;
        frame.srcdoc = _previewHtml = window.ReceiptTemplates.fitPaper(html,mm);
    };
    if (window.ReceiptTemplates?.mountPaperPicker) {
        window.ReceiptTemplates.mountPaperPicker(frame,render);
        render(window.ReceiptTemplates.paperWidth());
    } else {
        _previewWidth = 80;
        frame.srcdoc = html;
    }
    frame.style.width = '100%';
    frame.style.height = '65vh';
    modal.style.zIndex = '100050';

    modal.classList.remove('hidden');
    modal.classList.add('active', 'flex');
    if (!modal.__backdropWired) {
        modal.__backdropWired = 1;
        modal.addEventListener('click', (e) => { if (e.target === modal) closeReceiptPreview(); });
    }
}

export function closeReceiptPreview() {
    _previewReceiptId=null;
    _previewHtml = null;
    const modal = document.getElementById('receiptPreviewModal');
    if (modal) {
        modal.classList.add('hidden');
        modal.classList.remove('active', 'flex');
    }
}

export function printReceiptFromPreview() {
    if (_previewReceiptId) void logAudit('Receipts','Print requested '+_previewReceiptId);
    const html = _previewHtml, id = _previewReceiptId;
    closeReceiptPreview();
    if (html) {
        printWithIframe(html,id);
    }
}

let canvasLoader;
function loadReceiptCanvas() {
    if (window.html2canvas) return Promise.resolve(window.html2canvas);
    if (!canvasLoader) canvasLoader = new Promise((resolve,reject)=>{
        const s=document.createElement('script');
        s.src='https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js';
        s.onload=()=>resolve(window.html2canvas);
        s.onerror=()=>{ canvasLoader=null; reject(Error('Canvas unavailable')); };
        document.head.appendChild(s);
    });
    return canvasLoader;
}

// Use the receipt's own document so dashboard styles never enter the PDF.
async function receiptPdf(html,mm) {
    const capture=await loadReceiptCanvas();
    const frame=document.createElement('iframe');
    frame.style.cssText='position:fixed;left:-10000px;top:0;border:0;width:'+mm+'mm;height:1px';
    try {
        const ready=new Promise(resolve=>{frame.onload=resolve;});
        frame.srcdoc=html;
        document.body.appendChild(frame);
        await ready;
        const doc=frame.contentDocument;
        await Promise.all(Array.from(doc.images,img=>img.decode()));
        await doc.fonts.ready;
        const body=doc.body;
        const width=body.offsetWidth;
        const height=body.scrollHeight;
        const blocks=Array.from(body.querySelectorAll('tr,.paid-methods,.summary-row,.qr-section,body > div:not(.summary)'),
            el=>el.getBoundingClientRect());
        const pdf=new window.jspdf.jsPDF({unit:'mm',format:[mm,297],orientation:'p'});
        const pageHeight=Math.floor(289*width/mm);
        for(let y=0;y<height;) {
            let end=Math.min(y+pageHeight,height);
            const crossing=blocks.find(r=>r.top>y+1 && r.top<end && r.bottom>end);
            if(crossing) end=Math.floor(crossing.top);
            const canvas=await capture(body,{y,width,height:end-y,scale:3,useCORS:true,logging:false,
                onclone:async clone=>{
                    await Promise.all(Array.from(clone.images,async img=>{
                        img.crossOrigin='anonymous';
                        await img.decode();
                    }));
                }});
            if(y) pdf.addPage([mm,297],'p');
            pdf.addImage(canvas,'PNG',0,4,mm,(end-y)*mm/width,undefined,'FAST');
            y=end;
        }
        return pdf;
    } finally { frame.remove(); }
}

export async function downloadReceiptPdf() {
    const html=_previewHtml, id=_previewReceiptId, mm=_previewWidth;
    if (!html) return;
    try {
        await loadJSPDF();
        if (html!==_previewHtml || id!==_previewReceiptId) return;
        const pdf=await receiptPdf(html,mm);
        if (html!==_previewHtml || id!==_previewReceiptId) return;
        if (id) void logAudit('Receipts','PDF requested '+id);
        pdf.save(`receipt-${Date.now()}.pdf`);
        closeReceiptPreview();
    } catch {
        showToast('PDF unavailable. Use Print and select Save as PDF.', 'warning');
    }
}

/**
 * Fetch an order by ID and print it
 * @param {String} orderId - The order ID to print
 */
export async function printReceiptById(orderId) {
    const outlet = Outlet.current, business = window.currentBusinessId;
    try {
        const snap = await get(query(Outlet.ref("orders"), orderByChild("orderId"), equalTo(orderId)));
        let order, key = orderId;

        if (snap.exists()) {
            if (snap.size > 1) throw Error('Ambiguous order');
            snap.forEach(s => { order = s.val(); key = s.key; });
        } else {
            const snap2 = await get(Outlet.ref(`orders/${orderId}`));
            order = snap2.val();
        }

        if (!order) {
            showToast("Order not found!", "error");
            return;
        }

        const current = () => outlet === Outlet.current && business === window.currentBusinessId;
        if (!current()) return;
        if (order.receiptId && order.paymentStatus==='Paid' && !/refund|cancel|void/i.test(order.status)) {
            return await printOrderReceipt(order,true);
        }
        if (order.sessionId && (order.tableId || order.source === 'QR') && order.status !== 'Cancelled' && order.paymentStatus !== 'Walkout') {
            const sid = order.sessionId;
            const safe = id => typeof id==='string' && !!id && !/[.#$\/\[\]]/.test(id);
            if (!safe(sid)) throw Error('Invalid session');
            const session = (await get(Outlet.ref('tableSessions/'+sid))).val();
            if (!current()) return;
            const groups = Object.entries(session?.orderGroups || {});
            const selected = groups.filter(([,g])=>g.orders?.includes(key));
            const multi = groups.length > 1;
            const bill = multi ? selected[0]?.[1] : session;
            if (!bill?.orders?.includes(key) || (multi && selected.length!==1) || !bill.orders.every(safe)) {
                return showToast('Original table settlement unavailable. Check the session before collecting.', 'warning');
            }
            const orders = await Promise.all(bill.orders.map(async id=>id===key ? order : (await get(Outlet.ref('orders/'+id))).val()));
            if (!current()) return;
            if (orders.some(o=>o?.sessionId && o.sessionId!==sid)) throw Error('Session mismatch');
            const number = order.tableNo || order.table || session.tableNo || order.tableId;
            order = window.ReceiptTemplates.tableOrder(orders,bill,{
                id:multi ? sid+' / '+selected[0][0] : sid, number, openedAt:session.openedAt,
                name:'Table '+number+(multi ? ' · '+bill.label : ''),copy:bill.paidAmount!=null
            });
        } else order.receiptCopy = order.paymentStatus === 'Paid' && order.source === 'POS';
        await printOrderReceipt(order, true);

    } catch (e) {
        console.error("Print Error:", e);
        showToast("Failed to fetch order for printing.", "error");
    }
}

/**
 * Reprint the most recent Dine-in (POS) order
 */
/**
 * Print a Kitchen Order Ticket (KOT) — no prices, just items for kitchen staff
 */
export async function printKotById(orderId) {
    await loadJSPDF();
    try {
        const snap = await get(Outlet.ref(`orders/${orderId}`));
        if (!snap.exists()) { showToast("Order not found!", "error"); return; }
        const o = snap.val();
        const items = Array.isArray(o.items) ? o.items : (o.cart || []);
        const now = new Date();
        const dateStr = now.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
        const timeStr = now.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true });
        const storeName = "Our Restaurant";
        const itemRows = items.map(i => {
            const addons = [];
            if (i.addon && i.addon !== 'None') addons.push(i.addon);
            if (i.addons) i.addons.forEach(a => { if (a.name) addons.push(a.name); });
            return `<tr><td style="font-size:14px;font-weight:700;padding:4px 0;">${i.qty || 1}x</td><td style="font-size:14px;padding:4px 0 4px 8px;">${i.name || 'Item'} ${i.size && i.size !== '- Default -' ? `(${i.size})` : ''}${addons.length ? `<br><span style="font-size: 12px;color:#666;">+ ${addons.join(', ')}</span>` : ''}</td></tr>`;
        }).join('');

        const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
            body{width:80mm;margin:0;padding:8mm 3mm;font-family:'Courier New',monospace;font-size:13px;color:#222;}
            h2{text-align:center;font-size:18px;margin:0 0 4px;}
            .sub{text-align:center;font-size: 12px;color:#666;margin:0 0 8px;}
            .divider{border-top:1px dashed #999;margin:8px 0;}
            table{width:100%;border-collapse:collapse;}
            .note{margin-top:8px;padding:6px;border:1px dashed #999;font-size:12px;color:#555;}
            .footer{text-align:center;font-size: 12px;color:#999;margin-top:12px;}
        </style></head><body>
            <h2>${storeName}</h2>
            <div class="sub">KITCHEN ORDER TICKET</div>
            <div class="divider"></div>
            <div style="font-size:12px;"><b>Order:</b> #${formatOrderId(o.orderId || orderId)}</div>
            <div style="font-size:12px;"><b>Date:</b> ${dateStr} ${timeStr}</div>
            ${o.tableNo ? `<div style="font-size:12px;"><b>Table:</b> ${o.tableNo}</div>` : ''}
            ${o.customerName ? `<div style="font-size:12px;"><b>Customer:</b> ${o.customerName}</div>` : ''}
            <div class="divider"></div>
            <table>${itemRows}</table>
            ${o.customerNote ? `<div class="note"><b>Notes:</b> ${o.customerNote}</div>` : ''}
            <div class="divider"></div>
            <div class="footer">--- KOT ---</div>
        </body></html>`;
        printWithIframe(html);
    } catch (e) {
        console.error("KOT Print Error:", e);
        showToast("Failed to print KOT.", "error");
    }
}

export async function reprintLastPosReceipt() {
    try {
        const snap = await get(query(Outlet.ref("orders"), orderByChild("type"), equalTo("Dine-in"), limitToLast(1)));

        let lastOrder = null;
        snap.forEach(child => {
            lastOrder = child.val();
        });

        if (lastOrder) {
            printOrderReceipt(lastOrder, true);
        } else {
            showToast("No POS orders found to reprint.", "info");
        }
    } catch (e) {
        console.error("Reprint Error:", e);
        showToast("Failed to reprint last receipt.", "error");
    }
}
