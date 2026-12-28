import { BUSINESS_ID, Outlet, db, equalTo, get, orderByChild, query, ref } from '../firebase.js';
import { buildMenu, restaurantWebsiteTheme, renderPage, slugify } from '../../shared/restaurant-site.js';
import { PUBLICATION_ROOT, publicRestaurantStore, publicationUrl, validOutletKey, validPublicSlug } from '../../shared/restaurant-publication.js';

const fields = {
    storeName: 'settingStoreName', entityName: 'settingEntityName', address: 'settingStoreAddress',
    tagline: 'settingTagline', shopOpenTime: 'settingOpenTime', shopCloseTime: 'settingCloseTime',
    instagram: 'settingInstagram',
    facebook: 'settingFacebook', googleReviewLink: 'settingGoogleReviewLink',
    reviewUrl: 'settingReviewUrl', whatsappNumber: 'settingWhatsappNumber',
    lat: 'settingLat', lng: 'settingLng',
};
let serial = 0;
let loadedScope = '';
let linkRequest = 0;

const currentScope = () => JSON.stringify([BUSINESS_ID(), Outlet.current]);
const editorInputs = () => document.querySelectorAll('[data-website-source]');
const aboutInput = () => document.getElementById('settingWebsiteAbout');
const menuInput = () => document.getElementById('settingWebsiteShowMenu');
const themeInput = () => document.getElementById('settingWebsiteTheme');

export async function loadRestaurantWebsiteLink() {
    const input = document.getElementById('settingRestaurantWebsiteLink');
    const button = document.getElementById('btnCopyRestaurantWebsiteLink');
    const status = document.getElementById('restaurantWebsiteLinkStatus');
    if (!input || !button || !status) return;
    const bid = BUSINESS_ID(), oid = Outlet.current;
    const request = ++linkRequest;
    input.value = '';
    button.disabled = true;
    status.textContent = 'Loading website link.';

    if (button.dataset.wired !== '1') {
        button.dataset.wired = '1';
        button.addEventListener('click', async () => {
            if (button.disabled || !input.value || button.dataset.scope !== currentScope()) return;
            const copying = linkRequest;
            try {
                await navigator.clipboard.writeText(input.value);
                if (copying === linkRequest) status.textContent = 'Website link copied.';
            } catch {
                if (copying !== linkRequest) return;
                input.focus();
                input.select();
                status.textContent = 'The link is selected. Copy it using your device.';
            }
        });
    }

    try {
        if (!validOutletKey(bid) || !validOutletKey(oid)) throw new Error('Invalid outlet');
        const publications = query(ref(db, PUBLICATION_ROOT), orderByChild('oid'), equalTo(oid));
        const [snapshot, disabled] = await Promise.all([get(publications), get(Outlet.ref('disabled'))]);
        if (request !== linkRequest || bid !== BUSINESS_ID() || oid !== Outlet.current) return;
        const records = Object.entries(snapshot.val() || {}).filter(([slug, record]) =>
            validPublicSlug(slug) && record?.bid === bid && record.oid === oid && record.active === true);
        if (records.length !== 1 || disabled.val() === true) {
            status.textContent = records.length > 1 ? 'The website has conflicting publication records.'
                : 'The restaurant website is not published.';
            return;
        }
        input.value = publicationUrl(records[0][0]);
        button.dataset.scope = currentScope();
        button.disabled = false;
        status.textContent = '';
    } catch {
        if (request === linkRequest && bid === BUSINESS_ID() && oid === Outlet.current) {
            status.textContent = 'Could not load the website link. Reopen Settings to try again.';
        }
    }
}

export function syncRestaurantWebsiteFields() {
    editorInputs().forEach(input => {
        const source = document.getElementById(input.dataset.websiteSource);
        input.value = source?.value ?? '';
        input.disabled = loadedScope !== currentScope() || !source || source.disabled;
    });
}

export function loadRestaurantWebsiteFields(store) {
    loadedScope = currentScope();
    aboutInput().value = typeof store.websiteAbout === 'string' ? store.websiteAbout.slice(0, 800) : '';
    menuInput().checked = store.websiteShowMenu !== false;
    themeInput().value = restaurantWebsiteTheme(store.websiteTheme);
    themeInput().disabled = false;
    aboutInput().disabled = false;
    menuInput().disabled = false;
    document.getElementById('restaurantWebsitePreview').disabled = false;
    syncRestaurantWebsiteFields();
}

export function restaurantWebsiteFields() {
    if (loadedScope !== currentScope()) return {};
    return {
        websiteAbout: aboutInput().value.trim().slice(0, 800),
        websiteShowMenu: menuInput().checked,
        websiteTheme: restaurantWebsiteTheme(themeInput().value),
    };
}

export function resetRestaurantWebsitePreview() {
    serial++;
    const frame = document.getElementById('restaurantWebsiteFrame');
    if (frame) { frame.hidden = true; frame.removeAttribute('srcdoc'); }
    const state = document.getElementById('restaurantWebsiteState');
    if (state) state.textContent = '';
    const button = document.getElementById('restaurantWebsitePreview');
    if (!button) return;
    loadedScope = '';
    button.disabled = true;
    aboutInput().disabled = true;
    menuInput().disabled = true;
    themeInput().disabled = true;
    syncRestaurantWebsiteFields();
    if (button.dataset.wired === '1') return;
    button.dataset.wired = '1';
    editorInputs().forEach(input => input.addEventListener('input', () => {
        if (loadedScope !== currentScope()) return;
        const source = document.getElementById(input.dataset.websiteSource);
        if (!source || source.disabled) return;
        source.value = input.value;
        source.dispatchEvent(new Event('input', { bubbles: true }));
    }));
    button.addEventListener('click', async () => {
        const bid = BUSINESS_ID(), oid = Outlet.current, request = ++serial;
        const frame = document.getElementById('restaurantWebsiteFrame');
        const feedback = document.getElementById('restaurantWebsiteState');
        button.disabled = true;
        frame.hidden = true;
        frame.removeAttribute('srcdoc');
        feedback.textContent = 'Loading your private preview…';
        try {
            const [store, categories, dishes] = await Promise.all([
                get(Outlet.ref('settings/Store')), get(Outlet.ref('categories')), get(Outlet.ref('dishes')),
            ]);
            if (request !== serial || bid !== BUSINESS_ID() || oid !== Outlet.current) return;
            const values = publicRestaurantStore(store.val() || {});
            Object.entries(fields).forEach(([field, id]) => {
                const target = document.getElementById(id);
                if (target) values[field] = target.value.trim();
            });
            // General displays default coordinates when none have been saved.
            if (!store.val()?.lat && !store.val()?.lng &&
                values.lat === '25.887444' && values.lng === '85.026889') {
                delete values.lat;
                delete values.lng;
            }
            Object.assign(values, restaurantWebsiteFields());
            const name = values.storeName || 'Restaurant website';
            const slug = slugify(name) || 'preview';
            frame.srcdoc = renderPage({ bid, oid, name }, values, buildMenu(categories.val(), dishes.val()), slug,
                { restaurantWebsite: true, privatePreview: true, canonicalUrl: publicationUrl('private-preview') });
            frame.hidden = false;
            feedback.textContent = 'Private preview of these fields. Save Settings to keep your changes.';
        } catch {
            if (request === serial) feedback.textContent = 'Preview could not load. Your edits have not been changed.';
        } finally {
            if (request === serial) button.disabled = false;
        }
    });
}
