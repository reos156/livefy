// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { convexTest } from 'convex-test'
import legacySchema from './lib/legacyLiveSchema'
import { internal } from './_generated/api'
import type { Id } from './_generated/dataModel'

// S7 (issue #110): the copy-and-clean arm, over a row as a deployment written before the split still
// holds it. `liveRuntimeBackfill.test.ts` covers the no-op arms against the real schema; this file
// covers the one that writes, and it needs `lib/legacyLiveSchema` because the current schema rejects
// the three fields this arm exists to move.
//
// The schema override is what lets the functions (typed against the real data model) run over the
// fixture: `_generated/schema` keeps answering with the committed one.
const modules = { ...import.meta.glob('./**/*.ts'), './_generated/schema.ts': () => import('./schema') }

const LEGACY_STATS = { comments: 40, gifts: 2, likes: 3, members: 4, shares: 5 }

// One instance per case: the rows are the fixture of these tests, and a shared database would make
// `pending` depend on what the previous case left behind.
const legacySuite = () => {
  const t = convexTest(legacySchema, modules)

  const legacyLive = async (extra: Record<string, unknown> = {}) =>
    await t.run(async ctx => {
    const row = {
      shopId: 'shop-legacy',
      roomId: `room-${Math.random()}`,
      channelHandle: 'synthetic_user_1',
      status: 'ended',
      startedAt: 1_000,
      stats: LEGACY_STATS,
      viewers: { viewerCount: 12 },
      lastEventAt: 1_796_000_000_900,
      ...extra,
    }
      return await ctx.db.insert('lives', row as never)
    })

  const runtimeOf = async (liveId: Id<'lives'>) =>
    await t.run(async ctx => {
      const rows = await ctx.db.query('liveRuntime').collect()
      return rows.filter(row => row.liveId === liveId)
    })

  const rowOf = async (liveId: Id<'lives'>) =>
    (await t.run(async ctx => ctx.db.get(liveId))) as unknown as Record<string, unknown>

  const plan = async () => await t.query(internal.liveRuntimeBackfill.backfillPlan, {})

  const backfill = (args: { limit?: number } = {}) =>
    t.mutation(internal.liveRuntimeBackfill.backfillBatch, args)

  return { t, legacyLive, runtimeOf, rowOf, plan, backfill }
}

