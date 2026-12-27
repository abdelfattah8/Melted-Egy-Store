// Security-rules tests for firestore.rules + storage.rules, run against the LOCAL
// Firebase emulators only (project id "demo-melted" — the demo- prefix guarantees
// nothing ever touches a real Firebase project).
//
// Run:  npm run test:rules
// Needs: Java 25+ and firebase-tools (`npm i -g firebase-tools`) on your PATH.
//
// Every order below is built the same way src/pages/Checkout.jsx builds it, inside a
// transaction that also decrements stock, redeems the promo and stamps lastOrderAt.

import { test, before, after, beforeEach } from 'node:test'
import { readFileSync } from 'node:fs'
import {
  initializeTestEnvironment, assertSucceeds, assertFails,
} from '@firebase/rules-unit-testing'
import {
  doc, setDoc, getDoc, updateDoc, deleteDoc, runTransaction, serverTimestamp,
  arrayUnion, Timestamp, collection, getDocs,
} from 'firebase/firestore'
import { ref, uploadBytes, getBytes, deleteObject } from 'firebase/storage'

let env
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9])
let seq = 0
const newId = () => `order${Date.now()}${++seq}`

before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-melted',
    firestore: { rules: readFileSync('firestore.rules', 'utf8') },
    storage:   { rules: readFileSync('storage.rules', 'utf8') },
  })
})
after(async () => { await env?.cleanup() })

beforeEach(async () => {
  await env.clearFirestore()
  await env.clearStorage()
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore()
    await setDoc(doc(db, 'users/admin'), { name: 'Admin', email: 'admin@x.com', isAdmin: true })
    await setDoc(doc(db, 'users/alice'), { name: 'Alice', phone: '01012345678', email: 'alice@x.com', address: 'Cairo', city: 'cairo', isAdmin: false, wishlistLegacy: ['old-field'] })
    await setDoc(doc(db, 'users/bob'),   { name: 'Bob', phone: '01112345678', email: 'bob@x.com', address: 'Giza', city: 'giza', isAdmin: false })
    await setDoc(doc(db, 'products/p1'),   { name: 'Cookie', price: 100, stock: 10, available: true, category: 'cookies' })
    await setDoc(doc(db, 'products/p2'),   { name: 'Brownie', price: 50, available: true, category: 'brownies' })
    await setDoc(doc(db, 'products/box1'), { name: 'Cookie Box', price: 300, type: 'box', available: true, category: 'cookies' })
    await setDoc(doc(db, 'products/bite1'),{ name: 'Mini Bites', price: 120, type: 'bite', pieceCount: 6, available: true, category: 'cookies' })
    await setDoc(doc(db, 'offers/off1'),   { title: 'Free Delivery', type: 'free_delivery', active: true })
    await setDoc(doc(db, 'offers/offOld'), { title: 'Expired', type: 'custom', active: false })
    await setDoc(doc(db, 'offers/offPct'), { title: '10% off', type: 'custom', discountPercent: 10, active: true })
    await setDoc(doc(db, 'promoCodes/promo1'), { code: 'SAVE10', active: true, discountPercent: 10, usedBy: ['someone@x.com'] })
    await setDoc(doc(db, 'promoCodes/promoOff'), { code: 'OLD', active: false, discountPercent: 50, usedBy: [] })
    await setDoc(doc(db, 'settings/main'), { transferNumber: '01000000000' })
  })
})

const guestDb = () => env.unauthenticatedContext().firestore()
const userDb  = uid => env.authenticatedContext(uid).firestore()
const adminDb = () => env.authenticatedContext('admin').firestore()

const plainLine = (qty = 2) => ({ id: 'p1', name: 'Cookie', price: 100, quantity: qty, category: 'cookies' })

/**
 * Builds an order exactly like Checkout.jsx does. Delivery is not charged at checkout:
 * total = products after discounts; deliveryFee null + 'pending' (the admin sets it
 * later), or 0 + 'free' when a free-delivery offer is applied.
 */
function makeOrder(orderId, { uid = null, items = [plainLine()], discount = 0, offer = null, promo = null, email = 'guest@x.com', stockClaims = { p1: 2 }, ...overrides } = {}) {
  const subtotal = items.reduce((s, i) => s + i.price * i.quantity, 0)
  const total    = Math.max(0, subtotal - discount)
  const deposit  = Math.round(total / 2)
  const free     = offer?.type === 'free_delivery'
  return {
    userId: uid, isGuest: !uid,
    userInfo: { name: 'Test Customer', phone: '01030644972', email, address: '12 Street, Nasr City', city: 'cairo' },
    items, subtotal, total,
    deliveryFee: free ? 0 : null, deliveryFeeStatus: free ? 'free' : 'pending',
    appliedOffer: offer, appliedPromo: promo,
    discountAmount: discount, paymentMethod: 'cash',
    requiresDeposit: true, depositAmount: deposit, remainingAmount: total - deposit, depositStatus: 'submitted',
    paymentProofPath: `deposits/${orderId}/proof_1765100000000.jpg`,
    orderNote: null, deliveryDate: null, status: 'pending_payment', createdAt: serverTimestamp(),
    stockClaims,
    ...overrides,
  }
}

