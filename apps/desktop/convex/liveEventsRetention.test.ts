// @vitest-environment node
/// <reference types="vite/client" />
import { describe, expect, it, vi } from 'vitest'
import { convexTest } from 'convex-test'
import { makeFunctionReference } from 'convex/server'
import schema from './schema'
import type { Id } from './_generated/dataModel'

const modules = { ...import.meta.glob('./**/*.ts'), './_generated/schema.ts': () => import('./schema') }

// V1 (issue #102). The references are declared here instead of read from `_generated/api.d.ts`,
// which only gains this module on a codegen/deploy run — the same reason `lineup.test.ts` does it.

const DAY = 24 * 60 * 60 * 1000

type Skip = { liveId: Id<'lives'>; code: string }

type Tick = {
  now: number
  cutoff: number
  liveId: Id<'lives'> | null
  deleted: number
  finished: boolean
  skipped: Skip[]
  more: boolean
  cursor: number | null
  seen: Id<'lives'>[]
}

type PlanLive = {
  liveId: Id<'lives'>
  status: string
  endedAt: number | null
  archivedAt: number | null
  purgedAt: number | null
  lastSequence: number | null
  eligible: boolean
  reason: string
}

type Plan = { now: number; cutoff: number; retentionMs: number; lives: PlanLive[] }

const purgeTick = makeFunctionReference<
  'mutation',
  { before?: number; depth?: number; seen?: Id<'lives'>[] },
  Tick
>('liveEventsRetention:purgeTick')
const purgePlan = makeFunctionReference<'query', Record<string, never>, Plan>(
  'liveEventsRetention:purgePlan',
)

type Test = ReturnType<typeof convexTest>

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

type Status = 'connected' | 'reconnecting' | 'offline' | 'suspended-risk' | 'disconnected' | 'ended'

type Seed = {
  status: Status
  endedAt?: number
  archivedAt?: number
  /** One entry per stored frame: the vendor's type, and the position the wire gave it. */
  events: { type: string; sequence: number }[]
}

/** A transmission as the reading would have left it, with the frames it stored. */
async function seed(t: Test, row: Seed) {
  const shopId = await t.run(async ctx => ctx.db.insert('shops', shopRow('user_purge')))
  const liveId = await t.run(async ctx =>
    ctx.db.insert('lives', {
      shopId,
      roomId: `room-${row.status}-${row.archivedAt ?? 'no-archive'}`,
      channelHandle: 'balespi.import1',
      status: row.status,
      startedAt: Date.now() - 10 * DAY,
      ...(row.endedAt === undefined ? {} : { endedAt: row.endedAt }),
      ...(row.archivedAt === undefined ? {} : { archivedAt: row.archivedAt }),
    }),
  )
  await t.run(async ctx => {
    for (const event of row.events) {
      await ctx.db.insert('liveEvents', {
        shopId,
        liveId,
        type: event.type,
        sequence: event.sequence,
        eventAt: row.endedAt ?? Date.now(),
        receivedAt: row.endedAt ?? Date.now(),
        payload: { data: { likeCount: 1 } },
      })
    }
  })
  return { shopId, liveId }
}

/**
 * Runs the batched sweep the way the cron would: one step at a time, carrying the cursor the step
 * hands over, until a step says it scheduled nothing more.
 */
async function drain(t: Test) {
  const ticks: Tick[] = []
  let before: number | undefined
  let seen: Id<'lives'>[] | undefined
  for (let i = 0; i < 80; i += 1) {
    const tick = await t.mutation(purgeTick, {
      ...(before === undefined ? {} : { before }),
      ...(seen === undefined ? {} : { seen }),
    })
    ticks.push(tick)
    if (!tick.more || tick.cursor === null) break
    before = tick.cursor
    seen = tick.seen
  }
  return ticks
}

