const { app, BrowserWindow, WebContentsView, protocol, net, safeStorage, ipcMain, clipboard } = require('electron')
const { createClerkBridge } = require('@clerk/electron')
const Store = require('electron-store')
const { createTokenStorage } = require('./clerk-storage.cjs')
const { rendererHandler } = require('./protocol.cjs')
const { startOverlayServer, overlayDocument } = require('./overlay-server.cjs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } = require('node:fs')
const { DEV_URL, webPreferences, secureContents } = require('./security.cjs')
const { createLiveSurface, requireLiveChannel, toViewBounds } = require('./live-surface.cjs')
const { createOutbox } = require('./ingest-outbox.cjs')
const { createReader } = require('./ingest-reader.cjs')

const development = !app.isPackaged && process.argv.includes('--livefy-dev')
// This file is bundled to dist/main.cjs (electron/build-main.mjs); the unbundled
// source at electron/main.cjs stays the entry the tests execute. Both live
// exactly one directory below the build output, so `../dist` is the renderer and
// preload directory in either location, and its parent is the app directory.
const distDir = path.resolve(__dirname, '../dist')
const entry = development ? DEV_URL : 'livefy://renderer/'
// Clerk owns scheme registration and OAuth IPC before Electron becomes ready.
// safeStorage must only be inspected after readiness, before opening any window.
let storage
const deferredStorage = Object.fromEntries(['getItem', 'setItem', 'removeItem'].map(operation => [
  operation, async (...args) => {
    if (!storage) throw new Error('Token storage is not ready')
    return storage[operation](...args)
  },
]))
const bridge = createClerkBridge({
  storage: deferredStorage,
  renderer: { scheme: 'livefy', host: 'renderer' },
})
// The SDK registers only the executable. Default Electron also needs our app
// directory; override after the bridge so its registration cannot replace this.
// `__dirname` is this file's directory (electron/ in source, dist/ bundled), so
// its parent is the application directory in both layouts.
if (bridge.isPrimaryInstance && process.defaultApp) {
  const args = [path.resolve(__dirname, '..')]
  if (development) args.push('--livefy-dev')
  if (!app.setAsDefaultProtocolClient('livefy', process.execPath, args)) {
    console.error('Unable to register the Livefy OAuth callback protocol.')
  }
}
let logoutPending
let logoutComplete = false
// The app's one overlay server (T3), started before the first window and closed on quit. It is
// module scope because `will-quit` outlives the readiness callback that starts it.
let overlay = null
const trustedContents = new Set()
// One surface per process: the live and its partition outlive a window recreation, and a
// second surface would mean a second guest loading third-party content.
const liveSurface = createLiveSurface(WebContentsView)
liveSurface.subscribe(status => {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send('livefy:live-surface-status', status)
  }
})

// The single sender rule every privileged channel shares: the trusted renderer, its main
// frame, on the entry document. Anything else is refused before it reaches a handler.
function requireRenderer(event) {
  const frame = event.senderFrame
  if (!trustedContents.has(event.sender) || !frame ||
      frame !== event.sender.mainFrame || frame.url?.split('#')[0] !== entry) throw new Error('Denied')
}

// S1 (T6): the address the operator copies into the encoder is the page this process serves with the
// shop's token appended, and the token is the shape `convex/lib/overlay.ts` mints — 32 bytes in hex.
// The comparison is exact on the route and anchored on the token, so the channel cannot be used to put
// arbitrary text on the clipboard: anything else is refused before it is written.
const OVERLAY_TOKEN = /^[0-9a-f]{64}$/
function isOverlayPageAddress(serverUrl, value) {
  if (typeof value !== 'string') return false
  const prefix = `${serverUrl}?token=`
  if (!value.startsWith(prefix)) return false
  return OVERLAY_TOKEN.test(value.slice(prefix.length))
}

