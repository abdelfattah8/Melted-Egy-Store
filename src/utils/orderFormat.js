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
 * Deposit = 50% of the order total (delivery included), rounded to a whole EGP.
 * Must match the Firestore rule: depositAmount == math.round(total / 2.0).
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