// Read by scanning and filtering rather than through `by_live_sequence`: `type Test =
// ReturnType<typeof convexTest>` loses the data model, so an index name is not typed here — the same
// trade-off `liveIngestWrites.test.ts` already documents for `by_live`.
async function remaining(t: Test, liveId: Id<'lives'>) {
  const rows = await t.run(async ctx => ctx.db.query('liveEvents').collect())
  return rows.filter(row => row.liveId === liveId)
}

async function live(t: Test, liveId: Id<'lives'>) {
  return await t.run(async ctx => ctx.db.get(liveId))
}

async function failures(t: Test) {
  return await t.run(async ctx => ctx.db.query('archiveFailures').collect())
}

const oldEnd = () => Date.now() - 2 * DAY
const likes = (count: number, from = 1) =>
  Array.from({ length: count }, (_, i) => ({ type: 'like', sequence: from + i }))

describe('the retention window (S1)', () => {
  it('sweeps a transmission ended past the window, keeping the floor', async () => {
    const t = convexTest(schema, modules)
    const { liveId } = await seed(t, {
      status: 'ended',
      endedAt: oldEnd(),
      archivedAt: Date.now() - DAY,
      events: [
        ...likes(100),
        ...Array.from({ length: 100 }, (_, i) => ({ type: 'member', sequence: 200 + i })),
      ],
    })

    await drain(t)

    const kept = await remaining(t, liveId)
    // The rail's page of likes survives; nothing else of that transmission does.
    expect(kept.every(row => row.type === 'like')).toBe(true)
    expect(kept).toHaveLength(40)
    expect(kept.map(row => row.sequence).sort((a, b) => a - b)).toEqual(
      Array.from({ length: 40 }, (_, i) => 61 + i),
    )
  })

  it('leaves a transmission that is still being read alone', async () => {
    const t = convexTest(schema, modules)
    const { liveId } = await seed(t, {
      status: 'connected',
      events: likes(50),
    })

    const ticks = await drain(t)

    expect(await remaining(t, liveId)).toHaveLength(50)
    expect(ticks.every(tick => tick.deleted === 0)).toBe(true)
  })

  it('leaves a transmission ended inside the window alone', async () => {
    const t = convexTest(schema, modules)
    const { liveId } = await seed(t, {
      status: 'disconnected',
      endedAt: Date.now() - 60 * 60 * 1000,
      archivedAt: Date.now(),
      events: likes(50),
    })

    await drain(t)

    expect(await remaining(t, liveId)).toHaveLength(50)
  })

  it('never purges a terminal transmission whose end was never observed', async () => {
    const t = convexTest(schema, modules)
    const { liveId } = await seed(t, {
      status: 'disconnected',
      archivedAt: Date.now(),
      events: likes(50),
    })

    await drain(t)

    expect(await remaining(t, liveId)).toHaveLength(50)
  })
})

describe('the archive guard (S2)', () => {
  it('refuses a transmission without a durable archive and records why', async () => {
    const t = convexTest(schema, modules)
    const { liveId } = await seed(t, {
      status: 'ended',
      endedAt: oldEnd(),
      events: likes(50),
    })

    const ticks = await drain(t)

    expect(await remaining(t, liveId)).toHaveLength(50)
    expect(ticks.flatMap(tick => tick.skipped)).toContainEqual({
      liveId,
      code: 'purge-blocked-no-archive',
    })
    const recorded = await failures(t)
    expect(recorded).toHaveLength(1)
    expect(recorded[0].liveId).toBe(liveId)
    expect(recorded[0].code).toBe('purge-blocked-no-archive')
    expect(recorded[0].attempts).toBeGreaterThanOrEqual(1)
  })

  it('keeps one failure document per transmission across runs', async () => {
    const t = convexTest(schema, modules)
    const { liveId } = await seed(t, {
      status: 'ended',
      endedAt: oldEnd(),
      events: likes(10),
    })

    await t.mutation(purgeTick, {})
    const afterFirst = await failures(t)
    await t.mutation(purgeTick, {})
    const afterSecond = await failures(t)

    expect(afterSecond).toHaveLength(1)
    expect(afterSecond[0]._id).toBe(afterFirst[0]._id)
    expect(afterSecond[0].attempts).toBe(afterFirst[0].attempts + 1)
    expect(await remaining(t, liveId)).toHaveLength(10)
  })
})

