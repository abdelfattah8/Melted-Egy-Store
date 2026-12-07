// Display-only breakdown rows for a placed order: Subtotal → Promo → Offer (→ Delivery).
// Renders NOTHING for orders without appliedPromo / appliedOffer, so older orders
// keep exactly the layout they had before.

function hasDiscountInfo(order) {
  return !!(order?.appliedPromo || order?.appliedOffer)
}

const PROMO_COLOR = '#e53935'
const OFFER_COLOR = '#2E7D32'

export default function OrderDiscountLines({ order, rowStyle, showDelivery = false }) {
  if (!hasDiscountInfo(order)) return null
  const promo = order.appliedPromo
  const offer = order.appliedOffer

  let offerValue = null
  if (offer) {
    if (offer.discountAmount > 0) offerValue = `−${offer.discountAmount} EGP`
    else if (offer.type === 'free_delivery') offerValue = 'Free delivery'
    else if (offer.giftItem?.name) offerValue = `Gift: ${offer.giftItem.name}`
  }

  return (
    <>
      {typeof order.subtotal === 'number' && (
        <div style={rowStyle}><span>Subtotal</span><span>{order.subtotal} EGP</span></div>
      )}
      {promo && (
        <div style={{ ...rowStyle, color: PROMO_COLOR, fontWeight: 600 }}>
          <span>Promo code “{promo.code}”{promo.discountPercent ? ` (−${promo.discountPercent}%)` : ''}</span>
          <span>−{promo.discountAmount ?? order.discountAmount ?? 0} EGP</span>
        </div>
      )}
      {offer && offerValue && (
        <div style={{ ...rowStyle, color: OFFER_COLOR, fontWeight: 600 }}>
          <span>Offer “{offer.title}”</span><span>{offerValue}</span>
        </div>
      )}
      {showDelivery && (
        <div style={rowStyle}><span>Delivery</span><span>{order.deliveryFee || 0} EGP</span></div>
      )}
    </>
  )
}
