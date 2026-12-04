// The overlay document's entry (O1, issue #98, T4): mount the page the streamer's encoder composes.
//
// The page is a single component (`src/overlay-app.tsx`) that takes this document's own search string,
// because that is where the shop's token lives. Nothing here reads, stores or logs the token: the
// server that serves this file ignores the query on purpose (electron/overlay-server.cjs), so the page
// is its only reader.
//
// The stylesheet import is load-bearing: a packaged page whose CSS asset was refused would draw the
// piece unstyled, so this is the asset the loopback server's `/assets/<name>` route has to carry.
import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import './overlay-page.css'
import { OverlayPage } from '../src/overlay-app'

const host = document.getElementById('overlay')
if (host === null) throw new Error('overlay.html no longer mounts #overlay')

createRoot(host).render(createElement(OverlayPage, { search: window.location.search }))