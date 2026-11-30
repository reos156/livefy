// @vitest-environment node
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { convexTest } from 'convex-test'
import { makeFunctionReference } from 'convex/server'
import schema from './schema'

const modules = { ...import.meta.glob('./**/*.ts'), './_generated/schema.ts': () => import('./schema') }

// The generated `api` type only gains `tiktok` on a codegen/deploy run, and this task must not
// deploy, so the references are declared here with explicit types.
type CheckView =
  | { state: 'pending' }
  | { state: 'scanned' }
  | { state: 'verified'; handle: string; displayName: string; verifiedAt: number }

const startConnection = makeFunctionReference<'action', Record<string, never>, { scanUrl: string; expiresAt: number }>(
  'tiktok:startConnection',
)
const checkConnection = makeFunctionReference<'action', Record<string, never>, CheckView>('tiktok:checkConnection')
const dropPending = makeFunctionReference<'mutation', { shopId: string; token: string }, null>('tiktok:dropPending')
const record = makeFunctionReference<
  'mutation',
  {
    ownerId: string
    handle: string
    openId: string
    displayName: string
    verifiedAt: number
    refreshTokenSealed: string
    token: string
  },
  null
>('tiktok:record')

const ISSUER = 'https://fixture.clerk.accounts.dev'
const operator = (subject: string) => ({ issuer: ISSUER, subject, tokenIdentifier: `${ISSUER}|${subject}` })
const first = operator('user_first')
const second = operator('user_second')

// The deployment's credentials. They are set per test and restored afterwards, so a case that
// removes one cannot leak a configured deployment into the next one.
const MANAGED_ENV = ['TIKTOK_CLIENT_KEY', 'TIKTOK_CLIENT_SECRET', 'TIKTOK_TOKEN_KEY', 'TIKTOK_REDIRECT_URI'] as const
let savedEnv: Record<string, string | undefined> = {}

beforeEach(() => {
  savedEnv = {}
  for (const name of MANAGED_ENV) savedEnv[name] = process.env[name]
  process.env.TIKTOK_CLIENT_KEY = 'client-key'
  process.env.TIKTOK_CLIENT_SECRET = 'client-secret'
  process.env.TIKTOK_TOKEN_KEY = 'development-token-key'
  delete process.env.TIKTOK_REDIRECT_URI
})

afterEach(() => {
  for (const name of MANAGED_ENV) {
    const saved = savedEnv[name]
    if (saved === undefined) delete process.env[name]
    else process.env[name] = saved
  }
  savedEnv = {}
  vi.unstubAllGlobals()
})

// ---------------------------------------------------------------------------------------------
// The network seam. The actions reach TikTok through `globalThis.fetch`, so a case that stubs it
// answers the whole flow without leaving the process.
// ---------------------------------------------------------------------------------------------

type Reply = { status?: number; body: unknown } | { down: true }
type Endpoint = 'get_qrcode' | 'check_qrcode' | 'token' | 'user'
type Call = { endpoint: Endpoint; body: URLSearchParams }

function endpointOf(url: string): Endpoint {
  if (url.endsWith('/oauth/get_qrcode/')) return 'get_qrcode'
  if (url.endsWith('/oauth/check_qrcode/')) return 'check_qrcode'
  if (url.endsWith('/oauth/token/')) return 'token'
  if (url.includes('/user/info/')) return 'user'
  throw new Error(`unexpected request: ${url}`)
}

function serve(respond: (endpoint: Endpoint, body: URLSearchParams) => Reply): Call[] {
  const calls: Call[] = []
  vi.stubGlobal('fetch', async (url: string, init?: { method?: string; body?: string }) => {
    const endpoint = endpointOf(url)
    const body = new URLSearchParams(init?.body ?? '')
    calls.push({ endpoint, body })
    const reply = respond(endpoint, body)
    if ('down' in reply) throw new Error('transport down')
    const status = reply.status ?? 200
    return { ok: status >= 200 && status < 300, status, json: async () => reply.body }
  })
  return calls
}

const QR_TOKEN = 'qr-token-1'
// The URL TikTok returns, placeholder included: the backend must replace that ticket with its own.
const scanUrlWith = (ticket = 'tobefilled') =>
  `aweme://authorize?authType=1&client_key=client-key&client_ticket=${ticket}&token=${QR_TOKEN}`

