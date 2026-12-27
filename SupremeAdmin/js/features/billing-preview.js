// Synthetic-only billing comparison. No data-store, Firebase, storage, or HTTP.
const fixtures = [
  { name: 'Example Cafe - North', id: 'demo-north', month: '2026-12', pos: true, counter: 1800000, qr: 800000, app: 400000, wa: 600000 },
  { name: 'Example Kitchen - South', id: 'demo-south', month: '2026-12', pos: false, counter: 0, qr: 0, app: 1500000, wa: 2400000 },
  { name: 'Example Counter - Market', id: 'demo-market', month: '2026-12', pos: true, counter: 2400000, qr: 0, app: 0, wa: 0 },
  { name: 'Example Kitchen - East', id: 'demo-east', month: '2026-12', pos: null, counter: 400000, qr: 500000, app: 0, wa: 100000, exception: 'Missing POS enrollment. Confirm whether POS applies before calculating a proposed fee.' },
  { name: 'Example Cafe - West', id: 'demo-west', month: '2026-12', pos: false, counter: 0, qr: 600000, app: 350000, wa: 450000, exception: 'Unresolved order-source mapping. Confirm the channel before calculating a proposed fee.' },
  { name: 'Example Cafe - North', id: 'demo-north', month: '2026-11', pos: true, counter: 1200000, qr: 350000, app: 200000, wa: 400000 },
];
const channels = [
  ['counter', 'Counter POS orders', 100, 0],
  ['qr', 'QR orders', 100, 100],
  ['app', 'Customer App orders', 200, 100],
  ['wa', 'WhatsApp orders', 300, 250],
];
const fixedPos = 30000;
const format = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });
const inr = (paise) => format.format(paise / 100);
const fee = (amount, bps) => Math.floor((amount * bps + 5000) / 10000);
const total = (rows, value) => rows.reduce((sum, row) => sum + value(row), 0);
const moneyDiff = (paise) => `${paise > 0 ? '+' : ''}${inr(paise)}`;
const oldFee = (row) => total(channels, ([k, , old]) => fee(row[k], old));
const newFee = (row) => row.exception ? null : (row.pos ? fixedPos : 0) + total(channels, ([k, , , rate]) => fee(row[k], rate));

function card(row) {
  const old = oldFee(row), next = newFee(row);
  return `<article class="glass-card bp-outlet">
    <div class="bp-outlet-title"><div><h3>${row.name}</h3><span class="panel-sub">${row.id} &middot; ${row.month}</span></div>
      <span class="bp-status ${row.exception ? 'bp-review' : ''}">${row.exception ? 'Needs review' : 'Comparable'}</span></div>
    <dl class="bp-metrics">
      <div><dt>Legacy estimate</dt><dd>${inr(old)}</dd></div>
      <div><dt>Proposed estimate</dt><dd>${next === null ? 'Not calculated' : inr(next)}</dd></div>
      <div><dt>Difference</dt><dd>${next === null ? 'Not comparable' : moneyDiff(next-old)}</dd></div>
      <div><dt>POS enrollment</dt><dd>${row.pos === null ? 'Unknown' : row.pos ? 'Enrolled' : 'Not enrolled'}</dd></div>
    </dl>
    ${row.exception ? `<p class="bp-note">${row.exception}</p>` : ''}
    <details><summary>Channel breakdown <span class="bp-sr-only">for ${row.name} (${row.month})</span></summary>
      <dl class="bp-lines">${channels.map(([k, label, legacy, proposed]) => `<div><dt>${label}<span>Order value ${inr(row[k])}</span></dt><dd>${inr(fee(row[k], legacy))} legacy / ${next === null ? 'not calculated' : inr(fee(row[k], proposed))} proposed</dd></div>`).join('')}
      <div><dt>Monthly POS subscription</dt><dd>${inr(0)} legacy / ${next === null ? 'not calculated' : inr(row.pos ? fixedPos : 0)} proposed</dd></div></dl>
    </details></article>`;
}

