// @vitest-environment node
// T6a (issue #60): the renderer's half of the reading, proven without Electron, without a socket
// and without a deployment. The transport is a fake, `open`/`append`/`mintTicket` are recorders,
// and every assertion is about the order the bridge writes in — which is the whole point of the
// outbox: a batch is acknowledged only after it reached the database.
import { describe, expect, it, vi } from 'vitest'
import {
  createIngestBridge,
  type IngestEvent,
  type IngestStatus,
  type IngestTransport,
  type IngestWrite,
  type PendingBatch,
} from './ingest-bridge'

const NOW = 1_700_000_000_000
const TICKET = { uniqueId: 'mundokawaii', token: 'jwt-token', expiresAt: NOW + 300_000 }

/** A `chat` frame as the vendor sends it, already a JSON string like the outbox stores it. */
function chat(uuid: string, text: string): string {
  return JSON.stringify({
    event: 'chat',
    data: {
      messageUuid: uuid,
      comment: text,
      createTime: NOW,
      user: { id: '10', uniqueId: 'yuli', nickname: 'Yuli' },
    },
  })
}

/** A non-chat frame: it becomes an event, not a comment. */
function gift(id: string): string {
  return JSON.stringify({
    event: 'gift',
    data: { msgId: id, giftName: 'Rosa', user: { id: '20', uniqueId: 'rochi', nickname: 'Rochi' } },
  })
}

/**
 * An `imDelete` frame. This is **not** a captured fixture: no session so far produced a deletion, so
 * the frame is constructed from the documented shape — https://tik.tools/docs, read 2026-12-01:
 * `{ event: 'imDelete', data: { deletedMsgId } }`, where `deletedMsgId` is the message id of the
 * chat that was deleted and correlates with the comment's `messageUuid`. When the first real
 * deletion arrives it must be captured as a fixture and this constructed frame replaced.
 */
function deletion(deletedMsgId: unknown): string {
  return JSON.stringify({ event: 'imDelete', data: { type: 'imDelete', deletedMsgId, protoVersion: 3 } })
}

/**
 * The IPC contract as a recorder. Every call lands in `order`, so a test can prove what happened
 * before what instead of only counting calls.
 */
function fakeTransport() {
  const order: string[] = []
  const started: { uniqueId: string; token: string }[] = []
  const attached: { session: string; liveId: string }[] = []
  const stopped: string[] = []
  const acked: { session: string; through: number }[] = []
  let pending: PendingBatch[] = []
  let emit: ((event: IngestEvent) => void) | undefined
  let minted = 0

  const api: IngestTransport = {
    start: vi.fn(async (args: { uniqueId: string; token: string }) => {
      started.push(args)
      order.push('start')
      minted += 1
      return { session: `s${minted}` }
    }),
    attach: vi.fn(async (args: { session: string; liveId: string }) => {
      attached.push(args)
      order.push(`attach:${args.session}:${args.liveId}`)
    }),
    stop: vi.fn(async (args: { session: string }) => {
      stopped.push(args.session)
      order.push(`stop:${args.session}`)
    }),
    pending: vi.fn(async () => {
      order.push('pending')
      return pending
    }),
    ack: vi.fn(async (args: { session: string; through: number }) => {
      acked.push(args)
      order.push(`ack:${args.through}`)
    }),
    sessions: vi.fn(async () => []),
    onEvent: (listener: (event: IngestEvent) => void) => {
      emit = listener
      return () => {
        emit = undefined
      }
    },
  }

  return {
    api,
    order,
    started,
    attached,
    stopped,
    acked,
    setPending: (batches: PendingBatch[]) => {
      pending = batches
    },
  }
}

