// @vitest-environment node
/// <reference types="vite/client" />
import { describe, expect, it } from 'vitest'
import { convexTest } from 'convex-test'
import { makeFunctionReference } from 'convex/server'
import schema from './schema'
import type { Id } from './_generated/dataModel'
import { normalizeUser } from './lib/liveIngest'

const modules = { ...import.meta.glob('./**/*.ts'), './_generated/schema.ts': () => import('./schema') }

// T1 (issue #58, R3.3): the rail's one answer. The query takes no arguments — the shop is derived
// from the authenticated identity on the server — so the reference is declared here, because
// `_generated/api.d.ts` only gains `liveFeed` on a codegen/deploy run and this change must not
// deploy. Same pattern `lives.test.ts` and `liveIngestWrites.test.ts` already use.
type Status = 'connected' | 'reconnecting' | 'offline' | 'suspended-risk' | 'disconnected' | 'ended'

type FeedComment = {
  id: string
  handle: string
  nickname: string
  avatarUrl?: string
  text: string
  sentAt: number
  language?: string
}

type FeedLive = {
  liveId: string
  channelHandle: string
  status: Status
  startedAt: number
  endedAt?: number
  endReason?: string
  failure?: { code: string; meaning: string; at: number }
  comments: number
}

type Feed = { live: FeedLive | null; comments: FeedComment[]; timeline: FeedRow[]; hasMore: boolean }

// The timeline row, as the query returns it: the three shapes of `lib/liveTimeline`'s union, with the
// person flattened to what the rail draws. A join is not one of them (R3.6, issue #68): the frame is
// stored, and the rail no longer draws it.
type FeedUser = { userId: string; handle: string; nickname: string; avatarUrl?: string; secUid?: string; isAnonymous: boolean; level?: number }

type FeedRow =
  | { kind: 'comment'; id: string; at: number; user: FeedUser | null; text: string; language?: string }
  | { kind: 'gift'; id: string; at: number; user: FeedUser | null; giftName: string; diamondCount?: number; repeatCount: number }
  | { kind: 'like'; id: string; at: number; user: FeedUser | null; likeCount?: number; totalLikes?: number }

const feed = makeFunctionReference<'query', Record<string, never>, Feed>('liveFeed:feed')

const ISSUER = 'https://fixture.clerk.accounts.dev'
const operator = (subject: string) => ({ issuer: ISSUER, subject, tokenIdentifier: `${ISSUER}|${subject}` })
const first = operator('user_first')
const second = operator('user_second')

const shopRow = (ownerId: string, handle?: string) => ({
  ownerId,
  name: 'Tienda Uno',
  description: 'Ropa urbana',
  categorySlugs: ['ropa-y-accesorios'],
  paymentMethodSlugs: ['nequi'],
  paymentData: [{ slug: 'nequi', value: '3001234567' }],
  whatsapp: { dialCode: '+57', number: '3001234567' },
  ...(handle === undefined ? {} : { tiktokBotHandle: handle }),
  wizardCompletedAt: 1,
  updatedAt: 1,
})

type Test = ReturnType<typeof convexTest>

async function seeded(row: ReturnType<typeof shopRow>) {
  const t: Test = convexTest(schema, modules)
  const shopId = await t.run(async ctx => ctx.db.insert('shops', row))
  return { t, shopId }
}

// One transmission as the reading would have left it. `roomId` is the vendor's, and it is what the
// dashboard already publishes to the screen as `liveId`.
//
// V4 (issue #110): the counters are not here. A batch writes them to `liveRuntime`, so a case that
// wants a counted live inserts one with `counted` below.
type LiveRow = {
  shopId: Id<'shops'>
  roomId: string
  channelHandle: string
  status: Status
  startedAt: number
  endedAt?: number
  endReason?: string
  failure?: { code: string; meaning: string; at: number }
}

const liveRow = (
  shopId: Id<'shops'>,
  startedAt: number,
  overrides: Partial<{ roomId: string; status: Status }> = {},
): LiveRow => ({
  shopId,
  roomId: overrides.roomId ?? `room-${startedAt}`,
  channelHandle: 'balespi.import1',
  status: overrides.status ?? 'connected',
  startedAt,
})

