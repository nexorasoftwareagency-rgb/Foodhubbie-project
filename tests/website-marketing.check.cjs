const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const website = path.join(__dirname, '../website');
const read = (file) => fs.readFileSync(path.join(website, file), 'utf8');
const homepage = read('index.html');
const pricing = read('pricing.html');
const calculator = read('pricing-preview.html');

assert.match(homepage, /FoodHubbie at a glance/);
assert.match(read('shared.css'), /--sage-tint:#eff6f0/);
for (const route of ['features', 'customer-app', 'staff-access']) {
    assert(homepage.includes('href="/' + route + '"'), 'Missing link to ' + route);
    assert.match(read(route + '.html'), /<h1\b/);
}
assert.match(pricing, /href="\/pricing-preview"/);
assert.equal((pricing.split('id="plans"')[1].split('</section>')[0].match(/href="\/signup"/g)||[]).length,1);
assert.match(pricing, /<summary>Compare all features and add-ons<\/summary>/);
assert.match(pricing, /verified item subtotal after discounts/);
assert.match(pricing, /Existing outlets keep their agreed rates/);

const fields = {
    qr: { valueAsNumber: 10000, validity: { valid: true } },
    app: { valueAsNumber: 20000, validity: { valid: true } },
    wa: { valueAsNumber: 40000, validity: { valid: true } },
    pos: { checked: true },
    total: {},
    parts: {},
    calc: { addEventListener() {} },
};
const script = calculator.match(/<script>([\s\S]+?)<\/script>/)[1];
vm.runInNewContext(script, { document: { getElementById: (id) => fields[id] }, Intl });
assert.match(fields.total.textContent, /₹1,600\.00/);
console.log('FoodHubbie marketing routes, activated-rate copy and calculator verified.');
