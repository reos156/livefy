import { ConvexError, v } from 'convex/values'
import type { Infer, ObjectType } from 'convex/values'
import { internalMutation, internalQuery } from './_generated/server'
import type { MutationCtx } from './_generated/server'
import { counterFor, type LiveCounters } from './lib/liveIngest'
import { isOver, isReading as readingState, liveConnection, type LiveConnectionState } from './lib/liveConnection'
import { liveUser } from './lib/liveUser'
import { adoptPreparedLineup, clearLineup, clearOffer, preparedLineupOf } from './lib/products'
import { scheduleArchive } from './archiveSchedule'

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

// G1 (issue #84), S3: the code the birth of a transmission is refused with while the live's list is
// empty. It is spelled here, where the rule is enforced, and `src/lib/product-api.ts` translates it
// into the one sentence the operator reads.
const LIVE_WITHOUT_PRODUCTS_CODE = 'live-without-products'

// One normalized comment, exactly as `lib/liveIngest.ts` produced it. The shop and the
// transmission are not part of it: they are the batch's, so a comment cannot be filed under
// another live, and `direction` is the writer's because everything read here is inbound (S12).
//
// Exported because the public writer validates the very same shape: one definition of a comment on
// its way to the database, not one per entry point.
export const ingestComment = v.object({
  messageUuid: v.string(),
  tiktokMsgId: v.optional(v.string()),
  user: liveUser,
  text: v.string(),
  language: v.optional(v.string()),
  sentAt: v.number(),
  receivedAt: v.number(),
})

