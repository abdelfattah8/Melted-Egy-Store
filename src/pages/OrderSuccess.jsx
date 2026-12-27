import { useEffect, useState } from 'react'
import { useLocation, useNavigate, Link } from 'react-router-dom'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faClock, faCircleCheck, faBagShopping, faTruck, faTriangleExclamation } from '@fortawesome/free-solid-svg-icons'
import { faWhatsapp } from '@fortawesome/free-brands-svg-icons'
import { getSettings } from '../utils/firestoreCache.js'
import { useAuth } from '../context/AuthContext.jsx'
import { REMAINING_METHOD_LABELS, SCHEDULE_PENDING_TEXT, DELIVERY_FEE_PENDING_TEXT, hasDeferredDelivery, formatScheduleDate } from '../utils/orderFormat.js'
import PackageDetails from '../components/PackageDetails.jsx'
import OrderDiscountLines from '../components/OrderDiscountLines.jsx'

export default function OrderSuccess() {
  const { state }  = useLocation()
  const navigate   = useNavigate()
  const { currentUser } = useAuth()
  const [whatsapp, setWhatsapp] = useState('')
  const requiresDeposit = state?.requiresDeposit
  const paymentMethod   = state?.paymentMethod
  const orderId         = state?.orderId
  const hasBreakdown    = typeof state?.depositAmount === 'number' && typeof state?.remainingAmount === 'number'

  const isPending = !!requiresDeposit
  const isGuest   = !currentUser
  // Set by checkout when the order was created but the receipt upload failed 3 times.
  const receiptFailed = !!state?.receiptUploadFailed
  const shortId   = orderId ? orderId.slice(0, 8).toUpperCase() : ''

  // Guests can't open /my-orders, so they get a WhatsApp button instead. Same number
  // source and wa.me link format as the Modify / Cancel Order buttons in My Orders.
  useEffect(() => {
    if (!isGuest && !receiptFailed) return
    getSettings()
      .then(data => {
        if (!data) return
        const num = data.whatsappNumber || data.transferNumber || ''
        setWhatsapp(num.replace(/[^0-9]/g, ''))
      })
      .catch(err => console.error('Settings load failed:', err))
  }, [isGuest, receiptFailed])

  function askAboutOrder() {
    const msg = receiptFailed
      ? `Hello, here is the deposit transfer receipt for my order #${shortId}`
      : `Hello, I'd like to ask about my order #${shortId}`
    const number = whatsapp.startsWith('0') ? '2' + whatsapp : whatsapp
    window.open(`https://wa.me/${number}?text=${encodeURIComponent(msg)}`, '_blank')
  }

  function getTitle() {
    return isPending ? 'Order Received!' : 'Order Confirmed!'
  }

  function getMessage() {
    if (requiresDeposit) {
      return "Your order has been received and we're reviewing your deposit receipt. We'll confirm your order shortly. Thank you for choosing Melted! 🍪"
    }
    return "Your order is confirmed and being prepared with love. It'll be delivered to you soon. Thank you for ordering from Melted! 🍫"
  }

  const row = { display: 'flex', justifyContent: 'space-between', gap: 16, fontSize: 14, padding: '4px 0' }

  return (
    <div className="success-page">
      <div className="success-card">
        <div className="success-icon icon-pop">
          {isPending
            ? <FontAwesomeIcon icon={faClock} style={{ fontSize: 72, color: 'var(--brown)' }} />
            : <FontAwesomeIcon icon={faCircleCheck} style={{ fontSize: 72, color: 'var(--brown)' }} />
          }
        </div>
        <h2>{getTitle()}</h2>
        <p>{getMessage()}</p>
        {orderId && (
          <p style={{ marginTop: 16, fontSize: 13, color: 'var(--text-light)' }}>
            Order ID: <strong style={{ color: 'var(--brown)' }}>{orderId.slice(0, 8).toUpperCase()}</strong>
          </p>
        )}
        {receiptFailed && (
          <div style={{ marginTop: 18, padding: '12px 16px', background: '#FFF3E0', border: '1px solid #FFCC80', borderRadius: 'var(--radius-sm)', color: '#E65100', fontSize: 14, fontWeight: 600, textAlign: 'left', display: 'flex', gap: 8, alignItems: 'flex-start' }}>
            <FontAwesomeIcon icon={faTriangleExclamation} style={{ fontSize: 16, marginTop: 2 }} />
            <span>Your order was placed, but your deposit receipt didn’t upload. Please send the transfer screenshot to us on WhatsApp with your order ID #{shortId}.</span>
          </div>
        )}
        {/* Package orders: repeat what was ordered, with the flavor split and the date */}
        {state?.items?.some(i => i.type === 'package') && (
          <div style={{ marginTop: 20, padding: '14px 18px', background: 'var(--cream)', borderRadius: 'var(--radius-sm)', textAlign: 'left', maxWidth: 380, marginLeft: 'auto', marginRight: 'auto' }}>
            {state.items.map((item, i) => (
              <div key={i} style={{ padding: '4px 0' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 16, fontSize: 14 }}>
                  <span>{item.name} × {item.quantity}</span><span>{item.price * item.quantity} EGP</span>
                </div>
                <PackageDetails item={item} />
              </div>
            ))}
            {state.deliveryDate && <div style={{ fontSize: 13, color: 'var(--text-light)', marginTop: 6 }}>Requested date: {formatScheduleDate(state.deliveryDate)}</div>}
          </div>
        )}
        {hasBreakdown && (
          <div style={{ marginTop: 20, padding: '14px 18px', background: 'var(--cream)', borderRadius: 'var(--radius-sm)', textAlign: 'left', maxWidth: 380, marginLeft: 'auto', marginRight: 'auto' }}>
            {hasDeferredDelivery(state) ? (
              <>
                {/* Delivery is not charged at checkout — the admin sets the fee later */}
                <OrderDiscountLines order={state} rowStyle={row} />
                <div style={{ ...row, fontWeight: 700, color: 'var(--brown-dark)' }}><span>Total (products)</span><span>{state.total} EGP</span></div>
                <div style={{ ...row, color: 'var(--brown)', fontWeight: 600 }}><span>Deposit (50%) paid</span><span>{state.depositAmount} EGP</span></div>
                <div style={row}><span>Remaining on delivery</span><span>{state.remainingAmount} EGP{state.deliveryFeeStatus === 'free' ? '' : ' + delivery fee'}</span></div>
                {state.deliveryFeeStatus === 'free'
                  ? <div style={row}><span>Delivery</span><span style={{ color: '#2E7D32', fontWeight: 600 }}>Free (offer)</span></div>
                  : <div style={{ fontSize: 12, color: 'var(--brown)', fontWeight: 600, marginTop: 4 }}>{DELIVERY_FEE_PENDING_TEXT}</div>}
              </>
            ) : (
              <>
                <OrderDiscountLines order={state} rowStyle={row} showDelivery />
                <div style={{ ...row, fontWeight: 700, color: 'var(--brown-dark)' }}><span>Total</span><span>{state.total} EGP</span></div>
                <div style={{ ...row, color: 'var(--brown)', fontWeight: 600 }}><span>Deposit (50%) paid</span><span>{state.depositAmount} EGP</span></div>
                <div style={row}><span>Remaining due on delivery</span><span>{state.remainingAmount} EGP</span></div>
              </>
            )}
            <div style={{ fontSize: 12, color: 'var(--text-light)', marginTop: 4 }}>
              Remaining paid by: {REMAINING_METHOD_LABELS[paymentMethod] || paymentMethod}
            </div>
          </div>
        )}
        {requiresDeposit && (
          <p style={{ marginTop: 14, fontSize: 13, color: 'var(--brown)', fontWeight: 600, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
            <FontAwesomeIcon icon={faTruck} style={{ fontSize: 13 }} /> {SCHEDULE_PENDING_TEXT}
          </p>
        )}
        <div style={{ display: 'flex', gap: 12, justifyContent: 'center', marginTop: 32, flexWrap: 'wrap' }}>
          <button className="btn btn-primary" onClick={() => navigate('/shop')} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <FontAwesomeIcon icon={faBagShopping} style={{ fontSize: 15 }} /> Shop More
          </button>
          {!isGuest && <Link to="/my-orders" className="btn btn-outline">Track Orders</Link>}
          {(isGuest || receiptFailed) && whatsapp && orderId && (
            <button
              onClick={askAboutOrder}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '8px 16px', borderRadius: 50, background: '#25D366', color: 'white', border: 'none', fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: 'Poppins,sans-serif' }}
            >
              <FontAwesomeIcon icon={faWhatsapp} style={{ fontSize: 15 }} /> {receiptFailed ? 'Send receipt on WhatsApp' : 'Ask about my order'}
            </button>
          )}
        </div>
        {isGuest && orderId && (
          <p style={{ marginTop: 16, fontSize: 13, color: 'var(--text-light)' }}>
            Save your order ID: <strong style={{ color: 'var(--brown)' }}>#{shortId}</strong>. We'll message you on WhatsApp with your delivery time.
          </p>
        )}
      </div>
    </div>
  )
}
