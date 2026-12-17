// Meta Graph template-create payload — the exact body POST /{waba}/message_templates
// receives. Meta matches `example.body_text` POSITIONALLY to {{1}}, {{2}}, ... so
// a mis-sorted example list is a silent rejection.
//
//   node tests/wa-graph-create-template.check.cjs

const assert = require('node:assert/strict');
const path = require('node:path');

const GRAPH_FILE = path.join(__dirname, '..', 'bot-control-api', 'whatsapp-graph.js');
process.env.META_SYSTEM_USER_TOKEN = process.env.META_SYSTEM_USER_TOKEN || 'TEST_TOKEN';
const waGraph = require(GRAPH_FILE);

let checks = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); checks++; };

/** Capture the outgoing Graph request instead of calling Meta. */
async function capture(fn) {
  const real = global.fetch;
  let seen = null;
  global.fetch = async (url, opts) => {
    seen = { url, opts, body: opts && opts.body ? JSON.parse(opts.body) : null };
    return {
      ok: true,
      status: 200,
      json: async () => ({ id: '1', status: 'PENDING' }),
    };
  };
  try { await fn(); } finally { global.fetch = real; }
  return seen;
}

(async () => {

// ── 1. the numeric sort ─────────────────────────────────────────────────────
// 12 variables: a lexicographic sort would put {{10}}, {{11}}, {{12}} between
// {{1}} and {{2}} and Meta would reject the example text.
{
  const variables = {};
  for (let i = 1; i <= 12; i++) variables[`{{${i}}}`] = `v${i}`;
  const seen = await capture(() => waGraph.createTemplate('WABA1', {
    name: 'many_vars', category: 'UTILITY', language: 'en',
    body: '{{1}} {{2}} {{3}} {{4}} {{5}} {{6}} {{7}} {{8}} {{9}} {{10}} {{11}} {{12}}',
    variables,
  }));
  const body = seen.body.components[0].example.body_text;
  assert.equal(Array.isArray(body[0]), true, 'body_text is an array of arrays');
  assert.deepEqual(body[0], Array.from({ length: 12 }, (_, i) => `v${i + 1}`));
  ok(true, '12 variables keep their numeric order in example.body_text');
  checks++;
}

// ── 2. known labels become sample values ────────────────────────────────────
{
  const seen = await capture(() => waGraph.createTemplate('WABA1', {
    name: 'labels', category: 'UTILITY', language: 'en',
    body: 'Hi {{1}}, order {{2}} at {{3}}',
    variables: { '{{1}}': 'Customer name', '{{2}}': 'Order number', '{{3}}': 'Restaurant name' },
  }));
  assert.deepEqual(seen.body.components[0].example.body_text[0], ['Priya', 'PZ-1234', 'My Restaurant']);
  ok(true, 'the library labels map to sample values');
  checks++;
}

// ── 3. an unknown value is literal example text ─────────────────────────────
{
  const seen = await capture(() => waGraph.createTemplate('WABA1', {
    name: 'literal', category: 'UTILITY', language: 'en',
    body: 'Hi {{1}}',
    variables: { '{{1}}': 'Priya' },
  }));
  assert.deepEqual(seen.body.components[0].example.body_text[0], ['Priya']);
  ok(true, 'a literal example value passes through unchanged');
  checks++;
}

// ── 4. no variables -> no example block ─────────────────────────────────────
{
  const seen = await capture(() => waGraph.createTemplate('WABA1', {
    name: 'plain', category: 'MARKETING', language: 'en', body: 'Hello there',
  }));
  assert.equal(seen.body.components[0].example, undefined, 'no example for a variable-free body');
  assert.equal(seen.body.components[0].text, 'Hello there');
  assert.equal(seen.body.category, 'MARKETING');
  assert.equal(seen.body.name, 'plain');
  ok(true, 'a variable-free body sends no example block');
  checks++;
}

// ── 5. the request shape itself ─────────────────────────────────────────────
{
  const seen = await capture(() => waGraph.createTemplate('WABA1', {
    name: 'shape', category: 'UTILITY', language: 'en', body: 'Body text',
  }));
  assert.match(seen.url, /\/WABA1\/message_templates$/);
  assert.equal(seen.opts.method, 'POST');
  assert.deepEqual(Object.keys(seen.body).sort(), ['category', 'components', 'language', 'name']);
  ok(true, 'POST {waba}/message_templates with name/category/language/components');
  checks++;
}

console.log(`wa-graph-create-template: ${checks} checks passed`);
})().catch((err) => { console.error(err); process.exit(1); });
