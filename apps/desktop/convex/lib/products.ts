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
  // P3 (issue #76), S4: the offer may only come from the list of the live that is being read.
  | 'product-not-in-lineup'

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
 * The shop is broadcasting right now, as the only notion of «live» this app stores: the newest
 * transmission of the shop is `connected`, which is what «connected and reading» means in
 * `lib/liveConnection` when the handshake arrived and frames are arriving (S9, L13). A shop with no
 * transmission at all, one that is only `reconnecting`, and one whose live is over answer no.
 *
 * The newest row is the transmission the panel paints and the one `lives:stopReading` closes, so
 * «a live» here and «the live» on screen are the same row. Nothing new is invented: the six states
 * were already the vocabulary.
 */
export async function currentLive(
  ctx: QueryCtx | MutationCtx,
  shopId: Id<'shops'>,
): Promise<Doc<'lives'> | null> {
  const live = await ctx.db
    .query('lives')
    .withIndex('by_shop_started', q => q.eq('shopId', shopId))
    .order('desc')
    .first()
  return live !== null && isReading(live.status) ? live : null
}

/** The same question as a yes or no, for the callers that only gate on it. */
export async function shopIsLive(ctx: QueryCtx | MutationCtx, shopId: Id<'shops'>): Promise<boolean> {
  return (await currentLive(ctx, shopId)) !== null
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

/**
 * The refusal of an offer that does not come from the live's own list (S4). It is the one rule the
 * list exists for: without it the list would be decoration, and a product removed from it could
 * still be the shop's offer. It lives beside the closed set like the other refusals, so the code is
 * spelled once and the screen translates one contract.
 */
export function notInLineup(): never {
  invalid('product-not-in-lineup', 'productId')
}

// The refusal of a list operation on a shop with no live was `lineup-no-live` until S8 removed it:
// preparing the list is what the catalogue does **before** the transmission, so adding and removing
// with no live in progress are ordinary transitions now, not a code the screen has to translate.

// P3 (issue #76), S1 and S8: the live's list, read and written in one place. `products.ts`,
// `lineup.ts`, the adoption and the five ending writes all go through these helpers, so the ordering
// rule, the identity of an entry and the emptying are stated once.
//
// The table holds two states of one list, told apart by `liveId` (S8):
//   - **prepared** — no `liveId`. The shop's list for the next transmission, assembled from the
//     catalogue while nothing is being broadcast.
//   - **of a live** — the `liveId` of the transmission it belongs to. It is what the panel paints and
//     what the offer comes from, and it is emptied by the write that ends that live.
// The shop is stored on every row because a prepared row has no live to deduce it from, and every
// helper below takes the shop from the caller rather than the row — the caller resolved it from the
// identity, never from an argument.

/** The entries of one transmission, in the order the column paints them. */
async function lineupOf(
  ctx: QueryCtx | MutationCtx,
  liveId: Id<'lives'>,
): Promise<Doc<'lineupItems'>[]> {
  return await ctx.db
    .query('lineupItems')
    .withIndex('by_live_order', q => q.eq('liveId', liveId))
    .collect()
}

/**
 * The shop's prepared list (S8): the entries that belong to no transmission, in the order the
 * catalogue assembled them. `by_shop_order` is the shop's whole list in order and the filter keeps
 * that order, so the prepared rows arrive exactly as the screen paints them.
 */
export async function preparedLineupOf(
  ctx: QueryCtx | MutationCtx,
  shopId: Id<'shops'>,
): Promise<Doc<'lineupItems'>[]> {
  const rows = await ctx.db
    .query('lineupItems')
    .withIndex('by_shop_order', q => q.eq('shopId', shopId))
    .collect()
  return rows.filter(row => row.liveId === undefined)
}

/**
 * The entries of the list in the state the caller is asking about: one transmission's when it names
 * an id, the shop's prepared ones when it does not (S8). Every read and every write below resolves
 * the state here instead of deciding it again, so «prepared» means one thing in the whole module.
 */
export async function lineupStateOf(
  ctx: QueryCtx | MutationCtx,
  shopId: Id<'shops'>,
  liveId: Id<'lives'> | undefined,
): Promise<Doc<'lineupItems'>[]> {
  return liveId === undefined ? await preparedLineupOf(ctx, shopId) : await lineupOf(ctx, liveId)
}

/**
 * The entry this shop stores for one product **in one state**, or `null`. One entry per product per
 * shop per state is what makes a second add a no-op instead of a duplicate, what a removal reads to
 * know whether there is one, and what the offer checks: a prepared row is not an entry of the live
 * that is being read, so offering a product that is only prepared is refused (S8 4).
 */
export async function lineupEntry(
  ctx: QueryCtx | MutationCtx,
  shopId: Id<'shops'>,
  liveId: Id<'lives'> | undefined,
  productId: Id<'products'>,
): Promise<Doc<'lineupItems'> | null> {
  const rows = await ctx.db
    .query('lineupItems')
    .withIndex('by_shop_product', q => q.eq('shopId', shopId).eq('productId', productId))
    .collect()
  return rows.find(row => row.liveId === liveId) ?? null
}

/**
 * Appends products to one state of the shop's list, in the order it receives them, after everything
 * already there. Products already in that state are skipped, so a repeated request is a no-op and
 * never a second row — the same identity `lineupEntry` reads.
 *
 * It is the **only** place that computes the next position (P3, L1; S8). `lineup:add`,
 * `lineup:addAll`, the quick create and the adoption of the prepared list all call it with the
 * products they mean, so the ordering cannot drift into two rules that disagree about where a new
 * entry goes. The entries of that state are read once and the floor is the highest stored position
 * plus one, not the count: an ending deletes rows, and a list whose positions were reused would
 * reorder itself after the next add.
 *
 * The answer counts the products it actually wrote, so a caller can tell a fill from a no-op.
 */
export async function appendToLineup(
  ctx: MutationCtx,
  shopId: Id<'shops'>,
  liveId: Id<'lives'> | undefined,
  productIds: readonly Id<'products'>[],
): Promise<number> {
  const existing = await lineupStateOf(ctx, shopId, liveId)
  const listed = new Set<Id<'products'>>(existing.map(row => row.productId))
  let next = existing.reduce((floor, row) => Math.max(floor, row.order), -1) + 1

  let added = 0
  for (const productId of productIds) {
    // Skipping before the insert is what keeps a re-delivered request from writing, and the set
    // makes one request that names the same product twice write it once.
    if (listed.has(productId)) continue
    listed.add(productId)
    // Absence is what makes the row prepared (S8): the field is written only when the entry belongs
    // to a transmission, so no row carries a live it does not belong to.
    await ctx.db.insert('lineupItems', {
      shopId,
      ...(liveId === undefined ? {} : { liveId }),
      productId,
      order: next,
    })
    next += 1
    added += 1
  }
  return added
}

/**
 * Takes one product out of one state of the shop's list. It answers the entry it removed, or `null`
 * when the product was not listed — which is a success for the screen (its meaning is «quitar») and
 * not a second transition.
 */
export async function removeFromLineup(
  ctx: MutationCtx,
  shopId: Id<'shops'>,
  liveId: Id<'lives'> | undefined,
  productId: Id<'products'>,
): Promise<Doc<'lineupItems'> | null> {
  const entry = await lineupEntry(ctx, shopId, liveId, productId)
  if (entry === null) return null
  await ctx.db.delete(entry._id)
  return entry
}

/**
 * Moves one entry of one state of the shop's list a single place, exchanging the stored position with
 * its neighbour's (L19). It is the rail's ↑/↓, and it is the second place that touches `order` —
 * `appendToLineup` above assigns a new row's position, this one exchanges two that already exist — so
 * the rule stays stated in this module instead of in the screen.
 *
 * It takes the product and a direction and never a position: with a concurrent add an index computed
 * by the client has already moved by the time the write lands, and «the place next to it» cannot be
 * stale. Only the two rows that trade places are written; nothing is deleted and nothing is
 * re-inserted, so an entry keeps the identity `lineupEntry` reads and the offer is untouched.
 *
 * It answers `null` when the product is not an entry of that state — the caller refuses with
 * `notInLineup` — and `'edge'` when the move does not exist (the first going up, the last going
 * down): the operator asked for a move that has nowhere to go, and that is a success that writes
 * nothing rather than a refusal.
 */
export async function moveInLineup(
  ctx: MutationCtx,
  shopId: Id<'shops'>,
  liveId: Id<'lives'> | undefined,
  productId: Id<'products'>,
  direction: 'up' | 'down',
): Promise<'moved' | 'edge' | null> {
  const entries = await lineupStateOf(ctx, shopId, liveId)
  const at = entries.findIndex(row => row.productId === productId)
  if (at === -1) return null
  const neighbour = direction === 'up' ? at - 1 : at + 1
  if (neighbour < 0 || neighbour >= entries.length) return 'edge'
  const moving = entries[at]
  const other = entries[neighbour]
  // The two positions are exchanged in one transaction, so the list is never read with a duplicate
  // position or with a hole where one of the two was.
  await ctx.db.patch(moving._id, { order: other.order })
  await ctx.db.patch(other._id, { order: moving.order })
  return 'moved'
}

/**
 * Hands the shop's prepared list to the transmission that is starting (S8 3): every prepared row
 * becomes an entry of that live, and stops being prepared.
 *
 * It is called from the write that makes a transmission a live being read — the same transaction,
 * never a scheduled follow-up that could fail on its own and leave the prepared list behind a live
 * that is already on air. The rows are appended through `appendToLineup`, so they land after whatever
 * that live already holds and reuse the one rule that computes a position: adoption cannot collide
 * with a stored order the way a straight re-label would.
 *
 * The answer counts the rows it adopted, which is zero for every live that starts with nothing
 * prepared.
 */
export async function adoptPreparedLineup(
  ctx: MutationCtx,
  shopId: Id<'shops'>,
  liveId: Id<'lives'>,
): Promise<number> {
  const prepared = await preparedLineupOf(ctx, shopId)
  if (prepared.length === 0) return 0

  await appendToLineup(ctx, shopId, liveId, prepared.map(row => row.productId))
  // The prepared rows are deleted, not duplicated: after adoption the shop has no prepared list —
  // what it assembled is the live's list now, and nothing is left to hand to the next one.
  for (const row of prepared) await ctx.db.delete(row._id)
  return prepared.length
}

/**
 * Empties the list of one transmission (S1): «se vacía cuando termina». It is called from the write
 * that ends the live, in the same transaction, so a finished live never leaves entries for the next
 * one to inherit and the cleanup cannot fail on its own.
 *
 * Only that live's rows go. The shop's prepared list is not a transmission's and no ending has
 * anything to say about it (S8 3), and neither does another shop's.
 *
 * The catalogue rows are not touched: this empties the list, it does not edit a product.
 */
export async function clearLineup(ctx: MutationCtx, liveId: Id<'lives'>): Promise<number> {
  const entries = await lineupOf(ctx, liveId)
  for (const entry of entries) await ctx.db.delete(entry._id)
  return entries.length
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

// P3 (issue #76), S2, and S8: the list the column paints. The items are the same `productView` the
// catalogue reads — one product shape, never a second — and `liveId` says which transmission the
// list belongs to, or `null` when it is the shop's prepared list: the one the catalogue assembled
// for the next live. The shape is the same in both states on purpose, so the screen paints one
// thing and the operator always knows what they are looking at.
export type LineupView = { liveId: Id<'lives'> | null; items: ReturnType<typeof toView>[] }

/**
 * The list as the column reads it, in whichever state the shop is in (S2, S8): the products of the
 * live in progress in the list's own order when one is being read, and the prepared list — with
 * `liveId: null` — when none is. Either way it is one answer of one shape, shaped by the same
 * `toView` the catalogue uses.
 *
 * The live is resolved from the shop and never from an argument, and the rows from that shop, so no
 * client can ask about another shop's list. An entry whose product row no longer exists is skipped
 * instead of painted: the list says which products this live offers, and a vanished product is not
 * one of them.
 */
export async function lineupViewOf(ctx: QueryCtx | MutationCtx, shopId: Id<'shops'>): Promise<LineupView> {
  const live = await currentLive(ctx, shopId)
  const entries = await lineupStateOf(ctx, shopId, live?._id)

  const items: ReturnType<typeof toView>[] = []
  for (const entry of entries) {
    const product = await ctx.db.get(entry.productId)
    if (product === null) continue
    items.push(toView(product))
  }
  return { liveId: live?._id ?? null, items }
}
