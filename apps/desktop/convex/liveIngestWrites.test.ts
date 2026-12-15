// @vitest-environment node
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { convexTest } from 'convex-test'
import { makeFunctionReference } from 'convex/server'
import schema from './schema'
import { archivePrefixOf } from './lib/liveArchive'
import { setArchiveOnClose } from './archiveSchedule'
import type { Id } from './_generated/dataModel'

const modules = { ...import.meta.glob('./**/*.ts'), './_generated/schema.ts': () => import('./schema') }

// The writer is the only place the reading becomes data, so it is exercised through its own
// mutation and through the tables it writes: no socket, no action, no network (S10).

type UserArg = {
  userId: string
  handle: string
  nickname: string
  avatarUrl?: string
  secUid?: string
  isAnonymous: boolean
  level?: number
}

type CommentArg = {
  messageUuid: string
  tiktokMsgId?: string
  user: UserArg
  text: string
  language?: string
  sentAt: number
  receivedAt: number
}

type EventArg = {
  type: string
  tiktokMsgId?: string
  user?: UserArg
  eventAt: number
  receivedAt: number
  payload: unknown
}

type Status = 'connected' | 'reconnecting' | 'offline' | 'suspended-risk' | 'disconnected' | 'ended'

type BatchArgs = {
  shopId: Id<'shops'>
  liveId: Id<'lives'>
  status: Status
  sequenceStart: number
  comments: CommentArg[]
  events: EventArg[]
  viewers?: { viewerCount: number; totalViewers?: number }
  lastEventAt?: number
  endedAt?: number
  endReason?: string
  failure?: { code: string; meaning: string; at: number }
}

type BatchResult = {
  insertedComments: number
  duplicateComments: number
  insertedEvents: number
  nextSequence: number
}

const ingestBatch = makeFunctionReference<'mutation', BatchArgs, BatchResult>('liveIngestWrites:ingestBatch')
const recordFailure = makeFunctionReference<
  'mutation',
  { liveId: Id<'lives'>; status: Status; code: string; meaning: string; at: number },
  null
>('liveIngestWrites:recordFailure')

const openTransmission = makeFunctionReference<
  'mutation',
  { shopId: Id<'shops'>; channelHandle: string; roomId: string; now: number },
  Id<'lives'>
>('liveIngestWrites:openTransmission')

const stopReading = makeFunctionReference<'mutation', { liveId: Id<'lives'>; at: number }, null>(
  'liveIngestWrites:stopReading',
)
const isReading = makeFunctionReference<'query', { liveId: Id<'lives'> }, boolean>('liveIngestWrites:isReading')
// A transmission closed because the shop is not watching it any more (another channel, a new live
// on the same one). An orphan of the retired producer, like `recordFailure`, and it still ends a
// transmission — so it is one of the writes S9's offer has to end with.
const supersedeReading = makeFunctionReference<'mutation', { liveId: Id<'lives'>; at: number }, null>(
  'liveIngestWrites:supersedeReading',
)

// The public door and the ending that happens most: `src/lib/ingest-client.ts` calls it when the
// vendor announces the end of the stream. It takes the transmission and resolves the shop from the
// identity, so the case below has to carry one.
const finish = makeFunctionReference<'mutation', { liveId: Id<'lives'> }, null>('liveIngest:finish')
const ISSUER = 'https://fixture.clerk.accounts.dev'
const operator = (subject: string) => ({ issuer: ISSUER, subject, tokenIdentifier: `${ISSUER}|${subject}` })

const shopRow = {
  ownerId: 'https://fixture.clerk.accounts.dev|user_first',
  name: 'Tienda Uno',
  description: 'Ropa urbana',
  categorySlugs: ['ropa-y-accesorios'],
  paymentMethodSlugs: ['nequi'],
  paymentData: [{ slug: 'nequi', value: '3001234567' }],
  whatsapp: { dialCode: '+57', number: '3001234567' },
  wizardCompletedAt: 1,
  updatedAt: 1,
}

const user: UserArg = { userId: '100000000001', handle: 'synthetic_user_2', nickname: 'Synthetic User 2', isAnonymous: false }

const commentOf = (messageUuid: string, text: string, sentAt = 1_796_000_000_000): CommentArg => ({
  messageUuid,
  tiktokMsgId: `77${messageUuid.slice(0, 6)}`,
  user,
  text,
  language: 'un',
  sentAt,
  receivedAt: sentAt + 40,
})

const eventOf = (type: string, eventAt = 1_796_000_000_000): EventArg => ({
  type,
  eventAt,
  receivedAt: eventAt + 40,
  payload: { event: type, data: { type, action: type === 'social' ? 'share' : undefined } },
})

// A frame shaped like the real reading leaves it: the vendor's named fields, the person it names,
// and the two things S1 stops storing — `data.user`, a second copy of the row's `user` column, and
// `data.extras`, the opaque protobuf measured at ~4 KB of a ~6 KB row. The committed fixtures have
// both sanitized away, so the shape is written here instead of read from them.
const EXTRAS = '0a1e0801100118c0843d'
const vendorFrameOf = (type: string, data: Record<string, unknown>, eventAt = 1_796_000_000_000): EventArg => ({
  type,
  eventAt,
  receivedAt: eventAt + 40,
  user,
  payload: {
    event: type,
    data: {
      type,
      user: { id: user.userId, uniqueId: user.handle, nickname: user.nickname, isAnonymous: false },
      extras: EXTRAS,
      ...data,
    },
  },
})

// A `roomUserSeq` frame as the vendor sends it: the audience count lives in `payload.data`, and it
// is the only place a transmission's `viewers` may come from (T4c).
const roomUserSeqOf = (viewerCount: unknown, totalViewers?: unknown, eventAt = 1_796_000_000_000): EventArg => ({
  type: 'roomUserSeq',
  eventAt,
  receivedAt: eventAt + 40,
  payload: {
    event: 'roomUserSeq',
    data: {
      type: 'roomUserSeq',
      viewerCount,
      ...(totalViewers === undefined ? {} : { totalViewers }),
    },
  },
})

async function seeded() {
  const t = convexTest(schema, modules)
  const shopId = await t.run(async ctx => ctx.db.insert('shops', shopRow))
  const liveId = await t.run(async ctx =>
    ctx.db.insert('lives', {
      shopId,
      roomId: '7711752005601594113',
      channelHandle: 'synthetic_user_1',
      status: 'connected' as const,
      startedAt: 1_796_000_000_000,
    }),
  )
  return { t, shopId, liveId }
}

const batchFor = (shopId: Id<'shops'>, liveId: Id<'lives'>, overrides: Partial<BatchArgs> = {}): BatchArgs => ({
  shopId,
  liveId,
  status: 'connected',
  sequenceStart: 1,
  comments: [],
  events: [],
  ...overrides,
})

type Test = ReturnType<typeof convexTest>

// Read back through the tables, ordered by the values the writer stored: the sequence is the
// order the wire sent, so sorting by it here is how a reader replays the session.
const commentsOf = (t: Test, liveId: Id<'lives'>) =>
  t.run(async ctx =>
    (await ctx.db.query('liveComments').collect())
      .filter(row => row.liveId === liveId)
      .sort((left, right) => left.sentAt - right.sentAt),
  )

const eventsOf = (t: Test, liveId: Id<'lives'>) =>
  t.run(async ctx =>
    (await ctx.db.query('liveEvents').collect())
      .filter(row => row.liveId === liveId)
      .sort((left, right) => left.sequence - right.sequence),
  )

const liveOf = (t: Test, liveId: Id<'lives'>) => t.run(async ctx => ctx.db.get(liveId))

const livesOf = (t: Test) => t.run(async ctx => ctx.db.query('lives').collect())

/**
 * V4 (issue #110): the numbers a batch brings live in their own document, so a test reads them here
 * and never from the transmission's row.
 *
 * Read by scanning instead of by the `by_live` index: `type Test = ReturnType<typeof convexTest>`
 * loses the schema's data model, so an index read on a table this test knows and the harness's
 * generic does not is a type error. One document per live makes the scan exact anyway.
 */
const runtimeOf = (t: Test, liveId: Id<'lives'>) =>
  t.run(async ctx => {
    const rows = await ctx.db.query('liveRuntime').collect()
    return rows.find(row => row.liveId === liveId) ?? null
  })

const productsOf = (t: Test) => t.run(async ctx => ctx.db.query('products').collect())

/**
 * A shop offering one product and holding another in the catalogue (S9). Every ending below must
 * take the offer away and leave the second row exactly as it was; the offer can only be here
 * because a live was running, so these rows are the state an ending has to correct.
 */
