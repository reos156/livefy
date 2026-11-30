// Pure half of T4 (issue #45, R3.1): what the vendor socket sends, turned into Livefy data. It
// opens no socket, schedules no timer, reads no file and talks to no database, so every answer it
// can give is covered by a deterministic test over the versioned fixture — no network, no key
// (S10). The caller schedules reconnects; this module only decides how long to wait.
//
// The four readings S5 keeps apart live here and nowhere else:
//   `offline`        the channel has no live running (4404)              -> nothing to read
//   `ended`          the live finished while we watched (4005)           -> nothing left to read
//   `suspended-risk` TikTok refuses us (auth, permission, too many)      -> we could not read
//   `reconnecting`   a drop nobody explained; it is retried, with a cap  -> we are still trying
// "There are no comments" is none of them: it is a `connected` session whose counter is zero.
'use strict'

// The vendor's own close codes, read from https://tik.tools/docs on 2026-11-30. A code this table
// does not name is still a code: it is retried under `UNKNOWN_<code>` rather than guessed at.
const CLOSE_MEANINGS = Object.freeze({
  1000: 'NORMAL',
  1005: 'NO_STATUS',
  1006: 'ABNORMAL',
  4005: 'STREAM_END',
  4006: 'NO_MESSAGES_TIMEOUT',
  4400: 'INVALID_OPTIONS',
  4401: 'INVALID_AUTH',
  4403: 'NO_PERMISSION',
  4404: 'NOT_LIVE',
  4408: 'JOIN_LAG',
  4429: 'TOO_MANY_CONNECTIONS',
  4500: 'TIKTOK_CLOSED',
  4502: 'SWEEP_INITIATED',
  4555: 'MAX_LIFETIME',
  4556: 'WEBCAST_FETCH_ERROR',
})

// Codes worth another socket. 1005/1006 are the browser's own "closed without a status" and
// "closed abnormally", which is what our own shutdown looks like from the wire too, so it is
// retried rather than read as a statement about the live.
const RETRY_CODES = new Set([4006, 4408, 4500, 4555, 4556, 1005, 1006])
// Codes where the socket is not the problem: TikTok is refusing this key, this room, or this
// account. Retrying the same request would repeat the refusal, so it stops and says so.
const SUSPENDED_CODES = new Set([4401, 4403, 4429])

// Attempts, not delays: a close while `attempts` is still within this budget is retried after its
// backoff, and the close that arrives once the budget is spent is the one that ends the session.
// That is why the loop is guaranteed to end: `backoffDelay` refuses to answer beyond it.
const MAX_ATTEMPTS = 5
const BASE_DELAY = 1000
const MAX_DELAY = 30000
const DELAY_FACTOR = 2
const JITTER = 0.2

// Counters the session keeps, and the event type each one belongs to. `social` is counted only
// when its action is a share; a follow or a comment is not a share of the live.
const COUNTERS = Object.freeze({ comments: 0, gifts: 0, likes: 0, members: 0, shares: 0 })
const COUNTER_FOR_TYPE = Object.freeze({ gift: 'gifts', like: 'likes', member: 'members' })

function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// A string the vendor actually said something with. An empty or blank one is never a value:
// an empty handle is not a handle and an empty message id is not an identity.
function spoken(value) {
  return typeof value === 'string' && value.trim() !== '' ? value : null
}

// The ids arrive as strings today and as numbers in other builds of the vendor's client, so both
// count as usable; `String()` is what the contract exposes.
function usableId(value) {
  if (typeof value === 'string') return value.trim() !== ''
  return typeof value === 'number' && Number.isFinite(value)
}

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function timeOf(data, receivedAt) {
  // `??` and not `||`: a zero timestamp is a timestamp, unlikely as it is.
  return data.createTime ?? data.timestamp ?? receivedAt
}

function ignored(type, reason) {
  return { kind: 'ignored', type, reason }
}

