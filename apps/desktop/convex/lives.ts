import { makeFunctionReference } from 'convex/server'
import { ConvexError, v } from 'convex/values'
import { action, internalQuery, mutation } from './_generated/server'
import type { Id } from './_generated/dataModel'
import { requireUser } from './lib/requireUser'
import { liveConnection, type LiveConnectionState } from './lib/liveConnection'
import { checkLive, mintSocketTicket, username } from './lib/tiktools'
import type { TikToolsTransport } from './lib/tiktools'

// T9 (issue #49): before the panel mounts TikTok's page it asks whether the shop's account is
// broadcasting, because the page of an account that is not on air is «El LIVE finalizó» plus
// other shops' suggested lives. The question belongs to the server: the TikTools key is a
// deployment secret, and the answer is only meaningful for the channel the shop stores (S1, S7).
//
// Nothing here starts a reading any more (issue #60): the socket lives in Electron's main process,
// so the actions that scheduled the Convex producer went with it. What is left is the question
// before the viewer, the ticket the main process reads with, and the stop the power control makes.
//
// The caller, the shop and the channel all come from the authenticated identity and the stored
// shop, so there is no argument a client could use to ask about another account. The decision
// itself lives in `lib/tiktools.ts`, which touches no database and no environment.
//
// Cross-function calls use explicit references instead of `internal.tiktok.*` because
// `_generated/api.d.ts` only gains `lives` on a codegen/deploy run, and this change must not
// deploy. `tiktok:shopForOwner` is the deployed lookup the other actions already use: one owner
// per shop, and the channel read from that row and never from the caller.
const shopForOwnerRef = makeFunctionReference<
  'query',
  { ownerId: string },
  { shopId: Id<'shops'>; handle: string | null } | null
>('tiktok:shopForOwner')

// The only seam to the network. A deployment hands in `fetch`; the tests stub it, which is what
// keeps every case here deterministic and offline.
const liveTransport: TikToolsTransport = (url, init) => globalThis.fetch(url, init)

// The operator's stop, written by the writer that owns it. Explicit reference for the same reason as
// above — `_generated/api.d.ts` only gains it on a codegen/deploy run, and this change must not
// deploy.
const stopReadingRef = makeFunctionReference<'mutation', { liveId: Id<'lives'>; at: number }, null>(
  'liveIngestWrites:stopReading',
)

// The closed answer the panel receives. `unknown` carries why we could not ask, so the screen can
// say that without blaming the shop and open the viewer as it always did.
const statusView = v.union(
  v.object({ state: v.literal('live') }),
  v.object({ state: v.literal('offline') }),
  v.object({
    state: v.literal('unknown'),
    reason: v.union(v.literal('not-configured'), v.literal('unauthorized'), v.literal('failed')),
  }),
)

/**
 * Whether the calling shop's account is broadcasting right now. A shop that cannot be found or
 * that declares no channel is refused the same way the other actions refuse it: there is no
 * channel to ask about, and inventing one would open somebody else's live.
 */
export const checkStatus = action({
  args: {},
  returns: statusView,
  handler: async ctx => {
    const ownerId = await requireUser(ctx)

    const shop = await ctx.runQuery(shopForOwnerRef, { ownerId })
    if (shop === null) throw new ConvexError({ code: 'shop-not-found' })
    if (shop.handle === null) throw new ConvexError({ code: 'shop-channel-missing' })

    // The key is read here, used once and never returned, logged or persisted: everything the
    // renderer learns from this action is the closed state above.
    return await checkLive({
      key: process.env.TIKTOOLS_API_KEY,
      handle: shop.handle,
      fetchImpl: liveTransport,
    })
  },
})

/**
 * How long the ticket the main process holds is good for (T1, issue #60). It is the vendor's own
 * default, and the main process is expected to reconnect with a fresh one before it expires: the
 * socket has no way to renew itself, so the lifetime is the reconnect interval.
 */
export const TICKET_SECONDS = 3600

// The ticket the socket needs, as the main process receives it: the channel the token is scoped to,
// the token itself, and when the deployment expects it to be useless.
const ticketView = v.object({ uniqueId: v.string(), token: v.string(), expiresAt: v.number() })

