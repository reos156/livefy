import { ConvexError, v } from 'convex/values'
import { internalMutation, mutation, query } from './_generated/server'
import type { MutationCtx } from './_generated/server'
import type { Id } from './_generated/dataModel'
import {
  appendToLineup,
  catalogueView,
  clearOffer,
  currentLive,
  currentProduct,
  lineupEntry,
  liveRequired,
  notInLineup,
  ownedProduct,
  productDescription,
  productName,
  productPrice,
  productQuantity,
  productView,
  shopCurrency,
  shopIsLive,
  shopOf,
  toCatalogueView,
  toView,
} from './lib/products'

// P1 (issue #74): the shop's own catalogue, which fills the panel's Productos column. Nothing here
// takes a shop, an owner or a position: the shop comes from the authenticated identity and the stored
// row, and the presentation order is assigned on insert. That is what makes every function below
// incapable of touching another shop's catalogue (S8).
//
// Eight functions, and each one is a single transition of the catalogue:
//   `list`        reads the shop's unarchived products in presentation order (S1).
//   `catalogue`   reads every product of the shop, archived included, with its archive mark (P2, S3).
//   `create`      adds a row, inactive, appended after the ones already stored (S1, S7).
//   `update`      edits the content of a live product, never which one is on offer, and refuses the
//                 product that is on offer in the live being read (B1, S5).
//   `activate`    makes one product the offer and steps the previous one down (S6) — only while a
//                 transmission of the shop is connected and reading (S9).
//   `deactivate`  stops offering it, leaving the shop offering nothing (S3, S5, S6).
//   `archive`     marks a row out of the catalogue, keeping it (S9).
//   `restore`     clears that mark, leaving the product in the catalogue and not on offer (P2, S3).
//
// A new product is not activated on creation on purpose (S6): offering is its own transition, so a
// create never changes what the shop is offering behind the operator's back.
//
// One more function, and it is not a transition of the catalogue but its correction:
//   `clearOffersWithoutLive`  clears, once, the offers written before the rule (S9, L13).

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

/** The row as it was just written, before it is shaped: the answer is the stored value, not the input. */
async function savedRow(ctx: MutationCtx, productId: Id<'products'>) {
  const product = await ctx.db.get(productId)
  if (product === null) throw new ConvexError({ code: 'product-not-found', field: 'productId' })
  return product
}

/**
 * The refusal of an edit on the product that is on offer in the live being read (B1, issue #82, S5):
 * «a product that is being offered cannot be edited; it has to be taken off offer first». The code is
 * spelled here rather than in the closed set of `lib/products.ts` because it is the one refusal this
 * module owns — the others are rules of a product, and this one is a rule of the moment it is offered
 * in — and the renderer maps it like the rest, by its stable code.
 */
function onOffer(): never {
  throw new ConvexError({ code: 'product-on-offer', field: 'productId' })
}

/** The stored row as the column reads it. */
async function saved(ctx: MutationCtx, productId: Id<'products'>) {
  return toView(await savedRow(ctx, productId))
}

