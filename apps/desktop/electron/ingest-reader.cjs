// The socket half of the main-process reader (T4b, issue #60). It owns one vendor socket and one
// durable outbox, and it decides nothing about what a frame means: frames are carried raw to the
// consumer, which normalizes them with the module already proven over the real capture.
//
// Why it lives in main at all is the connection budget: the plan's sockets are counted per
// connection and shared by every client, so one socket per live (this file) costs a fifth of what
// one Convex window per interval cost. The token it reads with is minted by the caller, scoped to
// the channel and to a single socket, and lives an hour (https://tik.tools/docs, read 2026-12-01):
// the vendor documents no way to renew it on a live socket, so the reader replaces the socket
// before the token expires instead of waiting to be refused.
//
// Every outside effect is injected — the ticket, the socket and the delivery — so the whole unit
// runs offline in its tests, in the shape `convex/lib/tiktools.ts` already uses for its transport.
//
// What makes a batch: `maxFrames` frames or `flushMs` milliseconds, whichever comes first. A batch
// is one row of the outbox and one `deliver` call, so the number it is acknowledged through is the
// number the outbox gave it.

const VENDOR_SOCKET_URL = 'wss://api.tik.tools'
// A ticket minted with less than `reconnectBeforeMs` of life left has its reconnect moment in the
// past, and honouring that literally would redial in a spin. The floor only applies then.
const MIN_RECONNECT_MS = 1_000
// The vendor takes usernames without the arroba, and it hands the handle back inside `roomInfo`.
// The socket URL is built from the bare handle so the two cannot disagree.
function username(handle) {
  const value = typeof handle === 'string' ? handle.trim() : ''
  return value.replace(/^@/, '')
}

function socketUrl(handle, token) {
  return `${VENDOR_SOCKET_URL}?uniqueId=${encodeURIComponent(handle)}&jwtKey=${encodeURIComponent(token)}`
}

function messageOf(error) {
  if (error instanceof Error) return error.message
  return String(error)
}

// A frame as the reader carries it: parsed when it is JSON, kept exactly as it arrived otherwise.
// This module never decides what a frame means, and the normalizer already answers `unparsed` for
// a frame it cannot read.
function parsedFrame(raw) {
  if (typeof raw !== 'string') return raw
  try {
    return JSON.parse(raw)
  } catch {
    return raw
  }
}

function frameType(frame) {
  if (typeof frame !== 'object' || frame === null || Array.isArray(frame)) return null
  return typeof frame.event === 'string' ? frame.event : null
}

function isFrame(value) {
  return value !== null && value !== undefined
}

function requireFunction(value, name) {
  if (typeof value !== 'function') {
    throw new TypeError(`createReader: ${name} must be a function`)
  }
  return value
}

const IDLE = 'idle'
const CONNECTING = 'connecting'
const READING = 'reading'
const RECONNECTING = 'reconnecting'
const PAUSED = 'paused'
const FAILED = 'failed'

/**
 * One live's reader. `start` opens it, `stop` closes it, `status` answers where it stands; it never
 * throws to the caller, because a caller that has to catch would have nothing better to do with a
 * socket error than the status it can already read.
 */
