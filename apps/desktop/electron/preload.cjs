const { exposeClerkBridge } = require('@clerk/electron/preload')
const { contextBridge, ipcRenderer } = require('electron')
exposeClerkBridge()
contextBridge.exposeInMainWorld('livefySession', {
  persistence: () => ipcRenderer.invoke('livefy:session-persistence'),
  logout: () => ipcRenderer.invoke('livefy:session-logout'),
  preserveAndQuit: () => ipcRenderer.invoke('livefy:session-preserve-and-quit'),
})
// The live surface lives in main; this bridge only carries a rectangle, a channel handle
// and a read-only status. No channel here names a URL, so the renderer cannot choose what
// loads: main validates the handle and builds the address.
contextBridge.exposeInMainWorld('livefyLive', {
  mount: channel => ipcRenderer.invoke('livefy:live-surface-mount', channel),
  setBounds: bounds => ipcRenderer.invoke('livefy:live-surface-bounds', bounds),
  setVisible: visible => ipcRenderer.invoke('livefy:live-surface-visible', visible),
  unmount: () => ipcRenderer.invoke('livefy:live-surface-unmount'),
  status: () => ipcRenderer.invoke('livefy:live-surface-status'),
  onStatus: listener => {
    const forward = (_event, status) => listener(status)
    ipcRenderer.on('livefy:live-surface-status', forward)
    return () => ipcRenderer.off('livefy:live-surface-status', forward)
  },
})
// S1 (T3): the overlay page is served by main on its own loopback origin, because the encoder
// composes it outside this app. The bridge carries the one address main is serving and nothing
// else: no host, no port and no token is chosen here, and there is no channel that sets one.
contextBridge.exposeInMainWorld('livefyOverlay', {
  url: () => ipcRenderer.invoke('livefy:overlay-url'),
})
// S1 (T6): copying that address. It is its own capability, apart from reading it: main owns the OS
// clipboard because the panel's permission handler grants the renderer nothing, so `navigator.clipboard`
// is refused in the packaged app. The channel carries one address and no other text — main refuses
// anything that is not the page it is serving — so this bridge is not a general clipboard write.
contextBridge.exposeInMainWorld('livefyOverlayCopy', {
  write: url => ipcRenderer.invoke('livefy:overlay-copy-url', url),
})
// The ingest bridge (issue #60): one reader per live lives in main, so the renderer only names a
// channel, hands over the minted ticket once and receives frames. The token is never kept here,
// never read back and never part of a push event: `start` is the only call that carries it, and
// only on its way to main. The three push channels share one subscription, and every event says
// which one it is in `channel` ('batch', 'status' or 'ticket-needed'), with its payload beside it.
const INGEST_EVENTS = [
  ['livefy:ingest-batch', 'batch'],
  ['livefy:ingest-status', 'status'],
  ['livefy:ingest-ticket-needed', 'ticket-needed'],
]
contextBridge.exposeInMainWorld('livefyIngest', {
  start: request => ipcRenderer.invoke('livefy:ingest-start', request),
  attach: request => ipcRenderer.invoke('livefy:ingest-attach', request),
  stop: request => ipcRenderer.invoke('livefy:ingest-stop', request),
  pending: request => ipcRenderer.invoke('livefy:ingest-pending', request),
  ack: request => ipcRenderer.invoke('livefy:ingest-ack', request),
  sessions: () => ipcRenderer.invoke('livefy:ingest-sessions'),
  // S7 (T4): the sessions main is reading with right now, which is what a freshly mounted panel
  // asks before it decides a transmission has nobody behind it. B4 (S1): each entry's `mine` — the
  // owner match main makes per entry — crosses this bridge untouched; it is pass-through, no logic.
  readers: () => ipcRenderer.invoke('livefy:ingest-readers'),
  // S10 (U3, issue #104): one page of the live's local transcript, newest frame first. The request is
  // `{ session, cursor?, limit? }` and the answer `{ frames, next }`; both shapes are main's, and this
  // bridge carries them without adding a rule.
  transcript: request => ipcRenderer.invoke('livefy:ingest-transcript', request),
  onEvent: listener => {
    const forwards = INGEST_EVENTS.map(([channel, type]) => {
      const forward = (_event, payload) => listener({ channel: type, ...payload })
      ipcRenderer.on(channel, forward)
      return () => ipcRenderer.off(channel, forward)
    })
    return () => { for (const forward of forwards) forward() }
  },
})
