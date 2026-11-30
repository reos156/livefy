import { ConvexError, v } from 'convex/values'
import { internalMutation } from './_generated/server'
import { counterFor, type LiveCounters } from './lib/liveIngest'
import { liveConnection } from './lib/liveConnection'
import { liveUser } from './lib/liveUser'

// T4b (issue #45): the persistence half of the reading. The producer is an action, and an action
// has no `ctx.db`, so everything it read off the socket arrives here in batches through
// `ctx.runMutation`. This file is deliberately not `"use node"`: it is a mutation and it runs in
// Convex's default runtime, which is the only place the database is reachable.
//
// Two invariants decide the shape:
//   - a reconnect replays frames, so a comment is inserted once per `(liveId, messageUuid)` and a
//     second copy is a counted no-op — never an error and never an overwrite (S3);
//   - `sequence` is the identity of an event, because the vendor's message id is not unique across
//     event types and the wire offers no other order.

// One normalized comment, exactly as `lib/liveIngest.ts` produced it. The shop and the
// transmission are not part of it: they are the batch's, so a comment cannot be filed under
// another live, and `direction` is the writer's because everything read here is inbound (S12).
const ingestComment = v.object({
  messageUuid: v.string(),
  tiktokMsgId: v.optional(v.string()),
  user: liveUser,
  text: v.string(),
  language: v.optional(v.string()),
  sentAt: v.number(),
  receivedAt: v.number(),
})

// One normalized event: the vendor's type as it arrived, the person when it named one, and the
// envelope untouched.
const ingestEvent = v.object({
  type: v.string(),
  tiktokMsgId: v.optional(v.string()),
  user: v.optional(liveUser),
  eventAt: v.number(),
  receivedAt: v.number(),
  payload: v.any(),
})

const failureShape = v.object({
  code: v.string(),
  meaning: v.string(),
  at: v.number(),
})

const viewersShape = v.object({
  viewerCount: v.number(),
  totalViewers: v.optional(v.number()),
})

const EMPTY_STATS: LiveCounters = { comments: 0, gifts: 0, likes: 0, members: 0, shares: 0 }

/** The five counters, added to what the transmission already holds. */
function addCounters(previous: LiveCounters | undefined, added: LiveCounters): LiveCounters {
  const base = previous ?? EMPTY_STATS
  return {
    comments: (base.comments ?? 0) + added.comments,
    gifts: (base.gifts ?? 0) + added.gifts,
    likes: (base.likes ?? 0) + added.likes,
    members: (base.members ?? 0) + added.members,
    shares: (base.shares ?? 0) + added.shares,
  }
}

/**
 * One batch of the reading, written as a unit: the comments, the events, the counters, and the
 * state of the transmission. A batch is what a flush hands over, so it is also the smallest thing
 * that can be retried when the write is rejected.
 */
