// @vitest-environment node
/// <reference types="vite/client" />
import { describe, expect, it } from 'vitest'
import { convexTest } from 'convex-test'
import { makeFunctionReference } from 'convex/server'
import schema from './schema'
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
    // The envelope is kept as it arrived: that is what makes an unmodelled type readable later.
    expect(stored[0].payload).toEqual({ event: 'member', data: { type: 'member' } })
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

    expect((await liveOf(t, liveId))?.stats).toMatchObject({ comments: 1 })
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

    expect((await liveOf(t, liveId))?.stats).toEqual({ comments: 3, gifts: 1, likes: 2, members: 1, shares: 1 })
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
    const ended = await liveOf(t, liveId)
    expect(ended).toMatchObject({
      status: 'ended',
      endedAt: 1_796_000_009_000,
      endReason: 'STREAM_END',
      lastEventAt: 1_796_000_008_000,
      viewers: { viewerCount: 12 },
    })

    // The next batch only says how the reading continued: the end it never observed stays written.
    await t.mutation(ingestBatch, batchFor(shopId, liveId, { status: 'reconnecting', sequenceStart: 1 }))
    const after = await liveOf(t, liveId)
    expect(after).toMatchObject({
      status: 'reconnecting',
      endedAt: 1_796_000_009_000,
      endReason: 'STREAM_END',
      lastEventAt: 1_796_000_008_000,
      viewers: { viewerCount: 12 },
    })
    expect(after).not.toHaveProperty('failure')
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
    const before = await liveOf(t, liveId)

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
    // A failure is a fact about the read, not a rewrite of the transmission: the comments it did
    // read, their counters and its timestamps stay exactly as they were.
    expect(after?.stats).toEqual(before?.stats)
    expect(after?.lastEventAt).toBe(before?.lastEventAt)
    expect(after?.endedAt).toBe(before?.endedAt)
    expect(await commentsOf(t, liveId)).toHaveLength(1)
  })
})