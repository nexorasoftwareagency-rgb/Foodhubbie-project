/** Shared restaurant publication path resolver. No credentials, network or writes. */
import { buildMenu, restaurantWebsiteTheme, renderPage, renderNotFound } from './restaurant-site.js';

export const PUBLICATION_ROOT = 'outletSitePublications';
export const validPublicSlug = (s) => typeof s === 'string' && s.length >= 2 && s.length <= 60 &&
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s);
export const validOutletKey = (s) => typeof s === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(s);

export function publicationUrl(slug) {
    return validPublicSlug(slug) ? 'https://www.foodhubbie.in/restaurant/' + slug : '';
}

// Keep Store fields explicit. Settings/Store also holds unrelated values which
// never belong in a page, payload, private preview or structured metadata.
const STORE_FIELDS = [
    'storeName', 'entityName', 'address', 'tagline', 'shopOpenTime', 'shopCloseTime',
    'lat', 'lng', 'facebook', 'instagram', 'googleReviewLink', 'reviewUrl', 'whatsappNumber',
];
export function publicRestaurantStore(raw) {
    const store = Object.fromEntries(STORE_FIELDS.filter(k => typeof raw?.[k] === 'string' || typeof raw?.[k] === 'number')
        .map(k => [k, raw[k]]));
    if (typeof raw?.websiteAbout === 'string') store.websiteAbout = raw.websiteAbout.trim().slice(0, 800);
    if (typeof raw?.websiteShowMenu === 'boolean') store.websiteShowMenu = raw.websiteShowMenu;
    store.websiteTheme = restaurantWebsiteTheme(raw?.websiteTheme);
    return store;
}

const notFound = () => ({ status: 404, html: renderNotFound() });

export async function resolveRestaurantPage(path, read) {
    const slug = typeof path === 'string' ? /^\/restaurant\/([a-z0-9-]{2,60})\/?$/.exec(path)?.[1] : null;
    if (!validPublicSlug(slug)) return notFound();
    const publication = await read(PUBLICATION_ROOT + '/' + slug);
    if (publication?.active !== true || !validOutletKey(publication.bid) || !validOutletKey(publication.oid)) return notFound();
    const { bid, oid } = publication;
    const base = 'businesses/' + bid + '/outlets/' + oid;
    const [index, disabled, access] = await Promise.all([
        read('outletIndex/' + oid), read(base + '/disabled'), read(`walletBilling/${bid}/${oid}/planAccess`),
    ]);
    if (index?.bid !== bid || index.disabled === true || disabled === true || typeof index.name !== 'string' || !index.name.trim()) return notFound();
    if (access != null && (access.version !== 1 || access.plan !== 'growth')) return notFound();

    const [store, categories, dishes] = await Promise.all([
        read(base + '/settings/Store'), read(base + '/categories'), read(base + '/dishes'),
    ]);
    if (!store || typeof store !== 'object') return notFound();
    const entry = { bid, oid, name: index.name };
    return {
        status: 200,
        html: renderPage(entry, publicRestaurantStore(store), buildMenu(categories, dishes), slug, { restaurantWebsite: true, canonicalUrl: publicationUrl(slug) }),
    };
}
