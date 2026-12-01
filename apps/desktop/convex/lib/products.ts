import { ConvexError, v } from 'convex/values'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import type { Doc, Id } from '../_generated/dataModel'
import { requireUser } from './requireUser'

// P1 (issue #74): the rules of the shop's own catalogue, kept beside the module that owns the
// functions so `products.ts` reads as the list of transitions and nothing else. This file touches no
// environment and no network: it validates, it resolves the caller's shop, and it shapes a row into
// the view the column reads.

// Bounds keep one product document predictable, the way `shops.ts` bounds the shop's own text. The
// name is mandatory (S7); the detail is not, and only its length is bounded.
const MAX_NAME = 80
const MAX_DESCRIPTION = 500

// The closed list of S7, and the one thing about it that is a decision: the shops this app serves
// sell in Colombian pesos (L5), so one code is the whole list today. A second one is a change here —
// the column stores the code, so it needs no migration.
export const CURRENCIES = ['COP'] as const
export type Currency = (typeof CURRENCIES)[number]

// Prices are integers in minor units, never decimals: 89.900 COP arrives as `8990000`. The bound is
// what keeps a number a price rather than an overflow — positive, and below ten million pesos, which
// is the ceiling of a live-commerce catalogue and not of the arithmetic.
const MIN_PRICE_MINOR = 1
const MAX_PRICE_MINOR = 1_000_000_000

type ValidationCode =
  | 'product-name-required'
  | 'product-field-too-long'
  | 'product-price-invalid'
  | 'product-currency-invalid'
  | 'product-not-found'
  | 'product-archived'

// A stable code per failure instead of prose: the screen owns the operator-facing copy, the same
// contract `shops.ts` publishes.
function invalid(code: ValidationCode, field: string): never {
  throw new ConvexError({ code, field })
}

function requiredText(value: string, code: ValidationCode, field: string, max: number) {
  const text = value.trim()
  if (text.length === 0) invalid(code, field)
  if (text.length > max) invalid('product-field-too-long', field)
  return text
}

/** The name of a product: required, trimmed and bounded (S7). */
export function productName(value: string) {
  return requiredText(value, 'product-name-required', 'name', MAX_NAME)
}

/** The detail of a product: trimmed and bounded, and empty is a legal detail. */
export function productDescription(value: string) {
  const text = value.trim()
  if (text.length > MAX_DESCRIPTION) invalid('product-field-too-long', 'description')
  return text
}

/**
 * The price of a product, as the integer minor units it is stored as (S7). An integer is not a
 * preference: `Number.isInteger` is what refuses `8990.5` before it can reach the database, and the
 * bound is what refuses a value nobody could pay.
 */
export function productPrice(value: number) {
  if (!Number.isSafeInteger(value) || value < MIN_PRICE_MINOR || value > MAX_PRICE_MINOR) {
    invalid('product-price-invalid', 'priceMinor')
  }
  return value
}

/** The currency, normalized to the code of the closed list, or refused when it is outside it (S7). */
export function productCurrency(value: string) {
  const code = value.trim().toUpperCase()
  if (!(CURRENCIES as readonly string[]).includes(code)) invalid('product-currency-invalid', 'currency')
  return code
}

/**
 * The shop of the caller, or the refusal every identity-derived module already makes. One owner per
 * shop, and reading it here — never from an argument — is what makes the functions below incapable
 * of touching another shop's catalogue (S8).
 */
export async function shopOf(ctx: QueryCtx | MutationCtx) {
  const ownerId = await requireUser(ctx)
  const shop = await ctx.db
    .query('shops')
    .withIndex('by_owner', q => q.eq('ownerId', ownerId))
    .first()
  if (!shop) throw new ConvexError({ code: 'shop-not-found', field: 'shopId' })
  return shop
}

/**
 * One product of the caller's shop. Another shop's product is answered exactly as a product that
 * does not exist: naming it is the only thing a client can try, and confirming that it exists would
 * be publishing another shop's catalogue (S8).
 */
export async function ownedProduct(ctx: MutationCtx, productId: Id<'products'>) {
  const shop = await shopOf(ctx)
  const product = await ctx.db.get(productId)
  if (product === null || product.shopId !== shop._id) invalid('product-not-found', 'productId')
  return { shop, product }
}

/**
 * An archived product is history (S9): the row is kept so it can be read, not so it can be rewritten
 * or offered again. Every transition refuses it with the same code.
 */
export function currentProduct(product: Doc<'products'>) {
  if (product.archivedAt !== undefined) invalid('product-archived', 'productId')
  return product
}

// The public shape carries only what the column renders. `order` stays inside: the list is already
// in presentation order because the index applies it, and `archivedAt` stays inside because an
// archived row never reaches the screen — the panel reads the catalogue, which is the unarchived one.
export const productView = v.object({
  productId: v.id('products'),
  name: v.string(),
  description: v.string(),
  priceMinor: v.number(),
  currency: v.string(),
  active: v.boolean(),
})

export function toView(product: Doc<'products'>) {
  return {
    productId: product._id,
    name: product.name,
    description: product.description,
    priceMinor: product.priceMinor,
    currency: product.currency,
    active: product.active,
  }
}