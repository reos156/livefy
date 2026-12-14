// @vitest-environment node
import { gunzipSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { convexTest } from 'convex-test'
import { makeFunctionReference } from 'convex/server'
import schema from './schema'
import { internal } from './_generated/api'
import { archivePrefixOf } from './lib/liveArchive'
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
// V8 (issue #119), S3/S4: a transient failure is worth another attempt and a semantic one is not.
// The action answers instead of throwing (S6 of #116), so the retry is the action chaining itself:
// `attempt` counts the retries already made and the delays are the ladder 60 s / 300 s / 900 s.
//
// The two kinds are told apart by the code, never by the message: an upload that answered non-2xx
// and whatever the work threw are transient, while a live that does not exist, one being read and a
// deployment without credentials answer the same on every attempt.

const archiveLive = internal.liveArchive.archiveLive

/**
 * The queue, as the scheduler holds it. `runAfter` writes a `_scheduled_functions` row — the surface
 * Convex documents for exactly this question — so a test can read which attempt is waiting and how
 * far out, instead of inferring the delay from a clock it cannot see.
 */
const jobsOf = (t: Test) =>
  t.run(async ctx => await ctx.db.system.query('_scheduled_functions').collect())

describe('archiveLive — a bounded retry for a transient failure (S3, S4)', () => {
  it('chains the next attempt sixty seconds out, then five minutes, then fifteen', async () => {
    configureR2()
    stubBucket(500)
    const { t, liveId } = await seeded()

    const before = Date.now()
    expect(await t.action(archiveLive, { liveId })).toEqual({
      archived: false,
      code: 'archive-upload-failed',
    })

    // The retry the action enqueued for itself: the same transmission, the next attempt, a minute out.
    const [first] = await jobsOf(t)
    expect(first).toMatchObject({ name: 'liveArchive:archiveLive', args: [{ liveId, attempt: 1 }] })
    expect(first.scheduledTime - before).toBeGreaterThanOrEqual(59_000)

    // The ladder, attempt by attempt. `attempt + 1` is what the next job carries, which is what
    // makes the chain resumable and what makes the last one stop.
    for (const [index, delay] of [300_000, 900_000].entries()) {
      const attempt = index + 1
      const at = Date.now()
      await t.action(archiveLive, { liveId, attempt })
      const job = (await jobsOf(t)).at(-1)
      expect(job).toMatchObject({ name: 'liveArchive:archiveLive', args: [{ liveId, attempt: attempt + 1 }] })
      expect(job!.scheduledTime - at).toBeGreaterThanOrEqual(delay - 1_000)
      expect(job!.scheduledTime - at).toBeLessThanOrEqual(delay + 1_000)
    }

    // The cap: attempt 3 is the last one, so nothing is enqueued after it. The transmission stays
    // unarchived with its failure row, which is what the sweep of S5 picks up (S4 — nothing silent).
    await t.action(archiveLive, { liveId, attempt: 3 })
    expect(await jobsOf(t)).toHaveLength(3)
    const [failure] = await failuresOf(t)
    expect(failure).toMatchObject({ code: 'archive-upload-failed', attempts: 4 })
    expect(await liveOf(t, liveId)).not.toHaveProperty('archivedAt')
  })

  it('runs the whole ladder on its own and stops at the cap', async () => {
    configureR2()
    const calls = stubBucket(500)
    const { t, liveId } = await seeded()

    // One call; everything after it is the chain the deployment runs by itself, on the timers.
    vi.useFakeTimers()
    try {
      await t.action(archiveLive, { liveId })
      await t.finishAllScheduledFunctions(vi.runAllTimers)
    } finally {
      vi.useRealTimers()
    }

    // Four tries in all — the first and its three retries — and the fourth enqueues nothing.
    expect(calls).toHaveLength(4)
    expect(await jobsOf(t)).toHaveLength(3)
    const [failure] = await failuresOf(t)
    expect(failure).toMatchObject({ code: 'archive-upload-failed', attempts: 4 })
    expect(await liveOf(t, liveId)).not.toHaveProperty('archivedAt')
  })

  it('never retries a semantic failure: the answer would be the same', async () => {
    // A live still being read, a live that does not exist, and a deployment without credentials.
    configureR2()
    stubBucket()
    const reading = await seeded({ status: 'connected' })
    expect(await reading.t.action(archiveLive, { liveId: reading.liveId })).toEqual({
      archived: false,
      code: 'live-in-progress',
    })
    expect(await jobsOf(reading.t)).toHaveLength(0)

    const missing = await seeded()
    await missing.t.run(async ctx => ctx.db.delete(missing.liveId))
    expect(await missing.t.action(archiveLive, { liveId: missing.liveId })).toEqual({
      archived: false,
      code: 'live-not-found',
    })
    expect(await jobsOf(missing.t)).toHaveLength(0)

    for (const name of ENV) delete process.env[name]
    const unconfigured = await seeded()
    expect(await unconfigured.t.action(archiveLive, { liveId: unconfigured.liveId })).toEqual({
      archived: false,
      code: 'archive-not-configured',
    })
    expect(await jobsOf(unconfigured.t)).toHaveLength(0)
    expect(await failuresOf(unconfigured.t)).toHaveLength(0)
  })
})

// V8 (issue #119), S5/S6: the sweep of closed transmissions without an archive. It is the bulk
// archive of the lives that closed before the trigger existed and the last resort after the retries
// ran out, so what it must prove is that it selects exactly those — closed and unarchived — and that
// it never forces a transmission that is still in play: neither one being read nor one reconnecting.

const archiveClosedBatch = makeFunctionReference<
  'mutation',
  { after: Id<'lives'> | null; limit?: number },
  { scheduled: number; skipped: number; next: Id<'lives'> | null }
>('liveArchiveBackfill:archiveClosedBatch')

/**
 * One transmission of the shop, written by hand like the rest of this file's rows: the sweep is what
 * is under test, never `openTransmission`. `startedAt` is part of it because that is the archive's
 * prefix, so two rows must not share one.
 */
async function addLive(
  t: Test,
  shopId: Id<'shops'>,
  {
    status,
    startedAt,
    archivedAt,
  }: {
    status: 'ended' | 'disconnected' | 'offline' | 'suspended-risk' | 'reconnecting' | 'connected'
    startedAt: number
    archivedAt?: number
  },
) {
  return await t.run(async ctx =>
    ctx.db.insert('lives', {
      shopId,
      roomId: `77${startedAt}`,
      channelHandle: 'balespi.import1',
      status,
      startedAt,
      ...(archivedAt === undefined ? {} : { archivedAt, archivePrefix: archivePrefixOf(shopId, startedAt) }),
    }),
  )
}

/** Runs whatever the sweep enqueued, the way the deployment would. */
async function runQueue(t: Test) {
  vi.useFakeTimers()
  try {
    await t.finishAllScheduledFunctions(vi.runAllTimers)
  } finally {
    vi.useRealTimers()
  }
}

describe('archiveClosedBatch — closed and unarchived, nothing else (S5, S6)', () => {
  const BASE = Date.UTC(2026, 11, 13, 22, 31, 11)

  it('enqueues the closed lives without an archive and counts the ones it left out', async () => {
    configureR2()
    const calls = stubBucket()
    const { t, shopId, liveId } = await seeded()
    const ended = await addLive(t, shopId, { status: 'ended', startedAt: BASE + 60_000 })
    const archived = await addLive(t, shopId, {
      status: 'disconnected',
      startedAt: BASE + 120_000,
      archivedAt: 1,
    })
    const reading = await addLive(t, shopId, { status: 'connected', startedAt: BASE + 180_000 })
    // A reading being attempted is not a closed transmission: its file would be frozen mid-live and
    // the next batch of the reading invalidates it. It is counted, never enqueued.
    const reconnecting = await addLive(t, shopId, { status: 'reconnecting', startedAt: BASE + 240_000 })
    // `offline` is one of the four states `isOver` names — a room that is gone — so it is closed.
    const offline = await addLive(t, shopId, { status: 'offline', startedAt: BASE + 300_000 })

    expect(await t.mutation(archiveClosedBatch, { after: null })).toEqual({ scheduled: 3, skipped: 3, next: null })

    await runQueue(t)

    // The three over-stated ones are archived now; the two still in play are not, and the one already
    // archived was not touched a second time.
    expect(typeof (await liveOf(t, liveId))?.archivedAt).toBe('number')
    expect(typeof (await liveOf(t, ended))?.archivedAt).toBe('number')
    expect(typeof (await liveOf(t, offline))?.archivedAt).toBe('number')
    expect((await liveOf(t, reading))?.archivedAt).toBeUndefined()
    expect((await liveOf(t, reconnecting))?.archivedAt).toBeUndefined()
    expect(await liveOf(t, archived)).toMatchObject({ archivedAt: 1 })
    expect(calls).toHaveLength(9)

    // A second sweep finds nothing left to enqueue and counts every row as skipped.
    expect(await t.mutation(archiveClosedBatch, { after: null })).toEqual({ scheduled: 0, skipped: 6, next: null })
    expect(calls).toHaveLength(9)
  })

  it('walks in creation order and answers where the next batch starts (S5)', async () => {
    configureR2()
    stubBucket()
    const { t, shopId, liveId } = await seeded()
    const second = await addLive(t, shopId, { status: 'ended', startedAt: BASE + 60_000 })
    const reading = await addLive(t, shopId, { status: 'connected', startedAt: BASE + 120_000 })

    // Two rows at a time: the first batch ends on the second of them, which is the id to resume at.
    expect(await t.mutation(archiveClosedBatch, { after: null, limit: 2 })).toEqual({
      scheduled: 2,
      skipped: 0,
      next: second,
    })
    // The rest of the table: the live being read is excluded and counted, and the walk is over.
    expect(await t.mutation(archiveClosedBatch, { after: second, limit: 2 })).toEqual({
      scheduled: 0,
      skipped: 1,
      next: null,
    })
    // Nothing was enqueued for a live in reading, and the two closed ones are still waiting.
    expect(await jobsOf(t)).toHaveLength(2)
    await runQueue(t)
    expect(typeof (await liveOf(t, liveId))?.archivedAt).toBe('number')
    expect(typeof (await liveOf(t, second))?.archivedAt).toBe('number')
    expect((await liveOf(t, reading))?.archivedAt).toBeUndefined()
  })
})
