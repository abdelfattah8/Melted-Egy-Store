// Small read cache for data that rarely changes (settings, active offers, flavors,
// extras). Each visitor reads these once per 10 minutes per browser tab instead of on
// every page view, which keeps Firestore reads (and the bill) flat under heavy traffic.
//
// Admin pages call invalidateCache() after saving, so the admin always sees fresh data.
// Customers see admin changes within at most 10 minutes (or immediately in a new tab).

import { collection, doc, getDoc, getDocs, limit, query, where } from 'firebase/firestore'
import { db } from '../firebase/config.jsx'

const TTL_MS   = 10 * 60 * 1000
const PREFIX   = 'melted_cache:'
const inflight = {}

function read(key) {
  try {
    const raw = sessionStorage.getItem(PREFIX + key)
    if (!raw) return undefined
    const { at, data } = JSON.parse(raw)
    return Date.now() - at < TTL_MS ? data : undefined
  } catch { return undefined }
}

function write(key, data) {
  try { sessionStorage.setItem(PREFIX + key, JSON.stringify({ at: Date.now(), data })) } catch { /* storage full / private mode */ }
}

/** Returns cached data for `key`, or runs `loader` once (concurrent callers share it). */
export function cached(key, loader) {
  const hit = read(key)
  if (hit !== undefined) return Promise.resolve(hit)
  if (!inflight[key]) {
    inflight[key] = loader()
      .then(data => { write(key, data); return data })
      .finally(() => { delete inflight[key] })
  }
  return inflight[key]
}

/** Drop cached entries whose key starts with `prefix` (all entries when omitted). */
export function invalidateCache(prefix = '') {
  try {
    Object.keys(sessionStorage)
      .filter(k => k.startsWith(PREFIX + prefix))
      .forEach(k => sessionStorage.removeItem(k))
  } catch { /* ignore */ }
}

/** settings/main document data, or null. */
export function getSettings() {
  return cached('settings/main', async () => {
    const snap = await getDoc(doc(db, 'settings', 'main'))
    return snap.exists() ? snap.data() : null
  })
}

/** Active offers ({ id, ...data }). */
export function getActiveOffers() {
  return cached('offers/active', async () => {
    const snap = await getDocs(query(collection(db, 'offers'), where('active', '==', true), limit(50)))
    return snap.docs.map(d => ({ id: d.id, ...d.data() }))
  })
}

/** A whole small collection (flavors / extras), capped. */
export function getSmallCollection(name) {
  return cached(`collection/${name}`, async () => {
    const snap = await getDocs(query(collection(db, name), limit(500)))
    return snap.docs.map(d => ({ id: d.id, ...d.data() }))
  })
}
