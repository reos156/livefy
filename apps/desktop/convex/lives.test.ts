// @vitest-environment node
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { convexTest } from 'convex-test'
import { makeFunctionReference } from 'convex/server'
import schema from './schema'

const modules = { ...import.meta.glob('./**/*.ts'), './_generated/schema.ts': () => import('./schema') }

// T9 (issue #49): the panel asks whether the shop's account is broadcasting before it mounts the
// viewer. The action takes no arguments — the caller, the shop and the channel all come from the
// authenticated identity and the stored shop (S1, S7) — so the reference is declared here, because
// `_generated/api.d.ts` only gains `lives` on a codegen/deploy run and this change must not deploy.
type StatusView =
  | { state: 'live' }
  | { state: 'offline' }
  | { state: 'unknown'; reason: 'not-configured' | 'unauthorized' | 'failed' }

const checkStatus = makeFunctionReference<'action', Record<string, never>, StatusView>('lives:checkStatus')

// T2 (issue #58): the rail's failure state carries a «Reintentar» button, and this is the mutation
// behind it. It takes no arguments either: the transmission to retry is the authenticated shop's.
const restartReading = makeFunctionReference<'mutation', Record<string, never>, null>('lives:restartReading')
const stopReading = makeFunctionReference<'mutation', Record<string, never>, { stopped: boolean }>('lives:stopReading')

// The amendment to issue #58: the reading starts from the live the panel opens, never from a handle
// typed outside the app. This action takes no arguments either — the shop, its channel and the room
// all come from the authenticated identity and the vendor's answer.
const startReading = makeFunctionReference<
  'action',
  Record<string, never>,
  { started: boolean; reason?: string }
>('lives:startReading')

const ISSUER = 'https://fixture.clerk.accounts.dev'
const operator = (subject: string) => ({ issuer: ISSUER, subject, tokenIdentifier: `${ISSUER}|${subject}` })
const first = operator('user_first')
const second = operator('user_second')

const KEY = 'tiktools-key'
// The deployment's key. It is set per test and restored afterwards, so a case that removes it
// cannot leak a configured deployment into the next one.
let savedKey: string | undefined
beforeEach(() => {
  savedKey = process.env.TIKTOOLS_API_KEY
  process.env.TIKTOOLS_API_KEY = KEY
})
afterEach(() => {
  if (savedKey === undefined) delete process.env.TIKTOOLS_API_KEY
  else process.env.TIKTOOLS_API_KEY = savedKey
  vi.unstubAllGlobals()
})

// The network seam: the action reaches TikTools through `globalThis.fetch`, so a stubbed fetch
// answers every case below without leaving the process.
type Reply = { status?: number; body?: unknown } | { down: true }
type Call = { url: string; method: string | undefined; headers: Record<string, string>; body: string }

