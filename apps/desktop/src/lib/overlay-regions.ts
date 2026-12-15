import type { OverlayAnchor } from './overlay-anchors'

// O1 (issue #98), S11: the page is a stage with slots, not a piece at a coordinate. This file is the
// one table that answers "where inside the canvas is a widget", so that the product piece of today and
// the event notifications of the next iteration are placed by the same map instead of by a CSS rule
// each.
//
// Two things are deliberately separate here:
//   * a **slot** is a rectangle of the 1080 × 1920 canvas — the band a widget can take;
//   * an **anchor** is the persisted value the operator chose (S7), read as a slot plus where inside it
//     the widget sits.
// The data does not change: `footer`, `top-center`, `top-left` and `top-right` stay the values stored
// in `shops.overlayAnchor` and offered by the menu (`lib/overlay-anchors.ts`), which is why nothing
// here needs a deploy — only the names of the drawing are new.

/** The canvas the encoder fits to its own output (S8): the page is this size and is never scaled by us. */
export const OVERLAY_WIDTH = 1080
export const OVERLAY_HEIGHT = 1920

/**
 * A rectangle of the canvas, hung from one vertical edge (`top` or `bottom`) so it does not depend on
 * the height of whatever is drawn inside it: the piece grows with the product's name, and a slot that
 * pinned its own height would either clip it or leave a gap the design never drew.
 */
export type OverlaySlotRect = {
  /** Distance from the canvas' left edge. */
  left: number
  /** How wide the band is — the room a widget has, not the width of any widget. */
  width: number
  /** Distance from the canvas' top edge; the band hangs from there. */
  top?: number
  /** Distance from the canvas' bottom edge; the band rests on it. */
  bottom?: number
}

/**
 * The two bands the drawing leaves free, both 984 px wide with the piece's own 48 px margins. They are
 * named after the part of the live they occupy, not after an anchor: today's anchors and the next
 * iteration's notifications live in the same two bands, and the names would lie if they spoke of one
 * family of widgets.
 */
export type OverlaySlotName = 'top' | 'foot'

export const overlaySlots: Record<OverlaySlotName, OverlaySlotRect> = {
  // 0–210 px is TikTok's own header (S7), so the band starts at 264 — where the three top anchors
  // already were — and it is one band, not three: the centred, the left and the right drawing are the
  // same free space with the widget aligned differently inside it.
  top: { left: 48, width: 984, top: 264 },
  // The foot band starts above the comment bar and the last button of the gift rail, at the 372 px the
  // bottom anchor already used.
  foot: { left: 48, width: 984, bottom: 372 },
}

/** Where inside its slot a widget sits; `start` is the slot's left edge, `end` its right one. */
export type OverlaySlotAlignment = 'start' | 'center' | 'end'

/**
 * Each anchor read as a slot of the stage (S11): which band it takes and where the widget sits inside
 * it. The record is typed against the closed list, so a fifth anchor cannot be added without saying
 * where it goes, and a renamed slot breaks the typecheck instead of painting nothing.
 *
 * The alignment is what reproduces the artboards exactly on a 720 px widget inside a 984 px band:
 * 48 + 0 = 48 for the left anchors, 48 + 132 = 180 for the centred one and 48 + 264 = 312 for the
 * right one.
 */
export const overlayAnchorSlots: Record<OverlayAnchor, { slot: OverlaySlotName; align: OverlaySlotAlignment }> = {
  footer: { slot: 'foot', align: 'start' },
  'top-center': { slot: 'top', align: 'center' },
  'top-left': { slot: 'top', align: 'start' },
  'top-right': { slot: 'top', align: 'end' },
}

/**
 * Where a widget of the given width sits when it takes the slot its anchor names. It returns exactly
 * what goes into a `style`, so a widget never recomputes a coordinate by hand: the offsets are
 * arithmetic on the slot, and the slot is data.
 */
export function overlayAnchorBox(anchor: OverlayAnchor, width: number): {
  left: number
  width: number
  top?: number
  bottom?: number
} {
  const { slot, align } = overlayAnchorSlots[anchor]
  const { left, width: slotWidth, top, bottom } = overlaySlots[slot]
  const offset = width > slotWidth
    ? 0
    : align === 'start'
      ? 0
      : align === 'center'
        ? (slotWidth - width) / 2
        : slotWidth - width
  return { left: left + offset, width, top, bottom }
}

/**
 * The slot an anchor leaves free: the offer at the foot frees the band above, and the offer in the band
 * above frees the foot. It is data today and draws nothing — S11 asks for the map to exist before the
 * notifications that need it, so the next iteration inherits it instead of inventing it under pressure.
 *
 * Read through `overlayAnchorSlots`, the complement always names the *other* band: the two families of
 * widgets never share a region, which is the whole reason there is no second position setting.
 */
export const complementaryAnchor: Record<OverlayAnchor, OverlayAnchor> = {
  footer: 'top-center',
  'top-center': 'footer',
  'top-left': 'footer',
  'top-right': 'footer',
}