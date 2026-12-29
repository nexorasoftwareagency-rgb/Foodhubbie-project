import { getApps, initializeApp } from 'https://www.gstatic.com/firebasejs/10.7.1/firebase-app.js';
import { getAuth, onAuthStateChanged } from 'https://www.gstatic.com/firebasejs/10.7.1/firebase-auth.js';
import { documentNames, gstPrintLimit, registerTitles as titles } from '../../shared/gst-register.js';
import { renderReport } from './report-export.js';

const $ = id => document.getElementById(id);
const url = 'https://us-central1-foodhubbie-10.cloudfunctions.net/gstRecords';
const screens = {
    sales: ['Issue date', 'Document number', 'Type', 'Status', 'Recipient GSTIN', 'Channel', 'Document total'],
    payments: ['Payment date', 'Type', 'Method', 'Reference', 'Document number', 'Amount'],
    items: ['Issue date', 'Document number', 'HSN / SAC', 'Description', 'Quantity', 'Treatment', 'Rate (%)', 'Taxable / recorded base'],
};
const money = value => Number(value).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dateLabel = date => date ? date.split('-').reverse().join('/') : '';

let user;
let setup;
let loaded;
let worker;
let pageRequest = 0;
let exporting = false;
let selectedDocument;
let movementKey;
let lastMovement = '';

function node(tag, text) {
    const element = document.createElement(tag);
    if (text != null) element.textContent = text;
    return element;
}

function message(id, text) { $(id).textContent = text; }

async function api(path, { params = {}, json } = {}) {
    const endpoint = new URL(url + path);
    for (const [key, value] of Object.entries(params)) if (value) endpoint.searchParams.set(key, value);
    const auth = user;
    if (!auth) throw new Error('Sign in to Admin to access this register.');
    const response = await fetch(endpoint, {
        method: json ? 'POST' : 'GET', headers: { Authorization: `Bearer ${await auth.getIdToken()}`,
            ...(json ? { 'Content-Type': 'application/json' } : {}) }, body: json ? JSON.stringify(json) : undefined,
        cache: 'no-store', signal: AbortSignal.timeout(45000),
    });
    const data = await response.json().catch(() => null);
    if (auth !== user) throw new Error('Your session changed. Reopen GST Records.');
    if (!response.ok || !data) throw new Error(data?.error || 'The register is temporarily unavailable. Try again.');
    return data;
}

function formData(form) { return Object.fromEntries(new FormData(form)); }

function renderTable(table, cols, rows, monetary = [], addAction) {
    const heading = node('tr');
    for (const name of cols) {
        const cell = node('th', name);
        cell.scope = 'col';
        heading.append(cell);
    }
    if (addAction) heading.append(node('th', 'Action'));
    const head = node('thead');
    const body = node('tbody');
    head.append(heading);
    for (const [index, row] of rows.entries()) {
        const tr = node('tr');
        for (const [column, value] of row.entries()) {
            const isMoney = monetary.includes(cols[column]);
            const td = node('td', value == null || value === '' ? '—' : isMoney ? money(value) : value);
            if (isMoney) td.className = 'money';
            tr.append(td);
        }
        if (addAction) {
            const td = node('td');
            td.append(addAction(index));
            tr.append(td);
        }
        body.append(tr);
    }
    if (!rows.length) {
        const tr = node('tr');
        const blank = node('td', 'No records in this period.');
        blank.colSpan = cols.length + (addAction ? 1 : 0);
        tr.append(blank);
        body.append(tr);
    }
    table.replaceChildren(head, body);
}

function button(label, onClick) {
    const element = node('button', label);
    element.type = 'button';
    element.addEventListener('click', onClick);
    return element;
}

