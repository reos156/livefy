import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { DashboardStats, LiveStatusView } from './lib/shop-api'
import type { LiveConnection } from './lib/shop-api'
import type { LiveFeed, LiveFeedCounter, LiveFeedWatch } from './lib/live-feed'
import type { LineupView, ProductInput, ProductView } from './lib/product-api'
// The column's failure copy, imported as the values they are: the refusal tests pin the sentence the
// operator reads to the map that produces it, so a code added to the backend cannot silently read
// as a generic fallback.
import { LIVE_WITHOUT_PRODUCTS, lineupMessage, productMessage } from './lib/product-api'

const state = vi.hoisted(() => {
  // G1 (issue #84), S1: a live only opens with at least one product in its list, so the harness starts
  // with the list an operator would have prepared — one product — and every opening case keeps proving
  // what it proved before. A case that needs the list empty says so explicitly.
  const openingLineup = (): LineupView => ({
    liveId: null,
    items: [{ productId: 'p-listed', name: 'Camisa de lino', description: '', priceMinor: 8_990_000, currency: 'COP', quantity: 3, active: false }],
  })
  return {
    stats: undefined as DashboardStats | undefined,
    // What the stored shop records as its TikTok channel; `null` is a shop that has none.
    shopHandle: 'mundokawaii' as string | null,
    // When the channel was verified, or `null` for a shop that declared it but never proved it.
    // Default verified, because the panel only opens a live for a proven channel.
    shopVerifiedAt: 1_700_000_000_000 as number | null,
    // The deployment key that lifts the verification gate for capture tests. Off unless a case says
    // otherwise, because production must stay strict by default.
    allowUnverified: false,
    // T9: what `lives:checkStatus` answers on the next open. `null` stands for a check that throws,
    // which is what an unreachable deployment looks like from the renderer.
    check: { state: 'live' } as LiveStatusView | null,
    // How many times the check ran, so a test can prove the panel asked before mounting.
    checks: 0,
    // Holds the answer open so the opening treatment can be read while the check is in flight.
    gate: null as Promise<void> | null,
    // T10: what the app-open re-read of the connection does on the next mount. `rechecks` counts the
    // calls, `rejects` makes the action reject the way an unreachable deployment does, and `hold`
    // keeps the answer in flight so the panel can be read while it waits.
    rechecks: 0,
    rejectsRecheck: false,
    holdRecheck: null as Promise<void> | null,
    // What the shop publishes about the last re-read: `true` means TikTok stopped accepting the
    // account, which is a notice and never a gate.
    shopReconnectRequired: false,
    // S11: the currency the shop declares. It is the catalogue's money, so it is read here and never
    // chosen in the form.
    shopCurrency: 'COP' as string,
    // R3.3: what `liveFeed:feed` answers. `undefined` is the state before the first answer arrives.
    //
    // S14 (issue #104): the rail no longer subscribes to it. This is the one punctual page a mount
    // asks for — the fallback for a live the local transcript does not hold (S11) — so `feedReads`
    // counts the reads and `feedHangs` holds the answer for ever, which is what proves the thread is
    // drawn without it.
    feed: undefined as LiveFeed | undefined,
    feedReads: 0,
    feedHangs: false,
    // U2a-2 (issue #104): what `liveFeed:watch` answers — the record's live row, which is the one
    // reactive read the rail still makes (the witness of an ending recorded elsewhere, B3).
    // `undefined` is «the record has not answered», `null` is «this shop has no transmission».
    watch: undefined as LiveFeedWatch | null | undefined,
    // V4 (issue #110), S3: what `liveFeed:counter` answers — the number the record holds, which the
    // rail asks for only when this machine has no reading of its own to count with.
    counter: undefined as LiveFeedCounter | null | undefined,
    // S10/S11 (issue #104): the page the local transcript answers for the live being read, and every
    // call it received. `next` is `null` when nothing older is left on this machine.
    transcriptFrames: [] as { n: number; index: number; at: number; frame: unknown }[],
    transcriptNext: null as { n: number; index: number } | null,
    transcriptCalls: [] as { session: string; cursor?: unknown; limit?: number }[],
    // S19/S20 (issue #104): the older pages the transcript answers, filed under the cursor that names
    // where each one starts. A test walks the live backwards through them and counts what was asked;
    // a cursor nobody registered answers empty, which is the end of a history (S20).
    transcriptOlder: [] as {
      cursor: { n: number; index: number }
      frames: { n: number; index: number; at: number; frame: unknown }[]
      next: { n: number; index: number } | null
    }[],
    // Issue #59: how many times the power control asked to stop it.
    stopReads: 0,
    // Issue #60: how many times the main-process reader was asked for a socket.
    ingestStarts: 0,
    // S7 (T4): what `livefyIngest.readers()` answers. A session main is reading with is the only
    // proof that the transmission still has a reader; an empty list is the only thing that
    // licenses the stale-reading heal.
    // B4 (S1): `mine` is main saying the entry belongs to the window that asked, which is the whole
    // licence a remounted panel has to adopt it.
    readers: [] as { session: string; liveId: string | null; mine: boolean }[],
    // The reader query failing, which is an unknown answer and never «nobody is reading».
    readersReject: false,
    // An answer that is not a list at all: also unknown, never an empty list.
    readersGarbage: false,
    // Holds the reader query open so a test can read the heal while the answer is in flight.
    holdReaders: null as Promise<void> | null,
    // T6 (issue #60): the public write path the renderer uses for the reading. `opens` counts the
    // transmissions it opened and `appends` keeps the batches, so a test can read what was written.
    opens: 0,
    appends: [] as { liveId: string; n: number; comments: unknown[]; events: unknown[] }[],
    // P1 (issue #74): what `products:list` answers. `undefined` is the state before the query has
    // answered — the column reads it only to tell an empty catalogue from an empty list (S5, S13) —
    // so the default is a loaded, empty catalogue and the suite never waits for it.
    products: [] as ProductView[] | undefined,
    // P3 (issue #76), L3: what `lineup:current` answers. `undefined` is the state before the query has
    // answered; `{ liveId: null, items: [] }` is the loaded answer of a shop with no live in progress.
    // It is the list, not the catalogue: the column paints these items and nothing else (S2).
    // G1 (issue #84), S1: the answer a live needs to open — one product in the list — is the default.
    openingLineup,
    lineup: openingLineup() as LineupView | undefined,
    // The three writes the column makes, recorded the way the rail records its own: a test proves the
    // control asked, not that a deployment ran it. Each stub also mutates `products` the way the
    // mutation would, so the next render reads the effect instead of a stale list.
    creates: [] as ProductInput[],
    // T2 (S2, S6): the row editor saves through the catalogue's own `products:update`, so the suite records
    // that write the way it records the other three.
    updates: [] as (ProductInput & { productId: string })[],
    activations: [] as string[],
    deactivations: [] as string[],
    // The refusal the next catalogue write answers with, or `null` for a write that goes through.
    productRejection: null as null | { on: 'create' | 'update' | 'activate' | 'deactivate'; code: string },
    // Holds a create open so the pending state can be read while it is in flight.
    holdProduct: null as Promise<void> | null,
  }
})

// A local wall-clock time, built from its own components so the rail's `HH:mm` reads the same in any
// timezone the suite runs in.
const at = (hours: number, minutes: number) => new Date(2026, 10, 29, hours, minutes).getTime()

const liveOf = (overrides: Partial<LiveFeed['live'] & object> = {}): NonNullable<LiveFeed['live']> => ({
  liveId: '7711752005601594113',
  channelHandle: 'mundokawaii',
  status: 'connected',
  startedAt: at(20, 39),
  comments: 248,
  ...overrides,
})

const railUser = (handle: string) => ({ userId: `id-${handle}`, handle, nickname: handle, isAnonymous: false })

const NO_LIVE: LiveFeed = { live: null, comments: [], timeline: [], hasMore: false }

const readingFeed = (overrides: Partial<LiveFeed> = {}): LiveFeed => ({
  live: liveOf(),
  comments: [
    { id: 'c1', handle: 'yuli', nickname: 'yuli', text: 'hola!! hacen envío a Medellín?', sentAt: at(20, 44) },
    { id: 'c2', handle: 'rochi', nickname: 'rochi', text: '💗', sentAt: at(20, 44) },
  ],
  timeline: [
    { kind: 'comment', id: 'c1', at: at(20, 44), user: railUser('yuli'), text: 'hola!! hacen envío a Medellín?' },
    { kind: 'comment', id: 'c2', at: at(20, 44), user: railUser('rochi'), text: '💗' },
  ],
  hasMore: false,
  ...overrides,
})
vi.mock('convex/react', () => {
  // The renderer subscribes with real function references; the name inside one is the only
  // stable key a mock can read without importing the module under test. The shop is a query
  // of its own, so the panel's channel comes from the same record the entry screen reads.
  const referenced = (ref: object) => {
    const [symbol] = Object.getOwnPropertySymbols(ref)
    return (ref as Record<symbol, string>)[symbol]
  }
  // The payload a refusal arrives with: the `{ data: { code } }` shape a `ConvexError` carries across
  // the boundary. P1 (issue #74) throws it from the catalogue's writes so the column's copy is read.
  const refused = (code: string) => Object.assign(new Error('rejected'), { data: { code } })
  // The one offer per shop, written the way the backend's transaction writes it: the catalogue row
  // and the list's own copy of it agree, so a test reads the same product from either query.
  const offerOnly = (productId: string | null) => {
    const mark = (row: ProductView): ProductView => ({ ...row, active: row.productId === productId })
    if (state.products !== undefined) state.products = state.products.map(mark)
    if (state.lineup !== undefined) state.lineup = { liveId: state.lineup.liveId, items: state.lineup.items.map(mark) }
  }
  return {
    useQuery: (ref: object) => {
      const name = referenced(ref)
      if (name === 'shops:current') {
        return {
          // S11: the shop's money, which the catalogue inherits.
          currency: state.shopCurrency,
          tiktokBotHandle: state.shopHandle,
          tiktokVerifiedAt: state.shopVerifiedAt,
          tiktokReconnectRequired: state.shopReconnectRequired,
        }
      }
      if (name === 'config:liveGate') return { allowUnverifiedChannel: state.allowUnverified }
      // S14 (issue #104): what a subscription to the feed would answer, kept so a case that still
      // hands the harness a feed proves the rail ignores it instead of failing on a silent mock.
      if (name === 'liveFeed:feed') return state.feed
      if (name === 'liveFeed:watch') return state.watch
      if (name === 'liveFeed:counter') return state.counter
      if (name === 'products:list') return state.products
      if (name === 'lineup:current') return state.lineup
      return state.stats
    },
    // Issue #59: the power control's write. It records the call instead of ending anything, because
    // a test proves the button asks, not that a deployment ran it. It is the only rail write that
    // survives issue #60: the reading itself is main's, and the surface no longer names a function
    // that does not exist.
    useMutation: (ref: object) => async (args: Record<string, never>) => {
      const name = referenced(ref)
      if (name === 'lives:stopReading') {
        state.stopReads += 1
        return { stopped: true }
      }
      // P1 (issue #74): the catalogue's writes. Each records the call, then answers like the backend
      // does — a created product is inactive, an activation steps the previous offer down, a
      // deactivation leaves the shop offering nothing — over the same state `products:list` returns.
      if (name === 'products:create') {
        state.creates.push(args as unknown as ProductInput)
        if (state.productRejection?.on === 'create') throw refused(state.productRejection.code)
        if (state.holdProduct) await state.holdProduct
        const input = args as unknown as ProductInput
        const created: ProductView = {
          productId: `p-created-${state.creates.length}`,
          active: false,
          // S11: the currency comes from the shop, never from the call.
          currency: state.shopCurrency,
          ...input,
        }
        state.products = [...(state.products ?? []), created]
        // P3 (issue #76), S5: the backend sums a product created during a live to that live's list,
        // so the column's next read of `lineup:current` carries it.
        if (state.lineup !== undefined && state.lineup.liveId !== null) {
          state.lineup = { liveId: state.lineup.liveId, items: [...state.lineup.items, created] }
        }
        return created
      }
      if (name === 'products:update') {
        state.updates.push(args as unknown as ProductInput & { productId: string })
        if (state.productRejection?.on === 'update') throw refused(state.productRejection.code)
        const { productId, ...input } = args as unknown as ProductInput & { productId: string }
        // The backend answers the stored row, and the column reads the list it subscribes to: both views
        // move together, exactly as they do after the catalogue's own save.
        const written = (row: ProductView): ProductView => row.productId === productId ? { ...row, ...input } : row
        if (state.products !== undefined) state.products = state.products.map(written)
        if (state.lineup !== undefined) state.lineup = { liveId: state.lineup.liveId, items: state.lineup.items.map(written) }
        return state.products?.find(row => row.productId === productId) ?? null
      }
      if (name === 'products:activate') {
        const { productId } = args as unknown as { productId: string }
        state.activations.push(productId)
        if (state.productRejection?.on === 'activate') throw refused(state.productRejection.code)
        // S6: exactly one active product afterwards, which is the transition the backend makes in
        // one transaction. The column reads the flag from the list's own items (S2), so both views
        // move together the way the stored row does.
        offerOnly(productId)
        return state.products?.find(row => row.productId === productId) ?? null
      }
      if (name === 'products:deactivate') {
        const { productId } = args as unknown as { productId: string }
        state.deactivations.push(productId)
        if (state.productRejection?.on === 'deactivate') throw refused(state.productRejection.code)
        offerOnly(null)
        return state.products?.find(row => row.productId === productId) ?? null
      }
      // T6: the renderer's two writes. `open` answers the transmission id and `append` records the
      // batch, so a test reads exactly what the bridge would have sent to the deployment.
      if (name === 'liveIngest:open') {
        state.opens += 1
        return 'live_1'
      }
      if (name === 'liveIngest:append') {
        state.appends.push(args as unknown as (typeof state.appends)[number])
        return { insertedComments: (args.comments as unknown[]).length, duplicateComments: 0, insertedEvents: 0, nextSequence: 1 }
      }
      return null
    },
    // T9: the panel asks the server whether the account is broadcasting before it mounts the
    // viewer, so every open in this file goes through this one answer. T10: the re-read of the
    // connection is asked once on mount and its answer is never waited for.
    // S14 (issue #104): the rail's only Convex read is the punctual page it asks for when the local
    // transcript does not hold the live. There is no subscription left, so a test can count the
    // reads and prove that a write never asks again.
    useConvex: () => ({
      query: async (ref: object, _args: Record<string, never>) => {
        const name = referenced(ref)
        if (name !== 'liveFeed:feed') return null
        state.feedReads += 1
        if (state.feedHangs) await new Promise<void>(() => {})
        return state.feed ?? null
      },
    }),
    useAction: (ref: object) => async () => {
      const name = referenced(ref)
      // T6: the scoped ticket. It is the one thing the renderer receives from the vendor's key and
      // the one thing it must never show, so the mock hands back a value a test can search for.
      if (name === 'lives:mintTicket') return { uniqueId: 'mundokawaii', token: 'jwt-token', expiresAt: 1_700_000_300_000 }
      if (name === 'recheck:recheck') {
        state.rechecks += 1
        if (state.holdRecheck) await state.holdRecheck
        if (state.rejectsRecheck) throw new Error('the re-read could not run')
        return { checked: false }
      }
      if (name !== 'lives:checkStatus') return undefined
      state.checks += 1
      if (state.gate) await state.gate
      if (state.check === null) throw new Error('the check could not answer')
      return state.check
    },
  }
})

import { Panel } from './panel'

// Non-zero metrics on purpose: if the KPI row came back, the values would show up and the
// "no KPI row" assertions below would fail instead of passing by coincidence.
const stats: DashboardStats = {
  shopId: 'shop_1',
  shopName: 'Mundo Kawaii',
  liveConnection: null,
  metrics: { activeLives: 3, newLeads: 12, pendingLeads: 4, conversionRate: 0.42, estimatedSales: 1250000 },
  lives: [],
}

afterEach(() => {
  cleanup()
  Object.assign(state, {
    stats: undefined,
    shopHandle: 'mundokawaii',
    shopVerifiedAt: 1_700_000_000_000,
    allowUnverified: false,
    check: { state: 'live' } as LiveStatusView | null,
    checks: 0,
    gate: null,
    rechecks: 0,
    rejectsRecheck: false,
    holdRecheck: null,
    shopReconnectRequired: false,
    shopCurrency: 'COP',
    feed: undefined as LiveFeed | undefined,
    feedReads: 0,
    feedHangs: false,
    watch: undefined as LiveFeedWatch | null | undefined,
    counter: undefined as LiveFeedCounter | null | undefined,
    transcriptFrames: [] as { n: number; index: number; at: number; frame: unknown }[],
    transcriptNext: null as { n: number; index: number } | null,
    transcriptCalls: [] as { session: string; cursor?: unknown; limit?: number }[],
    transcriptOlder: [] as {
      cursor: { n: number; index: number }
      frames: { n: number; index: number; at: number; frame: unknown }[]
      next: { n: number; index: number } | null
    }[],
    stopReads: 0,
    readers: [] as { session: string; liveId: string | null; mine: boolean }[],
    readersReject: false,
    readersGarbage: false,
    holdReaders: null as Promise<void> | null,
    opens: 0,
    appends: [],
    products: [] as ProductView[] | undefined,
    lineup: state.openingLineup() as LineupView | undefined,
    creates: [],
    updates: [],
    activations: [],
    deactivations: [],
    productRejection: null,
    holdProduct: null,
  })
  document.documentElement.classList.remove('dark')
  delete window.livefyLive
  delete window.livefyIngest
  vi.unstubAllGlobals()
})

// jsdom has no layout, so the panel decides its breakpoint from `matchMedia`; the harness
// for it is a stub, and the assertions below are about the composition it produces.
function stubMatchMedia(matches: boolean) {
  vi.stubGlobal('matchMedia', (media: string) => ({
    matches,
    media,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }))
}

function bridgeStub(mountFails = false) {
  const calls: string[] = []
  let emit: ((status: LiveSurfaceStatus) => void) | undefined
  const api = {
    status: vi.fn(async (): Promise<LiveSurfaceStatus> => ({ mounted: false, state: 'idle' })),
    mount: vi.fn(async (handle: string): Promise<LiveSurfaceStatus> => {
      calls.push('mount')
      if (mountFails) throw new Error('Denied')
      return { mounted: true, state: 'loading' }
    }),
    setBounds: vi.fn(async () => { calls.push('bounds'); return true }),
    setVisible: vi.fn(async () => true),
    unmount: vi.fn(async (): Promise<LiveSurfaceStatus> => { calls.push('unmount'); return { mounted: false, state: 'idle' } }),
    onStatus: (listener: (status: LiveSurfaceStatus) => void) => { emit = listener; return () => { emit = undefined } },
  }
  return { api, calls, emit: (status: LiveSurfaceStatus) => emit?.(status) }
}

function renderWithSurface({ mountFails = false, handle = 'mundokawaii', feed = NO_LIVE, withIngest = true, onOpenProducts, onEditStore }: {
  mountFails?: boolean
  handle?: string | null
  feed?: LiveFeed
  // S7 (T4): the browser build has no preload bridge at all. The harness can mount the panel the
  // way the web app does, so the heal's behaviour without `window.livefyIngest` is proven and not
  // assumed.
  withIngest?: boolean
  // P3 (issue #76), L3: the way to the catalogue the panel hands the column, which is the same
  // callback the sidebar receives.
  onOpenProducts?: () => void
  // S1 (T1): the way to the shop screen, so a test can prove a locked item never reaches its host.
  onEditStore?: () => void
} = {}) {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  const bridge = bridgeStub(mountFails)
  window.livefyLive = bridge.api
  // T6/T7 (issue #60): the reading main hands over. The stub answers the IPC contract the preload
  // bridge exposes, so the power control drives it exactly as it drives the real one.
  const ingest = ingestStub()
  if (withIngest) window.livefyIngest = ingest.api
  else delete window.livefyIngest
  state.stats = stats
  state.shopHandle = handle
  state.feed = feed
  state.ingestStarts = 0
  const view = render(<Panel onEditStore={onEditStore ?? (() => {})} onOpenProducts={onOpenProducts} />)
  return { ...bridge, ingest, view }
}

/** How many sockets the panel asked the main process to open. */
function retryStarts(): number {
  return state.ingestStarts
}

function openLiveButton(): HTMLButtonElement {
  return screen.getByRole('button', { name: 'Abrir el live' }) as HTMLButtonElement
}

/**
 * T6/T7 (issue #60): the reading as the main process exposes it. Every method is a recorder, and
 * `emit` plays main's side so a test can drive the batch path through the real bridge.
 */
function ingestStub() {
  type Listener = (event: LivefyIngestEvent) => void
  let listener: Listener | undefined
  const api = {
    start: vi.fn(async (_args: { uniqueId: string; token: string }): Promise<{ session: string }> => {
      state.ingestStarts += 1
      return { session: 's1' }
    }),
    attach: vi.fn(async (_args: { session: string; liveId: string }): Promise<void> => {}),
    stop: vi.fn(async (_args: { session: string }): Promise<void> => {}),
    pending: vi.fn(async (_args: { session: string }): Promise<{ n: number; at: number; frames: string[]; liveId?: string }[]> => []),
    ack: vi.fn(async (_args: { session: string; through: number }): Promise<void> => {}),
    sessions: vi.fn(async (): Promise<{ session: string; liveId?: string; count: number }[]> => []),
    // S10/S19 (U3, issue #104): the live's local transcript, newest frame first. The frames are the
    // ones the test stored, so the panel's own projection is what turns them into rows. A page asked
    // for a cursor is the older one the test filed under it, which is how walking backwards is read.
    transcript: vi.fn(async (args: { session: string; cursor?: { n: number; index: number } | null; limit?: number }): Promise<LivefyIngestTranscriptPage> => {
      state.transcriptCalls.push({ ...args })
      const cursor = args.cursor ?? null
      if (cursor === null) return { frames: state.transcriptFrames, next: state.transcriptNext }
      const older = state.transcriptOlder.find(page => page.cursor.n === cursor.n && page.cursor.index === cursor.index)
      return older === undefined ? { frames: [], next: null } : { frames: older.frames, next: older.next }
    }),
    // S7 (T4): the sessions main is actually reading with. Read from `state` when asked, so a test
    // can change the answer between a mount and a remount, the way a reader that never stopped is.
    readers: vi.fn(async (): Promise<{ session: string; liveId: string | null; mine: boolean }[]> => {
      if (state.holdReaders) await state.holdReaders
      if (state.readersReject) throw new Error('Denied')
      if (state.readersGarbage) return undefined as unknown as { session: string; liveId: string | null; mine: boolean }[]
      return state.readers
    }),
    onEvent: (next: Listener) => {
      listener = next
      return () => {
        listener = undefined
      }
    },
  }
  return { api, emit: (event: LivefyIngestEvent) => listener?.(event) }
}

// --- U2a-2 (issue #104): the rail's sources, as the harness models them -------------------------
//
// Three of them, and which one answers what is the whole point of the unit:
//   `watch`  the record's live row — the one reactive read left, a few hundred bytes and no page.
//            It is the witness of an ending recorded somewhere else (B3) and the facts a live this
//            machine never read is described with.
//   `feed`   the punctual page a mount asks for **once**, only when the local transcript does not
//            hold the live (S11). Never subscribed.
//   IPC      the live's local transcript for the first page (S10) and the batches the bridge pushes
//            for everything after it (S15), both driven through the real bridge by `ingestStub`.

/** The record's live row, as `liveFeed:watch` answers it (S14/B3). The counter is not in it: it is
 * `liveFeed:counter` (V4), which is why a case that needs a number sets `state.counter`. */
const watchOf = (row: Partial<LiveFeedWatch> & { status: LiveConnection }): LiveFeedWatch => ({ ...row })

/** One chat frame as the socket sends it, with the clock the frame itself carries. */
const chatFrame = (text: string, { user = 'yuli', at: sentAt = at(20, 44), messageUuid = `m-${text}` } = {}) =>
  JSON.stringify({
    event: 'chat',
    data: { messageUuid, comment: text, createTime: sentAt, user: { id: `id-${user}`, uniqueId: user, nickname: user } },
  })

/** One interaction frame (a gift, a like) as the socket sends it. */
const eventFrame = (type: 'gift' | 'like', data: Record<string, unknown>) => JSON.stringify({ event: type, data })

/** One page of the live's local transcript, newest frame first, with where the next page would start. */
function transcriptOf(frames: { at: number; frame: unknown }[], next: { n: number; index: number } | null = null) {
  state.transcriptFrames = frames.map((entry, index) => ({ n: 1, index, at: entry.at, frame: entry.frame }))
  state.transcriptNext = next
}

