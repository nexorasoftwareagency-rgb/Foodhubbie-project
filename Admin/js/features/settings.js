import { state } from '../state.js';
import { db, auth, Outlet, BUSINESS_ID, tenantPath, ref, get, update, set, EmailAuthProvider, reauthenticateWithCredential, uploadImage } from '../firebase.js';
import { logAudit, showToast, showConfirm, getSkeletonRows, hashPin, escapeHtml } from '../utils.js';
import { loadLucide, planNotice, switchTab, renderOrderingPlanNotice } from '../ui.js';
import { completeSiteRefresh } from '../pwa.js';
import { DEFAULT_ROLES } from '../ui.js';
import { appLink } from '../../shared/app-link.js';
import { loadRestaurantWebsiteFields, loadRestaurantWebsiteLink, resetRestaurantWebsitePreview, restaurantWebsiteFields, syncRestaurantWebsiteFields } from './restaurant-website.js';
import { blockedContacts, loadBlockedList } from '../chat-contacts.js';

// Auto-create default roles when Staff Management feature is first enabled
async function initializeDefaultRoles() {
    try {
        const rolesRef = Outlet.ref('settings/roles');
        const snap = await get(rolesRef);
        if (snap.exists()) {
            // Migrate existing roles: replace legacy 'app-notifications' tab id with 'customer-app'
            await migrateRoleTabs(rolesRef, snap.val());
        } else {
            // Convert DEFAULT_ROLES to the format expected (key: {name, level, tabs})
            const defaultRoles = {};
            for (const [key, role] of Object.entries(DEFAULT_ROLES)) {
                defaultRoles[key] = {
                    name: role.name,
                    level: role.level,
                    tabs: role.tabs
                };
            }
            await set(rolesRef, defaultRoles);
            state.roles = defaultRoles;
            logAudit('Settings', 'Initialized default roles for Staff Management', 'Global');
        }
    } catch (e) {
        console.error('[Settings] Failed to initialize roles:', e);
        showToast('Staff Management is on, but roles could not be loaded — check your permissions.', 'error');
    }
}

/**
 * Migrates legacy 'app-notifications' tab id to 'customer-app' in all stored role
 * tab arrays. Existing tenants created before the rename have roles that list
 * 'app-notifications' — which no longer exists in TAB_DEFS — so staff with those
 * roles were blocked from the Customer APP tab.
 */
async function migrateRoleTabs(rolesRef, roles) {
    let changed = false;
    const next = { ...roles };
    for (const [key, role] of Object.entries(next)) {
        if (!role || !Array.isArray(role.tabs)) continue;
        const tabs = role.tabs.filter(t => t !== 'app-notifications');
        if (!tabs.includes('customer-app')) tabs.push('customer-app');
        if (tabs.length !== role.tabs.length || tabs.some(t => t !== role.tabs[role.tabs.indexOf(t)])) {
            next[key] = { ...role, tabs };
            changed = true;
        }
    }
    if (changed) {
        try {
            await rolesRef.set(next);
            state.roles = next;
            logAudit('Settings', 'Migrated role tabs: app-notifications → customer-app', 'Global');
        } catch (e) {
            console.error('[Settings] Role tab migration failed:', e);
        }
    }
}

// --- STATE & UTILS ---
const SETTINGS_PATHS = {
    STORE: "settings/Store",
    DELIVERY: "settings/Delivery",
    BOT: "settings/Bot",
    DISPLAY: "settings/Display",
    SECURITY: "settings/Security",
    FEATURES: "settings/features"
};

function validateCoords(lat, lng) {
    const l = parseFloat(lat);
    const n = parseFloat(lng);
    if (isNaN(l) || l < -90 || l > 90) return { valid: false, msg: "Invalid Latitude (-90 to 90)" };
    if (isNaN(n) || n < -180 || n > 180) return { valid: false, msg: "Invalid Longitude (-180 to 180)" };
    return { valid: true };
}

/**
 * Validates Indian Phone Format (91XXXXXXXXXX)
 */
function validatePhone(phone, label) {
    if (!phone) return true; // Optional fields
    const clean = String(phone).replace(/\D/g, '');
    if (clean.length === 10) return { valid: true, value: "91" + clean };
    if (clean.length !== 12 || !clean.startsWith('91')) {
        return { valid: false, msg: `${label} must be 10 digits or 12 digits starting with 91` };
    }
    return { valid: true, value: clean };
}

/**
 * Validates GSTIN (15 characters)
 */
function validateGSTIN(gst) {
    if (!gst) return true;
    const regex = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;
    if (!regex.test(gst)) return { valid: false, msg: "Invalid GSTIN Format" };
    return { valid: true };
}

/**
 * Validates FSSAI (14 digits)
 */
function validateFSSAI(fssai) {
    if (!fssai) return true;
    if (!/^[0-9]{14}$/.test(fssai)) return { valid: false, msg: "FSSAI must be exactly 14 digits" };
    return { valid: true };
}

/**
 * Validates Backup/Access Code (4 digits)
 */
function validateBackupCode(code) {
    if (!/^[0-9]{4}$/.test(code)) return { valid: false, msg: "Backup Code must be 4 digits" };
    return { valid: true };
}

/**
 * Validates a generic URL field — optional, but if present must look like a URL.
 */