// One normalized event: the vendor's type as it arrived, the person when it named one, and the
// frame it carried. Exported for the same reason as the comment shape above.
//
// What the frame keeps is decided at the write, not by the producer: the row stores what is read
// (`trimPayload`), so a type that gains a reader later gains it here and nowhere else.
export const ingestEvent = v.object({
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

type FailureRow = Infer<typeof failureShape>
type ViewersRow = Infer<typeof viewersShape>

type Viewers = { viewerCount: number; totalViewers?: number }

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// S1-S3 (issue #103): what one stored frame is allowed to keep. Measured on the fixture deployment
// (L2), most of a row was what nothing reads — `data.extras`, the vendor's opaque protobuf, 4.181 B
// of a 5.990 B `member` row, and `data.user`, a second copy of the `user` column the row already
// carries (817 B on a like). That is why the trim is per type: the two types the rail draws need
// less than the frame said, and an unmodelled type keeps every named field it came with — keeping
// an unmodelled row readable is the whole reason `payload` is unmodelled.
const GIFT_FIELDS = [
  'giftName',
  'diamondCount',
  'repeatCount',
  'combo',
  'createTime',
  // The two ids a gift keeps for reconciliation: `giftId` names the catalogue item and
  // `transactionId` is the vendor's key for the transaction. Gifts are money, and without these two
  // the row could never be matched against TikTok or against a payment later.
  'giftId',
  'transactionId',
] as const
const LIKE_FIELDS = ['likeCount', 'totalLikes'] as const

/** The fields of a `data` object a type keeps, when the type keeps a closed list of them. */
function onlyFields(data: Record<string, unknown>, fields: readonly string[]): Record<string, unknown> {
  const kept: Record<string, unknown> = {}
  for (const field of fields) {
    // Absent stays absent: a zero written here would be a count the vendor never reported.
    if (data[field] !== undefined) kept[field] = data[field]
  }
  return kept
}

/**
 * The fields of a ranked viewer that survive the write: who it was and how much, never a picture.
 * `secUid` is here because it is the stable handle an API can be asked about later, unlike the
 * avatar urls, which are signed and expire.
 */
const TOP_VIEWER_FIELDS = ['id', 'uniqueId', 'nickname', 'enigmaInfo', 'secUid'] as const

/**
 * The room's ranking as it is worth keeping (V5, issue #112): `rank`, `score` and a slimmer user.
 *
 * Each entry carries `avatarUrl` and `profilePictureUrl` as the **same** signed URL with an
 * `x-expires` two days out — 550 B of the ~807 B an entry weighs, and worthless the moment the row
 * is historical. Measured on 400 real rows: 4.448 B per row before, 1.459 B after.
 *
 * A value that is not a list is returned untouched, and an entry that is not an object with a user
 * object is left as it came: the trim never invents a shape the vendor did not send.
 */
function trimTopViewers(value: unknown): unknown {
  if (!Array.isArray(value)) return value
  return value.map(entry => {
    if (!isObject(entry) || !isObject(entry.user)) return entry
    return { ...entry, user: onlyFields(entry.user, TOP_VIEWER_FIELDS) }
  })
}

/**
 * The frame as it is stored: the frame as it arrived, minus what nothing reads, with the two types
 * the rail draws cut down to the facts they are drawn from (S2, S3) and every other type keeping
 * its named fields exactly as they came (S1).
 *
 * V5 (issue #112) adds one case to that default: a `roomUserSeq` keeps its named fields, but its
 * ranking loses the two avatar urls. Only that type carries `topViewers` today, and a type that
 * gains one later gains it here.
 *
 * A payload that is not an object with an object `data` is returned untouched. `payload` is `v.any()`
 * and the capture holds envelopes that carry no `data` at all (`roomInfo`), so the trim cannot assume
 * the shape it was promised — trimming one would destroy everything it said.
 */
function trimPayload(type: string, payload: unknown): unknown {
  if (!isObject(payload) || !isObject(payload.data)) return payload
  const source = payload.data
  let data: Record<string, unknown>
  if (type === 'gift') data = onlyFields(source, GIFT_FIELDS)
  else if (type === 'like') data = onlyFields(source, LIKE_FIELDS)
  else {
    data = Object.fromEntries(
      Object.entries(source).filter(([field]) => field !== 'user' && field !== 'extras'),
    )
    if (type === 'roomUserSeq' && data.topViewers !== undefined) {
      data.topViewers = trimTopViewers(data.topViewers)
    }
  }
  // `event` is the vendor's own name for the frame and is kept whenever it is there; a payload that
  // carried none gets none invented for it.
  return payload.event === undefined ? { data } : { event: payload.event, data }
}

/**
 * The audience as the reading observed it (T4c): the last `roomUserSeq` of a batch, read from the
 * frame's own `payload.data`. The count is only ever what the vendor reported — a frame without a
 * finite `viewerCount` says nothing, and `null` is returned rather than a guess.
 */
function viewersFrom(events: readonly { type: string; payload: unknown }[]): Viewers | null {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (event.type !== 'roomUserSeq') continue
    const payload = event.payload
    if (!isObject(payload) || !isObject(payload.data)) return null
    const { viewerCount, totalViewers } = payload.data
    // Not `typeof === 'number'`: `NaN` and `Infinity` pass that check and would be stored as a
    // count a dashboard would render as a number the live never had.
    if (typeof viewerCount !== 'number' || !Number.isFinite(viewerCount)) return null
    return typeof totalViewers === 'number' && Number.isFinite(totalViewers)
      ? { viewerCount, totalViewers }
      : { viewerCount }
  }
  return null
}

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
 * The argument shape of one batch, exported so both writers validate exactly the same thing: the
 * producer's internal path and the renderer's public one cannot drift into two batch shapes.
 */
export const batchShape = {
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
}

/** The answer one batch gives: what it inserted, what it recognised as a replay, and where the
 * next sequence starts. */
export const batchResultShape = v.object({
  insertedComments: v.number(),
  duplicateComments: v.number(),
  insertedEvents: v.number(),
  nextSequence: v.number(),
})

export type Batch = ObjectType<typeof batchShape>
export type BatchResult = Infer<typeof batchResultShape>

/**
 * One batch of the reading, written as a unit: the comments, the events, the counters, and the
 * state of the transmission. A batch is what a flush hands over, so it is also the smallest thing
 * that can be retried when the write is rejected.
 *
 * Exported because there is one definition of the batch semantics — the de-duplication, the
 * sequence floor, the counters, and a terminal status winning over a running one — and the public
 * writer (`liveIngest:append`) calls this same function instead of restating them. A second copy
 * of that body would be a second set of rules, and the two would part ways silently.
 */
export async function writeBatch(ctx: MutationCtx, batch: Batch): Promise<BatchResult> {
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
      // S1-S3: the row keeps what is read, never the whole frame it arrived in.
      payload: trimPayload(event.type, event.payload),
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
  //
  // The audience is derived from the reading, not from the caller (T4c): the `roomUserSeq` frames
  // are already in `events` with their payload, so the count the wire reported wins over the
  // argument. When a batch carried no viewer sequence it observed no audience, so the stored one
  // is kept — `batch.viewers` only fills in when no frame spoke, which is the compatibility path
  // the argument is kept for.
  const viewers = viewersFrom(batch.events) ?? batch.viewers
  // A transmission that has ended stays ended. A window that was already scheduled can still
  // arrive with frames and would otherwise patch `connected` over a `disconnected` the operator
  // chose, an `ended` a finished stream wrote, or an `offline` a room that is gone produced — and
  // reviving the row also revived its window chain, because `isReading` answered yes again. This
  // is how a reading outlived its live and how a superseded channel came back.
  //
  // Only a transmission that is over wins over a running status, and "over" is the one list of
  // `lib/liveConnection` — the same list the catalogue reads to know a live has ended (S9). A risk
  // suspension is on it, as `classifyClose` already decided: the socket is not coming back. The
  // reverse is allowed: a batch carrying an ending status is how a live ends in the first place.
  // `openTransmission` reopens a row with a direct patch, so a deliberate reopen is never blocked.
  const nextStatus: LiveConnectionState =
    isOver(live.status) && !isOver(batch.status) ? live.status : batch.status

  // V4 (issue #110), S1: this write is what used to make every reader of the transmission pay for
  // the batch. Convex invalidates by **document**, so patching `status` with the value it already
  // held was enough to re-run `liveFeed.watch` and `lineup.current` every flush — ~10 s — for the
  // whole length of a live, twice over. The row now changes only when the facts it carries change;
  // the numbers that move with every batch go to `liveRuntime` below.
  const transition: {
    status?: LiveConnectionState
    endedAt?: number
    endReason?: string
    failure?: FailureRow
  } = {}
  if (nextStatus !== live.status) transition.status = nextStatus
  if (batch.endedAt !== undefined && batch.endedAt !== live.endedAt) transition.endedAt = batch.endedAt
  if (batch.endReason !== undefined && batch.endReason !== live.endReason) {
    transition.endReason = batch.endReason
  }
  // A failure is identified by what it says, not by when it was said: a retry that fails the same
  // way carries a new `at` and the same fact.
  if (
    batch.failure !== undefined &&
    (live.failure === undefined ||
      live.failure.code !== batch.failure.code ||
      live.failure.meaning !== batch.failure.meaning)
  ) {
    transition.failure = batch.failure
  }
  if (Object.keys(transition).length > 0) await ctx.db.patch(batch.liveId, transition)

  // S1/S6: the counters, the audience and the last frame are the batch's own facts, so they are
  // written where a batch is allowed to change something — one document per transmission, the only
  // one `liveFeed.counter` subscribes to. Inserted by the first batch of a live and patched
  // afterwards, so a transmission has at most one of these and a reader that finds none is reading
  // a live whose counters were never written.
  const runtime = await ctx.db
    .query('liveRuntime')
    .withIndex('by_live', q => q.eq('liveId', batch.liveId))
    .first()
  const runtimeFields: { stats: LiveCounters; lastEventAt?: number; viewers?: ViewersRow } = {
    stats: addCounters(runtime?.stats, added),
    ...(batch.lastEventAt === undefined ? {} : { lastEventAt: batch.lastEventAt }),
    ...(viewers === undefined ? {} : { viewers }),
  }
  if (runtime === null) await ctx.db.insert('liveRuntime', { liveId: batch.liveId, ...runtimeFields })
  else await ctx.db.patch(runtime._id, runtimeFields)

  // S9 (L13): the offer does not outlive the live. Ending the transmission and taking the shop's
  // offer away are one write in one transaction, never a scheduled follow-up that could fail on its
  // own and leave a product offered with nobody watching.
  // P3 (issue #76), S1: the live's list ends with it, in the same batch. A list that outlived its live
  // would be the next transmission's, which is exactly what «cada live tiene su lista» forbids.
  //
  // S8 (L12): the other end of the same rule. The shop assembles its list **before** the transmission,
  // so the write that turns a transmission into a live being read is the write that adopts it — this
  // one, in this transaction, and never a follow-up that could fail on its own and leave the live on
  // air with the prepared list behind it. The condition is the transition itself: the batches of a
  // live that is already being read are the ordinary case and adopt nothing, and a batch that only
  // reports a retry is not a live starting. The import is aliased because this module exports its
  // own `isReading` question for the producer, and the two must not be confused.
  if (readingState(nextStatus) && !readingState(live.status)) {
    await adoptPreparedLineup(ctx, batch.shopId, batch.liveId)
  }
  if (isOver(nextStatus)) {
    await clearOffer(ctx, batch.shopId, Date.now())
    await clearLineup(ctx, batch.liveId)
    // V8 (issue #119), S1: the transmission just became terminal, and a closed one leaves its
    // history in R2 before the retention guard of #102 will ever let it go. Same transaction as the
    // ending: the enqueue is a `runAfter(0, …)`, so the upload begins only once this write commits.
    await scheduleArchive(ctx, batch.liveId)
  }

  return { insertedComments, duplicateComments, insertedEvents: batch.events.length, nextSequence: sequence }
}

/**
 * The internal half (T4b): the producer is an action, and an action has no `ctx.db`. The write is
 * `writeBatch`, which is also what the renderer's public path calls.
 */
export const ingestBatch = internalMutation({
  args: batchShape,
  returns: batchResultShape,
  handler: async (ctx, batch) => await writeBatch(ctx, batch),
})

/**
 * Whether this transmission is still meant to be read. The producer asks before it schedules the
 * next window or the next retry: without this question a scheduled continuation outlives the stop
 * that was supposed to end it, and the reading becomes impossible to switch off.
 */
export const isReading = internalQuery({
  args: { liveId: v.id('lives') },
  returns: v.boolean(),
  handler: async (ctx, asked) => {
    const live = await ctx.db.get(asked.liveId)
    // A transmission that no longer exists has nothing left to read.
    return live !== null && live.status !== 'disconnected'
  },
})

/**
 * Closes a transmission that belongs to a live nobody is watching any more — the shop changed
 * channel, or the same channel started a new live. It is neither a failure nor a stop, so it writes
 * its own reason: `SUPERSEDED`. Closing it is what stops its window chain, because `isReading`
 * answers no from then on.
 */
export const supersedeReading = internalMutation({
  args: { liveId: v.id('lives'), at: v.number() },
  returns: v.null(),
  handler: async (ctx, superseded) => {
    const live = await ctx.db.get(superseded.liveId)
    if (live === null) return null

    await ctx.db.patch(superseded.liveId, {
      status: 'ended',
      endedAt: superseded.at,
      endReason: 'SUPERSEDED',
    })
    // S9: a superseded transmission is a live that ended, so the shop's offer ends with it.
    await clearOffer(ctx, live.shopId, superseded.at)
    // P3 (issue #76), S1: and so does the live's list — superseded is one of the endings.
    await clearLineup(ctx, superseded.liveId)
    // V8 (issue #119), S1: one of the four endings, so one of the four triggers. `supersedeReading`
    // is a route without a `batch` and without a `failure`; forgetting it here is a live closed by
    // the shop changing channel that never archives.
    await scheduleArchive(ctx, superseded.liveId)
    return null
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
    // S9: a failure that ends the reading ends the offer with it, in the same write. One that only
    // says the socket dropped (`reconnecting`) ends nothing, so it leaves the catalogue alone.
    // P3 (issue #76), S1: the same answer for the live's list — an ending is an ending, by any of the
    // five writes that produce one, and only the states `isOver` names empty it.
    if (isOver(failure.status)) {
      await clearOffer(ctx, live.shopId, failure.at)
      await clearLineup(ctx, failure.liveId)
      // V8 (issue #119), S1: a failure that ends the reading ends the transmission, and a terminal
      // transmission is archived like any other. A `reconnecting` failure ends nothing, so it must
      // not enqueue an upload of a live that is still happening.
      await scheduleArchive(ctx, failure.liveId)
    }
    return null
  },
})

/**
 * The birth of a transmission (S3, S5): `runSession` needs a `lives` row before it can read
 * anything, and until now nothing in the deployment created one. Calling it twice for the same
 * `(shopId, roomId)` answers the same transmission, which is what makes a reader idempotent when
 * two windows race for the same live.
 */
export const openTransmission = internalMutation({
  args: {
    shopId: v.id('shops'),
    channelHandle: v.string(),
    roomId: v.string(),
    now: v.number(),
  },
  returns: v.id('lives'),
  handler: async (ctx, opened) => {
    // `by_room` is on `roomId` alone, so the shop is filtered after the query: a room id is the
    // vendor's, and two shops reading the same room are two transmissions, not one. The newest by
    // `_creationTime` is the row a reopen continues; older ones are history.
    const candidates = await ctx.db
      .query('lives')
      .withIndex('by_room', q => q.eq('roomId', opened.roomId))
      .collect()
    let existing: (typeof candidates)[number] | undefined
    for (const row of candidates) {
      if (row.shopId !== opened.shopId) continue
      if (existing === undefined || row._creationTime > existing._creationTime) existing = row
    }

    if (existing === undefined) {
      // G1 (issue #84), S3: a live is born only with products in its list. The row is created before
      // `writeBatch` adopts the prepared list, so what this birth reads is the shop's **prepared** list —
      // the one the catalogue assembles before a transmission, and the same answer `lineup:current`
      // gives with `liveId: null`. The refusal comes before the insert, so a refused start leaves no row
      // that could read as a live in progress.
      //
      // S4: the rule is of the opening and not of the permanence, so it lives in this branch alone. A
      // reopen below never asks about the list: emptying it with the live on air must not cut the
      // reconnection or the second window.
      const prepared = await preparedLineupOf(ctx, opened.shopId)
      if (prepared.length === 0) throw new ConvexError({ code: LIVE_WITHOUT_PRODUCTS_CODE })

      // `reconnecting`, not `connected`: the socket has not said anything yet, and claiming a live
      // is being read before the handshake is the exact confusion S5 forbids ("could not read"
      // must not look like "no comments"). It is a reading being attempted; the first batch that
      // carries the handshake is what moves it to `connected`.
      return await ctx.db.insert('lives', {
        shopId: opened.shopId,
        roomId: opened.roomId,
        channelHandle: opened.channelHandle,
        status: 'reconnecting',
        startedAt: opened.now,
      })
    }

    // Reopening a transmission must not inherit the death of the previous attempt: the end, its
    // reason and the failure are cleared (`undefined` removes the field). What the transmission
    // recorded — its counters, its audience, its room snapshot, its comments — is untouched, and
    // so is `startedAt`: this is the same transmission being read again, not a new birth.
    await ctx.db.patch(existing._id, {
      channelHandle: opened.channelHandle,
      status: 'reconnecting',
      endedAt: undefined,
      endReason: undefined,
      failure: undefined,
    })
    return existing._id
  },
})

/**
 * The operator stopped the reading. A deliberate stop is a state, not an error (S5): the
 * transmission is `disconnected` with the reason `STOPPED` and no `failure`, because nothing went
 * wrong — someone decided to stop. A row that is already gone is not a case to throw on, same rule
 * `recordFailure` follows.
 */
export const stopReading = internalMutation({
  args: { liveId: v.id('lives'), at: v.number() },
  returns: v.null(),
  handler: async (ctx, stopped) => {
    const live = await ctx.db.get(stopped.liveId)
    if (live === null) return null

    await ctx.db.patch(stopped.liveId, {
      status: 'disconnected',
      endedAt: stopped.at,
      endReason: 'STOPPED',
    })
    // S9: the operator closed the reading, so the offer the shop was making ends here — in the same
    // transaction, not when the surface gets around to it.
    await clearOffer(ctx, live.shopId, stopped.at)
    // P3 (issue #76), S1: and the live's list goes with it, in the same transaction.
    await clearLineup(ctx, stopped.liveId)
    // V8 (issue #119), S1: the operator's stop is an ending too, and the transmission keeps its
    // history in R2 exactly like the three the backend closes by itself.
    await scheduleArchive(ctx, stopped.liveId)
    return null
  },
})