// @vitest-environment node
import { createRequire } from 'node:module'
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { build } from 'vite'
import { afterEach, expect, it, vi } from 'vitest'

// The overlay origin (S1, S6 of T3): a plain http page an encoder outside the app composes, so every
// assertion here is about the boundary — the one route, the one method, the loopback address, its
// own policy, and the fact that the page's token is not this server's business.

const require = createRequire(import.meta.url)
const overlay = require('./overlay-server.cjs')
const overlayPolicy = require('./overlay-csp.cjs')
const panelPolicy = require('./csp-policy.cjs')

const DOCUMENT = '<!doctype html><html><body>overlay fixture</body></html>'
const CSP = 'content-security-policy'
const servers = []

afterEach(async () => {
  for (const server of servers.splice(0)) await server.close()
})

async function withFixture(run) {
  // Only this runner-owned directory is removed, including on assertion failure.
  const owned = await mkdtemp(path.join(tmpdir(), 'livefy-overlay-test-'))
  try {
    await run(owned)
  } finally {
    await rm(owned, { recursive: true, force: true })
  }
}

// A raw request, so the path the server sees is the path this test wrote: fetch() normalizes `..`
// away before it leaves the client, which is exactly the traversal this file has to prove is refused.
function call(port, { method = 'GET', target = overlay.OVERLAY_ROUTE, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const request = http.request({ host: overlay.OVERLAY_HOST, port, method, path: target, headers }, response => {
      const chunks = []
      response.on('data', chunk => chunks.push(chunk))
      response.on('end', () => resolve({
        status: response.statusCode,
        headers: response.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      }))
    })
    request.on('error', reject)
    request.end()
  })
}

// The request line written straight on the socket, which is the only way to send a target the client
// library would otherwise normalize for us (an absolute-form one).
function rawStatusLine(port, requestText) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: overlay.OVERLAY_HOST, port }, () => socket.write(requestText))
    let received = ''
    socket.setTimeout(2000, () => { socket.destroy(); reject(new Error('no answer')) })
    socket.on('data', chunk => {
      received += chunk.toString('utf8')
      if (!received.includes('\r\n')) return
      socket.destroy()
      resolve(received.split('\r\n')[0])
    })
    socket.on('error', reject)
  })
}

async function serve(document = async () => ({ body: DOCUMENT, policy: overlayPolicy.OVERLAY_CSP }), options = {}) {
  const server = await overlay.startOverlayServer({ document, port: 0, ...options })
  servers.push(server)
  return server
}

function originsOf(policy) {
  return policy.match(/https?:\/\/[^ ;"*]+|https:\/\/\*[^ ;"]+|wss?:\/\/[^ ;"]+/g) ?? []
}

// ------------------------------------------------------------------------------------------------
// The policy: its own, narrower than the panel's, and never the panel's relaxed.
// ------------------------------------------------------------------------------------------------

it('carries its own policy, shipped in the document and delivered by the build transform', () => {
  const html = readFileSync(new URL('../overlay.html', import.meta.url), 'utf8')
  const meta = html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)[1]
  expect(meta).toBe(overlayPolicy.OVERLAY_META_CSP)
  // The panel's document and policy are not this document's: two modules, two origins.
  expect(panelPolicy.META_CSP).not.toBe(overlayPolicy.OVERLAY_META_CSP)
  expect(overlayPolicy.overlayCsp(html).match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)[1])
    .toBe(overlayPolicy.OVERLAY_CSP)
  expect(() => overlayPolicy.overlayCsp('<html>no policy here</html>')).toThrow('overlay-csp.cjs')
})

it('reaches only the deployment origins the panel already allows', () => {
  const overlayOrigins = originsOf(overlayPolicy.OVERLAY_CSP)
  const panelConnect = panelPolicy.PRODUCTION_CSP.match(/(?:^|;\s*)connect-src ([^;]+)/)[1].split(/\s+/).filter(Boolean)
  for (const origin of overlayOrigins) expect(panelConnect, origin).toContain(origin)
  expect(overlayOrigins).toEqual([
    'https://polite-parrot-887.convex.cloud',
    'wss://polite-parrot-887.convex.cloud',
    'https://polite-parrot-887.convex.site',
  ])
})

