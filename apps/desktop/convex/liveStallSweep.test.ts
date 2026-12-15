// @vitest-environment node
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { convexTest } from 'convex-test'
import { makeFunctionReference } from 'convex/server'
import schema from './schema'
import { archivePrefixOf } from './lib/liveArchive'
import { STALL_BATCH, STALL_MS } from './liveStallSweep'
import { setArchiveOnClose } from './archiveSchedule'
import type { Id } from './_generated/dataModel'

const modules = { ...import.meta.glob('./**/*.ts'), './_generated/schema.ts': () => import('./schema') }

// V1 (issue #118). The sweep is exercised through its two functions and the tables they write: no
// socket, no clock of its own. The references are built by name instead of read from
// `_generated/api.d.ts`, which only gains a new module on a codegen/deploy run — the same reason
// `liveEventsRetention.test.ts` does it.

const MINUTE = 60 * 1000

type Report = {
  liveId: Id<'lives'>
  status: string
  lastEventAt: number
  silentForMs: number
  wouldClose: boolean
}

type Plan = { now: number; stallMs: number; lives: Report[] }

type Closed = { closed: number }

const stallPlan = makeFunctionReference<'query', Record<string, never>, Plan>('liveStallSweep:stallPlan')
const closeStalledBatch = makeFunctionReference<'mutation', { limit?: number }, Closed>(
  'liveStallSweep:closeStalledBatch',
)

type Test = ReturnType<typeof convexTest>

type Status = 'connected' | 'reconnecting' | 'offline' | 'suspended-risk' | 'disconnected' | 'ended'

const shopRow = (ownerId: string) => ({
  ownerId,
  name: 'Tienda Uno',
  description: 'Ropa urbana',
  categorySlugs: ['ropa-y-accesorios'],
  paymentMethodSlugs: ['nequi'],
  paymentData: [{ slug: 'nequi', value: '3001234567' }],
  whatsapp: { dialCode: '+57', number: '3001234567' },
  wizardCompletedAt: 1,
  updatedAt: 1,
})

type Seed = {
  status?: Status
  /** The birth of the transmission, and the stamp of its archive prefix. */
  startedAt: number
  /** The instant of the last stored frame. Absent means the transmission never received one. */
  lastEventAt?: number
  /** Written by an ending that already happened. Never written by this sweep twice. */
  endedAt?: number
  endReason?: string
}

/** A transmission as the reading left it, with or without a runtime document behind it. */
async function seed(t: Test, row: Seed) {
  const shopId = await t.run(async ctx => ctx.db.insert('shops', shopRow(`user_stall_${row.startedAt}`)))
  const liveId = await t.run(async ctx =>
    ctx.db.insert('lives', {
      shopId,
      roomId: `room-${row.startedAt}`,
      channelHandle: 'balespi.import1',
      status: row.status ?? 'connected',
      startedAt: row.startedAt,
      ...(row.endedAt === undefined ? {} : { endedAt: row.endedAt }),
      ...(row.endReason === undefined ? {} : { endReason: row.endReason }),
    }),
  )
  if (row.lastEventAt !== undefined) {
    await t.run(async ctx => ctx.db.insert('liveRuntime', { liveId, lastEventAt: row.lastEventAt }))
  }
  return { shopId, liveId, startedAt: row.startedAt }
}

/**
 * The start time of this file's transmissions, and the reason it is fixed: an archive's prefix is
 * `shop=<id>/live=<stamp>/`, and `convexTest` numbers documents with the same counter in every
 * instance — so the stamp is what makes one transmission's three objects filterable.
 */
const STARTED_AT = 1_796_000_000_000

/** The objects of one transmission's archive, filtered by its own prefix. */
const archivePutsOf = (calls: { url: string; method: string }[], shopId: Id<'shops'>) =>
  calls.filter(call => call.url.includes(archivePrefixOf(shopId, STARTED_AT)))

const liveOf = async (t: Test, liveId: Id<'lives'>) => await t.run(async ctx => ctx.db.get(liveId))

const reportFor = (plan: Plan, liveId: Id<'lives'>) => plan.lives.find(row => row.liveId === liveId)

// The archive is an action over R2, so proving it was enqueued means letting the queue drain with
// the bucket replaced — the same shape `liveIngestWrites.test.ts` uses for the five other endings.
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

/** The four variables the archive needs before it touches the network at all. */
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

