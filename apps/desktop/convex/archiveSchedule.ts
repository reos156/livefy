import type { Id } from './_generated/dataModel'
import { internal } from './_generated/api'
import type { MutationCtx } from './_generated/server'

// V8 (issue #119), S1: the trigger of the archive, in one place.
//
// `liveArchive.archiveLive` existed since #116 and nothing called it, so one of seventeen
// transmissions in `polite-parrot-887` had an `archivedAt` — the one archived by hand. The trigger
// is the ending of the live, not a cron (L1), and the endings are four writes in
// `liveIngestWrites`; each of them calls this. A route that forgets it is a live that never
// archives, which is why the four call sites and this one function are the whole of S1.
//
// `runAfter(0, …)` and not a call: the upload signs requests and compresses with zlib in Node, so
// it is an action and cannot run inside the mutation's transaction. Zero delay is not a queue with
// a wait behind it — the archive begins as soon as the write that ended the live is committed.
//
// The scheduling is idempotent by construction (S2): a second call enqueues a second job, and the
// job is safe twice because the prefix comes from `startedAt` and `markArchived` is a patch. No
// deduplication state is added for it; #116's guarantees are what makes the repeat harmless.

// V9 (issue #124): the archive on close is off while the project runs on the Starter plan, which
// charges per use. Measured on 2026-12-14 in `polite-parrot-887`: archiving 23 transmissions cost
// 96 MB of Database I/O (4,2 MB per transmission, `eventsPage` 97 % of it) and the retention sweep
// that depends on it another 234,5 MB. On a plan that bills by the gigabyte neither pays for itself.
//
// Reactivating is flipping this switch, and **the order matters**: archiving first — plus running
// `liveArchiveBackfill.archiveClosedBatch` over the backlog — and only then the retention cron of
// `crons.ts`. A sweep that runs without an archive does not delete anything: it marks every closed
// transmission `purge-blocked-no-archive` (S2 of #102) and the storage keeps growing anyway.
let archiveOnClose = false

/** Whether a closing transition enqueues its archive. Off is the delivered state (V9, #124). */
export function isArchiveOnClose(): boolean {
  return archiveOnClose
}

/**
 * Test seam. The flows of #116/#118/#119 keep their coverage of the R2 contract while the switch is
 * off; nothing in the application calls this, and `archiveSchedule.test.ts` is what pins both
 * positions of the switch.
 */
export function setArchiveOnClose(value: boolean): void {
  archiveOnClose = value
}

/** Enqueue the archive of one closed transmission. Called from the five terminal transitions. */
export async function scheduleArchive(ctx: MutationCtx, liveId: Id<'lives'>): Promise<void> {
  if (!archiveOnClose) return
  await enqueueArchive(ctx, liveId)
}

/**
 * Enqueue the archive regardless of `ARCHIVE_ON_CLOSE`: the backfill's sweep is a manual tool, not
 * the automatic trigger, and it has to keep working while the archive on close is off — it is the
 * one thing that can archive a backlog before the retention sweep is allowed to return.
 */
export async function enqueueArchive(ctx: MutationCtx, liveId: Id<'lives'>): Promise<void> {
  await ctx.scheduler.runAfter(0, internal.liveArchive.archiveLive, { liveId })
}