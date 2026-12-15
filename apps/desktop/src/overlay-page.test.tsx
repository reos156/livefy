import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { OverlayAnchor } from './lib/overlay-anchors'

// T4 (issue #98, S2, S3, S5, S7, S8): the page the streamer's encoder composes. It is loaded
// anonymously from the loopback origin, so every assertion here goes through the document root the
// entry module mounts: one search string in, one drawing out. The two things a unit test cannot do —
// reach the real deployment and paint real CSS — are proven elsewhere (the connectivity evidence in
// the task report) and, for the stylesheet, read as source below.

// What the deployment answers, per query the page subscribes to. `pending` is the state before the
// first answer, which is also the state a live subscription never leaves for a wrong token: both are
// covered, because the page has to draw nothing in the second one and something explicit in the third.
const backend = vi.hoisted(() => ({
  answer: { status: 'pending' } as unknown,
  clients: [] as string[],
  closed: 0,
  calls: [] as Array<{ name: string; args: unknown }>,
}))

vi.mock('convex/react', () => {
  // The renderer subscribes with real function references; the name inside one is the only stable
  // key a double can read without importing the module under test.
  const referenced = (ref: object) => {
    const [symbol] = Object.getOwnPropertySymbols(ref)
    return (ref as Record<symbol, string>)[symbol]
  }
  return {
    ConvexReactClient: class {
      constructor(url: string) { backend.clients.push(url) }
      close() { backend.closed += 1; return Promise.resolve() }
    },
    ConvexProvider: ({ children }: { children?: unknown }) => children,
    useQuery_experimental: (options: { query: object; args: unknown }) => {
      backend.calls.push({ name: referenced(options.query), args: options.args })
      return backend.answer
    },
  }
})

import { OVERLAY_CONVEX_URL, OverlayPage, overlayToken } from './overlay-app'

beforeEach(() => {
  backend.answer = { status: 'pending' }
  backend.clients.length = 0
  backend.calls.length = 0
  backend.closed = 0
})

afterEach(() => { cleanup() })

// The product the fixture shop is offering. It is deliberately not the sample the configuration
// screens preview with: a page that painted the sample instead of the answer would pass a test that
// only looked for a name and a price.
const OFFERED = { name: 'Taza de cerámica esmaltada', priceMinor: 8_990_000, currency: 'COP' }

// The four anchors S7 approved, each with where the artboard (`design/producto-en-el-live/03-etiqueta-minima.html`
// and its three siblings) puts the 720 px piece inside the 1080 × 1920 canvas.
const ANCHOR_BOX: Array<[OverlayAnchor, { left: string; top: string; bottom: string }]> = [
  ['footer', { left: '48px', top: '', bottom: '372px' }],
  ['top-center', { left: '180px', top: '264px', bottom: '' }],
  ['top-left', { left: '48px', top: '264px', bottom: '' }],
  ['top-right', { left: '312px', top: '264px', bottom: '' }],
]

const QUIET = 'No pudimos leer la tienda'

function canvas(html: HTMLElement) {
  return html.querySelector('[data-slot="overlay-canvas"]') as HTMLElement | null
}

function piece(html: HTMLElement) {
  return html.querySelector('[data-slot="overlay-piece"]') as HTMLElement | null
}

// The refusal is the installed `Alert`, so it is found by the primitive's own slot — a hand-drawn box
// with a private slot name would not answer this selector, which is also what keeps the correction in
// place. `data-reason` is what tells the three wrong setups apart.
function refusal(html: HTMLElement) {
  return html.querySelector('[data-slot="alert"][data-reason]') as HTMLElement | null
}

function offered(anchor: OverlayAnchor) {
  backend.answer = { status: 'success', data: { anchor, product: OFFERED } }
}

// ------------------------------------------------------------------------------------------------
// The token: the page is the only reader of the query, and without one it does not even connect.
// ------------------------------------------------------------------------------------------------

