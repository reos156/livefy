import { ConvexError, v } from 'convex/values'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import type { Doc, Id } from '../_generated/dataModel'
import { isReading } from './liveConnection'
import { requireUser } from './requireUser'

// P1 (issue #74): the rules of the shop's own catalogue, kept beside the module that owns the
// functions so `products.ts` reads as the list of transitions and nothing else. This file touches no
// environment and no network: it validates, it resolves the caller's shop, and it shapes a row into
// the view the column reads.

// Bounds keep one product document predictable, the way `shops.ts` bounds the shop's own text. The
// name is mandatory (S7); the detail is not, and only its length is bounded.
const MAX_NAME = 80
const MAX_DESCRIPTION = 500
// Units on hand (S12): the bound keeps a typed quantity a stock and not an overflow. A hundred
// thousand units of one product is more than this app's shop holds and far below the point where
// the number stops being a count.
const MAX_QUANTITY = 100_000

// The closed list of currencies (S11, and the list S7 already required), which is no longer one
// code. The markets in this project's scope are Colombia, where the catalogue began, and the
// American markets where TikTok Shop actually operates — US, MX and BR (L5) — so a shop abroad
// prices in its own money without a deploy. Every member has a hundredth as its minor unit, which
// is what lets `priceMinor` keep one meaning across the list without a per-currency exponent; a
// market whose unit has no hundredths would need that rule before it could join. `EUR` is
// deliberately absent: none of those markets trades in it today.
//
// The product never chooses from this list — its shop does, at configuration time — and a product's
// code is recorded once, when it is created, from the caller's shop (S11). The shop's column and the
// product's are read through these same two helpers, so the two cannot drift into different lists.
export const CURRENCIES = ['COP', 'MXN', 'BRL', 'USD'] as const
export type Currency = (typeof CURRENCIES)[number]

// What a shop that never declared a currency is read as. Absent is silence, not an error: the
// catalogue still has to be priced in something, and `COP` is the money the app launched with.
export const DEFAULT_CURRENCY: Currency = 'COP'

/** The code of the closed list this text spells, or `null` when it is outside it. */
export function currencyCode(value: string): Currency | null {
  const code = value.trim().toUpperCase()
  return (CURRENCIES as readonly string[]).includes(code) ? (code as Currency) : null
}

// Prices are integers in minor units, never decimals: 89.900 COP arrives as `8990000`. The bound is
// what keeps a number a price rather than an overflow — positive, and below ten million pesos, which
// is the ceiling of a live-commerce catalogue and not of the arithmetic.
const MIN_PRICE_MINOR = 1
const MAX_PRICE_MINOR = 1_000_000_000

type ValidationCode =
  | 'product-name-required'
  | 'product-field-too-long'
  | 'product-price-invalid'
  | 'product-quantity-invalid'
  | 'product-not-found'
  | 'product-archived'
  | 'product-live-required'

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

/**
 * The units on hand of a product (S12). A whole number, zero or more, up to the bound that keeps it
 * a count: `Number.isSafeInteger` is what refuses `2.5`, and zero is a legal value that says the
 * shop has none of it, which is a different fact from no quantity at all.
 */
export function productQuantity(value: number) {
  if (!Number.isSafeInteger(value) || value < 0 || value > MAX_QUANTITY) {
    invalid('product-quantity-invalid', 'quantity')
  }
  return value
}

/**
 * The currency the catalogue of this shop is priced in (S11), read from the shop and never from an
 * argument: a shop that declared one prices in it, and a shop that never did prices in the default.
 * A stored code outside the list can only come from outside this app, and the default is the only
 * answer that keeps the catalogue readable. A product resolves this once, when it is created, and
 * never rewrites it — an edit that re-labelled a price would show a wrong amount.
 */
export function shopCurrency(shop: Doc<'shops'>): Currency {
  return (shop.currency === undefined ? null : currencyCode(shop.currency)) ?? DEFAULT_CURRENCY
}

