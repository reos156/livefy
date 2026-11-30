'use node'

import { makeFunctionReference } from 'convex/server'
import { v } from 'convex/values'
import { internalAction, type ActionCtx } from './_generated/server'
import type { Id } from './_generated/dataModel'
import { createIngestor, type FrameTime, type NormalizedComment, type NormalizedEvent } from './lib/liveIngest'
import { resolveLiveRoom } from './lib/tiktools'
import type { LiveConnectionState } from './lib/liveConnection'

// T4b (issue #45, R3.1): the producer. It opens the vendor's WebSocket, hands every frame to the
// proven pure module, buffers what that module normalized and writes it through the internal
// mutations in `liveIngestWrites.ts`. It is the only place the deployment key is read, and the key
// never leaves this file: it goes into the vendor URL and into nothing else — no log, no argument,
// no stored row, no error message (S7).
//
// It is `"use node"` because the socket lives there: Node 24 ships a global `WebSocket`, so the
// reading needs no dependency. Note what the runtime does to a long socket: a Convex action is
// killed at ten minutes and nothing after the kill runs, so the session is a bounded window that
// reschedules its own continuation instead of pretending it can stay open.
//
// Cross-function calls use explicit references: `_generated/api.d.ts` only gains these modules on a
// codegen/deploy run, and this change must not deploy. The same pattern `lives.ts` already uses.

const WINDOW_SECONDS = 240
// The documented hard ceiling for one socket, and the ceiling the runtime imposes on the whole
// action. The window is the smaller of the two, kept a margin away from the ten-minute kill so the
// final flush and the reschedule happen while the action is still alive.
const MAX_WINDOW_SECONDS = 300
const ACTION_LIMIT_SECONDS = 600
const ACTION_MARGIN_SECONDS = 60

// What makes a batch: a hundred items, or ten seconds, whichever comes first. The buffer is never
// lost to a flush that has not been awaited, so the write path is one serialized chain.
const MAX_BUFFERED = 100
const FLUSH_EVERY_MS = 10_000

const VENDOR_SOCKET_URL = 'wss://api.tik.tools'
// The vendor's own terminal code for a finished stream, used when `streamEnd` announces it.
const STREAM_END_CODE = 4005
// The live-room question needs a transport; `fetch` is what the deployment provides, and the tests
// stub it the same way they stub the socket.
const liveTransport = (url: string, init: RequestInit) => globalThis.fetch(url, init)

type RunSessionArgs = {
  shopId: Id<'shops'>
  liveId: Id<'lives'>
  channelHandle: string
  windowSeconds?: number
}

// The normalized comment and event, with the times the database stores: the pure module keeps the
// time it was given (a string is a time too), and the boundary is where it becomes epoch ms.
type BatchComment = Omit<NormalizedComment, 'sentAt' | 'receivedAt'> & { sentAt: number; receivedAt: number }
type BatchEvent = Omit<NormalizedEvent, 'eventAt'> & { eventAt: number; receivedAt: number }

type IngestBatchArgs = {
  shopId: Id<'shops'>
  liveId: Id<'lives'>
  status: LiveConnectionState
  sequenceStart: number
  comments: BatchComment[]
  events: BatchEvent[]
  viewers?: { viewerCount: number; totalViewers?: number }
  lastEventAt?: number
  endedAt?: number
  endReason?: string
  failure?: { code: string; meaning: string; at: number }
}

type IngestBatchResult = {
  insertedComments: number
  duplicateComments: number
  insertedEvents: number
  nextSequence: number
}

// The fields only the caller's final flush supplies: the end of the transmission and how it read.
// They are copied over the batch and never replace its comments, its events or its status, so a
// batch cannot end up carrying two contradictory accounts of the same window.
type FinalFields = Pick<IngestBatchArgs, 'viewers' | 'endedAt' | 'endReason' | 'failure'>

// The two halves the producer needs from the writer, and its own name for the continuation it
// schedules. All three are internal: a client can neither open a session nor write a batch.
const ingestBatchRef = makeFunctionReference<'mutation', IngestBatchArgs, IngestBatchResult>('liveIngestWrites:ingestBatch')
const recordFailureRef = makeFunctionReference<
  'mutation',
  { liveId: Id<'lives'>; status: LiveConnectionState; code: string; meaning: string; at: number },
  null