async function transmission(t: Test, row: LiveRow) {
  return await t.run(async ctx => ctx.db.insert('lives', row))
}

/** V4: the document a written batch keeps the counters in — one per transmission. */
async function counted(t: Test, liveId: Id<'lives'>, comments: number) {
  return await t.run(async ctx =>
    ctx.db.insert('liveRuntime', {
      liveId,
      stats: { comments, gifts: 0, likes: 0, members: 0, shares: 0 },
    }),
  )
}

const user = (handle: string) => ({
  userId: `uid-${handle}`,
  handle,
  nickname: handle.toUpperCase(),
  avatarUrl: `https://example.test/${handle}.jpg`,
  isAnonymous: false,
})

// The person inside an interaction frame, in the vendor's own field names: `payload.data.user` is the
// raw object an old-shape row still carries. It is a fixture of the old shape, not something the
// projection reads (S4): the fixture below is the same person as the `user` column.
const giftUser = { id: 'uid-gifter', uniqueId: 'gifter', nickname: 'Gifter', isAnonymous: false }

// The same person as `liveEvents.user` stores them, which is what the projection reads now (S4): the
// writer normalizes the frame's own `data.user` into the column.
const gifter = normalizeUser(giftUser)
if (gifter === null) throw new Error('the fixture gift user is not a person a vendor frame could name')

const commentRow = (
  shopId: Id<'shops'>,
  liveId: Id<'lives'>,
  sentAt: number,
  overrides: Partial<{ direction: 'in' | 'out'; text: string; handle: string; deletedAt: number }> = {},
) => ({
  shopId,
  liveId,
  messageUuid: `uuid-${sentAt}`,
  user: user(overrides.handle ?? 'ana'),
  comment: overrides.text ?? `comentario ${sentAt}`,
  language: 'es',
  sentAt,
  receivedAt: sentAt + 5,
  direction: overrides.direction ?? ('in' as const),
  ...(overrides.deletedAt === undefined ? {} : { deletedAt: overrides.deletedAt }),
})

async function said(t: Test, row: ReturnType<typeof commentRow>) {
  await t.run(async ctx => ctx.db.insert('liveComments', row))
}

// One stored non-comment frame, as the reading leaves it: the payload is the vendor envelope itself
// (`{ event, data }`), unmodelled on purpose, which is what the projection reads.
const eventRow = (
  shopId: Id<'shops'>,
  liveId: Id<'lives'>,
  type: string,
  eventAt: number,
  data: Record<string, unknown> = {},
) => ({
  shopId,
  liveId,
  type,
  sequence: eventAt,
  eventAt,
  receivedAt: eventAt + 5,
  payload: { event: type, data },
})

async function happened(t: Test, row: ReturnType<typeof eventRow>) {
  await t.run(async ctx => ctx.db.insert('liveEvents', row))
}

// The code the screen paints: a refusal is a rejection with a payload, never a silent answer.
async function rejection(run: () => Promise<unknown>) {
  try {
    await run()
  } catch (error) {
    return (error as { data?: unknown }).data
  }
  throw new Error('the backend accepted a call it had to refuse')
}

describe('liveFeed.feed — the caller cannot name a shop', () => {
  it('rejects a caller whose own shop does not exist, the way the dashboard does', async () => {
    const { t } = await seeded(shopRow(second.tokenIdentifier, 'balespi.import1'))

    // S6: there is no argument to point at the shop that exists, so the refusal is the whole answer.
    expect(await rejection(() => t.withIdentity(first).query(feed, {}))).toEqual({
      code: 'shop-not-found',
      field: 'shopId',
    })
  })
})

describe('liveFeed.feed — a shop that never had a transmission', () => {
  it('answers no live, no comments and no more, without inventing a transmission', async () => {
    const { t } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))

    expect(await t.withIdentity(first).query(feed, {})).toEqual({ live: null, comments: [], timeline: [], hasMore: false })
  })
})