const qrReply = (token = QR_TOKEN) => ({ body: { scan_qrcode_url: scanUrlWith(), token } })
const checked = (status: string, extra: Record<string, unknown> = {}) => ({ body: { status, ...extra } })
const tokensReply = () => ({
  body: {
    access_token: 'access-1',
    expires_in: 86_400,
    refresh_token: 'refresh-1',
    refresh_expires_in: 31_536_000,
    open_id: 'open-1',
    scope: 'user.info.basic,user.info.profile',
    token_type: 'Bearer',
  },
})
const userReply = (username: string) => ({
  body: {
    data: { user: { open_id: 'open-1', username, display_name: 'Balespi Import' } },
    error: { code: 'ok' },
  },
})

// ---------------------------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------------------------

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
type ShopId = Awaited<ReturnType<typeof seeded>>['shopId']

async function shopRowOf(t: Test, shopId: ShopId) {
  return t.run(async ctx => ctx.db.get(shopId))
}

async function attemptsOf(t: Test) {
  return t.run(async ctx => ctx.db.query('tiktokConnections').collect())
}

// The code is the contract the screen translates into operator copy.
async function rejection(run: () => Promise<unknown>) {
  try {
    await run()
  } catch (error) {
    return (error as { data?: unknown }).data
  }
  throw new Error('the backend accepted a call it had to refuse')
}

describe('the caller is derived from the token, never from an argument', () => {
  it('rejects an anonymous caller on both actions', async () => {
    const t = convexTest(schema, modules)
    await expect(t.action(startConnection, {})).rejects.toThrow('Unauthorized')
    await expect(t.action(checkConnection, {})).rejects.toThrow('Unauthorized')
  })

  // S8: the shop is looked up by the caller's server-derived `tokenIdentifier`, so another user's
  // shop is unreachable even with its id known.
  it('answers shop-not-found for a caller whose own shop does not exist', async () => {
    const { t } = await seeded(shopRow(second.tokenIdentifier, 'balespi.import1'))
    const calls = serve(() => qrReply())

    expect(await rejection(() => t.withIdentity(first).action(startConnection, {}))).toEqual({ code: 'shop-not-found' })
    // The refusal is decided before any network call: nothing was asked of TikTok.
    expect(calls).toHaveLength(0)
    expect(await attemptsOf(t)).toHaveLength(0)
  })

  it('cannot check an attempt that belongs to another shop', async () => {
    // The other owner does have an attempt in flight; the caller must not see it.
    const { t } = await seeded(shopRow(second.tokenIdentifier, 'balespi.import1'))
    serve(endpoint => (endpoint === 'get_qrcode' ? qrReply() : checked('new')))
    await t.withIdentity(second).action(startConnection, {})
    const before = await attemptsOf(t)

    expect(await rejection(() => t.withIdentity(first).action(checkConnection, {}))).toEqual({ code: 'shop-not-found' })
    expect(await attemptsOf(t)).toHaveLength(before.length)
  })

  it('gives every owner its own attempt', async () => {
    const t = convexTest(schema, modules)
    const firstShop = await t.run(async ctx => ctx.db.insert('shops', shopRow(first.tokenIdentifier, 'balespi.import1')))
    const secondShop = await t.run(async ctx => ctx.db.insert('shops', shopRow(second.tokenIdentifier, 'otra.cuenta')))
    let tokens = 0
    serve(endpoint => (endpoint === 'get_qrcode' ? qrReply(`qr-token-${++tokens}`) : checked('new')))

    const firstStart = await t.withIdentity(first).action(startConnection, {})
    const secondStart = await t.withIdentity(second).action(startConnection, {})

    const attempts = await attemptsOf(t)
    expect(attempts).toHaveLength(2)
    expect(attempts.map(attempt => attempt.shopId).sort()).toEqual([firstShop, secondShop].sort())
    // Each scan URL carries the ticket of its own attempt, not the other owner's.
    for (const [start, shopId] of [[firstStart, firstShop], [secondStart, secondShop]] as const) {
      const own = attempts.find(attempt => attempt.shopId === shopId)
      expect(start.scanUrl).toBe(scanUrlWith(own?.ticket))
    }
  })
})

