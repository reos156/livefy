// The loopback origin the overlay page lives on.
//
// The overlay is composed by an encoder outside this app (TikTok LIVE Studio's Link source, OBS's
// Browser source), so it cannot live behind the livefy:// scheme: that scheme resolves only inside
// the app, and a packaged build has no Vite dev server to fall back on. Main owns this server and
// serves the page over plain http instead, in both modes, from one URL.
//
// The server is deliberately poor:
//   * loopback only — bound to 127.0.0.1 and verified after binding, so nothing on the LAN reaches
//     the page and no interface choice is up to the caller;
//   * one document and the assets that document itself names — the page is a document, not a tree:
//     there is no directory to list, no lookup by extension and no path that names an arbitrary
//     file. `/overlay` answers the built document; `/assets/<name>` answers one file of the build's
//     own output directory, and only after the resolved real path is proven to stay inside it
//     (electron/protocol.cjs makes the same containment check for the panel). Without that second
//     route a packaged app draws nothing: the built document references its bundle and stylesheet,
//     and a document with a 404 bundle runs no script at all;
//   * stateless about the token — the overlay token travels in the page URL, the page reads it and
//     spends it against Convex (T1). Nothing here parses, validates, stores or logs it, and no
//     request is logged at all, which is also why a query string cannot end up in a log.
//
// Its lifetime is the app's, not the panel window's: it is started before any window and closed on
// quit, so a closed panel does not take the page away while the app is still running.
const http = require('node:http')
const path = require('node:path')
const fs = require('node:fs/promises')
const { DEV_SERVER_ORIGIN, OVERLAY_CSP, OVERLAY_META_CSP } = require('./overlay-csp.cjs')

const OVERLAY_HOST = '127.0.0.1'
const OVERLAY_ROUTE = '/overlay'
// A fixed port keeps the URL an operator pasted into the encoder pointed at the app across
// restarts. If it is taken — a second instance, or something else on the machine — the server takes
// whatever free port the OS gives it instead of refusing to serve at all.
const OVERLAY_PORT = 4391

const HTML = 'text/html; charset=utf-8'
const TEXT = 'text/plain; charset=utf-8'
// The build's own output directory, relative to the served document: Vite writes `base: './'`, so a
// packaged document references `./assets/<hash>.js` and the browser asks this origin for
// `/assets/<hash>.js`.
const ASSETS_PREFIX = '/assets/'
// One flat name of the build output: no separator, no percent-encoding, no parent link, and nothing
// that starts with a dot. The shape is checked before anything touches the disk, and the resolved
// real path is checked again after.
const ASSET_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const ASSET_TYPES = {
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
}

function overlayUrl(port) {
  return `http://${OVERLAY_HOST}:${port}${OVERLAY_ROUTE}`
}

/**
 * One document route, one method, matched literally on the request target before any URL
 * normalization. `/overlay` and `/overlay?…` only: normalizing first would let `/x/../overlay` reach
 * the route, and nothing needs a second spelling of the one path. An absolute-form target
 * (`GET http://host/overlay`) does not start with the route and is refused like everything else.
 */
function isOverlayRequest(request) {
  if (request.method !== 'GET') return false
  const target = typeof request.url === 'string' ? request.url : ''
  if (!target.startsWith(OVERLAY_ROUTE)) return false
  const rest = target.slice(OVERLAY_ROUTE.length)
  return rest === '' || rest.startsWith('?')
}

/**
 * The name of one build asset the request asks for, or null. The target is read literally, so a
 * traversal, an encoded separator, a second segment or an absolute-form target never produces a
 * name at all — there is no rewriting and no decoding step that could turn one into a file.
 */
function overlayAssetName(request) {
  if (request.method !== 'GET') return null
  const target = typeof request.url === 'string' ? request.url : ''
  if (!target.startsWith(ASSETS_PREFIX)) return null
  const rest = target.slice(ASSETS_PREFIX.length)
  const query = rest.indexOf('?')
  const name = query === -1 ? rest : rest.slice(0, query)
  if (!ASSET_NAME.test(name) || name.includes('..')) return null
  return name
}

/**
 * Vite serves the development document with root-absolute URLs (`/@vite/client`,
 * `/electron/overlay-page.js`), which a browser would resolve against the loopback origin — an
 * origin that answers the document and its own build assets, and no dev module graph at all. Making
 * them absolute against the dev server keeps the module graph, and every import inside it, on the
 * origin Vite can serve.
 */
function absolutizeDocument(html, origin) {
  // Protocol-relative URLs (`//host/x`) are left alone: they name another origin already.
  return html.replace(/\b(src|href)="(\/(?!\/)[^"]*)"/g, (_match, attribute, target) => `${attribute}="${origin}${target}"`)
}

/**
 * The document of the document route, read per request so the next request sees a rebuild. Packaged:
 * the built dist/overlay.html, whose meta tag the build transform already rewrote to the packaged
 * policy. Development: the document the Vite dev server serves, because the module graph is only
 * reachable there.
 */