export function render() {
  const main = document.getElementById('app-main');
  main.innerHTML = `
    <section class="bp" aria-labelledby="bp-title">
    <div class="panel-header"><div><h1 id="bp-title">Billing Preview</h1><p class="panel-sub">Compare proposed pricing by outlet without changing what anyone pays.</p></div></div>
    <aside class="glass-card accent-edge bp-notice"><strong>Read-only &middot; Sample data</strong><p>These are synthetic examples, not restaurant balances. Nothing here queries live billing, sets pricing, posts a charge, or changes wallet balances.</p></aside>
    <section class="glass-card bp-policy" aria-labelledby="bp-rates"><h2 id="bp-rates">Rates used in this preview</h2>
      <dl class="bp-rate-grid"><div><dt>Counter POS</dt><dd>&#8377;300 / month per enrolled outlet</dd><span>No percentage fee on counter orders</span></div>
        <div><dt>QR</dt><dd>1%</dd></div><div><dt>Customer App</dt><dd>1%</dd></div><div><dt>WhatsApp</dt><dd>2.5%</dd></div></dl>
      <p class="panel-sub">Comparison uses a legacy example: POS and QR 1%, Customer App 2%, WhatsApp 3%. The monthly POS fee is included only on enrolled sample outlets. Tax, refunds, wallet and payment timing are outside this preview. This uses monthly channel totals, not an invoice or a backend reconciliation.</p>
    </section>
    <section aria-labelledby="bp-review-title"><h2 id="bp-review-title">Review sample outlets</h2>
      <div class="bp-filters glass-card">
        <label>Find an outlet <input id="bp-search" class="text-input" type="search" placeholder="Name or sample outlet ID"></label>
        <label>Billing month <select class="text-input" id="bp-month"><option value="2026-12">December 2026</option><option value="2026-11">November 2026</option><option value="all">All sample months</option></select></label>
        <label>Comparison status <select class="text-input" id="bp-status"><option value="all">All statuses</option><option value="review">Needs review</option><option value="ready">Comparable</option></select></label>
        <button type="button" class="btn btn-ghost" id="bp-reset">Reset filters</button>
      </div>
      <p id="bp-count" class="result-count" role="status" aria-live="polite"></p>
      <dl id="bp-summary" class="glass-card bp-metrics"></dl>
      <div id="bp-results" class="bp-results"></div>
    </section>
    <section class="glass-card bp-actions" aria-labelledby="bp-actions-title"><h2 id="bp-actions-title">Rollout controls</h2>
      <p class="panel-sub">Unavailable in preview. Validate server-side estimates, resolve exceptions and approve a rollout before changing pricing. This page cannot apply charges.</p>
      <button type="button" class="btn btn-ghost" disabled>Publish pricing</button>
      <button type="button" class="btn btn-ghost" disabled>Apply charges</button>
    </section></section>`;
  const search = main.querySelector('#bp-search');
  const month = main.querySelector('#bp-month');
  const status = main.querySelector('#bp-status');
  const display = () => {
    const q = search.value.trim().toLowerCase();
    const rows = fixtures.filter((row) => (month.value === 'all' || month.value === row.month) &&
      (status.value === 'all' || status.value === (row.exception ? 'review' : 'ready')) &&
      (row.id.includes(q) || row.name.toLowerCase().includes(q)));
    const comparable = rows.filter((row) => !row.exception);
    const prev = total(comparable, oldFee), next = total(comparable, newFee);
    const outletMonths = new Set(rows.map((row) => `${row.id}/${row.month}`)).size;
    main.querySelector('#bp-count').textContent = `${outletMonths} sample outlet-month${outletMonths === 1 ? '' : 's'}; ${rows.length-comparable.length} need review. Totals exclude exceptions.`;
    main.querySelector('#bp-summary').innerHTML = `<div><dt>Comparable outlet-months</dt><dd>${comparable.length}</dd></div>
      <div><dt>Legacy estimate</dt><dd>${comparable.length ? inr(prev) : 'Not comparable'}</dd></div>
      <div><dt>Proposed estimate</dt><dd>${comparable.length ? inr(next) : 'Not comparable'}</dd></div>
      <div><dt>Difference</dt><dd>${comparable.length ? moneyDiff(next-prev) : 'Not comparable'}</dd></div>`;
    main.querySelector('#bp-results').innerHTML = rows.length ? rows.map(card).join('') :
      '<p class="glass-card table-empty">No sample outlet-months match. Change or reset the filters.</p>';
  };
  const reset = () => { search.value = ''; month.value = '2026-12'; status.value = 'all'; display(); };
  const resetButton = main.querySelector('#bp-reset');
  search.addEventListener('input', display);
  month.addEventListener('change', display);
  status.addEventListener('change', display);
  resetButton.addEventListener('click', reset);
  display();
  return () => {
    search.removeEventListener('input', display);
    month.removeEventListener('change', display);
    status.removeEventListener('change', display);
    resetButton.removeEventListener('click', reset);
  };
}
