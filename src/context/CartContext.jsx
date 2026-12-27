/* eslint-disable react-refresh/only-export-components */
import { createContext, useContext, useState, useEffect } from 'react'
import toast from 'react-hot-toast'
import { computeOfferResult, getOfferProductIds } from '../utils/offerUtils'

const CartContext = createContext()
export function useCart() { return useContext(CartContext) }

// A line's identity: same product + same extras combo = same line. Items without
// extras keep their plain product id, so existing carts/logic are unaffected.
export function cartLineKey(item) { return item.cartKey || item.id }

// One line per product + package + flavor split
export function packageLineKey(productId, packageId, split) {
  const parts = Object.entries(split).sort(([a], [b]) => a.localeCompare(b)).map(([id, n]) => `${id}*${n}`)
  return [productId, `p:${packageId}`, ...parts].join('::')
}

// Unit price of a cart line including its selected extras. `price` stays the BASE
// product price so offer/discount math keeps working on base prices only.
export function itemUnitPrice(item) {
  return item.price + (item.extras?.reduce((s, e) => s + e.price, 0) || 0)
}

export function CartProvider({ children }) {
  const [cartItems, setCartItems] = useState(() => {
    try { const s = localStorage.getItem('melted_cart'); return s ? JSON.parse(s) : [] }
    catch { return [] }
  })
  const [cartOpen, setCartOpen] = useState(false)

  const [appliedOffer, setAppliedOffer] = useState(() => {
    try { const s = localStorage.getItem('melted_offer'); return s ? JSON.parse(s) : null }
    catch { return null }
  })

  const [appliedPromo, setAppliedPromo] = useState(() => {
    try { const s = localStorage.getItem('melted_promo'); return s ? JSON.parse(s) : null }
    catch { return null }
  })

  useEffect(() => { localStorage.setItem('melted_cart', JSON.stringify(cartItems)) }, [cartItems])

  useEffect(() => {
    if (appliedOffer) localStorage.setItem('melted_offer', JSON.stringify(appliedOffer))
    else localStorage.removeItem('melted_offer')
  }, [appliedOffer])

  useEffect(() => {
    if (appliedPromo) localStorage.setItem('melted_promo', JSON.stringify(appliedPromo))
    else localStorage.removeItem('melted_promo')
  }, [appliedPromo])

  // Auto-invalidate offer when the cart no longer meets its requirements
  useEffect(() => {
    if (!appliedOffer || cartItems.length === 0) return
    const { isValid, reason } = computeOfferResult(appliedOffer, cartItems, 0)
    if (!isValid) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setAppliedOffer(null)
      toast(reason === 'box_count'
        ? 'Offer removed — this offer needs exactly one eligible box in the cart'
        : reason === 'gift_missing'
          ? 'Offer removed — the free gift item is no longer in your cart'
          : 'Offer removed — not enough qualifying items in cart', { icon: '⚠️' })
    }
  }, [cartItems, appliedOffer])

  function stockMax(item) {
    return typeof item.stock === 'number' && item.stock > 0 ? item.stock : 100
  }

  function addToCart(product, qty = 1) {
    setCartItems(prev => {
      const exists = prev.find(i => i.id === product.id)
      if (exists) {
        return prev.map(i => {
          if (i.id !== product.id) return i
          return { ...i, quantity: Math.min(i.quantity + qty, stockMax(i)) }
        })
      }
      const max = typeof product.stock === 'number' && product.stock > 0 ? product.stock : 100
      return [...prev, { ...product, quantity: Math.min(qty, max) }]
    })
  }
  function removeFromCart(key) { setCartItems(prev => prev.filter(i => cartLineKey(i) !== key)) }
  function updateQuantity(key, qty) {
    if (qty <= 0) { removeFromCart(key); return }
    setCartItems(prev => prev.map(i => {
      if (cartLineKey(i) !== key) return i
      return { ...i, quantity: Math.min(qty, stockMax(i)) }
    }))
  }
  function clearCart() { setCartItems([]) }

  // Add a product together with its chosen extras (and, for bites, the chosen
  // flavor). Each distinct flavor/extras combo is its own cart line (cartKey),
  // so "Cookie + Lotus" and a plain "Cookie" don't merge.
  function addToCartWithExtras(product, qty, extras = [], flavor = null) {
    const sorted   = [...extras].sort((a, b) => a.id.localeCompare(b.id))
    const keyParts = [product.id]
    if (flavor)        keyParts.push(`f:${flavor.id}`)
    if (sorted.length) keyParts.push(sorted.map(e => e.id).join('+'))
    const cartKey = keyParts.length > 1 ? keyParts.join('::') : product.id
    setCartItems(prev => {
      const exists = prev.find(i => cartLineKey(i) === cartKey)
      if (exists) {
        return prev.map(i => cartLineKey(i) === cartKey
          ? { ...i, quantity: Math.min(i.quantity + qty, stockMax(i)) }
          : i)
      }
      const max = typeof product.stock === 'number' && product.stock > 0 ? product.stock : 100
      const line = { ...product, quantity: Math.min(qty, max) }
      if (cartKey !== product.id) line.cartKey = cartKey
      if (sorted.length) line.extras = sorted.map(e => ({ id: e.id, name: e.name, price: e.price }))
      if (flavor)        line.flavor = { id: flavor.id, name: flavor.name }
      return [...prev, line]
    })
  }

  // A catering package: `quantity` counts packages, `split` is { flavorId: pieces }
  function addPackageToCart(product, pkg, split, flavorNames, flavorLabel) {
    const cartKey = packageLineKey(product.id, pkg.id, split)
    setCartItems(prev => {
      if (prev.some(i => cartLineKey(i) === cartKey)) {
        return prev.map(i => cartLineKey(i) === cartKey ? { ...i, quantity: Math.min(i.quantity + 1, stockMax(i)) } : i)
      }
      const { id, name, category, imageUrl = '', stock = null } = product
      return [...prev, {
        id, name, category, imageUrl, stock, cartKey, type: 'package', price: pkg.price, quantity: 1,
        package: { id: pkg.id, label: pkg.label, quantity: pkg.quantity }, split, flavorNames, flavorLabel,
      }]
    })
  }

  function addBoxToCart(box, choices) {
    setCartItems(prev => {
      const exists = prev.find(i => i.id === box.id)
      if (exists) {
        return prev.map(i => i.id === box.id ? { ...i, boxChoices: choices } : i)
      }
      return [...prev, { ...box, quantity: 1, boxChoices: choices }]
    })
  }

  // Store only the offer metadata — discount is always recomputed from the live cart.
  // Applying an offer removes any active promo code (no stacking).
  // `extra.giftItem` records the customer's chosen free bite for box_gift offers.
  function applyOffer(offer, extra = {}) {
    setAppliedPromo(null)
    setAppliedOffer({
      id:              offer.id,
      title:           offer.title,
      type:            offer.type,
      discountPercent: offer.discountPercent ?? null,
      productId:       offer.productId ?? null,
      productIds:      getOfferProductIds(offer),
      giftProductIds:  offer.giftProductIds ?? null,
      giftItem:        extra.giftItem ?? null,
    })
  }
  function removeOffer() { setAppliedOffer(null) }

  // Applying a promo code removes any active offer (no stacking).
  function applyPromo(promo) {
    setAppliedOffer(null)
    setAppliedPromo({ id: promo.id, code: promo.code, discountPercent: promo.discountPercent })
  }
  function removePromo() { setAppliedPromo(null) }

  const subtotal        = cartItems.reduce((s, i) => s + itemUnitPrice(i) * i.quantity, 0)
  const itemCount       = cartItems.reduce((s, i) => s + i.quantity, 0)

  // Delivery is not charged at checkout (the admin sets it per order), so only the
  // offer's product discount matters here.
  const { discountAmount: offerDiscount } = computeOfferResult(appliedOffer, cartItems, 0)

  const promoDiscount = appliedPromo
    ? Math.round(subtotal * appliedPromo.discountPercent / 100)
    : 0

  return (
    <CartContext.Provider value={{
      cartItems, cartOpen, setCartOpen,
      addToCart, addToCartWithExtras, removeFromCart, updateQuantity, clearCart, addBoxToCart, addPackageToCart,
      subtotal, itemCount,
      appliedOffer, applyOffer, removeOffer,
      offerDiscount,
      appliedPromo, applyPromo, removePromo, promoDiscount,
    }}>
      {children}
    </CartContext.Provider>
  )
}