/**
 * The live is on: the power control opens it, main names the room and the transmission is attached —
 * which is what lets a batch be written instead of only queued.
 */
async function openReading(view: ReturnType<typeof renderWithSurface>): Promise<void> {
  fireEvent.click(openLiveButton())
  await act(async () => {})
  await act(async () => {
    view.ingest.emit({ channel: 'status', session: 's1', state: 'reading', roomId: 'room-7', buffered: 0 })
  })
  await vi.waitFor(() => expect(view.ingest.api.attach).toHaveBeenCalled())
}

/** One batch of frames as main hands it over, awaited until its write and its ack landed. */
async function emitBatch(view: ReturnType<typeof renderWithSurface>, frames: string[], n = 1): Promise<void> {
  await act(async () => {
    view.ingest.emit({ channel: 'batch', session: 's1', n, at: at(20, 45), frames })
  })
  await vi.waitFor(() => expect(view.ingest.api.ack).toHaveBeenCalledWith({ session: 's1', through: n }))
}

function describedText(control: HTMLElement): string {
  const id = control.getAttribute('aria-describedby')
  expect(id).toBeTruthy()
  return document.getElementById(id as string)?.textContent ?? ''
}

// Intl groups the Colombian way with a non-breaking space after the symbol; the assertions read it as an
// ordinary space so they fail on the number, not on the ICU version.
const plain = (value: string) => value.replace(/\u00a0/g, ' ')

