// @vitest-environment node
import { gunzipSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { convexTest } from 'convex-test'
import schema from './schema'
import { internal } from './_generated/api'
import type { Id } from './_generated/dataModel'

// V6 (issue #116), S1-S7: the action end to end, with the network replaced. What is proved here is
// the contract the purge of #102 will depend on — three objects written, the pointer set only
// afterwards, and a failure that leaves the transmission unarchived and visible.

const modules = import.meta.glob('./**/*.ts')
type Test = ReturnType<typeof convexTest>

const ENV = ['R2_ACCOUNT_ID', 'R2_BUCKET', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY'] as const
const savedEnv = new Map<string, string | undefined>()

function configureR2() {
  process.env.R2_ACCOUNT_ID = 'acct'
  process.env.R2_BUCKET = 'livefy-archive'
  process.env.R2_ACCESS_KEY_ID = 'key-id'
  process.env.R2_SECRET_ACCESS_KEY = 'secret'
}

beforeEach(() => {
  for (const name of ENV) savedEnv.set(name, process.env[name])
})

afterEach(() => {
  for (const name of ENV) {
    const value = savedEnv.get(name)
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
  vi.unstubAllGlobals()
})

async function seeded(
  { status }: { status?: 'disconnected' | 'connected' } = { status: 'disconnected' },
) {
  const t: Test = convexTest(schema, modules)
  const shopId = await t.run(async ctx =>
    ctx.db.insert('shops', {
      ownerId: 'owner-1',
      name: 'Mundo Hogar Bogotá',
      description: 'Ropa urbana',
      categorySlugs: ['ropa-y-accesorios'],
      paymentMethodSlugs: ['nequi'],
      paymentData: [{ slug: 'nequi', value: '3001234567' }],
      whatsapp: { dialCode: '+57', number: '3001234567' },
      tiktokBotHandle: 'balespi.import1',
      wizardCompletedAt: 1,
      updatedAt: 1,
    }),
  )
  const liveId = await t.run(async ctx =>
    ctx.db.insert('lives', {
      shopId,
      roomId: '7711752005601594113',
      channelHandle: 'balespi.import1',
      status,
      // 2026-12-13 22:31:11 UTC = 17:31:11 in Bogotá, the clock the prefix reads.
      startedAt: Date.UTC(2026, 11, 13, 22, 31, 11),
      endedAt: Date.UTC(2026, 11, 13, 22, 36, 11),
      endReason: 'STOPPED',
    }),
  )
  await t.run(async ctx =>
    ctx.db.insert('liveRuntime', {
      liveId,
      stats: { comments: 2, gifts: 1, likes: 0, members: 0, shares: 0 },
    }),
  )
  const comment = (uuid: string, sentAt: number) =>
    t.run(async ctx =>
      ctx.db.insert('liveComments', {
        shopId,
        liveId,
        direction: 'in' as const,
        messageUuid: uuid,
        user: { userId: 'u1', handle: 'nancy', nickname: 'Nancy', isAnonymous: false },
        comment: `hola ${uuid}`,
        sentAt,
        receivedAt: sentAt + 40,
      }),
    )
  await comment('uuid-1', Date.UTC(2026, 11, 13, 22, 31, 11) + 100)
  await comment('uuid-2', Date.UTC(2026, 11, 13, 22, 31, 11) + 200)
  const event = (sequence: number, type: string) =>
    t.run(async ctx =>
      ctx.db.insert('liveEvents', {
        shopId,
        liveId,
        type,
        sequence,
        eventAt: Date.UTC(2026, 11, 13, 22, 31, 11) + sequence,
        receivedAt: Date.UTC(2026, 11, 13, 22, 31, 51) + sequence,
        payload: { event: type, data: { giftName: 'Rosa' } },
      }),
    )
  await event(1, 'gift')
  await event(2, 'like')
  return { t, shopId, liveId }
}

/** The network, replaced: every call answered with `status`, and every request recorded. */
/** `aws4fetch` signs by building a `Request`, so the stub reads that object rather than the init. */
function stubBucket(status = 200) {
  const calls: { url: string; method: string; body: Buffer }[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input as string, init)
      const body = Buffer.from(await request.arrayBuffer())
      calls.push({ url: request.url, method: request.method, body })
      return new Response(status === 200 ? null : 'denied', { status })
    }),
  )
  return calls
}

const liveOf = (t: Test, liveId: Id<'lives'>) => t.run(async ctx => ctx.db.get(liveId))
const failuresOf = (t: Test) => t.run(async ctx => ctx.db.query('archiveFailures').collect())

