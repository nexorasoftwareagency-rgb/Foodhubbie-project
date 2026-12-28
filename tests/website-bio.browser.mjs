import assert from 'node:assert/strict';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { chromium } from 'playwright';

const website = resolve('website');
const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.webp': 'image/webp', '.png': 'image/png' };
const server = createServer(async (request, response) => {
    const pathname = new URL(request.url, 'http://localhost').pathname;
    const relative = pathname === '/bio' ? 'bio.html' : pathname.slice(1);
    const asset = resolve(website, relative);
    if (!asset.startsWith(website + sep) || !types[extname(asset)] ||
        !(await stat(asset).catch(() => null))?.isFile()) {
        response.writeHead(404).end();
        return;
    }
    response.writeHead(200, { 'Content-Type': types[extname(asset)] });
    createReadStream(asset).pipe(response);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

let browser;
try {
    browser = await chromium.launch();
    for (const width of [320, 390, 768, 1440]) {
        const page = await browser.newPage({ viewport: { width, height: 844 } });
        await page.goto('http://127.0.0.1:' + server.address().port + '/bio');
        assert.equal(await page.getByRole('heading', { level: 1 }).count(), 1);
        assert.equal(await page.locator('.feature').count(), 6);
        assert.equal(await page.getByRole('link', { name: 'Try the live demo', exact: true }).getAttribute('href'),
            'https://app.foodhubbie.in/demo');
        assert.equal(await page.locator('.hero-actions').getByRole('link', { name: 'Start a free trial' }).getAttribute('href'), '/signup');
        assert(await page.locator('.product-preview img').evaluate(image => image.complete && image.naturalWidth > 0));
        assert(await page.evaluate(() => document.documentElement.scrollWidth === innerWidth), 'Horizontal overflow at ' + width + 'px');
        const staff = page.getByText('Staff, reports & multiple outlets', { exact: true });
        await staff.click();
        assert(await page.getByText('Switch between outlets and review activity from one login.').isVisible());
        assert.equal(await page.locator('.mobile-actions').isVisible(), width <= 730);
        assert.equal(await page.getByRole('link', { name: /Roshani Pizza/ }).getAttribute('href'), '/restaurant/roshani-pizza');
        await page.close();
    }
    console.log('FoodHubbie bio page checked at 320, 390, 768, and 1440px.');
} finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
}
