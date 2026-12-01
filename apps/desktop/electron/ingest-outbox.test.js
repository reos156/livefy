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