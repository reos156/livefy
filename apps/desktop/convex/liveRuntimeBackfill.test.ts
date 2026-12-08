import { convexTest } from 'convex-test'
import { describe, expect, it } from 'vitest'
import schema from './schema'
import { runtimeFrom } from './liveRuntimeBackfill'
import { internal } from './_generated/api'
import type { Doc } from './_generated/dataModel'

const modules = import.meta.glob('./**/*.ts')
type Test = ReturnType<typeof convexTest>

async function seeded() {
  const t: Test = convexTest(schema, modules)
  const shopId = await t.run(async ctx =>
    ctx.db.insert('shops', {
      ownerId: 'owner-1',
      name: 'Tienda Uno',
      description: 'Ropa urbana',
      categorySlugs: ['ropa-y-accesorios'],
      paymentMethodSlugs: ['nequi'],
      paymentData: [{ slug: 'nequi', value: '3001234567' }],
      whatsapp: { dialCode: '+57', number: '3001234567' },
      wizardCompletedAt: 1,
      updatedAt: 1,
    }),
  )
  return { t, shopId }
}

const liveRow = (shopId: Doc<'shops'>['_id'], startedAt: number) => ({
  shopId,
  roomId: `room-${startedAt}`,
  channelHandle: 'synthetic_user_1',
  status: 'ended' as const,
  startedAt,
})

/**
 * A row as the development deployment still holds it: written before V4, with the counters on the
 * transmission itself. The cast is the point — those three fields are no longer in the schema, which
 * is exactly what the backfill exists to fix.
 */
const legacyRow = (base: ReturnType<typeof liveRow>): Doc<'lives'> =>
  ({
    ...base,
    stats: { comments: 5, gifts: 2, likes: 1, members: 0, shares: 0 },
    viewers: { viewerCount: 12 },
    lastEventAt: 1_796_000_000_900,
  }) as unknown as Doc<'lives'>

describe('runtimeFrom — what a legacy row still carries', () => {
  it('moves the counters, the audience and the last frame, and invents nothing else', async () => {
    const { shopId } = await seeded()

    expect(runtimeFrom(legacyRow(liveRow(shopId, 1_000)))).toEqual({
      stats: { comments: 5, gifts: 2, likes: 1, members: 0, shares: 0 },
      viewers: { viewerCount: 12 },
      lastEventAt: 1_796_000_000_900,
    })
  })

  it('carries only the fields the row has, so an absent one stays absent', async () => {
    const { shopId } = await seeded()
    const onlyStats = {
      ...liveRow(shopId, 1_000),
      stats: { comments: 2, gifts: 0, likes: 0, members: 0, shares: 0 },
    } as unknown as Doc<'lives'>

    const moved = runtimeFrom(onlyStats)

    expect(moved).toEqual({ stats: { comments: 2, gifts: 0, likes: 0, members: 0, shares: 0 } })
    // A zero audience is a number nobody observed; it must not appear.
    expect(moved).not.toHaveProperty('viewers')
  })

  it('answers nothing to move for a row written after the split', async () => {
    const { shopId } = await seeded()

    expect(runtimeFrom(liveRow(shopId, 1_000) as unknown as Doc<'lives'>)).toBeNull()
  })
})

describe('backfillPlan — the dry run', () => {
  it('counts the transmissions that still hold counters and the ones already moved', async () => {
    const { t, shopId } = await seeded()
    const liveId = await t.run(async ctx => ctx.db.insert('lives', liveRow(shopId, 1_000)))
    await t.run(async ctx => ctx.db.insert('liveRuntime', { liveId, stats: { comments: 1, gifts: 0, likes: 0, members: 0, shares: 0 } }))

    expect(await t.query(internal.liveRuntimeBackfill.backfillPlan, {})).toEqual({ total: 1, pending: 0, alreadyMoved: 1 })
  })

  it('answers zero over a deployment with no transmissions', async () => {
    const { t } = await seeded()

    expect(await t.query(internal.liveRuntimeBackfill.backfillPlan, {})).toEqual({ total: 0, pending: 0, alreadyMoved: 0 })
  })
})

// S7: the backfill is a migration over rows that exist only in a deployment written before the
// split, so what a test can hold here is the shape it leaves behind: nothing pending, nothing
// duplicated, and a second run that neither inserts nor deletes. The copy arm itself is covered
// above, and the real counts are read from the deployment with `backfillPlan` before and after.
describe('backfillBatch — a second run changes nothing', () => {
  it('leaves a live that was written after the split exactly as it was', async () => {
    const { t, shopId } = await seeded()
    const liveId = await t.run(async ctx => ctx.db.insert('lives', liveRow(shopId, 1_000)))
    await t.run(async ctx => ctx.db.insert('liveRuntime', { liveId, stats: { comments: 7, gifts: 0, likes: 0, members: 0, shares: 0 } }))

    expect(await t.mutation(internal.liveRuntimeBackfill.backfillBatch, {})).toEqual({ visited: 0, created: 0, cleaned: 0, pending: 0 })

    const runtime = await t.run(async ctx => {
      const rows = await ctx.db.query('liveRuntime').collect()
      return rows.filter(row => row.liveId === liveId)
    })
    expect(runtime).toHaveLength(1)
    expect(runtime[0].stats).toEqual({ comments: 7, gifts: 0, likes: 0, members: 0, shares: 0 })
  })

  it('never creates a second document for a live that already has one', async () => {
    const { t, shopId } = await seeded()
    const liveId = await t.run(async ctx => ctx.db.insert('lives', liveRow(shopId, 1_000)))
    await t.run(async ctx => ctx.db.insert('liveRuntime', { liveId, lastEventAt: 1_796_000_000_900 }))

    await t.mutation(internal.liveRuntimeBackfill.backfillBatch, {})
    await t.mutation(internal.liveRuntimeBackfill.backfillBatch, {})

    const runtime = await t.run(async ctx => ctx.db.query('liveRuntime').collect())
    expect(runtime).toHaveLength(1)
    expect(runtime[0].lastEventAt).toBe(1_796_000_000_900)
  })
})