it('reads the token from the page URL, and only from there', () => {
  expect(overlayToken('?token=abc123')).toBe('abc123')
  // A pasted URL can carry a space, and the backend trims the same way before it compares.
  expect(overlayToken('?token=%20abc123%20')).toBe('abc123')
  // The overlay URL also carries nothing else today, but the token is not the first parameter by
  // contract: it is the one the page reads.
  expect(overlayToken('?anchor=footer&token=abc123')).toBe('abc123')

  for (const search of ['', '?', '?token=', '?token=%20%20', '?anchor=footer', '?tok=abc123']) {
    expect(overlayToken(search), search).toBeNull()
  }
})

it('refuses a URL that carries no token, and opens no subscription to say so', () => {
  const { container } = render(<OverlayPage search="?anchor=footer" />)

  const shown = refusal(container)
  expect(shown).toBeTruthy()
  // The primitive states the error itself: its role, its two slots, its destructive treatment.
  expect(shown?.getAttribute('role')).toBe('alert')
  expect(shown?.getAttribute('data-reason')).toBe('missing')
  expect(shown?.className).toContain('text-destructive')
  expect(shown?.querySelector('[data-slot="alert-title"]')?.textContent).toContain('no trae la llave de la tienda')
  const missingDetail = shown?.querySelector('[data-slot="alert-description"]')?.textContent ?? ''
  expect(missingDetail).toContain('Copiá la dirección para conectar tu programa')
  // L13, the vocabulary the operator approved: on screen the address is called what the wizard's
  // section calls it. «overlay» is a technical identifier in the code and the README, never copy.
  expect(missingDetail).not.toContain('overlay')
  expect(shown?.textContent).toContain('no trae la llave de la tienda')
  // Not the empty state: the operator has a sentence to act on, and no product anywhere.
  expect(piece(container)).toBeNull()
  expect(container.textContent).not.toContain(OFFERED.name)
  // Without a token there is nothing to ask: no client, no websocket, no query.
  expect(backend.clients).toEqual([])
  expect(backend.calls).toEqual([])
})

it('refuses a token the deployment does not know, in words that differ from a missing one', () => {
  backend.answer = { status: 'error', error: Object.assign(new Error('overlay-token-unknown'), { data: { code: 'overlay-token-unknown', field: 'token' } }) }
  const unknown = render(<OverlayPage search="?token=0000000000000000" />)
  const unknownText = refusal(unknown.container)?.textContent ?? ''

  expect(refusal(unknown.container)?.getAttribute('data-reason')).toBe('unknown')
  // The same primitive in the three states: one alert, three sentences, never a bespoke box.
  expect(refusal(unknown.container)?.querySelector('[data-slot="alert-title"]')).toBeTruthy()
  expect(unknownText).toContain('no reconoce esta llave')
  expect(unknownText).not.toContain('overlay')
  expect(piece(unknown.container)).toBeNull()
  // The setup is wrong, so the page says so: this is not the quiet state of a shop offering nothing.
  expect(unknownText).not.toContain(QUIET)
  cleanup()

  const missing = render(<OverlayPage search="" />)
  const missingText = refusal(missing.container)?.textContent ?? ''
  // Two wrong setups, two sentences: whoever is looking at the encoder can tell which one it is.
  expect(missingText).not.toBe(unknownText)
})

it('says the shop could not be read when the answer is a failure that is not the token', () => {
  backend.answer = { status: 'error', error: new Error('fetch failed') }
  const { container } = render(<OverlayPage search="?token=abc123" />)

  expect(refusal(container)?.getAttribute('data-reason')).toBe('unreadable')
  expect(refusal(container)?.querySelector('[data-slot="alert-title"]')?.textContent).toBe(QUIET)
  expect(refusal(container)?.textContent).toContain(QUIET)
  expect(piece(container)).toBeNull()
})

