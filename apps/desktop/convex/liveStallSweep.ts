import { v } from 'convex/values'
import { internalMutation, internalQuery } from './_generated/server'
import type { MutationCtx, QueryCtx } from './_generated/server'
import type { Doc } from './_generated/dataModel'
import { clearLineup, clearOffer } from './lib/products'
import { scheduleArchive } from './archiveSchedule'
import type { LiveConnectionState } from './lib/liveConnection'

// V7 (issue #118): a transmission that stopped receiving frames and was never closed stayed in
// `connected` for ever. Measured on `polite-parrot-887`: `m175qyhw…` read for 2 h 22 min on
// 2026-12-01 and was still `connected`, without `endedAt`, thirteen days later — out of reach of
// the retention sweep of #102, which only looks at transmissions with an end, and out of reach of
// the archive of #119, which is enqueued by an ending. The last twelve frames were normal and
// nothing said the live was over: a hard cut, not a close by the vendor (L3).
//
// The window belongs to the backend and not to the screen (L4). The renderer has its own and far
// shorter one — `DEAD_READING_MS`, in `useLiveRetraction` — because it judges a socket: hiding a
// stalled read from the panel costs nothing if the socket comes back. Ending a transmission does,
// so thirty minutes of silence is what it takes here, and a network hiccup never reaches it.

/**
 * The silence that closes a transmission (S1, L4): 30 minutes without a single frame. One exported
 * constant, because the sweep and the dry run must agree and the deployment has no other window.
 */
export const STALL_MS = 30 * 60 * 1000

/**
 * Transmissions one invocation closes (S4): small enough to stay a transaction of its own — each one
 * patches the transmission, its shop's offer and its list, and enqueues an archive — and large
 * enough that the ordinary case, a handful of dead reads, is done in a single run.
 */
export const STALL_BATCH = 25

/**
 * The reason a transmission closed with no frames (L2): the human's choice between a seventh state
 * and a close reason. `disconnected` is already in `OVER_STATES`, which is what makes the
 * transmission archivable and purgable; the reason is what names the case without touching the
 * vocabulary of six states or the panel's label map.
 */
export const NO_FRAMES = 'NO-FRAMES'

/** Transmissions the dry run reports per reading state. A bound, not a total. */
const PLAN_LIVES = 50

/**
 * Transmissions one run reads per reading state before it decides (S4). Wider than the batch on
 * purpose: the batch is what one transaction *writes*, and the reading states are read to find the
 * stalled ones among them. A page of a hundred per state is a deployment of a hundred shops still
 * reading at once, which is far beyond anything this product has, and a stalled transmission behind
 * a full page waits only until the ones ahead of it leave the reading states — every one of them
 * leaves, through this sweep or through another ending, because a transmission that is read for
 * ever is the bug #118 named.
 */
const SCAN_LIVES = 100

/**
 * The states a stall can end (S1): a live being read, and the attempt to read it again. Neither is
 * in `OVER_STATES`, and every state that is terminal is absent — closing those would rewrite an
 * ending somebody already observed.
 */
const STALL_STATES: readonly LiveConnectionState[] = ['connected', 'reconnecting']

type Reading = {
  live: Doc<'lives'>
  /** The instant the silence is measured from: the last frame, or `startedAt` when there was none. */
  lastFrameAt: number
  silentForMs: number
  wouldClose: boolean
}

/**
 * Every transmission in reading, with how long it has been silent (S1, S4), the oldest silence
 * first.
 *
 * `by_status` (S8) is what makes this a lookup instead of a scan: the index is on the state alone,
 * and each state is asked for on its own because a single-field index cannot be asked for two at
 * once. One `liveRuntime` document is read per candidate through `by_live` — the frame's instant,
 * not a join over the frames themselves.
 *
 * The page is wider than the batch (`SCAN_LIVES`): what one invocation *writes* is bounded by
 * `STALL_BATCH`, and what it *reads* has to be wide enough to find the stalled ones among the
 * reading.
 *
 * The oldest first is also what keeps the batch fair: a run that closes twenty-five of forty dead
 * transmissions keeps the fifteen whose sockets died most recently for the next run, instead of
 * starving whichever ones it happens to read first.
 */
