// @vitest-environment node
/// <reference types="vite/client" />
import { describe, expect, it } from 'vitest'
import { convexTest } from 'convex-test'
import { makeFunctionReference } from 'convex/server'
import schema from './schema'
import type { Id } from './_generated/dataModel'

const modules = { ...import.meta.glob('./**/*.ts'), './_generated/schema.ts': () => import('./schema') }

// O1 (issue #98), T1: the token-gated public read the encoder's overlay page makes, and the token
// that gates it. The references are declared here instead of read from `_generated/api.d.ts`
// because that file only gains this module on a codegen/deploy run, and this change must not
// deploy — the same pattern `products.test.ts` and `shops.test.ts` already use.
const current = makeFunctionReference<'query', { token?: string }, OverlayView>('overlay:current')
const issueToken = makeFunctionReference<'mutation', Record<string, never>, IssuedToken>('overlay:token')
const rotateToken = makeFunctionReference<'mutation', Record<string, never>, IssuedToken>('overlay:rotateToken')
// T2: the anchor is a setting, so the screen that edits it needs the owner's own write and read. The
// public `current` stays token-gated and unchanged; these two are the authenticated pair.
const readAnchor = makeFunctionReference<'query', Record<string, never>, AnchorView>('overlay:anchor')
const writeAnchor = makeFunctionReference<'mutation', { anchor: Anchor }, AnchorView>('overlay:setAnchor')
// The shop view is the authenticated read the configuration screen paints: it must never publish
// the token, which is a capability the operator copies and nobody else reads.
const shopCurrent = makeFunctionReference<'query', Record<string, never>, Record<string, unknown> | null>(
  'shops:current',
)
// The ending the operator performs (`liveIngestWrites:stopReading`), which is the write that takes
// the offer away: the case that proves the overlay and the panel answer the same live.
const stopReading = makeFunctionReference<'mutation', { liveId: Id<'lives'>; at: number }, null>(
  'liveIngestWrites:stopReading',
)

/** S7: the four approved anchors and no other value. */
type Anchor = 'footer' | 'top-center' | 'top-left' | 'top-right'
type OfferedProduct = { name: string; priceMinor: number; currency: string }
type OverlayView = { anchor: Anchor; product: OfferedProduct | null }
type AnchorView = { anchor: Anchor }
type IssuedToken = { token: string }
type LiveStatus = 'connected' | 'reconnecting' | 'offline' | 'suspended-risk' | 'disconnected' | 'ended'
type Test = ReturnType<typeof convexTest>

const ISSUER = 'https://fixture.clerk.accounts.dev'
const operator = (subject: string) => ({ issuer: ISSUER, subject, tokenIdentifier: `${ISSUER}|${subject}` })
const first = operator('user_first')
const second = operator('user_second')

// A token nobody issued: the shape of the real one (32 bytes of hex) and still not the shop's.
const strangerToken = 'ab'.repeat(32)

/**
 * A shop as the configuration screen leaves it. The overlay columns are absent unless the case
 * declares them: a shop stored before O1 carries neither, and that silence has to mean «al pie, sin
 * token todavía» instead of a row that has to be migrated before the fields can exist (S1, S7).
 */
const shopRow = (ownerId: string, overrides: Partial<{ overlayAnchor: Anchor; overlayToken: string }> = {}) => ({
  ownerId,
  name: 'Tienda Uno',
  description: 'Ropa urbana',
  categorySlugs: ['ropa-y-accesorios'],
  paymentMethodSlugs: ['nequi'],
  paymentData: [{ slug: 'nequi', value: '3001234567' }],
  whatsapp: { dialCode: '+57', number: '3001234567' },
  ...overrides,
  wizardCompletedAt: 1,
  updatedAt: 1,
})

async function seeded(overrides: Partial<{ overlayAnchor: Anchor; overlayToken: string }> = {}) {
  const t: Test = convexTest(schema, modules)
  const shopId = await t.run(async ctx => ctx.db.insert('shops', shopRow(first.tokenIdentifier, overrides)))
  return { t, shopId }
}

/** The store's token, issued the way the configuration screen does it: an authenticated mutation. */
async function issuedToken(t: Test, who = first) {
  return (await t.withIdentity(who).mutation(issueToken, {})).token
}

/**
 * A transmission of the shop. `connected` is exactly «connected and reading» in the six-value
 * vocabulary of `lib/liveConnection`, which is the state `currentLive` gates the offer on (S4).
 */
