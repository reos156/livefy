import { makeFunctionReference } from 'convex/server'
import { ConvexError, v } from 'convex/values'
import { action, internalQuery, mutation } from './_generated/server'
import type { Id } from './_generated/dataModel'
import { requireUser } from './lib/requireUser'
import { liveConnection, type LiveConnectionState } from './lib/liveConnection'
import { checkLive, mintSocketTicket, resolveLiveRoom, username } from './lib/tiktools'
import type { TikToolsTransport } from './lib/tiktools'

// T9 (issue #49): before the panel mounts TikTok's page it asks whether the shop's account is
// broadcasting, because the page of an account that is not on air is «El LIVE finalizó» plus
// other shops' suggested lives. The question belongs to the server: the TikTools key is a
// deployment secret, and the answer is only meaningful for the channel the shop stores (S1, S7).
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

// The two internal half-lives of a retry (T2, issue #58): reopening the transmission that failed,
// and the producer window that reads it again. Explicit references for the same reason as above —
// `_generated/api.d.ts` only gains them on a codegen/deploy run, and this change must not deploy.
const openTransmissionRef = makeFunctionReference<
  'mutation',
  { shopId: Id<'shops'>; channelHandle: string; roomId: string; now: number },
  Id<'lives'>
>('liveIngestWrites:openTransmission')

const runSessionRef = makeFunctionReference<
  'action',
  { shopId: Id<'shops'>; liveId: Id<'lives'>; channelHandle: string },
  null
>('liveProducer:runSession')

// The question a start must ask before it schedules anything (issue #58 amendment): is a reading
// already in flight for the newest transmission of this shop? Two panel mounts would otherwise
// schedule two chains of windows reading the same live, which is two sockets and every comment
// stored twice.

// The read an action cannot do itself: it answers the newest transmission and whether that one is
// still being read. Same explicit reference as above, for the same reason: no codegen or deploy in
// this change.
const newestTransmissionRef = makeFunctionReference<
  'query',
  { shopId: Id<'shops'> },
  { liveId: Id<'lives'>; status: LiveConnectionState; roomId: string } | null
>('lives:newestTransmission')

// Closing a transmission that belongs to a live nobody is watching any more. It is not a failure
// and not a stop by the operator, so it is neither of the two existing endings.
const supersedeRef = makeFunctionReference<'mutation', { liveId: Id<'lives'>; at: number }, null>(
  'liveIngestWrites:supersedeReading',
)