/** One bridge over a fake transport, with everything it touches recorded. */
function build(overrides: {
  transport?: ReturnType<typeof fakeTransport>
  append?: (args: IngestWrite) => Promise<unknown>
  finish?: (args: { liveId: string }) => Promise<unknown>
  withdraw?: (args: { liveId: string; deletedIds: string[] }) => Promise<unknown>
  mintTicket?: () => Promise<{ uniqueId: string; token: string; expiresAt: number }>
  open?: (args: { roomId: string }) => Promise<string>
} = {}) {
  const transport = overrides.transport ?? fakeTransport()
  const statuses: IngestStatus[] = []
  const appends: IngestWrite[] = []
  const rooms: string[] = []
  const finished: string[] = []
  const withdrawals: { liveId: string; deletedIds: string[] }[] = []
  let mints = 0

  const bridge = createIngestBridge({
    transport: transport.api,
    open: async ({ roomId }: { roomId: string }) => {
      rooms.push(roomId)
      return overrides.open === undefined ? 'live_1' : await overrides.open({ roomId })
    },
    append: async (args: IngestWrite) => {
      appends.push(args)
      transport.order.push(`append:${args.n}`)
      return overrides.append === undefined ? null : await overrides.append(args)
    },
    // Recorded before it answers, so a `finish` that throws is still counted as the one attempt.
    finish: async ({ liveId }: { liveId: string }) => {
      finished.push(liveId)
      transport.order.push(`finish:${liveId}`)
      return overrides.finish === undefined ? null : await overrides.finish({ liveId })
    },
    // The withdraw callable the panel wires to `liveIngest:withdraw` (R3.7, issue #69). Recorded
    // with its whole argument, so a test can prove the batch's deletions travel in one call.
    withdraw: async (args: { liveId: string; deletedIds: string[] }) => {
      withdrawals.push(args)
      transport.order.push(`withdraw:${args.liveId}:${args.deletedIds.join(',')}`)
      return overrides.withdraw === undefined ? null : await overrides.withdraw(args)
    },
    mintTicket: async () => {
      mints += 1
      return overrides.mintTicket === undefined ? TICKET : await overrides.mintTicket()
    },
    onStatus: (status: IngestStatus) => {
      statuses.push(status)
    },
    now: () => NOW,
  })

  return {
    bridge,
    transport,
    statuses,
    appends,
    rooms,
    finished,
    withdrawals,
    mints: () => mints,
    last: () => statuses[statuses.length - 1],
  }
}

const reading = (session: string, roomId = 'room-7'): IngestEvent => ({
  channel: 'status',
  session,
  state: 'reading',
  roomId,
  buffered: 0,
})

/** Main reporting that the vendor announced the end of the stream. */
const ended = (session: string): IngestEvent => ({
  channel: 'status',
  session,
  state: 'ended',
  reason: 'the vendor announced the end of the stream',
  buffered: 0,
})

const batch = (session: string, n: number, frames: string[]): IngestEvent => ({
  channel: 'batch',
  session,
  n,
  at: NOW,
  frames,
})

describe('ingest bridge — one batch, from frames to acknowledgement', () => {
  it('mints the ticket, opens the live once, then writes and acknowledges the batch', async () => {
    const { bridge, transport, statuses, appends, rooms } = build()

    await bridge.start()
    expect(transport.started).toEqual([{ uniqueId: TICKET.uniqueId, token: TICKET.token }])
    // S3: the token reaches the socket and nowhere else.
    expect(statuses.map(status => JSON.stringify(status)).join(' ')).not.toContain(TICKET.token)

    await bridge.handle(reading('s1'))
    await bridge.handle(batch('s1', 3, [chat('m1', 'hola'), gift('g1')]))

    expect(rooms).toEqual(['room-7'])
    expect(transport.attached).toEqual([{ session: 's1', liveId: 'live_1' }])
    expect(appends).toHaveLength(1)
    expect(appends[0]).toMatchObject({ liveId: 'live_1', n: 3 })
    // The frame becomes the two arrays `liveIngest:append` validates, with numeric times.
    expect(appends[0].comments).toHaveLength(1)
    expect(appends[0].comments[0]).toMatchObject({ messageUuid: 'm1', text: 'hola', sentAt: NOW, receivedAt: NOW })
    expect(appends[0].comments[0].user).toMatchObject({ handle: 'yuli', nickname: 'Yuli' })
    expect(appends[0].events).toHaveLength(1)
    expect(appends[0].events[0]).toMatchObject({ type: 'gift', eventAt: NOW, receivedAt: NOW })
    // The acknowledgement comes after the write, never before it.
    expect(transport.acked).toEqual([{ session: 's1', through: 3 }])
    expect(transport.order).toEqual(['start', 'attach:s1:live_1', 'pending', 'append:3', 'ack:3'])
  })

  it('reports a minting failure through the status instead of throwing it', async () => {
    const { bridge, transport, statuses } = build({
      mintTicket: async () => {
        throw new Error('la tienda no tiene canal')
      },
    })

    await expect(bridge.start()).resolves.toBeUndefined()

    expect(transport.started).toEqual([])
    expect(statuses[statuses.length - 1]).toEqual({ state: 'failed', reason: 'la tienda no tiene canal', buffered: 0 })
  })
})

