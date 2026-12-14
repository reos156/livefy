import { v } from 'convex/values'
import { internalMutation, internalQuery } from './_generated/server'
import type { Doc } from './_generated/dataModel'

// V4 (issue #110), S7: the counters that a live counted before this change still sit on the
// transmission's row. This is the one write that moves them to `liveRuntime` and takes them off
// `lives`, so the number has one owner and a reader never has to look in two places.
//
// It is a migration and it says so: it is `internal*`, it runs by hand against a deployment, it is
// resumable (each visited live is done after one transaction) and idempotent (the work is "this row
// still carries counters", so a second run finds none). The rows it touches are the ones written
// before the split; everything written after it starts in the document it belongs to.

/** The three fields a live carried before V4. They are no longer in the schema, and this module is
 * the only place that still knows their names — because it is what removes them from the rows that
 * have them. */
type LegacyCounters = {
  stats?: { comments: number; gifts: number; likes: number; members: number; shares: number }
  viewers?: { viewerCount: number; totalViewers?: number }
  lastEventAt?: number
}

const legacyOf = (live: Doc<'lives'>): LegacyCounters => live as unknown as LegacyCounters

/**
 * What the runtime document of a live has to carry, given the counters still on its row. `null` is
 * "there is nothing to move": either the row was written after the split or the backfill already ran
 * on it, and both are the same answer — nothing to do, nothing to insert.
 *
 * Pure and exported on purpose: the copy is the part worth arguing about (which fields travel, and
 * that an absent one stays absent instead of becoming a zero nobody counted), and it can be read and
 * tested without a deployment that still holds such a row.
 */
export function runtimeFrom(live: Doc<'lives'>): LegacyCounters | null {
  const legacy = legacyOf(live)
  const carries =
    legacy.stats !== undefined || legacy.viewers !== undefined || legacy.lastEventAt !== undefined
  if (!carries) return null
  return {
    ...(legacy.stats === undefined ? {} : { stats: legacy.stats }),
    ...(legacy.viewers === undefined ? {} : { viewers: legacy.viewers }),
    ...(legacy.lastEventAt === undefined ? {} : { lastEventAt: legacy.lastEventAt }),
  }
}

/** The patch that takes the three fields off the transmission's row. `undefined` deletes the field. */
const forgetCounters = { stats: undefined, viewers: undefined, lastEventAt: undefined } as unknown as Partial<
  Doc<'lives'>
>

/**
 * The counters of a live that was read **across** the split: some before the deploy that started
 * writing `liveRuntime`, some after it. The two sets are disjoint by construction — the runtime
 * counts the batches that arrived since it exists, the row counts the ones that arrived before — so
 * the counters add, and the audience and the last frame are the newer observation of the two.
 *
 * Summing is what makes this arm safe to run after step 1 of the release (`backfillBatch` would
 * otherwise drop what the row counted: see L10). It is also safe to run twice: the second run finds
 * the row already cleaned, so `runtimeFrom` answers `null` and nothing is added again.
 */
function mergedRuntime(legacy: LegacyCounters, existing: Doc<'liveRuntime'>) {
  const counted = (left?: LegacyCounters['stats'], right?: LegacyCounters['stats']) => ({
    comments: (left?.comments ?? 0) + (right?.comments ?? 0),
    gifts: (left?.gifts ?? 0) + (right?.gifts ?? 0),
    likes: (left?.likes ?? 0) + (right?.likes ?? 0),
    members: (left?.members ?? 0) + (right?.members ?? 0),
    shares: (left?.shares ?? 0) + (right?.shares ?? 0),
  })
  const lastEventAt =
    existing.lastEventAt === undefined
      ? legacy.lastEventAt
      : legacy.lastEventAt === undefined
        ? existing.lastEventAt
        : Math.max(existing.lastEventAt, legacy.lastEventAt)
  return {
    stats: existing.stats === undefined && legacy.stats === undefined ? undefined : counted(legacy.stats, existing.stats),
    // The runtime's audience is the newer reading, so it wins when both spoke.
    viewers: existing.viewers ?? legacy.viewers,
    ...(lastEventAt === undefined ? {} : { lastEventAt }),
  }
}

/**
 * What the backfill would do, without doing it: the dry run `#102`'s purge established, for the same
 * reason — a migration over real rows is run after reading how many there are.
 */
export const backfillPlan = internalQuery({
  args: {},
  returns: v.object({ total: v.number(), pending: v.number(), alreadyMoved: v.number() }),
  handler: async ctx => {
    const lives = await ctx.db.query('lives').collect()
    let pending = 0
    for (const live of lives) if (runtimeFrom(live) !== null) pending += 1
    return { total: lives.length, pending, alreadyMoved: lives.length - pending }
  },
})

/**
 * The backfill itself: up to `limit` transmissions per call, so one transaction stays small on a
 * deployment with many lives. The caller repeats until `pending` is zero — that is the resumability
 * this relies on, and it is what makes the plan query the thing to read before and after.
 *
 * `created` and `cleaned` are counted apart on purpose: a live that was read after the split already
 * has a runtime document, so the work there is merging its row's counters into it — never a second
 * document. The write to the runtime happens first and the removal from the row second, in the same
 * transaction, so a failure between them cannot leave two owners of the same number or a number
 * that exists nowhere.
 */
export const backfillBatch = internalMutation({
  args: { limit: v.optional(v.number()) },
  returns: v.object({ visited: v.number(), created: v.number(), cleaned: v.number(), pending: v.number() }),
  handler: async (ctx, { limit }) => {
    const pendingLives = (await ctx.db.query('lives').collect()).filter(live => runtimeFrom(live) !== null)
    // The bound is called from a shell, so zero and negatives are reachable by a typo. `null` would be
    // a call that does nothing and still answers `pending`, which is exactly what a migration that
    // will never finish looks like; the cap keeps one transaction from carrying the whole table.
    const bound = Math.min(Math.max(1, Math.trunc(limit ?? 100)), 500)
    const work = pendingLives.slice(0, bound)
    let visited = 0
    let created = 0
    let cleaned = 0
    for (const live of work) {
      const legacy = runtimeFrom(live)
      if (legacy === null) continue
      const existing = await ctx.db
        .query('liveRuntime')
        .withIndex('by_live', q => q.eq('liveId', live._id))
        .first()
      if (existing === null) {
        await ctx.db.insert('liveRuntime', { liveId: live._id, ...legacy })
        created += 1
      } else {
        await ctx.db.patch(existing._id, mergedRuntime(legacy, existing))
      }
      await ctx.db.patch(live._id, forgetCounters)
      cleaned += 1
      visited += 1
    }
    // What is left is what this call did not take: every live it took is clean in this same
    // transaction, and a rollback would have taken the whole call with it.
    return { visited, created, cleaned, pending: pendingLives.length - work.length }
  },
})
