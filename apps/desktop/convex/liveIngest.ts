import { makeFunctionReference } from 'convex/server'
import { ConvexError, v } from 'convex/values'
import { mutation } from './_generated/server'
import type { MutationCtx } from './_generated/server'
import type { Id } from './_generated/dataModel'
import { requireUser } from './lib/requireUser'
import { batchResultShape, ingestComment, ingestEvent, writeBatch } from './liveIngestWrites'

// T3 (issue #60): with the socket in Electron's main process, the renderer is what writes. The
// internal writer stays internal — it names a shop in its arguments, which is exactly what a
// client must never be able to name — so this module is the public door: the shop comes from the
// authenticated identity, the transmission is checked against that shop, and the write itself is
// `writeBatch` from `liveIngestWrites`, the same body the internal producer path runs.
//
// Two functions, and neither takes a shop, an owner or a channel:
//   `open`   creates (or reopens) the transmission of the caller's own channel and room.
//   `append` writes one batch of the reading into a transmission of the caller's own shop.
//   `finish` closes that transmission when the vendor says the live is over.
// Not one of them decides its shop from an argument, which is what keeps a renderer from reaching
// another shop's live.

// Cross-function calls use explicit references instead of `internal.liveIngestWrites.*` because
// `_generated/api.d.ts` only gains this module on a codegen/deploy run, and this change must not
// deploy. Opening is the one write this module does not own: `openTransmission` is the only
// definition of "a transmission is being read", and duplicating it here would be a second one.
const openTransmissionRef = makeFunctionReference<
  'mutation',
  { shopId: Id<'shops'>; channelHandle: string; roomId: string; now: number },
  Id<'lives'>
>('liveIngestWrites:openTransmission')

/**
 * The shop of the caller, or the refusal the other identity-derived functions already use. One
 * owner per shop; reading it here and not from an argument is what makes every function below
 * incapable of touching another shop's rows.
 */
async function shopOf(ctx: MutationCtx) {
  const ownerId = await requireUser(ctx)
  const shop = await ctx.db
    .query('shops')
    .withIndex('by_owner', q => q.eq('ownerId', ownerId))
    .first()
  // No shop, no transmission: there is nothing of this caller's to open or to write to.
  if (shop === null) throw new ConvexError({ code: 'shop-not-found' })
  return shop
}

/**
 * Opens the transmission the main process will read (S3, S5). The room is the one the vendor named
 * for the shop's channel, so it is the one thing the caller may state; the channel is read from the
 * shop row and never accepted, because a channel from a client is a channel to somebody else's live.
 *
 * It answers the transmission's id, and it is idempotent for the same room — reopening is what
 * `openTransmission` already does, so a remounted renderer continues the same live instead of
 * starting a second one.
 */
export const open = mutation({
  args: { roomId: v.string() },
  returns: v.id('lives'),
  handler: async (ctx, opened) => {
    const shop = await shopOf(ctx)
    const channelHandle = shop.tiktokBotHandle
    // The same refusal `checkStatus` makes: there is no channel to read.
    if (channelHandle === undefined) throw new ConvexError({ code: 'shop-channel-missing' })

    return await ctx.runMutation(openTransmissionRef, {
      shopId: shop._id,
      channelHandle,
      roomId: opened.roomId,
      now: Date.now(),
    })
  },
})

/**
 * Writes one batch of the reading into a transmission of the caller's own shop.
 *
 * A batch names the shop and the transmission it belongs to (S3); here the shop cannot be named by
 * the caller at all, so a transmission of another shop is refused as `live-not-found` instead of
 * being written to. Everything else about the write — the comment de-duplication, the sequence
 * floor, the counters, the audience from the reading, and a terminal status winning over a running
 * one — is `writeBatch`, the single definition both this path and the internal producer path run.
 *
 * `n` is the outbox's batch ordinal: it is the only order the client can state, and it travels as
 * the sequence floor. It stays a floor — the writer continues past whatever this transmission
 * already stored, so a replayed or retried batch can never reuse a number.
 */
export const append = mutation({
  args: {
    liveId: v.id('lives'),
    n: v.number(),
    comments: v.array(ingestComment),
    events: v.array(ingestEvent),
  },
  returns: batchResultShape,
  handler: async (ctx, batch) => {
    const shop = await shopOf(ctx)

    const live = await ctx.db.get(batch.liveId)
    // A transmission of another shop is not a case to guess at: writing it would file one shop's
    // comments under another's, which is the isolation this whole path exists to keep.
    if (live === null || live.shopId !== shop._id) throw new ConvexError({ code: 'live-not-found' })

    return await writeBatch(ctx, {
      shopId: shop._id,
      liveId: batch.liveId,
      // A batch that arrived is a socket that delivered: the reading is connected while its frames
      // are being written. The end of the reading is not this path's to write — it arrives through
      // `finish`, once main says the vendor announced it — and a terminal status already stored
      // wins anyway.
      status: 'connected',
      sequenceStart: batch.n,
      comments: batch.comments,
      events: batch.events,
    })
  },
})

/**
 * Says the live is over (B, issue #60). The reader in Electron's main process hears the vendor
 * announce the end of the stream inside the stream, and the renderer says it here — this is the one
 * place a transmission is closed by the live ending rather than by a person or a failure.
 *
 * It takes the transmission and nothing else: the shop is the caller's, so another shop's live is
 * refused as `live-not-found` instead of being closed by somebody who cannot read it. What it
 * writes is the three fields the end of a live is, and nothing besides — not a statistic, not a
 * status of its own, not a failure, because nothing failed: the vendor finished broadcasting.
 */
export const finish = mutation({
  args: { liveId: v.id('lives') },
  returns: v.null(),
  handler: async (ctx, over) => {
    const shop = await shopOf(ctx)

    const live = await ctx.db.get(over.liveId)
    // The same isolation `append` keeps: a transmission of another shop is not this caller's to
    // close, and closing it would end a reading somebody else is watching.
    if (live === null || live.shopId !== shop._id) throw new ConvexError({ code: 'live-not-found' })

    await ctx.db.patch(over.liveId, { status: 'ended', endedAt: Date.now(), endReason: 'STREAM_END' })
    return null
  },
})