/**
 * The person behind an event, under one shape and one name (S12). A user without a usable id and
 * handle is not a person this module can name, and a frame that carries one is not a comment.
 * Optional fields are omitted, never present as `undefined`: the object is stored as it is.
 */
function normalizeUser(user) {
  if (!isObject(user)) return null
  if (!usableId(user.id) || !usableId(user.uniqueId)) return null

  const value = {
    userId: String(user.id),
    handle: String(user.uniqueId),
    nickname: String(user.nickname ?? ''),
  }

  // `avatarUrl` is the name the socket uses and `profilePictureUrl` the name the docs use; the
  // capture carries both, and a build that carries only one of them is the same avatar.
  const avatarUrl = spoken(user.avatarUrl) ?? spoken(user.profilePictureUrl)
  if (avatarUrl !== null) value.avatarUrl = avatarUrl

  const secUid = spoken(user.secUid)
  if (secUid !== null) value.secUid = secUid

  // A masked viewer is anonymous by the vendor's rule, which is a flag on the user or a flag on
  // the enigma blob; either one is enough.
  value.isAnonymous = user.isAnonymous === true || user.enigmaInfo?.isEnigmaMaskOn === true

  // `payGrade` is the vendor's other name for the same number.
  const level = finiteNumber(user.level) ?? finiteNumber(user.payGrade)
  if (level !== null) value.level = level

  return value
}

function handshake(frame) {
  return {
    kind: 'handshake',
    roomId: spoken(frame.roomId) ?? (frame.roomId == null ? null : String(frame.roomId)),
    channelHandle: spoken(frame.uniqueId),
    connectedAt: spoken(frame.connectedAt),
  }
}

function comment(data, receivedAt) {
  // The client's own uuid is the identity to store; the wire id is the fallback for a build that
  // omits it, and a chat with neither cannot be deduplicated later, so it is not a comment.
  const messageUuid = spoken(data.messageUuid) ?? (data.msgId == null ? null : spoken(String(data.msgId)))
  if (messageUuid === null) return ignored('chat', 'no-message-id')

  // An empty comment is still a comment: the vendor sent it. The text has to be a string, and a
  // chat whose user cannot be named is not one this product can show or attribute.
  if (typeof data.comment !== 'string') return ignored('chat', 'unparsed')
  const user = normalizeUser(data.user)
  if (user === null) return ignored('chat', 'unparsed')

  const message = { messageUuid }
  if (data.msgId != null) message.tiktokMsgId = String(data.msgId)
  message.user = user
  message.text = data.comment
  const language = spoken(data.language)
  if (language !== null) message.language = language
  message.sentAt = timeOf(data, receivedAt)
  message.receivedAt = receivedAt

  return { kind: 'comment', comment: message }
}

function event(frame, data, type, receivedAt) {
  const value = { type }
  const user = normalizeUser(data.user)
  if (user !== null) value.user = user
  if (data.msgId != null) value.tiktokMsgId = String(data.msgId)
  value.eventAt = timeOf(data, receivedAt)
  // The envelope is kept as it arrived, not sanitized or reshaped: it is the evidence a later
  // slice reads when a type grows a meaning this build does not have yet.
  value.payload = frame
  return { kind: 'event', event: value }
}

/**
 * Reads one frame off the wire. `raw` is a JSON string or an already-parsed object, and no input
 * of any shape makes this throw: every refusal is an `ignored` value with the reason.
 */
function normalizeFrame(raw, { receivedAt = null } = {}) {
  let frame = raw
  if (typeof raw === 'string') {
    try {
      frame = JSON.parse(raw)
    } catch {
      return ignored(null, 'unparsed')
    }
  }
  if (!isObject(frame)) return ignored(null, 'unparsed')

  const type = spoken(frame.event)
  if (type === null) return ignored(null, 'unparsed')
  // The keepalive is not data: it proves the socket is alive and says nothing about the live.
  if (type === 'ping') return ignored('ping', 'keepalive')
  if (type === 'roomInfo') return handshake(frame)

  // Every other type is recorded under its own name, and each one carries its content in `data`.
  if (!isObject(frame.data)) return ignored(type, 'unparsed')
  if (type === 'chat') return comment(frame.data, receivedAt)
  return event(frame, frame.data, type, receivedAt)
}

