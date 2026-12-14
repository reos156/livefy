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
  type RailUpdate,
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
 * A `chat` frame that carries both ids, so the row's key is the wire id (`tiktokMsgId`) and the
 * withdrawal that names the comment names its `messageUuid`: the two ids a deletion has to bridge.
 */
function chatWithWireId(msgId: string, uuid: string, text: string): string {
  return JSON.stringify({
    event: 'chat',
    data: {
      msgId,
      messageUuid: uuid,
      comment: text,
      createTime: NOW,
      user: { id: '10', uniqueId: 'yuli', nickname: 'Yuli' },
    },
  })
}

/** A `like`: the vendor sends no message id, so its row is keyed by the composite key of S2. */
function like(count: number): string {
  return JSON.stringify({
    event: 'like',
    data: { likeCount: count, totalLikes: count, createTime: NOW, user: { id: '30', uniqueId: 'ana', nickname: 'Ana' } },
  })
}

/** A join (`member`): stored, and deliberately not one of the kinds the timeline draws (R3.6). */
function member(): string {
  return JSON.stringify({
    event: 'member',
    data: { createTime: NOW, user: { id: '40', uniqueId: 'nuevo', nickname: 'Nuevo' } },
  })
}

/** A gift the projection refuses: a gift row exists to say which gift, and this one names none. */
function giftWithoutName(): string {
  return JSON.stringify({
    event: 'gift',
    data: { msgId: 'g2', user: { id: '20', uniqueId: 'rochi', nickname: 'Rochi' } },
  })
}

/** The handshake: the one frame that names when the reading started. */
function handshake(roomId: string, connectedAt: string): string {
  return JSON.stringify({ event: 'roomInfo', roomId, uniqueId: 'mundokawaii', connectedAt })
}

const CONNECTED_AT = '2026-12-01T10:00:00.000Z'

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