describe('tiktok.startConnection — a QR for the channel this shop declares', () => {
  it('refuses a shop that declares no channel, without asking TikTok', async () => {
    const { t } = await seeded(shopRow(first.tokenIdentifier))
    const calls = serve(() => qrReply())

    expect(await rejection(() => t.withIdentity(first).action(startConnection, {}))).toEqual({
      code: 'shop-channel-missing',
    })
    expect(calls).toHaveLength(0)
    expect(await attemptsOf(t)).toHaveLength(0)
  })

  it('refuses before asking when the deployment has no client key or no secret', async () => {
    const { t } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))
    const calls = serve(() => qrReply())

    for (const name of ['TIKTOK_CLIENT_KEY', 'TIKTOK_CLIENT_SECRET'] as const) {
      const saved = process.env[name]
      delete process.env[name]
      expect(await rejection(() => t.withIdentity(first).action(startConnection, {}))).toEqual({
        code: 'tiktok-not-configured',
      })
      if (saved !== undefined) process.env[name] = saved
    }
    // Neither half of the pair is worth a request on its own, and no attempt was written.
    expect(calls).toHaveLength(0)
    expect(await attemptsOf(t)).toHaveLength(0)
  })

  it('returns the scan URL with our own ticket and stores the one attempt in flight', async () => {
    const { t, shopId } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))
    const calls = serve(() => qrReply())

    const start = await t.withIdentity(first).action(startConnection, {})

    // The placeholder is replaced by a ticket of our own; leaving it would make somebody else's
    // ticket the one TikTok confirms.
    expect(start.scanUrl).not.toContain('tobefilled')
    expect(start.scanUrl).toMatch(/client_ticket=[0-9a-f]{32}$|client_ticket=[0-9a-f]{32}&/)
    expect(calls.map(call => call.endpoint)).toEqual(['get_qrcode'])
    expect(calls[0].body.get('client_key')).toBe('client-key')
    expect(calls[0].body.get('scope')).toBe('user.info.basic,user.info.profile')

    const attempts = await attemptsOf(t)
    expect(attempts).toHaveLength(1)
    expect(attempts[0]).toMatchObject({ shopId, token: QR_TOKEN })
    expect(start.scanUrl).toBe(scanUrlWith(attempts[0].ticket))
    // The measured 183-second window, so the screen can paint the countdown it knows.
    expect(attempts[0].expiresAt - attempts[0].startedAt).toBe(183_000)
    expect(start.expiresAt).toBe(attempts[0].expiresAt)
  })

  it('replaces the attempt in flight instead of accumulating them', async () => {
    const { t } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))
    let tokens = 0
    serve(() => qrReply(`qr-token-${++tokens}`))

    const firstStart = await t.withIdentity(first).action(startConnection, {})
    const secondStart = await t.withIdentity(first).action(startConnection, {})

    const attempts = await attemptsOf(t)
    expect(attempts).toHaveLength(1)
    expect(attempts[0].token).toBe('qr-token-2')
    // The QR on screen is the QR the backend polls: the older URL is no longer the attempt.
    expect(secondStart.scanUrl).toBe(scanUrlWith(attempts[0].ticket))
    expect(firstStart.scanUrl).not.toBe(secondStart.scanUrl)
  })

  it('writes no attempt when TikTok refuses the QR', async () => {
    const { t } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))
    // The answer TikTok gives when the app has no such scope declared (S10).
    serve(() => ({ body: { error: 'invalid_scope' } }))

    expect(await rejection(() => t.withIdentity(first).action(startConnection, {}))).toEqual({
      code: 'tiktok-qr-failed',
    })
    expect(await attemptsOf(t)).toHaveLength(0)
  })
})

