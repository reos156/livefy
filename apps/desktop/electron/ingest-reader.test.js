// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const require = createRequire(import.meta.url)
const { createOutbox } = require('./ingest-outbox.cjs')
const { createReader } = require('./ingest-reader.cjs')

// The reader owns one socket, one durable outbox and one handed-off batch at a time, and it decides
// nothing about what a frame means. Every outside effect is injected — the ticket, the socket and
// the delivery — so the whole unit is proved offline, in the shape
// `convex/lib/tiktools.ts` already uses for its transport.

const HANDLE = '@synthetic_user_1'
const ROOM_ID = '7711752005601594113'
const flushMs = 10_000

const chat = text => ({ event: 'chat', data: { comment: text, messageUuid: `uuid-${text}` } })
const handshake = { event: 'roomInfo', roomId: ROOM_ID, uniqueId: 'synthetic_user_1' }

// Three things the wire does — open, speak, fail — done by the test instead of by a network. The
// reader registers listeners exactly as it would on a real `WebSocket`.
class FakeSocket {
  constructor(url, record) {
    this.url = url
    this.listeners = {}
    this.closed = false
    this.closeCalls = 0
    record.push(this)
  }

  addEventListener(type, listener) {
    ;(this.listeners[type] ??= []).push(listener)
  }

  removeEventListener(type, listener) {
    this.listeners[type] = (this.listeners[type] ?? []).filter(known => known !== listener)
  }

  close() {
    this.closeCalls += 1
    if (this.closed) return
    this.closed = true
    this.emit('close', { code: 1000, reason: 'client closed the socket' })
  }

  emit(type, event) {
    for (const listener of this.listeners[type] ?? []) listener(event)
  }

  open() {
    this.emit('open', {})
  }

  send(frame) {
    this.emit('message', { data: typeof frame === 'string' ? frame : JSON.stringify(frame) })
  }

  error() {
    this.emit('error', {})
  }
}

let owned
let dbPath
let outbox
let sockets

beforeEach(() => {
  // Fake timers make the batch window and the reconnect moment exact instead of a race against a
  // real clock: `advanceTimersByTimeAsync` also drains the promise chain the reader works on.
  vi.useFakeTimers()
  owned = mkdtempSync(path.join(tmpdir(), 'livefy-ingest-reader-'))
  dbPath = path.join(owned, 'outbox.db')
  outbox = createOutbox({ dbPath, liveId: 'live_a' })
  sockets = []
})

afterEach(() => {
  try {
    outbox.close()
  } catch {
    // Nothing left to close.
  }
  rmSync(owned, { recursive: true, force: true })
  vi.useRealTimers()
})

const settle = async (milliseconds = 0) => {
  await vi.advanceTimersByTimeAsync(milliseconds)
  await vi.advanceTimersByTimeAsync(0)
}

// The minting side, as the caller will do it: a fresh token per call, each with its own lifetime.
function tickets(count = 4, expiresIn = 60 * 60_000) {
  const issued = []
  const ticket = async () => {
    if (issued.length >= count) throw new Error('no ticket left in this test')
    const token = `token-${issued.length + 1}`
    const expiresAt = Date.now() + expiresIn
    issued.push({ token, expiresAt })
    return { token, expiresAt }
  }
  return { ticket, issued }
}

// A ticket the test settles by hand. It is the only way to hold a dial inside `await ticket()` and
// decide, from outside, which of two requests resolves first — the window S4 and S5 are about.
function deferredTickets() {
  const asked = []
  const ticket = () =>
    new Promise((resolve, reject) => {
      asked.push({ resolve, reject })
    })
  return { ticket, asked }
}

function build(options = {}) {
  const deliver = options.deliver ?? vi.fn(async () => undefined)
  const mint = options.ticket === undefined ? tickets(options.lifetime ?? 60 * 60_000) : null
  const reader = createReader({
    uniqueId: HANDLE,
    ticket: options.ticket ?? mint.ticket,
    outbox,
    deliver,
    socketFactory: url => new FakeSocket(url, sockets),
    now: () => Date.now(),
    flushMs: options.flushMs ?? flushMs,
    maxFrames: options.maxFrames ?? 100,
    maxBuffered: options.maxBuffered ?? 2_000,
    reconnectBeforeMs: options.reconnectBeforeMs ?? 5 * 60_000,
  })
  return { reader, deliver }
}

async function reading(options = {}) {
  const built = build(options)
  await built.reader.start()
  const socket = sockets[sockets.length - 1]
  socket.open()
  await settle()
  return { ...built, socket }
}

