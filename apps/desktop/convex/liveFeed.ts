import { ConvexError, v } from 'convex/values'
import { query } from './_generated/server'
import type { QueryCtx } from './_generated/server'
import type { Id } from './_generated/dataModel'
import { liveConnection } from './lib/liveConnection'
import { liveUser } from './lib/liveUser'
import { projectEvent, type TimelineItem } from './lib/liveTimeline'
import { requireUser } from './lib/requireUser'

// T1 (issue #58, R3.3): one answer for the comments rail. It takes no arguments at all, which is
// how S6 is satisfied structurally — the shop comes from the authenticated identity and the stored
// row, so there is no value a client could send to ask about another shop's reading.
//
// The transmission is the newest one this shop has, with the state it is in (S4): no live is
// `null`, a finished live is `ended`, and a failure is the `failure` row. Nothing here invents a
// state: the six names come from `lib/liveConnection`.
//
// U2a-2 (issue #104): `feed` is no longer subscribed by the rail. The rows the operator reads come
// from the local stream on the machine that is reading (`electron/ingest-reader.cjs` → the bridge →
// `src/lib/live-rail.ts`), and this query is left as the *page* a mount asks for once, when the live
// is not in this machine's local transcript (S11). Subscription duty moved to `watch` below, which
// is the only reactive thing the rail still needs from the record.

// The rail's page. It is the newest page, not the first: the operator asked about the live that is
// happening now, and the oldest comments of a long live are the ones nobody scrolls back to.
//
// V1 (issue #102) reads it as the retention floor: the sweep keeps exactly this many of the newest
// frames per interaction type, so it is exported rather than copied into a second constant.
export const LIMIT = 40

// T3 (issue #59, R3.4): the interaction types the timeline draws. Everything else the vendor sends
// is stored raw and skipped — that list is open-ended, this one is not. `member` left it in R3.6
// (issue #68): a join is not drawn, and the frame keeps being stored all the same.
//
// V1 (issue #102): exported for the same reason as `LIMIT` — these are the types the retention floor
// protects, and a second list would drift from the one the rail actually reads.
export const INTERACTION_TYPES = ['gift', 'like'] as const

const failure = v.object({ code: v.string(), meaning: v.string(), at: v.number() })

// The witness's answer (see `watch`): the live row's state and nothing else. No page, no comment, no
// timeline — a few hundred bytes where the rail's page carried ~130 KB, and it re-runs only when
// the live row itself changes instead of once per written batch. V4 (issue #110) took the last
// number out of it: the counter a batch moves now lives in `liveRuntime`, read by `counter` below.
const watchView = v.object({
  status: liveConnection,
  endedAt: v.optional(v.number()),
  endReason: v.optional(v.string()),
  failure: v.optional(failure),
})

/** The counter alone (V4, S3): the one fact a written batch changes, in its own answer. */
const counterView = v.object({ comments: v.number() })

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
  //
  // R3.7 (issue #69): this is the reading's counter of what it stored, and a withdrawal is not an
  // un-saying — the comment was read, so it stays counted here even though `comments` above no
  // longer draws it. The two disagree on purpose: one number says how much was read, the other
  // what the platform still stands behind, and neither is a count of the stored rows.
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

// The timeline's three shapes, one per kind `lib/liveTimeline` projects. `user` is nullable because a
// frame can name nobody, and a gift or a like still happened.
const timelineUser = v.union(v.null(), liveUser)

const timelineItem = v.union(
  v.object({
    kind: v.literal('comment'),
    id: v.string(),
    at: v.number(),
    user: timelineUser,
    text: v.string(),
    language: v.optional(v.string()),
  }),
  v.object({
    kind: v.literal('gift'),
    id: v.string(),
    at: v.number(),
    user: timelineUser,
    giftName: v.string(),
    diamondCount: v.optional(v.number()),
    repeatCount: v.number(),
  }),
  v.object({
    kind: v.literal('like'),
    id: v.string(),
    at: v.number(),
    user: timelineUser,
    likeCount: v.optional(v.number()),
    totalLikes: v.optional(v.number()),
  }),
)

