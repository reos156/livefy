// @vitest-environment node
// U2a-1 (issue #104): the pure half of the local rail — the identity two sources agree on, the merge
// that joins them, and the six readings the panel already draws. No React, no Convex, no socket and
// no clock: every input is written by hand here, so the only thing under test is the rule.
import { describe, expect, it } from 'vitest'
import type { IngestState, IngestStatus } from './ingest-bridge'
import type { RailUser, TimelineItem } from './live-feed'
import { mergeRail, railIdentity, railStateFor } from './live-rail'

const AT = 1_700_000_000_000

const YULI: RailUser = { userId: '10', handle: 'yuli', nickname: 'Yuli', isAnonymous: false }
const ANA: RailUser = { userId: '20', handle: 'ana', nickname: 'Ana', isAnonymous: false }

/** A comment as either source hands it over: Convex stores an `_id`, the socket a bridge key. */
function comment(at: number, id: string, text: string, extra: { user?: RailUser | null; language?: string } = {}): TimelineItem {
  const user = extra.user === undefined ? YULI : extra.user
  return { kind: 'comment', id, at, user, text, ...(extra.language === undefined ? {} : { language: extra.language }) }
}

function gift(at: number, id: string, giftName: string, extra: { user?: RailUser | null; repeatCount?: number } = {}): TimelineItem {
  const user = extra.user === undefined ? YULI : extra.user
  return { kind: 'gift', id, at, user, giftName, repeatCount: extra.repeatCount ?? 1 }
}

function like(at: number, id: string, extra: { user?: RailUser | null; likeCount?: number; totalLikes?: number } = {}): TimelineItem {
  const user = extra.user === undefined ? YULI : extra.user
  return {
    kind: 'like',
    id,
    at,
    user,
    ...(extra.likeCount === undefined ? {} : { likeCount: extra.likeCount }),
    ...(extra.totalLikes === undefined ? {} : { totalLikes: extra.totalLikes }),
  }
}

function status(state: IngestState, facts: Partial<IngestStatus> = {}): IngestStatus {
  return { state, buffered: 0, ...facts }
}

describe('railIdentity — the key two sources that share no id can agree on', () => {
  it('gives the same identity to the stored row and the row that just arrived', () => {
    // The same comment, twice: Convex draws it under the document id and the socket under the key
    // the bridge built from the wire's own id. Only the content can tell they are one row, and the
    // deployment carries `language` while a frame may not, so it is not part of the identity.
    const stored = comment(AT, 'kx7doc', 'hola', { language: 'es' })
    const arrived = comment(AT, '7648470148944628496', 'hola')
    expect(railIdentity(stored)).toBe(railIdentity(arrived))
  })

  it('separates the things a row visibly differs in', () => {
    const base = comment(AT, 'a', 'hola')
    expect(railIdentity(comment(AT, 'b', 'chao'))).not.toBe(railIdentity(base))
    expect(railIdentity(comment(AT + 1, 'c', 'hola'))).not.toBe(railIdentity(base))
    expect(railIdentity(comment(AT, 'd', 'hola', { user: ANA }))).not.toBe(railIdentity(base))
    // Same words, same instant, same person, different row: the kind is part of what was said.
    expect(railIdentity(gift(AT, 'e', 'hola'))).not.toBe(railIdentity(base))
    expect(railIdentity(like(AT, 'f'))).not.toBe(railIdentity(base))
    // A gift is identified by its name, a like by the counters the vendor sent with it.
    expect(railIdentity(gift(AT, 'g', 'Rosa'))).not.toBe(railIdentity(gift(AT, 'h', 'Dinosaurio')))
    expect(railIdentity(like(AT, 'i', { likeCount: 1 }))).not.toBe(railIdentity(like(AT, 'j', { likeCount: 3 })))
  })

  it('collapses two identical likes of the same person in the same millisecond (the accepted risk)', () => {
    // The doc names this case: a like carries no id of its own, so two of them a millisecond apart
    // are two rows and two of them in one millisecond are one. Losing a like is acceptable; losing a
    // comment is not, and a comment always carries its text and its message id.
    expect(railIdentity(like(AT, 'l1'))).toBe(railIdentity(like(AT, 'l2')))
  })

  it('has an identity for a row nobody signed', () => {
    const anonymous = comment(AT, 'a', 'hola', { user: null })
    expect(railIdentity(anonymous)).toBe(railIdentity(comment(AT, 'b', 'hola', { user: null })))
    expect(railIdentity(anonymous)).not.toBe(railIdentity(comment(AT, 'c', 'hola')))
    expect(typeof railIdentity(gift(AT, 'd', 'Rosa', { user: null }))).toBe('string')
  })
})

