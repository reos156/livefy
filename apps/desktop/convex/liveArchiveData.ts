import { v } from 'convex/values'
import { internalMutation, internalQuery } from './_generated/server'
import type { MutationCtx } from './_generated/server'
import type { Id } from './_generated/dataModel'
import { archivePrefixOf, commentLine, eventLine } from './lib/liveArchive'

// V6 (issue #116): the database half of the archive. It lives apart from `liveArchive.ts` because a
// `"use node"` module can only define actions — the split is Convex's rule, not a preference — and
// keeping the queries and mutations here means the Node bundle holds nothing but the upload.

/**
 * What the archive action reads first: the transmission and its counters, in one query. `null` is a
 * `liveId` that does not exist, which is a different answer from a live that cannot be archived.
 */
export const archiveSource = internalQuery({
  args: { liveId: v.id('lives') },
  returns: v.union(
    v.null(),
    v.object({
      live: v.object({
        shopId: v.id('shops'),
        roomId: v.string(),
        channelHandle: v.string(),
        status: v.string(),
        startedAt: v.number(),
        endedAt: v.optional(v.number()),
        endReason: v.optional(v.string()),
        failure: v.optional(v.object({ code: v.string(), meaning: v.string(), at: v.number() })),
      }),
      handle: v.optional(v.string()),
      prefix: v.string(),
      runtime: v.union(
        v.null(),
        v.object({
          stats: v.optional(
            v.object({
              comments: v.number(),
              gifts: v.number(),
              likes: v.number(),
              members: v.number(),
              shares: v.number(),
            }),
          ),
          viewers: v.optional(v.object({ viewerCount: v.number(), totalViewers: v.optional(v.number()) })),
          lastEventAt: v.optional(v.number()),
        }),
      ),
    }),
  ),
  handler: async (ctx, { liveId }) => {
    const live = await ctx.db.get(liveId)
    if (live === null) return null
    const shop = await ctx.db.get(live.shopId)
    const runtime = await ctx.db
      .query('liveRuntime')
      .withIndex('by_live', q => q.eq('liveId', liveId))
      .first()
    return {
      live: {
        shopId: live.shopId,
        roomId: live.roomId,
        channelHandle: live.channelHandle,
        status: live.status,
        startedAt: live.startedAt,
        ...(live.endedAt === undefined ? {} : { endedAt: live.endedAt }),
        ...(live.endReason === undefined ? {} : { endReason: live.endReason }),
        ...(live.failure === undefined ? {} : { failure: live.failure }),
      },
      ...(shop?.tiktokBotHandle === undefined ? {} : { handle: shop.tiktokBotHandle }),
      // V6, ajuste del 2026-12-14: the shop goes by its id — what a pipeline joins on and what never
      // changes — and the live by when it started. The readable facts travel in `meta.json`.
      prefix: archivePrefixOf(live.shopId, live.startedAt),
      runtime:
        runtime === null
          ? null
          : {
              ...(runtime.stats === undefined ? {} : { stats: runtime.stats }),
              ...(runtime.viewers === undefined ? {} : { viewers: runtime.viewers }),
              ...(runtime.lastEventAt === undefined ? {} : { lastEventAt: runtime.lastEventAt }),
            },
    }
  },
})

/**
 * One page of a collection, ascending by the index the query names. The action loops until
 * `isDone` (L2): returning a live in one go would run into the read limit and, worse, into the
 * response size, and a truncated archive that looks complete is the failure mode this issue exists
 * to prevent.
 */
export const commentsPage = internalQuery({
  args: { liveId: v.id('lives'), cursor: v.union(v.string(), v.null()), limit: v.number() },
  returns: v.object({
    lines: v.array(v.string()),
    isDone: v.boolean(),
    continueCursor: v.string(),
  }),
  handler: async (ctx, { liveId, cursor, limit }) => {
    const page = await ctx.db
      .query('liveComments')
      .withIndex('by_live_time', q => q.eq('liveId', liveId))
      .paginate({ numItems: limit, cursor })
    // Serialised here rather than in the action: a page is a string, so what crosses the boundary is
    // small and already in the format the file holds (S2, S3).
    return { lines: page.page.map(commentLine), isDone: page.isDone, continueCursor: page.continueCursor }
  },
})

export const eventsPage = internalQuery({
  args: { liveId: v.id('lives'), cursor: v.union(v.string(), v.null()), limit: v.number() },
  returns: v.object({
    lines: v.array(v.string()),
    isDone: v.boolean(),
    continueCursor: v.string(),
  }),
  handler: async (ctx, { liveId, cursor, limit }) => {
    const page = await ctx.db
      .query('liveEvents')
      .withIndex('by_live_sequence', q => q.eq('liveId', liveId))
      .paginate({ numItems: limit, cursor })
    return { lines: page.page.map(eventLine), isDone: page.isDone, continueCursor: page.continueCursor }
  },
})

/**
 * The pointer, written only after the three objects are in the bucket (S4). Idempotent: the same
 * prefix and the same counts twice are the same row (S5), which is what makes a retry safe. A
 * successful archive also retires the failure document of that live (S6).
 */
export const markArchived = internalMutation({
  args: {
    liveId: v.id('lives'),
    prefix: v.string(),
    at: v.number(),
  },
  returns: v.null(),
  handler: async (ctx, { liveId, prefix, at }) => {
    const live = await ctx.db.get(liveId)
    if (live === null) return null
    await ctx.db.patch(liveId, { archivedAt: at, archivePrefix: prefix })
    const failure = await ctx.db
      .query('archiveFailures')
      .withIndex('by_live', q => q.eq('liveId', liveId))
      .first()
    if (failure !== null) await ctx.db.delete(failure._id)
    return null
  },
})

/**
 * The failure, upserted per transmission (L3): one document a panel can list, `attempts` counting
 * how often it happened. It never marks the archive — the live stays unarchived and the purge keeps
 * waiting, which is the whole point of S6.
 */
/**
 * The failure upsert, as a plain function so the retention sweep of V1 (issue #102) records a blocked
 * live through the same shape instead of growing a second copy of it. One document per transmission
 * and `attempts` counting how often it happened, which is what makes the alarm countable.
 *
 * A row is never rewritten under a different code: two producers share this table — the archive's own
 * failure and the retention sweep's block — and whichever came first is the one that explains the
 * live. Overwriting `archive-failed` with `purge-blocked-no-archive` would lose the reason the archive
 * never happened, which is exactly what the panel exists to show; a code that already exists wins and
 * only its counter moves.
 */
export async function recordArchiveFailureRow(
  ctx: MutationCtx,
  input: { liveId: Id<'lives'>; shopId: Id<'shops'>; at: number; code: string; message: string },
): Promise<void> {
  const existing = await ctx.db
    .query('archiveFailures')
    .withIndex('by_live', q => q.eq('liveId', input.liveId))
    .first()
  if (existing === null) {
    await ctx.db.insert('archiveFailures', { ...input, attempts: 1 })
    return
  }
  if (existing.code !== input.code) return
  await ctx.db.patch(existing._id, {
    at: input.at,
    code: input.code,
    message: input.message,
    attempts: existing.attempts + 1,
  })
}

export const recordArchiveFailure = internalMutation({
  args: {
    liveId: v.id('lives'),
    shopId: v.id('shops'),
    at: v.number(),
    code: v.string(),
    message: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, { liveId, shopId, at, code, message }) => {
    await recordArchiveFailureRow(ctx, { liveId, shopId, at, code, message })
    return null
  },
})
