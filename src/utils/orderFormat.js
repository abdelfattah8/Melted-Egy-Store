// Shared order helpers: Cairo-time date formatting, the 50% deposit split, and the
// admin-set delivery schedule. Used by checkout, order success, My Orders and admin.

const CAIRO_TZ = 'Africa/Cairo'
const MONTHS   = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

// ── Order date ──────────────────────────────────────────────────────────────

// Accepts a Firestore Timestamp, a plain {seconds} object, a Date, or anything Date() parses.
function toJsDate(value) {
  if (!value) return null
  try {
    if (typeof value.toDate === 'function') return value.toDate()
    if (value instanceof Date) return isNaN(value) ? null : value
    if (typeof value.seconds === 'number') return new Date(value.seconds * 1000)
    const d = new Date(value)
    return isNaN(d) ? null : d
  } catch { return null }
}

/** "7 Dec 2026, 10:30 AM" in Cairo time, or "—" when the order has no usable createdAt. */
export function formatOrderDate(value) {
  const d = toJsDate(value)
  if (!d) return '—'
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: CAIRO_TZ, day: 'numeric', month: 'numeric', year: 'numeric',
      hour: 'numeric', minute: '2-digit', hour12: true,
    }).formatToParts(d)
    const get = t => parts.find(p => p.type === t)?.value
    const period = (get('dayPeriod') || '').toUpperCase()
    return `${Number(get('day'))} ${MONTHS[Number(get('month')) - 1]} ${get('year')}, ${Number(get('hour'))}:${get('minute')} ${period}`.trim()
  } catch { return '—' }
}

// ── 50% deposit ─────────────────────────────────────────────────────────────

/**
 * Deposit = 50% of the order total, rounded to a whole EGP. For new orders `total` is
 * the PRODUCTS total after discounts (delivery is set later by the admin); older orders
 * included delivery. Must match the Firestore rule: depositAmount == math.round(total / 2.0).
 */
export function calcDeposit(total) {
  const t = Math.max(0, Number(total) || 0)
  const deposit = Math.round(t / 2)
  return { deposit, remaining: t - deposit }
}

export const REMAINING_METHOD_LABELS = {
  cash:     'Cash on delivery',
  instapay: 'InstaPay on delivery',
  wallet:   'Wallet transfer on delivery',
}

/** True for orders created under the 50%-on-every-order rule. */
export function hasDepositBreakdown(order) {
  return !!order?.requiresDeposit && typeof order.remainingAmount === 'number'
}

// ── Delivery schedule ───────────────────────────────────────────────────────

/** Today's date in Cairo as "YYYY-MM-DD" (used as the date picker minimum). */
export function cairoTodayStr() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: CAIRO_TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
}

/** ("2026-12-30", 3) → "2027-01-02" */
export function addDaysStr(ymd, days) {
  const [y, m, d] = ymd.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10)
}

/** "09:00" → "9:00 AM" */
export function formatTime12(hhmm) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm || '')
  if (!m) return hhmm || ''
  const h = Number(m[1])
  return `${h % 12 || 12}:${m[2]} ${h < 12 ? 'AM' : 'PM'}`
}

/** "2026-12-10" → "Wednesday, 10 Dec 2026" */
export function formatScheduleDate(ymd) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd || '')
  if (!m) return ymd || ''
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const weekday = WEEKDAYS[new Date(Date.UTC(y, mo - 1, d)).getUTCDay()]
  return `${weekday}, ${d} ${MONTHS[mo - 1]} ${y}`
}

/** "Delivery: Wednesday, 10 Dec 2026 · 9:00 AM – 1:00 PM", or null when no schedule is set. */
export function formatDeliverySchedule(schedule) {
  if (!schedule?.date || !schedule.from || !schedule.to) return null
  return `Delivery: ${formatScheduleDate(schedule.date)} · ${formatTime12(schedule.from)} – ${formatTime12(schedule.to)}`
}

export const SCHEDULE_PENDING_TEXT = 'Delivery time will be confirmed soon'

// ── Delivery fee (set by the admin per order, from the Uber price) ──────────
//
// New orders: total = products total after discounts, deliveryFee = null and
// deliveryFeeStatus = 'pending' until the admin sets it ('set'), or deliveryFee = 0 and
// deliveryFeeStatus = 'free' for a free-delivery offer. Older orders have no
// deliveryFeeStatus: their total already includes the delivery fee they were charged.

export const DELIVERY_FEE_NOTE         = '+ Delivery fee: set when your order is confirmed, based on the Uber price to your address.'
export const DELIVERY_FEE_PENDING_TEXT = 'Delivery fee: will be confirmed with your delivery time'
export const MAX_DELIVERY_FEE          = 1000

/** True for orders placed under the "admin sets the delivery fee" flow. */
export function hasDeferredDelivery(order) {
  return ['pending', 'set', 'free'].includes(order?.deliveryFeeStatus)
}

/**
 * Money view of a new-flow order. fee is null while pending; due/grand are null until
 * the fee is known. remaining = the products part still due on delivery.
 */
export function deliveryMoney(order) {
  const products  = Number(order?.total) || 0
  const remaining = Number(order?.remainingAmount) || 0
  const status    = order?.deliveryFeeStatus
  const fee       = status === 'free' ? 0 : (status === 'set' && typeof order.deliveryFee === 'number' ? order.deliveryFee : null)
  return {
    status, fee, products, remaining,
    isFree:  status === 'free',
    known:   fee !== null,
    due:     fee !== null ? remaining + fee : null,
    grand:   fee !== null ? products + fee  : null,
  }
}

/** "01012345678" → "201012345678" (wa.me format). Returns '' when it isn't an Egyptian mobile. */
export function egyptWhatsAppNumber(phone) {
  const digits = String(phone || '').replace(/[^0-9]/g, '')
  if (/^01[0-9]{9}$/.test(digits))  return '2' + digits
  if (/^201[0-9]{9}$/.test(digits)) return digits
  if (/^1[0-9]{9}$/.test(digits))   return '20' + digits
  return ''
}