// ---------------------------------------------------------------------------------------------
// Live ingest (T5, issue #60)
//
// The reader that costs one vendor socket per live lives here, in main, because the connection
// allowance of the plan is shared by every client: a renderer that read the socket itself would
// cost a connection per interval instead of one per live. What crosses this boundary is a raw
// frame and a status, never a credential: the channel-scoped ticket arrives with
// `livefy:ingest-start`, is handed to the reader, and is written, logged and echoed nowhere (S3).
//
// One session is one reader and one outbox file under `userData/live-outbox`. The outbox is
// scoped to the session and not to the transmission, because `start` happens before the renderer
// knows which transmission it will write into: the attachment (`livefy:ingest-attach`) is
// persisted in a small JSON file beside the outbox, so a restart can still say where the batches
// of a session belong. The file on disk is what survives a window, a reader and the process.
// ---------------------------------------------------------------------------------------------
const INGEST_ROOT_DIRECTORY = 'live-outbox'
const INGEST_DB_SUFFIX = '.sqlite'
const INGEST_ATTACHMENT_SUFFIX = '.json'
// A session id is a path segment, so it is checked against the exact shape `randomUUID` produces
// before it can name a file: a renderer cannot walk out of the outbox directory with it.
const INGEST_SESSION = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
// One entry per session, from `livefy:ingest-start` until the window that owns it closes. The
// SQLite handle lives here rather than in the reader, so the rows stay readable after the reader
// is stopped and after the window is gone.
const ingestEntries = new Map()

// S10 (U3, issue #104): one page of the local transcript. The size is main's own default — a
// screenful of history — and the cap is the most a single call may ask for, because a page is read
// to be projected and a renderer that asked for a hundred thousand frames would turn a scroll into
// a stall.
const INGEST_TRANSCRIPT_PAGE = 50
const INGEST_TRANSCRIPT_MAX_PAGE = 500

function ingestDenied() {
  return new Error('Denied')
}

function requireIngestText(value) {
  if (typeof value !== 'string' || value.trim() === '') throw ingestDenied()
  return value
}

function requireIngestSessionId(value) {
  if (typeof value !== 'string' || !INGEST_SESSION.test(value)) throw ingestDenied()
  return value
}

// A cursor is where the previous page stopped: a batch ordinal and a position inside that batch.
// Absent means «start at the newest frame»; anything that cannot be a position is refused here,
// before the file is asked for it.
function requireIngestCursor(value) {
  if (value === undefined || value === null) return null
  if (typeof value !== 'object' || Array.isArray(value)) throw ingestDenied()
  if (!Number.isInteger(value.n) || value.n < 1) throw ingestDenied()
  if (!Number.isInteger(value.index) || value.index < 0) throw ingestDenied()
  return { n: value.n, index: value.index }
}

function requireIngestPageLimit(value) {
  if (value === undefined || value === null) return INGEST_TRANSCRIPT_PAGE
  if (!Number.isInteger(value) || value < 1 || value > INGEST_TRANSCRIPT_MAX_PAGE) throw ingestDenied()
  return value
}

// `app` is only readable once the app is ready, so every path is derived here and not at load.
function ingestRoot() {
  return path.join(app.getPath('userData'), INGEST_ROOT_DIRECTORY)
}

function ingestDbPath(session) {
  return path.join(ingestRoot(), `${session}${INGEST_DB_SUFFIX}`)
}

function ingestAttachmentPath(session) {
  return path.join(ingestRoot(), `${session}${INGEST_ATTACHMENT_SUFFIX}`)
}

/** The transmission this session was attached to, as it survived the last run. */
function readIngestLiveId(session) {
  try {
    const stored = JSON.parse(readFileSync(ingestAttachmentPath(session), 'utf8'))
    return typeof stored?.liveId === 'string' && stored.liveId.trim() !== '' ? stored.liveId : null
  } catch {
    // A missing or half-written attachment is not a reason to refuse a replay: the batches are
    // still in the outbox, and the renderer attaches again before it writes them anywhere.
    return null
  }
}

function writeIngestLiveId(session, liveId) {
  mkdirSync(ingestRoot(), { recursive: true })
  writeFileSync(ingestAttachmentPath(session), `${JSON.stringify({ session, liveId })}\n`, 'utf8')
}

function openIngestOutbox(session) {
  return createOutbox({ dbPath: ingestDbPath(session), liveId: session })
}

