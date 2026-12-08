// Pure half of T4b (issue #45, R3.1): what the vendor socket sends, turned into Livefy data. It
// opens no socket, schedules no timer, reads no file and talks to no database, so every answer it
// can give is covered by a deterministic test over the versioned fixture — no network, no key
// (S10). The caller schedules reconnects; this module only decides how long to wait.
//
// It lives in `convex/` and not under `electron/` because the producer is a Convex action, and
// Convex bundles only what is inside this directory: a CommonJS file elsewhere is not importable
// from the main-process reader, so the proven logic moved here unchanged in behaviour.
//
// The four readings S5 keeps apart live here and nowhere else:
//   `offline`        the channel has no live running (4404)              -> nothing to read
//   `ended`          the live finished while we watched (4005)           -> nothing left to read
//   `suspended-risk` TikTok refuses us (auth, permission, too many)      -> we could not read
//   `reconnecting`   a drop nobody explained; it is retried, with a cap  -> we are still trying
// "There are no comments" is none of them: it is a `connected` session whose counter is zero.

import type { LiveConnectionState } from './liveConnection'
import type { LiveUser } from './liveUser'

// The vendor's own close codes, read from https://tik.tools/docs on 2026-11-30. A code this table
// does not name is still a code: it is retried under `UNKNOWN_<code>` rather than guessed at.
export const CLOSE_MEANINGS: Readonly<Record<number, string>> = Object.freeze({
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
export const MAX_ATTEMPTS = 5
const BASE_DELAY = 1000
const MAX_DELAY = 30000
const DELAY_FACTOR = 2
const JITTER = 0.2

/**
 * A time the vendor or the caller supplied. The wire states epoch milliseconds; the fixtures and
 * the tests also carry ISO strings, and a frame that states none falls back to the receive time.
 * Coercing here would hide which of the two a row holds, so the caller converts at its boundary.
 */
export type FrameTime = number | string | null

export type NormalizedComment = {
  messageUuid: string
  tiktokMsgId?: string
  user: LiveUser
  text: string
  language?: string
  sentAt: FrameTime
  receivedAt: FrameTime
}

export type NormalizedEvent = {
  type: string
  user?: LiveUser
  tiktokMsgId?: string
  eventAt: FrameTime
  payload: unknown
}

export type NormalizedHandshake = {
  kind: 'handshake'
  roomId: string | null
  channelHandle: string | null
  connectedAt: string | null
}

export type NormalizedIgnored = { kind: 'ignored'; type: string | null; reason: string }
export type NormalizedCommentFrame = { kind: 'comment'; comment: NormalizedComment }
export type NormalizedEventFrame = { kind: 'event'; event: NormalizedEvent }

/** Everything one frame can become. The `kind` is what a caller branches on, never a guess. */
export type NormalizedFrame =
  | NormalizedHandshake
  | NormalizedIgnored
  | NormalizedCommentFrame
  | NormalizedEventFrame

/** The counters a session keeps, and the five numbers `liveRuntime.stats` stores (V4, issue #110). */
export type LiveCounters = {
  comments: number
  gifts: number
  likes: number
  members: number
  shares: number
}

export type EventCounter = Exclude<keyof LiveCounters, 'comments'>

export const EMPTY_COUNTERS: LiveCounters = Object.freeze({
  comments: 0,
  gifts: 0,
  likes: 0,
  members: 0,
  shares: 0,
})

// The event type each counter belongs to. `social` is counted only when its action is a share; a
// follow or a comment is not a share of the live.
const COUNTER_FOR_TYPE: Readonly<Record<string, EventCounter>> = Object.freeze({
  gift: 'gifts',
  like: 'likes',
  member: 'members',
})

/** A failure the session recorded, as the panel and the stored transmission read it. */
export type IngestFailure = {
  reason: string
  code: number
  at: FrameTime
  attempts: number
  message?: string
}

export type IngestorState = {
  status: LiveConnectionState
  roomId?: string
  startedAt?: FrameTime
  endedAt?: FrameTime
  endReason?: string
  lastEventAt?: FrameTime
  failure?: IngestFailure
  attempts: number
}

/** What a close of one code means, before any session state is taken into account. */
export type CloseMeaning = {
  status: LiveConnectionState
  retry: boolean
  reason: string
}

/** What the caller should do about a close, and how long to wait when it should try again. */
export type CloseOutcome = {
  status: LiveConnectionState
  reason: string
  retry: boolean
  attempts: number
  delayMs: number | null
}

export type BackoffOptions = {
  base?: number
  cap?: number
  factor?: number
  random?: () => number
}

export type IngestorOptions = {
  now?: () => FrameTime
  maxAttempts?: number
  random?: () => number
}

export type ReceiveOptions = { receivedAt?: FrameTime }

export type Ingestor = {
  receive: (raw: unknown, options?: ReceiveOptions) => NormalizedFrame | null
  closed: (code: number, message?: string) => CloseOutcome
  stopped: () => IngestorState
  state: () => IngestorState
  stats: () => LiveCounters
}

type LooseRecord = Record<string, unknown>

function isObject(value: unknown): value is LooseRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// A string the vendor actually said something with. An empty or blank one is never a value:
// an empty handle is not a handle and an empty message id is not an identity.
function spoken(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null
}

// The ids arrive as strings today and as numbers in other builds of the vendor's client, so both
// count as usable; `String()` is what the contract exposes.
function usableId(value: unknown): boolean {
  if (typeof value === 'string') return value.trim() !== ''
  return typeof value === 'number' && Number.isFinite(value)
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function timeOf(data: LooseRecord, receivedAt: FrameTime): FrameTime {
  // `??` and not `||`: a zero timestamp is a timestamp, unlikely as it is.
  return (data.createTime as FrameTime | undefined) ?? (data.timestamp as FrameTime | undefined) ?? receivedAt
}

function ignored(type: string | null, reason: string): NormalizedIgnored {
  return { kind: 'ignored', type, reason }
}

/**
 * The person behind an event, under one shape and one name (S12). A user without a usable id and
 * handle is not a person this module can name, and a frame that carries one is not a comment.
 * Optional fields are omitted, never present as `undefined`: the object is stored as it is.
 */
export function normalizeUser(user: unknown): LiveUser | null {
  if (!isObject(user)) return null
  if (!usableId(user.id) || !usableId(user.uniqueId)) return null

  const value: LiveUser = {
    userId: String(user.id),
    handle: String(user.uniqueId),
    nickname: String(user.nickname ?? ''),
    isAnonymous: user.isAnonymous === true || enigmaMask(user) === true,
  }

  // `avatarUrl` is the name the socket uses and `profilePictureUrl` the name the docs use; the
  // capture carries both, and a build that carries only one of them is the same avatar.
  const avatarUrl = spoken(user.avatarUrl) ?? spoken(user.profilePictureUrl)
  if (avatarUrl !== null) value.avatarUrl = avatarUrl

  const secUid = spoken(user.secUid)
  if (secUid !== null) value.secUid = secUid

  // `payGrade` is the vendor's other name for the same number.
  const level = finiteNumber(user.level) ?? finiteNumber(user.payGrade)
  if (level !== null) value.level = level

  // The viewer's follow relation with the host: an undocumented number the vendor sends on the
  // user object, recorded as it arrived. `finiteNumber` and not a truthiness test, because a zero
  // is a value the vendor really sends and "0" must never be confused with "not recorded".
  const followStatus = finiteNumber(user.followStatus)
  if (followStatus !== null) value.followStatus = followStatus

  return value
}

// A masked viewer is anonymous by the vendor's rule, and the flag arrives on the user or on
// `enigmaInfo`; either one is enough.
function enigmaMask(user: LooseRecord): unknown {
  const enigma = user.enigmaInfo
  return isObject(enigma) ? enigma.isEnigmaMaskOn : undefined
}

function handshake(frame: LooseRecord): NormalizedHandshake {
  return {
    kind: 'handshake',
    roomId: spoken(frame.roomId) ?? (frame.roomId == null ? null : String(frame.roomId)),
    channelHandle: spoken(frame.uniqueId),
    connectedAt: spoken(frame.connectedAt),
  }
}

function comment(data: LooseRecord, receivedAt: FrameTime): NormalizedFrame {
  // The client's own uuid is the identity to store; the wire id is the fallback for a build that
  // omits it, and a chat with neither cannot be deduplicated later, so it is not a comment.
  const wireId = data.msgId == null ? null : spoken(String(data.msgId))
  const messageUuid = spoken(data.messageUuid) ?? wireId
  if (messageUuid === null) return ignored('chat', 'no-message-id')

  // An empty comment is still a comment: the vendor sent it. The text has to be a string, and a
  // chat whose user cannot be named is not one this product can show or attribute.
  if (typeof data.comment !== 'string') return ignored('chat', 'unparsed')
  const user = normalizeUser(data.user)
  if (user === null) return ignored('chat', 'unparsed')

  const message: NormalizedComment = { messageUuid, user, text: data.comment, sentAt: timeOf(data, receivedAt), receivedAt }
  // The wire id is kept as it arrived: it is what the vendor recognises when a delivery has to be
  // traced back, and it is absent only when the frame carried none.
  if (data.msgId != null) message.tiktokMsgId = String(data.msgId)
  const language = spoken(data.language)
  if (language !== null) message.language = language

  return { kind: 'comment', comment: message }
}

function event(frame: LooseRecord, data: LooseRecord, type: string, receivedAt: FrameTime): NormalizedEventFrame {
  const value: NormalizedEvent = { type, eventAt: timeOf(data, receivedAt), payload: frame }
  const user = normalizeUser(data.user)
  if (user !== null) value.user = user
  if (data.msgId != null) value.tiktokMsgId = String(data.msgId)
  return { kind: 'event', event: value }
}

/**
 * Reads one frame off the wire. `raw` is a JSON string or an already-parsed object, and no input
 * of any shape makes this throw: every refusal is an `ignored` value with the reason.
 */
export function normalizeFrame(raw: unknown, { receivedAt = null }: ReceiveOptions = {}): NormalizedFrame {
  let frame: unknown = raw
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

/** The counter an event belongs to, under the definition the ingestor and the writer share. */
export function counterFor(event: { type: string; payload?: unknown }): EventCounter | null {
  const direct = COUNTER_FOR_TYPE[event.type]
  if (direct !== undefined) return direct
  // A share is a `social` event whose action chose it; a follow under the same type is not one.
  if (event.type === 'social' && payloadAction(event.payload) === 'share') return 'shares'
  return null
}

function payloadAction(payload: unknown): unknown {
  if (!isObject(payload) || !isObject(payload.data)) return undefined
  return payload.data.action
}

/**
 * What a close means. It never answers `connected`: an open socket is not a close reading, and
 * conflating the two is how "no comments" used to look like a failure.
 */
export function classifyClose(code: unknown): CloseMeaning {
  const reason = typeof code === 'number' ? CLOSE_MEANINGS[code] : undefined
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
    return { status: 'suspended-risk', retry: false, reason: reason ?? `UNKNOWN_${code}` }
  }
  if (RETRY_CODES.has(code)) {
    return { status: 'reconnecting', retry: true, reason: reason ?? `UNKNOWN_${code}` }
  }
  // 4502 (a vendor-side sweep) is named in the table but is in neither list above: it is a
  // restart on their side, so it is retried under its own name instead of as an unknown code.
  if (reason !== undefined) {
    return { status: 'reconnecting', retry: true, reason }
  }
  return { status: 'reconnecting', retry: true, reason: `UNKNOWN_${code}` }
}

/**
 * How long the caller waits before attempt `attempt` (1, 2, 3…). `null` means "do not ask again":
 * that is the cap, and it is what keeps a permanent failure from becoming an endless loop. The
 * default `random` sits exactly in the middle of the jitter, so tests read the nominal values.
 */
export function backoffDelay(
  attempt: number,
  { base = BASE_DELAY, cap = MAX_DELAY, factor = DELAY_FACTOR, random = () => 0.5 }: BackoffOptions = {},
): number | null {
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
export function createIngestor({ now = Date.now, maxAttempts = MAX_ATTEMPTS, random = () => 0.5 }: IngestorOptions = {}): Ingestor {
  const counts: LiveCounters = { ...EMPTY_COUNTERS }

  // An ingestor that has not read a handshake yet has no live: `offline` is the reading that says
  // "there is nothing to watch", and it is the only one that is true before the socket says more.
  let status: LiveConnectionState = 'offline'
  let roomId: string | null = null
  let startedAt: FrameTime = null
  let endedAt: FrameTime = null
  let endReason: string | null = null
  let lastEventAt: FrameTime = null
  let failure: IngestFailure | null = null
  let attempts = 0
  // A session that ended — finished, not live, refused, given up on or stopped — stays ended.
  // A later frame cannot reopen it, which is what makes the visible state trustworthy.
  let terminal = false

  function counted(value: NormalizedFrame): void {
    if (value.kind === 'comment') {
      counts.comments += 1
      return
    }
    if (value.kind !== 'event') return
    const counter = counterFor(value.event)
    if (counter !== null) counts[counter] += 1
  }

  function close(at: FrameTime, nextStatus: LiveConnectionState, reason: string, nextFailure?: IngestFailure): void {
    terminal = true
    status = nextStatus
    endedAt = at
    endReason = reason
    if (nextFailure !== undefined) failure = nextFailure
  }

  /** Reads one frame. Returns what it became, or `null` when nothing was recorded from it. */
  function receive(raw: unknown, { receivedAt = now() }: ReceiveOptions = {}): NormalizedFrame | null {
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
  function closed(code: number, message = ''): CloseOutcome {
    const reason = classifyClose(code)
    const at = now()

    // Already over: repeat the disposition instead of waiting for a delay nobody will serve.
    if (terminal) {
      return { status, reason: endReason ?? reason.reason, retry: false, attempts, delayMs: null }
    }

    attempts += 1
    const record: IngestFailure = { reason: reason.reason, code, at, attempts }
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
  function stopped(): IngestorState {
    if (!terminal) close(now(), 'disconnected', CLOSE_MEANINGS[1000])
    return state()
  }

  /** What the panel shows. Absent values are omitted rather than set to `undefined`. */
  function state(): IngestorState {
    const value: IngestorState = { status, attempts }
    if (roomId !== null) value.roomId = roomId
    if (startedAt !== null) value.startedAt = startedAt
    if (endedAt !== null) value.endedAt = endedAt
    if (endReason !== null) value.endReason = endReason
    if (lastEventAt !== null) value.lastEventAt = lastEventAt
    if (failure !== null) value.failure = { ...failure }
    return value
  }

  function stats(): LiveCounters {
    return { ...counts }
  }

  return { receive, closed, stopped, state, stats }
}