function serve(reply: Reply): Call[] {
  const calls: Call[] = []
  vi.stubGlobal('fetch', async (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => {
    calls.push({ url, method: init?.method, headers: init?.headers ?? {}, body: init?.body ?? '' })
    if ('down' in reply) throw new Error('transport down')
    const status = reply.status ?? 200
    return { ok: status >= 200 && status < 300, status, json: async () => reply.body ?? {} }
  })
  return calls
}

// The vendor's documented answer shape (https://tik.tools/docs, read 2026-11-29). `roomId` is the
// field this file's reading actions need and `checkStatus` ignores, so it is optional here.
const answer = (aliveStatus: string, uniqueId = 'balespi.import1', roomId?: string) => ({
  status_code: 0,
  data: [
    { unique_id: uniqueId, alive_status: aliveStatus, ...(roomId === undefined ? {} : { room_id: roomId }) },
  ],
})

const shopRow = (ownerId: string, handle?: string) => ({
  ownerId,
  name: 'Tienda Uno',
  description: 'Ropa urbana',
  categorySlugs: ['ropa-y-accesorios'],
  paymentMethodSlugs: ['nequi'],
  paymentData: [{ slug: 'nequi', value: '3001234567' }],
  whatsapp: { dialCode: '+57', number: '3001234567' },
  ...(handle === undefined ? {} : { tiktokBotHandle: handle }),
  wizardCompletedAt: 1,
  updatedAt: 1,
})

async function seeded(row: ReturnType<typeof shopRow>) {
  const t = convexTest(schema, modules)
  const shopId = await t.run(async ctx => ctx.db.insert('shops', row))
  return { t, shopId }
}

type Test = ReturnType<typeof convexTest>

// The code the screen paints: a refusal is a rejection with a payload, never a silent answer.
async function rejection(run: () => Promise<unknown>) {
  try {
    await run()
  } catch (error) {
    return (error as { data?: unknown }).data
  }
  throw new Error('the backend accepted a call it had to refuse')
}

describe('lives.checkStatus — the caller is derived from the token', () => {
  it('rejects an anonymous caller without asking the vendor', async () => {
    const t = convexTest(schema, modules)
    const calls = serve({ body: answer('live') })

    await expect(t.action(checkStatus, {})).rejects.toThrow('Unauthorized')
    expect(calls).toHaveLength(0)
  })

  it('answers shop-not-found for a caller whose own shop does not exist', async () => {
    const { t } = await seeded(shopRow(second.tokenIdentifier, 'balespi.import1'))
    const calls = serve({ body: answer('live') })

    expect(await rejection(() => t.withIdentity(first).action(checkStatus, {}))).toEqual({ code: 'shop-not-found' })
    // The refusal is decided before any network call: nothing was asked of TikTools.
    expect(calls).toHaveLength(0)
  })

  it('answers shop-channel-missing for a shop that declares no channel, without asking', async () => {
    const { t } = await seeded(shopRow(first.tokenIdentifier))
    const calls = serve({ body: answer('live') })

    expect(await rejection(() => t.withIdentity(first).action(checkStatus, {}))).toEqual({
      code: 'shop-channel-missing',
    })
    expect(calls).toHaveLength(0)
  })
})

describe('lives.checkStatus — the answer the panel opens the viewer with', () => {
  it('passes a confident live through', async () => {
    const { t } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))
    serve({ body: answer('live') })

    expect(await t.withIdentity(first).action(checkStatus, {})).toEqual({ state: 'live' })
  })

  it('passes a confident offline through', async () => {
    const { t } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))
    serve({ body: answer('offline') })

    expect(await t.withIdentity(first).action(checkStatus, {})).toEqual({ state: 'offline' })
  })

  it('answers unknown/failed for a row the vendor could not check', async () => {
    const { t } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))
    serve({ body: answer('unknown') })

    expect(await t.withIdentity(first).action(checkStatus, {})).toEqual({ state: 'unknown', reason: 'failed' })
  })

  it('answers unknown/unauthorized when the key is rejected', async () => {
    const { t } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))
    serve({ body: { status_code: -1, error: 'Invalid API key' } })

    expect(await t.withIdentity(first).action(checkStatus, {})).toEqual({ state: 'unknown', reason: 'unauthorized' })
  })

  it('answers not-configured when the deployment has no key, without a request', async () => {
    const { t } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))
    delete process.env.TIKTOOLS_API_KEY
    const calls = serve({ body: answer('live') })

    expect(await t.withIdentity(first).action(checkStatus, {})).toEqual({ state: 'unknown', reason: 'not-configured' })
    expect(calls).toHaveLength(0)
  })
})

describe('lives.restartReading — the refusals are the ones checkStatus already makes', () => {
  it('rejects an anonymous caller', async () => {
    const { t } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))

    await expect(t.mutation(restartReading, {})).rejects.toThrow('Unauthorized')
  })

  it('answers shop-not-found for a caller whose own shop does not exist', async () => {
    const { t } = await seeded(shopRow(second.tokenIdentifier, 'balespi.import1'))

    expect(await rejection(() => t.withIdentity(first).mutation(restartReading, {}))).toEqual({ code: 'shop-not-found' })
  })

  it('answers shop-channel-missing for a shop that declares no channel', async () => {
    const { t } = await seeded(shopRow(first.tokenIdentifier))

    expect(await rejection(() => t.withIdentity(first).mutation(restartReading, {}))).toEqual({
      code: 'shop-channel-missing',
    })
  })

  it('answers no-transmission for a shop that never had one, and invents none', async () => {
    const { t, shopId } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))

    expect(await rejection(() => t.withIdentity(first).mutation(restartReading, {}))).toEqual({
      code: 'no-transmission',
    })
    // There is nothing to retry and no room to retry it in. `convex-test` does not expose the
    // scheduler queue, so the absence of a scheduled window is asserted through its only observable
    // effect: no transmission was created for the refusal.
    expect(await t.run(async ctx => ctx.db.query('lives').collect())).toHaveLength(0)
    expect(await t.run(async ctx => ctx.db.get(shopId))).not.toBeNull()
  })
})

