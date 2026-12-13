import type { Doc } from '../_generated/dataModel'

// V6 (issue #116): the shape of a closed live's archive, kept apart from the action that uploads it
// so the format can be read, tested and argued about without a bucket. Everything here is pure: no
// network, no filesystem, no Convex context.

/** The version a pipeline reads to tell this format from a future one (S2). */
export const ARCHIVE_FORMAT_VERSION = 1

/**
 * Where a closed live's archive lives (S1): one prefix per transmission, under its shop. The shop is
 * in the key on purpose — a bucket listing groups itself by tenant, and a future export can be
 * scoped to one shop without reading every object.
 */
export function archivePrefixOf(shopId: string, liveId: string): string {
  return `shop=${shopId}/live=${liveId}/`
}

/** The three objects of a transmission's archive, named after the prefix (S1). */
export function archiveKeysOf(prefix: string) {
  return {
    meta: `${prefix}meta.json`,
    comments: `${prefix}comments.jsonl.gz`,
    events: `${prefix}events.jsonl.gz`,
  }
}

export type ArchiveLive = Pick<
  Doc<'lives'>,
  'roomId' | 'channelHandle' | 'status' | 'startedAt' | 'endedAt' | 'endReason' | 'failure'
>

export type ArchiveRuntime = Pick<Doc<'liveRuntime'>, 'stats' | 'viewers' | 'lastEventAt'> | null

/**
 * `meta.json` (S2): one object, not a line of a stream. It carries what a pipeline needs before
 * reading a row — which live, which shop, how it ended, the counters and how many rows each file
 * should hold, so a short file is detectable instead of silently believed.
 */
export function archiveMeta(input: {
  shopId: string
  shopHandle: string | undefined
  live: ArchiveLive
  runtime: ArchiveRuntime
  archivedAt: number
  comments: number
  events: number
}) {
  const { live } = input
  return {
    formatVersion: ARCHIVE_FORMAT_VERSION,
    archivedAt: input.archivedAt,
    shop: {
      id: input.shopId,
      ...(input.shopHandle === undefined ? {} : { handle: input.shopHandle }),
    },
    live: {
      roomId: live.roomId,
      channelHandle: live.channelHandle,
      status: live.status,
      startedAt: live.startedAt,
      ...(live.endedAt === undefined ? {} : { endedAt: live.endedAt }),
      ...(live.endReason === undefined ? {} : { endReason: live.endReason }),
      ...(live.failure === undefined ? {} : { failure: live.failure }),
    },
    runtime: {
      ...(input.runtime?.stats === undefined ? {} : { stats: input.runtime.stats }),
      ...(input.runtime?.viewers === undefined ? {} : { viewers: input.runtime.viewers }),
      ...(input.runtime?.lastEventAt === undefined ? {} : { lastEventAt: input.runtime.lastEventAt }),
    },
    counts: { comments: input.comments, events: input.events },
  }
}

/** Absent stays absent: a field the row never carried is omitted, never written as `null` (S2). */
function compact(entries: Record<string, unknown>): string {
  return JSON.stringify(
    Object.fromEntries(Object.entries(entries).filter(([, value]) => value !== undefined)),
  )
}

/**
 * One line of `comments.jsonl.gz` (S2): a stored comment row with the names the schema uses. `_id`
 * becomes `id` because it crosses a boundary a pipeline reads without Convex in front of it; every
 * other name is the column's, and `payload`-style nesting is left alone.
 */
export function commentLine(row: Doc<'liveComments'>): string {
  return compact({
    id: row._id,
    liveId: row.liveId,
    shopId: row.shopId,
    direction: row.direction,
    messageUuid: row.messageUuid,
    tiktokMsgId: row.tiktokMsgId,
    user: row.user,
    comment: row.comment,
    language: row.language,
    sentAt: row.sentAt,
    receivedAt: row.receivedAt,
    deletedAt: row.deletedAt,
    delivery: row.delivery,
    channelAccountId: row.channelAccountId,
  })
}

/**
 * One line of `events.jsonl.gz` (S2): `payload` stays a nested object, never a stringified one, so a
 * query can reach `payload.data.giftName` instead of parsing a blob per row.
 */
export function eventLine(row: Doc<'liveEvents'>): string {
  return compact({
    id: row._id,
    liveId: row.liveId,
    shopId: row.shopId,
    sequence: row.sequence,
    type: row.type,
    tiktokMsgId: row.tiktokMsgId,
    user: row.user,
    eventAt: row.eventAt,
    receivedAt: row.receivedAt,
    payload: row.payload,
  })
}

/**
 * The body of a `.jsonl.gz` before compression: one object per line, each terminated by `\n`,
 * ordered by the caller (S2, S3). An empty collection is an empty file, not a missing one — a live
 * with no comments is a fact, and a pipeline should read it as zero rows rather than as a gap.
 */
export function jsonlBody(lines: readonly string[]): string {
  return lines.length === 0 ? '' : `${lines.join('\n')}\n`
}