async function offeredCatalogue(t: Test, shopId: Id<'shops'>) {
  const offered = await t.run(async ctx =>
    ctx.db.insert('products', {
      shopId,
      name: 'Camisa de lino',
      description: 'Talla M, color arena',
      priceMinor: 8_990_000,
      currency: 'COP',
      quantity: 12,
      active: true,
      order: 0,
      createdAt: 1,
      updatedAt: 1,
    }),
  )
  const idle = await t.run(async ctx =>
    ctx.db.insert('products', {
      shopId,
      name: 'Pantalón sastre',
      description: 'Talla 32, color negro',
      priceMinor: 12_500_000,
      currency: 'COP',
      quantity: 4,
      active: false,
      order: 1,
      createdAt: 1,
      updatedAt: 1,
    }),
  )
  return { offered, idle }
}

const ROOM_ID = '7711752005601594113'

/**
 * One catalogue product of the shop, without any list entry: the row every case below starts from.
 */
async function productOf(t: Test, shopId: Id<'shops'>, name = 'Camisa de lino') {
  return await t.run(async ctx =>
    ctx.db.insert('products', {
      shopId,
      name,
      description: 'Talla M, color arena',
      priceMinor: 8_990_000,
      currency: 'COP',
      quantity: 12,
      active: false,
      order: 0,
      createdAt: 1,
      updatedAt: 1,
    }),
  )
}

/**
 * One catalogue product listed in one transmission (P3, S1). The list is the state every ending has
 * to empty, so it is written here instead of through `lineup:add`: this file exercises the writer,
 * not the module that lets an operator move a product to a list.
 */
async function listed(t: Test, shopId: Id<'shops'>, liveId: Id<'lives'>, name = 'Camisa de lino') {
  const productId = await productOf(t, shopId, name)
  await t.run(async ctx => ctx.db.insert('lineupItems', { shopId, liveId, productId, order: 0 }))
  return productId
}

/**
 * One prepared entry (S8): the shop's list for the next transmission, with no live behind it. It is
 * written by hand for the same reason as `listed` — the writer is what is under test, never the
 * module that assembles the catalogue's list.
 */
async function prepared(t: Test, shopId: Id<'shops'>, name = 'Camisa de lino', order = 0) {
  const productId = await productOf(t, shopId, name)
  await t.run(async ctx => ctx.db.insert('lineupItems', { shopId, productId, order }))
  return productId
}

const lineupOf = (t: Test) => t.run(async ctx => ctx.db.query('lineupItems').collect())

// The transmission a previous attempt left behind: ended, with a failure on it. Everything a reopen
// must and must not touch is already here — the counted reading of it lives in `liveRuntime` (V4),
// so a test that wants one inserts it beside the row.
const endedLiveRow = (shopId: Id<'shops'>) => ({
  shopId,
  roomId: ROOM_ID,
  channelHandle: 'synthetic_user_0',
  status: 'ended' as const,
  startedAt: 1_795_000_000_000,
  endedAt: 1_795_000_009_000,
  endReason: 'STREAM_END',
  failure: { code: 'STREAM_END', meaning: 'the live finished', at: 1_795_000_009_000 },
})

describe('ingestBatch — what the reading becomes', () => {
  it('stores every comment linked to the shop and the transmission, and counts the batch', async () => {
    const { t, shopId, liveId } = await seeded()

    const result = await t.mutation(
      ingestBatch,
      batchFor(shopId, liveId, {
        comments: [commentOf('uuid-1', 'hola'), commentOf('uuid-2', '💗')],
        events: [eventOf('like'), eventOf('gift')],
        lastEventAt: 1_796_000_000_100,
        viewers: { viewerCount: 5222, totalViewers: 11_600_446 },
      }),
    )

    expect(result).toEqual({ insertedComments: 2, duplicateComments: 0, insertedEvents: 2, nextSequence: 3 })

    const stored = await commentsOf(t, liveId)
    expect(stored).toHaveLength(2)
    for (const row of stored) {
      expect(row.shopId).toBe(shopId)
      expect(row.liveId).toBe(liveId)
      // S3: the comment is reachable from the shop and from the transmission, never by a string.
      expect(row.direction).toBe('in')
      expect(row.user).toEqual({ ...user })
    }
    expect(stored.map(row => row.comment)).toEqual(['hola', '💗'])
    expect(stored.map(row => row.messageUuid)).toEqual(['uuid-1', 'uuid-2'])
  })

  it('stores every event under its own type with a sequence that orders them', async () => {
    const { t, shopId, liveId } = await seeded()

    await t.mutation(
      ingestBatch,
      batchFor(shopId, liveId, {
        events: [eventOf('member'), eventOf('social'), eventOf('roomUserSeq'), eventOf('aiSummary')],
      }),
    )

    const stored = await eventsOf(t, liveId)
    expect(stored.map(row => row.type)).toEqual(['member', 'social', 'roomUserSeq', 'aiSummary'])
    expect(stored.map(row => row.sequence)).toEqual([1, 2, 3, 4])
    // The envelope keeps what it said: that is what makes an unmodelled type readable later.
    expect(stored[0].payload).toEqual({ event: 'member', data: { type: 'member' } })
  })
})

// S1/S2/S3 (issue #103): what one stored frame keeps. The rules are per type because the two types
// the rail draws need less than the frame carried, and because an unmodelled type has to stay
// readable — so `extras` and the second copy of the person go for all of them, and nothing else
// does. Measured in L2: `member` 5.990 B with `extras` 4.181 B, `like` 2.545 B with `extras` 755 B
// and `user` 817 B.
describe('ingestBatch — a stored frame keeps only what is read (S1-S3)', () => {
  it('stores a like with its two counters and loses the person and the blob it repeated (S2)', async () => {
    const { t, shopId, liveId } = await seeded()

    await t.mutation(
      ingestBatch,
      batchFor(shopId, liveId, {
        events: [vendorFrameOf('like', { likeCount: 4, totalLikes: 90, msgId: '7711', protoVersion: '1.0.0' })],
      }),
    )

    const [row] = await eventsOf(t, liveId)
    // Exactly the two facts a like row is drawn from; the frame's other named fields go with the
    // trim, because the projection only ever asks for these.
    expect(row.payload).toEqual({ event: 'like', data: { likeCount: 4, totalLikes: 90 } })
    // S1: neither the second copy of the person nor the protobuf blob survives the write.
    expect((row.payload as any).data).not.toHaveProperty('user')
    expect((row.payload as any).data).not.toHaveProperty('extras')
    // S12: the column still holds the person, exactly as before the trim.
    expect(row.user).toEqual(user)
  })

  it('does not invent a counter a like never carried (S2)', async () => {
    const { t, shopId, liveId } = await seeded()

    await t.mutation(ingestBatch, batchFor(shopId, liveId, { events: [vendorFrameOf('like', { msgId: '7711' })] }))

    const [row] = await eventsOf(t, liveId)
    // A zero here would be a count the wire never reported.
    expect(row.payload).toEqual({ event: 'like', data: {} })
  })

  it('stores a gift with the facts it keeps, its two reconciliation ids, and nothing else (S3)', async () => {
    const { t, shopId, liveId } = await seeded()

    await t.mutation(
      ingestBatch,
      batchFor(shopId, liveId, {
        events: [
          vendorFrameOf('gift', {
            giftName: 'Rosa',
            diamondCount: 5,
            repeatCount: 3,
            combo: 1,
            createTime: 1_796_000_000_000,
            giftId: '5655',
            transactionId: '1796000000000-5655-100000000002',
            giftPictureUrl: 'https://example.test/rosa.png',
            receiverUserId: '100000000002',
          }),
        ],
      }),
    )

    const [row] = await eventsOf(t, liveId)
    expect(row.payload).toEqual({
      event: 'gift',
      data: {
        giftName: 'Rosa',
        diamondCount: 5,
        repeatCount: 3,
        combo: 1,
        createTime: 1_796_000_000_000,
        // Gifts are money: the catalogue id and the vendor's transaction key are what makes a row
        // reconcilable later, so they survive the trim while the picture and the ids nobody reads do not.
        giftId: '5655',
        transactionId: '1796000000000-5655-100000000002',
      },
    })
    expect((row.payload as any).data).not.toHaveProperty('user')
    expect((row.payload as any).data).not.toHaveProperty('extras')
    expect((row.payload as any).data).not.toHaveProperty('giftPictureUrl')
    expect((row.payload as any).data).not.toHaveProperty('receiverUserId')
    expect(row.user).toEqual(user)
  })

  it('keeps every other named field of a type the rail does not draw, and loses only the two (S1)', async () => {
    const { t, shopId, liveId } = await seeded()

    await t.mutation(
      ingestBatch,
      batchFor(shopId, liveId, { events: [vendorFrameOf('member', { action: 'join', memberCount: 12 })] }),
    )

    const [row] = await eventsOf(t, liveId)
    // An unmodelled type stays readable later: the trim is the same two fields, nothing of the type.
    expect(row.payload).toEqual({ event: 'member', data: { type: 'member', action: 'join', memberCount: 12 } })
    expect((row.payload as any).data).not.toHaveProperty('user')
    expect((row.payload as any).data).not.toHaveProperty('extras')
    expect(row.user).toEqual(user)
  })

  it('leaves a frame with no data object whole, because there is nothing in it to trim', async () => {
    const { t, shopId, liveId } = await seeded()

    await t.mutation(
      ingestBatch,
      batchFor(shopId, liveId, {
        // `roomInfo` is the envelope's other shape in the capture: an event name and its facts, no
        // `data` at all. Trimming it would destroy everything it said.
        events: [
          {
            type: 'roomInfo',
            eventAt: 1_796_000_000_000,
            receivedAt: 1_796_000_000_040,
            payload: { event: 'roomInfo', roomId: ROOM_ID, wsHost: 'webcast-ws.eu.tiktok.com' },
          },
        ],
      }),
    )

    const [row] = await eventsOf(t, liveId)
    expect(row.payload).toEqual({ event: 'roomInfo', roomId: ROOM_ID, wsHost: 'webcast-ws.eu.tiktok.com' })
  })
})

