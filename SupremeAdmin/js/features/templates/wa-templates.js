/**
 * WhatsApp template library rendering
 * Message-template library lives at appTemplates/whatsappTemplates/templates
 * (seeded by tools/seed-templates.cjs). Render the list once per profile
 * visit; each row has an Install button that POSTs to the Bot Control API
 * to create the template on the outlet's WABA. Marked ⬅ if it already exists
 * on the WABA (matched by name).
 *
 * Install is only a FIRST install: every library entry is already installed on
 * the platform's own WABA, so the button has nothing left to do there. The
 * panel therefore also carries a CREATE form (custom name, category, language,
 * body + one example value per variable) - that is the path that actually
 * creates a template on a tenant's WABA, and the one the Meta App Review
 * screencast shows.
 */

import { escapeHtml, showToast } from '/js/utils.js';
import { isReadOnly } from '/js/data-store.js';
import { registerAction } from '/js/main.js';
import {
  TEMPLATE_CATEGORIES, TEMPLATE_LANGUAGES,
  templatePlaceholders, validateTemplateDraft, buildTemplatePayload,
} from './wa-template-rules.js';

export let waTemplatesLoadedFor = null;
export let waTemplatesHtml = null;
export let waLibrary = {};

// The profile re-renders on EVERY store tick and each re-render REPLACES the
// panel's DOM node. A load that started on the old node therefore lands in a
// detached element and the panel stays on "Loading template library…" for
// ever (production saw exactly that: the list never appeared). So:
//   - the result is written to the node that is on screen AT WRITE TIME, and
//   - the in-flight promise is kept, so a re-render that happens while the
//     fetch is out re-applies the result when it lands.
let waTemplatesLoading = null;
// A monotonic token: a load that is superseded (the owner switched outlet, or
// the create form forced a reload) must not overwrite the newer list.
let waTemplatesGeneration = 0;

// The Bot Control API lives behind a rotating Cloudflare Quick Tunnel; the URL is
// resolved at boot in firebase-config.js (window.TUNNEL_URL / window.TUNNEL_READY).
// This used to be a hardcoded `https://bot-control-api.foodhubbie.com`, a host that
// does not resolve — so the templates panel always failed with ERR_NAME_NOT_RESOLVED.

