import { useEffect, useState, useMemo } from 'react'
import { useSearchParams } from 'react-router-dom'
import { collection, getDocs, query, where, limit } from 'firebase/firestore'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faCookieBite, faWandMagicSparkles, faMagnifyingGlass, faBoxOpen } from '@fortawesome/free-solid-svg-icons'
import { db } from '../firebase/config.jsx'
import { byDisplayOrder } from '../utils/displayOrder.js'
import ProductCard from '../components/ProductCard.jsx'
import CategoryMenu from '../components/CategoryMenu.jsx'
import SearchBar from '../components/SearchBar.jsx'
import { InlineLoader } from '../components/Loader.jsx'
import SEO from '../components/SEO.jsx'
import { useCategories, loadCategories } from '../hooks/useCatalog.js'
import { availableBoxItems, categoryIcon, categoryLabel, categoryMap, isCategoryVisible } from '../utils/categories.js'

// Safety cap on how many products one query can return (cost control).
const PRODUCT_LIMIT = 300

// Tabs: All | New | <visible categories, admin order> | Bites | Boxes.
// Category tabs come from the admin-managed categories (src/utils/categories.js);
// until those exist the original four are used, so the row looks exactly as before.
const FIXED_FIRST = [
  { key: 'all', label: 'All', icon: null },
  { key: 'new', label: 'New', icon: faWandMagicSparkles },
]
const FIXED_LAST = [
  { key: 'bites', label: 'Bites', icon: faCookieBite },
  { key: 'boxes', label: 'Boxes', icon: faBoxOpen },
]
const TYPE_TABS = ['bites', 'boxes']   // these get a category sub-filter row

// ?cat= → { tab, sub }. Legacy links: products → all, products-cookies → cookies,
// bites-cookies → bites + cookies sub-filter, boxes-cheesecake → boxes + cheesecake.
// Unknown or hidden categories → all (while categories are still loading, a slug is
// trusted so links to a new category don't bounce to All).
function parseCat(raw, rawSub, visibleSlugs, loading) {
  if (!raw || raw === 'products') return { tab: 'all', sub: '' }
  if (raw.startsWith('products-')) raw = raw.slice('products-'.length)
  for (const t of TYPE_TABS) {
    if (raw === t || raw.startsWith(t + '-')) {
      const sub = rawSub || raw.slice(t.length + 1)
      return { tab: t, sub: sub && (loading || visibleSlugs.includes(sub)) ? sub : '' }
    }
  }
  if (raw === 'new') return { tab: 'new', sub: '' }
  if (visibleSlugs.includes(raw) || (loading && /^[a-z0-9-]+$/.test(raw))) return { tab: raw, sub: '' }
  return { tab: 'all', sub: '' }
}

const SEO_TITLES = {
  all:   'Shop — Cookies, Brownies & Desserts',
  new:   'New Items — Melted Egypt',
  bites: 'Bites — Cookie & Brownie Bites',
  boxes: 'Boxes — Gift Boxes',
}