/** The checkout transaction: order + stock decrements + promo redemption + rate-limit stamp. */
function placeOrder(db, orderId, data, { stock = { p1: 8 }, promoId = null, uid = null, check = !!data.packageLines } = {}) {
  return runTransaction(db, async txn => {
    txn.set(doc(db, 'orders', orderId), data)
    if (check) txn.set(doc(db, 'orders', orderId, 'checks', 'packages'), {})   // package orders only
    for (const [id, newStock] of Object.entries(stock)) {
      txn.update(doc(db, 'products', id), { stock: newStock, lastOrderId: orderId })
    }
    if (promoId) txn.update(doc(db, 'promoCodes', promoId), { usedBy: arrayUnion(data.userInfo.email), lastOrderId: orderId })
    if (uid) txn.set(doc(db, 'users', uid), { lastOrderAt: serverTimestamp() }, { merge: true })
  })
}

const upload = (ctx, path, contentType = 'image/jpeg', bytes = JPEG) =>
  uploadBytes(ref(ctx.storage(), path), bytes, { contentType })

// ════════════════════════ ALLOWED: real orders ════════════════════════

test('guest order: order + stock decrement + receipt upload succeed', async () => {
  const id = newId()
  const data = makeOrder(id)
  await assertSucceeds(placeOrder(guestDb(), id, data))
  await assertSucceeds(upload(env.unauthenticatedContext(), data.paymentProofPath))
})

test('logged-in order (bite + flavor + extras + note + delivery date, wallet) succeeds and customer can read it', async () => {
  const id = newId()
  const bite = {
    id: 'bite1', name: 'Mini Bites', price: 135, basePrice: 120, quantity: 1, category: 'cookies',
    type: 'bite', pieceCount: 6, flavor: { id: 'f1', name: 'Nutella' }, extras: [{ id: 'x1', name: 'Sauce', price: 15 }],
  }
  const data = makeOrder(id, {
    uid: 'alice', email: 'alice@x.com', items: [plainLine(), bite], stockClaims: { p1: 2 },
    paymentMethod: 'wallet', orderNote: 'Ring the bell please', deliveryDate: '2026-12-12',
  })
  await assertSucceeds(placeOrder(userDb('alice'), id, data, { uid: 'alice' }))
  await assertSucceeds(upload(env.authenticatedContext('alice'), data.paymentProofPath))
  await assertSucceeds(getDoc(doc(userDb('alice'), 'orders', id)))
})

test('box order with chosen flavors succeeds', async () => {
  const id = newId()
  const box = { id: 'box1', name: 'Cookie Box', price: 300, quantity: 1, category: 'cookies', type: 'box',
    boxChoices: [{ id: 'p1', name: 'Cookie', quantity: 4, imageUrl: '' }, { id: 'p2', name: 'Brownie', quantity: 2, imageUrl: '' }] }
  await assertSucceeds(placeOrder(guestDb(), id, makeOrder(id, { items: [box], stockClaims: {} }), { stock: {} }))
})

test('offer order (free delivery) succeeds', async () => {
  const id = newId()
  const offer = { id: 'off1', title: 'Free Delivery', type: 'free_delivery', discountAmount: 0, giftItem: null }
  const data = makeOrder(id, { offer })
  if (data.deliveryFee !== 0 || data.deliveryFeeStatus !== 'free' || data.total !== 200) throw new Error('fixture wrong')
  await assertSucceeds(placeOrder(guestDb(), id, data))
})

test('offer order (custom % discount) succeeds with delivery fee pending', async () => {
  const id = newId()
  const offer = { id: 'offPct', title: '10% off', type: 'custom', discountAmount: 20, giftItem: null }
  await assertSucceeds(placeOrder(guestDb(), id, makeOrder(id, { offer, discount: 20 })))
})

test('promo order succeeds and appends exactly the order email to usedBy', async () => {
  const id = newId()
  const promo = { id: 'promo1', code: 'SAVE10', discountPercent: 10, discountAmount: 20 }
  const data = makeOrder(id, { promo, discount: 20, email: 'new@x.com' })
  await assertSucceeds(placeOrder(guestDb(), id, data, { promoId: 'promo1' }))
  let snap
  await env.withSecurityRulesDisabled(async ctx => { snap = await getDoc(doc(ctx.firestore(), 'promoCodes/promo1')) })
  if (JSON.stringify(snap.data().usedBy) !== JSON.stringify(['someone@x.com', 'new@x.com'])) throw new Error('usedBy wrong')
})

test('20-line order (the maximum) succeeds even in the heaviest case: logged-in + promo + stock + full bite lines', async () => {
  const id = newId()
  const items = Array.from({ length: 20 }, (_, n) => ({ id: 'p2', name: `Brownie bites ${n}`, price: 65, basePrice: 50, quantity: 2, category: 'brownies',
    type: 'bite', pieceCount: 6, flavor: { id: 'f1', name: 'Nutella' }, extras: [{ id: 'x1', name: 'Sauce', price: 15 }] }))
  items[0] = plainLine()
  const subtotal = items.reduce((s, i) => s + i.price * i.quantity, 0)
  const discount = Math.round(subtotal * 10 / 100)
  const promo = { id: 'promo1', code: 'SAVE10', discountPercent: 10, discountAmount: discount }
  const data = makeOrder(id, { uid: 'alice', email: 'alice@x.com', items, promo, discount })
  await assertSucceeds(placeOrder(userDb('alice'), id, data, { uid: 'alice', promoId: 'promo1' }))
})

