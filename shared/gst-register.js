export const documentNames = {
    'tax-invoice': 'Tax invoice', 'bill-of-supply': 'Bill of supply', 'sales-receipt': 'Sales receipt',
    'credit-note': 'Credit note', 'debit-note': 'Debit note', 'eco-record': 'Marketplace invoice (9(5))',
};
export const registerTitles = { sales: 'Sales documents', payments: 'Receipts and refunds', tax: 'GST rate summary', hsn: 'HSN / SAC summary',
    items: 'HSN / SAC detail', series: 'Document series', marketplace: 'Marketplace under section 9(5)', reconciliation: 'Reconciliation' };
export const gstPrintLimit = 400;
const rupees = paise => paise / 100;
const columnsMoney = ['Taxable / recorded base', 'CGST', 'SGST / UTGST', 'IGST', 'Cess'];
const taxFields = ['taxable', 'cgst', 'sgst', 'igst', 'cess'];
const values = (x, sign = 1) => taxFields.map(k => rupees(x[k] * sign));
const signOf = x => x.kind === 'credit-note' ? -1 : 1;
const bucket = x => x.customer.gstin ? 'B2B' : 'B2C';
const result = (columns, rows, money = [], numeric = []) => ({ columns, rows,
    colTypes: columns.map((name, i) => money.includes(name) ? 'money' : numeric.includes(name) ? 'num' : 'text'),
    money, numeric });

