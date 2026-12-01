// The durable half of the main-process reader (T4a, issue #60). It is the only place a comment can
// survive a crash: a batch is written here before it is announced, and only an acknowledgement
// deletes it. `node:sqlite` ships with the packaged runtime (Electron 41.10.7 / Node 24.18.0), so
// this adds no dependency and needs no native rebuild.
//
// The two tables are the issue's own:
//   batches(n INTEGER PRIMARY KEY, live_id TEXT NOT NULL, created INTEGER NOT NULL, frames TEXT NOT NULL)
//   meta(key TEXT PRIMARY KEY, value TEXT NOT NULL)
//
// `n` is the order the consumer reads batches in and the value it acknowledges. It is the primary
// key of the whole file, so it is one counter shared by every live in it: `live_id` is what decides
// who owns a row, `n` only has to keep increasing. `meta` keeps one watermark per live under
// `acked_through:<liveId>`, and a batch of a live stops being pending when its `n` passes it.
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
  CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`

const SET_META = `
  INSERT INTO meta (key, value) VALUES (?, ?)
  ON CONFLICT(key) DO UPDATE SET value = excluded.value
`

const LAST_NUMBER = 'last_n'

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
 * Opens (and creates) the outbox at `dbPath` for one live and answers the five operations the
 * reader needs. Nothing here retries and nothing here is asynchronous: `append` returning is the
 * durability point, because the insert is committed before it does.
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
    covered: db.prepare('DELETE FROM batches WHERE live_id = ? AND n <= ?'),
  }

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
   * Acknowledges everything up to `through` for this live. The watermark and the deletion are one
   * transaction: a crash between them cannot leave a batch delivered, deleted from the numbering's
   * point of view, and still pending.
   */
  function ack(through) {
    if (typeof through !== 'number' || !Number.isFinite(through)) {
      throw new TypeError('ack: through must be a finite number')
    }
    transaction(() => {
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

  function close() {
    db.close()
  }

  return { append, ack, pending, count, close }
}

module.exports = { createOutbox }