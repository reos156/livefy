// @vitest-environment node
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { convexTest } from 'convex-test'
import { makeFunctionReference } from 'convex/server'
import schema from './schema'
import { openSealedToken, sealRefreshToken } from './lib/tiktokQr'

const modules = { ...import.meta.glob('./**/*.ts'), './_generated/schema.ts': () => import('./schema') }

// The generated `api` type only gains `recheck` on a codegen/deploy run, and this task must not
// deploy, so the reference is declared here with its explicit type.
const recheck = makeFunctionReference<'action', Record<string, never>, { checked: boolean }>('recheck:recheck')

const ISSUER = 'https://fixture.clerk.accounts.dev'
const operator = (subject: string) => ({ issuer: ISSUER, subject, tokenIdentifier: `${ISSUER}|${subject}` })
const first = operator('user_first')
const second = operator('user_second')

// The deployment's credentials, set per test and restored afterwards so a case that removes one
// cannot leak a configured deployment into the next one.
const MANAGED_ENV = ['TIKTOK_CLIENT_KEY', 'TIKTOK_CLIENT_SECRET', 'TIKTOK_TOKEN_KEY'] as const
const TOKEN_KEY = 'development-token-key'
let savedEnv: Record<string, string | undefined> = {}

beforeEach(() => {
  savedEnv = {}
  for (const name of MANAGED_ENV) savedEnv[name] = process.env[name]
  process.env.TIKTOK_CLIENT_KEY = 'client-key'
  process.env.TIKTOK_CLIENT_SECRET = 'client-secret'
  process.env.TIKTOK_TOKEN_KEY = TOKEN_KEY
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
// The network seam. The action reaches TikTok through `globalThis.fetch`, so a case that stubs
// it answers the whole read without leaving the process.
// ---------------------------------------------------------------------------------------------

type Reply = { status?: number; body: unknown } | { down: true }
type Endpoint = 'token' | 'user'
type Call = { endpoint: Endpoint; body: URLSearchParams }

function serve(respond: (endpoint: Endpoint) => Reply): Call[] {
  const calls: Call[] = []
  vi.stubGlobal('fetch', async (url: string, init?: { method?: string; body?: string }) => {
    const endpoint: Endpoint = url.endsWith('/oauth/token/') ? 'token' : 'user'
    calls.push({ endpoint, body: new URLSearchParams(init?.body ?? '') })
    const reply = respond(endpoint)
    if ('down' in reply) throw new Error('transport down')
    const status = reply.status ?? 200
    return { ok: status >= 200 && status < 300, status, json: async () => reply.body }
  })
  return calls
}

const HANDLE = 'balespi.import1'
const OPEN_ID = 'open-1'
const DISPLAY_NAME = 'Balespi Import'
const VERIFIED_AT = Date.UTC(2026, 0, 1)
const HOUR = 60 * 60 * 1000

// What TikTok answers to a refresh: a new pair, where the refresh token is the rotated one and
// the one that was sent is already dead.
const rotated = (refreshToken = 'refresh-2') => ({
  body: {
    access_token: 'access-2',
    refresh_token: refreshToken,
    expires_in: 86_400,
    refresh_expires_in: 31_536_000,
    scope: 'user.info.basic,user.info.profile',
    token_type: 'Bearer',
  },
})

const account = (username = HANDLE, openId = OPEN_ID, displayName = DISPLAY_NAME) => ({
  body: {
    data: { user: { open_id: openId, username, display_name: displayName } },
    error: { code: 'ok' },
  },
})

// ---------------------------------------------------------------------------------------------
// Fixtures. The envelope is bound to `${shopId}:${openId}`, so the row is written first and the
// token sealed afterwards with the id it belongs to.
// ---------------------------------------------------------------------------------------------

type Test = ReturnType<typeof convexTest>

type ShopOptions = {
  owner?: ReturnType<typeof operator>
  handle?: string
  openId?: string
  displayName?: string
  verifiedAt?: number
  /** A shop whose channel was declared but never proven opens with no anchor and no audit. */
  verified?: boolean
  /** How long ago the last read happened; absent means nobody ever read it. */
  checkedAgo?: number
  /** The plaintext to seal, or `null` for a shop that never stored a token. */
  refreshToken?: string | null
  /** A binding other than the shop's own, which is what a copied row looks like. */
  binding?: string
  /** A stored envelope written by hand, for the cases that cannot be produced by a seal. */
  sealed?: string
}

const shopRow = (ownerId: string, options: ShopOptions) => ({
  ownerId,
  name: 'Tienda Uno',
  description: 'Ropa urbana',
  categorySlugs: ['ropa-y-accesorios'],
  paymentMethodSlugs: ['nequi'],
  paymentData: [{ slug: 'nequi', value: '3001234567' }],
  whatsapp: { dialCode: '+57', number: '3001234567' },
  tiktokBotHandle: options.handle ?? HANDLE,
  ...(options.verified === false
    ? {}
    : {
        tiktokOpenId: options.openId ?? OPEN_ID,
        tiktokDisplayName: options.displayName ?? DISPLAY_NAME,
        tiktokVerifiedAt: options.verifiedAt ?? VERIFIED_AT,
        tiktokVerifiedBy: ownerId,
      }),
  ...(options.checkedAgo === undefined ? {} : { tiktokCheckedAt: Date.now() - options.checkedAgo }),
  ...(options.sealed === undefined ? {} : { tiktokRefreshTokenSealed: options.sealed }),
  wizardCompletedAt: 1,
  updatedAt: 1,
})

async function insertShop(t: Test, options: ShopOptions = {}) {
  const owner = options.owner ?? first
  return t.run(async ctx => ctx.db.insert('shops', shopRow(owner.tokenIdentifier, options)))
}

type ShopId = Awaited<ReturnType<typeof insertShop>>

async function seededShop(options: ShopOptions = {}) {
  const t = convexTest(schema, modules)
  const shopId = await insertShop(t, options)
  const plaintext = options.refreshToken === undefined ? 'refresh-1' : options.refreshToken
  if (options.sealed !== undefined || plaintext === null) return { t, shopId }
  await t.run(async ctx => {
    const sealed = await sealRefreshToken({
      key: TOKEN_KEY,
      plaintext,
      binding: options.binding ?? `${shopId}:${options.openId ?? OPEN_ID}`,
    })
    if (!sealed.ok) throw new Error(`expected a sealed token, got ${sealed.code}`)
    await ctx.db.patch(shopId, { tiktokRefreshTokenSealed: sealed.sealed })
  })
  return { t, shopId }
}

async function rowOf(t: Test, shopId: ShopId) {
  return t.run(async ctx => ctx.db.get(shopId))
}

async function openedToken(t: Test, shopId: ShopId) {
  const row = await rowOf(t, shopId)
  if (row?.tiktokRefreshTokenSealed === undefined) return null
  return openSealedToken({
    key: TOKEN_KEY,
    sealed: row.tiktokRefreshTokenSealed,
    binding: `${shopId}:${row.tiktokOpenId ?? OPEN_ID}`,
  })
}

// ---------------------------------------------------------------------------------------------

describe('recheck — the caller is derived from the token, never from an argument', () => {
  it('rejects an anonymous caller', async () => {
    const t = convexTest(schema, modules)
    await expect(t.action(recheck, {})).rejects.toThrow('Unauthorized')
  })

  // S8 keeps its meaning here too: the shop is looked up by the caller's server-derived
  // `tokenIdentifier`, so another user's shop is unreachable even with its id known.
  it('never reads or writes another owner’s shop', async () => {
    const { t, shopId } = await seededShop()
    const otherShopId = await insertShop(t, {
      owner: second,
      handle: 'otra.cuenta',
      openId: 'open-2',
      sealed: 'v1.aXY=.Y2lwaGVydGV4dA==',
    })
    const calls = serve(endpoint => (endpoint === 'token' ? rotated() : account()))

    expect(await t.withIdentity(first).action(recheck, {})).toEqual({ checked: true })

    // The caller's own shop moved; the other one is exactly where it was.
    const other = await rowOf(t, otherShopId)
    expect(other?.tiktokCheckedAt).toBeUndefined()
    expect(other?.tiktokReconnectRequired).toBeUndefined()
    expect(other?.tiktokRefreshTokenSealed).toBe('v1.aXY=.Y2lwaGVydGV4dA==')
    expect(other?.tiktokBotHandle).toBe('otra.cuenta')
    // Exactly one shop was asked about, so one refresh went out.
    expect(calls.map(call => call.endpoint)).toEqual(['token', 'user'])
    expect(await rowOf(t, shopId)).toMatchObject({ tiktokBotHandle: HANDLE })
  })
})

describe('recheck — when there is nothing to re-read', () => {
  it('answers checked:false and asks TikTok nothing when no sealed token is stored', async () => {
    const { t, shopId } = await seededShop({ refreshToken: null })
    const calls = serve(() => rotated())

    expect(await t.withIdentity(first).action(recheck, {})).toEqual({ checked: false })
    expect(calls).toHaveLength(0)
    const row = await rowOf(t, shopId)
    // Nothing was written: no date, no flag, and the audit is untouched.
    expect(row?.tiktokCheckedAt).toBeUndefined()
    expect(row?.tiktokReconnectRequired).toBeUndefined()
    expect(row?.tiktokVerifiedAt).toBe(VERIFIED_AT)
  })

  it('answers checked:false for a channel that was declared but never verified', async () => {
    const { t, shopId } = await seededShop({ verified: false, refreshToken: null })
    const calls = serve(() => rotated())

    expect(await t.withIdentity(first).action(recheck, {})).toEqual({ checked: false })
    expect(calls).toHaveLength(0)
    expect((await rowOf(t, shopId))?.tiktokCheckedAt).toBeUndefined()
  })

  it('answers checked:false for a caller with no shop at all', async () => {
    const t = convexTest(schema, modules)
    const calls = serve(() => rotated())

    expect(await t.withIdentity(first).action(recheck, {})).toEqual({ checked: false })
    expect(calls).toHaveLength(0)
  })
})

describe('recheck — at most once every 24 hours', () => {
  it('skips the read when the last one was an hour ago, without any request', async () => {
    const { t, shopId } = await seededShop({ checkedAgo: HOUR })
    const before = await rowOf(t, shopId)
    const calls = serve(() => rotated())

    expect(await t.withIdentity(first).action(recheck, {})).toEqual({ checked: false })
    expect(calls).toHaveLength(0)
    // The gate is not a write either: the shop keeps the token and the date it had.
    const row = await rowOf(t, shopId)
    expect(row?.tiktokRefreshTokenSealed).toBe(before?.tiktokRefreshTokenSealed)
    expect(row?.tiktokCheckedAt).toBe(before?.tiktokCheckedAt)
  })

  // The interval is a deployment knob: the default is the 24-hour gate, and `0` is what lets a
  // development environment prove the detection without waiting a day.
  it('honours the deployment interval, and zero means every open reads', async () => {
    process.env.TIKTOK_RECHECK_HOURS = '0'
    try {
      const { t, shopId } = await seededShop({ checkedAgo: HOUR })
      serve(endpoint => (endpoint === 'token' ? rotated() : account()))

      expect(await t.withIdentity(first).action(recheck, {})).toEqual({ checked: true })
      const row = await rowOf(t, shopId)
      expect(row?.tiktokCheckedAt).toBeGreaterThan(Date.now() - HOUR)
    } finally {
      delete process.env.TIKTOK_RECHECK_HOURS
    }
  })

  it('falls back to the 24-hour gate when the interval is missing or unusable', async () => {
    for (const value of [undefined, '', 'abc', '-1']) {
      if (value === undefined) delete process.env.TIKTOK_RECHECK_HOURS
      else process.env.TIKTOK_RECHECK_HOURS = value
      const { t } = await seededShop({ checkedAgo: HOUR })
      const calls = serve(() => rotated())
      expect(await t.withIdentity(first).action(recheck, {})).toEqual({ checked: false })
      expect(calls).toHaveLength(0)
    }
    delete process.env.TIKTOK_RECHECK_HOURS
  })

  it('runs the read when the last one is older than 24 hours', async () => {
    const { t, shopId } = await seededShop({ checkedAgo: 25 * HOUR })
    const before = await rowOf(t, shopId)
    const calls = serve(endpoint => (endpoint === 'token' ? rotated() : account()))

    expect(await t.withIdentity(first).action(recheck, {})).toEqual({ checked: true })

    expect(calls.map(call => call.endpoint)).toEqual(['token', 'user'])
    // The refresh is the grant this whole feature exists for, and it sends the stored token.
    expect(calls[0].body.get('grant_type')).toBe('refresh_token')
    expect(calls[0].body.get('refresh_token')).toBe('refresh-1')
    expect(calls[0].body.get('client_key')).toBe('client-key')
    // The access token travels in the header of the read and nowhere else.
    expect(calls[1].endpoint).toBe('user')
    const row = await rowOf(t, shopId)
    expect(row?.tiktokCheckedAt ?? 0).toBeGreaterThan(before?.tiktokCheckedAt ?? 0)
  })
})

describe('recheck — a healthy account', () => {
  it('updates the name, re-seals the rotated token, keeps the audit and clears no proof', async () => {
    const { t, shopId } = await seededShop({ checkedAgo: 25 * HOUR, displayName: 'Nombre viejo' })
    const before = await rowOf(t, shopId)
    serve(endpoint => (endpoint === 'token' ? rotated() : account(HANDLE, OPEN_ID, 'Balespi Import Renombrada')))

    expect(await t.withIdentity(first).action(recheck, {})).toEqual({ checked: true })

    const row = await rowOf(t, shopId)
    // `tiktokDisplayName` is what TikTok calls the account now.
    expect(row?.tiktokDisplayName).toBe('Balespi Import Renombrada')
    // The token that was spent is replaced by the one TikTok rotated to, and the plaintext never
    // reaches the row: what is stored is a new envelope that opens to the rotated value.
    expect(row?.tiktokRefreshTokenSealed).not.toBe(before?.tiktokRefreshTokenSealed)
    expect(await openedToken(t, shopId)).toEqual({ ok: true, plaintext: 'refresh-2' })
    expect(JSON.stringify(row)).not.toContain('refresh-2')
    expect(JSON.stringify(row)).not.toContain('access-2')
    // Nothing was wrong, so the flag stays absent rather than being written as `false`.
    expect(row?.tiktokReconnectRequired).toBeUndefined()
    // S11: the proof is about the account and the moment it was proven, so neither moves; the
    // date of the read is a separate fact.
    expect(row?.tiktokVerifiedAt).toBe(VERIFIED_AT)
    expect(row?.tiktokVerifiedBy).toBe(first.tokenIdentifier)
    expect(row?.tiktokOpenId).toBe(OPEN_ID)
    // The operator's save is not this write: `updatedAt` still belongs to it.
    expect(row?.updatedAt).toBe(1)
  })

  it('follows a renamed handle when the open_id is the one stored', async () => {
    const { t, shopId } = await seededShop({ checkedAgo: 25 * HOUR })
    serve(endpoint => (endpoint === 'token' ? rotated() : account('balespi.renombrada', OPEN_ID, DISPLAY_NAME)))

    expect(await t.withIdentity(first).action(recheck, {})).toEqual({ checked: true })

    const row = await rowOf(t, shopId)
    // TikTok owns the handle, so a rename is the same account under another name and the shop
    // follows it: keeping the old one would open an account that no longer exists.
    expect(row?.tiktokBotHandle).toBe('balespi.renombrada')
    expect(row?.tiktokOpenId).toBe(OPEN_ID)
    expect(row?.tiktokReconnectRequired).toBeUndefined()
  })

  it('does not follow a handle when the open_id is not the one stored', async () => {
    const { t, shopId } = await seededShop({ checkedAgo: 25 * HOUR })
    serve(endpoint => (endpoint === 'token' ? rotated() : account('otra.cuenta', 'open-2', 'Otra Cuenta')))

    expect(await t.withIdentity(first).action(recheck, {})).toEqual({ checked: true })

    const row = await rowOf(t, shopId)
    // The credential we hold is not the account the shop proved, so no handle is adopted from it
    // and the credential itself is dropped instead of stored for a foreign account.
    expect(row?.tiktokBotHandle).toBe(HANDLE)
    expect(row?.tiktokDisplayName).toBe(DISPLAY_NAME)
    expect(row?.tiktokOpenId).toBe(OPEN_ID)
    expect(row?.tiktokRefreshTokenSealed).toBeUndefined()
    expect(row?.tiktokReconnectRequired).toBe(true)
  })
})

describe('recheck — TikTok no longer accepts the access', () => {
  it('flags the shop, drops the dead chain and never throws at the caller', async () => {
    const { t, shopId } = await seededShop({ checkedAgo: 25 * HOUR })
    const before = await rowOf(t, shopId)
    const calls = serve(endpoint =>
      endpoint === 'token'
        ? { status: 400, body: { error: 'invalid_grant', error_description: 'Authorization code expired' } }
        : account(),
    )

    // `invalid_grant` is an answer, not an exception: the panel asked a maintenance question.
    expect(await t.withIdentity(first).action(recheck, {})).toEqual({ checked: true })
    // Nothing was read, because there is no access to read with.
    expect(calls.map(call => call.endpoint)).toEqual(['token'])

    const row = await rowOf(t, shopId)
    expect(row?.tiktokReconnectRequired).toBe(true)
    // The chain is dead: keeping an envelope TikTok refuses would only look like access we have.
    expect(row?.tiktokRefreshTokenSealed).toBeUndefined()
    // The proof is dated and it happened: neither the handle nor the audit is deleted.
    expect(row?.tiktokBotHandle).toBe(HANDLE)
    expect(row?.tiktokOpenId).toBe(OPEN_ID)
    expect(row?.tiktokDisplayName).toBe(DISPLAY_NAME)
    expect(row?.tiktokVerifiedAt).toBe(VERIFIED_AT)
    expect(row?.tiktokVerifiedBy).toBe(first.tokenIdentifier)
    // The read happened, so the gate is stamped: no shop is asked twice within 24 hours to learn
    // the same revocation.
    expect(row?.tiktokCheckedAt ?? 0).toBeGreaterThan(before?.tiktokCheckedAt ?? 0)
    // Nothing of the credential survives anywhere in the row.
    expect(JSON.stringify(row)).not.toContain('refresh-1')
  })

  it('treats an envelope that does not open under its own binding as revoked', async () => {
    // A row copied from another shop: the token is real, but it was sealed for a different shop
    // and account, so this shop has no usable credential at all.
    const { t, shopId } = await seededShop({ checkedAgo: 25 * HOUR, binding: 'shop-other:open-9' })
    const calls = serve(() => rotated())

    expect(await t.withIdentity(first).action(recheck, {})).toEqual({ checked: true })
    expect(calls).toHaveLength(0)

    const row = await rowOf(t, shopId)
    expect(row?.tiktokReconnectRequired).toBe(true)
    expect(row?.tiktokRefreshTokenSealed).toBeUndefined()
    expect(row?.tiktokVerifiedAt).toBe(VERIFIED_AT)
    expect(row?.tiktokBotHandle).toBe(HANDLE)
  })
})

describe('recheck — a failure that will pass', () => {
  it('changes nothing and keeps the token when TikTok itself is failing', async () => {
    const { t, shopId } = await seededShop({ checkedAgo: 25 * HOUR })
    const before = await rowOf(t, shopId)
    serve(() => ({ status: 503, body: {} }))

    expect(await t.withIdentity(first).action(recheck, {})).toEqual({ checked: false })

    const row = await rowOf(t, shopId)
    expect(row?.tiktokRefreshTokenSealed).toBe(before?.tiktokRefreshTokenSealed)
    // No date is stamped, so the next open retries instead of waiting a day to learn nothing.
    expect(row?.tiktokCheckedAt).toBe(before?.tiktokCheckedAt)
    expect(row?.tiktokReconnectRequired).toBeUndefined()
    expect(row?.tiktokBotHandle).toBe(HANDLE)
  })

  it('changes nothing when the transport is down or the deployment has no credentials', async () => {
    const { t, shopId } = await seededShop({ checkedAgo: 25 * HOUR })
    const before = await rowOf(t, shopId)
    serve(() => ({ down: true }))

    expect(await t.withIdentity(first).action(recheck, {})).toEqual({ checked: false })
    expect((await rowOf(t, shopId))?.tiktokRefreshTokenSealed).toBe(before?.tiktokRefreshTokenSealed)

    delete process.env.TIKTOK_CLIENT_SECRET
    const calls = serve(() => rotated())
    expect(await t.withIdentity(first).action(recheck, {})).toEqual({ checked: false })
    expect(calls).toHaveLength(0)
    expect((await rowOf(t, shopId))?.tiktokCheckedAt).toBe(before?.tiktokCheckedAt)
  })

  // The refresh rotated the token before the account could be read, so the old one no longer
  // works: leaving quietly would lose the chain the next open needs. The rotated token is kept,
  // nothing else changes and no date is stamped, so the following open reads the account again.
  it('keeps the rotated token when the account could not be read, and retries later', async () => {
    const { t, shopId } = await seededShop({ checkedAgo: 25 * HOUR })
    const before = await rowOf(t, shopId)
    serve(endpoint => (endpoint === 'token' ? rotated() : { status: 500, body: {} }))

    expect(await t.withIdentity(first).action(recheck, {})).toEqual({ checked: false })

    const row = await rowOf(t, shopId)
    expect(row?.tiktokRefreshTokenSealed).not.toBe(before?.tiktokRefreshTokenSealed)
    expect(await openedToken(t, shopId)).toEqual({ ok: true, plaintext: 'refresh-2' })
    expect(row?.tiktokCheckedAt).toBe(before?.tiktokCheckedAt)
    expect(row?.tiktokReconnectRequired).toBeUndefined()
    expect(row?.tiktokDisplayName).toBe(DISPLAY_NAME)
  })
})