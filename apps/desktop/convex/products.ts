import { ConvexError, v } from 'convex/values'
import { mutation, query } from './_generated/server'
import type { MutationCtx } from './_generated/server'
import type { Id } from './_generated/dataModel'
import {
  currentProduct,
  ownedProduct,
  productDescription,
  productName,
  productPrice,
  productQuantity,
  productView,
  shopCurrency,
  shopOf,
  toView,
} from './lib/products'

// P1 (issue #74): the shop's own catalogue, which fills the panel's Productos column. Nothing here
// takes a shop, an owner or a position: the shop comes from the authenticated identity and the stored
// row, and the presentation order is assigned on insert. That is what makes every function below
// incapable of touching another shop's catalogue (S8).
//
// Six functions, and each one is a single transition of the catalogue:
//   `list`        reads the shop's unarchived products in presentation order (S1).
//   `create`      adds a row, inactive, appended after the ones already stored (S1, S7).
//   `update`      edits the content of a live product, never which one is on offer.
//   `activate`    makes one product the offer and steps the previous one down (S6).
//   `deactivate`  stops offering it, leaving the shop offering nothing (S3, S5, S6).
//   `archive`     marks a row out of the catalogue, keeping it (S9).
//
// A new product is not activated on creation on purpose (S6): offering is its own transition, so a
// create never changes what the shop is offering behind the operator's back.

/**
 * Everything a caller states about a product, validated before the first write can happen (S7).
 * `currency` is absent on purpose (S11): the shop decides it, so there is nothing a client could
 * state about it that the backend would read.
 */
function validated(input: { name: string; description: string; priceMinor: number; quantity: number }) {
  return {
    name: productName(input.name),
    description: productDescription(input.description),
    priceMinor: productPrice(input.priceMinor),
    quantity: productQuantity(input.quantity),
  }
}

/** The row as it was just written, read back so the answer is the stored value and not the input. */
async function saved(ctx: MutationCtx, productId: Id<'products'>) {
  const product = await ctx.db.get(productId)
  if (product === null) throw new ConvexError({ code: 'product-not-found', field: 'productId' })
  return toView(product)
}

/**
 * The catalogue the column shows: the calling shop's products, in presentation order, without the
 * archived ones (S1, S9). It takes no arguments at all, which is how S8 is satisfied structurally —
 * there is no value a client could send to ask about another shop's products. Convex's own
 * reactivity is what makes a create, an activate or an archive repaint the column (S5).
 */
export const list = query({
  args: {},
  returns: v.array(productView),
  handler: async ctx => {
    const shop = await shopOf(ctx)
    const rows = await ctx.db
      .query('products')
      .withIndex('by_shop_order', q => q.eq('shopId', shop._id))
      .collect()
    // The filter comes after the index and before the answer, so the presentation order the index
    // applied is the order the screen receives.
    return rows.filter(row => row.archivedAt === undefined).map(toView)
  },
})

/**
 * Adds a product to the calling shop's catalogue. Ownership is written here and never again: no
 * later function patches `shopId`, so a product cannot move between shops.
 */
export const create = mutation({
  args: {
    name: v.string(),
    description: v.string(),
    // Minor units, integer: the screen formats 89.900 COP from `8990000` and never the reverse.
    priceMinor: v.number(),
    // Units on hand, a whole number zero or more (S12).
    quantity: v.number(),
    // Accepted and never read (S11): Convex refuses an undeclared field and the renderer still sends
    // this one; the argument is removed when no client sends it.
    currency: v.optional(v.string()),
  },
  returns: productView,
  handler: async (ctx, args) => {
    // Validation first, so a refused product leaves the catalogue and its counters exactly as they
    // were (S7).
    const input = validated(args)
    const shop = await shopOf(ctx)
    // Appended after the last row stored — archived ones included, so two products never share a
    // position and a presentation order is never the client's to choose.
    const last = await ctx.db
      .query('products')
      .withIndex('by_shop_order', q => q.eq('shopId', shop._id))
      .order('desc')
      .first()
    const now = Date.now()
    const productId = await ctx.db.insert('products', {
      ...input,
      shopId: shop._id,
      // S11: the shop's money, resolved server-side, is the only source of this column.
      currency: shopCurrency(shop),
      active: false,
      order: (last?.order ?? -1) + 1,
      createdAt: now,
      updatedAt: now,
    })
    return await saved(ctx, productId)
  },
})

