import { ConvexError, v } from 'convex/values'
import { mutation, query } from './_generated/server'
import type { QueryCtx } from './_generated/server'
import type { Id } from './_generated/dataModel'
import {
  newOverlayToken,
  overlayAnchor,
  shopOverlayAnchor,
  unknownOverlayToken,
} from './lib/overlay'
import { currentLive, shopOf } from './lib/products'

// O1 (issue #98), T1: the backend of the overlay the streamer's encoder composes over the video.
// The page lives in its own origin and its own CSP (S6), outside the app that writes, which is why
// the only thing it can do is read: this module answers one question — «what is this shop offering
// right now, and where does the piece sit?» — to whoever presents the shop's token, and hands that
// token to the shop's owner and nobody else.
//
// Three functions:
//   `current`      the public, token-gated read the overlay page makes: the offered product and the
//                  shop's anchor (S1, S2, S4, S7).
//   `token`        the shop's overlay token, issued on first read and returned unchanged after, so
//                  the owner copies one URL (S1).
//   `rotateToken`  a fresh token, which is how the previous URL is taken out of circulation (S1).
// And the authenticated pair the configuration screen edits the anchor with (T2): `anchor` reads the
// shop's current position and `setAnchor` writes a new one, both only ever for the caller's own shop.
//
// The offer is not a second definition: it is the product row the catalogue's `active` flag marks
// (S6 of the catalogue) read only while `currentLive` says the shop is broadcasting, which is the
// same pair `products:activate` enforces and the same ending that clears it (S4, S9 of the
// catalogue). The overlay and the panel therefore cannot disagree about what is being offered.

/**
 * The published product (S2): the three facts the piece draws — the name as context, the price in
 * minor units, and the currency to format it with — and nothing else. The description, the row id,
 * the stock and the archive mark stay inside: the overlay is watched by the live's audience, not by
 * the operator, and a wider shape would publish a catalogue through a capability that only proves
 * the token.
 */
export const overlayProduct = v.object({
  name: v.string(),
  priceMinor: v.number(),
  currency: v.string(),
})

/**
 * The answer of the public read: the shop's anchor and the offer, or `null` when the shop is
 * offering nothing. `null` is the product alone — the anchor is a setting, not an offer, so it is
 * answered even when there is nothing to draw (S2: the page draws nothing at all).
 */
export const overlayView = v.object({
  anchor: overlayAnchor,
  product: v.union(overlayProduct, v.null()),
})

/** The token as the owner reads it. Nothing about the shop travels with it but the capability. */
const issuedToken = v.object({ token: v.string() })

/**
 * The anchor as the owner's screen reads it: the one closed value and nothing else. The public read
 * answers it beside the offer, because the page needs to draw — this one answers only the setting, so
 * the configuration screen never has a product to ignore.
 */
const anchorView = v.object({ anchor: overlayAnchor })

/** The offered product of the shop, or `null` — resolved for the shop the token proved, never from an argument. */
async function offeredProduct(
  ctx: QueryCtx,
  shopId: Id<'shops'>,
): Promise<{ name: string; priceMinor: number; currency: string } | null> {
  // S4: no live, no offer. `currentLive` is the catalogue's own reading of «being broadcast» — the
  // newest transmission is `connected`, the one state `lib/liveConnection` calls reading — so a live
  // that ended, one that is only reconnecting and a shop that never broadcast all answer null here,
  // exactly as they do on the panel. A row that still carries the flag with no live behind it is
  // stale data the live gate refuses instead of publishing it.
  if ((await currentLive(ctx, shopId)) === null) return null

  const product = await ctx.db
    .query('products')
    .withIndex('by_shop_active', q => q.eq('shopId', shopId).eq('active', true))
    .first()
  if (product === null) return null
  return { name: product.name, priceMinor: product.priceMinor, currency: product.currency }
}