describe('liveFeed.feed — the transmission the rail speaks about', () => {
  it('answers the newest transmission of the shop', async () => {
    const { t, shopId } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))
    await transmission(t, liveRow(shopId, 1_000, { roomId: 'room-old', status: 'ended' }))
    await transmission(t, liveRow(shopId, 2_000, { roomId: 'room-new' }))

    const answer = await t.withIdentity(first).query(feed, {})

    expect(answer.live?.liveId).toBe('room-new')
    expect(answer.live?.startedAt).toBe(2_000)
    expect(answer.live?.channelHandle).toBe('balespi.import1')
    expect(answer.live?.status).toBe('connected')
  })

  it('carries the failure, the end and the reading’s own counter when it has them', async () => {
    const { t, shopId } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))
    const liveId = await transmission(t, {
      ...liveRow(shopId, 1_000, { status: 'suspended-risk' }),
      endedAt: 1_500,
      endReason: 'CLOSE_REASON',
      failure: { code: 'plan-gate', meaning: 'the plan does not include reading', at: 1_400 },
    })
    await counted(t, liveId, 7)

    const answer = await t.withIdentity(first).query(feed, {})

    expect(answer.live).toMatchObject({
      endedAt: 1_500,
      endReason: 'CLOSE_REASON',
      failure: { code: 'plan-gate', meaning: 'the plan does not include reading', at: 1_400 },
      comments: 7,
    })
  })

  it('counts no comments when the transmission kept no counters', async () => {
    const { t, shopId } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))
    await t.run(async ctx =>
      ctx.db.insert('lives', {
        shopId,
        roomId: 'room-1',
        channelHandle: 'balespi.import1',
        status: 'connected',
        startedAt: 1_000,
      }),
    )

    const answer = await t.withIdentity(first).query(feed, {})

    expect(answer.live?.comments).toBe(0)
  })
})

describe('liveFeed.feed — the comments, in the order the rail renders them', () => {
  it('answers the inbound comments ascending by sentAt and leaves the shop’s own out', async () => {
    const { t, shopId } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))
    const liveId = await transmission(t, liveRow(shopId, 1_000))
    await said(t, commentRow(shopId, liveId, 300, { text: 'tercero' }))
    await said(t, commentRow(shopId, liveId, 100, { text: 'primero' }))
    await said(t, commentRow(shopId, liveId, 200, { text: 'segundo' }))
    await said(t, commentRow(shopId, liveId, 150, { text: 'respuesta nuestra', direction: 'out' }))

    const answer = await t.withIdentity(first).query(feed, {})

    expect(answer.comments.map(comment => comment.text)).toEqual(['primero', 'segundo', 'tercero'])
    expect(answer.comments.map(comment => comment.sentAt)).toEqual([100, 200, 300])
    // The author and the time travel flattened: the rail shows those two, never the account.
    expect(answer.comments[0]).toMatchObject({ handle: 'ana', nickname: 'ANA', sentAt: 100 })
    expect(typeof answer.comments[0].id).toBe('string')
    expect(answer.hasMore).toBe(false)
  })

  it('takes the newest 40 and says there are more only when a 41st came back', async () => {
    const withMany = async (total: number) => {
      const { t, shopId } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))
      const liveId = await transmission(t, liveRow(shopId, 1_000))
      for (let index = 1; index <= total; index += 1) {
        await said(t, commentRow(shopId, liveId, index))
      }
      return await t.withIdentity(first).query(feed, {})
    }

    const fortyOne = await withMany(41)

    expect(fortyOne.comments).toHaveLength(40)
    expect(fortyOne.hasMore).toBe(true)
    // The oldest row is the one the page drops, and what remains is still ascending.
    expect(fortyOne.comments[0].sentAt).toBe(2)
    expect(fortyOne.comments[39].sentAt).toBe(41)

    const forty = await withMany(40)

    expect(forty.comments).toHaveLength(40)
    expect(forty.hasMore).toBe(false)
  })
})

