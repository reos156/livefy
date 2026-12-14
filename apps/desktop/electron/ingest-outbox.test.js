// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const { createOutbox } = require('./ingest-outbox.cjs')

// The outbox is the only durable thing the reader has: the disk is written before a batch is
// announced, and only an acknowledgement deletes. Every case runs on a real SQLite file inside a
// directory this runner owns and removes, so the numbering and the watermark are proved against a
// database rather than against a stub of one.

const LIVE = 'live_a'
const OTHER = 'live_b'
const one = [{ event: 'chat', data: { comment: 'one' } }]
const two = [{ event: 'chat', data: { comment: 'two' } }]
const three = [{ event: 'roomInfo', roomId: '7711752005601594113' }]

let owned
let dbPath
const opened = []

beforeEach(() => {
  owned = mkdtempSync(path.join(tmpdir(), 'livefy-ingest-outbox-'))
  // The directory does not exist yet: a fresh profile must not be a failed first live.
  dbPath = path.join(owned, 'userData', 'live', 'outbox.db')
})

afterEach(() => {
  for (const outbox of opened.splice(0)) {
    try {
      outbox.close()
    } catch {
      // A case that closed its own database already has nothing left to close.
    }
  }
  rmSync(owned, { recursive: true, force: true })
})

function outbox(liveId = LIVE) {
  const created = createOutbox({ dbPath, liveId })
  opened.push(created)
  return created
}

describe('SQLite outbox', () => {
  it('appends a batch and reads it back in order', () => {
    const box = outbox()
    const first = box.append(one)
    const second = box.append(two)

    expect(first.n).toBe(1)
    expect(second.n).toBe(2)
    expect(typeof first.at).toBe('number')
    expect(box.count()).toBe(2)
    expect(box.pending()).toEqual([
      { n: 1, at: first.at, frames: one },
      { n: 2, at: second.at, frames: two },
    ])
  })

  it('acknowledging moves the watermark, deletes what it covers and hides the rest', () => {
    const box = outbox()
    const first = box.append(one)
    const second = box.append(two)
    box.append(three)

    box.ack(first.n)
    expect(box.pending()).toEqual([
      { n: 2, at: second.at, frames: two },
      { n: 3, at: expect.any(Number), frames: three },
    ])
    expect(box.count()).toBe(2)

    box.ack(3)
    expect(box.pending()).toEqual([])
    expect(box.count()).toBe(0)
  })

  it('continues the numbering after the first append, and after an acknowledgement', () => {
    const box = outbox()
    expect(box.append(one).n).toBe(1)
    expect(box.append(two).n).toBe(2)

    box.ack(2)
    expect(box.pending()).toEqual([])
    // The number is not "the highest one left": acknowledging deletes the rows, and a number taken
    // from an emptied table would be one the consumer has already passed — a batch it would never
    // be handed, because the watermark already covers it.
    expect(box.append(three).n).toBe(3)
    expect(box.pending().map(row => row.n)).toEqual([3])
  })

  it('keeps two lives in one database apart', () => {
    const a = outbox(LIVE)
    const b = outbox(OTHER)
    a.append(one)
    a.append(two)
    const firstOfOther = b.append(three)

    // `n` is the primary key of the whole file, so the second live continues the same counter: what
    // belongs to each live is decided by `live_id`, never by the number.
    expect(firstOfOther.n).toBe(3)
    expect(a.pending().map(row => row.n)).toEqual([1, 2])
    expect(b.pending()).toEqual([{ n: 3, at: firstOfOther.at, frames: three }])
    expect(b.count()).toBe(1)

    a.ack(2)
    // The watermark is per live: acknowledging one live's batches must not hide the other's.
    expect(a.pending()).toEqual([])
    expect(b.count()).toBe(1)
    expect(b.pending().map(row => row.n)).toEqual([3])
  })

  it('reopens the same file with its watermark and its numbering', () => {
    const first = outbox()
    first.append(one)
    first.append(two)
    first.ack(1)
    first.close()

    const reopened = outbox()
    expect(reopened.pending().map(row => row.n)).toEqual([2])
    expect(reopened.count()).toBe(1)
    expect(reopened.append(three).n).toBe(3)
    expect(reopened.pending().map(row => row.n)).toEqual([2, 3])
  })

  it('appends nothing for an empty frame list', () => {
    const box = outbox()
    expect(box.append([])).toBeNull()
    expect(box.count()).toBe(0)
    expect(box.pending()).toEqual([])
  })
})