function validateOptionalUrl(url, label) {
    if (!url) return true;
    try {
        const v = url.match(/^https?:\/\//i) ? url : `https://${url}`;
        new URL(v);
        return { valid: true };
    } catch {
        return { valid: false, msg: `${label} doesn't look like a valid URL` };
    }
}

const val = (id) => document.getElementById(id)?.value ?? '';
const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
const setChecked = (id, v) => { const el = document.getElementById(id); if (el) el.checked = v; };
const isChecked = (id) => document.getElementById(id)?.checked ?? false;

// --- Customer App card (Settings > General) -------------------------------
// The customer app IS the menu site, scoped per outlet by ?b=/?o=. The host
// lives in shared/app-link.js so Admin and Supreme can never disagree.
function populateAppLink() {
    const input = document.getElementById('settingAppLink');
    if (input) input.value = appLink(BUSINESS_ID(), Outlet.current);
    const box = document.getElementById('appLinkQrBox');
    if (box && box.dataset.shown === '1') { box.innerHTML = ''; box.dataset.shown = ''; box.classList.add('hidden'); }
}

// qrcodejs is loaded on demand — the QR is a rare action, and this keeps
// settings.js from depending on tables.js just to borrow its loader.
function ensureQrLib() {
    if (window.QRCode) return Promise.resolve(true);
    if (!window._fhQrLib) {
        window._fhQrLib = new Promise((resolve) => {
            const s = document.createElement('script');
            s.src = 'https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js';
            s.onload = () => resolve(true);
            s.onerror = () => resolve(false);
            document.head.appendChild(s);
        });
    }
    return window._fhQrLib;
}

let _appCardWired = false;
function initCustomerAppCard() {
    if (_appCardWired) return;
    _appCardWired = true;

    document.getElementById('btnCopyAppLink')?.addEventListener('click', async () => {
        const link = val('settingAppLink');
        if (!link) return showToast('No app link for this outlet yet.', 'error');
        try {
            await navigator.clipboard.writeText(link);
            showToast('App link copied', 'success');
        } catch {
            showToast('Could not copy — select the link and copy it manually.', 'error');
        }
    });

    document.getElementById('btnShowAppQr')?.addEventListener('click', async () => {
        const link = val('settingAppLink');
        const box = document.getElementById('appLinkQrBox');
        if (!link || !box) return showToast('No app link for this outlet yet.', 'error');
        if (box.dataset.shown === '1') {
            box.classList.add('hidden');
            box.innerHTML = '';
            box.dataset.shown = '';
            return;
        }
        const ok = await ensureQrLib();
        if (!ok || !window.QRCode) return showToast('QR library could not load — check the connection.', 'error');
        box.innerHTML = '';
        new window.QRCode(box, { text: link, width: 180, height: 180, colorDark: '#1a1a1a', colorLight: '#ffffff', correctLevel: window.QRCode.CorrectLevel.M });
        box.classList.remove('hidden');
        box.dataset.shown = '1';
    });
}

// Settings > Features: mirror the toggle into the card status and the
// Discount Approval inputs (greyed out while the feature is off).
function applyFeatureUI() {
    const on = isChecked('featureDiscountApproval');
    for (const id of ['settingDiscCeilingPct', 'settingManagerPin']) {
        const el = document.getElementById(id);
        if (el) el.disabled = !on;
    }
    const st = document.getElementById('featureDiscountStatus');
    if (st) st.textContent = on ? 'Currently: Active' : 'Currently: Inactive';
}

// Expense feature UI
function applyExpenseFeatureUI() {
    const on = isChecked('featureExpense');
    const st = document.getElementById('featureExpenseStatus');
    if (st) st.textContent = on ? 'Currently: Active' : 'Currently: Inactive';
    // Note: Expense tab visibility is handled in main.js initTabs()
}
// Staff Management feature UI
function applyStaffManagementFeatureUI() {
    const on = isChecked('featureStaffManagement');
    const st = document.getElementById('featureStaffManagementStatus');
    if (st) st.textContent = on ? 'Currently: Active' : 'Currently: Inactive';
}

// Loyalty feature UI
function applyLoyaltyFeatureUI() {
    const on = isChecked('featureLoyalty');
    const st = document.getElementById('featureLoyaltyStatus');
    if (st) st.textContent = on ? 'Currently: Active' : 'Currently: Inactive';
}
document.addEventListener('change', (e) => {
    if (e.target && e.target.id === 'featureDiscountApproval') applyFeatureUI();
    if (e.target && e.target.id === 'featureExpense') applyExpenseFeatureUI();
    if (e.target && e.target.id === 'featureStaffManagement') applyStaffManagementFeatureUI();
    if (e.target && e.target.id === 'featureLoyalty') applyLoyaltyFeatureUI();
});
const refreshIcons = (root) => loadLucide().then(() => window.lucide?.createIcons({ root }));

// --- CORE FUNCTIONS ---

const wifiInputs = ['settingWifiName', 'settingWifiPass'];
let wifiWriteScope = '';
const privateStorePath = () => `storePrivate/${BUSINESS_ID()}/${Outlet.current}`;
function showWifiInputs(values, editable) {
    wifiInputs.forEach((id, i) => {
        const input = document.getElementById(id);
        if (!input) return;
        input.value = editable ? (values[i] || '') : '';
        input.disabled = !editable;
        input.title = editable ? 'Private to store owners and managers' : 'Available to store owners and managers';
    });
}

export async function loadStoreSettings() {
    const loadOutletPath = tenantPath(Outlet.current, SETTINGS_PATHS.STORE);
    const wifiScope = privateStorePath();
    wifiWriteScope = '';
    showWifiInputs([], false);
    resetRestaurantWebsitePreview();
    void loadRestaurantWebsiteLink();
    console.log("[Settings] Loading all store settings...");

    // Wire the Customer App card here, not only on DOMContentLoaded: this
    // module is imported lazily (main.js useMod), i.e. long after DOM ready.
    initCustomerAppCard();

    // Show skeleton while data loads
    const feeSlabsTbody = document.getElementById('feeSlabsTable');
    if (feeSlabsTbody) feeSlabsTbody.innerHTML = getSkeletonRows(3, 4);

    try {
        const [storeSnap, delSnap, botSnap, dispSnap, secSnap, featSnap, privateStoreSnap] = await Promise.all([
            get(Outlet.ref(SETTINGS_PATHS.STORE)),
            get(Outlet.ref(SETTINGS_PATHS.DELIVERY)),
            get(Outlet.ref(SETTINGS_PATHS.BOT)),
            get(Outlet.ref(SETTINGS_PATHS.DISPLAY)),
            get(Outlet.ref(SETTINGS_PATHS.SECURITY)),
            get(Outlet.ref(SETTINGS_PATHS.FEATURES)),
            get(ref(db, wifiScope)).catch(() => null)
        ]);

        if (loadOutletPath !== tenantPath(Outlet.current, SETTINGS_PATHS.STORE)) return;
        const store = storeSnap.val();
        const del = delSnap.val();
        const bot = botSnap.val();
        const disp = dispSnap.val();
        const sec = secSnap.val() || {};

        // 1. Store Info
        const s = store || {};
        setVal('settingEntityName', s.entityName || '');
        setVal('settingStoreName', s.storeName || '');
        setVal('settingStoreAddress', s.address || '');
        setVal('settingGSTIN', s.gstin || '');
        setVal('settingFSSAI', s.fssai || '');
        setVal('settingTagline', s.tagline || '');
        setVal('settingPoweredBy', s.poweredBy || 'Powered by FoodHubbie');
        setVal('settingOpenTime', s.shopOpenTime || '10:00');
        setVal('settingCloseTime', s.shopCloseTime || '23:00');
        setVal('settingShopStatus', s.shopStatus || 'AUTO');
        if (wifiScope === privateStorePath() && privateStoreSnap) {
            const saved = privateStoreSnap.val();
            wifiWriteScope = wifiScope;
            // The fallback is for owners/managers while the existing values are migrated.
            const wifi = saved || s;
            showWifiInputs([wifi.wifiName, wifi.wifiPass], true);
        }
        setVal('settingInstagram', s.instagram || '');
        setVal('settingFacebook', s.facebook || '');
        setVal('settingGoogleReviewLink', s.googleReviewLink || '');
        setVal('settingWhatsappNumber', s.whatsappNumber || '');
        setVal('settingReviewUrl', s.reviewUrl || '');
        setVal('settingCustomerMenuBgImage', s.customerMenuBgImage || '');
        setVal('settingLat', s.lat || '25.887444');
        setVal('settingLng', s.lng || '85.026889');
        const coordsEl = document.getElementById('displayCoords');
        if (coordsEl) coordsEl.innerText = `${s.lat || '25.887444'}, ${s.lng || '85.026889'}`;

        loadRestaurantWebsiteFields(s);

        // 1b. Customer app link — the installable PWA scoped to THIS outlet.
        populateAppLink();

        // 2. Delivery & Security
        const d = del || {};
        setVal('settingDevPhone', d.developerPhone || '');
        setVal('settingReportPhone', d.reportPhone || '');
        setVal('settingAdminPhone', d.notifyPhone || '');
        setVal('settingDeliveryBackupCode', d.backupCode || '');
        renderFeeSlabs(d.slabs || []);

        // 2a. Discount approval ceiling (settings/Security).
        // The stored value is a hash, so it never round-trips into the field;
        // an empty field on save means "keep the PIN that is already set".
        setVal('settingDiscCeilingPct', typeof sec.discountCeilingPct === 'number' ? sec.discountCeilingPct : 0);
        setVal('settingManagerPin', '');
        const pinEl = document.getElementById('settingManagerPin');
        if (pinEl) pinEl.placeholder = sec.pinHash ? 'PIN set — enter a new one to change it' : 'e.g. 4711';

        // 2a-1. Feature flag (settings/features). Absent node = OFF by design.
        state.features.discountApproval = featSnap.val()?.discountApproval === true;
        setChecked('featureDiscountApproval', state.features.discountApproval);
        applyFeatureUI();

        // 2a-2. Expense feature flag
        state.features.expense = featSnap.val()?.expense === true;
        setChecked('featureExpense', state.features.expense);
        applyExpenseFeatureUI();

        // 2a-3. Staff Management feature flag
        state.features.staffManagement = featSnap.val()?.staffManagement === true;
        setChecked('featureStaffManagement', state.features.staffManagement);
        applyStaffManagementFeatureUI();
        // 2a-4. Loyalty feature flag
        state.features.loyalty = featSnap.val()?.loyalty === true;
        setChecked('featureLoyalty', state.features.loyalty);
        applyLoyaltyFeatureUI();

        // 2b. Dine-In Settings (tax, service charge, QR ordering base URL)
        const dineSnap = await get(Outlet.ref('dineinSettings'));
        const dine = dineSnap.val() || {};
        setChecked('dineinTaxEnabled', dine.taxEnabled !== false);
        // Migrate legacy single tax to taxRates array
        let taxRates = dine.taxRates;
        if (!taxRates || !Array.isArray(taxRates) || taxRates.length === 0) {
            taxRates = dine.taxEnabled !== false ? [{ name: dine.taxName || 'GST', rate: typeof dine.taxRate === 'number' ? dine.taxRate : 5 }] : [];
        }
        _renderTaxRates(taxRates);
        setChecked('dineinServiceChargeEnabled', dine.serviceChargeEnabled === true);
        setVal('dineinServiceChargeName', dine.serviceChargeName || 'Service Charge');
        setVal('dineinServiceChargeRate', typeof dine.serviceChargeRate === 'number' ? dine.serviceChargeRate : 10);
        setVal('settingQrBaseUrl', dine.qrBaseUrl || '');

        // 3. Bot Aesthetics & Marketing
        const b = bot || {};
        const botPreviews = {
            'botImgConfirmedPreview': b.imgConfirmed,
            'botImgReadyPreview': b.imgReady,
            'botImgOutPreview': b.imgOut,
            'botImgDeliveredPreview': b.imgDelivered,
            'botImgFeedbackPreview': b.imgFeedback,
            'greetingImgPreview': b.greetingImage,
            'menuImgPreview': b.menuImage
        };
        for (const [id, url] of Object.entries(botPreviews)) {
            if (url) {
                const el = document.getElementById(id);
                if (el) el.src = url;
                if (id === 'greetingImgPreview') setVal('settingGreetingUrl', url);
                if (id === 'menuImgPreview') setVal('settingMenuUrl', url);
            }
        }

        // 4. Social & Promotions
        setVal('settingFeedbackReason1', b.reason1 || 'Delicious Taste');
        setVal('settingFeedbackReason2', b.reason2 || 'Fast Delivery');
        setVal('settingFeedbackReason3', b.reason3 || 'Premium Packaging');

        // 5. Visibility Controls
        const vi = disp || {};
        const checks = [
            'checkShowStoreName', 'checkShowAddress', 'checkShowGSTIN', 'checkShowFSSAI', 'checkShowTagline',
            'checkShowPoweredBy', 'checkShowQR', 'checkShowWifiInfo', 'checkShowSocial', 'checkShowFeedbackQR'
        ];
        checks.forEach(id => setChecked(id, vi[id] ?? !['checkShowGSTIN','checkShowFSSAI','checkShowWifiInfo','checkShowSocial'].includes(id)));

        // 6. Payment QR
        setVal('settingQRUrl', s.paymentQR || '');
        if (s.paymentQR) {
            const qrEl = document.getElementById('qrPreview');
            if (qrEl) qrEl.src = s.paymentQR;
        }

        // 7. Today's Offers
        _renderOffers(dine.offers || []);

        if (window.updateOutletStatusIndicator) window.updateOutletStatusIndicator(s.shopStatus || 'AUTO');
        
        markSettingsDirty(false);
        renderReceiptLivePreview();
        console.log("[Settings] All data populated.");
    } catch (e) {
        console.error("[Settings] Load Error:", e);
        showToast("Failed to load settings", "error");
    }
}

function markSettingsDirty(dirty) {
    state.settingsDirty = dirty;
    const label=document.getElementById('fhDirty');
    if (label) label.hidden=!dirty;
}

export async function saveStoreSettings() {
    console.log("[Settings] Preparing to save...");
    
    const saveOutletPath = tenantPath(Outlet.current, SETTINGS_PATHS.STORE);
    const websiteData = restaurantWebsiteFields();

    // 1. Validation
    const lat = val('settingLat');
    const lng = val('settingLng');
    const vCoord = validateCoords(lat, lng);
    if (!vCoord.valid) return showToast(vCoord.msg, "error");

    const gstinVal = val('settingGSTIN').trim();
    const vGst = validateGSTIN(gstinVal);
    if (vGst !== true && !vGst.valid) return showToast(vGst.msg, "error");

    const fssaiVal = val('settingFSSAI').trim();
    const vFssai = validateFSSAI(fssaiVal);
    if (vFssai !== true && !vFssai.valid) return showToast(vFssai.msg, "error");

    const backupCode = val('settingDeliveryBackupCode').trim();
    if (backupCode) {
        const vBackup = validateBackupCode(backupCode);
        if (!vBackup.valid) return showToast(vBackup.msg, "error");
    }

    const qrBaseUrlVal = val('settingQrBaseUrl').trim();
    const vQrBase = validateOptionalUrl(qrBaseUrlVal, "QR Ordering Base URL");
    if (vQrBase !== true && !vQrBase.valid) return showToast(vQrBase.msg, "error");

    const phones = [
        { id: 'settingDevPhone', label: "Developer Phone" },
        { id: 'settingReportPhone', label: "Report Phone" },
        { id: 'settingAdminPhone', label: "Admin Notification Phone" }
    ];

    for (const p of phones) {
        const input = document.getElementById(p.id);
        const v = validatePhone(input.value, p.label);
        if (v !== true && !v.valid) return showToast(v.msg, "error");
        if (v.value) input.value = v.value; // Auto-prefix 91
    }

    const saveBtn = document.getElementById('btnSaveSettings');
    const saveBtnOriginalHTML = saveBtn ? saveBtn.innerHTML : '';
    if (saveBtn) {
        saveBtn.disabled = true;
        saveBtn.innerHTML = '<i data-lucide="loader" class="icon-16 spin-icon"></i> Saving...';
        await refreshIcons(saveBtn);
    }

    try {
        // 2. Collect Data
        // An image may still be uploading; its <img src> is the value we save.
        if (_pendingUploads.size) await Promise.all([..._pendingUploads]);
        if (saveOutletPath !== tenantPath(Outlet.current, SETTINGS_PATHS.STORE)) return;
        const storeData = {
            ...websiteData,
            entityName: val('settingEntityName'),
            storeName: val('settingStoreName'),
            address: val('settingStoreAddress'),
            gstin: val('settingGSTIN'),
            fssai: val('settingFSSAI'),
            tagline: val('settingTagline'),
            poweredBy: val('settingPoweredBy'),
            shopOpenTime: val('settingOpenTime'),
            shopCloseTime: val('settingCloseTime'),
            shopStatus: val('settingShopStatus'),
            instagram: val('settingInstagram'),
            facebook: val('settingFacebook'),
            googleReviewLink: val('settingGoogleReviewLink'),
            whatsappNumber: val('settingWhatsappNumber'),
            reviewUrl: val('settingReviewUrl'),
            customerMenuBgImage: val('settingCustomerMenuBgImage'),
            lat, lng,
            paymentQR: val('settingQRUrl'),
            updatedAt: new Date().toISOString()
        };

        const deliveryData = {
            developerPhone: val('settingDevPhone'),
            reportPhone: val('settingReportPhone'),
            notifyPhone: val('settingAdminPhone'),
            backupCode: val('settingDeliveryBackupCode'),
            slabs: getSlabsFromTable()
        };

        const botData = {
            imgConfirmed: document.getElementById('botImgConfirmedPreview')?.src || '',
            imgReady: document.getElementById('botImgReadyPreview')?.src || '',
            imgOut: document.getElementById('botImgOutPreview')?.src || '',
            imgDelivered: document.getElementById('botImgDeliveredPreview')?.src || '',
            imgFeedback: document.getElementById('botImgFeedbackPreview')?.src || '',
            greetingImage: val('settingGreetingUrl'),
            menuImage: val('settingMenuUrl'),
            reason1: val('settingFeedbackReason1'),
            reason2: val('settingFeedbackReason2'),
            reason3: val('settingFeedbackReason3')
        };

        const displayData = {};
        const checks = [
            'checkShowStoreName', 'checkShowAddress', 'checkShowGSTIN', 'checkShowFSSAI', 'checkShowTagline',
            'checkShowPoweredBy', 'checkShowQR', 'checkShowWifiInfo', 'checkShowSocial', 'checkShowFeedbackQR'
        ];
        checks.forEach(id => { displayData[id] = isChecked(id); });

        // Discount approval ceiling + optional manager PIN (settings/Security).
        // Written as two sub-paths instead of the whole node so a blank PIN
        // field preserves the existing hash rather than wiping it.
        const ceilingPct = Math.max(0, Math.min(100, parseFloat(val('settingDiscCeilingPct')) || 0));
        const pinVal = val('settingManagerPin').trim();
        let pinHash = null;
        if (pinVal) {
            if (!/^\d{4,12}$/.test(pinVal)) return showToast('Manager PIN must be 4 to 12 digits.', 'error');
            pinHash = await hashPin(pinVal);
            if (!pinHash) return showToast('PIN could not be hashed — the app must run over HTTPS.', 'error');
        }

        // 3. Atomic multi-path update
        const updates = {};
        Object.entries(storeData).forEach(([key, value]) => { updates[tenantPath(Outlet.current, 'settings/Store/' + key)] = value; });
        if (wifiWriteScope && wifiWriteScope === privateStorePath()) {
            const ssid = val('settingWifiName'), password = val('settingWifiPass');
            if (ssid.length > 128 || password.length > 256) return showToast('Wi-Fi details are too long.', 'error');
            updates[wifiWriteScope] = { wifiName: ssid, wifiPass: password };
        }
        updates[tenantPath(Outlet.current, 'settings/Delivery')] = deliveryData;
        // The live block list wins over the stale copy inside botData — the
        // Chat tab may have blocked someone since this form was loaded.
        updates[tenantPath(Outlet.current, 'settings/Bot')] = { ...botData, blockedNumbers: blockedContacts.list.length > 0 ? [...blockedContacts.list] : null };
        updates[tenantPath(Outlet.current, 'settings/Display')] = displayData;
        updates[tenantPath(Outlet.current, 'settings/Security/discountCeilingPct')] = ceilingPct;
        if (pinHash) updates[tenantPath(Outlet.current, 'settings/Security/pinHash')] = pinHash;

        // Feature flags (Settings > Features). Tracked so we can demand a hard refresh on change.
        const featureDiscountEnabled = isChecked('featureDiscountApproval');
        const featureExpenseEnabled = isChecked('featureExpense');
        const featureStaffManagementEnabled = isChecked('featureStaffManagement');
        const featureLoyaltyEnabled = isChecked('featureLoyalty');
        const featureDiscountChanged = featureDiscountEnabled !== state.features.discountApproval;
        const featureExpenseChanged = featureExpenseEnabled !== state.features.expense;
        const featureStaffManagementChanged = featureStaffManagementEnabled !== state.features.staffManagement;
        const featureLoyaltyChanged = featureLoyaltyEnabled !== state.features.loyalty;
        const featureChanged = featureDiscountChanged || featureExpenseChanged || featureStaffManagementChanged || featureLoyaltyChanged;
        updates[tenantPath(Outlet.current, 'settings/features/discountApproval')] = featureDiscountEnabled;
        updates[tenantPath(Outlet.current, 'settings/features/expense')] = featureExpenseEnabled;
        updates[tenantPath(Outlet.current, 'settings/features/staffManagement')] = featureStaffManagementEnabled;
        updates[tenantPath(Outlet.current, 'settings/features/loyalty')] = featureLoyaltyEnabled;
        const taxRates = _readTaxRates();
        updates[tenantPath(Outlet.current, 'dineinSettings')] = {
            qrBaseUrl: val('settingQrBaseUrl'),
            taxEnabled: isChecked('dineinTaxEnabled'),
            taxName: taxRates.length > 0 ? taxRates.map(t => t.name).join(' + ') : 'GST',
            taxRate: taxRates.reduce((s, t) => s + (parseFloat(t.rate) || 0), 0),
            taxRates,
            serviceChargeEnabled: isChecked('dineinServiceChargeEnabled'),
            serviceChargeName: val('dineinServiceChargeName').trim() || 'Service Charge',
            serviceChargeRate: parseFloat(val('dineinServiceChargeRate')) || 0,
            offers: _readOffersFromDOM().filter(o => o.title)
        };
        await update(ref(db), updates);

        showToast("Settings saved successfully!", "success");
        markSettingsDirty(false);
        logAudit("Settings", "Updated Store Settings", "Global");
        document.getElementById('displayCoords').innerText = `${lat}, ${lng}`;
        if (window.updateOutletStatusIndicator) window.updateOutletStatusIndicator(storeData.shopStatus);

        // Auto-create default roles if Staff Management feature just enabled —
        // runs BEFORE the refresh prompt so the write isn't raced off the page.
        if (featureStaffManagementChanged && featureStaffManagementEnabled) {
            await initializeDefaultRoles();
        }

        // Feature toggles take effect on load — one popup, then the nuclear refresh.
        if (featureChanged) {
            state.features.discountApproval = featureDiscountEnabled;
            state.features.expense = featureExpenseEnabled;
            state.features.staffManagement = featureStaffManagementEnabled;
            state.features.loyalty = featureLoyaltyEnabled;
            await completeSiteRefresh('Settings saved. A hard refresh is required to activate this feature change. Refresh now?');
        }

    } catch (e) {
        console.error("[Settings] Save Error:", e);
        showToast("Critical failure while saving settings", "error");
    } finally {
        if (saveBtn) {
            saveBtn.disabled = false;
            saveBtn.innerHTML = saveBtnOriginalHTML;
            await refreshIcons(saveBtn);
        }
    }
}

// --- FEE SLABS LOGIC ---

async function renderFeeSlabs(slabs) {
    const tbody = document.getElementById('feeSlabsTable');
    if (!tbody) return;
    tbody.innerHTML = '';
    
    slabs.forEach((slab, index) => {
        const tr = document.createElement('tr');
        tr.className = 'premium-row-v4';
        tr.innerHTML = `
            <td>
                <div class="flex-row flex-center flex-gap-8">
                    <i data-lucide="map-pin" class="text-muted" style="width:14px;"></i>
                    <input type="number" class="slab-km form-input-small w-80" value="${slab.km}" placeholder="KM">
                    <span class="text-muted-small">km</span>
                </div>
            </td>
            <td>
                <div class="flex-row flex-center flex-gap-8">
                    <span class="text-muted-small">₹</span>
                    <input type="number" class="slab-fee form-input-small w-80" value="${slab.fee}" placeholder="Fee">
                </div>
            </td>
            <td class="text-right">
                <button class="btn-icon-danger" data-action="removeFeeSlab" title="Remove Slab">
                    <i data-lucide="trash-2" style="width:16px;"></i>
                </button>
            </td>
        `;
        tbody.appendChild(tr);
    });
    await refreshIcons(tbody);
}

export async function addFeeSlab() {
    const tbody = document.getElementById('feeSlabsTable');
    if (!tbody) return;
    const tr = document.createElement('tr');
    tr.className = 'premium-row-v4';
    tr.innerHTML = `
        <td>
            <div class="flex-row flex-center flex-gap-8">
                <i data-lucide="map-pin" class="text-muted" style="width:14px;"></i>
                <input type="number" class="slab-km form-input-small w-80" value="0" placeholder="KM">
                <span class="text-muted-small">km</span>
            </div>
        </td>
        <td>
            <div class="flex-row flex-center flex-gap-8">
                <span class="text-muted-small">₹</span>
                <input type="number" class="slab-fee form-input-small w-80" value="0" placeholder="Fee">
            </div>
        </td>
        <td class="text-right">
            <button class="btn-icon-danger" data-action="removeFeeSlab" title="Remove Slab">
                <i data-lucide="trash-2" style="width:16px;"></i>
            </button>
        </td>
    `;
    tbody.appendChild(tr);
    await refreshIcons(tr);
    markSettingsDirty(true);
}

function getSlabsFromTable() {
    const slabs = [];
    document.querySelectorAll('#feeSlabsTable tr').forEach(tr => {
        const km = parseFloat(tr.querySelector('.slab-km').value);
        const fee = parseFloat(tr.querySelector('.slab-fee').value);
        if (!isNaN(km)) slabs.push({ km, fee: isNaN(fee) ? 0 : fee });
    });
    return slabs.sort((a, b) => a.km - b.km);
}

// --- IMAGE PREVIEWS ---

// Uploads land in Cloud Storage through the control API, and the preview shows
// the FINAL https URL, because saveStoreSettings() reads the value straight back
// out of <img src>. A blob: URL would be saved as garbage, so pending uploads are
// awaited before saving.
const _pendingUploads = new Set();

function previewSettingsImage(inputId, previewId, hiddenId) {
    const file = document.getElementById(inputId).files[0];
    if (!file) return;

    if (file.size > 500 * 1024) {
        showToast("Image too large (>500KB). Please compress.", "error");
        return;
    }

    const previewEl = document.getElementById(previewId);
    const hiddenEl = hiddenId ? document.getElementById(hiddenId) : null;
    if (previewEl) previewEl.src = URL.createObjectURL(file); // instant feedback

    const job = uploadImage(file, { type: 'setting', id: inputId })
        .then((url) => {
            if (!url) throw new Error('Upload returned no URL');
            if (previewEl) previewEl.src = url;
            if (hiddenEl) hiddenEl.value = url;
            if (hiddenId==='settingQRUrl') renderReceiptLivePreview();
        })
        .catch((e) => {
            console.error('[Settings] Image upload failed:', e);
            showToast(`Image upload failed — ${e.message}`, 'error');
        })
        .finally(() => _pendingUploads.delete(job));

    _pendingUploads.add(job);
}

// --- QUICK ACTIONS ---

export function quickUpdateOutletStatus() {
    const statusEl = document.getElementById('settingShopStatus');
    if (!statusEl) return;
    const newStatus = statusEl.value;

    update(Outlet.ref(SETTINGS_PATHS.STORE), { shopStatus: newStatus })
        .then(() => {
            logAudit("Settings", `Quick Status Update: ${newStatus}`, "Global");
            if (window.updateOutletStatusIndicator) window.updateOutletStatusIndicator(newStatus);
            showStatusAlert(newStatus);
        })
        .catch(e => {
            console.error("Failed to update outlet status:", e);
            showToast("Failed to update status", "error");
        });
}

async function showStatusAlert(newStatus) {
    const alertContainer = document.getElementById('alertContainer');
    if (!alertContainer) return;

    const div = document.createElement('div');
    div.className = 'alert-box info';
    
    const labelMap = {
        'FORCE_OPEN': 'Outlet is now FORCE OPEN',
        'FORCE_CLOSED': 'Outlet is now FORCE CLOSED',
        'AUTO': 'Outlet set to AUTO'
    };
    const iconMap = { 'FORCE_OPEN': 'check-circle', 'FORCE_CLOSED': 'moon', 'AUTO': 'clock' };

    div.innerHTML = `
        <div class="alert-title">
            <i data-lucide="${iconMap[newStatus] || 'zap'}" style="width:18px;"></i>
            <span>${labelMap[newStatus] || 'Status Updated'}</span>
        </div>
        <div class="alert-sub">The WhatsApp bot and ordering system will respect this status immediately.</div>
    `;
    alertContainer.appendChild(div);
    await refreshIcons(div);
    
    setTimeout(() => {
        div.style.animation = 'slideOutPremium 0.5s cubic-bezier(0.4, 0, 0.2, 1) forwards';
        setTimeout(() => div.remove(), 500);
    }, 4000);
}

window.updateOutletStatusIndicator = function(status) {
    const pill = document.getElementById('outletStatusPill');
    if (!pill) return;
    const label = { 'FORCE_OPEN': 'OPEN', 'FORCE_CLOSED': 'CLOSED', 'AUTO': 'AUTO' }[status] || 'AUTO';
    pill.textContent = label;
    pill.className = 'outlet-status-pill status-' + (status === 'FORCE_OPEN' ? 'open' : status === 'FORCE_CLOSED' ? 'closed' : 'auto');
};

// --- INITIALIZATION ---
// Bind image uploads for Settings
document.addEventListener('change', (e) => {
    if (e.target.id === 'settingQRFile') previewSettingsImage('settingQRFile', 'qrPreview', 'settingQRUrl');
    else if (e.target.id === 'settingGreetingFile') previewSettingsImage('settingGreetingFile', 'greetingImgPreview', 'settingGreetingUrl');
    else if (e.target.id === 'settingMenuFile') previewSettingsImage('settingMenuFile', 'menuImgPreview', 'settingMenuUrl');
    else if (e.target.id.startsWith('botImg')) {
        const id = e.target.id;
        const previewId = id.replace('File', 'Preview');
        previewSettingsImage(id, previewId);
    } else return;
    markSettingsDirty(true);
});

document.addEventListener('click', async (e) => {
    // File upload button triggers
    if (e.target.id === 'btnChangeQR') document.getElementById('settingQRFile').click();
    else if (e.target.id === 'btnChangeGreetingImg') document.getElementById('settingGreetingFile').click();
    else if (e.target.id === 'btnChangeMenuImg') document.getElementById('settingMenuFile').click();

    if (e.target.classList.contains('btn-upload-bot-img')) {
        const targetId = e.target.getAttribute('data-target');
        const input = document.getElementById(targetId);
        if (input) input.click();
    }

    if (e.target.getAttribute('data-action') === 'removeFeeSlab') {
        const row = e.target.closest('tr');
        if (row) { row.remove(); markSettingsDirty(true); }
    }

    // Settings sub-tab switching
    const subBtn = e.target.closest('.settings-subtab');
    if (subBtn) {
        const tab = subBtn.dataset.subtab;
        const message = planNotice(tab === 'whatsapp-bot' ? 'chat' : tab);
        if (message) { showToast(message, 'warning'); await switchTab('costs'); return; }
        document.querySelectorAll('.settings-subtab').forEach(b => b.classList.remove('active'));
        subBtn.classList.add('active');
        document.querySelectorAll('[data-settings-section]').forEach(el => {
            el.style.display = el.dataset.settingsSection === tab ? '' : 'none';
        });
        renderOrderingPlanNotice(tab);
        // Lazy-load Security Audit module when tab is shown
        if (tab === 'security-audit') {
            import('../features/security-audit.js').then(m => {
                m.initSecurityAuditTab();
            }).catch(e => console.error('[Settings] Security Audit load failed:', e));
        }
        if (tab === 'branches' || tab === 'loyalty') {
            const host = document.querySelector('[data-settings-section="' + tab + '"]');
            const status = tab === 'branches' ? document.getElementById('branchStatus') : host;
            if (tab === 'branches') {
                document.getElementById('branchFields').disabled = true;
                document.getElementById('branchShare').checked = document.getElementById('branchCounter').checked = false;
                host.querySelector('[data-register]')?.remove();
            }
            status.textContent = 'Checking access...';
            import('./loyalty-settings.js').then(m => {
                if (subBtn.classList.contains('active')) return m.mountProgram(host, tab);
            }).catch(() => { status.textContent = 'Could not load settings. Reopen this section to retry.'; });
        }
        if (tab === 'website') syncRestaurantWebsiteFields();
        if (tab === 'receipt-dev') renderReceiptLivePreview();
    }
});

// Mark settings as dirty on ANY input change within the settings container
document.addEventListener('input', (e) => {
    const settingsTab = document.getElementById('tab-settings');
    if (e.target.closest('#programSettings, #branchFields, #sampleReceiptState, #receiptLiveFramePaper')) return;
    if (settingsTab && settingsTab.contains(e.target)) {
        if (!state.settingsDirty) {
            console.log("[Settings] State is now DIRTY");
            markSettingsDirty(true);
        }
    }
});

// Set initial sub-tab state (General visible, Tax & Services hidden)
document.querySelectorAll('[data-settings-section]').forEach(el => {
    el.style.display = el.dataset.settingsSection === 'general' ? '' : 'none';
});

// --- LIVE RECEIPT PREVIEW (Settings > Receipt & Dev) ---
const _receiptLiveFields = {
    settingEntityName: 'entityName', settingStoreName: 'storeName', settingStoreAddress: 'address',
    settingGSTIN: 'gstin', settingFSSAI: 'fssai', settingTagline: 'tagline',
    settingPoweredBy: 'poweredBy', settingQRUrl: 'paymentQR',
    settingInstagram: 'instagram', settingFacebook: 'facebook'
};
const _receiptLiveChecks = ['checkShowStoreName', 'checkShowAddress', 'checkShowGSTIN', 'checkShowFSSAI',
    'checkShowTagline', 'checkShowPoweredBy', 'checkShowQR', 'checkShowWifiInfo', 'checkShowSocial', 'checkShowFeedbackQR'];
const _receiptLiveSample = {
    orderId: '240101-88', time: '12:30', date: new Date().toLocaleDateString('en-GB'),
    paymentMethod: 'Cash', type: 'Dine-In', tableNo: '07',
    items: [
        { name: 'Farmhouse Pizza', size: 'Large', quantity: 1, price: 399 },
        { name: 'Garlic Bread Sticks', quantity: 2, price: 99 }
    ],
    subtotal: 597, taxName: 'GST', tax: 30, total: 627, customerName: 'Preview Guest',
    claimBy: 'Cashier — Preview Cashier'
};
let _receiptLiveTimer = null;
function receiptSample() {
    const mode = document.getElementById('sampleReceiptState')?.value;
    const o = {..._receiptLiveSample,testPrint:true, paymentStatus:'Unpaid',paymentMethod:''};
    if (['cash','upi','split','reward','copy'].includes(mode)) {
        Object.assign(o,{paymentStatus:'Paid',paidAt:Date.now(),paymentMethod:mode==='upi'?'UPI':'Cash'});
    }
    if (mode==='copy') o.receiptCopy=true;
    if (mode==='split') o.paymentEntries=[{method:'Cash',amount:200},{method:'UPI',amount:427}];
    if (mode==='reward') Object.assign(o,{paymentMethod:'UPI',loyaltyTender:{amountPaise:10000},totalDue:527});
    if (mode==='partial') Object.assign(o,{paymentStatus:'Partial',paymentEntries:[{method:'Cash',amount:200}]});
    if (mode==='cancel') o.status='Cancelled';
    if (mode==='refund') o.paymentStatus='Refunded';
    if (mode==='delivery') Object.assign(o,{type:'Delivery',tableNo:'',deliveryFee:40,total:667});
    if (mode==='discount') Object.assign(o,{discount:50,tax:27.35,total:574.35});
    if (mode==='long') Object.assign(o,{items:Array.from({length:32},(_,i)=>({name:'Sample dish '+(i+1),price:100,quantity:1})),subtotal:3200,tax:160,total:3360});
    return o;
}
document.getElementById('sampleReceiptState')?.addEventListener('change',renderReceiptLivePreview);
const testReceipt = document.getElementById('btnTestReceipt');
const testStatus = document.getElementById('receiptPrintStatus');
testReceipt?.addEventListener('click', () => {
    const frame = document.getElementById('receiptLiveFrame');
    try {
        if (!frame?.contentDocument?.getElementById('receiptTestLabel')) throw Error('Preview unavailable');
        frame.contentWindow.print();
        testStatus.textContent = 'Check the printed width and totals. The browser cannot confirm paper output.';
    } catch {
        testStatus.textContent = 'Could not open printing. Refresh the preview and check your printer settings.';
    }
});
function renderReceiptLivePreview() {
    clearTimeout(_receiptLiveTimer);
    if (testReceipt) testReceipt.disabled = true;
    _receiptLiveTimer = setTimeout(() => {
        const frame = document.getElementById('receiptLiveFrame');
        if (!frame || !frame.offsetParent || !window.ReceiptTemplates) return;
        const store = { config: {} };
        for (const [id, key] of Object.entries(_receiptLiveFields)) store[key] = val(id);
        _receiptLiveChecks.forEach(id => { store.config[id.replace('checkShow', 'show')] = isChecked(id); });
        const sample=receiptSample();
        const hint=document.getElementById('receiptHints');
        if(hint){
            const missing=[];
            for(const [flag,key,name] of [['showGSTIN','gstin','GSTIN'],['showFSSAI','fssai','FSSAI'],['showAddress','address','address'],['showQR','paymentQR','payment QR']]){
                if(store.config[flag] && !store[key]?.trim())missing.push(name);
            }
            if(store.config.showSocial && !store.instagram?.trim() && !store.facebook?.trim())missing.push('social handles');
            hint.textContent=missing.length?'Enabled but missing details · '+missing.join(', '):'';
            hint.hidden=!missing.length;
        }
        frame.onload = () => {
            if (!frame.contentDocument?.body?.textContent.trim()) return;
            const label = frame.contentDocument.createElement('div');
            label.id = 'receiptTestLabel';
            label.textContent = 'TEST PRINT · NOT A SALE';
            label.style.cssText = 'text-align:center;font:bold 12px monospace;border-bottom:1px dashed;padding:6px';
            frame.contentDocument.body.prepend(label);
            if (testReceipt) testReceipt.disabled = false;
            const fit=()=>{
                const body=frame.contentDocument?.body;
                if(body && frame.offsetWidth) frame.style.height=Math.ceil(body.getBoundingClientRect().height+4)+'px';
            };
            frame._receiptObserver?.disconnect();
            fit();
            frame._receiptObserver=new ResizeObserver(fit);
            frame._receiptObserver.observe(frame.contentDocument.body);
        };
        window.ReceiptTemplates.mountPaperPicker?.(frame, renderReceiptLivePreview);
        frame.srcdoc = window.ReceiptTemplates.generateThermalReceipt(sample, store, false);
    }, 150);
}
document.addEventListener('input', (e) => {
    if (_receiptLiveFields[e.target.id]) renderReceiptLivePreview();
});
document.addEventListener('change', (e) => {
    if (_receiptLiveFields[e.target.id] || _receiptLiveChecks.includes(e.target.id) || e.target.id === 'settingQRFile') renderReceiptLivePreview();
});

// -------------------------------------------------------------------
// OFFERS MANAGEMENT
// -------------------------------------------------------------------

async function _renderOffers(offers) {
    const arr = Array.isArray(offers) ? offers : (offers && typeof offers === 'object' ? Object.values(offers) : []);
    const list = document.getElementById('offersList');
    const noMsg = document.getElementById('noOffersMsg');
    if (!list) return;

    if (arr.length === 0) {
        list.innerHTML = '';
        if (noMsg) noMsg.classList.remove('hidden');
        return;
    }
    if (noMsg) noMsg.classList.add('hidden');

    list.innerHTML = arr.map((o, i) => `
        <div class="offer-row">
            <div class="offer-row-fields">
                <input type="text" class="offer-title-input form-input-small" data-offer-idx="${i}" value="${(o.title || '').replace(/"/g, '&quot;')}" placeholder="Offer title">
                <input type="text" class="offer-desc-input form-input-small" data-offer-idx="${i}" value="${(o.description || '').replace(/"/g, '&quot;')}" placeholder="Description (optional)">
                <input type="text" class="offer-code-input form-input-small" data-offer-idx="${i}" value="${(o.code || '').replace(/"/g, '&quot;')}" placeholder="Promo code (optional)">
            </div>
            <button type="button" class="btn-icon-danger offer-remove-btn" data-offer-idx="${i}" title="Remove offer">
                <i data-lucide="x" class="icon-14"></i>
            </button>
        </div>`).join('');

    await refreshIcons(list);

    list.querySelectorAll('.offer-remove-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            const all = _readOffersFromDOM();
            all.splice(Number(btn.dataset.offerIdx), 1);
            _renderOffers(all);
            markSettingsDirty(true);
        });
    });
}