describe('ingest bridge — the rows the rail draws', () => {
  // S1 + S2 + S5 (issue #104): a consumer subscribes, and every batch that is written is pushed to
  // it as the rows the rail draws. The key is the one the doc defines, and it is per row: a
  // comment is keyed by its own ids, a gift by its wire id, a like by the composite key it has
  // (it carries no message id).
  it('pushes one update per written batch, with every row and its key', async () => {
    const { bridge, transport } = build()
    const updates: RailUpdate[] = []
    bridge.subscribe(update => updates.push(update))

    await bridge.start()
    await bridge.handle(reading('s1'))
    await bridge.handle(batch('s1', 1, [chat('m1', 'hola'), gift('g1'), like(3)]))

    expect(transport.acked).toEqual([{ session: 's1', through: 1 }])
    expect(updates).toHaveLength(1)
    expect(updates[0].rows.map(row => row.key)).toEqual(['m1', 'g1', `like:${NOW}:30`])
    // The wrapper carries the projection untouched: the comment is built here, the two events come
    // from `projectEvent` with the row's own user (S1), never the payload's.
    expect(updates[0].rows[0].item).toMatchObject({ kind: 'comment', id: 'm1', at: NOW, text: 'hola' })
    expect(updates[0].rows[0].item.user).toMatchObject({ handle: 'yuli', nickname: 'Yuli' })
    expect(updates[0].rows[1].item).toMatchObject({ kind: 'gift', id: 'g1', at: NOW, giftName: 'Rosa', repeatCount: 1 })
    expect(updates[0].rows[1].item.user).toMatchObject({ handle: 'rochi' })
    expect(updates[0].rows[2].item).toMatchObject({ kind: 'like', at: NOW, likeCount: 3, totalLikes: 3 })
    expect(updates[0].withdrawn).toEqual([])
  })

  // S5: pushed, never polled — a second batch is a second push, and nothing is delivered between
  // them.
  it('pushes each batch as it is written and nothing in between', async () => {
    const { bridge } = build()
    const updates: RailUpdate[] = []
    bridge.subscribe(update => updates.push(update))

    await bridge.start()
    await bridge.handle(reading('s1'))
    expect(updates).toEqual([])

    await bridge.handle(batch('s1', 1, [chat('m1', 'primero')]))
    expect(updates).toHaveLength(1)
    await bridge.handle(batch('s1', 2, [chat('m2', 'segundo')]))
    expect(updates.map(update => update.rows.map(row => row.key))).toEqual([['m1'], ['m2']])
  })

  // S1: a type the projection does not draw produces no row — and a batch made only of those is
  // not a push about nothing.
  it('produces no row for a type the timeline does not draw', async () => {
    const { bridge } = build()
    const updates: RailUpdate[] = []
    bridge.subscribe(update => updates.push(update))

    await bridge.start()
    await bridge.handle(reading('s1'))
    await bridge.handle(batch('s1', 1, [member(), giftWithoutName()]))

    expect(updates).toEqual([])
  })

  // The order that matters is the outbox's, not the arrival's: a batch may reach the bridge while
  // the live is unnamed, and it is written (and drawn) after the one with the lower ordinal.
  it('emits rows in the order the batches are written, not the order they arrived', async () => {
    const { bridge } = build()
    const updates: RailUpdate[] = []
    bridge.subscribe(update => updates.push(update))

    await bridge.start()
    await bridge.handle(batch('s1', 2, [chat('m2', 'segundo')]))
    await bridge.handle(batch('s1', 1, [chat('m1', 'primero')]))
    await bridge.handle(reading('s1'))

    expect(updates.flatMap(update => update.rows.map(row => row.key))).toEqual(['m1', 'm2'])
  })

  // A batch can be written twice: the write landed but the ack did not, so the replay sends it
  // again. The row is one, because the key is the identity the rail merges by — and the comment is
  // counted once, so the published counter is the number of comments that exist, not the number of
  // writes that carried them.
  it('emits a batch once even when a replay writes it again', async () => {
    const transport = fakeTransport()
    const { bridge, appends, statuses } = build({ transport })
    const updates: RailUpdate[] = []
    bridge.subscribe(update => updates.push(update))
    const ack = transport.api.ack
    let failures = 1
    transport.api.ack = vi.fn(async (args: { session: string; through: number }) => {
      if (failures > 0) {
        failures -= 1
        throw new Error('no se pudo confirmar')
      }
      return ack(args)
    })

    await bridge.start()
    await bridge.handle(reading('s1'))
    await bridge.handle(batch('s1', 1, [chat('m1', 'hola')]))

    transport.setPending([{ n: 1, at: NOW, frames: [chat('m1', 'hola')] }])
    await bridge.flushPending('s1')

    expect(appends.map(written => written.n)).toEqual([1, 1])
    expect(updates.flatMap(update => update.rows.map(row => row.key))).toEqual(['m1'])
    expect(statuses[statuses.length - 1]).toMatchObject({ comments: 1 })
  })

  // S5: unsubscribing cuts the delivery for that consumer and only that one.
  it('stops delivering when a consumer unsubscribes', async () => {
    const { bridge } = build()
    const first: RailUpdate[] = []
    const second: RailUpdate[] = []
    const off = bridge.subscribe(update => first.push(update))
    bridge.subscribe(update => second.push(update))

    await bridge.start()
    await bridge.handle(reading('s1'))
    off()

    await bridge.handle(batch('s1', 1, [chat('m1', 'hola')]))

    expect(first).toEqual([])
    expect(second).toHaveLength(1)
  })

  // S6: the status contract the panel already consumes is the one it was, with the same keys and
  // the same values — the rows are a second channel, not a replacement. `state`, `roomId`,
  // `reason`, `buffered` and `sending` are still exactly what `onStatus` published.
  it('keeps the status it published before the rows existed', async () => {
    const { bridge, statuses } = build()

    await bridge.start()
    await bridge.handle(reading('s1'))
    await bridge.handle(batch('s1', 1, [chat('m1', 'hola')]))

    expect(statuses.filter(status => status.state !== 'connecting' && status.state !== 'reading')).toEqual([])
    // The panel's own keys and values, unchanged: the last publish of a written batch happens
    // before its outbox row is dropped, which is the `buffered: 1` it always reported.
    expect(statuses[statuses.length - 1]).toEqual({ comments: 1, state: 'reading', roomId: 'room-7', buffered: 1, session: 's1' })
  })
})