/**
 * Edits what a product says. It cannot make the product the offer and cannot bring an archived one
 * back: those are `activate` and a new row, and folding them in here would let an edit change the
 * offer silently (S6).
 */
export const update = mutation({
  args: {
    productId: v.id('products'),
    name: v.string(),
    description: v.string(),
    priceMinor: v.number(),
    // Units on hand, a whole number zero or more (S12).
    quantity: v.number(),
    // Accepted and never read: see `create` (S11).
    currency: v.optional(v.string()),
  },
  returns: productView,
  handler: async (ctx, args) => {
    const input = validated(args)
    const { product } = await ownedProduct(ctx, args.productId)
    currentProduct(product)

    // The currency is recorded when the product is created and this transition leaves it alone
    // (S11): a price is a number in the money it was recorded in, and re-labelling it from `COP` to
    // `MXN` without converting a unit is showing a wrong amount. A catalogue created under one
    // currency keeps each price in it; only a new product takes the shop's current one.
    await ctx.db.patch(product._id, { ...input, updatedAt: Date.now() })
    return await saved(ctx, product._id)
  },
})

/**
 * Makes one product the shop's offer. The previous one steps down in the same call, and a Convex
 * mutation is one transaction, so the two writes land together or not at all: never two active
 * products, and never zero because the read failed halfway through (S6).
 */
export const activate = mutation({
  args: { productId: v.id('products') },
  returns: productView,
  handler: async (ctx, args) => {
    const { shop, product } = await ownedProduct(ctx, args.productId)
    currentProduct(product)

    const now = Date.now()
    const active = await ctx.db
      .query('products')
      .withIndex('by_shop_active', q => q.eq('shopId', shop._id).eq('active', true))
      .collect()
    for (const row of active) {
      if (row._id === product._id) continue
      await ctx.db.patch(row._id, { active: false, updatedAt: now })
    }
    // Patching only when it actually changes is what keeps a second activation of the same product
    // from being a write nobody asked for.
    if (!product.active) await ctx.db.patch(product._id, { active: true, updatedAt: now })
    return await saved(ctx, product._id)
  },
})

/**
 * Stops offering a product while leaving it in the catalogue (S3). Unlike `archive` the row is still
 * a current product — it keeps its place, its price and no mark — so the operator can offer it again
 * later; what changes is that the shop is offering nothing, which is a legal state the empty ficha
 * paints (S5) and never an error (S6).
 *
 * Deactivating a product that is not being offered succeeds and writes nothing: the screen's meaning
 * is "stop offering", its data can be one click stale, and a second click must neither fail nor
 * rewrite the row the first one already changed. Nothing else is touched, so a shop that had one
 * product on offer ends with none.
 */
export const deactivate = mutation({
  args: { productId: v.id('products') },
  returns: productView,
  handler: async (ctx, args) => {
    const { product } = await ownedProduct(ctx, args.productId)
    currentProduct(product)

    // Only when it changes: an inactive row keeps its `updatedAt`, so the no-op leaves the stored
    // document exactly as it was.
    if (product.active) await ctx.db.patch(product._id, { active: false, updatedAt: Date.now() })
    return await saved(ctx, product._id)
  },
})

/**
 * Takes a product out of the catalogue (S9). The row stays and carries the mark; it is not offered
 * any more — an archived product cannot be what the shop is offering, so archiving the active one
 * leaves the shop offering nothing, which is a state the column paints instead of an error.
 */
export const archive = mutation({
  args: { productId: v.id('products') },
  returns: productView,
  handler: async (ctx, args) => {
    const { product } = await ownedProduct(ctx, args.productId)
    // Archiving twice is refused instead of being silently rewritten: the mark keeps the moment it
    // happened, and the second call is a request the screen should not be making.
    currentProduct(product)

    const now = Date.now()
    await ctx.db.patch(product._id, { archivedAt: now, active: false, updatedAt: now })
    return await saved(ctx, product._id)
  },
})
