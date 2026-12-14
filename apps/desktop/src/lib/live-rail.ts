// U2a-1 (issue #104): the pure half of the local rail. The panel stops reading the thread out of
// Convex and starts building it from three sources — the history it pages backwards, the tail the
// local socket pushes, and the comments the platform retracted. Everything that can be got wrong
// about joining them lives here, with no React, no Convex, no socket and no clock, so the panel that
// consumes it only has to call it.
//
// U2b (S19/S20/S22) added the state of walking that history backwards: the rows read so far, the
// cursor the older page starts at and whether a page may be asked for at all. It is here for the same
// reason as the merge — the four ways to stop asking (a live with no older row, a source that takes no
// cursor, a page already on its way, a shell that cannot answer) are a rule, not a component's
// business.
//
// The types are not redefined: `TimelineItem` and `RailState` are the ones `./live-feed` already
// draws, and `IngestStatus` is the one `./ingest-bridge` already publishes.
import type { IngestStatus } from './ingest-bridge'
import type { RailState, TimelineItem } from './live-feed'

/**
 * The separator inside an identity. A unit separator and not a dash, because a comment's text is
 * whatever somebody typed: the first three fields are fixed (kind, clock, person) and the payload is
 * last, so no text can make two different rows read the same.
 */
const FIELD = '\u001f'

/** The person of a row, as the identity sees it. A row nobody signed is still one row. */
function whoOf(item: TimelineItem): string {
  return item.user?.userId ?? '-'
}

/**
 * The key a row is merged and retracted by, derived from what the row shows.
 *
 * The two sources share no id: the history comes from Convex and its `item.id` is the document's
 * `_id`, while the tail carries the key the bridge built from the wire
 * (`tiktokMsgId ?? messageUuid ?? \`${type}:${eventAt}:${userId}\``). The projected `TimelineItem`
 * does not carry the `tiktokMsgId`, so a row that is in both lists can only be recognised by its
 * content: the same kind, the same instant, the same person and the same visible payload — the text
 * of a comment, the name of a gift, the counters of a like.
 *
 * Two consequences are deliberate:
 *   - `language` is not part of it. It is not drawn, and the stored row may carry it while the frame
 *     that just arrived did not.
 *   - Two identical rows of the same person in the same millisecond collapse into one, and that is
 *     the same weakness the doc accepts for a like in the bridge's own key. For a like it is
 *     acceptable (losing one of a burst changes nothing the operator can act on). For a comment it
 *     cannot happen without the vendor repeating a `messageUuid` and the exact same text and clock,
 *     which is one comment however it is counted.
 */
export function railIdentity(item: TimelineItem): string {
  const fields: (string | number)[] = [item.kind, item.at, whoOf(item)]
  if (item.kind === 'comment') fields.push(item.text)
  else if (item.kind === 'gift') fields.push(item.giftName)
  else fields.push(item.likeCount ?? '-', item.totalLikes ?? '-')
  return fields.map(field => String(field)).join(FIELD)
}

export type RailMerge = {
  /**
   * Every row the history answered so far — the live's transcript, page by page, and the record's
   * page when the disk could not answer (S11). Order does not matter: the clock decides it below.
   */
  history: readonly TimelineItem[]
  /** What the local socket pushed since the panel mounted. */
  tail: readonly TimelineItem[]
  /**
   * The ids and keys the platform retracted, exactly as the bridge publishes them (`RailUpdate.
   * withdrawn`): a `deletedMsgId`, the `messageUuid` or `tiktokMsgId` it correlates with, and the
   * rail key that comment is drawn under. An identity is accepted too, for a caller that has one.
   */
  withdrawn?: readonly string[]
  /** How many of the newest rows the rail keeps. Zero or less draws nothing. */
  limit: number
}