describe('mergeRail — history, the local tail and the retractions, as one thread', () => {
  it('orders the two sources by their own clock and keeps the last `limit` rows', () => {
    const history = [comment(AT + 3_000, 'h1', 'tercero'), comment(AT + 1_000, 'h2', 'primero')]
    const tail = [comment(AT + 2_000, 't1', 'segundo'), gift(AT + 4_000, 't2', 'Rosa')]

    expect(mergeRail({ history, tail, withdrawn: [], limit: 10 }).map(row => row.id)).toEqual(['h2', 't1', 'h1', 't2'])
    // The window is the newest rows, not the first ones: a live is read from the edge.
    expect(mergeRail({ history, tail, withdrawn: [], limit: 2 }).map(row => row.id)).toEqual(['h1', 't2'])
    expect(mergeRail({ history, tail, withdrawn: [], limit: 0 })).toEqual([])
    expect(mergeRail({ history, tail, withdrawn: [], limit: -3 })).toEqual([])
  })

  it('draws a row that both arrived and is stored once, and the stored one wins', () => {
    // Two copies of one comment: `mergeRail` keeps the persisted row, which is the one whose id a
    // later page or a retraction can be resolved against.
    const history = [comment(AT, 'doc-1', 'hola', { language: 'es' })]
    const tail = [comment(AT, 'bridge-key', 'hola')]
    const merged = mergeRail({ history, tail, withdrawn: [], limit: 10 })

    expect(merged).toHaveLength(1)
    expect(merged[0]?.id).toBe('doc-1')
    expect(merged[0]).toMatchObject({ kind: 'comment', language: 'es' })

    // A batch pushed twice is one row: the queue is not trusted to be free of repeats.
    const twice = mergeRail({ history: [], tail: [comment(AT, 'k', 'hola'), comment(AT, 'k', 'hola')], withdrawn: [], limit: 10 })
    expect(twice).toHaveLength(1)
  })

  it('hides the comment the platform withdrew, in both of the sources that hold it', () => {
    // The withdrawal names the wire id of the comment; the tail row is drawn under exactly that key
    // while the stored row is drawn under the document id. One retraction has to hide both, or the
    // persisted copy keeps a withdrawn comment on screen — the one thing R3.7 forbids.
    const retracted = 'uuid-1'
    const history = [comment(AT, 'doc-1', 'retraído'), comment(AT + 1_000, 'doc-2', 'sigue')]
    const tail = [comment(AT, retracted, 'retraído')]

    const merged = mergeRail({ history, tail, withdrawn: [retracted], limit: 10 })
    expect(merged.map(row => row.id)).toEqual(['doc-2'])
  })

  it('hides a row whose own id the list carries', () => {
    const history = [comment(AT, 'doc-1', 'uno'), gift(AT + 1_000, 'doc-2', 'Rosa')]
    const merged = mergeRail({ history, tail: [], withdrawn: ['doc-2'], limit: 10 })
    expect(merged.map(row => row.id)).toEqual(['doc-1'])
  })

  it('hides a row whose identity the list carries', () => {
    const stored = comment(AT, 'doc-1', 'retraído')
    const merged = mergeRail({ history: [stored], tail: [], withdrawn: [railIdentity(stored)], limit: 10 })
    expect(merged).toEqual([])
  })

  it('hides nothing else', () => {
    const history = [comment(AT, 'doc-1', 'uno'), comment(AT + 1_000, 'doc-2', 'dos')]
    const merged = mergeRail({ history, tail: [], withdrawn: ['no-existe', 'uuid-9'], limit: 10 })
    expect(merged.map(row => row.id)).toEqual(['doc-1', 'doc-2'])
  })

  it('defaults to no retractions', () => {
    const history = [comment(AT, 'doc-1', 'uno')]
    expect(mergeRail({ history, tail: [], limit: 10 }).map(row => row.id)).toEqual(['doc-1'])
  })
})

