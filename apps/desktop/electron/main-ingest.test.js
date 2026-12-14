// @vitest-environment node
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { afterEach, expect, it, vi } from 'vitest'

// The ingest surface (T5, issue #60) is the boundary the renderer codes against: every channel
// that reaches the reader, every frame that comes back, and the one credential that crosses it.
// Main is executed as it ships, with `electron` doubled the way clerk-main.test.js does it; the
// outbox is real and lives in a temporary directory, and `WebSocket` is doubled so no test opens
// a connection.

const require = createRequire(import.meta.url)
const filename = require.resolve('./main.cjs')
const { createOutbox } = require('./ingest-outbox.cjs')

const INGEST_CHANNELS = [
  'livefy:ingest-start',
  'livefy:ingest-attach',
  'livefy:ingest-stop',
  'livefy:ingest-pending',
  'livefy:ingest-ack',
  'livefy:ingest-transcript',
  'livefy:ingest-sessions',
  'livefy:ingest-readers',
]
// The ingest channels that take no argument at all.
const INGEST_BARE_CHANNELS = ['livefy:ingest-sessions', 'livefy:ingest-readers']

// A session id the double never produces: used where the shape has to be checked, not the file.
const STRANGER = '11111111-1111-4111-8111-111111111111'

const disposers = []

afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose()
})

// Let the promise chain of the reader run to its end: every step of it is a microtask.
async function settle() {
  for (let round = 0; round < 6; round += 1) await new Promise(resolve => { setImmediate(resolve) })
}

function bootstrap() {
  const userData = mkdtempSync(path.join(tmpdir(), 'livefy-ingest-'))
  const events = {}
  const handlers = new Map()
  const windows = []
  const sockets = []
  let ready

  // S1 (issue #83): the ticket is the one await inside `connect()`, and main hands the reader a
  // resolved one, so there is no window to sit inside from a test that only drives the channels.
  // This gate holds the next ticket call open until the test releases it — the reader is then
  // genuinely suspended in `await ticket()` and reachable from the channels that answer who is
  // reading. Unarmed it passes straight through, so every other test sees the ticket main built.
  const ticketGate = { take: null }
  const holdNextTicket = () => {
    let entered
    let release
    const enteredPromise = new Promise(resolve => { entered = resolve })
    const held = new Promise(resolve => { release = resolve })
    ticketGate.take = async () => {
      entered()
      await held
    }
    return { entered: enteredPromise, release }
  }
  const readerModule = require('./ingest-reader.cjs')

  const app = {
    isPackaged: true,
    whenReady: () => new Promise(resolve => { ready = resolve }),
    on: (name, callback) => { events[name] = callback },
    quit: vi.fn(),
    getPath: name => {
      if (name !== 'userData') throw new Error(`unexpected path: ${name}`)
      return userData
    },
  }
  const protocol = { registerSchemesAsPrivileged: vi.fn(), handle: vi.fn(), unhandle: vi.fn() }
  const ipcMain = {
    handle: vi.fn((name, callback) => handlers.set(name, callback)),
    removeHandler: vi.fn(name => handlers.delete(name)),
  }
  const net = { fetch: vi.fn() }
  // The socket main builds, doubled: it records the URL it was asked for and plays only the
  // events a test chooses, so nothing here reaches the network.
  class FakeSocket {
    constructor(url) {
      this.url = url
      this.listeners = {}
      this.closed = false
      sockets.push(this)
    }
    addEventListener(name, callback) { (this.listeners[name] ??= []).push(callback) }
    close() { this.closed = true }
    emit(name, ...args) { for (const callback of this.listeners[name] ?? []) callback(...args) }
  }
  class BrowserWindow {
    constructor(options) {
      this.options = options
      this.listeners = {}
      this.destroyed = false
      this.webContents = {
        session: {
          setPermissionRequestHandler: vi.fn(),
          setPermissionCheckHandler: vi.fn(),
        },
        setWindowOpenHandler: vi.fn(),
        send: vi.fn(),
        zoomFactor: 1,
        on: (name, callback) => { this.listeners[name] = callback },
      }
      windows.push(this)
    }
    maximize() {}
    loadURL() { return Promise.resolve() }
    isDestroyed() { return this.destroyed }
    on(name, callback) { this.listeners[name] = callback }
    static getAllWindows() { return windows }
    static fromWebContents(sender) { return windows.find(window => window.webContents === sender) ?? null }
  }
  class Store {}
  const bridge = vi.fn(() => ({ cleanup: vi.fn(), isPrimaryInstance: true }))
  const createTokenStorage = vi.fn(() => ({
    persistence: 'encrypted',
    logout: vi.fn(),
    preserve: vi.fn(),
  }))
  const boundaries = {
    electron: { app, BrowserWindow, protocol, ipcMain, safeStorage: {}, net },
    '@clerk/electron': { createClerkBridge: bridge },
    'electron-store': Store,
    './clerk-storage.cjs': { createTokenStorage },
    // The reader itself stays the code under test: only its ticket is wrapped, to place a control
    // point where main's own ticket cannot have one.
    './ingest-reader.cjs': {
      createReader: options => readerModule.createReader({
        ...options,
        ticket: async () => {
          const take = ticketGate.take
          ticketGate.take = null
          if (take !== null) await take()
          return options.ticket()
        },
      }),
    },
  }
  // Real local modules stay linked: the reader, the outbox, the surface and the security rules
  // are the code under test, not a double of it.
  vm.runInNewContext(readFileSync(filename, 'utf8'), {
    require: name => Object.hasOwn(boundaries, name) ? boundaries[name] : require(name),
    __dirname: path.dirname(filename),
    process: { argv: ['electron'], platform: 'linux', defaultApp: false, execPath: '/bin/electron' },
    console,
    WebSocket: FakeSocket,
  }, { filename })

  const root = path.join(userData, 'live-outbox')
  const frame = { url: 'livefy://renderer/' }
  const window = () => windows[0]
  // The trusted renderer: the sender that was registered with `createWindow`, on its main frame,
  // on the entry document.
  const trusted = () => {
    const sender = window().webContents
    sender.mainFrame = frame
    return { sender, senderFrame: frame }
  }
  const invoke = (channel, ...args) => {
    const handler = handlers.get(channel)
    expect(handler, channel).toBeTypeOf('function')
    return handler(trusted(), ...args)
  }
  const start = (uniqueId = 'paraiso.kawaiistore', token = 'scoped-ticket') =>
    invoke('livefy:ingest-start', { uniqueId, token })
  // A batch written by a reader that is no longer in memory — the row that a crash leaves behind
  // and the replay has to find. It goes into the same file, through the same outbox.
  const appendStored = (session, frames) => {
    const outbox = createOutbox({ dbPath: path.join(root, `${session}.sqlite`), liveId: session })
    try {
      return outbox.append(frames)
    } finally {
      outbox.close()
    }
  }
  const storedFiles = (directory = userData) => readdirSync(directory).flatMap(name => {
    const target = path.join(directory, name)
    return statSync(target).isDirectory() ? storedFiles(target) : [target]
  })
  const dispose = () => {
    // Releasing through the lifecycle main already owns closes every outbox handle first, so the
    // directory can go without a handle left on it.
    events['will-quit']?.()
    rmSync(userData, { recursive: true, force: true })
  }

  return {
    events, handlers, windows, sockets, root,
    window, trusted, invoke, start, appendStored, storedFiles, holdNextTicket,
    ready: async () => { ready?.(); await Promise.resolve() },
    dispose,
  }
}