test('20 box lines with 12 chosen flavors each (logged-in + promo) succeeds', async () => {
  const id = newId()
  const choices = Array.from({ length: 12 }, (_, k) => ({ id: 'flv' + k, name: 'Flavor ' + k, quantity: 1, imageUrl: 'https://firebasestorage.googleapis.com/v0/b/x/o/products%2Fflavor_' + k + '.jpg?alt=media' }))
  const items = Array.from({ length: 20 }, (_, k) => ({ id: 'box1', name: 'Cookie Box ' + k, price: 300, quantity: 1, category: 'cookies', type: 'box', boxChoices: choices }))
  const subtotal = 20 * 300, discount = Math.round(subtotal * 10 / 100)
  const promo = { id: 'promo1', code: 'SAVE10', discountPercent: 10, discountAmount: discount }
  await assertSucceeds(placeOrder(userDb('alice'), id, makeOrder(id, { uid: 'alice', email: 'alice@x.com', items, promo, discount, stockClaims: {} }), { stock: {}, uid: 'alice', promoId: 'promo1' }))
})

test('promo code already used by 3,000 customers can still be redeemed', async () => {
  await env.withSecurityRulesDisabled(ctx => updateDoc(doc(ctx.firestore(), 'promoCodes/promo1'),
    { usedBy: Array.from({ length: 3000 }, (_, k) => `customer${k}@example.com`) }))
  const id = newId()
  const promo = { id: 'promo1', code: 'SAVE10', discountPercent: 10, discountAmount: 20 }
  await assertSucceeds(placeOrder(guestDb(), id, makeOrder(id, { promo, discount: 20, email: 'late@x.com' }), { promoId: 'promo1' }))
})

test('20-line offer order succeeds', async () => {
  const id = newId()
  const items = Array.from({ length: 20 }, (_, n) => ({ id: 'p2', name: `Brownie ${n}`, price: 50, quantity: 1, category: 'brownies' }))
  const offer = { id: 'off1', title: 'Free Delivery', type: 'free_delivery', discountAmount: 0, giftItem: null }
  await assertSucceeds(placeOrder(guestDb(), id, makeOrder(id, { items, offer, stockClaims: {} }), { stock: {} }))
})

test('logged-in user can order again after 60 s', async () => {
  await env.withSecurityRulesDisabled(ctx => updateDoc(doc(ctx.firestore(), 'users/alice'),
    { lastOrderAt: Timestamp.fromMillis(Date.now() - 120_000) }))
  const id = newId()
  await assertSucceeds(placeOrder(userDb('alice'), id, makeOrder(id, { uid: 'alice', email: 'alice@x.com' }), { uid: 'alice' }))
})

// ════════════════════════ ALLOWED: users & admin ════════════════════════

test('register creates own user doc with isAdmin:false; profile update works (legacy fields kept)', async () => {
  const db = userDb('carol')
  await assertSucceeds(setDoc(doc(db, 'users/carol'), { name: 'Carol', phone: '01098765432', email: 'carol@x.com', address: 'Maadi', city: 'cairo', isAdmin: false, createdAt: new Date() }))
  await assertSucceeds(updateDoc(doc(userDb('alice'), 'users/alice'), { name: 'Alice B', phone: '01111111111', address: 'New address', city: 'giza' }))
})

test('admin can do everything', async () => {
  const id = newId()
  await assertSucceeds(placeOrder(guestDb(), id, makeOrder(id)))
  await assertSucceeds(upload(env.unauthenticatedContext(), `deposits/${id}/proof_1765100000000.jpg`))
  const a = adminDb()
  await assertSucceeds(getDocs(collection(a, 'orders')))
  await assertSucceeds(updateDoc(doc(a, 'orders', id), { status: 'confirmed', depositStatus: 'approved' }))
  await assertSucceeds(updateDoc(doc(a, 'orders', id), { deliverySchedule: { date: '2026-12-10', from: '09:00', to: '13:00', updatedAt: serverTimestamp() } }))
  await assertSucceeds(updateDoc(doc(a, 'orders', id), { deliverySchedule: null }))
  await assertSucceeds(updateDoc(doc(a, 'orders', id), { deliveryFee: 120, deliveryFeeStatus: 'set' }))   // admin sets the Uber fee
  await assertSucceeds(setDoc(doc(a, 'products/new'), { name: 'New', price: 10, available: true }))
  await assertSucceeds(updateDoc(doc(a, 'products/p1'), { stock: 0, price: 120 }))
  await assertSucceeds(updateDoc(doc(a, 'promoCodes/promo1'), { active: false, usedBy: [] }))
  await assertSucceeds(setDoc(doc(a, 'settings/main'), { transferNumber: '01200000000' }, { merge: true }))
  await assertSucceeds(setDoc(doc(a, 'offers/o2'), { title: 'X', active: true }))
  await assertSucceeds(getDoc(doc(a, 'users/alice')))
  await assertSucceeds(deleteDoc(doc(a, 'orders', id)))
  const admin = env.authenticatedContext('admin')
  await assertSucceeds(getBytes(ref(admin.storage(), `deposits/${id}/proof_1765100000000.jpg`)))
  await assertSucceeds(upload(admin, 'products/123_cookie.jpg'))
  await assertSucceeds(upload(admin, 'offers/123_banner.png', 'image/png'))
})