describe('panel — the empty three-column dashboard', () => {
  it('waits on the dashboard query without painting the panel', () => {
    state.stats = undefined
    render(<Panel onEditStore={() => {}} />)

    expect(screen.getByRole('status')).toBeTruthy()
    expect(screen.queryByText('Mundo Kawaii')).toBeNull()
    expect(screen.queryByRole('heading', { level: 2, name: 'Live de TikTok' })).toBeNull()
  })

  // S15: the five metrics stay in the dashboard contract and are no longer painted.
  it('renders no KPI row, even with metrics in the contract', () => {
    state.stats = stats
    render(<Panel onEditStore={() => {}} />)

    for (const label of ['Lives activos', 'Leads nuevos', 'Pendientes', 'Conversión', 'Ventas estimadas']) {
      expect(screen.queryByText(label)).toBeNull()
    }
    expect(screen.queryByText('Sin datos todavía')).toBeNull()
    expect(screen.queryByText('0 %')).toBeNull()
    expect(screen.queryByText('42 %')).toBeNull()
    // The query result is still the contract the panel reads; only its rendering is gone.
    expect(state.stats?.metrics.activeLives).toBe(3)
    expect(screen.getByRole('heading', { level: 2, name: 'Live de TikTok' })).toBeTruthy()
  })

  it('names the three columns of the workspace', () => {
    state.stats = stats
    render(<Panel onEditStore={() => {}} />)

    for (const heading of ['Live de TikTok', 'Productos', 'Leads']) {
      expect(screen.getByRole('heading', { level: 2, name: heading })).toBeTruthy()
    }
  })

  it('leaves the first-live call to action disabled and explains why', () => {
    state.stats = stats
    render(<Panel onEditStore={() => {}} />)

    const cta = screen.getByRole('button', { name: 'Conectá tu primer live' }) as HTMLButtonElement
    expect(cta.disabled).toBe(true)
    expect(describedText(cta)).toContain('La conexión de lives llega en la próxima etapa.')
  })

  it('keeps the live-ending action disabled while no live is connected', () => {
    state.stats = stats
    render(<Panel onEditStore={() => {}} />)

    expect(screen.queryByRole('button', { name: 'Cerrar el live' })).toBeNull()
    expect((screen.getByRole('button', { name: 'Conectá tu primer live' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('renders the unimplemented destinations as disabled and the reachable ones as enabled', () => {
    state.stats = stats
    render(<Panel onEditStore={() => {}} onOpenProducts={() => {}} />)

    // P2 (issue #75), S1: «Productos» has a screen now, so it left this list. «Leads» and «Ventas»
    // have none and stay honestly disabled.
    for (const label of ['Leads', 'Ventas']) {
      const item = screen.getByRole('button', { name: new RegExp(`^${label}`) }) as HTMLButtonElement
      expect(item.disabled).toBe(true)
      expect(item.getAttribute('aria-disabled')).toBe('true')
      expect(item.textContent).toContain('pronto')
    }
    for (const label of ['Panel', 'Productos', 'Tienda']) {
      const item = screen.getByRole('button', { name: label }) as HTMLButtonElement
      expect(item.disabled).toBe(false)
      expect(item.getAttribute('aria-disabled')).toBeNull()
    }
    // The panel is the current destination here; «Productos» is current on its own screen, which is
    // proven in `routes.test.tsx` against the real router.
    expect(screen.getByRole('button', { name: 'Panel' }).getAttribute('aria-current')).toBe('page')
    expect(screen.getByRole('button', { name: 'Productos' }).getAttribute('aria-current')).toBeNull()
  })

  // S1: the item is a destination now. The panel does not know the route — it asks its host to
  // navigate, the way «Tienda» already did — so the click is what is proven here.
  it('asks its host to open the catalogue from the sidebar item', () => {
    state.stats = stats
    const onOpenProducts = vi.fn()
    render(<Panel onEditStore={() => {}} onOpenProducts={onOpenProducts} />)

    fireEvent.click(screen.getByRole('button', { name: 'Productos' }))

    expect(onOpenProducts).toHaveBeenCalledOnce()
  })
})

describe('panel — dashboard chrome', () => {
  it('collapses the sidebar to an icon rail that keeps every item named, and expands it back', () => {
    state.stats = stats
    render(<Panel onEditStore={() => {}} />)
    const sidebar = screen.getByRole('complementary', { name: 'Principal' })

    // Expanded: the labels and their group headings are visible text.
    expect(within(sidebar).getByText('Leads')).toBeTruthy()
    expect(within(sidebar).getByText('Operación')).toBeTruthy()

    fireEvent.click(within(sidebar).getByRole('button', { name: 'Contraer barra lateral' }))

    expect(within(sidebar).queryByText('Leads')).toBeNull()
    expect(within(sidebar).queryByText('Operación')).toBeNull()
    for (const name of ['Panel', 'Leads', 'Ventas', 'Productos', 'Tienda']) {
      const item = within(sidebar).getByRole('button', { name })
      expect(item).toBeTruthy()
      // The icon-only rail still owes each item its name on hover, and it says it with the primitive's
      // bubble now: no `title` is left to paint an OS box outside the theme.
      expect(item.getAttribute('title')).toBeNull()
    }

    fireEvent.click(within(sidebar).getByRole('button', { name: 'Expandir barra lateral' }))

    expect(within(sidebar).getByText('Leads')).toBeTruthy()
    expect(within(sidebar).getByText('Operación')).toBeTruthy()
  })

  it('states which shop the panel is showing, without offering a switcher', () => {
    state.stats = stats
    render(<Panel onEditStore={() => {}} />)

    expect(screen.getByText('Mundo Kawaii')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Mundo Kawaii/ })).toBeNull()
    expect(screen.queryByText(/única tienda/i)).toBeNull()
  })

  it('flips the document theme from the top bar and announces its own state', () => {
    state.stats = stats
    render(<Panel onEditStore={() => {}} />)

    const toggle = screen.getByRole('button', { name: 'Cambiar a tema oscuro' })
    expect(toggle.getAttribute('aria-pressed')).toBe('false')
    expect(document.documentElement.classList.contains('dark')).toBe(false)

    fireEvent.click(toggle)

    expect(document.documentElement.classList.contains('dark')).toBe(true)
    const flipped = screen.getByRole('button', { name: 'Cambiar a tema claro' })
    expect(flipped.getAttribute('aria-pressed')).toBe('true')

    fireEvent.click(flipped)

    expect(document.documentElement.classList.contains('dark')).toBe(false)
  })

  // The shipped document boots in dark; the toggle above proves switching to light works from
  // there. jsdom renders without the class, so the default itself is pinned on the entry file.
  it('opens the app in the dark theme', () => {
    // The renderer tests run under jsdom, whose `import.meta.url` is not a file URL, so the
    // entry document is read from the package root vitest runs in.
    const html = readFileSync('index.html', 'utf8')
    expect(html).toMatch(/<html[^>]*class="dark"/)
  })

  it('opens the account menu with exactly the three entries', async () => {
    state.stats = stats
    render(<Panel onEditStore={() => {}} />)

    fireEvent.click(screen.getByRole('button', { name: 'Menú de la cuenta' }))
    const menu = await screen.findByRole('menu')

    expect(within(menu).getAllByRole('menuitem').map(item => item.textContent)).toEqual(['Panel', 'Modo oscuro', 'Log out'])
  })

  it('carries no notification control, because nothing can be notified', () => {
    state.stats = stats
    render(<Panel onEditStore={() => {}} />)

    expect(screen.queryByRole('button', { name: /Notificaciones/ })).toBeNull()
  })

  // The six-state chip list left the column on the human's request; the state stays
  // readable in the top bar badge, which is the only place it is announced now.
  it('drops the six-state legend and keeps the connection state in the top bar', () => {
    state.stats = { ...stats, liveConnection: 'connected' }
    render(<Panel onEditStore={() => {}} />)

    expect(screen.queryByRole('list', { name: 'Estados del live' })).toBeNull()
    for (const state of ['connected', 'reconnecting', 'offline', 'suspended-risk', 'disconnected', 'ended']) {
      expect(screen.queryByText(state)).toBeNull()
    }
    // The state now reaches the screen twice: the badge and the live column header. The
    // badge belongs to the top bar, so that is where this is asserted.
    expect(within(screen.getByRole('banner')).getByText('Conectado')).toBeTruthy()
    // The ingestor line and its note left the column with the legend: while there is no
    // ingestor, the only honest thing those rows said was that nothing was measured.
    expect(screen.queryByText(/Ingestor:/)).toBeNull()
    expect(screen.queryByText(/no autentica al ingestor/)).toBeNull()
  })
})

// S1/S5/S6: the live shows the channel the shop declares, and nothing in the panel lets an
// operator name a different one. These three are the rules of that binding.
describe('panel — the channel belongs to the shop', () => {
  it('shows the shop channel in the top bar', () => {
    renderWithSurface({ handle: 'balespi.import1' })

    expect(within(screen.getByRole('banner')).getByText('balespi.import1')).toBeTruthy()
    // The arroba is the bar's decoration, not part of the stored value.
    expect(within(screen.getByRole('banner')).getByText('@').getAttribute('aria-hidden')).toBe('true')
  })

  it('offers no text input that could point the live at another shop', () => {
    renderWithSurface({ handle: 'balespi.import1' })

    // Not a labelled field, not a bare textbox: the bar states the channel, it never asks.
    expect(screen.queryByLabelText('Canal de TikTok')).toBeNull()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(within(screen.getByRole('banner')).queryAllByRole('textbox')).toHaveLength(0)
  })

  // H2 (issue #49): declaring the channel is not proving it. Until the owner authorises that
  // account with TikTok, the panel refuses to open a live it cannot vouch for, and stops naming
  // the account as if it were the shop's.
  it('refuses to open the live while the shop channel is not verified', () => {
    state.shopVerifiedAt = null
    renderWithSurface({ handle: 'mundokawaii' })

    const button = openLiveButton()
    expect(button.disabled).toBe(true)
    expect(describedText(button)).toContain('no está verificado')
    // The handle is not painted: naming an account the panel refuses to open would present it
    // as the shop's channel.
    expect(within(screen.getByRole('banner')).queryByText('mundokawaii')).toBeNull()
    expect(within(screen.getByRole('banner')).queryByText('@')).toBeNull()
  })

  it('opens an unverified channel when the deployment key is on, and says it is a test', () => {
    state.shopVerifiedAt = null
    state.allowUnverified = true
    renderWithSurface({ handle: 'mundokawaii' })

    // A capture test needs lives of shops that cannot authorise an account yet.
    expect(openLiveButton().disabled).toBe(false)
    expect(within(screen.getByRole('banner')).getByText('mundokawaii')).toBeTruthy()
    // And the panel never lets that read as a proven account.
    expect(screen.getByText('Modo de pruebas: canal sin verificar')).toBeTruthy()
  })

  it('keeps the key silent for a verified shop', () => {
    state.allowUnverified = true
    renderWithSurface({ handle: 'mundokawaii' })

    expect(openLiveButton().disabled).toBe(false)
    expect(screen.queryByText('Modo de pruebas: canal sin verificar')).toBeNull()
  })

  it('opens the live again once the channel is verified', () => {
    state.shopVerifiedAt = null
    renderWithSurface({ handle: 'mundokawaii' })
    expect(openLiveButton().disabled).toBe(true)

    state.shopVerifiedAt = 1_700_000_000_000
    cleanup()
    renderWithSurface({ handle: 'mundokawaii' })

    expect(openLiveButton().disabled).toBe(false)
    expect(within(screen.getByRole('banner')).getByText('mundokawaii')).toBeTruthy()
  })

  it('leaves the live unopenable and states why when the shop has no channel', () => {
    renderWithSurface({ handle: null })

    const button = openLiveButton()
    expect(button.disabled).toBe(true)
    // The reason is the shop's missing channel, never an instruction to type one.
    expect(describedText(button)).toContain('no tiene un canal de TikTok')
    expect(describedText(button)).not.toContain('Escribí')
    expect(screen.queryByRole('textbox')).toBeNull()
  })
})

// The channel used to be a field the operator typed in. It is now the shop's datum: these are
// the same behaviours the field had — the arroba, the rule, the value main receives, what
// survives a close — reading it from the shop record instead.
describe('panel — the channel the shop declares', () => {
  it('reads the handle as the shop stores it, with the arroba painted as an adornment', () => {
    renderWithSurface({ handle: 'mundokawaii' })

    const banner = screen.getByRole('banner')
    expect(within(banner).getByText('mundokawaii')).toBeTruthy()
    expect(within(banner).getByText('@').getAttribute('aria-hidden')).toBe('true')
    // Nothing to fill in and nothing to describe: the value is not a control.
    expect(screen.queryByLabelText('Canal de TikTok')).toBeNull()
  })

  // A shop stores the handle, and the arroba is the bar's decoration: main only accepts the
  // handle itself, so the value is normalised before it is validated and mounted.
  it('sends the shop handle to main without the arroba the bar paints', async () => {
    const bridge = renderWithSurface({ handle: '  @balespi.import1  ' })

    expect(openLiveButton().disabled).toBe(false)
    fireEvent.click(openLiveButton())
    await act(async () => {})

    expect(bridge.api.mount).toHaveBeenCalledWith('balespi.import1')
  })

  it('keeps the open button inert while the shop channel is unusable and states the rule', () => {
    for (const invalid of ['a', 'a'.repeat(25), 'mundo kawaii', 'mundo-kawaii']) {
      const { view } = renderWithSurface({ handle: invalid })
      expect(openLiveButton().disabled).toBe(true)
      // Stated as a fact about the stored channel, never as something to retype.
      expect(describedText(openLiveButton())).toContain('El canal de la tienda no sirve')
      expect(describedText(openLiveButton())).toContain('entre 2 y 24 caracteres')
      expect(describedText(openLiveButton())).not.toContain('Escribí')
      view.unmount()
    }
  })

  it('keeps showing the shop channel after the live closes', async () => {
    const bridge = renderWithSurface({ handle: 'mundokawaii' })

    fireEvent.click(openLiveButton())
    await act(async () => {})
    act(() => bridge.emit({ mounted: true, state: 'ready' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar el live' }))
    await act(async () => {})

    expect(within(screen.getByRole('banner')).getByText('mundokawaii')).toBeTruthy()
    expect(openLiveButton().disabled).toBe(false)
  })
})

// T9 (issue #49): the viewer used to mount TikTok's page whatever the account was doing, so an
// operator who was not broadcasting landed on «El LIVE finalizó» plus other shops' suggested
// lives. The panel now asks the server first, and only a confident `offline` keeps it closed:
// the check improves the screen, it never takes the live away because of its own trouble.
describe('panel — the viewer only opens for a channel that is broadcasting', () => {
  // The reason rides the row the power control already points at. One control opens and closes,
  // so it is found by either label.
  function liveAction(): HTMLButtonElement {
    return screen.getByRole('button', { name: /^(Abrir|Cerrar) el live$/ }) as HTMLButtonElement
  }

  function reason(): string | null {
    const id = liveAction().getAttribute('aria-describedby')
    return id ? document.getElementById(id)?.textContent ?? '' : null
  }

  async function open() {
    fireEvent.click(openLiveButton())
    await act(async () => {})
  }

  it('refuses to mount when the account is not broadcasting, and states it as a fact', async () => {
    state.check = { state: 'offline' }
    const bridge = renderWithSurface()

    await open()

    expect(state.checks).toBe(1)
    expect(bridge.api.mount).not.toHaveBeenCalled()
    // The answer belongs to the empty viewer, in the place the operator is looking, and it is not
    // repeated in the strip above: the control is not blocked, so there is no reason to point at.
    expect(screen.getByText(/La cuenta no está transmitiendo ahora mismo/)).toBeTruthy()
    // And it is not repeated in the strip: the control is not blocked, so there is nothing to point at.
    expect(reason() ?? '').not.toContain('no está transmitiendo')
    // Nothing to fix and nothing lost: the control stays ready for when the account is on air.
    expect(openLiveButton().disabled).toBe(false)
    expect(screen.queryByText('Cargando TikTok…')).toBeNull()
  })

  it('presents the answer as a warning surface, with nothing repeated around it', async () => {
    // Artboard 03, with both canvas comments applied: the alert is the whole content of the viewer,
    // and it offers no action because the power control already is the retry.
    state.check = { state: 'offline' }
    renderWithSurface()

    await open()

    const alert = document.querySelector('[data-slot="alert"]') as HTMLElement | null
    expect(alert).not.toBeNull()
    expect(alert?.getAttribute('role')).toBe('status')
    expect(within(alert as HTMLElement).getByText('La cuenta no está transmitiendo')).toBeTruthy()
    expect(within(alert as HTMLElement).getByText(/no está transmitiendo ahora mismo/)).toBeTruthy()
    // Nothing repeated below it, and no second action inside it.
    expect(screen.queryByText('Ningún live conectado')).toBeNull()
    expect(within(alert as HTMLElement).queryByRole('button')).toBeNull()
    expect(screen.queryByRole('button', { name: /Comprobar/i })).toBeNull()
  })

  it('mounts the viewer for a channel that is broadcasting', async () => {
    state.check = { state: 'live' }
    const bridge = renderWithSurface()

    await open()

    expect(bridge.api.mount).toHaveBeenCalledWith('mundokawaii')
    // Nothing to explain: the check agreed with what the shop declares.
    expect(reason()).toBeNull()
  })

  // A check that could not answer must never leave the operator without the viewer, so the
  // unknown states open exactly as they always did and say only that we could not check.
  for (const check of [
    { state: 'unknown', reason: 'failed' },
    { state: 'unknown', reason: 'unauthorized' },
    { state: 'unknown', reason: 'not-configured' },
  ] as const) {
    it(`mounts the viewer when the check answers ${check.reason}, and says we could not check`, async () => {
      state.check = check
      const bridge = renderWithSurface()

      await open()

      expect(bridge.api.mount).toHaveBeenCalledWith('mundokawaii')
      const said = reason() ?? ''
      expect(said).toContain('No pudimos comprobar')
      // It is about the check, not about the shop, and it never reads as "not broadcasting".
      expect(said).not.toContain('no está transmitiendo')
    })
  }

  // Defecto reportado por el operador al terminar un live: el aviso del check quedaba pintado en el
  // visor vacío, así que el panel no volvía al estado con el que abre la app. Ese aviso contesta «¿se
  // puede abrir ahora?», y la pregunta caduca cuando el visor deja de estar montado.
  it('returns to the initial viewer once the live is closed', async () => {
    state.check = { state: 'unknown', reason: 'failed' }
    renderWithSurface()

    await open()
    expect(screen.getByText(/No pudimos comprobar/)).toBeTruthy()

    // El mismo control, ahora «Cerrar el live».
    fireEvent.click(liveAction())
    await act(async () => {})

    expect(screen.queryByText(/No pudimos comprobar/)).toBeNull()
    expect(screen.getByText('Ningún live conectado')).toBeTruthy()
    // Y la tira no describe nada, porque no queda motivo que describir.
    expect(reason()).toBeNull()
  })

  it('mounts the viewer when the check itself throws', async () => {
    state.check = null
    const bridge = renderWithSurface()

    await open()

    expect(state.checks).toBe(1)
    expect(bridge.api.mount).toHaveBeenCalledWith('mundokawaii')
    expect(reason()).toContain('No pudimos comprobar')
  })

  // While the check runs the control keeps the treatment opening always had: the same name, and
  // inert until the surface exists.
  it('keeps the opening treatment while the check runs', async () => {
    let release = () => {}
    state.gate = new Promise<void>(resolve => { release = resolve })
    const bridge = renderWithSurface()

    fireEvent.click(openLiveButton())

    expect(openLiveButton().getAttribute('aria-label')).toBe('Abrir el live')
    expect(openLiveButton().disabled).toBe(true)
    expect(bridge.api.mount).not.toHaveBeenCalled()

    release()
    await act(async () => {})

    expect(bridge.api.mount).toHaveBeenCalledOnce()
    expect(screen.getByRole('button', { name: 'Cerrar el live' })).toBeTruthy()
  })

  // A shop with no channel never reaches the check: the refusal is decided on the panel.
  it('does not ask the server about a shop with no channel', async () => {
    const bridge = renderWithSurface({ handle: null })

    fireEvent.click(openLiveButton())
    await act(async () => {})

    expect(state.checks).toBe(0)
    expect(bridge.api.mount).not.toHaveBeenCalled()
  })
})

// The live surface is a rectangle the main process fills with third-party content. These
// assertions are about the renderer's only two jobs: ask for it, and say what is happening
// without pretending the content is part of this document.
describe('panel — the live surface', () => {
  async function orderLive() {
    fireEvent.click(openLiveButton())
    await act(async () => {})
  }

  it('offers the live only where the native surface exists', () => {
    state.stats = stats
    render(<Panel onEditStore={() => {}} />)

    const cta = screen.getByRole('button', { name: 'Conectá tu primer live' }) as HTMLButtonElement
    expect(cta.disabled).toBe(true)
    expect(screen.queryByRole('button', { name: 'Abrir el live' })).toBeNull()
  })

  it('asks main to mount, after reporting where the rectangle sits', async () => {
    const bridge = renderWithSurface()

    await orderLive()

    expect(bridge.api.mount).toHaveBeenCalledOnce()
    expect(bridge.api.setBounds).toHaveBeenCalled()
    // Position before the guest exists, or the first paint lands at the window origin.
    expect(bridge.calls.indexOf('bounds')).toBeLessThan(bridge.calls.indexOf('mount'))
  })

  // S16: `ready` is what the document reaching `dom-ready` publishes, so the caption must
  // end there and not wait for a second event that may never arrive.
  it('ends the loading caption as soon as the document is ready', async () => {
    const bridge = renderWithSurface()

    await orderLive()
    expect(await screen.findByText('Cargando TikTok…')).toBeTruthy()

    act(() => bridge.emit({ mounted: true, state: 'ready' }))

    expect(screen.queryByText('Cargando TikTok…')).toBeNull()
    expect(screen.queryByText('Ningún live conectado')).toBeNull()
  })

  it('names a failed load instead of showing an empty rectangle', async () => {
    const bridge = renderWithSurface()

    await orderLive()
    act(() => bridge.emit({ mounted: true, state: 'failed', reason: 'NAME_NOT_RESOLVED' }))

    const alert = screen.getByRole('alert')
    expect(alert.textContent).toContain('NAME_NOT_RESOLVED')
    expect(screen.getByRole('region', { name: 'Superficie del live de TikTok' })).toBeTruthy()
    // A failure is not an empty column: the empty state would contradict the alert.
    expect(screen.queryByText('Ningún live conectado')).toBeNull()
  })

  it('names a channel main refused, instead of leaving the rectangle loading', async () => {
    renderWithSurface({ mountFails: true })

    fireEvent.click(openLiveButton())
    await act(async () => {})

    expect(screen.getByRole('alert').textContent).toContain('rechazo del proceso principal')
    expect(screen.queryByText('Cargando TikTok…')).toBeNull()
  })

  // The copy says "reintentá"; without a control that sentence asks for something the
  // operator cannot do. The retry releases the failed guest and mounts a fresh one.
  it('offers a retry that recreates the surface after a failure', async () => {
    const bridge = renderWithSurface()

    await orderLive()
    act(() => bridge.emit({ mounted: true, state: 'failed', reason: 'NAME_NOT_RESOLVED' }))
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }))
    await act(async () => {})

    expect(bridge.calls.filter(call => call !== 'bounds')).toEqual(['mount', 'unmount', 'mount'])
    // The retry asks for the channel that failed, not for whatever the field holds now.
    expect(bridge.api.mount).toHaveBeenLastCalledWith('mundokawaii')
    // The retry re-attaches, so the end action is enabled again afterwards.
    expect((screen.getByRole('button', { name: 'Cerrar el live' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('states the empty column only before the operator asks for the live', async () => {
    renderWithSurface()

    expect(screen.getByText('Ningún live conectado')).toBeTruthy()

    await orderLive()

    expect(screen.getByText('Cargando TikTok…')).toBeTruthy()
    expect(screen.queryByText('Ningún live conectado')).toBeNull()
  })

  it('announces loading through exactly one status element', async () => {
    renderWithSurface()

    await orderLive()

    const statuses = screen.getAllByRole('status')
    expect(statuses).toHaveLength(1)
    expect(statuses[0].textContent).toContain('Cargando TikTok…')
    // The spinner is decoration next to the sentence, not a second announcement.
    expect(statuses[0].querySelector('svg')?.getAttribute('aria-hidden')).toBe('true')
  })

  // S13: jsdom has no layout, so the composition is the artifact: the viewer claims the
  // rest of the column and keeps a floor, so no resize can leave it with zero height.
  it('leaves the viewer the remaining height of the column, without an inner scroll', async () => {
    renderWithSurface()

    // The region is the strip the column owns; the frame inside it is the rectangle the
    // guest paints over, and it is the one that keeps a floor.
    const viewer = screen.getByRole('region', { name: 'Superficie del live de TikTok' })
    const frame = viewer.querySelector('.min-h-40') as HTMLElement
    expect(frame).toBeTruthy()
    const classes = frame.className.split(/\s+/)
    expect(classes).toContain('flex-1')
    expect(classes).toContain('min-h-40')
    expect(classes).not.toContain('overflow-auto')

    const bodyClasses = viewer.className.split(/\s+/)
    expect(bodyClasses).toContain('flex-col')
    expect(bodyClasses).toContain('min-h-0')
    expect(bodyClasses).not.toContain('overflow-auto')
  })

  // Client-side routing swaps the panel out without reloading the document, so nothing
  // else would ever detach the guest: it would keep playing and swallowing pointer events
  // over the next screen at its old rectangle, with no visible control to close it.
  it('releases the surface when the panel unmounts', async () => {
    const bridge = renderWithSurface()

    await orderLive()
    act(() => bridge.emit({ mounted: true, state: 'ready' }))

    bridge.view.unmount()
    await act(async () => {})

    expect(bridge.api.unmount).toHaveBeenCalledOnce()
  })

  // A move is not a resize: collapsing the sidebar shifts the live column by the sidebar
  // width without changing the column's own width, so `ResizeObserver` never fires and the
  // guest would keep painting at the origin it had. The toggle has to re-report. No live is
  // ordered here on purpose: with a reading in progress the rail is retracted by the live (T1, S1),
  // which its own test covers, and this one is about the operator's toggle.
  it('re-reports the rectangle when the sidebar collapses, which moves the column without resizing it', async () => {
    const bridge = renderWithSurface()
    const reported = bridge.api.setBounds.mock.calls.length

    fireEvent.click(within(screen.getByRole('complementary', { name: 'Principal' })).getByRole('button', { name: 'Contraer barra lateral' }))

    expect(bridge.api.setBounds.mock.calls.length).toBeGreaterThan(reported)
  })

  it('closes the surface when the operator asks', async () => {
    const bridge = renderWithSurface()

    await orderLive()
    act(() => bridge.emit({ mounted: true, state: 'ready' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar el live' }))
    await act(async () => {})

    expect(bridge.api.unmount).toHaveBeenCalledOnce()
    expect(screen.getByRole('button', { name: 'Abrir el live' })).toBeTruthy()
  })
})

// S14: the operator decides how much each column weighs, but only between Products and Leads.
// The live column is fixed: the guest is positioned from that column's rectangle, so a drag
// under it would leave the view painted at the old geometry. The one separator that is left
// is the only control for the distribution, so its ARIA contract and its keyboard steps are
// the behaviour.
describe('panel — the draggable distribution', () => {
  function separator(label: string): HTMLElement {
    return screen.getByRole('separator', { name: label })
  }

  function productsRail(): HTMLElement {
    return separator('Ancho de la columna Productos')
  }

  function value(element: HTMLElement): number {
    return Number(element.getAttribute('aria-valuenow'))
  }

  // The template is the artifact in jsdom: the five tracks and the two 10 px rails are still
  // there, so the geometry and the pixel maths did not move even though the first rail is no
  // longer a control.
  function template(): string[] {
    const workspace = document.querySelector('[data-slot="workspace"]') as HTMLElement
    return workspace.style.gridTemplateColumns.split(/\s+/)
  }

  it('renders one vertical separator, between the products and the leads columns', () => {
    state.stats = stats
    render(<Panel onEditStore={() => {}} />)

    const separators = screen.getAllByRole('separator')
    expect(separators).toHaveLength(1)
    for (const element of separators) {
      expect(element.getAttribute('aria-orientation')).toBe('vertical')
      expect(element.getAttribute('tabindex')).toBe('0')
      expect(value(element)).toBeGreaterThan(0)
      expect(Number(element.getAttribute('aria-valuemin'))).toBeGreaterThan(0)
      expect(Number(element.getAttribute('aria-valuemax'))).toBeGreaterThan(value(element))
      expect(element.getAttribute('aria-valuetext')).toBe(`${value(element)} píxeles`)
    }
    expect(separators.map(element => element.getAttribute('aria-label'))).toEqual([
      'Ancho de la columna Productos',
    ])
  })

  // The grip's hint was the native `title` on the rail; it is the primitive's bubble now, opened from
  // the rail's own focus stop, and the same sentence stays the rail's description so the keyboard
  // reaches it without the bubble being the only place it lives.
  it('explains the grip in a themed bubble instead of a native title', async () => {
    state.stats = stats
    render(<Panel onEditStore={() => {}} />)

    const grip = productsRail()
    const hint = 'Arrastrá o usá las flechas (16 px, Shift 48 px) para ajustar el ancho'
    expect(grip.getAttribute('title')).toBeNull()
    expect(describedText(grip)).toBe(hint)

    grip.focus()
    const bubble = await waitFor(() => {
      const found = document.querySelector('[data-slot="tooltip-content"]')
      expect(found).not.toBeNull()
      return found as HTMLElement
    })

    expect(bubble.textContent).toBe(hint)
    expect(bubble.className).toContain('bg-foreground')
  })

  // The boundary between Live and Products keeps its 10 px track and draws a line, but it is
  // not a control: no role, no focus stop, no resize cursor and no grip to grab.
  it('leaves the live boundary as a static rail with nothing to operate', () => {
    state.stats = stats
    render(<Panel onEditStore={() => {}} />)

    expect(screen.queryByRole('separator', { name: 'Ancho de la columna Live de TikTok' })).toBeNull()
    const rails = document.querySelectorAll('[data-slot="workspace"] > [aria-hidden="true"]')
    expect(rails).toHaveLength(1)
    const rail = rails[0] as HTMLElement
    expect(rail.getAttribute('role')).toBeNull()
    expect(rail.hasAttribute('tabindex')).toBe(false)
    expect(rail.className).not.toContain('cursor-col-resize')
    expect(rail.querySelector('[data-slot="separator"]')).toBeTruthy()
    // Still a track of its own: the five-track template did not change.
    expect(template().slice(0, 4)).toEqual(['400px', '10px', '320px', '10px'])
  })

  it('moves 16 px with the arrow keys and 48 px with Shift', () => {
    state.stats = stats
    render(<Panel onEditStore={() => {}} />)
    const products = productsRail()
    const before = value(products)

    fireEvent.keyDown(products, { key: 'ArrowRight' })
    expect(value(products)).toBe(before + 16)

    fireEvent.keyDown(products, { key: 'ArrowRight', shiftKey: true })
    expect(value(products)).toBe(before + 64)

    fireEvent.keyDown(products, { key: 'ArrowLeft' })
    expect(value(products)).toBe(before + 48)
  })

  it('redistributes the pair, so one column only gives what the next one takes', () => {
    state.stats = stats
    render(<Panel onEditStore={() => {}} />)
    const products = productsRail()
    const beforeProducts = value(products)

    fireEvent.keyDown(products, { key: 'ArrowRight' })

    // Products grew by exactly one step and the live track did not move at all; the pair's
    // total is unchanged, so Leads gave up the same 16 px. A separator moves the line, it
    // never creates width.
    expect(template().slice(0, 4)).toEqual(['400px', '10px', `${beforeProducts + 16}px`, '10px'])
    expect(value(products)).toBe(beforeProducts + 16)
  })

  it('clamps the separator at its minimum width', () => {
    state.stats = stats
    render(<Panel onEditStore={() => {}} />)
    const products = productsRail()

    expect(Number(products.getAttribute('aria-valuemin'))).toBe(240)
    for (let press = 0; press < 40; press += 1) fireEvent.keyDown(products, { key: 'ArrowLeft' })
    expect(value(products)).toBe(240)
  })

  it('clamps at the ceiling it announces, so ARIA never promises more than the drag gives', () => {
    state.stats = stats
    render(<Panel onEditStore={() => {}} />)
    const products = productsRail()

    for (let press = 0; press < 60; press += 1) fireEvent.keyDown(products, { key: 'ArrowRight' })

    expect(value(products)).toBe(Number(products.getAttribute('aria-valuemax')))
  })

  it('follows a drag with the pointer', () => {
    state.stats = stats
    render(<Panel onEditStore={() => {}} />)
    const products = productsRail()
    const before = value(products)

    fireEvent(products, new MouseEvent('pointerdown', { clientX: 500, bubbles: true }))
    fireEvent(products, new MouseEvent('pointermove', { clientX: 540, bubbles: true }))
    fireEvent(products, new MouseEvent('pointerup', { clientX: 540, bubbles: true }))
    expect(value(products)).toBe(before + 40)

    // A move after the pointer is released must not keep resizing.
    fireEvent(products, new MouseEvent('pointermove', { clientX: 600, bubbles: true }))
    expect(value(products)).toBe(before + 40)
  })

  // The artboard's breakpoint: one column, and nothing left to separate.
  it('stacks the columns and drops the separator below the narrow breakpoint', () => {
    stubMatchMedia(true)
    state.stats = stats
    render(<Panel onEditStore={() => {}} />)

    expect(screen.queryAllByRole('separator')).toHaveLength(0)
    const workspace = document.querySelector('[data-slot="workspace"]') as HTMLElement
    expect(workspace.className.split(/\s+/)).toContain('grid-cols-1')
    for (const heading of ['Live de TikTok', 'Productos', 'Leads']) {
      expect(screen.getByRole('heading', { level: 2, name: heading })).toBeTruthy()
    }
  })
})

// jsdom has no layout, so the measured width is forced on the grid and a `resize` event runs
// the same code path the window resize does. The invariants below are the ones the split
// promises the operator, and every one of them was broken by a fit that clamped to 1 px
// instead of to each column's minimum.
describe('panel — the split keeps its own numbers', () => {
  function stubLayout(width: number) {
    stubMatchMedia(false)
    const bridge = renderWithSurface()
    const workspace = document.querySelector('[data-slot="workspace"]') as HTMLElement
    let measured = width
    Object.defineProperty(workspace, 'clientWidth', { configurable: true, get: () => measured })
    function measure(next = measured) {
      measured = next
      act(() => { window.dispatchEvent(new Event('resize')) })
    }
    measure()
    return { ...bridge, workspace, measure }
  }

  // The template is the artifact: three tracks and the two rails between them. The first rail
  // is a boundary the operator cannot drag and the second one is the control, but both keep
  // their own 10 px track, so the geometry the pixel maths assumes did not move. The third
  // column is the remainder, so a wrong fit shows up as a wrong remainder instead of
  // disappearing off the end of the row.
  function tracks(workspace: HTMLElement, measured: number): [number, number, number] {
    const parts = workspace.style.gridTemplateColumns.split(/\s+/)
    expect(parts).toHaveLength(6)
    expect(parts.slice(4)).toEqual(['minmax(0,', '1fr)'])
    const [live, railOne, products, railTwo] = parts.slice(0, 4).map(part => Number.parseFloat(part))
    expect(railOne).toBe(10)
    expect(railTwo).toBe(10)
    return [live, products, measured - live - products - 20]
  }

  function rail(element: HTMLElement, name: 'aria-valuemin' | 'aria-valuemax' | 'aria-valuenow'): number {
    return Number(element.getAttribute(name))
  }

  function productsRail(): HTMLElement {
    return screen.getByRole('separator', { name: 'Ancho de la columna Productos' })
  }

  it('keeps every column at its minimum and the rail inside its own range after a resize', () => {
    const { workspace } = stubLayout(932)

    const [live, products, leads] = tracks(workspace, 932)
    expect(live).toBeGreaterThanOrEqual(340)
    expect(products).toBeGreaterThanOrEqual(240)
    expect(leads).toBeGreaterThanOrEqual(260)
    // The measured width is spent exactly: no gap and no horizontal overflow.
    expect(live + products + leads + 20).toBe(932)

    // One control is left, and it splits the products/leads pair.
    expect(screen.getAllByRole('separator')).toHaveLength(1)
    const element = productsRail()
    expect(rail(element, 'aria-valuenow')).toBeGreaterThanOrEqual(rail(element, 'aria-valuemin'))
    expect(rail(element, 'aria-valuenow')).toBeLessThanOrEqual(rail(element, 'aria-valuemax'))
    // The rail reports the column it splits, and its ceiling is what the next column can give
    // up: what the drag and the keys actually deliver.
    expect(rail(element, 'aria-valuenow')).toBe(products)
    expect(rail(element, 'aria-valuemax')).toBe(products + leads - 260)
    // The live boundary has no value to report: it is a static rail now.
    expect(screen.queryByRole('separator', { name: 'Ancho de la columna Live de TikTok' })).toBeNull()
  })

  it('delivers the step the arrows announce, and stops exactly on the bound', () => {
    stubLayout(932)
    const products = productsRail()
    const max = rail(products, 'aria-valuemax')

    // An arrow right never shrinks a column, not even one step away from the ceiling: the
    // step used to be spent pulling a value that had drifted past its own maximum back in.
    const startedAt = rail(products, 'aria-valuenow')
    fireEvent.keyDown(products, { key: 'ArrowRight' })
    expect(rail(products, 'aria-valuenow')).toBeGreaterThanOrEqual(startedAt)
    expect(rail(products, 'aria-valuenow')).toBe(Math.min(startedAt + 16, max))

    // `Shift` moves a whole 48 px of the pair the rail splits, not the remainder the ceiling
    // happens to leave.
    const shifted = rail(products, 'aria-valuenow')
    fireEvent.keyDown(products, { key: 'ArrowRight', shiftKey: true })
    expect(rail(products, 'aria-valuenow')).toBe(Math.min(shifted + 48, rail(products, 'aria-valuemax')))
    expect(rail(products, 'aria-valuenow')).toBeGreaterThan(shifted)
    expect(rail(products, 'aria-valuenow')).toBeLessThanOrEqual(rail(products, 'aria-valuemax'))
  })

  it('delivers a full step from the floor, and stops exactly on the ceiling', () => {
    stubLayout(932)
    const products = productsRail()
    const min = rail(products, 'aria-valuemin')

    for (let press = 0; press < 10; press += 1) fireEvent.keyDown(products, { key: 'ArrowLeft' })
    expect(rail(products, 'aria-valuenow')).toBe(min)

    // A whole step, not a residue of a value that had drifted out of range.
    fireEvent.keyDown(products, { key: 'ArrowRight' })
    expect(rail(products, 'aria-valuenow')).toBe(min + 16)
    fireEvent.keyDown(products, { key: 'ArrowLeft', shiftKey: true })
    expect(rail(products, 'aria-valuenow')).toBe(min)
    // A whole step as far as the announced ceiling allows. What must hold is that the step is
    // not a remainder and never passes the bound the rail reports.
    fireEvent.keyDown(products, { key: 'ArrowRight', shiftKey: true })
    expect(rail(products, 'aria-valuenow')).toBe(Math.min(min + 48, rail(products, 'aria-valuemax')))

    // From there the ceiling is the only thing left: the bound is reached, never passed.
    fireEvent.keyDown(products, { key: 'ArrowRight' })
    expect(rail(products, 'aria-valuenow')).toBe(Math.min(min + 64, rail(products, 'aria-valuemax')))
    expect(rail(products, 'aria-valuenow')).toBeLessThanOrEqual(rail(products, 'aria-valuemax'))
  })

  // Below the width where all three minimums fit there is no honest split: the tracks would
  // have to break a minimum or overflow the row. The workspace stacks there instead, and
  // the split comes back as soon as the measured width can hold all three again.
  it('stacks instead of breaking its minimums when the measured width cannot hold all three', () => {
    const { workspace, measure } = stubLayout(800)

    expect(screen.queryAllByRole('separator')).toHaveLength(0)
    expect(workspace.className.split(/\s+/)).toContain('grid-cols-1')

    measure(1400)

    const [live, products, leads] = tracks(workspace, 1400)
    expect(live).toBeGreaterThanOrEqual(340)
    expect(products).toBeGreaterThanOrEqual(240)
    expect(leads).toBeGreaterThanOrEqual(260)
    expect(live + products + leads + 20).toBe(1400)
    expect(screen.getAllByRole('separator')).toHaveLength(1)
  })

  // The resize event fires far more often than the layout actually changes, and the fit is
  // applied to the widths it produced last time. Re-measuring the same width must not walk
  // the columns down towards their minimums.
  it('is idempotent across repeated measurements of the same width', () => {
    const { workspace, measure } = stubLayout(1400)
    const first = tracks(workspace, 1400)

    measure()
    measure()

    expect(tracks(workspace, 1400)).toEqual(first)
  })

  // The live column is fixed: the guest is positioned from that column's rectangle, so a drag
  // under it would leave the view painted at the old geometry. The products rail moves the
  // line in its own pair and nothing else.
  it('does not let the products rail move the live column', () => {
    const { workspace } = stubLayout(1400)

    const [liveBefore, productsBefore, leadsBefore] = tracks(workspace, 1400)
    const products = productsRail()
    const valueBefore = rail(products, 'aria-valuenow')

    fireEvent.keyDown(products, { key: 'ArrowLeft' })
    fireEvent.keyDown(products, { key: 'ArrowRight', shiftKey: true })
    fireEvent.keyDown(products, { key: 'ArrowLeft', shiftKey: true })

    const [liveAfter, productsAfter, leadsAfter] = tracks(workspace, 1400)
    expect(liveAfter).toBe(liveBefore)
    // The pair only moved the line between its two columns, in both directions.
    expect(productsAfter).not.toBe(productsBefore)
    expect(productsAfter + leadsAfter).toBe(productsBefore + leadsBefore)
    expect(rail(products, 'aria-valuenow')).not.toBe(valueBefore)
    expect(liveAfter + productsAfter + leadsAfter + 20).toBe(1400)
  })
})

// The first column's header is one row: title and actions, and the channel lives in the top bar
// as the shop's datum. The isolation sentence the operator asked to remove is gone.
describe('panel — the live column header', () => {
  function renderPanel(handle: string | null = 'mundokawaii') {
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
    window.livefyLive = {
      status: vi.fn(async (): Promise<LiveSurfaceStatus> => ({ mounted: false, state: 'idle' })),
      mount: vi.fn(async (): Promise<LiveSurfaceStatus> => ({ mounted: true, state: 'loading' })),
      setBounds: vi.fn(async () => true),
      setVisible: vi.fn(async () => true),
      unmount: vi.fn(async (): Promise<LiveSurfaceStatus> => ({ mounted: false, state: 'idle' })),
      onStatus: () => () => {},
    }
    state.stats = stats
    state.shopHandle = handle
    render(<Panel onEditStore={() => {}} />)
  }

  // The channel does not live in the column: it is the shop's, it opens the live from the top
  // bar, and the column header spends its row on the live itself.
  it('states the shop channel in the top bar, next to the shop and the live action', () => {
    renderPanel()

    const banner = screen.getByRole('banner')
    expect(within(banner).getByText('mundokawaii')).toBeTruthy()
    expect(within(banner).getByText('Mundo Kawaii')).toBeTruthy()
    expect(within(banner).getByRole('button', { name: 'Abrir el live' })).toBeTruthy()
    // Not inside any card: the live column is the only card it used to sit in.
    expect(within(banner).getByText('mundokawaii').closest('[data-slot="card"]')).toBeNull()
  })

  // The field had a label for assistive technology because it was a control. A value has no
  // label and no field: it is text in the bar, read with the shop name.
  it('states the channel as text instead of a labelled field', () => {
    renderPanel()

    expect(screen.queryByText('Canal de TikTok')).toBeNull()
    expect(screen.queryByLabelText('Canal de TikTok')).toBeNull()
    expect(screen.queryByRole('textbox')).toBeNull()
  })

  it('no longer explains the isolation or the saved login above the viewer', () => {
    renderPanel()

    expect(screen.queryByText(/superficie aislada, sin Node y con sandbox\. El login se guarda/)).toBeNull()
  })

  it('still states why the open button is inert while the shop has no channel', () => {
    renderPanel(null)

    const button = screen.getByRole('button', { name: 'Abrir el live' }) as HTMLButtonElement
    expect(button.disabled).toBe(true)
    const describedBy = button.getAttribute('aria-describedby') as string
    expect(document.getElementById(describedBy)?.textContent).toContain('no tiene un canal de TikTok')
  })
})

// The chosen artboard is one card for the live column with two regions: the isolated surface
// as a strip on top and the comments below it. Only the surface exists as data today, so the
// comments region states its empty state instead of inventing a feed.
describe('panel — the live card regions', () => {
  function retractButton(name: 'Retraer el live' | 'Mostrar el live'): HTMLButtonElement {
    return screen.getByRole('button', { name }) as HTMLButtonElement
  }

  function viewerRegion(): HTMLElement {
    return screen.getByRole('region', { name: 'Superficie del live de TikTok' })
  }

  function commentsRegion(): HTMLElement {
    return screen.getByRole('region', { name: 'Comentarios' })
  }

  /**
   * One batch of one chat frame, as main hands it over: session `s1`, ordinal 1. The frame is the
   * shape the writer validates and the rail draws, so a written batch is readable in `state`.
   */
  async function emitOneBatch(ingest: ReturnType<typeof ingestStub>): Promise<void> {
    const frame = JSON.stringify({
      event: 'chat',
      data: { messageUuid: 'm1', comment: 'hola', user: { id: '1', uniqueId: 'yuli', nickname: 'Yuli' } },
    })
    await act(async () => {
      ingest.emit({ channel: 'batch', session: 's1', n: 1, at: 1, frames: [frame] })
    })
  }

  it('splits the live column into exactly the viewer and the comments regions', () => {
    renderWithSurface()

    const column = screen.getByRole('region', { name: 'Live de TikTok' })
    const regions = within(column).getAllByRole('region')

    expect(regions).toHaveLength(2)
    expect(regions[0]).toBe(viewerRegion())
    expect(regions[1]).toBe(commentsRegion())
  })

  // The retract control's hint repeated its own name in a native `title`; it is the primitive's bubble
  // now, with nothing described twice, and the expanded state and the click stay the button's own.
  it('explains the retract control in the primitive’s bubble instead of a native title', async () => {
    renderWithSurface()

    const toggle = retractButton('Retraer el live')
    expect(toggle.getAttribute('title')).toBeNull()
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(toggle.getAttribute('aria-describedby')).toBeNull()

    toggle.focus()
    const bubble = await waitFor(() => {
      const found = document.querySelector('[data-slot="tooltip-content"]')
      expect(found).not.toBeNull()
      return found as HTMLElement
    })
    expect(bubble.textContent).toBe('Retraer el live')
  })

  it('retracts the viewer, keeps the comments region and restores both', () => {
    renderWithSurface()
    const viewer = viewerRegion()
    const comments = commentsRegion()
    const toggle = retractButton('Retraer el live')

    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(toggle.getAttribute('aria-controls')).toBe(viewer.id)
    expect(viewer.hasAttribute('hidden')).toBe(false)

    fireEvent.click(toggle)

    const restore = retractButton('Mostrar el live')
    expect(restore.getAttribute('aria-expanded')).toBe('false')
    expect(viewer.hasAttribute('hidden')).toBe(true)
    expect(comments.hasAttribute('hidden')).toBe(false)
    // Retracted, the comments region is the only one left with height to claim.
    expect(comments.className.split(/\s+/)).toContain('grow-[30]')
    expect(comments.className.split(/\s+/)).toContain('basis-0')
    expect(comments.className.split(/\s+/)).toContain('min-h-0')

    fireEvent.click(restore)

    expect(retractButton('Retraer el live').getAttribute('aria-expanded')).toBe('true')
    expect(viewer.hasAttribute('hidden')).toBe(false)
    expect(comments.hasAttribute('hidden')).toBe(false)
  })

  // The guest lives in the main process. Retracting hides it and expanding measures it
  // again; neither releases it, so the operator gets back the same live.
  it('re-measures the guest on expand, without unmounting it', async () => {
    const bridge = renderWithSurface()

    fireEvent.click(openLiveButton())
    await act(async () => {})
    act(() => bridge.emit({ mounted: true, state: 'ready' }))

    fireEvent.click(retractButton('Retraer el live'))
    await act(async () => {})
    const retracted = bridge.api.setBounds.mock.calls.length

    fireEvent.click(retractButton('Mostrar el live'))
    await act(async () => {})
    expect(bridge.api.setBounds.mock.calls.length).toBeGreaterThan(retracted)

    expect(bridge.api.unmount).not.toHaveBeenCalled()
    expect(bridge.api.mount).toHaveBeenCalledOnce()
  })

  // Main refuses a rectangle with no visible area, so a 0×0 resize cannot hide the guest:
  // it keeps its last rectangle and keeps painting over the comments. Visibility is its own
  // state, and hiding is not releasing.
  it('hides the guest on retract and shows it again on expand, without unmounting it', async () => {
    const bridge = renderWithSurface()

    fireEvent.click(openLiveButton())
    await act(async () => {})
    act(() => bridge.emit({ mounted: true, state: 'ready' }))

    fireEvent.click(retractButton('Retraer el live'))
    await act(async () => {})
    expect(bridge.api.setVisible).toHaveBeenLastCalledWith(false)

    fireEvent.click(retractButton('Mostrar el live'))
    await act(async () => {})
    expect(bridge.api.setVisible).toHaveBeenLastCalledWith(true)

    expect(bridge.api.unmount).not.toHaveBeenCalled()
    expect(bridge.api.mount).toHaveBeenCalledOnce()
    expect(screen.getByRole('button', { name: 'Cerrar el live' })).toBeTruthy()
  })

  // jsdom has no layout, so the flex basis is the artifact, like the viewer's floor above:
  // the column opens at 70 % viewer and 30 % comments while both are visible, and retracting
  // leaves the comments as the only region that can claim the height, because `hidden` takes
  // the viewer out of the flex line instead of shrinking it.
  it('opens at 70 % viewer and 30 % comments, and hands the column to the comments when retracted', () => {
    renderWithSurface()
    const viewer = viewerRegion()
    const comments = commentsRegion()

    // The split is by weight over a zero basis, so it holds whatever height the column gets
    // instead of depending on a percentage of a definite one.
    const viewerClasses = viewer.className.split(/\s+/)
    expect(viewerClasses).toContain('grow-[70]')
    expect(viewerClasses).toContain('basis-0')
    expect(viewerClasses).toContain('min-h-0')

    const commentsClasses = comments.className.split(/\s+/)
    expect(commentsClasses).toContain('grow-[30]')
    expect(commentsClasses).toContain('basis-0')
    expect(commentsClasses).toContain('min-h-0')
    // No fixed floor inside the 30 % region: at a short window the empty state would overflow
    // the card instead of filling what its region owns.
    expect(comments.querySelector('.min-h-40')).toBeNull()

    fireEvent.click(retractButton('Retraer el live'))

    expect(viewer.hasAttribute('hidden')).toBe(true)
    expect(comments.className.split(/\s+/)).toContain('grow-[30]')
    expect(comments.className.split(/\s+/)).not.toContain('grow-[70]')
    expect(comments.querySelector('.min-h-40')).toBeNull()
  })

  it('says the shop is not transmitting when there is no live at all', async () => {
    renderWithSurface({ feed: NO_LIVE })
    // S11: the first page is a promise now — the disk, then the record — so the rail settles one
    // microtask after the mount instead of on it.
    await act(async () => {})
    const comments = commentsRegion()

    expect(within(comments).getByRole('heading', { level: 3, name: 'Comentarios' })).toBeTruthy()
    expect(within(comments).getByText('La tienda no está transmitiendo')).toBeTruthy()
    // Nothing to read is not the same as failing to read: the failure copy stays out of it.
    expect(within(comments).queryByText(/No pudimos leer/)).toBeNull()
    expect(within(comments).queryByRole('log')).toBeNull()
  })

  it('renders the reading with author, text and time for each comment', async () => {
    // S10: the first page is the live's own local transcript, projected here exactly as the tail is.
    transcriptOf([
      { at: at(20, 44), frame: chatFrame('hola!! hacen envío a Medellín?', { user: 'yuli', messageUuid: 'm-1' }) },
      { at: at(20, 44), frame: chatFrame('💗', { user: 'rochi', messageUuid: 'm-2' }) },
    ])
    const view = renderWithSurface()
    await openReading(view)
    // S15/S17: the same two comments arrive again from the socket — the replay of a remount — and the
    // merge draws each one once: the same person, the same instant, the same text is one row.
    await emitBatch(view, [
      chatFrame('hola!! hacen envío a Medellín?', { user: 'yuli', messageUuid: 'm-1' }),
      chatFrame('💗', { user: 'rochi', messageUuid: 'm-2' }),
    ])
    const comments = commentsRegion()

    const log = within(comments).getByRole('log')
    const rows = within(log).getAllByRole('listitem')
    expect(rows).toHaveLength(2)
    expect(within(rows[0]).getByText('yuli')).toBeTruthy()
    expect(within(rows[0]).getByText('hola!! hacen envío a Medellín?')).toBeTruthy()
    // The hour is the operator's, read from the comment's own time.
    expect(within(rows[0]).getByText('20:44')).toBeTruthy()
    // The header counts what the reading counted (S4's `comments` fact).
    expect(within(comments).getByText('2 leídos')).toBeTruthy()
  })

  it('says the reading is live and nothing was said yet, and calls it no failure', async () => {
    const view = renderWithSurface()
    await openReading(view)
    const comments = commentsRegion()

    expect(within(comments).getByText('Todavía no hay comentarios')).toBeTruthy()
    // A live that has said nothing yet is not a live we failed to read: the failure copy stays out.
    expect(within(comments).queryByText(/No pudimos leer/)).toBeNull()
    expect(within(comments).queryByRole('log')).toBeNull()
  })

  it('says the live ended instead of showing an empty list', async () => {
    // A live this machine never read: the record's live row is the only place its ending is written,
    // and `railStateFor` reads it the same way it reads the ingestor's own facts.
    state.watch = watchOf({ status: 'ended', endedAt: at(20, 47), endReason: 'STREAM_END' })
    // V4 (issue #110), S3: the number the note prints comes from its own document now.
    state.counter = { comments: 248 }
    renderWithSurface({ feed: NO_LIVE })
    await act(async () => {})
    const comments = commentsRegion()

    expect(within(comments).getByText('El live terminó a las 20:47')).toBeTruthy()
    expect(within(comments).getByText('Se guardaron los 248 comentarios. Ya no entran nuevos.')).toBeTruthy()
    expect(within(comments).queryByRole('log')).toBeNull()
  })

  it('says it could not read, names the reason, and lets the operator retry', async () => {
    // The failure detail is a clock, so the reading's own clock is the one the test fixes.
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date(2026, 10, 29, 20, 51))
      const view = renderWithSurface()
      await act(async () => {})
      fireEvent.click(openLiveButton())
      await act(async () => {})
      // S8 (U1b): a close the vendor numbered is the one failure this side can publish, and the
      // ingestor words it in its own vocabulary (4403 is NO_PERMISSION).
      await act(async () => {
        view.ingest.emit({ channel: 'status', session: 's1', state: 'failed', closeCode: 4403, buffered: 0 })
      })
      const comments = commentsRegion()

      expect(within(comments).getByText('No pudimos leer los comentarios')).toBeTruthy()
      // Hallazgo (c): the same line as before — `{detalle} · {hora}` — fed by the ingestor's failure
      // (the vendor's own message when it named one, its close name otherwise).
      expect(within(comments).getByText('NO_PERMISSION · 20:51')).toBeTruthy()

      const retry = within(comments).getByRole('button', { name: /Reintentar/ })
      // The reading was opened by this mount, so the sockets counted are the ones the retry adds.
      const started = retryStarts()
      fireEvent.click(retry)
      await act(async () => {})
      // The reading lives in the main process: a retry is a new socket, not a Convex action.
      expect(retryStarts()).toBe(started + 1)
    } finally {
      vi.useRealTimers()
    }
  })

  // Issue #59: the thread carries more than comments, and each kind is drawn by what it is. A join
  // is no longer one of the kinds (R3.6, issue #68): the frame is stored and the rail never draws it,
  // so the copy and the test that drew «se unió» are gone with the row.
  it('draws a gift with its name and how many, and says who sent it', async () => {
    // S15: the rows after the first page are the ones the bridge pushes, projected by the same
    // `projectEvent` the record's page went through.
    const view = renderWithSurface()
    await openReading(view)
    await emitBatch(view, [
      chatFrame('hola!!', { user: 'yuli' }),
      eventFrame('gift', {
        msgId: 'g-1',
        giftName: 'Cono de helado',
        diamondCount: 1,
        repeatCount: 1,
        user: { id: 'id-david', uniqueId: 'david', nickname: 'david' },
      }),
    ])
    const log = within(commentsRegion()).getByRole('log')

    expect(within(log).getByText('david')).toBeTruthy()
    expect(within(log).getByText('Cono de helado')).toBeTruthy()
    expect(within(log).getByText('×1')).toBeTruthy()
  })

  // S3: a burst of forty likes must not become forty rows and bury the comment under them.
  it('collapses a run of likes into one row and keeps the comment visible', async () => {
    // The rail draws the newest forty rows, so the burst and the comment share the window exactly:
    // one more like would push the comment out of the window, which is the same cut the record's page
    // made before this change.
    const burst = Array.from({ length: 39 }, (_, index) => eventFrame('like', {
      msgId: `l${index}`,
      count: 1,
      total: index + 1,
      createTime: at(20, 47) + index,
      user: { id: `id-fan${index}`, uniqueId: `fan${index}`, nickname: `fan${index}` },
    }))
    const view = renderWithSurface()
    await openReading(view)
    await emitBatch(view, [chatFrame('llega a Córdoba?', { at: at(20, 44) }), ...burst])
    const log = within(commentsRegion()).getByRole('log')

    expect(within(log).getByText('llega a Córdoba?')).toBeTruthy()
    expect(within(log).getAllByRole('listitem')).toHaveLength(2)
    expect(within(log).getByText(/dieron me gusta/)).toBeTruthy()
  })

  // Issue #59: closing the live surface closes the capture with it. A reading that survives the
  // power button collects comments for a viewer nobody has open.
  // T7 (issue #60): the capture is now the socket in the main process, so the same control is what
  // cuts it, and it stops alongside the transmission that marks the live `STOPPED`.
  it('stops the reading when the power control closes the live', async () => {
    state.stopReads = 0
    const { ingest } = renderWithSurface({ feed: NO_LIVE })
    await act(async () => {})

    fireEvent.click(openLiveButton())
    await act(async () => {})
    // Turning the live on is what opens the socket, once.
    expect(ingest.api.start).toHaveBeenCalledTimes(1)
    expect(ingest.api.stop).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Cerrar el live' }))
    await act(async () => {})

    expect(state.stopReads).toBe(1)
    expect(ingest.api.stop).toHaveBeenCalledTimes(1)
    // Opening the viewer is what starts a reading; closing it never starts another one.
    expect(ingest.api.start).toHaveBeenCalledTimes(1)
  })

  // A deployment older than this bundle can still serve a kind the rail no longer draws. It must be
  // dropped, not painted: that skew once put join rows back on screen with a name and no text.
  //
  // S1: a type the projection does not draw produces no row, so the bridge pushes nothing for it.
  it('ignores a timeline kind this build does not draw', async () => {
    const view = renderWithSurface({ feed: NO_LIVE })
    await openReading(view)
    await act(async () => {
      view.ingest.emit({
        channel: 'batch',
        session: 's1',
        n: 1,
        at: at(20, 46),
        frames: [JSON.stringify({ event: 'member', data: { user: { id: 'id-valeria', uniqueId: 'valeria', nickname: 'valeria' } } })],
      })
    })
    await act(async () => {})

    const log = within(commentsRegion()).queryByRole('log')
    expect(log).toBeNull()
    expect(within(commentsRegion()).queryByText('valeria')).toBeNull()
  })

  // The stale-reading heal: an app closed from a terminal leaves its transmission `connected`, and
  // the rail would show those old comments as if they were arriving. It closed silently once
  // because it was gated on the dashboard's `liveConnection`, which is always null — this test is
  // what keeps it honest.
  // S7 (T4): what licenses closing it is an empty answer from the main process, not this renderer's
  // hook state, and one mount closes the transmission at most once.
  it('closes a transmission left running by a run that ended without the power control', async () => {
    state.stopReads = 0
    state.watch = watchOf({ status: 'connected' })
    const { ingest, view } = renderWithSurface()

    await act(async () => {})

    expect(ingest.api.readers).toHaveBeenCalled()
    expect(state.stopReads).toBe(1)

    // The same mount never heals twice, even if the record flaps and comes back `connected`.
    state.watch = watchOf({ status: 'reconnecting' })
    view.rerender(<Panel onEditStore={() => {}} />)
    await act(async () => {})
    state.watch = watchOf({ status: 'connected' })
    view.rerender(<Panel onEditStore={() => {}} />)
    await act(async () => {})

    expect(state.stopReads).toBe(1)
  })

  // S7 (T4), the defect itself: `private-access.tsx` unmounts the panel while `useConvexAuth`
  // reports `isLoading || isRefreshing`, with no click at all. The reading lives in the main process
  // and keeps its socket, so a renderer that just mounted is not «nobody is reading».
  it('leaves a transmission alone when a reading session is still alive in the main process', async () => {
    state.stopReads = 0
    const first = renderWithSurface({ feed: NO_LIVE })
    await act(async () => {})
    fireEvent.click(openLiveButton())
    await act(async () => {})
    expect(first.ingest.api.start).toHaveBeenCalledTimes(1)

    // The reading survives the unmount: main still answers with the session it is reading with.
    state.readers = [{ session: 's1', liveId: '7711752005601594113', mine: true }]
    first.view.unmount()

    state.watch = watchOf({ status: 'connected' })
    const second = renderWithSurface()
    await act(async () => {})

    expect(second.ingest.api.readers).toHaveBeenCalled()
    expect(state.stopReads).toBe(0)
    // The remounted panel only looked: it did not open a second reader.
    expect(second.ingest.api.start).not.toHaveBeenCalled()
  })

  // S7 (T4): the attempt is claimed before the await, so a record that flaps and comes back
  // `connected` while the answer is in flight still asks main once and heals once.
  it('asks main once and heals once when the record flaps before the answer arrives', async () => {
    state.stopReads = 0
    let release: () => void = () => {}
    state.holdReaders = new Promise<void>(resolve => { release = resolve })
    state.watch = watchOf({ status: 'connected' })
    const { ingest, view } = renderWithSurface()
    await act(async () => {})
    expect(ingest.api.readers).toHaveBeenCalledTimes(1)

    state.watch = watchOf({ status: 'reconnecting' })
    view.rerender(<Panel onEditStore={() => {}} />)
    await act(async () => {})
    state.watch = watchOf({ status: 'connected' })
    view.rerender(<Panel onEditStore={() => {}} />)
    await act(async () => {})

    release()
    await act(async () => {})

    expect(ingest.api.readers).toHaveBeenCalledTimes(1)
    expect(state.stopReads).toBe(1)
  })

  // S7 (T4): the question is «is anybody reading?», not «is anybody reading this live?». A reader
  // on another live is still a reader, and closing this transmission is not the heal's call.
  it('leaves the transmission alone when the only reader is on another live', async () => {
    state.stopReads = 0
    state.readers = [{ session: 's9', liveId: 'another-live', mine: true }]
    state.watch = watchOf({ status: 'connected' })
    const { ingest } = renderWithSurface()

    await act(async () => {})

    expect(ingest.api.readers).toHaveBeenCalled()
    expect(state.stopReads).toBe(0)
  })

  // S7 (T4): `reconnecting` is a transmission the backend calls connected; with no reader behind
  // it, it is exactly the stale row the heal exists for.
  it('closes a reconnecting transmission nobody is reading', async () => {
    state.stopReads = 0
    state.watch = watchOf({ status: 'reconnecting' })
    const { ingest } = renderWithSurface()

    await act(async () => {})

    expect(ingest.api.readers).toHaveBeenCalled()
    expect(state.stopReads).toBe(1)
  })

  // S7 (T4): a rejected reader query is an unknown answer, not an empty one. The baseline is to
  // leave the transmission alone; the call is guarded so it never throws.
  it('leaves the transmission alone when the reader query fails', async () => {
    state.stopReads = 0
    state.readersReject = true
    state.watch = watchOf({ status: 'connected' })
    const { ingest } = renderWithSurface()

    await act(async () => {})

    expect(ingest.api.readers).toHaveBeenCalled()
    expect(state.stopReads).toBe(0)
  })

  // S7 (T4): an answer that is not a list is unknown too, not empty: the main process answered
  // something this build cannot read, so nothing may be closed on the strength of it.
  it('treats a non-list answer as unknown and emits nothing', async () => {
    state.stopReads = 0
    state.readersGarbage = true
    state.watch = watchOf({ status: 'connected' })
    const { ingest } = renderWithSurface()

    await act(async () => {})

    expect(ingest.api.readers).toHaveBeenCalled()
    expect(state.stopReads).toBe(0)
  })

  // S7 (T4): the browser build has no preload bridge at all, so its answer is unknown, not empty.
  // Nothing is emitted there — the baseline — because a second client closing the shop's live is
  // the failure this unit exists to avoid.
  it('emits nothing on the web build, where there is no main process to ask', async () => {
    state.stopReads = 0
    state.watch = watchOf({ status: 'connected' })
    renderWithSurface({ withIngest: false })

    await act(async () => {})

    expect(state.stopReads).toBe(0)
  })

  it('leaves a transmission that is not running alone', async () => {
    state.stopReads = 0
    state.watch = watchOf({ status: 'ended' })
    const { ingest } = renderWithSurface()

    await act(async () => {})

    expect(state.stopReads).toBe(0)
    // Nothing was asked: a transmission nobody is running is not the heal's business, and a live the
    // feed already calls over is not one S7 lets a mounting panel adopt either — so not even the
    // adoption asks main for its readings.
    expect(ingest.api.readers).not.toHaveBeenCalled()
    // B3 (S2): a panel that never opened a live owns no session, so releasing one is not even a
    // call to the main process. The rule for a live that is over is `stop`, not a blind close.
    expect(ingest.api.stop).not.toHaveBeenCalled()
  })

  // B3 (S1): the live ends somewhere else — another Electron window on the same shop, another
  // machine against the same Convex — and the feed says so while this window's socket keeps
  // reading. The rail already paints the end; what was missing is this window letting go.
  it('stops the reading this window still holds when the live ended elsewhere', async () => {
    state.stopReads = 0
    const { ingest, view } = renderWithSurface({ feed: NO_LIVE })
    await act(async () => {})
    fireEvent.click(openLiveButton())
    await act(async () => {})
    expect(ingest.api.start).toHaveBeenCalledTimes(1)

    state.watch = watchOf({ status: 'ended' })
    view.rerender(<Panel onEditStore={() => {}} />)
    await act(async () => {})

    expect(ingest.api.stop).toHaveBeenCalledTimes(1)
    // The transmission is not marked again: the end is already written in the feed, and marking
    // it would invent a stop nobody asked for.
    expect(state.stopReads).toBe(0)
  })

  // B3 (S1): `disconnected` is the rail's «stopped» — the reading was cut and did not come back.
  // The same rule, without inventing a seventh state.
  it('stops the reading when the transmission was disconnected elsewhere', async () => {
    state.stopReads = 0
    const { ingest, view } = renderWithSurface({ feed: NO_LIVE })
    await act(async () => {})
    fireEvent.click(openLiveButton())
    await act(async () => {})
    expect(ingest.api.start).toHaveBeenCalledTimes(1)

    state.watch = watchOf({ status: 'disconnected' })
    view.rerender(<Panel onEditStore={() => {}} />)
    await act(async () => {})

    expect(ingest.api.stop).toHaveBeenCalledTimes(1)
    expect(state.stopReads).toBe(0)
  })

  // B3 (S1): the release belongs to the transition into the end, not to the mount. A panel that
  // mounted on a live that was already over has spent nothing: the live the operator opens later
  // in that same mount still has to be let go when it ends.
  //
  // Main reports a reading, so the stale-reading heal (S3) stays out of the way: this test is about
  // the release, and `state.stopReads` would otherwise count the heal's own write. It is another
  // window's reading (`mine: false`) on purpose (B4/S7): a panel that mounted on an ended live owns
  // nothing to adopt and nothing to let go, which is exactly the claim here — the release belongs to
  // the transition into the end, and the live opened later in this same mount is still let go when
  // it ends.
  it('stops a live that ends after the mount began on an older one', async () => {
    state.stopReads = 0
    state.readers = [{ session: 's1', liveId: 'live_1', mine: false }]
    state.watch = watchOf({ status: 'ended' })
    const { ingest, view } = renderWithSurface()
    await act(async () => {})
    expect(ingest.api.stop).not.toHaveBeenCalled()

    state.watch = watchOf({ status: 'connected' })
    view.rerender(<Panel onEditStore={() => {}} />)
    await act(async () => {})
    fireEvent.click(openLiveButton())
    await act(async () => {})
    expect(ingest.api.start).toHaveBeenCalledTimes(1)

    state.watch = watchOf({ status: 'ended', endedAt: at(21, 5) })
    view.rerender(<Panel onEditStore={() => {}} />)
    await act(async () => {})

    expect(ingest.api.stop).toHaveBeenCalledTimes(1)
    expect(state.stopReads).toBe(0)
  })

  // Issue #60: the reading starts with the power control and nowhere else. A panel that merely
  // mounted has no viewer open, so nothing may open a socket — and there is no Convex action left
  // that could read a live behind the operator's back.
  it('does not start a reading just because the panel mounted', async () => {
    const { ingest } = renderWithSurface({ feed: NO_LIVE })

    await act(async () => {})

    expect(ingest.api.start).not.toHaveBeenCalled()
    // The only rail action left is the stop: the surface asks for nothing else on mount.
    expect(state.stopReads).toBe(0)
  })

  // B4 (S2): the reproduction from the feature document. The panel unmounted while main kept
  // reading — `private-access.tsx` unmounts it on `isRefreshing`, with no click at all — so the
  // session lives on in main with its outbox, and the batch main handed over is still waiting for
  // an acknowledgement. A remounted panel adopts that reading, and the replay is what writes the
  // row main has on disk and acknowledges it, which is what unblocks main's own `deliver`.
  it('adopts the one reading main kept alive, and writes the batch it was waiting for', async () => {
    state.appends = []
    const first = renderWithSurface({ feed: NO_LIVE })
    await act(async () => {})
    fireEvent.click(openLiveButton())
    await act(async () => {})
    expect(first.ingest.api.start).toHaveBeenCalledTimes(1)
    // The unmount does not stop the reading: main keeps the socket and its outbox.
    first.view.unmount()

    // Main answers with the one session this window owns, which is the only licence to adopt, and
    // the record names a live that is happening — the two conditions S3 and S7 ask for.
    state.readers = [{ session: 's1', liveId: 'live_1', mine: true }]
    state.watch = watchOf({ status: 'connected' })
    const second = renderWithSurface()
    await act(async () => {})

    await emitOneBatch(second.ingest)

    await vi.waitFor(() => expect(second.ingest.api.ack).toHaveBeenCalledWith({ session: 's1', through: 1 }))
    expect(state.appends).toHaveLength(1)
    expect(state.appends[0]).toMatchObject({ liveId: 'live_1', n: 1 })
    // Adopting a reading is not opening one: no second socket was asked for.
    expect(second.ingest.api.start).not.toHaveBeenCalled()
  })

  // S3 (B4): an entry that is not `mine` belongs to another window's reading. It is not adopted,
  // and a batch for it is dropped exactly as before this change: nothing written, nothing
  // acknowledged.
  it('does not adopt a reading another window owns, and drops its batch', async () => {
    state.appends = []
    state.readers = [{ session: 's1', liveId: 'live_1', mine: false }]
    state.watch = watchOf({ status: 'connected' })
    const { ingest } = renderWithSurface()
    await act(async () => {})

    await emitOneBatch(ingest)

    expect(state.appends).toEqual([])
    expect(ingest.api.ack).not.toHaveBeenCalled()
  })

  // S3 (B4): between several sessions of this window nothing is chosen blindly. Two own readings
  // are two possibilities, and guessing one would attach this panel to the wrong live.
  it('adopts nothing when main reports more than one own reading', async () => {
    state.appends = []
    state.readers = [
      { session: 's1', liveId: 'live_1', mine: true },
      { session: 's2', liveId: 'live_2', mine: true },
    ]
    state.watch = watchOf({ status: 'connected' })
    const { ingest } = renderWithSurface()
    await act(async () => {})

    await emitOneBatch(ingest)

    expect(state.appends).toEqual([])
    expect(ingest.api.ack).not.toHaveBeenCalled()
  })

  // S3 (B4): `null` is «no sé», never «ninguna» — a preload older than this renderer, a missing
  // shell or a call that failed all answer something that is not a list, and nothing is adopted.
  it('adopts nothing when the reader answer is not a list', async () => {
    state.appends = []
    state.readersGarbage = true
    state.watch = watchOf({ status: 'connected' })
    const { ingest } = renderWithSurface()
    await act(async () => {})

    await emitOneBatch(ingest)

    expect(state.appends).toEqual([])
    expect(ingest.api.ack).not.toHaveBeenCalled()
  })

  // S7 (B4): a mount over a live the feed already calls over adopts nothing. The reading main kept
  // is not picked up just because it is `mine`: the batch main delivers for it is dropped, nothing
  // is written and nothing is acknowledged. Nothing has to be stopped on its behalf either — the
  // bridge owns no session, so a stop here was never the mechanism — and the rail does not even ask
  // main for the readings, because the feed does not name a live that is happening.
  it('does not adopt the reading main kept when the feed already says the live is over', async () => {
    state.appends = []
    state.readers = [{ session: 's1', liveId: 'live_1', mine: true }]
    state.watch = watchOf({ status: 'ended' })
    const { ingest } = renderWithSurface()
    await act(async () => {})

    await emitOneBatch(ingest)

    expect(state.appends).toEqual([])
    expect(ingest.api.ack).not.toHaveBeenCalled()
    expect(ingest.api.readers).not.toHaveBeenCalled()
  })

  // S7 (B4) / B1: the rule is «the feed names a live that is happening», never «the feed is not at
  // the end», and this is why. Opening a live publishes `connecting` at once while the feed only
  // catches up after the handshake and the attach, so a feed one step behind would read as «the
  // live is over» and the panel would kill the reading the operator had just opened. That is the
  // defect B1 fixed; it must not come back.
  it('does not stop a reading the operator opens while the feed is one step behind', async () => {
    state.stopReads = 0
    state.watch = watchOf({ status: 'ended' })
    const { ingest } = renderWithSurface()
    await act(async () => {})

    fireEvent.click(openLiveButton())
    await act(async () => {})

    expect(ingest.api.start).toHaveBeenCalledTimes(1)
    expect(ingest.api.stop).not.toHaveBeenCalled()
  })

  // S3 (B4): a main process older than this build does not send `mine` at all, and an entry that
  // does not say it belongs to this window is not adopted. The check is strict — `mine === true` —
  // so an older main is never read as «mine»: the batch stays unwritten and unacknowledged.
  it('does not adopt an entry whose main process is too old to say it is mine', async () => {
    state.appends = []
    // No `mine` at all, the shape a preload from before B4 hands over.
    state.readers = [{ session: 's1', liveId: 'live_1' }] as unknown as typeof state.readers
    state.watch = watchOf({ status: 'connected' })
    const { ingest } = renderWithSurface()
    await act(async () => {})

    await emitOneBatch(ingest)

    expect(state.appends).toEqual([])
    expect(ingest.api.ack).not.toHaveBeenCalled()
  })

  // S7 (B4): the gate's other half. `disconnected` is the rail's «stopped», the sibling of `ended`,
  // so a mount over it adopts nothing and does not even ask main for its readings.
  it('does not adopt on a feed that says the live was disconnected', async () => {
    state.appends = []
    state.readers = [{ session: 's1', liveId: 'live_1', mine: true }]
    state.watch = watchOf({ status: 'disconnected' })
    const { ingest } = renderWithSurface()
    await act(async () => {})

    await emitOneBatch(ingest)

    expect(state.appends).toEqual([])
    expect(ingest.api.ack).not.toHaveBeenCalled()
    expect(ingest.api.readers).not.toHaveBeenCalled()
  })

  // S7 (B4): a record that has not answered is «undecided», not «no» — the gate keeps its claim and
  // re-evaluates, instead of spending the one adoption of the mount on a question nobody answered
  // yet. The first batch is dropped; once the record says `reconnecting` the reading is adopted once
  // and the next batch is written and acknowledged.
  it('adopts once the undecided record names a live that is happening', async () => {
    state.appends = []
    state.readers = [{ session: 's1', liveId: 'live_1', mine: true }]
    // The record has not answered (`undefined`), so the rail reads no status at all: undecided.
    const { ingest, view } = renderWithSurface({ feed: NO_LIVE })
    await act(async () => {})
    expect(ingest.api.readers).not.toHaveBeenCalled()

    await emitOneBatch(ingest)
    expect(state.appends).toEqual([])
    expect(ingest.api.ack).not.toHaveBeenCalled()

    // The record answers, naming a live that is happening: the same mount adopts, once.
    state.watch = watchOf({ status: 'reconnecting' })
    view.rerender(<Panel onEditStore={() => {}} />)
    await act(async () => {})

    await emitOneBatch(ingest)
    await vi.waitFor(() => expect(ingest.api.ack).toHaveBeenCalledWith({ session: 's1', through: 1 }))
    expect(state.appends).toHaveLength(1)
    expect(state.appends[0]).toMatchObject({ liveId: 'live_1', n: 1 })
    // Asked once for the whole mount: the adoption and the heal share the one answer.
    expect(ingest.api.readers).toHaveBeenCalledTimes(1)
  })

  // T6 (issue #60): what main hands over is normalised by the renderer, written through the public
  // mutation and acknowledged only after the write answers. This is the wiring the bridge's own
  // test cannot prove: the subscription, the three function references and the session's life.
  it('writes the batches main hands over, and acknowledges them after the write', async () => {
    state.opens = 0
    state.appends = []
    const { ingest } = renderWithSurface({ feed: NO_LIVE })
    await act(async () => {})

    fireEvent.click(openLiveButton())
    await act(async () => {})
    expect(ingest.api.start).toHaveBeenCalledWith({ uniqueId: 'mundokawaii', token: 'jwt-token' })

    // Main named the room: the transmission is opened once and the session attached to it.
    await act(async () => {
      ingest.emit({ channel: 'status', session: 's1', state: 'reading', roomId: 'room-7', buffered: 0 })
    })
    await vi.waitFor(() => expect(ingest.api.attach).toHaveBeenCalledWith({ session: 's1', liveId: 'live_1' }))
    expect(state.opens).toBe(1)

    const frame = JSON.stringify({
      event: 'chat',
      data: { messageUuid: 'm1', comment: 'hola', user: { id: '1', uniqueId: 'yuli', nickname: 'Yuli' } },
    })
    await act(async () => {
      ingest.emit({ channel: 'batch', session: 's1', n: 4, at: 1_700_000_000_000, frames: [frame] })
    })

    await vi.waitFor(() => expect(ingest.api.ack).toHaveBeenCalledWith({ session: 's1', through: 4 }))
    expect(state.appends).toHaveLength(1)
    expect(state.appends[0]).toMatchObject({ liveId: 'live_1', n: 4 })
    expect(state.appends[0].comments).toHaveLength(1)
    expect(state.appends[0].comments[0]).toMatchObject({ messageUuid: 'm1', text: 'hola' })
    // The token rode the start and stopped there (S3).
    expect(screen.queryByText(/jwt-token/)).toBeNull()
  })
})

// The badge used to read the backend state alone, so it stayed on "Desconectado" with a live
// playing next to it. It now reports the surface the operator opened, and "Cerrar el live" is
// the single close action: the X that duplicated it in the channel bar is gone.
describe('panel — the live state in the top bar', () => {
  function badgeText(): string {
    return within(screen.getByRole('banner')).getByText(/^(Desconectado|Conectando|Conectado|Error)$/).textContent ?? ''
  }

  function dotColor(): string {
    const badge = within(screen.getByRole('banner')).getByText(/^(Desconectado|Conectando|Conectado|Error)$/)
    const dot = badge.querySelector('span[aria-hidden="true"]') as HTMLElement | null
    expect(dot).toBeTruthy()
    return (dot as HTMLElement).className.split(/\s+/).find(name => name.startsWith('bg-')) ?? ''
  }

  // One control for the live, not two: it opens while no surface is open and closes while one
  // is, and this finds it by either label.
  function liveAction(): HTMLButtonElement {
    return screen.getByRole('button', { name: /^(Abrir|Cerrar) el live$/ }) as HTMLButtonElement
  }

  async function openedLive() {
    const bridge = renderWithSurface()
    fireEvent.click(openLiveButton())
    await act(async () => {})
    return bridge
  }

  // With the shop's channel the action is armed as soon as the panel paints; with none it stays
  // inert and points at the reason instead of at a field the operator could fill in.
  it('starts disconnected, with one action that is inert while the shop has no channel', () => {
    renderWithSurface({ handle: null })

    expect(badgeText()).toBe('Desconectado')
    expect(liveAction().getAttribute('aria-label')).toBe('Abrir el live')
    expect(liveAction().getAttribute('aria-pressed')).toBe('false')
    expect(liveAction().disabled).toBe(true)
    expect(describedText(liveAction())).toContain('no tiene un canal de TikTok')
  })

  it('arms the same action from the shop channel, without asking for one', () => {
    renderWithSurface()

    expect(badgeText()).toBe('Desconectado')
    expect(liveAction().disabled).toBe(false)
    expect(liveAction().getAttribute('aria-describedby')).toBeNull()
    expect(screen.queryByRole('textbox')).toBeNull()
  })

  it('follows the surface from connecting to connected and back when the live ends', async () => {
    const bridge = await openedLive()

    expect(badgeText()).toBe('Conectando')
    expect(liveAction().disabled).toBe(false)

    act(() => bridge.emit({ mounted: true, state: 'ready' }))
    expect(badgeText()).toBe('Conectado')

    fireEvent.click(liveAction())
    await act(async () => {})

    expect(bridge.api.unmount).toHaveBeenCalled()
    expect(badgeText()).toBe('Desconectado')
    // The same control, back to opening: the shop still declares the channel, so it is ready
    // again without anything being typed.
    expect(liveAction().getAttribute('aria-label')).toBe('Abrir el live')
    expect(liveAction().getAttribute('aria-pressed')).toBe('false')
    expect(liveAction().disabled).toBe(false)
  })

  it('names a failed load as Error instead of leaving the badge on Conectado', async () => {
    const bridge = await openedLive()

    act(() => bridge.emit({ mounted: true, state: 'failed', reason: 'NAME_NOT_RESOLVED' }))

    expect(badgeText()).toBe('Error')
    // A failed surface still owns the guest, so the operator can still end it.
    expect(liveAction().disabled).toBe(false)
  })

  // The dot is the accent, not the signal: the label beside it always says the state in words.
  // Green while the live is up, red while it is not, neutral while it is coming up.
  it('paints the state dot green when the live is up and red when it is not', async () => {
    const bridge = await openedLive()

    expect(dotColor()).toBe('bg-muted-foreground')
    expect(badgeText()).toBe('Conectando')

    act(() => bridge.emit({ mounted: true, state: 'ready' }))
    expect(dotColor()).toBe('bg-primary')

    act(() => bridge.emit({ mounted: true, state: 'failed', reason: 'NAME_NOT_RESOLVED' }))
    expect(dotColor()).toBe('bg-destructive')
  })

  it('paints the dot red while no live is open', () => {
    renderWithSurface()

    expect(dotColor()).toBe('bg-destructive')
  })

  // The bar speaks one type: the shop name, the handle, the state and the actions share size
  // and weight, instead of a text-xs badge and an arroba left at the root size.
  it('speaks one type size across the bar', () => {
    renderWithSurface()

    const header = screen.getByRole('banner')
    expect(header.className.split(/\s+/)).toContain('text-sm')

    const badge = within(header).getByText(/^(Desconectado|Conectando|Conectado|Error)$/)
    expect(badge.className.split(/\s+/)).toContain('text-sm')

    // The handle inherits the bar's size and carries the bar's weight.
    const handle = within(header).getByText('mundokawaii')
    expect(handle.className.split(/\s+/)).toContain('font-medium')
    expect(handle.className.split(/\s+/)).toContain('text-foreground')
  })

  // The state is a label, not a control: no frame, so it sits in the bar like the shop name
  // instead of reading as one more button.
  it('states the live without a frame around it', () => {
    renderWithSurface()

    const badge = within(screen.getByRole('banner')).getByText(/^(Desconectado|Conectando|Conectado|Error)$/)
    expect(badge.className).not.toContain('border-border')
    expect(badge.className).not.toContain('bg-secondary')
    expect(badge.className).toContain('text-sm')
  })

  // The channel is the shop's in both states: the bar reads it while the live is closed and
  // keeps reading it once it is open. There is never a field in between.
  it('shows the shop channel as a value both before and after opening it', async () => {
    const bridge = await openedLive()
    act(() => bridge.emit({ mounted: true, state: 'ready' }))

    expect(screen.queryByLabelText('Canal de TikTok')).toBeNull()
    expect(within(screen.getByRole('banner')).getByText('mundokawaii')).toBeTruthy()

    fireEvent.click(liveAction())
    await act(async () => {})

    expect(screen.queryByRole('textbox')).toBeNull()
    expect(within(screen.getByRole('banner')).getByText('mundokawaii')).toBeTruthy()
  })

  // One glyph for both states: no label to swap, so the name and the pressed state are the only
  // things a screen reader hears, and the icon is never the only signal.
  it('uses a power icon instead of a labelled live button', () => {
    renderWithSurface()

    const button = liveAction()
    expect(button.textContent?.trim()).toBe('')
    expect(button.querySelector('svg')).toBeTruthy()
    expect(button.getAttribute('aria-label')).toBe('Abrir el live')
    expect(button.getAttribute('title')).toBeNull()
    expect(button.getAttribute('aria-pressed')).toBe('false')
  })

  // The hint the native `title` used to carry is the primitive's bubble now. It says exactly what the
  // name already says, so it is not wired as a description: the pressed state, the name and the click
  // path stay the button's own, and hovering or focusing it never takes either away.
  it('explains the power control in the primitive’s bubble, not in a native title', async () => {
    renderWithSurface()

    const button = liveAction()
    expect(button.disabled).toBe(false)
    expect(button.getAttribute('aria-pressed')).toBe('false')
    // The control opens the live by its own click: nothing the trigger adds stands in front of it.
    button.focus()
    expect(document.activeElement).toBe(button)

    const bubble = await waitFor(() => {
      const found = document.querySelector('[data-slot="tooltip-content"]')
      expect(found).not.toBeNull()
      return found as HTMLElement
    })
    expect(bubble.textContent).toBe('Abrir el live')
    expect(button.getAttribute('aria-describedby')).toBeNull()
  })

  it('keeps one action for the live instead of an open button and a close button', async () => {
    const bridge = await openedLive()
    act(() => bridge.emit({ mounted: true, state: 'ready' }))

    expect(screen.getAllByRole('button', { name: /^(Abrir|Cerrar) el live$/ })).toHaveLength(1)
    expect(liveAction().getAttribute('aria-label')).toBe('Cerrar el live')
    expect(liveAction().getAttribute('aria-pressed')).toBe('true')
    expect(screen.queryByRole('button', { name: 'Cerrar visor' })).toBeNull()
  })
})

// The guest is positioned over the frame report() measures, so any padding on the region shows
// as an uncovered band around the live. The rectangle has to reach the region's edges.
describe('panel — the live fills its viewer region', () => {
  it('hands the whole viewer region to the live, without an inset', () => {
    renderWithSurface()

    const viewer = screen.getByRole('region', { name: 'Superficie del live de TikTok' })
    const padding = viewer.className.split(/\s+/).filter(name => /^p[xytrbl]?-/.test(name))
    expect(padding).toEqual([])

    const frame = viewer.querySelector('.min-h-40') as HTMLElement
    expect(frame.parentElement).toBe(viewer)
    expect(frame.className.split(/\s+/)).toContain('flex-1')
  })

  // The empty surface names what connecting brings, not how the sandbox is built: the operator
  // does not read about Node, and the events are the reason to connect at all.
  it('names the events that connecting the live brings', () => {
    renderWithSurface()

    const note = screen.getByText(/Ningún live conectado/)
    expect(note.parentElement?.textContent).toContain('comentarios, regalos y espectadores')
    expect(note.parentElement?.textContent).not.toContain('sin Node')
  })

  // The message above the surface is the counterweight of that: the frame has no inset, so the
  // rows above it carry their own or the sentence lands against the card's border. A shop with
  // no channel is the case that paints this row.
  it('insets the message above the surface', () => {
    renderWithSurface({ handle: null })

    const message = screen.getByText('Esta tienda no tiene un canal de TikTok, así que el live no se puede abrir.')
    const inset = message.className.split(/\s+/).filter(name => /^p[xytrbl]?-/.test(name))
    expect(inset).toEqual(['px-3', 'py-1.5'])
  })
})

// The panel paints a waiting screen until the dashboard query resolves. Both observers used to
// attach on that first commit, find no element and never run again: the live kept the geometry
// of its first measurement (it only filled its column after retracting it) and the columns kept
// the opening split whatever the window did. They now attach when the element appears.
describe('panel — following the layout', () => {
  it('observes the live rectangle and the grid once the panel leaves the waiting screen', () => {
    const observed: Element[] = []
    vi.stubGlobal('ResizeObserver', class {
      observe(element: Element) { observed.push(element) }
      unobserve() {}
      disconnect() {}
    })
    window.livefyLive = bridgeStub().api
    state.stats = undefined
    const view = render(<Panel onEditStore={() => {}} />)
    expect(screen.queryByRole('region', { name: 'Superficie del live de TikTok' })).toBeNull()

    state.stats = stats
    view.rerender(<Panel onEditStore={() => {}} />)

    const viewer = screen.getByRole('region', { name: 'Superficie del live de TikTok' })
    expect(observed).toContain(viewer.querySelector('.min-h-40'))
    expect(observed).toContain(document.querySelector('[data-slot="workspace"]'))
  })
})

// The three sections are panes, not cards: nothing draws a surface, a border or a radius around
// them. What separates them is the rail between columns and the hairline under each label row,
// which never leaves its own column.
describe('panel — sections without boxes', () => {
  it('draws the three sections as panes instead of cards', () => {
    renderWithSurface()

    expect(document.querySelectorAll('[data-slot="card"]')).toHaveLength(0)
    expect(document.querySelectorAll('[data-slot="card-header"]')).toHaveLength(0)

    for (const name of ['Live de TikTok', 'Productos', 'Leads']) {
      const labelRow = screen.getByRole('heading', { level: 2, name }).parentElement as HTMLElement
      expect(labelRow.className.split(/\s+/)).toContain('border-b')
      expect(labelRow.className).not.toContain('rounded')
    }
  })

  it('leaves the empty states as an outline on the panel, without a fill or a radius', () => {
    renderWithSurface()

    // The surface keeps its muted fill, because the guest paints over it; what it loses is the
    // radius. The two list placeholders lose both: they are an outline on the panel now.
    for (const [title, keepsFill] of [
      ['Ningún live conectado', true],
      ['Nada se está ofreciendo', false],
      ['Sin leads todavía', false],
    ] as const) {
      const box = screen.getByText(title).closest('.border-dashed') as HTMLElement | null
      expect(box).toBeTruthy()
      const classes = (box as HTMLElement).className.split(/\s+/)
      expect(classes).toContain('border-dashed')
      expect(classes).not.toContain('rounded-lg')
      if (keepsFill) expect(classes).toContain('bg-muted')
      else expect(classes).not.toContain('bg-muted')
    }
  })
})

// T10 (issue #49): the sealed token finally has a reader. Opening the app is the only moment worth
// asking TikTok whether the shop's account is still reachable, because that is when somebody can
// act; and it is a maintenance read, so it never blocks the panel and never breaks it.
describe('panel — the re-read of the connection on open', () => {
  it('asks once on mount and paints the panel without waiting for the answer', async () => {
    state.stats = stats
    // The shop has no live, so the rail has something to draw as soon as its first page answers.
    state.feed = NO_LIVE
    // The answer never arrives: the panel must not be waiting for it.
    state.holdRecheck = new Promise<void>(() => {})
    render(<Panel onEditStore={() => {}} />)
    // S11 (issue #104): the rail's first page is a promise — the disk, then the record — so it
    // settles one microtask after the mount. What this case is about is the re-read, still in
    // flight, and the panel painted under it.
    await act(async () => {})

    expect(state.rechecks).toBe(1)
    // The whole panel is there while the read is still in flight: no spinner, no waiting screen.
    expect(screen.getByRole('heading', { level: 2, name: 'Live de TikTok' })).toBeTruthy()
    expect(screen.getByRole('heading', { level: 2, name: 'Productos' })).toBeTruthy()
    expect(screen.queryByRole('status')).toBeNull()

    // Re-rendering the same panel is not a second open of the app.
    fireEvent.click(screen.getByRole('button', { name: 'Contraer barra lateral' }))
    expect(state.rechecks).toBe(1)
  })

  it('swallows a rejected re-read: it can never take the panel down', async () => {
    state.stats = stats
    state.rejectsRecheck = true
    render(<Panel onEditStore={() => {}} />)
    await act(async () => {})

    expect(state.rechecks).toBe(1)
    expect(screen.getByRole('heading', { level: 2, name: 'Live de TikTok' })).toBeTruthy()
    // A read that failed says nothing: it did not find the account in trouble, it did not find it.
    expect(screen.queryByText('Hay que reconectar TikTok')).toBeNull()
    expect(screen.queryByText(/No pudimos/)).toBeNull()
  })

  it('says nothing about reconnecting while the shop is healthy', () => {
    renderWithSurface()

    expect(screen.queryByText('Hay que reconectar TikTok')).toBeNull()
    expect(screen.getByText('mundokawaii')).toBeTruthy()
  })

  // The flag is a notice, never a gate: the channel is still the last one proven, so the panel
  // keeps opening it and only adds what the owner has to do.
  it('refuses to open the live for a shop flagged for reconnection, and says why', async () => {
    // Decided by the human after seeing the flag live: an access TikTok no longer accepts means the
    // channel is not something the panel can vouch for, so the power control closes instead of
    // opening a live nobody verified.
    state.shopReconnectRequired = true
    const bridge = renderWithSurface()

    expect(screen.getByText('Hay que reconectar TikTok')).toBeTruthy()
    expect(screen.getByText(/no abre el live/)).toBeTruthy()

    const button = openLiveButton()
    expect(button.disabled).toBe(true)
    expect(describedText(button)).toContain('no acepta el acceso a la cuenta del canal')

    fireEvent.click(button)
    await act(async () => {})
    expect(bridge.api.mount).not.toHaveBeenCalled()
  })
})

// P1 (issue #74), T5: the column stops being a placeholder. What is proven here is the column's own
// promise — the waiting state before the query answers, the ficha, the support list, the radio that
// changes the offer, the empty states that say the consequence, and the failure that keeps what the
// operator typed. The visual result is the human's to accept (S10).
describe('panel — the products column', () => {
  /** The catalogue a shop has once it uses the column: one offer and two to offer. */
  function catalogue(): ProductView[] {
    return [
      {
        productId: 'p1',
        name: 'Vestido midi satinado',
        description: 'Negro y vino · tallas S a XL',
        priceMinor: 15_990_000,
        currency: 'COP',
        // S12: units on hand, read by the ficha and editable in the form.
        quantity: 12,
        active: true,
      },
      { productId: 'p2', name: 'Blusa oversize en lino', description: '', priceMinor: 8_990_000, currency: 'COP', quantity: 4, active: false },
      { productId: 'p3', name: 'Jean mom fit tiro alto', description: '', priceMinor: 13_990_000, currency: 'COP', quantity: 0, active: false },
    ]
  }

  function ficha(): HTMLElement | null {
    return screen.queryByRole('group', { name: 'Producto que se está ofreciendo' })
  }

  function otherProducts(): HTMLElement {
    return screen.getByRole('list', { name: 'Otros productos' })
  }

  /**
   * S6 (issue #75): the quick create belongs to the live, so a test that creates opens one first.
   * This is the whole path the operator takes — the power control mounts the surface and the reading
   * reports the state the column gates on — and nothing about the column is stubbed.
   *
   * P3 (issue #76), L3: the items are the live's list, which is what the column paints (S2). The
   * catalogue behind it is the same three products unless a test says otherwise, because a list is
   * built out of the catalogue and that is the ordinary case.
   */
  async function readingPanel(items: ProductView[] = catalogue(), options: {
    catalogue?: ProductView[]
    onOpenProducts?: () => void
  } = {}) {
    state.stats = stats
    state.products = options.catalogue ?? items
    // G1 (issue #84), S1: un live no abre con la lista vacía, así que el arnés lo abre con un producto
    // —lo que hace un operador— y recién después pinta la lista del caso. Así una lista que se vacía con
    // el live abierto llega a la columna (S4) y cada caso sigue probando lo suyo.
    state.lineup = lineupOf(items.length > 0 ? items : [{ ...catalogue()[0], productId: 'p-opening', active: false }])
    const view = renderWithSurface({ onOpenProducts: options.onOpenProducts })
    fireEvent.click(openLiveButton())
    await act(async () => {})
    state.lineup = lineupOf(items)
    await act(async () => {
      view.ingest.emit({ channel: 'status', session: 's1', state: 'reading', buffered: 0 })
    })
    return view
  }

  /** The live's list as `lineup:current` answers it: its products, in the list's own order (S1). */
  function lineupOf(items: ProductView[], liveId: string | null = 'live_1'): LineupView {
    return { liveId, items }
  }

  /** The column's quick create, which is the control the gate is about. */
  function createButton(): HTMLButtonElement {
    return screen.getByRole('button', { name: 'Crear' }) as HTMLButtonElement
  }

  it('waits for the live’s list instead of painting an empty one', async () => {
    state.stats = stats
    // The reading is loaded and empty, so the only status this test can find is the column's own.
    state.feed = NO_LIVE
    // S1: `undefined` is not empty. Neither query has answered yet.
    state.products = undefined
    state.lineup = undefined
    render(<Panel onEditStore={() => {}} />)
    // S11 (issue #104): the rail's first page settles one microtask after the mount; before that it
    // has a spinner of its own, which is not the column's.
    await act(async () => {})

    expect(screen.getByRole('status').getAttribute('aria-label')).toBe('Cargando la lista del live')
    expect(screen.getByText('Buscando la lista del live…')).toBeTruthy()
    // Not an empty list, and not invented rows either.
    expect(screen.queryByText('Nada se está ofreciendo')).toBeNull()
    expect(screen.queryByText(/Tu catálogo está vacío/)).toBeNull()
    expect(screen.queryByText(/La lista de este live está vacía/)).toBeNull()
    expect(screen.queryAllByRole('radio')).toHaveLength(0)
  })

  // S2 (P3, L3): the column is the live's list. A product the operator never put in it does not
  // exist here, however present it is in the catalogue.
  it('paints the live’s list in its order and nothing from the catalogue outside it', () => {
    state.stats = stats
    const [dress, blouse, jeans] = catalogue()
    state.products = catalogue()
    // The list holds two of the three, in an order that is not the catalogue's.
    state.lineup = lineupOf([
      { ...jeans, active: false },
      { ...dress, active: false },
    ])
    render(<Panel onEditStore={() => {}} />)

    const rows = within(otherProducts()).getAllByRole('listitem')
    expect(rows).toHaveLength(2)
    expect(rows[0].textContent).toContain('Jean mom fit tiro alto')
    expect(rows[1].textContent).toContain('Vestido midi satinado')
    // The catalogue's third product is not in this live, so the column does not paint it.
    expect(screen.queryByText('Blusa oversize en lino')).toBeNull()
    // One radio per listed product, and nothing to offer from outside the list.
    expect(screen.getAllByRole('radio')).toHaveLength(2)
  })

  // S2: with no live there is no list. The column says so instead of falling back to the catalogue,
  // which would make the list decorative.
  it('says the list is empty with no live, and never falls back to the catalogue', () => {
    state.stats = stats
    state.products = catalogue()
    state.lineup = { liveId: null, items: [] }
    const onOpenProducts = vi.fn()
    render(<Panel onEditStore={() => {}} onOpenProducts={onOpenProducts} />)

    expect(screen.getByText('La lista de este live está vacía: sumá productos desde el catálogo.')).toBeTruthy()
    // Nothing of the catalogue reached the column, and nothing offers what is not listed.
    for (const product of catalogue()) expect(screen.queryByText(product.name)).toBeNull()
    expect(screen.queryAllByRole('radio')).toHaveLength(0)
    expect(screen.queryByRole('heading', { name: 'Otros productos' })).toBeNull()

    // S3: the way to build it is the catalogue, over the callback the panel already threads.
    fireEvent.click(screen.getByRole('button', { name: 'Ir al catálogo' }))
    expect(onOpenProducts).toHaveBeenCalledOnce()
  })

  it('shows the active product as a ficha and the rest as a support list, without repeating it', async () => {
    await readingPanel()

    const card = ficha() as HTMLElement
    expect(card).toBeTruthy()
    // S3: name, price as the operator reads it, the detail, the «En vivo» mark and the two actions.
    expect(within(card).getByText('Vestido midi satinado')).toBeTruthy()
    expect(within(card).getByText(/159\.900/)).toBeTruthy()
    expect(within(card).getByText('Negro y vino · tallas S a XL')).toBeTruthy()
    expect(within(card).getByText('En vivo')).toBeTruthy()
    expect(within(card).getByRole('button', { name: 'Dejar de ofrecer' })).toBeTruthy()
    // S3: the column does not edit. Its own test proves the way to the catalogue that replaced this.
    expect(within(card).queryByRole('button', { name: 'Editar' })).toBeNull()
    // S2: the ficha carries the checked radio of the offer group.
    expect((within(card).getByRole('radio', { name: 'Activo' }) as HTMLInputElement).checked).toBe(true)

    // S4: the heading with the count, and one row per remaining product with name and price.
    const heading = screen.getByRole('heading', { name: 'Otros productos' })
    expect((heading.parentElement as HTMLElement).textContent).toContain('2')
    const list = otherProducts()
    expect(within(list).getAllByRole('listitem')).toHaveLength(2)
    expect(within(list).getByText('Blusa oversize en lino')).toBeTruthy()
    expect(within(list).getByText(/89\.900/)).toBeTruthy()
    // The active product is not repeated in the list.
    expect(screen.getAllByText('Vestido midi satinado')).toHaveLength(1)
  })

  // S2 (L7): the ficha of the product on offer has one action — the one that takes it out of the air —
  // and no way to edit, neither a form nor a door. The products that are not on offer unfold their
  // fields in their own row instead, which the tests below cover.
  it('offers no edit on the product on offer, and one trigger per row that is not', async () => {
    const onOpenProducts = vi.fn()
    await readingPanel(catalogue(), { onOpenProducts })

    const card = ficha() as HTMLElement
    // Not a disabled button: the action is not there.
    expect(within(card).queryByRole('button', { name: /^Editar/ })).toBeNull()
    expect(within(card).queryByRole('button', { name: 'Editar en el catálogo' })).toBeNull()
    expect(within(card).getByRole('button', { name: 'Dejar de ofrecer' })).toBeTruthy()
    expect(within(card).queryByRole('textbox')).toBeNull()

    // One icon trigger per row of «Otros productos», named after its product, closed, and pointing at the
    // block it unfolds (T2.2, S4).
    const rows = within(otherProducts()).getAllByRole('listitem')
    expect(rows).toHaveLength(2)
    for (const [index, name] of ['Blusa oversize en lino', 'Jean mom fit tiro alto'].entries()) {
      const trigger = within(rows[index]).getByRole('button', { name: `Editar ${name}` }) as HTMLButtonElement
      expect(trigger.getAttribute('aria-expanded')).toBe('false')
      expect(trigger.getAttribute('aria-controls')).toBeTruthy()
      // Closed, there is no block to unfold yet.
      expect(document.getElementById(trigger.getAttribute('aria-controls') as string)).toBeNull()
    }
    // Nothing left the panel to get here.
    expect(onOpenProducts).not.toHaveBeenCalled()
    expect(state.updates).toEqual([])
  })

  // S9.3 (L13), the human's words: «mientras no haya un live no puede haber un producto ofreciendose».
  // The column gates the offer with the same signal that gates «Crear», so a product stored as active
  // without a live is read as what the domain now enforces: in the catalogue, not being offered.
  // The list can arrive while this window is not the one reading — another window reads, or the
  // reading stopped — so the gate has to be the reading and not the list (S2).
  it('paints no «En vivo» and disables both offer controls while no live is reading', () => {
    state.stats = stats
    state.products = catalogue()
    state.lineup = lineupOf(catalogue())
    render(<Panel onEditStore={() => {}} />)

    const card = ficha() as HTMLElement
    expect(within(card).queryByText('En vivo')).toBeNull()
    expect(within(card).getByText('En catálogo')).toBeTruthy()

    // Both offer controls stay on screen — hiding them would hide the step the operator is looking
    // for — disabled, and each points at the reason that is readable beside them, because a disabled
    // control cannot be focused to read a tooltip.
    const stop = within(card).getByRole('button', { name: 'Dejar de ofrecer' }) as HTMLButtonElement
    expect(stop.disabled).toBe(true)
    const reasonId = stop.getAttribute('aria-describedby')
    expect(reasonId).toBeTruthy()
    expect(document.getElementById(reasonId as string)?.textContent)
      .toContain('Ofrecer se activa cuando hay un live conectado y leyendo')

    const radio = within(card).getByRole('radio', { name: 'Activo' }) as HTMLInputElement
    expect(radio.disabled).toBe(true)
    // Nothing is being offered, so the group shows no selection at all.
    expect(radio.checked).toBe(false)
    expect(radio.getAttribute('aria-describedby')).toBe(reasonId)

    // The support list obeys the same rule: every radio is disabled and points at the same sentence.
    const radios = screen.getAllByRole('radio') as HTMLInputElement[]
    expect(radios).toHaveLength(3)
    for (const each of radios) {
      expect(each.disabled).toBe(true)
      expect(each.checked).toBe(false)
      expect(each.getAttribute('aria-describedby')).toBe(reasonId)
    }
  })

  // S9.3: the radio is the only way the offer changes, so a radio that the backend would refuse must
  // not write anything — not even optimistically.
  it('does not activate when another product’s radio is chosen without a live reading', async () => {
    state.stats = stats
    state.products = catalogue()
    state.lineup = lineupOf(catalogue())
    render(<Panel onEditStore={() => {}} />)

    fireEvent.click(screen.getByRole('radio', { name: /Blusa oversize en lino/ }))
    await act(async () => {})

    expect(state.activations).toEqual([])
    // The ficha is where it was: the refusal never happened because the write never happened.
    expect(within(ficha() as HTMLElement).getByText('Vestido midi satinado')).toBeTruthy()
    expect(state.products?.find(product => product.active)?.productId).toBe('p1')
  })

  // The other half of S9.3: while a live reads, the offer is real, the ficha says so and its
  // «Dejar de ofrecer» does what the domain now allows.
  it('shows the offer as «En vivo» and stops it while a live is reading', async () => {
    await readingPanel()

    const card = ficha() as HTMLElement
    expect(within(card).getByText('En vivo')).toBeTruthy()
    // Nothing to explain while the live is on: the reason left the screen with the gate.
    expect(screen.queryByText(/Ofrecer se activa cuando hay un live conectado y leyendo/)).toBeNull()
    expect((within(card).getByRole('radio', { name: 'Activo' }) as HTMLInputElement).checked).toBe(true)

    const stop = within(card).getByRole('button', { name: 'Dejar de ofrecer' }) as HTMLButtonElement
    expect(stop.disabled).toBe(false)
    fireEvent.click(stop)
    await act(async () => {})

    expect(state.deactivations).toEqual(['p1'])
    expect(ficha()).toBeNull()
  })

  it('changes the offer from one radio group with a radio per product', async () => {
    await readingPanel()

    // S2: one group, one radio per product, so a catalogue too long to drag through still changes.
    expect(screen.getByRole('group', { name: 'Producto activo' })).toBeTruthy()
    const radios = screen.getAllByRole('radio') as HTMLInputElement[]
    expect(radios).toHaveLength(3)
    expect(radios.filter(radio => radio.checked)).toHaveLength(1)
    // Native radios are what gives the group its single tab stop and arrow navigation, and nothing
    // here takes them out of the keyboard order.
    for (const radio of radios) expect(radio.getAttribute('tabindex')).toBeNull()

    fireEvent.click(screen.getByRole('radio', { name: /Blusa oversize en lino/ }))
    await act(async () => {})

    expect(state.activations).toEqual(['p2'])
    const card = ficha() as HTMLElement
    expect(within(card).getByText('Blusa oversize en lino')).toBeTruthy()
    expect((within(card).getByRole('radio', { name: 'Activo' }) as HTMLInputElement).checked).toBe(true)
  })

  it('leaves the empty ficha after «Dejar de ofrecer», keeping every product', async () => {
    await readingPanel()

    fireEvent.click(screen.getByRole('button', { name: 'Dejar de ofrecer' }))
    await act(async () => {})

    expect(state.deactivations).toEqual(['p1'])
    // S5: the ficha gives its place to the consequence of offering nothing.
    expect(ficha()).toBeNull()
    expect(screen.getByText('Nada se está ofreciendo')).toBeTruthy()
    expect(screen.getByText('Un live sin producto activo no avisa a los leads de ningún cambio.')).toBeTruthy()
    // Nothing left the catalogue: the three products are still there to offer.
    expect(within(otherProducts()).getAllByRole('listitem')).toHaveLength(3)
    // S13: the catalogue is not empty, so the missing step is choosing one of those three.
    expect(screen.queryByRole('button', { name: 'Crear el primer producto' })).toBeNull()
    expect(screen.getByText(/Elegí uno de la lista de abajo/)).toBeTruthy()
  })

  it('says what an empty catalogue costs, with the copy of the feature', () => {
    state.stats = stats
    state.products = []
    // G1 (issue #84): el caso es el catálogo vacío, así que la lista del live también lo está — el
    // arnés abre con un producto para que los casos de apertura sigan probando lo que probaban.
    state.lineup = { liveId: null, items: [] }
    render(<Panel onEditStore={() => {}} />)

    expect(screen.getByText('Nada se está ofreciendo')).toBeTruthy()
    expect(screen.getByText('Un live sin producto activo no avisa a los leads de ningún cambio.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Crear el primer producto' })).toBeTruthy()
    expect(screen.getByText('Tu catálogo está vacío. Los productos viven en tu tienda y no dependen de TikTok Shop.')).toBeTruthy()
    // No product is drawn as if it existed.
    expect(screen.queryAllByRole('radio')).toHaveLength(0)
  })

  it('creates a product from the column, in the units the backend stores', async () => {
    await readingPanel([])

    fireEvent.click(screen.getByRole('button', { name: 'Crear' }))
    fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: 'Camisa de lino' } })
    fireEvent.change(screen.getByLabelText('Descripción'), { target: { value: 'Blanca · tallas S a L' } })
    fireEvent.change(screen.getByLabelText('Precio'), { target: { value: '89.900' } })
    fireEvent.change(screen.getByLabelText('Cantidad'), { target: { value: '7' } })
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }))
    await act(async () => {})

    // S7: the wire carries integer minor units, never a decimal. S11: no currency is sent, because
    // the shop owns it and the backend resolves it. S12: the count is part of the write.
    expect(state.creates).toEqual([
      { name: 'Camisa de lino', description: 'Blanca · tallas S a L', priceMinor: 8_990_000, quantity: 7 },
    ])
    // A created product is not the offer: creating never changes what is being offered.
    expect(within(otherProducts()).getByText('Camisa de lino')).toBeTruthy()
    expect((screen.getByRole('radio', { name: /Camisa de lino/ }) as HTMLInputElement).checked).toBe(false)
    // The form closed, and the column is the catalogue again.
    expect(screen.queryByLabelText('Nombre')).toBeNull()
  })

  // S5 (P3): the backend adds a product created during a live to that live's list, so the column has
  // to re-read the list instead of keeping the one it painted before the write.
  it('finds in the live’s list the product created during the live', async () => {
    // The list is empty and the catalogue behind it is not: creating is the only thing that adds.
    await readingPanel([], { catalogue: catalogue() })
    expect(screen.queryByText('Blusa oversize en lino')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Crear' }))
    fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: 'Camisa de lino' } })
    fireEvent.change(screen.getByLabelText('Precio'), { target: { value: '89.900' } })
    fireEvent.change(screen.getByLabelText('Cantidad'), { target: { value: '2' } })
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }))
    await act(async () => {})

    expect(state.creates).toHaveLength(1)
    // The list the column reads now carries it, without the catalogue's other three coming with it.
    expect(within(otherProducts()).getByText('Camisa de lino')).toBeTruthy()
    expect(within(otherProducts()).getAllByRole('listitem')).toHaveLength(1)
    expect(screen.queryByText('Blusa oversize en lino')).toBeNull()
  })

  it('keeps the save spinning and disabled while the product is being created', async () => {
    let release: () => void = () => {}
    state.holdProduct = new Promise<void>(resolve => { release = resolve })
    await readingPanel([])

    fireEvent.click(screen.getByRole('button', { name: 'Crear' }))
    fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: 'Camisa de lino' } })
    fireEvent.change(screen.getByLabelText('Precio'), { target: { value: '89.900' } })
    fireEvent.change(screen.getByLabelText('Cantidad'), { target: { value: '7' } })
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }))
    await act(async () => {})

    // The project's pending idiom: Button + Spinner + disabled, and no `isPending` prop anywhere.
    const saving = screen.getByRole('button', { name: /Guardando/ }) as HTMLButtonElement
    expect(saving.disabled).toBe(true)
    expect(saving.querySelector('[data-slot="spinner"]')).toBeTruthy()

    release()
    await act(async () => {})
    expect(screen.queryByLabelText('Nombre')).toBeNull()
  })

  it('surfaces a refused save with its sentence and keeps what was typed', async () => {
    state.productRejection = { on: 'create', code: 'product-name-required' }
    await readingPanel([])

    fireEvent.click(screen.getByRole('button', { name: 'Crear' }))
    fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: 'Camisa de lino' } })
    fireEvent.change(screen.getByLabelText('Precio'), { target: { value: '89.900' } })
    fireEvent.change(screen.getByLabelText('Cantidad'), { target: { value: '7' } })
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }))
    await act(async () => {})

    const alert = screen.getByRole('alert')
    expect(alert.textContent).toContain(productMessage('product-name-required'))
    // Retrying is safe once the field is fixed, and the sentence has to say so.
    expect(alert.textContent).toMatch(/volvé a intentar/i)
    // Nothing was written, and the input is still the operator's.
    expect(state.products).toEqual([])
    expect((screen.getByLabelText('Nombre') as HTMLInputElement).value).toBe('Camisa de lino')
    expect((screen.getByLabelText('Precio') as HTMLInputElement).value).toBe('89.900')
  })

  // S9.1–S9.3: the backend refuses an offer that has no live behind it, and the column translates
  // that code like every other refusal — the sentence, and the operator's place on the screen kept.
  it('tells a product-live-required refusal and keeps the column usable', async () => {
    state.productRejection = { on: 'activate', code: 'product-live-required' }
    await readingPanel()

    fireEvent.click(screen.getByRole('radio', { name: /Blusa oversize en lino/ }))
    await act(async () => {})

    const alert = screen.getByRole('alert')
    expect(alert.textContent).toContain(productMessage('product-live-required'))
    // The sentence says whether asking again is safe, in the operator's words.
    expect(alert.textContent).toMatch(/live conectado y leyendo/i)
    expect(alert.textContent).toMatch(/reintentar ahora no/i)

    // Nothing was written and the offer did not move: the ficha is where it was, with its actions.
    expect(within(ficha() as HTMLElement).getByText('Vestido midi satinado')).toBeTruthy()
    expect(state.products?.find(product => product.active)?.productId).toBe('p1')
    expect(within(ficha() as HTMLElement).getByRole('button', { name: 'Dejar de ofrecer' })).toBeTruthy()

    // The screen stays usable: the refusal is not a dead end, and the offer is still there to stop.
    expect(within(ficha() as HTMLElement).getByRole('button', { name: 'Dejar de ofrecer' })).toBeTruthy()
  })

  // S4 (P3): only what is in this live's list can be offered, and the column translates that refusal
  // with the list's own sentence — the operator's place on the screen kept, and the next step named.
  it('translates a product-not-in-lineup refusal and keeps the offer where it was', async () => {
    state.productRejection = { on: 'activate', code: 'product-not-in-lineup' }
    await readingPanel()

    fireEvent.click(screen.getByRole('radio', { name: /Blusa oversize en lino/ }))
    await act(async () => {})

    const alert = screen.getByRole('alert')
    expect(alert.textContent).toContain(lineupMessage('product-not-in-lineup'))
    expect(alert.textContent).toMatch(/no está en la lista de este live/i)
    expect(alert.textContent).toMatch(/Sumalo primero/i)
    // Nothing was written and the offer did not move.
    expect(state.activations).toEqual(['p2'])
    expect(within(ficha() as HTMLElement).getByText('Vestido midi satinado')).toBeTruthy()
    expect(state.products?.find(product => product.active)?.productId).toBe('p1')
  })

  // S11: the currency is the shop's, so the form states it as a datum and offers no way to edit it.
  it('shows the shop’s currency as data and not as a control', async () => {
    state.shopCurrency = 'MXN'
    await readingPanel([])

    fireEvent.click(screen.getByRole('button', { name: 'Crear' }))

    expect(screen.getByText('MXN')).toBeTruthy()
    // No input, no disabled input pretending to be one, and no select.
    expect(screen.queryByLabelText('Moneda')).toBeNull()
    expect(screen.queryByRole('textbox', { name: 'Moneda' })).toBeNull()
    // The code lives inside the price field as a suffix: readable, not choosable, and it sits
    // beside the amount instead of in a section of its own.
    const price = screen.getByLabelText('Precio')
    expect(price.parentElement?.textContent).toContain('MXN')
    expect(screen.queryByRole('combobox')).toBeNull()
    expect(screen.getByText('MXN').closest('input, select, textarea')).toBeNull()
  })

  // S11: create never states the currency, and what the catalogue reads back keeps the shop's.
  it('keeps the currency the shop declares and never sends one', async () => {
    state.shopCurrency = 'MXN'
    await readingPanel([])

    fireEvent.click(screen.getByRole('button', { name: 'Crear' }))
    fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: 'Camisa de lino' } })
    fireEvent.change(screen.getByLabelText('Precio'), { target: { value: '89.900' } })
    fireEvent.change(screen.getByLabelText('Cantidad'), { target: { value: '7' } })
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }))
    await act(async () => {})

    expect(state.creates).toHaveLength(1)
    expect(state.creates[0]).not.toHaveProperty('currency')
    expect(state.products?.[0].currency).toBe('MXN')
    expect(within(otherProducts()).getByText('Camisa de lino')).toBeTruthy()
  })

  // S12: the units on hand are part of the product, read in the ficha and edited in the catalogue.
  it('shows how many units are on hand in the ficha', () => {
    state.stats = stats
    state.products = catalogue()
    state.lineup = lineupOf(catalogue())
    render(<Panel onEditStore={() => {}} />)

    const card = ficha() as HTMLElement
    expect(within(card).getByText('En stock: 12 unidades')).toBeTruthy()
    // S3: the count is read here and edited in the catalogue, so the column opens no form for it.
    expect(screen.queryByLabelText('Cantidad')).toBeNull()
  })

  // S12: a fraction is refused with the backend's own sentence before it reaches the wire.
  it('refuses a quantity that is not a whole number without writing', async () => {
    await readingPanel([])

    fireEvent.click(screen.getByRole('button', { name: 'Crear' }))
    fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: 'Camisa de lino' } })
    fireEvent.change(screen.getByLabelText('Precio'), { target: { value: '89.900' } })
    fireEvent.change(screen.getByLabelText('Cantidad'), { target: { value: '1,5' } })
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }))
    await act(async () => {})

    expect(screen.getByText(productMessage('product-quantity-invalid'))).toBeTruthy()
    expect(state.creates).toEqual([])
    // The typed value is still there to correct.
    expect((screen.getByLabelText('Cantidad') as HTMLInputElement).value).toBe('1,5')
  })

  // S13: «Crear el primer producto» belongs to the genuinely empty catalogue, and only while the
  // form is closed — the form is what the action opens.
  it('offers «Crear el primer producto» only with an empty catalogue and the form closed', async () => {
    await readingPanel([])

    fireEvent.click(screen.getByRole('button', { name: 'Crear el primer producto' }))
    expect(screen.getByRole('form', { name: 'Nuevo producto' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Crear el primer producto' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }))
    expect(screen.getByRole('button', { name: 'Crear el primer producto' })).toBeTruthy()
  })

  // S2: products exist but none is offered, so the missing step is choosing one — not creating.
  it('explains that a product has to be chosen instead of inviting to create another', () => {
    state.stats = stats
    state.products = catalogue()
    state.lineup = lineupOf(catalogue().map(product => ({ ...product, active: false })))
    render(<Panel onEditStore={() => {}} />)

    expect(screen.getByText('Nada se está ofreciendo')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Crear el primer producto' })).toBeNull()
    expect(screen.getByText(/Elegí uno de la lista de abajo/)).toBeTruthy()
    // The catalogue is not empty, so the empty-catalogue sentence is not the one to paint.
    expect(screen.queryByText(/Tu catálogo está vacío/)).toBeNull()
    expect(within(otherProducts()).getAllByRole('listitem')).toHaveLength(3)
  })

  // S6 (issue #75), the human's words: «dejar el crear productos de aqui … que solamente se active
  // cuando se este en un live». L3 fixed what a live is: only a transmission connected and reading.
  // Outside it the control is disabled, and the reason is text beside it — a disabled control cannot
  // be focused, so a tooltip would be the only one who could read it.
  it('keeps the quick create disabled outside a live and points at the catalogue', () => {
    state.stats = stats
    state.products = []
    // G1 (issue #84): sin catálogo y sin lista, la invitación es crear el primero.
    state.lineup = { liveId: null, items: [] }
    const onOpenProducts = vi.fn()
    render(<Panel onEditStore={() => {}} onOpenProducts={onOpenProducts} />)

    const create = createButton()
    expect(create.disabled).toBe(true)
    const reason = document.getElementById(create.getAttribute('aria-describedby') ?? '')
    expect(reason?.textContent).toContain('Los productos se administran en el catálogo')
    // The way there is the callback the sidebar already uses, so the column invents no second router.
    fireEvent.click(screen.getByRole('button', { name: 'Ir al catálogo' }))
    expect(onOpenProducts).toHaveBeenCalledOnce()

    // Nothing opened the form behind the disabled button, and the empty ficha's invitation obeys the
    // same rule: outside a live, creating is the catalogue's job.
    expect(screen.queryByRole('form', { name: 'Nuevo producto' })).toBeNull()
    expect((screen.getByRole('button', { name: 'Crear el primer producto' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('enables the quick create while a transmission is connected and reading, and creating still works', async () => {
    await readingPanel([])

    const create = createButton()
    expect(create.disabled).toBe(false)
    // Nothing to explain while the live is on: the reason left the screen with the gate.
    expect(screen.queryByText(/Los productos se administran en el catálogo/)).toBeNull()

    fireEvent.click(create)
    fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: 'Camisa de lino' } })
    fireEvent.change(screen.getByLabelText('Precio'), { target: { value: '89.900' } })
    fireEvent.change(screen.getByLabelText('Cantidad'), { target: { value: '3' } })
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }))
    await act(async () => {})

    expect(state.creates).toEqual([
      { name: 'Camisa de lino', description: '', priceMinor: 8_990_000, quantity: 3 },
    ])
    expect(within(otherProducts()).getByText('Camisa de lino')).toBeTruthy()
    expect(screen.queryByLabelText('Nombre')).toBeNull()
  })

  // A surface that already loaded is prepared, not reading: the guest document can be on screen while
  // no socket is open yet, and L3 says that is not a live. The gate reads the reading's own state, so
  // the same panel enables the control when the socket opens.
  it('does not treat a prepared transmission that is not reading as a live', async () => {
    state.stats = stats
    state.products = []
    const view = renderWithSurface()
    fireEvent.click(openLiveButton())
    await act(async () => {})
    act(() => view.emit({ mounted: true, state: 'ready' }))
    await act(async () => {
      view.ingest.emit({ channel: 'status', session: 's1', state: 'connecting', buffered: 0 })
    })

    expect(createButton().disabled).toBe(true)
    const reason = document.getElementById(createButton().getAttribute('aria-describedby') ?? '')
    expect(reason?.textContent).toContain('Los productos se administran en el catálogo')

    // The gate follows the reading, not the surface that mounted.
    await act(async () => {
      view.ingest.emit({ channel: 'status', session: 's1', state: 'reading', buffered: 0 })
    })
    expect(createButton().disabled).toBe(false)
  })

  /** The block one row unfolds, found through the trigger's own `aria-controls`. */
  function rowEditor(name: string): HTMLElement | null {
    const trigger = within(otherProducts()).getByRole('button', { name: new RegExp(`(Editar|Contraer la edición de) ${name}$`) })
    return document.getElementById(trigger.getAttribute('aria-controls') as string)
  }

  // The row trigger's native `title` said «Editar», which only repeated the verb of its own name. The
  // primitive's bubble carries that short sentence now, and nothing is wired as a description: the whole
  // accessible name stays what the platform reads.
  it('explains the row trigger in the primitive’s bubble instead of a native title', async () => {
    await readingPanel(catalogue())

    const trigger = within(otherProducts()).getByRole('button', { name: 'Editar Blusa oversize en lino' }) as HTMLButtonElement
    expect(trigger.getAttribute('title')).toBeNull()
    expect(trigger.getAttribute('aria-describedby')).toBeNull()

    trigger.focus()
    const bubble = await waitFor(() => {
      const found = document.querySelector('[data-slot="tooltip-content"]')
      expect(found).not.toBeNull()
      return found as HTMLElement
    })
    expect(bubble.textContent).toBe('Editar')
  })

  // S2 (L7), the human's correction: «Quiero que se despliegue hacia abajo del producto los campos a
  // editar y cuando le de guardar se retraiga y listo sin perder foco sin tapar nada». The fields unfold
  // inside the row, with the copy of the approved artboard, and nothing covers the panel.
  it('unfolds the fields inside the row, with the copy of the artboard, and puts the focus in the first one', async () => {
    const onOpenProducts = vi.fn()
    await readingPanel(catalogue(), { onOpenProducts })

    const row = within(otherProducts()).getAllByRole('listitem')[0]
    const trigger = within(row).getByRole('button', { name: 'Editar Blusa oversize en lino' }) as HTMLButtonElement
    fireEvent.click(trigger)

    const editor = rowEditor('Blusa oversize en lino') as HTMLElement
    expect(editor).toBeTruthy()
    // Inside the row and below the name/price line: it grew, it did not float over the panel.
    expect(row.contains(editor)).toBe(true)
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    // No overlay and no modal: the rows below are still there, they only moved down.
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(within(otherProducts()).getAllByRole('listitem')).toHaveLength(2)

    const form = within(editor).getByRole('form', { name: 'Editar Blusa oversize en lino' })
    for (const label of ['Nombre', 'Descripción', 'Precio', 'Cantidad']) {
      expect(within(form).getByLabelText(label)).toBeTruthy()
    }
    // S4: the copy of the approved artboard, verbatim, and the two actions in that order.
    expect(plain(editor.textContent)).toContain('En pesos, sin decimales. La moneda la define tu tienda.')
    expect(plain(editor.textContent)).toContain('Unidades en mano: un número entero, cero o más.')
    expect(plain(editor.textContent)).toContain('COP')
    expect(within(editor).getByRole('button', { name: 'Cancelar' })).toBeTruthy()
    expect(within(editor).getByRole('button', { name: 'Guardar cambios' })).toBeTruthy()

    // The fields open on the stored product, in the notation the parsers read.
    expect((within(form).getByLabelText('Nombre') as HTMLInputElement).value).toBe('Blusa oversize en lino')
    expect((within(form).getByLabelText('Precio') as HTMLInputElement).value).toBe('89.900')
    expect((within(form).getByLabelText('Cantidad') as HTMLInputElement).value).toBe('4')
    // The keyboard lands in the first field, which is where the operator asked to be.
    expect(document.activeElement).toBe(within(form).getByLabelText('Nombre'))
    // Unfolding a row never leaves the panel and never writes anything by itself.
    expect(onOpenProducts).not.toHaveBeenCalled()
    expect(state.updates).toEqual([])
  })

  // S2: saving the row writes through the catalogue's mutation, folds the block and gives the focus back
  // to the trigger of that row.
  it('saves the row, folds it and returns the focus to its trigger', async () => {
    await readingPanel(catalogue())

    const trigger = within(otherProducts()).getByRole('button', { name: 'Editar Blusa oversize en lino' }) as HTMLButtonElement
    fireEvent.click(trigger)
    const form = within(rowEditor('Blusa oversize en lino') as HTMLElement).getByRole('form', { name: 'Editar Blusa oversize en lino' })
    fireEvent.change(within(form).getByLabelText('Nombre'), { target: { value: 'Blusa de lino' } })
    fireEvent.change(within(form).getByLabelText('Descripción'), { target: { value: 'Blanca · tallas S a L' } })
    fireEvent.change(within(form).getByLabelText('Precio'), { target: { value: '94.900' } })
    fireEvent.change(within(form).getByLabelText('Cantidad'), { target: { value: '6' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Guardar cambios' }))
    await act(async () => {})

    // S6: the wire is the catalogue's — integer minor units, the whole count, and no currency (S11).
    expect(state.updates).toEqual([{
      productId: 'p2',
      name: 'Blusa de lino',
      description: 'Blanca · tallas S a L',
      priceMinor: 9_490_000,
      quantity: 6,
    }])
    // Folded, the block is gone and its trigger says so — on the same row, which now reads the new name.
    expect(rowEditor('Blusa de lino')).toBeNull()
    const closed = within(otherProducts()).getByRole('button', { name: 'Editar Blusa de lino' }) as HTMLButtonElement
    expect(closed.getAttribute('aria-expanded')).toBe('false')
    // The focus is back on the control that opened it, not at the top of the column.
    expect(document.activeElement).toBe(closed)
  })

  // S2: cancelling does what saving does *without* writing a field.
  it('cancels without writing, folds the block and returns the focus to its trigger', async () => {
    await readingPanel(catalogue())

    const trigger = within(otherProducts()).getByRole('button', { name: 'Editar Jean mom fit tiro alto' }) as HTMLButtonElement
    fireEvent.click(trigger)
    const form = within(rowEditor('Jean mom fit tiro alto') as HTMLElement).getByRole('form', { name: 'Editar Jean mom fit tiro alto' })
    fireEvent.change(within(form).getByLabelText('Nombre'), { target: { value: 'Otra cosa' } })
    fireEvent.change(within(form).getByLabelText('Cantidad'), { target: { value: '99' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Cancelar' }))
    await act(async () => {})

    expect(state.updates).toEqual([])
    expect(rowEditor('Jean mom fit tiro alto')).toBeNull()
    const closed = within(otherProducts()).getByRole('button', { name: 'Editar Jean mom fit tiro alto' }) as HTMLButtonElement
    expect(closed.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(closed)

    // The stored product is untouched: reopening shows it as it was, not what was cancelled.
    fireEvent.click(closed)
    const again = within(rowEditor('Jean mom fit tiro alto') as HTMLElement).getByRole('form', { name: 'Editar Jean mom fit tiro alto' })
    expect((within(again).getByLabelText('Nombre') as HTMLInputElement).value).toBe('Jean mom fit tiro alto')
    expect((within(again).getByLabelText('Cantidad') as HTMLInputElement).value).toBe('0')
  })

  // S6: one validation of price, units and currency. The row refuses exactly what the catalogue refuses,
  // with the backend's sentence, and writes nothing while it does.
  it('refuses the row’s price with the catalogue’s own sentence and writes nothing', async () => {
    await readingPanel(catalogue())

    fireEvent.click(within(otherProducts()).getByRole('button', { name: 'Editar Blusa oversize en lino' }))
    const editor = rowEditor('Blusa oversize en lino') as HTMLElement
    const form = within(editor).getByRole('form', { name: 'Editar Blusa oversize en lino' })
    fireEvent.change(within(form).getByLabelText('Precio'), { target: { value: '8,5' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Guardar cambios' }))
    await act(async () => {})

    expect(within(editor).getByText(productMessage('product-price-invalid'))).toBeTruthy()
    expect(state.updates).toEqual([])
    // The block stays unfolded with what was typed, so the operator can fix it instead of starting over.
    expect((within(form).getByLabelText('Precio') as HTMLInputElement).value).toBe('8,5')
  })

  // S3 (T2.6): the panel does not navigate during a live. The door the empty list draws stays on screen —
  // hiding it would hide the step — disabled and pointing at the reason.
  it('keeps the empty list’s door from leaving the panel while a live is reading', async () => {
    const onOpenProducts = vi.fn()
    // The live's list is empty and the catalogue is not: this is the one door that is on screen while a
    // transmission is being read.
    await readingPanel([], { catalogue: catalogue(), onOpenProducts })

    const door = screen.getByRole('button', { name: 'Ir al catálogo' }) as HTMLButtonElement
    expect(door.disabled).toBe(true)
    const reason = document.getElementById(door.getAttribute('aria-describedby') ?? '')
    expect(reason?.textContent).toContain('Durante el live no se sale del panel')

    fireEvent.click(door)
    expect(onOpenProducts).not.toHaveBeenCalled()
  })

  // The same rule for the create gate's door, which is on screen while a live is in progress and not yet
  // reading: the operator cannot walk out of a live that is connecting either.
  it('keeps the create gate’s door from leaving the panel while a live is connecting', async () => {
    const onOpenProducts = vi.fn()
    state.stats = stats
    state.products = []
    // G1 (issue #84), S1: el live abre con un producto en la lista y se vacía después — con el live
    // en curso eso no lo corta (S4), y la puerta de la columna es lo que este caso mira.
    state.lineup = { liveId: 'live_1', items: [{ productId: 'p-opening', name: 'Camisa de lino', description: '', priceMinor: 8_990_000, currency: 'COP', quantity: 3, active: false }] }
    const view = renderWithSurface({ onOpenProducts })
    fireEvent.click(openLiveButton())
    await act(async () => {})
    state.lineup = { liveId: 'live_1', items: [] }
    await act(async () => {
      view.ingest.emit({ channel: 'status', session: 's1', state: 'connecting', buffered: 0 })
    })

    const door = screen.getByRole('button', { name: 'Ir al catálogo' }) as HTMLButtonElement
    expect(door.disabled).toBe(true)
    const reason = document.getElementById(door.getAttribute('aria-describedby') ?? '')
    expect(reason?.textContent).toContain('Durante el live no se sale del panel')
    fireEvent.click(door)
    expect(onOpenProducts).not.toHaveBeenCalled()
  })
})

// S1 (T1), the operator's words: «Durante un live mejor retraemos el panel izquierdo y deshabilitamos las
// opciones de ese panel porque no le veo mucho sentido a mientras se este en el live navegar por ahi y
// perder el foco». Walking out of the panel is what closed the live before (S3), so during a live the rail
// retracts, its three destinations stay on screen and cannot be used, and the reason is reachable from the
// keyboard — the only things left working on it are the ones that do not navigate.
describe('panel — the rail is locked while a live reads', () => {
  // S4: the reason the approved artboard fixes, verbatim.
  const LOCKED = 'No disponible durante el live'

  function rail(): HTMLElement {
    return screen.getByRole('complementary', { name: 'Principal' })
  }

  /** An item by the part of its name that does not change: locked items append their reason to it. */
  function navItem(label: string): HTMLButtonElement {
    return within(rail()).getByRole('button', { name: new RegExp(`^${label}`) }) as HTMLButtonElement
  }

  /** The panel with a reading in progress: the power control opens it and main reports the state. */
  async function readingRail(options: { onOpenProducts?: () => void; onEditStore?: () => void } = {}) {
    const view = renderWithSurface(options)
    fireEvent.click(openLiveButton())
    await act(async () => {})
    await act(async () => {
      view.ingest.emit({ channel: 'status', session: 's1', state: 'reading', buffered: 0 })
    })
    return view
  }

  it('retracts the rail and disables every destination with its reason while a live reads', async () => {
    const onOpenProducts = vi.fn()
    const onEditStore = vi.fn()
    await readingRail({ onOpenProducts, onEditStore })

    // S1: the rail is the icon one — no labels and no group headings are painted.
    expect(within(rail()).queryByText('Operación')).toBeNull()
    expect(within(rail()).queryByText('Productos')).toBeNull()

    for (const label of ['Panel', 'Productos', 'Tienda']) {
      const item = navItem(label)
      expect(item.getAttribute('aria-disabled')).toBe('true')
      // Still focusable: nothing takes its tab stop away, so the reason is reachable from the keyboard.
      expect(item.disabled).toBe(false)
      expect(item.getAttribute('tabindex')).toBeNull()
      item.focus()
      expect(document.activeElement).toBe(item)
      // S4: the name names the destination and the reason is the item's description, so a screen
      // reader says «Productos, no disponible durante el live» once. No native `title` is left.
      expect(item.getAttribute('title')).toBeNull()
      expect(item.getAttribute('aria-label')).toBe(label)
      expect(describedText(item)).toBe(LOCKED)
      // The glyph is what is attenuated, not the button: a dimmed button dims its focus ring too.
      expect(item.className).not.toContain('opacity-55')
      expect(item.querySelector('svg')?.getAttribute('class')).toContain('opacity-55')
    }
    // The current destination is still the current one, and «pronto» is not painted for this case.
    expect(navItem('Panel').getAttribute('aria-current')).toBe('page')
    expect(rail().textContent).not.toContain('pronto')
    // The items that already said «pronto» keep their own reading: no reason is appended to them.
    for (const label of ['Leads', 'Ventas']) {
      const item = navItem(label)
      expect(item.disabled).toBe(true)
      expect(item.getAttribute('aria-disabled')).toBe('true')
      expect(item.getAttribute('aria-label')).toBe(label)
    }

    // No click reaches the host: nothing navigates out of a live.
    fireEvent.click(navItem('Panel'))
    fireEvent.click(navItem('Productos'))
    fireEvent.click(navItem('Tienda'))
    expect(onOpenProducts).not.toHaveBeenCalled()
    expect(onEditStore).not.toHaveBeenCalled()
  })

  // S4: the reason is the bubble's one line for the sighted operator, and the item's description for the
  // platform. Both carry the same sentence and the name still names only the destination, so the phrase
  // is said once and not twice.
  // Operator's call, after seeing the bubbles clipped behind the live: a locked destination draws no
  // bubble at all. The pointer already turns into a `not-allowed` cursor over it and the click is
  // refused, so a bubble repeated what the cursor says — and it was the only bubble that could never
  // paint, because it opened over the live's native view. Assistive tech still gets the reason, as the
  // item's description.
  it('draws no bubble for a locked destination and states the reason only as its description', async () => {
    await readingRail()

    const item = navItem('Productos')
    item.focus()
    expect(document.activeElement).toBe(item)
    await act(async () => {})

    // Focused or not, the primitive never mounts a bubble for a locked destination.
    expect(document.querySelector('[data-slot="tooltip-content"]')).toBeNull()

    // Nothing native either: the reason is not sold twice through a `title`.
    expect(item.getAttribute('title')).toBeNull()
    expect(item.getAttribute('aria-label')).toBe('Productos')
    expect(describedText(item)).toBe(LOCKED)
    // What the operator reads instead of a bubble: the pointer.
    expect(item.className).toContain('cursor-not-allowed')
    expect(item.getAttribute('aria-disabled')).toBe('true')
  })

  // T1.2: the retraction is derived, and the guest is positioned from a column that just moved without
  // resizing — so the same effect that follows the toggle has to report the rectangle again.
  it('re-reports the guest rectangle when the live retracts the rail', async () => {
    const view = await readingRail()
    const reported = view.api.setBounds.mock.calls.length

    await act(async () => {
      view.ingest.emit({ channel: 'status', session: 's1', state: 'ended', buffered: 0 })
    })
    await act(async () => {
      view.ingest.emit({ channel: 'status', session: 's1', state: 'reading', buffered: 0 })
    })

    expect(view.api.setBounds.mock.calls.length).toBeGreaterThan(reported)
  })

  // S1: the lock lasts as long as the reading does and not one moment longer. The operator's own choice
  // was never touched, so stopping the live restores exactly the rail they had chosen — expanded here.
  it('restores the rail and its destinations as soon as the reading ends', async () => {
    const onOpenProducts = vi.fn()
    const view = await readingRail({ onOpenProducts })
    expect(within(rail()).queryByText('Operación')).toBeNull()

    await act(async () => {
      view.ingest.emit({ channel: 'status', session: 's1', state: 'ended', buffered: 0 })
    })

    expect(within(rail()).getByText('Operación')).toBeTruthy()
    for (const label of ['Panel', 'Productos', 'Tienda']) {
      const item = within(rail()).getByRole('button', { name: label }) as HTMLButtonElement
      expect(item.disabled).toBe(false)
      expect(item.getAttribute('aria-disabled')).toBeNull()
      expect(item.getAttribute('title')).toBeNull()
      expect(item.getAttribute('aria-describedby')).toBeNull()
      expect(item.getAttribute('aria-label')).toBeNull()
    }
    fireEvent.click(within(rail()).getByRole('button', { name: 'Productos' }))
    expect(onOpenProducts).toHaveBeenCalledOnce()
  })

  // S1: «El control de contraer/expandir, el tema y el menú de cuenta siguen operativos», and the live with
  // its «Detener lectura» is the escape hatch — it is never part of the lock.
  it('keeps the rail control, the theme, the account menu and the live working while the rail is locked', async () => {
    await readingRail()

    // The rail control answers: it flips the operator's choice, and the rail stays retracted for as long as
    // the live lasts, which is what the derived width means.
    const toggle = within(rail()).getByRole('button', { name: 'Expandir barra lateral' }) as HTMLButtonElement
    expect(toggle.disabled).toBe(false)
    expect(toggle.getAttribute('aria-disabled')).toBeNull()
    fireEvent.click(toggle)
    expect(within(rail()).queryByText('Operación')).toBeNull()
    expect((within(rail()).getByRole('button', { name: 'Expandir barra lateral' }) as HTMLButtonElement).getAttribute('aria-expanded')).toBe('false')

    fireEvent.click(screen.getByRole('button', { name: 'Cambiar a tema oscuro' }))
    expect(document.documentElement.classList.contains('dark')).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'Menú de la cuenta' }))
    expect(await screen.findByRole('menu')).toBeTruthy()

    // The escape hatch itself is untouched: the live stays open and its power control keeps working.
    expect((screen.getByRole('button', { name: 'Cerrar el live' }) as HTMLButtonElement).disabled).toBe(false)
    // The reason is wired to the rail's three destinations and to nothing else: the escape hatch, the
    // rail control, the theme and the account menu never explain themselves with the lock.
    const described = [...document.querySelectorAll('[aria-describedby]')]
      .filter(element => document.getElementById(element.getAttribute('aria-describedby') as string)?.textContent === LOCKED)
    expect(described.map(element => element.getAttribute('aria-label'))).toEqual(['Panel', 'Productos', 'Tienda'])
  })

  // The `soon` contract, unchanged (S4): the destinations with no screen keep their copy, their disabled
  // state and the «pronto» they paint — the lock is a different reason and never borrows them.
  it('leaves the destinations that already said «pronto» exactly as they were', () => {
    state.stats = stats
    render(<Panel onEditStore={() => {}} />)

    for (const label of ['Leads', 'Ventas']) {
      const item = within(rail()).getByRole('button', { name: new RegExp(`^${label}`) }) as HTMLButtonElement
      expect(item.disabled).toBe(true)
      expect(item.getAttribute('aria-disabled')).toBe('true')
      expect(item.getAttribute('aria-label')).toBeNull()
      expect(item.getAttribute('title')).toBeNull()
      expect(item.textContent).toContain(`${label}pronto`)
      expect(item.className).toContain('opacity-55')
    }
  })
})

// B5 (issue #96), S1: a socket that drops in the middle of a live is not the end of the live. `failed`
// is the state main asks a fresh ticket from (`electron/main.cjs:203`) and the one the bridge re-arms
// from (`ingest-bridge.ts`, `ticketed()`), so a rail that read the instantaneous status expanded on the
// drop and retracted again on the mint — the flicker the operator saw twice in one live. A rejected
// `append` produced the same round trip through `write()`. The rail latches on the live instead.
describe('panel — a failing reading does not move the rail', () => {
  function rail(): HTMLElement {
    return screen.getByRole('complementary', { name: 'Principal' })
  }

  /** The width is derived, so «retracted» is the rail with no labels and no group headings. */
  function retracted(): boolean {
    return within(rail()).queryByText('Operación') === null
  }

  function navItem(label: string): HTMLButtonElement {
    return within(rail()).getByRole('button', { name: new RegExp(`^${label}`) }) as HTMLButtonElement
  }

  /** A live reading: the power control opens it and main reports the state it reads with. */
  async function liveReading() {
    const view = renderWithSurface()
    fireEvent.click(openLiveButton())
    await act(async () => {})
    await act(async () => {
      view.ingest.emit({ channel: 'status', session: 's1', state: 'reading', buffered: 0 })
    })
    return view
  }

  /** One more state main reports for the session the power control opened. */
  async function mainReports(view: Awaited<ReturnType<typeof liveReading>>, state: string) {
    await act(async () => {
      view.ingest.emit({ channel: 'status', session: 's1', state, buffered: 0 })
    })
  }

  it('keeps the rail retracted and its destinations locked while the socket drops and comes back', async () => {
    const view = await liveReading()
    expect(retracted()).toBe(true)
    const reported = view.api.setBounds.mock.calls.length

    // S1: the drop. The live is still on — this is the state a fresh ticket is asked from.
    await mainReports(view, 'failed')
    expect(retracted()).toBe(true)
    expect(navItem('Tienda').getAttribute('aria-disabled')).toBe('true')
    expect(navItem('Productos').getAttribute('aria-describedby')).not.toBeNull()

    // S1: the mint answered and the socket started again. Same rail: it never re-expanded, so it has
    // nothing to re-collapse on the way back.
    await mainReports(view, 'connecting')
    expect(retracted()).toBe(true)
    expect(navItem('Tienda').getAttribute('aria-disabled')).toBe('true')

    // S5: no ida y vuelta. The rail stood still, so the guest was re-reported at most once and not once
    // per state the reading walked through.
    expect(view.api.setBounds.mock.calls.length - reported).toBeLessThanOrEqual(1)
  })

  it('keeps the rail retracted when a rejected write is recovered by the next accepted batch', async () => {
    const view = await liveReading()

    // S1: `write()` reports `failed` on a rejected append and `reading` on the next accepted batch. A
    // Convex rejection is a state the reading comes back from, not the end of the live.
    await mainReports(view, 'failed')
    expect(retracted()).toBe(true)
    await mainReports(view, 'reading')
    expect(retracted()).toBe(true)
    expect(navItem('Tienda').getAttribute('aria-disabled')).toBe('true')
  })

  // S2/S3: the latch lets go where the live really ends, and the width returns to what the operator
  // chose rather than to an expanded rail they never asked for.
  it('lets the rail go only when the live ends, and returns it to the operator\u2019s own choice', async () => {
    const view = await liveReading()

    await mainReports(view, 'failed')
    expect(retracted()).toBe(true)

    await mainReports(view, 'ended')
    expect(retracted()).toBe(false)
    expect(within(rail()).getByText('Operación')).toBeTruthy()
    expect(navItem('Tienda').getAttribute('aria-disabled')).toBeNull()
    expect(navItem('Productos').getAttribute('aria-describedby')).toBeNull()
  })

  // S4: the latch needed a second door. A refused mint publishes `failed` and asks for nothing else, so
  // a live that dies for good would leave the panel retracted and locked with no live to explain it.
  it('releases the rail when a failure never becomes a reading again', async () => {
    const view = await liveReading()
    vi.useFakeTimers()
    try {
      await mainReports(view, 'failed')
      // Not before the grace window: that is the whole point of waiting it out.
      expect(retracted()).toBe(true)

      await act(async () => {
        vi.advanceTimersByTime(60_000)
      })

      expect(retracted()).toBe(false)
      expect(navItem('Tienda').getAttribute('aria-disabled')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })
})

// G1 (issue #84), S1/S2/S5: con la lista del live vacía el control de encendido se puede tocar y no
// abre — no es un control apagado en silencio ni una confirmación que deje seguir. El motivo se dibuja
// en el visor, dentro del mismo marco punteado que tapa el invitado, y el control lo describe por
// `aria-describedby`. La regla mira la lista del live y no el catálogo (S2): veinte productos cargados
// con la lista vacía no habilitan la apertura.
describe('panel — el live no abre con la lista del live vacía', () => {
  // El elemento que el artboard dibuja dentro del marco punteado.
  const REFUSAL = 'live-list-refusal'
  const TITLE = 'El live no abrió: la lista del live está vacía'

  /** Un producto del catálogo, para la mitad que S2 separa de la lista. */
  const catalogued: ProductView = { productId: 'p-catalogued', name: 'Blusa oversize en lino', description: '', priceMinor: 8_990_000, currency: 'COP', quantity: 4, active: false }
  /** El que sí habilita la apertura, cuando el caso necesita volver a la lista llena. */
  const listed: ProductView = { productId: 'p-listed', name: 'Camisa de lino', description: '', priceMinor: 8_990_000, currency: 'COP', quantity: 3, active: false }

  function refusal(): HTMLElement | null {
    return document.getElementById(REFUSAL)
  }

  it('does not mount the surface and says why inside the viewer', async () => {
    state.lineup = { liveId: null, items: [] }
    // La acción del aviso reusa el camino al catálogo que el panel ya recibe (S3): el mismo callback
    // de la barra lateral y de la columna Productos, sin inventar otra navegación.
    const onOpenProducts = vi.fn()
    const bridge = renderWithSurface({ onOpenProducts })

    fireEvent.click(openLiveButton())
    await act(async () => {})

    // S1: no abre — ni superficie ni lectura. El control no quedó deshabilitado.
    expect(bridge.api.mount).not.toHaveBeenCalled()
    expect(state.ingestStarts).toBe(0)
    expect(openLiveButton().disabled).toBe(false)

    // El aviso: role de alerta, el título y la frase de la dirección elegida, con el paso que arregla.
    const box = refusal() as HTMLElement
    expect(box).toBeTruthy()
    expect(box.getAttribute('role')).toBe('alert')
    expect(within(box).getByText(TITLE)).toBeTruthy()
    expect(within(box).getByText(LIVE_WITHOUT_PRODUCTS)).toBeTruthy()
    // Vive dentro del visor, no junto al control ni en la columna Productos.
    expect(box.closest('#live-viewer')).toBeTruthy()
    expect(box.closest('.border-dashed')).toBeTruthy()

    // S3: y el paso que falta está a un toque, por el camino que la pantalla ya tenía.
    fireEvent.click(within(box).getByRole('button', { name: 'Ir al catálogo' }))
    expect(onOpenProducts).toHaveBeenCalledOnce()

    // S1: el control describe el aviso que produjo su propio intento, y lo dice una sola vez.
    const control = openLiveButton()
    expect(control.getAttribute('aria-describedby')).toBe(REFUSAL)
    expect(describedText(control)).toContain(TITLE)
    expect(describedText(control)).toContain(LIVE_WITHOUT_PRODUCTS)
  })

  // S2: «hay productos» es al menos uno en la lista del live. El catálogo cargado no es la lista.
  // G1 (S1): mientras la lista no contestó, «no sé» no es «no hay». El intento sigue su curso y el
  // servidor, que lee la lista preparada por su cuenta, es el respaldo de la regla: negarse acá
  // inventaría un motivo que la consulta todavía no dio.
  it('does not refuse while the live list has not answered', async () => {
    state.lineup = undefined
    const bridge = renderWithSurface({ feed: NO_LIVE })

    fireEvent.click(openLiveButton())
    await act(async () => {})

    expect(bridge.api.mount).toHaveBeenCalled()
    expect(state.ingestStarts).toBe(1)
    expect(refusal()).toBeNull()
  })

  it('refuses with a loaded catalogue, because the catalogue is not the list', async () => {
    state.products = [catalogued, { ...catalogued, productId: 'p-catalogued-2', name: 'Jean mom fit tiro alto' }]
    state.lineup = { liveId: null, items: [] }
    const bridge = renderWithSurface()

    fireEvent.click(openLiveButton())
    await act(async () => {})

    expect(bridge.api.mount).not.toHaveBeenCalled()
    expect(state.ingestStarts).toBe(0)
    expect(within(refusal() as HTMLElement).getByText(LIVE_WITHOUT_PRODUCTS)).toBeTruthy()
    // Y la lista de la columna sigue siendo la del live, sin caer al catálogo.
    expect(screen.getByText('La lista de este live está vacía: sumá productos desde el catálogo.')).toBeTruthy()
  })

  // El arnés abre con un producto en la lista: el mismo toque abre como antes, sin aviso de por medio.
  it('opens exactly as before once the list has a product', async () => {
    const bridge = renderWithSurface()

    fireEvent.click(openLiveButton())
    await act(async () => {})

    expect(bridge.api.mount).toHaveBeenCalledWith('mundokawaii')
    expect(refusal()).toBeNull()
  })

  // El aviso se apaga cuando el operador suma un producto: la consulta que lo decidió es la misma
  // que lo limpia, y no queda pegado a un live que nunca llegó a abrirse.
  it('clears the refusal as soon as the list has a product again', async () => {
    state.lineup = { liveId: null, items: [] }
    const bridge = renderWithSurface()

    fireEvent.click(openLiveButton())
    await act(async () => {})
    expect(refusal()).toBeTruthy()

    // La lista contesta un ítem: el motivo ya no existe. La consulta la lee el hook del panel, así que
    // lo que el mock necesita es un repintado del panel — en la app lo hace la propia suscripción.
    state.lineup = { liveId: null, items: [listed] }
    fireEvent.click(screen.getByRole('button', { name: 'Cambiar a tema oscuro' }))
    await act(async () => {})

    expect(refusal()).toBeNull()
    expect(openLiveButton().getAttribute('aria-describedby')).toBeNull()
    // Y no sobrevive al live: el mismo toque, ahora con la lista cargada, abre sin aviso de por medio.
    fireEvent.click(openLiveButton())
    await act(async () => {})
    expect(bridge.api.mount).toHaveBeenCalledWith('mundokawaii')
    expect(refusal()).toBeNull()
  })
})

// S14/S15 (issue #104): the rail stops subscribing to `liveFeed:feed`. Its first page is the live's
// own local transcript and the rows that follow are pushed by the bridge, so the thread is drawn
// with no answer from Convex at all — and a write never asks one.
describe('panel — el riel se dibuja con el stream local', () => {
  function comments(): HTMLElement {
    return screen.getByRole('region', { name: 'Comentarios' })
  }

  /** One chat frame as the socket sends it, with the clock the frame itself carries. */
  const chat = (text: string, { user = 'yuli', messageUuid = `m-${text}`, at: sentAt = at(20, 44) } = {}) => JSON.stringify({
    event: 'chat',
    data: { messageUuid, comment: text, createTime: sentAt, user: { id: `id-${user}`, uniqueId: user, nickname: user } },
  })

  /** The live is on: the power control opens it and main names the room it is reading. */
  async function openReading(feed?: LiveFeed) {
    const view = renderWithSurface(feed === undefined ? {} : { feed })
    fireEvent.click(openLiveButton())
    await act(async () => {})
    await act(async () => {
      view.ingest.emit({ channel: 'status', session: 's1', state: 'reading', roomId: 'room-7', buffered: 0 })
    })
    return view
  }

  it('draws the first page from the local transcript even when liveFeed never answers', async () => {
    // The record never answers at all: what the operator reads cannot depend on it (S14).
    state.feedHangs = true
    state.transcriptFrames = [{ n: 1, index: 0, at: at(20, 44), frame: chat('hola!! hacen envío a Medellín?') }]

    await openReading()

    const log = await within(comments()).findByRole('log')
    expect(within(log).getByText('hola!! hacen envío a Medellín?')).toBeTruthy()
    // S10: the page is this live's, asked for the session the bridge is reading with.
    expect(state.transcriptCalls).toEqual([{ session: 's1' }])
    // The hour is the frame's own clock, projected here exactly as the live tail is.
    expect(within(log).getByText('20:44')).toBeTruthy()
  })

  // S3/S15: the withdrawal is a fact the bridge remembers past the ack, and the rail hides the row
  // it names instead of waiting for a page that no longer carries it.
  it('hides a comment the platform retracted, without asking the record again', async () => {
    state.feed = NO_LIVE
    const view = await openReading()
    await emitBatch(view, [chatFrame('texto retirado', { messageUuid: 'm-retirado' })])
    expect(within(comments()).getByText('texto retirado')).toBeTruthy()
    const reads = state.feedReads

    // The deletion names the comment by its wire id (`imDelete`'s `deletedMsgId`) and travels in a
    // batch of its own, after the comment it retracts was stored.
    await emitBatch(view, [JSON.stringify({ event: 'imDelete', data: { deletedMsgId: 'm-retirado' } })], 2)

    expect(within(comments()).queryByText('texto retirado')).toBeNull()
    // The thread is now empty, so the rail is back to its own empty reading.
    expect(within(comments()).getByText('Todavía no hay comentarios')).toBeTruthy()
    expect(state.feedReads).toBe(reads)
  })

  it('draws a row the bridge pushes, and never asks the record again for a write', async () => {
    state.feed = NO_LIVE

    const view = await openReading()
    await act(async () => {})
    // The mount asked for its one page and nothing else so far.
    expect(state.feedReads).toBe(1)

    await act(async () => {
      view.ingest.emit({ channel: 'batch', session: 's1', n: 1, at: at(20, 45), frames: [chat('llega a Córdoba?', { at: at(20, 45) })] })
    })

    const log = await within(comments()).findByRole('log')
    expect(within(log).getByText('llega a Córdoba?')).toBeTruthy()
    // S14/S18: a written batch is pushed at the rail; it never becomes a new read of the record.
    expect(state.feedReads).toBe(1)
  })

  // --- S19/S20/S21/S22: the rail walks the live backwards, and never drags the operator with it ---

  /**
   * jsdom has no layout, so a test that scrolls says how tall the list is and where it sits. A
   * browser clamps the position to what fits, which this does too: a following rail then lands on
   * the bottom edge and an assertion reads a real coordinate instead of an unbounded number.
   */
  function layoutOf(log: HTMLElement, top: number, height: number, viewport = 200) {
    const box = { top, height, viewport }
    Object.defineProperty(log, 'scrollHeight', { get: () => box.height, configurable: true })
    Object.defineProperty(log, 'clientHeight', { get: () => box.viewport, configurable: true })
    Object.defineProperty(log, 'scrollTop', {
      get: () => box.top,
      set: (next: number) => { box.top = Math.max(0, Math.min(next, Math.max(0, box.height - box.viewport))) },
      configurable: true,
    })
    return box
  }

  /** One older page of the transcript, filed under the cursor the page before it ended on (S19). */
  function olderPageOf(
    cursor: { n: number; index: number },
    frames: { at: number; frame: unknown }[],
    next: { n: number; index: number } | null,
  ) {
    state.transcriptOlder.push({
      cursor,
      frames: frames.map((entry, index) => ({ n: cursor.n, index, at: entry.at, frame: entry.frame })),
      next,
    })
  }

  // S19 (issue #104): the live stops being a window of forty rows. The page before the one on screen
  // starts at the cursor the last page ended on — the position of the oldest row it loaded — and the
  // rows it brings are merged into the same thread, so walking back reaches the first comment.
  it('asks for the page before the one on screen when the list reaches its top edge', async () => {
    // The first page holds the newest row and names where the older page starts.
    state.transcriptFrames = [{ n: 2, index: 1, at: at(20, 46), frame: chat('lo de después', { at: at(20, 46) }) }]
    state.transcriptNext = { n: 2, index: 1 }
    olderPageOf({ n: 2, index: 1 }, [{ at: at(20, 44), frame: chat('lo del principio', { at: at(20, 44) }) }], null)

    await openReading()
    const log = await within(comments()).findByRole('log')
    expect(within(log).queryByText('lo del principio')).toBeNull()
    const box = layoutOf(log, 400, 1_000)

    // Twice in the same breath: a page already on its way is one page, not two.
    box.top = 0
    fireEvent.scroll(log)
    fireEvent.scroll(log)
    await act(async () => {})

    expect(await within(log).findByText('lo del principio')).toBeTruthy()
    expect(within(log).getByText('lo de después')).toBeTruthy()
    expect(state.transcriptCalls).toEqual([
      { session: 's1' },
      { session: 's1', cursor: { n: 2, index: 1 } },
    ])
  })

  // S20 (issue #104): the rail reaches the beginning of the live and says nothing older is left. No
  // retry, no loop: a page with no cursor is the last question the list asks.
  it('stops at the beginning of the live, with no retry and no loop', async () => {
    state.transcriptFrames = [{ n: 6, index: 2, at: at(20, 50), frame: chat('tercera', { at: at(20, 50) }) }]
    state.transcriptNext = { n: 6, index: 2 }
    olderPageOf({ n: 6, index: 2 }, [{ at: at(20, 48), frame: chat('segunda', { at: at(20, 48) }) }], { n: 4, index: 0 })
    olderPageOf({ n: 4, index: 0 }, [{ at: at(20, 46), frame: chat('primera', { at: at(20, 46) }) }], null)

    await openReading()
    const log = await within(comments()).findByRole('log')
    layoutOf(log, 0, 1_000)

    fireEvent.scroll(log)
    await act(async () => {})
    fireEvent.scroll(log)
    await act(async () => {})
    // The cursor moved with the pages: each one asked where the last one ended, and nothing repeated.
    expect(state.transcriptCalls).toEqual([
      { session: 's1' },
      { session: 's1', cursor: { n: 6, index: 2 } },
      { session: 's1', cursor: { n: 4, index: 0 } },
    ])
    expect(within(log).getByText('primera')).toBeTruthy()

    // One more try at the top: the last page named no cursor, so nothing is asked.
    fireEvent.scroll(log)
    await act(async () => {})
    expect(state.transcriptCalls).toHaveLength(3)
    // The whole live is on screen, so the note that promised more history is gone.
    expect(within(comments()).queryByText(/Se muestran los últimos/)).toBeNull()
  })

  // S21, criterion 10 (issue #104): a row that arrives while the operator is reading history must not
  // carry them to the bottom. The chip that says «Seguir» is the state, and it is what gets respected.
  it('does not drag the operator to the bottom when a row arrives while they read history', async () => {
    state.transcriptFrames = [{ n: 3, index: 0, at: at(20, 44), frame: chat('viejo', { at: at(20, 44) }) }]

    const view = await openReading()
    const log = await within(comments()).findByRole('log')
    const box = layoutOf(log, 40, 1_000)

    // They scrolled up to read: away from the edge, the chip stops saying «Seguir».
    fireEvent.scroll(log)
    await act(async () => {})
    expect(screen.getByRole('button', { name: 'Seguir' }).getAttribute('aria-pressed')).toBe('false')

    // A comment arrives while they are still up there, and the list grows below them.
    box.height = 1_200
    await emitBatch(view, [chatFrame('nuevo', { at: at(20, 46) })])

    expect(within(log).getByText('nuevo')).toBeTruthy()
    expect(box.top).toBe(40)
  })

  // S21 (issue #104): «la ventana sigue pegada al borde del vivo por defecto». With the full forty
  // rows drawn the count does not change when one arrives, so the window has to follow the row that
  // did — otherwise the rail stops following exactly when the live is busiest.
  it('keeps the window at the live’s edge while following, with the full forty rows drawn', async () => {
    state.transcriptFrames = Array.from({ length: 40 }, (_, index) => ({
      n: 1,
      index: 39 - index,
      at: at(20, 0) + index * 1_000,
      frame: chat(`comentario ${index}`, { messageUuid: `m-${index}`, at: at(20, 0) + index * 1_000 }),
    }))

    const view = await openReading()
    const log = await within(comments()).findByRole('log')
    expect(within(log).getAllByRole('listitem')).toHaveLength(40)
    const box = layoutOf(log, 800, 1_000)

    // The comment arrives and the content grows below, which is what moves the bottom edge.
    box.height = 1_200
    await emitBatch(view, [chatFrame('el último', { at: at(20, 40) })])

    expect(within(log).getByText('el último')).toBeTruthy()
    expect(box.top).toBe(1_000)
  })

  // Criterion 8/9 (issue #104): the live is reachable down to its first comment, in one continuous
  // thread. A window that cut the whole thread to forty rows would hide the oldest rows of every page
  // just read, so scrolling back would jump over them instead of drawing them.
  it('draws every row the pages brought, so the first comment of the live is reachable', async () => {
    // A first page of 45 stored frames — main's own page is 50 — so the forty-row cut already hid
    // five of them before the operator scrolled anywhere.
    state.transcriptFrames = Array.from({ length: 45 }, (_, index) => ({
      n: 2,
      index: 44 - index,
      at: at(20, 0) + index * 1_000,
      frame: chat(`comentario ${index}`, { messageUuid: `m-${index}`, at: at(20, 0) + index * 1_000 }),
    }))
    state.transcriptNext = { n: 2, index: 0 }
    olderPageOf(
      { n: 2, index: 0 },
      Array.from({ length: 10 }, (_, index) => ({
        at: at(19, 50) + index * 1_000,
        frame: chat(`viejo ${index}`, { messageUuid: `v-${index}`, at: at(19, 50) + index * 1_000 }),
      })),
      null,
    )

    await openReading()
    const log = await within(comments()).findByRole('log')
    const box = layoutOf(log, 0, 1_000)

    // Before the page arrives, the five rows the old window hid are already on screen: the history
    // the transcript answered is drawn whole, and only the live's edge keeps its forty rows.
    expect(within(log).getByText('comentario 0')).toBeTruthy()
    expect(within(log).getAllByRole('listitem')).toHaveLength(45)

    box.top = 0
    fireEvent.scroll(log)
    await act(async () => {})

    // The first comment of the live, in the same thread and ordered by the clock of each row.
    expect(await within(log).findByText('viejo 0')).toBeTruthy()
    expect(within(log).getAllByRole('listitem')).toHaveLength(55)
    expect(within(log).getAllByRole('listitem')[0]?.textContent).toContain('viejo 0')
  })

  // S21 (issue #104): the live's edge is still a window of forty rows. What the stream pushes is
  // drawn as the newest forty — the same count the rail drew when the record answered the page — so a
  // long live does not turn the rail into an unbounded list.
  it('keeps the live’s edge a window of forty rows, as it was before', async () => {
    const view = await openReading()
    await emitBatch(view, Array.from({ length: 45 }, (_, index) => chatFrame(`llega ${index}`, {
      messageUuid: `m-${index}`,
      at: at(20, 45) + index * 1_000,
    })))

    const log = await within(comments()).findByRole('log')
    expect(await within(log).findByText('llega 44')).toBeTruthy()
    expect(within(log).getAllByRole('listitem')).toHaveLength(40)
    // The five oldest are outside the window at the edge, exactly as they were before this unit.
    expect(within(log).queryByText('llega 0')).toBeNull()
  })

  // S22 (issue #104): a history that came from the record cannot be paged — `liveFeed:feed` answers
  // one page and names no cursor — so the rail says it cannot go further back instead of asking the
  // disk for a page of a live this machine does not hold.
  it('never pages a history that came from the record', async () => {
    // This machine has no transcript of this live: the record answers the page (S11) for the live
    // main is reading, which is what makes it this rail's history at all.
    const view = await openReading(readingFeed({ live: liveOf({ liveId: 'room-7' }), hasMore: true }))

    const log = await within(comments()).findByRole('log')
    expect(state.feedReads).toBe(1)
    layoutOf(log, 0, 1_000)

    fireEvent.scroll(log)
    await act(async () => {})
    fireEvent.scroll(log)
    await act(async () => {})

    // The one page the mount asked for, and not a single request after it.
    expect(state.transcriptCalls).toEqual([{ session: 's1' }])
    expect(within(log).getByText('hola!! hacen envío a Medellín?')).toBeTruthy()
  })
})
