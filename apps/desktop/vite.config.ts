import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { defineConfig } from 'vitest/config'
import tailwindcss from '@tailwindcss/vite'

// The production policies live in electron/, so the build transforms and the response headers the
// packaged app sends (electron/protocol.cjs for the panel, electron/overlay-server.cjs for the
// overlay) cannot drift. The overlay is a different document on a different origin and has its own
// policy: neither one is derived from the other.
const { productionCsp } = createRequire(import.meta.url)('./electron/csp-policy.cjs') as {
  productionCsp: (html: string) => string
}
const { overlayCsp } = createRequire(import.meta.url)('./electron/overlay-csp.cjs') as {
  overlayCsp: (html: string) => string
}

export { productionCsp, overlayCsp }

export default defineConfig(({ command }) => ({
  base: './',
  plugins: [tailwindcss(), {
    name: 'local-production-csp',
    transformIndexHtml(html, ctx) {
      if (command !== 'build') return html
      // The overlay document carries its own policy; the panel's document is untouched.
      const document = ctx.filename ?? ctx.path ?? ''
      return document.endsWith('overlay.html') ? overlayCsp(html) : productionCsp(html)
    },
  }],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  build: {
    rollupOptions: {
      // Two documents ship: the panel the app opens, and the overlay the loopback server serves to
      // the encoder. Both live at the root of dist/, which is the root the main process reads.
      input: {
        index: fileURLToPath(new URL('./index.html', import.meta.url)),
        overlay: fileURLToPath(new URL('./overlay.html', import.meta.url)),
      },
    },
  },
  test: { environment: 'jsdom' },
}))