function overlayDocument({ development, distDir, fetchDocument }) {
  if (!development) {
    const document = path.join(distDir, 'overlay.html')
    return async () => ({ body: await fs.readFile(document, 'utf8'), policy: OVERLAY_CSP })
  }
  const document = `${DEV_SERVER_ORIGIN}/overlay.html`
  return async () => {
    const response = await fetchDocument(document)
    if (!response.ok) throw new Error(`the development server answered ${response.status}`)
    return { body: absolutizeDocument(await response.text(), DEV_SERVER_ORIGIN), policy: OVERLAY_META_CSP }
  }
}

function send(response, status, { body = '', policy = OVERLAY_CSP, type = TEXT } = {}) {
  response.writeHead(status, {
    'Content-Type': type,
    'Content-Length': Buffer.byteLength(body),
    'Content-Security-Policy': policy,
    // The page is served fresh to whichever encoder asks: a cached overlay would be a stale token.
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    // The overlay token is part of the page URL, and that URL must not travel to anyone else.
    'Referrer-Policy': 'no-referrer',
    // Liveness only: nothing this origin answers is readable by another page's script.
    'Cross-Origin-Resource-Policy': 'same-origin',
  })
  response.end(body)
}

function contentType(name) {
  return ASSET_TYPES[path.extname(name).toLowerCase()] ?? 'application/octet-stream'
}

// Two limits of this route are known and deliberately not fixed: both need write access to the build
// output or to the socket, and neither serves a byte of data. They are recorded here because this is
// where the asset route reads from the disk, and a reader who finds the behaviour should not have to
// rediscover why.
//   * a FIFO planted in dist/assets makes `fs.readFile` wait for a writer, so that one request hangs
//     until the encoder gives up. Other requests are unaffected — one socket, one promise each — and
//     nothing is served by it; the containment check cannot tell a FIFO from a file without reading.
//   * a request line above Node's own header limit is answered with a bare `431` by the http parser
//     before this handler is ever called, so the 404 and the policy header below do not apply to it.
//     Nothing is served, and no handler of ours can answer earlier than the parser.

/**
 * One file of the build's own output directory, by the name the document itself uses — and only
 * after its real path is proven to stay inside that directory. The name check is what refuses
 * traversal, encoded separators and absolute-form targets before the disk is touched; the real-path
 * check is what refuses a symlink planted in the build output, exactly as electron/protocol.cjs
 * does for the panel. A missing file, an escaping one and a directory are all the same 404.
 */
async function serveAsset(response, assetsDir, name) {
  try {
    const base = await fs.realpath(assetsDir)
    const file = await fs.realpath(path.join(base, name))
    const relative = path.relative(base, file)
    if (relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('outside the build output')
    send(response, 200, { body: await fs.readFile(file), policy: OVERLAY_CSP, type: contentType(file) })
  } catch {
    send(response, 404)
  }
}

function createRequestHandler(document, assetsDir) {
  return (request, response) => {
    if (isOverlayRequest(request)) {
      document().then(
        ({ body, policy }) => send(response, 200, { body, policy, type: HTML }),
        // The request target is not part of this line: a query string is the key, and it is never
        // logged. A building app that has not produced dist/overlay.html yet lands here.
        error => {
          console.error(`Unable to serve the overlay page: ${error.message}`)
          send(response, 503)
        },
      )
      return
    }
    const name = overlayAssetName(request)
    if (name === null) {
      send(response, 404)
      return
    }
    void serveAsset(response, assetsDir, name)
  }
}

function listen(server, port) {
  return new Promise((resolve, reject) => {
    const failed = error => {
      server.off('listening', listening)
      reject(error)
    }
    const listening = () => {
      server.off('error', failed)
      resolve()
    }
    server.once('error', failed)
    server.once('listening', listening)
    // `exclusive` keeps a second process from sharing the port behind the app's back.
    server.listen({ host: OVERLAY_HOST, port, exclusive: true })
  })
}

async function listenLoopback(server, port) {
  try {
    await listen(server, port)
  } catch (error) {
    if (error.code !== 'EADDRINUSE' || port === 0) throw error
    await listen(server, 0)
  }
  const address = server.address()
  if (address.address !== OVERLAY_HOST) {
    // A server that came up on anything but loopback is not the server this task allows.
    await new Promise(resolve => { server.close(() => resolve()) })
    throw new Error(`The overlay server bound ${address.address} instead of ${OVERLAY_HOST}`)
  }
  return address
}

/**
 * Starts the server and answers what it is serving: `url` is the page to copy into the encoder,
 * `address` is where it is bound (loopback, and the port actually in use after a fallback), and
 * `close` stops it. `assetsDir` is the build output directory the document's own refs live in — the
 * one directory the asset route will read from, and never anything outside it. Nothing here knows
 * what a window is.
 */
function startOverlayServer({ document, assetsDir, port = OVERLAY_PORT }) {
  const server = http.createServer(createRequestHandler(document, assetsDir))
  return listenLoopback(server, port).then(address => ({
    url: overlayUrl(address.port),
    address,
    close: () => new Promise(resolve => {
      // An encoder keeps its connection open; close() alone would wait for it to go away.
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections()
      server.close(() => resolve())
    }),
  }))
}

module.exports = {
  OVERLAY_HOST,
  OVERLAY_PORT,
  OVERLAY_ROUTE,
  ASSETS_PREFIX,
  overlayUrl,
  isOverlayRequest,
  overlayAssetName,
  absolutizeDocument,
  overlayDocument,
  createRequestHandler,
  startOverlayServer,
}