// Pure half of T2/T3 (issue #59, R3.4): a stored `liveEvents` row, projected onto the one shape the
// rail draws. No Convex import, no clock, no database — every answer is covered by a deterministic
// test over `fixtures/tiktools/interactions.json` (S4: no network, no key).
//
// The vendor sends more than a hundred event types and the reading keeps every one of them, trimmed
// only of what nothing reads (S1, issue #103). That is why the default here is `null` and not an
// error: a type this module does not know is a frame the rail skips (S5), never a row it has to
// render with invented fields. The same goes for a known type whose frame lacks the fact it exists
// for — a gift without a name is not a gift row with an empty title.

import type { LiveUser } from './liveUser'

/**
 * One row of the rail's timeline. `at` is epoch milliseconds on the frame's own clock, which is
 * what orders the three kinds against each other; `id` is the stored row's id, and it is the rail's
 * key for a row rather than a fact it renders.
 */
export type TimelineItem =
  | { kind: 'comment'; id: string; at: number; user: LiveUser | null; text: string; language?: string }
  | { kind: 'gift'; id: string; at: number; user: LiveUser | null; giftName: string; diamondCount?: number; repeatCount: number }
  | { kind: 'like'; id: string; at: number; user: LiveUser | null; likeCount?: number; totalLikes?: number }

type LooseRecord = Record<string, unknown>

function isObject(value: unknown): value is LooseRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// The same two readings `lib/liveIngest` makes of the wire: a number that is not finite is not a
// count, and an empty or blank string is not a name.
function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function spoken(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null
}

/** Optional fields are omitted, never present as `undefined`: the object is returned as it is. */
function counted<K extends string>(key: K, value: number | null): Partial<Record<K, number>> {
  return value === null ? {} : ({ [key]: value } as Record<K, number>)
}

/**
 * One stored event, as the rail draws it — or `null` when it is a kind the timeline does not show.
 *
 * The payload is the frame the row stored, `{ event, data }`, trimmed on the way in to what this
 * module reads (`trimPayload` in `liveIngestWrites`), so every fact is read from `payload.data`:
 *   gift    `giftName` is what the row says, `diamondCount` its value and `repeatCount` how many the
 *           sender sent in the combo. A frame without a `repeatCount` is one gift, not zero.
 *   like    the count of this frame and the running total, when the vendor sent them.
 *
 * The person is the row's, never the frame's (S4, issue #103): `user` is the normalized
 * `liveEvents.user` column, which the writer fills from `data.user`. Rows stored before the trim
 * still also carry `data.user`, and reading the column is what makes both shapes project to the same
 * item (S5). Nothing here reads the payload for it.
 *
 * A join (`member`) is deliberately not one of them (R3.6, issue #68), and the frame falls through to
 * `null` like any unmodelled type. Two reasons: a join is not something the operator can sell
 * against, and the person joining said nothing — publishing their name exposes somebody who only
 * walked in, unlike a comment, which is said on purpose. The frame keeps being stored.
 */
export function projectEvent(input: {
  id: string
  type: string
  payload: unknown
  eventAt: number
  /** `liveEvents.user`: the normalized person of the row, or `null` when the frame named nobody. */
  user: LiveUser | null
}): TimelineItem | null {
  // A frame that carries no `data` object says nothing this module can draw, whatever its type. A
  // trimmed row always has one (`trimPayload` builds it), so this only refuses a frame that never did.
  if (!isObject(input.payload) || !isObject(input.payload.data)) return null
  const data = input.payload.data
  const user = input.user
  const at = input.eventAt

  switch (input.type) {
    case 'gift': {
      // A gift row exists to say which gift: without a usable name it would be a blank line.
      const giftName = spoken(data.giftName)
      if (giftName === null) return null
      return {
        kind: 'gift',
        id: input.id,
        at,
        user,
        giftName,
        ...counted('diamondCount', finiteNumber(data.diamondCount)),
        repeatCount: finiteNumber(data.repeatCount) ?? 1,
      }
    }
    case 'like': {
      return {
        kind: 'like',
        id: input.id,
        at,
        user,
        ...counted('likeCount', finiteNumber(data.likeCount)),
        ...counted('totalLikes', finiteNumber(data.totalLikes)),
      }
    }
    default:
      // Everything else the vendor sends — battles, polls, room notices, AI summaries, privilege
      // advances — is stored raw and not drawn. That is what keeps an unmodelled type from
      // breaking the rail (S5).
      return null
  }
}