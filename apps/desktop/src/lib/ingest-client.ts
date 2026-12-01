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
} from './ingest-bridge'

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

/** What the power control drives, and what a surface may paint about the reading. */
export type LiveIngest = {
  start: () => Promise<void>
  stop: () => Promise<void>
  status: IngestStatus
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
      open: async ({ roomId }) => await latest.current.openLive({ roomId }),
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

  return { start, stop, status }
}