/// <reference types="vite/client" />
// `qrcode` ships no type declarations and `@types/qrcode` is not installed, so the two members
// this renderer uses are declared here. `toString` with `type: 'svg'` is the only lane that needs
// no canvas: the packaged shell and jsdom both get an SVG string, which the screen serves as a
// data URL (the CSP already allows `data:` for images).
declare module 'qrcode' {
  export function toString(
    text: string,
    options?: { type?: 'svg'; margin?: number; width?: number },
  ): Promise<string>
}

// The surface's own lifecycle, reported by the main process. `failed` carries the reason
// so the column can explain what happened instead of showing an empty rectangle.
type LiveSurfaceStatus =
  | { mounted: false; state: 'idle' }
  | { mounted: true; state: 'loading' | 'ready' }
  | { mounted: true; state: 'failed'; reason: string }

// T6/T7 (issue #60): the reading as the main process hands it over. Main owns the socket and the
// durable outbox; the renderer normalizes what arrives and writes it through a public mutation. The
// shapes are the IPC contract, restated here because a preload bridge is the boundary and the
// renderer must not import the main process's code.
type LivefyIngestBatch = { channel: 'batch'; session: string; n: number; at: number; frames: string[] }
type LivefyIngestStatus = {
  channel: 'status'
  session: string
  state: string
  roomId?: string
  reason?: string
  // S8 (U1b, issue #104): the close code the vendor's socket reported, as it arrived. It is
  // present only when a close named one, and it is the only fact that lets the renderer's ingestor
  // record a failure without this side inventing it.
  closeCode?: number
  buffered: number
}
type LivefyIngestTicketNeeded = { channel: 'ticket-needed'; session: string }
type LivefyIngestEvent = LivefyIngestBatch | LivefyIngestStatus | LivefyIngestTicketNeeded

// S10 (U3, issue #104): one page of the live's local transcript, as main answers it. The cursor names
// where the previous page stopped — a batch ordinal and a position inside that batch — and `next` is
// where the following page starts, or null when nothing older is left. A frame travels as it was
// stored: this side never interpreted one, and the renderer projects it the way it projects the
// frames that arrive live.
type LivefyIngestCursor = { n: number; index: number }
type LivefyIngestTranscriptPage = {
  frames: { n: number; index: number; at: number; frame: unknown }[]
  next: LivefyIngestCursor | null
}

interface Window {
  livefySession?: {
    persistence(): Promise<'encrypted' | 'memory-only'>
    logout(): Promise<void>
    preserveAndQuit?(): Promise<void>
  }
  // Present only in the Electron shell. A rectangle, a channel handle and a status, never
  // a URL: main validates the handle and builds the address.
  livefyLive?: {
    mount(channel: string): Promise<LiveSurfaceStatus>
    setBounds(bounds: { x: number; y: number; width: number; height: number }): Promise<boolean>
    // Hiding is not a resize: main refuses a rectangle without a visible area, so a
    // retracted viewer takes the guest off screen instead of shrinking it.
    setVisible(visible: boolean): Promise<boolean>
    unmount(): Promise<LiveSurfaceStatus>
    status(): Promise<LiveSurfaceStatus>
    onStatus(listener: (status: LiveSurfaceStatus) => void): () => void
  }
  // S1 (T3): the one address of the overlay page, built by main and never chosen here. It is a
  // read of what main is serving, so the bridge carries no host, port or route of its own.
  livefyOverlay?: {
    url(): Promise<string>
  }
  // S1 (T6): the copy of that address. The panel's permission handler grants the renderer nothing, so
  // the write is main's (it owns the OS clipboard) and this bridge carries one address and no other
  // text: main refuses anything that is not the page it serves.
  livefyOverlayCopy?: {
    write(url: string): Promise<void>
  }
  // The reading, present only in the Electron shell. `start` takes the scoped ticket the server
  // minted for this shop's channel and hands nothing back but a session id: the token is spent here
  // and never reaches a screen, a log or a stored row.
  livefyIngest?: {
    start(args: { uniqueId: string; token: string }): Promise<{ session: string }>
    attach(args: { session: string; liveId: string }): Promise<void>
    stop(args: { session: string }): Promise<void>
    pending(args: { session: string }): Promise<{ n: number; at: number; frames: string[]; liveId?: string }[]>
    ack(args: { session: string; through: number }): Promise<void>
    sessions(): Promise<{ session: string; liveId?: string; count: number }[]>
    // S7 (T4): the readings main has right now. A freshly mounted panel asks this before it can
    // call a transmission stale; `sessions` answers the pending outbox, not a reader. Absent in a
    // preload older than this renderer, which the hook reads as an unknown answer.
    // S1 (B4): `mine` says the entry belongs to this window, which is what licenses adopting it.
    readers?(): Promise<{ session: string; liveId: string | null; mine: boolean }[]>
    // S10 (U3, issue #104): a page of the transcript main keeps for this live, newest frame first,
    // with the cursor the following page starts at. Optional like `readers`, for a renderer newer
    // than its preload. An empty page is a fact (this machine has nothing older for this live), and
    // deciding to ask Convex instead is the renderer's own step (S11).
    transcript?(args: {
      session: string
      cursor?: LivefyIngestCursor | null
      limit?: number
    }): Promise<LivefyIngestTranscriptPage>
    onEvent(listener: (event: LivefyIngestEvent) => void): () => void
  }
}