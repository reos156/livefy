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
 */
export const archiveLive = internalAction({
  args: { liveId: v.id('lives') },
  returns: v.object({
    archived: v.boolean(),
    code: v.optional(v.string()),
    prefix: v.optional(v.string()),
    comments: v.optional(v.number()),
    events: v.optional(v.number()),
  }),
  handler: async (
    ctx,
    { liveId },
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
      const code = message.startsWith(CODES.upload) ? CODES.upload : 'archive-failed'
      await ctx.runMutation(internal.liveArchiveData.recordArchiveFailure, {
        liveId,
        shopId: source.live.shopId,
        at: Date.now(),
        code,
        message,
      })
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