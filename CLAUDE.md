# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
npm run dev       # Start dev server (Vite, port 5173, HMR enabled)
npm run build     # Production build → dist/
npm run preview   # Preview production build locally
npm run lint      # ESLint (flat config, eslint.config.js)
npm run test:rules  # Firestore + Storage security-rules tests on local emulators (needs Java 25+ and firebase-tools on PATH)
```

E2E tests (`e2e/`, Playwright) place REAL orders in production — run deliberately.

## Architecture

**Sweet Bites** is a React 19 + Vite SPA for an Egyptian dessert e-commerce store. All backend logic runs through Firebase (Firestore, Auth, Cloud Storage) — there is no separate server.

### State & Data Flow

- **AuthContext** (`src/context/AuthContext.jsx`) — wraps Firebase Auth; exposes `currentUser` (Firebase user object) and `userData` (Firestore `users/{uid}` document). The `isAdmin` flag in `userData` gates admin access.
- **CartContext** (`src/context/CartContext.jsx`) — cart state lives in memory and is synced to `localStorage`. Delivery is NOT charged at checkout: the admin sets each order's fee later (Uber price) in `/admin/orders`. Every order requires a 50% deposit of the products total after discounts (round(total / 2), see `src/utils/orderFormat.js`), enforced again by the `orders` create rule in `firestore.rules`.
- **WishlistContext** (`src/context/WishlistContext.jsx`) — same localStorage-backed pattern as cart.

### Routing (`src/App.jsx`)

React Router v7. Three protection tiers:

| Tier | Guard | Routes |
|------|-------|--------|
| Public | none | `/`, `/shop`, `/new-items`, `/wishlist`, `/checkout`, `/order-success`, `/visa-payment`, `/login`, `/register` |
| Protected | auth required | `/profile`, `/my-orders` |
| Admin | auth + `isAdmin` | `/admin`, `/admin/products`, `/admin/categories`, `/admin/orders`, `/admin/offers`, `/admin/settings` |

`ProtectedRoute` (`src/components/ProtectedRoute.jsx`) checks both conditions and redirects accordingly.

### Firebase Collections

| Collection | Who reads | Who writes |
|-----------|-----------|------------|
| `products` | anyone | admin only |
| `orders` | owner or admin | anyone creates; admin updates |
| `users` | self or admin | self (but `isAdmin` is immutable by users) |
| `settings` | anyone | admin only |
| `categories` | anyone | admin only (validated; doc id = slug) |
| `orders/{id}/checks/packages` | admin | created with a package order (empty doc; its rule validates the package lines) |
| `flavors` | anyone | admin only |
| `extras` | anyone | admin only |

Security rules are in `firestore.rules` and `storage.rules` — paste into the Firebase console to deploy. Always run `npm run test:rules` (tests in `tests/rules.test.mjs`) after changing them.

**Checkout ↔ rules contract (keep in sync):** checkout is ONE transaction that creates the order and, in the same write, decrements stock (`stock` + `lastOrderId`, limited by the order's `stockClaims`), redeems a promo (`usedBy` + `lastOrderId`) and, for signed-in users, stamps `users/{uid}.lastOrderAt` (one order per minute). The order must have exactly the 22 fields listed in `validNewOrder()` (+ `packageLines` when it contains packages); adding an order field requires a rules change. `total` = products after discounts (no delivery); `deliveryFee: null` + `deliveryFeeStatus: 'pending'` (admin later sets the fee + `'set'`), or `0` + `'free'` only with a real free-delivery offer. Orders without `deliveryFeeStatus` are pre-change orders whose `total` already includes delivery — render them as before (`hasDeferredDelivery()` in orderFormat.js). Max 20 cart lines per order (rules expression budget — see the PERFORMANCE NOTE in firestore.rules). The receipt is uploaded AFTER the order exists, always as JPEG, to the order's `paymentProofPath`.

**Cost controls:** settings, active offers, categories, flavors and extras are cached in sessionStorage for 10 min (`src/utils/firestoreCache.js`; admin pages call `invalidateCache()` after writes). List queries use `limit()`; admin orders paginate (50 per page) and counts use aggregation queries.

**App Check:** reCAPTCHA Enterprise, initialised in `src/firebase/config.jsx` only when `VITE_RECAPTCHA_ENTERPRISE_SITE_KEY` is set. Security headers (CSP etc.) are in `vercel.json` — new third-party origins must be added to the CSP.

### Key Patterns

- **Product categories:** admin-managed in `/admin/categories` (Firestore `categories/{slug}`: name, slug, order, visible, allowsFlavors, allowsExtras, boxMode). Products store the slug in `category`. Never hardcode category lists — use `useCategories()` / `loadCategories()` (`src/hooks/useCatalog.js`) and the helpers in `src/utils/categories.js`. While the collection is empty or unreadable, `DEFAULT_CATEGORIES` (cookies, brownies, cheesecake, tiramisu) apply. Hidden categories hide their products too (`isCategoryVisible`). The `Shop` page filters via `?cat=<slug>`, and `?cat=bites|boxes&sub=<slug>`. `isNew: true` on a product surfaces it on `/new-items`.
- **Category options (all optional, defaults in `toCategory`):** `description`, `imageUrl`/`imagePath` (Storage `categories/`, resized to < 500 KB by `src/utils/imageCompress.js`), `pricingMode` (`unit`/`packages`), `flavorLabel` ("Topping"), `minPerFlavor`, `leadTimeDays` (makes the checkout date required), `orderMode` (`cart`/`whatsapp` = "DM to order", never cartable), `displayStyle` (`cards`/`menu` → `CategoryMenu.jsx`).
- **Packages (catering, `src/utils/packages.js`):** a plain product in a `packages` category has `packages: [{id,label,quantity,price}]`; `price` is only the cheapest row. The customer picks a row in `PackageModal` and splits its quantity across flavors. Cart line / order item: `type: 'package'`, `package`, `split: {flavorId: pieces}`, `flavorNames`. Package lines are the FIRST items of an order, max 3 per order and max 12 flavors in total when there are 3 (`packageLimitError`, measured against the rules' expression budget). Prices, split, minimum, notice and order mode are checked in the checkout transaction AND by `packageLinesOk` in firestore.rules. For per-item products, notice and WhatsApp-only are checked in the transaction only. Packages never count for buy-X-get-1 / gift offers, boxes, extras or sale prices.
- **Item types (all in `products` collection):** plain products (`type` undefined, UI label "Products"), `type: 'box'` (customer picks flavors via BoxBuilderModal), `type: 'bite'` (only in categories with `allowsFlavors`, fixed `pieceCount`, optional `contents` limited to same-category products). Bites have NO admin-assigned flavors — the customer picks exactly ONE flavor (from the `flavors` collection) in ExtrasModal when adding to cart; the choice is stored as `flavor: {id, name}` on the cart line and order item. Boxes store `boxMode` (copied from the category on save: `mix` = fill `boxSize` pieces, `single` = pick one) and `allowedProductIds`; boxes saved before those fields existed allow every plain product of their category and infer the mode from `boxSize`. Checkout re-checks the choices inside the order transaction (client-side only — the rules don't inspect `boxChoices`). The shop "Products" tab shows plain products AND boxes; "Bites" and "Boxes" tabs filter by type.
- **Order status flow:** `pending_payment` → `pending_approval` or `confirmed` → `preparing` → `delivered` / `cancelled`. Admin drives transitions from `/admin/orders`.
- **Payment paths:** Cash on delivery (may require deposit transfer verification) or Visa via an external gateway (`/visa-payment`).
- **Admin layout:** `/admin/*` routes render inside `AdminLayout.jsx` which provides the sidebar. Each admin sub-page fetches its own Firestore data independently.
- **Image uploads:** Product images are stored in Firebase Storage; download URLs are saved on the Firestore product document.
- **Settings doc:** A single document in the `settings` collection holds site-wide config (transfer number, delivery note). Read on checkout and admin settings page.

### Styling

Global design tokens (CSS custom properties) and a lightweight utility layer live in `src/index.css`. The palette is pink/brown/cream. Mobile breakpoint is 768 px.

### Firebase Config

Firebase credentials come from `.env` via Vite's `import.meta.env.VITE_*` pattern. `src/firebase/config.jsx` initialises the app and exports `auth`, `db`, and `storage`.

### Seed Script

`seed.jsx` (project root) populates Firestore with 12 initial products and a default `settings` document. Run once with `node seed.jsx` against a real Firebase project (requires `.env`).