/**
 * What a close means. It never answers `connected`: an open socket is not a close reading, and
 * conflating the two is how "no comments" used to look like a failure.
 */
function classifyClose(code) {
  if (typeof code !== 'number' || !Number.isFinite(code)) {
    return { status: 'reconnecting', retry: true, reason: `UNKNOWN_${String(code)}` }
  }
  switch (code) {
    case 4404:
      return { status: 'offline', retry: false, reason: 'NOT_LIVE' }
    case 4005:
      return { status: 'ended', retry: false, reason: 'STREAM_END' }
    case 1000:
      return { status: 'disconnected', retry: false, reason: 'NORMAL' }
    case 4400:
      return { status: 'disconnected', retry: false, reason: 'INVALID_OPTIONS' }
    default:
      break
  }
  if (SUSPENDED_CODES.has(code)) {
    return { status: 'suspended-risk', retry: false, reason: CLOSE_MEANINGS[code] }
  }
  // 4502 (a vendor-side sweep) is named in the table but is not in either list above: it is a
  // restart on their side, so it is retried under its own name instead of as an unknown code.
  if (RETRY_CODES.has(code) || CLOSE_MEANINGS[code] !== undefined) {
    return { status: 'reconnecting', retry: true, reason: CLOSE_MEANINGS[code] }
  }
  return { status: 'reconnecting', retry: true, reason: `UNKNOWN_${code}` }
}

/**
 * How long the caller waits before attempt `attempt` (1, 2, 3…). `null` means "do not ask again":
 * that is the cap, and it is what keeps a permanent failure from becoming an endless loop. The
 * default `random` sits exactly in the middle of the jitter, so tests read the nominal values.
 */
function backoffDelay(attempt, { base = BASE_DELAY, cap = MAX_DELAY, factor = DELAY_FACTOR, random = () => 0.5 } = {}) {
  if (!Number.isInteger(attempt) || attempt < 1 || attempt > MAX_ATTEMPTS) return null

  const nominal = Math.min(base * factor ** (attempt - 1), cap)
  const draw = typeof random === 'function' ? random() : 0.5
  const jitter = 1 + (Math.min(Math.max(draw, 0), 1) - 0.5) * 2 * JITTER
  return Math.max(0, Math.min(cap, Math.round(nominal * jitter)))
}

/**
 * One reading of one live. It holds the state the operator sees and the counters the persistence
 * path writes; everything outside — the clock, the jitter, the cap — is injected so the session
 * is reproducible in a test and never reaches for a timer of its own.
 */
