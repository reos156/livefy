// T6b (issue #60): the React wiring of the ingest bridge. One bridge per panel, built from the
// three server functions the renderer may call, subscribed to the main process for as long as the
// panel lives.
//
// The bridge itself is pure (`./ingest-bridge`); this file only decides where its answers come
// from. Two facts shape it:
//   - convex hands back a new callable on every render, so the bridge is built once and reads the
//     current callables through a ref. Rebuilding it would forget the sessions it opened, mint a
//     second ticket and subscribe a second listener.
//   - `window.livefyIngest` exists only in the Electron shell. Without it — a browser build, an
//     older main process — there is nothing to read with, and the status says `unsupported` instead
//     of pretending a reading started.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { makeFunctionReference } from 'convex/server'
import { useAction, useMutation } from 'convex/react'
import {
  createIngestBridge,
  type IngestBridge,
  type IngestStatus,
  type IngestTicket,
  type IngestWrite,
  type RailUpdate,
} from './ingest-bridge'
import { liveStartRefusal } from './product-api'

// The three server functions, named as the deployment defines them. None of them takes a shop: the
// shop travels from the authenticated identity on the server, which is what keeps a renderer from
// naming somebody else's shop (S7).
//
// They live here and not in `live-feed.ts` because the rail reads that module and knows nothing
// about writing; a name added there would be reachable from a surface that must never append.
const ingestFunctions = {
  mintTicket: makeFunctionReference<'action', Record<string, never>, IngestTicket>('lives:mintTicket'),
  open: makeFunctionReference<'mutation', { roomId: string }, string>('liveIngest:open'),
  append: makeFunctionReference<'mutation', IngestWrite, unknown>('liveIngest:append'),
  finish: makeFunctionReference<'mutation', { liveId: string }, unknown>('liveIngest:finish'),
  withdraw: makeFunctionReference<'mutation', { liveId: string; deletedIds: string[] }, unknown>('liveIngest:withdraw'),
}

/** The readings main is actually reading with (S7, T4). `null` is «unknown», never «none». */
export type IngestReaders = { session: string; liveId: string | null; mine: boolean }[]

/** What the power control drives, and what a surface may paint about the reading. */
export type LiveIngest = {
  start: () => Promise<void>
  stop: () => Promise<void>
  /**
   * S2 (B4): adopt the reading main kept for this window after a remount — write what its outbox
   * holds and acknowledge it, which is what unblocks the `deliver` main is stopped on. The hook
   * exposes it and does not decide when: whether a live is happening is the feed's answer, so the
   * surface that can see both asks (`LiveComments`, `live.tsx`, S7).
   */
  resume: (session: string, liveId: string | null) => Promise<void>
  status: IngestStatus
  /**
   * The readings main is reading with right now, or `null` when this renderer cannot tell: no
   * shell, a main process older than this build, or a call that failed. `null` is «unknown» and
   * never «nobody is reading»: a caller that heals on an unknown answer would close somebody
   * else's live from a browser tab. This is the only honest answer to «is somebody reading?» — the
   * hook starts at `idle` on every mount, and `sessions()` reports the pending outbox instead (S7).
   */
  readers: () => Promise<IngestReaders | null>
  /**
   * S5/S15 (issue #104): the rail's channel. Every batch the bridge writes while the panel is open
   * is pushed to the listener as the rows it added, with the retractions published so far; the
   * returned function stops that delivery and nothing else. Nothing is buffered for a listener that
   * arrives late — the rail builds its history from its own page — so a mount that subscribes is a
   * mount that draws from now on.
   */
  subscribe: (listener: (update: RailUpdate) => void) => () => void
}

/** No main process, no reading: the one state this side of the bridge can state on its own. */
const UNSUPPORTED: IngestStatus = { state: 'unsupported', buffered: 0 }
const IDLE: IngestStatus = { state: 'idle', buffered: 0 }

