import { escapeHtml, showConfirm } from '/js/utils.js';
import { buildMenu, renderPage, slugify } from '/shared/restaurant-site.js';
import { publicationUrl, publicRestaurantStore, validPublicSlug, validOutletKey, PUBLICATION_ROOT } from '/shared/restaurant-publication.js';

export async function render(bid, oid) {
    const main = document.getElementById('app-main');
    if (!validOutletKey(bid) || !validOutletKey(oid)) {
        main.textContent = 'Restaurant not found.';
        return;
    }
    main.innerHTML = `<p><a href="#profile/${bid}/${oid}">Back to restaurant</a></p>
        <section class="glass-card"><h1>Restaurant website</h1>
        <p>The website setting does not change menu ordering, POS, QR codes, or outlet operations.</p>
        <p role="status" aria-live="polite" id="publication-status">Checking publication access…</p>
        <div id="publication-actions"></div>
        <iframe id="publication-preview" sandbox title="Private restaurant website preview" referrerpolicy="no-referrer"
          hidden style="display:block;width:100%;height:60vh;border:1px solid currentColor"></iframe></section>`;
    const feedback = document.getElementById('publication-status');
    const actions = document.getElementById('publication-actions');
    const frame = document.getElementById('publication-preview');
    frame.style.display = 'none';
    const db = firebase.database();
    const user = firebase.auth().currentUser;
    const read = async (ref) => (await ref.once('value')).val();
    try {
        if (!user) throw Error('sign-in-required');
        const [token, operator] = await Promise.all([
            user.getIdTokenResult(), read(db.ref('admins/' + user.uid)),
        ]);
        const consoleSuper = token.claims?.isSuper === true || operator?.isSuper === true;
        const publisher = token.claims?.canPublishOutletSite === true || operator?.isSupreme === true;
        if (!consoleSuper || !publisher) {
            feedback.textContent = 'Only a Supreme website publisher can activate or deactivate this page.';
            return;
        }
        const base = 'businesses/' + bid + '/outlets/' + oid;
        // Supreme Admin loads the Firebase compat SDK, which exposes query methods on references.
        const publications = db.ref(PUBLICATION_ROOT);
        const [idx, store, categories, dishes, records] = await Promise.all([
            read(db.ref('outletIndex/' + oid)), read(db.ref(base + '/settings/Store')),
            read(db.ref(base + '/categories')), read(db.ref(base + '/dishes')),
            read(publications.orderByChild('oid').equalTo(oid)),
        ]);
        if (idx?.bid !== bid || !store || typeof idx.name !== 'string') {
            feedback.textContent = 'The selected outlet does not have a matching store record.';
            return;
        }
        const previous = Object.entries(records || {}).filter(([, rec]) => rec?.bid === bid);
        if (previous.length > 1) {
            feedback.textContent = 'Publication has conflicting records. Resolve them before making changes.';
            return;
        }
        const [slug, existing] = previous[0] || [slugify(idx.name), null];
        if (!validPublicSlug(slug)) {
            feedback.textContent = 'The registered outlet name needs a usable website address.';
            return;
        }
        const link = publicationUrl(slug);
        const safeStore = publicRestaurantStore(store);
        const ready = !!String(safeStore.storeName || idx.name).trim() &&
            !!String(safeStore.address || '').trim() &&
            String(safeStore.whatsappNumber || '').replace(/\D/g, '').length >= 10 &&
            !!safeStore.shopOpenTime && !!safeStore.shopCloseTime;
        actions.innerHTML = `<p><strong>Address:</strong> <a href="${escapeHtml(link)}" target="_blank" rel="noopener">${escapeHtml(link)}</a></p>
          <p>Before publishing, verify the store name, address, contact number, hours, and the menu. Store and menu edits made while the page is active are reflected automatically.</p>
          <button type="button" class="btn btn-ghost" id="website-preview-btn">Private preview</button>
          <button type="button" class="btn btn-primary" id="website-publish-btn"></button>`;
        let active = existing?.active === true;
        const btn = document.getElementById('website-publish-btn');
        const renderState = (message = '') => {
            btn.textContent = active ? 'Deactivate website' : 'Activate website';
            btn.disabled = !active && (!ready || idx.disabled === true);
            feedback.textContent = message || (active ? 'Active. Changes to saved store and menu details are public.'
                : idx.disabled === true ? 'Inactive. This outlet is disabled.'
                : ready ? 'Inactive. Customers cannot open this page.'
                : 'Inactive. Add the store address, business WhatsApp number, and opening and closing times in Restaurant Admin.');
        };
        renderState();
        document.getElementById('website-preview-btn').addEventListener('click', () => {
            frame.srcdoc = renderPage({ bid, oid, name: idx.name }, safeStore, buildMenu(categories, dishes), slug, { restaurantWebsite: true, privatePreview: true, canonicalUrl: link });
            frame.hidden = false;
            frame.style.display = 'block';
        });
        btn.addEventListener('click', async () => {
            if (btn.disabled) return;
            const next = !active;
            btn.disabled = true;
            try {
                if (!await showConfirm({
                    title: next ? 'Activate restaurant website?' : 'Deactivate restaurant website?',
                    body: next ? 'Your saved public store details and menu will be visible to anyone with the link.' :
                        'The public link will stop serving this page. Ordering and outlet operations are unchanged.',
                    confirmLabel: next ? 'Activate website' : 'Deactivate website',
                    danger: !next,
                })) { renderState(); return; }
                const target = db.ref(PUBLICATION_ROOT + '/' + slug);
                const seed = await read(target);
                // RTDB may present a cold null first even when a row exists.
                const result = await target.transaction((row) => {
                    const current = row || seed;
                    if (current && (current.bid !== bid || current.oid !== oid || current.active !== active)) return;
                    if (!current && !next) return;
                    return { bid, oid, active: next, updatedBy: user.uid, updatedAt: firebase.database.ServerValue.TIMESTAMP };
                });
                if (!result.committed) {
                    renderState('The address is already reserved or status changed. Reload this panel before trying again.');
                    return;
                }
                active = next;
                renderState(active ? 'Active. Verify the public page using its address.' : 'Inactive. The public page no longer accepts new requests.');
            } catch {
                renderState('The website status was not changed. Check your access and try again.');
            }
        });
    } catch {
        feedback.textContent = 'Publication settings could not be loaded. No changes were made.';
    }
}