async function liveOf(t: Test, shopId: Id<'shops'>, status: LiveStatus = 'connected') {
  return await t.run(async ctx =>
    ctx.db.insert('lives', {
      shopId,
      roomId: '7665123456789012345',
      channelHandle: 'balespi.import1',
      status,
      startedAt: 1_000,
    }),
  )
}

/** One product of the shop, offered or not: the row the overlay has to read and hide. */
async function productOf(
  t: Test,
  shopId: Id<'shops'>,
  input: { name: string; priceMinor: number; description?: string; active?: boolean; order?: number },
) {
  return await t.run(async ctx =>
    ctx.db.insert('products', {
      shopId,
      name: input.name,
      description: input.description ?? 'Algodón, talla única',
      priceMinor: input.priceMinor,
      currency: 'COP',
      quantity: 3,
      active: input.active ?? false,
      order: input.order ?? 0,
      createdAt: 1,
      updatedAt: 1,
    }),
  )
}

// The code and field are the contract the overlay page translates into its own refusal, the same
// shape `shops.ts` and `lib/products.ts` publish for every other refusal.
async function rejection(run: () => Promise<unknown>) {
  try {
    await run()
  } catch (error) {
    return (error as { data?: unknown }).data
  }
  throw new Error('the backend accepted a request it had to refuse')
}

describe('overlay.current — the offered product, and nothing else (S1, S2)', () => {
  it('answers only the offered product of the shop the token names', async () => {
    const { t, shopId } = await seeded()
    const token = await issuedToken(t)
    await liveOf(t, shopId)
    await productOf(t, shopId, { name: 'Blusa lino', priceMinor: 8_990_000, description: 'Detalle que nadie ve', active: true, order: 0 })
    // A second product in the same catalogue that is not the offer: one product, never the list.
    await productOf(t, shopId, { name: 'Falda jean', priceMinor: 12_000_000, active: false, order: 1 })

    const answer = await t.query(current, { token })

    // Exactly the published shape: no description, no id, no price of another product.
    expect(Object.keys(answer).sort()).toEqual(['anchor', 'product'])
    expect(Object.keys(answer.product ?? {}).sort()).toEqual(['currency', 'name', 'priceMinor'])
    expect(answer).toEqual({
      anchor: 'footer',
      product: { name: 'Blusa lino', priceMinor: 8_990_000, currency: 'COP' },
    })
  })

  it('answers the offer of its own shop and never another shop\'s', async () => {
    const t: Test = convexTest(schema, modules)
    const mine = await t.run(async ctx => ctx.db.insert('shops', shopRow(first.tokenIdentifier)))
    const theirs = await t.run(async ctx => ctx.db.insert('shops', shopRow(second.tokenIdentifier)))
    await liveOf(t, mine, 'connected')
    await liveOf(t, theirs, 'connected')
    await productOf(t, mine, { name: 'Blusa lino', priceMinor: 8_990_000, active: true })
    await productOf(t, theirs, { name: 'Falda jean', priceMinor: 12_000_000, active: true })

    const answer = await t.query(current, { token: await issuedToken(t, first) })

    expect(answer.product).toEqual({ name: 'Blusa lino', priceMinor: 8_990_000, currency: 'COP' })
    // And the other shop's token still answers only that other shop.
    expect((await t.query(current, { token: await issuedToken(t, second) })).product).toEqual({
      name: 'Falda jean',
      priceMinor: 12_000_000,
      currency: 'COP',
    })
  })
})

