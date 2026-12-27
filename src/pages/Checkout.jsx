import { useState, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { collection, serverTimestamp, doc, runTransaction, query, where, getDocs, arrayUnion } from 'firebase/firestore'
import { computeOfferResult, getOfferDisplayUnits } from '../utils/offerUtils'
import { ref, uploadBytesResumable } from 'firebase/storage'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faCartShopping, faUser, faClipboardList, faTruck, faGift, faCreditCard, faMoneyBill, faWallet, faCamera, faTriangleExclamation, faCircleCheck, faClock, faXmark, faLocationDot, faTrash, faTag } from '@fortawesome/free-solid-svg-icons'
import { db, storage } from '../firebase/config.jsx'
import { useAuth } from '../context/AuthContext.jsx'
import { useCart, cartLineKey, itemUnitPrice } from '../context/CartContext.jsx'
import SEO from '../components/SEO.jsx'
import PackageDetails from '../components/PackageDetails.jsx'
import { calcDeposit, REMAINING_METHOD_LABELS, DELIVERY_FEE_NOTE, formatScheduleDate } from '../utils/orderFormat.js'
import { normalizeEgyptPhone, isValidEgyptPhone, PHONE_ERROR } from '../utils/phone.js'
import { getSettings } from '../utils/firestoreCache.js'
import { loadCategories, useCategories } from '../hooks/useCatalog.js'
import { categoryMap, hasAllowedItems, isCategoryVisible, toCategory } from '../utils/categories.js'
import { earliestDate, isWhatsappCategory, leadTimeOf, leadTimeText, packageFlavorIds, packageLimitError, packagesOf, splitError } from '../utils/packages.js'

// Limits mirrored from firestore.rules (validNewOrder) so customers get a clear message
// instead of a generic rules rejection.
const MAX_ORDER_LINES    = 20
const MAX_NAME           = 80
const MAX_EMAIL          = 120
const MAX_ADDRESS        = 300
const MAX_NOTE           = 500
const ORDER_COOLDOWN_MS  = 60_000
const LAST_ORDER_KEY     = 'melted_last_order_at'
import toast from 'react-hot-toast'

function validateForm(form) {
  const errs = {}
  if (!form.name.trim())                                    errs.name    = 'Name is required'
  else if (form.name.trim().length > MAX_NAME)              errs.name    = `Name must be ${MAX_NAME} characters or fewer`
  if (!isValidEgyptPhone(form.phone))                       errs.phone   = PHONE_ERROR
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email))     errs.email   = 'Enter a valid email address'
  else if (form.email.trim().length > MAX_EMAIL)            errs.email   = 'Email address is too long'
  if (!form.address.trim())                                 errs.address = 'Address is required'
  else if (form.address.trim().length > MAX_ADDRESS)        errs.address = `Address must be ${MAX_ADDRESS} characters or fewer`
  return errs
}

function effectivePrice(p) {
  return p.onSale && p.salePrice && p.salePrice < p.price ? p.salePrice : p.price
}

function FieldError({ errors, name }) {
  if (!errors[name]) return null
  return (
    <div className="field-error" style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
      <FontAwesomeIcon icon={faTriangleExclamation} style={{ fontSize: 12 }} /> {errors[name]}
    </div>
  )
}


const OFFER_TYPE_LABEL = {
  buy1get1:      'Buy 1 Get 1 Free',
  buy2get1:      'Buy 2 Get 1 Free',
  box_gift:      'Buy Box, Get Item Free',
  free_delivery: 'Free Delivery',
  custom:        'Custom Discount',
}

function getTomorrowStr() {
  const d = new Date()
  d.setDate(d.getDate() + 1)
  return d.toISOString().split('T')[0]
}

// Convert ANY receipt image the browser can open — JPG, PNG, WebP, and iPhone HEIC
// (Safari decodes HEIC natively; iOS also hands web pages a JPEG copy) — into a JPEG,
// downscaled so it is comfortably under the 5 MB Storage limit. Storage rules accept
// only image/jpeg|png|webp, and the order's paymentProofPath always ends in .jpg.
// Throws if the browser can't decode the file, so the customer sees a clear message.
async function toReceiptJpeg(file, maxWidth = 1600) {
  const url = URL.createObjectURL(file)
  try {
    const img = await new Promise((res, rej) => {
      const i = new Image()
      i.onload  = () => res(i)
      i.onerror = () => rej(new Error('decode_failed'))
      i.src = url
    })
    const scale  = Math.min(1, maxWidth / (img.naturalWidth || img.width))
    const canvas = document.createElement('canvas')
    canvas.width  = Math.max(1, Math.round((img.naturalWidth || img.width)  * scale))
    canvas.height = Math.max(1, Math.round((img.naturalHeight || img.height) * scale))
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#fff'                       // transparent PNGs → white, not black
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
    for (const quality of [0.85, 0.7, 0.5]) {
      const blob = await new Promise(res => canvas.toBlob(res, 'image/jpeg', quality))
      if (blob && blob.size < 4.5 * 1024 * 1024) return blob
    }
    throw new Error('too_large')
  } finally {
    URL.revokeObjectURL(url)
  }
}

const nowMs = () => Date.now()
const sleep = ms => new Promise(res => setTimeout(res, ms))

// Map Firebase Storage error codes to clear, specific user-facing messages.
function uploadErrorMessage(err) {
  switch (err?.code) {
    case 'storage/unauthorized':
      return 'Receipt upload was blocked by the server (permission denied). Please contact us so we can confirm your order manually.'
    case 'storage/retry-limit-exceeded':
      return 'The receipt upload timed out — please check your connection and try again.'
    case 'storage/canceled':
      return 'The receipt upload was canceled — please try again.'
    case 'storage/quota-exceeded':
      return 'Our storage is temporarily full — please contact us to complete your order.'
    default:
      return 'Couldn’t upload your payment receipt — please try again, or contact us if it keeps failing.'
  }
}

