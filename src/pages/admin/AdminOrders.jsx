import { useEffect, useState } from 'react'
import { collection, getDocs, updateDoc, doc, serverTimestamp, query, where, orderBy, limit, startAfter, getCountFromServer } from 'firebase/firestore'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faTriangleExclamation, faArrowsRotate, faEye, faXmark, faCircleCheck, faTruck, faCalendarDays, faCreditCard, faMoneyBill, faWallet } from '@fortawesome/free-solid-svg-icons'
import { faWhatsapp } from '@fortawesome/free-brands-svg-icons'
import { ref, getDownloadURL } from 'firebase/storage'
import { db, storage } from '../../firebase/config.jsx'
import { InlineLoader } from '../../components/Loader.jsx'
import PackageDetails from '../../components/PackageDetails.jsx'
import OrderDiscountLines from '../../components/OrderDiscountLines.jsx'
import ConfirmDialog from '../../components/ConfirmDialog.jsx'
import toast from 'react-hot-toast'
import {
  formatOrderDate, hasDepositBreakdown, REMAINING_METHOD_LABELS,
  cairoTodayStr, formatScheduleDate, formatDeliverySchedule,
  hasDeferredDelivery, deliveryMoney, egyptWhatsAppNumber, MAX_DELIVERY_FEE,
} from '../../utils/orderFormat.js'

const scheduleInputStyle = { padding: '9px 10px', borderRadius: 8, border: '1.5px solid #AED581', fontSize: 14, fontFamily: 'Poppins,sans-serif', boxSizing: 'border-box', background: 'white', width: '100%' }
const scheduleLabelStyle = { fontSize: 12, fontWeight: 600, color: '#33691E', display: 'block', marginBottom: 4 }

// Orders load newest-first, PAGE_SIZE at a time ("Load more"). Status tabs query that
// status directly; tab counts use server-side count() aggregation (about 1 read per
// 1,000 orders) instead of downloading every order.
const PAGE_SIZE       = 50
const STATUS_TAB_MAX  = 200

const ALL_STATUSES = ['pending_payment', 'pending_approval', 'confirmed', 'preparing', 'delivered', 'cancelled']

const STATUS_LABELS = {
  pending_payment:  'Pending Payment',
  pending_approval: 'Pending Approval',
  confirmed:        'Confirmed',
  preparing:        'Preparing',
  delivered:        'Delivered',
  cancelled:        'Cancelled',
}

const PAYMENT_LABELS = {
  cash:     'Cash',
  instapay: 'InstaPay',
  wallet:   'Wallet',
  visa:     'Visa',
}

const PaymentIcon = ({ method, size = 14 }) => {
  if (method === 'cash')   return <FontAwesomeIcon icon={faMoneyBill}  style={{ fontSize: size, marginLeft: 4, verticalAlign: 'middle' }} />
  if (method === 'wallet') return <FontAwesomeIcon icon={faWallet}     style={{ fontSize: size, marginLeft: 4, verticalAlign: 'middle' }} />
  return                          <FontAwesomeIcon icon={faCreditCard} style={{ fontSize: size, marginLeft: 4, verticalAlign: 'middle' }} />
}