describe('ingestBatch — a reconnect replays frames', () => {
  it('inserts nothing twice and counts the duplicate instead of throwing', async () => {
    const { t, shopId, liveId } = await seeded()
    const batch = batchFor(shopId, liveId, { comments: [commentOf('uuid-1', 'hola'), commentOf('uuid-2', '💗')] })

    const first = await t.mutation(ingestBatch, batch)
    const replay = await t.mutation(ingestBatch, batch)

    expect(first).toMatchObject({ insertedComments: 2, duplicateComments: 0 })
    expect(replay).toEqual({ insertedComments: 0, duplicateComments: 2, insertedEvents: 0, nextSequence: 1 })

    const stored = await commentsOf(t, liveId)
    expect(stored).toHaveLength(2)
    // The copy is a no-op, never an overwrite: the row still holds what the first frame said.
    expect(stored.map(row => row.comment)).toEqual(['hola', '💗'])
  })

  it('does not count a replayed comment twice in stats', async () => {
    const { t, shopId, liveId } = await seeded()
    const batch = batchFor(shopId, liveId, { comments: [commentOf('uuid-1', 'hola')] })

    await t.mutation(ingestBatch, batch)
    await t.mutation(ingestBatch, batch)

    expect((await runtimeOf(t, liveId))?.stats).toMatchObject({ comments: 1 })
  })

  // The capture records the defect a plain uuid check would ship: `fixtures/tiktools/session.json`
  // carries 26 chats under 6 `messageUuid` values, because the wire reuses the uuid and tells the
  // comments apart by when they were said. Dropping the second comment under the same uuid would
  // lose 20 of 26 real comments, so identity is the frame — uuid, sentAt and text — and the index
  // only narrows the candidates.
  it('keeps two different comments that the wire gave the same message uuid', async () => {
    const { t, shopId, liveId } = await seeded()
    const batch = batchFor(shopId, liveId, {
      comments: [commentOf('uuid-1', '💗', 1_796_000_070_000), commentOf('uuid-1', '💖', 1_796_000_140_000)],
    })

    const result = await t.mutation(ingestBatch, batch)

    expect(result).toEqual({ insertedComments: 2, duplicateComments: 0, insertedEvents: 0, nextSequence: 1 })
    expect((await commentsOf(t, liveId)).map(row => row.comment)).toEqual(['💗', '💖'])
    // Replaying that same batch is still a no-op, both copies included.
    expect(await t.mutation(ingestBatch, batch)).toMatchObject({ insertedComments: 0, duplicateComments: 2 })
    expect(await commentsOf(t, liveId)).toHaveLength(2)
  })
})

describe('ingestBatch — the sequence continues across batches', () => {
  it('returns where the next batch starts and keeps numbering from there', async () => {
    const { t, shopId, liveId } = await seeded()

    const first = await t.mutation(ingestBatch, batchFor(shopId, liveId, { events: [eventOf('like'), eventOf('gift')] }))
    expect(first.nextSequence).toBe(3)

    const second = await t.mutation(
      ingestBatch,
      batchFor(shopId, liveId, { sequenceStart: first.nextSequence, events: [eventOf('member')] }),
    )
    expect(second.nextSequence).toBe(4)

    expect((await eventsOf(t, liveId)).map(row => row.sequence)).toEqual([1, 2, 3])
  })

  // A window reschedules itself with the same arguments, so a resumed window cannot know which
  // sequence the previous one ended on. `sequenceStart` is therefore a floor: the writer keeps the
  // sequence the identity of the frame by continuing past whatever this transmission already holds.
  it('continues past the stored sequence when the requested start has already been used', async () => {
    const { t, shopId, liveId } = await seeded()
    await t.mutation(ingestBatch, batchFor(shopId, liveId, { events: [eventOf('like'), eventOf('gift')] }))

    const resumed = await t.mutation(
      ingestBatch,
      batchFor(shopId, liveId, { sequenceStart: 0, events: [eventOf('member')] }),
    )

    expect(resumed.nextSequence).toBe(4)
    expect((await eventsOf(t, liveId)).map(row => row.sequence)).toEqual([1, 2, 3])
  })
})

describe('ingestBatch — the transmission a dashboard reads', () => {
  it('accumulates the counters of every batch by the type of what it carried', async () => {
    const { t, shopId, liveId } = await seeded()

    await t.mutation(
      ingestBatch,
      batchFor(shopId, liveId, {
        comments: [commentOf('uuid-1', 'hola')],
        events: [eventOf('like'), eventOf('member')],
      }),
    )
    await t.mutation(
      ingestBatch,
      batchFor(shopId, liveId, {
        sequenceStart: 3,
        comments: [commentOf('uuid-2', '💗'), commentOf('uuid-3', 'bien')],
        events: [eventOf('like'), eventOf('gift'), eventOf('social'), eventOf('roomUserSeq')],
      }),
    )

    expect((await runtimeOf(t, liveId))?.stats).toEqual({ comments: 3, gifts: 1, likes: 2, members: 1, shares: 1 })
  })

  // S1 (issue #110): Convex invalidates a query by **document**, so a batch that touches the
  // transmission's row is a batch that re-runs every query that reads it — `liveFeed.watch` and
  // `lineup.current` — for the whole length of a live. The row carries no numbers any more, and a
  // batch that changes nothing about it leaves it as it was. The proof that nothing is written is
  // the dashboard's per-function breakdown (S8); this pins the shape that makes it possible.
  it('leaves the transmission’s row alone for a batch that changes nothing about it', async () => {
    const { t, shopId, liveId } = await seeded()
    const before = await liveOf(t, liveId)

    await t.mutation(
      ingestBatch,
      batchFor(shopId, liveId, {
        comments: [commentOf('uuid-1', 'hola')],
        events: [eventOf('like')],
        lastEventAt: 1_796_000_000_100,
        viewers: { viewerCount: 12 },
      }),
    )

    const after = await liveOf(t, liveId)
    expect(after).toEqual(before)
    expect(after).not.toHaveProperty('stats')
    expect(after).not.toHaveProperty('viewers')
    expect(after).not.toHaveProperty('lastEventAt')
    // The batch's own facts are all in the other document, and nowhere else.
    expect(await runtimeOf(t, liveId)).toMatchObject({
      liveId,
      stats: { comments: 1, gifts: 0, likes: 1, members: 0, shares: 0 },
      lastEventAt: 1_796_000_000_100,
      viewers: { viewerCount: 12 },
    })
  })

  it('writes the state it is given and never clears a field the caller did not send', async () => {
    const { t, shopId, liveId } = await seeded()

    await t.mutation(
      ingestBatch,
      batchFor(shopId, liveId, {
        status: 'ended',
        endedAt: 1_796_000_009_000,
        endReason: 'STREAM_END',
        lastEventAt: 1_796_000_008_000,
        viewers: { viewerCount: 12 },
      }),
    )
    // S1: the row carries the state, and only the state — the numbers the batch brought are
    // elsewhere.
    expect(await liveOf(t, liveId)).toMatchObject({
      status: 'ended',
      endedAt: 1_796_000_009_000,
      endReason: 'STREAM_END',
    })
    expect(await runtimeOf(t, liveId)).toMatchObject({
      lastEventAt: 1_796_000_008_000,
      viewers: { viewerCount: 12 },
    })

    // A later batch that does not mention the end leaves it written, and a running status cannot
    // take a finished transmission back: `ended` is terminal until something reopens it on purpose.
    await t.mutation(ingestBatch, batchFor(shopId, liveId, { status: 'reconnecting', sequenceStart: 1 }))
    const after = await liveOf(t, liveId)
    expect(after).toMatchObject({
      status: 'ended',
      endedAt: 1_796_000_009_000,
      endReason: 'STREAM_END',
    })
    expect(after).not.toHaveProperty('failure')
    // And the numbers a batch observed are kept where the previous one left them.
    const runtime = await runtimeOf(t, liveId)
    expect(runtime?.lastEventAt).toBe(1_796_000_008_000)
    expect(runtime?.viewers).toEqual({ viewerCount: 12 })

    // And on a transmission that is still running, the batch does write the status it is given.
    const running = await seeded()
    await running.t.mutation(ingestBatch, batchFor(running.shopId, running.liveId, { status: 'reconnecting' }))
    expect((await liveOf(running.t, running.liveId))?.status).toBe('reconnecting')
  })

  it('refuses a batch addressed to another shop’s transmission', async () => {
    const { t, shopId, liveId } = await seeded()
    const otherShop = await t.run(async ctx => ctx.db.insert('shops', { ...shopRow, name: 'Tienda Dos' }))

    await expect(
      t.mutation(ingestBatch, batchFor(otherShop, liveId, { comments: [commentOf('uuid-1', 'hola')] })),
    ).rejects.toThrow()
    expect(await commentsOf(t, liveId)).toHaveLength(0)
    expect(shopId).not.toBe(otherShop)
  })
})