function harness() {
  const booted = bootstrap()
  disposers.push(booted.dispose)
  return booted
}

async function booted() {
  const harnessed = harness()
  await harnessed.ready()
  return harnessed
}

it('refuses every ingest channel for an untrusted sender', async () => {
  const h = await booted()
  const sender = h.window().webContents
  const frame = { url: 'livefy://renderer/' }
  sender.mainFrame = frame
  const request = { session: STRANGER, liveId: 'live-1', through: 1, uniqueId: 'paraiso.kawaiistore', token: 't' }
  for (const channel of INGEST_CHANNELS) {
    const handler = h.handlers.get(channel)
    expect(handler, channel).toBeTypeOf('function')
    const payload = INGEST_BARE_CHANNELS.includes(channel) ? [] : [request]
    for (const event of [
      // Not the renderer this window registered.
      { sender: {}, senderFrame: frame },
      // A frame that is not the main frame.
      { sender, senderFrame: { url: frame.url } },
      // A main frame on another document.
      { sender, senderFrame: { url: 'livefy://renderer/untrusted' } },
      // No frame at all.
      { sender, senderFrame: null },
    ]) {
      expect(() => handler(event, ...payload), channel).toThrow('Denied')
    }
  }
  // Nothing was created on the way through the refusals: no socket, and no outbox directory.
  expect(h.sockets).toHaveLength(0)
  expect(h.storedFiles()).toEqual([])
})