describe('main-process ingest reader', () => {
  it('batches frames, delivers them once and acknowledges them', async () => {
    const { reader, socket, deliver } = await reading()

    expect(socket.url).toBe('wss://api.tik.tools?uniqueId=synthetic_user_1&jwtKey=token-1')
    expect(reader.status().state).toBe('reading')

    socket.send(chat('one'))
    socket.send(chat('two'))
    await settle()
    // The batch is still open: nothing has been handed off, and nothing is on disk yet.
    expect(deliver).not.toHaveBeenCalled()
    expect(reader.status().buffered).toBe(0)

    await settle(flushMs)
    expect(deliver).toHaveBeenCalledTimes(1)
    expect(deliver.mock.calls[0][0].frames).toEqual([chat('one'), chat('two')])
    expect(typeof deliver.mock.calls[0][0].n).toBe('number')
    expect(typeof deliver.mock.calls[0][0].at).toBe('number')
    // Acknowledged after the consumer took it: the row is gone and nothing is left pending.
    expect(outbox.pending()).toEqual([])
    expect(outbox.count()).toBe(0)
  })

  it('closes the batch on size, before the window elapses', async () => {
    const { socket, deliver } = await reading({ maxFrames: 2 })

    socket.send(chat('one'))
    await settle()
    expect(deliver).not.toHaveBeenCalled()

    socket.send(chat('two'))
    await settle()
    expect(deliver).toHaveBeenCalledTimes(1)
    expect(deliver.mock.calls[0][0].frames).toEqual([chat('one'), chat('two')])
  })

  it('reads the room out of the handshake', async () => {
    const { reader, socket } = await reading()
    expect(reader.status()).toMatchObject({ state: 'reading', buffered: 0 })
    expect(reader.status().roomId).toBeUndefined()

    socket.send(handshake)
    await settle()
    expect(reader.status().roomId).toBe(ROOM_ID)
  })

  it('keeps the batch when the consumer throws, and retries it on the next flush', async () => {
    const deliver = vi
      .fn()
      .mockRejectedValueOnce(new Error('renderer gone'))
      .mockResolvedValue(undefined)
    const { reader, socket } = await reading({ deliver, maxFrames: 1 })

    socket.send(chat('one'))
    await settle()
    expect(deliver).toHaveBeenCalledTimes(1)
    // The frames are on disk and stay there: the failed delivery is retried, not dropped.
    expect(outbox.count()).toBe(1)
    expect(reader.status().state).toBe('reading')

    await settle(flushMs)
    expect(deliver).toHaveBeenCalledTimes(2)
    expect(deliver.mock.calls[1][0]).toEqual(deliver.mock.calls[0][0])
    expect(outbox.count()).toBe(0)
  })

  it('pauses and closes the socket when the outbox reaches its cap', async () => {
    const deliver = vi.fn(async () => {
      throw new Error('renderer gone')
    })
    const { reader, socket } = await reading({ deliver, maxFrames: 1, maxBuffered: 2 })

    socket.send(chat('one'))
    await settle()
    expect(reader.status().state).toBe('reading')
    expect(outbox.count()).toBe(1)

    socket.send(chat('two'))
    await settle()
    const status = reader.status()
    expect(status.state).toBe('paused')
    expect(typeof status.reason).toBe('string')
    expect(status.buffered).toBe(2)
    expect(socket.closed).toBe(true)
    // Stopped reading, never lost: both batches are still on disk for the next start to replay.
    expect(outbox.pending().map(row => row.n)).toEqual([1, 2])
  })

  it('reconnects before the ticket expires, asking for a fresh one', async () => {
    const mint = tickets(4, 60_000)
    // The margin is the whole lifetime, so the moment to reconnect is already behind us: the floor
    // is what keeps a ticket that is minted short from reconnecting in a spin.
    const { reader } = build({ ticket: mint.ticket, reconnectBeforeMs: 60_000 })
    await reader.start()
    sockets[0].open()
    await settle()
    expect(sockets).toHaveLength(1)
    expect(reader.status().state).toBe('reading')

    await settle(1_000)
    expect(sockets[0].closed).toBe(true)
    expect(mint.issued.map(entry => entry.token)).toEqual(['token-1', 'token-2'])
    expect(sockets).toHaveLength(2)
    expect(sockets[1].url).toBe('wss://api.tik.tools?uniqueId=synthetic_user_1&jwtKey=token-2')

    sockets[1].open()
    await settle()
    expect(reader.status().state).toBe('reading')
  })

  it('reconnects exactly before the expiry of an hour-long ticket', async () => {
    const mint = tickets(4, 60 * 60_000)
    const { reader } = build({ ticket: mint.ticket })
    await reader.start()
    sockets[0].open()
    await settle()

    // Five minutes before the hour: one reconnect per hour is what keeps a four-hour live at five
    // connections instead of the sixty windows the Convex producer spent.
    await settle(55 * 60_000 - 1)
    expect(sockets).toHaveLength(1)
    await settle(1)
    expect(sockets).toHaveLength(2)
    expect(mint.issued).toHaveLength(2)
    expect(reader.status().state).toBe('connecting')
  })

  it('stop closes the socket and leaves the outbox untouched', async () => {
    const { reader, socket } = await reading()
    const written = outbox.append([chat('crashed')])

    await reader.stop()
    expect(socket.closed).toBe(true)
    expect(reader.status().state).toBe('idle')
    // Closing is deliberate and local: nothing is acknowledged, deleted or written on the way out.
    expect(outbox.pending()).toEqual([{ n: written.n, at: written.at, frames: [chat('crashed')] }])
    // And no timer survives the stop.
    await settle(2 * 60 * 60_000)
    expect(sockets).toHaveLength(1)
  })

  it('replays the outbox before it accepts a single new frame', async () => {
    // What a killed app leaves behind: two batches already written, never acknowledged.
    outbox.append([chat('crashed-1')])
    outbox.append([chat('crashed-2')])

    const { reader, deliver } = build()
    await reader.start()
    const socket = sockets[0]
    socket.open()
    // A frame that arrives while the replay is still running must wait for it, not jump ahead.
    socket.send(chat('fresh'))
    await settle()

    expect(deliver.mock.calls.map(call => call[0].n)).toEqual([1, 2])
    expect(deliver.mock.calls.map(call => call[0].frames)).toEqual([[chat('crashed-1')], [chat('crashed-2')]])

    await settle(flushMs)
    expect(deliver.mock.calls.map(call => call[0].n)).toEqual([1, 2, 3])
    expect(deliver.mock.calls[2][0].frames).toEqual([chat('fresh')])
    expect(outbox.count()).toBe(0)
    expect(reader.status().state).toBe('reading')
  })

  // The vendor announces the end of the stream inside the stream (v3.2), once, before the close it
  // does not always send in time. Waiting for that close is what kept a reader pointed at a room
  // that was already over, so the announcement itself is what ends the reading.
  it('ends the reading when the vendor announces the end of the stream, keeping the frame', async () => {
    const { reader, socket, deliver } = await reading()
    const end = { event: 'streamEnd', data: {} }

    socket.send(chat('last'))
    socket.send(end)
    await settle()

    const status = reader.status()
    expect(status.state).toBe('ended')
    expect(typeof status.reason).toBe('string')
    // Closed deliberately: the reader closes it instead of waiting for a close that may never come.
    expect(socket.closed).toBe(true)

    // The frame the vendor sent is in the record, ahead of the end that closed the reading.
    expect(deliver).toHaveBeenCalledTimes(1)
    expect(deliver.mock.calls[0][0].frames).toEqual([chat('last'), end])
    expect(outbox.count()).toBe(0)

    // Terminal: no ticket is asked for and no second socket is opened, not even hours later.
    await settle(2 * 60 * 60_000)
    expect(sockets).toHaveLength(1)
    expect(reader.status().state).toBe('ended')
  })

  // A missing close is not the reader's problem: a socket that never sends the announcement keeps
  // reading exactly as it did before the announcement existed.
  it('keeps reading a live that says nothing about its end', async () => {
    const mint = tickets(4, 4 * 60 * 60_000)
    const { reader } = await reading({ ticket: mint.ticket })
    const socket = sockets[0]

    socket.send(chat('still here'))
    await settle(30 * 60_000)

    expect(reader.status().state).toBe('reading')
    expect(socket.closed).toBe(false)
    expect(sockets).toHaveLength(1)
  })

  it('turns a socket error into a failed status without losing what is on disk', async () => {
    const { reader, socket } = await reading({ maxFrames: 1 })
    socket.send(chat('one'))
    await settle()
    expect(outbox.count()).toBe(0)

    outbox.append([chat('written')])
    socket.error()
    await settle()

    const status = reader.status()
    expect(status.state).toBe('failed')
    expect(typeof status.reason).toBe('string')
    expect(socket.closed).toBe(true)
    expect(outbox.count()).toBe(1)
    // An error is not a close: no socket named a number, so the status names none either.
    expect(status).not.toHaveProperty('closeCode')
  })

  // S8 (U1b, issue #104): the code the vendor closed with is the one failure the renderer can
  // publish without building it, so the reader keeps the number the socket reported — as it
  // arrived, normalized nowhere — and hands it over in its status. The message the operator reads
  // is exactly the text it was before.
  it('keeps the close code the vendor sent, as it arrived', async () => {
    const { reader, socket } = await reading()

    socket.emit('close', { code: 4403, reason: 'permission denied' })
    await settle()

    const status = reader.status()
    expect(status.state).toBe('failed')
    expect(status.reason).toBe('socket closed (code 4403)')
    expect(status.closeCode).toBe(4403)
  })

  // The other half: a close with no number of its own — the client's own shutdown looks like 1006
  // from the wire — names no code. The text still says 1006, and the status carries no number for
  // the ingestor to record, which is the honest boundary and not an omission.
  it('names no close code when the socket closed without one', async () => {
    const { reader, socket } = await reading()

    socket.emit('close', { reason: 'no status' })
    await settle()

    const status = reader.status()
    expect(status.state).toBe('failed')
    expect(status.reason).toBe('socket closed (code 1006)')
    expect(status).not.toHaveProperty('closeCode')
  })

  // S8 (U1b, issue #104): two numbers are not codes anyone named. 1006 is «no close frame arrived»
  // and 1005 «closed without a status» — the browser's own reading of a peer that said nothing — so
  // they stay in the message the operator already read and never travel as `closeCode`: a consumer
  // would take them for the vendor's own word and record a failure nobody named.
  it('publishes no close code for the browser own 1006', async () => {
    const { reader, socket } = await reading()

    socket.emit('close', { code: 1006 })
    await settle()

    const status = reader.status()
    expect(status.state).toBe('failed')
    expect(status.reason).toBe('socket closed (code 1006)')
    expect(status).not.toHaveProperty('closeCode')
  })

  it('publishes no close code for the browser own 1005 either', async () => {
    const { reader, socket } = await reading()

    socket.emit('close', { code: 1005 })
    await settle()

    const status = reader.status()
    expect(status.state).toBe('failed')
    expect(status.reason).toBe('socket closed (code 1005)')
    expect(status).not.toHaveProperty('closeCode')
  })

  // S8: a code belongs to the socket that sent it. The reading that comes after one that failed is
  // a different socket, and a stale number would make the renderer record a failure nobody had.
  it('does not keep a close code from the socket a later reading replaced', async () => {
    const { reader, socket } = await reading()
    socket.emit('close', { code: 4403 })
    await settle()
    expect(reader.status().closeCode).toBe(4403)

    await reader.start()
    const current = sockets[sockets.length - 1]
    current.open()
    await settle()

    const status = reader.status()
    expect(status.state).toBe('reading')
    expect(status).not.toHaveProperty('closeCode')
  })

  // And a stop is the operator's own ending, not a vendor close: no number survives it either.
  it('keeps no close code past a stop of the reading', async () => {
    const { reader, socket } = await reading()
    socket.emit('close', { code: 4429 })
    await settle()
    expect(reader.status().closeCode).toBe(4429)

    await reader.stop()

    const status = reader.status()
    expect(status.state).toBe('idle')
    expect(status).not.toHaveProperty('closeCode')
  })

  // B3 (S4): the dial and the socket slot are not the same thing. A `stop` followed by a `start`
  // that both land inside `await ticket()` leave two requests alive, and the second used to write
  // over `socket`: the first one lost its reference and its listeners went deaf (`alive` compares
  // `connection`), so nothing could ever close it.
  it('builds one socket when a stop and a start land while the ticket is outstanding', async () => {
    const { ticket, asked } = deferredTickets()
    const { reader } = build({ ticket })

    void reader.start()
    await settle()
    await reader.stop()
    void reader.start()
    await settle()
    expect(asked).toHaveLength(2)

    // The old request settles late. It is no longer the current one, so it builds nothing.
    asked[0].resolve({ token: 'token-1', expiresAt: Date.now() + 60 * 60_000 })
    await settle()
    expect(sockets).toHaveLength(0)

    asked[1].resolve({ token: 'token-2', expiresAt: Date.now() + 60 * 60_000 })
    await settle()
    expect(sockets).toHaveLength(1)
    expect(sockets[0].url).toBe('wss://api.tik.tools?uniqueId=synthetic_user_1&jwtKey=token-2')
    // The socket that survived is never closed, not even once: the superseded dial has no handle
    // on it, and the stop that landed earlier had no socket to close yet.
    expect(sockets[0].closeCalls).toBe(0)

    sockets[0].open()
    await settle()
    expect(reader.status().state).toBe('reading')
  })

  // B3 (S5): a superseded request cannot take the reading down either. Its failure used to reach
  // `fail()`: the reading that replaced it went `failed` and its socket was closed without having
  // failed at all.
  it('keeps the current reading alive when a superseded ticket fails', async () => {
    const { ticket, asked } = deferredTickets()
    const { reader } = build({ ticket })

    void reader.start()
    await settle()
    await reader.stop()
    void reader.start()
    await settle()

    asked[1].resolve({ token: 'token-1', expiresAt: Date.now() + 60 * 60_000 })
    await settle()
    expect(sockets).toHaveLength(1)

    asked[0].reject(new Error('this ticket was never used'))
    await settle()

    expect(reader.status().state).toBe('connecting')
    expect(sockets[0].closed).toBe(false)
    expect(sockets).toHaveLength(1)
  })

  // B3 (S5): a ticket that answers without a token is half a ticket, and a dial a later start
  // superseded answers into somebody else's reading. It builds nothing, which was already true,
  // and it leaves the token slot alone, which it did not: `scrub` then redacted the ticket of a
  // reading that no longer existed and left the live one in the text.
  it('S5: ignores a superseded ticket that answers without a token', async () => {
    const { ticket, asked } = deferredTickets()
    const { reader } = build({ ticket })

    void reader.start()
    await settle()
    await reader.stop()
    void reader.start()
    await settle()
    expect(asked).toHaveLength(2)

    asked[1].resolve({ token: 'token-2', expiresAt: Date.now() + 60 * 60_000 })
    await settle()
    expect(sockets).toHaveLength(1)
    sockets[0].open()
    await settle()
    expect(reader.status().state).toBe('reading')

    // The old request answers late, and with nothing a socket could be built from.
    asked[0].resolve({ token: '   ', expiresAt: Date.now() + 60 * 60_000 })
    await settle()

    expect(reader.status().state).toBe('reading')
    expect(sockets).toHaveLength(1)
    expect(sockets[0].closed).toBe(false)
  })

  // B3 (S6): the reconnection keeps behaving as it did. A reconnect that fires behind a write is
  // only queued; a stop that lands in between leaves it nothing to build, so no second socket is
  // opened and the reader says it is idle instead of claiming a connection nobody asked for.
  it('S6: builds no socket for a reconnect a stop superseded', async () => {
    const mint = tickets(4, 60_000)
    const held = []
    const deliver = vi.fn(() => new Promise(resolve => held.push(resolve)))
    const { reader } = build({ ticket: mint.ticket, reconnectBeforeMs: 60_000, deliver })

    await reader.start()
    sockets[0].open()
    await settle()

    // A batch the consumer has not taken yet: its write holds the one chain, so the reconnect that
    // fires behind it is queued and not run.
    sockets[0].send(chat('one'))
    await settle(flushMs)
    expect(deliver).toHaveBeenCalledTimes(1)

    await settle(1_000)
    // The moment arrived and the step is waiting behind the write: nothing has been asked for and
    // no socket has replaced the one still on screen.
    expect(sockets).toHaveLength(1)
    expect(mint.issued).toHaveLength(1)

    await reader.stop()
    held.splice(0).forEach(release => release())
    await settle()
    await settle(2 * 60 * 60_000)

    expect(sockets).toHaveLength(1)
    expect(mint.issued).toHaveLength(1)
    expect(reader.status().state).toBe('idle')
  })

  // S10 (U3, issue #104): the transcript is a second table of the reader's own outbox, and the
  // outbox handle lives in the reader, so the page is asked from here. The reader adds no rule of
  // its own to it: what the cursor means is decided by the file that holds the rows.
  it('answers a page of the transcript from the outbox it owns', async () => {
    const { reader } = await reading()
    // Frames reach the transcript the way they always do: written by the reader, acknowledged by the
    // consumer. Here the acknowledgement is made directly, because the page is what is under test.
    const written = outbox.append([chat('one'), chat('two')])
    outbox.ack(written.n)

    expect(reader.transcript({ limit: 1 })).toEqual({
      frames: [{ n: written.n, index: 1, at: written.at, frame: chat('two') }],
      next: { n: written.n, index: 1 },
    })
    // The cursor travels through untouched, and so does the rest of the page.
    expect(reader.transcript({ cursor: { n: written.n, index: 1 }, limit: 1 })).toEqual({
      frames: [{ n: written.n, index: 0, at: written.at, frame: chat('one') }],
      next: null,
    })
    expect(reader.transcript()).toEqual({
      frames: [
        { n: written.n, index: 1, at: written.at, frame: chat('two') },
        { n: written.n, index: 0, at: written.at, frame: chat('one') },
      ],
      next: null,
    })
  })
})