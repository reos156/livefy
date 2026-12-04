import type { CSSProperties } from 'react'
import { cn } from 'cn'
import { type OverlayAnchor } from '../lib/overlay-anchors'
import { pesosText } from '../lib/product-api'

// O1 (issue #98), S9 + S7: the piece the live shows and the scene it sits on, drawn once.
//
// The configuration screen shows a miniature of the live with the piece in place (T2), and the overlay
// page the encoder composes will draw the real thing (T4). Both must come from here: a miniature drawn
// by a second implementation starts lying the moment either drawing changes, which is why the stage is
// the real 1080 × 1920 canvas and every preview is that canvas scaled by a CSS transform, never a
// smaller redraw.

/** The canvas the encoder composes (S8): the page is this size and the streamer only fits the source to it. */
export const OVERLAY_WIDTH = 1080
export const OVERLAY_HEIGHT = 1920

/**
 * The three facts the piece draws — the name as context, the price in minor units and the currency to
 * format it with. It is exactly the shape `overlay:current` publishes (S2 of the feature), so the page
 * can hand its answer straight to the piece and the screen can hand it a sample.
 */
export type OverlayProduct = { name: string; priceMinor: number; currency: string }

/**
 * The product the configuration previews draw. It is the example the chosen direction was judged with
 * (`design/producto-en-el-live/03-etiqueta-minima.html`), and it is a sample on purpose: the shop's own
 * offer belongs to the overlay page, and painting it here would claim the catalogue was read by a
 * screen that only has to show where the piece goes.
 */
export const OVERLAY_SAMPLE_PRODUCT: OverlayProduct = {
  name: 'Portarretratos chico en resina',
  priceMinor: 1_800_000,
  currency: 'COP',
}

// The piece is 720 px wide (S9) and its height follows its content — one row with the price block and
// the name, about 168 px at these type sizes.
const PIECE_WIDTH = 720

/**
 * Where the piece sits, as the drift of the drawing and not a freedom of positioning (S7): the bottom
 * anchor clears the comment bar, and the three top anchors start at 264 px because 0–210 px is TikTok's
 * own header. The left and right anchors are symmetric inside the 1080 px canvas, which is why
 * `left: 312` leaves the same 48 px margin `left: 48` does on the other side.
 */
const ANCHOR_BOX: Record<OverlayAnchor, CSSProperties> = {
  footer: { left: 48, bottom: 372 },
  'top-center': { left: 180, top: 264 },
  'top-left': { left: 48, top: 264 },
  'top-right': { left: 312, top: 264 },
}

/**
 * S9, the chosen direction: one row of 720 px — the price in a full `--primary` block, the name as
 * context under the «Ofreciendo ahora» label. The colours are the semantic tokens, which is also why
 * the stage below is always the dark theme: the overlay page is a dark document (`<html class="dark">`),
 * and the miniature must resolve the same values the real overlay will.
 *
 * The type sizes are the drawing's 1080-space sizes, copied from the direction: at this scale the
 * system's 0.875rem body size would be a price nobody can read. Spacing and radius are the system's
 * tokens (`--spacing`, `--radius` × 2.2).
 */
export function OverlayPiece({ anchor, product = OVERLAY_SAMPLE_PRODUCT }: {
  anchor: OverlayAnchor
  product?: OverlayProduct
}) {
  return <section
    data-slot="overlay-piece"
    data-anchor={anchor}
    // The design is announced as the status it is: what is being offered, read out when it changes.
    role="status"
    aria-live="polite"
    aria-label="Producto en oferta"
    className="absolute flex overflow-hidden rounded-3xl border border-border bg-card"
    // The shadow is the direction's, drawn over a video frame rather than on an app surface.
    style={{ width: PIECE_WIDTH, boxShadow: '0 20px 48px rgba(0,0,0,.5)', ...ANCHOR_BOX[anchor] }}
  >
    <div className="flex flex-col justify-center gap-1 bg-primary px-7 py-6 text-primary-foreground tabular-nums">
      <span className="text-[62px] leading-none font-bold tracking-[-0.03em]">{pesosText(product.priceMinor)}</span>
      <span className="text-[20px] font-semibold tracking-[0.06em] uppercase opacity-75">{product.currency}</span>
    </div>
    <div className="flex min-w-0 flex-col justify-center gap-2 py-6 pr-8 pl-7">
      <span className="text-[18px] font-bold tracking-[0.16em] text-muted-foreground uppercase">Ofreciendo ahora</span>
      <h2 className="line-clamp-2 text-[34px] leading-[1.24] font-semibold text-foreground">{product.name}</h2>
    </div>
  </section>
}

/**
 * The live the piece is drawn on, as it looks under the piece: a room, a person, the table in front and
 * TikTok's own chrome where it sits (header, LIVE pill, the gift rail, the comment bar). It stands in
 * for the video frame the encoder composes, so its values are the direction's and carry no design token:
 * a video frame is not part of the design system. Decorative, never data.
 */
