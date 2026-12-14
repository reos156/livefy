'use node'

import { AwsClient } from 'aws4fetch'
import { gzipSync } from 'node:zlib'
import { v } from 'convex/values'
import { internalAction } from './_generated/server'
import { internal } from './_generated/api'
import { isReading } from './lib/liveConnection'
import { archiveKeysOf, archiveMeta, jsonlBody } from './lib/liveArchive'

// V6 (issue #116): the durable archive of a closed transmission. The action is `"use node"` because
// it compresses with zlib and signs requests to R2; everything it reads comes from the deployment
// through internal queries, because an action has no `ctx.db`.
//
// The order is the contract (S4): the three objects are written first, and only when all of them
// answered 2xx does the mutation mark the transmission as archived. A failure anywhere leaves the
// live unarchived and records why, which is what makes the purge of #102 safe to depend on.

/** How many rows a page carries. Big enough to keep the round trips few, small enough to stay far
 * from the read limit of a single query. */
const PAGE = 500

/** A stable code for every way this can fail, so a panel and a runbook can name it. */
const CODES = {
  notConfigured: 'archive-not-configured',
  notFound: 'live-not-found',
  inProgress: 'live-in-progress',
  upload: 'archive-upload-failed',
} as const

/** The code every failure that is not an upload gets: the action's own catch-all. */
const ARCHIVE_FAILED = 'archive-failed'

/**
 * The failures worth another attempt (S3, V8 #119): an upload that answered non-2xx, and whatever
 * the work threw. The network and the bucket are transient — the same three objects can succeed a
 * minute later, and the prefix does not change between attempts (it comes from `startedAt`).
 *
 * The three semantic codes are deliberately absent: a live that does not exist, one being read and a
 * deployment without credentials answer the same on every attempt, so retrying them only delays the
 * failure row the operator reads and multiplies the jobs in the queue.
 */
const TRANSIENT_CODES: readonly string[] = [CODES.upload, ARCHIVE_FAILED]

/**
 * How a transient failure is retried (S3): the action chains itself, and this is the wait before each
 * retry — one minute, five, fifteen. The ladder is the whole bound: `attempt` counts the retries
 * already made, so `RETRY_DELAYS[attempt]` is undefined past the last one and the chain stops.
 *
 * A cron would be the other way to do this, and L4 says why not: the action already answers
 * `{ archived: false, code }` for the caller to decide on, and the sweep of
 * `liveArchiveBackfill.archiveClosedBatch` covers the transmission whose attempts ran out (S4).
 */
const RETRY_DELAYS_MS = [60_000, 300_000, 900_000] as const

/** How many times a transient failure is retried before the sweep is the only thing left (S3, S4). */
const MAX_ATTEMPTS = RETRY_DELAYS_MS.length

type R2Config = {
  accountId: string
  bucket: string
  accessKeyId: string
  secretAccessKey: string
}

/**
 * The credentials, read once per run. Absent is a configuration fact, not a runtime error: a
 * deployment that never set them answers `archive-not-configured` without touching the network
 * (S7), and the human knows what to do about it.
 */
function r2Config(): R2Config | null {
  const accountId = process.env.R2_ACCOUNT_ID
  const bucket = process.env.R2_BUCKET
  const accessKeyId = process.env.R2_ACCESS_KEY_ID
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY
  if (!accountId || !bucket || !accessKeyId || !secretAccessKey) return null
  return { accountId, bucket, accessKeyId, secretAccessKey }
}

/** One object into R2, through SigV4. A non-2xx answer is an exception with the body in it. */
async function putObject(config: R2Config, key: string, body: Buffer, contentType: string) {
  const client = new AwsClient({
    accessKeyId: config.accessKeyId,
    secretAccessKey: config.secretAccessKey,
    service: 's3',
    region: 'auto',
    // The client does not retry: the retry policy belongs to whoever schedules the archive (the cron
    // of #102), and a client that retries ten times with a doubling backoff turns one failed upload
    // into a call that never answers — the failure would never reach the record that exists to show
    // it. One attempt, one answer, one line in `archiveFailures`.
    retries: 0,
  })
  const url = `https://${config.accountId}.r2.cloudflarestorage.com/${config.bucket}/${key}`
  const answer = await client.fetch(url, {
    method: 'PUT',
    // `Buffer` is a Uint8Array at runtime; the DOM types only accept the view, not the Node class.
    body: new Uint8Array(body),
    headers: { 'content-type': contentType },
  })
  if (!answer.ok) {
    const detail = await answer.text().catch(() => '')
    throw new Error(`${CODES.upload}: ${answer.status} ${detail}`.trim())
  }
}

