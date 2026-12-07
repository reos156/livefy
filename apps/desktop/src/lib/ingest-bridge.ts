// T6a (issue #60, S4): the renderer's half of the reading. Main owns the socket and the outbox;
// this module turns the batches it hands over into the two arrays the public writer validates and
// acknowledges them only once they reached the database.
//
// It is pure by construction: the transport, the three server calls, the clock and the status sink
// are all injected, so every rule below — write before ack, never ack a failed write, replay the
// outbox before new batches, attach the live before writing anything — is covered by a
// deterministic test with no Electron, no socket and no deployment.
//
// The four guarantees the issue asks for live here:
//   one ingestor per session   a reconnect keeps counting, a new session starts clean
//   disk before notice         main writes the outbox first; the ack is what deletes, so a batch
//                              that failed to write stays on disk and is retried
//   nothing duplicated         a batch is written under its outbox ordinal and acknowledged
//                              `through` that number, which is also the floor that makes a retry
//                              of the same batch free
//   the token never travels    it goes from `mintTicket` to `transport.start` and nowhere else:
//                              no status, no reason, no log
//
// The end of a live is the one thing this side says to the server on its own: main reports that the
// vendor announced the end of the stream, and the transmission is closed once — never retried, so
// a failing close cannot keep a dead reading alive.
//
// R3.7 (issue #69) adds the other thing this side says on its own: a batch carrying `imDelete` frames
// ends with one `withdraw` for the whole list of ids, said after that batch was appended and
// acknowledged. A withdrawal that fails is reported and the batch is not re-sent: the comments are
// already stored, and the mark is what the next deletion or a replay can carry again.

import {
  createIngestor,
  normalizeFrame,
  type FrameTime,
  type IngestFailure,
  type Ingestor,
  type NormalizedComment,
  type NormalizedEvent,
} from '../../convex/lib/liveIngest'
import { projectEvent, type TimelineItem } from '../../convex/lib/liveTimeline'

// The IPC contract with the main process, as the bridge needs it. It is declared structurally and
// not imported from a preload module: the renderer only ever sees `window.livefyIngest`, and a
// browser build has none.
export type IngestTicket = { uniqueId: string; token: string; expiresAt: number }

export type IngestBatchEvent = {
  channel: 'batch'
  session: string
  n: number
  at: number
  frames: string[]
}

export type IngestStatusEvent = {
  channel: 'status'
  session: string
  state: string
  roomId?: string
  reason?: string
  /**
   * S8 (U1b, issue #104): the close code the vendor's socket reported, as it arrived. Main sends it
   * only when a close named one — the code of an error, of a refused ticket or of our own shutdown
   * is not a vendor close — and the token never travels here.
   */
  closeCode?: number
  buffered: number
}

export type IngestTicketEvent = { channel: 'ticket-needed'; session: string }

export type IngestEvent = IngestBatchEvent | IngestStatusEvent | IngestTicketEvent

/** One batch as the outbox holds it: raw frames, their ordinal and when it was sealed. */
export type PendingBatch = { n: number; at: number; frames: string[]; liveId?: string }

export type IngestTransport = {
  start(args: { uniqueId: string; token: string }): Promise<{ session: string }>
  attach(args: { session: string; liveId: string }): Promise<void>
  stop(args: { session: string }): Promise<void>
  pending(args: { session: string }): Promise<PendingBatch[]>
  ack(args: { session: string; through: number }): Promise<void>
  sessions(): Promise<{ session: string; liveId?: string; count: number }[]>
  onEvent(listener: (event: IngestEvent) => void): () => void
}

/**
 * A comment on its way to the database. The pure module keeps the time it was given (a string is a
 * time too); this boundary is where it becomes the epoch milliseconds `liveIngest:append` stores.
 * Same shape as the producer's, because it is the same validator on the other side.
 */
export type IngestComment = Omit<NormalizedComment, 'sentAt' | 'receivedAt'> & { sentAt: number; receivedAt: number }
export type IngestRecord = Omit<NormalizedEvent, 'eventAt'> & { eventAt: number; receivedAt: number }

/** The arguments of one `liveIngest:append`, in the shape `convex/liveIngestWrites.ts` validates. */
export type IngestWrite = { liveId: string; n: number; comments: IngestComment[]; events: IngestRecord[] }

/**
 * The states the panel can paint. The five in the middle are the main process's own readings; the
 * three around them belong to this side of the bridge. `ended` is the live the vendor finished: a
 * reading that stopped on purpose and for good, which is not the same as the `idle` a stop leaves.
 */
