// @vitest-environment node
/// <reference types="vite/client" />
import { describe, expect, it } from 'vitest'
import { convexTest } from 'convex-test'
import { makeFunctionReference } from 'convex/server'
import schema from './schema'
import type { Id } from './_generated/dataModel'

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

type Feed = { live: FeedLive | null; comments: FeedComment[]; hasMore: boolean }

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
type LiveRow = {
  shopId: Id<'shops'>
  roomId: string
  channelHandle: string
  status: Status
  startedAt: number
  endedAt?: number
  endReason?: string
  failure?: { code: string; meaning: string; at: number }
  stats: { comments: number; gifts: number; likes: number; members: number; shares: number }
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
  stats: { comments: 0, gifts: 0, likes: 0, members: 0, shares: 0 },
})

async function transmission(t: Test, row: LiveRow) {
  return await t.run(async ctx => ctx.db.insert('lives', row))
}

const user = (handle: string) => ({
  userId: `uid-${handle}`,
  handle,
  nickname: handle.toUpperCase(),
  avatarUrl: `https://example.test/${handle}.jpg`,
  isAnonymous: false,
})

const commentRow = (
  shopId: Id<'shops'>,
  liveId: Id<'lives'>,
  sentAt: number,
  overrides: Partial<{ direction: 'in' | 'out'; text: string; handle: string }> = {},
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
})

async function said(t: Test, row: ReturnType<typeof commentRow>) {
  await t.run(async ctx => ctx.db.insert('liveComments', row))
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

    expect(await t.withIdentity(first).query(feed, {})).toEqual({ live: null, comments: [], hasMore: false })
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
    await transmission(t, {
      ...liveRow(shopId, 1_000, { status: 'suspended-risk' }),
      endedAt: 1_500,
      endReason: 'CLOSE_REASON',
      failure: { code: 'plan-gate', meaning: 'the plan does not include reading', at: 1_400 },
      stats: { comments: 7, gifts: 0, likes: 0, members: 0, shares: 0 },
    })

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
