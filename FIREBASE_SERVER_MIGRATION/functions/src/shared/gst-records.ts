import { HttpError } from './http/tenant';

const kinds = ['tax-invoice', 'bill-of-supply', 'sales-receipt', 'credit-note', 'debit-note', 'eco-record'];
const treatments = ['taxable', 'nil', 'exempt', 'non-gst', 'composition'];
export const states = Object.freeze(Object.fromEntries([
  '01:Jammu and Kashmir', '02:Himachal Pradesh', '03:Punjab', '04:Chandigarh', '05:Uttarakhand', '06:Haryana',
  '07:Delhi', '08:Rajasthan', '09:Uttar Pradesh', '10:Bihar', '11:Sikkim', '12:Arunachal Pradesh', '13:Nagaland',
  '14:Manipur', '15:Mizoram', '16:Tripura', '17:Meghalaya', '18:Assam', '19:West Bengal', '20:Jharkhand',
  '21:Odisha', '22:Chhattisgarh', '23:Madhya Pradesh', '24:Gujarat', '25:Daman and Diu (legacy)', '26:Dadra and Nagar Haveli and Daman and Diu',
  '27:Maharashtra', '29:Karnataka', '30:Goa', '31:Lakshadweep', '32:Kerala', '33:Tamil Nadu', '34:Puducherry',
  '35:Andaman and Nicobar Islands', '36:Telangana', '37:Andhra Pradesh', '38:Ladakh', '97:Other Territory',
].map(row => row.split(':'))));

function insist(ok: unknown, message: string): asserts ok {
  if (!ok) throw new HttpError(422, message);
}

function str(value: unknown, max: number, label: string, needed = false): string {
  const valueText = typeof value === 'string' ? value.trim() : '';
  insist(valueText.length <= max && (!needed || valueText), `Enter a valid ${label}.`);
  return valueText;
}

export function validGstin(value: string): boolean {
  if (!/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(value) || !states[value.slice(0, 2)]) return false;
  const alphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  let sum = 0;
  for (let i = 13, weight = 2; i >= 0; i--, weight = 3 - weight) {
    const product = alphabet.indexOf(value[i]) * weight;
    sum += Math.floor(product / 36) + product % 36;
  }
  return alphabet[(36 - (sum % 36)) % 36] === value[14];
}

export function recordDate(value: unknown, today: string): string {
  const raw = str(value, 10, 'date', true);
  const millis = Date.parse(`${raw}T00:00:00Z`);
  insist(/^20\d{2}-\d{2}-\d{2}$/.test(raw) && raw >= '2017-07-01' && raw <= today && Number.isFinite(millis)
    && new Date(millis).toISOString().slice(0, 10) === raw, 'Enter a valid date from 1 July 2017 through today.');
  return raw;
}

export function fiscalYear(date: string): string {
  const year = Number(date.slice(0, 4)) - (date.slice(5, 7) < '04' ? 1 : 0);
  return `${year}-${String(year + 1).slice(2)}`;
}

export function documentNumber(value: unknown): string {
  const number = str(value, 16, 'document number', true).toUpperCase();
  insist(/^[A-Z0-9/-]+$/.test(number), 'Use letters, numbers, slash or hyphen in the document number.');
  return number;
}

export function documentKey(issuer: string, date: string, number: string): string {
  return `${issuer}~${fiscalYear(date)}~${number.replace(/\//g, '~')}`;
}

function decimal(value: unknown, pattern: RegExp, scale: number, label: string, empty = false): number {
  const raw = String(value ?? '').trim();
  if (empty && raw === '') return 0;
  insist(pattern.test(raw), `Enter a valid ${label}.`);
  return Math.round(Number(raw) * scale);
}

const amount = (value: unknown, label: string, empty = false) => decimal(value, /^\d{1,8}(?:\.\d{1,2})?$/, 100, label, empty);
const rate = (value: unknown) => decimal(value, /^\d{1,2}(?:\.\d{1,3})?$/, 1000, 'GST rate');