document.getElementById('btnAddOffer')?.addEventListener('click', () => {
    const all = _readOffersFromDOM();
    all.push({ title: '', description: '', code: '' });
    _renderOffers(all);
    markSettingsDirty(true);
    const list = document.getElementById('offersList');
    const lastTitle = list?.querySelector('.offer-title-input:last-of-type');
    if (lastTitle) lastTitle.focus();
});

function _readOffersFromDOM() {
    const offers = [];
    document.querySelectorAll('#offersList .offer-row').forEach(row => {
        offers.push({
            title: row.querySelector('.offer-title-input')?.value?.trim() || '',
            description: row.querySelector('.offer-desc-input')?.value?.trim() || '',
            code: row.querySelector('.offer-code-input')?.value?.trim() || ''
        });
    });
    return offers;
}

// --- MULTI-TAX RATES ---
async function _renderTaxRates(rates) {
    const container = document.getElementById('dineinTaxRates');
    if (!container) return;
    const arr = Array.isArray(rates) ? rates : [];
    if (arr.length === 0) {
        container.innerHTML = '<div class="text-muted fs-12 mb-8">No tax rates configured. Tax is disabled or add a rate below.</div>';
        return;
    }
container.innerHTML = arr.map((r, i) => `
        <div class="flex-row flex-center flex-gap-8 mb-8" data-tax-idx="${i}">
            <input type="text" class="form-input mb-0 tax-rate-name" data-idx="${i}" value="${(r.name || '').replace(/"/g, '"')}" placeholder="Name (e.g. CGST)" maxlength="20" style="flex:1;min-width:0;">
            <input type="number" class="form-input mb-0 tax-rate-pct" data-idx="${i}" value="${parseFloat(r.rate) || ''}" placeholder="%" min="0" max="100" step="0.5" style="width:70px;">
            <button type="button" class="btn-icon-danger tax-rate-remove" data-idx="${i}" title="Remove this tax" style="background:none;border:none;color:#ef4444;cursor:pointer;padding:4px;"><i data-lucide="x" class="icon-14"></i></button>
        </div>`).join('');
    await refreshIcons(container);
    container.querySelectorAll('.tax-rate-name, .tax-rate-pct').forEach(el => {
        el.addEventListener('input', () => markSettingsDirty(true));
    });
    container.querySelectorAll('.tax-rate-remove').forEach(btn => {
        btn.addEventListener('click', () => {
            const idx = Number(btn.dataset.idx);
            const rates = _readTaxRates();
            rates.splice(idx, 1);
            _renderTaxRates(rates);
            markSettingsDirty(true);
        });
    });
}

