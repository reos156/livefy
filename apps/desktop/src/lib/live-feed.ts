import { makeFunctionReference } from 'convex/server'
import type { LiveConnection } from './shop-api'

// One comment as the rail renders it. The author travels flattened because the rail shows a name,
// an initial and a time, never the account: the stable ids stay on the server.
export type LiveFeedComment = {
  id: string
  handle: string
  nickname: string
  // Present in the payload, not rendered today: the CSP allows `img.clerk.com` and data URLs only,
  // so a TikTok avatar would be a blocked request. It stays in the contract so turning it on later
  // is a rendering change and not a server one.
  avatarUrl?: string
  text: string
  sentAt: number
  language?: string
}

// The transmission the rail speaks about, and the state it is in. `comments` is the reading's own
// counter, so the header can show a total even when the last page does not hold every row.
export type LiveFeedLive = {
  liveId: string
  channelHandle: string
  status: LiveConnection
  startedAt: number
  endedAt?: number
  endReason?: string
  failure?: { code: string; meaning: string; at: number }
  comments: number
}

export type LiveFeed = {
  live: LiveFeedLive | null
  comments: LiveFeedComment[]
  // One ordered thread: the newest comments and the newest gifts and likes, by the time each was
  // said. `comments` stays because the rail's header counts what was read and the two lists answer
  // different questions. A join is not one of them (R3.6, issue #68).
  timeline: TimelineItem[]
  hasMore: boolean
}

// The person as the rail shows them. It mirrors the server's `liveUser` on purpose: the renderer
// never imports a Convex validator, and a field added on one side without the other is a type error
// here rather than a row rendered with a missing name.
export type RailUser = {
  userId: string
  handle: string
  nickname: string
  avatarUrl?: string
  secUid?: string
  isAnonymous: boolean
  level?: number
}

/** One item of the thread, as `convex/lib/liveTimeline.ts` projects it. A join is not one of the
 * kinds (R3.6, issue #68): the frame is stored, and the rail no longer draws it. */
export type TimelineItem =
  | { kind: 'comment'; id: string; at: number; user: RailUser | null; text: string; language?: string }
  | { kind: 'gift'; id: string; at: number; user: RailUser | null; giftName: string; diamondCount?: number; repeatCount: number }
  | { kind: 'like'; id: string; at: number; user: RailUser | null; likeCount?: number; totalLikes?: number }

/**
 * A row the rail draws. The kinds differ from the items only in `likes`: consecutive likes collapse
 * into one row, because a busy live sends them in bursts and a burst that becomes forty rows buries
 * the comment underneath it (S3).
 */
export type RailRow =
  | { kind: 'comment'; id: string; at: number; user: RailUser | null; text: string }
  | { kind: 'gift'; id: string; at: number; user: RailUser | null; giftName: string; diamondCount?: number; repeatCount: number }
  | { kind: 'likes'; id: string; at: number; users: RailUser[]; count: number }

function distinct(users: RailUser[]): RailUser[] {
  const seen = new Set<string>()
  return users.filter(user => {
    if (seen.has(user.userId)) return false
    seen.add(user.userId)
    return true
  })
}

/**
 * Turns the thread into rows: one per comment and gift, and one per run of consecutive likes.
 * A like nobody signed (the vendor sends likes without a user sometimes) still counts as a like, it
 * just has no name to show.
 */
export function timelineRows(items: TimelineItem[]): RailRow[] {
  const rows: RailRow[] = []
  for (const item of items) {
    if (item.kind === 'like') {
      const previous = rows[rows.length - 1]
      if (previous !== undefined && previous.kind === 'likes') {
        const users = item.user === null ? previous.users : distinct([...previous.users, item.user])
        rows[rows.length - 1] = { kind: 'likes', id: previous.id, at: item.at, users, count: previous.count + 1 }
        continue
      }
      rows.push({ kind: 'likes', id: item.id, at: item.at, users: item.user === null ? [] : [item.user], count: 1 })
      continue
    }
    if (item.kind === 'gift') {
      rows.push({
        kind: 'gift',
        id: item.id,
        at: item.at,
        user: item.user,
        giftName: item.giftName,
        ...(item.diamondCount === undefined ? {} : { diamondCount: item.diamondCount }),
        repeatCount: item.repeatCount,
      })
      continue
    }
    if (item.kind === 'comment') {
      rows.push({ kind: 'comment', id: item.id, at: item.at, user: item.user, text: item.text })
      continue
    }
    // Anything else is a shape this build does not draw — a kind the deployment still serves from a
    // release that is older than this bundle, for instance. Dropping it is what keeps a version skew
    // from painting a row with a name and no content, which is how joins came back once after they
    // had been removed.
  }
  return rows
}

// Both take no arguments on purpose: the shop is derived from the authenticated identity on the
// server, so a caller cannot ask for another shop's comments (S6).
//
// And both are all that is left (issue #60): the Convex producer is gone, the socket lives in
// Electron's main process, and a reference to a reading nobody can start is how two readings of the
// same live come back.
export const liveFeedFunctions = {
  feed: makeFunctionReference<'query', Record<string, never>, LiveFeed>('liveFeed:feed'),
  // The power control: closing the live surface closes the capture with it, so the rail never shows
  // a live the operator stopped watching.
  stopReading: makeFunctionReference<'mutation', Record<string, never>, { stopped: boolean }>('lives:stopReading'),
}

/**
 * The six readings the rail can be in, derived from one answer.
 *
 * The four the issue names are here, plus two the code has to tell apart: `loading` before the
 * first answer, and `stopped`, which is a reading somebody ended on purpose and therefore is not a
 * failure. `reconnecting` is deliberately *not* a failure state: the producer reschedules itself
 * between windows, so that status is the normal running one, and only `failure` means the reading
 * actually broke.
 */
export type RailState = 'loading' | 'no-live' | 'ended' | 'failed' | 'stopped' | 'reading'

export function railStateOf(feed: LiveFeed | undefined): RailState {
  if (feed === undefined) return 'loading'
  if (feed.live === null) return 'no-live'
  if (feed.live.failure !== undefined) return 'failed'
  switch (feed.live.status) {
    case 'offline':
      return 'no-live'
    case 'ended':
      return 'ended'
    case 'disconnected':
      return 'stopped'
    default:
      return 'reading'
  }
}

/** `20:41`, in the operator's own clock: the rail says when it was said, not when we stored it. */
export function clockOf(at: number): string {
  return new Date(at).toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit', hour12: false })
}

/** The letter the rail shows when there is no avatar image to show. */
export function initialOf(who: { nickname: string; handle: string }): string {
  const source = who.nickname.trim() || who.handle.trim()
  return source.slice(0, 1).toUpperCase() || '?'
}

/** The name a row shows: the display name, the handle, or nothing to name. */
export function nameOf(user: RailUser | null): string {
  if (user === null) return 'Alguien'
  return user.nickname.trim() || user.handle.trim() || 'Alguien'
}
/** Exposed for the rail's tests: the shapes it can draw, so a stale deployment is provably ignored. */
export const DRAWN_KINDS = ['comment', 'gift', 'like'] as const