const cat = (slug, over = {}) => ({ name: 'Cupcakes', slug, order: 4, visible: true, allowsFlavors: true, allowsExtras: false, boxMode: 'mix', ...over })

test('categories: public read; admin creates (with timestamps), edits, hides, reorders and deletes', async () => {
  const a = adminDb()
  await assertSucceeds(setDoc(doc(a, 'categories/cookies'), { ...cat('cookies', { name: 'Cookies', order: 0 }), createdAt: serverTimestamp(), updatedAt: serverTimestamp() }))
  await assertSucceeds(setDoc(doc(a, 'categories/ice-cream-2'), cat('ice-cream-2', { name: 'x'.repeat(40), boxMode: 'single' })))
  await assertSucceeds(updateDoc(doc(a, 'categories/cookies'), { visible: false, updatedAt: serverTimestamp() }))
  await assertSucceeds(updateDoc(doc(a, 'categories/cookies'), { order: 1 }))
  for (const db of [guestDb(), userDb('alice')]) {
    await assertSucceeds(getDocs(collection(db, 'categories')))
    await assertSucceeds(getDoc(doc(db, 'categories/cookies')))
  }
  await assertSucceeds(deleteDoc(doc(a, 'categories/cookies')))
})

test('box product with allowedProductIds: admin saves it, and an order for that box succeeds', async () => {
  await assertSucceeds(setDoc(doc(adminDb(), 'products/box2'), { type: 'box', name: 'One Item Box', price: 300, category: 'cookies', boxCategory: 'cookies', boxMode: 'mix', boxSize: 6, allowedProductIds: ['p1'], available: true, stock: null }))
  const id = newId()
  const box = { id: 'box2', name: 'One Item Box', price: 300, quantity: 1, category: 'cookies', type: 'box', boxChoices: [{ id: 'p1', name: 'Cookie', quantity: 6, imageUrl: '' }] }
  await assertSucceeds(placeOrder(guestDb(), id, makeOrder(id, { items: [box], stockClaims: {} }), { stock: {} }))
})

// ── Catering packages ──

const TOPPINGS = ['cherry', 'pecan', 'blueberry', 'pistachio', 'strawberry', 'lotus', 'nutella', 'mango']
const PACKAGES = [
  { id: 'a', label: '10 cups', quantity: 10, price: 950 },  { id: 'b', label: '20 cups', quantity: 20, price: 1850 },
  { id: 'c', label: '30 cups', quantity: 30, price: 2700 }, { id: 'd', label: '40 cups', quantity: 40, price: 3500 },
]
const cairoDay = n => new Date(Date.now() + 2 * 3600e3 + n * 86400e3).toISOString().slice(0, 10)

/** Writes a catering category + packaged products with the rules off. */
async function seedCatering(category = {}, product = {}, count = 1) {
  await env.withSecurityRulesDisabled(async ctx => {
    for (let k = 0; k < count; k++) {
      await setDoc(doc(ctx.firestore(), `categories/catering${k || ''}`), {
        ...cat(`catering${k || ''}`), pricingMode: 'packages', flavorLabel: 'Topping', minPerFlavor: 10, leadTimeDays: 3, orderMode: 'cart', displayStyle: 'menu', ...category })
      await setDoc(doc(ctx.firestore(), `products/mini${k || ''}`), {
        name: 'Mini Cheesecake', price: 950, available: true, category: `catering${k || ''}`, packages: PACKAGES, flavorIds: TOPPINGS, ...product })
    }
  })
}
const packageLine = (index = 1, split = [['cherry', 10], ['lotus', 10]], over = {}) => ({
  id: 'mini', name: 'Mini Cheesecake', price: PACKAGES[index].price, quantity: 1, category: 'catering', type: 'package',
  package: { id: PACKAGES[index].id, label: PACKAGES[index].label, quantity: PACKAGES[index].quantity, index }, flavorLabel: 'Topping', split: Object.fromEntries(split), flavorNames: Object.fromEntries(split.map(([id]) => [id, id])), ...over })
const packageOrder = (id, lines, over = {}) =>
  makeOrder(id, { items: lines, stockClaims: {}, deliveryDate: cairoDay(3), packageLines: lines.filter(l => l.type === 'package').length, ...over })
const placePackages = (lines, over) => { const id = newId(); return placeOrder(guestDb(), id, packageOrder(id, lines, over), { stock: {} }) }

test('package order: 20 cups split 10 + 10, or all one topping, with normal items in the same order', async () => {
  await seedCatering()
  await assertSucceeds(placePackages([packageLine()]))
  await assertSucceeds(placePackages([packageLine(1, [['cherry', 20]])]))
  await assertSucceeds(placePackages([packageLine(3, [['cherry', 15], ['lotus', 25]], { quantity: 2 }), { ...plainLine(1), id: 'p2' }]))
})

test('package order without flavors, and without a notice period, succeeds', async () => {
  await seedCatering({ leadTimeDays: null, minPerFlavor: null }, { flavorIds: [] })
  await assertSucceeds(placePackages([packageLine(0, [])], { deliveryDate: null }))
})