describe('overlay.current — when there is nothing to show (S2, S4)', () => {
  it('answers no product when the shop is offering none', async () => {
    const { t, shopId } = await seeded()
    const token = await issuedToken(t)
    await liveOf(t, shopId)
    // A catalogue with nothing offered: the ordinary state, not an error (S6 of the catalogue).
    await productOf(t, shopId, { name: 'Blusa lino', priceMinor: 8_990_000 })

    expect(await t.query(current, { token })).toEqual({ anchor: 'footer', product: null })
  })

  it('answers no product when the live that justified the offer has ended', async () => {
    const { t, shopId } = await seeded()
    const token = await issuedToken(t)
    const liveId = await liveOf(t, shopId)
    await productOf(t, shopId, { name: 'Blusa lino', priceMinor: 8_990_000, active: true })
    expect((await t.query(current, { token })).product).not.toBeNull()

    // The ending the operator performs. It clears the offer in the same transaction, so the overlay
    // and the panel agree because they read the same write.
    await t.mutation(stopReading, { liveId, at: 2_000 })

    expect(await t.query(current, { token })).toEqual({ anchor: 'footer', product: null })
  })

  const notReading: LiveStatus[] = ['reconnecting', 'offline', 'ended', 'disconnected', 'suspended-risk']

  it.each(notReading)(
    'answers no product when the newest transmission is %s',
    async status => {
      const { t, shopId } = await seeded()
      const token = await issuedToken(t)
      await liveOf(t, shopId, status)
      // A row that still carries the flag with no live being read is data the domain forbids (S9 of
      // the catalogue): the live gate, not only the flag, is what the overlay reads.
      await productOf(t, shopId, { name: 'Blusa lino', priceMinor: 8_990_000, active: true })

      expect(await t.query(current, { token })).toEqual({ anchor: 'footer', product: null })
    },
  )

  it('answers no product when the shop has no transmission at all', async () => {
    const { t, shopId } = await seeded()
    const token = await issuedToken(t)
    await productOf(t, shopId, { name: 'Blusa lino', priceMinor: 8_990_000, active: true })

    expect(await t.query(current, { token })).toEqual({ anchor: 'footer', product: null })
  })
})

describe('overlay.current — a token is the only way in (S1)', () => {
  it('refuses a token no shop carries with the stable code and no data', async () => {
    const { t, shopId } = await seeded()
    await issuedToken(t)
    await liveOf(t, shopId)
    await productOf(t, shopId, { name: 'Blusa lino', priceMinor: 8_990_000, active: true })

    expect(await rejection(() => t.query(current, { token: strangerToken }))).toEqual({
      code: 'overlay-token-unknown',
      field: 'token',
    })
  })

  it('refuses a missing or blank token with the same code', async () => {
    const { t, shopId } = await seeded()
    await issuedToken(t)
    await liveOf(t, shopId)
    await productOf(t, shopId, { name: 'Blusa lino', priceMinor: 8_990_000, active: true })

    for (const args of [{}, { token: '' }, { token: '   ' }]) {
      expect(await rejection(() => t.query(current, args))).toEqual({
        code: 'overlay-token-unknown',
        field: 'token',
      })
    }
  })

  it('refuses every token of a shop that was never issued one', async () => {
    const { t, shopId } = await seeded()
    await liveOf(t, shopId)
    await productOf(t, shopId, { name: 'Blusa lino', priceMinor: 8_990_000, active: true })

    // Nothing is issued yet, so there is no capability that reaches the shop's offer.
    expect(await rejection(() => t.query(current, { token: strangerToken }))).toEqual({
      code: 'overlay-token-unknown',
      field: 'token',
    })
  })
})

describe('the shop\'s overlay token (S1)', () => {
  it('issues an unguessable token the authenticated owner can read again', async () => {
    const { t } = await seeded()

    const issued = await issuedToken(t)

    // 32 bytes of the platform's CSPRNG, hex-encoded: 64 characters and no counter anywhere.
    expect(issued).toMatch(/^[0-9a-f]{64}$/)
    // Reading it again is the same value, not a second capability: the screen copies one URL.
    expect(await issuedToken(t)).toBe(issued)
    const rows = await t.run(async ctx => ctx.db.query('shops').collect())
    expect(rows[0].overlayToken).toBe(issued)
  })

  it('gives each shop a token of its own', async () => {
    const t: Test = convexTest(schema, modules)
    await t.run(async ctx => ctx.db.insert('shops', shopRow(first.tokenIdentifier)))
    await t.run(async ctx => ctx.db.insert('shops', shopRow(second.tokenIdentifier)))

    expect(await issuedToken(t, first)).not.toBe(await issuedToken(t, second))
  })

  it('refuses an anonymous caller and writes nothing', async () => {
    const { t } = await seeded()

    await expect(t.mutation(issueToken, {})).rejects.toThrow('Unauthorized')
    await expect(t.mutation(rotateToken, {})).rejects.toThrow('Unauthorized')
    const rows = await t.run(async ctx => ctx.db.query('shops').collect())
    expect(rows[0].overlayToken).toBeUndefined()
  })

  it('rotates the token, and the previous one stops working', async () => {
    const { t, shopId } = await seeded()
    const before = await issuedToken(t)
    await liveOf(t, shopId)
    await productOf(t, shopId, { name: 'Blusa lino', priceMinor: 8_990_000, active: true })
    expect((await t.query(current, { token: before })).product).not.toBeNull()

    const after = (await t.withIdentity(first).mutation(rotateToken, {})).token

    expect(after).toMatch(/^[0-9a-f]{64}$/)
    expect(after).not.toBe(before)
    expect(await rejection(() => t.query(current, { token: before }))).toEqual({
      code: 'overlay-token-unknown',
      field: 'token',
    })
    expect((await t.query(current, { token: after })).product).toEqual({
      name: 'Blusa lino',
      priceMinor: 8_990_000,
      currency: 'COP',
    })
  })
})