describe('ingest bridge — a comment the rail must hide', () => {
  // S3 (issue #104): the batch that carries `imDelete` is acknowledged and forgotten, the ids it
  // named are not. They stay in the session's set and are published with every later update, so a
  // row the rail already drew can be hidden.
  it('keeps a retracted comment hidden after its batch was acknowledged', async () => {
    const { bridge, transport } = build()
    const updates: RailUpdate[] = []
    bridge.subscribe(update => updates.push(update))

    await bridge.start()
    await bridge.handle(reading('s1'))
    await bridge.handle(batch('s1', 1, [chat('m1', 'hola')]))
    await bridge.handle(batch('s1', 2, [deletion('m1')]))
    await bridge.handle(batch('s1', 3, [chat('m2', 'después')]))

    expect(transport.acked.map(entry => entry.through)).toEqual([1, 2, 3])
    // The comment is drawn once, then the batch that names only the retraction says so, and the
    // next comment arrives with the withdrawal still in the set.
    expect(updates.map(update => update.rows.map(row => row.key))).toEqual([['m1'], [], ['m2']])
    expect(updates[1].withdrawn).toEqual(['m1'])
    expect(updates[2].withdrawn).toEqual(['m1'])
  })

  // The ids are not the same ids: the doc says `deletedMsgId` correlates with the comment's
  // `messageUuid`, while the row's key is its `tiktokMsgId` when it has one. The bridge knows the
  // row it drew, so the withdrawal hides that row and not a key nobody uses.
  it('hides the row a withdrawal names by the comment other id', async () => {
    const { bridge } = build()
    const updates: RailUpdate[] = []
    bridge.subscribe(update => updates.push(update))

    await bridge.start()
    await bridge.handle(reading('s1'))
    await bridge.handle(batch('s1', 1, [chatWithWireId('t1', 'm1', 'hola')]))
    await bridge.handle(batch('s1', 2, [deletion('m1')]))

    expect(updates[0].rows.map(row => row.key)).toEqual(['t1'])
    expect(updates[1].withdrawn).toContain('t1')
  })

  // A withdrawal can be written before the comment it names (a replay after a remount writes the
  // outbox in order, and the comment may have been the later batch). The row is born hidden.
  it('hides a comment whose withdrawal arrived before it', async () => {
    const { bridge } = build()
    const updates: RailUpdate[] = []
    bridge.subscribe(update => updates.push(update))

    await bridge.start()
    await bridge.handle(reading('s1'))
    await bridge.handle(batch('s1', 1, [deletion('m1')]))
    await bridge.handle(batch('s1', 2, [chatWithWireId('t1', 'm1', 'hola')]))

    expect(updates[1].rows.map(row => row.key)).toEqual(['t1'])
    expect(updates[1].withdrawn).toContain('t1')
  })
})

