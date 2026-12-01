import { v } from 'convex/values'
import { mutation, query } from './_generated/server'
import {
  appendToLineup,
  currentLive,
  lineupNoLive,
  lineupViewOf,
  ownedProduct,
  productView,
  removeFromLineup,
  shopOf,
} from './lib/products'

// P3 (issue #76), L1: the catalogue administers and the live's list chooses. This module is the one
// transition set of that list and nothing else: what it stores, what it shows and where an entry
// sits are the helpers of `lib/products.ts`, so the ordering rule is stated once and the five
// writes that end a live empty the list through the same function.
//
// Four functions:
//   `current`  reads the list of the transmission in progress (S2).
//   `add`      appends one catalogue product to that list, last.
//   `addAll`   appends the whole living catalogue to it, in presentation order.
//   `remove`   takes one product out — and stops offering it, because what is not in the list cannot
//              be offered (S4).
//
// None of them takes a shop, an owner or a live: the shop is the authenticated identity's and the
// live is that shop's newest transmission being read, which is what makes every function below
// incapable of touching another shop's list (S1, S8).

/**
 * The answer every function here gives: the list as the panel paints it, the same shape
 * `lineup:current` reads. It reuses `productView` from `lib/products.ts` on purpose — one product
 * shape for the catalogue and for the list — and `liveId` is the transmission the entries belong to,
 * or `null` when no live is in progress and the list is therefore empty.
 */
const lineupView = v.object({
  liveId: v.union(v.id('lives'), v.null()),
  items: v.array(productView),
})

/**
 * The list of the live in progress (S2): its products in their own order, and no live with an empty
 * list when nothing is being broadcast. It takes no arguments at all, so there is no value a client
 * could send to ask about another shop's list.
 */
export const current = query({
  args: {},
  returns: lineupView,
  handler: async ctx => {
    const shop = await shopOf(ctx)
    return await lineupViewOf(ctx, shop._id)
  },
})

/**
 * Appends one product of the catalogue to the live's list, last. Adding a product that is already
 * listed succeeds and writes nothing: the screen's meaning is «poner en la lista», its data can be
 * one click stale, and a repeated click must not add a second entry.
 *
 * A shop with no live in progress is refused before the first write, with its own code: the list
 * belongs to a transmission, so there is nothing to append to (S1). A product of another shop is
 * answered exactly as a product that does not exist, which is the isolation every catalogue function
 * already keeps.
 */
export const add = mutation({
  args: { productId: v.id('products') },
  returns: lineupView,
  handler: async (ctx, args) => {
    const shop = await shopOf(ctx)
    const live = await currentLive(ctx, shop._id)
    if (live === null) lineupNoLive()

    // Ownership before the write: `ownedProduct` refuses a foreign or missing product with
    // `product-not-found`.
    const { product } = await ownedProduct(ctx, args.productId)
    await appendToLineup(ctx, live._id, [product._id])

    return await lineupViewOf(ctx, shop._id)
  },
})

/**
 * Appends the whole living catalogue to the live's list in one call: the screen's bulk action, so
 * filling a live does not mean twenty clicks.
 *
 * It appends every product of the caller's shop that is not archived — the catalogue the catalogue
 * screen shows as current — and not already listed, in presentation order and after the entries the
 * operator already chose. A product already in the list keeps the place it has: this adds what is
 * missing, it never reorders. It is a success that writes nothing when nothing is missing, which is
 * what makes the button safe to press twice, and it names no shop and no live, so it can only ever
 * fill the caller's own.
 *
 * The append itself is `appendToLineup`, the same helper `add` and the quick create call: there is
 * one place that computes the next position, so a bulk fill and a single add cannot disagree about
 * where a new entry goes.
 */
export const addAll = mutation({
  args: {},
  returns: lineupView,
  handler: async ctx => {
    const shop = await shopOf(ctx)
    const live = await currentLive(ctx, shop._id)
    if (live === null) lineupNoLive()

    const catalogue = await ctx.db
      .query('products')
      .withIndex('by_shop_order', q => q.eq('shopId', shop._id))
      .collect()
    // The index applied the presentation order; the filter only removes history (S9), so what
    // reaches the list is what the catalogue screen calls current.
    await appendToLineup(
      ctx,
      live._id,
      catalogue.filter(row => row.archivedAt === undefined).map(row => row._id),
    )

    return await lineupViewOf(ctx, shop._id)
  },
})

/**
 * Takes one product out of the live's list. A product that was not listed succeeds and writes
 * nothing — the click worked, the list was already the one the operator asked for.
 *
 * Removing the product that was being offered **also stops offering it**, in the same mutation
 * (S4): what is not in the list cannot be offered, so the removal ends the offer it was making
 * instead of leaving a product offered from a list it no longer belongs to. Convex runs a mutation
 * as one transaction, so the entry and the offer land together or not at all.
 *
 * The catalogue row is not touched beyond that flag: a product leaves the live's list, it does not
 * leave the catalogue.
 */
export const remove = mutation({
  args: { productId: v.id('products') },
  returns: lineupView,
  handler: async (ctx, args) => {
    const shop = await shopOf(ctx)
    // Ownership first, as in `add`: another shop's product is refused, never silently ignored.
    const { product } = await ownedProduct(ctx, args.productId)

    const live = await currentLive(ctx, shop._id)
    // No live, no list: there is nothing to take out, and the answer is the empty list rather than
    // a refusal — the row the operator removed is already gone with the live that ended.
    if (live === null) return await lineupViewOf(ctx, shop._id)

    const entry = await removeFromLineup(ctx, live._id, product._id)
    // Only when it actually left the list, and only when it changes: a product that was not offered
    // keeps its `updatedAt`, so the no-op leaves the row exactly as it was. Nothing else of the
    // catalogue is written — the product does not leave the catalogue, it leaves this live's list.
    if (entry !== null && product.active) {
      await ctx.db.patch(product._id, { active: false, updatedAt: Date.now() })
    }

    return await lineupViewOf(ctx, shop._id)
  },
})