describe('liveFeed.feed — a comment the platform withdrew', () => {
  // R3.7 (issue #69): the row stays, the mark is what hides it. Neither the rail nor the timeline
  // may draw it, and `hasMore` counts what the rail will actually show.
  it('draws neither the rail row nor the timeline row of a marked comment, and keeps the row', async () => {
    const { t, shopId } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))
    const liveId = await transmission(t, liveRow(shopId, 1_000))
    await counted(t, liveId, 3)
    await said(t, commentRow(shopId, liveId, 100, { text: 'primero' }))
    await said(t, commentRow(shopId, liveId, 200, { text: 'borrado', deletedAt: 250 }))
    await said(t, commentRow(shopId, liveId, 300, { text: 'tercero' }))

    const answer = await t.withIdentity(first).query(feed, {})

    expect(answer.comments.map(comment => comment.text)).toEqual(['primero', 'tercero'])
    expect(answer.timeline.filter(row => row.kind === 'comment').map(row => row.id)).toHaveLength(2)
    expect(answer.timeline.some(row => row.kind === 'comment' && row.at === 200)).toBe(false)
    expect(answer.hasMore).toBe(false)
    // The header's counter is the reading's own count of what it stored, and a withdrawal is not
    // an un-saying: it keeps reading 3.
    expect(answer.live?.comments).toBe(3)
    // Marked, not deleted: the row is still there to be audited.
    const stored = await t.run(async ctx => ctx.db.query('liveComments').collect())
    expect(stored).toHaveLength(3)
    expect(stored.filter(row => row.deletedAt !== undefined)).toHaveLength(1)
  })

  // A marked row must not be what makes the rail say there is more to read: it is not drawn, so it
  // is not part of the page it describes. Without the filter these 41 fetched rows would answer
  // `hasMore` for a page the rail can show whole.
  it('does not count a marked comment towards hasMore', async () => {
    const { t, shopId } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))
    const liveId = await transmission(t, liveRow(shopId, 1_000))
    for (let index = 1; index <= 39; index += 1) {
      await said(t, commentRow(shopId, liveId, index))
    }
    await said(t, commentRow(shopId, liveId, 40, { deletedAt: 45 }))
    await said(t, commentRow(shopId, liveId, 41, { deletedAt: 46 }))

    const answer = await t.withIdentity(first).query(feed, {})

    expect(answer.comments).toHaveLength(39)
    expect(answer.comments[38].sentAt).toBe(39)
    expect(answer.hasMore).toBe(false)
  })
})