describe('openTransmission — the birth of a transmission', () => {
  // G1 (issue #84), S3: a transmission is born only with products in the shop's prepared list, so the
  // cases below that birth one prepare it first. The rule has its own test at the end of the block.
  it('creates one transmission for the shop and the room, not yet claiming to be connected', async () => {
    const t = convexTest(schema, modules)
    const shopId = await t.run(async ctx => ctx.db.insert('shops', shopRow))
    await prepared(t, shopId)

    const liveId = await t.mutation(openTransmission, {
      shopId,
      channelHandle: 'synthetic_user_1',
      roomId: ROOM_ID,
      now: 1_796_000_000_000,
    })

    const lives = await livesOf(t)
    expect(lives).toHaveLength(1)
    expect(lives[0]._id).toBe(liveId)
    // S5: the socket has not said anything yet, so the transmission is a reading being attempted —
    // `reconnecting` — and the handshake is what will make it `connected`.
    expect(lives[0]).toMatchObject({
      shopId,
      roomId: ROOM_ID,
      channelHandle: 'synthetic_user_1',
      status: 'reconnecting',
      startedAt: 1_796_000_000_000,
    })
    expect(lives[0]).not.toHaveProperty('endedAt')
    expect(lives[0]).not.toHaveProperty('failure')
  })

  it('is idempotent: two windows racing for the same shop and room share one transmission', async () => {
    const t = convexTest(schema, modules)
    const shopId = await t.run(async ctx => ctx.db.insert('shops', shopRow))
    await prepared(t, shopId)
    const args = { shopId, channelHandle: 'synthetic_user_1', roomId: ROOM_ID, now: 1_796_000_000_000 }

    const first = await t.mutation(openTransmission, args)
    const second = await t.mutation(openTransmission, { ...args, now: 1_796_000_060_000 })

    expect(second).toBe(first)
    expect(await livesOf(t)).toHaveLength(1)
  })

  it('reopens an ended transmission without inheriting the death of the previous attempt', async () => {
    const t = convexTest(schema, modules)
    const shopId = await t.run(async ctx => ctx.db.insert('shops', shopRow))
    const previous = await t.run(async ctx => ctx.db.insert('lives', endedLiveRow(shopId)))
    await t.run(async ctx =>
      ctx.db.insert('liveRuntime', {
        liveId: previous,
        stats: { comments: 3, gifts: 1, likes: 2, members: 1, shares: 0 },
        viewers: { viewerCount: 12 },
        lastEventAt: 1_795_000_008_000,
      }),
    )
    await t.run(async ctx =>
      ctx.db.insert('liveComments', {
        shopId,
        liveId: previous,
        direction: 'in' as const,
        messageUuid: 'uuid-1',
        user,
        comment: 'hola',
        sentAt: 1_795_000_000_500,
        receivedAt: 1_795_000_000_540,
      }),
    )

    const reopened = await t.mutation(openTransmission, {
      shopId,
      channelHandle: 'synthetic_user_1',
      roomId: ROOM_ID,
      now: 1_796_000_000_000,
    })

    expect(reopened).toBe(previous)
    expect(await livesOf(t)).toHaveLength(1)

    const live = await liveOf(t, previous)
    expect(live?.status).toBe('reconnecting')
    expect(live?.channelHandle).toBe('synthetic_user_1')
    // The end of the previous attempt is not this attempt's end (S5): it is cleared, not inherited.
    expect(live).not.toHaveProperty('endedAt')
    expect(live).not.toHaveProperty('endReason')
    expect(live).not.toHaveProperty('failure')
    // The reading is reopened, not rewritten: the birth time, what was counted and what was
    // observed stay exactly as they were.
    expect(live?.startedAt).toBe(1_795_000_000_000)
    // The reading is reopened, not rewritten: what was counted and what was observed stay exactly
    // as they were, in the document that holds them.
    expect(await runtimeOf(t, previous)).toMatchObject({
      stats: { comments: 3, gifts: 1, likes: 2, members: 1, shares: 0 },
      viewers: { viewerCount: 12 },
      lastEventAt: 1_795_000_008_000,
    })
    expect(await commentsOf(t, previous)).toHaveLength(1)
  })

  // The index is on `roomId` alone, so two shops reading the same room would collide into one
  // transmission if the shop were not part of the answer.
  it('keeps two shops apart when they read the same room', async () => {
    const t = convexTest(schema, modules)
    const first = await t.run(async ctx => ctx.db.insert('shops', shopRow))
    const second = await t.run(async ctx => ctx.db.insert('shops', { ...shopRow, name: 'Tienda Dos' }))
    await prepared(t, first)
    await prepared(t, second)
    const base = { channelHandle: 'synthetic_user_1', roomId: ROOM_ID, now: 1_796_000_000_000 }

    const firstLive = await t.mutation(openTransmission, { ...base, shopId: first })
    const secondLive = await t.mutation(openTransmission, { ...base, shopId: second })

    expect(secondLive).not.toBe(firstLive)
    expect(await livesOf(t)).toHaveLength(2)
    // Each shop keeps its own on a second open, which is what proves the filter chose the row.
    expect(await t.mutation(openTransmission, { ...base, shopId: first })).toBe(firstLive)
    expect(await t.mutation(openTransmission, { ...base, shopId: second })).toBe(secondLive)
    expect((await liveOf(t, secondLive))?.shopId).toBe(second)
  })

  // G1 (issue #84), S3: el nacimiento se rechaza cuando la lista preparada de la tienda está vacía.
  // El rechazo es un código estable y llega antes del insert, así que no queda fila que parezca un
  // live leyendo.
  it('refuses the birth when the shop’s prepared list is empty, and writes no row', async () => {
    const t = convexTest(schema, modules)
    const shopId = await t.run(async ctx => ctx.db.insert('shops', shopRow))

    await expect(
      t.mutation(openTransmission, {
        shopId,
        channelHandle: 'synthetic_user_1',
        roomId: ROOM_ID,
        now: 1_796_000_000_000,
      }),
    ).rejects.toThrow()

    expect(await livesOf(t)).toHaveLength(0)
    expect((await t.run(async ctx => ctx.db.query('liveComments').collect())).length).toBe(0)
  })

  // S4: la salvaguarda es de apertura, no de permanencia. Un live ya en curso se reabre igual aunque
  // la lista esté vacía — la reconexión y la segunda ventana no se rompen.
  it('reopens a transmission that already exists with an empty prepared list', async () => {
    const t = convexTest(schema, modules)
    const shopId = await t.run(async ctx => ctx.db.insert('shops', shopRow))
    const previous = await t.run(async ctx => ctx.db.insert('lives', endedLiveRow(shopId)))

    const reopened = await t.mutation(openTransmission, {
      shopId,
      channelHandle: 'synthetic_user_1',
      roomId: ROOM_ID,
      now: 1_796_000_000_000,
    })

    expect(reopened).toBe(previous)
    expect((await liveOf(t, previous))?.status).toBe('reconnecting')
  })
})

describe('stopReading — the operator stopped the reading', () => {
  it('marks the transmission disconnected and says why, and calls it no failure', async () => {
    const { t, liveId } = await seeded()

    const result = await t.mutation(stopReading, { liveId, at: 1_796_000_009_000 })

    expect(result).toBeNull()
    const live = await liveOf(t, liveId)
    // A deliberate stop is a state, not an error (S5): `failure` stays absent.
    expect(live).toMatchObject({
      status: 'disconnected',
      endedAt: 1_796_000_009_000,
      endReason: 'STOPPED',
    })
    expect(live).not.toHaveProperty('failure')
  })

  it('records nothing when the transmission is already gone', async () => {
    const { t, liveId } = await seeded()
    await t.run(async ctx => ctx.db.delete(liveId))

    await expect(t.mutation(stopReading, { liveId, at: 1_796_000_009_000 })).resolves.toBeNull()
  })
})

