// O1 (issue #98), S1: the address the operator carries out of the app and pastes into the encoder.
//
// Two facts of two processes compose it: main serves the page on its own loopback origin (T3), and the
// shop owns the token that gates what it publishes (T1). Neither is stored here and neither is sent
// anywhere: the address is a credential the operator copies, whoever holds it reads the shop's offer,
// and the only way to take it out of circulation is a new token.
//
// The bridge is absent in the browser build, which is not an error to hide: reading the address fails,
// and the screen says so instead of painting an empty field.

/** The sentence the screen paints when the shell never answered the address of the overlay. */
export const OVERLAY_LINK_READ_ERROR =
  'No pudimos leer la dirección del overlay. Cerrá y volvé a abrir la configuración para intentarlo de nuevo.'

/** The sentence the screen paints when the address could not reach the clipboard. */
export const OVERLAY_LINK_COPY_ERROR =
  'No pudimos copiar la dirección. Copiala a mano: seleccioná el texto y pegala en el codificador.'

/** The sentence the screen paints when a new address could not be generated. */
export const OVERLAY_LINK_ROTATE_ERROR =
  'No pudimos generar una dirección nueva. La que ya tenías sigue siendo la que funciona.'

/**
 * What the configuration screen knows about the address: the shell's answer is asynchronous, so the
 * row paints one of three states and never a half-read value.
 */
export type OverlayLink =
  | { state: 'loading' }
  | { state: 'failed' }
  | { state: 'ready'; url: string }

/**
 * The address itself: the page main serves plus the shop's token, which is what the page reads from
 * its own query string. Composed in one place so the URL shown and the URL copied cannot differ.
 */
export function overlayLinkUrl(baseUrl: string, token: string): string {
  return `${baseUrl}?token=${token}`
}

/** The one address main is serving, from the bridge that carries it and nothing else. */
export async function readOverlayBaseUrl(): Promise<string> {
  const bridge = typeof window === 'undefined' ? undefined : window.livefyOverlay
  if (!bridge) throw new Error('overlay-url-unavailable')
  return await bridge.url()
}

/**
 * Puts the address on the OS clipboard, through the shell: the panel's permission handler grants the
 * renderer nothing, so `navigator.clipboard` is refused in the packaged app and main owns the write.
 */
export async function copyOverlayLink(url: string): Promise<void> {
  const bridge = typeof window === 'undefined' ? undefined : window.livefyOverlayCopy
  if (!bridge) throw new Error('overlay-clipboard-unavailable')
  await bridge.write(url)
}