describe('tiktok.checkConnection — polling the attempt in flight', () => {
  it('answers tiktok-connection-missing when no attempt is in flight', async () => {
    const { t } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))
    const calls = serve(() => checked('new'))
    expect(await rejection(() => t.withIdentity(first).action(checkConnection, {}))).toEqual({
      code: 'tiktok-connection-missing',
    })
    expect(calls).toHaveLength(0)
  })

  it('answers the two states that are still waiting and keeps the attempt', async () => {
    const { t, shopId } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))
    let status = 'new'
    serve(endpoint => (endpoint === 'get_qrcode' ? qrReply() : checked(status)))
    await t.withIdentity(first).action(startConnection, {})

    expect(await t.withIdentity(first).action(checkConnection, {})).toEqual({ state: 'pending' })
    status = 'scanned'
    expect(await t.withIdentity(first).action(checkConnection, {})).toEqual({ state: 'scanned' })

    expect(await attemptsOf(t)).toHaveLength(1)
    // Nothing about the shop changes while the owner has not confirmed on the phone.
    expect(await shopRowOf(t, shopId)).toMatchObject({ tiktokBotHandle: 'balespi.import1', updatedAt: 1 })
    expect((await shopRowOf(t, shopId))?.tiktokVerifiedAt).toBeUndefined()
  })

  it('keeps a transient TikTok failure retryable instead of ending the attempt', async () => {
    const { t } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))
    let status = 'server_error'
    serve(endpoint => (endpoint === 'get_qrcode' ? qrReply() : checked(status)))
    await t.withIdentity(first).action(startConnection, {})

    // `server_error` arrives within seconds of creating the QR and is measured to be transient,
    // so the attempt survives: dropping it there would lose a scan the owner already did.
    expect(await rejection(() => t.withIdentity(first).action(checkConnection, {}))).toEqual({
      code: 'tiktok-check-failed',
      retryable: true,
    })
    expect(await attemptsOf(t)).toHaveLength(1)

    status = 'scanned'
    expect(await t.withIdentity(first).action(checkConnection, {})).toEqual({ state: 'scanned' })
  })

  it('writes the five fields of the connection, seals the token and ends the attempt', async () => {
    const { t, shopId } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))
    // The ticket is generated by the backend, so the test learns it from the stored attempt
    // before it answers the poll with the confirmation TikTok sends.
    let ticket = ''
    serve(endpoint => {
      if (endpoint === 'get_qrcode') return qrReply()
      if (endpoint === 'check_qrcode') return checked('confirmed', { code: 'auth-code-1', client_ticket: ticket })
      if (endpoint === 'token') return tokensReply()
      return userReply('Balespi.Import1')
    })
    await t.withIdentity(first).action(startConnection, {})
    ticket = (await attemptsOf(t))[0].ticket

    const outcome = await t.withIdentity(first).action(checkConnection, {})
    expect(outcome).toMatchObject({ state: 'verified', handle: 'Balespi.Import1', displayName: 'Balespi Import' })

    const row = await shopRowOf(t, shopId)
    // S9: the handle is TikTok's, with TikTok's own casing, and the anchor survives a rename.
    expect(row).toMatchObject({
      tiktokBotHandle: 'Balespi.Import1',
      tiktokOpenId: 'open-1',
      tiktokDisplayName: 'Balespi Import',
      tiktokVerifiedAt: outcome.state === 'verified' ? outcome.verifiedAt : 0,
      tiktokVerifiedBy: first.tokenIdentifier,
    })
    // S11: the refresh token is stored, but only as the sealed envelope.
    expect(row?.tiktokRefreshTokenSealed).toMatch(/^v1\.[A-Za-z0-9+/=]+\.[A-Za-z0-9+/=]+$/)
    // The access token is read once and never written anywhere: it must not survive the call.
    expect(JSON.stringify(row)).not.toContain('access-1')
    expect(JSON.stringify(row)).not.toContain('refresh-1')
    // `updatedAt` belongs to the operator's save, not to this write.
    expect(row?.updatedAt).toBe(1)
    // The QR was spent, so nothing is left to poll.
    expect(await attemptsOf(t)).toHaveLength(0)
  })

  it('refuses a handle that is not the declared channel and writes nothing', async () => {
    const { t, shopId } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))
    let ticket = ''
    serve(endpoint => {
      if (endpoint === 'get_qrcode') return qrReply()
      if (endpoint === 'check_qrcode') return checked('confirmed', { code: 'auth-code-1', client_ticket: ticket })
      if (endpoint === 'token') return tokensReply()
      return userReply('otra.cuenta')
    })
    await t.withIdentity(first).action(startConnection, {})
    ticket = (await attemptsOf(t))[0].ticket

    // S9: both handles travel, so the screen can name the account that was scanned.
    expect(await rejection(() => t.withIdentity(first).action(checkConnection, {}))).toEqual({
      code: 'tiktok-handle-mismatch',
      connected: 'otra.cuenta',
      declared: 'balespi.import1',
    })

    const row = await shopRowOf(t, shopId)
    expect(row?.tiktokBotHandle).toBe('balespi.import1')
    expect(row?.tiktokOpenId).toBeUndefined()
    expect(row?.tiktokDisplayName).toBeUndefined()
    expect(row?.tiktokVerifiedAt).toBeUndefined()
    expect(row?.tiktokVerifiedBy).toBeUndefined()
    expect(row?.tiktokRefreshTokenSealed).toBeUndefined()
    // The confirmation spent the code, so the attempt cannot be retried and is gone.
    expect(await attemptsOf(t)).toHaveLength(0)
  })

  it('leaves the shop untouched when the QR expired, by TikTok or by our own clock', async () => {
    const { t, shopId } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))
    serve(endpoint => (endpoint === 'get_qrcode' ? qrReply() : checked('expired')))
    await t.withIdentity(first).action(startConnection, {})

    expect(await rejection(() => t.withIdentity(first).action(checkConnection, {}))).toEqual({
      code: 'tiktok-qr-expired',
    })
    expect(await attemptsOf(t)).toHaveLength(0)

    // The same answer without asking: an attempt past the measured window can only expire, so
    // the round trip is not spent on it.
    await t.run(async ctx =>
      ctx.db.insert('tiktokConnections', {
        shopId,
        token: 'qr-token-stale',
        ticket: 'a'.repeat(32),
        startedAt: 1,
        expiresAt: 2,
      }),
    )
    const calls = serve(() => checked('new'))
    expect(await rejection(() => t.withIdentity(first).action(checkConnection, {}))).toEqual({
      code: 'tiktok-qr-expired',
    })
    expect(calls).toHaveLength(0)
    expect(await attemptsOf(t)).toHaveLength(0)

    const row = await shopRowOf(t, shopId)
    expect(row?.tiktokBotHandle).toBe('balespi.import1')
    expect(row?.tiktokVerifiedAt).toBeUndefined()
    expect(row?.tiktokRefreshTokenSealed).toBeUndefined()
  })

  it('reports a QR TikTok already used as its own outcome', async () => {
    const { t } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))
    serve(endpoint => (endpoint === 'get_qrcode' ? qrReply() : checked('utilised')))
    await t.withIdentity(first).action(startConnection, {})

    expect(await rejection(() => t.withIdentity(first).action(checkConnection, {}))).toEqual({
      code: 'tiktok-qr-used',
    })
    expect(await attemptsOf(t)).toHaveLength(0)
  })

  it('refuses a confirmation whose ticket is not the one it generated', async () => {
    const { t, shopId } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))
    serve(endpoint => {
      if (endpoint === 'get_qrcode') return qrReply()
      if (endpoint === 'check_qrcode') return checked('confirmed', { code: 'auth-code-1', client_ticket: 'b'.repeat(32) })
      return { down: true }
    })
    await t.withIdentity(first).action(startConnection, {})

    // The confirmation is not ours, so it is refused before any code is exchanged.
    expect(await rejection(() => t.withIdentity(first).action(checkConnection, {}))).toEqual({
      code: 'tiktok-ticket-mismatch',
    })
    expect((await shopRowOf(t, shopId))?.tiktokVerifiedAt).toBeUndefined()
  })
})

