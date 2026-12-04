// @vitest-environment node
import { createRequire } from 'node:module'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import http from 'node:http'
import path from 'node:path'
import vm from 'node:vm'
import { afterEach, expect, it, vi } from 'vitest'

// The overlay URL crosses one boundary before the operator can copy it (S1 of T3): main builds it,
// the preload bridge carries it, and the renderer learns it. So this file boots main as it ships,
// asks the channel a trusted renderer would ask, and then fetches the answer over http — the only
// proof that the address the bridge exposes is the address the server actually answers.

const require = createRequire(import.meta.url)
const filename = require.resolve('./main.cjs')
const overlayPolicy = require('./overlay-csp.cjs')

const DEV_DOCUMENT = [
  '<!doctype html><html><body>',
  '<script type="module" src="/electron/overlay-page.js"></script>',
  '</body></html>',
].join('')

const disposers = []

afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose()
})

function get(url) {
  return new Promise((resolve, reject) => {
    const request = http.get(url, response => {
      const chunks = []
      response.on('data', chunk => chunks.push(chunk))
      response.on('end', () => resolve({
        status: response.statusCode,
        headers: response.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      }))
    })
    request.on('error', reject)
  })
}

function bootstrap() {
  const userData = mkdtempSync(path.join(tmpdir(), 'livefy-overlay-main-'))
  const events = {}
  const handlers = new Map()
  const windows = []
  let ready

  const app = {
    // Development, so the overlay document comes from the doubled dev server and no `dist` has to
    // exist for this test to run.
    isPackaged: false,
    whenReady: () => new Promise(resolve => { ready = resolve }),
    on: (name, callback) => { events[name] = callback },
    quit: vi.fn(),
    setAsDefaultProtocolClient: vi.fn(() => true),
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
  const net = { fetch: vi.fn(async () => new Response(DEV_DOCUMENT, { status: 200 })) }
  class WebContentsView {}
  class BrowserWindow {
    constructor(options) {
      this.options = options
      this.listeners = {}
      this.destroyed = false
      this.webContents = {
        session: { setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn() },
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
    // The panel window going away is the event the overlay must survive while the app runs.
    closed() { this.destroyed = true; for (const name of ['closed']) this.listeners[name]?.() }
    static getAllWindows() { return windows }
    static fromWebContents(sender) { return windows.find(window => window.webContents === sender) ?? null }
  }
  const boundaries = {
    electron: { app, BrowserWindow, WebContentsView, protocol, ipcMain, safeStorage: {}, net },
    '@clerk/electron': { createClerkBridge: vi.fn(() => ({ cleanup: vi.fn(), isPrimaryInstance: true })) },
    'electron-store': class Store {},
    './clerk-storage.cjs': {
      createTokenStorage: vi.fn(() => ({ persistence: 'encrypted', logout: vi.fn(), preserve: vi.fn() })),
    },
  }
  vm.runInNewContext(readFileSync(filename, 'utf8'), {
    require: name => Object.hasOwn(boundaries, name) ? boundaries[name] : require(name),
    __dirname: path.dirname(filename),
    process: { argv: ['electron', '.', '--livefy-dev'], platform: 'linux', defaultApp: false, execPath: '/bin/electron' },
    console,
  }, { filename })

  const frame = { url: 'http://127.0.0.1:5173/' }
  const window = () => windows[0]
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
  const dispose = () => {
    events['will-quit']?.()
    rmSync(userData, { recursive: true, force: true })
  }

  return {
    events, handlers, windows, window, trusted, invoke, dispose,
    ready: async () => { ready?.(); await Promise.resolve() },
  }
}

async function booted() {
  const booted = bootstrap()
  disposers.push(booted.dispose)
  await booted.ready()
  return booted
}

it('refuses the overlay channel for an untrusted sender or with arguments', async () => {
  const h = await booted()
  const handler = h.handlers.get('livefy:overlay-url')
  expect(handler).toBeTypeOf('function')
  const sender = h.window().webContents
  const frame = { url: 'http://127.0.0.1:5173/' }
  sender.mainFrame = frame
  for (const event of [
    { sender: {}, senderFrame: frame },
    { sender, senderFrame: { url: frame.url } },
    { sender, senderFrame: { url: 'livefy://renderer/' } },
    { sender, senderFrame: null },
  ]) {
    expect(() => handler(event)).toThrow('Denied')
  }
  expect(() => h.invoke('livefy:overlay-url', '/overlay')).toThrow('Denied')
})

it('exposes the one URL the loopback server accepts, on the overlay policy', async () => {
  const h = await booted()
  const url = await h.invoke('livefy:overlay-url')
  // The shape the operator copies into the encoder: loopback, one route, no token of its own.
  expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/overlay$/)
  expect(url).not.toContain('token')

  const response = await get(url)
  expect(response.status).toBe(200)
  expect(response.headers['content-security-policy']).toBe(overlayPolicy.OVERLAY_META_CSP)
  // Development wiring: the document is the dev server's, with its modules made absolute.
  expect(response.body).toContain(`src="${overlayPolicy.DEV_SERVER_ORIGIN}/electron/overlay-page.js"`)
})

it('keeps serving the overlay after the panel window is closed', async () => {
  const h = await booted()
  const url = await h.invoke('livefy:overlay-url')
  h.window().closed()
  expect((await get(url)).status).toBe(200)
})

it('carries the URL over the preload bridge and nothing else', async () => {
  const exposeClerkBridge = vi.fn()
  const exposeInMainWorld = vi.fn()
  const invoke = vi.fn(() => Promise.resolve('http://127.0.0.1:4391/overlay'))
  vm.runInNewContext(readFileSync(new URL('./preload.cjs', import.meta.url), 'utf8'), {
    require: name => name === 'electron'
      ? { contextBridge: { exposeInMainWorld }, ipcRenderer: { invoke, on: vi.fn(), off: vi.fn() } }
      : { exposeClerkBridge },
  })
  const [, api] = exposeInMainWorld.mock.calls.find(([name]) => name === 'livefyOverlay')
  expect(Object.keys(api)).toEqual(['url'])
  // The bridge takes no address of its own: whatever arguments it is handed, one channel is asked.
  expect(await api.url('/overlay', 4391)).toBe('http://127.0.0.1:4391/overlay')
  expect(invoke).toHaveBeenCalledWith('livefy:overlay-url')
  expect(invoke).toHaveBeenCalledOnce()
})