/** The stored row as the catalogue screen reads it, archive mark included (P2, S3). */
async function savedCatalogue(ctx: MutationCtx, productId: Id<'products'>) {
  return toCatalogueView(await savedRow(ctx, productId))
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
 * The catalogue the screen reads (P2, S3): the calling shop's products in presentation order,
 * **archived ones included**, each carrying the archive mark so the screen can tell «Ofreciéndose»,
 * «En catálogo» and «Archivado» apart.
 *
 * It is a second query and not a wider `list` on purpose: the panel's column depends on `list`
 * returning only the living catalogue, and reading history into it would paint a retired product as
 * if it were for sale. Like `list` it takes no arguments at all, so there is no value a client could
 * send to ask about another shop's products (S7).
 */
export const catalogue = query({
  args: {},
  returns: v.array(catalogueView),
  handler: async ctx => {
    const shop = await shopOf(ctx)
    const rows = await ctx.db
      .query('products')
      .withIndex('by_shop_order', q => q.eq('shopId', shop._id))
      .collect()
    // No filter: the index order is the presentation order the screen paints, archived or not, and
    // the grouping into «vista de archivados» is the screen's to make from the mark.
    return rows.map(toCatalogueView)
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

    // P3 (issue #76), S5: the quick create keeps working during a live. A product created while the
    // shop is broadcasting is what the operator is about to show, so it leaves the catalogue **and**
    // the live's list — through the same append helper `lineup:add` uses, so it goes last there too
    // and a create can never write an entry nobody asked for. With no live it only creates: the
    // prepared list is assembled by moving products into it (S8), never as a side effect of a create.
    const live = await currentLive(ctx, shop._id)
    if (live !== null) await appendToLineup(ctx, shop._id, live._id, [productId])

    return await saved(ctx, productId)
  },
})

/**
 * Edits what a product says. It cannot make the product the offer and cannot bring an archived one
 * back: those are `activate` and a new row, and folding them in here would let an edit change the
 * offer silently (S6).
 *
 * Since B1 (issue #82), S5, it also refuses the product that is **on offer in the live being read**:
 * the operator's rule is «a product that is being offered cannot be edited; it has to be taken off
 * offer first», and the renderer only hides the action — this is the half that holds when a caller
 * ignores the interface. The two facts it reads are the existing ones and no second definition of
 * either: «on offer» is the row's `active` flag, the single column `activate`, `deactivate` and
 * `clearOffer` all write, and «being read» is `currentLive`, the state `activate` already requires.
 *
 * The refusal is temporary by construction: every ending of the transmission (`stopReading`, a batch
 * that carries one of `isOver`, `recordFailure`, `supersedeReading`) calls `clearOffer` in its own
 * transaction, so the row stops being the offer the moment the live stops reading and the very same
 * edit is allowed then. A row that still carries the flag with no live behind it is stale data that
 * `clearOffersWithoutLive` corrects, not an edit this transition has to refuse.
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
    const { shop, product } = await ownedProduct(ctx, args.productId)
    // The archive mark first, as in `activate`: an archived product is history whether or not a live
    // is running, and that is the refusal the screen already translates.
    currentProduct(product)
    // Then the offer, before the first write, so the stored name, price and units are the ones the
    // operator read while the ficha said «Ofreciéndose» (S5).
    if (product.active && (await currentLive(ctx, shop._id)) !== null) onOffer()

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
 *
 * Since S9 (L13) the offer also requires a live: «mientras no haya un live no puede haber un
 * producto ofreciéndose». A shop whose newest transmission is not connected and reading is refused
 * before the first write, with its own code, and the shop keeps whatever it was offering — the
 * refusal is not the ending's job, and the endings take the offer away themselves.
 */
export const activate = mutation({
  args: { productId: v.id('products') },
  returns: productView,
  handler: async (ctx, args) => {
    const { shop, product } = await ownedProduct(ctx, args.productId)
    // The archive mark first, as before: an archived product is history whether or not a live is
    // running, and that is the refusal the screen already translates.
    currentProduct(product)
    // Then the live, and only then the list: the order of the refusals is the order the screen
    // already knows, so the new code never shadows one of the two that were there before it.
    const live = await currentLive(ctx, shop._id)
    if (live === null) liveRequired()
    // P3 (issue #76), S4, S8 4: only what is in the list **of this live** can be offered. A product
    // sitting in the catalogue but not listed for this transmission is refused here, before the
    // first write, by its own code — and so is a product that is only in the shop's prepared list:
    // choosing it is preparation, and offering it needs the row to belong to the live that is on air.
    if ((await lineupEntry(ctx, shop._id, live._id, product._id)) === null) notInLineup()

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

/**
 * Puts an archived product back in the catalogue (P2, S3): the mark is cleared and the row keeps
 * everything it said, which is why archiving a row instead of deleting it was worth doing.
 *
 * Restoring is not activating. The product comes back **not on offer** and the one-active rule is
 * not even read: an archive always left the row inactive, and this transition states that instead of
 * inferring it, so a restored product can never be stepped up behind the operator's back.
 *
 * A product that is not archived is not an error — the screen's meaning is "bring it back", its
 * data can be one click stale, and a second click must not rewrite a row that never left. Nothing is
 * written then, `updatedAt` included, so the no-op leaves the document exactly as it was.
 */
export const restore = mutation({
  args: { productId: v.id('products') },
  returns: catalogueView,
  handler: async (ctx, args) => {
    const { product } = await ownedProduct(ctx, args.productId)

    if (product.archivedAt !== undefined) {
      await ctx.db.patch(product._id, {
        // Absence is what a current product carries (S9): clearing the field, not writing a flag.
        archivedAt: undefined,
        active: false,
        updatedAt: Date.now(),
      })
    }
    return await savedCatalogue(ctx, product._id)
  },
})

/**
 * The one-off correction of data written before the rule (S9, L13): «mientras no haya un live no
 * puede haber un producto ofreciéndose» makes an active product of a shop with no live a row the
 * domain forbids.
 *
 * The row is corrected, not disguised: `list` and `catalogue` keep publishing what is stored, and
 * they would go on painting an offer nobody is watching if this only moved a reading. It is an
 * internal mutation with no arguments — no operator triggers it and no client can aim it — and it is
 * meant to run once after the deploy:
 *
 *   bunx convex run products:clearOffersWithoutLive
 *
 * It is idempotent: an offer already cleared is not active any more, so a second run clears nothing.
 * The answer counts what it corrected, in products and in shops, so a deploy can be verified from
 * its output rather than assumed.
 */
export const clearOffersWithoutLive = internalMutation({
  args: {},
  returns: v.object({ cleared: v.number(), shops: v.number() }),
  handler: async ctx => {
    let cleared = 0
    let shops = 0
    const now = Date.now()

    // Shops rather than a table scan with a filter: `by_shop_active` is indexed on the pair, and this
    // is the same index `activate` reads to enforce one offer per shop.
    for (const shop of await ctx.db.query('shops').collect()) {
      // A shop with no live has nothing that may be offered, so its offer — if it has one — is
      // exactly what this correction takes away. `clearOffer` is the same transition the endings
      // run, so the correction and the rule cannot drift into two shapes.
      if (await shopIsLive(ctx, shop._id)) continue
      const removed = await clearOffer(ctx, shop._id, now)
      cleared += removed
      if (removed > 0) shops += 1
    }

    return { cleared, shops }
  },
})
