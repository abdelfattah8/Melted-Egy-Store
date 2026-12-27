import { useState } from 'react'
import { createPortal } from 'react-dom'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faXmark } from '@fortawesome/free-solid-svg-icons'
import logo from '../assets/brand/melted-logo.png'
import { useFlavors } from '../hooks/useCatalog.js'
import { flavorLabelOf, isPackageProduct, isWhatsappCategory, packageFlavorIds, packagesOf, whatsappOrderMessage } from '../utils/packages.js'
import PackageModal from './PackageModal.jsx'
import ProductCard from './ProductCard.jsx'
import WhatsAppOrderButton from './WhatsAppOrderButton.jsx'

const inStock = p => p.available !== false && !(typeof p.stock === 'number' && p.stock <= 0)
const unitPrice = p => (p.onSale && p.salePrice && p.salePrice < p.price ? p.salePrice : p.price)

// ── Printed-menu artwork (decorative, hidden from screen readers) ──
const art = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true }
const HEART = 'M12 20.5C5.5 15.6 2.5 12 2.5 8.2A4.9 4.9 0 0 1 12 6.6a4.9 4.9 0 0 1 9.5 1.6c0 3.8-3 7.4-9.5 12.3Z'

const Heart = ({ size = 24 }) => <svg className="cat-menu-heart" width={size} height={size} viewBox="0 0 24 24" {...art}><path d={HEART} /></svg>
const Rays  = () => <svg className="cat-menu-rays" width="26" height="46" viewBox="0 0 26 46" {...art} strokeWidth={2}><path d="M8 4l14 10M2 23h20M8 42l14-9" /></svg>
const Calendar = () => (
  <svg width="46" height="46" viewBox="0 0 24 24" {...art} strokeWidth={1.1}>
    <path d="M13 20.5H4.5a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2V12M2.5 8.5h18M7 2v3M16 2v3M6.5 12h1M11 12h1M15.5 12h1M6.5 16h1M11 16h1" />
    <path d={HEART} transform="translate(13.2 12.6) scale(.44)" strokeWidth={2.5} />
  </svg>
)
const Divider = ({ wide = false }) => <div className={`cat-menu-divider${wide ? ' cat-menu-divider-wide' : ''}`} aria-hidden="true"><Heart size={26} /></div>
const Brush = () => (
  <svg className="cat-menu-brush" viewBox="0 0 440 64" preserveAspectRatio="none" aria-hidden="true">
    <path fill="currentColor" d="M30 3 C140-1 300 0 414 4 L402 9 L432 12 L410 17 L440 21 L418 26 L436 31 L414 35 L434 40 L408 44 L426 49 L404 53 L416 58 C290 65 150 64 28 60 L42 55 L10 51 L34 46 L2 41 L26 36 L6 31 L28 27 L0 22 L30 17 L12 12 L40 8 Z" />
  </svg>
)
const Wave = () => (
  <svg className="cat-menu-wave" viewBox="0 0 620 30" {...art}>
    <path d="M2 24C90 2 170 6 240 15s55 7 62 1M618 24C530 2 450 6 380 15s-55 7-62 1" />
    <path d={HEART} transform="translate(298 0)" />
  </svg>
)

const money = n => Number(n).toLocaleString('en-US')
const menuTitle = name => (/\bmenu\b/i.test(name) ? name : `${name} Menu`)

/** "cups" when every package is named "<number> cups", so the footer can say "10 cups per …". */
function unitOf(products) {
  const units = new Set(products.flatMap(packagesOf).map(r => /^\d+\s+(.+)$/.exec(r.label)?.[1].toLowerCase()))
  const [unit] = units
  return units.size === 1 && unit ? `${unit} ` : ''
}

