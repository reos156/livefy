import { ConvexProvider, ConvexReactClient, useQuery_experimental } from 'convex/react'
import { makeFunctionReference } from 'convex/server'
import { useEffect, useMemo, type ReactNode } from 'react'
import { OverlayPiece, OVERLAY_HEIGHT, OVERLAY_WIDTH, type OverlayProduct } from './components/overlay-piece'
import { Alert, AlertDescription, AlertTitle } from './components/ui/alert'
import type { OverlayAnchor } from './lib/overlay-anchors'
import { overlaySlots } from './lib/overlay-regions'

// O1 (issue #98), T4: the page the streamer's encoder composes over the video — TikTok LIVE Studio's
// Link source, OBS's Browser source. It is loaded anonymously from its own loopback origin
// (electron/overlay-server.cjs) with its own CSP (electron/overlay-csp.cjs), so it has no Clerk, no
// session and no auth boundary: the token in its own URL is the whole credential (S1), and this file
// is the only reader of that query.
//
// It draws four states, and they are not the same thing (S2, S4):
//   * a product on offer   → `OverlayPiece`, in the slot the shop's anchor names (S7, S9, S11);
//   * nothing on offer     → nothing at all: no piece, no frame, no placeholder, not even a canvas.
//                            That is the ordinary state between offers and after the live ends.
//   * a missing token      → an explicit refusal, because that URL cannot ever show anything;
//   * an unknown token     → the same refusal with its own sentence, which is a setup to fix, not a
//                            quiet shop;
// and a fifth, which is not a state of the shop but of the network: an answer that failed for another
// reason says so instead of pretending the shop offers nothing.
//
// The subscription is a Convex reactive query, the same function the panel reads (`convex/overlay.ts`,
// T1): no polling, no timer, no second source of truth (S3). Whoever marks another product as offered,
// or stops offering, changes what this page draws without a reload.

/**
 * The deployment the panel already talks to. It is pinned and not read from the environment: the
 * overlay policy (electron/overlay-csp.cjs) names these origins statically, so a build that read a
 * different URL would request an origin the page's own CSP refuses — a blank canvas in the encoder
 * with no trace of why. One value, one policy, both checked by `src/overlay-page.test.ts` and
 * `electron/overlay-server.test.js`.
 */
export const OVERLAY_CONVEX_URL = 'https://polite-parrot-887.convex.cloud'

/**
 * What `overlay:current` answers (T1): the shop's anchor and the offer, or `null` when the shop is
 * offering nothing. The two shapes are copied from the published contract on purpose — the page does
 * not import a Convex module, so a field that drifts becomes a type error here instead of a piece
 * drawn with a missing price.
 */
export type OverlayView = { anchor: OverlayAnchor; product: OverlayProduct | null }

/**
 * The one public read this page makes. It needs no identity: the token is the credential, and the
 * backend refuses a missing, blank or unknown one with the stable code below before it reads anything.
 */
export const overlayCurrent = makeFunctionReference<'query', { token: string }, OverlayView>('overlay:current')

/** The code `convex/lib/overlay.ts` refuses an unknown token with, spelled once (T1). */
export const OVERLAY_TOKEN_UNKNOWN = 'overlay-token-unknown'

/**
 * The token this page presents, read from its own search string — the only place it lives. The server
 * that serves the document ignores the query and never logs it; the page is its only reader.
 *
 * A missing, blank or whitespace-only value is `null` rather than an empty string, because the two are
 * different facts: an empty token is a URL without a key, and the page can say that without asking
 * anyone. Nothing else is validated here — the token is minted on the backend in hex and the
 * comparison there is exact, so a value this page guesses wrong is simply an unknown one.
 */
export function overlayToken(search: string): string | null {
  const token = new URLSearchParams(search).get('token')?.trim() ?? ''
  return token.length === 0 ? null : token
}

// The three refusals the page can paint. `missing` and `unknown` are the two the feature names (S1,
// S2): both mean the setup is wrong, and each says which part. `unreadable` is not about the shop at
// all — it is the page saying it never got an answer — and it exists so a failed subscription cannot
// pass for the quiet "nothing on offer" state.
export type OverlayRefusalReason = 'missing' | 'unknown' | 'unreadable'

/**
 * How each refusal is read by the person looking at the encoder: what is wrong and what to do about
 * it. They are sentences for an operator, not for the live's audience — the refusal is painted on the
 * same canvas, so it must never be mistakable for an offer.
 */
export const OVERLAY_REFUSAL_COPY: Record<OverlayRefusalReason, { title: string; detail: string }> = {
  missing: {
    title: 'Esta dirección no trae la llave de la tienda',
    detail: 'Copiá la dirección para conectar tu programa desde la configuración de tu tienda y pegala completa en el programa con el que transmitís, con el token al final. Sin ese token la página no puede mostrar lo que estás ofreciendo.',
  },
  unknown: {
    title: 'La tienda no reconoce esta llave',
    detail: 'El token de esta dirección no existe o fue reemplazado, así que la página no va a mostrar ninguna oferta. Copiá de nuevo la dirección para conectar tu programa desde la configuración de tu tienda.',
  },
  unreadable: {
    title: 'No pudimos leer la tienda',
    detail: 'La página no recibió respuesta del servidor de Livefy. Revisá la conexión a internet y volvé a cargar la fuente en el programa con el que transmitís.',
  },
}

