// @vitest-environment node
/// <reference types="vite/client" />
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { convexTest } from 'convex-test'
import { makeFunctionReference } from 'convex/server'
import schema from './schema'
import type { Id } from './_generated/dataModel'

const modules = { ...import.meta.glob('./**/*.ts'), './_generated/schema.ts': () => import('./schema') }

// The producer is an action, so it has no `ctx.db`: everything below is read back through the
// tables the mutations wrote. The only seam to the outside is the global `WebSocket` and the
// deployment key, both stubbed here, so every case runs with no network and no real key (S7, S10).
//
// Whether an action scheduled a continuation is proved by running the scheduled function through
// `convex-test`'s scheduler and watching the socket open a second time, rather than by inspecting
// the schedule itself: the delay the mapping chooses is already covered by `classifyClose`.

const runSession = makeFunctionReference<
  'action',
  { shopId: Id<'shops'>; liveId: Id<'lives'>; channelHandle: string; windowSeconds?: number },
  null
>('liveProducer:runSession')

const fixture = JSON.parse(readFileSync(new URL('../fixtures/tiktools/session.json', import.meta.url), 'utf8'))
const framesOf = (type: string) => fixture.frames.filter((frame: any) => frame.event === type)
const payloadsOf = (type: string) => framesOf(type).map((frame: any) => frame.payload)
const handshake = payloadsOf('roomInfo')[0]