// U3 of issue #104 (S9-S12): the transcript is the second half of the same file. `batches` keeps its
// cycle untouched — it is deleted when it is acknowledged — and the acknowledgement copies the row
// into `transcript` first, so what the rail pages through survives a scroll without being read again
// from Convex.
const chat = text => ({ event: 'chat', data: { comment: text } })

/** Every frame of every page, asked for in the order a renderer would ask. */
function pages(box, limit) {
  const answers = []
  let cursor = null
  for (let round = 0; round < 50; round += 1) {
    const page = box.transcript({ cursor, limit })
    answers.push(page)
    if (page.next === null) return answers
    cursor = page.next
  }
  throw new Error('the pages never ended')
}

describe('SQLite transcript', () => {
  it('copies an acknowledged batch and deletes it from the pending table', () => {
    const box = outbox()
    const first = box.append([chat('one'), chat('two')])
    const second = box.append([chat('three')])

    // Nothing is in the transcript before the acknowledgement: the copy is what an ack means.
    expect(box.transcript()).toEqual({ frames: [], next: null })

    box.ack(first.n)

    // The batch is gone from `batches` — the cycle it had before this table existed — and its frames
    // are in the transcript, newest first, which is the order a page is read in.
    expect(box.pending()).toEqual([{ n: second.n, at: second.at, frames: [chat('three')] }])
    expect(box.count()).toBe(1)
    expect(box.transcript()).toEqual({
      frames: [
        { n: first.n, index: 1, at: first.at, frame: chat('two') },
        { n: first.n, index: 0, at: first.at, frame: chat('one') },
      ],
      next: null,
    })
  })

  it('keeps the pending queue exactly as it was, watermark included', () => {
    const box = outbox()
    const first = box.append([chat('one')])
    const second = box.append([chat('two')])
    const third = box.append([chat('three')])

    box.ack(second.n)
    // The watermark keeps its meaning: everything up to the ack is gone from the queue, and only the
    // rows behind it are pending. The transcript is a copy, not a second queue.
    expect(box.pending()).toEqual([{ n: third.n, at: third.at, frames: [chat('three')] }])
    expect(box.count()).toBe(1)

    box.ack(first.n)
    // An ack behind the mark re-exposes nothing, exactly as before: the rows it names are already
    // deleted, so the queue is still just the third batch.
    expect(box.count()).toBe(1)
    expect(box.transcript().frames.map(entry => entry.frame)).toEqual([
      chat('two'),
      chat('one'),
    ])
  })

  it('never loses a frame that nobody acknowledged', () => {
    const box = outbox()
    const written = box.append([chat('one'), chat('two')])
    box.close()

    // The copy happens on the acknowledgement and not on the write, so an unacknowledged batch is
    // still only in `batches` — and a restart still finds it there, whole.
    const reopened = outbox()
    expect(reopened.transcript()).toEqual({ frames: [], next: null })
    expect(reopened.pending()).toEqual([{ n: written.n, at: written.at, frames: [chat('one'), chat('two')] }])
  })

  it('does not duplicate a batch acknowledged twice', () => {
    const box = outbox()
    const written = box.append([chat('one'), chat('two')])
    box.ack(written.n)
    box.ack(written.n)

    expect(box.transcript().frames).toEqual([
      { n: written.n, index: 1, at: written.at, frame: chat('two') },
      { n: written.n, index: 0, at: written.at, frame: chat('one') },
    ])

    // The same after a restart: the repeated ack finds no row to copy, and the transcript it already
    // wrote is not written twice either.
    box.close()
    const reopened = outbox()
    reopened.ack(written.n)
    expect(reopened.transcript().frames).toHaveLength(2)
  })

  it('pages from the newest frame to the oldest, without repeating one', () => {
    const box = outbox()
    const first = box.append([chat('a1'), chat('a2'), chat('a3')])
    const second = box.append([chat('b1'), chat('b2'), chat('b3')])
    const third = box.append([chat('c1'), chat('c2'), chat('c3')])
    box.ack(third.n)

    // Two frames per page over batches of three: every page but the last ends inside a batch, which
    // is the case that would duplicate or skip a frame if the cursor only named a batch.
    const answered = pages(box, 2)
    const seen = answered.flatMap(page => page.frames.map(entry => entry.frame.data.comment))
    expect(seen).toEqual(['c3', 'c2', 'c1', 'b3', 'b2', 'b1', 'a3', 'a2', 'a1'])
    expect(new Set(seen).size).toBe(seen.length)
    expect(answered.map(page => page.frames.length)).toEqual([2, 2, 2, 2, 1])
    expect(answered.at(-1).next).toBeNull()
    // The cursor names the frame the page stopped on, and the ordinal and position travel with each
    // frame: the page says where every frame sits without asking the file again.
    expect(answered[0]).toEqual({
      frames: [
        { n: third.n, index: 2, at: third.at, frame: chat('c3') },
        { n: third.n, index: 1, at: third.at, frame: chat('c2') },
      ],
      next: { n: third.n, index: 1 },
    })
    expect(answered[1].frames).toEqual([
      { n: third.n, index: 0, at: third.at, frame: chat('c1') },
      { n: second.n, index: 2, at: second.at, frame: chat('b3') },
    ])
  })

  it('answers a page larger than the transcript with everything and no cursor', () => {
    const box = outbox()
    const written = box.append([chat('one')])
    box.ack(written.n)

    expect(box.transcript({ limit: 7 })).toEqual({
      frames: [{ n: written.n, index: 0, at: written.at, frame: chat('one') }],
      next: null,
    })
    expect(box.transcript()).toEqual({
      frames: [{ n: written.n, index: 0, at: written.at, frame: chat('one') }],
      next: null,
    })
  })

  it('refuses a cursor or a page size that cannot be one', () => {
    const box = outbox()
    for (const cursor of [{ n: 0, index: 0 }, { n: 1 }, { n: 1.5, index: 0 }, { n: 1, index: -1 }, 'first', 3]) {
      expect(() => box.transcript({ cursor }), JSON.stringify(cursor)).toThrow(TypeError)
    }
    for (const limit of [0, -1, 1.5, 501, '50', Number.NaN]) {
      expect(() => box.transcript({ limit }), String(limit)).toThrow(TypeError)
    }
    // A null cursor is the first page, and an absent one is the same thing.
    expect(box.transcript({ cursor: null })).toEqual({ frames: [], next: null })
  })

  it('keeps two lives in one file apart in the transcript too', () => {
    const a = outbox(LIVE)
    const b = outbox(OTHER)
    const ofA = a.append([chat('a1')])
    const ofB = b.append([chat('b1')])
    a.ack(ofA.n)
    b.ack(ofB.n)

    // One page answers one live: the numbers share the file, the rows do not.
    expect(a.transcript().frames.map(entry => entry.frame)).toEqual([chat('a1')])
    expect(b.transcript().frames.map(entry => entry.frame)).toEqual([chat('b1')])
  })

  it('drops the transcript of another live when the file is opened for this one', () => {
    const first = outbox(LIVE)
    const written = first.append([chat('one')])
    first.ack(written.n)
    expect(first.transcript().frames).toHaveLength(1)
    first.close()

    // Opening the same file for another live discards what the previous live left (S12): the
    // transcript answers for the live being read, and for nothing else.
    const other = outbox(OTHER)
    expect(other.transcript()).toEqual({ frames: [], next: null })
    const theirBatch = other.append([chat('two')])
    other.ack(theirBatch.n)
    expect(other.transcript().frames.map(entry => entry.frame)).toEqual([chat('two')])
    other.close()

    // Symmetric: the first live does not get its rows back on the way in either.
    const reopened = outbox(LIVE)
    expect(reopened.transcript()).toEqual({ frames: [], next: null })
  })

  it('discards the whole transcript on demand, and answers what it dropped', () => {
    const box = outbox()
    const written = box.append([chat('one'), chat('two')])
    box.ack(written.n)
    expect(box.transcript().frames).toHaveLength(2)

    // What the reading that begins another live calls: the transcript is the live in progress, and
    // an old one keeps the file growing for nothing. It answers how many rows it dropped — one row
    // per acknowledged batch, whatever the batch held.
    expect(box.discardTranscript()).toBe(1)
    expect(box.transcript()).toEqual({ frames: [], next: null })
    // Nothing left to drop is zero, not an error: a start calls it on every file it meets.
    expect(box.discardTranscript()).toBe(0)
    // The outbox itself is untouched by the cleanup: the pending batches are still replayable.
    const later = box.append([chat('three')])
    expect(box.pending().map(row => row.frames)).toEqual([[chat('three')]])
    box.ack(later.n)
    expect(box.transcript().frames.map(entry => entry.frame)).toEqual([chat('three')])
  })
})