describe('liveFeed.feed — two shops, two readings', () => {
  it('answers each shop its own transmission and its own comments', async () => {
    const t: Test = convexTest(schema, modules)
    const mineId = await t.run(async ctx => ctx.db.insert('shops', shopRow(first.tokenIdentifier, 'balespi.import1')))
    const theirsId = await t.run(async ctx => ctx.db.insert('shops', shopRow(second.tokenIdentifier, 'otra.cuenta')))
    const myLiveId = await transmission(t, liveRow(mineId, 1_000, { roomId: 'room-mine' }))
    const theirLiveId = await transmission(t, liveRow(theirsId, 1_000, { roomId: 'room-theirs' }))
    await said(t, commentRow(mineId, myLiveId, 100, { text: 'mío' }))
    await said(t, commentRow(theirsId, theirLiveId, 100, { text: 'suyo' }))

    const mine = await t.withIdentity(first).query(feed, {})
    const theirs = await t.withIdentity(second).query(feed, {})

    expect(mine.live?.liveId).toBe('room-mine')
    expect(mine.comments.map(comment => comment.text)).toEqual(['mío'])
    expect(theirs.live?.liveId).toBe('room-theirs')
    expect(theirs.comments.map(comment => comment.text)).toEqual(['suyo'])
  })
})
describe('feed — the timeline, one thread ordered by time (S1)', () => {
  it('interleaves a gift and the comments around it by their own times', async () => {
    const { t, shopId } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))
    const liveId = await transmission(t, liveRow(shopId, 1_000))
    await said(t, commentRow(shopId, liveId, 100, { text: 'primero' }))
    await happened(t, eventRow(shopId, liveId, 'gift', 200, { giftName: 'Rosa', diamondCount: 1, repeatCount: 3, user: giftUser }))
    await said(t, commentRow(shopId, liveId, 300, { text: 'tercero' }))

    const answer = await t.withIdentity(first).query(feed, {})

    expect(answer.timeline.map(row => row.kind)).toEqual(['comment', 'gift', 'comment'])
    expect(answer.timeline.map(row => row.at)).toEqual([100, 200, 300])
    expect(answer.timeline[1]).toMatchObject({ kind: 'gift', giftName: 'Rosa', diamondCount: 1, repeatCount: 3 })
    // The comment half of the timeline is the same comment the rail already draws.
    expect(answer.timeline[0]).toMatchObject({ kind: 'comment', text: 'primero', at: 100 })
  })

  // R3.6 (issue #68): a join is stored and not drawn. Both halves matter — the frame is not dropped
  // from `liveEvents`, and it never reaches the rail — so this test proves both, not just the quieter
  // one.
  it('stores a member frame and keeps it out of the timeline, while the gift and the like stay', async () => {
    const { t, shopId } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))
    const liveId = await transmission(t, liveRow(shopId, 1_000))
    const joinId = await t.run(async ctx =>
      ctx.db.insert('liveEvents', eventRow(shopId, liveId, 'member', 100, { action: 'join', user: giftUser })),
    )
    await happened(t, eventRow(shopId, liveId, 'gift', 200, { giftName: 'Rosa', repeatCount: 1, user: giftUser }))
    await happened(t, eventRow(shopId, liveId, 'like', 300, { likeCount: 4, totalLikes: 90, user: giftUser }))

    const answer = await t.withIdentity(first).query(feed, {})

    // Stored, payload included: the data is not lost, only its row is gone.
    const stored = await t.run(async ctx => ctx.db.get(joinId))
    expect(stored).toMatchObject({
      liveId,
      type: 'member',
      eventAt: 100,
      payload: { event: 'member', data: { action: 'join', user: giftUser } },
    })
    // Drawn: the gift and the like, in the order they happened, and no join between them.
    expect(answer.timeline.map(row => row.kind)).toEqual(['gift', 'like'])
    expect(answer.timeline).toMatchObject([
      { kind: 'gift', at: 200, giftName: 'Rosa' },
      { kind: 'like', at: 300, likeCount: 4, totalLikes: 90 },
    ])
  })

  it('carries a like that names nobody, because the like still happened', async () => {
    const { t, shopId } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))
    const liveId = await transmission(t, liveRow(shopId, 1_000))
    await happened(t, eventRow(shopId, liveId, 'like', 300, { likeCount: 1 }))

    const answer = await t.withIdentity(first).query(feed, {})

    expect(answer.timeline[0]).toEqual({ kind: 'like', id: expect.any(String), at: 300, user: null, likeCount: 1 })
  })
})

