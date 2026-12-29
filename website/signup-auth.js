/**
 * Signup authentication — the ONLY place the restaurant signup password goes.
 *
 * Before 2026-11-06 the signup page PUT the plaintext password into
 * Realtime Database (`onboardingSecrets/{reqKey}`) and the approval API read
 * it back to create the Firebase Auth user, then echoed it into the Supreme
 * Admin UI. This module removes the database leg entirely: the password goes
 * browser -> Firebase Auth over TLS, and Firebase stores a salted scrypt
 * hash. Nothing else ever sees it.
 *
 * The dashboard-origin form keeps its Firebase Auth session for Admin. The
 * marketing-origin fallback uses a named, in-memory session.
 */
import { getApps, initializeApp } from 'https://www.gstatic.com/firebasejs/10.7.1/firebase-app.js';
import {
    getAuth,
    setPersistence,
    inMemoryPersistence,
    browserLocalPersistence,
    createUserWithEmailAndPassword,
    signInWithEmailAndPassword,
    signOut,
} from 'https://www.gstatic.com/firebasejs/10.7.1/firebase-auth.js';
import { getDatabase, onValue, ref, get } from 'https://www.gstatic.com/firebasejs/10.7.1/firebase-database.js';

// Public web config — same project the Admin dashboard uses. Not a secret.
const firebaseConfig = {
    apiKey: 'AIzaSyCaVoTjl9_ZT8RECxUUxiBGSZE3G2jTdF4',
    authDomain: 'foodhubbie-10.firebaseapp.com',
    databaseURL: 'https://foodhubbie-10-default-rtdb.firebaseio.com',
    projectId: 'foodhubbie-10',
    storageBucket: 'foodhubbie-10.firebasestorage.app',
    messagingSenderId: '372428105696',
    appId: '1:372428105696:web:a3a979191a5cf94569ed85',
};

const APP_NAME = 'fh-signup';
let _authPromise = null;
const dashboardSignup = () => location.origin === 'https://app.foodhubbie.in'
    && document.getElementById('signupForm')?.hasAttribute('data-keep-session');

function signupAuth() {
    if (!_authPromise) {
        const keepSession = dashboardSignup();
        const name = keepSession ? '[DEFAULT]' : APP_NAME;
        const app = getApps().find(candidate => candidate.name === name)
            || (keepSession ? initializeApp(firebaseConfig) : initializeApp(firebaseConfig, name));
        const auth = getAuth(app);
        _authPromise = setPersistence(auth, keepSession ? browserLocalPersistence : inMemoryPersistence).then(() => auth);
    }
    return _authPromise;
}

/** Create the account. Resolves { uid }. Throws an Error with Firebase's `code`. */
export async function createAccount(email, password) {
    const auth = await signupAuth();
    const cred = await createUserWithEmailAndPassword(auth, String(email).trim(), password);
    const uid = cred.user.uid;
    if (!dashboardSignup()) await signOut(auth).catch(() => {});
    return { uid };
}

/**
 * Retry/resume path. The email already has an account (the applicant may have
 * reloaded after a failed submit); proving the password proves ownership.
 * Resolves { uid } or throws with `auth/invalid-credential` / `auth/wrong-password`.
 */
export async function signInExisting(email, password) {
    const auth = await signupAuth();
    const cred = await signInWithEmailAndPassword(auth, String(email).trim(), password);
    const uid = cred.user.uid;
    if (!dashboardSignup()) await signOut(auth).catch(() => {});
    return { uid };
}

export async function prepareDashboard(uid, requestKey) {
    const auth = await signupAuth();
    const user = auth.currentUser;
    if (!user || user.uid !== uid || !dashboardSignup()) throw new Error('Sign in to continue');
    const db = getDatabase(auth.app);
    if (requestKey) {
        const endpoint = 'https://us-central1-foodhubbie-10.cloudfunctions.net/tenantOnboarding/api/signup/provision';
        // The scheduled watcher processes the same saved request if this call fails.
        void user.getIdToken().then(token => fetch(endpoint, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ requestKey }),
            signal: AbortSignal.timeout(12000),
        })).catch(() => {});
    }
    return new Promise(resolve => {
        let stopIndex;
        const stop = onValue(ref(db, `admins/${uid}`), snapshot => {
            const profile = snapshot.val();
            stopIndex?.();
            if (!profile?.outlet || auth.currentUser?.uid !== uid) return;
            stopIndex = onValue(ref(db, `outletIndex/${profile.outlet}`), index => {
                if (auth.currentUser?.uid === uid && index.exists()
                    && (!profile.businessId || index.val().bid === profile.businessId)) finish(true);
            }, () => finish(false));
        }, () => finish(false));
        const timer = setTimeout(() => finish(false), 125000);
        function finish(ready) {
            clearTimeout(timer);
            stop();
            stopIndex?.();
            resolve(ready);
        }
    });
}

export async function existingDashboard(uid) {
    const auth = await signupAuth();
    if (auth.currentUser?.uid !== uid || !dashboardSignup()) return false;
    const db = getDatabase(auth.app);
    const profile = (await get(ref(db, `admins/${uid}`))).val();
    if (!profile?.outlet) return false;
    const index = (await get(ref(db, `outletIndex/${profile.outlet}`))).val();
    return Boolean(index && (!profile.businessId || index.bid === profile.businessId));
}