describe('lives.restartReading — the transmission that failed is read again', () => {
  it('answers null and puts the failed transmission back to reconnecting', async () => {
    const { t, shopId } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))
    const liveId = await t.run(async ctx =>
      ctx.db.insert('lives', {
        shopId,
        roomId: 'room-1',
        channelHandle: 'balespi.import1',
        status: 'suspended-risk' as const,
        startedAt: 1_000,
        endedAt: 1_500,
        endReason: 'plan-gate',
        failure: { code: 'plan-gate', meaning: 'the plan does not include reading', at: 1_400 },
        stats: { comments: 3, gifts: 0, likes: 0, members: 0, shares: 0 },
      }),
    )

    expect(await t.withIdentity(first).mutation(restartReading, {})).toBeNull()

    const reopened = await t.run(async ctx => ctx.db.get(liveId))
    // `reconnecting` is the state a reading being attempted is in: claiming `connected` before the
    // socket says anything would paint a reading that is not happening.
    expect(reopened?.status).toBe('reconnecting')
    expect(reopened?.failure).toBeUndefined()
    expect(reopened?.endedAt).toBeUndefined()
    expect(reopened?.endReason).toBeUndefined()
    // What the transmission recorded survives: this is the same live read again, not a new one.
    expect(reopened?.roomId).toBe('room-1')
    expect(reopened?.startedAt).toBe(1_000)
    expect(reopened?.stats?.comments).toBe(3)
    // The scheduled window is not asserted here: `convex-test` does not expose the scheduler queue,
    // and draining it would run the node action against the vendor's real socket. The write above is
    // the observable half of the retry.
  })
})