describe('ingest bridge — a write that fails is never acknowledged', () => {
  it('leaves the batch unacknowledged and writes it on the next attempt', async () => {
    const transport = fakeTransport()
    let failing = true
    const { bridge, appends, statuses } = build({
      transport,
      append: async () => {
        if (failing) throw new Error('no se pudo escribir')
        return null
      },
    })

    await bridge.start()
    await bridge.handle(reading('s1'))
    await bridge.handle(batch('s1', 1, [chat('m1', 'hola')]))

    expect(appends).toHaveLength(1)
    expect(transport.acked).toEqual([])
    expect(statuses[statuses.length - 1]).toMatchObject({ state: 'failed', reason: 'no se pudo escribir' })

    // The outbox still holds the batch; the next flush writes it and only then acknowledges it.
    failing = false
    transport.setPending([{ n: 1, at: NOW, frames: [chat('m1', 'hola')] }])
    await bridge.flushPending('s1')

    expect(transport.acked).toEqual([{ session: 's1', through: 1 }])
    // Written twice at most: the retry from disk, or the held batch, never both.
    expect(appends.map(written => written.n)).toEqual([1, 1])
    expect(transport.order.filter(entry => entry === 'ack:1')).toEqual(['ack:1'])
  })
})

describe('ingest bridge — the live is over', () => {
  it('closes the transmission once and stops the session when main reports the end', async () => {
    const { bridge, transport, finished, statuses, appends } = build()

    await bridge.start()
    await bridge.handle(reading('s1'))
    await bridge.handle(batch('s1', 1, [chat('m1', 'hola')]))
    await bridge.handle(ended('s1'))

    // The transmission is told, after the last batch was written, and the socket is cut.
    expect(finished).toEqual(['live_1'])
    expect(transport.stopped).toEqual(['s1'])
    expect(transport.order).toEqual([
      'start',
      'attach:s1:live_1',
      'pending',
      'append:1',
      'ack:1',
      'finish:live_1',
      'stop:s1',
    ])
    // The panel keeps saying how the reading ended, even though the session is gone.
    expect(statuses[statuses.length - 1]).toMatchObject({ state: 'ended' })

    // Nothing the forgotten session says afterwards is written anywhere.
    await bridge.handle(batch('s1', 2, [chat('m2', 'tarde')]))
    expect(appends.map(written => written.n)).toEqual([1])
  })

  // A closing live is not a write to insist on: a `finish` that fails is reported once and the
  // session stops anyway. Retrying it would keep a session alive for a live that already ended.
  it('reports a finish that fails and stops anyway, without retrying it', async () => {
    const { bridge, transport, finished, statuses } = build({
      finish: async () => {
        throw new Error('no se pudo cerrar el live')
      },
    })

    await bridge.start()
    await bridge.handle(reading('s1'))
    await bridge.handle(ended('s1'))

    expect(finished).toEqual(['live_1'])
    expect(transport.stopped).toEqual(['s1'])
    expect(statuses[statuses.length - 1]).toMatchObject({ state: 'ended', reason: 'no se pudo cerrar el live' })

    // A second report of the same end has no session to act on: one attempt, ever.
    await bridge.handle(ended('s1'))
    expect(finished).toHaveLength(1)
    expect(transport.stopped).toHaveLength(1)
  })

  // A live that ended before the vendor named a room has no transmission to close: there is
  // nothing to say it ended, and inventing one would open a live just to close it.
  it('stops a session that ended before any transmission was attached', async () => {
    const { bridge, transport, finished, rooms } = build()

    await bridge.start()
    await bridge.handle(ended('s1'))

    expect(rooms).toEqual([])
    expect(finished).toEqual([])
    expect(transport.stopped).toEqual(['s1'])
  })
})

