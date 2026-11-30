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
  hasMore: boolean
}

// Both take no arguments on purpose: the shop is derived from the authenticated identity on the
// server, so a caller cannot ask for another shop's comments (S6).
export const liveFeedFunctions = {
  feed: makeFunctionReference<'query', Record<string, never>, LiveFeed>('liveFeed:feed'),
  restartReading: makeFunctionReference<'mutation', Record<string, never>, null>('lives:restartReading'),
  // R3.3 amendment: the app starts the reading of the shop's own channel, so the rail can never
  // show a live nobody is watching. It answers `started: false` when the channel is off the air or
  // a reading already runs, which makes opening the panel again a no-op.
  startReading: makeFunctionReference<'action', Record<string, never>, { started: boolean; reason?: string }>(
    'lives:startReading',
  ),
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
export function initialOf(comment: LiveFeedComment): string {
  const source = comment.nickname.trim() || comment.handle.trim()
  return source.slice(0, 1).toUpperCase() || '?'
}