const KEY = 'tiktools-key-for-tests'
let savedKey: string | undefined
beforeEach(() => {
  savedKey = process.env.TIKTOOLS_API_KEY
  process.env.TIKTOOLS_API_KEY = KEY
  // Default: the room is still live, so a window continues unless a case says otherwise.
  installRoom('live')
})
afterEach(() => {
  if (savedKey === undefined) delete process.env.TIKTOOLS_API_KEY
  else process.env.TIKTOOLS_API_KEY = savedKey
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

// The socket seam. Every case hands in one script per connection, in the order the producer opens
// them: the frames to replay (as the wire sends them, a JSON string), then either a close with a
// chosen code or nothing at all — a socket that stays open until the producer closes it.
type SocketScript = { frames?: unknown[]; close?: { code: number; reason?: string } }

function installSocket(scripts: SocketScript[]) {
  const urls: string[] = []
  const sockets: FakeSocket[] = []

  class FakeSocket {
    private listeners: Record<string, ((event: any) => void)[]> = {}
    private closed = false
    private script: SocketScript

    constructor(url: string) {
      urls.push(url)
      // A connection with no script is a socket that never says anything: the window timer is the
      // only thing that can end it, which is exactly the case that has to schedule a continuation.
      this.script = scripts[urls.length - 1] ?? {}
      sockets.push(this)
      queueMicrotask(() => this.replay())
    }

    addEventListener(type: string, listener: (event: any) => void) {
      ;(this.listeners[type] ??= []).push(listener)
    }

    removeEventListener(type: string, listener: (event: any) => void) {
      this.listeners[type] = (this.listeners[type] ?? []).filter(known => known !== listener)
    }

    close() {
      if (this.closed) return
      this.closed = true
      this.emit('close', { code: 1000, reason: 'client closed the socket' })
    }

    private emit(type: string, event: unknown) {
      for (const listener of this.listeners[type] ?? []) listener(event)
    }

    private async replay() {
      for (const frame of this.script.frames ?? []) {
        if (this.closed) return
        this.emit('message', { data: JSON.stringify(frame) })
        await Promise.resolve()
      }
      if (this.closed || this.script.close === undefined) return
      this.emit('close', this.script.close)
    }
  }

  vi.stubGlobal('WebSocket', FakeSocket)
  return { urls, sockets }
}

// The producer asks the vendor whether the room is still on the air before it continues a window.
// Stubbed here for the same reason as the socket: a real `fetch` would make the suite depend on the
// network, and an unstubbed one would answer 401 with a test key and end every window early.
function installRoom(answer: 'live' | 'offline' | 'unreadable' = 'live', roomId = '7711752005601594113') {
  const calls: string[] = []
  vi.stubGlobal('fetch', async (url: string, init: { body?: string } = {}) => {
    calls.push(String(url))
    if (answer === 'unreadable') {
      return { ok: false, status: 500, json: async () => ({ status_code: -1 }) }
    }
    // The row answers about the handle that was asked, whatever it is: a stub that hardcoded one
    // would silently fail the lookup and look like an offline channel.
    const asked = JSON.parse(init.body ?? '{}').unique_ids?.[0] ?? 'handle'
    const body = {
      status_code: 0,
      data: [
        {
          unique_id: asked,
          alive_status: answer === 'live' ? 'live' : 'offline',
          room_id: roomId,
        },
      ],
    }
    return { ok: true, status: 200, json: async () => body }
  })
  return { calls }
}

const shopRow = {
  ownerId: 'https://fixture.clerk.accounts.dev|user_first',
  name: 'Tienda Uno',
  description: 'Ropa urbana',
  categorySlugs: ['ropa-y-accesorios'],
  paymentMethodSlugs: ['nequi'],
  paymentData: [{ slug: 'nequi', value: '3001234567' }],
  whatsapp: { dialCode: '+57', number: '3001234567' },
  wizardCompletedAt: 1,
  updatedAt: 1,
}

async function seeded() {
  const t = convexTest(schema, modules)
  const shopId = await t.run(async ctx => ctx.db.insert('shops', shopRow))
  const liveId = await t.run(async ctx =>
    ctx.db.insert('lives', {
      shopId,
      roomId: fixture.roomId,
      channelHandle: 'synthetic_user_1',
      status: 'connected' as const,
      startedAt: 1,
    }),
  )
  return { t, shopId, liveId }
}

type Test = ReturnType<typeof convexTest>

const argumentsOf = (shopId: Id<'shops'>, liveId: Id<'lives'>, windowSeconds?: number) => ({
  shopId,
  liveId,
  channelHandle: 'synthetic_user_1',
  ...(windowSeconds === undefined ? {} : { windowSeconds }),
})

const commentsOf = (t: Test) => t.run(async ctx => ctx.db.query('liveComments').collect())
const eventsOf = (t: Test, liveId: Id<'lives'>) =>
  t.run(async ctx =>
    (await ctx.db.query('liveEvents').collect())
      .filter(row => row.liveId === liveId)
      .sort((left, right) => left.sequence - right.sequence),
  )
const liveOf = (t: Test, liveId: Id<'lives'>) => t.run(async ctx => ctx.db.get(liveId))

describe('runSession — the real capture reaches the database', () => {
  it('writes every frame of the fixture as comments and type-tagged events', async () => {
    const { t, shopId, liveId } = await seeded()
    const { urls } = installSocket([{ frames: fixture.frames.map((frame: any) => frame.payload), close: { code: 1000 } }])

    await t.action(runSession, argumentsOf(shopId, liveId))

    // The vendor's documented URL (https://tik.tools/docs, read 2026-11-30): handle and key in the
    // query, in this order. The key lives in the deployment environment and nowhere else (S7).
    expect(urls).toEqual([`wss://api.tik.tools?uniqueId=synthetic_user_1&apiKey=${KEY}`])

    const comments = await commentsOf(t)
    expect(comments).toHaveLength(fixture.keptCounts.chat)
    expect(comments.map(row => row.comment)).toEqual(framesOf('chat').map((frame: any) => frame.payload.data.comment))
    expect(comments.every(row => row.direction === 'in')).toBe(true)
    expect(comments.every(row => row.liveId === liveId && row.shopId === shopId)).toBe(true)

    const events = await eventsOf(t, liveId)
    const expectedTypes = Object.keys(fixture.keptCounts).filter(
      type => type !== 'chat' && type !== 'roomInfo' && type !== 'ping',
    )
    expect([...new Set(events.map(row => row.type))].sort()).toEqual(expectedTypes.sort())
    expect(events.map(row => row.sequence)).toEqual(events.map((_row, index) => index + 1))

    const live = await liveOf(t, liveId)
    expect(live).toMatchObject({
      status: 'disconnected',
      endReason: 'NORMAL',
      stats: { comments: 26, gifts: 0, likes: 2, members: 2, shares: 2 },
    })
    expect(typeof live?.lastEventAt).toBe('number')
    // The producer's own shutdown is not a failure: nothing was lost, the window simply ended.
    expect(live).not.toHaveProperty('failure')

    // S7: nothing the producer wrote carries the key, not the comments, not the events, not the
    // transmission. The only place it appears is the URL the vendor requires it in.
    const stored = JSON.stringify({ comments, events, live })
    expect(stored).not.toContain(KEY)
  })
})

describe('runSession — a reconnect replays frames', () => {
  it('writes each replayed comment once and each event under its own sequence', async () => {
    const { t, shopId, liveId } = await seeded()
    const frames = fixture.frames.map((frame: any) => frame.payload)
    // The same capture twice, which is what a reconnect looks like from the socket's side.
    installSocket([{ frames: [...frames, ...frames], close: { code: 1000 } }])

    await t.action(runSession, argumentsOf(shopId, liveId))

    expect(await commentsOf(t)).toHaveLength(fixture.keptCounts.chat)
    expect((await liveOf(t, liveId))?.stats).toMatchObject({ comments: fixture.keptCounts.chat })
    // Events are not deduplicated: the sequence is their identity, so the replay is a second
    // reading of the same session at a later position, which is exactly what happened.
    const eventsPerPass =
      fixture.frames.length - fixture.keptCounts.chat - fixture.keptCounts.roomInfo - fixture.keptCounts.ping
    const events = await eventsOf(t, liveId)
    expect(events).toHaveLength(eventsPerPass * 2)
    expect(events.map(row => row.sequence)).toEqual(events.map((_row, index) => index + 1))
  })
})

describe('runSession — what the close meant (S5)', () => {
  it('marks the transmission offline when the channel has no live, and schedules nothing', async () => {
    vi.useFakeTimers()
    const { t, shopId, liveId } = await seeded()
    const { urls } = installSocket([{ frames: [handshake], close: { code: 4404 } }])

    await t.action(runSession, argumentsOf(shopId, liveId))

    const live = await liveOf(t, liveId)
    expect(live).toMatchObject({ status: 'offline', endReason: 'NOT_LIVE' })
    expect(typeof live?.endedAt).toBe('number')
    // "The channel is not live" is an answer, not a failure: no failure row, and no retry.
    expect(live).not.toHaveProperty('failure')

    vi.advanceTimersByTime(120_000)
    await t.finishInProgressScheduledFunctions()
    expect(urls).toHaveLength(1)
    expect(await commentsOf(t)).toHaveLength(0)
  })

  it('schedules a retry with the same transmission when the socket drops unexplained', async () => {
    vi.useFakeTimers()
    const { t, shopId, liveId } = await seeded()
    const { urls } = installSocket([
      { frames: [handshake], close: { code: 4006 } },
      { frames: [handshake], close: { code: 1000 } },
    ])

    await t.action(runSession, argumentsOf(shopId, liveId))

    // The cap is what stops the loop, so the first drop leaves the transmission visibly retrying.
    expect((await liveOf(t, liveId))?.status).toBe('reconnecting')
    expect(urls).toHaveLength(1)

    // The retry is a scheduled action: advancing the clock is what runs it, and running it is what
    // proves it was scheduled with this transmission rather than merely logged.
    vi.advanceTimersByTime(1_000)
    await t.finishInProgressScheduledFunctions()

    expect(urls).toHaveLength(2)
    expect(urls[1]).toBe(urls[0])
    expect((await liveOf(t, liveId))?.status).toBe('disconnected')
  })
})

describe('runSession — the window inside the runtime limit', () => {
  it('closes deliberately, flushes, and schedules the next window of the same transmission', async () => {
    const { t, shopId, liveId } = await seeded()
    const chats = payloadsOf('chat')
    const { urls } = installSocket([
      // A socket that says two comments and then never closes by itself: only the window ends it.
      { frames: [handshake, chats[0], chats[1]] },
      { frames: [handshake], close: { code: 4005 } },
    ])

    await t.action(runSession, argumentsOf(shopId, liveId, 0.05))

    // The window was closed on purpose: the reading is over for now, not broken, so it continues.
    expect((await liveOf(t, liveId))?.status).toBe('reconnecting')
    expect(await commentsOf(t)).toHaveLength(2)
    expect(urls).toHaveLength(1)

    await t.finishAllScheduledFunctions(() => {}, 20)

    expect(urls).toHaveLength(2)
    // The live finished while the second window watched: one transmission, two windows, one row.
    expect((await liveOf(t, liveId))?.status).toBe('ended')
    expect((await liveOf(t, liveId))?.endReason).toBe('STREAM_END')
    expect(await commentsOf(t)).toHaveLength(2)
  })
})

describe('runSession — the reading ends when the live ends', () => {
  it('ends the transmission when the vendor announces the end of the stream', async () => {
    const { t, shopId, liveId } = await seeded()
    const chats = payloadsOf('chat')
    const { urls } = installSocket([
      // The vendor announces the end before closing (v3.2); this socket never closes on its own, so
      // only the announcement can end the reading.
      { frames: [handshake, chats[0], { event: 'streamEnd', data: { uniqueId: 'balespi.import1', reason: 1 } }] },
    ])

    await t.action(runSession, argumentsOf(shopId, liveId, 5))

    const after = await liveOf(t, liveId)
    expect(after?.status).toBe('ended')
    expect(after?.endReason).toBe('STREAM_END')
    expect(urls).toHaveLength(1)
    expect(await commentsOf(t)).toHaveLength(1)
  })

  it('ends the transmission when the room is no longer on the air, instead of opening another window', async () => {
    const { t, shopId, liveId } = await seeded()
    const { urls } = installSocket([{ frames: [handshake] }])
    const room = installRoom('offline')

    await t.action(runSession, argumentsOf(shopId, liveId, 0.05))

    // The window expired, so the room was asked once — and the answer was that nothing is on air.
    expect(room.calls).toHaveLength(1)
    const after = await liveOf(t, liveId)
    expect(after?.status).toBe('ended')
    expect(after?.endReason).toBe('STREAM_END')

    await t.finishAllScheduledFunctions(() => {}, 20)
    expect(urls).toHaveLength(1)
  })
})

describe('runSession — a deployment that cannot read (S7)', () => {
  it('marks the transmission suspended-risk without opening a socket when the key is absent', async () => {
    delete process.env.TIKTOOLS_API_KEY
    const { t, shopId, liveId } = await seeded()
    const { urls } = installSocket([{ frames: [handshake], close: { code: 1000 } }])

    await t.action(runSession, argumentsOf(shopId, liveId))

    expect(urls).toHaveLength(0)
    const live = await liveOf(t, liveId)
    expect(live).toMatchObject({ status: 'suspended-risk', failure: { code: 'not-configured' } })
    expect(JSON.stringify(live)).not.toContain(KEY)
  })

  it('marks the transmission suspended-risk when the runtime has no WebSocket', async () => {
    const { t, shopId, liveId } = await seeded()
    vi.stubGlobal('WebSocket', undefined)

    await t.action(runSession, argumentsOf(shopId, liveId))

    const live = await liveOf(t, liveId)
    expect(live).toMatchObject({ status: 'suspended-risk', failure: { code: 'no-websocket' } })
  })
})