describe('the floor and the batches (S3, S4)', () => {
  it('keeps the 40 newest of each interaction type', async () => {
    const t = convexTest(schema, modules)
    const { liveId } = await seed(t, {
      status: 'disconnected',
      endedAt: oldEnd(),
      archivedAt: Date.now() - DAY,
      events: [...likes(45), ...Array.from({ length: 45 }, (_, i) => ({ type: 'gift', sequence: 100 + i }))],
    })

    await drain(t)

    const kept = await remaining(t, liveId)
    const keptLikes = kept.filter(row => row.type === 'like').map(row => row.sequence).sort((a, b) => a - b)
    const keptGifts = kept.filter(row => row.type === 'gift').map(row => row.sequence).sort((a, b) => a - b)
    expect(keptLikes).toEqual(Array.from({ length: 40 }, (_, i) => 6 + i))
    expect(keptGifts).toEqual(Array.from({ length: 40 }, (_, i) => 105 + i))
  })

  it('sweeps in bounded batches instead of one giant transaction', async () => {
    const t = convexTest(schema, modules)
    const { liveId } = await seed(t, {
      status: 'disconnected',
      endedAt: oldEnd(),
      archivedAt: Date.now() - DAY,
      events: Array.from({ length: 500 }, (_, i) => ({ type: 'member', sequence: 1 + i })),
    })

    const ticks = await drain(t)
    const deletions = ticks.map(tick => tick.deleted).filter(count => count > 0)

    expect(deletions.length).toBeGreaterThan(1)
    expect(Math.max(...deletions)).toBeLessThanOrEqual(200)
    expect(await remaining(t, liveId)).toHaveLength(0)
  })
})

describe('the purge is final and idempotent (S5, S6)', () => {
  it('marks the transmission and deletes nothing on a second sweep', async () => {
    const t = convexTest(schema, modules)
    const { liveId } = await seed(t, {
      status: 'ended',
      endedAt: oldEnd(),
      archivedAt: Date.now() - DAY,
      events: likes(60),
    })

    await drain(t)
    const purged = await live(t, liveId)
    expect(purged?.purgedAt).toEqual(expect.any(Number))
    const before = await remaining(t, liveId)
    const second = await drain(t)

    expect(second.every(tick => tick.deleted === 0)).toBe(true)
    expect(await remaining(t, liveId)).toEqual(before)
    expect((await live(t, liveId))?.purgedAt).toBe(purged?.purgedAt)
  })

  it('moves on to the next eligible transmission once one is done', async () => {
    const t = convexTest(schema, modules)
    const shopId = await t.run(async ctx => ctx.db.insert('shops', shopRow('user_purge')))
    const archivedEnded = async (startedAt: number) =>
      await t.run(async ctx =>
        ctx.db.insert('lives', {
          shopId,
          roomId: `room-${startedAt}`,
          channelHandle: 'balespi.import1',
          status: 'disconnected' as const,
          startedAt,
          endedAt: startedAt + DAY,
          archivedAt: startedAt + DAY,
        }),
      )
    const older = await archivedEnded(Date.now() - 5 * DAY)
    const newer = await archivedEnded(Date.now() - 4 * DAY)
    await t.run(async ctx => {
      for (const liveId of [older, newer]) {
        for (let i = 1; i <= 5; i += 1) {
          await ctx.db.insert('liveEvents', {
            shopId,
            liveId,
            type: 'member',
            sequence: i,
            eventAt: 1,
            receivedAt: 1,
            payload: { data: {} },
          })
        }
      }
    })

    const ticks = await drain(t)

    // S5: the marker takes a purged transmission out of the candidate range, so nothing is left to
    // skip as `purged` — that is the observable difference between filtering and merely skipping.
    expect(ticks.flatMap(tick => tick.skipped).some(skip => skip.code === 'purged')).toBe(false)
    expect(await remaining(t, older)).toHaveLength(0)
    expect(await remaining(t, newer)).toHaveLength(0)
    expect((await live(t, older))?.purgedAt).toEqual(expect.any(Number))
    expect((await live(t, newer))?.purgedAt).toEqual(expect.any(Number))
  })
})