it('creates a session per call, reads with that channel and ticket, and keeps no token', async () => {
  const h = await booted()
  const first = await h.start('paraiso.kawaiistore', 'first-ticket')
  const second = await h.start('otro.canal', 'second-ticket')

  expect(first).toEqual({ session: expect.any(String) })
  expect(second).toEqual({ session: expect.any(String) })
  expect(first.session).not.toBe(second.session)

  // Each session opened its own socket, on its own channel, with the ticket it was handed.
  expect(h.sockets).toHaveLength(2)
  expect(h.sockets[0].url).toContain('uniqueId=paraiso.kawaiistore')
  expect(h.sockets[0].url).toContain('jwtKey=first-ticket')
  expect(h.sockets[1].url).toContain('uniqueId=otro.canal')
  expect(h.sockets[1].url).toContain('jwtKey=second-ticket')

  // The status that goes back names the state and nothing the vendor could be tricked into
  // echoing, and the token is nowhere in it.
  await settle()
  expect(h.window().webContents.send).toHaveBeenCalledWith('livefy:ingest-status', {
    session: first.session,
    state: 'connecting',
    buffered: 0,
  })

  // Nothing on disk carries the ticket: not the outbox, not the attachment.
  await h.invoke('livefy:ingest-attach', { session: first.session, liveId: 'live-1' })
  const stored = h.storedFiles()
  expect(stored.length).toBeGreaterThan(0)
  for (const file of stored) expect(readFileSync(file, 'utf8')).not.toContain('first-ticket')
})

it('refuses a start without a channel or a ticket instead of opening a socket', async () => {
  const h = await booted()
  for (const request of [
    {},
    { uniqueId: 'paraiso.kawaiistore' },
    { token: 'ticket' },
    { uniqueId: '   ', token: 'ticket' },
    { uniqueId: 'paraiso.kawaiistore', token: '' },
    { uniqueId: 42, token: 'ticket' },
    { uniqueId: 'paraiso.kawaiistore', token: null },
    null,
    'paraiso.kawaiistore',
  ]) {
    expect(() => h.invoke('livefy:ingest-start', request)).toThrow('Denied')
  }
  expect(h.sockets).toHaveLength(0)
})

it('answers an empty pending list before a batch was ever written', async () => {
  const h = await booted()
  const { session } = await h.start()
  expect(await h.invoke('livefy:ingest-pending', { session })).toEqual([])
  expect(await h.invoke('livefy:ingest-sessions')).toEqual([])
})

// S7 (T4): liveness is the reader, not the outbox. `livefy:ingest-sessions` answers what still
// needs replaying — it is empty during a healthy reading and non-empty after a crash — so the
// stale-reading heal cannot read it. This channel answers who is reading now.
it('answers only the sessions a reader is actually reading with', async () => {
  const h = await booted()
  expect(await h.invoke('livefy:ingest-readers')).toEqual([])

  const { session } = await h.start()
  // A fresh reading has nothing waiting to be replayed, and is still a reader: the two questions
  // have opposite answers here, which is why one cannot stand in for the other.
  expect(await h.invoke('livefy:ingest-sessions')).toEqual([])
  expect(await h.invoke('livefy:ingest-readers')).toEqual([{ session, liveId: null, mine: true }])

  await h.invoke('livefy:ingest-attach', { session, liveId: 'live-42' })
  expect(await h.invoke('livefy:ingest-readers')).toEqual([{ session, liveId: 'live-42', mine: true }])

  // A stopped socket is not a reader any more, and its rows are still there to replay.
  h.appendStored(session, [{ event: 'chat', comment: 'hola' }])
  await h.invoke('livefy:ingest-stop', { session })
  expect(await h.invoke('livefy:ingest-readers')).toEqual([])
  expect(await h.invoke('livefy:ingest-sessions')).toEqual([
    { session, liveId: 'live-42', count: 1 },
  ])
  // The old observable behaviour is unchanged: a stop still publishes the `idle` status.
  expect(h.window().webContents.send).toHaveBeenCalledWith('livefy:ingest-status', {
    session,
    state: 'idle',
    buffered: 1,
  })
})

it('stops answering for the readers of a closing window, and keeps their rows', async () => {
  const h = await booted()
  const { session } = await h.start()
  await h.invoke('livefy:ingest-attach', { session, liveId: 'live-42' })
  h.appendStored(session, [{ event: 'chat', comment: 'hola' }])
  expect(await h.invoke('livefy:ingest-readers')).toEqual([{ session, liveId: 'live-42', mine: true }])

  // The reader goes with the window that owned it; the row stays for the next one to replay.
  h.window().listeners.closed()

  expect(await h.invoke('livefy:ingest-readers')).toEqual([])
  expect(await h.invoke('livefy:ingest-sessions')).toEqual([{ session, liveId: 'live-42', count: 1 }])
})