test('package order: heaviest case (3 package lines, 12 toppings, 17 other items, logged-in + promo) succeeds', async () => {
  await seedCatering({}, {}, 3)
  const id = newId()
  const split = TOPPINGS.slice(0, 4).map(t => [t, 10])
  const lines = [0, 1, 2].map(k => packageLine(3, split, { id: `mini${k || ''}`, category: `catering${k || ''}` }))
  const items = [...lines, ...Array(17).fill({ ...plainLine(1), id: 'p2' })]
  const sub = items.reduce((s, i) => s + i.price * i.quantity, 0)
  const promo = { id: 'promo1', code: 'SAVE10', discountPercent: 10, discountAmount: Math.round(sub / 10) }
  await assertSucceeds(placeOrder(userDb('alice'), id,
    packageOrder(id, items, { uid: 'alice', email: 'alice@x.com', promo, discount: promo.discountAmount }), { stock: {}, promoId: 'promo1', uid: 'alice' }))
})

// ════════════════════════ BLOCKED: attacks ════════════════════════

test('packages ATTACK: wrong price, size, package, split or topping', async () => {
  await seedCatering()
  const bad = {
    'cheaper price':             [packageLine(1, undefined, { price: 1 })],
    'price of another package':  [packageLine(1, undefined, { price: 950 })],
    'package does not exist':    [packageLine(1, undefined, { package: { id: 'z', label: '20 cups', quantity: 20, index: 9 } })],
    'more cups than the package':[packageLine(0, [['cherry', 20]], { package: { id: 'a', label: '10 cups', quantity: 20, index: 0 } })],
    'fake label':                [packageLine(0, [['cherry', 10]], { package: { id: 'a', label: '40 cups', quantity: 10, index: 0 } })],
    'split too small':           [packageLine(1, [['cherry', 10]])],
    'split too big':             [packageLine(1, [['cherry', 10], ['lotus', 20]])],
    '15 + 5 (minimum is 10)':    [packageLine(1, [['cherry', 15], ['lotus', 5]])],
    'fractions':                 [packageLine(1, [['cherry', 10.5], ['lotus', 9.5]])],
    'negative part':             [packageLine(1, [['cherry', 30], ['lotus', -10]])],
    'topping not offered':       [packageLine(1, [['cherry', 10], ['gold', 10]])],
    'no topping chosen':         [packageLine(1, [])],
    'second line is wrong':      [packageLine(), packageLine(0, [['cherry', 10]], { price: 5 })],
    'normal product as package': [packageLine(1, undefined, { id: 'p2' })],
  }
  for (const [label, lines] of Object.entries(bad)) {
    try { await assertFails(placePackages(lines)) } catch { throw new Error(`"${label}" was allowed`) }
  }
  // The order can't be worth less than its packages
  await assertFails(placePackages([packageLine()], { subtotal: 100, total: 100, depositAmount: 50, remainingAmount: 50 }))
  // More than 3 package lines
  await assertFails(placePackages(Array(4).fill(packageLine())))
})

test('packages ATTACK: too little notice, missing date, WhatsApp-only / hidden / per-item category, hidden product', async () => {
  await seedCatering()
  await assertFails(placePackages([packageLine()], { deliveryDate: cairoDay(2) }))
  await assertFails(placePackages([packageLine()], { deliveryDate: null }))
  await assertSucceeds(placePackages([packageLine()], { deliveryDate: cairoDay(3) }))
  for (const category of [{ orderMode: 'whatsapp' }, { visible: false }, { pricingMode: 'unit' }]) {
    await seedCatering(category)
    await assertFails(placePackages([packageLine()]))
  }
  await seedCatering({}, { available: false })
  await assertFails(placePackages([packageLine()]))
})

test('packages ATTACK: skipping the check document, or writing one for another order', async () => {
  await seedCatering()
  let id = newId()
  await assertFails(placeOrder(guestDb(), id, packageOrder(id, [packageLine()]), { stock: {}, check: false }))
  id = newId()
  await assertFails(placeOrder(guestDb(), id, packageOrder(id, [packageLine()], { packageLines: 0 }), { stock: {}, check: false }))
  id = newId()
  await assertSucceeds(placeOrder(guestDb(), id, makeOrder(id)))
  await assertFails(setDoc(doc(guestDb(), 'orders', id, 'checks', 'packages'), {}))
  await assertFails(getDoc(doc(guestDb(), 'orders', id, 'checks', 'packages')))
})

test('categories: catering options, image and description are validated; old documents stay valid', async () => {
  const ref_ = doc(adminDb(), 'categories/c')
  await assertSucceeds(setDoc(ref_, cat('c')))   // saved by the previous version of the site
  await assertSucceeds(updateDoc(ref_, {
    description: 'x'.repeat(200), imageUrl: 'https://example.com/a.jpg', imagePath: 'categories/c_1.jpg',
    pricingMode: 'packages', flavorLabel: 'Topping', minPerFlavor: 10, leadTimeDays: 3, orderMode: 'whatsapp', displayStyle: 'menu' }))
  await assertSucceeds(updateDoc(ref_, { description: '', imageUrl: '', imagePath: '', flavorLabel: '', minPerFlavor: null, leadTimeDays: null }))
  const bad = [{ description: 'x'.repeat(201) }, { imagePath: 'products/x.jpg' }, { imageUrl: 5 }, { pricingMode: 'free' }, { flavorLabel: 'x'.repeat(21) },
    { minPerFlavor: 0 }, { minPerFlavor: '10' }, { leadTimeDays: 61 }, { leadTimeDays: 1.5 }, { orderMode: 'phone' }, { displayStyle: 'grid' }]
  for (const data of bad) {
    try { await assertFails(updateDoc(ref_, data)) } catch { throw new Error(`${JSON.stringify(data).slice(0, 60)} was allowed`) }
  }
})