function createReader(options = {}) {
  const {
    uniqueId,
    ticket,
    outbox,
    deliver,
    socketFactory,
    now = Date.now,
    flushMs = 10_000,
    maxFrames = 100,
    maxBuffered = 2_000,
    reconnectBeforeMs = 5 * 60_000,
  } = options

  if (typeof uniqueId !== 'string' || uniqueId.trim() === '') {
    throw new TypeError('createReader: uniqueId must be a non-empty string')
  }
  requireFunction(ticket, 'ticket')
  requireFunction(deliver, 'deliver')
  requireFunction(socketFactory, 'socketFactory')
  if (typeof outbox !== 'object' || outbox === null) {
    throw new TypeError('createReader: outbox must be the object createOutbox answered')
  }
  const handle = username(uniqueId)
  if (handle === '') throw new TypeError('createReader: uniqueId names no channel')

  let state = IDLE
  let reason = null
  let roomId = null
  let socket = null
  let running = false
  // Which connection the listeners belong to. Every deliberate close bumps it, which is how a
  // `close` we caused is told apart from one the vendor caused.
  let connection = 0
  // Frames counted into the batch that is not a row yet, and frames that arrived before the replay
  // finished — the replay is announced first, and those wait in order instead of jumping ahead.
  let batch = []
  let queued = []
  let replayDone = false
  // Every write, delivery and reconnection runs on this one chain, so a flush can never overtake
  // the replay, and two flushes can never hand the consumer the same batch out of order.
  let chain = Promise.resolve()
  let flushTimer = null
  let reconnectTimer = null
  // The last token this reader was given. It travels inside the socket URL, so a vendor that echoed
  // the URL back in a close reason would put it in `reason`: it is scrubbed on the way out (S3).
  let token = ''

  function scrub(text) {
    return token === '' ? text : text.split(token).join('<redacted-ticket>')
  }

  function schedule(step) {
    chain = chain.then(step).catch(error => {
      // Every step handles what it expects; what is left is a defect in this file, and the honest
      // answer is a failed status and a closed socket rather than an unhandled rejection.
      fail(error)
    })
    return chain
  }

  function clearTimers() {
    if (flushTimer !== null) {
      clearInterval(flushTimer)
      flushTimer = null
    }
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer)
      reconnectTimer = null
    }
  }

  function closeQuietly(target) {
    if (target === null || typeof target.close !== 'function') return
    try {
      target.close()
    } catch {
      // The socket is already gone: there is nothing to close and nothing to report.
    }
  }

  /**
   * Everything that stops the reading on purpose goes through here: the listeners of this
   * connection are made deaf first, so the `close` that follows is never read as the vendor's.
   */
  function detach() {
    const previous = socket
    socket = null
    connection += 1
    closeQuietly(previous)
  }

  function alive(mine) {
    return running && socket !== null && connection === mine
  }

  function fail(error) {
    if (!running) return
    const text = scrub(messageOf(error))
    running = false
    state = FAILED
    reason = text === '' ? 'failed' : text
    clearTimers()
    detach()
  }

  /**
   * The disk protection (S6): a consumer that keeps failing would otherwise leave the outbox growing
   * for hours. Reaching the cap stops reading and says so; nothing is deleted, so the batches are
   * still there for the start that comes after the consumer recovers.
   */
  function guardBuffer() {
    if (!running) return
    let buffered
    try {
      buffered = outbox.count()
    } catch (error) {
      fail(error)
      return
    }
    if (buffered >= maxBuffered) pause(`outbox holds ${buffered} unacknowledged batches`)
  }

  function pause(why) {
    if (!running) return
    running = false
    state = PAUSED
    reason = scrub(why)
    clearTimers()
    detach()
  }

  /**
   * Hands every unacknowledged batch to the consumer, oldest first, and acknowledges each one after
   * the consumer took it. A `deliver` that throws leaves its batch — and every batch behind it — in
   * the outbox, untouched and unacknowledged; the next flush retries them in the same order, so a
   * consumer that was briefly gone costs a delay and never a comment.
   */
  async function drainPending() {
    let rows
    try {
      rows = outbox.pending()
    } catch (error) {
      fail(error)
      return false
    }
    for (const row of rows) {
      if (!running) return false
      const batchRow = { n: row.n, at: row.at, frames: row.frames }
      try {
        await deliver(batchRow)
      } catch {
        return false
      }
      try {
        outbox.ack(row.n)
      } catch (error) {
        fail(error)
        return false
      }
    }
    return true
  }

  /** Writes the open batch to the disk, then hands the outbox to the consumer. */
  async function flushOnce() {
    const frames = batch
    batch = []
    if (frames.length > 0) {
      try {
        // The durability point: the row is committed before anything is announced.
        outbox.append(frames)
      } catch (error) {
        // A database that cannot take the batch is not a delay to wait out: the reading fails and
        // says so, and what was already on disk is still there for the next start.
        fail(error)
        return false
      }
    }
    return drainPending()
  }

  /**
   * One step of the worker. While the replay is unfinished nothing new is accepted; once it is, the
   * frames that arrived meanwhile are counted into the batch in the order the vendor sent them.
   */
  async function catchUp() {
    if (socket === null) return
    if (!replayDone) {
      // What a killed app left in the outbox goes out first, in its own order. Frames that arrived
      // meanwhile are still waiting in `queued`.
      const replayed = await drainPending()
      guardBuffer()
      if (!replayed) return
      replayDone = true
      const waiting = queued
      queued = []
      for (const frame of waiting) acceptFrame(frame)
      return
    }
    await flushOnce()
    guardBuffer()
  }

  function acceptFrame(frame) {
    batch.push(frame)
    if (batch.length >= maxFrames) schedule(catchUp)
  }

  function receive(raw) {
    const frame = parsedFrame(raw)
    if (!isFrame(frame)) return
    // The handshake is the one thing this module reads: `roomId` is what the status reports and
    // what the renderer needs to open the right transmission.
    if (frameType(frame) === 'roomInfo') {
      const spoken = typeof frame === 'object' && frame !== null ? frame.roomId : null
      if (typeof spoken === 'string' && spoken.trim() !== '') roomId = spoken.trim()
      else if (typeof spoken === 'number') roomId = String(spoken)
    }
    if (replayDone) {
      acceptFrame(frame)
      return
    }
    queued.push(frame)
    if (queued.length >= maxBuffered) {
      pause(`consumer behind: ${queued.length} frames waiting for the replay`)
    }
  }

  function attach(current, mine) {
    current.addEventListener('open', () => {
      if (!alive(mine)) return
      state = READING
      if (flushTimer === null) flushTimer = setInterval(() => schedule(catchUp), flushMs)
      schedule(catchUp)
    })
    current.addEventListener('message', event => {
      if (!alive(mine)) return
      receive(event === undefined || event === null ? undefined : event.data)
    })
    current.addEventListener('error', () => {
      if (!alive(mine)) return
      fail(new Error('socket error'))
    })
    current.addEventListener('close', event => {
      if (!alive(mine)) return
      const code = typeof event?.code === 'number' ? event.code : 1006
      // A close nobody asked for is not something this module can recover from on its own: the
      // caller decides whether a new ticket is worth asking for, and starts again.
      fail(new Error(`socket closed (code ${code})`))
    })
  }

  function scheduleReconnect(expiresAt) {
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer)
      reconnectTimer = null
    }
    if (typeof expiresAt !== 'number' || !Number.isFinite(expiresAt)) return
    const moment = expiresAt - reconnectBeforeMs
    const wait = moment - now()
    const delay = wait > 0 ? wait : MIN_RECONNECT_MS
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null
      schedule(async () => {
        if (socket === null) return
        state = RECONNECTING
        if (flushTimer !== null) {
          clearInterval(flushTimer)
          flushTimer = null
        }
        replayDone = false
        detach()
        // What was already received is written before the socket is replaced: a deliberate
        // reconnection costs a connection, never a batch.
        await flushOnce()
        guardBuffer()
        if (!running) return
        await connect()
      })
    }, delay)
  }

  async function connect() {
    state = CONNECTING
    let minted
    try {
      minted = await ticket()
    } catch (error) {
      fail(error)
      return
    }
    const fresh = minted === null || minted === undefined ? '' : minted.token
    if (typeof fresh !== 'string' || fresh.trim() === '') {
      // Half a ticket is worse than none: the socket would be refused and look like a broken live.
      fail(new Error('ticket answered without a token'))
      return
    }
    token = fresh.trim()
    let current
    try {
      current = socketFactory(socketUrl(handle, token))
    } catch (error) {
      fail(error)
      return
    }
    if (current === null || current === undefined) {
      fail(new Error('no socket'))
      return
    }
    connection += 1
    socket = current
    attach(current, connection)
    scheduleReconnect(minted.expiresAt)
  }

  /** Asks for a ticket, opens the socket and begins. Calling it while reading changes nothing. */
  async function start() {
    if (running) return status()
    running = true
    state = CONNECTING
    reason = null
    roomId = null
    replayDone = false
    batch = []
    queued = []
    try {
      await connect()
    } catch (error) {
      fail(error)
    }
    return status()
  }

  /**
   * Closes the socket on purpose and leaves the outbox untouched: nothing is written, nothing is
   * deleted, and the rows already on disk wait for the next start to replay them.
   */
  async function stop() {
    running = false
    state = IDLE
    reason = null
    replayDone = false
    clearTimers()
    detach()
    batch = []
    queued = []
    return status()
  }

  function status() {
    let buffered = 0
    try {
      buffered = outbox.count()
    } catch {
      // A database that cannot be counted is not a reason to fail a status read: the reader's own
      // state is still the honest answer.
      buffered = 0
    }
    return {
      state,
      ...(roomId === null ? {} : { roomId }),
      ...(reason === null ? {} : { reason }),
      buffered,
    }
  }

  return { start, stop, status }
}

module.exports = { createReader }