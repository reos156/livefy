// @vitest-environment node
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import { expect, it } from 'vitest'
import { OVERLAY_CONVEX_URL } from './overlay-app'

// T4 (issue #98, S5, S7, S8, S9), the part a browser test cannot read: the overlay document and the
// stylesheet it ships. The page is composed by an encoder outside the app, so its transparency, its
// size and its motion are promises made in CSS — this file reads them as the source they are, in the
// node environment where the document's own files resolve like files.
const overlayCss = readFileSync(new URL('../electron/overlay-page.css', import.meta.url), 'utf8')
const overlayDocument = readFileSync(new URL('../overlay.html', import.meta.url), 'utf8')
const overlayTheme = readFileSync(new URL('./theme.css', import.meta.url), 'utf8')
const require = createRequire(import.meta.url)
const overlayPolicy = require('../electron/overlay-csp.cjs')
const overlay = require('../electron/overlay-server.cjs')

it('paints a transparent 1080 × 1920 canvas and nothing else', () => {
  // S8: the page is the full canvas, and the streamer only fits the source to it.
  expect(overlayCss).toContain('width: 1080px')
  expect(overlayCss).toContain('height: 1920px')
  // The encoder composites this over the video: every pixel the page does not paint must be the
  // browser's, not a surface of ours. The entry stylesheet and the document both stay transparent.
  expect(overlayCss).toContain('background: transparent')
  expect(overlayCss).toContain('overflow: hidden')
  expect(overlayDocument).not.toMatch(/<body[^>]*style=/)
})

it('honours prefers-reduced-motion for the entrance of the piece', () => {
  const reduced = overlayCss.match(/@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}/)
  expect(reduced?.[1]).toContain('animation: none')
  // There is motion to refuse in the first place: the entrance the chosen direction draws.
  expect(overlayCss).toContain('animation: overlay-enter 200ms ease-out both')
})

it('resolves the design system’s tokens from the one file the panel reads them from', () => {
  // The piece paints semantic tokens; the overlay document resolves them from the panel's own file,
  // so the two documents cannot be two slightly different design systems.
  expect(overlayCss).toContain('@import "../src/theme.css"')
  expect(overlayTheme).toContain('--primary: oklch(0.9347 0.1825 120.5229)')
  expect(overlayTheme).toMatch(/\.dark \{[\s\S]*--primary/)
})

it('reaches only the deployment its own policy already allows, and no other origin', () => {
  const connect: string[] = overlayPolicy.OVERLAY_CSP.match(/(?:^|;\s*)connect-src ([^;]+)/)[1].split(/\s+/).filter(Boolean)
  const endpoint = new URL(OVERLAY_CONVEX_URL)
  expect(connect).toContain(endpoint.origin)
  expect(connect).toContain(`wss://${endpoint.host}`)
  // T4 adds no origin to the policy: the three the deployment answers on are still the whole list.
  expect(connect.filter(origin => origin.includes('convex'))).toEqual([
    'https://polite-parrot-887.convex.cloud',
    'wss://polite-parrot-887.convex.cloud',
    'https://polite-parrot-887.convex.site',
  ])
})

it('mounts one host for the page and drops the placeholder it shipped with', () => {
  expect(overlayDocument).toContain('<div id="overlay"></div>')
  expect(overlayDocument).not.toContain('data-overlay="placeholder"')
  // The document still carries the policy the build rewrites and the route sends as a header.
  expect(overlayDocument).toContain(`content="${overlayPolicy.OVERLAY_META_CSP}"`)
  expect(overlayDocument).toContain('src="/electron/overlay-page.js"')
})
// The packaged document is not self-contained: it asks the loopback origin for its entry bundle, its
// stylesheet, and the chunk the panel and the overlay share. A ref this server cannot name is a page
// that draws nothing in the encoder, so the whole build is run the way the app ships it and every ref
// it emits is checked against the route's own rule — the two entries are built together on purpose,
// because that is the build that splits the shared chunk out.
it('emits a packaged overlay document whose every ref the loopback asset route can serve', async () => {
  const root = fileURLToPath(new URL('..', import.meta.url))
  const owned = await mkdtemp(path.join(tmpdir(), 'livefy-overlay-refs-'))
  try {
    await build({ root, logLevel: 'silent', build: { outDir: owned, emptyOutDir: true } })

    const document = await readFile(path.join(owned, 'overlay.html'), 'utf8')
    // The build transform rewrote the meta tag: this is the packaged policy, not the dev one.
    expect(document).toContain(`content="${overlayPolicy.OVERLAY_CSP}"`)
    expect(document).not.toContain(overlayPolicy.DEV_SERVER_ORIGIN)

    const refs = [...document.matchAll(/(?:src|href)="([^"]+)"/g)].map(match => match[1])
    // The entry script, the stylesheet, and at least one more bundle: the shared chunk the two
    // documents split out. A single-ref page would be a page with no styles at all.
    expect(refs.length).toBeGreaterThanOrEqual(3)
    expect(refs.filter(ref => ref.endsWith('.css'))).toHaveLength(1)
    expect(refs.filter(ref => ref.endsWith('.js')).length).toBeGreaterThanOrEqual(2)

    for (const ref of refs) {
      const target = new URL(ref, 'http://127.0.0.1:4391/overlay').pathname
      expect(target.startsWith(overlay.ASSETS_PREFIX), ref).toBe(true)
      // No separator, no parent link, no dot-name: the route's own name rule, which is what a chunk
      // named with a subdirectory would fail.
      expect(overlay.overlayAssetName({ method: 'GET', url: target }), ref).not.toBeNull()
      // And the file it names is really in the build output the server reads.
      expect((await readFile(path.join(owned, 'assets', path.basename(target)))).byteLength, ref).toBeGreaterThan(0)
    }
  } finally {
    // Only this runner-owned directory is removed, including on assertion failure.
    await rm(owned, { recursive: true, force: true })
  }
}, 180_000)
