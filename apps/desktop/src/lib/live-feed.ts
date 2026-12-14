import { makeFunctionReference } from 'convex/server'
import type { FrameTime } from '../../convex/lib/liveIngest'
import { projectStoredFrames } from './ingest-bridge'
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

/**
 * U2a-2 (issue #104): the record's live row alone — the witness the rail keeps subscribing to, and
 * not the thread it draws. `null` is «this shop has no transmission», never «nothing was read».
 *
 * It is the only place an ending recorded *elsewhere* — another window, another machine against the
 * same Convex — can be seen, which is why the rail did not lose it when it stopped reading `feed`
 * (B3, issue #96). `liveFeed:watch` reads one row and carries no comment, no timeline and no page.
 */
export type LiveFeedWatch = {
  status: LiveConnection
  endedAt?: number
  endReason?: string
  failure?: { code: string; meaning: string; at: number }
}

/**
 * V4 (issue #110), S3: the counter alone. It is a query of its own because the number changes with
 * every written batch while the witness above changes twice in a life — keeping them together made
 * the rail re-read the live row every ~10 s for the whole length of a live. The rail subscribes to
 * this one only when this window has no reading of its own to count with.
 */
export type LiveFeedCounter = { comments: number }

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
  // U2a-2 (issue #104), S11: the page the rail asks for **once per mount**, when the live is not in
  // this machine's local transcript. It is not subscribed: the thread comes from the stream now
  // (S14), and this is the fallback for a live an earlier session read — or one read on another
  // machine.
  feed: makeFunctionReference<'query', Record<string, never>, LiveFeed>('liveFeed:feed'),
  // U2a-2, S14/B3: the one thing the local stream cannot know — that the reading ended somewhere
  // else. One row, a few hundred bytes, re-run only when that row changes: the subscription duty
  // `feed` used to carry, without the page.
  watch: makeFunctionReference<'query', Record<string, never>, LiveFeedWatch | null>('liveFeed:watch'),
  // V4 (issue #110), S3: the counter of a live this window is not reading. One small document and no
  // page, asked only when the local stream has no session to take the number from.
  counter: makeFunctionReference<'query', Record<string, never>, LiveFeedCounter | null>('liveFeed:counter'),
  // The power control: closing the live surface closes the capture with it, so the rail never shows
  // a live the operator stopped watching.
  stopReading: makeFunctionReference<'mutation', Record<string, never>, { stopped: boolean }>('lives:stopReading'),
}

/**
 * The six readings the rail can be in. The vocabulary, not the rule: which of them a moment is in
 * is `railStateFor` in `./live-rail` (U2a-1), decided from what the ingestor says plus whether a
 * stored thread exists.
 *
 * The four the issue names are here, plus two the code has to tell apart: `loading` before the first
 * answer, and `stopped`, which is a reading that ended and therefore is not a failure.
 * `reconnecting` is deliberately *not* a failure state: the reader retries between windows, so that
 * status is the normal running one, and only a failure means the reading actually broke.
 */
export type RailState = 'loading' | 'no-live' | 'ended' | 'failed' | 'stopped' | 'reading'

/**
 * U2a-2 (issue #104), S11: a page of the live's local transcript, as the rail draws it.
 *
 * The projection is the bridge's own (`projectStoredFrames`): a stored frame becomes a row through
 * the same normalisation, the same `projectEvent` and the same key rule the frames that arrive live
 * go through. That is what makes a persisted comment and the one the socket just pushed the same
 * row instead of two — the merge recognises them by their content (`railIdentity`), and a
 * retraction, which names the wire id, hides the stored copy by its key.
 *
 * Pages are not deduplicated here: a page is a page, and `mergeRail` is the one that joins them.
 */
export function railHistory(frames: readonly { at: number; frame: unknown }[]): TimelineItem[] {
  return projectStoredFrames(frames).map(row => row.item)
}

/**
 * A time the reading recorded, as the epoch milliseconds `clockOf` formats.
 *
 * The ingestor keeps the vendor's own `FrameTime` — epoch milliseconds, an ISO string, or nothing at
 * all — and the rail paints hours, so the conversion happens here and never in a component. `null`
 * is the honest answer for a fact this build cannot read, which the caller paints as «no lo
 * sabemos» instead of inventing an hour.
 */
export function railTimeOf(value: FrameTime | undefined): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string') {
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return null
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

/** The one method of the preload the transcript read needs, so a test can hand in its own. */
type TranscriptShell = {
  transcript?(args: { session: string; cursor?: LivefyIngestCursor | null; limit?: number }): Promise<LivefyIngestTranscriptPage>
}

/**
 * S10/S19 (issue #104): one page of the live's local transcript, asked from main over the IPC the
 * preload exposes.
 *
 * `cursor` is where the page starts, and it is main's own exclusive position: `null` reads the newest
 * frames (the page a mount draws), and the `next` a page answered reads the frames strictly older
 * than the one it names — which is one page before the one on screen, with no frame read twice.
 *
 * `null` means «this shell cannot answer» — a browser build has no preload bridge at all, and a
 * preload older than this renderer has no `transcript` — which is the same fact for the caller: the
 * disk cannot answer, and the record's page decides (S11). A read that failed is `null` too, for the
 * same reason and one more: nothing reached from a render may throw into it.
 *
 * The page is asked for the session the bridge is reading with, never for a live: main keeps one
 * file per session (its own rule), and a session this window never started is not a page it may ask
 * for.
 *
 * The shell is structural and injectable so the rule above is provable without a preload: the rail
 * only ever sees the one method it calls here, not the whole electron bridge.
 */
export async function transcriptPage(
  session: string,
  cursor: LivefyIngestCursor | null = null,
  shell: TranscriptShell | undefined = typeof window === 'undefined' ? undefined : window.livefyIngest,
): Promise<LivefyIngestTranscriptPage | null> {
  const ask = shell?.transcript
  if (shell === undefined || ask === undefined) return null
  try {
    // The first page names no cursor and no size: main's defaults are the newest frames of the live.
    return await ask.call(shell, cursor === null ? { session } : { session, cursor })
  } catch {
    return null
  }
}