function _readTaxRates() {
    const container = document.getElementById('dineinTaxRates');
    if (!container) return [];
    return Array.from(container.querySelectorAll('[data-tax-idx]')).map(row => ({
        name: row.querySelector('.tax-rate-name')?.value?.trim() || '',
        rate: parseFloat(row.querySelector('.tax-rate-pct')?.value) || 0
    })).filter(r => r.name && r.rate > 0);
}

document.getElementById('btnAddTaxRate')?.addEventListener('click', () => {
    const rates = _readTaxRates();
    rates.push({ name: '', rate: 5 });
    _renderTaxRates(rates);
    markSettingsDirty(true);
    const container = document.getElementById('dineinTaxRates');
    const lastInput = container?.querySelector('.tax-rate-name:last-of-type');
    if (lastInput) lastInput.focus();
});

// -------------------------------------------------------------------
// BLOCKED NUMBERS MANAGEMENT
// -------------------------------------------------------------------
// The block list has ONE owner: Admin/js/chat-contacts.js. It used to live
// here behind `window.__blockedNumbers`, a global read by the Chat tab — but
// this module is LAZILY imported, so the Chat tab found the global undefined
// until the admin had opened Settings once. The Chat tab now owns its own
// read/write and both tabs share the same live list (and the same canonical
// digit form the bot's isBlockedJid() actually matches).