export type IngestState =
  | 'idle'
  | 'connecting'
  | 'reading'
  | 'reconnecting'
  | 'paused'
  | 'failed'
  | 'ended'
  | 'unsupported'

const KNOWN_STATES: readonly string[] = [
  'idle',
  'connecting',
  'reading',
  'reconnecting',
  'paused',
  'failed',
  'ended',
  'unsupported',
]

/**
 * The facts the ingestor knows about a reading and the rail needs (S4, issue #104). They come from
 * `state()` and `stats()` of the session's own ingestor, never from a guess: a fact the ingestor
 * does not hold is absent, so a consumer can tell "unknown" from "zero" and from "empty".
 */
export type IngestFacts = {
  /** When the reading started, as the vendor's handshake named it (epoch ms or its own string). */
  startedAt?: Exclude<FrameTime, null>
  /** When the reading ended, as the ingestor recorded it. */
  endedAt?: Exclude<FrameTime, null>
  /** The ingestor's own name for why it ended (`STREAM_END` for a vendor end). */
  endReason?: string
  /** The close the ingestor recorded as a failure. A free-form write error is not one of these. */
  failure?: IngestFailure
  /** How many comments this reading counted. Present for any session, zero included: it counted. */
  comments?: number
}

/** What the panel paints. `buffered` is how many batches are not yet acknowledged. */
export type IngestStatus = IngestFacts & {
  state: IngestState
  roomId?: string
  reason?: string
  buffered: number
  sending?: boolean
  /**
   * U2a-2 (issue #104): the session this bridge is working with, so the rail can ask main for that
   * live's local transcript (S10). It is never invented: it is the id main answered `start` with, or
   * the one `resume` adopted. Absent means the bridge owns no reading at all — a panel that has not
   * opened or adopted one — which is not the same as a session without facts.
   */
  session?: string
}

/**
 * One row of the rail as the bridge hands it over (S1, S2, issue #104): the projection the rail
 * draws, plus the stable key it merges and hides by. `item.id` is that same key — locally there is
 * no `sequence` to use as the stored row's id, and the doc calls the id the rail's key anyway.
 */
export type RailRow = { key: string; item: TimelineItem }

/**
 * One push to a subscribed consumer: the rows one written batch added (S1, S2) and every key the
 * platform has retracted in this session so far (S3). A row whose `key` is in `withdrawn` is hidden
 * and not drawn; the list is a snapshot, so the last one received is the whole truth.
 *
 * Rows are pushed in the order the batches are written, never polled, and a batch is never pushed
 * twice: the key is the identity, so a replayed batch adds nothing.
 */
export type RailUpdate = { rows: RailRow[]; withdrawn: string[] }

export type IngestBridgeOptions = {
  transport: IngestTransport
  open: (args: { roomId: string }) => Promise<string>
  append: (args: IngestWrite) => Promise<unknown>
  /**
   * Says the transmission is over, once main reports the vendor announced the end of the stream
   * (S1). It is separate from `append` because closing a live is not a write about its frames.
   */
  finish: (args: { liveId: string }) => Promise<unknown>
  /**
   * Marks the comments the platform withdrew (R3.7, issue #69). It is separate from `append` for the
   * same reason `finish` is, and for one more: the withdrawal is said only after the batch that
   * carried the `imDelete` was appended and acknowledged, so the comments it refers to already have
   * rows. It is required, because a bridge that cannot say a deletion leaves deleted content on
   * screen — the one thing this path exists to prevent.
   *
   * NOTE: the panel's construction site (`./ingest-client.ts`) does not wire it yet — that file is
   * outside this change's surfaces — so a deletion arriving today is stored as an event and not
   * marked. See the handoff note in the issue.
   */
  withdraw: (args: { liveId: string; deletedIds: string[] }) => Promise<unknown>
  mintTicket: () => Promise<IngestTicket>
  onStatus?: (status: IngestStatus) => void
  /** The clock the times of a batch are read against. Injected so a test is reproducible. */
  now?: () => number
}

