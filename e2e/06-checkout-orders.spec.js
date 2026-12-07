import { test, expect } from '@playwright/test'
import {
  ensureLoggedIn, clearCartStorage, addBite,
  fillCheckoutContact, uploadProof, placeOrderAndCaptureId, recordOrder,
} from './helpers.js'
import { loadCatalog, orderProduct, freshPromo, effectivePrice } from './fixtures.js'

/**
 * CHECKOUT — places REAL orders in production Firestore (marked "E2E TEST").
 * Only unlimited-stock products are ordered, so no stock is decremented.
 * Promo steps self-skip when no active, unredeemed promo code exists.
 *
 * Every order requires a 50% deposit (round(products total / 2)) with a receipt upload;
 * the selected payment method is how the remaining 50% is paid on delivery. Delivery is
 * NOT charged at checkout — the admin sets the fee later — so totals here are products only.
 */

const deposit = total => Math.round(total / 2)

// Signed-in customers may place one order per minute (Firestore rules + client cooldown).
const waitForOrderCooldown = page => page.waitForTimeout(61_000)

/** Checks the 50% deposit section + summary rows for the given total. */
async function expectDepositBreakdown(page, total, remainingLabel) {
  const dep = deposit(total)
  await expect(page.getByText('Deposit Required (50%)')).toBeVisible()
  await expect(page.locator('.deposit-amount')).toContainText(`${dep} EGP`)
  await expect(page.locator('.summary-row.total')).toContainText(`${total} EGP`)
  await expect(page.locator('.summary-row').filter({ hasText: 'Deposit (50%)' })).toContainText(`${dep} EGP`)
  await expect(page.locator('.summary-row').filter({ hasText: 'Remaining on delivery' })).toContainText(`${total - dep} EGP + delivery fee`)
  await expect(page.locator('.summary-row.total')).toContainText('Total (products)')
  await expect(page.getByText('+ Delivery fee: set when your order is confirmed, based on the Uber price to your address.')).toBeVisible()
  await expect(page.getByText(`Remaining paid by: ${remainingLabel}`)).toBeVisible()
  await expect(page.getByText(/30%|1,000 EGP/)).toHaveCount(0)
}

/** Checks the confirmation screen shows Total / Deposit / Remaining / method. */
async function expectSuccessBreakdown(page, total, remainingLabel) {
  const dep = deposit(total)
  const card = page.locator('.success-card')
  await expect(card).toContainText(new RegExp(`Total \\(products\\)\\s*${total} EGP`))
  await expect(card).toContainText(new RegExp(`Deposit \\(50%\\) paid\\s*${dep} EGP`))
  await expect(card).toContainText(new RegExp(`Remaining on delivery\\s*${total - dep} EGP \\+ delivery fee`))
  await expect(card).toContainText('Delivery fee: will be confirmed with your delivery time')
  await expect(card).toContainText(`Remaining paid by: ${remainingLabel}`)
  await expect(page.getByText('Delivery time will be confirmed soon')).toBeVisible()
}