describe('ingestBatch — the audience comes from the reading (T4c)', () => {
  it('patches viewers from the last roomUserSeq of the batch and ignores the caller’s guess', async () => {
    const { t, shopId, liveId } = await seeded()

    await t.mutation(
      ingestBatch,
      batchFor(shopId, liveId, {
        events: [roomUserSeqOf(10, 100), roomUserSeqOf(5_222, 11_600_446)],
        // The argument stays for compatibility; a value the wire did not report is not written.
        viewers: { viewerCount: 1 },
      }),
    )

    expect((await runtimeOf(t, liveId))?.viewers).toEqual({ viewerCount: 5_222, totalViewers: 11_600_446 })
  })

  it('keeps the last observed audience when a later batch observed none', async () => {
    const { t, shopId, liveId } = await seeded()

    await t.mutation(ingestBatch, batchFor(shopId, liveId, { events: [roomUserSeqOf(5_222, 11_600_446)] }))
    await t.mutation(ingestBatch, batchFor(shopId, liveId, { sequenceStart: 2, events: [eventOf('like')] }))

    expect((await runtimeOf(t, liveId))?.viewers).toEqual({ viewerCount: 5_222, totalViewers: 11_600_446 })
  })

  it('keeps the count without a total when the frame carried no finite one', async () => {
    const { t, shopId, liveId } = await seeded()

    await t.mutation(ingestBatch, batchFor(shopId, liveId, { events: [roomUserSeqOf(7, 'many')] }))

    expect((await runtimeOf(t, liveId))?.viewers).toEqual({ viewerCount: 7 })
  })

  // A viewer sequence without a usable count says nothing about the audience: inventing a number
  // would make the transmission assert what the wire never said.
  it('does not invent a count from a frame that carried none', async () => {
    const { t, shopId, liveId } = await seeded()

    await t.mutation(ingestBatch, batchFor(shopId, liveId, { events: [roomUserSeqOf(undefined, 100)] }))

    expect(await runtimeOf(t, liveId)).not.toHaveProperty('viewers')
  })
})

describe('recordFailure — the read that could not happen', () => {
  it('patches the status and the failure, and nothing else', async () => {
    const { t, shopId, liveId } = await seeded()
    await t.mutation(
      ingestBatch,
      batchFor(shopId, liveId, {
        status: 'connected',
        comments: [commentOf('uuid-1', 'hola')],
        lastEventAt: 1_796_000_000_100,
      }),
    )
    const liveBefore = await liveOf(t, liveId)
    const runtimeBefore = await runtimeOf(t, liveId)

    await t.mutation(recordFailure, {
      liveId,
      status: 'suspended-risk',
      code: 'not-configured',
      meaning: 'TIKTOOLS_API_KEY is not set on this deployment',
      at: 1_796_000_002_000,
    })

    const after = await liveOf(t, liveId)
    expect(after).toMatchObject({
      status: 'suspended-risk',
      failure: {
        code: 'not-configured',
        meaning: 'TIKTOOLS_API_KEY is not set on this deployment',
        at: 1_796_000_002_000,
      },
    })
    // A failure is a fact about the read, not a rewrite of the transmission: what was counted and
    // what was observed stay exactly as they were.
    expect(await runtimeOf(t, liveId)).toEqual(runtimeBefore)
    expect(after?.endedAt).toBe(liveBefore?.endedAt)
    expect(await commentsOf(t, liveId)).toHaveLength(1)
  })
})
describe('isReading — the question every continuation asks', () => {
  it('says yes while the transmission is being read and no once it was stopped', async () => {
    const { t, liveId } = await seeded()

    expect(await t.query(isReading, { liveId })).toBe(true)

    await t.mutation(stopReading, { liveId, at: 1_796_000_003_000 })

    // A scheduled window asks this before rescheduling itself; "no" is what ends the chain.
    expect(await t.query(isReading, { liveId })).toBe(false)
  })

  it('says no for a transmission that no longer exists', async () => {
    const { t, liveId } = await seeded()
    await t.run(async ctx => ctx.db.delete(liveId))

    expect(await t.query(isReading, { liveId })).toBe(false)
  })
})

describe('an ended reading stays ended', () => {
  it('never lets a late batch turn a finished live back into a running one', async () => {
    const { t, shopId, liveId } = await seeded()
    await t.run(async ctx => ctx.db.patch(liveId, { status: 'ended' as const, endedAt: 1_796_000_003_000, endReason: 'STREAM_END' }))

    // A window of the same transmission that was already open arrives after the end was recorded.
    const result = await t.mutation(
      ingestBatch,
      batchFor(shopId, liveId, { status: 'connected', comments: [commentOf('uuid-late', 'llego tarde')] }),
    )

    // The comment was said, so it is kept; the transmission is not revived.
    expect(result.insertedComments).toBe(1)
    const after = await liveOf(t, liveId)
    expect(after?.status).toBe('ended')
    expect(after?.endReason).toBe('STREAM_END')
  })

  it('does let a batch finish a live that is still running', async () => {
    const { t, shopId, liveId } = await seeded()
    await t.mutation(ingestBatch, batchFor(shopId, liveId, { status: 'ended', endedAt: 1_796_000_004_000, endReason: 'STREAM_END' }))

    expect((await liveOf(t, liveId))?.status).toBe('ended')
  })

  // The one terminal set (`lib/liveConnection`): `classifyClose` already called a risk suspension an
  // ending — the socket is not coming back — and the writer used to disagree, reviving the row on a
  // late frame. It no longer does, and this pins that decision.
  it('also keeps a risk-suspended reading from being revived by a late batch', async () => {
    const { t, shopId, liveId } = await seeded()
    await t.mutation(recordFailure, {
      liveId,
      status: 'suspended-risk',
      code: 'suspended-risk',
      meaning: 'TikTok refused the reading',
      at: 1_796_000_002_000,
    })

    const result = await t.mutation(
      ingestBatch,
      batchFor(shopId, liveId, { status: 'connected', comments: [commentOf('uuid-late', 'llego tarde')] }),
    )

    // The frame was said, so its comment is kept; the transmission is not revived by it.
    expect(result.insertedComments).toBe(1)
    expect((await liveOf(t, liveId))?.status).toBe('suspended-risk')
  })
})

describe('a stopped reading stays stopped', () => {
  it('records the late frame but never turns a deliberate stop back into a connection', async () => {
    const { t, shopId, liveId } = await seeded()
    await t.mutation(stopReading, { liveId, at: 1_796_000_003_000 })

    // A window that was already in flight arrives with a frame after the operator stopped. The
    // comment was said, so it is stored; the transmission is not reopened by it.
    const result = await t.mutation(
      ingestBatch,
      batchFor(shopId, liveId, { status: 'connected', comments: [commentOf('uuid-late', 'llego tarde')] }),
    )

    expect(result.insertedComments).toBe(1)
    const after = await liveOf(t, liveId)
    expect(after?.status).toBe('disconnected')
    expect(after?.endReason).toBe('STOPPED')
  })
})

describe('the offer does not outlive the transmission (S9, L13)', () => {
  it('ends the offer in the same batch that ends the live, and writes the reading anyway', async () => {
    const { t, shopId, liveId } = await seeded()
    const { offered, idle } = await offeredCatalogue(t, shopId)
    const before = await productsOf(t)

    await t.mutation(
      ingestBatch,
      batchFor(shopId, liveId, {
        status: 'ended',
        endedAt: 1_796_000_009_000,
        endReason: 'STREAM_END',
        comments: [commentOf('uuid-1', 'hola')],
      }),
    )

    // One transition: the comment was stored and the offer was taken away by the same write.
    expect(await commentsOf(t, liveId)).toHaveLength(1)
    const after = await productsOf(t)
    expect(after.filter(row => row.active)).toEqual([])
    expect(after.find(row => row._id === offered)).toMatchObject({
      name: 'Camisa de lino',
      description: 'Talla M, color arena',
      priceMinor: 8_990_000,
      currency: 'COP',
      quantity: 12,
      active: false,
    })
    // The shop's other product is not this transition's business.
    expect(after.find(row => row._id === idle)).toEqual(before.find(row => row._id === idle))
  })

  it('leaves the offer standing while the transmission is only reconnecting', async () => {
    const { t, shopId, liveId } = await seeded()
    await offeredCatalogue(t, shopId)
    const before = await productsOf(t)

    // An attempt to read is not an ending: the live is still happening, so the offer is not the
    // writer's to take away yet.
    await t.mutation(ingestBatch, batchFor(shopId, liveId, { status: 'reconnecting' }))

    expect(await productsOf(t)).toEqual(before)
  })

  it('ends the offer when a read is suspended for risk', async () => {
    const { t, shopId, liveId } = await seeded()
    await offeredCatalogue(t, shopId)

    await t.mutation(recordFailure, {
      liveId,
      status: 'suspended-risk',
      code: 'suspended-risk',
      meaning: 'TikTok refused the reading',
      at: 1_796_000_002_000,
    })

    // A risk suspension is an ending (`classifyClose` does not retry it), so it ends the offer.
    expect((await productsOf(t)).filter(row => row.active)).toEqual([])
  })

  it('leaves the offer standing when a failure keeps the reading alive', async () => {
    const { t, shopId, liveId } = await seeded()
    await offeredCatalogue(t, shopId)
    const before = await productsOf(t)

    await t.mutation(recordFailure, {
      liveId,
      status: 'reconnecting',
      code: 'transport-down',
      meaning: 'the socket dropped and is being retried',
      at: 1_796_000_002_000,
    })

    // Nothing ended, so nothing was taken away.
    expect(await productsOf(t)).toEqual(before)
  })

  it('ends the offer when the shop supersedes the transmission', async () => {
    const { t, shopId, liveId } = await seeded()
    await offeredCatalogue(t, shopId)

    await t.mutation(supersedeReading, { liveId, at: 1_796_000_003_000 })

    expect((await liveOf(t, liveId))?.status).toBe('ended')
    expect((await productsOf(t)).filter(row => row.active)).toEqual([])
  })

  it('ends the offer when the operator stops the reading', async () => {
    const { t, shopId, liveId } = await seeded()
    await offeredCatalogue(t, shopId)

    await t.mutation(stopReading, { liveId, at: 1_796_000_003_000 })

    expect((await productsOf(t)).filter(row => row.active)).toEqual([])
  })
})

