// @vitest-environment node
// U2a-2 (issue #104): what the rail reads once it stops reading Convex. Two things live here and
// nothing else does: the projection of a page of the live's local transcript onto the thread the
// rail draws (`railHistory`, S10) and the clock conversion the state copy needs (`railTimeOf`), plus
// the one IPC call that asks main for that page (`transcriptPage`).
//
// No React, no Convex, no socket: the frames are written by hand and the shell is a fake, so the only
// thing under test is the rule.
import { describe, expect, it, vi } from 'vitest'
import { liveFeedFunctions, railHistory, railTimeOf, transcriptPage } from './live-feed'

const AT = 1_700_000_000_000

const person = (handle: string) => ({ id: `id-${handle}`, uniqueId: handle, nickname: handle.toUpperCase() })

/** One raw frame exactly as the socket sends it, and as main stores it in the transcript. */
const chat = (text: string, data: Record<string, unknown> = {}, handle = 'yuli') =>
  JSON.stringify({ event: 'chat', data: { messageUuid: `uuid-${text}`, comment: text, user: person(handle), ...data } })

const gift = (data: Record<string, unknown> = {}, handle = 'david') =>
  JSON.stringify({ event: 'gift', data: { msgId: 'gift-1', giftName: 'Rosa', user: person(handle), ...data } })

const like = (data: Record<string, unknown> = {}, handle = 'fan') =>
  JSON.stringify({ event: 'like', data: { msgId: 'like-1', user: person(handle), ...data } })

describe('railHistory — one page of the live’s local transcript, turned into the thread', () => {
  it('draws a stored comment with the frame’s own clock, its person and its text', () => {
    const rows = railHistory([{ at: AT, frame: chat('hola!! hacen envío a Medellín?', { createTime: AT + 1_000 }) }])

    expect(rows).toEqual([
      {
        kind: 'comment',
        // S2's key rule: the wire id when the frame carries one, the client's `messageUuid` otherwise.
        id: 'uuid-hola!! hacen envío a Medellín?',
        at: AT + 1_000,
        user: { userId: 'id-yuli', handle: 'yuli', nickname: 'YULI', isAnonymous: false },
        text: 'hola!! hacen envío a Medellín?',
      },
    ])
  })

  it('falls back to the batch’s own seal time when the frame names no clock', () => {
    const [row] = railHistory([{ at: AT, frame: chat('sin hora') }])

    expect(row.at).toBe(AT)
  })

  it('draws the interactions through the same projection the record’s page uses', () => {
    const rows = railHistory([
      { at: AT, frame: gift({ repeatCount: 3, diamondCount: 2, createTime: AT + 1 }) },
      { at: AT, frame: like({ likeCount: 5, totalLikes: 90, createTime: AT + 2 }) },
    ])

    expect(rows).toEqual([
      { kind: 'gift', id: 'gift-1', at: AT + 1, user: { userId: 'id-david', handle: 'david', nickname: 'DAVID', isAnonymous: false }, giftName: 'Rosa', repeatCount: 3, diamondCount: 2 },
      // No counters named by the vendor are no counters: the fields are absent, not zero.
      { kind: 'like', id: 'like-1', at: AT + 2, user: { userId: 'id-fan', handle: 'fan', nickname: 'FAN', isAnonymous: false }, likeCount: 5, totalLikes: 90 },
    ])
  })

  it('adds no row for a type the rail does not draw, and none for a frame it cannot read', () => {
    // A join is stored and not drawn (R3.6). An unparsed frame is not a comment, and a chat that
    // names no id is not one either (`liveIngest` refuses it, so the projection must too).
    const rows = railHistory([
      { at: AT, frame: JSON.stringify({ event: 'member', data: { user: person('valeria') } }) },
      { at: AT, frame: '{ this is not json' },
      { at: AT, frame: JSON.stringify({ event: 'chat', data: { comment: 'sin id', user: person('yuli') } }) },
      { at: AT, frame: 42 },
    ])

    expect(rows).toEqual([])
  })

  it('keeps the order of the page it was given, because the merge owns the ordering', () => {
    const rows = railHistory([
      { at: AT, frame: chat('primero', { createTime: AT + 2 }, 'ana') },
      { at: AT, frame: chat('segundo', { createTime: AT + 1 }, 'beto') },
    ])

    expect(rows.map(row => (row.kind === 'comment' ? row.text : ''))).toEqual(['primero', 'segundo'])
  })

  it('asks nothing of the record: an empty page is an empty thread', () => {
    expect(railHistory([])).toEqual([])
  })
})