/**
 * Joins the history and the local tail into one thread: dedupes by identity, drops what was
 * retracted, orders by the clock of each row and keeps the newest `limit` rows.
 *
 * Precedence and order, in the one pass that decides them:
 *   - **The persisted row wins a collision.** The history is offered first and the tail is offered
 *     under the same identity, so the stored row is the one drawn — it is the copy a later page or a
 *     withdrawal resolves against, and the copy that survives a remount.
 *   - **A retraction hides the row in both sources.** A withdrawal names the wire id of a comment,
 *     which is the tail row's own id and nothing the stored row carries; hiding only the tail copy
 *     would leave the persisted one on screen, which is the exact thing R3.7 exists to prevent. So a
 *     row whose id is named also names its identity, and the copies in the other list fall with it.
 *   - **The clock wins over the source.** The two lists are ordered by `at`, not by which page or
 *     batch they came in: a comment that arrived late can have a `sentAt` older than rows already
 *     drawn, and the rail draws what happened in the order it happened. Ties keep the history first,
 *     because the sort is stable.
 *
 * The result is `TimelineItem[]`, not rows: the panel runs `timelineRows` afterwards, so runs of
 * consecutive likes collapse once, over the merged thread, instead of twice over two half-threads.
 */
export function mergeRail({ history, tail, withdrawn = [], limit }: RailMerge): TimelineItem[] {
  const hidden = new Set(withdrawn)
  // A row named by id takes its identity with it, so the same comment held by the other source is
  // hidden too. Collected first: the tail row that carries the wire id may be the later one.
  const retracted = new Set<string>()
  for (const item of [...history, ...tail]) {
    if (hidden.has(item.id)) retracted.add(railIdentity(item))
  }

  const seen = new Set<string>()
  const merged: TimelineItem[] = []
  for (const item of [...history, ...tail]) {
    const identity = railIdentity(item)
    if (hidden.has(identity) || hidden.has(item.id) || retracted.has(identity)) continue
    if (seen.has(identity)) continue
    seen.add(identity)
    merged.push(item)
  }

  merged.sort((left, right) => left.at - right.at)
  const keep = Math.max(0, Math.floor(limit))
  return keep === 0 ? [] : merged.slice(-keep)
}

/**
 * One page of the live's history, as the source that answered it hands it over: the rows it drew and
 * the cursor the page before it starts at. `next` is main's own exclusive position (S10) — `null`
 * when nothing older is left.
 */
export type RailPage = {
  rows: readonly TimelineItem[]
  next: LivefyIngestCursor | null
}

/**
 * The history the rail holds, page by page, and the one fact that decides whether it may keep
 * walking backwards (S19/S20/S22, issue #104).
 *
 * `rows` grows with every page and is never cut: the window is the merge's job (`mergeRail` keeps the
 * newest `limit`), and a page the operator already read is not re-read — the rows are the record of
 * what the transcript answered.
 */
export type RailPages = {
  rows: readonly TimelineItem[]
  /** Where the next older page starts, or `null` when the source said nothing older is left (S20). */
  next: LivefyIngestCursor | null
  /**
   * Whether this history may be asked for older pages at all. Only the live's own transcript can be:
   * it is the one source that takes a cursor. `liveFeed:feed` answers one page and names no cursor,
   * so a history built from it is **not** pageable — inventing pagination for it would ask the disk
   * for a live this machine does not hold (S22). That is why this flag exists and why the panel
   * never enables it for the record's page: the rule is written down instead of being silent.
   */
  pageable: boolean
}

/** The state a mount starts in, and the state a history that cannot be paged stays in. */
export const RAIL_PAGES_NONE: RailPages = { rows: [], next: null, pageable: false }

/**
 * The history the live's own transcript answered for the first page (S10).
 *
 * A page with no rows is not a history: the panel answers that by asking the record instead (S11),
 * so the state it hands back here is deliberately not pageable — nothing was read, and «ask the disk
 * for the page before nothing» is not a question.
 */
export function railFirstPage(page: RailPage): RailPages {
  const rows = page.rows.length > 0
  // A history nobody may page names no cursor either: the flag is the authority, and keeping a
  // position nothing will ever read is the kind of state that makes a later change look pageable.
  return { rows: page.rows, next: rows ? page.next : null, pageable: rows }
}

/**
 * The history after the page before it came back (S19). Its rows are appended — the merge recognises
 * the ones it already held by identity, so a repeated frame is one row and not a second rule here —
 * and its cursor becomes the one the next question names.
 *
 * A page with no rows ends the history whatever cursor it repeated: asking that cursor again would
 * be the loop S20 forbids, so «no rows» is treated as «nothing older is left».
 */
