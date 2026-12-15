import { ConvexError, v } from 'convex/values'
import type { Doc } from '../_generated/dataModel'

// O1 (issue #98), T1: the rules of the shop's overlay, kept beside the module that owns the
// functions — the same division `lib/products.ts` makes for the catalogue. Nothing here touches the
// environment or the network: it names the four approved anchors, it reads the one a shop declared,
// and it mints the capability token that gates the public read.

/**
 * S7: the four anchors the operator approved and the only values the setting accepts — «al pie»,
 * «arriba al centro», «arriba a la izquierda» and «arriba a la derecha». The list is closed on
 * purpose: the drawing of each anchor (and the 264 px the three top ones start at, because 0–210 is
 * TikTok's interface) belongs to the page, and a fifth position is a decision nobody made.
 */
export const overlayAnchors = ['footer', 'top-center', 'top-left', 'top-right'] as const
export type OverlayAnchor = (typeof overlayAnchors)[number]

/** The same four values as a validator, so the stored column and the published shape cannot drift. */
export const overlayAnchor = v.union(
  v.literal('footer'),
  v.literal('top-center'),
  v.literal('top-left'),
  v.literal('top-right'),
)

/**
 * What a shop that never declared an anchor is read as: «al pie», the position the piece was drawn
 * in first. Absent is silence, not an error — every shop stored before this change declared none,
 * and the reading is what keeps that silence meaningful instead of a row to migrate.
 */
export const DEFAULT_OVERLAY_ANCHOR: OverlayAnchor = 'footer'

/** The anchor the shop declared, or the default when it declared none. */
export function shopOverlayAnchor(shop: Doc<'shops'>): OverlayAnchor {
  return shop.overlayAnchor ?? DEFAULT_OVERLAY_ANCHOR
}

// The token is a capability: whoever holds it reads the shop's offer, and nothing else. 32 bytes
// from the platform's CSPRNG is the "unguessable" S1 asks for — a counter or a shop id in disguise
// would let a viewer walk the offers of every shop — and it is hex-encoded so it travels in a URL
// without escaping.
const TOKEN_BYTES = 32

/** A fresh overlay token: 64 hex characters, never derived from anything the shop already has. */
export function newOverlayToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(TOKEN_BYTES))
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
}

/**
 * The one refusal the public read makes: a missing, blank or unknown token is answered with the same
 * stable code, so a caller cannot tell "this token never existed" from "this token was rotated" —
 * both are "not yours", and neither is data. It lives here, beside the closed set of values above,
 * so the code is spelled in one place and the page translates one contract, the same way
 * `liveRequired` and `notInLineup` do for the catalogue.
 */
export function unknownOverlayToken(): never {
  throw new ConvexError({ code: 'overlay-token-unknown', field: 'token' })
}