function closeQuietly(target) {
  if (target === null || target === undefined || typeof target.close !== 'function') return
  try {
    target.close()
  } catch {
    // A handle that is already closed answers nothing to close; there is nothing to report.
  }
}

// The reader registers its own listeners in the same tick, so these run first and only mark the
// status for a read one microtask later — by then the reader has seen the same event and moved.
function openIngestSocket(entry, url) {
  const socket = new WebSocket(url)
  for (const name of ['open', 'close', 'error']) {
    socket.addEventListener(name, () => scheduleIngestStatus(entry))
  }
  return socket
}

function ingestStatusOf(entry) {
  if (entry.reader === null) return null
  try {
    return { session: entry.session, ...entry.reader.status() }
  } catch {
    return null
  }
}

// S7 (T4): the states in which a reader is still trying to read. `connecting`, `reading`,
// `reconnecting` and `paused` count — a first socket, a reading one, a retry and a buffer pause all
// have somebody behind them. `failed`, `ended` and `unsupported` are finished for good, and `idle`
// is a socket nobody is using, so a dead handle stops counting the moment the reader's own status
// says so. The state lives in the reader: this reads it instead of keeping a second copy.
const LIVE_READER_STATES = new Set(['connecting', 'reading', 'reconnecting', 'paused'])

function isLiveReader(entry) {
  if (entry.reader === null) return false
  try {
    return LIVE_READER_STATES.has(entry.reader.status().state)
  } catch {
    // A reader that cannot answer its own status cannot be called alive.
    return false
  }
}

/**
 * The status the reader reports, forwarded to the window that owns the session whenever it
 * changes. The reader has no subscription of its own, so the transitions that matter are the
 * ones main already sees: a socket event, a delivered batch, and every call that changes a
 * session. A status identical to the last one sent is not sent again.
 */
function publishIngestStatus(entry) {
  const status = ingestStatusOf(entry)
  const window = entry.owner
  if (status === null || window === null || window.isDestroyed()) return
  const serialized = JSON.stringify(status)
  if (serialized === entry.published) return
  entry.published = serialized
  window.webContents.send('livefy:ingest-status', status)
  // The reader exposes no "I need a ticket" callback: it asks its `ticket` function, and main
  // cannot mint — the renderer mints, scoped to the channel, and starts again. So the need is
  // derived from the status: `failed` (the socket closed or the ticket was refused) and
  // `reconnecting` (the reader is replacing its socket) are the two states only a fresh mint can
  // move. It is announced once per transition, not once per status read.
  const wantsTicket = status.state === 'failed' || status.state === 'reconnecting'
  if (!wantsTicket) {
    entry.ticketAsked = null
    return
  }
  if (entry.ticketAsked === status.state) return
  entry.ticketAsked = status.state
  window.webContents.send('livefy:ingest-ticket-needed', { session: entry.session })
}

function scheduleIngestStatus(entry) {
  if (entry.scheduled) return
  entry.scheduled = true
  // Coalesced, so a drain of ten batches publishes one status instead of ten.
  Promise.resolve().then(() => {
    entry.scheduled = false
    publishIngestStatus(entry)
  })
}

function newIngestEntry({ session, owner, outbox, reader, liveId }) {
  // `delivering` holds the batches handed to the renderer and not yet confirmed by it: the reader
  // waits on them, so a renderer that never writes never gets the next batch.
  return { session, owner, outbox, reader, liveId, acked: 0, delivering: new Map(), published: '', ticketAsked: null, scheduled: false }
}

/**
 * Stops this session's reader and drops its resources, leaving the outbox rows on disk. The
 * reader's `stop` runs to its end synchronously and never touches the disk, so the handle can be
 * closed right after it; nothing is deleted, which is what `livefy:ingest-sessions` reads back.
 */
function releaseIngestSession(entry) {
  ingestEntries.delete(entry.session)
  // Nothing will confirm these any more, so their promises are rejected instead of left hanging:
  // the reader unwinds and the rows stay on disk for the next session to replay.
  for (const waiter of entry.delivering.values()) waiter.reject(new Error('the session was released'))
  entry.delivering.clear()
  const reader = entry.reader
  entry.reader = null
  if (reader !== null) reader.stop().catch(() => {})
  const outbox = entry.outbox
  entry.outbox = null
  closeQuietly(outbox)
}

