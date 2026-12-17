/**
 * WhatsApp message-template draft rules (PURE - no DOM, no fetch, no Firebase).
 *
 * Meta rejects a template when the name, the body, the variable count or the
 * example text is wrong, and a rejection costs a review cycle. These rules run
 * in the browser BEFORE the create call, so the owner gets an inline error
 * instead of a Graph error message.
 *
 * Meta's documented constraints (POST /{waba-id}/message_templates):
 *   name      lowercase letters, numbers and underscores only; max 512 chars;
 *             must not start or end with an underscore
 *   body      1..1024 chars; placeholders are {{1}}, {{2}}, ... sequential
 *   category  UTILITY | MARKETING | AUTHENTICATION
 *   language  a language code, e.g. "en" or "en_US"
 *   examples  every variable needs example text, or the template is rejected
 *
 * The `variables` map is { '{{1}}': 'sample text' } - the Graph wrapper turns
 * each value into the example body_text Meta requires.
 */

export const TEMPLATE_CATEGORIES = ['UTILITY', 'MARKETING', 'AUTHENTICATION'];

/** The Indian restaurant set first; Meta accepts many more codes. */
export const TEMPLATE_LANGUAGES = [
  'en', 'en_US', 'en_GB', 'hi', 'hi_IN', 'mr', 'ta', 'te', 'bn', 'gu', 'kn', 'ml', 'pa',
];

const NAME_RE = /^[a-z0-9_]+$/;
const LANGUAGE_RE = /^[a-z]{2,3}(_[A-Z]{2})?$/;

/** Unique placeholders in the body, in numeric order: ['{{1}}','{{2}}']. */
export function templatePlaceholders(body) {
  const found = new Set();
  const re = /\{\{(\d+)\}\}/g;
  let m;
  while ((m = re.exec(String(body || '')))) found.add(m[1]);
  return [...found]
    .sort((a, b) => Number(a) - Number(b))
    .map((n) => `{{${n}}}`);
}

/**
 * Validate a draft. Returns { ok, errors, variables }.
 * `errors` maps a field name to a human message; `variables` is the
 * { '{{1}}': sample } map the API expects (only when ok).
 */
export function validateTemplateDraft(draft = {}) {
  const errors = {};
  const name = String(draft.name || '').trim();
  const category = String(draft.category || '').trim().toUpperCase();
  const language = String(draft.language || '').trim();
  const body = String(draft.body || '').trim();
  const samples = draft.samples || {};

  if (!name) errors.name = 'Give the template a name.';
  else if (name.length > 512) errors.name = 'The name is longer than 512 characters.';
  else if (!NAME_RE.test(name)) errors.name = 'Use lowercase letters, numbers and underscores only.';
  else if (name.startsWith('_') || name.endsWith('_')) errors.name = 'The name must not start or end with an underscore.';

  if (!TEMPLATE_CATEGORIES.includes(category)) errors.category = 'Choose a category Meta accepts.';
  if (!language) errors.language = 'Choose the language.';
  else if (!LANGUAGE_RE.test(language)) errors.language = 'Use a language code like en or en_IN.';

  if (!body) errors.body = 'Write the message body.';
  else if (body.length > 1024) errors.body = `The body is ${body.length} characters - Meta allows 1024.`;

  const vars = templatePlaceholders(body);
  const nums = vars.map((v) => Number(v.slice(2, -2)));
  if (nums.some((n, i) => n !== i + 1)) {
    errors.body = 'Number the variables 1, 2, 3 ... with no gaps.';
  }

  const variables = {};
  for (const v of vars) {
    const sample = String(samples[v] || '').trim();
    if (!sample) errors[`sample${v}`] = `Give example text for ${v} - Meta rejects a variable without it.`;
    else variables[v] = sample;
  }

  return { ok: Object.keys(errors).length === 0, errors, variables };
}

/** The POST body for POST /api/whatsapp/templates/:bid/:oid. */
export function buildTemplatePayload(draft = {}, variables = {}) {
  return {
    name: String(draft.name || '').trim(),
    category: String(draft.category || '').trim().toUpperCase(),
    language: String(draft.language || '').trim(),
    body: String(draft.body || '').trim(),
    variables,
  };
}
