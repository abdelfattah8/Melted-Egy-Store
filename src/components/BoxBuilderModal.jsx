import { useState, useEffect } from 'react'
import { createPortal } from 'react-dom'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faXmark, faBoxOpen, faCircleCheck, faMinus, faPlus, faCircleXmark } from '@fortawesome/free-solid-svg-icons'
import { collection, getDocs, query, where, limit, documentId } from 'firebase/firestore'
import { db } from '../firebase/config.jsx'
import { useCart } from '../context/CartContext.jsx'
import { InlineLoader } from './Loader.jsx'
import { loadCategories } from '../hooks/useCatalog.js'
import { boxModeOf, categoryMap, hasAllowedItems, availableBoxItems } from '../utils/categories.js'
import { byDisplayOrder } from '../utils/displayOrder.js'
import toast from 'react-hot-toast'

// Items a customer can put in this box: the admin's allowedProductIds when set (new
// boxes), otherwise every plain product of the box's category (boxes saved before that
// field existed). Only visible, in-stock items of a visible category are offered.
async function loadBoxItems(box, catMap) {
  let items
  if (hasAllowedItems(box)) {
    const ids = box.allowedProductIds
    const snaps = []
    for (let i = 0; i < ids.length; i += 30) {
      snaps.push(getDocs(query(collection(db, 'products'), where(documentId(), 'in', ids.slice(i, i + 30)))))
    }
    items = (await Promise.all(snaps)).flatMap(s => s.docs.map(d => ({ id: d.id, ...d.data() })))
  } else {
    const snap = await getDocs(query(collection(db, 'products'),
      where('category', '==', box.boxCategory || box.category), where('available', '==', true), limit(200)))
    items = snap.docs.map(d => ({ id: d.id, ...d.data() }))
  }
  return availableBoxItems(box, items, catMap).sort(byDisplayOrder)
}