>('liveIngestWrites:recordFailure')
const runSessionRef = makeFunctionReference<'action', RunSessionArgs, null>('liveProducer:runSession')
// Asked before every continuation: a window that was already scheduled must not outlive the stop
// that ended the reading, or switching the reading off would be impossible.
const isReadingRef = makeFunctionReference<'query', { liveId: Id<'lives'> }, boolean>('liveIngestWrites:isReading')

// The vendor socket, as far as this file uses it: three methods and no more. The global provides
// them; a fake in the tests provides them too, which is what keeps the suite offline.
type SocketEvent = { data?: unknown; code?: number; reason?: string }
type VendorSocket = {
  addEventListener: (type: string, listener: (event: SocketEvent) => void) => void
  close: () => void
}
type SocketConstructor = new (url: string) => VendorSocket

type Exit = { kind: 'window' } | { kind: 'close'; code: number; message: string }

/** A time the pure module reported, as the epoch milliseconds the database stores. */
function epoch(value: FrameTime, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string') {
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return fallback
}

/**
 * How long this window may stay open. A caller can shorten it — the tests do — but never past the
 * ceiling, and the ceiling itself already respects the runtime's own limit minus a margin.
 */
function windowMilliseconds(windowSeconds?: number): number {
  const ceiling = Math.min(MAX_WINDOW_SECONDS, ACTION_LIMIT_SECONDS - ACTION_MARGIN_SECONDS)
  const requested =
    typeof windowSeconds === 'number' && Number.isFinite(windowSeconds) && windowSeconds > 0 ? windowSeconds : WINDOW_SECONDS
  return Math.min(requested, ceiling) * 1000
}

/** The runtime's global socket, or `null` when this runtime has none. */
function socketConstructor(): SocketConstructor | null {
  const candidate = (globalThis as { WebSocket?: unknown }).WebSocket
  return typeof candidate === 'function' ? (candidate as SocketConstructor) : null
}

/**
 * The vendor's documented URL (https://tik.tools/docs, read 2026-11-30): the channel as
 * `uniqueId` and the deployment key as `apiKey`. Both are encoded, because a handle is
 * user-chosen and a query string is not a place to trust one.
 */
function socketUrl(key: string, channelHandle: string): string {
  return `${VENDOR_SOCKET_URL}?uniqueId=${encodeURIComponent(channelHandle)}&apiKey=${encodeURIComponent(key)}`
}

/**
 * Remove the deployment key from any text on its way to a stored row. The key travels inside the
 * socket URL, so a vendor that echoed the URL back in a close reason would put it in `failure`
 * (S7). No other text in this file can contain it: the key is never an argument, a log line or a
 * message of our own.
 */
function scrubKey(text: string, key: string): string {
  return key === '' ? text : text.split(key).join('<redacted-api-key>')
}

/** The arguments the next window receives: the same transmission, continuing where this one stopped. */
function sameArguments(args: RunSessionArgs): RunSessionArgs {
  return {
    shopId: args.shopId,
    liveId: args.liveId,
    channelHandle: args.channelHandle,
    ...(args.windowSeconds === undefined ? {} : { windowSeconds: args.windowSeconds }),
  }
}

function toComment(comment: NormalizedComment, receivedAt: number): BatchComment {
  return { ...comment, sentAt: epoch(comment.sentAt, receivedAt), receivedAt: epoch(comment.receivedAt, receivedAt) }
}

function toEvent(event: NormalizedEvent, receivedAt: number): BatchEvent {
  // The normalizer keeps the wire envelope and the vendor's time; the receive time is the
  // producer's, because it is the only clock that knows when the frame reached this process.
  return { ...event, eventAt: epoch(event.eventAt, receivedAt), receivedAt }
}

/**
 * Why a read could not happen, recorded on the transmission (S5). The failure of a failure is
 * swallowed on purpose: an action that has already lost the database has nothing left to do but
 * end, and throwing here would only add a second, less informative error.
 */
async function recordFailure(
  ctx: ActionCtx,
  liveId: Id<'lives'>,
  status: LiveConnectionState,
  code: string,
  meaning: string,
  at = Date.now(),
): Promise<void> {
  try {
    await ctx.runMutation(recordFailureRef, { liveId, status, code, meaning, at })
  } catch {
    // Nothing to escalate to: the caller is an action about to return.
  }
}

/**
 * Whether the transmission is still meant to be read. A rejected query is read as "no": the
 * alternative is scheduling a continuation off an unknown state, which is how a stop gets lost.
 */
