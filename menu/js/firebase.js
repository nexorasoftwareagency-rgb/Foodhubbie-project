/**
 * Menu/js/firebase.js
 * Public, unauthenticated Firebase client for the customer-facing menu app.
 *
 * SECURITY MODEL (see Commands & Guidance doc for the full rules JSON):
 *   - tables: read-only, world-readable (token lookup happens client-side
 *     by scanning for a matching .token field — see session.js)
 *   - tableSessions: create + limited update only (no delete from here)
 *   - orders: create-only (no update/delete from this client — staff-only)
 *   - tableRequests: create-only
 *
 * This file intentionally does NOT use Firebase Auth for the QR dine-in app.
 * Access control is enforced entirely by Realtime Database Security Rules,
 * not by a login wall, since customers must never need to sign in to order food.
 *
 * ONE scoped exception: delivery direct mode (bare delivery.html URL with no
 * bot-issued webview token) mints its own one-time token via Firebase
 * ANONYMOUS Auth at checkout — see mintAnonWebviewToken() below. This is the
 * "trusted path" that lets the orders security rule verify a fresh, unused
 * token without exposing token creation to arbitrary unauthenticated writes.
 */
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-app.js";
import {
    getDatabase, ref, get, onValue, set, push, update, runTransaction,
    query, orderByChild, equalTo
} from "https://www.gstatic.com/firebasejs/10.7.1/firebase-database.js";
import { getAuth, signInAnonymously } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-auth.js";

// Paste the SAME config values used in Admin/firebase-config.js.
// This is safe to expose publicly — Firebase config is not a secret,
// access control lives in the Security Rules, not in this object.
const firebaseConfig = {
    apiKey: "AIzaSyCaVoTjl9_ZT8RECxUUxiBGSZE3G2jTdF4",
    authDomain: "foodhubbie-10.firebaseapp.com",
    databaseURL: "https://foodhubbie-10-default-rtdb.firebaseio.com",
    projectId: "foodhubbie-10",
    storageBucket: "foodhubbie-10.firebasestorage.app",
    messagingSenderId: "372428105696",
    appId: "1:372428105696:web:a3a979191a5cf94569ed85"
};

export const app = initializeApp(firebaseConfig);
export const db = getDatabase(app);

// ---------------------------------------------------------------
// Real connection state — same .info/connected pattern already
// proven in Admin/js/firebase.js. Lets app.js tell "genuinely
// offline" apart from "just a slow first connection" instead of
// guessing off a fixed timer.
// ---------------------------------------------------------------
let _fbConnected = false;
let warningTimer;
function showMenuConnection(){
    clearTimeout(warningTimer);
    const previous=document.getElementById('fhMenuSync');
    if(_fbConnected && navigator.onLine!==false){
        if(previous){
            previous.textContent='Connection restored';
            previous.style.background='#14543a';
            warningTimer=setTimeout(()=>previous.remove(),3500);
        }
        return;
    }
    warningTimer=setTimeout(()=>{
        if(!document.body)return;
        const banner=previous || document.createElement('div');
        banner.id='fhMenuSync';
        banner.setAttribute('role','status');
        banner.style.cssText='position:fixed;top:env(safe-area-inset-top,0);left:0;right:0;padding:9px 12px;background:#872313;color:white;text-align:center;font:600 13px/1.4 system-ui;pointer-events:none;z-index:15000';
        banner.textContent=(navigator.onLine===false?'Offline':'Reconnecting')+' · Check your order status before ordering again.';
        if(!previous)document.body.append(banner);
    },navigator.onLine===false?0:2500);
}
if(typeof window.addEventListener==='function'){
    window.addEventListener('offline',showMenuConnection);
    window.addEventListener('online',showMenuConnection);
}
onValue(ref(db, '.info/connected'), (snap) => {
    _fbConnected = snap.val() === true;
    if(typeof document!=='undefined' && document.getElementById)showMenuConnection();
});
export function isConnected() {
    return _fbConnected;
}

