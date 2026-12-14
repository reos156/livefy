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

/** Enqueue the archive of one closed transmission. Called from the five terminal transitions. */
export async function scheduleArchive(ctx: MutationCtx, liveId: Id<'lives'>): Promise<void> {
  await ctx.scheduler.runAfter(0, internal.liveArchive.archiveLive, { liveId })
}