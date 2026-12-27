import { useEffect, useState } from 'react'
import { getSmallCollection, getCategories, invalidateCache } from '../utils/firestoreCache.js'
import { DEFAULT_CATEGORIES, categoryMap } from '../utils/categories.js'

// Module-level cache: flavors/extras are small, rarely-changing lists read by every
// product card, so fetch each collection once per page load and share the promise.
// getSmallCollection() also keeps them in sessionStorage for 10 minutes, so page
// reloads within a visit don't re-read them.
const cache = {}

function fetchCollectionOnce(name) {
  if (!cache[name]) {
    cache[name] = getSmallCollection(name)
      .catch(err => {
        console.error(`Failed to load ${name}:`, err)
        cache[name] = null // allow a retry on next mount
        return []
      })
  }
  return cache[name]
}

function useCachedCollection(name) {
  const [items, setItems] = useState([])
  useEffect(() => {
    let cancelled = false
    fetchCollectionOnce(name).then(list => { if (!cancelled) setItems(list) })
    return () => { cancelled = true }
  }, [name])
  return items
}

/** All flavor docs ({ id, name, active }). Inactive flavors are NOT filtered here. */
export function useFlavors() { return useCachedCollection('flavors') }

/** All extra docs ({ id, name, price, active }). Inactive extras are NOT filtered here. */
export function useExtras() { return useCachedCollection('extras') }

// Categories: one shared promise for up to 10 minutes, so dozens of product cards cost
// one read — including while the collection can't be read and the defaults are used.
const CATEGORIES_TTL_MS = 10 * 60 * 1000
let categoriesPromise = null
let categoriesAt      = 0
let categoriesValue   = null   // last result, so later mounts don't flash the defaults

export function loadCategories() {
  if (!categoriesPromise || Date.now() - categoriesAt > CATEGORIES_TTL_MS) {
    categoriesAt = Date.now()
    const p = categoriesPromise = getCategories()
    p.then(r => { if (categoriesPromise === p) categoriesValue = r })
  }
  return categoriesPromise
}

/** Admin calls this after saving, so the next read in this browser tab is fresh. */
export function resetCategoriesCache() {
  invalidateCache('collection/categories')
  categoriesPromise = null
  categoriesValue   = null
}

/**
 * { categories (all, ordered), visible (visible only, ordered), map (slug → category),
 *   loading, isFallback }. Starts with the defaults so first paint never breaks.
 */
export function useCategories() {
  const [state, setState] = useState(() => categoriesValue
    ? { ...categoriesValue, loading: false }
    : { list: DEFAULT_CATEGORIES, isFallback: true, loading: true })
  useEffect(() => {
    let cancelled = false
    loadCategories().then(r => { if (!cancelled) setState({ ...r, loading: false }) })
    return () => { cancelled = true }
  }, [])
  return {
    categories: state.list,
    visible:    state.list.filter(c => c.visible),
    map:        categoryMap(state.list),
    loading:    state.loading,
    isFallback: state.isFallback,
  }
}