export function useLiveIngest(): LiveIngest {
  const mintTicket = useAction(ingestFunctions.mintTicket)
  const openLive = useMutation(ingestFunctions.open)
  const appendBatch = useMutation(ingestFunctions.append)
  const finishTransmission = useMutation(ingestFunctions.finish)
  const withdrawComments = useMutation(ingestFunctions.withdraw)

  // The current callables, read by the bridge when it needs them, so its identity never has to
  // change just because convex re-rendered.
  const latest = useRef({ mintTicket, openLive, appendBatch, finishTransmission, withdrawComments })
  latest.current = { mintTicket, openLive, appendBatch, finishTransmission, withdrawComments }

  const transport = typeof window === 'undefined' ? undefined : window.livefyIngest
  const [status, setStatus] = useState<IngestStatus>(transport === undefined ? UNSUPPORTED : IDLE)

  const bridge = useMemo<IngestBridge | null>(() => {
    if (transport === undefined) return null
    return createIngestBridge({
      transport,
      // G1 (issue #84), S3: the server refuses the birth of a live whose list is empty, and the
      // sentence that refusal is told with is the renderer's (`LIVE_WITHOUT_PRODUCTS`), never the
      // deployment's message. Only that one code is mapped: every other cause is rethrown as it
      // arrived, so a missing channel or an unreachable deployment reads exactly as it did.
      open: async ({ roomId }) => {
        try {
          return await latest.current.openLive({ roomId })
        } catch (cause) {
          const refusal = liveStartRefusal(cause)
          if (refusal === null) throw cause
          throw new Error(refusal)
        }
      },
      // Whatever the writer answers is the bridge's business only; the ack is what matters.
      append: async args => await latest.current.appendBatch(args),
      // The vendor announced the end: the transmission is marked, which is what the rail reads to
      // say «el live terminó» instead of leaving the last state on screen.
      finish: async args => await latest.current.finishTransmission(args),
      // A comment the platform withdrew stops being shown: the row stays, marked.
      withdraw: async args => await latest.current.withdrawComments(args),
      mintTicket: async () => await latest.current.mintTicket({}),
      onStatus: setStatus,
    })
    // Built once per panel: the transport is the shell's object and the ref above is stable.
  }, [transport])

  // The answer to «who is reading now» has two consumers at a mount — the rail's heal and the
  // adoption it asks for (`live.tsx`, S2) — and one call answers both. Sharing the call in flight is
  // not an optimisation: two answers to the same question could disagree, and a panel could adopt a
  // reading while the heal was closing that same transmission from the other reply.
  const asking = useRef<Promise<IngestReaders | null> | null>(null)
  const readers = useCallback(async (): Promise<IngestReaders | null> => {
    if (asking.current !== null) return await asking.current
    const shell = transport
    const ask = shell?.readers
    // No shell, or a preload older than this renderer: the answer is unknown, not empty. An empty
    // answer licenses closing a transmission, and guessing it here would close the shop's live from
    // a browser tab that cannot see main at all (S7).
    if (shell === undefined || typeof ask !== 'function') return null
    const call = (async (): Promise<IngestReaders | null> => {
      try {
        const answer = await ask.call(shell)
        return Array.isArray(answer) ? answer : null
      } catch {
        // A call that failed is unknown too: nothing here may throw, and nothing may pretend to
        // know.
        return null
      }
    })()
    asking.current = call
    try {
      return await call
    } finally {
      // Cleared once it answered: a later question is a new one, about a reading that may have moved.
      if (asking.current === call) asking.current = null
    }
  }, [transport])

  // The panel's lifetime is the subscription's lifetime. The listener is handed every batch, every
  // state change and every request for a new ticket, and the bridge decides what to do with each.
  useEffect(() => {
    if (bridge === null || transport === undefined) return
    return transport.onEvent(event => {
      void bridge.handle(event)
    })
  }, [bridge, transport])

  const start = useCallback(async () => {
    if (bridge === null) return
    await bridge.start()
  }, [bridge])

  const stop = useCallback(async () => {
    if (bridge === null) return
    await bridge.stop()
  }, [bridge])

  // S2 (B4): the adoption itself, with no opinion about when it is due. The trigger lives where the
  // feed can be read (S7): this hook cannot tell a live that is happening from one that is over, and
  // guessing it here is what would make a stale feed stop the reading the operator just opened.
  const resume = useCallback(async (session: string, liveId: string | null) => {
    if (bridge === null) return
    await bridge.resume(session, liveId)
  }, [bridge])

  // S15 (issue #104): the panel's lifetime is the subscription's lifetime. A build with no bridge
  // (the browser preview) has nothing to receive, and answering an unsubscribe function instead of
  // `undefined` is what keeps the rail's effect free of a second case.
  const subscribe = useCallback((listener: (update: RailUpdate) => void): (() => void) => {
    if (bridge === null) return () => {}
    return bridge.subscribe(listener)
  }, [bridge])

  return { start, stop, resume, status, readers, subscribe }
}