describe('ending an attempt', () => {
  // A poll exchanges and reads the account before it ends the attempt, and the owner may start a
  // new QR in that window. Ending the attempt by its QR token is what keeps a fresh QR alive.
  it('drops only the attempt whose token it names', async () => {
    const { t, shopId } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))
    await t.run(async ctx => {
      await ctx.db.insert('tiktokConnections', {
        shopId,
        token: 'qr-old',
        ticket: 'a'.repeat(32),
        startedAt: 1,
        expiresAt: 2,
      })
      await ctx.db.insert('tiktokConnections', {
        shopId,
        token: 'qr-new',
        ticket: 'b'.repeat(32),
        startedAt: 3,
        expiresAt: 4,
      })
    })

    await t.mutation(dropPending, { shopId, token: 'qr-old' })

    expect((await attemptsOf(t)).map(row => row.token)).toEqual(['qr-new'])
  })
})

describe('tiktok.record — the verified identity is written only where it was checked', () => {
  const verifiedRow = {
    handle: 'Balespi.Import1',
    openId: 'open-1',
    displayName: 'Balespi Import',
    verifiedAt: 1_700_000_000_000,
    refreshTokenSealed: 'v1.iv.ciphertext',
    token: QR_TOKEN,
  }

  it('refuses when the declared channel changed mid-flight and writes nothing at all', async () => {
    // The owner replaced the channel while the QR was in flight: the confirmation proves an
    // account the shop no longer declares, so neither the shop nor the attempt may be touched.
    const { t, shopId } = await seeded(shopRow(first.tokenIdentifier, 'otra.cuenta'))
    await t.run(async ctx =>
      ctx.db.insert('tiktokConnections', {
        shopId,
        token: QR_TOKEN,
        ticket: 'a'.repeat(32),
        startedAt: 1,
        expiresAt: 2,
      }),
    )

    expect(await rejection(() => t.mutation(record, { ownerId: first.tokenIdentifier, ...verifiedRow }))).toEqual({
      code: 'shop-channel-changed',
    })

    const row = await shopRowOf(t, shopId)
    expect(row?.tiktokBotHandle).toBe('otra.cuenta')
    expect(row?.tiktokOpenId).toBeUndefined()
    expect(row?.tiktokDisplayName).toBeUndefined()
    expect(row?.tiktokVerifiedAt).toBeUndefined()
    expect(row?.tiktokVerifiedBy).toBeUndefined()
    expect(row?.tiktokRefreshTokenSealed).toBeUndefined()
    // Nothing was written, so the attempt is still there to be retried or dropped.
    expect(await attemptsOf(t)).toHaveLength(1)
  })

  it('refuses an owner that does not own the shop and writes nothing', async () => {
    const { t, shopId } = await seeded(shopRow(second.tokenIdentifier, 'balespi.import1'))
    expect(await rejection(() => t.mutation(record, { ownerId: first.tokenIdentifier, ...verifiedRow }))).toEqual({
      code: 'shop-not-found',
    })
    const row = await shopRowOf(t, shopId)
    expect(row?.tiktokOpenId).toBeUndefined()
    expect(row?.tiktokVerifiedAt).toBeUndefined()
    expect(row?.tiktokRefreshTokenSealed).toBeUndefined()
  })

  // T10: a verification reads the account from TikTok, so it is also the freshest check the shop
  // has. A «hay que reconectar» left by an older revoked access stops applying here, and the
  // stored flag must go with it — a reader rule alone would keep the row lying.
  it('clears a stored reconnect flag and dates the check with the verification', async () => {
    const flagged = { ...shopRow(first.tokenIdentifier, 'balespi.import1'), tiktokReconnectRequired: true }
    const { t, shopId } = await seeded(flagged)

    await t.mutation(record, { ownerId: first.tokenIdentifier, ...verifiedRow })

    const row = await shopRowOf(t, shopId)
    expect(row?.tiktokReconnectRequired).toBeUndefined()
    expect(row?.tiktokCheckedAt).toBe(1_700_000_000_000)
  })

  it('accepts a case difference and stores TikTok’s casing', async () => {
    const { t, shopId } = await seeded(shopRow(first.tokenIdentifier, 'balespi.import1'))
    await t.mutation(record, { ownerId: first.tokenIdentifier, ...verifiedRow })
    const row = await shopRowOf(t, shopId)
    expect(row).toMatchObject({
      tiktokBotHandle: 'Balespi.Import1',
      tiktokOpenId: 'open-1',
      tiktokDisplayName: 'Balespi Import',
      tiktokVerifiedAt: 1_700_000_000_000,
      tiktokVerifiedBy: first.tokenIdentifier,
      tiktokRefreshTokenSealed: 'v1.iv.ciphertext',
    })
  })
})