it('keeps the packaged policy free of the development origins and of inline or eval scripts', () => {
  const policy = overlayPolicy.OVERLAY_CSP
  expect(policy).not.toContain(overlayPolicy.DEV_SERVER_ORIGIN)
  expect(policy).not.toContain(overlayPolicy.DEV_SOCKET_ORIGIN)
  expect(policy).not.toContain('unsafe-eval')
  expect(policy.match(/(?:^|;\s*)script-src ([^;]+)/)[1].trim()).toBe("'self'")
  expect(policy.startsWith("default-src 'none'; ")).toBe(true)
  expect(policy).toContain("object-src 'none'")
  expect(policy).toContain("base-uri 'none'")
  expect(policy).toContain("form-action 'none'")
  expect(policy).toContain("frame-ancestors 'none'")
  expect(policy).not.toContain('unsafe-inline; script')
  expect(panelPolicy.PRODUCTION_CSP).not.toBe(policy)
  // The panel's own document stays frameable by nothing in particular; this refusal is the
  // overlay's, because a framed loopback origin is a liveness probe and a positioned overlay.
  expect(panelPolicy.PRODUCTION_CSP).not.toContain('frame-ancestors')
})

// ------------------------------------------------------------------------------------------------
// The one route and the one method.
// ------------------------------------------------------------------------------------------------

it.each([
  ['/overlay', true],
  ['/overlay?token=secret', true],
  ['/overlay?', true],
  ['/overlay/', false],
  ['/overlayx', false],
  ['/Overlay', false],
  ['/overlay.html', false],
  ['/overlay/../secret', false],
  ['/overlay/../../etc/passwd', false],
  ['/../overlay', false],
  ['/index.html', false],
  ['/assets/app.js', false],
  ['/', false],
  ['//overlay', false],
  ['http://evil.test/overlay', false],
  ['%2foverlay', false],
])('matches the request target %s: %s', (target, expected) => {
  expect(overlay.isOverlayRequest({ method: 'GET', url: target })).toBe(expected)
})

