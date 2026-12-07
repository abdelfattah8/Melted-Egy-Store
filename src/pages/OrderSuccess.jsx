import { useEffect, useState } from 'react'
import { useLocation, useNavigate, Link } from 'react-router-dom'
import { doc, getDoc } from 'firebase/firestore'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faClock, faCircleCheck, faBagShopping, faTruck } from '@fortawesome/free-solid-svg-icons'
import { faWhatsapp } from '@fortawesome/free-brands-svg-icons'
import { db } from '../firebase/config.jsx'
import { useAuth } from '../context/AuthContext.jsx'
import { REMAINING_METHOD_LABELS, SCHEDULE_PENDING_TEXT } from '../utils/orderFormat.js'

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
  const shortId   = orderId ? orderId.slice(0, 8).toUpperCase() : ''

  // Guests can't open /my-orders, so they get a WhatsApp button instead. Same number
  // source and wa.me link format as the Modify / Cancel Order buttons in My Orders.
  useEffect(() => {
    if (!isGuest) return
    getDoc(doc(db, 'settings', 'main'))
      .then(snap => {
        if (!snap.exists()) return
        const num = snap.data().whatsappNumber || snap.data().transferNumber || ''
        setWhatsapp(num.replace(/[^0-9]/g, ''))
      })
      .catch(err => console.error('Settings load failed:', err))
  }, [isGuest])

  function askAboutOrder() {
    const msg = `Hello, I'd like to ask about my order #${shortId}`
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
        {hasBreakdown && (
          <div style={{ marginTop: 20, padding: '14px 18px', background: 'var(--cream)', borderRadius: 'var(--radius-sm)', textAlign: 'left', maxWidth: 380, marginLeft: 'auto', marginRight: 'auto' }}>
            <div style={{ ...row, fontWeight: 700, color: 'var(--brown-dark)' }}><span>Total</span><span>{state.total} EGP</span></div>
            <div style={{ ...row, color: 'var(--brown)', fontWeight: 600 }}><span>Deposit (50%) paid</span><span>{state.depositAmount} EGP</span></div>
            <div style={row}><span>Remaining due on delivery</span><span>{state.remainingAmount} EGP</span></div>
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
          {!isGuest ? (
            <Link to="/my-orders" className="btn btn-outline">Track Orders</Link>
          ) : whatsapp && orderId && (
            <button
              onClick={askAboutOrder}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '8px 16px', borderRadius: 50, background: '#25D366', color: 'white', border: 'none', fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: 'Poppins,sans-serif' }}
            >
              <FontAwesomeIcon icon={faWhatsapp} style={{ fontSize: 15 }} /> Ask about my order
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