/**
 * Which refusal an error is. The token code is the backend's own (T1) and means the URL is wrong; any
 * other error is the page failing to read, which is a different sentence and a different next step.
 */
export function overlayRefusalReason(error: unknown): OverlayRefusalReason {
  const code = (error as { data?: { code?: string } })?.data?.code
  return code === OVERLAY_TOKEN_UNKNOWN ? 'unknown' : 'unreadable'
}

/**
 * The canvas the encoder fits to its own output (S8): 1080 × 1920, drawn once and never moved or
 * scaled by the page. It is transparent — the streamer's video is underneath, and only what the piece
 * paints has a surface — which is also why this is not `OverlayStage`: the scene under the piece is the
 * configuration screen's stand-in for a video frame, and there is a real video here.
 *
 * It is a container of slots all the same (S11): it draws no widget, it takes them as children, and
 * each widget places itself through the slot its anchor names (`lib/overlay-regions.ts`). The piece is
 * the one widget drawn on it today.
 */
function OverlayCanvas({ children }: { children: ReactNode }) {
  return <div
    data-slot="overlay-canvas"
    className="relative"
    style={{ width: OVERLAY_WIDTH, height: OVERLAY_HEIGHT }}
  >
    {children}
  </div>
}

/**
 * The refusal, painted where the operator can see it inside the encoder's source: below TikTok's own
 * header band (0–210 px, the same reason the top anchors start at 264 px) and inside the piece's
 * margins.
 *
 * It is the installed `Alert` — errors are not re-drawn here (`design/system.md`, «Status and errors»:
 * errors use the destructive Alert, and a primitive is not extended). The variant is the project's own
 * error treatment, `role="alert"` is the primitive's, and the title and the detail are its two slots.
 * Only the geometry is set at the call site, which is the one thing the system allows: this is a
 * 1080 px drawing, so its body size, border and radius are stated here instead of the app's 0.875rem
 * and 1px, which would be unreadable at source size.
 *
 * `data-reason` is what tells the three wrong setups apart for whoever is looking at the encoder.
 *
 * The box is the top slot of the stage (S11): a refusal has no anchor — there is no shop to read one
 * from — so it is painted in the band that is always free of TikTok's own chrome, taken from the same
 * map every widget uses instead of repeating the four numbers here.
 */
function OverlayRefusal({ reason }: { reason: OverlayRefusalReason }) {
  const { title, detail } = OVERLAY_REFUSAL_COPY[reason]
  return <Alert
    data-reason={reason}
    variant="destructive"
    className="absolute gap-5 rounded-3xl border-2 px-10 py-9"
    style={{ ...overlaySlots.top, boxShadow: '0 20px 48px rgba(0,0,0,.5)' }}
  >
    <AlertTitle className="text-[38px] leading-[1.2]">{title}</AlertTitle>
    <AlertDescription className="text-[24px] leading-[1.45]">{detail}</AlertDescription>
  </Alert>
}

/**
 * The subscription, and the one place the four states are decided. `useQuery_experimental` is the
 * object form of `useQuery`: it answers the failure instead of throwing it, which is what lets an
 * unknown token become a sentence the operator reads rather than an empty canvas.
 *
 * `pending` draws nothing on purpose. A placeholder while the first answer travels would be a frame
 * the encoder composites over the video in a state the shop never declared.
 */
function OverlayOffer({ token }: { token: string }) {
  const answer = useQuery_experimental({ query: overlayCurrent, args: { token } })

  if (answer.status === 'pending') return null
  if (answer.status === 'error') {
    return <OverlayCanvas><OverlayRefusal reason={overlayRefusalReason(answer.error)} /></OverlayCanvas>
  }

  const { anchor, product } = answer.data
  // S2 and S4: nothing on offer is nothing drawn. The piece is never left behind with the last
  // product, and the sample the configuration screens preview with is never a fallback here — the
  // product is passed explicitly so the component's default cannot stand in for an answer.
  if (product === null) return null
  return <OverlayCanvas><OverlayPiece anchor={anchor} product={product} /></OverlayCanvas>
}

/**
 * The anonymous session: one Convex client for this document, created only once a token exists — a
 * page without a key opens no socket to say so. It is closed when the component goes away, because the
 * client holds a websocket and a reconnect timer that nothing else would stop.
 */
function OverlaySession({ token }: { token: string }) {
  const client = useMemo(() => new ConvexReactClient(OVERLAY_CONVEX_URL), [])
  useEffect(() => () => { void client.close() }, [client])
  return <ConvexProvider client={client}><OverlayOffer token={token} /></ConvexProvider>
}

/**
 * The document's root: what `electron/overlay-page.js` mounts. It takes the search string as a value
 * instead of reading `window.location` itself, so the page can be rendered as what it is — a function
 * of the URL it was served with.
 */
export function OverlayPage({ search }: { search: string }) {
  const token = overlayToken(search)
  if (token === null) return <OverlayCanvas><OverlayRefusal reason="missing" /></OverlayCanvas>
  return <OverlaySession token={token} />
}