/** Runs one write and then the archive it enqueued: `runAfter(0, …)` is a timer. */
async function drained(t: Test, run: () => Promise<unknown>) {
  vi.useFakeTimers()
  try {
    await run()
    await t.finishAllScheduledFunctions(vi.runAllTimers)
  } finally {
    vi.useRealTimers()
  }
}

describe('the window and the batch are the spec’s numbers (S1, S4)', () => {
  it('closes a transmission silent for thirty minutes, twenty-five per invocation', () => {
    expect(STALL_MS).toBe(30 * MINUTE)
    expect(STALL_BATCH).toBe(25)
  })
})

describe('the sweep closes what stopped receiving frames (S1, S2)', () => {
  // V9 (issue #124): #118's close has to keep enqueueing when the archive switch returns, so the
  // block runs with it on.
  beforeEach(() => setArchiveOnClose(true))
  afterEach(() => setArchiveOnClose(false))

  it('closes a transmission silent past the window at its last frame, and enqueues its archive', async () => {
    configureR2()
    const calls = stubBucket()
    const t = convexTest(schema, modules)
    const lastFrameAt = Date.now() - STALL_MS - MINUTE
    const { shopId, liveId } = await seed(t, { startedAt: STARTED_AT, lastEventAt: lastFrameAt })

    // What the live was offering when it died: the ending has to take it away in the same write.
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
    const lineupEntry = await t.run(async ctx =>
      ctx.db.insert('lineupItems', { shopId, liveId, productId: offered, order: 0 }),
    )

    let closed: Closed | undefined
    await drained(t, async () => {
      closed = await t.mutation(closeStalledBatch, {})
    })

    expect(closed).toEqual({ closed: 1 })
    // S2: the end is the last frame, not the instant the sweep noticed, and the reason identifies
    // the case without a seventh state.
    expect(await liveOf(t, liveId)).toMatchObject({
      status: 'disconnected',
      endedAt: lastFrameAt,
      endReason: 'NO-FRAMES',
    })
    // S3: the same ending the other five routes make — the offer, the live's list, and the archive.
    expect(await t.run(async ctx => ctx.db.get(offered))).toMatchObject({ active: false })
    expect(await t.run(async ctx => ctx.db.get(lineupEntry))).toBeNull()
    expect(archivePutsOf(calls, shopId).map(call => call.method)).toEqual(['PUT', 'PUT', 'PUT'])
    expect(typeof (await liveOf(t, liveId))?.archivedAt).toBe('number')
  })

  it('leaves a transmission whose last frame is inside the window open', async () => {
    const t = convexTest(schema, modules)
    const { liveId } = await seed(t, { startedAt: STARTED_AT, lastEventAt: Date.now() - MINUTE })

    expect(await t.mutation(closeStalledBatch, {})).toEqual({ closed: 0 })
    expect(await liveOf(t, liveId)).toMatchObject({ status: 'connected' })
    expect((await liveOf(t, liveId))?.endedAt).toBeUndefined()
  })

  it('judges a transmission that never received a frame by its start', async () => {
    const t = convexTest(schema, modules)
    const startedAt = Date.now() - 2 * MINUTE
    const fresh = await seed(t, { status: 'reconnecting', startedAt })

    expect(await t.mutation(closeStalledBatch, {})).toEqual({ closed: 0 })
    expect(await liveOf(t, fresh.liveId)).toMatchObject({ status: 'reconnecting' })

    // The same transmission, old enough: it is closed at its birth, because that is the only instant
    // there is — no frame ever arrived to say when the silence began.
    const oldStartedAt = Date.now() - STALL_MS - MINUTE
    const stale = await seed(t, { startedAt: oldStartedAt })

    expect(await t.mutation(closeStalledBatch, {})).toEqual({ closed: 1 })
    expect(await liveOf(t, stale.liveId)).toMatchObject({
      status: 'disconnected',
      endedAt: oldStartedAt,
      endReason: 'NO-FRAMES',
    })
  })

  // S5: nothing records what the sweep closed. The row is out of the reading states, so the second
  // run finds nothing and rewrites neither the end nor the reason.
  it('closes nothing on a second run and does not rewrite what the first one wrote', async () => {
    const t = convexTest(schema, modules)
    const lastFrameAt = Date.now() - STALL_MS - MINUTE
    const { liveId } = await seed(t, { startedAt: STARTED_AT, lastEventAt: lastFrameAt })

    expect(await t.mutation(closeStalledBatch, {})).toEqual({ closed: 1 })
    const closed = await liveOf(t, liveId)

    expect(await t.mutation(closeStalledBatch, {})).toEqual({ closed: 0 })
    expect(await liveOf(t, liveId)).toMatchObject({
      endedAt: closed?.endedAt,
      endReason: closed?.endReason,
    })
  })

  // S4: the batch is what keeps one transaction small, so a run closes at most a batch and the next
  // one picks up the rest — the oldest silence first, so nothing starves behind a fresh backlog.
  it('closes at most one batch per invocation and resumes where it stopped', async () => {
    const t = convexTest(schema, modules)
    const oldest = Date.now() - STALL_MS - 60 * MINUTE
    const seeded: Id<'lives'>[] = []
    for (let i = 0; i < STALL_BATCH + 5; i += 1) {
      // A minute apart, so which ones the first run takes is not a tie.
      const { liveId } = await seed(t, { startedAt: STARTED_AT + i, lastEventAt: oldest + i * MINUTE })
      seeded.push(liveId)
    }

    expect(await t.mutation(closeStalledBatch, {})).toEqual({ closed: STALL_BATCH })
    expect(await t.mutation(closeStalledBatch, {})).toEqual({ closed: 5 })
    expect(await t.mutation(closeStalledBatch, {})).toEqual({ closed: 0 })

    // The five that waited are the five newest silences, and every one of the thirty is closed.
    for (const [index, liveId] of seeded.entries()) {
      const live = await liveOf(t, liveId)
      expect(live?.endReason).toBe('NO-FRAMES')
      expect(live?.status).toBe('disconnected')
      expect(live?.endedAt).toBe(oldest + index * MINUTE)
    }
  })

  it('closes no more than the limit it is asked for', async () => {
    const t = convexTest(schema, modules)
    const lastFrameAt = Date.now() - STALL_MS - MINUTE
    for (let i = 0; i < 3; i += 1) {
      await seed(t, { startedAt: STARTED_AT + i, lastEventAt: lastFrameAt + i })
    }

    expect(await t.mutation(closeStalledBatch, { limit: 1 })).toEqual({ closed: 1 })
    expect(await t.mutation(closeStalledBatch, { limit: 0 })).toEqual({ closed: 0 })
    expect(await t.mutation(closeStalledBatch, {})).toEqual({ closed: 2 })
  })
})