function releaseIngestWindow(window) {
  for (const entry of [...ingestEntries.values()]) {
    if (entry.owner !== window) continue
    releaseIngestSession(entry)
  }
}

/** A session main is already serving, or one adopted from the outbox it left behind. */
function requireIngestEntry(session) {
  const known = ingestEntries.get(session)
  if (known !== undefined) return known
  // After a restart, or after the window that owned it closed, a session exists only on disk. It
  // is adopted without a reader because nothing is reading it: `pending` and `ack` are the whole
  // interface the replay needs, and no socket may be opened for a session nobody asked to start.
  if (!existsSync(ingestDbPath(session))) throw ingestDenied()
  const adopted = newIngestEntry({
    session,
    owner: null,
    outbox: openIngestOutbox(session),
    reader: null,
    liveId: readIngestLiveId(session),
  })
  ingestEntries.set(session, adopted)
  return adopted
}

function startIngest({ owner, uniqueId, token }) {
  const session = randomUUID()
  mkdirSync(ingestRoot(), { recursive: true })
  const entry = newIngestEntry({ session, owner, outbox: null, reader: null, liveId: null })
  // The ticket arrives with the call and is spent here: it lives in this closure and in the
  // socket URL the reader builds, and nowhere else — no file, no log, no event back to the
  // renderer. A second request means the reader was told when the token expires and wants a
  // replacement; main cannot mint one, so it fails the reading and the status says `failed`.
  let spent = false
  const ticket = async () => {
    if (spent) throw new Error('a fresh ticket is needed')
    spent = true
    return { token }
  }
  try {
    entry.outbox = openIngestOutbox(session)
    entry.reader = createReader({
      uniqueId,
      ticket,
      // Three seconds bounds what a hard kill can lose: the frames of the batch still open live in
      // memory until the window closes, and only rows already written survive. The reader's default
      // is ten, which is a longer blind spot than a live chat can afford.
      flushMs: 3_000,
      outbox: entry.outbox,
      // A batch is delivered when the *writer* says it wrote it, not when the send returns. The
      // reader acknowledges the row as soon as this resolves, so resolving on send would mark as
      // written a batch that a renderer crash never persisted — the one loss S4 and S5 forbid.
      // Resolving on `livefy:ingest-ack` costs nothing and turns a silent loss into backpressure:
      // a renderer that stops confirming simply stops the chain, and the rows stay on disk.
      deliver: batch =>
        new Promise((resolve, reject) => {
          const window = entry.owner
          // A window that is gone leaves its batch in the outbox instead of acking it away: the
          // next reader of this session delivers it, and nothing is lost (S4, S5).
          if (window === null || window.isDestroyed()) {
            reject(new Error('no window to deliver to'))
            return
          }
          entry.delivering.set(batch.n, { resolve, reject })
          window.webContents.send('livefy:ingest-batch', { session, n: batch.n, at: batch.at, frames: batch.frames })
          scheduleIngestStatus(entry)
        }),
      socketFactory: url => openIngestSocket(entry, url),
    })
  } catch (error) {
    releaseIngestSession(entry)
    throw error
  }
  ingestEntries.set(session, entry)
  return entry.reader.start().then(() => {
    scheduleIngestStatus(entry)
    // The reading that begins another live is what makes the previous transcript garbage (S12). It
    // runs after the reading started, so a start that failed dropped nothing of anybody else's.
    discardStoredTranscripts(session)
    return { session }
  }, error => {
    releaseIngestSession(entry)
    throw error
  })
}

function attachIngest(entry, liveId) {
  // S12 (U3, issue #104): the transcript answers for the live being read. Attaching this session to
  // a different live than the one it was on is reading another live, so what the previous one left
  // is dropped here. The batches nobody acknowledged are not touched: they are the durability the
  // outbox promises, and a deletion there would lose a frame.
  if (entry.liveId !== null && entry.liveId !== liveId) entry.outbox.discardTranscript()
  entry.liveId = liveId
  writeIngestLiveId(entry.session, liveId)
}