test('category images: public read; only the admin uploads, images only, under 5 MB; admin can delete', async () => {
  const admin = env.authenticatedContext('admin'), path = 'categories/c_1.jpg'
  await assertSucceeds(upload(admin, path))
  await assertSucceeds(getBytes(ref(env.unauthenticatedContext().storage(), path)))
  for (const ctx of [env.unauthenticatedContext(), env.authenticatedContext('alice')]) {
    await assertFails(upload(ctx, 'categories/evil.jpg'))
    await assertFails(deleteObject(ref(ctx.storage(), path)))
  }
  await assertFails(upload(admin, 'categories/a.html', 'text/html'))
  await assertFails(upload(admin, 'categories/a.svg', 'image/svg+xml'))
  await assertFails(upload(admin, 'categories/big.jpg', 'image/jpeg', new Uint8Array(5 * 1024 * 1024 + 1)))
  await assertSucceeds(deleteObject(ref(admin.storage(), path)))
})

test('ATTACK: non-admin writes a category', async () => {
  await assertSucceeds(setDoc(doc(adminDb(), 'categories/cookies'), cat('cookies')))
  for (const db of [guestDb(), userDb('alice')]) {
    await assertFails(setDoc(doc(db, 'categories/evil'), cat('evil')))
    await assertFails(updateDoc(doc(db, 'categories/cookies'), { visible: false }))
    await assertFails(deleteDoc(doc(db, 'categories/cookies')))
  }
})

test('categories: invalid documents are rejected even for the admin', async () => {
  const bad = {
    'name too long':      cat('c', { name: 'x'.repeat(41) }),
    'empty name':         cat('c', { name: '' }),
    'name not a string':  cat('c', { name: 5 }),
    'slug is not the id': cat('other'),
    'visible not a bool': cat('c', { visible: 'yes' }),
    'flavors not a bool': cat('c', { allowsFlavors: 1 }),
    'extras not a bool':  cat('c', { allowsExtras: null }),
    'unknown boxMode':    cat('c', { boxMode: 'many' }),
    'order not an int':   cat('c', { order: 1.5 }),
    'unknown field':      cat('c', { hacked: true }),
  }
  for (const [label, data] of Object.entries(bad)) {
    try { await assertFails(setDoc(doc(adminDb(), 'categories/c'), data)) }
    catch { throw new Error(`"${label}" was allowed`) }
  }
  for (const slug of ['Cookies', 'ice cream', 'ice_cream', '-cookies', 'cookies-', 'a--b', 'كوكيز', 'x'.repeat(41)]) {
    try { await assertFails(setDoc(doc(adminDb(), 'categories', slug), cat(slug))) }
    catch { throw new Error(`slug "${slug}" was allowed`) }
  }
  const { boxMode: _omit, ...missing } = cat('c')
  await assertFails(setDoc(doc(adminDb(), 'categories/c'), missing))
  await assertSucceeds(setDoc(doc(adminDb(), 'categories/c'), cat('c')))
  await assertFails(updateDoc(doc(adminDb(), 'categories/c'), { slug: 'renamed' }))   // slug is permanent
})

test('ATTACK: self-made admin (create with isAdmin:true, or flip it later)', async () => {
  await assertFails(setDoc(doc(userDb('mallory'), 'users/mallory'), { name: 'M', email: 'm@x.com', isAdmin: true }))
  await assertFails(updateDoc(doc(userDb('alice'), 'users/alice'), { isAdmin: true }))
  await assertFails(setDoc(doc(userDb('mallory'), 'users/alice'), { name: 'x' }))         // someone else's doc
  await assertFails(updateDoc(doc(userDb('alice'), 'users/alice'), { name: 'x'.repeat(81) }))
  await assertFails(updateDoc(doc(userDb('alice'), 'users/alice'), { email: 'other@x.com' }))
})

test('ATTACK: stock set to 0 without an order', async () => {
  await assertFails(updateDoc(doc(guestDb(), 'products/p1'), { stock: 0 }))
  await assertFails(updateDoc(doc(guestDb(), 'products/p1'), { stock: 0, lastOrderId: 'doesNotExist' }))
})

test('ATTACK: stock decrement re-using an existing order / more than claimed / other fields', async () => {
  const id = newId()
  await assertSucceeds(placeOrder(guestDb(), id, makeOrder(id)))   // p1: 10 → 8
  await assertFails(updateDoc(doc(guestDb(), 'products/p1'), { stock: 0, lastOrderId: id }))  // replay old order
  const id2 = newId()
  await assertFails(placeOrder(guestDb(), id2, makeOrder(id2), { stock: { p1: 0 } }))          // claims 2, takes 8
  const id3 = newId()
  const g = guestDb()
  await assertFails(runTransaction(g, async txn => {
    txn.set(doc(g, 'orders', id3), makeOrder(id3))
    txn.update(doc(g, 'products/p1'), { stock: 6, lastOrderId: id3, price: 1 })         // sneaks a price change
  }))
})