// `onAdded` (optional): called instead of `onClose` after the box is added to the cart —
// lets the box_gift offer flow advance to the free-gift step. Cancel always calls `onClose`.
export default function BoxBuilderModal({ box, onClose, onAdded }) {
  const { addBoxToCart, cartItems } = useCart()
  const [flavors, setFlavors] = useState([])
  const [loading, setLoading] = useState(true)
  const [choices, setChoices] = useState(() => {
    const existing = cartItems.find(i => i.id === box.id)
    if (!existing?.boxChoices?.length) return {}
    const map = {}
    existing.boxChoices.forEach(c => { map[c.id] = c.quantity })
    return map
  })

  const isCounting    = boxModeOf(box) === 'mix'
  const boxSize       = box.boxSize || 0
  // Only one allowed item → it's pre-filled; the customer just adds the box to the cart
  const onlyItem      = !loading && flavors.length === 1 ? flavors[0] : null
  const unavailable   = !loading && (flavors.length === 0 || (isCounting && boxSize < 1))
  // Respect an active sale — same as ProductCard does for bites
  const onSale        = box.onSale && box.salePrice && box.salePrice < box.price
  const activePrice   = onSale ? box.salePrice : box.price
  const totalSelected = Object.values(choices).reduce((s, v) => s + v, 0)
  const remaining     = isCounting ? boxSize - totalSelected : (totalSelected === 1 ? 0 : 1)
  const canAdd        = !unavailable && (isCounting ? totalSelected === boxSize : totalSelected === 1)

  useEffect(() => {
    let cancelled = false
    async function load() {
      try {
        const cats  = await loadCategories()
        const items = await loadBoxItems(box, categoryMap(cats.list))
        if (cancelled) return
        setFlavors(items)
        setChoices(prev => {
          // Exactly one item on offer: fill the box with it
          if (items.length === 1) return { [items[0].id]: isCounting ? boxSize : 1 }
          // Drop earlier picks (box already in the cart) that are no longer offered,
          // or that no longer fit because the admin changed the box
          const kept  = Object.fromEntries(Object.entries(prev).filter(([id]) => items.some(f => f.id === id)))
          const total = Object.values(kept).reduce((s, v) => s + v, 0)
          return total <= (isCounting ? boxSize : 1) ? kept : {}
        })
      } catch (err) { console.error('Failed to load box items', err) }
      if (!cancelled) setLoading(false)
    }
    load()
    return () => { cancelled = true }
  }, [box.id]) // eslint-disable-line react-hooks/exhaustive-deps

  function handleFlavor(id, delta) {
    if (!isCounting) {
      setChoices(prev => prev[id] ? {} : { [id]: 1 })
      return
    }
    setChoices(prev => {
      const current  = prev[id] || 0
      const newQty   = current + delta
      if (newQty < 0) return prev
      const prevTotal = Object.values(prev).reduce((s, v) => s + v, 0)
      if (delta > 0 && prevTotal >= boxSize) return prev
      const next = { ...prev }
      if (newQty === 0) delete next[id]
      else next[id] = newQty
      return next
    })
  }

  function handleAdd() {
    if (!canAdd) return
    const choiceList = flavors
      .filter(f => choices[f.id] > 0)
      .map(f => ({ id: f.id, name: f.name, quantity: choices[f.id], imageUrl: f.imageUrl || '' }))
    addBoxToCart({ ...box, price: activePrice }, choiceList)
    toast.success(`${box.name} added to cart! 🎁`)
    if (onAdded) onAdded()
    else onClose()
  }

  const pct = isCounting && boxSize > 0 ? Math.min(100, (totalSelected / boxSize) * 100) : 0

  return createPortal(
    <div className="modal-overlay bbm-overlay" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="box-builder-modal">

        {/* ── FIXED HEADER ── */}
        <div className="bbm-header">
          <button className="bbm-close" onClick={onClose} aria-label="Close">
            <FontAwesomeIcon icon={faXmark} />
          </button>

          <div className="bbm-title-row">
            <FontAwesomeIcon icon={faBoxOpen} className="bbm-icon" />
            <h3 className="bbm-title">{box.name}</h3>
          </div>

          <p className="bbm-instruction">
            {unavailable
              ? 'This box is currently unavailable'
              : onlyItem
                ? (isCounting ? `This box comes with ${boxSize} × ${onlyItem.name} — just add it to your cart` : `This box comes with ${onlyItem.name} — just add it to your cart`)
                : isCounting
                  ? `Choose exactly ${boxSize} pieces — you can pick more than one of the same flavor`
                  : 'Pick your flavor for this box'}
          </p>

          {isCounting && !unavailable && (
            <div className="bbm-progress">
              <div className="bbm-progress-labels">
                <span className="bbm-progress-count">{totalSelected} / {boxSize} pieces</span>
                {remaining > 0
                  ? <span className="bbm-progress-remaining">Select {remaining} more</span>
                  : <span className="bbm-progress-done">
                      <FontAwesomeIcon icon={faCircleCheck} /> Box complete!
                    </span>
                }
              </div>
              <div className="bbm-progress-bar">
                <div
                  className="bbm-progress-fill"
                  style={{
                    width: `${pct}%`,
                    background: totalSelected === boxSize ? '#2E7D32' : 'var(--brown)',
                  }}
                />
              </div>
            </div>
          )}
        </div>

        {/* ── SCROLLABLE BODY ── */}
        <div className="bbm-body">
          {loading ? (
            <InlineLoader text="Loading flavors..." />
          ) : unavailable ? (
            <p className="bbm-empty" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, color: '#e53935', fontWeight: 600 }}>
              <FontAwesomeIcon icon={faCircleXmark} /> Currently unavailable — please check back soon.
            </p>
          ) : (
            <div className="bbm-grid">
              {flavors.map(f => {
                const qty         = choices[f.id] || 0
                const isSelected  = qty > 0
                const plusDisabled = isCounting && totalSelected >= boxSize

                return (
                  <div
                    key={f.id}
                    className={`bbm-card${isSelected ? ' bbm-card-selected' : ''}${!isCounting ? ' bbm-card-clickable' : ''}`}
                    onClick={!isCounting ? () => handleFlavor(f.id, 1) : undefined}
                  >
                    {/* Thumbnail */}
                    <div className="bbm-card-img-wrap">
                      {f.imageUrl
                        ? <img src={f.imageUrl} alt={f.name} className="bbm-card-img" loading="lazy" />
                        : <div className="bbm-card-img-fallback">
                            <FontAwesomeIcon icon={faBoxOpen} />
                          </div>
                      }
                    </div>

                    {/* Info */}
                    <div className="bbm-card-info">
                      <div className="bbm-card-name">{f.name}</div>
                      {f.description && (
                        <div className="bbm-card-desc">{f.description}</div>
                      )}
                    </div>

                    {/* Controls */}
                    {isCounting ? (
                      <div className="bbm-stepper">
                        <button
                          className="bbm-step-btn"
                          onClick={e => { e.stopPropagation(); handleFlavor(f.id, -1) }}
                          disabled={qty === 0}
                          aria-label="Decrease"
                        >
                          <FontAwesomeIcon icon={faMinus} style={{ fontSize: 9 }} />
                        </button>
                        <span className="bbm-step-qty">{qty}</span>
                        <button
                          className={`bbm-step-btn bbm-step-plus${plusDisabled ? ' bbm-step-disabled' : ''}`}
                          onClick={e => { e.stopPropagation(); handleFlavor(f.id, 1) }}
                          disabled={plusDisabled}
                          aria-label="Increase"
                        >
                          <FontAwesomeIcon icon={faPlus} style={{ fontSize: 9 }} />
                        </button>
                      </div>
                    ) : (
                      <div className={`bbm-radio${isSelected ? ' bbm-radio-selected' : ''}`}>
                        {isSelected && <FontAwesomeIcon icon={faCircleCheck} style={{ fontSize: 13 }} />}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </div>

        {/* ── FIXED FOOTER ── */}
        <div className="bbm-footer">
          <div className="bbm-price-block">
            <span className="bbm-price">
              {onSale && (
                <span style={{ fontSize: 14, fontWeight: 400, color: 'var(--text-light)', textDecoration: 'line-through', marginRight: 6 }}>
                  {box.price}
                </span>
              )}
              {activePrice} <small>EGP</small>
            </span>
            <span className="bbm-price-label">Fixed box price</span>
          </div>
          <div className="bbm-footer-actions">
            <button className="btn btn-outline btn-sm" onClick={onClose}>Cancel</button>
            <button
              className="btn btn-primary"
              onClick={handleAdd}
              disabled={!canAdd}
              style={{ opacity: canAdd ? 1 : 0.55, cursor: canAdd ? 'pointer' : 'not-allowed' }}
            >
              {canAdd
                ? <><FontAwesomeIcon icon={faBoxOpen} style={{ fontSize: 14 }} /> Add to Cart</>
                : unavailable
                  ? 'Currently unavailable'
                  : isCounting
                  ? `Select ${remaining} more`
                  : 'Pick a flavor'
              }
            </button>
          </div>
        </div>

      </div>
    </div>,
    document.body
  )
}