function ingestPending(entry) {
  return entry.outbox.pending().map(row => ({
    n: row.n,
    at: row.at,
    frames: row.frames,
    ...(entry.liveId === null ? {} : { liveId: entry.liveId }),
  }))
}

/**
 * One page of a session's local transcript, newest frame first (S10, U3, issue #104). Main adds no
 * rule to the cursor or to the page: the outbox that holds the rows decides both, and an empty page
 * is a fact — this live has nothing older on this machine — not an error.
 */
function ingestTranscript(entry, { cursor, limit }) {
  return entry.outbox.transcript({ cursor, limit })
}

/**
 * S12 (U3, issue #104): the transcript belongs to the live being read, and to nothing else. Starting
 * a reading of another live drops what the previous one left in every file this profile keeps —
 * without that rule each old live would keep its whole history in `userData` for ever. Only the
 * transcript goes: `batches` (the frames nobody acknowledged) is not written here at all.
 */
function discardStoredTranscripts(except) {
  for (const session of ingestStoredSessions()) {
    if (session === except) continue
    const entry = ingestEntries.get(session)
    try {
      if (entry !== undefined && entry.outbox !== null) {
        entry.outbox.discardTranscript()
        continue
      }
      const stored = openIngestOutbox(session)
      try {
        stored.discardTranscript()
      } finally {
        closeQuietly(stored)
      }
    } catch {
      // A file that cannot be pruned is not a reason to fail the reading that is starting: the
      // transcript of the live being read is what this unit adds, and it is in its own file.
    }
  }
}

function ackIngest(entry, through) {
  if (typeof through !== 'number' || !Number.isFinite(through)) throw ingestDenied()
  // The writer's confirmation is what releases the batch it was handed: without this resolution
  // the reader never acknowledges the row, and nothing after it is sent.
  for (const [n, waiter] of entry.delivering) {
    if (n > through) continue
    entry.delivering.delete(n)
    waiter.resolve()
  }
  // Only forward: an ack for rows already behind the watermark can arrive, and moving the mark back
  // would re-expose nothing while confusing where the next batch sits in the order.
  if (through <= entry.acked) return
  entry.outbox.ack(through)
  entry.acked = through
  scheduleIngestStatus(entry)
}

function ingestStoredSessions() {
  let names
  try {
    names = readdirSync(ingestRoot())
  } catch {
    // A profile with no outbox yet is a profile with nothing to replay.
    return []
  }
  return names
    .filter(name => name.endsWith(INGEST_DB_SUFFIX))
    .map(name => name.slice(0, -INGEST_DB_SUFFIX.length))
    .filter(session => INGEST_SESSION.test(session))
}

/**
 * The sessions that still hold unacknowledged batches, read from the disk so a renderer that
 * starts after a crash can replay them. A session main is already serving is counted through its
 * own handle; the rest are opened, counted and closed, which is a read and never a write.
 */
function listIngestSessions() {
  const answer = []
  for (const session of ingestStoredSessions()) {
    const entry = ingestEntries.get(session)
    let count = 0
    let liveId = null
    if (entry !== undefined && entry.outbox !== null) {
      count = entry.outbox.count()
      liveId = entry.liveId
    } else {
      let stored = null
      try {
        stored = openIngestOutbox(session)
        count = stored.count()
        liveId = readIngestLiveId(session)
      } catch {
        // A file that cannot be read is not a session to replay; the others still are.
        count = 0
      } finally {
        closeQuietly(stored)
      }
    }
    if (count === 0) continue
    answer.push({ session, ...(liveId === null ? {} : { liveId }), count })
  }
  return answer
}