describe('ingest bridge — a reading the operator stopped', () => {
  // S7 (U1b, issue #104): a reading stopped on purpose is not a reading that never existed. The
  // ingestor is told it stopped — `stopped()` is a NORMAL close, nobody failed — and its facts are
  // published while the session is still the current one, before main is asked to cut the socket.
  // That is what lets a consumer tell «the operator stopped it» (`endReason: 'NORMAL'`) apart from
  // «there was never a reading» (no ending fact at all), without this side inventing a state.
  it('publishes the ending the ingestor recorded, before the session is released', async () => {
    const transport = fakeTransport()
    const { bridge, statuses } = build({ transport })

    await bridge.start()
    await bridge.handle(reading('s1'))
    await bridge.handle(batch('s1', 1, [handshake('room-7', CONNECTED_AT), chat('m1', 'hola')]))

    // What the panel had been told at the moment main is asked to cut the socket.
    let beforeRelease: IngestStatus | undefined
    const stop = transport.api.stop
    transport.api.stop = async (args: { session: string }) => {
      beforeRelease = statuses[statuses.length - 1]
      return await stop(args)
    }

    await bridge.stop()

    expect(beforeRelease).toMatchObject({
      state: 'idle',
      startedAt: CONNECTED_AT,
      endedAt: NOW,
      endReason: 'NORMAL',
      comments: 1,
    })
    // Nobody failed, so a stop carries no `failure`: the reason the reading ended is the close the
    // operator asked for, not an error of ours.
    expect(beforeRelease).not.toHaveProperty('failure')
    expect(transport.stopped).toEqual(['s1'])
    expect(statuses[statuses.length - 1]).toEqual(beforeRelease)
  })

  // The other side of the same distinction: a reading that started and was stopped without reading
  // a frame still names its end — it existed, so «stopped» is a fact about it — and its counter
  // says it counted nothing rather than staying silent.
  it('publishes the end of a reading that never read a frame', async () => {
    const { bridge, statuses } = build()

    await bridge.start()
    await bridge.stop()

    expect(statuses[statuses.length - 1]).toEqual({
      state: 'idle',
      buffered: 0,
      endedAt: NOW,
      endReason: 'NORMAL',
      comments: 0,
      session: 's1',
    })
  })

  // And a bridge that never read anything has no ending to report: a stop there publishes no time
  // and no reason. Absent, never invented.
  it('publishes no ending at all when there was no reading to stop', async () => {
    const { bridge, statuses, transport } = build()

    await bridge.stop()

    expect(transport.stopped).toEqual([])
    expect(statuses[statuses.length - 1]).toEqual({ state: 'idle', buffered: 0 })
  })

  // S6: the facts belong to the session that ended. The reading that starts next one publishes its
  // own, so a consumer never reads the previous live's end as this one's.
  it('does not carry the stopped facts into the reading that comes after', async () => {
    const { bridge, statuses } = build()

    await bridge.start()
    await bridge.handle(reading('s1'))
    await bridge.stop()
    expect(statuses[statuses.length - 1]).toMatchObject({ endReason: 'NORMAL' })

    await bridge.start()

    const fresh = statuses[statuses.length - 1]
    expect(fresh).toMatchObject({ state: 'connecting', comments: 0 })
    expect(fresh).not.toHaveProperty('startedAt')
    expect(fresh).not.toHaveProperty('endedAt')
    expect(fresh).not.toHaveProperty('endReason')
    expect(fresh).not.toHaveProperty('failure')
  })
})

