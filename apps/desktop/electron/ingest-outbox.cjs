// The durable half of the main-process reader (T4a, issue #60). It is the only place a comment can
// survive a crash: a batch is written here before it is announced, and only an acknowledgement
// deletes it. `node:sqlite` ships with the packaged runtime (Electron 41.10.7 / Node 24.18.0), so
// this adds no dependency and needs no native rebuild.
//
// The tables are the issue's own; `transcript` is the third, added by U3 of issue #104:
//   batches(n INTEGER PRIMARY KEY, live_id TEXT NOT NULL, created INTEGER NOT NULL, frames TEXT NOT NULL)
//   transcript(n INTEGER PRIMARY KEY, live_id TEXT NOT NULL, created INTEGER NOT NULL, frames TEXT NOT NULL)
//   meta(key TEXT PRIMARY KEY, value TEXT NOT NULL)
//
// `n` is the order the consumer reads batches in and the value it acknowledges. It is the primary
// key of the whole file, so it is one counter shared by every live in it: `live_id` is what decides
// who owns a row, `n` only has to keep increasing. `meta` keeps one watermark per live under
// `acked_through:<liveId>`, and a batch of a live stops being pending when its `n` passes it.
//
// `transcript` is the same row one moment later (U3 of issue #104, S9). The rail pages a live's
// history instead of reading it again from Convex, and the history is the batches that were already
// acknowledged. So an acknowledgement copies the row into `transcript` and then deletes it from
// `batches`, in that order and in one transaction: the queue of pending rows keeps exactly the
// meaning it had, and a frame nobody acknowledged is never in the transcript either. `n` is the
// primary key there too, which is what makes an acknowledgement that arrives twice copy once.
//
// The counter itself lives in `meta` under `last_n` and not in `max(n)`. An acknowledgement deletes
// the rows it covers, so a number read back from the table collapses to 1 as soon as the last batch
// is acknowledged — and 1 is behind the watermark, which would hand the consumer nothing and lose
// the frame. The stored counter survives the deletion, and a database written before it existed is
// seeded from whatever rows are still there.
const { DatabaseSync } = require('node:sqlite')
const { mkdirSync } = require('node:fs')
const { dirname } = require('node:path')

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS batches (
    n INTEGER PRIMARY KEY,
    live_id TEXT NOT NULL,
    created INTEGER NOT NULL,
    frames TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS transcript (
    n INTEGER PRIMARY KEY,
    live_id TEXT NOT NULL,
    created INTEGER NOT NULL,
    frames TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS transcript_by_live ON transcript (live_id, n);
  CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`

const SET_META = `
  INSERT INTO meta (key, value) VALUES (?, ?)
  ON CONFLICT(key) DO UPDATE SET value = excluded.value
`

// The copy an acknowledgement makes before the deletion it has always made. `OR IGNORE` is the
// whole of the repeated-ack rule: `n` is the primary key of both tables, so the second copy of the
// same batch inserts nothing instead of adding a second row nobody could tell apart.
const COPY_TO_TRANSCRIPT = `
  INSERT OR IGNORE INTO transcript (n, live_id, created, frames)
  SELECT n, live_id, created, frames FROM batches WHERE live_id = ? AND n <= ?
`

const LAST_NUMBER = 'last_n'

// One page of the transcript is read to be projected, not to be counted: fifty frames is roughly
// what a screenful of history holds, and the cap keeps a renderer from turning a scroll into a stall.
const TRANSCRIPT_PAGE = 50
const TRANSCRIPT_MAX_PAGE = 500

// One watermark per live. `meta` has a single `key` column, so the live id goes inside the key
// rather than in a second column: two lives sharing one outbox must not share the mark, or one of
// them would silently skip the batches the other had already read.
function watermarkKey(liveId) {
  return `acked_through:${liveId}`
}

function requireText(value, name) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new TypeError(`createOutbox: ${name} must be a non-empty string`)
  }
  return value
}

/**
 * The place a page starts: a batch ordinal and a position inside that batch's frames. `index` is the
 * stored position, so a page can end in the middle of a batch — the case a cursor made of batch
 * numbers alone would duplicate or skip.
 */
function requireCursor(cursor) {
  if (cursor === undefined || cursor === null) return null
  if (typeof cursor !== 'object' || Array.isArray(cursor)) {
    throw new TypeError('transcript: cursor must be an object with n and index')
  }
  if (!Number.isInteger(cursor.n) || cursor.n < 1) {
    throw new TypeError('transcript: cursor.n must be a positive integer')
  }
  if (!Number.isInteger(cursor.index) || cursor.index < 0) {
    throw new TypeError('transcript: cursor.index must be a non-negative integer')
  }
  return { n: cursor.n, index: cursor.index }
}

function requirePageSize(limit) {
  const size = limit === undefined || limit === null ? TRANSCRIPT_PAGE : limit
  if (!Number.isInteger(size) || size < 1 || size > TRANSCRIPT_MAX_PAGE) {
    throw new TypeError(`transcript: limit must be an integer between 1 and ${TRANSCRIPT_MAX_PAGE}`)
  }
  return size
}

/**
 * Opens (and creates) the outbox at `dbPath` for one live and answers the operations the reader
 * needs. Nothing here retries and nothing here is asynchronous: `append` returning is the durability
 * point, because the insert is committed before it does.
 */
function createOutbox({ dbPath, liveId } = {}) {
  requireText(dbPath, 'dbPath')
  requireText(liveId, 'liveId')
  // SQLite creates the file but never its directory: a first live in a fresh profile would
  // otherwise fail to open instead of starting.
  mkdirSync(dirname(dbPath), { recursive: true })

  const db = new DatabaseSync(dbPath)
  // WAL keeps a second reader of the same file out of the writer's way, and `synchronous = FULL`
  // makes the commit fsync before it returns — the durability `append` promises does not depend on
  // what this build of SQLite compiled in as its default.
  db.exec('PRAGMA journal_mode = WAL')
  db.exec('PRAGMA synchronous = FULL')
  db.exec(SCHEMA)

  const statements = {
    meta: db.prepare('SELECT value FROM meta WHERE key = ?'),
    setMeta: db.prepare(SET_META),
    highest: db.prepare('SELECT COALESCE(MAX(n), 0) AS n FROM batches'),
    insert: db.prepare('INSERT INTO batches (n, live_id, created, frames) VALUES (?, ?, ?, ?)'),
    pending: db.prepare('SELECT n, created, frames FROM batches WHERE live_id = ? AND n > ? ORDER BY n'),
    count: db.prepare('SELECT COUNT(*) AS total FROM batches WHERE live_id = ? AND n > ?'),
    copy: db.prepare(COPY_TO_TRANSCRIPT),
    covered: db.prepare('DELETE FROM batches WHERE live_id = ? AND n <= ?'),
    // `limit + 1` rows: a page that comes back full still has to know whether anything older is
    // left, and one spare row answers that without a second query.
    transcriptAll: db.prepare(
      'SELECT n, created, frames FROM transcript WHERE live_id = ? ORDER BY n DESC LIMIT ?'
    ),
    transcriptFrom: db.prepare(
      'SELECT n, created, frames FROM transcript WHERE live_id = ? AND n <= ? ORDER BY n DESC LIMIT ?'
    ),
    discardTranscript: db.prepare('DELETE FROM transcript'),
    pruneForeignTranscript: db.prepare('DELETE FROM transcript WHERE live_id <> ?'),
  }

  // S12 (U3, issue #104): the transcript answers for the live being read and for nothing else. A
  // file that was written by another live (`live_id`) has its transcript dropped here, before the
  // first page can be asked for it; without this rule the file grows with every live that ever
  // shared it. `batches` is not touched: pending writes are durability, not history.
  statements.pruneForeignTranscript.run(liveId)

  function storedNumber(key) {
    const row = statements.meta.get(key)
    if (row === undefined || row === null) return null
    const value = Number(row.value)
    return Number.isFinite(value) ? value : null
  }

  function mark() {
    return storedNumber(watermarkKey(liveId)) ?? 0
  }

  function nextNumber() {
    const stored = storedNumber(LAST_NUMBER)
    // The seed only applies to a file whose rows were written before the counter existed.
    return (stored ?? Number(statements.highest.get().n)) + 1
  }

  function transaction(work) {
    // `IMMEDIATE` takes the write lock before the first statement, so the pair below cannot be
    // interleaved with another writer of the same file.
    db.exec('BEGIN IMMEDIATE')
    try {
      const answer = work()
      db.exec('COMMIT')
      return answer
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  /**
   * Writes one batch and answers the number the consumer will acknowledge. An empty list writes
   * nothing and answers `null`: an empty batch is not an event.
   */
  function append(frames) {
    if (!Array.isArray(frames) || frames.length === 0) return null
    const at = Date.now()
    return transaction(() => {
      const n = nextNumber()
      statements.setMeta.run(LAST_NUMBER, String(n))
      statements.insert.run(n, liveId, at, JSON.stringify(frames))
      return { n, at }
    })
  }

  /**
   * Acknowledges everything up to `through` for this live. The copy into the transcript, the
   * watermark and the deletion are one transaction: a crash between them cannot leave a batch
   * delivered, deleted from the numbering's point of view, and still pending — nor acknowledged and
   * missing from both tables.
   */
  function ack(through) {
    if (typeof through !== 'number' || !Number.isFinite(through)) {
      throw new TypeError('ack: through must be a finite number')
    }
    transaction(() => {
      statements.copy.run(liveId, through)
      statements.setMeta.run(watermarkKey(liveId), String(through))
      statements.covered.run(liveId, through)
    })
  }

  /** This live's unacknowledged batches, oldest first, with their frames parsed back. */
  function pending() {
    return statements.pending.all(liveId, mark()).map(row => ({
      n: Number(row.n),
      at: Number(row.created),
      frames: JSON.parse(row.frames),
    }))
  }

  /** How many batches this live has written and nobody has acknowledged yet. */
  function count() {
    return Number(statements.count.get(liveId, mark()).total)
  }

  /**
   * One page of this live's transcript, newest frame first (S10, issue #104). `cursor` is exclusive:
   * the page holds the frames strictly older than the frame it names, so concatenating pages neither
   * repeats nor skips one. `next` is the cursor the page after this one starts at, or `null` when
   * nothing older is left. Frames travel exactly as they were stored: this file never interprets
   * one, and the renderer projects them the way it projects the ones that arrive live.
   */
  function transcript(request = {}) {
    const { cursor, limit } = request === null ? {} : request
    const at = requireCursor(cursor)
    const size = requirePageSize(limit)
    const rows = at === null
      ? statements.transcriptAll.all(liveId, size + 1)
      : statements.transcriptFrom.all(liveId, at.n, size + 1)
    const frames = []
    let next = null
    for (const row of rows) {
      const stored = JSON.parse(row.frames)
      const n = Number(row.n)
      const created = Number(row.created)
      // The cursor resuming inside this batch: the page continues at the frame just before the one
      // the previous page stopped on.
      let index = stored.length - 1
      if (at !== null && n === at.n) index = Math.min(index, at.index - 1)
      for (; index >= 0; index -= 1) {
        if (frames.length === size) {
          const last = frames[frames.length - 1]
          next = { n: last.n, index: last.index }
          break
        }
        frames.push({ n, index, at: created, frame: stored[index] })
      }
      if (next !== null) break
    }
    return { frames, next }
  }

  /**
   * Drops every transcript row in this file and answers how many it removed (S12, issue #104). This is
   * what a reading of another live calls: the transcript is the live in progress, and a transcript of
   * a live nobody is reading again is only the file growing. Pending batches are untouched.
   */
  function discardTranscript() {
    return Number(statements.discardTranscript.run().changes)
  }

  function close() {
    db.close()
  }

  return { append, ack, pending, count, transcript, discardTranscript, close }
}

module.exports = { createOutbox }