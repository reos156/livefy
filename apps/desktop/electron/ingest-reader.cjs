// The socket half of the main-process reader (T4b, issue #60). It owns one vendor socket and one
// durable outbox, and it decides nothing about what a frame means: frames are carried raw to the
// consumer, which normalizes them with the module already proven over the real capture. The two
// things it reads for itself are the handshake (`roomInfo`, for the room the status reports) and
// the end of the stream (`streamEnd`), because both are about this socket and not about a frame.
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
// The vendor announces the end of a live inside the stream, once, before the close it does not
// always send in time (https://tik.tools/docs v3.2, read 2026-12-01). Waiting for that close means
// reading a room that is already over, so the announcement is what ends the reading.
const STREAM_END_EVENT = 'streamEnd'
const STREAM_END_REASON = 'the vendor announced the end of the stream'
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

/**
 * The close code a vendor actually named, or `null` when it named none (S8, U1b of issue #104).
 *
 * Two numbers travel in a close without being a code the peer sent: 1005 is «closed without a
 * status» and 1006 «no close frame arrived» (WebSocket RFC 6455, §7.1.5 — a close frame with no
 * status is never reported with one), which is the browser's own reading of a peer that said
 * nothing. They stay in the message this module already writes, and never travel as `closeCode`: a
 * consumer would read them as the vendor's own word and record a failure nobody named. Any other
 * number travels exactly as it arrived.
 */