export function railOlderPage(pages: RailPages, page: RailPage): RailPages {
  if (page.rows.length === 0) return { ...pages, next: null, pageable: false }
  return { rows: [...pages.rows, ...page.rows], next: page.next, pageable: true }
}

/**
 * Whether another page may be asked for (S19/S20/S22). One question with two reasons to say no, and
 * the panel keeps no copy of either: a source that cannot page and a history that reached its
 * beginning are the same answer to «should I ask?».
 */
export function railCanPage(pages: RailPages): boolean {
  return pages.pageable && pages.next !== null
}

/** The `endReason` of a vendor end, as `convex/lib/liveIngest.ts` names it for code 4005. */
const STREAM_END = 'STREAM_END'

/**
 * The ending a reading that is over leaves behind. `STREAM_END` is the live the vendor finished;
 * every other reason — the operator's `NORMAL`, a refused key, a socket that never came back, or no
 * reason at all — is a reading that stopped, and saying «el live terminó» for it would be inventing
 * an end nobody announced.
 */
function terminalState(endReason: string | undefined): RailState {
  return endReason === STREAM_END ? 'ended' : 'stopped'
}

export type RailView = {
  /**
   * What the bridge last published. `undefined` is «no answer yet» — the panel has not received a
   * status — and is not the same as an `idle` status, which is an answer.
   */
  status: IngestStatus | undefined
  /**
   * Whether the thread already holds a stored row. It is what tells «nadie ha leído todavía» apart
   * from «se leyó y el live ya no está» when no session exists. The reading's own comment counter is
   * deliberately not used: it counts what this session read, not what the thread holds.
   */
  hasHistory: boolean
}

/**
 * The six readings the rail draws, derived from what the ingestor says plus whether a stored thread
 * exists. The vocabulary is `live-feed`'s own (`RailState`), never a second one: `src/live.tsx`
 * already paints one state per value and this module only decides which value.
 *
 * The rules, and why each one is a rule:
 *   - **A reading the operator stopped is not «no live».** `stop()` publishes `idle` with the
 *     ingestor's clean-close reason, and the shop may well be transmitting: what ended is our
 *     reading, so it reads `stopped`, with or without a thread to show for it.
 *   - **A failure says it failed, not that there are no comments.** `failed` and `unsupported` both
 *     land on `failed`: the second is a renderer with nothing to read with, and claiming «la tienda
 *     no está transmitiendo» for it would be a claim about the shop made out of our own gap.
 *   - **No session and no thread is «no live».** Nothing was ever read and nothing is being read:
 *     the one case where the rail may say so.
 *   - **A thread with no session is a terminal reading**, named by its own reason: `ended` for a
 *     vendor end, `stopped` for every other ending including the one nobody recorded.
 *   - **No status at all is `loading`.** Before the first answer the rail knows nothing, which is the
 *     same silence `railStateOf(undefined)` paints in `live-feed`.
 *
 * The running states — `connecting`, `reading`, `reconnecting`, `paused` — all read `reading`, which
 * in this rail means «draw what there is»: a live coming up, one being read, one retrying between
 * windows and one paused by its own buffer are all a live somebody is behind.
 *
 * Residual, for the panel: `unsupported` has no reading to retry, so the failure note reaches a
 * `Reintentar` that will do nothing. A surface that wants to tell that apart reads
 * `status.state === 'unsupported'`, which this mapping deliberately keeps out of the state type.
 */
export function railStateFor({ status, hasHistory }: RailView): RailState {
  if (status === undefined) return 'loading'
  switch (status.state) {
    case 'connecting':
      // A live that is coming up is not a dead live: the rail keeps drawing the thread it has while
      // the socket opens, and starts from the top of nothing when it has none.
      return 'reading'
    case 'reading':
    case 'reconnecting':
    case 'paused':
      return 'reading'
    case 'failed':
    case 'unsupported':
      return 'failed'
    case 'ended':
      return 'ended'
    case 'idle':
      // An `idle` that recorded an ending is a reading that is over, whatever the thread holds.
      if (status.endReason !== undefined || status.endedAt !== undefined) return terminalState(status.endReason)
      // An `idle` with nothing recorded has two readings, and the thread tells them apart: nothing
      // ever happened, or it happened and the session that read it is gone.
      return hasHistory ? terminalState(status.endReason) : 'no-live'
  }
}