// ---------------------------------------------------------------
// Tenant resolution — parsed once from the URL:
//   ?o=outletId&b=businessId
// OUTLET = `o` query param or first path segment
// BUSINESS_ID = `b` query param, or the legacy outlet map below
// NO default outlet — bare links must not silently point to any
// specific restaurant. Multi-business SaaS: every restaurant is
// identified by its own ?b= (business) + ?o= (outlet) pair.
// ---------------------------------------------------------------
const _qs = new URLSearchParams(window.location.search);
const _queryOutlet = _qs.get('o');
const _queryBusiness = _qs.get('b');
const pathParts = window.location.pathname.split('/').filter(Boolean);
// pathParts[0] is only a real outlet when it isn't a filename: opening
// /index.html directly must NOT make OUTLET == "index.html" (that poisons
// every RTDB path, e.g. businesses/.../outlets/index.html/...).
const pathOutlet = pathParts[0] && !pathParts[0].includes('.') && pathParts[0] !== 'index.html' ? pathParts[0] : undefined;
export const OUTLET = _queryOutlet || pathOutlet || '';
// Printed table QRs from before 2026-09-22 put the outlet in the path and carry
// no ?b=; without this fallback they read `businesses//…` → PERMISSION_DENIED,
// which the boot blamed on the customer's connection. Links built since then
// always carry ?b= & ?o=, so this is legacy-only. Bot twin:
// bot/helpers/outlet-resolution.js (Node CommonJS — can't share this module).
const BUSINESS_BY_OUTLET = { pizza: 'roshani-pizza', cake: 'roshani-cake' };
export const BUSINESS_ID = _queryBusiness || BUSINESS_BY_OUTLET[OUTLET] || '';
// True when the URL cannot identify one restaurant+outlet pair: no ?b=/?o= and
// no legacy outlet in the path to fall back on. A bare link shows the Customer
// App features page instead of guessing a tenant. ?t= links bypass this —
// app.js then refuses any token link that still names no tenant.
export const LINK_INCOMPLETE = (!BUSINESS_ID || !OUTLET) && !_qs.get('t');

export function outletRef(path) {
    return ref(db, `businesses/${BUSINESS_ID}/outlets/${OUTLET}/${path}`);
}

// ---------------------------------------------------------------
// Anonymous webview-token mint — delivery DIRECT mode only.
// A bare delivery.html URL (no ?token= from the bot) cannot pass the
// orders rule gate (webviewTokens/{token}/used == false), so at checkout
// we sign in anonymously and create our own one-time token. The rules
// only allow this exact shape, create-only, tied to the signer's uid:
//   phone == 'anonymous', used == false, anonUid == auth.uid
// Bot-issued tokens (real customer phone) are unaffected — they are
// created by the admin-SDK bot, which bypasses rules.
// Minting happens lazily at checkout (not at boot) so the token is
// always fresh and only actual orderers hit Anonymous Auth.
// ---------------------------------------------------------------
export async function mintAnonWebviewToken() {
    const auth = getAuth(app);
    const cred = await signInAnonymously(auth);
    const token = 'anon' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    await set(outletRef(`webviewTokens/${token}`), {
        phone: 'anonymous',
        createdAt: new Date().toISOString(),
        used: false,
        anonUid: cred.user.uid,
    });
    return token;
}

// Anonymous sign-in for the restaurant app's own orders. The orders rule for
// source 'APP' requires an anonymous-auth caller and appUid == auth.uid, so a
// stray unauthenticated script cannot create orders. No customer login is
// involved (the phone number remains the customer's identifier).
//
// One in-flight promise: several callers race here on first use (device
// registration, profile sync, checkout). Firebase's signInAnonymously is NOT
// idempotent under concurrency — without this, each racer created a separate
// anonymous user, the device registered under one uid and the order was
// written by another (rules: permission_denied), and first-phone-wins then
// locked the real customer out of their own number.
let _anonPending = null;
export async function ensureAnonAuth() {
    const auth = getAuth(app);
    if (auth.currentUser) return auth.currentUser;
    if (!_anonPending) {
        _anonPending = (async () => {
            try { await auth.authStateReady(); } catch (e) { /* older SDK */ }
            return auth.currentUser || (await signInAnonymously(auth)).user;
        })().finally(() => { _anonPending = null; });
    }
    return _anonPending;
}

export { ref, get, onValue, set, push, update, runTransaction, query, orderByChild, equalTo };
