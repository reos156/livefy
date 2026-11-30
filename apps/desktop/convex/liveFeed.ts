import { ConvexError, v } from 'convex/values'
import { query } from './_generated/server'
import { liveConnection } from './lib/liveConnection'
import { requireUser } from './lib/requireUser'

// T1 (issue #58, R3.3): one answer for the comments rail. It takes no arguments at all, which is
// how S6 is satisfied structurally — the shop comes from the authenticated identity and the stored
// row, so there is no value a client could send to ask about another shop's reading.
//
// The transmission is the newest one this shop has, with the state it is in (S4): no live is
// `null`, a finished live is `ended`, and a failure is the `failure` row. S5 rides on Convex's own
// reactivity — the query re-runs when a comment is inserted, so a new comment appears without the
// screen reloading. Nothing here invents a state: the six names come from `lib/liveConnection`.

// The rail's page. It is the newest page, not the first: the operator asked about the live that is
// happening now, and the oldest comments of a long live are the ones nobody scrolls back to.
const LIMIT = 40

const failure = v.object({ code: v.string(), meaning: v.string(), at: v.number() })

const liveView = v.object({
  // The vendor's roomId, which is what the dashboard already publishes to the screen as `liveId`.
  liveId: v.string(),
  channelHandle: v.string(),
  status: liveConnection,
  startedAt: v.number(),
  endedAt: v.optional(v.number()),
  endReason: v.optional(v.string()),
  failure: v.optional(failure),
  // The reading's own counter, so the header can show a total even when the last page does not hold
  // every row. Absent stats means nothing was counted yet, which renders as zero rather than empty.
  comments: v.number(),
})

const commentView = v.object({
  // The Convex document id, as a string: it is the rail's key for a row, never a fact it renders.
  id: v.string(),
  handle: v.string(),
  nickname: v.string(),
  // In the payload but not rendered today (the CSP allows no TikTok avatar host). It stays in the
  // contract so turning it on later is a rendering change and not a server one.
  avatarUrl: v.optional(v.string()),
  // `liveComments.comment` on the wire name, `text` in the view: the rail shows text, not a column.
  text: v.string(),
  sentAt: v.number(),
  language: v.optional(v.string()),
})

/**
 * The newest transmission of the calling shop, with its most recent inbound comments in the order
 * the rail renders and scrolls them — ascending by `sentAt`, so appending a new one is appending at
 * the end.
 */
export const feed = query({
  args: {},
  returns: v.object({
    live: v.union(v.null(), liveView),
    comments: v.array(commentView),
    hasMore: v.boolean(),
  }),
  handler: async ctx => {
    const ownerId = await requireUser(ctx)
    const shop = await ctx.db
      .query('shops')
      .withIndex('by_owner', q => q.eq('ownerId', ownerId))
      .first()
    // The same refusal the dashboard makes, with the same code and field: one shop per owner, and
    // an owner without one has nothing to show.
    if (!shop) throw new ConvexError({ code: 'shop-not-found', field: 'shopId' })

    const live = await ctx.db
      .query('lives')
      .withIndex('by_shop_started', q => q.eq('shopId', shop._id))
      .order('desc')
      .first()

    // A shop that never had a transmission has no comments to show either, and no page to continue:
    // the rail says there is no live and stops there.
    if (live === null) return { live: null, comments: [], hasMore: false }

    // One row beyond the page is what answers `hasMore` without a count of the whole table.
    const rows = await ctx.db
      .query('liveComments')
      .withIndex('by_live_time', q => q.eq('liveId', live._id))
      .order('desc')
      .take(LIMIT + 1)

    // The rail is the audience: a comment the shop sent is not one it needs to read back (`out`).
    // Only inbound rows can exist today — nothing in this scope sends — but the filter is here so a
    // reply feature adds rows without this query starting to render them.
    const inbound = rows.filter(row => row.direction === 'in')
    const page = inbound.slice(0, LIMIT).reverse()
    return {
      live: {
        liveId: live.roomId,
        channelHandle: live.channelHandle,
        status: live.status,
        startedAt: live.startedAt,
        ...(live.endedAt === undefined ? {} : { endedAt: live.endedAt }),
        ...(live.endReason === undefined ? {} : { endReason: live.endReason }),
        ...(live.failure === undefined ? {} : { failure: live.failure }),
        comments: live.stats?.comments ?? 0,
      },
      comments: page.map(row => ({
        id: row._id,
        handle: row.user.handle,
        nickname: row.user.nickname,
        ...(row.user.avatarUrl === undefined ? {} : { avatarUrl: row.user.avatarUrl }),
        text: row.comment,
        sentAt: row.sentAt,
        ...(row.language === undefined ? {} : { language: row.language }),
      })),
      // Counted after the filter: a page can hold fewer inbound rows than were fetched, and
      // `hasMore` has to describe what the rail will actually show.
      hasMore: inbound.length > LIMIT,
    }
  },
})