export function normalizeDocument(raw: any, store: any, today: string) {
  const kind = str(raw?.kind, 20, 'document type', true);
  insist(kinds.includes(kind), 'Choose a document type.');
  const date = recordDate(raw.date, today);
  const number = documentNumber(raw.number);
  const cancelled = raw.cancelled === true;
  const supplier = {
    name: str(store?.entityName || store?.storeName, 180, 'legal supplier name in Store settings', true),
    address: str(store?.address, 500, 'supplier address in Store settings', true),
    gstin: str(store?.gstin, 15, 'supplier GSTIN').toUpperCase(),
    state: str(raw.supplierState, 2, 'supplier state', true),
  };
  insist(states[supplier.state], 'Choose the supplier state or union territory.');
  if (kind === 'sales-receipt') {
    insist(!supplier.gstin, 'Use a sales receipt only for an unregistered outlet.');
  } else if (kind !== 'eco-record' || supplier.gstin) {
    insist(validGstin(supplier.gstin) && supplier.gstin.startsWith(supplier.state), 'Check the Store GSTIN and supplier state.');
  }
  const eco = kind === 'eco-record' ? {
    name: str(raw.ecoName, 180, 'marketplace legal name', true),
    gstin: str(raw.ecoGstin, 15, 'marketplace GSTIN', true).toUpperCase(),
  } : null;
  insist(!eco || (validGstin(eco.gstin) && eco.gstin !== supplier.gstin), 'Enter the issuing marketplace’s GSTIN.');
  const pos = str(raw.pos, 2, 'place of supply', true);
  insist(states[pos], 'Choose the place of supply.');
  const customer = {
    gstin: str(raw.customerGstin, 15, 'recipient GSTIN').toUpperCase(),
    name: str(raw.customerName, 180, 'recipient name'),
    address: str(raw.customerAddress, 500, 'recipient address'),
    deliveryAddress: str(raw.deliveryAddress, 500, 'delivery address'),
    state: str(raw.customerState, 2, 'recipient state'),
  };
  insist(!customer.state || states[customer.state], 'Choose a valid recipient state.');
  insist(!customer.gstin || (validGstin(customer.gstin) && customer.name && customer.address
    && customer.gstin.startsWith(customer.state) && customer.state), 'For a registered recipient, check GSTIN, legal name, address and GSTIN state.');

  const note = kind === 'credit-note' || kind === 'debit-note';
  const original = note ? { date: recordDate(raw.originalDate, today), number: documentNumber(raw.originalNumber) } : null;
  insist(!original || (original.date <= date && !(original.date === date && original.number === number)), 'Check the original invoice date and number.');
  const reason = str(raw.reason, 300, 'reason', cancelled || note);
  const source = str(raw.source, 24, 'source', true);
  insist(['pos', 'dine-in', 'delivery', 'takeaway', 'marketplace', 'other'].includes(source), 'Choose the sales channel.');
  insist(!eco || source === 'marketplace', 'Choose Marketplace for a section 9(5) record.');
  const reference = str(raw.reference, 120, 'order reference');
  const irn = str(raw.irn, 64, 'IRN').toLowerCase();
  insist(!irn || /^[a-f0-9]{64}$/.test(irn), 'Enter the 64-character IRN shown on the issued document.');
  insist(raw.irnRequired !== true || irn, 'Enter the IRN from the registered e-invoice.');
  const reverseCharge = raw.reverseCharge === true;
  insist(!reverseCharge || kind === 'tax-invoice' || note, 'Use reverse charge only on a GST invoice or linked note.');

  insist(Array.isArray(raw.lines) && raw.lines.length > 0 && raw.lines.length <= 80, 'Enter 1 to 80 invoice lines.');
  const localSupply = (eco?.gstin.slice(0, 2) || supplier.state) === pos;
  const totals = { gross: 0, discount: 0, taxable: 0, cgst: 0, sgst: 0, igst: 0, cess: 0 };
  const lines = raw.lines.map((row: any) => {
    const description = str(row.description, 225, 'line description', true);
    const code = str(row.code, 8, 'HSN or SAC', kind !== 'sales-receipt');
    insist(!code || /^\d{4,8}$/.test(code), 'Enter an HSN or SAC with 4 to 8 digits.');
    const uqc = str(row.uqc, 3, 'unit code', true).toUpperCase();
    insist(/^[A-Z]{3}$/.test(uqc), 'Enter a three-letter unit code, such as NOS or OTH.');
    const quantity = decimal(row.quantity, /^\d{1,6}(?:\.\d{1,3})?$/, 1000, 'quantity') / 1000;
    insist(quantity > 0, 'Quantity must be greater than zero.');
    const treatment = str(row.treatment, 12, 'tax treatment', true);
    insist(treatments.includes(treatment), 'Choose a tax treatment for each line.');
    const taxesAllowed = ['tax-invoice', 'credit-note', 'debit-note', 'eco-record'].includes(kind);
    insist(taxesAllowed || treatment !== 'taxable', 'This type of record cannot charge GST.');
    const gstRate = rate(row.rate);
    insist(treatment === 'taxable' ? gstRate > 0 : gstRate === 0, 'Use a positive rate for taxable supplies and zero for other treatments.');
    const gross = amount(row.gross, 'line value');
    const discount = amount(row.discount, 'line discount', true);
    insist(discount <= gross, 'Discount cannot exceed the line value.');
    const taxable = gross - discount;
    const cgst = amount(row.cgst, 'CGST amount', true);
    const sgst = amount(row.sgst, 'SGST or UTGST amount', true);
    const igst = amount(row.igst, 'IGST amount', true);
    const cess = amount(row.cess, 'cess amount', true);
    if (treatment !== 'taxable' || (reverseCharge && !cgst && !sgst && !igst && !cess)) {
      insist(cgst + sgst + igst + cess === 0, 'Enter zero collected tax for this tax treatment.');
    } else if (localSupply) {
      const expected = Math.round(taxable * gstRate / 200000);
      insist(!igst && Math.abs(cgst - expected) <= 1 && Math.abs(sgst - expected) <= 1 && Math.abs(cgst - sgst) <= 1,
        'The CGST and SGST or UTGST amounts do not match the recorded rate and taxable value.');
    } else {
      insist(!cgst && !sgst && Math.abs(igst - Math.round(taxable * gstRate / 100000)) <= 1,
        'The IGST amount does not match the recorded rate and taxable value.');
    }
    const perLine = { gross, discount, taxable, cgst, sgst, igst, cess };
    for (const key of Object.keys(totals) as Array<keyof typeof totals>) totals[key] += perLine[key];
    return { description, code, quantity, uqc, treatment, rate: gstRate / 1000, ...perLine };
  });
  if (!customer.gstin && ['tax-invoice', 'eco-record'].includes(kind) && totals.taxable >= 5000000) {
    insist(customer.name && customer.address && customer.deliveryAddress && customer.state,
      'Record the recipient name, billing address, delivery address and state for this invoice.');
  }
  const roundOff = decimal(raw.roundOff, /^-?\d{1,3}(?:\.\d{1,2})?$/, 100, 'round-off', true);
  const total = totals.taxable + totals.cgst + totals.sgst + totals.igst + totals.cess + roundOff;
  insist(total >= 0 && amount(raw.total, 'invoice total') === total, 'The lines, taxes and rounding must match the issued total.');
  const month = date.slice(0, 7);
  return { kind, date, month, number, supplier, customer, pos, eco, original, reason, source, reference, irn,
    reverseCharge, cancelled, lines, ...totals, roundOff, total, financialYear: fiscalYear(date) };
}

export function normalizeMovement(raw: any, today: string) {
  const kind = str(raw?.kind, 10, 'payment type', true);
  insist(kind === 'receipt' || kind === 'refund', 'Choose receipt or refund.');
  const date = recordDate(raw.date, today);
  const method = str(raw.method, 16, 'payment method', true);
  insist(['cash', 'upi', 'card', 'bank', 'cheque', 'marketplace', 'other'].includes(method), 'Choose a payment method.');
  const value = amount(raw.amount, 'payment amount');
  insist(value > 0, 'Payment amount must be greater than zero.');
  const reference = str(raw.reference, 100, 'payment reference', method !== 'cash');
  const key = str(raw.key, 36, 'payment entry identifier', true);
  insist(/^[0-9a-f-]{36}$/.test(key), 'Refresh the payment form and try again.');
  const reason = str(raw.reason, 300, 'refund reason', kind === 'refund');
  return { key, kind, date, month: date.slice(0, 7), method, reference, reason, amount: value };
}