export default function AdminOrders() {
  const [orders,           setOrders]           = useState([])
  const [loading,          setLoading]          = useState(true)
  const [filter,           setFilter]           = useState('all')
  const [counts,           setCounts]           = useState({})
  const [cursor,           setCursor]           = useState(null)   // last doc of the loaded 'all' pages
  const [hasMore,          setHasMore]          = useState(false)
  const [loadingMore,      setLoadingMore]      = useState(false)
  const [viewing,          setViewing]          = useState(null)
  const [schedDate,        setSchedDate]        = useState('')
  const [schedFrom,        setSchedFrom]        = useState('')
  const [schedTo,          setSchedTo]          = useState('')
  const [schedFee,         setSchedFee]         = useState('')     // delivery fee input (EGP), new-flow orders only
  const [schedSaving,      setSchedSaving]      = useState(false)
  const [confirmReminder,  setConfirmReminder]  = useState(null)   // order about to be confirmed without fee/schedule
  const [proofUrl,         setProofUrl]         = useState(null)
  const [proofLoading,     setProofLoading]     = useState(false)

  // Resolve the payment-proof image when an order is opened. New orders store a storage
  // PATH (paymentProofPath) that only an authenticated admin may read; legacy orders stored a
  // direct download URL (depositImageUrl). The customer never reads the proof, so resolving
  // it here keeps Storage read locked to the admin.
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    let cancelled = false
    setProofUrl(null)
    if (!viewing) return
    if (viewing.depositImageUrl) { setProofUrl(viewing.depositImageUrl); return }
    if (!viewing.paymentProofPath) return
    setProofLoading(true)
    getDownloadURL(ref(storage, viewing.paymentProofPath))
      .then(url => { if (!cancelled) setProofUrl(url) })
      .catch(err => console.error('Failed to load payment proof:', err, '· code:', err?.code))
      .finally(() => { if (!cancelled) setProofLoading(false) })
    return () => { cancelled = true }
  }, [viewing?.id]) // eslint-disable-line react-hooks/exhaustive-deps
  /* eslint-enable react-hooks/set-state-in-effect */

  const byNewest = (a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0)
  const toOrders = snap => snap.docs.map(d => ({ id: d.id, ...d.data() }))

  async function loadCounts() {
    try {
      const ordersCol = collection(db, 'orders')
      const [total, ...perStatus] = await Promise.all([
        getCountFromServer(ordersCol),
        ...ALL_STATUSES.map(s => getCountFromServer(query(ordersCol, where('status', '==', s)))),
      ])
      const next = { all: total.data().count }
      ALL_STATUSES.forEach((s, i) => { next[s] = perStatus[i].data().count })
      setCounts(next)
    } catch (err) { console.error('Order counts failed:', err) }
  }

  async function load(activeFilter = filter) {
    setLoading(true)
    try {
      if (activeFilter === 'all') {
        const snap = await getDocs(query(collection(db, 'orders'), orderBy('createdAt', 'desc'), limit(PAGE_SIZE)))
        setOrders(toOrders(snap))
        setCursor(snap.docs[snap.docs.length - 1] || null)
        setHasMore(snap.size === PAGE_SIZE)
      } else {
        // Single-field equality query (no composite index needed), sorted here.
        const snap = await getDocs(query(collection(db, 'orders'), where('status', '==', activeFilter), limit(STATUS_TAB_MAX)))
        setOrders(toOrders(snap).sort(byNewest))
        setCursor(null)
        setHasMore(false)
      }
    } catch (err) { console.error(err) }
    setLoading(false)
    loadCounts()
  }

  async function loadMore() {
    if (!cursor) return
    setLoadingMore(true)
    try {
      const snap = await getDocs(query(collection(db, 'orders'), orderBy('createdAt', 'desc'), startAfter(cursor), limit(PAGE_SIZE)))
      setOrders(prev => [...prev, ...toOrders(snap)])
      setCursor(snap.docs[snap.docs.length - 1] || null)
      setHasMore(snap.size === PAGE_SIZE)
    } catch (err) { console.error(err); toast.error('Failed to load more orders') }
    setLoadingMore(false)
  }

  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { load(filter) }, [filter]) // eslint-disable-line react-hooks/exhaustive-deps

  // Apply a saved change to the loaded list without re-downloading it.
  function patchOrder(orderId, changes) {
    setOrders(prev => prev.map(o => o.id === orderId ? { ...o, ...changes } : o))
    if (viewing?.id === orderId) setViewing(prev => ({ ...prev, ...changes }))
  }

  async function updateStatus(orderId, status, extra = {}) {
    try {
      await updateDoc(doc(db, 'orders', orderId), { status, ...extra })
      toast.success('Status updated')
      patchOrder(orderId, { status, ...extra })
      loadCounts()
    } catch { toast.error('Failed to update status') }
  }

  function handleStatusClick(order, status, { skipReminder = false } = {}) {
    // Friendly reminder (not a block): new-flow orders should have their delivery fee
    // and schedule set before confirming, so the customer sees them.
    if (status === 'confirmed' && !skipReminder && order.status !== 'confirmed' && hasDeferredDelivery(order)
        && (!deliveryMoney(order).known || !formatDeliverySchedule(order.deliverySchedule))) {
      setConfirmReminder(order)
      return
    }
    // Confirming an order whose deposit receipt is awaiting review marks the deposit approved.
    const extra = (status === 'confirmed' && order.requiresDeposit && order.depositStatus === 'submitted')
      ? { depositStatus: 'approved' } : {}
    updateStatus(order.id, status, extra)
  }

  // Open the details modal and prefill the delivery schedule form: the saved schedule if
  // there is one, otherwise the customer's requested date (when it isn't already past).
  function openOrder(o) {
    setViewing(o)
    const s = o.deliverySchedule
    const requested = o.deliveryDate && o.deliveryDate >= cairoTodayStr() ? o.deliveryDate : ''
    setSchedDate(s?.date || requested)
    setSchedFrom(s?.from || '')
    setSchedTo(s?.to || '')
    setSchedFee(o.deliveryFeeStatus === 'set' && typeof o.deliveryFee === 'number' ? String(o.deliveryFee) : '')
  }

  // The fee field exists only for new-flow orders that aren't free-delivery offers.
  const feeEditable = o => hasDeferredDelivery(o) && o.deliveryFeeStatus !== 'free'

  // Saves the schedule and, for new-flow orders, the delivery fee. Either can be saved
  // on its own (e.g. the time is known before the Uber price).
  async function saveSchedule() {
    if (!viewing) return
    const withFee  = feeEditable(viewing) && schedFee.trim() !== ''
    const anySched = !!(schedDate || schedFrom || schedTo)
    if (!anySched && !withFee) {
      toast.error(feeEditable(viewing) ? 'Enter the delivery schedule and/or the delivery fee' : 'Pick a date, a "From" time and a "To" time')
      return
    }
    if (anySched) {
      if (!schedDate || !schedFrom || !schedTo) { toast.error('Pick a date, a "From" time and a "To" time'); return }
      if (schedDate < cairoTodayStr())          { toast.error('Delivery date can’t be in the past'); return }
      if (schedTo <= schedFrom)                 { toast.error('"To" time must be later than "From" time'); return }
    }
    let fee = null
    if (withFee) {
      if (!/^[0-9]+$/.test(schedFee.trim()) || Number(schedFee) > MAX_DELIVERY_FEE) {
        toast.error(`Delivery fee must be a whole number from 0 to ${MAX_DELIVERY_FEE} EGP`); return
      }
      fee = Number(schedFee)
    }
    setSchedSaving(true)
    try {
      const changes = {}, local = {}
      if (anySched) {
        const deliverySchedule = { date: schedDate, from: schedFrom, to: schedTo, updatedAt: serverTimestamp() }
        changes.deliverySchedule = deliverySchedule
        local.deliverySchedule   = { ...deliverySchedule, updatedAt: new Date() }
      }
      if (withFee) {
        changes.deliveryFee = local.deliveryFee = fee
        changes.deliveryFeeStatus = local.deliveryFeeStatus = 'set'
      }
      await updateDoc(doc(db, 'orders', viewing.id), changes)
      patchOrder(viewing.id, local)
      toast.success(anySched && withFee ? 'Delivery schedule and fee saved' : withFee ? 'Delivery fee saved' : 'Delivery schedule saved')
    } catch (err) { console.error(err); toast.error('Failed to save delivery details') }
    setSchedSaving(false)
  }

  // Opens WhatsApp to the CUSTOMER with the saved delivery details.
  function sendDetailsOnWhatsApp(order) {
    const number = egyptWhatsAppNumber(order.userInfo?.phone)
    if (!number) { toast.error('This order has no valid Egyptian mobile number'); return }
    const m        = deliveryMoney(order)
    const schedule = formatDeliverySchedule(order.deliverySchedule)
    const name     = (order.userInfo?.name || '').trim().split(/\s+/)[0]
    const lines = [
      `Hello${name ? ' ' + name : ''}, this is Melted Egypt 🍪`,
      `Here are the delivery details for your order #${order.id.slice(0, 8).toUpperCase()}:`,
      schedule ? `🚚 ${schedule}` : '🚚 Delivery time: to be confirmed',
    ]
    if (hasDeferredDelivery(order)) {
      lines.push(m.isFree ? 'Delivery fee: Free (offer)' : m.known ? `Delivery fee: ${m.fee} EGP` : 'Delivery fee: to be confirmed')
      lines.push(m.known ? `Amount due on delivery: ${m.due} EGP` : `Amount due on delivery: ${m.remaining} EGP + delivery fee`)
    } else {
      lines.push(`Amount due on delivery: ${order.remainingAmount ?? order.total} EGP`)
    }
    lines.push(`Payment on delivery: ${REMAINING_METHOD_LABELS[order.paymentMethod] || order.paymentMethod}`)
    lines.push('Thank you for ordering from Melted! 🍫')
    window.open(`https://wa.me/${number}?text=${encodeURIComponent(lines.join('\n'))}`, '_blank', 'noopener,noreferrer')
  }

  async function clearSchedule() {
    if (!viewing) return
    setSchedSaving(true)
    try {
      // Clear also resets a set delivery fee back to "pending" (new-flow orders only).
      const changes = {}
      if (viewing.deliverySchedule) changes.deliverySchedule = null
      if (feeEditable(viewing) && viewing.deliveryFeeStatus === 'set') { changes.deliveryFee = null; changes.deliveryFeeStatus = 'pending' }
      if (Object.keys(changes).length) {
        await updateDoc(doc(db, 'orders', viewing.id), changes)
        patchOrder(viewing.id, changes)
        toast.success('Delivery details cleared')
      }
      setSchedDate(''); setSchedFrom(''); setSchedTo(''); setSchedFee('')
    } catch (err) { console.error(err); toast.error('Failed to clear delivery details') }
    setSchedSaving(false)
  }

  const filters  = ['all', ...ALL_STATUSES]
  const filtered = filter === 'all' ? orders : orders.filter(o => o.status === filter)
  const needsAttention = (counts.pending_payment || 0) + (counts.pending_approval || 0)

  return (
    <>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 24 }}>
        <div>
          <h2 className="admin-page-title" style={{ marginBottom: 4 }}>Orders</h2>
          {needsAttention > 0 && (
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, background: '#FFF3E0', color: '#E65100', padding: '5px 14px', borderRadius: 50, fontSize: 13, fontWeight: 600 }}>
              <FontAwesomeIcon icon={faTriangleExclamation} style={{ fontSize: 14 }} /> {needsAttention} order{needsAttention > 1 ? 's' : ''} need your attention
            </div>
          )}
        </div>
        <button className="btn btn-outline btn-sm" onClick={() => load()} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <FontAwesomeIcon icon={faArrowsRotate} style={{ fontSize: 14 }} /> Refresh
        </button>
      </div>

      {/* Filter tabs */}
      <div className="category-tabs" style={{ marginBottom: 24 }}>
        {filters.map(s => {
          const count = counts[s] ?? (s === 'all' ? orders.length : orders.filter(o => o.status === s).length)
          return (
            <button key={s} className={`category-tab ${filter === s ? 'active' : ''}`}
              onClick={() => setFilter(s)} style={{ fontSize: 12 }}>
              {s === 'all' ? 'All' : STATUS_LABELS[s]}
              <span style={{ marginRight: 6, background: 'rgba(255,255,255,0.25)', borderRadius: 50, padding: '1px 7px', fontSize: 11 }}>{count}</span>
            </button>
          )
        })}
      </div>

      {loading ? <InlineLoader text="Loading orders..." /> : (
        <div className="admin-table-wrapper">
          <table className="admin-table admin-table--stack">
            <thead>
              <tr>
                <th>Order ID</th><th>Customer</th><th>Date</th><th>Phone</th><th>City</th>
                <th>Payment</th><th>Total</th><th>Status</th><th>Action</th>
              </tr>
            </thead>
            <tbody>
              {filtered.length === 0 && (
                <tr><td colSpan={9} style={{ textAlign: 'center', padding: 48, color: 'var(--text-light)' }}>No orders found</td></tr>
              )}
              {filtered.map(o => (
                <tr key={o.id} style={{ background: (o.status === 'pending_payment' || o.status === 'pending_approval') ? '#FFFDE7' : '' }}>
                  <td data-label="Order ID" style={{ fontFamily: 'monospace', fontWeight: 600 }}>#{o.id.slice(0, 8).toUpperCase()}</td>
                  <td data-label="Customer">{o.userInfo?.name || 'Guest'}</td>
                  <td data-label="Date" style={{ whiteSpace: 'nowrap', fontSize: 13 }}>{formatOrderDate(o.createdAt)}</td>
                  <td data-label="Phone">{o.userInfo?.phone || '—'}</td>
                  <td data-label="City" style={{ textTransform: 'capitalize' }}>{o.userInfo?.city || '—'}</td>
                  <td data-label="Payment">
                    {/* style={{ display: 'flex', alignItems: 'center', gap: 4 }} */}
                    {PAYMENT_LABELS[o.paymentMethod] || 'Cash'}
                    <PaymentIcon method={o.paymentMethod} />
                  </td>
                  <td data-label="Total" style={{ fontWeight: 700, color: 'var(--brown)' }}>
                    {hasDeferredDelivery(o) && deliveryMoney(o).known ? deliveryMoney(o).grand : o.total} EGP
                    {hasDeferredDelivery(o) && !deliveryMoney(o).known && (
                      <span title="Delivery fee not set yet" style={{ display: 'inline-block', marginLeft: 6, fontSize: 10, fontWeight: 700, color: 'var(--brown)', background: 'var(--cream)', border: '1px solid var(--border)', borderRadius: 4, padding: '1px 6px', verticalAlign: 'middle', whiteSpace: 'nowrap' }}>
                        + delivery
                      </span>
                    )}
                    {o.appliedPromo?.code && (
                      <span title="Promo code used" style={{ display: 'inline-block', marginLeft: 6, fontSize: 10, fontWeight: 700, color: '#e53935', background: '#FFEBEE', borderRadius: 4, padding: '1px 6px', verticalAlign: 'middle', whiteSpace: 'nowrap' }}>
                        PROMO: {o.appliedPromo.code}
                      </span>
                    )}
                  </td>
                  <td data-label="Status"><span className={`status-badge status-${o.status}`}>{STATUS_LABELS[o.status] || o.status}</span></td>
                  <td className="stack-full">
                    <button className="btn-icon" onClick={() => openOrder(o)} title="View" style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                      <FontAwesomeIcon icon={faEye} style={{ fontSize: 16 }} /> <span className="stack-only" style={{ fontSize: 13, fontWeight: 600 }}>View order</span>
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {filter === 'all' && hasMore && (
            <div style={{ textAlign: 'center', padding: 16 }}>
              <button className="btn btn-outline btn-sm" onClick={loadMore} disabled={loadingMore}>
                {loadingMore ? 'Loading…' : 'Load more orders'}
              </button>
            </div>
          )}
        </div>
      )}

      {/* Order detail modal */}
      {viewing && (
        <div className="modal-overlay" onClick={e => e.target === e.currentTarget && setViewing(null)}>
          <div className="modal" style={{ maxWidth: 640 }}>
            <button className="modal-close" onClick={() => setViewing(null)}><FontAwesomeIcon icon={faXmark} style={{ fontSize: 18 }} /></button>
            <h3>Order #{viewing.id.slice(0, 8).toUpperCase()}</h3>
            <p style={{ fontSize: 13, color: 'var(--text-light)', marginTop: -6, marginBottom: 16, display: 'flex', alignItems: 'center', gap: 6 }}>
              <FontAwesomeIcon icon={faCalendarDays} style={{ fontSize: 12 }} /> Placed: {formatOrderDate(viewing.createdAt)}
            </p>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16, marginBottom: 24 }}>
              <div style={{ background: 'var(--cream)', borderRadius: 'var(--radius-sm)', padding: 16 }}>
                <p style={{ fontSize: 11, color: 'var(--text-light)', fontWeight: 600, letterSpacing: 1, marginBottom: 8 }}>CUSTOMER</p>
                <p style={{ fontWeight: 700 }}>{viewing.userInfo?.name || 'Guest'}</p>
                <p style={{ fontSize: 14 }}>{viewing.userInfo?.phone}</p>
                <p style={{ fontSize: 14, color: 'var(--text-light)' }}>{viewing.userInfo?.email}</p>
              </div>
              <div style={{ background: 'var(--cream)', borderRadius: 'var(--radius-sm)', padding: 16 }}>
                <p style={{ fontSize: 11, color: 'var(--text-light)', fontWeight: 600, letterSpacing: 1, marginBottom: 8 }}>DELIVERY</p>
                <p style={{ fontWeight: 700, textTransform: 'capitalize' }}>{viewing.userInfo?.city}</p>
                <p style={{ fontSize: 14 }}>{viewing.userInfo?.address}</p>
                <p style={{ fontSize: 12, color: 'var(--text-light)', marginTop: 4, display: 'flex', alignItems: 'center', gap: 4 }}>
                  {PAYMENT_LABELS[viewing.paymentMethod] || 'Cash'}<PaymentIcon method={viewing.paymentMethod} />
                </p>
                {viewing.deliveryDate && (
                  <p style={{ fontSize: 12, color: 'var(--brown)', marginTop: 4, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 4 }}>
                    <FontAwesomeIcon icon={faCalendarDays} style={{ fontSize: 12 }} /> Requested: {viewing.deliveryDate}
                  </p>
                )}
              </div>
            </div>

            {viewing.orderNote && (
              <div style={{ marginBottom: 20, padding: '12px 16px', background: '#FFF8E1', borderRadius: 'var(--radius-sm)', border: '1px solid #FFE082' }}>
                <p style={{ fontSize: 11, color: '#F57F17', fontWeight: 600, letterSpacing: 1, marginBottom: 4 }}>CUSTOMER NOTE</p>
                <p style={{ fontSize: 14, color: 'var(--text)' }}>{viewing.orderNote}</p>
              </div>
            )}

            <p style={{ fontSize: 11, color: 'var(--text-light)', fontWeight: 600, letterSpacing: 1, marginBottom: 8 }}>ORDER ITEMS</p>
            {viewing.items?.map((item, i) => (
              <div key={i} style={{ padding: '9px 0', borderBottom: '1px solid var(--border)', fontSize: 14 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span>
                    {item.type === 'bite' && (
                      <span style={{ fontSize: 10, fontWeight: 700, color: 'white', background: 'var(--brown)', borderRadius: 4, padding: '1px 6px', marginRight: 6, verticalAlign: 'middle' }}>BITE</span>
                    )}
                    {item.name} × {item.quantity}
                    {item.type === 'bite' && item.pieceCount && (
                      <span style={{ fontSize: 11, color: 'var(--text-light)', marginLeft: 6 }}>({item.pieceCount} pcs each)</span>
                    )}
                  </span>
                  <strong>{item.price * item.quantity} EGP</strong>
                </div>
                {item.type === 'box' && item.boxChoices?.length > 0 && (
                  <div style={{ fontSize: 12, color: 'var(--text-light)', marginTop: 4 }}>
                    Box flavors: {item.boxChoices.map(c => c.quantity > 1 ? `${c.name} ×${c.quantity}` : c.name).join(' · ')}
                  </div>
                )}
                <PackageDetails item={item} />
                {item.flavor && (
                  <div style={{ marginTop: 5 }}>
                    <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--brown-dark)', background: 'var(--cream)', border: '1px solid var(--border)', borderRadius: 50, padding: '2px 10px' }}>
                      {item.flavorLabel || 'Flavor'}: {item.flavor.name}
                    </span>
                  </div>
                )}
                {item.extras?.length > 0 && (
                  <div style={{ marginTop: 5, display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                    {item.extras.map((e, j) => (
                      <span key={j} style={{ fontSize: 11, fontWeight: 700, color: 'var(--brown)', background: 'var(--pink-light)', borderRadius: 50, padding: '2px 10px' }}>
                        + {e.name} (+{e.price} EGP)
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ))}
            <OrderDiscountLines order={viewing} rowStyle={{ display: 'flex', justifyContent: 'space-between', padding: '6px 0', fontSize: 13, color: 'var(--text-light)' }} />
            {hasDeferredDelivery(viewing) ? (
              <div style={{ display: 'flex', justifyContent: 'space-between', padding: '12px 0', fontWeight: 700, fontSize: 17, color: 'var(--brown-dark)', borderTop: '2px solid var(--border)', marginTop: 6 }}>
                <span>Products total</span><span>{viewing.total} EGP</span>
              </div>
            ) : (
              <>
                <div style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 0', fontSize: 13, color: 'var(--text-light)', marginTop: 4 }}>
                  <span>Delivery</span><span>{viewing.deliveryFee || 0} EGP</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', padding: '12px 0', fontWeight: 700, fontSize: 17, color: 'var(--brown-dark)', borderTop: '2px solid var(--border)', marginTop: 6 }}>
                  <span>Total</span><span>{viewing.total} EGP</span>
                </div>
              </>
            )}

            {(viewing.requiresDeposit || viewing.paymentProofPath || viewing.depositImageUrl) && (
              <div style={{ margin: '16px 0', padding: 16, background: 'var(--pink-light)', borderRadius: 'var(--radius-sm)', border: '1px solid var(--pink-dark)' }}>
                <p style={{ fontWeight: 700, marginBottom: 10, display: 'flex', alignItems: 'center', gap: 6 }}>
                  {hasDepositBreakdown(viewing)
                    ? <><FontAwesomeIcon icon={faWallet} style={{ fontSize: 15 }} /> Deposit (50%) — {viewing.depositStatus === 'approved' ? 'approved' : 'receipt under review'}</>
                    : viewing.requiresDeposit
                    ? <><FontAwesomeIcon icon={faWallet} style={{ fontSize: 15 }} /> Deposit: {viewing.depositAmount} EGP</>
                    : <><FontAwesomeIcon icon={faCreditCard} style={{ fontSize: 15 }} /> Transfer Receipt ({PAYMENT_LABELS[viewing.paymentMethod] || viewing.paymentMethod})</>}
                </p>
                {hasDepositBreakdown(viewing) && hasDeferredDelivery(viewing) && (() => {
                  const m = deliveryMoney(viewing)
                  return (
                    <div style={{ fontSize: 14, marginBottom: 12 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', padding: '3px 0', fontWeight: 700 }}><span>Products total</span><span>{m.products} EGP</span></div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', padding: '3px 0', color: 'var(--brown)', fontWeight: 600 }}><span>Deposit (50%) paid</span><span>{viewing.depositAmount} EGP</span></div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', padding: '3px 0' }}><span>Delivery fee</span><span>{m.isFree ? 'Free (offer)' : m.known ? `${m.fee} EGP` : 'Not set yet'}</span></div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', padding: '3px 0' }}><span>Due on delivery</span><span>{m.known ? `${m.due} EGP` : `${m.remaining} EGP + delivery fee`}</span></div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', padding: '3px 0', fontWeight: 700, borderTop: '1px solid var(--pink-dark)', marginTop: 4, paddingTop: 6 }}><span>Grand total</span><span>{m.known ? `${m.grand} EGP` : `${m.products} EGP + delivery fee`}</span></div>
                      <div style={{ fontSize: 12, color: 'var(--text-light)', marginTop: 2 }}>Remaining paid by: {REMAINING_METHOD_LABELS[viewing.paymentMethod] || viewing.paymentMethod}</div>
                    </div>
                  )
                })()}
                {hasDepositBreakdown(viewing) && !hasDeferredDelivery(viewing) && (
                  <div style={{ fontSize: 14, marginBottom: 12 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', padding: '3px 0', fontWeight: 700 }}><span>Total</span><span>{viewing.total} EGP</span></div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', padding: '3px 0', color: 'var(--brown)', fontWeight: 600 }}><span>Deposit (50%) paid</span><span>{viewing.depositAmount} EGP</span></div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', padding: '3px 0' }}><span>Remaining due on delivery</span><span>{viewing.remainingAmount} EGP</span></div>
                    <div style={{ fontSize: 12, color: 'var(--text-light)', marginTop: 2 }}>Remaining paid by: {REMAINING_METHOD_LABELS[viewing.paymentMethod] || viewing.paymentMethod}</div>
                  </div>
                )}
                {proofLoading ? (
                  <p style={{ fontSize: 13, color: 'var(--text-light)' }}>Loading receipt…</p>
                ) : proofUrl ? (
                  <a href={proofUrl} target="_blank" rel="noreferrer">
                    <img src={proofUrl} alt="payment receipt" loading="lazy" style={{ maxWidth: '100%', maxHeight: 200, borderRadius: 8, cursor: 'pointer', display: 'block' }} />
                  </a>
                ) : (viewing.paymentProofPath || viewing.depositImageUrl) ? (
                  <p style={{ fontSize: 13, color: 'var(--text-light)' }}>Couldn’t load receipt image.</p>
                ) : (
                  <p style={{ fontSize: 13, color: 'var(--text-light)' }}>No receipt uploaded yet</p>
                )}
              </div>
            )}

            {viewing.deliveryEstimate && (
              <div style={{ margin: '16px 0', padding: '12px 16px', background: '#E8F5E9', borderRadius: 'var(--radius-sm)', border: '1px solid #A5D6A7' }}>
                <p style={{ fontSize: 11, color: '#2E7D32', fontWeight: 600, letterSpacing: 1, marginBottom: 4 }}>DELIVERY ESTIMATE</p>
                <p style={{ fontSize: 14, color: '#1B5E20', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6 }}>
                  <FontAwesomeIcon icon={faTruck} style={{ fontSize: 14 }} /> {viewing.deliveryEstimate}
                </p>
              </div>
            )}

            <p style={{ fontSize: 11, color: 'var(--text-light)', fontWeight: 600, letterSpacing: 1, margin: '20px 0 10px' }}>UPDATE STATUS</p>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {ALL_STATUSES.map(s => (
                <button key={s} onClick={() => handleStatusClick(viewing, s)} style={{
                  padding: '8px 14px', borderRadius: 50, fontSize: 12, fontWeight: 600, cursor: 'pointer',
                  border: '2px solid', background: viewing.status === s ? 'var(--brown)' : 'transparent',
                  color: viewing.status === s ? 'white' : 'var(--brown)', borderColor: 'var(--brown)',
                  fontFamily: 'Poppins,sans-serif', transition: 'all 0.2s',
                }}>
                  {STATUS_LABELS[s]}
                </button>
              ))}
            </div>

            {/* Delivery schedule — shown to the customer in My Orders */}
            <div style={{ marginTop: 20, padding: 16, background: '#F1F8E9', borderRadius: 'var(--radius-sm)', border: '1.5px solid #AED581' }}>
              <p style={{ fontSize: 11, color: '#33691E', fontWeight: 600, letterSpacing: 1, marginBottom: 8, display: 'flex', alignItems: 'center', gap: 6 }}>
                <FontAwesomeIcon icon={faTruck} style={{ fontSize: 13 }} /> DELIVERY SCHEDULE{hasDeferredDelivery(viewing) ? ' & FEE' : ''}
              </p>
              <p style={{ fontSize: 13, color: '#1B5E20', fontWeight: 600, marginBottom: 6 }}>
                {formatDeliverySchedule(viewing.deliverySchedule) || 'Not set yet — customer sees “Delivery time will be confirmed soon”'}
              </p>
              {viewing.deliveryDate && (
                <p style={{ fontSize: 12, color: 'var(--brown)', fontWeight: 600, marginBottom: 10, display: 'flex', alignItems: 'center', gap: 4 }}>
                  <FontAwesomeIcon icon={faCalendarDays} style={{ fontSize: 12 }} /> Customer requested: {formatScheduleDate(viewing.deliveryDate)}
                </p>
              )}
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginBottom: 12 }}>
                <div style={{ flex: '1 1 160px' }}>
                  <label style={scheduleLabelStyle}>Date</label>
                  <input type="date" min={cairoTodayStr()} value={schedDate} onChange={e => setSchedDate(e.target.value)} style={scheduleInputStyle} />
                </div>
                <div style={{ flex: '1 1 110px' }}>
                  <label style={scheduleLabelStyle}>From</label>
                  <input type="time" value={schedFrom} onChange={e => setSchedFrom(e.target.value)} style={scheduleInputStyle} />
                </div>
                <div style={{ flex: '1 1 110px' }}>
                  <label style={scheduleLabelStyle}>To</label>
                  <input type="time" value={schedTo} onChange={e => setSchedTo(e.target.value)} style={scheduleInputStyle} />
                </div>
                {feeEditable(viewing) && (
                  <div style={{ flex: '1 1 120px' }}>
                    <label style={scheduleLabelStyle}>Delivery fee (EGP)</label>
                    <input type="number" inputMode="numeric" min={0} max={MAX_DELIVERY_FEE} step={1} placeholder="Uber price" value={schedFee} onChange={e => setSchedFee(e.target.value)} style={scheduleInputStyle} />
                  </div>
                )}
                {viewing.deliveryFeeStatus === 'free' && (
                  <div style={{ flex: '1 1 120px' }}>
                    <label style={scheduleLabelStyle}>Delivery fee</label>
                    <div style={{ ...scheduleInputStyle, color: '#2E7D32', fontWeight: 700 }}>Free (offer)</div>
                  </div>
                )}
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button onClick={saveSchedule} disabled={schedSaving} style={{ flex: 1, padding: '10px', borderRadius: 8, border: 'none', background: 'var(--brown)', color: 'white', fontWeight: 700, fontSize: 13, cursor: 'pointer', fontFamily: 'Poppins,sans-serif', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6, opacity: schedSaving ? 0.6 : 1 }}>
                  <FontAwesomeIcon icon={faCircleCheck} style={{ fontSize: 15 }} /> {schedSaving ? 'Saving…' : 'Save'}
                </button>
                <button onClick={clearSchedule} disabled={schedSaving} style={{ padding: '10px 16px', borderRadius: 8, border: '1.5px solid var(--border)', background: 'white', color: 'var(--text-light)', fontWeight: 600, fontSize: 13, cursor: 'pointer', fontFamily: 'Poppins,sans-serif' }}>
                  Clear
                </button>
              </div>
              {egyptWhatsAppNumber(viewing.userInfo?.phone) && (
                <button onClick={() => sendDetailsOnWhatsApp(viewing)} title="Opens WhatsApp with the saved delivery details" style={{ marginTop: 10, width: '100%', padding: '10px', borderRadius: 8, border: 'none', background: '#25D366', color: 'white', fontWeight: 700, fontSize: 13, cursor: 'pointer', fontFamily: 'Poppins,sans-serif', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
                  <FontAwesomeIcon icon={faWhatsapp} style={{ fontSize: 16 }} /> Send to customer on WhatsApp
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={!!confirmReminder}
        title="Confirm without delivery details?"
        message={confirmReminder && `This order doesn’t have ${[
          !deliveryMoney(confirmReminder).known && 'a delivery fee',
          !formatDeliverySchedule(confirmReminder.deliverySchedule) && 'a delivery schedule',
        ].filter(Boolean).join(' or ')} yet. You can set them below the status buttons — or confirm now and add them later.`}
        confirmText="Confirm anyway"
        cancelText="Set them first"
        icon={<FontAwesomeIcon icon={faTruck} style={{ fontSize: 48, color: 'var(--brown)' }} />}
        onCancel={() => setConfirmReminder(null)}
        onConfirm={() => { const o = confirmReminder; setConfirmReminder(null); handleStatusClick(o, 'confirmed', { skipReminder: true }) }}
      />
    </>
  )
}