describe('lives.checkStatus — the channel asked about is the shop’s', () => {
  it('asks about the handle the shop stores, with the deployment key in the header', async () => {
    const { t } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))
    const calls = serve({ body: answer('live') })

    await t.withIdentity(first).action(checkStatus, {})

    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe('https://api.tik.tools/webcast/bulk_live_check')
    expect(calls[0].method).toBe('POST')
    expect(calls[0].headers['x-api-key']).toBe(KEY)
    expect(JSON.parse(calls[0].body)).toEqual({ unique_ids: ['balespi.import1'] })
  })

  // S1/S7: no argument names a handle, so a client has nothing to send and the channel can never
  // be derived from the operator's session or pointed at another shop.
  it('accepts no handle from the caller', async () => {
    const { t } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))
    const calls = serve({ body: answer('live') })

    // The validator has no such argument: the extra field is rejected before the handler runs.
    const withHandle = { handle: 'otra.cuenta' } as unknown as Record<string, never>
    await expect(t.withIdentity(first).action(checkStatus, withHandle)).rejects.toThrow()
    expect(calls).toHaveLength(0)
  })

  it('gives every owner its own channel', async () => {
    const t: Test = convexTest(schema, modules)
    await t.run(async ctx => ctx.db.insert('shops', shopRow(first.tokenIdentifier, 'balespi.import1')))
    await t.run(async ctx => ctx.db.insert('shops', shopRow(second.tokenIdentifier, 'otra.cuenta')))
    const bodies: unknown[] = []
    vi.stubGlobal('fetch', async (_url: string, init?: { body?: string }) => {
      bodies.push(JSON.parse(init?.body ?? '{}'))
      return { ok: true, status: 200, json: async () => answer('live') }
    })

    await t.withIdentity(first).action(checkStatus, {})
    await t.withIdentity(second).action(checkStatus, {})

    expect(bodies).toEqual([{ unique_ids: ['balespi.import1'] }, { unique_ids: ['otra.cuenta'] }])
  })

  // The key is a deployment secret: the action's answer is the closed state and nothing else, so
  // it never crosses to the renderer.
  it('returns the state alone, never the key or the vendor’s raw answer', async () => {
    const { t } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))
    serve({ body: answer('live') })

    const result = await t.withIdentity(first).action(checkStatus, {})

    expect(Object.keys(result)).toEqual(['state'])
    expect(JSON.stringify(result)).not.toContain(KEY)
  })
})
// The defect this action closes: the rail showed comments from a channel nobody was watching,
// because the reading was started by a command whose handle was chosen outside the app. Here the
// channel is the shop's own stored handle, the room is the vendor's answer for that handle, and
// nothing starts when the vendor does not say the channel is on air.
describe('lives.startReading — the reading follows the shop’s own live', () => {
  const ROOM = '7665123456789012345'

  it('rejects an anonymous caller without asking the vendor', async () => {
    const t = convexTest(schema, modules)
    const calls = serve({ body: answer('live', 'balespi.import1', ROOM) })

    await expect(t.action(startReading, {})).rejects.toThrow('Unauthorized')
    expect(calls).toHaveLength(0)
  })

  it('answers shop-not-found for a caller whose own shop does not exist, without asking', async () => {
    const { t } = await seeded(shopRow(second.tokenIdentifier, 'balespi.import1'))
    const calls = serve({ body: answer('live', 'balespi.import1', ROOM) })

    expect(await rejection(() => t.withIdentity(first).action(startReading, {}))).toEqual({ code: 'shop-not-found' })
    expect(calls).toHaveLength(0)
  })

  it('answers shop-channel-missing for a shop that declares no channel, without asking', async () => {
    const { t } = await seeded(shopRow(first.tokenIdentifier))
    const calls = serve({ body: answer('live', 'balespi.import1', ROOM) })

    expect(await rejection(() => t.withIdentity(first).action(startReading, {}))).toEqual({
      code: 'shop-channel-missing',
    })
    expect(calls).toHaveLength(0)
  })

  // The regression this guard was born with: `isReading` answers true for anything but
  // `disconnected`, so asking it here made a finished live block every future one — the shop would
  // read one live and then never again. A transmission that is over is not a reading in flight.
  it('does not let a finished transmission block the next live', async () => {
    const { t, shopId } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))
    await t.run(async ctx =>
      ctx.db.insert('lives', {
        shopId,
        roomId: ROOM,
        channelHandle: 'balespi.import1',
        status: 'ended' as const,
        startedAt: 1_000,
        endedAt: 2_000,
        endReason: 'STREAM_END',
      }),
    )
    serve({ body: answer('live', 'balespi.import1', ROOM) })

    expect(await t.withIdentity(first).action(startReading, {})).toEqual({ started: true })
  })

  // The bug this guard had: it compared only the status, so a transmission of a previous live that
  // was still marked `connected` answered «already reading» for every future one. The rail then
  // showed an old channel's comments while the viewer played another. A different room is a
  // different live, whatever the status says.
  it('replaces a stale transmission of another room instead of calling it already reading', async () => {
    const { t, shopId } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))
    const staleId = await t.run(async ctx =>
      ctx.db.insert('lives', {
        shopId,
        roomId: '7700000000000000000',
        channelHandle: 'otro.canal',
        status: 'connected' as const,
        startedAt: 1_000,
      }),
    )
    const calls = serve({ body: answer('live', 'balespi.import1', ROOM) })

    expect(await t.withIdentity(first).action(startReading, {})).toEqual({ started: true })
    expect(calls.length).toBeGreaterThan(0)

    const lives = await t.run(async ctx => ctx.db.query('lives').collect())
    const stale = lives.find(row => row._id === staleId)
    // The old one is closed with its own reason: it is not a failure and not a stop.
    expect(stale?.status).toBe('ended')
    expect(stale?.endReason).toBe('SUPERSEDED')
    // And the new live has its own transmission, in the room the vendor named.
    const fresh = lives.find(row => row._id !== staleId)
    expect(fresh?.roomId).toBe(ROOM)
    expect(fresh?.channelHandle).toBe('balespi.import1')
  })

  it('closes a stale transmission when the channel is off the air, so the rail can say there is no live', async () => {
    const { t, shopId } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))
    const staleId = await t.run(async ctx =>
      ctx.db.insert('lives', {
        shopId,
        roomId: '7700000000000000000',
        channelHandle: 'otro.canal',
        status: 'reconnecting' as const,
        startedAt: 1_000,
      }),
    )
    serve({ body: answer('offline', 'balespi.import1') })

    expect(await t.withIdentity(first).action(startReading, {})).toEqual({ started: false, reason: 'offline' })

    const lives = await t.run(async ctx => ctx.db.query('lives').collect())
    expect(lives).toHaveLength(1)
    expect(lives[0]._id).toBe(staleId)
    expect(lives[0].status).toBe('ended')
    expect(lives[0].endReason).toBe('SUPERSEDED')
  })

  // Two panel mounts would otherwise schedule two chains of windows reading the same live, which is
  // two sockets and every event stored twice.
  it('answers already-reading for a transmission still being read, and opens nothing', async () => {
    const { t, shopId } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))
    const liveId = await t.run(async ctx =>
      ctx.db.insert('lives', {
        shopId,
        roomId: ROOM,
        channelHandle: 'balespi.import1',
        status: 'connected' as const,
        startedAt: 1_000,
        stats: { comments: 7, gifts: 0, likes: 0, members: 0, shares: 0 },
      }),
    )
    const calls = serve({ body: answer('live', 'balespi.import1', ROOM) })

    expect(await t.withIdentity(first).action(startReading, {})).toEqual({
      started: false,
      reason: 'already-reading',
    })
    // The vendor is asked once, and that is the point: whether this transmission is *this* live can
    // only be answered by the room the vendor reports now. What the answer must not do is write:
    // nothing is reopened, restarted or duplicated.
    expect(calls).toHaveLength(1)
    const lives = await t.run(async ctx => ctx.db.query('lives').collect())
    expect(lives).toHaveLength(1)
    expect(lives[0]._id).toBe(liveId)
    expect(lives[0].status).toBe('connected')
    expect(lives[0].startedAt).toBe(1_000)
    expect(lives[0].stats?.comments).toBe(7)
  })

  it('answers offline for a channel that is not on air, and creates no transmission', async () => {
    const { t } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))
    const calls = serve({ body: answer('offline', 'balespi.import1', ROOM) })

    expect(await t.withIdentity(first).action(startReading, {})).toEqual({ started: false, reason: 'offline' })
    // The operator sees «no hay live», not a stale reading of another channel: nothing was opened.
    expect(calls).toHaveLength(1)
    expect(await t.run(async ctx => ctx.db.query('lives').collect())).toHaveLength(0)
  })

  it('opens the transmission of the shop’s channel and the vendor’s room, then answers started', async () => {
    const { t, shopId } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))
    const calls = serve({ body: answer('live', 'balespi.import1', ROOM) })

    expect(await t.withIdentity(first).action(startReading, {})).toEqual({ started: true })

    // The handle asked about is the one the shop stores, never one the caller sent.
    expect(calls).toHaveLength(1)
    expect(JSON.parse(calls[0].body)).toEqual({ unique_ids: ['balespi.import1'] })
    expect(calls[0].headers['x-api-key']).toBe(KEY)

    const lives = await t.run(async ctx => ctx.db.query('lives').collect())
    expect(lives).toHaveLength(1)
    expect(lives[0].shopId).toBe(shopId)
    expect(lives[0].channelHandle).toBe('balespi.import1')
    expect(lives[0].roomId).toBe(ROOM)
    // A reading being attempted, not a reading that works: the first batch is what says otherwise.
    expect(lives[0].status).toBe('reconnecting')
    // The scheduled window is not asserted here: `convex-test` does not expose the scheduler queue,
    // and draining it would open the vendor's socket against the real network. The row is the
    // observable half of the start.
  })

  it('answers unknown for a deployment with no key, without asking and without opening', async () => {
    const { t } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))
    delete process.env.TIKTOOLS_API_KEY
    const calls = serve({ body: answer('live', 'balespi.import1', ROOM) })

    expect(await t.withIdentity(first).action(startReading, {})).toEqual({ started: false, reason: 'unknown' })
    expect(calls).toHaveLength(0)
    expect(await t.run(async ctx => ctx.db.query('lives').collect())).toHaveLength(0)
  })
})