describe('ingest bridge — the live is attached before any batch is written', () => {
  it('holds a batch that arrives before the room is known and writes it after the attach, in order', async () => {
    const { bridge, transport, appends } = build()

    await bridge.start()
    // Batches arriving out of order, before the vendor named the room.
    await bridge.handle(batch('s1', 2, [chat('m2', 'segundo')]))
    await bridge.handle(batch('s1', 1, [chat('m1', 'primero')]))

    expect(appends).toEqual([])
    expect(transport.attached).toEqual([])

    await bridge.handle(reading('s1'))

    expect(transport.attached).toEqual([{ session: 's1', liveId: 'live_1' }])
    expect(appends.map(written => written.n)).toEqual([1, 2])
    expect(transport.order).toEqual(['start', 'attach:s1:live_1', 'pending', 'append:1', 'ack:1', 'append:2', 'ack:2'])
  })

  it('replays what the outbox holds before it accepts a new batch', async () => {
    const transport = fakeTransport()
    const { bridge, appends } = build({ transport })

    await bridge.start()
    // Out of order on purpose: the replay is the bridge's own ordering, not the transport's.
    transport.setPending([
      { n: 4, at: NOW, frames: [chat('m4', 'cuarto')] },
      { n: 3, at: NOW, frames: [chat('m3', 'tercero')] },
    ])

    const attached = bridge.handle(reading('s1'))
    // A live batch arrives while the replay is still in flight.
    const arriving = bridge.handle(batch('s1', 5, [chat('m5', 'quinto')]))
    await Promise.all([attached, arriving])

    expect(appends.map(written => written.n)).toEqual([3, 4, 5])
    expect(transport.acked.map(entry => entry.through)).toEqual([3, 4, 5])
  })
})