function renderRegister({ key: view, sheet, documents, start, end, total, page, size }) {
    const labels = screens[view] || sheet.columns;
    const indexes = labels.map(c => sheet.columns.indexOf(c));
    renderTable($('gst-table'), labels, sheet.rows.map(row => indexes.map(i => row[i])), sheet.money,
        view === 'sales' ? i => button('View', () => showDocument(documents[i])) : null);
    const notes = view === 'reconciliation' ? ' · Sales, notes and payments within the selected dates.' : '';
    const count = total ? `${start + 1}–${end} of ${total.toLocaleString('en-IN')} records` : '0 records';
    message('period-summary', `${dateLabel(loaded.from)} – ${dateLabel(loaded.to)} · ${count} · Amounts in INR${notes}`);
    const pages = Math.ceil(total / size);
    $('register-pages').hidden = pages <= 1;
    $('previous-page').disabled = page <= 1;
    $('next-page').disabled = page >= pages;
    message('page-number', `Page ${page} of ${pages}`);
    $('print-register').textContent = total > gstPrintLimit ? 'Print this page' : 'Print register';
    loaded.page = page;
    loaded.view = view;
    updateExports();
}

function updateExports() {
    for (const id of ['export-csv', 'export-xlsx', 'print-register']) $(id).disabled = exporting || loaded?.view !== $('register').value;
    $('apply-period').disabled = exporting;
}

function requestPage(page = 1) {
    if (!loaded?.ready) return;
    delete loaded.view;
    $('previous-page').disabled = true;
    $('next-page').disabled = true;
    updateExports();
    worker.postMessage({ type: 'page', key: $('register').value, page, id: ++pageRequest });
}

function stopReport() {
    worker?.terminate();
    worker = null;
    loaded = null;
    exporting = false;
    $('gst-table').replaceChildren();
    $('register-pages').hidden = true;
    message('export-status', '');
    updateExports();
}

async function loadRegister() {
    const { from, to } = formData($('period'));
    stopReport();
    if (!from || !to || from > to || to > setup.today || (Date.parse(to) - Date.parse(from)) / 86400000 >= 366) {
        message('period-summary', 'Choose up to 366 calendar days, ending today or earlier.');
        return;
    }
    loaded = { from, to };
    message('period-summary', 'Loading the selected period.');
    const auth = user;
    let report;
    try {
        report = worker = new Worker(new URL('./gst-report-worker.js', import.meta.url), { type: 'module' });
        report.onerror = () => {
            if (report !== worker) return;
            stopReport();
            message('period-summary', 'The report could not be prepared. Apply the period again to retry.');
        };
        report.onmessage = async ({ data }) => {
            if (report !== worker) return;
            switch (data.type) {
                case 'progress': message('period-summary', `Loading the selected period · ${data.percent}% · ${data.records.toLocaleString('en-IN')} entries read`); break;
                case 'ready': loaded.ready = true; requestPage(); break;
                case 'page': if (data.id === pageRequest) renderRegister(data); break;
                case 'load-error': stopReport(); message('period-summary', data.message); break;
                case 'action-error': finishExport(data.message); break;
                case 'file': downloadExport(data); finishExport('Download ready.'); break;
                case 'print':
                    try { await printRegister(data); finishExport(''); }
                    catch (error) { finishExport(error.message); }
                    break;
            }
        };
        const token = await auth.getIdToken();
        if (report === worker && auth === user) report.postMessage({ type: 'load', endpoint: url, token, period: { from, to }, states: setup.states });
    } catch (error) {
        if (report && report !== worker) return;
        stopReport();
        message('period-summary', error.message);
    }
}

function setPreset() {
    const choice = $('period-preset').value;
    if (choice === 'custom') return;
    const [year, month] = setup.today.split('-').map(Number);
    const fy = month < 4 ? year - 1 : year;
    const quarterMonth = Math.floor((month - 1) / 3) * 3;
    const date = (y, m, d) => new Date(Date.UTC(y, m, d)).toISOString().slice(0, 10);
    const periods = {
        month: [date(year, month - 1, 1), setup.today],
        'last-month': [date(year, month - 2, 1), date(year, month - 1, 0)],
        quarter: [date(year, quarterMonth, 1), setup.today],
        'last-quarter': [date(year, quarterMonth - 3, 1), date(year, quarterMonth, 0)],
        year: [date(fy, 3, 1), setup.today],
        'last-year': [date(fy - 1, 3, 1), date(fy, 3, 0)],
    };
    const [from, to] = periods[choice];
    $('period').elements.from.value = from;
    $('period').elements.to.value = to;
}