async function stillReading(ctx: ActionCtx, liveId: Id<'lives'>): Promise<boolean> {
  try {
    return await ctx.runQuery(isReadingRef, { liveId })
  } catch {
    return false
  }
}

/**
 * One batch, written once and — if the runtime rejected it — once more. A rejected `runMutation`
 * is normally transient, and a lost buffer is a hundred frames of a live that can no longer be
 * asked for. When both attempts fail the session ends saying so, because a silent loss would make
 * "there are no more comments" look like a quiet live (S5).
 */
async function writeBatch(ctx: ActionCtx, batch: IngestBatchArgs): Promise<IngestBatchResult | null> {
  try {
    return await ctx.runMutation(ingestBatchRef, batch)
  } catch {
    try {
      return await ctx.runMutation(ingestBatchRef, batch)
    } catch {
      await recordFailure(ctx, batch.liveId, 'disconnected', 'write-failed', 'the ingest batch was rejected twice')
      return null
    }
  }
}

/**
 * One window of one transmission: a socket, the frames it sends, and the batch that carries them.
 * When it ends — the window expired, or the socket closed — it either schedules the next window or
 * records the state it reached, and it never throws: the caller is an action with nothing to
 * catch.
 */
async function runWindow(ctx: ActionCtx, args: RunSessionArgs, key: string, Socket: SocketConstructor): Promise<void> {
  const ingestor = createIngestor()
  const nextArgs = sameArguments(args)

  // Where this window's events start. It is a floor, not a fact: a rescheduled window receives the
  // same arguments and cannot know the sequence the previous one ended on, so the writer continues
  // past what the transmission already holds.
  let sequenceStart = 0
  let comments: BatchComment[] = []
  let events: BatchEvent[] = []
  // Every write is awaited in order: a flush in flight and a flush from the timer would otherwise
  // reach the mutation in whichever order the event loop chose.
  let chain: Promise<void> = Promise.resolve()
  // Set when a batch could not be written twice: the session is over and says why.
  let broken = false
  let exitReason: Exit | null = null
  let settleDone: () => void = () => {}

  const settled = new Promise<void>(resolve => {
    settleDone = resolve
  })

  let socket: VendorSocket
  try {
    socket = new Socket(socketUrl(key, args.channelHandle))
  } catch {
    await recordFailure(ctx, args.liveId, 'disconnected', 'transport-error', 'the socket could not be opened')
    return
  }

  async function flush(status: LiveConnectionState, extra: Partial<FinalFields> = {}): Promise<boolean> {
    if (broken) return false
    const sentComments = comments
    const sentEvents = events
    comments = []
    events = []
    const state = ingestor.state()
    const batch: IngestBatchArgs = {
      shopId: args.shopId,
      liveId: args.liveId,
      status,
      sequenceStart,
      comments: sentComments,
      events: sentEvents,
      ...(state.lastEventAt === undefined ? {} : { lastEventAt: epoch(state.lastEventAt, Date.now()) }),
      ...extra,
    }
    const result = await writeBatch(ctx, batch)
    if (result === null) {
      broken = true
      return false
    }
    sequenceStart = result.nextSequence
    return true
  }

  function due(): Promise<void> {
    if (broken || exitReason !== null) return Promise.resolve()
    // An empty buffer has nothing to write, and a batch that only repeats the status is noise.
    if (comments.length === 0 && events.length === 0) return Promise.resolve()
    return flush(ingestor.state().status).then(() => undefined)
  }

  const flushTimer = setInterval(() => {
    chain = chain.then(due)
  }, FLUSH_EVERY_MS)
  const windowTimer = setTimeout(() => exit({ kind: 'window' }), windowMilliseconds(args.windowSeconds))

  socket.addEventListener('message', event => {
    if (exitReason !== null || broken) return
    const receivedAt = Date.now()
    // The frame goes through the module that is proven over the real capture: this action never
    // decides what a frame means, it only carries the answer to the writer (S2).
    const value = ingestor.receive(event.data, { receivedAt })
    if (value === null) return
    if (value.kind === 'comment') comments.push(toComment(value.comment, receivedAt))
    else if (value.kind === 'event') events.push(toEvent(value.event, receivedAt))
    // The vendor announces the end before it closes (v3.2): waiting for the socket to say it too
    // means reading a room that is already over, and sometimes the close never comes in time.
    if (value.kind === 'event' && value.event.type === 'streamEnd') {
      exit({ kind: 'close', code: STREAM_END_CODE, message: 'stream end' })
      return
    }
    if (comments.length + events.length >= MAX_BUFFERED) chain = chain.then(due)
  })

  socket.addEventListener('error', () => exit({ kind: 'close', code: 1006, message: 'transport error' }))
  socket.addEventListener('close', event =>
    exit({ kind: 'close', code: event.code ?? 1006, message: scrubKey(event.reason ?? '', key) }),
  )

  function exit(reason: Exit): void {
    // The first answer wins: a socket we closed ourselves also reports a close, and the window
    // that closed it is the honest account of why the reading stopped here.
    if (exitReason !== null) return
    exitReason = reason
    void settle(reason)
  }

  function closeSocket(): void {
    try {
      socket.close()
    } catch {
      // The socket is already gone; there is nothing to close and nothing to report.
    }
  }

  async function settle(reason: Exit): Promise<void> {
    clearInterval(flushTimer)
    clearTimeout(windowTimer)
    try {
      await chain
      if (broken) return

      if (reason.kind === 'window') {
        // The window ended on purpose and the transmission continues: nobody failed, so this is
        // not an end and not a failure, and the next window is scheduled immediately.
        ingestor.stopped()
        closeSocket()
        if (!(await flush('reconnecting'))) return
        // Nobody failed, but somebody may have stopped: the next window is scheduled only while
        // the transmission still says it is being read.
        if (!(await stillReading(ctx, args.liveId))) return
        // And the room has to still be on the air. A socket can go quiet after the stream ends
        // without ever sending the terminal close, and the chain would then open a window after
        // window against a room nobody is broadcasting. One request per window is what stops the
        // reading when the live stops.
        const room = await resolveLiveRoom({ key, handle: args.channelHandle, fetchImpl: liveTransport })
        if (room.state !== 'live') {
          await flush('ended', { endedAt: Date.now(), endReason: 'STREAM_END' })
          return
        }
        await ctx.scheduler.runAfter(0, runSessionRef, nextArgs)
        return
      }

      const outcome = ingestor.closed(reason.code, reason.message)
      if (outcome.retry) {
        // A drop nobody explained: the transmission stays visibly retrying and the next attempt
        // waits the backoff the pure module chose, which is also what bounds the loop (S6).
        if (!(await flush('reconnecting'))) return
        if (outcome.delayMs !== null && (await stillReading(ctx, args.liveId))) {
          await ctx.scheduler.runAfter(outcome.delayMs, runSessionRef, nextArgs)
        }
        return
      }

      const state = ingestor.state()
      const flushed = await flush(state.status, {
        ...(state.endedAt === undefined ? {} : { endedAt: epoch(state.endedAt, Date.now()) }),
        ...(state.endReason === undefined ? {} : { endReason: state.endReason }),
      })
      if (!flushed) return

      // "Not live" and "the live finished" have no failure to record: they are answers about the
      // channel. A refusal or a bad option does, and it is the reading that needs a person (S5).
      if (state.failure !== undefined) {
        await recordFailure(
          ctx,
          args.liveId,
          state.status,
          `close-${String(state.failure.code)}`,
          state.failure.reason,
          epoch(state.failure.at, Date.now()),
        )
      }
    } finally {
      settleDone()
    }
  }

  await settled
}

/**
 * Read one live by WebSocket until the window ends, writing what was said as it arrives.
 *
 * The key is the only reason this can refuse before opening a socket: an unset key is a
 * deployment that cannot read at all, and it must be visible as that rather than as an empty live
 * (S5, S7).
 */
export const runSession = internalAction({
  args: {
    shopId: v.id('shops'),
    liveId: v.id('lives'),
    channelHandle: v.string(),
    windowSeconds: v.optional(v.number()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const key = process.env.TIKTOOLS_API_KEY
    if (key === undefined || key.trim() === '') {
      await recordFailure(
        ctx,
        args.liveId,
        'suspended-risk',
        'not-configured',
        'TIKTOOLS_API_KEY is not set on this deployment',
      )
      return null
    }

    const Socket = socketConstructor()
    if (Socket === null) {
      await recordFailure(ctx, args.liveId, 'suspended-risk', 'no-websocket', 'this runtime has no global WebSocket')
      return null
    }

    await runWindow(ctx, args, key, Socket)
    return null
  },
})