// S5 (issue #103): the trim is a rule of the write, not a migration. A row the previous writer
// stored — the whole vendor frame, `data.user` and `data.extras` included — keeps drawing exactly
// what it drew, because the person was always also in the `user` column. These fixtures stay in the
// old shape on purpose: rewriting them to the trimmed shape would delete the case they prove.
describe('feed — a row written before the trim still draws as it did (S5)', () => {
  it('draws an old-shape gift row exactly like the trimmed row the writer stores now', async () => {
    const { t, shopId } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))
    const liveId = await transmission(t, liveRow(shopId, 1_000))

    // The frame the previous writer stored whole: the person is in `data.user` — the copy the
    // projection used to read — and the opaque protobuf blob is still there.
    await t.run(async ctx =>
      ctx.db.insert('liveEvents', {
        ...eventRow(shopId, liveId, 'gift', 200, {
          giftName: 'Rosa',
          diamondCount: 1,
          repeatCount: 3,
          combo: 2,
          createTime: 1_796_000_000_000,
          user: giftUser,
          extras: '0a1e0801100118c0843d',
        }),
        user: gifter,
      }),
    )
    // The same gift as the writer stores it now: trimmed, the person only in the column.
    await t.run(async ctx =>
      ctx.db.insert('liveEvents', {
        ...eventRow(shopId, liveId, 'gift', 300, {
          giftName: 'Rosa',
          diamondCount: 1,
          repeatCount: 3,
          combo: 2,
          createTime: 1_796_000_000_000,
        }),
        user: gifter,
      }),
    )

    const answer = await t.withIdentity(first).query(feed, {})

    const [old, current] = answer.timeline
    expect(old).toMatchObject({ kind: 'gift', at: 200, giftName: 'Rosa', diamondCount: 1, repeatCount: 3, user: gifter })
    // S5: the untrimmed row projects to the very same item as the trimmed one — nothing is
    // reinterpreted, and the only differences are its own id and when the gift happened.
    expect(old).toEqual({ ...current, id: expect.any(String), at: 200 })
    // And the row itself is untouched: the trim applies to writes, never to rows already stored.
    const stored = await t.run(async ctx => ctx.db.query('liveEvents').collect())
    expect(stored.find(row => row.eventAt === 200)?.payload).toMatchObject({
      event: 'gift',
      data: { user: giftUser, extras: '0a1e0801100118c0843d' },
    })
  })

  it('draws an old-shape like row with both counters and the person the frame kept', async () => {
    const { t, shopId } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))
    const liveId = await transmission(t, liveRow(shopId, 1_000))
    await t.run(async ctx =>
      ctx.db.insert('liveEvents', {
        ...eventRow(shopId, liveId, 'like', 300, {
          likeCount: 4,
          totalLikes: 90,
          user: giftUser,
          extras: '0a1e0801100118c0843d',
        }),
        user: gifter,
      }),
    )

    const answer = await t.withIdentity(first).query(feed, {})

    expect(answer.timeline).toEqual([
      { kind: 'like', id: expect.any(String), at: 300, user: gifter, likeCount: 4, totalLikes: 90 },
    ])
  })
})

describe('feed — the timeline skips what it cannot draw (S5)', () => {
  it('never shows an unmodelled type, however many arrived', async () => {
    const { t, shopId } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))
    const liveId = await transmission(t, liveRow(shopId, 1_000))
    await happened(t, eventRow(shopId, liveId, 'privilegeAdvance', 100, { action: 3 }))
    await happened(t, eventRow(shopId, liveId, 'gift', 200, { giftName: 'Rosa', repeatCount: 1, user: giftUser }))

    const answer = await t.withIdentity(first).query(feed, {})

    expect(answer.timeline).toHaveLength(1)
    expect(answer.timeline[0].kind).toBe('gift')
  })

  it('drops a gift without a name and keeps the ones that have it', async () => {
    const { t, shopId } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))
    const liveId = await transmission(t, liveRow(shopId, 1_000))
    await happened(t, eventRow(shopId, liveId, 'gift', 100, { diamondCount: 5, repeatCount: 1, user: giftUser }))
    await happened(t, eventRow(shopId, liveId, 'gift', 200, { giftName: 'Rosa', repeatCount: 1, user: giftUser }))

    const answer = await t.withIdentity(first).query(feed, {})

    expect(answer.timeline.map(row => row.kind)).toEqual(['gift'])
    expect(answer.timeline[0].at).toBe(200)
  })

  it('says there is more when any source was cut at the page, and not before', async () => {
    const withEvents = async (total: number) => {
      const { t, shopId } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))
      const liveId = await transmission(t, liveRow(shopId, 1_000))
      for (let index = 1; index <= total; index += 1) {
        await happened(t, eventRow(shopId, liveId, 'like', index, { likeCount: 1, user: giftUser }))
      }
      return await t.withIdentity(first).query(feed, {})
    }

    const fortyOne = await withEvents(41)

    expect(fortyOne.timeline).toHaveLength(40)
    expect(fortyOne.timeline[0].at).toBe(2)
    expect(fortyOne.timeline[39].at).toBe(41)
    expect(fortyOne.hasMore).toBe(true)

    const forty = await withEvents(40)

    expect(forty.timeline).toHaveLength(40)
    expect(forty.hasMore).toBe(false)
  })
})