function addLine() {
    if ($('lines').children.length >= 80) return;
    $('lines').append($('line-template').content.cloneNode(true));
}

function toggleFields() {
    const form = $('document-form');
    const { kind, cancelled } = formData(form);
    const note = ['credit-note', 'debit-note'].includes(kind);
    $('note-fields').hidden = !note;
    $('eco-fields').hidden = kind !== 'eco-record';
    $('reason-field').hidden = !note && cancelled !== 'yes';
    if (kind === 'eco-record') form.elements.source.value = 'marketplace';
}

function openDocument(source) {
    const form = $('document-form');
    form.reset();
    $('lines').replaceChildren();
    addLine();
    message('document-error', '');
    form.elements.date.value = setup.today;
    const state = setup.supplier.gstin?.slice(0, 2);
    if (state && setup.states[state]) {
        form.elements.supplierState.value = state;
        form.elements.pos.value = state;
    }
    if (source) form.elements.reference.value = source.id;
    if (!setup.supplier.gstin) form.elements.kind.value = 'sales-receipt';
    toggleFields();
    $('document-dialog').showModal();
}

function openPayment(doc) {
    const form = $('payment-form');
    form.reset();
    movementKey = crypto.randomUUID();
    lastMovement = '';
    message('payment-error', '');
    form.elements.date.value = setup.today;
    form.elements.issuer.value = doc?.eco?.gstin ?? doc?.supplier.gstin ?? setup.supplier.gstin ?? '';
    if (doc) {
        form.elements.invoiceDate.value = doc.date;
        form.elements.invoiceNumber.value = doc.number;
        if (doc.cancelled || doc.cancellation) form.elements.kind.value = 'refund';
    }
    $('payment-dialog').showModal();
}

async function submitRecord(event, errorId, submit) {
    event.preventDefault();
    const form = event.currentTarget;
    const save = form.querySelector('[type=submit]');
    if (save.disabled) return;
    save.disabled = true;
    message(errorId, '');
    try {
        const record = await submit(form);
        form.closest('dialog').close();
        message('gst-status', record);
        await loadRegister();
    } catch (e) { message(errorId, e.message); }
    finally { save.disabled = false; }
}

function showDocument(d) {
    selectedDocument = d;
    const article = $('document-copy');
    const heading = node('h2', `${documentNames[d.kind]} · ${d.number}`);
    const fields = node('dl');
    fields.className = 'copy-detail';
    const labels = [
        ['Issue date', dateLabel(d.date)], ['Status', d.cancelled || d.cancellation ? 'Cancelled in source' : 'Recorded'],
        ['Cancellation date', dateLabel(d.cancellation?.date)], ['Cancellation reason', d.cancellation?.reason],
        ['Supplier', d.supplier.name], ['Supplier GSTIN', d.supplier.gstin], ['Supplier address', d.supplier.address],
        ['Place of supply', `${setup.states[d.pos]} (${d.pos})`], ['Recipient', d.customer.name], ['Recipient GSTIN', d.customer.gstin],
        ['Billing address', d.customer.address], ['Delivery address', d.customer.deliveryAddress],
        ['Marketplace issuer', d.eco ? `${d.eco.name} · ${d.eco.gstin}` : ''], ['Source reference', d.reference],
        ['Reverse charge', d.reverseCharge ? 'Yes' : 'No'], ['IRN', d.irn],
        ['Original invoice', d.original ? `${d.original.number} · ${dateLabel(d.original.date)}` : ''], ['Reason', d.reason],
    ];
    for (const [label, value] of labels) {
        if (!value) continue;
        const wrap = node('div');
        wrap.append(node('dt', label), node('dd', value));
        fields.append(wrap);
    }
    const table = node('table');
    const tableWrap = node('div');
    tableWrap.className = 'table-scroll';
    tableWrap.append(table);
    const taxCols = ['Value', 'Discount', 'Net value', 'CGST', 'SGST / UTGST', 'IGST', 'Cess'];
    renderTable(table, ['Description', 'HSN / SAC', 'Qty / Unit', 'Rate', ...taxCols], d.lines.map(x => [x.description, x.code,
        `${x.quantity} ${x.uqc}`, `${x.rate}% · ${x.treatment}`,
        ...[x.gross, x.discount, x.taxable, x.cgst, x.sgst, x.igst, x.cess].map(p => p / 100)]), taxCols);
    const totals = node('p', `Round-off ₹${money(d.roundOff / 100)} · Document total ₹${money(d.total / 100)}`);
    totals.className = 'copy-total';
    article.replaceChildren(heading, fields, tableWrap, totals, node('p', 'Register copy of the recorded document.'));
    $('detail-payment').hidden = Boolean(d.original);
    $('detail-cancel').hidden = Boolean(d.cancelled || d.cancellation);
    $('detail-dialog').showModal();
}

