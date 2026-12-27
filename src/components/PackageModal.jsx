import { useState } from 'react'
import { createPortal } from 'react-dom'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faXmark, faMinus, faPlus, faCartShopping, faCircleCheck, faBoxesStacked, faTriangleExclamation } from '@fortawesome/free-solid-svg-icons'
import { useCart, cartLineKey, packageLineKey } from '../context/CartContext.jsx'
import { useFlavors } from '../hooks/useCatalog.js'
import {
  MAX_FLAVORS_PER_PACKAGE, flavorLabelOf, isWhatsappCategory, leadTimeText, minPerFlavorFor, packageFlavorIds,
  packageLimitError, packagesOf, plural, splitError, splitTotal, whatsappOrderMessage,
} from '../utils/packages.js'
import WhatsAppOrderButton from './WhatsAppOrderButton.jsx'
import toast from 'react-hot-toast'

function Radio({ on }) {
  return (
    <span className={`bbm-radio${on ? ' bbm-radio-selected' : ''}`}>
      {on && <FontAwesomeIcon icon={faCircleCheck} style={{ fontSize: 13 }} />}
    </span>
  )
}

/**
 * Pick a package, then split its quantity across flavors. `products`: one product, or
 * several (menu footer button) — then the customer picks the product first.
 * In a "whatsapp" category the last step opens WhatsApp instead of adding to the cart.
 */