describe('nothing starves behind a blocked transmission', () => {
  it('reaches an archived transmission hidden behind more blocked ones than a page holds', async () => {
    const t = convexTest(schema, modules)
    const shopId = await t.run(async ctx => ctx.db.insert('shops', shopRow('user_purge')))
    const start = Date.now()
    // Twelve unarchived transmissions closed after the archived one: more than one candidate page,
    // all of them refused by S2. Measured on development, this is not hypothetical — 16 of 17 lives
    // were in exactly this shape.
    const blocked = []
    for (let i = 0; i < 12; i += 1) {
      blocked.push(
        await t.run(async ctx =>
          ctx.db.insert('lives', {
            shopId,
            roomId: `blocked-${i}`,
            channelHandle: 'balespi.import1',
            status: 'disconnected' as const,
            startedAt: start - 3 * DAY,
            endedAt: start - 3 * DAY + i * 1000,
          }),
        ),
      )
    }
    const archived = await t.run(async ctx =>
      ctx.db.insert('lives', {
        shopId,
        roomId: 'archived-oldest',
        channelHandle: 'balespi.import1',
        status: 'ended' as const,
        startedAt: start - 6 * DAY,
        endedAt: start - 5 * DAY,
        archivedAt: start - 4 * DAY,
      }),
    )
    await t.run(async ctx => {
      for (let i = 1; i <= 5; i += 1) {
        await ctx.db.insert('liveEvents', {
          shopId,
          liveId: archived,
          type: 'member',
          sequence: i,
          eventAt: 1,
          receivedAt: 1,
          payload: { data: {} },
        })
      }
    })

    const ticks = await drain(t)

    expect(await remaining(t, archived)).toHaveLength(0)
    expect((await live(t, archived))?.purgedAt).toEqual(expect.any(Number))
    // Every blocked transmission was examined and recorded exactly once, not a subset of the first page.
    expect(new Set(ticks.flatMap(tick => tick.skipped.map(skip => skip.liveId)))).toEqual(new Set(blocked))
    expect(await failures(t)).toHaveLength(blocked.length)
  })
})

describe('a millisecond shared by more transmissions than a page holds', () => {
  it('still reaches an archived transmission inside the tie', async () => {
    const t = convexTest(schema, modules)
    const shopId = await t.run(async ctx => ctx.db.insert('shops', shopRow('user_purge')))
    const start = Date.now()
    // Twelve transmissions with the *same* `endedAt`: a strict `<` cursor would step over the whole
    // group after one page and the archived one would never be purged. `endedAt` is written with
    // `Date.now()`, so this is rare — and permanent when it happens.
    const shared = start - 3 * DAY
    const ids: Id<'lives'>[] = []
    for (let i = 0; i < 12; i += 1) {
      ids.push(
        await t.run(async ctx =>
          ctx.db.insert('lives', {
            shopId,
            roomId: `tie-${i}`,
            channelHandle: 'balespi.import1',
            status: 'disconnected' as const,
            startedAt: start - 4 * DAY,
            endedAt: shared,
            ...(i === 0 ? { archivedAt: start - 2 * DAY } : {}),
          }),
        ),
      )
    }
    for (const id of ids) {
      await t.run(async ctx => {
        await ctx.db.insert('liveEvents', {
          shopId,
          liveId: id,
          type: 'member',
          sequence: 1,
          eventAt: 1,
          receivedAt: 1,
          payload: { data: {} },
        })
      })
    }

    await drain(t)

    // Only the archived transmission of the tie is sweepable; the other eleven are refused by S2 and
    // keep their frame. Reaching the archived one at all is what the tie-breaking cursor is for.
    expect(await remaining(t, ids[0])).toHaveLength(0)
    expect((await live(t, ids[0]))?.purgedAt).toEqual(expect.any(Number))
    for (const id of ids.slice(1)) {
      expect(await remaining(t, id)).toHaveLength(1)
      expect((await live(t, id))?.purgedAt).toBeUndefined()
    }
    expect(await failures(t)).toHaveLength(ids.length - 1)
  })
})