/**
 * What the overlay page reads, and the only function here that needs no identity (S1, S2, S4, S7):
 * the token is the whole credential, because the page runs outside the app and outside the session.
 *
 * A missing, blank or unknown token is refused with `overlay-token-unknown` before anything is read,
 * so a caller who guesses gets a code and never data, and cannot tell a rotated token from one that
 * never existed. The comparison is exact: the token is minted here, in hex, and nothing normalises a
 * value only the owner holds — the trim is only there because a pasted URL can carry a space.
 */
export const current = query({
  args: { token: v.optional(v.string()) },
  returns: overlayView,
  handler: async (ctx, args) => {
    const token = args.token?.trim() ?? ''
    if (token.length === 0) unknownOverlayToken()

    const shop = await ctx.db
      .query('shops')
      .withIndex('by_overlay_token', q => q.eq('overlayToken', token))
      .first()
    if (shop === null) unknownOverlayToken()

    return { anchor: shopOverlayAnchor(shop), product: await offeredProduct(ctx, shop._id) }
  },
})

/**
 * The shop's overlay token, as the owner reads it (S1). It is issued on first use — the first time
 * the configuration screen asks is the first time the shop has a URL to copy — and every later read
 * answers the same value instead of minting a second one: the owner copies one URL, and a read that
 * replaced it would silently break the source the encoder is already composing.
 *
 * It is a mutation and not a query because a read that issues a token writes the shop; the owner is
 * resolved from the authenticated identity (`shopOf`), so no client names the shop it reads or
 * rotates.
 */
export const token = mutation({
  args: {},
  returns: issuedToken,
  handler: async ctx => {
    const shop = await shopOf(ctx)
    // Already issued, and the empty string is not a token: only a stored capability is returned.
    if (shop.overlayToken !== undefined && shop.overlayToken.length > 0) return { token: shop.overlayToken }

    const issued = newOverlayToken()
    await ctx.db.patch(shop._id, { overlayToken: issued })
    return { token: issued }
  },
})

/**
 * Replaces the shop's token (S1): the previous URL stops answering, which is the only way to take a
 * copy out of circulation — the page has no session to revoke, the token is the session. The shop is
 * the caller's own (`shopOf`), so this can only rotate the owner's capability.
 */
export const rotateToken = mutation({
  args: {},
  returns: issuedToken,
  handler: async ctx => {
    const shop = await shopOf(ctx)
    const issued = newOverlayToken()
    await ctx.db.patch(shop._id, { overlayToken: issued })
    return { token: issued }
  },
})

/**
 * The anchor the shop currently declares, as the configuration screen reads it (S7, T2). A shop that
 * never declared one answers «al pie» without being written (`shopOverlayAnchor`), which is the same
 * value the public read would draw: the screen and the overlay cannot disagree about the default.
 *
 * It is a query and not a field of `shops:current` on purpose — that view is the shop form's contract,
 * and the position is its own setting with its own write.
 */
export const anchor = query({
  args: {},
  returns: anchorView,
  handler: async ctx => ({ anchor: shopOverlayAnchor(await shopOf(ctx)) }),
})

/**
 * Persists the anchor the owner chose (S7, T2). The four values are the union the schema stores and
 * the public read publishes, so a fifth position is refused before anything is written, and the shop
 * is resolved from the authenticated identity (`shopOf`): no client names the shop it configures, so
 * one operator can never move another shop's overlay.
 *
 * It answers what was stored, read back from the row, instead of echoing the argument: the screen can
 * paint the value the database holds rather than the one it just sent.
 */
export const setAnchor = mutation({
  args: { anchor: overlayAnchor },
  returns: anchorView,
  handler: async (ctx, args) => {
    const shop = await shopOf(ctx)
    // The setting is not a re-save of the shop: only the anchor and the moment it changed are written.
    await ctx.db.patch(shop._id, { overlayAnchor: args.anchor, updatedAt: Date.now() })
    const saved = await ctx.db.get(shop._id)
    if (saved === null) throw new ConvexError({ code: 'shop-not-found', field: 'shopId' })
    return { anchor: shopOverlayAnchor(saved) }
  },
})