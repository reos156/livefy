// @vitest-environment node
import { createRequire } from 'node:module'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { afterEach, expect, it, vi } from 'vitest'

// S1 (issue #98): the operator copies the overlay address out of the app, and the copy has to work in
// the packaged build, where the panel's permission handler grants the renderer nothing — so
// `navigator.clipboard` is refused there and the write is a clipboard write in main, behind the same
// trusted-sender rule every privileged channel uses. The only proof of that is to boot main as it
// ships, ask the channel a renderer asks, and read what reached the clipboard.
//
// It lives here, beside the renderer's own suite, because the renderer half of the same capability is
// what these two assertions close: the screen hands over the address it painted, and main writes
// exactly that string — the page it serves, with the token — and nothing else.

const require = createRequire(import.meta.url)
const filename = fileURLToPath(new URL('../electron/main.cjs', import.meta.url))
// Main's own sibling modules are required by relative name, so they have to resolve from the
// directory main ships in and not from this file's.
const electronRequire = createRequire(path.join(path.dirname(filename), 'main.cjs'))

const DEV_DOCUMENT = [
  '<!doctype html><html><body>',
  '<script type="module" src="/electron/overlay-page.js"></script>',
  '</body></html>',
].join('')

const TOKEN = '9f2c4b6a'.repeat(8)

const disposers: Array<() => void> = []

afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose()
})

function bootstrap() {
  const userData = mkdtempSync(path.join(tmpdir(), 'livefy-overlay-copy-'))
  const events: Record<string, () => void> = {}
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const windows: any[] = []
  let ready: (() => void) | undefined

  const app = {
    // Development, so the overlay document comes from the doubled dev server and no `dist` has to
    // exist for this test to run.
    isPackaged: false,
    whenReady: () => new Promise<void>(resolve => { ready = resolve }),
    on: (name: string, callback: () => void) => { events[name] = callback },
    quit: vi.fn(),
    setAsDefaultProtocolClient: vi.fn(() => true),
    getPath: (name: string) => {
      if (name !== 'userData') throw new Error(`unexpected path: ${name}`)
      return userData
    },
  }
  const protocol = { registerSchemesAsPrivileged: vi.fn(), handle: vi.fn(), unhandle: vi.fn() }
  const ipcMain = {
    handle: vi.fn((name: string, callback: (...args: unknown[]) => unknown) => handlers.set(name, callback)),
    removeHandler: vi.fn((name: string) => handlers.delete(name)),
  }
  const net = { fetch: vi.fn(async () => new Response(DEV_DOCUMENT, { status: 200 })) }
  // The one capability this file is about: the OS clipboard of the machine running the app.
  const clipboard = { writeText: vi.fn() }
  class WebContentsView {}
  class BrowserWindow {
    options: unknown
    listeners: Record<string, () => void> = {}
    destroyed = false
    webContents: any
    constructor(options: unknown) {
      this.options = options
      this.webContents = {
        session: { setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn() },
        setWindowOpenHandler: vi.fn(),
        send: vi.fn(),
        zoomFactor: 1,
        on: (name: string, callback: () => void) => { this.listeners[name] = callback },
      }
      windows.push(this)
    }
    maximize() {}
    loadURL() { return Promise.resolve() }
    isDestroyed() { return this.destroyed }
    on(name: string, callback: () => void) { this.listeners[name] = callback }
    static getAllWindows() { return windows }
    static fromWebContents(sender: unknown) { return windows.find(window => window.webContents === sender) ?? null }
  }
  const boundaries: Record<string, unknown> = {
    electron: { app, BrowserWindow, WebContentsView, protocol, ipcMain, safeStorage: {}, net, clipboard },
    '@clerk/electron': { createClerkBridge: vi.fn(() => ({ cleanup: vi.fn(), isPrimaryInstance: true })) },
    'electron-store': class Store {},
    './clerk-storage.cjs': {
      createTokenStorage: vi.fn(() => ({ persistence: 'encrypted', logout: vi.fn(), preserve: vi.fn() })),
    },
  }
  vm.runInNewContext(readFileSync(filename, 'utf8'), {
    require: (name: string) => Object.hasOwn(boundaries, name)
      ? boundaries[name]
      : name.startsWith('.') ? electronRequire(name) : require(name),
    __dirname: path.dirname(filename),
    process: { argv: ['electron', '.', '--livefy-dev'], platform: 'linux', defaultApp: false, execPath: '/bin/electron' },
    console,
  }, { filename })

  const frame = { url: 'http://127.0.0.1:5173/' }
  const sender = () => windows[0].webContents
  const trusted = () => {
    const webContents = sender()
    webContents.mainFrame = frame
    return { sender: webContents, senderFrame: frame }
  }
  const invoke = (channel: string, ...args: unknown[]) => {
    const handler = handlers.get(channel)
    expect(handler, channel).toBeTypeOf('function')
    return (handler as (...rest: unknown[]) => unknown)(trusted(), ...args)
  }
  const dispose = () => {
    events['will-quit']?.()
    rmSync(userData, { recursive: true, force: true })
  }

  return {
    clipboard, handlers, invoke, trusted, sender, dispose,
    ready: async () => { ready?.(); await Promise.resolve() },
  }
}