// S1 (B4): `readers` says, per entry, whether that reading belongs to the window that asked, which
// is what a remounted panel uses to adopt the one reading it owns. The field is additive: the answer
// is still the process-wide «who is reading now» the rail's heal reads (S5).
it('marks the reading the asking window started as its own, and lists no adopted entry', async () => {
  const h = await booted()
  const { session } = await h.start()
  await h.invoke('livefy:ingest-attach', { session, liveId: 'live-42' })
  expect(await h.invoke('livefy:ingest-readers')).toEqual([{ session, liveId: 'live-42', mine: true }])

  // An entry adopted from disk after a restart has no owner, so it is never `mine`. It is also not a
  // reader at all: adoption gives it no socket (`reader: null`) and `isLiveReader` demands one, so
  // this answer never carries it. `mine` is therefore only ever asked of a reading a window started.
  h.appendStored(session, [{ event: 'chat', comment: 'hola' }])
  h.window().listeners.closed()
  expect(await h.invoke('livefy:ingest-pending', { session })).toHaveLength(1)
  expect(await h.invoke('livefy:ingest-sessions')).toEqual([{ session, liveId: 'live-42', count: 1 }])
  expect(await h.invoke('livefy:ingest-readers')).toEqual([])
})

// S1 (B4): the discriminating property of `mine`. The field does not mean «somebody is reading» — it
// means the reading belongs to the window that asked, so the same live entry answers both ways
// depending on who asks. A window that is gone leaves its reader behind (main releases a session
// only when that window's own `closed` event runs), and the window the app recreates is not its
// owner: the reading is still alive and still listed, and it is not `mine`.
it('answers mine: false for a reading another window started', async () => {
  const h = await booted()
  const { session } = await h.start()
  const previous = h.window()
  expect(await h.invoke('livefy:ingest-readers')).toEqual([{ session, liveId: null, mine: true }])

  // The window goes and the app recreates one, the way a closed window is followed by an `activate`.
  h.windows.length = 0
  h.events.activate()
  expect(h.window()).not.toBe(previous)

  // The reader is alive, so the entry is still listed — and it is not this window's.
  expect(await h.invoke('livefy:ingest-readers')).toEqual([{ session, liveId: null, mine: false }])
  expect(h.sockets[0].closed).toBe(false)
})

// S7 (T4): a socket that died is not a reading. The stream keeps saying why it failed — the rail
// needs that — but the heal must not read the dead handle as «somebody is still reading».
it('drops a reader whose socket died, while the status stream still reports the failure', async () => {
  const h = await booted()
  const { session } = await h.start()
  await h.invoke('livefy:ingest-attach', { session, liveId: 'live-42' })
  expect(await h.invoke('livefy:ingest-readers')).toEqual([{ session, liveId: 'live-42', mine: true }])

  // The vendor closed the socket: the reader is finished for good.
  h.sockets[0].emit('close', { code: 1006 })
  await settle()

  expect(h.window().webContents.send).toHaveBeenCalledWith('livefy:ingest-status', {
    session,
    state: 'failed',
    reason: 'socket closed (code 1006)',
    buffered: 0,
  })
  expect(await h.invoke('livefy:ingest-readers')).toEqual([])
})

// Known duplication, deliberately documented: a start registers its own session and leaves whatever
// reader existed before alone (base behaviour). Releasing the previous one is not safe while a reader
// can still be inside `connect()`: its continuation builds a socket nobody holds. A future unit that
// fixes the reader's lifecycle will change this test on purpose.
it('lists a replaced-but-still-alive reading alongside the new one', async () => {
  const h = await booted()
  const first = await h.start('paraiso.kawaiistore', 'first-ticket')
  await h.invoke('livefy:ingest-attach', { session: first.session, liveId: 'live-1' })
  h.appendStored(first.session, [{ event: 'chat', comment: 'hola' }])
  expect(await h.invoke('livefy:ingest-readers')).toEqual([{ session: first.session, liveId: 'live-1', mine: true }])

  const second = await h.start('otro.canal', 'second-ticket')
  await settle()

  // Both readings are alive, so both are listed: main does not stop the old reader on a new start.
  expect(await h.invoke('livefy:ingest-readers')).toEqual([
    { session: first.session, liveId: 'live-1', mine: true },
    { session: second.session, liveId: null, mine: true },
  ])
  expect(h.sockets[0].closed).toBe(false)
  // What the first session wrote is still reported for the replay, beside the second one.
  expect(await h.invoke('livefy:ingest-sessions')).toEqual([
    { session: first.session, liveId: 'live-1', count: 1 },
  ])
})

// S7 (T4): a reading the vendor ended is finished for good, so it is not a live reader. `idle`
// never reaches this channel: a stopped session's handle is cleared by `livefy:ingest-stop`, and
// `unsupported` is a renderer-side state with no reader in main at all.
it('stops counting a reading the vendor ended', async () => {
  const h = await booted()
  const { session } = await h.start()
  await h.invoke('livefy:ingest-attach', { session, liveId: 'live-42' })
  h.sockets[0].emit('open')
  await settle()
  expect(await h.invoke('livefy:ingest-readers')).toEqual([{ session, liveId: 'live-42', mine: true }])

  // The vendor announces the end inside the stream. The frame goes out with the batch, so the
  // writer's ack is what lets the reader close the reading for good.
  h.sockets[0].emit('message', { data: JSON.stringify({ event: 'streamEnd', data: {} }) })
  await settle()
  const batches = h.window().webContents.send.mock.calls.filter(([channel]) => channel === 'livefy:ingest-batch')
  expect(batches).toHaveLength(1)
  await h.invoke('livefy:ingest-ack', { session, through: batches[0][1].n })
  await settle()

  expect(await h.invoke('livefy:ingest-readers')).toEqual([])
})

