import { initializeApp } from 'firebase/app'
import { initializeAppCheck, ReCaptchaEnterpriseProvider } from 'firebase/app-check'
import { getFirestore } from 'firebase/firestore'
import { getAuth } from 'firebase/auth'
import { getStorage } from 'firebase/storage'

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
}

const app = initializeApp(firebaseConfig)

// ── Firebase App Check (reCAPTCHA Enterprise) ──────────────────────────────
// Attaches a token proving requests come from our real website. It only blocks
// anything once enforcement is turned ON per product in the Firebase console — until
// then (monitor mode) it just reports verified vs. unverified traffic.
// Must be initialised BEFORE Firestore / Storage / Auth are used.
// Skipped when the site key isn't configured, so the site works without it.
const appCheckSiteKey = import.meta.env.VITE_RECAPTCHA_ENTERPRISE_SITE_KEY
if (appCheckSiteKey && typeof window !== 'undefined') {
  // Optional: a debug token for local dev / automated tests (register it in the console).
  if (import.meta.env.DEV && import.meta.env.VITE_APPCHECK_DEBUG_TOKEN) {
    self.FIREBASE_APPCHECK_DEBUG_TOKEN = import.meta.env.VITE_APPCHECK_DEBUG_TOKEN
  }
  try {
    initializeAppCheck(app, {
      provider: new ReCaptchaEnterpriseProvider(appCheckSiteKey),
      isTokenAutoRefreshEnabled: true,
    })
  } catch (err) {
    console.error('App Check init failed:', err)
  }
}

export const db = getFirestore(app)
export const auth = getAuth(app)
export const storage = getStorage(app)
