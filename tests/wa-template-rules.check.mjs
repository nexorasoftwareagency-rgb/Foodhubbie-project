// WhatsApp message-template draft rules — the pure layer that decides whether
// a create call is worth making. Meta rejects a bad draft and a rejection
// costs a review cycle, so the rules run before the request.
//
//   node tests/wa-template-rules.check.mjs
//
// Pure module, no DOM, no fetch - importable straight from the source tree.

import assert from 'node:assert/strict';
import {
  TEMPLATE_CATEGORIES, TEMPLATE_LANGUAGES,
  templatePlaceholders, validateTemplateDraft, buildTemplatePayload,
} from '../SupremeAdmin/js/features/templates/wa-template-rules.js';

let checks = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); checks++; };

// ── placeholders ────────────────────────────────────────────────────────────
assert.deepEqual(templatePlaceholders('Hi {{1}}, order {{2}} is {{1}} ready'), ['{{1}}', '{{2}}']);
assert.deepEqual(templatePlaceholders('no vars here'), []);
assert.deepEqual(templatePlaceholders('{{10}} then {{2}}'), ['{{2}}', '{{10}}']); // numeric order, not lexicographic
checks += 3;

// ── a valid draft ───────────────────────────────────────────────────────────
const good = {
  name: 'review_demo_20261217',
  category: 'UTILITY',
  language: 'en',
  body: 'Hi {{1}}, your order is ready.',
  samples: { '{{1}}': 'Priya' },
};
{
  const r = validateTemplateDraft(good);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.deepEqual(r.variables, { '{{1}}': 'Priya' });
  checks += 2;
}

// ── rejections ──────────────────────────────────────────────────────────────
const bad = [
  [{ ...good, name: '' }, 'name', 'missing name'],
  [{ ...good, name: 'Has Spaces' }, 'name', 'uppercase/space in name'],
  [{ ...good, name: '_leading' }, 'name', 'leading underscore'],
  [{ ...good, name: 'trailing_' }, 'name', 'trailing underscore'],
  [{ ...good, name: 'x'.repeat(513) }, 'name', 'name over 512'],
  [{ ...good, category: 'OTHER' }, 'category', 'unknown category'],
  [{ ...good, language: '' }, 'language', 'missing language'],
  [{ ...good, language: 'ENGLISH' }, 'language', 'bad language code'],
  [{ ...good, body: '' }, 'body', 'missing body'],
  [{ ...good, body: 'x'.repeat(1025) }, 'body', 'body over 1024'],
  [{ ...good, body: 'Hi {{2}}' }, 'body', 'variables not sequential'],
  [{ ...good, samples: {} }, 'sample{{1}}', 'variable without example text'],
  [{ ...good, samples: { '{{1}}': '  ' } }, 'sample{{1}}', 'blank example text'],
];
for (const [draft, field, label] of bad) {
  const r = validateTemplateDraft(draft);
  assert.equal(r.ok, false, `expected a rejection: ${label}`);
  assert.ok(r.errors[field], `expected an error on "${field}" for ${label}, got ${JSON.stringify(r.errors)}`);
  checks += 2;
}

// ── payload ─────────────────────────────────────────────────────────────────
{
  const p = buildTemplatePayload(good, { '{{1}}': 'Priya' });
  assert.deepEqual(p, {
    name: 'review_demo_20261217',
    category: 'UTILITY',
    language: 'en',
    body: 'Hi {{1}}, your order is ready.',
    variables: { '{{1}}': 'Priya' },
  });
  checks++;
}

// ── the category / language lists are the ones Meta accepts ─────────────────
assert.ok(TEMPLATE_CATEGORIES.includes('UTILITY'));
assert.ok(TEMPLATE_CATEGORIES.includes('MARKETING'));
assert.ok(TEMPLATE_CATEGORIES.includes('AUTHENTICATION'));
assert.ok(TEMPLATE_LANGUAGES.includes('en'));
assert.ok(TEMPLATE_LANGUAGES.includes('hi_IN'));
checks += 5;

console.log(`wa-template-rules: ${checks} checks passed`);
