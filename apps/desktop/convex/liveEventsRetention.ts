import { v } from 'convex/values'
import { internalMutation, internalQuery } from './_generated/server'
import type { MutationCtx } from './_generated/server'
import { internal } from './_generated/api'
import type { Doc, Id } from './_generated/dataModel'
import { isOver } from './lib/liveConnection'
import { INTERACTION_TYPES, LIMIT } from './liveFeed'
import { recordArchiveFailureRow } from './liveArchiveData'

// V1 (issue #102): `liveEvents` grew without a ceiling because nothing ever deleted from it, so the
// table was monotonic by construction and the free plan's storage filled with frames nobody reads.
//
// The unit of deletion is a **transmission**, never an age: a sweep that removed rows older than the
// window would cut a live in half while it is still being read and leave a hole no reader can see.
// So a live is swept completely or not at all, and only when it is over, past the window, and already
// archived in R2 (#116) — the archive is the licence to delete, not an optimisation.

/** The window a closed transmission keeps its raw frames: 24 hours from `endedAt` (S1). */
export const RETENTION_MS = 24 * 60 * 60 * 1000

/**
 * Frames deleted per invocation (S3). A batch of 200 two-kilobyte rows is ~400 KB, far from the 16 MB
 * a single function execution may read — which is the wall that made counting this table impossible.
 */
export const PURGE_BATCH = 200

/** Transmissions one tick looks at before it gives up on finding one it is allowed to sweep. */
const CANDIDATES = 10

/** How many ticks one run may schedule for itself, so a bug cannot chain forever (S7). */
const MAX_CHAIN = 50

/** Transmissions the dry run reports. A bound, not a total: the sweep itself does not need it. */
const PLAN_LIVES = 50

/** The code the blocked live is recorded under, kept apart from the archive's own failure codes. */
export const BLOCKED_NO_ARCHIVE = 'purge-blocked-no-archive'

type Reason =
  | 'eligible'
  | 'status-not-over'
  | 'no-end-observed'
  | 'inside-window'
  | 'no-archive'
  | 'purged'

/**
 * Why a transmission is, or is not, a candidate (S1, S2, S5). `no-end-observed` is not the same
 * answer as `status-not-over`: a terminal row without `endedAt` means nobody saw the end, and the
 * schema says so on purpose — such a live is never swept, because 24 hours from *when* is a question
 * with no answer.
 */
function classify(row: Doc<'lives'>, now: number): Reason {
  if (!isOver(row.status)) return 'status-not-over'
  if (row.endedAt === undefined) return 'no-end-observed'
  if (row.endedAt >= now - RETENTION_MS) return 'inside-window'
  if (row.purgedAt !== undefined) return 'purged'
  if (row.archivedAt === undefined) return 'no-archive'
  return 'eligible'
}

/**
 * The oldest `PURGE_BATCH` frames of one transmission that are not part of the rail's floor (S4), and
 * how many it deleted.
 *
 * The floor is the newest `LIMIT` frames of each interaction type — the exact page `liveFeed.feed`
 * reads — taken through `by_live_type` in descending order, so computing it never scans the type.
 * The batch reads `PURGE_BATCH + floor` rows at most: when it comes back short, the transmission had
 * nothing else to delete, because the floor holds at most `LIMIT` rows per interaction type.
 */
async function purgeBatch(ctx: MutationCtx, liveId: Id<'lives'>): Promise<number> {
  const floor = new Set<string>()
  for (const type of INTERACTION_TYPES) {
    const newest = await ctx.db
      .query('liveEvents')
      .withIndex('by_live_type', q => q.eq('liveId', liveId).eq('type', type))
      .order('desc')
      .take(LIMIT)
    for (const row of newest) floor.add(row._id)
  }
  const window = await ctx.db
    .query('liveEvents')
    .withIndex('by_live_sequence', q => q.eq('liveId', liveId))
    .take(PURGE_BATCH + floor.size)
  const doomed = window.filter(row => !floor.has(row._id)).slice(0, PURGE_BATCH)
  for (const row of doomed) await ctx.db.delete(row._id)
  return doomed.length
}