async function readingsOf(ctx: QueryCtx | MutationCtx, now: number, scan: number): Promise<Reading[]> {
  const readings: Reading[] = []
  for (const state of STALL_STATES) {
    const rows = await ctx.db
      .query('lives')
      .withIndex('by_status', q => q.eq('status', state))
      .take(scan)
    for (const live of rows) {
      const runtime = await ctx.db
        .query('liveRuntime')
        .withIndex('by_live', q => q.eq('liveId', live._id))
        .first()
      // S1: the silence is the last frame of any type, and a transmission that never received one
      // has no `liveRuntime` document at all — or one whose batch carried no frames — so `startedAt`
      // is the only instant left. It is the moment the read began, which is when the silence began
      // too when nothing ever arrived.
      const lastFrameAt = runtime?.lastEventAt ?? live.startedAt
      const silentForMs = now - lastFrameAt
      readings.push({ live, lastFrameAt, silentForMs, wouldClose: silentForMs > STALL_MS })
    }
  }
  return readings.sort((a, b) => a.lastFrameAt - b.lastFrameAt).slice(0, scan)
}

/**
 * The dry run (S4): what the sweep would close and how long each transmission has been silent. It
 * writes nothing — no transmission, no offer, no list — so it is safe to run against the
 * development deployment before the sweep is deployed to it.
 */
export const stallPlan = internalQuery({
  args: {},
  returns: v.object({
    now: v.number(),
    stallMs: v.number(),
    lives: v.array(
      v.object({
        liveId: v.id('lives'),
        status: v.string(),
        /** The instant the silence is measured from: the last frame, or `startedAt` without one. */
        lastEventAt: v.number(),
        silentForMs: v.number(),
        wouldClose: v.boolean(),
      }),
    ),
  }),
  handler: async ctx => {
    const now = Date.now()
    const readings = await readingsOf(ctx, now, PLAN_LIVES)
    return {
      now,
      stallMs: STALL_MS,
      lives: readings.map(reading => ({
        liveId: reading.live._id,
        status: reading.live.status,
        lastEventAt: reading.lastFrameAt,
        silentForMs: reading.silentForMs,
        wouldClose: reading.wouldClose,
      })),
    }
  },
})

/**
 * The sweep (S1-S5): closes up to `STALL_BATCH` transmissions whose last frame is older than the
 * window, and answers how many it closed so a caller can chain it without one big transaction.
 *
 * The ending is the sixth route of the reading, and it is deliberately the same ending as the other
 * five (S3): the transmission becomes `disconnected` with `endReason: 'NO-FRAMES'`, the shop's offer
 * and the live's list go in the same transaction, and the archive is enqueued. A route that only
 * patched the status would leave a transmission that never enters the purge — the hole #119 closed —
 * and a live still offering a product nobody is watching.
 */
export const closeStalledBatch = internalMutation({
  args: { limit: v.optional(v.number()) },
  returns: v.object({ closed: v.number() }),
  handler: async (ctx, { limit }) => {
    const now = Date.now()
    // S4: `limit` may only lower the batch. A caller that asked for a thousand must not turn an
    // hourly cron into one transaction over the whole table.
    const cap = Math.min(Math.max(limit ?? STALL_BATCH, 0), STALL_BATCH)
    if (cap === 0) return { closed: 0 }

    const readings = await readingsOf(ctx, now, SCAN_LIVES)
    const stalled = readings.filter(reading => reading.wouldClose).slice(0, cap)

    for (const { live, lastFrameAt } of stalled) {
      // S2: `endedAt` is when the transmission really stopped being read, not when this sweep
      // noticed — the last frame is the end of the live, and a thirteen-day-old row patched with
      // today's clock would record a live that never happened.
      await ctx.db.patch(live._id, {
        status: 'disconnected',
        endedAt: lastFrameAt,
        endReason: NO_FRAMES,
      })
      // S3: the offer and the list go with the live, in the same transaction, and at the instant the
      // live ended — exactly like `stopReading` and the four endings before it.
      await clearOffer(ctx, live.shopId, lastFrameAt)
      await clearLineup(ctx, live._id)
      await scheduleArchive(ctx, live._id)
    }

    // S5: the sweep keeps no record of what it closed. The row is out of the reading states when the
    // transaction commits, so a second run finds nothing, closes nothing and rewrites neither
    // `endedAt` nor the reason.
    return { closed: stalled.length }
  },
})