// The replay bookkeeping only: no assertion here depends on a start releasing the previous reader.
it('answers a second stop and a stop of an adopted session with nothing, keeping the replay list', async () => {
  const h = await booted()
  const { session } = await h.start()
  await h.invoke('livefy:ingest-attach', { session, liveId: 'live-42' })
  h.appendStored(session, [{ event: 'chat', comment: 'hola' }])

  expect(await h.invoke('livefy:ingest-stop', { session })).toBeUndefined()
  // Stopping again is a no-op, not an error and not a deletion.
  expect(await h.invoke('livefy:ingest-stop', { session })).toBeUndefined()
  expect(await h.invoke('livefy:ingest-sessions')).toEqual([{ session, liveId: 'live-42', count: 1 }])

  // The window goes; the session is adopted from disk on the next call, without a reader.
  h.window().listeners.closed()
  expect(await h.invoke('livefy:ingest-stop', { session })).toBeUndefined()
  expect(await h.invoke('livefy:ingest-readers')).toEqual([])
  expect(await h.invoke('livefy:ingest-sessions')).toEqual([{ session, liveId: 'live-42', count: 1 }])
  expect(await h.invoke('livefy:ingest-pending', { session })).toEqual([
    { n: 1, at: expect.any(Number), frames: [{ event: 'chat', comment: 'hola' }], liveId: 'live-42' },
  ])
})

it('persists the attachment and reports it with the batches it owns', async () => {
  const h = await booted()
  const { session } = await h.start()
  // A batch that reached the outbox before the renderer said where it belongs.
  const written = h.appendStored(session, [{ event: 'chat', comment: 'hola' }])
  expect(await h.invoke('livefy:ingest-pending', { session })).toEqual([
    { n: written.n, at: written.at, frames: [{ event: 'chat', comment: 'hola' }] },
  ])

  await h.invoke('livefy:ingest-attach', { session, liveId: 'live-42' })
  expect(await h.invoke('livefy:ingest-pending', { session })).toEqual([
    { n: written.n, at: written.at, frames: [{ event: 'chat', comment: 'hola' }], liveId: 'live-42' },
  ])
  // The attachment is a file beside the outbox, so a later run can still say where the rows go.
  expect(JSON.parse(readFileSync(path.join(h.root, `${session}.json`), 'utf8')))
    .toEqual({ session, liveId: 'live-42' })
  expect(await h.invoke('livefy:ingest-sessions')).toEqual([
    { session, liveId: 'live-42', count: 1 },
  ])
})

it('acknowledges through a number and drains what it covers', async () => {
  const h = await booted()
  const { session } = await h.start()
  await h.invoke('livefy:ingest-attach', { session, liveId: 'live-42' })
  const first = h.appendStored(session, [{ event: 'chat', comment: 'uno' }])
  const second = h.appendStored(session, [{ event: 'chat', comment: 'dos' }])

  await h.invoke('livefy:ingest-ack', { session, through: first.n })
  expect(await h.invoke('livefy:ingest-pending', { session })).toEqual([
    { n: second.n, at: second.at, frames: [{ event: 'chat', comment: 'dos' }], liveId: 'live-42' },
  ])

  await h.invoke('livefy:ingest-ack', { session, through: second.n })
  expect(await h.invoke('livefy:ingest-pending', { session })).toEqual([])
  expect(await h.invoke('livefy:ingest-sessions')).toEqual([])
  // An ack that arrives again, or behind the mark, changes nothing and does not throw.
  await h.invoke('livefy:ingest-ack', { session, through: second.n })
  await h.invoke('livefy:ingest-ack', { session, through: first.n })
  expect(await h.invoke('livefy:ingest-pending', { session })).toEqual([])
  // A number an order can never be: refused at the boundary, before the outbox sees it.
  for (const through of ['1', null, undefined, Number.NaN, Number.POSITIVE_INFINITY]) {
    expect(() => h.invoke('livefy:ingest-ack', { session, through })).toThrow('Denied')
  }
})