/** A category shown as a printed-style menu (displayStyle "menu") instead of cards. */
export default function CategoryMenu({ category, products, unavailableIds }) {
  const allFlavors = useFlavors()
  const [order, setOrder] = useState(null)   // { products, productId, packageId } → PackageModal
  const [card,  setCard]  = useState(null)   // normal product → its usual card in a dialog
  const map      = { [category.slug]: category }
  const label    = flavorLabelOf(category)
  const whatsapp = isWhatsappCategory(category)

  // Sold by package, with at least one row and (when it has toppings) one still offered
  const flavorsOf = p => allFlavors.filter(f => packageFlavorIds(p, category).includes(f.id) && f.active !== false)
  const canOrder  = p => inStock(p) && !unavailableIds?.has(p.id) && (!isPackageProduct(p, map) ||
    (packagesOf(p).length > 0 && (!packageFlavorIds(p, category).length || !allFlavors.length || flavorsOf(p).length > 0)))
  const packaged  = products.filter(p => isPackageProduct(p, map) && canOrder(p))

  const minimum = category.allowsFlavors && category.minPerFlavor
  const days    = category.leadTimeDays

  return (
    <section className="cat-menu">
      {category.imageUrl && <img className="cat-menu-img" src={category.imageUrl} alt={category.name} onError={e => { e.currentTarget.style.display = 'none' }} />}
      <header className="cat-menu-head">
        <img className="cat-menu-logo" src={logo} alt="" />
        <p className="cat-menu-tagline">Made to<br />melt hearts</p>
        <div className="cat-menu-title"><Rays /><h2>{menuTitle(category.name)}</h2><Rays /></div>
        <Divider />
        {category.description && <p className="cat-menu-intro">{category.description}</p>}
      </header>

      <div className="cat-menu-items">
        {products.map((p, i) => {
          const byPackage = isPackageProduct(p, map)
          const open      = canOrder(p)
          const toppings  = flavorsOf(p)
          const rows      = byPackage ? packagesOf(p) : [{ id: 'unit', label: p.type === 'box' ? 'Box' : 'Each', price: unitPrice(p) }]
          return (
            <article key={p.id} className="cat-menu-item">
              {i > 0 && <Divider wide />}
              <h3><Brush /><span>{p.name}</span></h3>
              {p.description && <p className="cat-menu-desc">{p.description}</p>}
              {toppings.length > 0 ? (
                <>
                  <p className="cat-menu-choose"><Heart size={20} /> Choose your favorite {label.toLowerCase()} <Heart size={20} /></p>
                  <ul className="cat-menu-flavors">{toppings.map(f => <li key={f.id}>{f.name}</li>)}</ul>
                </>
              ) : <div className="cat-menu-mini"><Heart size={18} /></div>}
              {rows.map(r => (
                <button
                  key={r.id} type="button" className="cat-menu-row" disabled={!open}
                  onClick={() => byPackage ? setOrder({ products: [p], productId: p.id, packageId: r.id }) : setCard(p)}
                >
                  <span>{r.label}</span><i aria-hidden="true" /><strong>{money(r.price)} <small>EGP</small></strong>
                </button>
              ))}
              {!open && <p className="cat-menu-off">Currently unavailable</p>}
            </article>
          )
        })}
      </div>

      <footer className="cat-menu-foot">
        {minimum && (
          <div className="cat-menu-note">
            <Heart size={46} />
            <p><strong>Minimum order:</strong>{minimum} {unitOf(products)}per {label.toLowerCase()}.</p>
          </div>
        )}
        {days && (
          <div className="cat-menu-note">
            <Calendar />
            <p><strong>Please place your order</strong><em>{days} {days === 1 ? 'day' : 'days'} in advance.</em></p>
          </div>
        )}
        {(packaged.length > 0 || whatsapp) && (
          <div className="cat-menu-note">
            <Heart size={46} />
            {packaged.length > 0
              ? <button className="cat-menu-cta" onClick={() => setOrder({ products: packaged })}>{whatsapp ? 'DM to order' : 'Order now'}</button>
              : <WhatsAppOrderButton className="cat-menu-cta" message={whatsappOrderMessage({ category })} />}
          </div>
        )}
      </footer>
      <Wave />

      {order && <PackageModal products={order.products} category={category} initialProductId={order.productId} initialPackageId={order.packageId} onClose={() => setOrder(null)} />}
      {card && createPortal(
        <div className="modal-overlay" onClick={e => e.target === e.currentTarget && setCard(null)}>
          <div style={{ position: 'relative', width: '100%', maxWidth: 360 }}>
            <button className="bbm-close" onClick={() => setCard(null)} aria-label="Close" style={{ zIndex: 3 }}><FontAwesomeIcon icon={faXmark} /></button>
            <ProductCard product={card} />
          </div>
        </div>,
        document.body
      )}
    </section>
  )
}
