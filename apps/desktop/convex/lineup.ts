import { v } from 'convex/values'
import { mutation, query } from './_generated/server'
import {
  appendToLineup,
  currentLive,
  lineupViewOf,
  moveInLineup,
  notInLineup,
  ownedProduct,
  productView,
  removeFromLineup,
  shopOf,
} from './lib/products'

// P3 (issue #76), L1: the catalogue administers and the live's list chooses. This module is the one
// transition set of that list and nothing else: what it stores, what it shows and where an entry
// sits are the helpers of `lib/products.ts`, so the ordering rule is stated once and the five writes
// that end a live empty the list through the same function.
//
// Five functions:
//   `current`  reads the list: the live's while one is being read, the shop's prepared one otherwise
//              (S2, S8).
//   `add`      appends one catalogue product to that list, last.
//   `addAll`   appends the whole living catalogue to it, in presentation order.
//   `remove`   takes one product out — and stops offering it, because what is not in the list cannot
//              be offered (S4).
//   `reorder`  moves one listed product a single place, exchanging it with its neighbour (L19): the
//              rail's ↑/↓, which need a write because an order that only lives on screen is not an
//              order.
//
// S8 (L12) is what these five now answer together: assembling the list is preparation, not
// transmission, so none of them requires a live. The state the rows go into is decided here from the
// shop alone — the live's list while the shop is reading, the prepared one otherwise — and that is
// also why none of them takes a shop, an owner or a live: the shop is the authenticated identity's
// and the state follows from it, which is what makes every function below incapable of touching
// another shop's list (S1, S8).

/**
 * The answer every function here gives: the list as the panel paints it, the same shape
 * `lineup:current` reads. It reuses `productView` from `lib/products.ts` on purpose — one product
 * shape for the catalogue and for the list — and `liveId` is the transmission the entries belong to,
 * or `null` when the list is the shop's prepared one and no live is behind it (S8).
 */
const lineupView = v.object({
  liveId: v.union(v.id('lives'), v.null()),
  items: v.array(productView),
})

/**
 * The list of the shop, as the panel paints it (S2, S8): the live's products in their own order while
 * one is being read, and the prepared list — `liveId: null` — while none is. It takes no arguments at
 * all, so there is no value a client could send to ask about another shop's list.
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
 * Appends one product of the catalogue to the shop's list, last: to the live's list while one is being
 * read, to the prepared list otherwise (S8). Adding a product that is already in that state succeeds
 * and writes nothing: the screen's meaning is «poner en la lista», its data can be one click stale,
 * and a repeated click must not add a second entry.
 *
 * Preparing the list needs no live — that is the point of S8 — and nothing here can decide to prepare
 * a row while the shop is broadcasting, because the state follows from `currentLive` and not from the
 * caller. A product of another shop is answered exactly as a product that does not exist, which is
 * the isolation every catalogue function already keeps.
 */
export const add = mutation({
  args: { productId: v.id('products') },
  returns: lineupView,
  handler: async (ctx, args) => {
    // Ownership first: `ownedProduct` refuses a foreign or missing product with
    // `product-not-found`, whatever state the list is in. It answers the caller's own shop too, so
    // the state below cannot be resolved for any other.
    const { shop, product } = await ownedProduct(ctx, args.productId)
    // The state of the list is the shop's, resolved once and handed to the append: `undefined` means
    // the prepared list, and only a live being read turns it into an entry of that live (S8).
    const live = await currentLive(ctx, shop._id)
    await appendToLineup(ctx, shop._id, live?._id, [product._id])

    return await lineupViewOf(ctx, shop._id)
  },
})

/**
 * Appends the whole living catalogue to the shop's list in one call: the screen's bulk action, so
 * filling a list does not mean twenty clicks.
 *
 * It appends every product of the caller's shop that is not archived — the catalogue the catalogue
 * screen shows as current — and not already in that state, in presentation order and after the
 * entries the operator already chose. It works with or without a live (S8): «Enviar todos» is how the
 * preparation is done, not an action of the transmission. A product already listed keeps the place it
 * has: this adds what is missing, it never reorders. It is a success that writes nothing when nothing
 * is missing, which is what makes the button safe to press twice, and it names no shop and no live, so
 * it can only ever fill the caller's own.
 *
 * The append itself is `appendToLineup`, the same helper `add`, the quick create and the adoption
 * call: there is one place that computes the next position, so a bulk fill and a single add cannot
 * disagree about where a new entry goes.
 */