/** One reading, as this side of the bridge remembers it. */
type Session = {
  /** One per session: a reconnect keeps counting and a new session starts clean. */
  ingestor: Ingestor
  liveId: string | null
  roomId: string | null
  state: IngestState
  reason: string | null
  /** Batches received and not yet acknowledged, in outbox order. */
  queued: IngestBatch[]
  /** The highest ordinal already written and acknowledged (`ack` is a watermark, not a list). */
  acked: number | null
  /** True while the live is being opened, so it is opened once. */
  attaching: boolean
  /** Serialises this session's writes: attach, replay, then every batch, one at a time. */
  chain: Promise<void>
  /**
   * S3: what the platform withdrew, and never cleared — the ack deletes the batch from the outbox
   * and must not take the retraction with it. It holds the ids the frames named, plus the rail key
   * of every comment they refer to (see `indexComment`), so a consumer hides a row by its own key.
   */
  withdrawn: Set<string>
  /** The rail key each comment of this session is drawn under, by its `messageUuid` and its wire id. */
  commentKeys: Map<string, string>
  /** S2: keys already handed to a consumer, so a batch written twice is one row, not two. */
  emitted: Set<string>
  /**
   * The batches this session already normalized, by outbox ordinal. A batch can be written from the
   * event that delivered it and again from the outbox after a restart (`flushPending`, a failed
   * write, an `ack` that did not land); reading the same frames twice would count the same comment
   * twice in the ingestor and project the same row twice. A batch is one piece of content however
   * many times it is written, so it is normalized once and the entry goes when it is acknowledged.
   */
  normalized: Map<number, IngestBatch>
}

type IngestBatch = { n: number; comments: IngestComment[]; events: IngestRecord[]; deletedIds: string[] }