describe('lives.stopReading — the power control closes the capture', () => {
  it('refuses an anonymous caller', async () => {
    const { t } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))

    await expect(t.mutation(stopReading, {})).rejects.toThrow(/Unauthorized|not authenticated/i)
  })

  it('answers that there was nothing to stop for a shop that never read', async () => {
    const { t } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))

    expect(await t.withIdentity(first).mutation(stopReading, {})).toEqual({ stopped: false })
  })

  it('closes the newest transmission, which is what ends its window chain', async () => {
    const { t, shopId } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))
    const liveId = await t.run(async ctx =>
      ctx.db.insert('lives', {
        shopId,
        roomId: '7665123456789012345',
        channelHandle: 'balespi.import1',
        status: 'connected' as const,
        startedAt: 1_000,
        stats: { comments: 3, gifts: 0, likes: 0, members: 0, shares: 0 },
      }),
    )

    expect(await t.withIdentity(first).mutation(stopReading, {})).toEqual({ stopped: true })

    const after = await t.run(async ctx => ctx.db.get(liveId))
    expect(after?.status).toBe('disconnected')
    expect(after?.endReason).toBe('STOPPED')
    // A stop is not a failure: nobody failed, somebody closed the viewer.
    expect(after).not.toHaveProperty('failure')
    // And what was read stays read.
    expect(after?.stats?.comments).toBe(3)
  })
})