function createIngestor({ now = Date.now, maxAttempts = MAX_ATTEMPTS, random = () => 0.5 } = {}) {
  const counts = { ...COUNTERS }

  // An ingestor that has not read a handshake yet has no live: `offline` is the reading that says
  // "there is nothing to watch", and it is the only one that is true before the socket says more.
  let status = 'offline'
  let roomId = null
  let startedAt = null
  let endedAt = null
  let endReason = null
  let lastEventAt = null
  let failure = null
  let attempts = 0
  // A session that ended — finished, not live, refused, given up on or stopped — stays ended.
  // A later frame cannot reopen it, which is what makes the visible state trustworthy.
  let terminal = false

  function counted(value) {
    if (value.kind === 'comment') {
      counts.comments += 1
      return
    }
    if (value.kind !== 'event') return
    const counter = COUNTER_FOR_TYPE[value.event.type]
    if (counter !== undefined) {
      counts[counter] += 1
      return
    }
    // A share is a `social` event whose action chose it; a follow under the same type is not one.
    if (value.event.type === 'social' && value.event.payload?.data?.action === 'share') {
      counts.shares += 1
    }
  }

  function close(at, nextStatus, reason, nextFailure) {
    terminal = true
    status = nextStatus
    endedAt = at
    endReason = reason
    if (nextFailure !== undefined) failure = nextFailure
  }

  /** Reads one frame. Returns what it became, or `null` when nothing was recorded from it. */
  function receive(raw, { receivedAt = now() } = {}) {
    const value = normalizeFrame(raw, { receivedAt })
    if (value.kind === 'ignored') return null

    // The frame was read, so the reading is alive: this is what tells "no comments" apart from
    // "the socket went quiet".
    lastEventAt = receivedAt

    if (value.kind === 'handshake') {
      if (!terminal && status !== 'connected') {
        status = 'connected'
        roomId = value.roomId
        // The vendor's own connect time is the honest start of the reading; without it, the
        // arrival of the handshake is.
        startedAt = value.connectedAt ?? receivedAt
      }
      return value
    }

    counted(value)
    return value
  }

  /** What a close of `code` means for this session, and whether the caller should try again. */
  function closed(code, message = '') {
    const reason = classifyClose(code)
    const at = now()

    // Already over: repeat the disposition instead of waiting for a delay nobody will serve.
    if (terminal) {
      return { status, reason: endReason ?? reason.reason, retry: false, attempts, delayMs: null }
    }

    attempts += 1
    const record = {
      reason: reason.reason,
      code,
      at,
      attempts,
    }
    if (typeof message === 'string' && message !== '') record.message = message

    // "Not live" and "the live finished" are answers about the channel, not failures of ours:
    // the session ends and says which of the two it was, never as "we could not read".
    if (reason.status === 'offline' || reason.status === 'ended') {
      close(at, reason.status, reason.reason)
      return { status: reason.status, reason: reason.reason, retry: false, attempts, delayMs: null }
    }

    // The socket is not coming back: a refusal (suspended-risk), a bad option, or the client's
    // own normal shutdown. A normal shutdown happens because we asked for it, so it is not a
    // failure; the rest are.
    if (reason.status === 'suspended-risk' || reason.status === 'disconnected') {
      const recorded = reason.reason === 'NORMAL' ? undefined : record
      close(at, reason.status, reason.reason, recorded)
      return { status: reason.status, reason: reason.reason, retry: false, attempts, delayMs: null }
    }

    // A drop nobody explained: retried while the budget lasts. The comparison is `>` and not `>=`
    // on purpose — with `>=` the fifth close would already end the session and `backoffDelay` would
    // hand out only four delays, leaving its fifth step dead code and the budget 15 seconds short.
    if (attempts > maxAttempts) {
      close(at, 'disconnected', reason.reason, record)
      return { status: 'disconnected', reason: reason.reason, retry: false, attempts, delayMs: null }
    }

    status = 'reconnecting'
    return {
      status: 'reconnecting',
      reason: reason.reason,
      retry: true,
      attempts,
      delayMs: backoffDelay(attempts, { random }),
    }
  }

  /** The operator stopped the reading. Nobody failed, so no failure is recorded. */
  function stopped() {
    if (!terminal) close(now(), 'disconnected', CLOSE_MEANINGS[1000])
    return state()
  }

  /** What the panel shows. Absent values are omitted rather than set to `undefined`. */
  function state() {
    const value = { status }
    if (roomId !== null) value.roomId = roomId
    if (startedAt !== null) value.startedAt = startedAt
    if (endedAt !== null) value.endedAt = endedAt
    if (endReason !== null) value.endReason = endReason
    if (lastEventAt !== null) value.lastEventAt = lastEventAt
    if (failure !== null) value.failure = { ...failure }
    value.attempts = attempts
    return value
  }

  function stats() {
    return { ...counts }
  }

  return { receive, closed, stopped, state, stats }
}

module.exports = {
  CLOSE_MEANINGS,
  MAX_ATTEMPTS,
  normalizeUser,
  normalizeFrame,
  classifyClose,
  backoffDelay,
  createIngestor,
}