export async function loadWaTemplates(bid, oid) {
  const key = `${bid}/${oid}`;
  if (!document.getElementById('wa-templates-content')) return;
  if (waTemplatesLoadedFor === key) {
    // Re-render tick already loaded this outlet's templates — re-inject the
    // cached HTML instead of refetching (a fetch could also 501 without a
    // META_SYSTEM_USER_TOKEN, and flipping between states on every 30s tick
    // is flickery).
    if (waTemplatesHtml) {
      const cur = document.getElementById('wa-templates-content');
      if (cur) cur.innerHTML = waTemplatesHtml;
    } else if (waTemplatesLoading) {
      // The first load for this outlet is still out and the panel was
      // replaced under it. Re-apply the result when it lands, or the list
      // never appears (it stayed on "Loading template library…").
      const gen = waTemplatesGeneration;
      waTemplatesLoading.then(() => {
        if (gen !== waTemplatesGeneration) return;
        const cur = document.getElementById('wa-templates-content');
        if (cur && waTemplatesHtml) cur.innerHTML = waTemplatesHtml;
      });
    }
    renderCreateForm(bid, oid);
    return;
  }
  waTemplatesLoadedFor = key;
  waTemplatesHtml = null; // the previous outlet's list must not show under this one
  const gen = ++waTemplatesGeneration;
  waTemplatesLoading = (async () => {
    try {
      const snap = await firebase.database().ref('appTemplates/whatsappTemplates/templates').once('value');
      const library = snap.val() || {};
      const token = await firebase.auth().currentUser.getIdToken();
      if (window.TUNNEL_READY) await window.TUNNEL_READY;
      const res = await fetch(`${window.WHATSAPP_API_URL || window.TUNNEL_URL}/api/whatsapp/templates/${bid}/${oid}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const existing = new Set();
      let html;
      if (res.status === 501) {
        html = 'Connect the Meta System User Token on the server to manage templates.';
      } else {
        if (res.ok) {
          const { templates } = await res.json();
          (templates || []).forEach((t) => existing.add(t.name));
        }
        const rows = Object.entries(library).map(([key, tpl]) => {
          const installed = existing.has(tpl.name);
          return `
            <div style="display:flex;justify-content:space-between;align-items:center;padding:8px 0;border-bottom:1px solid var(--border,#2a2f3a)">
              <div style="cursor:pointer" data-action="view-wa-template" data-key="${escapeHtml(key)}" title="View template details">
                <div style="color:var(--text-primary)"><span class="mono">${escapeHtml(tpl.name)}</span> <span style="font-size:11px;color:var(--text-secondary)">(${escapeHtml(tpl.category)} · ${escapeHtml(tpl.language)})</span></div>
                <div style="font-size:12px;color:var(--text-secondary);margin-top:2px">${escapeHtml(tpl.body)}</div>
              </div>
              ${installed
                ? `<span style="font-size:12px;color:var(--success,#22c55e)">Installed</span>`
                : `<button class="btn btn-ghost btn-sm" data-action="install-wa-template" data-key="${escapeHtml(key)}" data-name="${escapeHtml(tpl.name)}" data-category="${escapeHtml(tpl.category)}" data-language="${escapeHtml(tpl.language || 'en')}" data-body="${escapeHtml(tpl.body)}" ${isReadOnly() ? 'disabled' : ''} title="${isReadOnly() ? 'View-only account' : 'Create this template on the outlet\'s WABA'}">Install</button>`}
            </div>`;
        }).join('');
        html = rows || `<div style="color:var(--text-secondary)">No templates in the library yet — seed with tools/seed-templates.cjs.</div>`;
      }
      if (gen !== waTemplatesGeneration) return; // superseded by a newer load
      waLibrary = library;
      waTemplatesHtml = html;
      const cur = document.getElementById('wa-templates-content');
      if (cur) cur.innerHTML = html;
      renderCreateForm(bid, oid);
    } catch (err) {
      console.error('load message templates failed', err);
      if (gen !== waTemplatesGeneration) return;
      waTemplatesHtml = `<div style="color:var(--text-secondary)">Could not load the template library.</div>`;
      const cur = document.getElementById('wa-templates-content');
      if (cur) cur.innerHTML = waTemplatesHtml;
    }
  })();
  await waTemplatesLoading;
}

// ── create a template with a custom name ────────────────────────────────────
// Rendered OUTSIDE #wa-templates-content on purpose: that element is replaced
// on every 30 s re-render tick, and a half-typed draft must survive it.

const draft = { name: '', category: 'UTILITY', language: 'en', body: '', samples: {} };

function sampleInputsHtml() {
  const vars = templatePlaceholders(draft.body);
  if (!vars.length) {
    return `<div style="font-size:12px;color:var(--text-secondary);margin-top:6px">
      No variables yet. Put <span class="mono">{{1}}</span> in the body to add one — Meta needs example text for every variable.
    </div>`;
  }
  return vars.map((v) => `
    <div style="margin-top:8px">
      <label style="display:block;font-size:12px;color:var(--text-secondary);margin-bottom:3px">Example text for <span class="mono">${escapeHtml(v)}</span></label>
      <input class="text-input" data-wa-sample="${escapeHtml(v)}" value="${escapeHtml(draft.samples[v] || '')}" placeholder="e.g. RP-031226-14" style="width:100%">
    </div>`).join('');
}

function renderCreateForm(bid, oid) {
  const el = document.getElementById('wa-template-create');
  if (!el) return;
  const ro = isReadOnly();
  el.innerHTML = `
    <div style="border-top:1px solid var(--border,#2a2f3a);margin-top:12px;padding-top:10px">
      <button class="btn btn-ghost btn-sm" data-action="toggle-wa-create-template" ${ro ? 'disabled' : ''}
        title="${ro ? 'View-only account' : 'Create a template with your own name on this outlet\'s WABA'}">Create a template</button>
      <div id="wa-create-form" style="display:none;margin-top:10px">
        <div style="display:grid;grid-template-columns:1fr 140px 120px;gap:8px">
          <div>
            <label style="display:block;font-size:12px;color:var(--text-secondary);margin-bottom:3px">Name</label>
            <input class="text-input" id="wa-create-name" value="${escapeHtml(draft.name)}" placeholder="order_ready_demo" style="width:100%">
          </div>
          <div>
            <label style="display:block;font-size:12px;color:var(--text-secondary);margin-bottom:3px">Category</label>
            <select class="text-input" id="wa-create-category" style="width:100%">
              ${TEMPLATE_CATEGORIES.map((c) => `<option value="${c}"${draft.category === c ? ' selected' : ''}>${c}</option>`).join('')}
            </select>
          </div>
          <div>
            <label style="display:block;font-size:12px;color:var(--text-secondary);margin-bottom:3px">Language</label>
            <select class="text-input" id="wa-create-language" style="width:100%">
              ${TEMPLATE_LANGUAGES.map((l) => `<option value="${l}"${draft.language === l ? ' selected' : ''}>${l}</option>`).join('')}
            </select>
          </div>
        </div>
        <div style="margin-top:8px">
          <label style="display:block;font-size:12px;color:var(--text-secondary);margin-bottom:3px">Body</label>
          <textarea class="text-input" id="wa-create-body" rows="4" placeholder="Hi {{1}}, your order is ready." style="width:100%">${escapeHtml(draft.body)}</textarea>
        </div>
        <div id="wa-create-samples">${sampleInputsHtml()}</div>
        <div id="wa-create-error" style="display:none;margin-top:8px;font-size:12px;color:var(--error,#ef4444)"></div>
        <div style="display:flex;gap:8px;margin-top:10px">
          <button class="btn btn-primary btn-sm" data-action="create-wa-template" data-bid="${escapeHtml(bid)}" data-oid="${escapeHtml(oid)}">Create template</button>
          <button class="btn btn-ghost btn-sm" data-action="toggle-wa-create-template">Cancel</button>
        </div>
        <div style="font-size:11px;color:var(--text-secondary);margin-top:8px">
          Created templates enter PENDING review at Meta and can only be sent once they are APPROVED.
        </div>
      </div>
    </div>`;
  el.dataset.bid = bid;
  el.dataset.oid = oid;
}

/** Re-read the form into the draft and re-render the variable inputs. */
function syncDraftFromForm() {
  const name = document.getElementById('wa-create-name');
  const category = document.getElementById('wa-create-category');
  const language = document.getElementById('wa-create-language');
  const body = document.getElementById('wa-create-body');
  if (name) draft.name = name.value;
  if (category) draft.category = category.value;
  if (language) draft.language = language.value;
  if (body) draft.body = body.value;
  document.querySelectorAll('[data-wa-sample]').forEach((input) => {
    draft.samples[input.dataset.waSample] = input.value;
  });
}

/**
 * POST with a visible in-flight state.
 *
 * A create can take a while: the Cloud Function scales from zero, and Meta
 * validates a template synchronously. A click that looks frozen reads as a
 * broken app (and the first request can even outlive a short-lived socket),
 * so the button says what it is doing and the request is bounded - a timeout
 * reports honestly instead of surfacing a raw network error.
 */
export async function postWithFeedback(btn, url, payload, { timeoutMs = 120000 } = {}) {  const label = btn.dataset.label || btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Creating…';
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${payload.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload.body),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || String(res.status));
    return body;
  } catch (err) {
    if (err.name === 'AbortError') {
      throw new Error('Meta did not answer in time. The template may still have been created — check the list before trying again.');
    }
    throw err;
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
}

export function registerWaTemplateCreate() {
  registerAction('toggle-wa-create-template', () => {
    const form = document.getElementById('wa-create-form');
    if (!form) return;
    syncDraftFromForm();
    const open = form.style.display !== 'none';
    form.style.display = open ? 'none' : 'block';
  });

  registerAction('create-wa-template', async (btn) => {
    const bid = btn.dataset.bid;
    const oid = btn.dataset.oid;
    syncDraftFromForm();
    const { ok, errors, variables } = validateTemplateDraft(draft);
    const errBox = document.getElementById('wa-create-error');
    const show = (msg) => {
      if (!errBox) return;
      errBox.textContent = msg;
      errBox.style.display = msg ? 'block' : 'none';
    };
    if (!ok) {
      const first = Object.values(errors)[0];
      show(first);
      return;
    }
    show('');
    try {
      const token = await firebase.auth().currentUser.getIdToken();
      if (window.TUNNEL_READY) await window.TUNNEL_READY;
      const base = window.WHATSAPP_API_URL || window.TUNNEL_URL;
      const body = await postWithFeedback(
        btn,
        `${base}/api/whatsapp/templates/${bid}/${oid}`,
        { token, body: buildTemplatePayload(draft, variables) },
      );
      showToast(body.alreadyExists
        ? `Template "${body.name}" already exists on this WABA.`
        : `Template "${body.name}" created — pending Meta review.`, 'success');
      draft.name = ''; draft.body = ''; draft.samples = {};
      // Drop the cached panel so the new template is listed.
      waTemplatesLoadedFor = null;
      waTemplatesHtml = null; // no stale list on screen while the fresh one loads
      const el = document.getElementById('wa-template-create');
      if (el) el.innerHTML = '';
      await loadWaTemplates(bid, oid);
    } catch (err) {
      show(`Could not create the template: ${err.message}`);
    }
  });
}

// The body textarea re-renders the variable inputs as the owner types.
export function registerWaTemplateCreateInputs() {
  document.addEventListener('input', (ev) => {
    const t = ev.target;
    if (!t || !t.id) return;
    if (t.id === 'wa-create-body') {
      syncDraftFromForm();
      const box = document.getElementById('wa-create-samples');
      if (box) box.innerHTML = sampleInputsHtml();
    } else if (t.dataset && t.dataset.waSample) {
      draft.samples[t.dataset.waSample] = t.value;
    }
  });
}

// Clicking a template name/body opens a detail panel: all stored fields, the
// real message text with a sample-filled WhatsApp preview, explanation, and
// use cases. Pure render — reads the already-fetched library from state.
export function registerWaTemplateView() {
  registerAction('view-wa-template', (btn) => {
    const tpl = waLibrary[btn.dataset.key];
    if (!tpl) return showToast('Template not found.', 'error');
    const sample = (label) => `<span style="background:rgba(255,255,255,0.08);padding:1px 4px;border-radius:4px">${escapeHtml(label)}</span>`;
    const fill = (body, vars) => (body || '').replace(/\{\{(\d+)\}\}/g, (_, n) => {
      const label = (vars || {})[`{{${n}}}`] || `value ${n}`;
      return sample(label);
    });
    const vars = tpl.variables || {};
    const varRows = Object.entries(vars).map(([k, label]) => `
      <tr>
        <td class="mono" style="padding:4px 8px;color:var(--text-secondary)">${escapeHtml(k)}</td>
        <td style="padding:4px 8px">${escapeHtml(label)}</td>
      </tr>`).join('');
    const root = document.getElementById('modal-root');
    root.innerHTML = `
      <div class="modal open" id="wa-template-modal">
        <div class="modal-content" style="max-width:480px">
          <div class="confirm-title">Template: <span class="mono">${escapeHtml(tpl.name)}</span></div>
          <div class="confirm-body">
            <div style="display:grid;grid-template-columns:auto 1fr;gap:6px 12px;font-size:13px;margin-bottom:14px">
              <span style="color:var(--text-secondary)">Category</span><span>${escapeHtml(tpl.category)}</span>
              <span style="color:var(--text-secondary)">Language</span><span class="mono">${escapeHtml(tpl.language || 'en')}</span>
            </div>

            <div style="font-size:12px;color:var(--text-secondary);margin-bottom:6px">What it says</div>
            <div style="background:var(--surface,#1b1f27);border:1px solid var(--border,#2a2f3a);border-radius:8px;padding:10px;font-size:13px;line-height:1.5;margin-bottom:6px">${escapeHtml(tpl.body)}</div>
            <div style="font-size:12px;color:var(--text-secondary);margin-bottom:6px">Preview (with sample values)</div>
            <div style="background:#e5ddd5;border-radius:10px;padding:10px 12px;font-size:14px;line-height:1.5;color:#111;max-width:320px">${fill(tpl.body, vars)}</div>

            ${varRows ? `
              <div style="font-size:12px;color:var(--text-secondary);margin:14px 0 6px">Variables</div>
              <table style="border-collapse:collapse;width:100%;font-size:12px"><tbody>${varRows}</tbody></table>` : ''}

          ${tpl.explanation ? `<div style="font-size:12px;color:var(--text-secondary);margin:14px 0 6px">What it's for</div><div style="font-size:13px;line-height:1.5">${escapeHtml(tpl.explanation)}</div>` : ''}
          ${tpl.useCase ? `<div style="font-size:12px;color:var(--text-secondary);margin:14px 0 6px">When to send it</div><div style="font-size:13px;line-height:1.5">${escapeHtml(tpl.useCase)}</div>` : ''}
        </div>
        <div class="confirm-actions">
          <button class="btn btn-ghost" id="wa-template-close">Close</button>
        </div>
      </div>
      </div>`;
    document.getElementById('wa-template-close').addEventListener('click', () => {
      const modal = document.getElementById('wa-template-modal');
      if (!modal) return;
      modal.classList.remove('open');
      setTimeout(() => { document.getElementById('modal-root').innerHTML = ''; }, 180);
    });
  });
}