// T1 (issue #60): the socket moves to Electron's main process, which must never hold the master key.
// What crosses to it is a ticket the deployment minted for the caller's own channel, one socket and
// an hour; the key is read here and is never returned, logged, stored or scheduled.
const mintTicket = makeFunctionReference<
  'action',
  Record<string, never>,
  { uniqueId: string; token: string; expiresAt: number }
>('lives:mintTicket')

const JWT_URL = 'https://api.tik.tools/authentication/jwt'
// The vendor's documented answer (https://tik.tools/docs, read 2026-12-01): the token is opaque.
const TOKEN = 'eyJhbGciOiJIUzI1NiJ9.eyJ1bmlxdWVJZCI6ImJhbGVzcGkuaW1wb3J0MSJ9.c2lnbmF0dXJl'
const mintedTicket = (token = TOKEN) => ({ status_code: 0, data: { token } })

describe('lives.mintTicket — the caller is derived from the token', () => {
  it('rejects an anonymous caller without asking the vendor', async () => {
    const t = convexTest(schema, modules)
    const calls = serve({ body: mintedTicket() })

    await expect(t.action(mintTicket, {})).rejects.toThrow('Unauthorized')
    expect(calls).toHaveLength(0)
  })

  it('answers shop-not-found for a caller whose own shop does not exist, without asking', async () => {
    const { t } = await seeded(shopRow(second.tokenIdentifier, 'balespi.import1'))
    const calls = serve({ body: mintedTicket() })

    expect(await rejection(() => t.withIdentity(first).action(mintTicket, {}))).toEqual({ code: 'shop-not-found' })
    expect(calls).toHaveLength(0)
  })

  it('answers shop-channel-missing for a shop that declares no channel, without asking', async () => {
    const { t } = await seeded(shopRow(first.tokenIdentifier))
    const calls = serve({ body: mintedTicket() })

    expect(await rejection(() => t.withIdentity(first).action(mintTicket, {}))).toEqual({
      code: 'shop-channel-missing',
    })
    expect(calls).toHaveLength(0)
  })
})