// The closing half of the same idea: the operator's stop, written by the writer that owns it.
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
 * Reads the transmission that failed again (T2, issue #58, S4). The rail's failure state carries a
 * «Reintentar» button, and a button that does nothing is worse than no button.
 *
 * It retries the transmission that already exists and reuses the room it already knows: starting a
 * reading for a shop that never had one would mean choosing a room, and choosing one is guessing.
 * That case — a shop that never read anything — stays out of this scope and is refused as
 * `no-transmission` instead.
 *
 * Like `checkStatus`, it takes no arguments: the shop, the channel and the transmission all come
 * from the authenticated identity and the stored rows, so a client cannot retry somebody else's
 * live.
 */
export const restartReading = mutation({
  args: {},
  returns: v.null(),
  handler: async ctx => {
    const ownerId = await requireUser(ctx)

    const shop = await ctx.db
      .query('shops')
      .withIndex('by_owner', q => q.eq('ownerId', ownerId))
      .first()
    // Both refusals are decided before anything is written, and they are the same codes
    // `checkStatus` throws: there is no shop to read, or no channel to read it with.
    if (shop === null) throw new ConvexError({ code: 'shop-not-found' })
    const channelHandle = shop.tiktokBotHandle
    if (channelHandle === undefined) throw new ConvexError({ code: 'shop-channel-missing' })

    const live = await ctx.db
      .query('lives')
      .withIndex('by_shop_started', q => q.eq('shopId', shop._id))
      .order('desc')
      .first()
    // Nothing to retry, and no room to retry it in.
    if (live === null) throw new ConvexError({ code: 'no-transmission' })

    // Reopening is what `openTransmission` already does, and doing it any other way here would be a
    // second definition of "a transmission is being read": it clears the end and the failure, sets
    // `reconnecting` and keeps what was recorded. Its own answer is the row to read, so a retry can
    // never hand the producer a transmission other than the one that was reopened.
    const liveId = await ctx.runMutation(openTransmissionRef, {
      shopId: shop._id,
      channelHandle,
      roomId: live.roomId,
      now: Date.now(),
    })

    // `runAfter(0)`: as soon as this mutation commits, so the rail's button answers with a reading
    // already on its way instead of a wait the operator has to repeat.
    await ctx.scheduler.runAfter(0, runSessionRef, { shopId: shop._id, liveId, channelHandle })
    return null
  },
})

/**
 * The newest transmission of a shop, as its id, so an action can ask about it. A query because an
 * action cannot read the database itself, and internal because no client has any business asking
 * about a shop other than its own: the shop id here comes from the identity's own row.
 */
export const newestTransmission = internalQuery({
  args: { shopId: v.id('shops') },
  // The status travels with the id because "a reading is already running" is a question about that
  // status, and the caller is an action that cannot read the row itself.
  returns: v.union(v.null(), v.object({ liveId: v.id('lives'), status: liveConnection, roomId: v.string() })),
  handler: async (ctx, asked) => {
    // The same read `restartReading` makes, so both actions answer about the same row.
    const live = await ctx.db
      .query('lives')
      .withIndex('by_shop_started', q => q.eq('shopId', asked.shopId))
      .order('desc')
      .first()
    return live === null ? null : { liveId: live._id, status: live.status, roomId: live.roomId }
  },
})

/**
 * Starts reading the live the panel is showing (issue #58 amendment). Before this action the
 * reading was started by a command whose handle was chosen outside the app, so the rail showed the
 * comments of a channel nobody was watching; here the channel is the shop's stored one and the room
 * is the vendor's answer about it.
 *
 * It takes no arguments: the shop, its channel and the room all come from the authenticated
 * identity and the stored rows, so there is no value a client could send to read another channel.
 * Nothing is created when the channel is not on air — the operator sees «no hay live», which is the
 * truth, instead of a stale transmission of another channel.
 */
export const startReading = action({
  args: {},
  returns: v.object({ started: v.boolean(), reason: v.optional(v.string()) }),
  handler: async ctx => {
    const ownerId = await requireUser(ctx)

    // The same lookup `checkStatus` makes: one owner per shop, and the channel read from that row.
    const shop = await ctx.runQuery(shopForOwnerRef, { ownerId })
    if (shop === null) throw new ConvexError({ code: 'shop-not-found' })
    if (shop.handle === null) throw new ConvexError({ code: 'shop-channel-missing' })
    // Narrowed once, so nothing below can read the channel from anywhere but the shop's row.
    const channelHandle = shop.handle

    // The key is read here, used once and never returned, logged or persisted.
    const room = await resolveLiveRoom({
      key: process.env.TIKTOOLS_API_KEY,
      handle: channelHandle,
      fetchImpl: liveTransport,
    })

    // Whatever is still marked as being read belongs to some earlier live, and the shop's channel
    // has nothing on the air now: close it, so its window chain stops asking a room that no longer
    // broadcasts and the rail can say there is no live instead of showing the old one.
    const newest = await ctx.runQuery(newestTransmissionRef, { shopId: shop.shopId })
    const inFlight = newest !== null && (newest.status === 'connected' || newest.status === 'reconnecting')

    if (room.state === 'offline') {
      if (inFlight) await ctx.runMutation(supersedeRef, { liveId: newest.liveId, at: Date.now() })
      return { started: false, reason: 'offline' }
    }
    // An answer this build cannot read: nothing to start, and nothing to close either, because
    // "could not ask" says nothing about the live that may still be running.
    if (room.state !== 'live') return { started: false, reason: 'unknown' }

    // Only the same room can already be reading. Status alone was not enough and that was the bug:
    // a transmission of a *previous* live, stuck in `connected`, answered «already reading» for
    // every future one, so the rail showed an old channel's comments forever.
    if (inFlight && newest.roomId === room.roomId) return { started: false, reason: 'already-reading' }
    // A different room is a different live: close the one that is stale and read the new one.
    if (inFlight) await ctx.runMutation(supersedeRef, { liveId: newest.liveId, at: Date.now() })

    // The birth of the transmission is `openTransmission`, which is also what reopens one: doing it
    // any other way here would be a second definition of "a transmission is being read".
    const liveId = await ctx.runMutation(openTransmissionRef, {
      shopId: shop.shopId,
      channelHandle,
      roomId: room.roomId,
      now: Date.now(),
    })

    // `runAfter(0)`: as soon as this action has the transmission, so the panel reads a live that is
    // already on its way instead of waiting for a second trigger.
    await ctx.scheduler.runAfter(0, runSessionRef, { shopId: shop.shopId, liveId, channelHandle })
    return { started: true }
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