export type IngestBridge = {
  start: () => Promise<void>
  stop: () => Promise<void>
  handle: (event: IngestEvent) => Promise<void>
  flushPending: (session: string) => Promise<void>
  resume: (session: string, liveId: string | null) => Promise<void>
  /**
   * S5: the rail's channel. The listener is pushed one `RailUpdate` per written batch, and the
   * returned function stops the delivery for that listener alone. Nothing is buffered for a
   * listener that arrives late: the rail builds its history from its own page, and only what is
   * written while it is subscribed is pushed at it.
   */
  subscribe: (listener: (update: RailUpdate) => void) => () => void
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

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
 * What happened, in the words the panel can show. Never the arguments of the call that failed: the
 * ticket is one of them, and it must not survive into a status, a log or an error message (S3).
 */
function reasonOf(error: unknown): string {
  if (error instanceof Error && error.message.trim() !== '') return error.message
  if (typeof error === 'string' && error.trim() !== '') return error
  return 'unknown'
}

function stateName(value: unknown): IngestState | null {
  return typeof value === 'string' && KNOWN_STATES.includes(value) ? (value as IngestState) : null
}

function toComment(comment: NormalizedComment, receivedAt: number): IngestComment {
  return { ...comment, sentAt: epoch(comment.sentAt, receivedAt), receivedAt: epoch(comment.receivedAt, receivedAt) }
}

function toRecord(event: NormalizedEvent, receivedAt: number): IngestRecord {
  return { ...event, eventAt: epoch(event.eventAt, receivedAt), receivedAt }
}

/**
 * One stored frame of the live's local transcript (S10, U3, issue #104): the raw frame exactly as
 * main kept it and the batch's own seal time, which is the clock a frame that names none falls back
 * to. Main never interprets a frame, so projecting one is this side's job.
 */
export type StoredFrame = { at: number; frame: unknown }

/**
 * S2 (issue #104): the stable key a comment is drawn under. The doc's identity for a comment is its
 * own id — the wire's `tiktokMsgId` when the frame carried one, the client's `messageUuid`
 * otherwise. It is never invented: a comment without either is not a comment `liveIngest` accepts.
 */
function commentKey(comment: IngestComment): string {
  return comment.tiktokMsgId ?? comment.messageUuid
}

/**
 * S2: the key an event row is drawn under. An event has no `messageUuid`, so it is its wire id or,
 * when the vendor sent none, the composite key the doc defines for exactly that case. The only
 * weak case the doc names is a like, which has neither: same user in the same millisecond is one
 * key, and the rail merges them into one row.
 */
function eventKey(event: IngestRecord): string {
  return event.tiktokMsgId ?? `${event.type}:${event.eventAt}:${event.user?.userId ?? '-'}`
}

/**
 * S1 + S2: one comment of the wire as the rail draws it. `id` is the key it merges and is hidden
 * by, and the two are the same string on purpose (see `RailRow`).
 */
function commentRow(comment: IngestComment): RailRow {
  const key = commentKey(comment)
  return {
    key,
    item: {
      kind: 'comment',
      id: key,
      at: comment.sentAt,
      user: comment.user,
      text: comment.text,
      ...(comment.language === undefined ? {} : { language: comment.language }),
    },
  }
}

/**
 * S1: one event of the wire as the rail draws it, or `null` when the projection does not draw that
 * type at all — a frame the rail cannot show is a frame it does not receive (S2's sibling rule: the
 * key is only built for a row that exists).
 */
function eventRow(event: IngestRecord): RailRow | null {
  const key = eventKey(event)
  const item = projectEvent({ id: key, type: event.type, payload: event.payload, eventAt: event.eventAt, user: event.user ?? null })
  return item === null ? null : { key, item }
}

/**
 * S3: remembers which row a comment is drawn as, under both ids a withdrawal can name. A withdrawal
 * that arrived before the comment it names (`imDelete` correlating with `messageUuid`, a key that is
 * the `tiktokMsgId`) marks the row as soon as the comment exists, so it is born hidden.
 */
function indexComment(session: Session, comment: IngestComment): void {
  const key = commentKey(comment)
  session.commentKeys.set(comment.messageUuid, key)
  if (comment.tiktokMsgId !== undefined) session.commentKeys.set(comment.tiktokMsgId, key)
  if (session.withdrawn.has(comment.messageUuid)) session.withdrawn.add(key)
  if (comment.tiktokMsgId !== undefined && session.withdrawn.has(comment.tiktokMsgId)) session.withdrawn.add(key)
}

/**
 * S4 (issue #104): what the session's own ingestor knows, taken from `state()` and `stats()`.
 * Absent stays absent — no zero for a time and no empty string for a reason — and the counter is
 * published for any session, because a reading that counted zero comments really counted zero.
 */
function factsOf(session: Session | undefined): IngestFacts {
  if (session === undefined) return {}
  const state = session.ingestor.state()
  const facts: IngestFacts = { comments: session.ingestor.stats().comments }
  if (state.startedAt !== undefined && state.startedAt !== null) facts.startedAt = state.startedAt
  if (state.endedAt !== undefined && state.endedAt !== null) facts.endedAt = state.endedAt
  if (state.endReason !== undefined) facts.endReason = state.endReason
  if (state.failure !== undefined) facts.failure = state.failure
  return facts
}

/**
 * S10/S11 (U3, issue #104): one page of the live's local transcript, projected onto the rail exactly
 * as the frames that arrive live are.
 *
 * This is the reading half of the same projection the writer does per batch — same `normalizeFrame`,
 * same `projectEvent`, same key rule — which is what lets a stored row and the row the socket just
 * pushed be recognised as one row (`railIdentity`, U2a-1) instead of two. A frame the projection
 * does not draw adds no row, and a frame that names no id adds none either: the transcript keeps
 * whatever the wire sent, and this is where it becomes a row or stops.
 *
 * The batch's seal time is the clock a frame that carries none falls back to, which is why the page
 * hands `at` along. Nothing here is deduplicated: a page is a page, and the merge that joins pages
 * is `mergeRail`.
 */
export function projectStoredFrames(frames: readonly StoredFrame[]): RailRow[] {
  const rows: RailRow[] = []
  for (const stored of frames) {
    const value = normalizeFrame(stored.frame, { receivedAt: stored.at })
    if (value.kind === 'comment') {
      rows.push(commentRow(toComment(value.comment, stored.at)))
      continue
    }
    if (value.kind !== 'event') continue
    const row = eventRow(toRecord(value.event, stored.at))
    if (row !== null) rows.push(row)
  }
  return rows
}

/**
 * The ids of the comments the platform withdrew, read from the `imDelete` frames of one batch
 * (R3.7, issue #69).
 *
 * The shape is documented, not captured: https://tik.tools/docs (read 2026-12-01) describes
 * `{ event: 'imDelete', data: { deletedMsgId, protoVersion: 3 } }`, with `deletedMsgId` the "TikTok
 * message id of the chat that was deleted" and `ChatEvent.messageUuid` the value it correlates back
 * to. No session so far produced a deletion, so there is no real frame of one: the first that
 * arrives has to be captured as a fixture and the constructed frame in the test replaced with it.
 *
 * `deletedMsgId` is documented as one string; a build that sends a list is the same fact, so both
 * are accepted. Anything else — a number, an object, an empty string — names no comment and is
 * ignored rather than guessed at. The id travels as it arrived and is not trimmed: the stored
 * `messageUuid` was not trimmed either, so the comparison is the one the wire made.
 */
function deletedIdsOf(events: readonly IngestRecord[]): string[] {
  const ids: string[] = []
  for (const event of events) {
    if (event.type !== 'imDelete') continue
    const payload = event.payload
    if (!isObject(payload) || !isObject(payload.data)) continue
    const said = payload.data.deletedMsgId
    for (const candidate of Array.isArray(said) ? said : [said]) {
      if (typeof candidate !== 'string' || candidate.trim() === '') continue
      ids.push(candidate)
    }
  }
  return ids
}

export function createIngestBridge({
  transport,
  open,
  append,
  finish,
  withdraw,
  mintTicket,
  onStatus,
  now = Date.now,
}: IngestBridgeOptions): IngestBridge {
  const sessions = new Map<string, Session>()
  // The consumers of the rail's channel (S5). A listener is pushed to, never polled from, and the
  // set is the whole of what "subscribed" means.
  const listeners = new Set<(update: RailUpdate) => void>()
  // The session `start` (or a new ticket) adopted. Everything outside it is either replaced or
  // forgotten, and an event for a forgotten session is ignored rather than resurrecting a reading.
  let current: string | null = null
  // What main last reported as unacknowledged on disk.
  let stored = 0
  // One append is in flight at a time (the chain serialises them), so one flag is enough.
  let sending = false
  let status: IngestStatus = { state: 'idle', buffered: 0 }

  function sessionOf(id: string): Session {
    const existing = sessions.get(id)
    if (existing !== undefined) return existing
    const created: Session = {
      ingestor: createIngestor({ now }),
      liveId: null,
      roomId: null,
      state: 'connecting',
      reason: null,
      queued: [],
      acked: null,
      attaching: false,
      chain: Promise.resolve(),
      withdrawn: new Set(),
      commentKeys: new Map(),
      emitted: new Set(),
      normalized: new Map(),
    }
    sessions.set(id, created)
    return created
  }

  /**
   * How many batches are not yet acknowledged. Main counts its own outbox; a batch this side is
   * still holding may not be in that count yet, so the larger of the two is the honest answer and
   * the two are never added, because the held batch is also one of the rows main already wrote.
   */
  function bufferedCount(): number {
    let held = 0
    for (const session of sessions.values()) held += session.queued.length
    return Math.max(held, stored)
  }

  /** The whole status, recomputed from the state, and handed to the panel. */
  function publish(override: { state?: IngestState; reason?: string } = {}): void {
    const session = current === null ? undefined : sessions.get(current)
    const next: IngestStatus = {
      ...factsOf(session),
      state: override.state ?? session?.state ?? status.state,
      buffered: bufferedCount(),
    }
    if (current !== null) next.session = current
    if (session?.roomId != null) next.roomId = session.roomId
    const reason = override.reason ?? session?.reason ?? null
    if (reason !== null) next.reason = reason
    if (sending) next.sending = true
    status = next
    onStatus?.({ ...next })
  }

  /**
   * Appends one piece of work to the session's chain. A rejection never reaches the caller: every
   * job reports its own failure through the status, and a broken job must not break the ones
   * behind it — the outbox holds the batch until one of them succeeds.
   */
  function enqueue(session: Session, work: () => Promise<void>): Promise<void> {
    const settled = session.chain.then(work, work).then(
      () => undefined,
      () => undefined,
    )
    session.chain = settled
    return settled
  }

  /** Keeps the queue in outbox order. Equal ordinals are not a thing (`n` is a primary key). */
  function hold(session: Session, batch: IngestBatch): void {
    const at = session.queued.findIndex(queued => queued.n > batch.n)
    if (at === -1) session.queued.push(batch)
    else session.queued.splice(at, 0, batch)
  }

  /** Turns the raw frames of one batch into what `liveIngest:append` takes. */
  function normalize(session: Session, n: number, frames: readonly string[]): IngestBatch {
    // The same ordinal is the same batch: it was read once, so it is normalized once (see
    // `Session.normalized`). This is what keeps a replay from counting its comments again.
    const cached = session.normalized.get(n)
    if (cached !== undefined) return cached
    const receivedAt = now()
    const comments: IngestComment[] = []
    const events: IngestRecord[] = []
    for (const frame of frames) {
      const value = session.ingestor.receive(frame, { receivedAt })
      if (value === null) continue
      if (value.kind === 'comment') comments.push(toComment(value.comment, receivedAt))
      else if (value.kind === 'event') events.push(toRecord(value.event, receivedAt))
    }
    // S3: the row each comment is drawn as is remembered here, before the batch is written, so a
    // withdrawal in a later batch (or one that already arrived) resolves to the row's own key.
    for (const comment of comments) indexComment(session, comment)
    // The deletions this batch announced travel with it, so the withdrawal is said once, after the
    // comments it refers to are stored — never before a batch it might belong to was written.
    const batch: IngestBatch = { n, comments, events, deletedIds: deletedIdsOf(events) }
    session.normalized.set(n, batch)
    return batch
  }

  /**
   * S1 + S2: one batch's rows, already projected and keyed. A type `projectEvent` does not draw
   * returns `null` and adds no row; a key this session already handed over is not handed over
   * again, which is what keeps a replayed batch from drawing its rows twice.
   */
  function rowsOf(session: Session, batch: IngestBatch): RailRow[] {
    const rows: RailRow[] = []
    const keep = (row: RailRow | null): void => {
      if (row === null || session.emitted.has(row.key)) return
      session.emitted.add(row.key)
      rows.push(row)
    }
    for (const comment of batch.comments) keep(commentRow(comment))
    for (const event of batch.events) keep(eventRow(event))
    return rows
  }

  /** S3: records the ids one batch withdrew; answers whether the set grew, so it can be published. */
  function retract(session: Session, ids: readonly string[]): boolean {
    let grew = false
    for (const id of ids) {
      const key = session.commentKeys.get(id) ?? id
      for (const value of new Set([id, key])) {
        if (session.withdrawn.has(value)) continue
        session.withdrawn.add(value)
        grew = true
      }
    }
    return grew
  }

  /** S5: pushes one update to every subscriber. Nothing is pushed when there is nothing to say. */
  function emit(session: Session, rows: readonly RailRow[], grew: boolean): void {
    if (listeners.size === 0 || (rows.length === 0 && !grew)) return
    const update: RailUpdate = { rows: [...rows], withdrawn: [...session.withdrawn] }
    for (const listener of [...listeners]) listener(update)
  }

  /**
   * Writes one batch and acknowledges it afterwards. A failure leaves it unacknowledged on purpose:
   * the outbox row is what makes the retry possible, and an ack there would delete the only copy of
   * a comment nobody received.
   */
  async function write(id: string, session: Session, batch: IngestBatch): Promise<boolean> {
    const liveId = session.liveId
    if (liveId === null) return false
    sending = true
    publish()
    try {
      await append({ liveId, n: batch.n, comments: batch.comments, events: batch.events })
    } catch (error) {
      session.state = 'failed'
      session.reason = reasonOf(error)
      return false
    } finally {
      sending = false
    }
    // A written batch is a working path, so a failure recorded before it stops being the state.
    if (session.state === 'failed') {
      session.state = 'reading'
      session.reason = null
    }
    // S3 + S1: the batch is stored, so its retractions are remembered — the `ack` below deletes the
    // outbox row and must not take them with it — and its rows are handed to the rail, in the order
    // the batches are written. This happens before the `ack` on purpose: a failure to acknowledge
    // is not a reason to hide a comment that is already in the database.
    const grew = retract(session, batch.deletedIds)
    emit(session, rowsOf(session, batch), grew)
    try {
      await transport.ack({ session: id, through: batch.n })
      session.acked = session.acked === null ? batch.n : Math.max(session.acked, batch.n)
      // Acknowledged is written: nothing can ask for this batch's frames again, so the normalized
      // copy is not kept for the rest of the live.
      session.normalized.delete(batch.n)
    } catch (error) {
      // The write happened; only the ack did not. The next replay writes the same batch again and
      // the writer de-duplicates it by message id, so this is a warning and not a lost comment.
      session.reason = reasonOf(error)
    }
    // R3.7 (issue #69): the withdrawal is said after the batch is stored and acknowledged, once for
    // the whole list. A failure here is reported and nothing else: the comments are already in the
    // database, so losing the batch over a mark that can be retried by the next deletion would cost
    // content to protect a timestamp.
    if (batch.deletedIds.length > 0) {
      try {
        await withdraw({ liveId, deletedIds: batch.deletedIds })
      } catch (error) {
        session.reason = reasonOf(error)
      }
    }
    return true
  }

  /** Already acknowledged: `ack` is a watermark, so everything up to it is written. */
  function written(session: Session, n: number): boolean {
    return session.acked !== null && n <= session.acked
  }

  /** Writes what the session holds, in order, stopping at the first failure to keep the order. */
  async function drain(id: string, session: Session): Promise<void> {
    while (session.liveId !== null && session.queued.length > 0) {
      const batch = session.queued[0]
      if (written(session, batch.n)) {
        session.queued.shift()
        session.normalized.delete(batch.n)
        continue
      }
      const done = await write(id, session, batch)
      publish()
      if (!done) return
      session.queued.shift()
    }
  }

  /** Writes everything main reports as pending, in ordinal order, acknowledging each in turn. */
  async function replay(id: string, session: Session): Promise<void> {
    let pending: PendingBatch[]
    try {
      pending = await transport.pending({ session: id })
    } catch (error) {
      session.reason = reasonOf(error)
      publish()
      return
    }
    const ordered = pending
      .filter(batch => typeof batch.n === 'number' && Number.isFinite(batch.n))
      .sort((left, right) => left.n - right.n)
    for (const batch of ordered) {
      if (written(session, batch.n)) continue
      const done = await write(id, session, normalize(session, batch.n, batch.frames ?? []))
      publish()
      if (!done) return
    }
  }

  /**
   * Opens the transmission the reading belongs to, attaches main to it and only then replays what
   * the outbox holds. Every batch that arrived before this point is written afterwards, which is
   * what keeps a comment from being appended to a live nobody named yet.
   */
  async function attach(id: string, session: Session): Promise<void> {
    const roomId = session.roomId
    if (roomId === null) return
    try {
      const liveId = await open({ roomId })
      session.liveId = liveId
      await transport.attach({ session: id, liveId })
    } catch (error) {
      session.state = 'failed'
      session.reason = reasonOf(error)
      // Opened once per room is the rule; a room that could not be opened is retried by the next
      // status main reports, or not at all if it never becomes a live.
      session.attaching = false
      publish()
      return
    }
    publish()
    await replay(id, session)
    await drain(id, session)
    publish()
  }

  /** Mints a ticket and asks main to read with it. The token is used and forgotten here. */
  async function begin(): Promise<string | null> {
    try {
      const ticket = await mintTicket()
      const { session } = await transport.start({ uniqueId: ticket.uniqueId, token: ticket.token })
      return session
    } catch (error) {
      publish({ state: 'failed', reason: reasonOf(error) })
      return null
    }
  }

  async function start(): Promise<void> {
    const previous = current
    const session = await begin()
    if (session === null) return
    current = session
    // One socket per live (S1): a session this start replaces is stopped and forgotten, never left
    // reading into the same transmission behind the new one.
    if (previous !== null && previous !== session) await release(previous)
    const state = sessionOf(session)
    state.state = 'connecting'
    state.reason = null
    state.attaching = false
    publish()
  }

  /** Forgets a session and asks main to cut whatever it is reading with it. */
  async function release(id: string): Promise<void> {
    sessions.delete(id)
    try {
      await transport.stop({ session: id })
    } catch (error) {
      publish({ state: 'failed', reason: reasonOf(error) })
    }
  }

  /**
   * Stops the current session and forgets it. Nothing is acknowledged: whatever main did not write
   * stays in the outbox for the next reading, which is the whole point of the disk being first.
   *
   * S7 (U1b, issue #104): the operator stopping the reading is itself an ending, and the ingestor is
   * the one that names it — `stopped()` closes with the `NORMAL` code and records no failure,
   * because nobody failed. It is asked *before* the session is forgotten, and the status is
   * published while that session is still the current one, so its facts (when it ended and why, and
   * what it counted) travel with the `idle` this side already published. The bridge's own state
   * vocabulary does not change: a stopped reading is still `idle`, not the `ended` a vendor finish
   * is, and a consumer tells the two apart — and tells «stopped» from «never existed» — by those
   * facts rather than by a state invented here.
   */
  async function stop(): Promise<void> {
    const session = current
    if (session === null) {
      publish({ state: 'idle' })
      return
    }
    sessions.get(session)?.ingestor.stopped()
    publish({ state: 'idle' })
    current = null
    await release(session)
  }

  /**
   * The live is over (S1, S4): main heard the vendor announce the end of the stream, so the
   * transmission is closed and the session stops reading with it.
   *
   * `finish` is attempted once. A close that fails is reported through the status and the session
   * stops anyway: retrying it in a loop would keep a dead reading alive, and the live on the other
   * side is over whether the write landed or not. A session the vendor ended before it named a room
   * has no transmission to close, and inventing one just to end it would open a live nobody read.
   */
  async function conclude(id: string, session: Session): Promise<void> {
    const liveId = session.liveId
    let failure: string | null = null
    if (liveId !== null) {
      try {
        await finish({ liveId })
      } catch (error) {
        failure = reasonOf(error)
      }
    }
    // Published before the session is forgotten, so the panel keeps saying how the live ended —
    // and so the facts the ingestor recorded for it (S4) are still there to publish.
    publish(failure === null ? { state: 'ended' } : { state: 'ended', reason: failure })
    if (current === id) current = null
    await release(id)
  }

  /** Main reported a state change, and possibly named the room the reading is of. */
  function reported(event: IngestStatusEvent): Promise<void> {
    const session = sessions.get(event.session)
    // A session this bridge does not own is not resurrected: it belongs to a reading that was
    // stopped, or to one another renderer asked for.
    if (session === undefined) return Promise.resolve()

    if (typeof event.buffered === 'number' && Number.isFinite(event.buffered)) stored = Math.max(0, event.buffered)
    const state = stateName(event.state)
    if (state !== null) session.state = state
    // S8 (U1b, issue #104): a close the vendor numbered is the one failure this side may publish,
    // because it is the one it was told about instead of guessing. The number goes to the session's
    // ingestor, which words the failure in its own vocabulary (`classifyClose`) — the bridge
    // completes nothing — and `factsOf` publishes that record untouched. A status without a number
    // records no close at all: there is no code to name. A numbered close is recorded first so a
    // failure the vendor did name is what the ingestor keeps, never the generic end of stream.
    if (typeof event.closeCode === 'number' && Number.isFinite(event.closeCode)) {
      session.ingestor.closed(event.closeCode)
    }
    // S4: the vendor announced the end of the stream. That is the one close main's report names, and
    // 4005 is its documented code, so the ingestor can record when and why the reading ended. No
    // other state is turned into a close: a write that failed is this side's, not the socket's, and
    // is `reason` on the status rather than a `failure` nobody's code produced.
    if (state === 'ended') session.ingestor.closed(4005)
    if (typeof event.roomId === 'string' && event.roomId !== '') session.roomId = event.roomId
    if (typeof event.reason === 'string' && event.reason !== '') session.reason = event.reason
    publish()

    // The end of the live is the one report that closes the transmission instead of writing into it.
    if (state === 'ended') {
      return enqueue(session, async () => {
        await conclude(event.session, session)
      })
    }

    // The live is opened once, the first time the vendor names the room.
    if (session.roomId !== null && session.liveId === null && !session.attaching) {
      session.attaching = true
      return enqueue(session, async () => {
        await attach(event.session, session)
      })
    }
    return Promise.resolve()
  }

  /** One delivery of frames. Normalising happens here, when the batch arrives, not when it writes. */
  function delivered(event: IngestBatchEvent): Promise<void> {
    const session = sessions.get(event.session)
    if (session === undefined) return Promise.resolve()
    const frames = Array.isArray(event.frames) ? event.frames : []
    hold(session, normalize(session, event.n, frames))
    publish()
    // Queued whether or not the live is known yet: the chain writes it after the attach and the
    // replay, and in ordinal order, which is the order the outbox itself keeps.
    return enqueue(session, async () => {
      await drain(event.session, session)
    })
  }

  /** The token expires: main asks for a fresh one and hands back the session it reads with. */
  async function ticketed(event: IngestTicketEvent): Promise<void> {
    const next = await begin()
    if (next === null) return
    if (next !== event.session) sessions.delete(event.session)
    current = next
    const session = sessionOf(next)
    session.state = 'connecting'
    session.reason = null
    publish()
  }

  function handle(event: IngestEvent): Promise<void> {
    if (!isObject(event)) return Promise.resolve()
    switch (event.channel) {
      case 'status':
        return reported(event as IngestStatusEvent)
      case 'batch':
        return delivered(event as IngestBatchEvent)
      case 'ticket-needed':
        return ticketed(event as IngestTicketEvent)
      default:
        return Promise.resolve()
    }
  }

  /** The replay a mounted panel asks for: on disk before, written and acknowledged now. */
  async function flushPending(id: string): Promise<void> {
    const session = sessions.get(id)
    if (session === undefined) return
    // Without a live there is nothing to write into; the attach that names it replays on its own.
    if (session.liveId === null) return
    return enqueue(session, async () => {
      await replay(id, session)
      await drain(id, session)
      publish()
    })
  }

  /**
   * S2 (B4): a panel that mounted while main was still reading adopts that reading instead of
   * starting another one. The session is taken through `sessionOf` like any other, so it gets its
   * own ingestor and its own chain, and naming the live is what lets the replay write into it.
   *
   * The replay is the point: the rows main already has on disk go out now, and their `ack` is what
   * unblocks the `deliver` main is still waiting on. A `null` live is adopted all the same — there
   * is nothing to replay yet — and the `reported()` path attaches the session as soon as main names
   * the room, which replays and drains on its own.
   *
   * S4: a bridge with a session of its own adopts nothing. Opening a live still starts its own
   * reading, and `start` still replaces the previous session as it did before.
   */
  async function resume(id: string, liveId: string | null): Promise<void> {
    if (current !== null) return
    const session = sessionOf(id)
    session.liveId = liveId
    current = id
    publish()
    await flushPending(id)
  }

  /** S5: subscription is per listener: the returned function stops that one and nobody else's. */
  function subscribe(listener: (update: RailUpdate) => void): () => void {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }

  return { start, stop, handle, flushPending, resume, subscribe }
}