test('ATTACK: order created as confirmed / delivered / without deposit', async () => {
  for (const overrides of [{ status: 'confirmed' }, { status: 'delivered' }, { requiresDeposit: false }, { depositStatus: 'approved' }]) {
    const id = newId()
    await assertFails(placeOrder(guestDb(), id, makeOrder(id, overrides)))
  }
})

test('ATTACK: fields too long, unknown fields, bad phone, bad items', async () => {
  const cases = [
    o => ({ userInfo: { ...o.userInfo, name: 'x'.repeat(81) } }),
    o => ({ userInfo: { ...o.userInfo, address: 'x'.repeat(301) } }),
    o => ({ userInfo: { ...o.userInfo, phone: '+20 10 3064 4972' } }),         // must be normalised client-side
    () => ({ orderNote: 'x'.repeat(501) }),
    () => ({ isVip: true }),                                                    // unknown field
    () => ({ items: [] }),
    () => ({ items: [plainLine(0)] }),
    () => ({ items: [plainLine(101)] }),
    () => ({ items: [{ ...plainLine(), quantity: 1.5 }] }),                     // not a whole number
    () => ({ items: [{ ...plainLine(), quantity: -1 }] }),
    () => ({ items: [{ ...plainLine(), quantity: '2' }] }),                     // string
    () => ({ items: Array.from({ length: 21 }, () => plainLine(1)) }),         // > 20 lines
    () => ({ paymentProofPath: 'deposits/someoneElse/proof_1.jpg' }),
    () => ({ paymentMethod: 'visa' }),
  ]
  for (const [n, mk] of cases.entries()) {
    const id = newId()
    const base = makeOrder(id)
    try { await assertFails(placeOrder(guestDb(), id, { ...base, ...mk(base) }, { stock: {} })) }
    catch (e) { throw new Error(`case #${n} (${mk.toString().slice(0, 80)}) was allowed`) }
  }
})

test('ATTACK: fake total / fake deposit / fake promo discount / dead offer', async () => {
  let id = newId()
  await assertFails(placeOrder(guestDb(), id, { ...makeOrder(id), total: 1 }))                    // total ≠ subtotal − discount
  id = newId()
  await assertFails(placeOrder(guestDb(), id, { ...makeOrder(id), depositAmount: 1, remainingAmount: 284 }))
  id = newId()
  await assertFails(placeOrder(guestDb(), id, makeOrder(id, { discount: 150, promo: { id: 'promo1', code: 'SAVE10', discountPercent: 75, discountAmount: 150 } }), { promoId: 'promo1' }))
  id = newId()
  await assertFails(placeOrder(guestDb(), id, makeOrder(id, { discount: 100, promo: { id: 'promoOff', code: 'OLD', discountPercent: 50, discountAmount: 100 } }), { promoId: 'promoOff' }))
  id = newId()
  await assertFails(placeOrder(guestDb(), id, makeOrder(id, { discount: 200, offer: { id: 'offOld', title: 'Expired', type: 'custom', discountAmount: 200, giftItem: null } })))
})

test('ATTACK: customer sets the delivery fee, or claims free delivery without the offer', async () => {
  const free = { id: 'off1', title: 'Free Delivery', type: 'free_delivery', discountAmount: 0, giftItem: null }
  const cases = [
    () => ({ deliveryFee: 85 }),                                                  // fee priced by the page
    o => ({ deliveryFee: 85, total: o.total + 85, depositAmount: Math.round((o.total + 85) / 2), remainingAmount: o.total + 85 - Math.round((o.total + 85) / 2) }),   // old "delivery in total" shape
    () => ({ deliveryFee: 0 }),                                                   // 0 but still 'pending'
    () => ({ deliveryFeeStatus: 'set' }),
    () => ({ deliveryFeeStatus: 'set', deliveryFee: 10 }),
    () => ({ deliveryFeeStatus: 'free', deliveryFee: 0 }),                        // free without any offer
    () => ({ deliveryFeeStatus: 'free', deliveryFee: 0,                           // custom offer relabelled as free delivery
      appliedOffer: { id: 'offPct', title: '10% off', type: 'free_delivery', discountAmount: 0, giftItem: null } }),
    () => ({ deliveryFeeStatus: 'free', deliveryFee: 5, appliedOffer: free }),    // free offer but a fee
    () => ({ deliveryFeeStatus: 'pending', deliveryFee: null, appliedOffer: { ...free, type: 'custom' } }),   // type ≠ real offer
    () => ({ deliveryFeeStatus: 'waived' }),
  ]
  for (const [n, mk] of cases.entries()) {
    const id = newId()
    const base = makeOrder(id)
    try { await assertFails(placeOrder(guestDb(), id, { ...base, ...mk(base) })) }
    catch (e) { throw new Error(`case #${n} (${mk.toString().slice(0, 80)}) was allowed`) }
  }
  // Missing deliveryFeeStatus (the old 21-field order shape) is rejected
  const id = newId()
  const { deliveryFeeStatus: _s, ...old } = makeOrder(id)
  await assertFails(placeOrder(guestDb(), id, old))
  // After creation only an admin can set the fee
  const id2 = newId()
  await assertSucceeds(placeOrder(userDb('alice'), id2, makeOrder(id2, { uid: 'alice', email: 'alice@x.com' }), { uid: 'alice' }))
  await assertFails(updateDoc(doc(userDb('alice'), 'orders', id2), { deliveryFee: 0, deliveryFeeStatus: 'set' }))
  await assertFails(updateDoc(doc(guestDb(), 'orders', id2), { deliveryFee: 0, deliveryFeeStatus: 'set' }))
})