// S9 and S10 (U3, issue #104): the transcript is the second table of the session's own file. The
// acknowledgement writes it there, and this channel answers one page of it — newest frame first, with
// the cursor the following page starts at. A page is a read: asking it twice changes nothing.
it('answers a page of the transcript the acknowledgement wrote, newest frame first', async () => {
  const h = await booted()
  const { session } = await h.start()
  await h.invoke('livefy:ingest-attach', { session, liveId: 'live-42' })
  const first = h.appendStored(session, [{ event: 'chat', comment: 'uno' }])
  const second = h.appendStored(session, [
    { event: 'chat', comment: 'dos' },
    { event: 'chat', comment: 'tres' },
  ])

  // Before the acknowledgement there is no transcript: those frames are pending, not history.
  expect(await h.invoke('livefy:ingest-transcript', { session })).toEqual({ frames: [], next: null })

  await h.invoke('livefy:ingest-ack', { session, through: second.n })

  expect(await h.invoke('livefy:ingest-transcript', { session })).toEqual({
    frames: [
      { n: second.n, index: 1, at: second.at, frame: { event: 'chat', comment: 'tres' } },
      { n: second.n, index: 0, at: second.at, frame: { event: 'chat', comment: 'dos' } },
      { n: first.n, index: 0, at: first.at, frame: { event: 'chat', comment: 'uno' } },
    ],
    next: null,
  })

  // The size and the cursor are honoured as given, and the page carries everything a projection
  // needs: the frame as it was stored, where it sits, and when its batch was sealed.
  const page = await h.invoke('livefy:ingest-transcript', { session, limit: 2 })
  expect(page).toEqual({
    frames: [
      { n: second.n, index: 1, at: second.at, frame: { event: 'chat', comment: 'tres' } },
      { n: second.n, index: 0, at: second.at, frame: { event: 'chat', comment: 'dos' } },
    ],
    next: { n: second.n, index: 0 },
  })
  expect(await h.invoke('livefy:ingest-transcript', { session, limit: 2, cursor: page.next })).toEqual({
    frames: [{ n: first.n, index: 0, at: first.at, frame: { event: 'chat', comment: 'uno' } }],
    next: null,
  })

  // A session nobody started, a cursor that cannot be one and a size the page refuses: all of them
  // are refused at the boundary, before the file is touched.
  expect(() => h.invoke('livefy:ingest-transcript', { session: STRANGER })).toThrow('Denied')
  for (const cursor of [{ n: 0, index: 0 }, { n: 1 }, { n: 1.5, index: 0 }, { n: 1, index: -1 }, 'first', 3]) {
    expect(() => h.invoke('livefy:ingest-transcript', { session, cursor })).toThrow('Denied')
  }
  for (const limit of [0, -1, 1.5, 501, '50', Number.NaN]) {
    expect(() => h.invoke('livefy:ingest-transcript', { session, limit })).toThrow('Denied')
  }
})

// S12 (U3, issue #104): the transcript answers for the live being read and for nothing else. Starting
// a reading of another live drops what the previous one left on disk; the batches nobody acknowledged
// are not touched, because those are the durability the outbox promises.
it('drops the previous transcript when a reading of another live starts', async () => {
  const h = await booted()
  const first = await h.start()
  await h.invoke('livefy:ingest-attach', { session: first.session, liveId: 'live-1' })
  const written = h.appendStored(first.session, [{ event: 'chat', comment: 'uno' }])
  await h.invoke('livefy:ingest-ack', { session: first.session, through: written.n })
  expect((await h.invoke('livefy:ingest-transcript', { session: first.session })).frames).toHaveLength(1)

  const second = await h.start('otro.canal', 'second-ticket')
  await settle()

  // The live being read is the second one, so the first one's history is gone — and its outbox is not.
  expect(second.session).not.toBe(first.session)
  expect(await h.invoke('livefy:ingest-transcript', { session: first.session })).toEqual({ frames: [], next: null })
  expect(await h.invoke('livefy:ingest-transcript', { session: second.session })).toEqual({ frames: [], next: null })
})

// S12, the same rule inside one file: a session that attaches to another live is reading another live,
// so the transcript of the one it was on goes.
it('drops the transcript when the same session attaches to another live', async () => {
  const h = await booted()
  const { session } = await h.start()
  await h.invoke('livefy:ingest-attach', { session, liveId: 'live-1' })
  const written = h.appendStored(session, [{ event: 'chat', comment: 'uno' }])
  await h.invoke('livefy:ingest-ack', { session, through: written.n })
  expect((await h.invoke('livefy:ingest-transcript', { session })).frames).toHaveLength(1)

  // Attaching again to the live it is already on is not another reading: nothing is dropped.
  await h.invoke('livefy:ingest-attach', { session, liveId: 'live-1' })
  expect((await h.invoke('livefy:ingest-transcript', { session })).frames).toHaveLength(1)

  const later = h.appendStored(session, [{ event: 'chat', comment: 'dos' }])
  await h.invoke('livefy:ingest-attach', { session, liveId: 'live-2' })
  expect(await h.invoke('livefy:ingest-transcript', { session })).toEqual({ frames: [], next: null })
  // The batch that nobody acknowledged is still pending, and still names the live it belongs to.
  expect(await h.invoke('livefy:ingest-pending', { session })).toEqual([
    { n: later.n, at: later.at, frames: [{ event: 'chat', comment: 'dos' }], liveId: 'live-2' },
  ])
})