/**
 * Mints the ticket Electron's main process opens the socket with (T1, issue #60). The socket moved
 * there to spend one vendor connection per live instead of sixty, and the reason the ticket exists
 * is that the alternative — handing the renderer the master key — is not one: the key stays in the
 * deployment.
 *
 * Takes no arguments, like every other public function here: the shop and the channel come from the
 * authenticated identity and the stored row, so no client can mint a ticket for somebody else's
 * channel. The token is returned to this caller and reached from nowhere else: it is never logged,
 * never stored, never scheduled and never carried by an error.
 */
export const mintTicket = action({
  args: {},
  returns: ticketView,
  handler: async ctx => {
    const ownerId = await requireUser(ctx)

    // The same lookup and the same refusals `checkStatus` makes: there is no shop to read, or no
    // channel to read it with.
    const shop = await ctx.runQuery(shopForOwnerRef, { ownerId })
    if (shop === null) throw new ConvexError({ code: 'shop-not-found' })
    if (shop.handle === null) throw new ConvexError({ code: 'shop-channel-missing' })

    // The key is read here and only here. Everything the vendor answers travels back as the scoped
    // token or as one closed code.
    const ticket = await mintSocketTicket({
      key: process.env.TIKTOOLS_API_KEY,
      handle: shop.handle,
      expireAfter: TICKET_SECONDS,
      fetchImpl: liveTransport,
    })

    // A refusal is a closed code and nothing else (S5): an answer with a token but no lifetime, or
    // a lifetime but no token, would be a socket the main process cannot reconnect against.
    if (ticket.state !== 'minted') throw new ConvexError({ code: 'ticket-unavailable' })

    // The bare username is the one the ticket was minted for, so the socket URL and the token's
    // `allowed_creators` cannot disagree.
    return { uniqueId: username(shop.handle), token: ticket.token, expiresAt: ticket.expiresAt }
  },
})

/**
 * The newest transmission of a shop, as its id, so an action can ask about it. A query because an
 * action cannot read the database itself, and internal because no client has any business asking
 * about a shop other than its own: the shop id here comes from the identity's own row.
 *
 * Nothing calls it since the producer left Convex (issue #60): it is the read a liveness check would
 * need to tell a live being read from one nobody is watching, kept beside `resolveLiveRoom` for the
 * same reason — a tested capability, not a reading of its own.
 */
export const newestTransmission = internalQuery({
  args: { shopId: v.id('shops') },
  // The status travels with the id because "a reading is already running" is a question about that
  // status, and the caller is an action that cannot read the row itself.
  returns: v.union(v.null(), v.object({ liveId: v.id('lives'), status: liveConnection, roomId: v.string() })),
  handler: async (ctx, asked) => {
    const live = await ctx.db
      .query('lives')
      .withIndex('by_shop_started', q => q.eq('shopId', asked.shopId))
      .order('desc')
      .first()
    return live === null ? null : { liveId: live._id, status: live.status, roomId: live.roomId }
  },
})

/**
 * Stops reading the transmission this shop is reading (issue #59). The operator closes the live
 * surface and the capture has to close with it: the rail's job is what the operator is watching, and
 * nobody is watching a closed viewer.
 *
 * Takes no arguments, like every other public function here: the shop comes from the identity and the
 * transmission from that shop's own rows.
 */
export const stopReading = mutation({
  args: {},
  returns: v.object({ stopped: v.boolean() }),
  handler: async ctx => {
    const ownerId = await requireUser(ctx)
    const shop = await ctx.db
      .query('shops')
      .withIndex('by_owner', q => q.eq('ownerId', ownerId))
      .first()
    if (shop === null) throw new ConvexError({ code: 'shop-not-found' })

    const live = await ctx.db
      .query('lives')
      .withIndex('by_shop_started', q => q.eq('shopId', shop._id))
      .order('desc')
      .first()
    // Nothing was being read: a shop that never had a transmission has nothing to stop, and that is
    // an answer, not a refusal — the button worked, there was simply nothing under it.
    if (live === null) return { stopped: false }

    await ctx.runMutation(stopReadingRef, { liveId: live._id, at: Date.now() })
    return { stopped: true }
  },
})