async function _loadBlockedNumbers() {
    await loadBlockedList();
    _renderBlockedNumbers();
}

function _renderBlockedNumbers() {
    const list = document.getElementById('blockedList');
    const emptyMsg = document.getElementById('blockedEmptyMsg');
    if (!list) return;

    const blockedNumbersCache = blockedContacts.list;
    if (blockedNumbersCache.length === 0) {
        list.innerHTML = '';
        if (emptyMsg) emptyMsg.classList.remove('hidden');
        return;
    }
    if (emptyMsg) emptyMsg.classList.add('hidden');

    list.innerHTML = blockedNumbersCache.map((num, i) => `
        <div class="blocked-number-row" style="display:flex;align-items:center;gap:8px;padding:8px 10px;background:rgba(239,68,68,.04);border:1px solid rgba(239,68,68,.15);border-radius:8px;margin-bottom:6px">
            <i data-lucide="shield-off" style="width:14px;height:14px;color:#ef4444;flex:none"></i>
            <span style="flex:1;font-size:13px;font-family:monospace">+${escapeHtml(num)}</span>
            <button class="btn-icon-danger" data-action="remove-blocked-number" data-idx="${i}" title="Remove from blocklist" style="flex:none">
                <i data-lucide="x" style="width:14px;height:14px"></i>
            </button>
        </div>`).join('');
    refreshIcons(list);
}