it('stops the readers of a closing window and keeps their rows on disk', async () => {
  const h = await booted()
  const { session } = await h.start()
  h.appendStored(session, [{ event: 'chat', comment: 'uno' }])
  h.appendStored(session, [{ event: 'chat', comment: 'dos' }])
  expect(h.sockets[0].closed).toBe(false)

  // Electron emits `closed` once the window is gone.
  h.window().listeners.closed()
  expect(h.sockets[0].closed).toBe(true)

  // The reader is gone with its window, and the rows are still there for the next one.
  expect(await h.invoke('livefy:ingest-sessions')).toEqual([{ session, count: 2 }])
  expect(await h.invoke('livefy:ingest-pending', { session })).toHaveLength(2)
  await h.invoke('livefy:ingest-ack', { session, through: 2 })
  expect(await h.invoke('livefy:ingest-sessions')).toEqual([])
})

// S1, S2 and S3 (issue #83): a stop that lands while `connect()` is still waiting for its ticket.
// The stop cannot see the socket that does not exist yet, and when the ticket answers the reader has
// stopped running: the socket built by the continuation is deaf to every event and nobody holds a
// reference that could close it. The invariant is counted in connections, because no field of the
// reader can testify to a socket the reader itself cannot reach.
it('closes the socket a stop interrupted while the ticket was still outstanding', async () => {
  const h = await booted()
  const gate = h.holdNextTicket()
  const started = h.start('paraiso.kawaiistore', 'interrupted-ticket')
  await gate.entered

  // The reader is suspended inside `await ticket()`: nothing is connected yet, and the reading is
  // announced, which is how a window finds the session it is about to stop.
  expect(h.sockets).toHaveLength(0)
  const [{ session }] = await h.invoke('livefy:ingest-readers')

  await h.invoke('livefy:ingest-stop', { session })
  gate.release()
  await started
  await settle()

  // A socket born after the stop stays open, out of `livefy:ingest-readers` and out of every
  // status, so counting live sockets is the only assertion that can see it.
  const live = () => h.sockets.filter(socket => !socket.closed)
  expect(live()).toEqual([])
  expect(await h.invoke('livefy:ingest-readers')).toEqual([])

  // The window closing is the other way this reader goes away, and it cannot close what it was
  // never handed either.
  h.window().listeners.closed()
  await settle()
  expect(live()).toEqual([])
})

it('forwards the reader status and asks for a ticket once the socket is gone', async () => {
  const h = await booted()
  const { session } = await h.start()
  const send = h.window().webContents.send
  await settle()
  expect(send).toHaveBeenCalledWith('livefy:ingest-status', { session, state: 'connecting', buffered: 0 })
  expect(send.mock.calls.filter(([channel]) => channel === 'livefy:ingest-ticket-needed')).toEqual([])

  // A vendor close is the reader's failure, and a failure is what only a fresh mint can move.
  h.sockets[0].emit('close', { code: 1006 })
  await settle()
  expect(send).toHaveBeenCalledWith('livefy:ingest-status', {
    session,
    state: 'failed',
    reason: 'socket closed (code 1006)',
    buffered: 0,
  })
  expect(send).toHaveBeenCalledWith('livefy:ingest-ticket-needed', { session })
  // Announced once for the transition, not once per status read.
  expect(send.mock.calls.filter(([channel]) => channel === 'livefy:ingest-ticket-needed')).toHaveLength(1)
})

it('delivers a batch to its window and acknowledges it once delivered', async () => {
  const h = await booted()
  const { session } = await h.start()
  const socket = h.sockets[0]
  socket.emit('open')
  await settle()
  expect(h.window().webContents.send).toHaveBeenCalledWith('livefy:ingest-status', {
    session,
    state: 'reading',
    buffered: 0,
  })

  // A full batch is the reader's default size, and reaching it is what flushes without waiting.
  const frames = Array.from({ length: 100 }, (_value, index) => ({ event: 'chat', comment: `c${index}` }))
  for (const frame of frames) socket.emit('message', { data: JSON.stringify(frame) })
  await settle()

  const batches = h.window().webContents.send.mock.calls.filter(([channel]) => channel === 'livefy:ingest-batch')
  expect(batches).toHaveLength(1)
  expect(batches[0][1]).toEqual({ session, n: 1, at: expect.any(Number), frames })

  // Sending is not writing. Until the renderer confirms, the batch is still on disk and still
  // replayable: a renderer that dies here must not lose it, which is why the reader waits for the
  // confirmation instead of resolving on send (S4, S5).
  expect(await h.invoke('livefy:ingest-pending', { session })).toEqual([
    { n: 1, at: expect.any(Number), frames },
  ])

  // The writer's confirmation is what drains it.
  await h.invoke('livefy:ingest-ack', { session, through: 1 })
  expect(await h.invoke('livefy:ingest-pending', { session })).toEqual([])
})