// P3 (issue #76), S1: «se vacía cuando termina». The list belongs to one transmission and the write
// that ends it is also the write that empties it — the same five endings that already take the
// offer away, in the same transaction. A cleanup in a later job would fail on its own and leave the
// next live with somebody else's products.
describe('the live’s list does not outlive the transmission (P3, S1)', () => {
  it('empties the list in the batch that ends the live, and writes the reading anyway', async () => {
    const { t, shopId, liveId } = await seeded()
    await listed(t, shopId, liveId)

    await t.mutation(
      ingestBatch,
      batchFor(shopId, liveId, {
        status: 'ended',
        endedAt: 1_796_000_009_000,
        endReason: 'STREAM_END',
        comments: [commentOf('uuid-1', 'hola')],
      }),
    )

    // One transition: the comment was stored and the list was emptied by the same write.
    expect(await commentsOf(t, liveId)).toHaveLength(1)
    expect(await lineupOf(t)).toEqual([])
  })

  it('leaves the list standing while the transmission is only reconnecting', async () => {
    const { t, shopId, liveId } = await seeded()
    await listed(t, shopId, liveId)
    const before = await lineupOf(t)

    await t.mutation(ingestBatch, batchFor(shopId, liveId, { status: 'reconnecting' }))

    // An attempt to read is not an ending: the live is still happening.
    expect(await lineupOf(t)).toEqual(before)
  })

  it('empties the list when a read is suspended for risk', async () => {
    const { t, shopId, liveId } = await seeded()
    await listed(t, shopId, liveId)

    await t.mutation(recordFailure, {
      liveId,
      status: 'suspended-risk',
      code: 'suspended-risk',
      meaning: 'TikTok refused the reading',
      at: 1_796_000_002_000,
    })

    expect(await lineupOf(t)).toEqual([])
  })

  it('leaves the list standing when a failure keeps the reading alive', async () => {
    const { t, shopId, liveId } = await seeded()
    await listed(t, shopId, liveId)
    const before = await lineupOf(t)

    await t.mutation(recordFailure, {
      liveId,
      status: 'reconnecting',
      code: 'transport-down',
      meaning: 'the socket dropped and is being retried',
      at: 1_796_000_002_000,
    })

    expect(await lineupOf(t)).toEqual(before)
  })

  it('empties the list when the shop supersedes the transmission', async () => {
    const { t, shopId, liveId } = await seeded()
    await listed(t, shopId, liveId)

    await t.mutation(supersedeReading, { liveId, at: 1_796_000_003_000 })

    expect(await lineupOf(t)).toEqual([])
  })

  it('empties the list when the operator stops the reading', async () => {
    const { t, shopId, liveId } = await seeded()
    await listed(t, shopId, liveId)

    await t.mutation(stopReading, { liveId, at: 1_796_000_003_000 })

    expect(await lineupOf(t)).toEqual([])
  })

  it('empties only the entries of the transmission that ended', async () => {
    const { t, shopId, liveId } = await seeded()
    await listed(t, shopId, liveId)
    // Another transmission of the same shop, and another shop's transmission: neither is ending
    // here, so neither loses its list.
    const otherLive = await t.run(async ctx =>
      ctx.db.insert('lives', {
        shopId,
        roomId: '7799999999999999999',
        channelHandle: 'synthetic_user_1',
        status: 'connected' as const,
        startedAt: 1_795_000_000_000,
      }),
    )
    const otherProduct = await listed(t, shopId, otherLive, 'Pantalón sastre')
    const otherShop = await t.run(async ctx =>
      ctx.db.insert('shops', {
        ownerId: 'https://fixture.clerk.accounts.dev|user_other',
        name: 'Tienda Dos',
        description: 'Ropa urbana',
        categorySlugs: ['ropa-y-accesorios'],
        paymentMethodSlugs: ['nequi'],
        paymentData: [{ slug: 'nequi', value: '3001234567' }],
        whatsapp: { dialCode: '+57', number: '3001234567' },
        wizardCompletedAt: 1,
        updatedAt: 1,
      }),
    )
    const theirLive = await t.run(async ctx =>
      ctx.db.insert('lives', {
        shopId: otherShop,
        roomId: '7788888888888888888',
        channelHandle: 'otra.cuenta',
        status: 'connected' as const,
        startedAt: 1_795_000_000_000,
      }),
    )
    const theirProduct = await listed(t, otherShop, theirLive, 'Cinturón de cuero')

    await t.mutation(stopReading, { liveId, at: 1_796_000_003_000 })

    expect((await lineupOf(t)).map(row => row.productId)).toEqual([otherProduct, theirProduct])
  })

  // S8: an ending empties the live's list and nothing else. A prepared row is not the ended live's
  // — it belongs to no transmission — so the shop can keep preparing while its live is over, and
  // the shop's next live is assembled from exactly what is left.
  it('keeps the prepared rows of the shop and of every other shop while the live’s rows go', async () => {
    const { t, shopId, liveId } = await seeded()
    const listedProduct = await listed(t, shopId, liveId)
    const preparedProduct = await prepared(t, shopId, 'Pantalón sastre')
    // A second shop, with no transmission at all: its prepared list is the case S8 names.
    const otherShop = await t.run(async ctx =>
      ctx.db.insert('shops', {
        ownerId: 'https://fixture.clerk.accounts.dev|user_other',
        name: 'Tienda Dos',
        description: 'Ropa urbana',
        categorySlugs: ['ropa-y-accesorios'],
        paymentMethodSlugs: ['nequi'],
        paymentData: [{ slug: 'nequi', value: '3001234567' }],
        whatsapp: { dialCode: '+57', number: '3001234567' },
        wizardCompletedAt: 1,
        updatedAt: 1,
      }),
    )
    const theirPrepared = await prepared(t, otherShop, 'Cinturón de cuero')

    await t.mutation(stopReading, { liveId, at: 1_796_000_003_000 })

    expect(await lineupOf(t)).toEqual([
      expect.objectContaining({ shopId, productId: preparedProduct }),
      expect.objectContaining({ shopId: otherShop, productId: theirPrepared }),
    ])
    // The ended live's row is gone, and nothing of it was turned into a prepared copy: each live is
    // assembled again, which is the consequence S8 assumes.
    expect((await lineupOf(t)).map(row => row.productId)).not.toContain(listedProduct)
    expect((await lineupOf(t)).every(row => row.liveId === undefined)).toBe(true)
  })
})

