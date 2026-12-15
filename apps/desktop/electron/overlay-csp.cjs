// Single source of truth for the overlay page Content-Security-Policy.
//
// The overlay is the one document an encoder composes outside this app (TikTok LIVE Studio's Link
// source, OBS's Browser source), so it is served over plain http from a loopback origin the main
// process owns (electron/overlay-server.cjs). That origin is not the panel's: the panel stays on
// the livefy:// scheme with the policy in electron/csp-policy.cjs, and nothing here widens it.
// Neither policy is derived from the other, so neither can relax the other (S6). The one remote
// deployment either of them may reach is the same Convex one, and overlay-server.test.js reads
// both modules and fails if this policy names an origin the panel's connect-src does not already
// allow.
//
// OVERLAY_META_CSP is the policy the overlay.html meta tag carries, and therefore what the
// development server serves: it adds the Vite dev server and its websocket, which no packaged
// document ever sees. OVERLAY_CSP is what the packaged document receives, from this one module, in
// two places that must never disagree:
//   1. the overlay.html meta tag, rewritten by the build transform in vite.config.ts;
//   2. the Content-Security-Policy response header of the one overlay route.
//
// `default-src 'none'` is the floor: this page draws one label and talks to Convex, so anything not
// named below is refused. `frame-ancestors 'none'` keeps the page out of every frame — the encoders
// load it top-level in their own browser surface, and anything else would be a page framing the
// fixed loopback port to fingerprint whether the app is running, or to position the overlay itself.
const DEV_SERVER_ORIGIN = 'http://127.0.0.1:5173'
const DEV_SOCKET_ORIGIN = 'ws://127.0.0.1:5173'
// The deployment the panel already talks to: https for the client, wss for its subscriptions, and
// the .site origin for the http routes.
const CONVEX_ORIGINS = 'https://polite-parrot-887.convex.cloud wss://polite-parrot-887.convex.cloud https://polite-parrot-887.convex.site'

function overlayPolicy({ script, font, img, connect }) {
  return [
    "default-src 'none'",
    `script-src ${script}`,
    "style-src 'self' 'unsafe-inline'",
    `font-src ${font}`,
    `img-src ${img}`,
    `connect-src ${connect}`,
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ')
}

const OVERLAY_CSP = overlayPolicy({
  script: "'self'",
  font: "'self'",
  img: "'self' data:",
  connect: CONVEX_ORIGINS,
})
// The dev-only additions are the ones the panel's meta tag makes for its own dev renderer: the
// modules, fonts and images of the Vite dev server, plus the websocket its client reads from.
const OVERLAY_META_CSP = overlayPolicy({
  script: `'self' ${DEV_SERVER_ORIGIN}`,
  font: `'self' ${DEV_SERVER_ORIGIN}`,
  img: `'self' data: ${DEV_SERVER_ORIGIN}`,
  connect: `${CONVEX_ORIGINS} ${DEV_SOCKET_ORIGIN}`,
})

function overlayCsp(html) {
  // A build whose document drifted from this module would ship a meta tag that disagrees with the
  // response header, so refuse to produce it.
  if (!html.includes(OVERLAY_META_CSP)) {
    throw new Error('overlay.html Content-Security-Policy meta does not match electron/overlay-csp.cjs')
  }
  return html.replace(OVERLAY_META_CSP, OVERLAY_CSP)
}

module.exports = Object.freeze({
  DEV_SERVER_ORIGIN,
  DEV_SOCKET_ORIGIN,
  CONVEX_ORIGINS,
  OVERLAY_CSP,
  OVERLAY_META_CSP,
  overlayCsp,
})