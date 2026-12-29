import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import { chromium } from 'playwright';

const mime = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript' };
const invoice = { id: 'fixture', number: 'POS/001', date: '2025-04-29', kind: 'tax-invoice', financialYear: '2025-26',
    supplier: { name: 'Fixture Restaurant', gstin: '10AAAAA0000A1ZX', state: '10', address: 'Fixture address' }, customer: {}, pos: '10',
    gross: 20000, discount: 0, taxable: 20000, cgst: 500, sgst: 500, igst: 0, cess: 0, roundOff: 0, total: 21000, lines: [] };
const march = Array.from({ length: 42 }, (_, i) => ({ ...invoice, id: `march-${i}`, number: `MAR/${String(i + 1).padStart(3, '0')}`, date: '2025-03-31' }));
let saved;
const server = http.createServer(async (request, response) => {
    const { pathname: name, searchParams } = new URL(request.url, 'http://localhost');
    if (name.startsWith('/__gst/')) {
        const route = name.split('/').at(-1);
        let data;
        if (route === 'setup') data = { supplier: { name: 'Fixture Restaurant', gstin: '10AAAAA0000A1ZX' }, states: { 10: 'Bihar' }, today: '2025-04-30' };
        else if (route === 'register-page') {
            const start = searchParams.get('from');
            const end = searchParams.get('to');
            const documents = searchParams.get('part') === 'documents';
            const laterPage = searchParams.has('after');
            const includesMarch = start <= '2025-03-31' && end >= '2025-03-31';
            const includesApril = start <= invoice.date && end >= invoice.date;
            const all = documents ? [...(includesMarch ? march : []), ...(includesApril ? [invoice] : [])] : includesApril ? [{ key: 'test', documentId: 'march-0',
                date: '2025-04-01', invoiceDate: '2025-03-31', invoiceNumber: 'MAR/001', kind: 'receipt', method: 'upi', amount: 21000 }] : [];
            const next = all.length > 40 && !laterPage ? { date: '2025-03-31', after: 'fixture' } : null;
            data = { rows: laterPage ? all.slice(40) : all.slice(0, 40), next, asOf: 10 };
        } else if (request.method === 'POST') {
            const body = [];
            for await (const chunk of request) body.push(chunk);
            saved = JSON.parse(Buffer.concat(body));
            data = { number: saved.number };
        }
        response.setHeader('Content-Type', 'application/json');
        response.end(JSON.stringify(data || {}));
        return;
    }
    const file = name.startsWith('/shared/') ? `.${name}` : `Admin${name}`;
    try {
        const body = await fs.readFile(file);
        response.setHeader('Content-Type', mime[path.extname(file)] || 'application/octet-stream');
        response.end(name === '/js/features/gst-records.js'
            ? body.toString().replace('https://us-central1-foodhubbie-10.cloudfunctions.net/gstRecords', `${new URL(request.url, `http://${request.headers.host}`).origin}/__gst`)
            : body);
    } catch { response.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch();
try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, acceptDownloads: true });
    const errors = [];
    page.on('pageerror', err => errors.push(err.message));
    await page.route('https://www.gstatic.com/firebasejs/**', route => route.fulfill({
        contentType: 'text/javascript', headers: { 'Access-Control-Allow-Origin': '*' },
        body: route.request().url().endsWith('firebase-app.js')
            ? 'export function getApps(){return []} export function initializeApp(){return {name:"[DEFAULT]"}}'
            : 'export function getAuth(){return {}} export function onAuthStateChanged(a, cb){cb({getIdToken: async()=>"fixture"})}',
    }));
    await page.goto(`http://127.0.0.1:${server.address().port}/gst-records.html`);
    await page.getByRole('row', { name: /POS\/001/ }).waitFor();
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    await page.getByRole('button', { name: 'Record document', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Record an issued document' });
    await dialog.getByLabel('Issued number').fill('POS/002');
    await dialog.getByLabel('Description').fill('Restaurant service');
    await dialog.getByLabel('HSN / SAC').fill('996331');
    await dialog.getByLabel('GST rate (%)', { exact: true }).fill('5');
    await dialog.getByLabel('Value before discount (₹)').fill('200');
    await dialog.getByLabel('CGST (₹)', { exact: true }).fill('5');
    await dialog.getByLabel('SGST / UTGST (₹)', { exact: true }).fill('5');
    await dialog.getByLabel('Issued total (₹)').fill('210');
    await dialog.getByRole('button', { name: 'Save document record' }).click();
    await page.getByText('Recorded POS/002.', { exact: true }).waitFor();
    assert.equal(saved.lines[0].code, '996331');
    await page.getByRole('row', { name: /POS\/001/ }).waitFor();
    await page.getByRole('button', { name: 'View', exact: true }).click();
    await page.getByText('Register copy of the recorded document.').waitFor();
    await page.getByRole('dialog', { name: 'Document record' }).getByRole('button', { name: 'Close', exact: true }).click();
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download CSV' }).click()]);
    assert.equal(download.suggestedFilename(), 'gst-sales_2025-04-01_2025-04-30.csv');
    const csv = await fs.readFile(await download.path(), 'utf8');
    assert.match(csv, /POS\/001/);
    assert.match(csv, /CGST,SGST \/ UTGST,IGST,Cess/);
    await page.getByLabel('Period', { exact: true }).selectOption('last-quarter');
    assert.equal(await page.getByLabel('From', { exact: true }).inputValue(), '2025-01-01');
    assert.equal(await page.getByLabel('To', { exact: true }).inputValue(), '2025-03-31');
    await page.getByLabel('Period', { exact: true }).selectOption('last-year');
    assert.equal(await page.getByLabel('From', { exact: true }).inputValue(), '2024-04-01');
    assert.equal(await page.getByLabel('To', { exact: true }).inputValue(), '2025-03-31');
    await page.getByLabel('From', { exact: true }).fill('2025-01-01');
    await page.getByLabel('To', { exact: true }).fill('2025-04-30');
    await page.getByRole('button', { name: 'Apply period' }).click();
    await page.getByText('Page 1 of 2').waitFor();
    assert.equal(await page.locator('#gst-table tbody tr').count(), 40);
    await page.getByRole('button', { name: 'Next' }).click();
    await page.getByText('Page 2 of 2').waitFor();
    assert.equal(await page.locator('#gst-table tbody tr').count(), 3);
    const [longDownload] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download CSV' }).click()]);
    const fullCsv = await fs.readFile(await longDownload.path(), 'utf8');
    assert.match(fullCsv, /MAR\/001/);
    assert.match(fullCsv, /MAR\/042/);
    assert.equal(fullCsv.split('\r\n').length, 44);
    await page.getByLabel('Register', { exact: true }).selectOption('reconciliation');
    const paid = page.getByRole('row', { name: /MAR\/001/ });
    await paid.waitFor();
    assert.equal(await paid.locator('td').last().textContent(), '0.00');
    assert.deepEqual(errors, []);
    console.log('GST Records mobile form, saved document detail, numeric CSV and no viewport overflow passed.');
} finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
}