/**
 * One bounded step of the sweep (S3, S7): it picks at most one transmission, deletes one batch from
 * it, and schedules the next step while it still may have work to do. Never the whole table, and
 * never more than one live at a time — the batch size is what keeps the reads legal, and the
 * transmission is what keeps the deletion meaningful.
 */
export const purgeTick = internalMutation({
  args: {
    depth: v.optional(v.number()),
    before: v.optional(v.number()),
    // The transmissions already examined at the `before` boundary. `endedAt` has millisecond
    // precision and is not unique, so a strict `<` cursor steps over every transmission sharing the
    // boundary's millisecond — a live that would then never be purged at all. The page is re-fetched
    // inclusively (`lte`) and these ids are what keeps the walk moving through a tie.
    seen: v.optional(v.array(v.id('lives'))),
  },
  returns: v.object({
    now: v.number(),
    cutoff: v.number(),
    liveId: v.union(v.null(), v.id('lives')),
    deleted: v.number(),
    finished: v.boolean(),
    skipped: v.array(v.object({ liveId: v.id('lives'), code: v.string() })),
    more: v.boolean(),
    /** Where the next step resumes, or null when this step was the last one. */
    cursor: v.union(v.null(), v.number()),
    /** The ids examined at that cursor, so the next step does not re-examine them. */
    seen: v.array(v.id('lives')),
  }),
  handler: async (ctx, { depth, before, seen }) => {
    const now = Date.now()
    const cutoff = now - RETENTION_MS
    const step = depth ?? 0
    // The cursor is what keeps a blocked transmission from starving the ones behind it: a page that
    // holds nothing sweepable is left behind and the next step starts below it. Without it, ten
    // unarchived lives at the top of the range would hide every archived one forever — measured on
    // the development deployment before this existed.
    const upper = before ?? cutoff

    // The candidate range comes from the index, and it excludes by construction every transmission
    // whose end was never observed: an absent optional field is not in the index at all.
    const examined = new Set<string>(seen ?? [])
    const fetched = await ctx.db
      .query('lives')
      .withIndex('by_ended_at', q => (before === undefined ? q.lt('endedAt', cutoff) : q.lte('endedAt', before)))
      .order('desc')
      .filter(q => q.eq(q.field('purgedAt'), undefined))
      .take(CANDIDATES + examined.size)
    // The window is widened by exactly the ids already examined, so the ones behind a tie are still
    // fetched: a page that came back empty after the exclusion is the only end of the walk.
    const candidates = fetched.filter(row => !examined.has(row._id)).slice(0, CANDIDATES)

    const skipped: { liveId: Id<'lives'>; code: string }[] = []
    const looked: Id<'lives'>[] = []
    let target: Doc<'lives'> | null = null
    let cursor: number | null = null
    for (const row of candidates) {
      looked.push(row._id)
      cursor = row.endedAt ?? cursor
      const reason = classify(row, now)
      if (reason === 'eligible') {
        target = row
        break
      }
      if (reason === 'no-archive') {
        // S2: the human's decision was «block and warn», not «delete anyway». The blocked live keeps
        // its frames and the alarm is a countable row, which is also what the archive's own failures
        // already look like.
        await recordArchiveFailureRow(ctx, {
          liveId: row._id,
          shopId: row.shopId,
          at: now,
          code: BLOCKED_NO_ARCHIVE,
          message: 'the retention sweep needs a durable archive before it may delete a transmission',
        })
        skipped.push({ liveId: row._id, code: BLOCKED_NO_ARCHIVE })
        continue
      }
      skipped.push({ liveId: row._id, code: reason })
    }

    // The walk is over: everything at this boundary was already examined.
    if (candidates.length === 0) {
      return {
        now,
        cutoff,
        liveId: null,
        deleted: 0,
        finished: false,
        skipped,
        more: false,
        cursor: null,
        seen: [],
      }
    }

    const nextSeen = [...examined, ...looked].map(id => id as Id<'lives'>)

    if (target === null) {
      // Nothing sweepable in this page: continue at the same boundary carrying the ids already looked
      // at, which is the only way the sweep both reaches a transmission hidden behind ten blocked
      // ones and steps through a millisecond shared by more transmissions than a page holds.
      const more = cursor !== null && cursor > 0 && step < MAX_CHAIN
      if (more) {
        await ctx.scheduler.runAfter(0, internal.liveEventsRetention.purgeTick, {
          depth: step + 1,
          before: cursor as number,
          seen: nextSeen,
        })
      }
      return {
        now,
        cutoff,
        liveId: null,
        deleted: 0,
        finished: false,
        skipped,
        more,
        cursor: more ? cursor : null,
        seen: more ? nextSeen : [],
      }
    }

    const deleted = await purgeBatch(ctx, target._id)
    const finished = deleted < PURGE_BATCH
    // S5: the marker is what lets the next tick look at a different transmission.
    if (finished) await ctx.db.patch(target._id, { purgedAt: now })

    const more = step < MAX_CHAIN
    // The cursor only moves below a transmission that is *finished*. A batch that filled up leaves
    // the rest of that live to be swept next, so advancing here would strand it: measured by a test
    // that expects 500 frames to take three steps, not one.
    const resumeAt = finished ? (target.endedAt ?? cutoff) : (before ?? cutoff)
    // A batch that filled up must be allowed to look at that same transmission again, so the target
    // is not carried into the exclusion set while it still has rows to sweep.
    const seenAfterTarget: Id<'lives'>[] = finished
      ? nextSeen
      : nextSeen.filter(id => id !== target._id)
    if (more) {
      await ctx.scheduler.runAfter(0, internal.liveEventsRetention.purgeTick, {
        depth: step + 1,
        before: resumeAt,
        seen: seenAfterTarget,
      })
    }
    return {
      now,
      cutoff,
      liveId: target._id,
      deleted,
      finished,
      skipped,
      more,
      cursor: more ? resumeAt : null,
      seen: more ? seenAfterTarget : [],
    }
  },
})

