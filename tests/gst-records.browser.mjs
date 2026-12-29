import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import { chromium } from 'playwright';

const mime = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript' };
const server = http.createServer(async (request, response) => {
    const name = new URL(request.url, 'http://localhost').pathname;
    const file = name.startsWith('/shared/') ? `.${name}` : `Admin${name}`;
    try {
        const body = await fs.readFile(file);
        response.setHeader('Content-Type', mime[path.extname(file)] || 'application/octet-stream');
        response.end(body);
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
    let saved;
    await page.route('https://us-central1-foodhubbie-10.cloudfunctions.net/gstRecords/**', async route => {
        const request = route.request();
        const routeName = new URL(request.url()).pathname.split('/').at(-1);
        const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization,content-type' };
        if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
        if (request.method() === 'POST') saved = request.postDataJSON();
        const data = routeName === 'setup' ? { supplier: { name: 'Fixture Restaurant', gstin: '10AAAAA0000A1ZX' }, states: { 10: 'Bihar' }, today: '2025-04-30' }
            : routeName === 'register' ? { documents: [{ id: 'fixture', number: 'POS/001', date: '2025-04-29', kind: 'tax-invoice', financialYear: '2025-26',
                supplier: { name: 'Fixture Restaurant', gstin: '10AAAAA0000A1ZX', state: '10', address: 'Fixture address' }, customer: {}, pos: '10',
                gross: 20000, discount: 0, taxable: 20000, cgst: 500, sgst: 500, igst: 0, cess: 0, roundOff: 0, total: 21000, lines: [] }], payments: [] }
                : { number: saved?.number || 'POS/001' };
        return route.fulfill({ json: data, headers });
    });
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
    assert.deepEqual(errors, []);
    console.log('GST Records mobile form, saved document detail, numeric CSV and no viewport overflow passed.');
} finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
}
