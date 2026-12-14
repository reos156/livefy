import { defineSchema, defineTable } from 'convex/server'
import { v } from 'convex/values'

// V4 (issue #110), S7: the shape a deployment holds **before** the split, frozen. It exists for one
// reason: a row carrying `stats`/`viewers`/`lastEventAt` on `lives` cannot be written under the
// current schema — Convex rejects the undeclared field — so the copy-and-clean arm of the backfill
// has no way to be tested against the real one. This file is a fixture of a past schema, not a
// second schema: it never changes, it is never imported by application code, and the moment no
// deployment has such rows it can go.
//
// Only what the backfill touches is declared. `shops` is absent on purpose: the backfill never reads
// or validates `shopId`, so a plain string keeps this fixture at two tables and no relationship.
export default defineSchema({
  lives: defineTable({
    shopId: v.string(),
    roomId: v.string(),
    channelHandle: v.string(),
    status: v.string(),
    startedAt: v.number(),
    endedAt: v.optional(v.number()),
    endReason: v.optional(v.string()),
    // The three fields V4 moved off this table.
    stats: v.optional(
      v.object({
        comments: v.number(),
        gifts: v.number(),
        likes: v.number(),
        members: v.number(),
        shares: v.number(),
      }),
    ),
    viewers: v.optional(
      v.object({
        viewerCount: v.number(),
        totalViewers: v.optional(v.number()),
      }),
    ),
    lastEventAt: v.optional(v.number()),
  })
    .index('by_shop_status', ['shopId', 'status'])
    .index('by_room', ['roomId'])
    .index('by_shop_started', ['shopId', 'startedAt']),

  liveRuntime: defineTable({
    liveId: v.id('lives'),
    stats: v.optional(
      v.object({
        comments: v.number(),
        gifts: v.number(),
        likes: v.number(),
        members: v.number(),
        shares: v.number(),
      }),
    ),
    viewers: v.optional(
      v.object({
        viewerCount: v.number(),
        totalViewers: v.optional(v.number()),
      }),
    ),
    lastEventAt: v.optional(v.number()),
  }).index('by_live', ['liveId']),
})