/**
 * Whether the shop is broadcasting right now, as the only notion of «live» this app stores: the
 * newest transmission of the shop is `connected`, which is what «connected and reading» means in
 * `lib/liveConnection` when the handshake arrived and frames are arriving (S9, L13). A shop with no
 * transmission at all, one that is only `reconnecting`, and one whose live is over answer no.
 *
 * The newest row is the transmission the panel paints and the one `lives:stopReading` closes, so
 * «a live» here and «the live» on screen are the same row. Nothing new is invented: the six states
 * were already the vocabulary.
 */
export async function shopIsLive(ctx: QueryCtx | MutationCtx, shopId: Id<'shops'>): Promise<boolean> {
  const live = await ctx.db
    .query('lives')
    .withIndex('by_shop_started', q => q.eq('shopId', shopId))
    .order('desc')
    .first()
  return live !== null && isReading(live.status)
}

/**
 * Takes the shop's offer away (S9, L13): «mientras no haya un live no puede haber un producto
 * ofreciéndose». It is called from the write that ends the transmission, never from a scheduled job,
 * so the offer cannot outlive the live because a later call failed on its own — one transaction ends
 * both.
 *
 * Only the shop's offered row moves, and only when it changes: a row that is not being offered keeps
 * its `updatedAt`, so an ending with nothing to correct is not a write of the catalogue.
 */
export async function clearOffer(ctx: MutationCtx, shopId: Id<'shops'>, at: number): Promise<number> {
  const offered = await ctx.db
    .query('products')
    .withIndex('by_shop_active', q => q.eq('shopId', shopId).eq('active', true))
    .collect()
  for (const row of offered) await ctx.db.patch(row._id, { active: false, updatedAt: at })
  return offered.length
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

/**
 * The refusal of an offer with no live behind it (S9, L13). It lives beside the closed set, like the
 * other refusals, so the code is spelled in one place and the screen translates one contract.
 */
export function liveRequired(): never {
  invalid('product-live-required', 'productId')
}

// The public shape carries only what the column renders. `order` stays inside: the list is already
// in presentation order because the index applies it, and `archivedAt` stays inside because an
// archived row never reaches the screen — the panel reads the catalogue, which is the unarchived
// one. The catalogue screen reads the wider `catalogueView` below, which publishes the mark.
// `currency` is published because the screen formats the price with it (S11) and `quantity` because
// the ficha says how many units are left (S12).
export const productView = v.object({
  productId: v.id('products'),
  name: v.string(),
  description: v.string(),
  priceMinor: v.number(),
  currency: v.string(),
  quantity: v.number(),
  active: v.boolean(),
})

export function toView(product: Doc<'products'>) {
  return {
    productId: product._id,
    name: product.name,
    description: product.description,
    priceMinor: product.priceMinor,
    currency: product.currency,
    // Absence is "stored before this field existed, no stock recorded" (S12), and the screen reads
    // zero: a product cannot claim stock it never declared. Only the view maps it — no read writes.
    quantity: product.quantity ?? 0,
    active: product.active,
  }
}

// P2 (issue #75), S3: the catalogue screen lists the archived products too, so its rows have to say
// which state each one is in. It is the same shape the column reads plus the archive mark, published
// as a timestamp or `null` — an explicit "not archived" instead of an absent field, because the
// screen paints three states from it. `toView` and `list` stay as they are: the panel paints the
// living catalogue, and widening it would show a retired product as if it were for sale.
export const catalogueView = v.object({
  productId: v.id('products'),
  name: v.string(),
  description: v.string(),
  priceMinor: v.number(),
  currency: v.string(),
  quantity: v.number(),
  active: v.boolean(),
  archivedAt: v.union(v.number(), v.null()),
})

/** The stored row in the catalogue shape: every field of the view plus when it was archived. */
export function toCatalogueView(product: Doc<'products'>) {
  return { ...toView(product), archivedAt: product.archivedAt ?? null }
}