it('answers only GET on the one route', () => {
  for (const method of ['HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'TRACE']) {
    expect(overlay.isOverlayRequest({ method, url: overlay.OVERLAY_ROUTE })).toBe(false)
  }
})

it('serves the document at the URL it exposes, with its own policy as a header', async () => {
  const server = await serve()
  expect(server.url).toBe(`http://127.0.0.1:${server.address.port}/overlay`)

  const response = await call(server.address.port)
  expect(response.status).toBe(200)
  expect(response.body).toBe(DOCUMENT)
  expect(response.headers[CSP]).toBe(overlayPolicy.OVERLAY_CSP)
  expect(response.headers['content-type']).toBe('text/html; charset=utf-8')
  expect(response.headers['cache-control']).toBe('no-store')
  expect(response.headers['x-content-type-options']).toBe('nosniff')
  // The token travels in this URL, so the page must not hand that URL to anyone else.
  expect(response.headers['referrer-policy']).toBe('no-referrer')
})

it('accepts the token in the query without reading, validating or logging it', async () => {
  const document = vi.fn(async () => ({ body: DOCUMENT, policy: overlayPolicy.OVERLAY_CSP }))
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const server = await serve(document)
  try {
    for (const target of ['/overlay?token=abc123', '/overlay?token=other-token&x=1']) {
      const response = await call(server.address.port, { target })
      // The token is the page's business: the same document comes back whatever it says.
      expect(response.status).toBe(200)
      expect(response.body).toBe(DOCUMENT)
    }
    expect(document).toHaveBeenCalledTimes(2)
    // No request is logged at all, which is why a query string cannot end up in a log.
    expect(log).not.toHaveBeenCalled()
  } finally {
    log.mockRestore()
  }
})

it('answers 404 for every other path, including traversal and absolute-form targets', async () => {
  const server = await serve()
  const targets = [
    '/', '/overlay/', '/overlayx', '/overlay.html', '/index.html', '/assets/app.js',
    '/overlay/../secret', '/overlay/../../etc/passwd', '/../overlay', '//overlay',
    'http://evil.test/overlay', '/%2e%2e/overlay', '/overlay%00',
  ]
  for (const target of targets) {
    const response = await call(server.address.port, { target })
    expect(response.status, target).toBe(404)
    expect(response.body, target).toBe('')
    // Refusals carry the policy too: nothing here is served without one.
    expect(response.headers[CSP], target).toBe(overlayPolicy.OVERLAY_CSP)
  }
})

it('answers 404 for every other method and reads no document for them', async () => {
  const document = vi.fn(async () => ({ body: DOCUMENT, policy: overlayPolicy.OVERLAY_CSP }))
  const server = await serve(document)
  for (const method of ['HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
    const response = await call(server.address.port, { method, target: '/overlay?token=abc123' })
    expect(response.status, method).toBe(404)
  }
  expect(document).not.toHaveBeenCalled()
})

it('answers a foreign Host and Origin with the page and no CORS grant', async () => {
  const server = await serve()
  const response = await call(server.address.port, {
    headers: { Host: 'evil.test', Origin: 'https://evil.test' },
  })
  expect(response.status).toBe(200)
  // Liveness only: the page comes back, and another origin's script cannot read a byte of it.
  expect(response.headers['access-control-allow-origin']).toBeUndefined()
  expect(response.headers['content-security-policy']).toContain("frame-ancestors 'none'")
})

it('answers 404 to an absolute-form request target written straight on the socket', async () => {
  const server = await serve()
  for (const target of ['http://evil.test/overlay', 'http://evil.test/assets/app.js']) {
    expect(await rawStatusLine(server.address.port, `GET ${target} HTTP/1.1\r\nHost: evil.test\r\n\r\n`)).toBe('HTTP/1.1 404 Not Found')
  }
})

// ------------------------------------------------------------------------------------------------
// The document's own assets: a packaged page with a refused bundle draws nothing at all.
// ------------------------------------------------------------------------------------------------

it('serves one asset of the build output per request, and nothing outside it', async () => {
  await withFixture(async owned => {
    const assets = path.join(owned, 'assets')
    await mkdir(path.join(assets, 'nested'), { recursive: true })
    await writeFile(path.join(owned, 'overlay.html'), '<html>overlay</html>')
    await writeFile(path.join(assets, 'index-A1b2C3.js'), 'export default 1')
    await writeFile(path.join(assets, 'index-D4e5F6.css'), 'html{margin:0}')
    await writeFile(path.join(assets, 'geist-W7x8Y9.woff2'), 'font')
    // A link planted in the build output: the name is valid, the real path is not inside it.
    const outside = path.join(owned, 'outside.js')
    await writeFile(outside, 'not a build asset')
    await symlink(outside, path.join(assets, 'escape.js'))
    const server = await serve(
      overlay.overlayDocument({ development: false, distDir: owned }),
      { assetsDir: assets },
    )

    for (const [target, type, body] of [
      ['/assets/index-A1b2C3.js', 'text/javascript; charset=utf-8', 'export default 1'],
      ['/assets/index-D4e5F6.css', 'text/css; charset=utf-8', 'html{margin:0}'],
      ['/assets/geist-W7x8Y9.woff2', 'font/woff2', 'font'],
    ]) {
      const response = await call(server.address.port, { target })
      expect(response.status, target).toBe(200)
      expect(response.body, target).toBe(body)
      expect(response.headers['content-type'], target).toBe(type)
      expect(response.headers[CSP], target).toBe(overlayPolicy.OVERLAY_CSP)
    }

    for (const target of [
      // Containment: a link that resolves out of the build output, whatever its name looks like.
      '/assets/escape.js',
      // Traversal, an encoded separator, a parent link and a second segment never name a file.
      '/assets/../outside.js',
      '/assets/%2e%2e%2foutside.js',
      '/assets/..',
      '/assets/..%2foutside.js',
      '/assets/nested/index.js',
      '/assets/index-A1b2C3.js/../escape.js',
      // A directory, a dot-name, a missing file and a bare prefix answer the same 404.
      '/assets/nested',
      '/assets/.hidden',
      '/assets/missing.js',
      '/assets/',
      '/assets',
      '/assetsx/index.js',
    ]) {
      expect((await call(server.address.port, { target })).status, target).toBe(404)
    }
  })
})

it('serves every ref the packaged document emits, so a built overlay can run', async () => {
  await withFixture(async owned => {
    const root = fileURLToPath(new URL('..', import.meta.url))
    // The real build, the real config: both documents, exactly as `bun run build` produces them, into
    // a runner-owned directory — nothing of the app's dist is touched. The config is the project's
    // own on purpose. The real build emits a shared chunk beside the overlay entry
    // (`assets/overlay-piece-*.js`, referenced as a `modulepreload`), and a test that fed Rollup a
    // single entry would never see that ref: if the chunk or the preload stopped being emitted, a
    // walk over the entry and the stylesheet alone would still pass.
    await build({ root, logLevel: 'silent', build: { outDir: owned, emptyOutDir: true } })
    const server = await serve(
      overlay.overlayDocument({ development: false, distDir: owned }),
      { assetsDir: path.join(owned, 'assets') },
    )

    const page = await call(server.address.port)
    expect(page.status).toBe(200)
    const refs = [...page.body.matchAll(/(?:src|href)="([^"]+)"/g)].map(match => match[1])
    // The document is not self-contained: every ref it emits is this origin's, and a 404 for any of
    // them is a page that draws nothing (a bundle that 404s runs no script at all) or draws it
    // unstyled. The preloaded chunk is checked as a ref of the document, so its disappearance is a
    // failure here and not a silently smaller list.
    expect(refs.length, refs.join(', ')).toBeGreaterThanOrEqual(3)
    expect(refs.filter(ref => ref.endsWith('.js')).length, refs.join(', ')).toBeGreaterThanOrEqual(2)
    expect(refs.filter(ref => ref.endsWith('.css'))).toHaveLength(1)
    const preloads = [...page.body.matchAll(/rel="modulepreload"[^>]*href="([^"]+)"/g)].map(match => match[1])
    expect(preloads.length, refs.join(', ')).toBeGreaterThanOrEqual(1)
    for (const ref of preloads) expect(refs, ref).toContain(ref)

    const types = { '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' }
    for (const ref of refs) {
      const target = new URL(ref, server.url).pathname
      const response = await call(server.address.port, { target })
      expect(response.status, target).toBe(200)
      expect(response.body.length, target).toBeGreaterThan(0)
      const expected = types[path.extname(target)]
      expect(expected, `${target} is a script or a stylesheet`).toBeDefined()
      expect(response.headers['content-type'], target).toBe(expected)
      expect(response.headers[CSP], target).toBe(overlayPolicy.OVERLAY_CSP)
    }

    // The route answers the document's own refs and nothing else: a plausible-looking name invented
    // inside the build output is the same 404 as a refusal, not a directory listing.
    for (const target of ['/assets/overlay-invented-Z9y8X7.js', '/assets/overlay-invented-Z9y8X7.css']) {
      const response = await call(server.address.port, { target })
      expect(response.status, target).toBe(404)
      expect(response.body, target).toBe('')
    }
  })
}, 180_000)

it('refuses a name the shape gate rejects even when that real file exists in the build output', async () => {
  await withFixture(async owned => {
    const assets = path.join(owned, 'assets')
    await mkdir(assets, { recursive: true })
    await writeFile(path.join(owned, 'overlay.html'), '<html>overlay</html>')
    // Real files, inside the build output, whose names the shape gate refuses: a name containing a
    // parent link and a dot-name. The real-path containment would serve both — they resolve inside
    // the directory — so this proves the name check is a rule of its own and not a convenience over
    // the disk check that would fall back to answering whatever happens to be there.
    await writeFile(path.join(assets, 'a..b.js'), 'served only if the shape gate is not a rule')
    await writeFile(path.join(assets, '.dot.js'), 'served only if the shape gate is not a rule')
    const server = await serve(
      overlay.overlayDocument({ development: false, distDir: owned }),
      { assetsDir: assets },
    )

    for (const target of ['/assets/a..b.js', '/assets/.dot.js']) {
      const response = await call(server.address.port, { target })
      expect(response.status, target).toBe(404)
      expect(response.body, target).toBe('')
      expect(response.headers[CSP], target).toBe(overlayPolicy.OVERLAY_CSP)
    }
  })
})

it('refuses a link to an absolute path and a link to a directory planted in the build output', async () => {
  await withFixture(async owned => {
    const assets = path.join(owned, 'assets')
    await mkdir(assets, { recursive: true })
    // Two links a build output should never hold, with valid flat names: one resolves to a system
    // file, the other to a system directory. Both are outside the build output, so both are the same
    // 404 as a missing asset — the real-path check, not the name, is what refuses them.
    await symlink('/etc/passwd', path.join(assets, 'passwd.js'))
    await symlink('/etc', path.join(assets, 'etc'))
    const server = await serve(
      overlay.overlayDocument({ development: false, distDir: owned }),
      { assetsDir: assets },
    )

    for (const target of ['/assets/passwd.js', '/assets/etc']) {
      const response = await call(server.address.port, { target })
      expect(response.status, target).toBe(404)
      expect(response.body, target).toBe('')
    }
  })
})

it('refuses a bad name before any disk call, and an escaping link after realpath but before readFile', async () => {
  await withFixture(async owned => {
    const assets = path.join(owned, 'assets')
    await mkdir(assets, { recursive: true })
    await writeFile(path.join(assets, 'index-A1b2C3.js'), 'export default 1')
    // A link planted in the build output with a name the shape gate accepts: only the real-path
    // check can refuse it, and the order of the two disk calls is what this test is about.
    const outside = path.join(owned, 'outside.js')
    await writeFile(outside, 'not a build asset')
    await symlink(outside, path.join(assets, 'escape.js'))
    const server = await serve(
      overlay.overlayDocument({ development: false, distDir: owned }),
      { assetsDir: assets },
    )

    // The same `node:fs/promises` object the server holds, so the spies see the calls it makes.
    const fsPromises = require('node:fs/promises')
    const realpath = vi.spyOn(fsPromises, 'realpath')
    const readFile = vi.spyOn(fsPromises, 'readFile')
    try {
      // The name check comes first: a target it refuses performs no disk call at all, which is why a
      // traversal cannot reach the filesystem even as a failed lookup.
      for (const target of ['/assets/a..b.js', '/assets/../outside.js', '/assets/%2e%2e%2foutside.js', '/assets/nested/index.js']) {
        const response = await call(server.address.port, { target })
        expect(response.status, target).toBe(404)
        expect(response.body, target).toBe('')
      }
      expect(realpath, 'no realpath for a refused name').not.toHaveBeenCalled()
      expect(readFile, 'no readFile for a refused name').not.toHaveBeenCalled()

      // A name the gate accepts but whose real path leaves the build output is refused right after
      // `realpath` resolves it: the file is never opened, so nothing outside is read.
      const escaped = await call(server.address.port, { target: '/assets/escape.js' })
      expect(escaped.status).toBe(404)
      expect(escaped.body).toBe('')
      expect(realpath, 'the containment check resolves the real path').toHaveBeenCalled()
      expect(readFile, 'an escaping link is never read').not.toHaveBeenCalled()
    } finally {
      readFile.mockRestore()
      realpath.mockRestore()
    }
  })
})

// ------------------------------------------------------------------------------------------------
// The address it binds.
// ------------------------------------------------------------------------------------------------

function lanAddress() {
  for (const addresses of Object.values(os.networkInterfaces())) {
    for (const address of addresses ?? []) {
      if (address.family === 'IPv4' && !address.internal) return address.address
    }
  }
  return null
}

it('binds loopback only, and no LAN interface answers on that port', async () => {
  const server = await serve()
  const bound = server.address
  expect(bound.address).toBe(overlay.OVERLAY_HOST)
  expect(bound.family).toBe('IPv4')
  expect(bound.port).toBeGreaterThan(0)

  const lan = lanAddress()
  if (lan === null) return
  // Whoever else is on the same network must not reach the overlay page.
  const reached = await new Promise(resolve => {
    const socket = net.connect({ host: lan, port: bound.port })
    socket.setTimeout(2000)
    socket.on('connect', () => { socket.destroy(); resolve(true) })
    socket.on('timeout', () => { socket.destroy(); resolve(false) })
    socket.on('error', () => resolve(false))
  })
  expect(reached).toBe(false)
})

it('falls back to a free port when the fixed one is taken, and still serves', async () => {
  const first = await serve()
  const second = await serve(async () => ({ body: DOCUMENT, policy: overlayPolicy.OVERLAY_CSP }), { port: first.address.port })
  expect(second.address.port).not.toBe(first.address.port)
  expect((await call(second.address.port)).status).toBe(200)
})

it('stops answering once it is closed', async () => {
  const server = await serve()
  await server.close()
  await expect(call(server.address.port)).rejects.toThrow()
})

it('answers 503 when the document cannot be read, without echoing the request', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    const server = await serve(async () => { throw new Error('the development server answered 500') })
    const response = await call(server.address.port, { target: '/overlay?token=abc123' })
    expect(response.status).toBe(503)
    expect(response.body).toBe('')
    expect(response.headers[CSP]).toBe(overlayPolicy.OVERLAY_CSP)
    expect(log).toHaveBeenCalledOnce()
    expect(log.mock.calls[0][0]).not.toContain('abc123')
  } finally {
    log.mockRestore()
  }
})