async function booted() {
  const booted = bootstrap()
  disposers.push(booted.dispose)
  await booted.ready()
  return booted
}

it('writes the address of the page it serves, token included, to the OS clipboard', async () => {
  const h = await booted()
  const address = `${await h.invoke('livefy:overlay-url')}?token=${TOKEN}`

  await h.invoke('livefy:overlay-copy-url', address)

  expect(h.clipboard.writeText).toHaveBeenCalledTimes(1)
  expect(h.clipboard.writeText).toHaveBeenCalledWith(address)
})

it('refuses any other sender, shape or text without touching the clipboard', async () => {
  const h = await booted()
  const url = await h.invoke('livefy:overlay-url') as string
  const address = `${url}?token=${TOKEN}`
  const handler = h.handlers.get('livefy:overlay-copy-url')
  expect(handler).toBeTypeOf('function')
  const webContents = h.sender()
  webContents.mainFrame = { url: 'http://127.0.0.1:5173/' }

  // The sender rule every privileged channel shares, checked before the argument is even read.
  for (const event of [
    { sender: {}, senderFrame: webContents.mainFrame },
    { sender: webContents, senderFrame: { url: 'http://127.0.0.1:5173/' } },
    { sender: webContents, senderFrame: null },
  ]) {
    expect(() => (handler as any)(event, address)).toThrow('Denied')
  }

  // And the argument is an address of this very server, with a token of the shape it mints: anything
  // else is refused instead of being written, so the channel is not a general clipboard write.
  for (const value of [
    url,
    `${url}?token=not-a-token`,
    `${url}?token=${TOKEN.slice(1)}`,
    `${url}?token=${TOKEN.toUpperCase()}`,
    `${url}?token=${TOKEN}\n`,
    `${url.replace(/:\d+\//, ':1/')}?token=${TOKEN}`,
    'texto cualquiera',
    undefined,
    42,
  ]) {
    await expect(h.invoke('livefy:overlay-copy-url', value)).rejects.toThrow('Denied')
  }
  // A missing or a second argument never reaches the clipboard either: the channel carries one
  // address, so a caller cannot smuggle anything beside it.
  expect(() => h.invoke('livefy:overlay-copy-url')).toThrow('Denied')
  expect(() => h.invoke('livefy:overlay-copy-url', address, url)).toThrow('Denied')
  expect(h.clipboard.writeText).not.toHaveBeenCalled()
})

it('answers nothing back: the address is not echoed to the renderer', async () => {
  const h = await booted()
  const address = `${await h.invoke('livefy:overlay-url')}?token=${TOKEN}`

  expect(await h.invoke('livefy:overlay-copy-url', address)).toBeUndefined()
})