/**
 * Archive one closed transmission (S1-S7). Every outcome is an answer, never an exception: a live
 * still running, a `liveId` that does not exist, a deployment without credentials and an upload that
 * failed all come back as a `code`, because the caller is a scheduled job that has to decide about a
 * retry. A failed upload is recorded before answering (S6).
 *
 * V8 (issue #119), S3/S4: a transient failure re-enqueues this same action with `attempt + 1` and a
 * growing wait, up to `MAX_ATTEMPTS` retries. Every attempt records the failure, so an exhausted
 * transmission is one `archiveFailures` row with the last code and message and no `archivedAt` — the
 * sweep of `liveArchiveBackfill.archiveClosedBatch` is what picks it up afterwards, instead of the
 * failure being swallowed.
 */
export const archiveLive = internalAction({
  args: { liveId: v.id('lives'), attempt: v.optional(v.number()) },
  returns: v.object({
    archived: v.boolean(),
    code: v.optional(v.string()),
    prefix: v.optional(v.string()),
    comments: v.optional(v.number()),
    events: v.optional(v.number()),
  }),
  handler: async (
    ctx,
    { liveId, attempt = 0 },
  ): Promise<{
    archived: boolean
    code?: string
    prefix?: string
    comments?: number
    events?: number
  }> => {
    const source = await ctx.runQuery(internal.liveArchiveData.archiveSource, { liveId })
    if (source === null) return { archived: false, code: CODES.notFound }
    // S7: a transmission being read is not a closed one, and archiving it would freeze a file that
    // the next batch invalidates. The guard is the same question the rest of the backend asks.
    if (isReading(source.live.status as never)) return { archived: false, code: CODES.inProgress }
    const config = r2Config()
    if (config === null) return { archived: false, code: CODES.notConfigured }

    const startedAt = Date.now()
    try {
      const comments = await collectPages(cursor =>
        ctx.runQuery(internal.liveArchiveData.commentsPage, { liveId, cursor, limit: PAGE }),
      )
      const events = await collectPages(cursor =>
        ctx.runQuery(internal.liveArchiveData.eventsPage, { liveId, cursor, limit: PAGE }),
      )

      const meta = archiveMeta({
        shopId: source.live.shopId,
        liveId,
        shopHandle: source.handle,
        live: source.live as never,
        runtime: source.runtime as never,
        archivedAt: startedAt,
        comments: comments.length,
        events: events.length,
      })
      const keys = archiveKeysOf(source.prefix)

      // The three objects, in a fixed order: meta last would let a pipeline see a manifest for files
      // that are not there yet, so meta goes **first** and is the one a reader can trust to be
      // complete only after the other two answer.
      await putObject(config, keys.meta, Buffer.from(JSON.stringify(meta, null, 2), 'utf8'), 'application/json')
      await putObject(
        config,
        keys.comments,
        gzipSync(Buffer.from(jsonlBody(comments), 'utf8')),
        'application/gzip',
      )
      await putObject(config, keys.events, gzipSync(Buffer.from(jsonlBody(events), 'utf8')), 'application/gzip')

      // S4: only now does the transmission become archived.
      await ctx.runMutation(internal.liveArchiveData.markArchived, {
        liveId,
        prefix: source.prefix,
        at: startedAt,
      })
      return { archived: true, prefix: source.prefix, comments: comments.length, events: events.length }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const code = message.startsWith(CODES.upload) ? CODES.upload : ARCHIVE_FAILED
      await ctx.runMutation(internal.liveArchiveData.recordArchiveFailure, {
        liveId,
        shopId: source.live.shopId,
        at: Date.now(),
        code,
        message,
      })
      // S3: a transient failure answers differently from a semantic one. The upload and the
      // catch-all are worth another attempt while the ladder has room; a refusal, a missing live and
      // a deployment without credentials are the same answer every time and are never retried.
      if (TRANSIENT_CODES.includes(code) && attempt < MAX_ATTEMPTS) {
        await ctx.scheduler.runAfter(RETRY_DELAYS_MS[attempt], internal.liveArchive.archiveLive, {
          liveId,
          attempt: attempt + 1,
        })
      }
      // Answered, not thrown: the caller is a scheduled job of #102 that has to know the outcome to
      // decide about the retry, and an action that throws gives it nothing to branch on. The failure
      // is already recorded where a panel can see it.
      return { archived: false, code }
    }
  },
})

/** Every page of a collection, in order, as the lines the file will hold (S3). */
async function collectPages(
  pageOf: (cursor: string | null) => Promise<{ lines: string[]; isDone: boolean; continueCursor: string }>,
): Promise<string[]> {
  const lines: string[] = []
  let cursor: string | null = null
  for (;;) {
    const page = await pageOf(cursor)
    lines.push(...page.lines)
    if (page.isDone) return lines
    cursor = page.continueCursor
  }
}