export const addAll = mutation({
  args: {},
  returns: lineupView,
  handler: async ctx => {
    const shop = await shopOf(ctx)
    const live = await currentLive(ctx, shop._id)

    const catalogue = await ctx.db
      .query('products')
      .withIndex('by_shop_order', q => q.eq('shopId', shop._id))
      .collect()
    // The index applied the presentation order; the filter only removes history (S9), so what
    // reaches the list is what the catalogue screen calls current.
    await appendToLineup(
      ctx,
      shop._id,
      live?._id,
      catalogue.filter(row => row.archivedAt === undefined).map(row => row._id),
    )

    return await lineupViewOf(ctx, shop._id)
  },
})

/**
 * Takes one product out of the shop's list: out of the live's list while one is being read, out of the
 * prepared list otherwise (S8). A product that was not in that state succeeds and writes nothing —
 * the click worked, the list was already the one the operator asked for.
 *
 * Removing the product that was being offered **also stops offering it**, in the same mutation
 * (S4): what is not in the list cannot be offered, so the removal ends the offer it was making
 * instead of leaving a product offered from a list it no longer belongs to. Convex runs a mutation
 * as one transaction, so the entry and the offer land together or not at all.
 *
 * The catalogue row is not touched beyond that flag: a product leaves the list, it does not leave the
 * catalogue.
 */
export const remove = mutation({
  args: { productId: v.id('products') },
  returns: lineupView,
  handler: async (ctx, args) => {
    // Ownership first, as in `add`: another shop's product is refused, never silently ignored, and
    // the shop the state is resolved against is the caller's own.
    const { shop, product } = await ownedProduct(ctx, args.productId)
    const live = await currentLive(ctx, shop._id)

    const entry = await removeFromLineup(ctx, shop._id, live?._id, product._id)
    // Only when it actually left the list, and only when it changes: a product that was not offered
    // keeps its `updatedAt`, so the no-op leaves the row exactly as it was. Nothing else of the
    // catalogue is written — the product does not leave the catalogue, it leaves this live's list.
    if (entry !== null && product.active) {
      await ctx.db.patch(product._id, { active: false, updatedAt: Date.now() })
    }

    return await lineupViewOf(ctx, shop._id)
  },
})

/**
 * Moves one product of the caller's list a single place in the direction given (L19): the rail's
 * ↑/↓. Which list it moves is not the caller's to say — it is the live's while one is being read and
 * the shop's prepared one otherwise (S8), resolved here exactly like `add` and `remove`.
 *
 * It names the product and a direction, never a position: with a concurrent add a position computed
 * by the client has already moved, and «one place up from where it is» cannot be stale. Only the two
 * rows that trade places are written, and only their `order`: the entry is not removed and re-added,
 * so the product keeps its row and the offer it may be making.
 *
 * Two cases are not moves and are not refusals either. A product that is not in that list is refused
 * with `product-not-in-lineup` — the list is the thing that was wrong, not the product — and a
 * product already at the edge (first going up, last going down) is a success that writes nothing: the
 * screen disables that arrow, and a click that arrives anyway leaves the stored rows identical.
 */
export const reorder = mutation({
  args: {
    productId: v.id('products'),
    direction: v.union(v.literal('up'), v.literal('down')),
  },
  returns: lineupView,
  handler: async (ctx, args) => {
    // Ownership first, as in `add` and `remove`: another shop's product is refused as a product that
    // does not exist, so the state below can only ever be resolved against the caller's own shop.
    const { shop, product } = await ownedProduct(ctx, args.productId)
    const live = await currentLive(ctx, shop._id)

    const moved = await moveInLineup(ctx, shop._id, live?._id, product._id, args.direction)
    if (moved === null) notInLineup()

    return await lineupViewOf(ctx, shop._id)
  },
})