describe('backfillBatch — the copy-and-clean arm (S7)', () => {
  it('moves the three fields off the row, inserts one document, and is idempotent', async () => {
    const { legacyLive, runtimeOf, rowOf, plan, backfill } = legacySuite()
    const liveId = await legacyLive()

    expect(await plan()).toEqual({ total: 1, pending: 1, alreadyMoved: 0 })

    expect(await backfill()).toEqual({ visited: 1, created: 1, cleaned: 1, pending: 0 })

    const runtime = await runtimeOf(liveId)
    expect(runtime).toHaveLength(1)
    expect(runtime[0].stats).toEqual(LEGACY_STATS)
    expect(runtime[0].viewers).toEqual({ viewerCount: 12 })
    expect(runtime[0].lastEventAt).toBe(1_796_000_000_900)

    const row = await rowOf(liveId)
    for (const field of ['stats', 'viewers', 'lastEventAt']) expect(row).not.toHaveProperty(field)

    // The second run visits nothing: the work is «this row still carries counters».
    expect(await backfill()).toEqual({ visited: 0, created: 0, cleaned: 0, pending: 0 })
    expect(await runtimeOf(liveId)).toHaveLength(1)
  })

  // L10: the case the first version of this mutation got wrong. Step 1 of the release deploys the new
  // writer while the row's counters are still declared, so a live read between step 1 and step 2 has
  // its runtime document created by a batch and *then* reaches the backfill. Skipping the copy there
  // deleted what the row had counted: the arm has to merge.
  it('merges into an existing document instead of deleting what the row counted', async () => {
    const { t, legacyLive, runtimeOf, rowOf, backfill } = legacySuite()
    const liveId = await legacyLive({ status: 'connected' })
    // What a batch wrote after the split: the comments read from then on, and a newer audience.
    await t.run(async ctx =>
      ctx.db.insert('liveRuntime', {
        liveId,
        stats: { comments: 3, gifts: 0, likes: 0, members: 0, shares: 0 },
        viewers: { viewerCount: 45 },
        lastEventAt: 1_796_000_002_000,
      }),
    )

    expect(await backfill()).toEqual({ visited: 1, created: 0, cleaned: 1, pending: 0 })

    const runtime = await runtimeOf(liveId)
    expect(runtime).toHaveLength(1)
    // The counters add: the row counted what arrived before the split, the document what came after.
    expect(runtime[0].stats).toEqual({ comments: 43, gifts: 2, likes: 3, members: 4, shares: 5 })
    // The audience and the last frame are observations, so the newer one wins.
    expect(runtime[0].viewers).toEqual({ viewerCount: 45 })
    expect(runtime[0].lastEventAt).toBe(1_796_000_002_000)
    // And the row is left with nothing to count a second time.
    const row = await rowOf(liveId)
    for (const field of ['stats', 'viewers', 'lastEventAt']) expect(row).not.toHaveProperty(field)
    expect(await backfill()).toEqual({ visited: 0, created: 0, cleaned: 0, pending: 0 })
  })

  it('keeps the row’s audience when the document never observed one', async () => {
    const { t, legacyLive, runtimeOf, backfill } = legacySuite()
    const liveId = await legacyLive({ status: 'connected' })
    await t.run(async ctx => ctx.db.insert('liveRuntime', { liveId, stats: { comments: 1, gifts: 0, likes: 0, members: 0, shares: 0 } }))

    await backfill()

    const runtime = await runtimeOf(liveId)
    expect(runtime[0].viewers).toEqual({ viewerCount: 12 })
    expect(runtime[0].lastEventAt).toBe(1_796_000_000_900)
  })

  // S7 says «por lotes»: a deployment with many lives must not be one transaction that rolls back
  // whole. `limit` is the bound, and `pending` is what tells the caller to come back.
  it('does at most `limit` transmissions per call and says how many are left', async () => {
    const { legacyLive, runtimeOf, backfill } = legacySuite()
    const first = await legacyLive()
    const second = await legacyLive()

    expect(await backfill({ limit: 1 })).toEqual({ visited: 1, created: 1, cleaned: 1, pending: 1 })
    expect(await backfill({ limit: 1 })).toEqual({ visited: 1, created: 1, cleaned: 1, pending: 0 })
    expect(await backfill({ limit: 1 })).toEqual({ visited: 0, created: 0, cleaned: 0, pending: 0 })

    expect(await runtimeOf(first)).toHaveLength(1)
    expect(await runtimeOf(second)).toHaveLength(1)
  })

  // `limit` comes from a shell, so 0 and a negative number are reachable by a typo. A call that does
  // nothing while answering `pending: 2` looks like a migration that will not finish; the bound is
  // therefore clamped to at least one live, and never to more than a transaction should write.
  it('clamps the bound instead of doing nothing on a limit of zero or a negative one', async () => {
    const { legacyLive, backfill } = legacySuite()
    await legacyLive()
    await legacyLive()

    expect(await backfill({ limit: 0 })).toEqual({ visited: 1, created: 1, cleaned: 1, pending: 1 })
    expect(await backfill({ limit: -5 })).toEqual({ visited: 1, created: 1, cleaned: 1, pending: 0 })
  })

  it('takes every pending live when the bound is larger than what is left', async () => {
    const { legacyLive, backfill } = legacySuite()
    await legacyLive()

    expect(await backfill({ limit: 500 })).toEqual({ visited: 1, created: 1, cleaned: 1, pending: 0 })
  })
})