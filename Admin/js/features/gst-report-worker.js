import { buildGstRegisters, gstPrintLimit, registerTitles } from '../../shared/gst-register.js';
import { autoWidths, guardSpreadsheetCell, toCsvMatrix } from '../../shared/report-export.js';

const PAGE_SIZE = 40;
const REPORT_VOLUME = 200000;
const DAY = 86400000;
let book;

async function readPage(endpoint, token, period, part, cursor, asOf) {
    const url = new URL(`${endpoint}/register-page`);
    url.search = new URLSearchParams({ ...period, part, ...cursor, ...(asOf == null ? {} : { asOf }) });
    const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store', signal: AbortSignal.timeout(45000) });
    const data = await response.json().catch(() => null);
    if (!response.ok || !Array.isArray(data?.rows)) throw new Error(data?.error || 'Could not read the selected period. Apply it again to retry.');
    return data;
}

async function load({ endpoint, token, period, states }) {
    const first = await readPage(endpoint, token, period, 'documents');
    const progress = { documents: 0, payments: 0 };
    const start = Date.parse(period.from);
    const days = (Date.parse(period.to) - start) / DAY + 1;
    let volume = 0;
    let records = 0;
    let characters = 0;
    async function read(part, initial) {
        const result = [];
        let page = initial || await readPage(endpoint, token, period, part, null, first.asOf);
        for (;;) {
            for (const row of page.rows) {
                volume += part === 'documents' ? 4 + (row.lines?.length || 0) : 1;
                characters += JSON.stringify(row).length;
                if (volume > REPORT_VOLUME || characters > 48000000) {
                    throw new Error('This period has too many records for one workbook. Choose a shorter date range.');
                }
                result.push(row);
            }
            records += page.rows.length;
            progress[part] = page.next ? (Date.parse(page.next.date) - start) / DAY : days;
            postMessage({ type: 'progress', percent: Math.min(99, Math.floor((progress.documents + progress.payments) / (days * 2) * 100)), records });
            if (!page.next) return result;
            page = await readPage(endpoint, token, period, part, page.next, first.asOf);
        }
    }
    const [documents, payments] = await Promise.all([read('documents', first), read('payments')]);
    documents.sort((a, b) => a.date.localeCompare(b.date) || a.number.localeCompare(b.number));
    book = { period, documents, sheets: buildGstRegisters({ documents, payments }, states) };
    postMessage({ type: 'ready' });
}

async function workbook(sheets) {
    if (!globalThis.ExcelJS) await import('https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js');
    if (!globalThis.ExcelJS) throw new Error('Excel could not be loaded. Try again or download CSV.');
    const excel = new globalThis.ExcelJS.Workbook();
    for (const [key, sheet] of Object.entries(sheets)) {
        const ws = excel.addWorksheet(registerTitles[key].slice(0, 31).replaceAll('/', '-'));
        ws.addRow(sheet.columns).eachCell(cell => {
            cell.font = { bold: true, color: { argb: 'FF1D3045' } };
            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE9EEF4' } };
        });
        for (const row of sheet.rows) ws.addRow(row.map(guardSpreadsheetCell));
        autoWidths(sheet.columns, sheet.rows).forEach((width, index) => {
            const column = ws.getColumn(index + 1);
            column.width = width;
            if (sheet.colTypes[index] === 'money') column.numFmt = '#,##0.00';
        });
        ws.views = [{ state: 'frozen', ySplit: 1 }];
        ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: sheet.columns.length } };
    }
    return new Blob([await excel.xlsx.writeBuffer()], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

self.onmessage = async ({ data }) => {
    const { type, key, id, format } = data;
    try {
        if (type === 'load') { await load(data); return; }
        const { sheets, period, documents } = book;
        const sheet = sheets[key];
        const total = sheet.rows.length;
        const page = Math.max(1, Math.min(data.page || 1, Math.ceil(total / PAGE_SIZE)));
        const start = (page - 1) * PAGE_SIZE;
        const end = Math.min(total, start + PAGE_SIZE);
        if (type === 'page') {
            postMessage({ type, id, key, total, page, start, end, size: PAGE_SIZE, sheet: { ...sheet, rows: sheet.rows.slice(start, end) },
                documents: key === 'sales' ? documents.slice(start, end) : [] });
        } else if (format === 'pdf') {
            const paged = total > gstPrintLimit;
            postMessage({ type: 'print', key, paged, page, sheet: paged ? { ...sheet, rows: sheet.rows.slice(start, end) } : sheet });
        } else {
            const blob = format === 'xlsx' ? await workbook(sheets)
                : new Blob(['\uFEFF', toCsvMatrix(sheet.columns, sheet.rows)], { type: 'text/csv;charset=utf-8' });
            const name = format === 'xlsx' ? 'gst-records' : `gst-${key}`;
            postMessage({ type: 'file', blob, name: `${name}_${period.from}_${period.to}.${format}` });
        }
    } catch (error) {
        postMessage({ type: type === 'load' ? 'load-error' : 'action-error', message: error.message });
    }
};