// ------------------------------------------------------------------------------------------------
// Where the document comes from: the built file in a packaged app, the dev server in development.
// ------------------------------------------------------------------------------------------------

it('reads the built document per request in a packaged app', async () => {
  await withFixture(async owned => {
    await writeFile(path.join(owned, 'overlay.html'), '<html>first build</html>')
    const document = overlay.overlayDocument({ development: false, distDir: owned })
    const server = await serve(document)

    const first = await call(server.address.port)
    expect(first.body).toBe('<html>first build</html>')
    expect(first.headers[CSP]).toBe(overlayPolicy.OVERLAY_CSP)

    // A rebuild is what the next request sees: nothing is cached behind the encoder's back.
    await writeFile(path.join(owned, 'overlay.html'), '<html>second build</html>')
    expect((await call(server.address.port)).body).toBe('<html>second build</html>')
  })
})

it('answers 503 in a packaged app that has not built the overlay document', async () => {
  await withFixture(async owned => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const server = await serve(overlay.overlayDocument({ development: false, distDir: owned }))
      const response = await call(server.address.port)
      expect(response.status).toBe(503)
      expect(response.body).toBe('')
    } finally {
      log.mockRestore()
    }
  })
})

it('serves the development document from the dev server, with its modules made absolute', async () => {
  const devDocument = [
    '<!doctype html><html><head>',
    '<link rel="stylesheet" href="/src/overlay.css" />',
    '<link rel="icon" href="//cdn.test/icon.png" />',
    '<link rel="icon" href="relative.png" />',
    '</head><body>',
    '<script type="module" src="/@vite/client"></script>',
    '<script type="module" src="/electron/overlay-page.js"></script>',
    '</body></html>',
  ].join('')
  const fetchDocument = vi.fn(async () => new Response(devDocument, { status: 200 }))
  const server = await serve(overlay.overlayDocument({ development: true, distDir: '/unused', fetchDocument }))

  const response = await call(server.address.port)
  expect(fetchDocument).toHaveBeenCalledWith(`${overlayPolicy.DEV_SERVER_ORIGIN}/overlay.html`)
  expect(response.status).toBe(200)
  expect(response.headers[CSP]).toBe(overlayPolicy.OVERLAY_META_CSP)
  // Root-absolute dev URLs would otherwise resolve against this origin, which serves one path.
  expect(response.body).toContain(`src="${overlayPolicy.DEV_SERVER_ORIGIN}/@vite/client"`)
  expect(response.body).toContain(`src="${overlayPolicy.DEV_SERVER_ORIGIN}/electron/overlay-page.js"`)
  expect(response.body).toContain(`href="${overlayPolicy.DEV_SERVER_ORIGIN}/src/overlay.css"`)
  // A URL that already names its origin is left exactly as it is.
  expect(response.body).toContain('href="//cdn.test/icon.png"')
  expect(response.body).toContain('href="relative.png"')
})

it('answers 503 when the dev server refuses the document', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    const fetchDocument = vi.fn(async () => new Response('', { status: 500 }))
    const server = await serve(overlay.overlayDocument({ development: true, distDir: '/unused', fetchDocument }))
    expect((await call(server.address.port)).status).toBe(503)
  } finally {
    log.mockRestore()
  }
})