describe('railStateFor — the six readings the panel draws, from what the ingestor says', () => {
  it('draws a reading that is on, in every shape the socket is in while it is on', () => {
    // `connecting` is a live that is coming up, `reconnecting` the normal running state between
    // windows and `paused` a buffer pause: none of them is a dead live, so the rail keeps drawing.
    for (const state of ['connecting', 'reading', 'reconnecting', 'paused'] as const) {
      expect(railStateFor({ status: status(state), hasHistory: false })).toBe('reading')
      expect(railStateFor({ status: status(state), hasHistory: true })).toBe('reading')
    }
  })

  it('says the reading failed, and never that there are no comments', () => {
    // The failed note is the one that says «no es que no haya»: a cut reading and an empty thread
    // are different answers, and the rail never collapses them.
    expect(railStateFor({ status: status('failed'), hasHistory: false })).toBe('failed')
    expect(railStateFor({ status: status('failed', { failure: { reason: 'NO_PERMISSION', code: 4403, at: AT, attempts: 1 } }), hasHistory: true })).toBe('failed')
    // Nothing to read with at all (a browser build, a main process older than this renderer) is
    // also «we could not read», never «there is nothing to read».
    expect(railStateFor({ status: status('unsupported'), hasHistory: false })).toBe('failed')
  })

  it('draws the live the vendor ended as ended', () => {
    expect(railStateFor({ status: status('ended', { endReason: 'STREAM_END', endedAt: AT }), hasHistory: true })).toBe('ended')
    expect(railStateFor({ status: status('ended', { endReason: 'STREAM_END' }), hasHistory: false })).toBe('ended')
  })

  it('does not read a reading the operator stopped as «no live»', () => {
    // `stop()` leaves `idle` with the ingestor's own reason for a clean close. The shop may well be
    // transmitting; what ended is our reading, and the rail says that instead.
    expect(railStateFor({ status: status('idle', { endReason: 'NORMAL', endedAt: AT, comments: 12 }), hasHistory: false })).toBe('stopped')
    expect(railStateFor({ status: status('idle', { endReason: 'NORMAL', endedAt: AT, comments: 12 }), hasHistory: true })).toBe('stopped')
    // The server's word for the same fact travels too, so both vocabularies land in one state.
    expect(railStateFor({ status: status('idle', { endReason: 'STOPPED', endedAt: AT }), hasHistory: true })).toBe('stopped')
  })

  it('is «no live» only when there is neither a session nor a stored thread', () => {
    expect(railStateFor({ status: status('idle'), hasHistory: false })).toBe('no-live')
  })

  it('draws a terminal reader when a stored thread exists and no session does', () => {
    // The reading is gone and the thread is not: what is left is the ending, named by its own reason
    // when the ingestor recorded one and the generic stop when it did not.
    expect(railStateFor({ status: status('idle'), hasHistory: true })).toBe('stopped')
    expect(railStateFor({ status: status('idle', { endedAt: AT }), hasHistory: true })).toBe('stopped')
    expect(railStateFor({ status: status('idle', { endReason: 'STREAM_END', endedAt: AT }), hasHistory: true })).toBe('ended')
  })

  it('is loading while there is no answer about the reading at all', () => {
    // Before the first status the rail knows nothing — the same silence `railStateOf(undefined)`
    // reads as loading in `live-feed` — and a spinner is the only honest thing to draw.
    expect(railStateFor({ status: undefined, hasHistory: false })).toBe('loading')
    expect(railStateFor({ status: undefined, hasHistory: true })).toBe('loading')
  })
})