// S8: preparing the list happens before the transmission, so the write that makes a transmission a
// live being read is also the write that hands the shop's prepared rows to that live. It is the same
// place the four endings empty the list from, which is why the list has exactly two moments in its
// life: adopted when the reading opens, emptied when it ends.
describe('a live starting adopts the shop’s prepared list (S8)', () => {
  it('turns the prepared rows into the live’s rows in the batch that opens the reading', async () => {
    const { t, shopId } = await seeded()
    const one = await prepared(t, shopId, 'Camisa de lino', 0)
    const two = await prepared(t, shopId, 'Pantalón sastre', 1)
    // A transmission opened but not yet read: `reconnecting`, the state `openTransmission` writes.
    const liveId = await t.mutation(openTransmission, {
      shopId,
      channelHandle: 'synthetic_user_1',
      roomId: '7799999999999999900',
      now: 1_796_000_000_000,
    })
    // A reconnect is not a live: the prepared list stays prepared while the reading is attempted.
    expect((await lineupOf(t)).map(row => row.liveId)).toEqual([undefined, undefined])

    await t.mutation(ingestBatch, batchFor(shopId, liveId, { comments: [commentOf('uuid-1', 'hola')] }))

    // One transition: the comment was stored and the prepared rows became this live's rows, in the
    // order the catalogue prepared them.
    expect(await commentsOf(t, liveId)).toHaveLength(1)
    expect((await lineupOf(t)).map(row => [row.productId, row.liveId, row.order])).toEqual([
      [one, liveId, 0],
      [two, liveId, 1],
    ])
  })

  it('adopts the prepared rows after the ones the transmission already holds', async () => {
    const { t, shopId } = await seeded()
    // G1 (issue #84), S4: the transmission already exists, so it is reopened and not born — the case
    // needs an empty prepared list at that moment, and a reopen is never refused. `reconnecting` is
    // the state of a reading being attempted, which this batch turns into `connected`.
    const liveId = await t.run(async ctx =>
      ctx.db.insert('lives', {
        shopId,
        roomId: '7799999999999999901',
        channelHandle: 'synthetic_user_1',
        status: 'reconnecting' as const,
        startedAt: 1_796_000_000_000,
      }),
    )
    // A live being read again keeps what it already listed; the prepared row goes after it, never
    // on the position it held in the prepared list.
    const already = await listed(t, shopId, liveId, 'Camisa de lino')
    const next = await prepared(t, shopId, 'Pantalón sastre', 0)

    await t.mutation(ingestBatch, batchFor(shopId, liveId))

    expect((await lineupOf(t)).map(row => [row.productId, row.liveId, row.order])).toEqual([
      [already, liveId, 0],
      [next, liveId, 1],
    ])
  })

  it('adopts only the entries of the shop that started reading', async () => {
    const { t, shopId } = await seeded()
    const mine = await prepared(t, shopId, 'Camisa de lino')
    const otherShop = await t.run(async ctx =>
      ctx.db.insert('shops', {
        ownerId: 'https://fixture.clerk.accounts.dev|user_other',
        name: 'Tienda Dos',
        description: 'Ropa urbana',
        categorySlugs: ['ropa-y-accesorios'],
        paymentMethodSlugs: ['nequi'],
        paymentData: [{ slug: 'nequi', value: '3001234567' }],
        whatsapp: { dialCode: '+57', number: '3001234567' },
        wizardCompletedAt: 1,
        updatedAt: 1,
      }),
    )
    const theirs = await prepared(t, otherShop, 'Cinturón de cuero')
    const liveId = await t.mutation(openTransmission, {
      shopId,
      channelHandle: 'synthetic_user_1',
      roomId: '7799999999999999902',
      now: 1_796_000_000_000,
    })

    await t.mutation(ingestBatch, batchFor(shopId, liveId))

    // The other shop's prepared list is untouched: adoption is scoped to the shop of the reading.
    const adopted = new Map((await lineupOf(t)).map(row => [row.productId, row.liveId]))
    expect(adopted.get(mine)).toBe(liveId)
    expect(adopted.get(theirs)).toBeUndefined()
  })
})


// V5 (issue #112): the ranking of the room is worth keeping — who was on top and with how much —
// but not the pictures. Each entry carries `avatarUrl` and `profilePictureUrl` as the same signed
// string, and TikTok sets an `x-expires` two days out: a historical row can never use them, while
// `secUid` is the stable handle an API can be asked about later.
describe('ingestBatch — the ranking keeps no picture (V5, #112)', () => {
  const topViewer = (overrides: Record<string, unknown> = {}) => ({
    rank: 1,
    score: 4,
    user: {
      id: '148738381298937856',
      uniqueId: 'eimimallmagomez',
      nickname: 'Amy by Dalustore',
      secUid: 'MS4wLjABAAAARzjyMHyWRdLRmt_GrWSqxipixFJfE_EKYIELrkzK1So',
      avatarUrl: 'https://p16-common-sign.tiktokcdn.com/avt.webp?x-expires=1796925600&x-signature=A',
      profilePictureUrl: 'https://p16-common-sign.tiktokcdn.com/avt.webp?x-expires=1796925600&x-signature=A',
      enigmaInfo: { isEnigmaMaskOn: false },
      ...overrides,
    },
  })

  const rankingFrame = (topViewers: unknown[], extra: Record<string, unknown> = {}) => ({
    type: 'roomUserSeq',
    eventAt: 1_796_000_000_000,
    receivedAt: 1_796_000_000_040,
    payload: {
      event: 'roomUserSeq',
      data: {
        type: 'roomUserSeq',
        createTime: 1_796_000_000_000,
        msgId: '7716994918878776854',
        timestamp: 1_796_000_000_700,
        viewerCount: 45,
        totalViewers: 1_710,
        topViewers,
        ...extra,
      },
    },
  })

  it('stores the ranking with who and how much, and without the two avatar urls', async () => {
    const { t, shopId, liveId } = await seeded()

    await t.mutation(ingestBatch, batchFor(shopId, liveId, { events: [rankingFrame([topViewer()])] as never }))

    const [row] = await eventsOf(t, liveId)
    const data = (row.payload as any).data
    expect(data.topViewers).toEqual([
      {
        rank: 1,
        score: 4,
        user: {
          id: '148738381298937856',
          uniqueId: 'eimimallmagomez',
          nickname: 'Amy by Dalustore',
          secUid: 'MS4wLjABAAAARzjyMHyWRdLRmt_GrWSqxipixFJfE_EKYIELrkzK1So',
          enigmaInfo: { isEnigmaMaskOn: false },
        },
      },
    ])
    expect(data.topViewers[0].user).not.toHaveProperty('avatarUrl')
    expect(data.topViewers[0].user).not.toHaveProperty('profilePictureUrl')
  })

  it('keeps every other field of the frame exactly as it arrived', async () => {
    const { t, shopId, liveId } = await seeded()

    await t.mutation(ingestBatch, batchFor(shopId, liveId, { events: [rankingFrame([topViewer()])] as never }))

    const [row] = await eventsOf(t, liveId)
    const data = (row.payload as any).data
    // The audience the transmission reports comes from these two, so they must survive untouched.
    expect(data.viewerCount).toBe(45)
    expect(data.totalViewers).toBe(1_710)
    expect(data.createTime).toBe(1_796_000_000_000)
    expect(data.msgId).toBe('7716994918878776854')
    expect(data.timestamp).toBe(1_796_000_000_700)
    expect(data.type).toBe('roomUserSeq')
    expect((row.payload as any).event).toBe('roomUserSeq')
  })

  it('does not invent fields a ranked user never carried', async () => {
    const { t, shopId, liveId } = await seeded()
    const bare = { rank: 2, score: 1, user: { id: '1', uniqueId: 'u', nickname: 'N' } }

    await t.mutation(ingestBatch, batchFor(shopId, liveId, { events: [rankingFrame([bare])] as never }))

    const [row] = await eventsOf(t, liveId)
    const kept = (row.payload as any).data.topViewers[0]
    expect(kept).toEqual({ rank: 2, score: 1, user: { id: '1', uniqueId: 'u', nickname: 'N' } })
    expect(kept.user).not.toHaveProperty('enigmaInfo')
    expect(kept.user).not.toHaveProperty('secUid')
  })

  it('leaves a frame with no ranking alone instead of adding an empty one', async () => {
    const { t, shopId, liveId } = await seeded()
    const frame = rankingFrame([])
    delete (frame.payload.data as Record<string, unknown>).topViewers

    await t.mutation(ingestBatch, batchFor(shopId, liveId, { events: [frame] as never }))

    const [row] = await eventsOf(t, liveId)
    expect((row.payload as any).data).not.toHaveProperty('topViewers')
  })

  // Criterio 4 de #112, medido con el mismo método que el issue —la longitud del payload guardado—
  // pero dentro del test, para que no dependa de volver a medir un vivo.
  it('stores a five-viewer frame under the size the issue promised', async () => {
    const { t, shopId, liveId } = await seeded()
    const five = Array.from({ length: 5 }, (_, index) => topViewer({ rank: index + 1, score: 10 - index }))
    const frame = rankingFrame(five)

    await t.mutation(ingestBatch, batchFor(shopId, liveId, { events: [frame] as never }))

    const [row] = await eventsOf(t, liveId)
    const stored = JSON.stringify(row.payload).length
    // ≤ 1.500 B: lo que mide una fila recortada con el ranking completo (hoy, en un vivo real, 4.448 B).
    expect(stored).toBeLessThanOrEqual(1500)
    // Y el mismo frame sin recortar pesa más de la mitad otra vez: eso es lo que este recorte ahorra.
    expect(JSON.stringify(frame.payload).length).toBeGreaterThan(stored * 1.5)
  })

  it('still records the audience the frame reported, from the same batch', async () => {
    const { t, shopId, liveId } = await seeded()

    await t.mutation(ingestBatch, batchFor(shopId, liveId, { events: [rankingFrame([topViewer()])] as never }))

    // The trim is a write-time concern: `viewersFrom` reads the batch, so the audience is the same
    // number it was before the trim existed.
    expect((await runtimeOf(t, liveId))?.viewers).toEqual({ viewerCount: 45, totalViewers: 1_710 })
  })
})