it('drops a session it cannot find on disk, and refuses a session id that is not one', async () => {
  const h = await booted()
  for (const channel of ['livefy:ingest-pending', 'livefy:ingest-ack', 'livefy:ingest-attach', 'livefy:ingest-stop']) {
    // A session nobody started and no outbox holds.
    expect(() => h.invoke(channel, { session: STRANGER, liveId: 'live-1', through: 1 })).toThrow('Denied')
    // A "session" that would name a path instead of a file.
    for (const session of ['../live-outbox', 'a/../../b', 'x'.repeat(36), '', 42, null]) {
      expect(() => h.invoke(channel, { session })).toThrow('Denied')
    }
  }
  // Not one of them touched the disk.
  expect(h.storedFiles()).toEqual([])
})

// The bridge is what the renderer actually touches: it carries the request and hands back one
// subscription for the three push channels.
it('exposes the ingest bridge and one subscription for the three push channels', () => {
  const exposeInMainWorld = vi.fn()
  const invoke = vi.fn(() => Promise.resolve())
  const on = vi.fn()
  const off = vi.fn()
  vm.runInNewContext(readFileSync(new URL('./preload.cjs', import.meta.url), 'utf8'), {
    require: name => name === 'electron'
      ? { contextBridge: { exposeInMainWorld }, ipcRenderer: { invoke, on, off } }
      : { exposeClerkBridge: vi.fn() },
  }, { filename: 'preload.cjs' })

  const [name, api] = exposeInMainWorld.mock.calls.at(-1)
  expect(name).toBe('livefyIngest')
  expect(Object.keys(api)).toEqual(['start', 'attach', 'stop', 'pending', 'ack', 'sessions', 'readers', 'transcript', 'onEvent'])

  const request = { session: STRANGER, liveId: 'live-1', through: 3 }
  for (const [method, channel] of [
    ['start', 'livefy:ingest-start'],
    ['attach', 'livefy:ingest-attach'],
    ['stop', 'livefy:ingest-stop'],
    ['pending', 'livefy:ingest-pending'],
    ['ack', 'livefy:ingest-ack'],
    ['transcript', 'livefy:ingest-transcript'],
  ]) {
    invoke.mockClear()
    api[method](request)
    expect(invoke).toHaveBeenCalledWith(channel, request)
  }
  invoke.mockClear()
  api.sessions('untrusted-argument')
  expect(invoke).toHaveBeenCalledWith('livefy:ingest-sessions')

  invoke.mockClear()
  api.readers('untrusted-argument')
  expect(invoke).toHaveBeenCalledWith('livefy:ingest-readers')

  const listener = vi.fn()
  const unsubscribe = api.onEvent(listener)
  expect(on.mock.calls.map(([channel]) => channel)).toEqual([
    'livefy:ingest-batch',
    'livefy:ingest-status',
    'livefy:ingest-ticket-needed',
  ])
  const [batchChannel, batchForward] = on.mock.calls[0]
  expect(batchChannel).toBe('livefy:ingest-batch')
  batchForward({}, { session: STRANGER, n: 1, at: 2, frames: [] })
  expect(listener).toHaveBeenCalledWith({ channel: 'batch', session: STRANGER, n: 1, at: 2, frames: [] })
  const [statusChannel, statusForward] = on.mock.calls[1]
  expect(statusChannel).toBe('livefy:ingest-status')
  statusForward({}, { session: STRANGER, state: 'reading', buffered: 0 })
  expect(listener).toHaveBeenLastCalledWith({ channel: 'status', session: STRANGER, state: 'reading', buffered: 0 })
  const [ticketChannel, ticketForward] = on.mock.calls[2]
  expect(ticketChannel).toBe('livefy:ingest-ticket-needed')
  ticketForward({}, { session: STRANGER })
  expect(listener).toHaveBeenLastCalledWith({ channel: 'ticket-needed', session: STRANGER })

  unsubscribe()
  expect(off.mock.calls.map(([channel]) => channel)).toEqual([
    'livefy:ingest-batch',
    'livefy:ingest-status',
    'livefy:ingest-ticket-needed',
  ])
  for (const [, forward] of off.mock.calls) {
    const [registered] = on.mock.calls.find(([, callback]) => callback === forward) ?? []
    expect(registered).toBeTypeOf('string')
  }
})