describe('the anchor is the shop\'s setting (S7)', () => {
  it('reads a shop that never declared one as «al pie»', async () => {
    const { t } = await seeded()
    const token = await issuedToken(t)

    expect((await t.query(current, { token })).anchor).toBe('footer')
    // A reading and not a write: the row keeps the silence it was created with.
    const rows = await t.run(async ctx => ctx.db.query('shops').collect())
    expect(rows[0].overlayAnchor).toBeUndefined()
  })

  const anchors: Anchor[] = ['footer', 'top-center', 'top-left', 'top-right']

  it.each(anchors)(
    'round-trips the anchor %s',
    async anchor => {
      const { t, shopId } = await seeded({ overlayAnchor: anchor })
      const token = await issuedToken(t)
      await liveOf(t, shopId)
      await productOf(t, shopId, { name: 'Blusa lino', priceMinor: 8_990_000, active: true })

      expect(await t.query(current, { token })).toEqual({
        anchor,
        product: { name: 'Blusa lino', priceMinor: 8_990_000, currency: 'COP' },
      })
    },
  )
})

describe('the token never leaves the owner\'s reach (S1)', () => {
  it('is absent from the shop view the screens read', async () => {
    const { t } = await seeded()
    await issuedToken(t)

    const shop = await t.withIdentity(first).query(shopCurrent, {})

    expect(shop).not.toHaveProperty('overlayToken')
  })

  it('is absent from the anchor read the settings screen makes', async () => {
    const { t } = await seeded()
    await issuedToken(t)

    // The screen that edits the position is the owner's, and all it needs is the position: the
    // capability that reads the offer never travels to a form that does not use it.
    expect(await t.withIdentity(first).query(readAnchor, {})).toEqual({ anchor: 'footer' })
  })

  it('is absent from the public answer the overlay page receives', async () => {
    const { t, shopId } = await seeded()
    const token = await issuedToken(t)
    await liveOf(t, shopId)
    await productOf(t, shopId, { name: 'Blusa lino', priceMinor: 8_990_000, active: true })

    const answer = await t.query(current, { token })

    expect(answer).not.toHaveProperty('token')
    expect(JSON.stringify(answer)).not.toContain(token)
  })
})
// T2: the configuration screen needs to read the anchor the shop declared and to write a new one, and
// both are the owner's alone. `shops:current` deliberately publishes neither, so the pair lives here,
// beside the public read that draws the setting, and it can only ever reach the caller's own shop:
// no argument names a shop.
describe('the anchor is a setting its owner writes (S7)', () => {
  const anchors: Anchor[] = ['footer', 'top-center', 'top-left', 'top-right']

  it('persists the anchor for the caller\'s own shop and answers what was stored', async () => {
    const { t } = await seeded()

    const saved = await t.withIdentity(first).mutation(writeAnchor, { anchor: 'top-center' })

    expect(saved).toEqual({ anchor: 'top-center' })
    const rows = await t.run(async ctx => ctx.db.query('shops').collect())
    expect(rows[0].overlayAnchor).toBe('top-center')
    // The settings screen reads it back from the database, not from the answer of its own write.
    expect(await t.withIdentity(first).query(readAnchor, {})).toEqual({ anchor: 'top-center' })
  })

  it('reaches the public read the encoder composes: one setting, one drawing', async () => {
    const { t, shopId } = await seeded()
    const token = await issuedToken(t)
    await liveOf(t, shopId)
    await productOf(t, shopId, { name: 'Blusa lino', priceMinor: 8_990_000, active: true })
    expect((await t.query(current, { token })).anchor).toBe('footer')

    await t.withIdentity(first).mutation(writeAnchor, { anchor: 'top-left' })

    expect(await t.query(current, { token })).toEqual({
      anchor: 'top-left',
      product: { name: 'Blusa lino', priceMinor: 8_990_000, currency: 'COP' },
    })
  })

  it.each(anchors)(
    'round-trips the anchor %s through the write and both reads',
    async anchor => {
      const { t, shopId } = await seeded()
      const token = await issuedToken(t)
      await liveOf(t, shopId)

      await t.withIdentity(first).mutation(writeAnchor, { anchor })

      const rows = await t.run(async ctx => ctx.db.query('shops').collect())
      expect(rows[0].overlayAnchor).toBe(anchor)
      expect(await t.withIdentity(first).query(readAnchor, {})).toEqual({ anchor })
      expect((await t.query(current, { token })).anchor).toBe(anchor)
    },
  )

  it('reads a shop that never declared one as «al pie» and writes nothing', async () => {
    const { t } = await seeded()

    expect(await t.withIdentity(first).query(readAnchor, {})).toEqual({ anchor: 'footer' })

    // A reading, not a write: the row keeps the silence it was created with, so no shop had to be
    // migrated before the setting could exist.
    const rows = await t.run(async ctx => ctx.db.query('shops').collect())
    expect(rows[0].overlayAnchor).toBeUndefined()
    expect(rows[0].updatedAt).toBe(1)
  })

  it('writes only the anchor: no other column of the shop moves', async () => {
    const { t } = await seeded()
    const token = await issuedToken(t)

    await t.withIdentity(first).mutation(writeAnchor, { anchor: 'top-right' })

    const rows = await t.run(async ctx => ctx.db.query('shops').collect())
    expect(rows[0].overlayAnchor).toBe('top-right')
    // The setting is not a re-save of the shop: the catalogue references, the contact and the
    // channel it already declared are exactly what they were, and the capability is untouched.
    expect(rows[0].name).toBe('Tienda Uno')
    expect(rows[0].categorySlugs).toEqual(['ropa-y-accesorios'])
    expect(rows[0].paymentData).toEqual([{ slug: 'nequi', value: '3001234567' }])
    expect(rows[0].overlayToken).toBe(token)
  })

  it('refuses a caller that does not own the shop and leaves that shop untouched', async () => {
    const t: Test = convexTest(schema, modules)
    await t.run(async ctx => ctx.db.insert('shops', shopRow(first.tokenIdentifier)))
    await t.run(async ctx => ctx.db.insert('shops', shopRow(second.tokenIdentifier)))

    // The second operator's write lands on the second operator's shop, and only there: the shop the
    // caller does not own is not reachable by any argument of this mutation.
    await t.withIdentity(second).mutation(writeAnchor, { anchor: 'top-right' })

    const rows = await t.run(async ctx => ctx.db.query('shops').collect())
    const mine = rows.find(row => row.ownerId === first.tokenIdentifier)
    const theirs = rows.find(row => row.ownerId === second.tokenIdentifier)
    expect(mine?.overlayAnchor).toBeUndefined()
    expect(theirs?.overlayAnchor).toBe('top-right')
    expect(await t.withIdentity(first).query(readAnchor, {})).toEqual({ anchor: 'footer' })
  })

  it('refuses an operator with no shop, and an anonymous caller, writing nothing', async () => {
    const { t } = await seeded()

    expect(await rejection(() => t.withIdentity(second).mutation(writeAnchor, { anchor: 'top-left' }))).toEqual({
      code: 'shop-not-found',
      field: 'shopId',
    })
    await expect(t.mutation(writeAnchor, { anchor: 'top-left' })).rejects.toThrow('Unauthorized')
    await expect(t.query(readAnchor, {})).rejects.toThrow('Unauthorized')

    const rows = await t.run(async ctx => ctx.db.query('shops').collect())
    expect(rows[0].overlayAnchor).toBeUndefined()
  })

  it('refuses an anchor outside the four approved ones and writes nothing', async () => {
    const { t } = await seeded()

    // S7 closes the list: a fifth position is a drawing nobody approved, not a value to store.
    await expect(
      t.withIdentity(first).mutation(writeAnchor, { anchor: 'bottom-left' as unknown as Anchor }),
    ).rejects.toThrow()

    const rows = await t.run(async ctx => ctx.db.query('shops').collect())
    expect(rows[0].overlayAnchor).toBeUndefined()
  })
})