document.addEventListener('click', async (e) => {
    const addBtn = e.target.closest('[data-action="add-blocked-number"]');
    if (addBtn) {
        const input = document.getElementById('blockedNumberInput');
        if (!input) return;
        let raw = input.value.replace(/\D/g, '');
        if (raw.length === 10) raw = '91' + raw;
        if (raw.length !== 12 || !raw.startsWith('91')) {
            showToast('Enter a valid 10-digit Indian number', 'error');
            return;
        }
        try {
            const changed = await blockedContacts.block(raw);
            if (!changed) {
                showToast('Number already blocked', 'error');
                return;
            }
            showToast('Blocked numbers updated', 'success');
        } catch (err) {
            showToast('Failed to save blocked numbers', 'error');
            return;
        }
        _renderBlockedNumbers();
        input.value = '';
        markSettingsDirty(true);
    }

    const removeBtn = e.target.closest('[data-action="remove-blocked-number"]');
    if (removeBtn) {
        const idx = Number(removeBtn.dataset.idx);
        const num = blockedContacts.list[idx];
        if (!num) return;
        try {
            await blockedContacts.unblock(num);
            showToast('Blocked numbers updated', 'success');
        } catch (err) {
            showToast('Failed to save blocked numbers', 'error');
            return;
        }
        _renderBlockedNumbers();
        markSettingsDirty(true);
    }
});