describe('the chain', () => {
  it('stops scheduling when the depth cap is reached', async () => {
    const t = convexTest(schema, modules)
    const shopId = await t.run(async ctx => ctx.db.insert('shops', shopRow('user_purge')))
    for (const roomId of ['deep-a', 'deep-b']) {
      await t.run(async ctx =>
        ctx.db.insert('lives', {
          shopId,
          roomId,
          channelHandle: 'balespi.import1',
          status: 'ended' as const,
          startedAt: 1,
          endedAt: Date.now() - 3 * DAY,
          archivedAt: Date.now() - 2 * DAY,
        }),
      )
    }

    const chained = await t.mutation(purgeTick, { depth: 49 })
    expect(chained.more).toBe(true)
    expect(chained.cursor).toEqual(expect.any(Number))

    const capped = await t.mutation(purgeTick, { depth: 50 })
    expect(capped.liveId).toEqual(expect.anything())
    expect(capped.more).toBe(false)
    expect(capped.cursor).toBeNull()
  })

  it('is wired to the scheduler, not only to the cursor the tests carry', async () => {
    const t = convexTest(schema, modules)
    const { liveId } = await seed(t, {
      status: 'ended',
      endedAt: oldEnd(),
      archivedAt: Date.now() - DAY,
      events: Array.from({ length: 420 }, (_, i) => ({ type: 'member', sequence: 1 + i })),
    })

    // One call only: everything after it is the chain the deployment runs by itself, which needs the
    // timers the `runAfter(0, …)` schedule sits on.
    vi.useFakeTimers()
    await t.mutation(purgeTick, {})
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    vi.useRealTimers()

    expect(await remaining(t, liveId)).toHaveLength(0)
    expect((await live(t, liveId))?.purgedAt).toEqual(expect.any(Number))
  })
})

describe('the dry run (S8)', () => {
  it('reports eligibility with its reason and deletes nothing', async () => {
    const t = convexTest(schema, modules)
    const archived = await seed(t, {
      status: 'ended',
      endedAt: oldEnd(),
      archivedAt: Date.now() - DAY,
      events: likes(10),
    })
    const unarchived = await seed(t, { status: 'disconnected', endedAt: oldEnd(), events: likes(5) })
    const fresh = await seed(t, { status: 'ended', endedAt: Date.now() - 1000, archivedAt: Date.now(), events: likes(5) })
    const running = await seed(t, { status: 'connected', events: likes(5) })

    const plan = await t.query(purgePlan, {})
    const byId = new Map(plan.lives.map(row => [row.liveId, row]))

    expect(plan.retentionMs).toBe(DAY)
    expect(byId.get(archived.liveId)).toMatchObject({ eligible: true, reason: 'eligible' })
    expect(byId.get(unarchived.liveId)).toMatchObject({ eligible: false, reason: 'no-archive' })
    expect(byId.get(fresh.liveId)).toMatchObject({ eligible: false, reason: 'inside-window' })
    expect(byId.get(running.liveId)).toMatchObject({ eligible: false, reason: 'status-not-over' })
    for (const id of [archived.liveId, unarchived.liveId, fresh.liveId, running.liveId]) {
      expect((await live(t, id))?.purgedAt).toBeUndefined()
    }
    expect(await remaining(t, archived.liveId)).toHaveLength(10)
  })
})