export default function Checkout() {
  const { currentUser, userData } = useAuth()
  const { cartItems, subtotal, clearCart, updateQuantity, removeFromCart, appliedOffer, removeOffer, offerDiscount, appliedPromo, applyPromo, removePromo, promoDiscount } = useCart()
  const navigate = useNavigate()

  const [city,           setCity]           = useState(userData?.city || 'cairo')
  const [paymentMethod,  setPaymentMethod]  = useState('cash')
  const [depositFile,    setDepositFile]    = useState(null)
  const [depositPreview, setDepositPreview] = useState(null)
  const [settings,       setSettings]       = useState({ transferNumber: '', instapayAccount: '' })
  const [loading,        setLoading]        = useState(false)
  const [formErrors,     setFormErrors]     = useState({})
  const [orderNote,      setOrderNote]      = useState('')
  const [honeypot,       setHoneypot]       = useState('')
  const [deliveryDate,   setDeliveryDate]   = useState('')
  const [promoInput,     setPromoInput]     = useState('')
  const [promoLoading,   setPromoLoading]   = useState(false)
  const [promoError,     setPromoError]     = useState('')

  const [form, setForm] = useState({
    name:    userData?.name    || '',
    phone:   userData?.phone   || '',
    email:   userData?.email   || currentUser?.email || '',
    address: userData?.address || '',
  })

  // Some categories (catering) need notice: the delivery date becomes required
  const { map: categoriesBySlug } = useCategories()
  const leadTime = leadTimeOf(cartItems, categoriesBySlug)
  const minDate  = leadTime.days ? earliestDate(leadTime.days) : getTomorrowStr()

  // Promo and offer are mutually exclusive — applying one removes the other.
  const effectiveDiscount = appliedPromo ? promoDiscount : offerDiscount
  // Delivery is NOT charged at checkout — the admin sets the fee per order (Uber price).
  const productsTotal     = Math.max(0, subtotal - effectiveDiscount)
  const freeDelivery      = !appliedPromo && appliedOffer?.type === 'free_delivery'
  // Every order needs a 50% deposit of the products total (display only — re-derived
  // from the verified total on submit)
  const { deposit: depositAmount, remaining: remainingAmount } = calcDeposit(productsTotal)

  useEffect(() => {
    if (userData) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setForm({ name: userData.name || '', phone: userData.phone || '', email: userData.email || currentUser?.email || '', address: userData.address || '' })
      setCity(userData.city || 'cairo')
    }
  }, [userData]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    async function loadSettings() {
      try {
        const data = await getSettings()
        if (data) setSettings(data)
      } catch (err) { console.error('Settings load failed:', err) }
    }
    loadSettings()
  }, [])

  function handleQtyChange(item, delta) {
    const newQty = item.quantity + delta
    const max = typeof item.stock === 'number' && item.stock > 0 ? item.stock : 100
    if (newQty <= 0) { removeFromCart(cartLineKey(item)); toast(`${item.name} removed`, { icon: <FontAwesomeIcon icon={faTrash} style={{ fontSize: 16 }} /> }) }
    else if (newQty > max) toast.error(`Only ${max} of "${item.name}" available`)
    else updateQuantity(cartLineKey(item), newQty)
  }

  async function handleReceiptFile(e) {
    const file = e.target.files[0]
    e.target.value = ''   // allow re-selecting the same file after an error
    if (!file) return
    // Some browsers report HEIC with an empty type, so accept by extension too.
    const looksLikeImage = file.type.startsWith('image/') || /\.(jpe?g|png|webp|heic|heif)$/i.test(file.name)
    if (!looksLikeImage)               { toast.error('Please select an image file (JPG, PNG or a phone photo)'); return }
    // Large phone photos are fine — they're re-encoded below. Cap the raw file
    // generously so we don't choke the browser on something enormous.
    if (file.size > 20 * 1024 * 1024)  { toast.error('Image must be under 20MB'); return }
    try {
      const jpeg = await toReceiptJpeg(file)
      setDepositFile(jpeg)
      setDepositPreview(URL.createObjectURL(jpeg))
    } catch {
      setDepositFile(null); setDepositPreview(null)
      toast.error('We couldn’t read this photo. Please upload a screenshot of the transfer (JPG or PNG).', { duration: 6000 })
    }
  }

  if (cartItems.length === 0) {
    return (
      <div className="checkout-page">
        <div className="empty-state">
          <span className="empty-icon"><FontAwesomeIcon icon={faCartShopping} style={{ fontSize: 64, color: 'var(--brown-light)' }} /></span>
          <h3>Your cart is empty</h3>
          <p>Add some products before checking out</p>
          <button className="btn btn-primary mt-6" onClick={() => navigate('/shop')}>Browse Products</button>
        </div>
      </div>
    )
  }

  const set = k => e => { setForm({ ...form, [k]: e.target.value }); setFormErrors(prev => ({ ...prev, [k]: '' })) }

  async function handleApplyPromo() {
    const code = promoInput.trim().toUpperCase()
    if (!code) { setPromoError('Please enter a promo code'); return }
    setPromoLoading(true)
    setPromoError('')
    try {
      const snap = await getDocs(query(collection(db, 'promoCodes'), where('code', '==', code)))
      if (snap.empty)            { setPromoError('Code not found — check the spelling and try again'); setPromoLoading(false); return }
      const data = snap.docs[0].data()
      if (!data.active)          { setPromoError('This code is currently inactive'); setPromoLoading(false); return }
      applyPromo({ id: snap.docs[0].id, code: data.code, discountPercent: data.discountPercent })
      setPromoInput('')
      toast.success(`Promo code applied — ${data.discountPercent}% off! 🎉`)
    } catch (err) {
      console.error(err)
      setPromoError('Could not validate code — please try again')
    }
    setPromoLoading(false)
  }

  async function handleSubmit() {
    // Honeypot: a hidden field real customers never see. Form-filling bots fill it.
    if (honeypot) { toast.error('Something went wrong, please try again'); return }

    const normalizedPhone = normalizeEgyptPhone(form.phone)
    const checked = { ...form, phone: normalizedPhone }
    if (normalizedPhone !== form.phone) setForm(checked)
    const errs = validateForm(checked)
    setFormErrors(errs)
    if (Object.keys(errs).length) { toast.error('Please fix the errors below'); return }
    if (orderNote.trim().length > MAX_NOTE) { toast.error(`Order note must be ${MAX_NOTE} characters or fewer`); return }
    if (cartItems.length > MAX_ORDER_LINES) {
      toast.error(`An order can have up to ${MAX_ORDER_LINES} different items. Please split it into two orders, or contact us on WhatsApp.`, { duration: 7000 })
      return
    }
    const packageLimit = packageLimitError(cartItems)
    if (packageLimit) { toast.error(packageLimit, { duration: 7000 }); return }
    if (leadTime.days && (!deliveryDate || deliveryDate < minDate)) {
      setFormErrors({ deliveryDate: `${leadTimeText(leadTime)} — choose ${formatScheduleDate(minDate)} or later` })
      toast.error(deliveryDate ? `${leadTimeText(leadTime)} — please choose a later date` : 'Please choose your delivery date')
      return
    }
    if (!depositFile) { toast.error('Please upload your deposit transfer receipt'); return }

    // Client-side cooldown (guests + signed-in). Signed-in customers are also limited by
    // Firestore rules (users/{uid}.lastOrderAt); App Check covers scripted abuse.
    const last = Number(localStorage.getItem(LAST_ORDER_KEY) || 0)
    const waitMs = last + ORDER_COOLDOWN_MS - nowMs()
    if (waitMs > 0) { toast.error(`Please wait ${Math.ceil(waitMs / 1000)} seconds before placing another order`); return }

    setLoading(true)

    // Items of a category the admin has hidden can't be ordered
    const catMap = categoryMap((await loadCategories()).list)
    const hiddenItem = cartItems.find(i => !isCategoryVisible(i.category, catMap))
    if (hiddenItem) {
      toast.error(`"${hiddenItem.name}" is no longer available — please remove it from your cart`, { duration: 6000 })
      setLoading(false)
      return
    }

    const allIds = [...new Set([...cartItems.map(i => i.id), ...(appliedOffer?.selectedItems || []).map(s => s.id)])]
    const newOrderRef = doc(collection(db, 'orders'))
    let stockErrors = []
    let placed = null   // verified totals, passed to the confirmation screen

    // The receipt is uploaded AFTER the order exists: Storage rules only accept
    // deposits/{orderId}/{file} when orders/{orderId} exists, is pending_payment and names
    // exactly this path. The path is fixed now so the order can store it.
    //
    // IMPORTANT: the customer must NOT call getDownloadURL() — reading deposits/ is
    // admin-only. We persist the storage PATH and the admin panel resolves the URL.
    const paymentProofPath = `deposits/${newOrderRef.id}/proof_${nowMs()}.jpg`
    const customerEmail    = checked.email.toLowerCase().trim()

    try {
      await runTransaction(db, async (txn) => {
        stockErrors = []
        const priceMap = {}
        const stockMap = {}
        const docMap   = {}

        const snaps = await Promise.all(allIds.map(id => txn.get(doc(db, 'products', id))))
        snaps.forEach((snap, i) => {
          if (snap.exists()) {
            docMap[allIds[i]]   = snap.data()
            priceMap[allIds[i]] = effectivePrice(snap.data())
            const s = snap.data().stock
            if (typeof s === 'number') stockMap[allIds[i]] = s
          }
        })

        const reject = msg => { throw Object.assign(new Error('ITEM_ERROR'), { isItemError: true, itemMsg: msg }) }

        // A deleted product has no real price any more — never fall back to the page's
        const missing = cartItems.find(i => !docMap[i.id])
        if (missing) reject(`"${missing.name}" is no longer available. Please remove it from your cart.`)

        // Categories, read fresh (not from the 10-minute cache): notice period, WhatsApp-only
        // sections and package rules. Without category docs the built-in defaults apply.
        const catSlugs = [...new Set(cartItems.map(i => docMap[i.id].category).filter(Boolean))]
        const catSnaps = await Promise.all(catSlugs.map(slug => txn.get(doc(db, 'categories', slug)).catch(err => {
          if (err?.code === 'permission-denied') return null   // categories rules not published yet
          throw err
        })))
        const liveCats = Object.fromEntries(catSlugs.map((slug, k) =>
          [slug, catSnaps[k]?.exists() ? toCategory({ id: slug, ...catSnaps[k].data() }) : catMap[slug]]))
        const catOfLine = i => liveCats[docMap[i.id].category]

        const whatsappItem = cartItems.find(i => isWhatsappCategory(catOfLine(i)))
        if (whatsappItem) reject(`"${whatsappItem.name}" can only be ordered on WhatsApp. Please remove it from your cart.`)
        const hiddenNow = cartItems.find(i => catOfLine(i)?.visible === false)
        if (hiddenNow) reject(`"${hiddenNow.name}" is no longer available. Please remove it from your cart.`)

        const liveLead = leadTimeOf(cartItems.map(i => ({ category: docMap[i.id].category })), liveCats)
        if (liveLead.days && (!deliveryDate || deliveryDate < earliestDate(liveLead.days))) {
          reject(`${leadTimeText(liveLead)}. Please choose ${formatScheduleDate(earliestDate(liveLead.days))} or later as your delivery date.`)
        }

        // Packages: price, size and flavors come from the product document — the cart only
        // says WHICH package and how it's split. (firestore.rules checks all of this again.)
        const packageLines = cartItems.filter(i => i.type === 'package')
        const flavorIds    = [...new Set(packageLines.flatMap(i => Object.keys(i.split || {})))]
        const flavorSnaps  = await Promise.all(flavorIds.map(id => txn.get(doc(db, 'flavors', id))))
        const flavorDocs   = Object.fromEntries(flavorSnaps.map((s, k) => [flavorIds[k], s.exists() && s.data().active !== false ? s.data() : null]))
        const packageById  = new Map()   // cart line → verified package fields
        for (const line of cartItems) {
          const product  = docMap[line.id]
          const category = catOfLine(line)
          const sellsPackages = !product.type && category?.pricingMode === 'packages'
          if (sellsPackages !== (line.type === 'package')) reject(`"${line.name}" has changed. Please remove it from your cart and add it again.`)
          if (!sellsPackages) continue
          const index = packagesOf(product).findIndex(r => r.id === line.package?.id)
          const row   = packagesOf(product)[index]
          if (!row || row.quantity !== line.package.quantity || product.available === false) {
            reject(`"${line.name}" (${line.package?.label}) is no longer available. Please remove it from your cart and choose again.`)
          }
          const allowedIds = packageFlavorIds(product, category)
          const wrong = splitError(line.split, { allowedIds: allowedIds.filter(id => !(id in flavorDocs) || flavorDocs[id]), category, packageQty: row.quantity })
          if (wrong) reject(`"${line.name}" (${row.label}): ${wrong}. Please remove it from your cart and choose again.`)
          const split = line.split || {}
          packageById.set(line, {
            type: 'package', price: row.price, category: product.category,
            package: { id: row.id, label: row.label, quantity: row.quantity, index },
            split, flavorNames: Object.fromEntries(Object.keys(split).map(id => [id, flavorDocs[id].name])), flavorLabel: category.flavorLabel,
          })
        }

        // Boxes: every chosen item must still be allowed in that box. New boxes carry
        // allowedProductIds; boxes saved before that allow any plain product of their
        // category, so for those the chosen products are read and checked too.
        const boxLines     = cartItems.filter(i => i.type === 'box')
        const isOldBox     = d => !hasAllowedItems(d)
        const oldChoiceIds = [...new Set(boxLines.filter(i => isOldBox(docMap[i.id])).flatMap(i => (i.boxChoices || []).map(c => c.id)))]
        const choiceSnaps  = await Promise.all(oldChoiceIds.map(id => txn.get(doc(db, 'products', id))))
        const choiceDocs   = Object.fromEntries(choiceSnaps.map((s, k) => [oldChoiceIds[k], s.exists() ? s.data() : null]))
        for (const line of boxLines) {
          const boxDoc = docMap[line.id]
          const boxCat = boxDoc.boxCategory || boxDoc.category
          const bad = (line.boxChoices || []).find(c => isOldBox(boxDoc)
            ? !(choiceDocs[c.id] && !choiceDocs[c.id].type && choiceDocs[c.id].category === boxCat)
            : !boxDoc.allowedProductIds.includes(c.id))
          if (bad) {
            reject(`"${bad.name}" can no longer be chosen for "${line.name}". Please remove the box and build it again.`)
          }
        }

        // CRITICAL: re-fetch the extras' real prices from Firestore — never trust the
        // client-sent extra prices. Deleted or deactivated extras are silently dropped.
        const allExtraIds = [...new Set(cartItems.flatMap(i => (i.extras || []).map(e => e.id)))]
        const extraSnaps  = await Promise.all(allExtraIds.map(id => txn.get(doc(db, 'extras', id))))
        const extrasMap   = {}
        extraSnaps.forEach((snap, i) => {
          if (snap.exists() && snap.data().active !== false) {
            extrasMap[allExtraIds[i]] = { name: snap.data().name, price: Number(snap.data().price) || 0 }
          }
        })

        // Aggregate quantities by product — a product with different extras combos
        // occupies several cart lines but draws from one stock pool.
        const qtyById = {}
        cartItems.forEach(i => { qtyById[i.id] = (qtyById[i.id] || 0) + i.quantity })
        for (const id of Object.keys(qtyById)) {
          const s = stockMap[id]
          if (typeof s === 'number') {
            const name = cartItems.find(i => i.id === id)?.name
            if (s <= 0) stockErrors.push(`"${name}" is currently unavailable`)
            else if (s < qtyById[id]) stockErrors.push(`"${name}": only ${s} available (you ordered ${qtyById[id]})`)
          }
        }

        if (stockErrors.length > 0) {
          const err = new Error('STOCK_ERROR')
          err.isStockError = true
          throw err
        }

        const stockClaims = {}
        for (const id of Object.keys(qtyById)) {
          if (typeof stockMap[id] === 'number') stockClaims[id] = Math.min(qtyById[id], 100)
        }

        // Package lines go first: the rules check the first `packageLines` items as packages
        const orderedLines     = [...packageLines, ...cartItems.filter(i => i.type !== 'package')]
        const verifiedItems    = orderedLines.map(i => {
          const base = { id: i.id, name: i.name, price: priceMap[i.id], quantity: Math.min(i.quantity, stockMap[i.id] ?? 100), category: i.category }
          if (i.type === 'package') return { ...base, ...packageById.get(i) }
          if (i.type === 'box') { base.type = 'box'; base.boxChoices = i.boxChoices || [] }
          else if (i.type === 'bite') {
            base.type = 'bite'
            base.pieceCount = i.pieceCount ?? null
            // Customer-chosen flavor (informational, no price impact)
            if (i.flavor) base.flavor = { id: i.flavor.id, name: i.flavor.name }
            if (i.flavor && i.flavorLabel && i.flavorLabel !== 'Flavor') base.flavorLabel = i.flavorLabel
          }
          const verifiedExtras = (i.extras || [])
            .filter(e => extrasMap[e.id])
            .map(e => ({ id: e.id, name: extrasMap[e.id].name, price: extrasMap[e.id].price }))
          if (verifiedExtras.length) base.extras = verifiedExtras
          return base
        })
        // `price` above stays the BASE product price so the offer math below never
        // discounts extras; line totals add the verified extras on top.
        const lineExtrasSum    = i => (i.extras || []).reduce((s, e) => s + e.price, 0)
        const verifiedSubtotal = verifiedItems.reduce((s, i) => s + (i.price + lineExtrasSum(i)) * i.quantity, 0)

        // Recompute offer discount from verified cart — never trust any stored amount.
        // isValid also enforces the one-box-per-BOGO rule; an invalid offer gets no
        // discount and is not recorded on the order.
        const { discountAmount: verifiedOfferDiscount, isValid: offerStillValid } = computeOfferResult(appliedOffer, verifiedItems, 0)

        // Re-validate promo code inside the transaction and mark it used atomically
        let verifiedPromoDiscount = 0
        let promoRef = null
        if (appliedPromo) {
          promoRef = doc(db, 'promoCodes', appliedPromo.id)
          const promoSnap = await txn.get(promoRef)
          const emailAlreadyUsed = (promoSnap.data()?.usedBy || []).includes(customerEmail)
          if (!promoSnap.exists() || !promoSnap.data().active || emailAlreadyUsed) {
            const promoMsg = !promoSnap.exists()     ? 'Promo code no longer exists'
              : !promoSnap.data().active             ? 'Promo code is no longer active'
              :                                        'You have already used this promo code'
            throw Object.assign(new Error('PROMO_ERROR'), { isPromoError: true, promoMsg })
          }
          verifiedPromoDiscount = Math.round(verifiedSubtotal * promoSnap.data().discountPercent / 100)
        }

        // Promo and offer are mutually exclusive — whichever is set wins
        const verifiedEffectiveDiscount = appliedPromo ? verifiedPromoDiscount : (offerStillValid ? verifiedOfferDiscount : 0)
        // Delivery is never priced here: the order is saved with deliveryFee null
        // ('pending', the admin sets it from the Uber price) or 0 ('free') when a valid
        // free-delivery offer is applied. Nothing delivery-related is read from the page.
        const isFreeDelivery  = !appliedPromo && offerStillValid && appliedOffer?.type === 'free_delivery'
        const verifiedTotal   = Math.max(0, verifiedSubtotal - verifiedEffectiveDiscount)   // products only
        // 50% deposit on EVERY order, recomputed from the verified products total — never
        // from the client-displayed amount. Firestore rules re-check this split on create.
        const { deposit: verifiedDeposit, remaining: verifiedRemaining } = calcDeposit(verifiedTotal)

        const orderData = {
          userId: currentUser?.uid || null, isGuest: !currentUser,
          userInfo: { name: checked.name.trim(), phone: normalizedPhone, email: customerEmail, address: checked.address.trim(), city },
          // Stored item price = unit price INCLUDING extras so existing order views
          // (price × quantity) stay correct; basePrice + extras keep the breakdown.
          items: verifiedItems.map(i => i.extras?.length
            ? { ...i, basePrice: i.price, price: i.price + lineExtrasSum(i) }
            : i),
          subtotal: verifiedSubtotal, total: verifiedTotal,
          deliveryFee: isFreeDelivery ? 0 : null, deliveryFeeStatus: isFreeDelivery ? 'free' : 'pending',
          appliedOffer: (appliedOffer && !appliedPromo && offerStillValid)
            ? {
                id: appliedOffer.id, title: appliedOffer.title, type: appliedOffer.type, discountAmount: verifiedOfferDiscount,
                // Which bite is the free gift (box_gift) — lets the admin see it on the order
                giftItem: appliedOffer.giftItem ? { id: appliedOffer.giftItem.id, name: appliedOffer.giftItem.name } : null,
              }
            : null,
          appliedPromo: appliedPromo ? { id: appliedPromo.id, code: appliedPromo.code, discountPercent: appliedPromo.discountPercent, discountAmount: verifiedPromoDiscount } : null,
          discountAmount: verifiedEffectiveDiscount, paymentMethod, requiresDeposit: true,
          depositAmount: verifiedDeposit, remainingAmount: verifiedRemaining, depositStatus: 'submitted', paymentProofPath,
          orderNote: orderNote.trim() || null, deliveryDate: deliveryDate || null, status: 'pending_payment', createdAt: serverTimestamp(),
          // How much stock this order takes per product — Firestore rules allow a
          // customer's stock decrement only up to this claim, and only in this transaction.
          stockClaims,
          // Only on orders with packages, checked by the rules through checks/packages below
          ...(packageLines.length ? { packageLines: packageLines.length } : {}),
        }

        // Verified totals + discount details for the confirmation screen (display only)
        placed = {
          total: verifiedTotal, depositAmount: verifiedDeposit, remainingAmount: verifiedRemaining,
          subtotal: orderData.subtotal, deliveryFee: orderData.deliveryFee, deliveryFeeStatus: orderData.deliveryFeeStatus,
          discountAmount: orderData.discountAmount,
          appliedPromo: orderData.appliedPromo, appliedOffer: orderData.appliedOffer,
          items: orderData.items, deliveryDate: orderData.deliveryDate,
        }

        txn.set(newOrderRef, orderData)
        // Its rule validates every package line against the real product and category
        if (packageLines.length) txn.set(doc(newOrderRef, 'checks', 'packages'), {})

        // Append customer email to usedBy — atomic with order creation, enforces one-use-per-email.
        // lastOrderId lets the rules verify this redemption belongs to the new order.
        if (promoRef) txn.update(promoRef, { usedBy: arrayUnion(customerEmail), lastOrderId: newOrderRef.id })

        // One decrement per product — lines of the same product are aggregated above.
        // lastOrderId lets the rules check the decrement against this order's stockClaims.
        for (const id of Object.keys(stockClaims)) {
          txn.update(doc(db, 'products', id), { stock: Math.max(0, stockMap[id] - stockClaims[id]), lastOrderId: newOrderRef.id })
        }

        // Signed-in customers: stamp the order time (rules allow one order per minute).
        if (currentUser) txn.set(doc(db, 'users', currentUser.uid), { lastOrderAt: serverTimestamp() }, { merge: true })
      })
    } catch (err) {
      if (err.isStockError) stockErrors.forEach(msg => toast.error(msg, { duration: 5000 }))
      else if (err.isPromoError) { removePromo(); toast.error(err.promoMsg, { duration: 5000 }) }
      else if (err.isItemError) toast.error(err.itemMsg, { duration: 7000 })
      else if (err?.code === 'permission-denied') {
        console.error('Order rejected by security rules:', err)
        toast.error('We couldn’t place this order. If you just placed one, please wait a minute and try again — or contact us on WhatsApp.', { duration: 7000 })
      }
      else { console.error('Order placement error:', err); toast.error('Something went wrong, please try again') }
      setLoading(false)
      return
    }

    // Order exists → upload the receipt to the path stored on it (retry a few times).
    localStorage.setItem(LAST_ORDER_KEY, String(nowMs()))
    let receiptUploaded = false
    for (let attempt = 1; attempt <= 3 && !receiptUploaded; attempt++) {
      try {
        const task = uploadBytesResumable(ref(storage, paymentProofPath), depositFile, { contentType: 'image/jpeg' })
        await new Promise((res, rej) => task.on('state_changed', null, rej, res))
        receiptUploaded = true
      } catch (err) {
        // Log the full error + code (e.g. storage/unauthorized) so failures are diagnosable.
        console.error(`Receipt upload attempt ${attempt} failed:`, err, '· code:', err?.code)
        if (attempt < 3) await sleep(1500 * attempt)
        else toast.error(uploadErrorMessage(err), { duration: 6000 })
      }
    }

    clearCart(); removeOffer(); removePromo()
    if (receiptUploaded) toast.success('Order placed successfully! 🎉')
    navigate('/order-success', { state: { orderId: newOrderRef.id, requiresDeposit: true, paymentMethod, receiptUploadFailed: !receiptUploaded, ...placed } })
    setLoading(false)
  }

  const displayUnits = getOfferDisplayUnits(appliedOffer, cartItems)

  return (
    <div className="checkout-page">
      <SEO title="Checkout" description="Complete your order of handcrafted cookies and desserts from Melted Egypt." path="/checkout" />
      <h1>Checkout</h1>
      <div className="checkout-grid">

        {/* ── LEFT ── */}
        <div>
          {!currentUser && (
            <div className="checkout-mode-tabs">
              <button className="checkout-mode-tab active" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <FontAwesomeIcon icon={faCartShopping} style={{ fontSize: 15 }} /> Continue as Guest
              </button>
              <button className="checkout-mode-tab" onClick={() => navigate('/login', { state: { from: '/checkout' } })} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <FontAwesomeIcon icon={faUser} style={{ fontSize: 15 }} /> Sign In
              </button>
            </div>
          )}

          {/* Personal info */}
          <div className="checkout-section">
            <h3 style={{ display: 'flex', alignItems: 'center', gap: 8 }}><FontAwesomeIcon icon={faClipboardList} style={{ fontSize: 18, color: 'var(--brown)' }} /> Your Information</h3>
            <div className="form-row">
              <div className="form-group">
                <label className="form-label">Full Name</label>
                <input placeholder="Your name" maxLength={MAX_NAME} value={form.name} onChange={set('name')} className={formErrors.name ? 'error' : ''} />
                <FieldError errors={formErrors} name="name" />
              </div>
              <div className="form-group">
                <label className="form-label">Phone Number</label>
                <input type="tel" inputMode="tel" autoComplete="tel" placeholder="01xxxxxxxxx" maxLength={20} value={form.phone} onChange={set('phone')} onBlur={() => setForm(f => ({ ...f, phone: normalizeEgyptPhone(f.phone) }))} className={formErrors.phone ? 'error' : ''} />
                <FieldError errors={formErrors} name="phone" />
              </div>
            </div>
            <div className="form-group">
              <label className="form-label">Email</label>
              <input type="email" placeholder="you@example.com" maxLength={MAX_EMAIL} value={form.email} onChange={set('email')} className={formErrors.email ? 'error' : ''} />
              <FieldError errors={formErrors} name="email" />
            </div>
          </div>

          {/* Delivery */}
          <div className="checkout-section">
            <h3 style={{ display: 'flex', alignItems: 'center', gap: 8 }}><FontAwesomeIcon icon={faTruck} style={{ fontSize: 18, color: 'var(--brown)' }} /> Delivery</h3>
            <p style={{ fontSize: 14, color: 'var(--text-light)', marginBottom: 16 }}>
              Delivery available in Cairo and Giza only.
            </p>
            <div className="city-options">
              <div className={`city-option ${city === 'cairo' ? 'selected' : ''}`} onClick={() => setCity('cairo')}>
                <div className="city-icon"><FontAwesomeIcon icon={faLocationDot} style={{ fontSize: 26, color: 'var(--brown)' }} /></div><p>Cairo</p>
              </div>
              <div className={`city-option ${city === 'giza' ? 'selected' : ''}`} onClick={() => setCity('giza')}>
                <div className="city-icon"><FontAwesomeIcon icon={faLocationDot} style={{ fontSize: 26, color: 'var(--brown)' }} /></div><p>Giza</p>
              </div>
            </div>
            <div className="form-group" style={{ marginTop: 20 }}>
              <label className="form-label">Full Address</label>
              <input placeholder="Area, Street, Building number..." maxLength={MAX_ADDRESS} value={form.address} onChange={set('address')} className={formErrors.address ? 'error' : ''} />
              <FieldError errors={formErrors} name="address" />
            </div>
            {/* Honeypot — invisible to people (off-screen, not focusable, hidden from screen
                readers). Bots that auto-fill every field fill it, and the order is refused. */}
            <div aria-hidden="true" style={{ position: 'absolute', left: '-10000px', top: 'auto', width: 1, height: 1, overflow: 'hidden' }}>
              <label>Leave this field empty<input type="text" name="website" tabIndex={-1} autoComplete="off" value={honeypot} onChange={e => setHoneypot(e.target.value)} /></label>
            </div>
            <div className="form-group" style={{ marginTop: 16 }}>
              <label className="form-label">{leadTime.days ? 'Delivery Date' : 'Preferred Delivery Date'} <span style={{ fontWeight: 400, color: 'var(--text-light)' }}>{leadTime.days ? '(required)' : '(optional)'}</span></label>
              <input type="date" min={minDate} value={deliveryDate} onChange={e => { setDeliveryDate(e.target.value); setFormErrors(prev => ({ ...prev, deliveryDate: '' })) }} className={formErrors.deliveryDate ? 'error' : ''} style={{ maxWidth: 220 }} />
              <FieldError errors={formErrors} name="deliveryDate" />
              {leadTime.days > 0 && !formErrors.deliveryDate && (
                <p style={{ fontSize: 13, color: 'var(--brown)', fontWeight: 600, marginTop: 6, display: 'flex', alignItems: 'center', gap: 6 }}>
                  <FontAwesomeIcon icon={faClock} style={{ fontSize: 13 }} /> {leadTimeText(leadTime)} — earliest: {formatScheduleDate(minDate)}
                </p>
              )}
              {deliveryDate && !leadTime.days && <p style={{ fontSize: 12, color: 'var(--text-light)', marginTop: 4 }}>We'll do our best to deliver on your chosen date.</p>}
            </div>
            <div className="form-group" style={{ marginTop: 16 }}>
              <label className="form-label">Order Notes <span style={{ fontWeight: 400, color: 'var(--text-light)' }}>(optional)</span></label>
              <textarea placeholder="Any special instructions, allergies, or requests..." maxLength={MAX_NOTE} value={orderNote} onChange={e => setOrderNote(e.target.value)} rows={3} style={{ resize: 'vertical', minHeight: 72 }} />
            </div>
          </div>

          {/* Applied Offer */}
          {appliedOffer ? (
            <div className="checkout-section">
              <h3 style={{ display: 'flex', alignItems: 'center', gap: 8 }}><FontAwesomeIcon icon={faGift} style={{ fontSize: 18, color: 'var(--brown)' }} /> Applied Offer</h3>
              <div style={{ padding: '16px 18px', background: 'var(--cream)', borderRadius: 'var(--radius-sm)', border: '1.5px solid var(--brown)' }}>
                <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 }}>
                  <div style={{ flex: 1 }}>
                    <div style={{ fontWeight: 700, color: 'var(--brown-dark)', fontSize: 15, marginBottom: 4 }}>{appliedOffer.title}</div>
                    <div style={{ fontSize: 12, color: 'var(--text-light)', marginBottom: displayUnits.length ? 10 : 0 }}>
                      {OFFER_TYPE_LABEL[appliedOffer.type] || appliedOffer.type}
                      {appliedOffer.type === 'custom' && appliedOffer.discountPercent ? ` — ${appliedOffer.discountPercent}% off` : ''}
                    </div>
                    {displayUnits.length > 0 && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                        {displayUnits.map((s, i) => (
                          <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
                            {s.imageUrl && <img src={s.imageUrl} alt={s.name} style={{ width: 28, height: 28, objectFit: 'cover', borderRadius: 5, flexShrink: 0 }} />}
                            <span style={{ color: 'var(--brown-dark)', fontWeight: 500 }}>{s.name}</span>
                            <span style={{ color: 'var(--text-light)', textDecoration: s.isFree ? 'line-through' : 'none' }}>{s.price} EGP</span>
                            {s.isFree && <span style={{ fontSize: 11, fontWeight: 700, color: '#2E7D32', background: '#E8F5E9', borderRadius: 4, padding: '1px 6px' }}>FREE</span>}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                  <button onClick={removeOffer} style={{ background: 'none', border: 'none', color: 'var(--text-light)', cursor: 'pointer', lineHeight: 1, flexShrink: 0, padding: '2px 4px' }} title="Remove offer">
                    <FontAwesomeIcon icon={faXmark} style={{ fontSize: 18 }} />
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="checkout-section">
              <h3 style={{ display: 'flex', alignItems: 'center', gap: 8 }}><FontAwesomeIcon icon={faGift} style={{ fontSize: 18, color: 'var(--brown)' }} /> Offers</h3>
              <p style={{ fontSize: 13, color: 'var(--text-light)' }}>
                No offer applied.{' '}
                <button onClick={() => navigate('/offers')} style={{ background: 'none', border: 'none', color: 'var(--brown)', fontWeight: 600, cursor: 'pointer', fontSize: 13, padding: 0, textDecoration: 'underline' }}>
                  Browse offers →
                </button>
              </p>
            </div>
          )}

          {/* Promo Code */}
          <div className="checkout-section">
            <h3 style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <FontAwesomeIcon icon={faTag} style={{ fontSize: 18, color: 'var(--brown)' }} /> Promo Code
            </h3>
            {appliedPromo ? (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '13px 16px', background: '#E8F5E9', borderRadius: 'var(--radius-sm)', border: '1.5px solid #A5D6A7' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <FontAwesomeIcon icon={faCircleCheck} style={{ fontSize: 16, color: '#2E7D32' }} />
                  <div>
                    <span style={{ fontFamily: 'monospace', fontWeight: 700, color: '#2E7D32', fontSize: 15, letterSpacing: 1 }}>{appliedPromo.code}</span>
                    <span style={{ fontSize: 13, color: '#2E7D32', marginLeft: 10 }}>−{appliedPromo.discountPercent}% off · saves {promoDiscount} EGP</span>
                  </div>
                </div>
                <button
                  onClick={() => { removePromo(); setPromoError('') }}
                  style={{ background: 'none', border: 'none', color: '#2E7D32', cursor: 'pointer', padding: '2px 4px', opacity: 0.7 }}
                  title="Remove promo code"
                >
                  <FontAwesomeIcon icon={faXmark} style={{ fontSize: 18 }} />
                </button>
              </div>
            ) : (
              <div>
                <div style={{ display: 'flex', gap: 10 }}>
                  <input
                    placeholder="Enter promo code"
                    value={promoInput}
                    onChange={e => { setPromoInput(e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g, '')); setPromoError('') }}
                    onKeyDown={e => e.key === 'Enter' && handleApplyPromo()}
                    className={promoError ? 'error' : ''}
                    style={{ fontFamily: 'monospace', letterSpacing: 1 }}
                    maxLength={20}
                  />
                  <button
                    className="btn btn-outline"
                    onClick={handleApplyPromo}
                    disabled={promoLoading || !promoInput.trim()}
                    style={{ whiteSpace: 'nowrap', flexShrink: 0, opacity: (promoLoading || !promoInput.trim()) ? 0.55 : 1 }}
                  >
                    {promoLoading ? 'Checking…' : 'Apply'}
                  </button>
                </div>
                {promoError && (
                  <div className="field-error" style={{ marginTop: 7, display: 'flex', alignItems: 'center', gap: 5 }}>
                    <FontAwesomeIcon icon={faTriangleExclamation} style={{ fontSize: 12 }} /> {promoError}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Payment Method */}
          <div className="checkout-section">
            <h3 style={{ display: 'flex', alignItems: 'center', gap: 8 }}><FontAwesomeIcon icon={faCreditCard} style={{ fontSize: 18, color: 'var(--brown)' }} /> Payment Method</h3>
            <p style={{ fontSize: 13, color: 'var(--text-light)', marginBottom: 12 }}>How will you pay the remaining 50% on delivery?</p>
            <div className="payment-options">
              <div className={`payment-option ${paymentMethod === 'cash' ? 'selected' : ''}`} onClick={() => setPaymentMethod('cash')}>
                <div className="payment-option-radio">{paymentMethod === 'cash' && <div className="radio-dot" />}</div>
                <div>
                  <div className="payment-option-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}><FontAwesomeIcon icon={faMoneyBill} style={{ fontSize: 15 }} /> Cash on Delivery</div>
                  <div className="payment-option-sub">Pay the remaining 50% in cash when your order arrives</div>
                </div>
              </div>

              <div className={`payment-option ${paymentMethod === 'instapay' ? 'selected' : ''}`} onClick={() => setPaymentMethod('instapay')}>
                <div className="payment-option-radio">{paymentMethod === 'instapay' && <div className="radio-dot" />}</div>
                <div>
                  <div className="payment-option-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}><FontAwesomeIcon icon={faCreditCard} style={{ fontSize: 15 }} /> InstaPay</div>
                  <div className="payment-option-sub">Pay the remaining 50% via InstaPay on delivery</div>
                </div>
              </div>

              <div className={`payment-option ${paymentMethod === 'wallet' ? 'selected' : ''}`} onClick={() => setPaymentMethod('wallet')}>
                <div className="payment-option-radio">{paymentMethod === 'wallet' && <div className="radio-dot" />}</div>
                <div>
                  <div className="payment-option-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}><FontAwesomeIcon icon={faWallet} style={{ fontSize: 15 }} /> Wallet \ محفظة (Vodafone Cash)</div>
                  <div className="payment-option-sub">Pay the remaining 50% by mobile wallet transfer on delivery</div>
                </div>
              </div>
            </div>
          </div>

          {/* 50% deposit — required on every order, paid now by InstaPay or wallet */}
          <div className="checkout-section">
            <h3 style={{ display: 'flex', alignItems: 'center', gap: 8 }}><FontAwesomeIcon icon={faWallet} style={{ fontSize: 18, color: 'var(--brown)' }} /> Deposit Required (50%)</h3>
            <div className="deposit-box">
              <h4 style={{ display: 'flex', alignItems: 'center', gap: 6 }}><FontAwesomeIcon icon={faTriangleExclamation} style={{ fontSize: 15 }} /> A 50% deposit is required to confirm your order</h4>
              <p>Transfer the deposit now via InstaPay or wallet and upload the receipt:</p>
              <div className="deposit-amount">{depositAmount} EGP</div>
              <p>Products total: {productsTotal} EGP · Remaining {remainingAmount} EGP{freeDelivery ? '' : ' + delivery fee'} due on delivery ({REMAINING_METHOD_LABELS[paymentMethod]})</p>
            </div>
            {settings.transferNumber && (
              <div className="transfer-box">
                <span>Vodafone Cash / Wallet number:</span>
                <strong>{settings.transferNumber}</strong>
              </div>
            )}
            {settings.instapayAccount && (
              <div className="transfer-box" style={{ marginTop: 8, background: 'var(--brown-light)' }}>
                <span>Or via InstaPay:</span>
                <strong>{settings.instapayAccount}</strong>
              </div>
            )}
            <p style={{ fontSize: 13, color: 'var(--text-light)', margin: '20px 0 8px' }}>Upload deposit transfer receipt (required):</p>
            <label className="upload-area-v2">
              <input type="file" accept="image/*" onChange={handleReceiptFile} style={{ display: 'none' }} />
              {depositPreview
                ? <img src={depositPreview} alt="receipt" style={{ maxWidth: '100%', maxHeight: 200, borderRadius: 10, display: 'block', margin: '0 auto' }} />
                : <div className="upload-placeholder">
                    <div className="upload-icon"><FontAwesomeIcon icon={faCamera} style={{ fontSize: 40, color: 'var(--brown-light)' }} /></div>
                    <p className="upload-text">Click to upload transfer screenshot</p>
                    <p className="upload-hint">JPG, PNG — large photos are optimised automatically</p>
                  </div>
              }
            </label>
          </div>
        </div>

        {/* ── RIGHT: Order Summary ── */}
        <div>
          <div className="order-summary-card">
            <h3>Order Summary</h3>
            {cartItems.map(item => (
              <div key={cartLineKey(item)} className="summary-item" style={{ alignItems: 'flex-start', paddingTop: 14, paddingBottom: 14 }}>
                <div style={{ flex: 1 }}>
                  <div className="summary-item-name" style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    {item.type === 'box' && (
                      <span style={{ fontSize: 10, fontWeight: 700, color: 'var(--brown)', background: 'var(--pink-light)', borderRadius: 4, padding: '1px 6px', flexShrink: 0 }}>BOX</span>
                    )}
                    {item.name}
                  </div>
                  {item.type === 'box' && item.boxChoices?.length > 0 && (
                    <div style={{ fontSize: 12, color: 'var(--text-light)', marginTop: 3, lineHeight: 1.5 }}>
                      {item.boxChoices.map(c => c.quantity > 1 ? `${c.name} ×${c.quantity}` : c.name).join(' · ')}
                    </div>
                  )}
                  <PackageDetails item={item} />
                  {item.flavor && (
                    <div style={{ fontSize: 12, color: 'var(--brown)', marginTop: 3, lineHeight: 1.5, fontWeight: 600 }}>
                      {item.flavorLabel || 'Flavor'}: {item.flavor.name}
                    </div>
                  )}
                  {item.extras?.length > 0 && (
                    <div style={{ fontSize: 12, color: 'var(--brown)', marginTop: 3, lineHeight: 1.5 }}>
                      {item.extras.map(e => `+ ${e.name} (+${e.price} EGP)`).join(' · ')}
                    </div>
                  )}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8 }}>
                    <button className="qty-btn-mini" onClick={() => handleQtyChange(item, -1)}>
                      {item.quantity === 1 ? <FontAwesomeIcon icon={faTrash} style={{ fontSize: 12 }} /> : '−'}
                    </button>
                    <span className="qty-value-mini">{item.quantity}</span>
                    <button className="qty-btn-mini" onClick={() => handleQtyChange(item, 1)} disabled={item.quantity >= (typeof item.stock === 'number' && item.stock > 0 ? item.stock : 100)}>+</button>
                    <span style={{ fontSize: 12, color: 'var(--text-light)' }}>× {itemUnitPrice(item)} EGP</span>
                  </div>
                </div>
                <div className="summary-item-price" style={{ marginTop: 4 }}>{itemUnitPrice(item) * item.quantity} EGP</div>
              </div>
            ))}

            <div style={{ borderTop: '1px dashed var(--border)', margin: '8px 0' }} />
            <div className="summary-row"><span>Subtotal</span><span>{subtotal} EGP</span></div>
            {appliedPromo && promoDiscount > 0 && (
              <div className="summary-row" style={{ color: '#e53935', fontWeight: 600 }}>
                <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                  <FontAwesomeIcon icon={faTag} style={{ fontSize: 14 }} /> Promo code “{appliedPromo.code}” (−{appliedPromo.discountPercent}%)
                </span>
                <span>−{promoDiscount} EGP</span>
              </div>
            )}
            {appliedOffer && !appliedPromo && offerDiscount > 0 && (
              <div className="summary-row" style={{ color: '#2E7D32', fontWeight: 600 }}>
                <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}><FontAwesomeIcon icon={faGift} style={{ fontSize: 14 }} /> Offer “{appliedOffer.title}”</span>
                <span>−{offerDiscount} EGP</span>
              </div>
            )}
            <div className="summary-row total"><span>Total (products)</span><span>{productsTotal} EGP</span></div>
            {freeDelivery ? (
              <div className="summary-row">
                <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}><FontAwesomeIcon icon={faTruck} style={{ fontSize: 14 }} /> Delivery</span>
                <span style={{ color: '#2E7D32', fontWeight: 600 }}>Free (offer)</span>
              </div>
            ) : (
              <div className="delivery-fee-note" style={{ fontSize: 12, color: 'var(--text-light)', margin: '2px 0 8px', display: 'flex', alignItems: 'flex-start', gap: 6, lineHeight: 1.5 }}>
                <FontAwesomeIcon icon={faTruck} style={{ fontSize: 12, marginTop: 3 }} /> {DELIVERY_FEE_NOTE}
              </div>
            )}
            <div className="summary-row" style={{ color: 'var(--brown)', fontWeight: 600 }}>
              <span>Deposit (50%) — pay now</span><span>{depositAmount} EGP</span>
            </div>
            <div className="summary-row">
              <span>Remaining on delivery</span><span>{remainingAmount} EGP{freeDelivery ? '' : ' + delivery fee'}</span>
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-light)', textAlign: 'right' }}>
              Remaining paid by: {REMAINING_METHOD_LABELS[paymentMethod]}
            </div>

            {appliedOffer && !appliedPromo && (offerDiscount > 0 || appliedOffer.type === 'free_delivery') && (
              <div style={{ padding: '10px 14px', background: '#E8F5E9', borderRadius: 'var(--radius-sm)', fontSize: 13, color: '#2E7D32', fontWeight: 600, marginTop: 8 }}>
                {appliedOffer.type === 'free_delivery' ? 'Your delivery is free!' : `You saved ${offerDiscount} EGP!`}
              </div>
            )}
            {appliedPromo && promoDiscount > 0 && (
              <div style={{ padding: '10px 14px', background: '#FFF3E0', borderRadius: 'var(--radius-sm)', fontSize: 13, color: '#E65100', fontWeight: 600, marginTop: 8, display: 'flex', alignItems: 'center', gap: 6 }}>
                <FontAwesomeIcon icon={faTag} style={{ fontSize: 13 }} />
                Code {appliedPromo.code} saves you {promoDiscount} EGP!
              </div>
            )}

            <div style={{ marginTop: 12, padding: '10px 14px', background: 'var(--cream)', borderRadius: 'var(--radius-sm)', fontSize: 13, color: 'var(--text-light)', display: 'flex', alignItems: 'center', gap: 6 }}>
              <FontAwesomeIcon icon={faClock} style={{ fontSize: 13 }} /> Confirmed after we review your deposit receipt
            </div>
            <button className="btn btn-primary full-width mt-6" onClick={handleSubmit} disabled={loading} style={{ fontSize: 15, padding: '16px', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}>
              {loading ? 'Placing order...' : <><FontAwesomeIcon icon={faCircleCheck} style={{ fontSize: 17 }} /> Place Order</>}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