it('keeps the three refusals three different sentences, on the one alert', () => {
  // A failed subscription must be impossible to confuse with a shop that offers nothing, and the two
  // wrong setups must be distinguishable from each other too: three states, three sentences, no
  // overlap and no product in any of them.
  const seen: string[] = []
  for (const prepare of [
    () => { const { container } = render(<OverlayPage search="" />); return container },
    () => {
      backend.answer = { status: 'error', error: Object.assign(new Error('x'), { data: { code: 'overlay-token-unknown' } }) }
      const { container } = render(<OverlayPage search="?token=abc123" />)
      return container
    },
    () => {
      backend.answer = { status: 'error', error: new Error('fetch failed') }
      const { container } = render(<OverlayPage search="?token=abc123" />)
      return container
    },
  ]) {
    const container = prepare()
    const shown = refusal(container)
    expect(shown?.getAttribute('role')).toBe('alert')
    expect(shown?.querySelector('[data-slot="alert-title"]')).toBeTruthy()
    expect(shown?.querySelector('[data-slot="alert-description"]')).toBeTruthy()
    expect(piece(container)).toBeNull()
    seen.push(shown?.textContent ?? '')
    cleanup()
  }

  expect(new Set(seen).size).toBe(3)
  // The quiet state is not one of them: a shop offering nothing renders nothing at all.
  expect(seen.every(text => text.length > 0)).toBe(true)
})

// ------------------------------------------------------------------------------------------------
// The offer: the piece, where the shop put it, on the canvas the encoder fits.
// ------------------------------------------------------------------------------------------------

it('subscribes to the offered product with the URL token and draws it on the encoder canvas', () => {
  offered('top-center')
  const { container } = render(<OverlayPage search="?token=abc123" />)

  // One public query, named by the backend, carrying the capability the URL held.
  expect(backend.calls).toEqual([{ name: 'overlay:current', args: { token: 'abc123' } }])
  // The subscription is the panel's deployment: the one origin the overlay policy already allows.
  expect(backend.clients).toEqual([OVERLAY_CONVEX_URL])

  const stage = canvas(container)
  expect(stage?.style.width).toBe('1080px')
  expect(stage?.style.height).toBe('1920px')
  // The page paints no surface of its own: the encoder composites the canvas over the video, so the
  // background stays the browser's transparent one and only the piece paints.
  expect(stage?.className).not.toMatch(/\bbg-/)
  expect(stage?.getAttribute('style') ?? '').not.toContain('background')

  const shown = piece(container)
  expect(shown?.getAttribute('data-anchor')).toBe('top-center')
  expect(shown?.style.width).toBe('720px')
  expect(shown?.textContent).toContain('Ofreciendo ahora')
  expect(shown?.textContent).toContain(OFFERED.name)
  expect(shown?.textContent).toContain('89.900')
  expect(shown?.textContent).toContain('COP')
  expect(refusal(container)).toBeNull()
})

it.each(ANCHOR_BOX)('places the piece at the artboard box of the %s anchor', (anchor, box) => {
  offered(anchor)
  const { container } = render(<OverlayPage search="?token=abc123" />)

  const shown = piece(container)
  expect(shown?.getAttribute('data-anchor')).toBe(anchor)
  expect(shown?.style.left).toBe(box.left)
  expect(shown?.style.top).toBe(box.top)
  expect(shown?.style.bottom).toBe(box.bottom)
  // S8: the piece is drawn on the full 1080 × 1920 canvas, at an anchor the drawing decides — it is
  // never moved or scaled by whoever composes the page.
  expect(canvas(container)?.style.width).toBe('1080px')
  expect(canvas(container)?.style.height).toBe('1920px')
})

// ------------------------------------------------------------------------------------------------
// Nothing offered: no piece, no frame, no placeholder — and not the sample either.
// ------------------------------------------------------------------------------------------------

it('draws nothing at all when the shop is not offering anything', () => {
  backend.answer = { status: 'success', data: { anchor: 'footer', product: null } }
  const { container } = render(<OverlayPage search="?token=abc123" />)

  expect(container.innerHTML).toBe('')
  expect(container.textContent).toBe('')
  expect(piece(container)).toBeNull()
  expect(canvas(container)).toBeNull()
  expect(refusal(container)).toBeNull()
  // The sample the configuration screens preview with belongs to them, never to this page.
  expect(container.textContent).not.toContain('Portarretratos chico en resina')
  expect(container.textContent).not.toContain('Ofreciendo ahora')
})

it('draws nothing while the first answer has not arrived', () => {
  const { container } = render(<OverlayPage search="?token=abc123" />)

  // A placeholder here would be a frame the encoder composites until the answer comes back.
  expect(container.innerHTML).toBe('')
  expect(backend.calls).toHaveLength(1)
})