describe('archiveLive — the three objects and the pointer (S1, S4)', () => {
  it('writes meta, comments and events, and marks the transmission only then', async () => {
    configureR2()
    const calls = stubBucket()
    const { t, liveId, shopId } = await seeded()

    const result = await t.action(internal.liveArchive.archiveLive, { liveId })

    expect(result).toMatchObject({ archived: true, comments: 2, events: 2 })
    // The key is read by a person: the shop by its name, the live by when it started (Bogotá clock).
    const prefix = `shop=${shopId}/live=20261213173111/`
    expect(result.prefix).toBe(prefix)

    // Three PUTs, in order, under the shop's prefix.
    expect(calls.map(call => call.method)).toEqual(['PUT', 'PUT', 'PUT'])
    expect(calls.map(call => call.url.replace(/^https:\/\/acct\.r2\.cloudflarestorage\.com\/livefy-archive\//, ''))).toEqual([
      `${prefix}meta.json`,
      `${prefix}comments.jsonl.gz`,
      `${prefix}events.jsonl.gz`,
    ])

    const meta = JSON.parse(calls[0].body.toString('utf8'))
    expect(meta.formatVersion).toBe(1)
    expect(meta.counts).toEqual({ comments: 2, events: 2 })
    expect(meta.live.roomId).toBe('7711752005601594113')

    // The streams are gzip: one JSON object per line, in index order.
    const comments = gunzipSync(calls[1].body).toString('utf8').trimEnd().split('\n').map(line => JSON.parse(line))
    expect(comments.map(row => row.messageUuid)).toEqual(['uuid-1', 'uuid-2'])
    const events = gunzipSync(calls[2].body).toString('utf8').trimEnd().split('\n').map(line => JSON.parse(line))
    expect(events.map(row => row.sequence)).toEqual([1, 2])
    expect(events[0].payload.data.giftName).toBe('Rosa')

    // S4: the pointer exists, and it points at the prefix that was written.
    const live = await liveOf(t, liveId)
    expect(live?.archivePrefix).toBe(prefix)
    expect(typeof live?.archivedAt).toBe('number')
    expect(await failuresOf(t)).toHaveLength(0)
  })

  it('running it twice rewrites the same objects and keeps the same pointer (S5)', async () => {
    configureR2()
    const calls = stubBucket()
    const { t, liveId } = await seeded()

    await t.action(internal.liveArchive.archiveLive, { liveId })
    const first = await liveOf(t, liveId)
    await t.action(internal.liveArchive.archiveLive, { liveId })
    const second = await liveOf(t, liveId)

    expect(calls).toHaveLength(6)
    expect(second?.archivePrefix).toBe(first?.archivePrefix)
    // The rows are the same rows: the same two comments and the same two events, twice.
    const bodies = calls.filter(call => call.url.endsWith('.jsonl.gz')).map(call => gunzipSync(call.body).toString('utf8'))
    expect(bodies[0]).toBe(bodies[2])
    expect(bodies[1]).toBe(bodies[3])
    expect(await failuresOf(t)).toHaveLength(0)
  })
})

describe('archiveLive — the guards (S7)', () => {
  it('refuses a transmission that is still being read', async () => {
    configureR2()
    const calls = stubBucket()
    const { t, liveId } = await seeded({ status: 'connected' })

    expect(await t.action(internal.liveArchive.archiveLive, { liveId })).toEqual({
      archived: false,
      code: 'live-in-progress',
    })
    expect(calls).toHaveLength(0)
    expect(await liveOf(t, liveId)).not.toHaveProperty('archivedAt')
  })

  it('answers live-not-found for an id that does not exist', async () => {
    configureR2()
    const calls = stubBucket()
    const { t, liveId } = await seeded()

    expect(await t.action(internal.liveArchive.archiveLive, { liveId })).toMatchObject({ archived: true })
    await t.run(async ctx => ctx.db.delete(liveId))
    expect(await t.action(internal.liveArchive.archiveLive, { liveId })).toEqual({
      archived: false,
      code: 'live-not-found',
    })
    // Only the first run touched the network.
    expect(calls).toHaveLength(3)
  })

  it('answers archive-not-configured without touching the network (S7)', async () => {
    for (const name of ENV) delete process.env[name]
    const calls = stubBucket()
    const { t, liveId } = await seeded()

    expect(await t.action(internal.liveArchive.archiveLive, { liveId })).toEqual({
      archived: false,
      code: 'archive-not-configured',
    })
    expect(calls).toHaveLength(0)
    expect(await failuresOf(t)).toHaveLength(0)
  })
})

describe('archiveLive — a failure is visible and does not archive (S6)', () => {
  it('records the failure, leaves no pointer, and counts the attempts', async () => {
    configureR2()
    stubBucket(500)
    const { t, liveId, shopId } = await seeded()

    expect(await t.action(internal.liveArchive.archiveLive, { liveId })).toEqual({
      archived: false,
      code: 'archive-upload-failed',
    })

    expect(await liveOf(t, liveId)).not.toHaveProperty('archivedAt')
    const [failure] = await failuresOf(t)
    expect(failure).toMatchObject({ liveId, shopId, code: 'archive-upload-failed', attempts: 1 })
    expect(failure.message).toContain('500')

    expect(await t.action(internal.liveArchive.archiveLive, { liveId })).toMatchObject({ archived: false })
    const [again] = await failuresOf(t)
    // One document per transmission, with the number of attempts — not one row per try.
    expect(await failuresOf(t)).toHaveLength(1)
    expect(again.attempts).toBe(2)
  })

  it('a later success retires the failure document', async () => {
    configureR2()
    stubBucket(500)
    const { t, liveId } = await seeded()
    expect(await t.action(internal.liveArchive.archiveLive, { liveId })).toMatchObject({ archived: false })
    expect(await failuresOf(t)).toHaveLength(1)

    stubBucket(200)
    expect(await t.action(internal.liveArchive.archiveLive, { liveId })).toMatchObject({ archived: true })
    expect(await failuresOf(t)).toHaveLength(0)
    expect(await liveOf(t, liveId)).toHaveProperty('archivedAt')
  })
})