function OverlayScene() {
  return <div aria-hidden="true" className="absolute inset-0">
    <div
      className="absolute inset-0"
      style={{
        background:
          'radial-gradient(70% 55% at 62% 26%, #5a4231 0%, #2b201a 48%, #14100d 100%), linear-gradient(#1a1512, #0c0a09)',
      }}
    />
    <div
      className="absolute rounded-full"
      style={{
        left: '64%',
        top: '6%',
        width: 340,
        height: 340,
        filter: 'blur(6px)',
        background:
          'radial-gradient(circle, rgba(255,232,190,.55) 0%, rgba(255,214,150,.14) 45%, transparent 72%)',
      }}
    />
    <svg
      className="absolute"
      style={{ left: '50%', bottom: 250, width: 620, height: 1180, transform: 'translateX(-50%)' }}
      viewBox="0 0 620 1180"
    >
      <ellipse cx="310" cy="250" rx="150" ry="172" fill="#3b2a20" opacity=".92" />
      <path
        d="M310 430c-150 0-250 120-268 300-14 138-14 310-14 450h564c0-140 0-312-14-450-18-180-118-300-268-300z"
        fill="#4a3327"
        opacity=".92"
      />
    </svg>
    <div
      className="absolute inset-x-0 bottom-0"
      style={{ height: 560, background: 'linear-gradient(#0f0c0a 0%, #241a14 22%, #171210 100%)' }}
    />
    {/* TikTok's interface, only where it occupies the canvas (S7): the header band 0–210, the LIVE
        pill, the gift rail on the right and the comment bar at the bottom. */}
    <div
      className="absolute"
      style={{ left: 40, top: 52, width: 300, height: 86, borderRadius: 43, background: 'rgba(255,255,255,.16)', border: '2px solid rgba(255,255,255,.45)' }}
    />
    <div
      className="absolute"
      style={{ right: 40, top: 56, width: 120, height: 52, borderRadius: 10, background: 'rgba(226,40,70,.92)' }}
    />
    <div className="absolute flex flex-col" style={{ right: 34, bottom: 430, gap: 34 }}>
      {[0, 1, 2].map(index => <div
        key={index}
        className="rounded-full"
        style={{ width: 92, height: 92, background: 'rgba(255,255,255,.2)', border: '1px solid rgba(255,255,255,.26)' }}
      />)}
    </div>
    <div
      className="absolute"
      style={{ left: 40, right: 40, bottom: 56, height: 96, borderRadius: 48, background: 'rgba(255,255,255,.14)', border: '1px solid rgba(255,255,255,.2)' }}
    />
  </div>
}

/**
 * The whole canvas: the scene under the piece. It is the real geometry (1080 × 1920), so a preview is
 * this element scaled and never a second drawing; `dark` is applied here because the overlay document
 * is dark, and the miniature has to resolve the same token values the real page will.
 */
export function OverlayStage({ anchor, product }: { anchor: OverlayAnchor; product?: OverlayProduct }) {
  return <div
    className="dark relative overflow-hidden bg-[#161311]"
    style={{ width: OVERLAY_WIDTH, height: OVERLAY_HEIGHT }}
    data-slot="overlay-stage"
  >
    <OverlayScene />
    <OverlayPiece anchor={anchor} product={product} />
  </div>
}

/**
 * The canvas, scaled into the frame the screen has room for — 200 × 356 for the big view and 44 × 78
 * for a row's thumbnail. The frame is a window onto the same drawing: a transform, never a reflow, so
 * the miniature cannot drift from the overlay the encoder composes.
 *
 * Decorative: it is a picture of the live, and the row's own text is what names the position.
 */
export function OverlayPreview({ anchor, width, height, product, frame = 'view', className }: {
  anchor: OverlayAnchor
  width: number
  height: number
  product?: OverlayProduct
  /** `view` is the framed window the price is judged in; `thumb` is a row's locator, framed by its row. */
  frame?: 'view' | 'thumb'
  className?: string
}) {
  return <div
    data-slot="overlay-anchor-preview"
    data-anchor={anchor}
    aria-hidden="true"
    className={cn(
      'relative flex-none overflow-hidden',
      frame === 'view' ? 'rounded-md border border-border' : 'rounded-sm',
      className,
    )}
    style={{ width, height }}
  >
    <div
      className="absolute top-0 left-0 origin-top-left"
      // 200 / 1080 = 0.18519 and 44 / 1080 = 0.04074: the frame's width is the scale.
      style={{ transform: `scale(${width / OVERLAY_WIDTH})` }}
    >
      <OverlayStage anchor={anchor} product={product} />
    </div>
  </div>
}