function printCopy() {
    const area = $('reportPrintArea');
    area.replaceChildren($('document-copy').cloneNode(true));
    document.body.classList.add('printing-report');
    const cleanup = () => { document.body.classList.remove('printing-report'); area.replaceChildren(); };
    window.addEventListener('afterprint', cleanup, { once: true });
    window.print();
}

function finishExport(text) {
    exporting = false;
    updateExports();
    message('export-status', text);
}

function downloadExport({ blob, name }) {
    const anchor = node('a');
    anchor.href = URL.createObjectURL(blob);
    anchor.download = name;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(anchor.href), 30000);
}

async function printRegister({ key, sheet, page, paged }) {
    const { from, to } = loaded;
    const fields = screens[key];
    const indexes = fields?.map(column => sheet.columns.indexOf(column));
    const printable = indexes ? { columns: fields, rows: sheet.rows.map(row => indexes.map(index => row[index])),
        colTypes: indexes.map(index => sheet.colTypes[index]) } : sheet;
    await renderReport(printable, 'pdf', { key: `gst-${key}`, title: titles[key], from, to, subtitle: paged ? `Register page ${page}` : '' });
}

function exportView(format) {
    if (!loaded?.view || exporting) return;
    exporting = true;
    updateExports();
    message('export-status', format === 'pdf' ? 'Preparing print view.' : 'Preparing your download. You can continue viewing the register.');
    worker.postMessage({ type: 'export', key: loaded.view, page: loaded.page, format });
}