describe('lives.mintTicket — the ticket is scoped to this shop’s channel', () => {
  it('asks for the stored channel, one socket and an hour, and answers the token with its expiry', async () => {
    const { t } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))
    const calls = serve({ body: mintedTicket() })

    const before = Date.now()
    const result = await t.withIdentity(first).action(mintTicket, {})
    const after = Date.now()

    // The vendor's JWT endpoint, with the deployment key in the header and never in the body.
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe(JWT_URL)
    expect(calls[0].method).toBe('POST')
    expect(calls[0].headers['x-api-key']).toBe(KEY)
    expect(JSON.parse(calls[0].body)).toEqual({
      uniqueId: 'balespi.import1',
      allowed_creators: ['balespi.import1'],
      max_websockets: 1,
      expire_after: 3600,
    })
    expect(calls[0].body).not.toContain(KEY)

    // The main process opens the socket with the bare username and this token, so both travel and
    // the expiry is the lifetime this deployment asked for, measured from now.
    expect(result.uniqueId).toBe('balespi.import1')
    expect(result.token).toBe(TOKEN)
    expect(result.expiresAt).toBeGreaterThanOrEqual(before + 3_600_000)
    expect(result.expiresAt).toBeLessThanOrEqual(after + 3_600_000)
  })

  // The ticket is the caller's, and the only secret that reaches them is the scoped token: the key
  // stays in the deployment.
  it('returns the ticket and nothing else, never the key or the vendor’s raw answer', async () => {
    const { t } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))
    serve({ body: mintedTicket() })

    const result = await t.withIdentity(first).action(mintTicket, {})

    expect(Object.keys(result).sort()).toEqual(['expiresAt', 'token', 'uniqueId'])
    expect(JSON.stringify(result)).not.toContain(KEY)
  })

  // S1/S7: no argument names a handle, so a client has nothing to send and the ticket can never be
  // minted for a channel that is not this shop's.
  it('accepts no handle from the caller', async () => {
    const { t } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))
    const calls = serve({ body: mintedTicket() })

    const withHandle = { handle: 'otra.cuenta' } as unknown as Record<string, never>
    await expect(t.withIdentity(first).action(mintTicket, withHandle)).rejects.toThrow()
    expect(calls).toHaveLength(0)
  })

  // Two shops mint two tickets for their own channels: the handle is never shared between them.
  it('mints each shop’s ticket for its own channel', async () => {
    const t: Test = convexTest(schema, modules)
    await t.run(async ctx => ctx.db.insert('shops', shopRow(first.tokenIdentifier, 'balespi.import1')))
    await t.run(async ctx => ctx.db.insert('shops', shopRow(second.tokenIdentifier, 'otra.cuenta')))
    const bodies: unknown[] = []
    vi.stubGlobal('fetch', async (_url: string, init?: { body?: string }) => {
      bodies.push(JSON.parse(init?.body ?? '{}'))
      return { ok: true, status: 200, json: async () => mintedTicket() }
    })

    expect((await t.withIdentity(first).action(mintTicket, {})).uniqueId).toBe('balespi.import1')
    expect((await t.withIdentity(second).action(mintTicket, {})).uniqueId).toBe('otra.cuenta')

    expect((bodies[0] as { allowed_creators: string[] }).allowed_creators).toEqual(['balespi.import1'])
    expect((bodies[1] as { allowed_creators: string[] }).allowed_creators).toEqual(['otra.cuenta'])
  })
})

// A refusal from the vendor is a closed code and nothing else: half a ticket — a token without a
// lifetime, or a lifetime without a token — would be a socket the main process cannot trust.
describe('lives.mintTicket — a ticket the vendor would not mint', () => {
  it('answers ticket-unavailable for every refusal, and never half a ticket', async () => {
    const replies: Reply[] = [
      { body: { status_code: -1, error: 'Invalid API key' } },
      { status: 401, body: { message: 'no' } },
      { status: 500, body: { error: 'server_error' } },
      { body: { status_code: 0, data: {} } },
      { down: true },
    ]
    for (const reply of replies) {
      const { t } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))
      serve(reply)

      expect(await rejection(() => t.withIdentity(first).action(mintTicket, {}))).toEqual({ code: 'ticket-unavailable' })
    }
  })

  it('answers ticket-unavailable for a deployment with no key, without asking', async () => {
    const { t } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))
    delete process.env.TIKTOOLS_API_KEY
    const calls = serve({ body: mintedTicket() })

    expect(await rejection(() => t.withIdentity(first).action(mintTicket, {}))).toEqual({ code: 'ticket-unavailable' })
    expect(calls).toHaveLength(0)
  })
})