describe('feed — two shops stay isolated for the timeline as well (S6)', () => {
  it('answers each shop only its own transmission’s rows', async () => {
    const t: Test = convexTest(schema, modules)
    const mineId = await t.run(async ctx => ctx.db.insert('shops', shopRow(first.tokenIdentifier, 'balespi.import1')))
    const theirsId = await t.run(async ctx => ctx.db.insert('shops', shopRow(second.tokenIdentifier, 'otra.cuenta')))
    const myLiveId = await transmission(t, liveRow(mineId, 1_000, { roomId: 'room-mine' }))
    const theirLiveId = await transmission(t, liveRow(theirsId, 1_000, { roomId: 'room-theirs' }))
    await happened(t, eventRow(mineId, myLiveId, 'gift', 100, { giftName: 'Mío', repeatCount: 1, user: giftUser }))
    await happened(t, eventRow(theirsId, theirLiveId, 'gift', 200, { giftName: 'Suyo', repeatCount: 1, user: giftUser }))

    const mine = await t.withIdentity(first).query(feed, {})
    const theirs = await t.withIdentity(second).query(feed, {})

    expect(mine.timeline).toMatchObject([{ kind: 'gift', giftName: 'Mío', at: 100 }])
    expect(theirs.timeline).toMatchObject([{ kind: 'gift', giftName: 'Suyo', at: 200 }])
  })
})

describe('feed — the shop cannot be named by a caller (S6)', () => {
  // The query declares `args: {}`, so the shop comes from the identity and nothing else. This test
  // is what fails if someone later adds an optional id "just in case": the validator would accept
  // it, and cross-shop isolation would silently become the caller's choice. No shop is seeded
  // because the validator refuses before the handler ever looks for one.
  it('rejects an argument that tries to name a shop', async () => {
    const t = convexTest(schema, modules)

    await expect(
      t.query(feed as unknown as Parameters<typeof t.query>[0], { shopId: 'anything' } as never),
    ).rejects.toThrow(/shopId/)
  })
})

// U2a-2 (issue #104): the rail's one reactive read after it stopped subscribing to `feed`. It is the
// witness of a reading that ended somewhere else (B3, issue #96), so its whole contract is shape and
// source: the newest `lives` row of the calling shop, four facts, and no page. V4 (issue #110) also
// took the counter out of it: that number moves with every batch, and the witness must not.
type Watch = {
  status: Status
  endedAt?: number
  endReason?: string
  failure?: { code: string; meaning: string; at: number }
}

const watch = makeFunctionReference<'query', Record<string, never>, Watch | null>('liveFeed:watch')
type Counter = { comments: number }
const counterOf = makeFunctionReference<'query', Record<string, never>, Counter | null>('liveFeed:counter')

