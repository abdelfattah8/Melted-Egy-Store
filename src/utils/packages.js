// Catering-style categories (pricingMode "packages"): products are sold in fixed packages
// ("20 cups — 1850 EGP") whose quantity the customer splits across flavors.
//
// Cart lines and order items of a package:
//   type: 'package', price: the package price, quantity: how many of that package,
//   package: { id, label, quantity }, split: { flavorId: pieces }, flavorNames: { flavorId: name },
//   flavorLabel: "Topping"
// Everything here is re-checked at checkout and again by firestore.rules (packageLinesOk).

import { addDaysStr, cairoTodayStr } from './orderFormat.js'

// Limits mirrored from firestore.rules (expression budget — see validPackageOrder there)
export const MAX_FLAVORS_PER_PACKAGE = 8
const MAX_PACKAGE_LINES   = 3
const MAX_FLAVORS_3_LINES = 12

export const flavorLabelOf = category => category?.flavorLabel || 'Flavor'
export const isWhatsappCategory = category => category?.orderMode === 'whatsapp'

/** "Topping" → "toppings", "Taste of day" → "taste of days" */
export const plural = label => `${label.toLowerCase()}s`

/** True when this product is sold by package (plain product of a "packages" category). */
export function isPackageProduct(product, map) {
  return !!product && !product.type && map?.[product.category]?.pricingMode === 'packages'
}

/** Can go through the normal cart as single units (offers, gifts): not a package, not WhatsApp-only. */
export function isUnitCartProduct(product, map) {
  return !isPackageProduct(product, map) && !isWhatsappCategory(map?.[product.category])
}

export function packagesOf(product) { return Array.isArray(product?.packages) ? product.packages : [] }

/** Lowest package price (also saved as the product's `price`, used for sorting and "From …"). */
export function lowestPackagePrice(rows) {
  return rows.length ? Math.min(...rows.map(r => Number(r.price) || 0)) : 0
}

/** Ids of the flavors the customer must split a package across ([] = no flavor choice). */
export function packageFlavorIds(product, category) {
  return category?.allowsFlavors ? (product?.flavorIds || []) : []
}

/** Minimum pieces per chosen flavor. A package smaller than the minimum is one flavor only. */
export function minPerFlavorFor(category, packageQty) {
  return Math.min(category?.minPerFlavor || 1, packageQty)
}

export const splitTotal = split => Object.values(split || {}).reduce((s, n) => s + n, 0)

/** Why this split can't be ordered, or '' when it's fine. */
export function splitError(split, { allowedIds, category, packageQty }) {
  const entries = Object.entries(split || {}).filter(([, n]) => n > 0)
  const label   = flavorLabelOf(category).toLowerCase()
  if (!allowedIds.length) return entries.length ? `This item has no ${label} choice` : ''
  if (!entries.length) return `Choose your ${label}`
  if (entries.some(([id]) => !allowedIds.includes(id))) return `A chosen ${label} is no longer available`
  if (entries.length > MAX_FLAVORS_PER_PACKAGE) return `Up to ${MAX_FLAVORS_PER_PACKAGE} ${plural(label)} per package`
  const min = minPerFlavorFor(category, packageQty)
  if (entries.some(([, n]) => !Number.isInteger(n) || n < min)) return `Each ${label} needs at least ${min}`
  const total = splitTotal(split)
  if (total !== packageQty) return total < packageQty ? `Choose ${packageQty - total} more` : `That's ${total - packageQty} too many`
  return ''
}

/** Why these cart lines hold too many packages for one order, or ''. */
export function packageLimitError(lines) {
  const packs = lines.filter(i => i.type === 'package')
  if (packs.length > MAX_PACKAGE_LINES) {
    return `One order can have up to ${MAX_PACKAGE_LINES} different packages. Please place a second order, or contact us on WhatsApp.`
  }
  if (packs.length === MAX_PACKAGE_LINES && packs.reduce((s, i) => s + Object.keys(i.split || {}).length, 0) > MAX_FLAVORS_3_LINES) {
    return 'These packages have too many different choices for one order. Please place a second order, or contact us on WhatsApp.'
  }
  return ''
}

/** "Cherry ×10 · Lotus ×10" for a cart line / order item ('' when there's no split). */
export function splitText(item) {
  return Object.entries(item?.split || {})
    .map(([id, n]) => ({ name: item.flavorNames?.[id] || id, n }))
    .sort((a, b) => b.n - a.n || a.name.localeCompare(b.name))
    .map(x => `${x.name} ×${x.n}`)
    .join(' · ')
}

/** Longest notice period among these items: { days, category } (days 0 = none). */
export function leadTimeOf(items, map) {
  let best = { days: 0, category: null }
  for (const i of items) {
    const c = map?.[i.category]
    if (c?.leadTimeDays > best.days) best = { days: c.leadTimeDays, category: c }
  }
  return best
}

export const earliestDate = days => addDaysStr(cairoTodayStr(), days)

/** "Catering orders need 3 days' notice" */
export function leadTimeText({ days, category }) {
  return `${category?.name || 'These'} orders need ${days} ${days === 1 ? "day's" : "days'"} notice`
}

/** Prefilled WhatsApp text for a "DM to order" product. pkg/split are optional. */
export function whatsappOrderMessage({ product, category, pkg, split, flavorNames }) {
  const lines = [`Hello Melted! I'd like to order:`, '', `• ${product ? product.name : category.name}`]
  if (pkg) lines.push(`• Package: ${pkg.label} — ${pkg.price} EGP`)
  const text = splitText({ split, flavorNames })
  if (text) lines.push(`• ${flavorLabelOf(category)}: ${text}`)
  return lines.join('\n')
}