export function buildGstRegisters({ documents = [], payments = [] }, states = {}) {
    const docs = documents.map(d => d.cancellation ? { ...d, cancelled: true, reason: d.cancellation.reason } : d)
        .sort((a, b) => a.date.localeCompare(b.date) || a.number.localeCompare(b.number));
    const paid = [...payments].sort((a, b) => a.date.localeCompare(b.date) || a.key.localeCompare(b.key));
    const place = code => `${code} ${states[code] || ''}`.trim();
    const salesRows = docs.map(d => {
        const sign = signOf(d);
        return [d.date, d.number, documentNames[d.kind], d.cancelled ? 'Cancelled' : 'Recorded', d.financialYear,
            d.supplier.name, d.supplier.gstin, d.supplier.address, place(d.supplier.state),
            d.customer.name, d.customer.gstin, d.customer.address, d.customer.deliveryAddress,
            d.customer.state ? place(d.customer.state) : '', place(d.pos), bucket(d), d.source, d.reference,
            d.eco?.gstin || '', d.reverseCharge ? 'Yes' : 'No', d.irn, d.original?.number || '', d.original?.date || '', d.reason,
            rupees(d.gross * sign), rupees(d.discount * sign), ...values(d, sign), rupees(d.roundOff * sign), rupees(d.total * sign), d.cancellation?.date || ''];
    });
    const sales = result(['Issue date', 'Document number', 'Type', 'Status', 'Financial year', 'Supplier', 'Supplier GSTIN', 'Supplier address', 'Supplier state',
        'Recipient', 'Recipient GSTIN', 'Billing address', 'Delivery address', 'Recipient state', 'Place of supply', 'B2B / B2C', 'Channel', 'Source reference',
        'Marketplace GSTIN', 'Reverse charge', 'IRN', 'Original document', 'Original date', 'Reason', 'Gross value', 'Discount', ...columnsMoney, 'Round-off', 'Document total', 'Cancellation date'],
        salesRows, ['Gross value', 'Discount', ...columnsMoney, 'Round-off', 'Document total']);
    const receipts = result(['Payment date', 'Type', 'Method', 'Reference', 'Document date', 'Document number', 'Supplier GSTIN', 'Channel', 'Reason', 'Amount'],
        paid.map(x => [x.date, x.kind, x.method, x.reference, x.invoiceDate, x.invoiceNumber, x.supplierGstin, x.channel, x.reason,
            rupees(x.amount * (x.kind === 'refund' ? -1 : 1))]), ['Amount']);

    const qualifying = docs.filter(d => !d.cancelled && !['eco-record', 'sales-receipt'].includes(d.kind));
    const items = result(['Issue date', 'Document number', 'Type', 'Supplier GSTIN', 'B2B / B2C', 'Place of supply', 'HSN / SAC', 'Description', 'UQC', 'Quantity', 'Treatment', 'Rate (%)',
        'Reverse charge', ...columnsMoney], qualifying.flatMap(d => d.lines.map(line => [d.date, d.number, documentNames[d.kind], d.supplier.gstin,
        bucket(d), place(d.pos), line.code, line.description, line.uqc, signOf(d) * line.quantity, line.treatment, line.rate, d.reverseCharge ? 'Yes' : 'No',
        ...values(line, signOf(d))])), columnsMoney, ['Quantity', 'Rate (%)']);

    function aggregate(hsn) {
        const grouped = new Map();
        for (const d of qualifying) for (const line of d.lines) {
            const key = [d.supplier.gstin, bucket(d), place(d.pos), line.treatment, line.rate, d.reverseCharge ? 'Yes' : 'No'];
            if (hsn) key.push(line.code, line.uqc);
            const identity = JSON.stringify(key);
            const group = grouped.get(identity) || { key, totals: [0, 0, 0, 0, 0], quantity: 0 };
            for (let i = 0; i < taxFields.length; i++) group.totals[i] += signOf(d) * line[taxFields[i]];
            group.quantity += signOf(d) * Math.round(line.quantity * 1000);
            grouped.set(identity, group);
        }
        const rows = [...grouped.values()].sort((a, b) => a.key.join('|').localeCompare(b.key.join('|')))
            .map(g => [...g.key, ...(hsn ? [g.quantity / 1000] : []), ...g.totals.map(rupees)]);
        const labels = ['Supplier GSTIN', 'B2B / B2C', 'Place of supply', 'Treatment', 'Rate (%)', 'Reverse charge'];
        if (hsn) labels.push('HSN / SAC', 'UQC', 'Quantity');
        return result([...labels, ...columnsMoney], rows, columnsMoney, ['Rate (%)', 'Quantity']);
    }

    const marketplace = result(['Issue date', 'Number', 'Restaurant GSTIN', 'Marketplace', 'Marketplace GSTIN', 'Place of supply', ...columnsMoney, 'Document total'],
        docs.filter(d => d.kind === 'eco-record' && !d.cancelled).map(d => [d.date, d.number, d.supplier.gstin, d.eco.name, d.eco.gstin,
            place(d.pos), ...values(d), rupees(d.total)]), [...columnsMoney, 'Document total']);
    const series = result(['Financial year', 'Issue date', 'Document number', 'Document type', 'Issuer GSTIN', 'Result', 'Reason'], docs.map(d => [
        d.financialYear, d.date, d.number, documentNames[d.kind], d.eco?.gstin || d.supplier.gstin,
        d.cancelled ? 'Cancelled' : 'Recorded', d.reason]));
    const receiptsByDoc = new Map();
    for (const p of paid) {
        const amounts = receiptsByDoc.get(p.documentId) || { receipt: 0, refund: 0 };
        amounts[p.kind] += p.amount;
        receiptsByDoc.set(p.documentId, amounts);
    }
    const notesByDoc = new Map();
    for (const d of qualifying) if (d.original) {
        const k = JSON.stringify([d.supplier.gstin, d.original.date, d.original.number]);
        notesByDoc.set(k, (notesByDoc.get(k) || 0) + signOf(d) * d.total);
    }
    const bridge = result(['Issue date', 'Document number', 'Channel', 'Recorded sale', 'Notes in date range', 'Receipts in date range',
        'Refunds in date range', 'Difference in date range'], docs.filter(d => !d.cancelled && !d.original).map(d => {
        const amounts = receiptsByDoc.get(d.id) || { receipt: 0, refund: 0 };
        const adjustment = notesByDoc.get(JSON.stringify([d.supplier.gstin, d.date, d.number])) || 0;
        return [d.date, d.number, d.source, rupees(d.total), rupees(adjustment), rupees(amounts.receipt), rupees(amounts.refund),
            rupees(d.total + adjustment - amounts.receipt + amounts.refund)];
    }), ['Recorded sale', 'Notes in date range', 'Receipts in date range', 'Refunds in date range', 'Difference in date range']);
    return { sales, payments: receipts, tax: aggregate(false), hsn: aggregate(true), items, marketplace, series, reconciliation: bridge };
}