// V8 (issue #119), S1, S2, S8: the trigger of the archive, exercised from the four writes that end a
// transmission. Nothing here asserts on the scheduler itself: the bucket is stubbed and the queue is
// drained with fake timers, so what each case proves is the observable one — the live really ends up
// archived because the route ended it, and a second enqueue does not write a second file.
//
// `liveArchive.archiveLive` had no caller at all before this (L3 of the task): one of seventeen
// transmissions in `polite-parrot-887` had an `archivedAt`, and it was the one archived by hand. A
// route missing from this block is a live that never archives, which is why each of the four has its
// own case instead of one case covering the helper.

const ARCHIVE_ENV = ['R2_ACCOUNT_ID', 'R2_BUCKET', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY'] as const
const savedArchiveEnv = new Map<string, string | undefined>()

beforeEach(() => {
  for (const name of ARCHIVE_ENV) savedArchiveEnv.set(name, process.env[name])
})

afterEach(() => {
  for (const name of ARCHIVE_ENV) {
    const value = savedArchiveEnv.get(name)
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
  vi.unstubAllGlobals()
})

/** The four variables the action needs before it touches the network at all (S7 of #116). */
function configureR2() {
  process.env.R2_ACCOUNT_ID = 'acct'
  process.env.R2_BUCKET = 'livefy-archive'
  process.env.R2_ACCESS_KEY_ID = 'key-id'
  process.env.R2_SECRET_ACCESS_KEY = 'secret'
}

/** The network, replaced: every PUT is recorded and answered with `status`. */
function stubBucket(status = 200) {
  const calls: { url: string; method: string }[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input as string, init)
      calls.push({ url: request.url, method: request.method })
      return new Response(status === 200 ? null : 'denied', { status })
    }),
  )
  return calls
}

/**
 * A start time of this block's own, and the reason it exists: an archive's prefix is
 * `shop=<id>/live=<stamp>/`, and `convexTest` numbers documents with the same counter in every
 * instance — so every case in this file shares a shop id. The stamp is what makes this
 * transmission's three objects filterable: a live another case ended still has its `runAfter(0, …)`
 * on the real clock and can write while this queue drains.
 */
const STARTED_AT = 1_796_000_123_000

const archivePutsOf = (calls: { url: string; method: string }[], shopId: Id<'shops'>) =>
  calls.filter(call => call.url.includes(archivePrefixOf(shopId, STARTED_AT)))

/** Moves the transmission under test onto this block's start time, so its prefix is its own. */
async function startAt(t: Test, liveId: Id<'lives'>) {
  await t.run(async ctx => ctx.db.patch(liveId, { startedAt: STARTED_AT }))
}

/**
 * Runs one write and then the archive it enqueued. `runAfter(0, …)` is a timer, so the queue is
 * driven with fake timers — the way `liveEventsRetention.test.ts` runs the purge chain — and only
 * what the route put in it runs.
 */
async function archiveQueue(t: Test, run: () => Promise<unknown>) {
  vi.useFakeTimers()
  try {
    await run()
    await t.finishAllScheduledFunctions(vi.runAllTimers)
  } finally {
    vi.useRealTimers()
  }
}

describe('every ending schedules the archive (V8, S1)', () => {
  // V9 (issue #124): the trigger is off by default now; this block is precisely the wiring that has
  // to keep working when it is turned back on, so it runs with the switch on.
  beforeEach(() => setArchiveOnClose(true))
  afterEach(() => setArchiveOnClose(false))
  it('archives the transmission the batch that ends it closes, and enqueues nothing while it runs', async () => {
    configureR2()
    const calls = stubBucket()
    const { t, shopId, liveId } = await seeded()
    await startAt(t, liveId)

    // An attempt to read is not an ending: the batch writes, and the queue stays empty.
    await archiveQueue(t, () => t.mutation(ingestBatch, batchFor(shopId, liveId, { status: 'reconnecting' })))
    expect(archivePutsOf(calls, shopId)).toHaveLength(0)
    expect((await liveOf(t, liveId))?.archivedAt).toBeUndefined()

    await archiveQueue(t, () =>
      t.mutation(
        ingestBatch,
        batchFor(shopId, liveId, { status: 'ended', endedAt: 1_796_000_009_000, endReason: 'STREAM_END' }),
      ),
    )

    // The three objects of the archive, and the pointer only after them.
    expect(archivePutsOf(calls, shopId).map(call => call.method)).toEqual(['PUT', 'PUT', 'PUT'])
    const live = await liveOf(t, liveId)
    expect(typeof live?.archivedAt).toBe('number')
    expect(live?.archivePrefix).toBe(archivePrefixOf(shopId, STARTED_AT))
  })

  it('archives the transmission the shop supersedes', async () => {
    configureR2()
    const calls = stubBucket()
    const { t, shopId, liveId } = await seeded()
    await startAt(t, liveId)

    await archiveQueue(t, () => t.mutation(supersedeReading, { liveId, at: 1_796_000_003_000 }))

    expect(archivePutsOf(calls, shopId)).toHaveLength(3)
    const live = await liveOf(t, liveId)
    expect(live?.endReason).toBe('SUPERSEDED')
    expect(typeof live?.archivedAt).toBe('number')
    expect(live?.archivePrefix).toBe(archivePrefixOf(shopId, STARTED_AT))
  })

  it('archives the transmission a failure ends, and not the one whose failure keeps it alive', async () => {
    configureR2()
    const calls = stubBucket()
    const { t, shopId, liveId } = await seeded()
    await startAt(t, liveId)

    // `reconnecting` is a read being retried, not an ending: no archive is enqueued.
    await archiveQueue(t, () =>
      t.mutation(recordFailure, {
        liveId,
        status: 'reconnecting',
        code: 'transport-down',
        meaning: 'the socket dropped and is being retried',
        at: 1_796_000_002_000,
      }),
    )
    expect(archivePutsOf(calls, shopId)).toHaveLength(0)
    expect((await liveOf(t, liveId))?.archivedAt).toBeUndefined()

    await archiveQueue(t, () =>
      t.mutation(recordFailure, {
        liveId,
        status: 'suspended-risk',
        code: 'suspended-risk',
        meaning: 'TikTok refused the reading',
        at: 1_796_000_003_000,
      }),
    )
    expect(archivePutsOf(calls, shopId)).toHaveLength(3)
    expect(typeof (await liveOf(t, liveId))?.archivedAt).toBe('number')
  })

  it('archives the transmission the operator stops', async () => {
    configureR2()
    const calls = stubBucket()
    const { t, shopId, liveId } = await seeded()
    await startAt(t, liveId)

    await archiveQueue(t, () => t.mutation(stopReading, { liveId, at: 1_796_000_003_000 }))

    expect(archivePutsOf(calls, shopId)).toHaveLength(3)
    const live = await liveOf(t, liveId)
    expect(live).toMatchObject({ status: 'disconnected', endReason: 'STOPPED' })
    expect(typeof live?.archivedAt).toBe('number')
  })

  // The public door, and the ending that actually happens most: `liveIngest:finish` is what
  // `src/lib/ingest-client.ts` calls when the vendor announces the end of the stream, so a trigger
  // missing here would leave the ordinary case — a live that simply finished — without an archive.
  it('archives the transmission the vendor ends, through the public finish', async () => {
    configureR2()
    const calls = stubBucket()
    const { t, shopId, liveId } = await seeded()
    await startAt(t, liveId)

    await archiveQueue(t, () => t.withIdentity(operator('user_first')).mutation(finish, { liveId }))

    expect(archivePutsOf(calls, shopId)).toHaveLength(3)
    const live = await liveOf(t, liveId)
    expect(live).toMatchObject({ status: 'ended', endReason: 'STREAM_END' })
    expect(typeof live?.archivedAt).toBe('number')
    expect(live?.archivePrefix).toBe(archivePrefixOf(shopId, STARTED_AT))
  })

  // S2: no deduplication state is added for this. Two jobs for one transmission are harmless — the
  // prefix comes from `startedAt` and `markArchived` is a patch — so the guarantee is #116's, and
  // this is what proves it holds through the trigger: two archives, three objects.
  it('does not write a second archive when the same transmission is enqueued twice', async () => {
    configureR2()
    const calls = stubBucket()
    const { t, shopId, liveId } = await seeded()
    await startAt(t, liveId)

    // One queue holding two jobs for the same live: the operator's stop, twice.
    vi.useFakeTimers()
    try {
      await t.mutation(stopReading, { liveId, at: 1_796_000_003_000 })
      await t.mutation(stopReading, { liveId, at: 1_796_000_004_000 })
      await t.finishAllScheduledFunctions(vi.runAllTimers)
    } finally {
      vi.useRealTimers()
    }

    // Two runs wrote the same three keys: one prefix, never two.
    expect(archivePutsOf(calls, shopId)).toHaveLength(6)
    expect(new Set(archivePutsOf(calls, shopId).map(call => call.url)).size).toBe(3)
    const live = await liveOf(t, liveId)
    expect(typeof live?.archivedAt).toBe('number')
    expect(live?.archivePrefix).toBe(archivePrefixOf(shopId, STARTED_AT))
    expect((await t.run(async ctx => ctx.db.query('archiveFailures').collect()))).toHaveLength(0)
  })
})