/**
 * The dry run (S8): what the sweep would find and why, for the operator and for the measurement the
 * issue asks for. It deletes nothing and reads only one document per transmission — `lastSequence` is
 * the position of its last frame, which is a count proxy that costs one read instead of a scan.
 */
export const purgePlan = internalQuery({
  args: {},
  returns: v.object({
    now: v.number(),
    cutoff: v.number(),
    retentionMs: v.number(),
    lives: v.array(
      v.object({
        liveId: v.id('lives'),
        status: v.string(),
        endedAt: v.union(v.null(), v.number()),
        archivedAt: v.union(v.null(), v.number()),
        purgedAt: v.union(v.null(), v.number()),
        lastSequence: v.union(v.null(), v.number()),
        eligible: v.boolean(),
        reason: v.string(),
      }),
    ),
  }),
  handler: async ctx => {
    const now = Date.now()
    const rows = await ctx.db.query('lives').take(PLAN_LIVES)
    const lives = []
    for (const row of rows) {
      const newest = await ctx.db
        .query('liveEvents')
        .withIndex('by_live_sequence', q => q.eq('liveId', row._id))
        .order('desc')
        .take(1)
      const reason = classify(row, now)
      lives.push({
        liveId: row._id,
        status: row.status,
        endedAt: row.endedAt ?? null,
        archivedAt: row.archivedAt ?? null,
        purgedAt: row.purgedAt ?? null,
        lastSequence: newest[0]?.sequence ?? null,
        eligible: reason === 'eligible',
        reason,
      })
    }
    return { now, cutoff: now - RETENTION_MS, retentionMs: RETENTION_MS, lives }
  },
})