test('ATTACK: createdAt not server time; spoofed userId', async () => {
  let id = newId()
  await assertFails(placeOrder(guestDb(), id, makeOrder(id, { createdAt: Timestamp.fromMillis(0) })))
  id = newId()
  await assertFails(placeOrder(guestDb(), id, makeOrder(id, { uid: 'alice' })))                         // guest pretends to be alice
  id = newId()
  await assertFails(placeOrder(userDb('bob'), id, makeOrder(id, { uid: 'alice' }), { uid: 'bob' }))     // bob writes as alice
})

test('ATTACK: second order within 60 s by the same logged-in user', async () => {
  const id1 = newId()
  await assertSucceeds(placeOrder(userDb('alice'), id1, makeOrder(id1, { uid: 'alice', email: 'alice@x.com' }), { uid: 'alice' }))
  const id2 = newId()
  await assertFails(placeOrder(userDb('alice'), id2, makeOrder(id2, { uid: 'alice', email: 'alice@x.com', stockClaims: { p1: 2 } }), { stock: { p1: 6 }, uid: 'alice' }))
  await assertFails(updateDoc(doc(userDb('alice'), 'users/alice'), { lastOrderAt: Timestamp.fromMillis(0) }))  // can't rewind the clock
})

test('ATTACK: promo usedBy tampering', async () => {
  await assertFails(updateDoc(doc(guestDb(), 'promoCodes/promo1'), { usedBy: arrayUnion('x@x.com') }))   // no order
  await assertFails(updateDoc(doc(guestDb(), 'promoCodes/promo1'), { usedBy: [] }))                       // wipe list
  await assertFails(updateDoc(doc(guestDb(), 'promoCodes/promo1'), { active: true, discountPercent: 90 }))
  // email already used
  let id = newId()
  await assertFails(placeOrder(guestDb(), id, makeOrder(id, { email: 'someone@x.com', discount: 20, promo: { id: 'promo1', code: 'SAVE10', discountPercent: 10, discountAmount: 20 } }), { promoId: 'promo1' }))
  // order without promo tries to add an email
  id = newId()
  await assertFails(placeOrder(guestDb(), id, makeOrder(id, { email: 'free@x.com' }), { promoId: 'promo1' }))
})

test('ATTACK: overwriting a receipt, uploading for missing / confirmed orders, wrong type, reading receipts', async () => {
  const id = newId()
  const data = makeOrder(id)
  await assertSucceeds(placeOrder(guestDb(), id, data))
  const guest = env.unauthenticatedContext()
  await assertSucceeds(upload(guest, data.paymentProofPath))
  await assertFails(upload(guest, data.paymentProofPath))                                  // overwrite
  await assertFails(upload(guest, `deposits/${id}/proof_999.jpg`))                         // second file
  await assertFails(upload(guest, 'deposits/noSuchOrder/proof_1.jpg'))                     // no order
  await assertFails(upload(env.authenticatedContext('bob'), data.paymentProofPath))
  await assertFails(getBytes(ref(env.authenticatedContext('bob').storage(), data.paymentProofPath)))  // non-admin read
  await assertFails(getBytes(ref(guest.storage(), data.paymentProofPath)))

  const id2 = newId()
  const data2 = makeOrder(id2, { stockClaims: {} })
  await assertSucceeds(placeOrder(guestDb(), id2, data2, { stock: {} }))
  await assertFails(upload(guest, data2.paymentProofPath, 'application/pdf'))             // not an image
  await assertFails(upload(guest, data2.paymentProofPath, 'image/jpeg', new Uint8Array(5 * 1024 * 1024 + 1)))
  await updateDoc(doc(adminDb(), 'orders', id2), { status: 'confirmed' })
  await assertFails(upload(guest, data2.paymentProofPath))                                 // no longer pending
})

test('ATTACK: non-admin editing / deleting / reading orders; non-admin image uploads', async () => {
  const id = newId()
  await assertSucceeds(placeOrder(userDb('alice'), id, makeOrder(id, { uid: 'alice', email: 'alice@x.com' }), { uid: 'alice' }))
  await assertFails(updateDoc(doc(userDb('alice'), 'orders', id), { status: 'confirmed' }))    // owner
  await assertFails(updateDoc(doc(userDb('alice'), 'orders', id), { total: 1 }))
  await assertFails(deleteDoc(doc(userDb('alice'), 'orders', id)))
  await assertFails(updateDoc(doc(guestDb(), 'orders', id), { status: 'delivered' }))
  await assertFails(getDoc(doc(userDb('bob'), 'orders', id)))                                  // someone else's order
  await assertFails(getDocs(collection(userDb('bob'), 'orders')))
  await assertFails(upload(env.authenticatedContext('bob'), 'products/evil.jpg'))
  await assertFails(upload(env.unauthenticatedContext(), 'offers/evil.jpg'))
  await assertFails(setDoc(doc(userDb('bob'), 'settings/main'), { transferNumber: '0100' }))
})