function createWindow() {
  // A 15" laptop at its usual scaling gives the panel roughly 1536x864 CSS pixels, and the
  // three-column workspace needs the width. The window opens maximized, and these bounds
  // are the fallback for a compositor that refuses to maximize.
  const window = new BrowserWindow({
    width: 1536,
    height: 864,
    minWidth: 1180,
    minHeight: 700,
    title: 'Livefy',
    webPreferences: { ...webPreferences, preload: path.join(distDir, 'preload.cjs') },
  })
  window.maximize()
  trustedContents.add(window.webContents)
  window.webContents.on('destroyed', () => trustedContents.delete(window.webContents))
  secureContents(window.webContents, entry)
  // Closing the window takes the guest with it, and stops what it was reading: the sockets go
  // with it and the rows its sessions wrote stay in the outbox for the next window (or the next
  // run) to replay. A single listener, because both belong to the same lifetime.
  window.on('closed', () => {
    liveSurface.unmount(window)
    releaseIngestWindow(window)
  })
  const loaded = window.loadURL(entry)
  loaded.catch(() => {
    console.error('Unable to load the local Livefy renderer. Build it or start the development server.')
    app.quit()
  })
}

if (bridge.isPrimaryInstance) app.whenReady().then(() => {
  protocol.handle('livefy', rendererHandler(distDir, net))
  // S1/S6 (T3): the overlay page is composed by an encoder outside this app, so it needs a plain
  // http origin of its own — the livefy:// scheme resolves only inside the panel. The server's
  // lifetime is the app's, not the panel window's: started here, before any window, closed on quit.
  // On Windows and Linux closing the panel quits the app (`window-all-closed` below), so there the
  // page stops being served with the app; on macOS the app outlives its window and the page keeps
  // answering. A failure is not fatal to the panel: it is logged, and asking for the URL rejects.
  overlay = startOverlayServer({
    document: overlayDocument({ development, distDir, fetchDocument: url => net.fetch(url) }),
    // The build output directory the document's own refs are read from, and the only one.
    assetsDir: path.join(distDir, 'assets'),
  })
  overlay.catch(() => { console.error('Unable to start the local overlay server.') })
  storage = createTokenStorage({ store: new Store({ name: 'clerk-tokens', accessPropertiesByDotNotation: false }), safeStorage })
  ipcMain.handle('livefy:session-persistence', event => {
    if (event.senderFrame !== event.sender.mainFrame) throw new Error('Denied')
    return storage.persistence
  })
  function terminal(operation, event, args) {
    requireRenderer(event)
    if (args.length) throw new Error('Denied')
    if (logoutPending) return logoutPending
    if (logoutComplete) return Promise.resolve()
    logoutPending = storage[operation]().then(() => {
      logoutPending = undefined
      logoutComplete = true
      // Local durability is verified by storage; this is not remote revocation proof.
      app.quit()
    }, () => {
      logoutPending = undefined
      throw new Error('Local logout incomplete')
    })
    return logoutPending
  }
  // S1 (T3): the renderer learns the one URL the overlay server answers, so the address the
  // operator copies is the one main is actually serving and never one the renderer made up.
  ipcMain.handle('livefy:overlay-url', (event, ...args) => {
    requireRenderer(event)
    if (args.length) throw new Error('Denied')
    return overlay.then(server => server.url)
  })
  // S1 (T6): the copy of that address. The panel's permission handler grants the renderer nothing, so
  // `navigator.clipboard` is denied there and the write happens here, where the OS clipboard lives. The
  // argument is checked against the server this process started and nothing is echoed back: the renderer
  // already holds the address it asked to copy, and the clipboard is the whole answer.
  ipcMain.handle('livefy:overlay-copy-url', (event, ...args) => {
    requireRenderer(event)
    if (args.length !== 1) throw new Error('Denied')
    return overlay.then(server => {
      if (!isOverlayPageAddress(server.url, args[0])) throw new Error('Denied')
      clipboard.writeText(args[0])
    })
  })
  ipcMain.handle('livefy:session-logout', (event, ...args) => terminal('logout', event, args))
  ipcMain.handle('livefy:session-preserve-and-quit', (event, ...args) => terminal('preserve', event, args))
  // The surface channels carry the rectangle and one handle, never a URL: the renderer
  // cannot point third-party content anywhere the policy has not allowed. The handle is
  // validated and turned into a URL here, and an invalid one is refused with an error
  // instead of loading something the operator did not name.
  ipcMain.handle('livefy:live-surface-mount', (event, ...args) => {
    requireRenderer(event)
    if (args.length !== 1) throw new Error('Denied')
    const url = requireLiveChannel(args[0])
    const owner = BrowserWindow.fromWebContents(event.sender)
    if (!owner) throw new Error('Denied')
    liveSurface.mount(owner, url)
    return liveSurface.status()
  })
  ipcMain.handle('livefy:live-surface-bounds', (event, ...args) => {
    requireRenderer(event)
    if (args.length !== 1) throw new Error('Denied')
    // The renderer measures in CSS pixels; the compositor positions in DIPs. At any zoom
    // other than 1 the rectangle would drift, so the zoom factor is applied here.
    return liveSurface.setBounds(toViewBounds(args[0], event.sender.zoomFactor))
  })
  // Visibility is its own channel because a rectangle cannot carry it: a hidden guest is
  // not a 0×0 rectangle, which `setBounds` refuses, but a view taken off screen.
  ipcMain.handle('livefy:live-surface-visible', (event, ...args) => {
    requireRenderer(event)
    if (args.length !== 1 || typeof args[0] !== 'boolean') throw new Error('Denied')
    return liveSurface.setVisible(args[0])
  })
  ipcMain.handle('livefy:live-surface-unmount', (event, ...args) => {
    requireRenderer(event)
    if (args.length) throw new Error('Denied')
    const owner = BrowserWindow.fromWebContents(event.sender)
    if (!owner) throw new Error('Denied')
    liveSurface.unmount(owner)
    return liveSurface.status()
  })
  ipcMain.handle('livefy:live-surface-status', (event, ...args) => {
    requireRenderer(event)
    if (args.length) throw new Error('Denied')
    return liveSurface.status()
  })
  // The ingest channels, all behind the same sender rule as everything above. `start` is the only
  // one that takes a credential: it arrives here, is spent on the reader and is never returned.
  ipcMain.handle('livefy:ingest-start', (event, ...args) => {
    requireRenderer(event)
    if (args.length !== 1) throw new Error('Denied')
    const request = args[0] === null || typeof args[0] !== 'object' ? {} : args[0]
    const uniqueId = requireIngestText(request.uniqueId)
    const token = requireIngestText(request.token)
    const owner = BrowserWindow.fromWebContents(event.sender)
    if (!owner) throw new Error('Denied')
    return startIngest({ owner, uniqueId, token })
  })
  ipcMain.handle('livefy:ingest-attach', (event, ...args) => {
    requireRenderer(event)
    if (args.length !== 1) throw new Error('Denied')
    const session = requireIngestSessionId(args[0]?.session)
    const liveId = requireIngestText(args[0]?.liveId)
    attachIngest(requireIngestEntry(session), liveId)
  })
  ipcMain.handle('livefy:ingest-stop', (event, ...args) => {
    requireRenderer(event)
    if (args.length !== 1) throw new Error('Denied')
    const entry = requireIngestEntry(requireIngestSessionId(args[0]?.session))
    if (entry.reader === null) return undefined
    // The outbox is left open and untouched: the batches already written are still there to
    // replay, and this session can still be read and acknowledged while it is stopped.
    const reader = entry.reader
    return reader.stop().then(() => {
      // The stop still publishes the `idle` status the window read before this change.
      publishIngestStatus(entry)
      // S7 (T4): a stopped socket is not a reader. `livefy:ingest-readers` answers who is reading
      // right now, so the handle goes once its stop ran; pending and ack keep working without it.
      if (entry.reader === reader) entry.reader = null
    })
  })
  ipcMain.handle('livefy:ingest-pending', (event, ...args) => {
    requireRenderer(event)
    if (args.length !== 1) throw new Error('Denied')
    return ingestPending(requireIngestEntry(requireIngestSessionId(args[0]?.session)))
  })
  ipcMain.handle('livefy:ingest-ack', (event, ...args) => {
    requireRenderer(event)
    if (args.length !== 1) throw new Error('Denied')
    const entry = requireIngestEntry(requireIngestSessionId(args[0]?.session))
    ackIngest(entry, args[0]?.through)
  })
  // S10 (U3, issue #104): one page of the live's transcript as this machine wrote it, newest frame
  // first. It is a read of the session's own file, so it answers after a restart and after a stop
  // too; a page the file does not have is empty, and the renderer's fallback to Convex (S11) is its
  // own decision, not one main makes for it.
  ipcMain.handle('livefy:ingest-transcript', (event, ...args) => {
    requireRenderer(event)
    if (args.length !== 1) throw new Error('Denied')
    const entry = requireIngestEntry(requireIngestSessionId(args[0]?.session))
    return ingestTranscript(entry, {
      cursor: requireIngestCursor(args[0]?.cursor),
      limit: requireIngestPageLimit(args[0]?.limit),
    })
  })
  ipcMain.handle('livefy:ingest-sessions', (event, ...args) => {
    requireRenderer(event)
    if (args.length) throw new Error('Denied')
    return listIngestSessions()
  })
  // S7 (T4): the reading the heal asks about. `sessions` answers what still needs replaying — it
  // includes rows a crashed run left behind and omits a healthy reading whose outbox is empty — so
  // it can never say whether somebody is reading. This does: a session whose reader is still trying
  // is a live reading; a failed socket is not, so a stale `connected` live can still be healed. A
  // renderer that just mounted reads it from here instead of inferring it.
  ipcMain.handle('livefy:ingest-readers', (event, ...args) => {
    requireRenderer(event)
    if (args.length) throw new Error('Denied')
    const asking = BrowserWindow.fromWebContents(event.sender)
    return [...ingestEntries.values()]
      .filter(isLiveReader)
      // S1 (B4): `mine` says whether the entry belongs to the window that asked, which is how a
      // remounted panel knows which reading it may adopt. It is additive: the answer is still the
      // global «who is reading now» the rail's heal depends on (S5), and the healer ignores this.
      // An entry adopted from disk after a restart has no owner, so it is never `mine`.
      .map(entry => ({
        session: entry.session,
        liveId: entry.liveId,
        mine: entry.owner !== null && entry.owner === asking,
      }))
  })
  createWindow()
  app.on('activate', () => {
    if (!logoutPending && !logoutComplete && BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})
// Ordinary quit (including window-all-closed/load failure) must not interrupt deletion.
// Windows shutdown can bypass this event; do not claim forced-shutdown protection.
app.on('before-quit', event => {
  if (logoutPending) event.preventDefault()
})
app.on('will-quit', () => {
  bridge?.cleanup()
  // The page the encoder composes goes with the app that owns it.
  if (overlay !== null) overlay.then(server => server.close(), () => {})
  // Every outbox handle is closed with the process that owns it; the files stay.
  for (const entry of [...ingestEntries.values()]) releaseIngestSession(entry)
  ipcMain.removeHandler('livefy:session-persistence')
  ipcMain.removeHandler('livefy:overlay-url')
  ipcMain.removeHandler('livefy:overlay-copy-url')
  ipcMain.removeHandler('livefy:session-logout')
  ipcMain.removeHandler('livefy:session-preserve-and-quit')
  ipcMain.removeHandler('livefy:live-surface-mount')
  ipcMain.removeHandler('livefy:live-surface-bounds')
  ipcMain.removeHandler('livefy:live-surface-visible')
  ipcMain.removeHandler('livefy:live-surface-unmount')
  ipcMain.removeHandler('livefy:live-surface-status')
  ipcMain.removeHandler('livefy:ingest-start')
  ipcMain.removeHandler('livefy:ingest-attach')
  ipcMain.removeHandler('livefy:ingest-stop')
  ipcMain.removeHandler('livefy:ingest-pending')
  ipcMain.removeHandler('livefy:ingest-ack')
  ipcMain.removeHandler('livefy:ingest-transcript')
  ipcMain.removeHandler('livefy:ingest-sessions')
  ipcMain.removeHandler('livefy:ingest-readers')
  protocol.unhandle('livefy')
})
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
