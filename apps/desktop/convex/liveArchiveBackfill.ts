import { v } from 'convex/values'
import { internalMutation } from './_generated/server'
import type { Doc } from './_generated/dataModel'
import { enqueueArchive } from './archiveSchedule'
import { isOver } from './lib/liveConnection'

// V8 (issue #119), S5/S6: the sweep of closed transmissions that have no archive.
//
// It has two jobs at once. It is the bulk archive of the transmissions that closed before the
// trigger existed (sixteen of seventeen in `polite-parrot-887`), and it is the last resort after
// the bounded retries of `archiveLive` ran out (S4): a live that exhausted its attempts is still
// unarchived, so it is exactly what this walk selects.
//
// It walks by bounded batches, in creation order, and answers where it got to, so a caller chains
// the next batch instead of a cron carrying state between runs. Each visited transmission is either
// enqueued or counted as skipped — never dropped silently, because "skipped" is what tells the
// operator that a row exists and still has no archive.

/** How many transmissions one call visits when the caller names no bound. Small on purpose: each
 * one enqueues an archive that reads its comments and events, and a batch is what keeps one
 * transaction (and one burst of jobs) small. */
const DEFAULT_LIMIT = 25

/** The cap on one call, the same way `liveRuntimeBackfill.backfillBatch` bounds itself: the limit
 * comes from a shell, so zero, a negative and a typo are all reachable values. */
const MAX_LIMIT = 500

/**
 * One batch of the sweep (S5, S6).
 *
 * `after` is the `lives` id the previous batch ended on, or `null` to start from the oldest
 * transmission. The walk is the table's own insertion order — creation order, as S5 asks — and the
 * cursor is positioned by id, not by a timestamp: two transmissions created in the same millisecond
 * are two rows, and a millisecond boundary would step over one of them and leave it unarchived.
 *
 * A transmission is enqueued when it has no `archivedAt` and is **over** (`isOver`: `offline`,
 * `ended`, `disconnected`, `suspended-risk`). A live being read is excluded and counted rather than
 * forced (S6, L4 of #118): its file would freeze mid-live. So is a `reconnecting` one, and that is
 * the correction this criterion carries: `reconnecting` is an attempt in progress, not a closed
 * transmission, and archiving it would freeze a file the next batch invalidates — the action's own
 * guard only refuses `isReading`, so nothing else would stop it. Everything else the batch looked at
 * — not over, or already archived — is a `skipped`. `next` is the id to pass back as `after`, and
 * `null` when the walk reached the end of the table, so a caller chains until it sees `next: null`.
 */
export const archiveClosedBatch = internalMutation({
  args: {
    after: v.union(v.id('lives'), v.null()),
    limit: v.optional(v.number()),
  },
  returns: v.object({
    scheduled: v.number(),
    skipped: v.number(),
    next: v.union(v.id('lives'), v.null()),
  }),
  handler: async (ctx, { after, limit }) => {
    const bound = Math.min(Math.max(1, Math.trunc(limit ?? DEFAULT_LIMIT)), MAX_LIMIT)

    // The cursor row is looked up before the walk for one reason: a cursor that no longer exists
    // cannot be positioned, and starting over is safe (the archive is idempotent, and an archived
    // live is skipped by `archivedAt`), while answering "nothing left" would strand every older
    // transmission behind a deleted row.
    const cursor = after === null ? null : await ctx.db.get(after)
    let resuming = after === null || cursor === null

    const page: Doc<'lives'>[] = []
    for await (const live of ctx.db.query('lives').order('asc')) {
      if (!resuming) {
        if (live._id === after) resuming = true
        continue
      }
      page.push(live)
      if (page.length === bound) break
    }

    let scheduled = 0
    let skipped = 0
    for (const live of page) {
      if (live.archivedAt !== undefined || !isOver(live.status)) {
        skipped += 1
        continue
      }
      // V9 (issue #124): the backfill keeps scheduling while the archive on close is off — it is the
      // manual tool that archives a backlog, not the automatic trigger.
      await enqueueArchive(ctx, live._id)
      scheduled += 1
    }

    return {
      scheduled,
      skipped,
      next: page.length === bound ? page[page.length - 1]._id : null,
    }
  },
})