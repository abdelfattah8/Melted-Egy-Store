// Admin-managed product categories (Firestore `categories`, doc id = slug).
//
// A product stores its category SLUG (e.g. "cookies"). Until the collection has docs —
// or while it can't be read (rules not published yet) — the site uses DEFAULT_CATEGORIES,
// which reproduce the original four hardcoded categories and their behavior exactly.
import { faCookieBite, faLayerGroup, faCakeCandles, faMugHot, faIceCream } from '@fortawesome/free-solid-svg-icons'

/**
 * boxMode: 'mix'    → the customer fills N pieces, repeats allowed (box has boxSize)
 *          'single' → the customer picks exactly one item
 * allowsFlavors: plain products may list flavors; bites can be created in this
 *                category (a bite's customer picks one flavor).
 * allowsExtras:  products/bites in this category may offer paid extras.
 * Optional (see toCategory for the defaults): description, imageUrl, imagePath,
 * pricingMode, flavorLabel, minPerFlavor, leadTimeDays, orderMode, displayStyle —
 * used by catering-style categories, see src/utils/packages.js.
 */
export const DEFAULT_CATEGORIES = [
  { slug: 'cookies',    name: 'Cookies',    order: 0, visible: true, allowsFlavors: true,  allowsExtras: true, boxMode: 'mix' },
  { slug: 'brownies',   name: 'Brownies',   order: 1, visible: true, allowsFlavors: true,  allowsExtras: true, boxMode: 'mix' },
  { slug: 'cheesecake', name: 'Cheesecake', order: 2, visible: true, allowsFlavors: false, allowsExtras: true, boxMode: 'single' },
  { slug: 'tiramisu',   name: 'Tiramisu',   order: 3, visible: true, allowsFlavors: false, allowsExtras: true, boxMode: 'single' },
]

export const CATEGORY_NAME_MAX = 40
export const CATEGORY_DESC_MAX = 200
export const FLAVOR_LABEL_MAX  = 20
export const MIN_PER_FLAVOR_MAX = 1000
export const LEAD_TIME_MAX     = 60
export const SLUG_PATTERN      = /^[a-z0-9]+(-[a-z0-9]+)*$/

const ICONS = { cookies: faCookieBite, brownies: faLayerGroup, cheesecake: faCakeCandles, tiramisu: faMugHot }

/** Icon for a category slug (known ones keep their original icon). */
export function categoryIcon(slug) { return ICONS[slug] || faIceCream }

/** "Rocky Road Cookies!" → "rocky-road-cookies" */
export function slugify(name) {
  return String(name || '')
    .toLowerCase()
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, CATEGORY_NAME_MAX)
    .replace(/-+$/g, '')
}

export const byCategoryOrder = (a, b) => (a.order ?? 0) - (b.order ?? 0) || String(a.name).localeCompare(String(b.name))

/** Normalises a Firestore doc ({ id, ...data }) into a category object. */
export function toCategory(d) {
  return {
    slug:          d.slug || d.id,
    name:          d.name || d.slug || d.id,
    order:         typeof d.order === 'number' ? d.order : 0,
    visible:       d.visible !== false,
    allowsFlavors: d.allowsFlavors === true,
    allowsExtras:  d.allowsExtras === true,
    boxMode:       d.boxMode === 'single' ? 'single' : 'mix',
    description:   d.description || '',
    imageUrl:      d.imageUrl || '',
    imagePath:     d.imagePath || '',
    pricingMode:   d.pricingMode === 'packages' ? 'packages' : 'unit',      // unit | packages
    flavorLabel:   d.flavorLabel || 'Flavor',                               // e.g. "Topping"
    minPerFlavor:  d.minPerFlavor > 0 ? d.minPerFlavor : null,              // packages only
    leadTimeDays:  d.leadTimeDays > 0 ? d.leadTimeDays : null,
    orderMode:     d.orderMode === 'whatsapp' ? 'whatsapp' : 'cart',        // cart | whatsapp
    displayStyle:  d.displayStyle === 'menu' ? 'menu' : 'cards',            // cards | menu
  }
}

/** Map slug → category. */
export function categoryMap(list) {
  return Object.fromEntries((list || []).map(c => [c.slug, c]))
}

/** Display label for a product's category slug (unknown slugs show as-is, capitalised). */
export function categoryLabel(slug, map) {
  if (map?.[slug]) return map[slug].name
  return slug ? slug.charAt(0).toUpperCase() + slug.slice(1) : ''
}

/** A product is shown to customers unless its category exists AND is hidden. */
export function isCategoryVisible(slug, map) {
  return map?.[slug]?.visible !== false
}

/**
 * Box mode, as saved on the box. Boxes saved before boxMode existed have a boxSize only
 * when the customer fills pieces, so they keep behaving the same even if the admin later
 * changes their category's mode.
 */
export function boxModeOf(box) {
  if (box?.boxMode === 'mix' || box?.boxMode === 'single') return box.boxMode
  return box?.boxSize > 0 ? 'mix' : 'single'
}

/** True when the admin chose this box's items (older boxes allow their whole category). */
export function hasAllowedItems(box) {
  return Array.isArray(box?.allowedProductIds) && box.allowedProductIds.length > 0
}

/** From `products`, the items a customer can put in `box` now: plain, visible, in stock. */
export function availableBoxItems(box, products, map) {
  const cat = box.boxCategory || box.category
  // Products sold by package can't go in a box
  if (!isCategoryVisible(cat, map) || map?.[cat]?.pricingMode === 'packages') return []
  return products.filter(p =>
    !p.type && p.category === cat && p.available !== false &&
    (typeof p.stock !== 'number' || p.stock > 0) &&
    (!hasAllowedItems(box) || box.allowedProductIds.includes(p.id)))
}

/** Field validation mirrored from firestore.rules (validCategory). Returns { field: message }. */
export function validateCategory(c) {
  const errs = {}
  const name = (c.name || '').trim()
  if (!name) errs.name = 'Name is required'
  else if (name.length > CATEGORY_NAME_MAX) errs.name = `Name must be ${CATEGORY_NAME_MAX} characters or fewer`
  if (!c.slug) errs.slug = 'Slug is required'
  else if (c.slug.length > CATEGORY_NAME_MAX || !SLUG_PATTERN.test(c.slug)) errs.slug = 'Use lowercase letters, numbers and single dashes only'
  if (!['mix', 'single'].includes(c.boxMode)) errs.boxMode = 'Choose a box mode'
  if ((c.description || '').length > CATEGORY_DESC_MAX) errs.description = `Description must be ${CATEGORY_DESC_MAX} characters or fewer`
  if ((c.flavorLabel || '').length > FLAVOR_LABEL_MAX) errs.flavorLabel = `Use ${FLAVOR_LABEL_MAX} characters or fewer`
  const badInt = (v, max) => v !== null && (!Number.isInteger(v) || v < 1 || v > max)
  if (badInt(c.minPerFlavor ?? null, MIN_PER_FLAVOR_MAX)) errs.minPerFlavor = `Whole number from 1 to ${MIN_PER_FLAVOR_MAX}, or empty`
  if (badInt(c.leadTimeDays ?? null, LEAD_TIME_MAX)) errs.leadTimeDays = `Whole number from 1 to ${LEAD_TIME_MAX}, or empty`
  return errs
}