for (const e of document.querySelectorAll('[data-close]')) e.addEventListener('click', () => e.closest('dialog').close());
$('period').addEventListener('submit', event => { event.preventDefault(); void loadRegister(); });
$('register').addEventListener('change', () => requestPage());
$('period-preset').addEventListener('change', setPreset);
for (const name of ['from', 'to']) $('period').elements[name].addEventListener('change', () => { $('period-preset').value = 'custom'; });
$('previous-page').addEventListener('click', () => requestPage(loaded.page - 1));
$('next-page').addEventListener('click', () => requestPage(loaded.page + 1));
$('new-document').addEventListener('click', () => openDocument());
$('new-payment').addEventListener('click', () => openPayment());
$('add-line').addEventListener('click', addLine);
$('lines').addEventListener('click', event => {
    const remove = event.target.closest('[data-remove]');
    if (remove && $('lines').children.length > 1) remove.closest('.line').remove();
});
$('document-form').addEventListener('change', toggleFields);
$('document-form').addEventListener('submit', event => void submitRecord(event, 'document-error', async form => {
    const fields = formData(form);
    fields.lines = [...$('lines').children].map(line => Object.fromEntries([...line.querySelectorAll('[name]')].map(input => [input.name, input.value])));
    fields.reverseCharge = fields.reverseCharge === 'on';
    fields.irnRequired = fields.irnRequired === 'on';
    fields.cancelled = fields.cancelled === 'yes';
    const d = await api('/document', { json: fields });
    return `Recorded ${d.number}.`;
}));
$('payment-form').addEventListener('submit', event => void submitRecord(event, 'payment-error', async form => {
    const fields = formData(form);
    const contents = JSON.stringify(fields);
    if (lastMovement && contents !== lastMovement) throw new Error('Retry the original values first. Check the register before creating a different payment entry.');
    const d = await api('/document', { params: { issuer: fields.issuer, date: fields.invoiceDate, number: fields.invoiceNumber } });
    lastMovement = contents;
    await api('/payment', { json: { ...fields, key: movementKey, documentId: d.id } });
    return `Recorded ${fields.kind} against ${d.number}.`;
}));
$('print-document').addEventListener('click', printCopy);
$('detail-payment').addEventListener('click', () => { $('detail-dialog').close(); openPayment(selectedDocument); });
$('detail-cancel').addEventListener('click', () => {
    $('detail-dialog').close();
    $('cancel-form').reset();
    $('cancel-form').elements.date.value = setup.today;
    message('cancel-error', '');
    $('cancel-dialog').showModal();
});
$('cancel-form').addEventListener('submit', event => void submitRecord(event, 'cancel-error', async form => {
    await api('/cancel', { json: { id: selectedDocument.id, ...formData(form) } });
    return `Recorded source cancellation for ${selectedDocument.number}.`;
}));
$('export-csv').addEventListener('click', () => void exportView('csv'));
$('export-xlsx').addEventListener('click', () => void exportView('xlsx'));
$('print-register').addEventListener('click', () => void exportView('pdf'));
$('show-orders').addEventListener('click', () => {
    $('orders-form').elements.date.value = setup.today;
    $('orders-dialog').showModal();
    $('orders-form').requestSubmit();
});
$('orders-form').addEventListener('submit', async event => {
    event.preventDefault();
    const params = formData(event.currentTarget);
    $('order-table').replaceChildren();
    message('order-status', 'Looking up orders…');
    try {
        const { orders } = await api('/orders', { params });
        if ($('orders-form').elements.date.value !== params.date) return;
        message('order-status', `${orders.length} orders · ${dateLabel(params.date)}`);
        renderTable($('order-table'), ['Order', 'Channel', 'Status', 'Payment status', 'Method', 'Order total'],
            orders.map(o => [o.label, o.channel, o.status, o.paymentStatus, o.paymentMethod, o.total]), ['Order total'],
            i => button('Use reference', () => { $('orders-dialog').close(); openDocument(orders[i]); }));
    } catch (e) { message('order-status', e.message); }
});

const app = getApps().find(x => x.name === '[DEFAULT]') || initializeApp(window.firebaseConfig);
onAuthStateChanged(getAuth(app), async currentUser => {
    user = currentUser;
    stopReport();
    $('gst-workspace').hidden = true;
    message('gst-supplier', '');
    if (!user) { message('gst-status', 'Sign in to FoodHubbie Admin to see your restaurant’s GST records.'); return; }
    try {
        setup = await api('/setup');
        message('gst-supplier', [setup.supplier.name, setup.supplier.gstin].filter(Boolean).join(' · '));
        for (const control of document.querySelectorAll('[data-state]')) {
            control.replaceChildren(new Option('Choose state', ''), ...Object.entries(setup.states).map(([code, name]) => new Option(`${code} · ${name}`, code)));
        }
        $('period-preset').value = 'month';
        for (const name of ['from', 'to']) $('period').elements[name].max = setup.today;
        setPreset();
        $('gst-workspace').hidden = false;
        message('gst-status', '');
        await loadRegister();
    } catch (error) { message('gst-status', error.message); }
});