test('promo code + 50% deposit with all three remaining-payment methods', async ({ page }) => {
  test.setTimeout(420_000)
  const catalog = await loadCatalog()
  const product = orderProduct(catalog)
  test.skip(!product, 'No unlimited-stock plain product to order safely')
  const price = effectivePrice(product)

  const creds = await ensureLoggedIn(page)
  const promo = freshPromo(catalog, creds.email)

  await page.goto('/shop')
  await clearCartStorage(page)
  await expect(page.locator('.product-card').first()).toBeVisible({ timeout: 20_000 })

  // ── ORDER A: cash remaining, with promo when one exists; receipt is mandatory ─
  await test.step(`ORDER A: deposit + cash remaining${promo ? ` with ${promo.code} promo` : ' (no active promo to test)'}`, async () => {
    await addBite(page, product.name, 2)
    await page.goto('/checkout')
    await fillCheckoutContact(page, creds)

    const subtotal = price * 2
    let discount = 0
    if (promo) {
      await page.getByPlaceholder('Enter promo code').fill(promo.code)
      await page.getByRole('button', { name: 'Apply', exact: true }).click()
      await expect(page.getByText(`Promo code applied — ${promo.discountPercent}% off!`)).toBeVisible({ timeout: 20_000 })
      discount = Math.round(subtotal * promo.discountPercent / 100)
      const promoRow = page.locator('.summary-row').filter({ hasText: `Promo code “${promo.code}”` })
      await expect(promoRow).toContainText(`−${discount} EGP`)
    }
    const total = Math.max(0, subtotal - discount)

    // Cash is the default method for the remaining 50%; deposit is required regardless
    await expect(page.locator('.payment-option.selected')).toContainText('Cash on Delivery')
    await expectDepositBreakdown(page, total, 'Cash on delivery')

    // Cannot place the order without the deposit receipt
    await page.getByRole('button', { name: 'Place Order' }).click()
    await expect(page.getByText('Please upload your deposit transfer receipt')).toBeVisible()
    await expect(page).toHaveURL(/\/checkout/)

    await uploadProof(page)
    const orderId = await placeOrderAndCaptureId(page, 'Order Received!')
    await expectSuccessBreakdown(page, total, 'Cash on delivery')
    recordOrder({ id: orderId, label: `A — deposit + cash${promo ? ` + ${promo.code}` : ''}`, total: `${total} EGP`, expectedStatus: 'pending_payment' })
  })

  // ── ORDER B: promo reuse rejected (when promo exists), then InstaPay remaining ─
  await test.step('ORDER B: promo second use rejected, deposit + InstaPay remaining', async () => {
    await waitForOrderCooldown(page)
    await page.goto('/shop')
    await expect(page.locator('.product-card').first()).toBeVisible({ timeout: 20_000 })
    await addBite(page, product.name, 1)
    await page.goto('/checkout')
    await fillCheckoutContact(page, creds)
    await uploadProof(page)

    if (promo) {
      // Client-side apply succeeds (only checks active)…
      await page.getByPlaceholder('Enter promo code').fill(promo.code)
      await page.getByRole('button', { name: 'Apply', exact: true }).click()
      await expect(page.getByText(`Promo code applied — ${promo.discountPercent}% off!`)).toBeVisible({ timeout: 20_000 })
      // …but the order transaction enforces one-use-per-email
      await page.getByRole('button', { name: 'Place Order' }).click()
      await expect(page.getByText('You have already used this promo code')).toBeVisible({ timeout: 30_000 })
      await expect(page).toHaveURL(/\/checkout/)
      await expect(page.locator('.summary-row').filter({ hasText: `Promo code “${promo.code}”` })).toHaveCount(0)
    }

    await page.locator('.payment-option').filter({ hasText: 'InstaPay' }).click()
    const total = price
    await expectDepositBreakdown(page, total, 'InstaPay on delivery')
    const orderId = await placeOrderAndCaptureId(page, 'Order Received!')
    await expectSuccessBreakdown(page, total, 'InstaPay on delivery')
    recordOrder({ id: orderId, label: 'B — deposit + InstaPay remaining', total: `${total} EGP`, expectedStatus: 'pending_payment' })
  })

  // ── ORDER C: wallet remaining ───────────────────────────────────────────────
  await test.step('ORDER C: deposit + wallet remaining', async () => {
    await waitForOrderCooldown(page)
    await page.goto('/shop')
    await expect(page.locator('.product-card').first()).toBeVisible({ timeout: 20_000 })
    await addBite(page, product.name, 3)
    await page.goto('/checkout')
    await fillCheckoutContact(page, creds)

    await page.locator('.payment-option').filter({ hasText: 'Wallet' }).click()
    const total = price * 3
    await expectDepositBreakdown(page, total, 'Wallet transfer on delivery')
    await uploadProof(page)
    const orderId = await placeOrderAndCaptureId(page, 'Order Received!')
    await expectSuccessBreakdown(page, total, 'Wallet transfer on delivery')
    recordOrder({ id: orderId, label: 'C — deposit + wallet remaining', total: `${total} EGP`, expectedStatus: 'pending_payment' })
  })
})