describe('the dry run (S4, S6)', () => {
  it('reports every transmission in reading with how long it has been silent, writing nothing', async () => {
    const t = convexTest(schema, modules)
    const silentSince = Date.now() - STALL_MS - MINUTE
    const stalled = await seed(t, { startedAt: STARTED_AT, lastEventAt: silentSince })
    const fresh = await seed(t, { startedAt: STARTED_AT + 1, lastEventAt: Date.now() - MINUTE })
    const neverFramed = await seed(t, { status: 'reconnecting', startedAt: Date.now() - 5 * MINUTE })
    // S6: a transmission that is already over is not in reading, so the plan does not even see it.
    const finished = await seed(t, { status: 'ended', startedAt: STARTED_AT + 2, endedAt: STARTED_AT + 9_000 })

    const plan = await t.query(stallPlan, {})

    expect(plan.stallMs).toBe(STALL_MS)
    expect(reportFor(plan, stalled.liveId)).toMatchObject({
      status: 'connected',
      lastEventAt: silentSince,
      wouldClose: true,
    })
    expect(reportFor(plan, stalled.liveId)?.silentForMs).toBeGreaterThanOrEqual(STALL_MS + MINUTE)
    expect(reportFor(plan, fresh.liveId)).toMatchObject({ status: 'connected', lastEventAt: expect.any(Number), wouldClose: false })
    // No runtime document: the report measures from `startedAt`, which is the only instant there is.
    expect(reportFor(plan, neverFramed.liveId)).toMatchObject({
      status: 'reconnecting',
      lastEventAt: neverFramed.startedAt,
      wouldClose: false,
    })
    expect(reportFor(plan, finished.liveId)).toBeUndefined()
    expect(plan.lives.map(row => row.liveId).sort()).toEqual([stalled.liveId, fresh.liveId, neverFramed.liveId].sort())

    // Nothing was written: every transmission is where it was, and no archive was enqueued.
    expect(await liveOf(t, stalled.liveId)).toMatchObject({ status: 'connected' })
    expect((await liveOf(t, stalled.liveId))?.endedAt).toBeUndefined()
    expect((await liveOf(t, stalled.liveId))?.archivedAt).toBeUndefined()
    expect(await t.run(async ctx => ctx.db.query('archiveFailures').collect())).toEqual([])
  })
})