describe('ingest bridge — the session main hands back', () => {
  it('mints again and adopts the second session when main asks for a ticket', async () => {
    const { bridge, transport, appends, mints } = build()

    await bridge.start()
    await bridge.handle({ channel: 'ticket-needed', session: 's1' })

    expect(mints()).toBe(2)
    expect(transport.started).toEqual([
      { uniqueId: TICKET.uniqueId, token: TICKET.token },
      { uniqueId: TICKET.uniqueId, token: TICKET.token },
    ])

    // The adopted session is the one that opens the live and writes.
    await bridge.handle(reading('s2'))
    await bridge.handle(batch('s2', 1, [chat('m1', 'hola')]))

    expect(appends).toHaveLength(1)
    expect(transport.acked).toEqual([{ session: 's2', through: 1 }])

    // The session it replaced is forgotten: nothing it reports is written any more.
    await bridge.handle(batch('s1', 2, [chat('m2', 'vieja')]))
    expect(appends).toHaveLength(1)
  })

  it('stops the current session and acknowledges nothing else', async () => {
    const { bridge, transport, appends } = build()

    await bridge.start()
    await bridge.handle(reading('s1'))
    await bridge.handle(batch('s1', 1, [chat('m1', 'hola')]))
    expect(transport.acked).toEqual([{ session: 's1', through: 1 }])

    await bridge.stop()

    expect(transport.stopped).toEqual(['s1'])
    // Stopping is not an acknowledgement: what was not written stays in the outbox.
    expect(transport.acked).toEqual([{ session: 's1', through: 1 }])

    await bridge.handle(batch('s1', 2, [chat('m2', 'tarde')]))
    expect(appends.map(written => written.n)).toEqual([1])
  })

  // S1: one socket per live. A second start replaces the session it was reading with instead of
  // leaving two sockets pointed at the same transmission.
  it('stops the session a new start replaces', async () => {
    const { bridge, transport } = build()

    await bridge.start()
    await bridge.start()

    expect(transport.started).toHaveLength(2)
    expect(transport.stopped).toEqual(['s1'])
  })
})
describe('ingest bridge — the reading a remounted panel adopts', () => {
  // B4 (S2): main kept reading after the panel unmounted, and the batch it handed over is still
  // on disk waiting for an acknowledgement. Adoption replays that outbox, so the row is written
  // now and its `ack` is what unblocks the `deliver` main is stuck on.
  it('writes and acknowledges the pending batch of the session main kept reading', async () => {
    const transport = fakeTransport()
    transport.setPending([{ n: 1, at: NOW, frames: [chat('m1', 'hola')] }])
    const { bridge, appends } = build({ transport })

    await bridge.resume('s1', 'live_1')

    expect(appends).toHaveLength(1)
    expect(appends[0]).toMatchObject({ liveId: 'live_1', n: 1 })
    expect(transport.acked).toEqual([{ session: 's1', through: 1 }])
    // Adoption is not a start: the ticket is not minted again and the socket is the one main kept.
    expect(transport.started).toEqual([])
    expect(transport.order).toEqual(['pending', 'append:1', 'ack:1'])
  })

  // S2: the replay is the whole mechanism, and it does not need a batch event to run. This is the
  // road that unblocks main's `deliver`: adoption names the live, reads the outbox it already has and
  // writes each row in ordinal order, acknowledging through that row's own number — nothing else.
  it('replays and acknowledges the outbox with no batch event delivered', async () => {
    const transport = fakeTransport()
    transport.setPending([
      { n: 1, at: NOW, frames: [chat('m1', 'primero')] },
      { n: 2, at: NOW, frames: [chat('m2', 'segundo')] },
    ])
    const { bridge, appends } = build({ transport })

    await bridge.resume('s1', 'live_1')

    // Every pending row reached the live main named, in outbox order, each acknowledged in turn.
    expect(appends.map(written => written.n)).toEqual([1, 2])
    expect(appends.map(written => written.liveId)).toEqual(['live_1', 'live_1'])
    expect(transport.acked).toEqual([
      { session: 's1', through: 1 },
      { session: 's1', through: 2 },
    ])
    // And nothing else was written, minted, attached or asked for: no batch was delivered here.
    expect(appends).toHaveLength(2)
    expect(transport.started).toEqual([])
    expect(transport.attached).toEqual([])
    expect(transport.order).toEqual(['pending', 'append:1', 'ack:1', 'append:2', 'ack:2'])
  })

  // S4: opening a live still starts its own reading. A bridge that owns a session adopts nothing,
  // so a panel that already opened one never attaches itself to somebody else's reading.
  it('does nothing when the bridge already has a session of its own', async () => {
    const transport = fakeTransport()
    transport.setPending([{ n: 1, at: NOW, frames: [chat('m1', 'hola')] }])
    const { bridge, appends, statuses } = build({ transport })

    await bridge.start()
    const published = statuses.length
    await bridge.resume('s7', 'live_9')

    expect(appends).toEqual([])
    // Nothing was asked of the transport for the stranger: no pending read, no attach, no ticket.
    expect(transport.order).toEqual(['start'])
    // Not even the status moved: nothing about the reading this bridge owns was touched.
    expect(statuses).toHaveLength(published)
  })
})
describe('ingest bridge — a comment the platform withdrew', () => {
  // R3.7 (issue #69). The frame in these tests is constructed from the documented shape and is not
  // a capture (see `deletion` above). The order is the rule: the comments are stored and the batch
  // acknowledged first, and only then is the platform's withdrawal said to the server — a deletion
  // for a comment nobody stored has nothing to mark.
  it('says the withdrawal once, with the id the frame carried, after the batch is acknowledged', async () => {
    const { bridge, transport, withdrawals } = build()

    await bridge.start()
    await bridge.handle(reading('s1'))
    await bridge.handle(batch('s1', 1, [chat('m1', 'hola'), deletion('7648470148944628496')]))

    expect(withdrawals).toEqual([{ liveId: 'live_1', deletedIds: ['7648470148944628496'] }])
    expect(transport.order).toEqual([
      'start',
      'attach:s1:live_1',
      'pending',
      'append:1',
      'ack:1',
      'withdraw:live_1:7648470148944628496',
    ])
  })

  // The vendor's field is documented as one id; a build that carries several is the same fact said
  // in a list, and anything that is not an id says nothing at all.
  it('accepts a list of ids and ignores anything that is not an id', async () => {
    const { bridge, withdrawals } = build()

    await bridge.start()
    await bridge.handle(reading('s1'))
    await bridge.handle(batch('s1', 1, [deletion(['111', '222'])]))
    await bridge.handle(batch('s1', 2, [deletion(42), deletion({ id: '333' }), deletion('')]))

    expect(withdrawals).toEqual([{ liveId: 'live_1', deletedIds: ['111', '222'] }])
  })

  // The comments are already stored when the withdrawal is said, so a failing withdrawal is a
  // warning and not a lost batch: the ack stands and the reading goes on.
  it('acknowledges the batch anyway when the withdrawal throws, and reports it', async () => {
    const { bridge, transport, withdrawals, statuses, appends } = build({
      withdraw: async () => {
        throw new Error('no se pudo marcar')
      },
    })

    await bridge.start()
    await bridge.handle(reading('s1'))
    await bridge.handle(batch('s1', 1, [chat('m1', 'hola'), deletion('7648470148944628496')]))

    expect(withdrawals).toHaveLength(1)
    expect(appends).toHaveLength(1)
    // The batch is stored and acknowledged: the withdrawal that failed did not cost the comment.
    expect(transport.acked).toEqual([{ session: 's1', through: 1 }])
    // Said out loud through the status, and the reading is not marked as failed.
    expect(statuses[statuses.length - 1]).toMatchObject({ reason: 'no se pudo marcar' })
    expect(statuses[statuses.length - 1].state).not.toBe('failed')

    // The reading continues: the next batch is written normally.
    await bridge.handle(batch('s1', 2, [chat('m2', 'sigue')]))
    expect(appends.map(written => written.n)).toEqual([1, 2])
  })
})
