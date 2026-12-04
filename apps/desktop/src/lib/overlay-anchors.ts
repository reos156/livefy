// O1 (issue #98), S7: the four anchors the operator approved — «al pie», «arriba al centro», «arriba a
// la izquierda» and «arriba a la derecha» — and the copy that names each one where the screen offers it.
//
// The list is closed for the same reason the backend closes it (`convex/lib/overlay.ts`, T1): a fifth
// position is a drawing nobody approved, not a value to accept and ignore. The union is declared on both
// sides on purpose — the renderer must not import a Convex module to read its own settings, and a
// backend module must not import the renderer's — so both name the same four values and the validator
// answers for the same list the menu offers.
export const overlayAnchors = ['footer', 'top-center', 'top-left', 'top-right'] as const
export type OverlayAnchor = (typeof overlayAnchors)[number]

/**
 * What a shop that never declared an anchor is read as: «al pie», the position the piece was drawn in
 * first. Absent is silence, not an error — every shop stored before this setting existed declared none,
 * and the reading is what keeps that silence meaningful instead of a row to migrate (S7).
 */
export const DEFAULT_OVERLAY_ANCHOR: OverlayAnchor = 'footer'

/**
 * Each anchor as the menu offers it: the position's name and where it sits inside the live. The record
 * is typed against the closed list so a fifth anchor cannot be offered without its sentence, and a
 * renamed one breaks the typecheck instead of painting an empty row.
 */
export const overlayAnchorCopy: Record<OverlayAnchor, { name: string; where: string }> = {
  footer: { name: 'Al pie', where: 'Cerca del pulgar, lejos de la cabecera.' },
  'top-center': { name: 'Arriba al centro', where: 'Franja alta, sin tapar producto ni cara.' },
  'top-left': { name: 'Arriba a la izquierda', where: 'Alineada con el bloque de quien transmite.' },
  'top-right': { name: 'Arriba a la derecha', where: 'La zona de fondo más limpia del live.' },
}