describe('ingest bridge — the failure the ingestor recorded', () => {
  // S8 (U1b, issue #104): a close the vendor numbered is the one failure this side can publish
  // without building it. The number travels from the socket to the ingestor, which words it in its
  // own vocabulary (`classifyClose`: its reason, the code, when it happened, on which attempt), and
  // `factsOf` publishes that record exactly as it is. The bridge copies and completes nothing.
  it('publishes the failure the ingestor recorded for a vendor close code', async () => {
    const { bridge, statuses } = build()

    await bridge.start()
    await bridge.handle(reading('s1'))
    await bridge.handle({
      channel: 'status',
      session: 's1',
      state: 'failed',
      reason: 'socket closed (code 4403)',
      closeCode: 4403,
      buffered: 0,
    })

    const last = statuses[statuses.length - 1]
    // The reading is failed for the panel — its `state` vocabulary does not change — and the text
    // of the error stays where it was.
    expect(last).toMatchObject({ state: 'failed', reason: 'socket closed (code 4403)' })
    expect(last.failure).toEqual({ reason: 'NO_PERMISSION', code: 4403, at: NOW, attempts: 1 })
  })

  // The boundary that is real and not an omission: a close with no number of its own (1005/1006,
  // the client's own shutdown) names no code, so the ingestor records no failure and the status
  // carries none. The text main wrote stays in `reason`.
  it('publishes no failure for a close that named no code', async () => {
    const { bridge, statuses } = build()

    await bridge.start()
    await bridge.handle(reading('s1'))
    await bridge.handle({
      channel: 'status',
      session: 's1',
      state: 'failed',
      reason: 'socket closed (code 1006)',
      buffered: 0,
    })

    const last = statuses[statuses.length - 1]
    expect(last).toMatchObject({ state: 'failed', reason: 'socket closed (code 1006)' })
    expect(last).not.toHaveProperty('failure')
  })

  // A number that is not a number names no code either: an older or broken producer cannot make
  // this side invent a close.
  it('publishes no failure when the reported close code is not a number', async () => {
    const { bridge, statuses } = build()

    await bridge.start()
    await bridge.handle(reading('s1'))
    await bridge.handle({
      channel: 'status',
      session: 's1',
      state: 'failed',
      reason: 'socket closed',
      closeCode: Number.NaN,
      buffered: 0,
    })

    const last = statuses[statuses.length - 1]
    expect(last).toMatchObject({ state: 'failed', reason: 'socket closed' })
    expect(last).not.toHaveProperty('failure')
  })
})

describe('ingest bridge — the facts the ingestor knows', () => {
  // S4 (issue #104): the bridge publishes what it never asked for before, taken from the
  // ingestor's own `state()` and `stats()` — the start the handshake named and the comments it
  // counted. A fact the ingestor does not know is absent, never a zero or an empty string.
  it('publishes the start and the comment counter once the ingestor knows them', async () => {
    const { bridge, statuses } = build()

    await bridge.start()
    await bridge.handle(reading('s1'))

    const before = statuses[statuses.length - 1]
    expect(before).toMatchObject({ state: 'reading', comments: 0 })
    expect(before).not.toHaveProperty('startedAt')
    expect(before).not.toHaveProperty('endedAt')
    expect(before).not.toHaveProperty('endReason')
    expect(before).not.toHaveProperty('failure')

    await bridge.handle(batch('s1', 1, [handshake('room-7', CONNECTED_AT), chat('m1', 'hola')]))

    expect(statuses[statuses.length - 1]).toMatchObject({ startedAt: CONNECTED_AT, comments: 1 })
    expect(statuses[statuses.length - 1]).not.toHaveProperty('endedAt')
  })

  // The end is the ingestor's own reading too: the vendor announced it, so the session records
  // when and why, and the panel keeps that answer after the session is gone.
  it('publishes when and why the live ended, and never a failure nobody recorded', async () => {
    const { bridge, statuses } = build()

    await bridge.start()
    await bridge.handle(reading('s1'))
    await bridge.handle(batch('s1', 1, [handshake('room-7', CONNECTED_AT), chat('m1', 'hola')]))
    await bridge.handle(ended('s1'))

    const last = statuses[statuses.length - 1]
    expect(last).toMatchObject({ state: 'ended', startedAt: CONNECTED_AT, endedAt: NOW, endReason: 'STREAM_END', comments: 1 })
    expect(last).not.toHaveProperty('failure')
  })

  // A session that never read a handshake never named a start: the status says nothing about it
  // rather than saying `0`, and a bridge with no session of its own publishes none of the facts.
  it('invents no fact for a reading that never named one', async () => {
    const { bridge, statuses } = build()

    await bridge.start()
    expect(statuses[statuses.length - 1]).toEqual({ state: 'connecting', buffered: 0, comments: 0, session: 's1' })

    const failed = build({
      mintTicket: async () => {
        throw new Error('la tienda no tiene canal')
      },
    })
    await failed.bridge.start()
    expect(failed.statuses[failed.statuses.length - 1]).toEqual({
      state: 'failed',
      reason: 'la tienda no tiene canal',
      buffered: 0,
    })
  })
})
