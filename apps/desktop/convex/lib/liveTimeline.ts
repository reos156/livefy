// Pure half of T2/T3 (issue #59, R3.4): a stored `liveEvents` row, projected onto the one shape the
// rail draws. No Convex import, no clock, no database — every answer is covered by a deterministic
// test over `fixtures/tiktools/interactions.json` (S4: no network, no key).
//
// The vendor sends more than a hundred event types and the reading stores every one of them raw, on
// purpose. That is why the default here is `null` and not an error: a type this module does not
// know is a frame the rail skips (S5), never a row it has to render with invented fields. The same
// goes for a known type whose frame lacks the fact it exists for — a gift without a name is not a
// gift row with an empty title.

import type { LiveUser } from './liveUser'
// The vendor's `data.user`, read the one way that module reads it. A second mapping would answer
// differently for a masked viewer or a missing handle (S2: the same person, the same shape).
import { normalizeUser } from './liveIngest'

/**
 * One row of the rail's timeline. `at` is epoch milliseconds on the frame's own clock, which is
 * what orders the four kinds against each other; `id` is the stored row's id, and it is the rail's
 * key for a row rather than a fact it renders.
 */
export type TimelineItem =
  | { kind: 'comment'; id: string; at: number; user: LiveUser | null; text: string; language?: string }
  | { kind: 'gift'; id: string; at: number; user: LiveUser | null; giftName: string; diamondCount?: number; repeatCount: number }
  | { kind: 'member'; id: string; at: number; user: LiveUser | null }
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
 * The payload is the frame exactly as it arrived (`{ event, data }`), which is what `liveEvents`
 * keeps, so every fact is read from `payload.data`:
 *   gift    `giftName` is what the row says, `diamondCount` its value and `repeatCount` how many the
 *           sender sent in the combo. A frame without a `repeatCount` is one gift, not zero.
 *   member  a join. The vendor also sends `leave` on this type, and a departure is not a row the
 *           rail adds: it would read as somebody arriving.
 *   like    the count of this frame and the running total, when the vendor sent them.
 */
export function projectEvent(input: { id: string; type: string; payload: unknown; eventAt: number }): TimelineItem | null {
  // A frame that carries no `data` object says nothing this module can draw, whatever its type.
  if (!isObject(input.payload) || !isObject(input.payload.data)) return null
  const data = input.payload.data
  const user = normalizeUser(data.user)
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
    case 'member': {
      // `action` is `join` or `leave` on the wire; absent is a build that did not send it, and the
      // frame's type already says what it is.
      if (data.action !== undefined && data.action !== 'join') return null
      return { kind: 'member', id: input.id, at, user }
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