function vendorCode(code) {
  if (typeof code !== 'number' || !Number.isFinite(code)) return null
  return code === 1005 || code === 1006 ? null : code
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
// Deliberately closed and terminal, unlike `idle`, which is the stopped reading a start can resume.
const ENDED = 'ended'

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
  // S8 (U1b, issue #104): the close code the vendor's socket reported, kept as it arrived. It is
  // `null` unless a close named one, so the status never claims a code nobody sent — and every
  // ending that is not a vendor close clears it instead of letting an older socket's number be read
  // as this reading's.
  let closeCode = null
  let roomId = null
  let socket = null
  let running = false
  // Which connection the listeners belong to. Every deliberate close bumps it, which is how a
  // `close` we caused is told apart from one the vendor caused.
  let connection = 0
  // Which dial request is current (S4, S5). `connection` numbers the socket slot; this numbers the
  // request that is allowed to fill it. A dial that resolves or fails after a `stop` or a newer
  // `start` is history: it builds nothing, and its failure is not this reading's failure.
  let generation = 0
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

  function fail(error, code = null) {
    if (!running) return
    const text = scrub(messageOf(error))
    running = false
    state = FAILED
    reason = text === '' ? 'failed' : text
    // Only a close that named a number leaves one behind (see the `close` listener); every other
    // failure — a socket error, a refused ticket, a database that cannot write — names none.
    closeCode = typeof code === 'number' && Number.isFinite(code) ? code : null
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
    // A pause is this side's decision, not a close the vendor sent: no code travels with it.
    closeCode = null
    clearTimers()
    detach()
  }

  /**
   * The half of `catchUp` that waits for the replay: what a killed app left in the outbox goes out
   * first, in its own order, and the frames that arrived meanwhile are counted in after it.
   */
  async function replayPending() {
    if (replayDone) return true
    if (!(await drainPending())) return false
    replayDone = true
    const waiting = queued
    queued = []
    for (const frame of waiting) acceptFrame(frame)
    return true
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
      // Frames that arrived while the replay was running are still waiting in `queued`.
      if (!(await replayPending())) return
      guardBuffer()
      return
    }
    await flushOnce()
    guardBuffer()
  }

  /**
   * Closes the reading on purpose and for good (S1): no reconnection is scheduled, and a start is
   * what would open a socket again. It is the deliberate close of `stop` with the difference that
   * matters — the live is over, so the status says so instead of going back to `idle`.
   */
  function finish() {
    if (!running) return
    running = false
    state = ENDED
    reason = scrub(STREAM_END_REASON)
    // The vendor ended the live with a frame, not with a close that names a code: the renderer reads
    // that end from the state (`STREAM_END`), so no number travels from here.
    closeCode = null
    clearTimers()
    detach()
  }

  /**
   * The vendor said the stream is over. The frame that said it is already counted into the batch,
   * so it is written to the disk and handed over before the socket goes: the last thing the vendor
   * said is still part of the record.
   */
  function endOfStream() {
    if (!running) return
    schedule(async () => {
      if (!running) return
      // A stream that ends while the replay is still running is ordered like any other frame: what
      // the outbox already holds goes out first.
      await replayPending()
      // A replay that could not go out has already made the reader `failed`, and that is the
      // honest status: the row is on disk and nobody received it.
      if (!running) return
      await flushOnce()
      finish()
    })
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
    } else {
      queued.push(frame)
      if (queued.length >= maxBuffered) {
        pause(`consumer behind: ${queued.length} frames waiting for the replay`)
        return
      }
    }
    // The end of the live arrives as a frame and not as a close, and it is buffered above like any
    // other frame before it ends the reading.
    if (frameType(frame) === STREAM_END_EVENT) endOfStream()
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
      // The number the socket reported is the vendor's own close code, and it is the fact this
      // module used to reduce to text. It keeps it — as it arrived, normalized nowhere — so the
      // renderer's ingestor can record the failure in its own vocabulary (S8, issue #104). The
      // message keeps naming the number the event carried, 1006 included when it carried none; the
      // code that travels is only the one the vendor named (see `vendorCode`).
      const reported = typeof event?.code === 'number' && Number.isFinite(event.code) ? event.code : null
      const code = reported === null ? 1006 : reported
      // A close nobody asked for is not something this module can recover from on its own: the
      // caller decides whether a new ticket is worth asking for, and starts again.
      fail(new Error(`socket closed (code ${code})`), vendorCode(reported))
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
        await connect(++generation)
      })
    }, delay)
  }

  async function connect(mine) {
    state = CONNECTING
    let minted
    try {
      minted = await ticket()
    } catch (error) {
      // A request a later start or stop superseded is history: its ticket failing says nothing
      // about the reading that replaced it, and reporting it here would take down a reading that
      // never failed.
      if (mine !== generation) return
      fail(error)
      return
    }
    const fresh = minted === null || minted === undefined ? '' : minted.token
    if (typeof fresh !== 'string' || fresh.trim() === '') {
      // Half a ticket is worse than none: the socket would be refused and look like a broken live.
      if (mine !== generation) return
      fail(new Error('ticket answered without a token'))
      return
    }
    // S2 (issue #83) and S4 (#90): after the await, this request must still be the current one and
    // the reader must still be running. A stop that landed while the ticket was outstanding could
    // not see a socket that did not exist yet, so it left `running` false with nothing to close;
    // and a stop followed by a start leaves two requests alive, where building both would hand the
    // slot to the newer one and leave the older socket deaf and unreachable. Nothing is built, and
    // the status keeps saying what the last stop or start said instead of claiming a connection
    // that will never be read. One check is enough: between here and `socketFactory` there is no
    // await, so nothing can supersede this request in between.
    if (mine !== generation || !running) return
    // The last token this reader was given is written here and not one line above: a dial a later
    // start or stop superseded is history, and letting it write would leave `scrub` redacting the
    // ticket of a reading that no longer exists.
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
    const mine = ++generation
    running = true
    state = CONNECTING
    reason = null
    // A new reading starts clean: the code of the socket it replaces is not a fact about it.
    closeCode = null
    roomId = null
    replayDone = false
    batch = []
    queued = []
    try {
      await connect(mine)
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
    // Any dial still waiting for its ticket is no longer this reader's: bumping here is what makes
    // the check after the await in `connect` see a stop that happened while the ticket was out.
    generation += 1
    running = false
    state = IDLE
    reason = null
    // The operator's own stop: nobody closed with a vendor code, so none survives it.
    closeCode = null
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
      // S8 (U1b, issue #104): present only when a close named a code the vendor actually sent —
      // never 1005/1006, which are the browser's «no status»/«no close frame» — with the same
      // criterion as `roomId` and `reason`: an absent field is «no code», never a code guessed at.
      ...(closeCode === null ? {} : { closeCode }),
      buffered,
    }
  }

  /**
   * One page of what this live already acknowledged, newest frame first (S10, U3 of issue #104). The
   * rows live in this reader's outbox and nowhere else, so the page is asked from here: the cursor
   * and the page size are the outbox's own, and this adds no second rule to either.
   */
  function transcript(request) {
    return outbox.transcript(request)
  }

  return { start, stop, status, transcript }
}

module.exports = { createReader }