export default function PackageModal({ products, category, initialProductId, initialPackageId, onClose }) {
  const { addPackageToCart, cartItems } = useCart()
  const allFlavors = useFlavors()
  const [productId, setProductId] = useState(initialProductId || (products.length === 1 ? products[0].id : null))
  const [packageId, setPackageId] = useState(initialPackageId || null)
  const [picked,    setPicked]    = useState({})   // flavorId → pieces

  const product = products.find(p => p.id === productId) || null
  const rows    = packagesOf(product)
  const pkg     = rows.find(r => r.id === packageId) || (rows.length === 1 ? rows[0] : null)
  const label   = flavorLabelOf(category)

  const flavorIds    = packageFlavorIds(product, category)
  const needsFlavors = flavorIds.length > 0
  const flavors      = allFlavors.filter(f => flavorIds.includes(f.id) && f.active !== false)
  const allowedIds   = flavors.map(f => f.id)

  const size  = pkg?.quantity || 0
  const min   = pkg ? minPerFlavorFor(category, size) : 1
  // Only one flavor on offer → the whole package is that flavor
  const split = pkg && flavors.length === 1 ? { [flavors[0].id]: size } : picked
  const total = splitTotal(split)
  const left  = size - total
  const error = !product ? 'Choose an item'
    : !pkg ? 'Choose a package'
      : needsFlavors && !flavors.length ? 'Currently unavailable'
        : splitError(split, { allowedIds, category, packageQty: size })
  const flavorNames = Object.fromEntries(flavors.filter(f => split[f.id]).map(f => [f.id, f.name]))
  const tooSmall    = Object.values(split).some(n => n > 0 && n < min)

  function setPieces(id, n) {
    setPicked(prev => {
      const next = { ...prev }
      if (n > 0) next[id] = n
      else delete next[id]
      return next
    })
  }
  // + starts a flavor at the minimum, then adds the same step (or whatever is left)
  const canAdd = id => left > 0 && (split[id] ? true : left >= min && Object.keys(split).length < MAX_FLAVORS_PER_PACKAGE)
  const inc = id => setPieces(id, (split[id] || 0) + Math.min(min, left))
  const dec = id => { const n = split[id] - min; setPieces(id, n >= min ? n : split[id] > min ? min : 0) }
  function type(id, value) {
    const n = Math.floor(Number(value.replace(/[^0-9]/g, '')) || 0)
    setPieces(id, Math.min(n, (split[id] || 0) + left))
  }

  function handleAdd() {
    if (error) return
    const inCart = cartItems.filter(i => i.id === product.id).reduce((s, i) => s + i.quantity, 0)
    if (typeof product.stock === 'number' && inCart >= product.stock) { toast.error(`Only ${product.stock} available`); return }
    const cleanSplit = needsFlavors ? split : {}
    const key   = packageLineKey(product.id, pkg.id, cleanSplit)
    const limit = packageLimitError([...cartItems.filter(i => cartLineKey(i) !== key), { type: 'package', split: cleanSplit }])
    if (limit) { toast.error(limit, { duration: 6000 }); return }
    addPackageToCart(product, pkg, cleanSplit, flavorNames, label)
    toast.success(`${product.name} (${pkg.label}) added to cart`)
    onClose()
  }

  return createPortal(
    <div className="modal-overlay bbm-overlay" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="box-builder-modal package-modal" style={{ maxWidth: 520 }}>
        <div className="bbm-header">
          <button className="bbm-close" onClick={onClose} aria-label="Close"><FontAwesomeIcon icon={faXmark} /></button>
          <div className="bbm-title-row">
            <FontAwesomeIcon icon={faBoxesStacked} className="bbm-icon" />
            <h3 className="bbm-title">{products.length > 1 ? category.name : products[0].name}</h3>
          </div>
          <p className="bbm-instruction">
            {needsFlavors ? `Choose a package, then split it between ${plural(label)}` : 'Choose your package'}
            {category.leadTimeDays ? ` · ${leadTimeText({ days: category.leadTimeDays, category })}` : ''}
          </p>
        </div>

        <div className="bbm-body">
          {products.length > 1 && (
            <>
              <p className="exm-section-label">Item</p>
              <div className="exm-list" style={{ marginBottom: 18 }}>
                {products.map(p => (
                  <button key={p.id} type="button" className={`exm-extra${p.id === productId ? ' exm-extra-selected' : ''}`} onClick={() => { setProductId(p.id); setPackageId(null); setPicked({}) }}>
                    <Radio on={p.id === productId} /><span className="exm-extra-name">{p.name}</span>
                  </button>
                ))}
              </div>
            </>
          )}

          {product && (
            <>
              <p className="exm-section-label">Package</p>
              <div className="exm-list">
                {rows.map(r => (
                  <button key={r.id} type="button" className={`exm-extra${r.id === pkg?.id ? ' exm-extra-selected' : ''}`} onClick={() => { if (r.id !== pkg?.id) { setPackageId(r.id); setPicked({}) } }}>
                    <Radio on={r.id === pkg?.id} />
                    <span className="exm-extra-name">{r.label}</span>
                    <span className="exm-extra-price">{r.price} EGP</span>
                  </button>
                ))}
              </div>
            </>
          )}

          {pkg && flavors.length > 0 && (
            <div style={{ marginTop: 20 }}>
              <p className="exm-section-label">{label} <span>{min > 1 ? `(at least ${min} of each)` : '(mix as you like)'}</span></p>
              <div className="bbm-progress" style={{ margin: '0 0 12px' }}>
                <div className="bbm-progress-labels">
                  <span className="bbm-progress-count">{total} / {size}</span>
                  {error
                    ? <span className="bbm-progress-remaining" style={tooSmall ? { color: '#e53935' } : undefined}>{tooSmall && <FontAwesomeIcon icon={faTriangleExclamation} style={{ fontSize: 11 }} />} {error}</span>
                    : <span className="bbm-progress-done"><FontAwesomeIcon icon={faCircleCheck} /> All set!</span>}
                </div>
                <div className="bbm-progress-bar">
                  <div className="bbm-progress-fill" style={{ width: `${Math.min(100, total / size * 100)}%`, background: error ? 'var(--brown)' : '#2E7D32' }} />
                </div>
              </div>
              <div className="exm-list">
                {flavors.map(f => {
                  const n = split[f.id] || 0
                  return (
                    <div key={f.id} className={`exm-row package-flavor${n ? ' package-flavor-on' : ''}`}>
                      <span className="exm-row-name">{f.name}</span>
                      <div className="bbm-stepper">
                        <button className="bbm-step-btn" onClick={() => dec(f.id)} disabled={!n || flavors.length === 1} aria-label={`Less ${f.name}`}><FontAwesomeIcon icon={faMinus} style={{ fontSize: 9 }} /></button>
                        <input className="package-qty" inputMode="numeric" value={n || ''} placeholder="0" onChange={e => type(f.id, e.target.value)} disabled={flavors.length === 1} aria-label={`${f.name} quantity`} />
                        <button className="bbm-step-btn bbm-step-plus" onClick={() => inc(f.id)} disabled={!canAdd(f.id)} aria-label={`More ${f.name}`}><FontAwesomeIcon icon={faPlus} style={{ fontSize: 9 }} /></button>
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
          )}
        </div>

        <div className="bbm-footer">
          <div className="bbm-price-block">
            <span className="bbm-price">{pkg ? pkg.price : '—'} <small>EGP</small></span>
            <span className="bbm-price-label">{pkg ? pkg.label : 'Choose a package'}</span>
          </div>
          <div className="bbm-footer-actions">
            <button className="btn btn-outline btn-sm" onClick={onClose}>Cancel</button>
            {isWhatsappCategory(category) ? (
              <WhatsAppOrderButton
                className="btn btn-primary" disabled={!!error} disabledText={error} onOpen={onClose}
                message={error ? '' : whatsappOrderMessage({ product, category, pkg, split: needsFlavors ? split : {}, flavorNames })}
              />
            ) : (
              <button className="btn btn-primary" onClick={handleAdd} disabled={!!error} style={{ opacity: error ? 0.55 : 1 }}>
                {error || <><FontAwesomeIcon icon={faCartShopping} style={{ fontSize: 14 }} /> Add to Cart</>}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body
  )
}