describe('railTimeOf — the clock the state copy prints', () => {
  it('reads the epoch milliseconds the ingestor usually keeps', () => {
    expect(railTimeOf(AT)).toBe(AT)
  })

  it('reads the ISO string the vendor sometimes sends', () => {
    expect(railTimeOf('2026-11-29T20:47:00.000Z')).toBe(Date.parse('2026-11-29T20:47:00.000Z'))
  })

  it('answers null for a fact it cannot read, instead of inventing an hour', () => {
    expect(railTimeOf(undefined)).toBeNull()
    expect(railTimeOf(null)).toBeNull()
    expect(railTimeOf('not a time')).toBeNull()
    expect(railTimeOf(Number.NaN)).toBeNull()
  })
})

describe('transcriptPage — the one IPC call that asks this machine for the live', () => {
  it('asks main for the session’s page and hands back what it answered', async () => {
    const page = { frames: [{ n: 1, index: 0, at: AT, frame: chat('hola') }], next: { n: 1, index: 0 } }
    const shell = { transcript: vi.fn(async () => page) }

    await expect(transcriptPage('s1', null, shell)).resolves.toBe(page)
    // The session and nothing else on the first page: the page size belongs to main's own defaults
    // (S10) and there is no cursor to name before a page has been read.
    expect(shell.transcript).toHaveBeenCalledWith({ session: 's1' })
  })

  it('names the cursor the older page starts at (S19)', async () => {
    const page = { frames: [{ n: 4, index: 2, at: AT, frame: chat('viejo') }], next: null }
    const shell = { transcript: vi.fn(async () => page) }

    await expect(transcriptPage('s1', { n: 4, index: 2 }, shell)).resolves.toBe(page)
    // The cursor is exclusive in main (`transcript` reads the frames strictly older than it), so the
    // page before the one on screen is exactly the cursor the last page ended on.
    expect(shell.transcript).toHaveBeenCalledWith({ session: 's1', cursor: { n: 4, index: 2 } })
  })

  it('answers null when this shell cannot answer at all', async () => {
    // A browser build has no preload bridge, and a preload older than this renderer has no
    // `transcript`. Both are the same fact: the disk cannot answer, and the record decides (S11).
    await expect(transcriptPage('s1', null, undefined)).resolves.toBeNull()
    await expect(transcriptPage('s1', null, {} as never)).resolves.toBeNull()
  })

  it('answers null instead of throwing when the read fails', async () => {
    const shell = { transcript: vi.fn(async () => { throw new Error('Denied') }) }

    await expect(transcriptPage('s1', null, shell)).resolves.toBeNull()
    // A failed older page is not a page either: it answers the same silence, and the rail keeps what
    // it already holds (S22).
    await expect(transcriptPage('s1', { n: 2, index: 0 }, shell)).resolves.toBeNull()
  })
})

describe('the record’s two reads — the page and the witness', () => {
  // S11/S14: the page stays available as the fallback a mount asks for once; the witness is the
  // second, much smaller read the rail subscribes to (B3). Naming them here is what fails if one of
  // the two references is renamed on one side only.
  const nameOf = (reference: object) => {
    const [symbol] = Object.getOwnPropertySymbols(reference)
    return (reference as Record<symbol, string>)[symbol]
  }

  it('keeps the punctual page and the one-row witness apart', () => {
    expect(nameOf(liveFeedFunctions.feed)).toBe('liveFeed:feed')
    expect(nameOf(liveFeedFunctions.watch)).toBe('liveFeed:watch')
  })
})