export const ingestBatch = internalMutation({
  args: {
    shopId: v.id('shops'),
    liveId: v.id('lives'),
    status: liveConnection,
    // Where the caller believes the sequence starts. It is a floor rather than an order: a
    // rescheduled window continues with the same arguments, so it cannot know which sequence the
    // previous window ended on, and reusing a number would make the sequence stop being identity.
    sequenceStart: v.number(),
    comments: v.array(ingestComment),
    events: v.array(ingestEvent),
    viewers: v.optional(viewersShape),
    lastEventAt: v.optional(v.number()),
    endedAt: v.optional(v.number()),
    endReason: v.optional(v.string()),
    failure: v.optional(failureShape),
  },
  returns: v.object({
    insertedComments: v.number(),
    duplicateComments: v.number(),
    insertedEvents: v.number(),
    nextSequence: v.number(),
  }),
  handler: async (ctx, batch) => {
    const live = await ctx.db.get(batch.liveId)
    // A batch names the shop and the transmission it belongs to (S3); one that names a
    // transmission of another shop is not a case to guess at, and writing it would file one
    // shop's comments under another's.
    if (live === null || live.shopId !== batch.shopId) throw new ConvexError({ code: 'live-not-found' })

    let insertedComments = 0
    let duplicateComments = 0
    for (const comment of batch.comments) {
      // The vendor's `messageUuid` is not unique per comment: the real capture in
      // `fixtures/tiktools/session.json` carries 26 chats under 6 uuids, because the wire reuses
      // the uuid and tells the comments apart by when they were said. So the index gives the
      // candidates and the frame's own sentAt plus its text decide identity: a replayed frame
      // matches all three and is a no-op, while two different comments that happen to share a
      // uuid are both kept (S3 — a comment that was said is not dropped by a key collision).
      const candidates = await ctx.db
        .query('liveComments')
        .withIndex('by_message', q => q.eq('liveId', batch.liveId).eq('messageUuid', comment.messageUuid))
        .collect()
      const replayed = candidates.some(row => row.sentAt === comment.sentAt && row.comment === comment.text)
      if (replayed) {
        // A reconnect replays the frames already written: counted, not thrown, not overwritten.
        duplicateComments += 1
        continue
      }
      await ctx.db.insert('liveComments', {
        shopId: batch.shopId,
        liveId: batch.liveId,
        direction: 'in',
        messageUuid: comment.messageUuid,
        tiktokMsgId: comment.tiktokMsgId,
        user: comment.user,
        // The wire calls it `comment` and the normalizer calls it `text`: one column, named after
        // the vendor's field, holding the text as it was said.
        comment: comment.text,
        language: comment.language,
        sentAt: comment.sentAt,
        receivedAt: comment.receivedAt,
      })
      insertedComments += 1
    }

    const last = await ctx.db
      .query('liveEvents')
      .withIndex('by_live_sequence', q => q.eq('liveId', batch.liveId))
      .order('desc')
      .first()
    let sequence = Math.max(batch.sequenceStart, (last?.sequence ?? 0) + 1)

    for (const event of batch.events) {
      await ctx.db.insert('liveEvents', {
        shopId: batch.shopId,
        liveId: batch.liveId,
        sequence,
        ...event,
      })
      sequence += 1
    }

    // The counters are incremented by what this batch actually added. A duplicate comment is not a
    // comment that was said twice, so it does not move the counter (S5: the reading is what was
    // recorded, not what was received).
    const added: LiveCounters = { ...EMPTY_STATS, comments: insertedComments }
    for (const event of batch.events) {
      const counter = counterFor(event)
      if (counter !== null) added[counter] += 1
    }

    // Never clear a field the caller did not send: a batch that carries no `endedAt` says nothing
    // about the end of the transmission, and a batch that carries no viewers says nothing about
    // the audience. `status` and `stats` are always sent, so they are always written.
    await ctx.db.patch(batch.liveId, {
      status: batch.status,
      stats: addCounters(live.stats, added),
      ...(batch.lastEventAt === undefined ? {} : { lastEventAt: batch.lastEventAt }),
      ...(batch.viewers === undefined ? {} : { viewers: batch.viewers }),
      ...(batch.endedAt === undefined ? {} : { endedAt: batch.endedAt }),
      ...(batch.endReason === undefined ? {} : { endReason: batch.endReason }),
      ...(batch.failure === undefined ? {} : { failure: batch.failure }),
    })

    return { insertedComments, duplicateComments, insertedEvents: batch.events.length, nextSequence: sequence }
  },
})

/**
 * Why a read could not happen, recorded as a failure on the transmission and nothing else (S5):
 * "no se pudo leer" is a row here, while "no hay comentarios" is a healthy transmission with an
 * empty comment list. It is separate from `ingestBatch` because it carries no data at all.
 */
export const recordFailure = internalMutation({
  args: {
    liveId: v.id('lives'),
    status: liveConnection,
    code: v.string(),
    meaning: v.string(),
    at: v.number(),
  },
  returns: v.null(),
  handler: async (ctx, failure) => {
    const live = await ctx.db.get(failure.liveId)
    // A transmission that no longer exists has nothing to record against; failing the action for
    // it would turn a deleted row into a write error the producer has to rethrow.
    if (live === null) return null

    await ctx.db.patch(failure.liveId, {
      status: failure.status,
      failure: { code: failure.code, meaning: failure.meaning, at: failure.at },
    })
    return null
  },
})