document.getElementById('blockedNumberInput')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
        e.preventDefault();
        document.getElementById('btnAddBlockedNumber')?.click();
    }
});

// Load blocked numbers eagerly on init AND when settings tab is shown
_loadBlockedNumbers(); // ponytail: cache must exist before any settings save
const _origShowTab = window._showTab;
if (typeof _origShowTab === 'function') {
    window._showTab = function(...args) {
        _origShowTab.apply(this, args);
        if (args[0] === 'settings') _loadBlockedNumbers();
    };
} else {
    document.addEventListener('DOMContentLoaded', () => _loadBlockedNumbers());
}

// --- Change Password ---
export async function changePassword() {
    const currentPassword = document.getElementById('currentPassword')?.value;
    const newPassword = document.getElementById('newPassword')?.value;
    const confirmPassword = document.getElementById('confirmPassword')?.value;

    if (!currentPassword || !newPassword || !confirmPassword) {
        showToast('Please fill all fields', 'warning');
        return;
    }

    if (newPassword.length < 8) {
        showToast('New password must be at least 8 characters', 'error');
        return;
    }

    if (newPassword !== confirmPassword) {
        showToast('Passwords do not match', 'error');
        return;
    }

    try {
        const btn = document.getElementById('btnChangePassword');
        const originalHTML = btn.innerHTML;
        btn.disabled = true;
        btn.innerHTML = '<i data-lucide="loader" class="icon-16 spin-icon"></i> Updating...';
        await refreshIcons(btn);

        const user = auth.currentUser;
        if (!user || !user.email) throw new Error('No authenticated user');

        // Re-authenticate before changing password
        const credential = EmailAuthProvider.credential(user.email, document.getElementById('currentPassword').value);
        await reauthenticateWithCredential(user, credential);

        // Update password
        await user.updatePassword(newPassword);

        // Clear inputs
        document.getElementById('currentPassword').value = '';
        document.getElementById('newPassword').value = '';
        document.getElementById('confirmPassword').value = '';
        document.getElementById('passwordMatchHint').textContent = '';

        showToast('Password updated successfully', 'success');
    } catch (e) {
        console.error('[Settings] Password change failed:', e);
        const friendly = {
            'auth/wrong-password': 'Current password is incorrect',
            'auth/weak-password': 'New password is too weak (min 8 chars)',
            'auth/requires-recent-login': 'Please log in again and try again'
        }[e.code] || 'Failed to change password. Please try again.';
        showToast(friendly, 'error');
    } finally {
        const btn = document.getElementById('btnChangePassword');
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = '<i data-lucide="lock" class="icon-16"></i> Update Password';
            await refreshIcons(btn);
        }
    }
}

// --- Password Match Hint ---
export function initSettingsPasswordMatch() {
    const newPassword = document.getElementById('newPassword');
    const confirmPassword = document.getElementById('confirmPassword');
    const hint = document.getElementById('passwordMatchHint');
    
    if (!newPassword || !confirmPassword || !hint) return;
    
    const checkMatch = () => {
        if (!confirmPassword.value) {
            hint.textContent = '';
            hint.style.color = '';
            return;
        }
        if (newPassword.value === confirmPassword.value) {
            hint.textContent = '✓ Passwords match';
            hint.style.color = 'var(--success)';
        } else {
            hint.textContent = '✗ Passwords do not match';
            hint.style.color = 'var(--error)';
        }
    };
    
    newPassword.addEventListener('input', checkMatch);
    confirmPassword.addEventListener('input', checkMatch);
}

document.addEventListener('DOMContentLoaded', () => {
    initSettingsPasswordMatch();
    initCustomerAppCard();
});