describe('liveFeed.watch — the witness, one row and nothing else', () => {
  it('answers the newest transmission of the shop with its state and no page at all', async () => {
    const { t, shopId } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))
    await transmission(t, liveRow(shopId, 1_000, { roomId: 'room-old', status: 'ended' }))
    const liveId = await transmission(t, liveRow(shopId, 2_000, { roomId: 'room-new' }))
    // A thread exists in the record; the witness must not carry a byte of it.
    await said(t, commentRow(shopId, liveId, 100))
    await happened(t, eventRow(shopId, liveId, 'gift', 200, { giftName: 'Rosa' }))

    const answer = await t.withIdentity(first).query(watch, {})

    // Exactly the facts of the live row: the shape is the promise (a few hundred bytes, not a page).
    // And no counter: that number changes every flush, so it answers from its own document (V4).
    expect(answer).toEqual({ status: 'connected' })
  })

  it('carries the end, the reason and the failure when the row has them', async () => {
    const { t, shopId } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))
    const liveId = await transmission(t, {
      ...liveRow(shopId, 1_000, { status: 'suspended-risk' }),
      endedAt: 1_500,
      endReason: 'STOPPED',
      failure: { code: 'plan-gate', meaning: 'the plan does not include reading', at: 1_400 },
    })
    // A counted live whose counter the witness still must not carry.
    await counted(t, liveId, 7)

    const answer = await t.withIdentity(first).query(watch, {})

    expect(answer).toEqual({
      status: 'suspended-risk',
      endedAt: 1_500,
      endReason: 'STOPPED',
      failure: { code: 'plan-gate', meaning: 'the plan does not include reading', at: 1_400 },
    })
    expect(await t.withIdentity(first).query(counterOf, {})).toEqual({ comments: 7 })
  })

  // The distinction the rail paints «La lectura está detenida» with: our own stop is written as
  // `disconnected` + `STOPPED`, and the vendor's end as `ended` + `STREAM_END`. The witness carries
  // both untouched, so the screen never has to guess which one happened.
  it('leaves the two endings as the writers wrote them', async () => {
    const { t, shopId } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))
    await transmission(t, { ...liveRow(shopId, 1_000, { status: 'disconnected' }), endReason: 'STOPPED' })
    expect(await t.withIdentity(first).query(watch, {})).toMatchObject({ status: 'disconnected', endReason: 'STOPPED' })

    const other = await seeded(shopRow(second.tokenIdentifier, 'otra.tienda'))
    await transmission(other.t, { ...liveRow(other.shopId, 1_000, { status: 'ended' }), endReason: 'STREAM_END' })
    expect(await other.t.withIdentity(second).query(watch, {})).toMatchObject({ status: 'ended', endReason: 'STREAM_END' })
  })

  it('answers null for a shop that never had a transmission', async () => {
    const { t } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))

    expect(await t.withIdentity(first).query(watch, {})).toBeNull()
  })

  it('rejects a caller whose own shop does not exist, the way the dashboard does', async () => {
    const { t } = await seeded(shopRow(second.tokenIdentifier, 'balespi.import1'))

    expect(await rejection(() => t.withIdentity(first).query(watch, {}))).toEqual({
      code: 'shop-not-found',
      field: 'shopId',
    })
  })
})

// V4 (issue #110), S3: the counter alone, in its own answer. The rail asks for it only when this
// window has no reading of its own to count with — a live an earlier session read, or one read on
// another machine — so this is the one query the panel subscribes to that a written batch re-runs,
// and it pays a document of a few dozen bytes instead of the transmission and its page.
describe('liveFeed.counter — the number alone', () => {
  it('answers the counter the batch wrote in its own document', async () => {
    const { t, shopId } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))
    const liveId = await transmission(t, liveRow(shopId, 1_000))
    await counted(t, liveId, 248)

    expect(await t.withIdentity(first).query(counterOf, {})).toEqual({ comments: 248 })
  })

  it('answers zero for a transmission nothing was counted on', async () => {
    const { t, shopId } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))
    await transmission(t, liveRow(shopId, 1_000))

    // A live with no `liveRuntime` counted nothing. Zero is what it counted, not a missing answer.
    expect(await t.withIdentity(first).query(counterOf, {})).toEqual({ comments: 0 })
  })

  it('answers the newest transmission’s counter, not the biggest of the shop', async () => {
    const { t, shopId } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))
    const old = await transmission(t, liveRow(shopId, 1_000, { roomId: 'room-old', status: 'ended' }))
    const newest = await transmission(t, liveRow(shopId, 2_000, { roomId: 'room-new' }))
    await counted(t, old, 900)
    await counted(t, newest, 4)

    expect(await t.withIdentity(first).query(counterOf, {})).toEqual({ comments: 4 })
  })

  it('answers null for a shop that never had a transmission', async () => {
    const { t } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))

    expect(await t.withIdentity(first).query(counterOf, {})).toBeNull()
  })

  it('rejects a caller whose own shop does not exist', async () => {
    const { t } = await seeded(shopRow(second.tokenIdentifier, 'balespi.import1'))

    expect(await rejection(() => t.withIdentity(first).query(counterOf, {}))).toEqual({
      code: 'shop-not-found',
      field: 'shopId',
    })
  })
})