/**
 * The newest transmission of the calling shop, with its most recent inbound comments in the order
 * the rail renders and scrolls them — ascending by `sentAt`, so appending a new one is appending at
 * the end — and one `timeline` that mixes those comments with the gifts and likes of the same
 * transmission, also ascending by time (S1). A join is stored and not drawn (R3.6, issue #68).
 *
 * U2a-2: read once per mount as the rail's fallback page, never subscribed. See `watch` for the
 * channel that stayed reactive, and why.
 */
export const feed = query({
  args: {},
  returns: v.object({
    live: v.union(v.null(), liveView),
    comments: v.array(commentView),
    timeline: v.array(timelineItem),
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
    if (live === null) return { live: null, comments: [], timeline: [], hasMore: false }

    // One row beyond the page is what answers `hasMore` without a count of the whole table.
    const rows = await ctx.db
      .query('liveComments')
      .withIndex('by_live_time', q => q.eq('liveId', live._id))
      .order('desc')
      .take(LIMIT + 1)

    // The rail is the audience: a comment the shop sent is not one it needs to read back (`out`).
    // Only inbound rows can exist today — nothing in this scope sends — but the filter is here so a
    // reply feature adds rows without this query starting to render them.
    //
    // R3.7 (issue #69): a comment the platform withdrew (`deletedAt` set) is not drawn either. The
    // row stays in the table — marked, not deleted — and this is the one place that decides it is
    // no longer part of the conversation the rail shows. The filter comes before the page is cut,
    // so a marked row does not count towards `hasMore` below: it is not going to be drawn, so it is
    // not part of what the page describes.
    const inbound = rows.filter(row => row.direction === 'in' && row.deletedAt === undefined)
    const page = inbound.slice(0, LIMIT).reverse()

    // The same page of every interaction type, read through the index that narrows to one type of
    // one transmission. One row beyond the page per source, so truncation is observable without a
    // count of the table — and the extra row is not drawn.
    const perType = await Promise.all(
      INTERACTION_TYPES.map(type =>
        ctx.db
          .query('liveEvents')
          .withIndex('by_live_type', q => q.eq('liveId', live._id).eq('type', type))
          .order('desc')
          .take(LIMIT + 1),
      ),
    )
    const eventsTruncated = perType.some(source => source.length > LIMIT)

    // A frame whose kind has no fact the rail can draw projects to `null` and is dropped here, which
    // is where S5 is enforced: an unmodelled type can neither crash the query nor reach the rail.
    //
    // S4 (issue #103): the person passed on is the row's `user` column, not the copy an older row
    // still carries inside `payload` — that copy is what the write no longer stores, and the column
    // is what both shapes have.
    const eventItems = perType
      .flatMap(source => source.slice(0, LIMIT))
      .map(event =>
        projectEvent({
          id: event._id,
          type: event.type,
          payload: event.payload,
          eventAt: event.eventAt,
          user: event.user ?? null,
        }),
      )
      .filter((item): item is TimelineItem => item !== null)

    const commentItems: TimelineItem[] = page.map(row => ({
      kind: 'comment',
      id: row._id,
      at: row.sentAt,
      user: row.user,
      text: row.comment,
      ...(row.language === undefined ? {} : { language: row.language }),
    }))

    // Ascending, then the newest `LIMIT` of the merged window: the rail renders the end of the
    // thread, so the row it holds is the last one and appending a new one is still appending.
    const timeline = [...commentItems, ...eventItems].sort((a, b) => a.at - b.at).slice(-LIMIT)

    return {
      live: {
        liveId: live.roomId,
        channelHandle: live.channelHandle,
        status: live.status,
        startedAt: live.startedAt,
        ...(live.endedAt === undefined ? {} : { endedAt: live.endedAt }),
        ...(live.endReason === undefined ? {} : { endReason: live.endReason }),
        ...(live.failure === undefined ? {} : { failure: live.failure }),
        comments: await countedComments(ctx, live._id),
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
      timeline,
      // Counted after the filter: a page can hold fewer inbound rows than were fetched, and
      // `hasMore` has to describe what the rail will actually show. A source cut at the page — the
      // comments or any interaction type — is what makes it true; the merge itself dropping older
      // rows of a full window is not a truncation of anything we read.
      hasMore: inbound.length > LIMIT || eventsTruncated,
    }
  },
})
// T4b: the counters a transmission counted are its own document (V4, issue #110). The row of
// `lives` changes in transitions; the numbers a batch brings change every flush, so reading them is
// the only reason a query pays for a batch, and only whoever shows a counter does.
//
// A transmission with no `liveRuntime` counted nothing: the document is created by the first batch
// that writes one, and an old row whose counters were never migrated reads as zero here.
async function countedComments(ctx: QueryCtx, liveId: Id<'lives'>): Promise<number> {
  const runtime = await ctx.db
    .query('liveRuntime')
    .withIndex('by_live', q => q.eq('liveId', liveId))
    .first()
  return runtime?.stats?.comments ?? 0
}

/**
 * The witness, not the rail (U2a-2, issue #104). One row — the shop's newest transmission — read
 * through the index the dashboard already uses, with the five facts that describe its state.
 *
 * Why it exists at all: the rail stopped subscribing to `feed` (S14), and the one thing the local
 * stream cannot know is that a reading ended *somewhere else* — another window on the same shop,
 * another machine against the same Convex (`liveIngestWrites:stopReading` is exactly that write).
 * That is a fact about the record and it lives nowhere else, so the rail subscribes to this instead
 * of to the thread (B3, issue #96).
 *
 * Why it is separate from `feed`: the cost of the rail's subscription was the page, not the live row
 * — 8.100 runs of ~130 KB in the reference period. This answer is a few hundred bytes and it re-runs
 * only when the live row changes, not once per written batch. It is a subscription and not an
 * interval: nothing polls (S18), Convex invalidates it.
 *
 * It is deliberately not the rail's source of rows (S14, S15): those come from the machine that is
 * reading, and this query carries no comment, no timeline and no page.
 */
export const watch = query({
  args: {},
  returns: v.union(v.null(), watchView),
  handler: async ctx => {
    const ownerId = await requireUser(ctx)
    const shop = await ctx.db
      .query('shops')
      .withIndex('by_owner', q => q.eq('ownerId', ownerId))
      .first()
    // The same refusal `feed` makes: one shop per owner, and no arguments to name another one (S6).
    if (!shop) throw new ConvexError({ code: 'shop-not-found', field: 'shopId' })

    const live = await ctx.db
      .query('lives')
      .withIndex('by_shop_started', q => q.eq('shopId', shop._id))
      .order('desc')
      .first()
    // No transmission is `null`, never an empty state invented here.
    if (live === null) return null

    return {
      status: live.status,
      ...(live.endedAt === undefined ? {} : { endedAt: live.endedAt }),
      ...(live.endReason === undefined ? {} : { endReason: live.endReason }),
      ...(live.failure === undefined ? {} : { failure: live.failure }),
    }
  },
})

/**
 * The counter, and only the counter (V4, S3 — issue #110). The rail shows «N leídos» from the local
 * reading when this window has one, so this query is asked only when it does not: a live an earlier
 * session read, or one read on another machine. It answers with the number the record holds and
 * reads a document of a few dozen bytes, which is what makes paying a batch affordable — the
 * alternative was every query in the panel paying it.
 */
export const counter = query({
  args: {},
  returns: v.union(v.null(), counterView),
  handler: async ctx => {
    const ownerId = await requireUser(ctx)
    const shop = await ctx.db
      .query('shops')
      .withIndex('by_owner', q => q.eq('ownerId', ownerId))
      .first()
    // The same refusal the other two make: one shop per owner and no argument to name another.
    if (!shop) throw new ConvexError({ code: 'shop-not-found', field: 'shopId' })

    const live = await ctx.db
      .query('lives')
      .withIndex('by_shop_started', q => q.eq('shopId', shop._id))
      .order('desc')
      .first()
    // No transmission is `null`: there is no counter to show, and zero would be a number invented
    // about a live that does not exist.
    if (live === null) return null

    return { comments: await countedComments(ctx, live._id) }
  },
})