export default function Shop() {
  const [products,    setProducts]    = useState([])
  const [loading,     setLoading]     = useState(true)
  const [soldOutBoxes, setSoldOutBoxes] = useState(() => new Set())   // boxes with nothing left to choose
  const [searchQuery, setSearchQuery] = useState('')
  const [searchParams, setSearchParams] = useSearchParams()

  const { visible: visibleCats, map: catMap, loading: catsLoading } = useCategories()
  const visibleSlugs = visibleCats.map(c => c.slug)
  const { tab: activeCategory, sub: activeSub } = parseCat(searchParams.get('cat'), searchParams.get('sub'), visibleSlugs, catsLoading)
  const isCategoryTab = !FIXED_FIRST.some(t => t.key === activeCategory) && !TYPE_TABS.includes(activeCategory)
  // A category can be shown as a menu list instead of cards (admin → Categories)
  const menuCategory = isCategoryTab && catMap[activeCategory]?.displayStyle === 'menu' ? catMap[activeCategory] : null
  const TABS = [
    ...FIXED_FIRST,
    ...visibleCats.map(c => ({ key: c.slug, label: c.name, icon: categoryIcon(c.slug) })),
    ...FIXED_LAST,
  ]

  useEffect(() => {
    let cancelled = false   // a slower, older tab request must not overwrite this one
    async function load() {
      setLoading(true)
      try {
        // All Firestore queries use only the same index paths already in use.
        // Type discrimination (bites vs boxes) is applied client-side.
        let q
        if (activeCategory === 'new') {
          q = query(collection(db, 'products'), where('available', '==', true), where('isNew', '==', true), limit(PRODUCT_LIMIT))
        } else if (isCategoryTab) {
          q = query(collection(db, 'products'), where('category', '==', activeCategory), where('available', '==', true), limit(PRODUCT_LIMIT))
        } else {
          q = query(collection(db, 'products'), where('available', '==', true), limit(PRODUCT_LIMIT))
        }

        const [snap, cats] = await Promise.all([getDocs(q), loadCategories()])
        if (cancelled) return
        const loadedMap = categoryMap(cats.list)
        const fetched   = snap.docs.map(d => ({ id: d.id, ...d.data() }))
        // Products of a hidden category are not shown to customers
        let results = fetched.filter(p => isCategoryVisible(p.category, loadedMap))

        // This response holds every available product of the boxes shown (except on the
        // New tab, or if the safety cap was hit), so sold-out boxes can be marked for free.
        const complete = activeCategory !== 'new' && fetched.length < PRODUCT_LIMIT
        setSoldOutBoxes(new Set(complete
          ? results.filter(p => p.type === 'box' && !availableBoxItems(p, fetched, loadedMap).length).map(p => p.id)
          : []))

        // Category tabs show plain products AND boxes of that category — only
        // bites are excluded (they live in their own tab).
        if (isCategoryTab)                 results = results.filter(p => p.type !== 'bite')
        if (activeCategory === 'bites')    results = results.filter(p => p.type === 'bite')
        if (activeCategory === 'boxes')    results = results.filter(p => p.type === 'box')

        // Client-side sort by the admin-controlled display order (project avoids
        // Firestore orderBy); un-ordered docs fall back to the end by price
        results.sort(byDisplayOrder)

        setProducts(results)
      } catch (err) { console.error(err) }
      if (!cancelled) setLoading(false)
    }
    load()
    return () => { cancelled = true }
  }, [activeCategory, isCategoryTab])

  // Bites / Boxes sub-filter: visible categories (admin order) that have items here
  const subCats = !loading && TYPE_TABS.includes(activeCategory)
    ? visibleCats.filter(c => products.some(p => p.category === c.slug))
    : []

  const filtered = useMemo(() => {
    const subFiltered = activeSub ? products.filter(p => p.category === activeSub) : products
    if (!searchQuery.trim()) return subFiltered
    const q = searchQuery.toLowerCase()
    return subFiltered.filter(p =>
      p.name.toLowerCase().includes(q) ||
      (p.description || '').toLowerCase().includes(q) ||
      categoryLabel(p.category, catMap).toLowerCase().includes(q)
    )
  }, [products, activeSub, searchQuery, catMap])

  function setTab(key) {
    setSearchQuery('')
    setSearchParams(key === 'all' ? {} : { cat: key })
  }

  function setSub(slug) {
    setSearchQuery('')
    setSearchParams(slug ? { cat: activeCategory, sub: slug } : { cat: activeCategory })
  }

  return (
    <div className="shop-page">
      <SEO
        title={SEO_TITLES[activeCategory] || (isCategoryTab ? `${TABS.find(t => t.key === activeCategory)?.label || 'Shop'} — Melted Egypt` : SEO_TITLES.all)}
        description="Order handcrafted cookies, fudgy brownies, cheesecake and tiramisu. Fresh baked to order and delivered across Cairo & Giza."
        path="/shop"
      />
      <div className="shop-header">
        <h1>Our Menu</h1>
        <p>Choose from our handcrafted selection of cookies &amp; desserts</p>
      </div>

      {/* Search */}
      <div style={{ marginBottom: 24 }}>
        <SearchBar onSearch={setSearchQuery} placeholder="Search cookies, brownies, cheesecake..." />
      </div>

      {/* ── Tabs: All | New | <categories> | Bites | Boxes ── */}
      <div className="category-tabs" style={{ marginBottom: subCats.length > 1 ? 16 : 44 }}>
        {TABS.map(c => (
          <button
            key={c.key}
            className={`category-tab ${activeCategory === c.key ? 'active' : ''}`}
            onClick={() => setTab(c.key)}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
          >
            {c.icon && <FontAwesomeIcon icon={c.icon} style={{ fontSize: 13 }} />}
            {c.label}
          </button>
        ))}
      </div>

      {/* ── Sub-filter under Bites / Boxes: by category (only when there's a choice) ── */}
      {subCats.length > 1 && (
        <div className="shop-subtabs" role="group" aria-label="Filter by category" style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 36 }}>
          {[{ slug: '', name: `All ${activeCategory === 'bites' ? 'bites' : 'boxes'}` }, ...subCats].map(c => (
            <button
              key={c.slug || 'all'}
              className={`category-tab shop-subtab ${activeSub === c.slug ? 'active' : ''}`}
              onClick={() => setSub(c.slug)}
              style={{ padding: '7px 18px', fontSize: 13 }}
            >
              {c.name}
            </button>
          ))}
        </div>
      )}

      {/* ── Results ── */}
      {loading ? (
        <InlineLoader text="Loading products..." />
      ) : filtered.length === 0 ? (
        <div className="empty-state">
          <span className="empty-icon">
            {searchQuery
              ? <FontAwesomeIcon icon={faMagnifyingGlass} style={{ fontSize: 64, color: 'var(--brown-light)' }} />
              : <FontAwesomeIcon icon={activeCategory === 'boxes' ? faBoxOpen : faCookieBite} style={{ fontSize: 64, color: 'var(--brown-light)' }} />
            }
          </span>
          <h3>{searchQuery ? `No results for "${searchQuery}"` : 'No products available right now'}</h3>
          <p>{searchQuery ? 'Try a different search term' : 'Check back soon!'}</p>
        </div>
      ) : (
        <>
          {searchQuery && (
            <p style={{ marginBottom: 20, color: 'var(--text-light)', fontSize: 14 }}>
              {filtered.length} result{filtered.length !== 1 ? 's' : ''} for "<strong>{searchQuery}</strong>"
            </p>
          )}
          {menuCategory ? (
            <CategoryMenu category={menuCategory} products={filtered} unavailableIds={soldOutBoxes} />
          ) : (
            <div className="products-grid">
              {filtered.map(p => <ProductCard key={p.id} product={p} boxUnavailable={soldOutBoxes.has(p.id)} />)}
            </div>
          )}
        </>
      )}
    </div>
  )
}
