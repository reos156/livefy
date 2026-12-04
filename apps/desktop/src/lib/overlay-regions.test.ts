import { expect, it } from 'vitest'
import { overlayAnchors, type OverlayAnchor } from './overlay-anchors'
import {
  complementaryAnchor,
  OVERLAY_HEIGHT,
  OVERLAY_WIDTH,
  overlayAnchorBox,
  overlayAnchorSlots,
  overlaySlots,
} from './overlay-regions'

// T10 (issue #98, S11): the page is a stage with slots. Nothing here paints anything — the drawing is
// pinned by `src/overlay-page.test.tsx` and `src/shop-wizard.test.tsx`, unchanged — so what this file
// answers is the structure underneath it: every anchor reaches a region, every region is a rectangle of
// the canvas, and every anchor names the region that stays free while it is taken.

// The piece S9 drew is 720 px wide; the regions are wider than that on purpose, because they are the
// band a widget takes, not the widget itself.
const PIECE_WIDTH = 720

// The four boxes the artboards (`design/producto-en-el-live/03-etiqueta-minima.html` and its three
// siblings) put the piece at, in canvas pixels. The regions must reproduce them exactly: this is the
// no-visible-change claim stated as pure geometry, one level below the rendered page.
const ARTBOARD_BOX: Array<[OverlayAnchor, { left: number; top?: number; bottom?: number }]> = [
  ['footer', { left: 48, bottom: 372 }],
  ['top-center', { left: 180, top: 264 }],
  ['top-left', { left: 48, top: 264 }],
  ['top-right', { left: 312, top: 264 }],
]

it('gives every anchor a region, and gives no region an anchor the menu cannot offer', () => {
  // The map is total over the closed list (S7), in both directions: a fifth anchor without a region
  // must break here, and a region nobody can reach is a drawing nothing decides.
  expect(Object.keys(overlayAnchorSlots).sort()).toEqual([...overlayAnchors].sort())

  for (const anchor of overlayAnchors) {
    const { slot, align } = overlayAnchorSlots[anchor]
    expect(overlaySlots[slot], anchor).toBeTruthy()
    expect(['start', 'center', 'end'], anchor).toContain(align)
  }
})

it('keeps every region inside the canvas, hung from one edge', () => {
  for (const [name, rect] of Object.entries(overlaySlots)) {
    expect(rect.left, name).toBeGreaterThanOrEqual(0)
    expect(rect.width, name).toBeGreaterThan(0)
    expect(rect.left + rect.width, name).toBeLessThanOrEqual(OVERLAY_WIDTH)

    // One vertical edge, never both: a region hangs from the top band or rests on the foot. A
    // rectangle carrying two would be over-constrained and the second value would silently win.
    const edges = [rect.top, rect.bottom].filter((edge): edge is number => edge !== undefined)
    expect(edges, name).toHaveLength(1)
    expect(edges[0], name).toBeGreaterThanOrEqual(0)
    expect(edges[0], name).toBeLessThanOrEqual(OVERLAY_HEIGHT)
  }
})

it.each(ARTBOARD_BOX)('places a widget at the artboard box of the %s region', (anchor, box) => {
  expect(overlayAnchorBox(anchor, PIECE_WIDTH)).toEqual({ width: PIECE_WIDTH, ...box })
})

it('names, for every anchor, the free slot the next family of widgets inherits', () => {
  for (const anchor of overlayAnchors) {
    const free = complementaryAnchor[anchor]

    // One of the four approved values: the free slot is not a fifth position, it is the one the
    // operator's own choice left empty (S11).
    expect(overlayAnchors, anchor).toContain(free)
    // Never the anchor it complements — two widgets in one slot is the collision S11 forbids.
    expect(free, anchor).not.toBe(anchor)
    // And free for the reason that matters: it is a different region, not a second box inside the
    // one already taken. The offer at the foot leaves the band above; the band above leaves the foot.
    expect(overlayAnchorSlots[free].slot, anchor).not.toBe(overlayAnchorSlots[anchor].slot)
  }
})