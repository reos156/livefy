// @vitest-environment node
/// <reference types="vite/client" />
import { describe, expect, it } from 'vitest'
import { convexTest } from 'convex-test'
import { makeFunctionReference } from 'convex/server'
import schema from './schema'
import type { Id } from './_generated/dataModel'

const modules = { ...import.meta.glob('./**/*.ts'), './_generated/schema.ts': () => import('./schema') }

// P1 (issue #74): the shop's own catalogue. The references are declared here instead of read from
// `_generated/api.d.ts` because that file only gains this module on a codegen/deploy run, and this
// change must not deploy — the same pattern `liveFeed.test.ts` and `shops.test.ts` already use.
type Product = {
  productId: Id<'products'>
  name: string
  description: string
  priceMinor: number
  currency: string
  quantity: number
  active: boolean
}

// What the operator states about a product. The currency is deliberately not among it (S11): it
// belongs to the shop and the backend writes it from there, so a client that still sends one is
// carrying a value nothing reads. These references tolerate the field for exactly that test — the
// point is that sending it moves nothing, not that the call is refused at the transport.
type ProductInput = { name: string; description: string; priceMinor: number; quantity: number }
type ClientProductInput = ProductInput & { currency?: string }

// P2 (issue #75): the row the master-detail screen reads. It is the same shape the column reads
// plus the archive mark, which is what lets the screen tell «Ofreciéndose», «En catálogo» and
// «Archivado» apart (S3): `null` is a current product, a number is when it was archived.
type CatalogueProduct = Product & { archivedAt: number | null }

// The six states a transmission can be in, as `lib/liveConnection` publishes them: the catalogue
// reads the same names and invents none (S9).
type LiveStatus = 'connected' | 'reconnecting' | 'offline' | 'suspended-risk' | 'disconnected' | 'ended'

const list = makeFunctionReference<'query', Record<string, never>, Product[]>('products:list')
const catalogue = makeFunctionReference<'query', Record<string, never>, CatalogueProduct[]>('products:catalogue')
const create = makeFunctionReference<'mutation', ClientProductInput, Product>('products:create')
const update = makeFunctionReference<'mutation', ClientProductInput & { productId: Id<'products'> }, Product>('products:update')
const activate = makeFunctionReference<'mutation', { productId: Id<'products'> }, Product>('products:activate')
const deactivate = makeFunctionReference<'mutation', { productId: Id<'products'> }, Product>('products:deactivate')
const archive = makeFunctionReference<'mutation', { productId: Id<'products'> }, Product>('products:archive')
const restore = makeFunctionReference<'mutation', { productId: Id<'products'> }, CatalogueProduct>('products:restore')
// S9.4 (L13): the one-off correction of offers written before the rule. Internal and
// argument-free, so it is declared here the way the other references are.
const clearOffersWithoutLive = makeFunctionReference<
  'mutation',
  Record<string, never>,
  { cleared: number; shops: number }
>('products:clearOffersWithoutLive')
// B1 (issue #82), S5: the ending the operator performs, which is the write that takes the offer
// away (`clearOffer`) — the case that proves the edit refusal is temporary and not a lock.
const stopReading = makeFunctionReference<'mutation', { liveId: Id<'lives'>; at: number }, null>(
  'liveIngestWrites:stopReading',
)

const ISSUER = 'https://fixture.clerk.accounts.dev'
const operator = (subject: string) => ({ issuer: ISSUER, subject, tokenIdentifier: `${ISSUER}|${subject}` })
const first = operator('user_first')
const second = operator('user_second')

type Test = ReturnType<typeof convexTest>

const shopRow = (ownerId: string, currency?: string) => ({
  ownerId,
  name: 'Tienda Uno',
  description: 'Ropa urbana',
  categorySlugs: ['ropa-y-accesorios'],
  paymentMethodSlugs: ['nequi'],
  paymentData: [{ slug: 'nequi', value: '3001234567' }],
  whatsapp: { dialCode: '+57', number: '3001234567' },
  // Absent unless a case declares it: a shop that never declared a currency is the ordinary one,
  // and it is the fixture that proves the default is a reading and not a stored value (S11).
  ...(currency === undefined ? {} : { currency }),
  wizardCompletedAt: 1,
  updatedAt: 1,
})

// One shop per operator, written the way the projection tests write them: the catalogue resolves
// its shop from the identity, so the fixture only has to put the rows there. The currency is the
// shop's and only the shop's (S11), so a case that needs a non-default one declares it here.
async function seeded(currency?: string) {
  const t: Test = convexTest(schema, modules)
  const shopId = await t.run(async ctx => ctx.db.insert('shops', shopRow(first.tokenIdentifier, currency)))
  return { t, shopId }
}

async function twoShops() {
  const t: Test = convexTest(schema, modules)
  const mine = await t.run(async ctx => ctx.db.insert('shops', shopRow(first.tokenIdentifier)))
  const theirs = await t.run(async ctx => ctx.db.insert('shops', shopRow(second.tokenIdentifier)))
  return { t, mine, theirs }
}

/**
 * A transmission of the shop (S9). `connected` is exactly «connected and reading» in the six-value
 * vocabulary of `lib/liveConnection` — the state `liveIngestWrites` writes when the handshake
 * arrives — so the fixture writes the stored half of what the panel's own gate reads from main.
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

// The transmission states that are not «connected and reading»: the attempt, and the four endings
// of the one list in `lib/liveConnection` (`reconnecting` retries; the other four do not).
const notReading: LiveStatus[] = ['reconnecting', 'offline', 'ended', 'disconnected', 'suspended-risk']

/**
 * A product row written by hand. The data the rule forbids — an offer with no live — can only be
 * represented by a write that bypassed `activate`, which is exactly what a row stored before S9
 * is, and it is also what the one-off correction below has to find.
 */
async function stored(
  t: Test,
  shopId: Id<'shops'>,
  input: ProductInput,
  overrides: { active?: boolean; order?: number } = {},
) {
  const productId = await t.run(async ctx =>
    ctx.db.insert('products', {
      shopId,
      ...input,
      currency: 'COP',
      active: overrides.active ?? false,
      order: overrides.order ?? 0,
      createdAt: 1,
      updatedAt: 1,
    }),
  )
  const row = await t.run(async ctx => ctx.db.get(productId))
  if (row === null) throw new Error('the fixture row was not stored')
  return row
}

// 89.900 COP, stored as the integer the backend keeps: prices are minor units, never a decimal a
// floating point could round (S7). The currency is not stated here — the shop decides it (S11) —
// and the quantity is the units on hand, a count and not an amount (S12).
const camisa: ProductInput = {
  name: 'Camisa de lino',
  description: 'Talla M, color arena',
  priceMinor: 8_990_000,
  quantity: 12,
}
const pantalon: ProductInput = {
  name: 'Pantalón sastre',
  description: 'Talla 32, color negro',
  priceMinor: 12_500_000,
  quantity: 4,
}

/** Every stored row of the table, which is what "nothing was written" is checked against. */
async function rows(t: Test) {
  return await t.run(async ctx => ctx.db.query('products').collect())
}

// The code and field are the contract the screen translates into operator copy, exactly as
// `shops.test.ts` reads them.
async function rejection(run: () => Promise<unknown>) {
  try {
    await run()
  } catch (error) {
    return (error as { data?: unknown }).data
  }
  throw new Error('the backend accepted a request it had to refuse')
}

describe('products — identity and ownership (S8)', () => {
  it('rejects anonymous callers on the list and on every mutation', async () => {
    const { t, shopId } = await seeded()
    const productId = await t.run(async ctx =>
      ctx.db.insert('products', {
        shopId,
        name: 'Camisa de lino',
        description: 'Talla M',
        priceMinor: 8_990_000,
        currency: 'COP',
        active: false,
        order: 0,
        createdAt: 1,
        updatedAt: 1,
      }),
    )

    await expect(t.query(list, {})).rejects.toThrow('Unauthorized')
    await expect(t.query(catalogue, {})).rejects.toThrow('Unauthorized')
    await expect(t.mutation(create, camisa)).rejects.toThrow('Unauthorized')
    await expect(t.mutation(update, { ...camisa, productId })).rejects.toThrow('Unauthorized')
    await expect(t.mutation(activate, { productId })).rejects.toThrow('Unauthorized')
    await expect(t.mutation(deactivate, { productId })).rejects.toThrow('Unauthorized')
    await expect(t.mutation(archive, { productId })).rejects.toThrow('Unauthorized')
    await expect(t.mutation(restore, { productId })).rejects.toThrow('Unauthorized')
  })

  it('lists only the calling shop\'s catalogue', async () => {
    const { t } = await twoShops()
    await t.withIdentity(first).mutation(create, camisa)
    await t.withIdentity(second).mutation(create, pantalon)

    expect((await t.withIdentity(first).query(list, {})).map(row => row.name)).toEqual(['Camisa de lino'])
    expect((await t.withIdentity(second).query(list, {})).map(row => row.name)).toEqual(['Pantalón sastre'])
  })

  it('reads only the calling shop\'s catalogue, archived rows included', async () => {
    const { t } = await twoShops()
    const retired = await t.withIdentity(first).mutation(create, camisa)
    await t.withIdentity(first).mutation(archive, { productId: retired.productId })
    await t.withIdentity(second).mutation(create, pantalon)

    // S7: the archived row of a shop belongs to that shop and to no one else; the screen's view of
    // the catalogue cannot become a way of reading another shop's history.
    expect((await t.withIdentity(first).query(catalogue, {})).map(row => row.name)).toEqual(['Camisa de lino'])
    expect((await t.withIdentity(second).query(catalogue, {})).map(row => row.name)).toEqual(['Pantalón sastre'])
  })

  it('refuses another shop\'s product on every mutation and leaves the row untouched', async () => {
    const { t } = await twoShops()
    const mine = await t.withIdentity(first).mutation(create, camisa)
    const before = await rows(t)

    const refusals = [
      await rejection(() => t.withIdentity(second).mutation(update, { ...pantalon, productId: mine.productId })),
      await rejection(() => t.withIdentity(second).mutation(activate, { productId: mine.productId })),
      await rejection(() => t.withIdentity(second).mutation(archive, { productId: mine.productId })),
    ]

    for (const refusal of refusals) expect(refusal).toEqual({ code: 'product-not-found', field: 'productId' })
    expect(await rows(t)).toEqual(before)
    expect(await t.withIdentity(first).query(list, {})).toEqual([mine])
  })
})

describe('products.create — the catalogue row (S1, S7)', () => {
  it('stores the product of the calling shop, priced in minor units and inactive until it is offered', async () => {
    const { t, shopId } = await seeded()

    const created = await t.withIdentity(first).mutation(create, camisa)

    expect(created).toMatchObject({ ...camisa, active: false })
    const stored = await rows(t)
    expect(stored).toHaveLength(1)
    expect(stored[0]).toMatchObject({
      shopId,
      name: 'Camisa de lino',
      priceMinor: 8_990_000,
      currency: 'COP',
      // S6: creating is not offering, so a create never changes which product is on offer.
      active: false,
      order: 0,
    })
    expect(typeof stored[0].createdAt).toBe('number')
    expect(typeof stored[0].updatedAt).toBe('number')
    // S9: a live row carries no mark; that is what distinguishes it from an archived one.
    expect(stored[0].archivedAt).toBeUndefined()
  })

  it('trims the operator input before storing it', async () => {
    const { t } = await seeded()

    const created = await t.withIdentity(first).mutation(create, {
      name: '  Camisa de lino  ',
      description: '  Talla M, color arena  ',
      priceMinor: 8_990_000,
      quantity: 12,
    })

    expect(created).toMatchObject({
      name: 'Camisa de lino',
      description: 'Talla M, color arena',
      quantity: 12,
    })
  })

  it('appends each product after the ones already stored, in presentation order', async () => {
    const { t } = await seeded()
    const caller = t.withIdentity(first)

    await caller.mutation(create, camisa)
    await caller.mutation(create, pantalon)
    await caller.mutation(create, { ...camisa, name: 'Cinturón de cuero' })

    expect((await caller.query(list, {})).map(row => row.name)).toEqual([
      'Camisa de lino',
      'Pantalón sastre',
      'Cinturón de cuero',
    ])
    expect((await rows(t)).map(row => row.order)).toEqual([0, 1, 2])
  })
})

describe('the currency belongs to the shop, not to the product (S11)', () => {
  it('prices the product in the default currency when the shop declared none', async () => {
    const { t } = await seeded()

    const created = await t.withIdentity(first).mutation(create, camisa)

    // Absent on the shop is a shop that never declared one: the catalogue still has to name a
    // currency, and `COP` is the one it stands for.
    expect(created.currency).toBe('COP')
    expect((await rows(t))[0].currency).toBe('COP')
  })

  it('inherits the currency the shop declared instead of the default', async () => {
    const { t } = await seeded('MXN')

    const created = await t.withIdentity(first).mutation(create, camisa)

    expect(created.currency).toBe('MXN')
    expect((await rows(t))[0].currency).toBe('MXN')
    expect((await t.withIdentity(first).query(list, {}))[0].currency).toBe('MXN')
  })

  it('ignores a currency the client sends, on a create and on an edit', async () => {
    const { t } = await seeded()
    const caller = t.withIdentity(first)

    const created = await caller.mutation(create, { ...camisa, currency: 'USD' })
    expect(created.currency).toBe('COP')

    const edited = await caller.mutation(update, {
      ...pantalon,
      productId: created.productId,
      currency: 'EUR',
    })

    // The stored value is the shop's on both paths: a client cannot choose it, so the only thing
    // its field can do is be ignored — the row keeps the currency the shop priced it in.
    expect(edited.currency).toBe('COP')
    expect((await rows(t)).map(row => row.currency)).toEqual(['COP'])
  })

  it('keeps the currency a product was created in when the shop changes, and gives the new one to the next product', async () => {
    const { t, shopId } = await seeded('MXN')
    const caller = t.withIdentity(first)
    const recordedInMxn = await caller.mutation(create, camisa)
    expect(recordedInMxn.currency).toBe('MXN')

    // The shop's configuration is where the currency is decided, but a price is a number in the
    // money it was recorded in: re-labelling it is showing a wrong amount, because nothing here
    // converts a single unit. So an edit keeps the stored code, and only a new product is priced
    // in whatever the shop trades in by then.
    await t.run(async ctx => ctx.db.patch(shopId, { currency: 'BRL' }))
    const edited = await caller.mutation(update, { ...pantalon, productId: recordedInMxn.productId })

    expect(edited).toMatchObject({ productId: recordedInMxn.productId, currency: 'MXN' })
    const stored = await rows(t)
    expect(stored[0].currency).toBe('MXN')

    const recordedInBrl = await caller.mutation(create, { ...camisa, name: 'Cinturón de cuero' })

    expect(recordedInBrl.currency).toBe('BRL')
    expect((await rows(t)).map(row => row.currency)).toEqual(['MXN', 'BRL'])
  })
})

describe('the units on hand (S12)', () => {
  it('stores the quantity and publishes it in the view', async () => {
    const { t } = await seeded()
    const caller = t.withIdentity(first)

    const created = await caller.mutation(create, camisa)

    expect(created.quantity).toBe(12)
    expect((await rows(t))[0].quantity).toBe(12)
    expect(await caller.query(list, {})).toEqual([created])
  })

  it('accepts zero as a product with no stock, which is not the same as no quantity', async () => {
    const { t } = await seeded()

    const created = await t.withIdentity(first).mutation(create, { ...camisa, quantity: 0 })

    expect(created.quantity).toBe(0)
    expect((await rows(t))[0].quantity).toBe(0)
  })

  it('rewrites the quantity on an edit', async () => {
    const { t } = await seeded()
    const caller = t.withIdentity(first)
    const created = await caller.mutation(create, camisa)

    const edited = await caller.mutation(update, { ...pantalon, productId: created.productId })

    expect(edited.quantity).toBe(4)
    expect((await rows(t))[0].quantity).toBe(4)
  })

  it('reads a product stored before the field existed as zero without rewriting the row', async () => {
    const { t, shopId } = await seeded()
    // A row written before S12: no quantity at all, which is a different fact from zero units and
    // the reason the column is optional. Reading the catalogue must not invent a write either.
    await t.run(async ctx =>
      ctx.db.insert('products', {
        shopId,
        name: 'Camisa de lino',
        description: 'Talla M',
        priceMinor: 8_990_000,
        currency: 'COP',
        active: false,
        order: 0,
        createdAt: 1,
        updatedAt: 1,
      }),
    )

    const listed = await t.withIdentity(first).query(list, {})

    expect(listed).toHaveLength(1)
    expect(listed[0].quantity).toBe(0)
    expect((await rows(t))[0].quantity).toBeUndefined()
  })
})

describe('invalid input is refused without writing (S7)', () => {
  it.each([
    ['an empty name', { name: '' }, { code: 'product-name-required', field: 'name' }],
    ['a blank name', { name: '   ' }, { code: 'product-name-required', field: 'name' }],
    ['a name beyond its bound', { name: 'x'.repeat(81) }, { code: 'product-field-too-long', field: 'name' }],
    ['a description beyond its bound', { description: 'x'.repeat(501) }, { code: 'product-field-too-long', field: 'description' }],
    ['a price of zero', { priceMinor: 0 }, { code: 'product-price-invalid', field: 'priceMinor' }],
    ['a negative price', { priceMinor: -8_990_000 }, { code: 'product-price-invalid', field: 'priceMinor' }],
    ['a fractional price', { priceMinor: 8_990_000.5 }, { code: 'product-price-invalid', field: 'priceMinor' }],
    ['a price above the bound', { priceMinor: 1_000_000_001 }, { code: 'product-price-invalid', field: 'priceMinor' }],
    ['a negative quantity', { quantity: -1 }, { code: 'product-quantity-invalid', field: 'quantity' }],
    ['a fractional quantity', { quantity: 2.5 }, { code: 'product-quantity-invalid', field: 'quantity' }],
    ['a quantity of one hundred thousand and one', { quantity: 100_001 }, { code: 'product-quantity-invalid', field: 'quantity' }],
  ])('rejects %s and leaves the catalogue empty', async (_case, invalid, expected) => {
    const { t } = await seeded()

    expect(await rejection(() => t.withIdentity(first).mutation(create, { ...camisa, ...invalid }))).toEqual(expected)
    expect(await rows(t)).toEqual([])
    expect(await t.withIdentity(first).query(list, {})).toEqual([])
  })

  it('rejects an invalid edit and leaves the stored product exactly as it was', async () => {
    const { t } = await seeded()
    const caller = t.withIdentity(first)
    const stored = await caller.mutation(create, camisa)
    const before = await rows(t)

    expect(await rejection(() => caller.mutation(update, { ...camisa, productId: stored.productId, name: '  ' })))
      .toEqual({ code: 'product-name-required', field: 'name' })
    expect(await rejection(() => caller.mutation(update, { ...camisa, productId: stored.productId, priceMinor: 8_990_000.5 })))
      .toEqual({ code: 'product-price-invalid', field: 'priceMinor' })
    expect(await rejection(() => caller.mutation(update, { ...camisa, productId: stored.productId, quantity: -3 })))
      .toEqual({ code: 'product-quantity-invalid', field: 'quantity' })

    expect(await rows(t)).toEqual(before)
    expect(await caller.query(list, {})).toEqual([stored])
  })

  it('stores an edited product with its new values and keeps the shop it belongs to', async () => {
    const { t, shopId } = await seeded()
    const caller = t.withIdentity(first)
    const created = await caller.mutation(create, camisa)

    const edited = await caller.mutation(update, { ...pantalon, productId: created.productId })

    expect(edited).toMatchObject({ productId: created.productId, ...pantalon, active: false })
    const stored = await rows(t)
    expect(stored).toHaveLength(1)
    expect(stored[0]).toMatchObject({ shopId, name: 'Pantalón sastre', priceMinor: 12_500_000 })
    expect(stored[0].archivedAt).toBeUndefined()
  })
})

describe('one product on offer per shop (S6)', () => {
  it('steps the previous product down in the same mutation, so exactly one stays active', async () => {
    const { t, shopId } = await seeded()
    await liveOf(t, shopId)
    const caller = t.withIdentity(first)
    const one = await caller.mutation(create, camisa)
    const two = await caller.mutation(create, pantalon)

    await caller.mutation(activate, { productId: one.productId })
    expect((await rows(t)).filter(row => row.active).map(row => row.name)).toEqual(['Camisa de lino'])

    const activated = await caller.mutation(activate, { productId: two.productId })

    expect(activated).toMatchObject({ productId: two.productId, active: true })
    const active = (await rows(t)).filter(row => row.active)
    expect(active).toHaveLength(1)
    expect(active[0].name).toBe('Pantalón sastre')
    expect((await caller.query(list, {})).map(row => [row.name, row.active])).toEqual([
      ['Camisa de lino', false],
      ['Pantalón sastre', true],
    ])
  })

  it('steps down an active product of the same shop only, never touching another shop\'s offer', async () => {
    const { t, mine: myShop, theirs: theirShop } = await twoShops()
    await liveOf(t, myShop)
    await liveOf(t, theirShop)
    const theirs = await t.withIdentity(second).mutation(create, pantalon)
    await t.withIdentity(second).mutation(activate, { productId: theirs.productId })
    const mine = await t.withIdentity(first).mutation(create, camisa)

    await t.withIdentity(first).mutation(activate, { productId: mine.productId })

    expect((await rows(t)).filter(row => row.active).map(row => row.name).sort()).toEqual([
      'Camisa de lino',
      'Pantalón sastre',
    ])
  })

  it('refuses to offer an archived product and changes nothing', async () => {
    const { t } = await seeded()
    const caller = t.withIdentity(first)
    const created = await caller.mutation(create, camisa)
    await caller.mutation(archive, { productId: created.productId })
    const before = await rows(t)

    expect(await rejection(() => caller.mutation(activate, { productId: created.productId })))
      .toEqual({ code: 'product-archived', field: 'productId' })
    expect(await rows(t)).toEqual(before)
  })
})

describe('leaving the offer without losing the product (S3, S5, S6)', () => {
  it('leaves the shop offering nothing and keeps the row in the catalogue', async () => {
    const { t, shopId } = await seeded()
    await liveOf(t, shopId)
    const caller = t.withIdentity(first)
    const created = await caller.mutation(create, camisa)
    await caller.mutation(activate, { productId: created.productId })

    const deactivated = await caller.mutation(deactivate, { productId: created.productId })

    expect(deactivated).toMatchObject({ productId: created.productId, name: 'Camisa de lino', active: false })
    // S5: zero products on offer is the state the empty ficha paints, not an error and not a row
    // that disappears — the product is still in the catalogue the list reads.
    const stored = await rows(t)
    expect(stored).toHaveLength(1)
    expect(stored[0]).toMatchObject({ shopId, name: 'Camisa de lino', active: false })
    expect(stored[0].archivedAt).toBeUndefined()
    expect(await caller.query(list, {})).toEqual([deactivated])
  })

  it('succeeds without a second write when the product is already not being offered', async () => {
    const { t } = await seeded()
    const caller = t.withIdentity(first)
    const created = await caller.mutation(create, camisa)
    // A product that was never offered: the screen's meaning is "stop offering", so this is a
    // success and the answer is the stored row, not a refusal.
    expect(await caller.mutation(deactivate, { productId: created.productId }))
      .toMatchObject({ productId: created.productId, active: false })
    const before = await rows(t)

    const again = await caller.mutation(deactivate, { productId: created.productId })

    expect(again).toMatchObject({ productId: created.productId, active: false })
    // Not one field moved, `updatedAt` included: a no-op that rewrote the row would make the second
    // click look like an edit the operator never made.
    expect(await rows(t)).toEqual(before)
  })

  it('refuses another shop\'s product and leaves the row untouched', async () => {
    const { t, mine: myShop } = await twoShops()
    await liveOf(t, myShop)
    const mine = await t.withIdentity(first).mutation(create, camisa)
    await t.withIdentity(first).mutation(activate, { productId: mine.productId })
    const before = await rows(t)

    expect(await rejection(() => t.withIdentity(second).mutation(deactivate, { productId: mine.productId })))
      .toEqual({ code: 'product-not-found', field: 'productId' })
    expect(await rows(t)).toEqual(before)
    expect(await t.withIdentity(first).query(list, {})).toEqual([{ ...mine, active: true }])
  })

  it('refuses an archived product and changes nothing', async () => {
    const { t } = await seeded()
    const caller = t.withIdentity(first)
    const created = await caller.mutation(create, camisa)
    await caller.mutation(archive, { productId: created.productId })
    const before = await rows(t)

    expect(await rejection(() => caller.mutation(deactivate, { productId: created.productId })))
      .toEqual({ code: 'product-archived', field: 'productId' })
    expect(await rows(t)).toEqual(before)
  })

  it('lets another product be offered after the previous one was left', async () => {
    const { t, shopId } = await seeded()
    await liveOf(t, shopId)
    const caller = t.withIdentity(first)
    const one = await caller.mutation(create, camisa)
    const two = await caller.mutation(create, pantalon)
    await caller.mutation(activate, { productId: one.productId })
    await caller.mutation(deactivate, { productId: one.productId })
    expect((await rows(t)).filter(row => row.active)).toEqual([])

    await caller.mutation(activate, { productId: two.productId })

    const active = (await rows(t)).filter(row => row.active)
    expect(active).toHaveLength(1)
    expect(active[0].name).toBe('Pantalón sastre')
    expect((await caller.query(list, {})).map(row => [row.name, row.active])).toEqual([
      ['Camisa de lino', false],
      ['Pantalón sastre', true],
    ])
  })
})

describe('archiving keeps the row (S9)', () => {
  it('marks the product and takes it out of the catalogue instead of deleting it', async () => {
    const { t, shopId } = await seeded()
    await liveOf(t, shopId)
    const caller = t.withIdentity(first)
    const created = await caller.mutation(create, camisa)
    await caller.mutation(activate, { productId: created.productId })

    const archived = await caller.mutation(archive, { productId: created.productId })

    expect(typeof archived.productId).toBe('string')
    const stored = await rows(t)
    expect(stored).toHaveLength(1)
    expect(stored[0]).toMatchObject({ shopId, name: 'Camisa de lino' })
    expect(typeof stored[0].archivedAt).toBe('number')
    // S6: an archived product cannot be the offer, so archiving the active one leaves the shop
    // offering nothing — the state the empty ficha paints.
    expect(stored[0].active).toBe(false)
    expect(await caller.query(list, {})).toEqual([])
  })

  it('refuses to edit or archive an archived product and changes nothing', async () => {
    const { t } = await seeded()
    const caller = t.withIdentity(first)
    const created = await caller.mutation(create, camisa)
    await caller.mutation(archive, { productId: created.productId })
    const before = await rows(t)

    expect(await rejection(() => caller.mutation(update, { ...pantalon, productId: created.productId })))
      .toEqual({ code: 'product-archived', field: 'productId' })
    expect(await rejection(() => caller.mutation(archive, { productId: created.productId })))
      .toEqual({ code: 'product-archived', field: 'productId' })
    expect(await rows(t)).toEqual(before)
  })
})

describe('the catalogue the screen reads, archived rows included (S3)', () => {
  it('includes an archived product with its mark while the column still excludes it', async () => {
    const { t } = await seeded()
    const caller = t.withIdentity(first)
    const current = await caller.mutation(create, camisa)
    const retired = await caller.mutation(create, pantalon)
    const archived = await caller.mutation(archive, { productId: retired.productId })
    const stored = await rows(t)
    const mark = stored.find(row => row.name === 'Pantalón sastre')?.archivedAt

    const reading = await caller.query(catalogue, {})

    // S3: the catalogue reads both, in presentation order, and the mark is what tells the archived
    // one from the one that is merely in the catalogue without being offered.
    expect(reading.map(row => row.name)).toEqual(['Camisa de lino', 'Pantalón sastre'])
    expect(reading[0]).toEqual({ ...current, archivedAt: null })
    expect(typeof mark).toBe('number')
    expect(reading[1]).toEqual({ ...archived, archivedAt: mark })
    // The column's own query keeps answering the unarchived catalogue: widening it would have
    // painted a retired product in the panel as if it were for sale.
    expect(await caller.query(list, {})).toEqual([current])
  })

  it('reads an archived product created before the mark as archived, without rewriting the row', async () => {
    const { t, shopId } = await seeded()
    // A row written before S12 has no quantity and one archived before any read carries both
    // absences; reading the catalogue must not invent a write on either of them.
    const productId = await t.run(async ctx =>
      ctx.db.insert('products', {
        shopId,
        name: 'Camisa de lino',
        description: 'Talla M',
        priceMinor: 8_990_000,
        currency: 'COP',
        active: false,
        order: 0,
        createdAt: 1,
        updatedAt: 1,
        archivedAt: 7,
      }),
    )

    const reading = await t.withIdentity(first).query(catalogue, {})

    expect(reading).toEqual([
      {
        productId,
        name: 'Camisa de lino',
        description: 'Talla M',
        priceMinor: 8_990_000,
        currency: 'COP',
        quantity: 0,
        active: false,
        archivedAt: 7,
      },
    ])
    expect((await rows(t))[0].quantity).toBeUndefined()
  })
})

describe('the product on offer cannot be edited (S5)', () => {
  /** The offer, on air: a shop with a live being read, one product stepped up and one in the catalogue. */
  async function offering() {
    const { t, shopId } = await seeded()
    const liveId = await liveOf(t, shopId)
    const caller = t.withIdentity(first)
    const offered = await caller.mutation(create, camisa)
    const other = await caller.mutation(create, pantalon)
    await caller.mutation(activate, { productId: offered.productId })
    return { t, shopId, liveId, caller, offered, other }
  }

  it('refuses to edit the product on offer in the live being read, leaving the stored row exactly as it was', async () => {
    const { t, caller, offered } = await offering()
    const before = await rows(t)

    expect(await rejection(() => caller.mutation(update, { ...pantalon, productId: offered.productId })))
      .toEqual({ code: 'product-on-offer', field: 'productId' })

    // Refused before the first write: the name, the price and the units on hand the operator read
    // are the ones stored, `updatedAt` did not move, and the offer is still standing.
    expect(await rows(t)).toEqual(before)
    expect((await rows(t)).find(row => row._id === offered.productId)).toMatchObject({
      name: 'Camisa de lino',
      priceMinor: 8_990_000,
      quantity: 12,
      active: true,
    })
    expect((await caller.query(list, {})).find(row => row.productId === offered.productId)).toMatchObject({
      name: 'Camisa de lino',
      priceMinor: 8_990_000,
      quantity: 12,
      active: true,
    })
  })

  it('edits a product that is not on offer while another one is offered', async () => {
    const { t, caller, offered, other } = await offering()

    const edited = await caller.mutation(update, { ...camisa, productId: other.productId })

    expect(edited).toMatchObject({
      productId: other.productId,
      name: 'Camisa de lino',
      priceMinor: 8_990_000,
      quantity: 12,
      active: false,
    })
    const stored = await rows(t)
    expect(stored.find(row => row._id === other.productId)).toMatchObject({
      name: 'Camisa de lino',
      priceMinor: 8_990_000,
      quantity: 12,
    })
    // The offer is where it was: an edit of another product never steps it down.
    expect(stored.filter(row => row.active).map(row => row._id)).toEqual([offered.productId])
  })

  it('edits the product that was on offer once the live is no longer reading', async () => {
    const { t, liveId, caller, offered } = await offering()
    // The operator's own stop is one of the endings that take the offer away (`clearOffer`, in the
    // same transaction), which is what makes this refusal temporary instead of a lock on the row.
    await t.mutation(stopReading, { liveId, at: 1_796_000_009_000 })
    expect((await rows(t)).filter(row => row.active)).toEqual([])

    const edited = await caller.mutation(update, { ...pantalon, productId: offered.productId })

    expect(edited).toMatchObject({ productId: offered.productId, ...pantalon, active: false })
    expect((await rows(t)).find(row => row._id === offered.productId)).toMatchObject({
      name: 'Pantalón sastre',
      priceMinor: 12_500_000,
      quantity: 4,
    })
  })

  it('edits an offered row with no live behind it, because the rule is the live and not the flag', async () => {
    const { t, shopId } = await seeded()
    // A row stored before S9 (L13) can carry the flag with no live: correcting that data is
    // `clearOffersWithoutLive`'s job, and refusing an edit is not a correction.
    const stale = await stored(t, shopId, camisa, { active: true })
    const caller = t.withIdentity(first)

    const edited = await caller.mutation(update, { ...pantalon, productId: stale._id })

    expect(edited).toMatchObject({ productId: stale._id, name: 'Pantalón sastre', active: true })
  })

  it('keeps the catalogue\'s own edit of a product that is not on offer exactly as it was', async () => {
    const { t, shopId, caller, other } = await offering()
    const before = (await rows(t)).find(row => row._id === other.productId)
    if (before === undefined) throw new Error('the fixture row was not stored')

    // The same mutation and the same arguments the catalogue screen's form sends: a live is being
    // read, but this product is not the one on offer, so nothing about this edit changed.
    const edited = await caller.mutation(update, { ...camisa, productId: other.productId })

    expect(edited).toEqual({
      productId: other.productId,
      name: 'Camisa de lino',
      description: 'Talla M, color arena',
      priceMinor: 8_990_000,
      currency: 'COP',
      quantity: 12,
      active: false,
    })
    const after = (await rows(t)).find(row => row._id === other.productId)
    expect(after).toMatchObject({
      shopId,
      name: 'Camisa de lino',
      priceMinor: 8_990_000,
      quantity: 12,
      order: before.order,
      active: false,
    })
    expect(after?.archivedAt).toBeUndefined()
    expect(after?.updatedAt).toBeGreaterThanOrEqual(before.updatedAt)
  })
})

describe('restoring a product to the catalogue (S3, S4, S7)', () => {
  it('clears the mark and puts it back without offering it', async () => {
    const { t, shopId } = await seeded()
    await liveOf(t, shopId)
    const caller = t.withIdentity(first)
    const created = await caller.mutation(create, camisa)
    await caller.mutation(create, pantalon)
    await caller.mutation(activate, { productId: created.productId })
    await caller.mutation(archive, { productId: created.productId })
    // Archiving the offered product leaves the shop offering nothing, which is the state the
    // restore starts from.
    expect((await rows(t)).filter(row => row.active)).toEqual([])

    const restored = await caller.mutation(restore, { productId: created.productId })

    expect(restored).toEqual({ ...created, archivedAt: null })
    const stored = await rows(t)
    expect(stored).toHaveLength(2)
    const back = stored.find(row => row._id === created.productId)
    expect(back).toMatchObject({ shopId, name: 'Camisa de lino', active: false })
    expect(back?.archivedAt).toBeUndefined()
    // S6/S3: restoring is not activating. The one-active rule is untouched, so the shop ends the
    // transition offering exactly zero products and nothing was stepped up behind the operator.
    expect(stored.filter(row => row.active)).toEqual([])
    expect((await caller.query(catalogue, {})).map(row => [row.name, row.active, row.archivedAt])).toEqual([
      ['Camisa de lino', false, null],
      ['Pantalón sastre', false, null],
    ])
    expect((await caller.query(list, {})).map(row => row.name)).toEqual(['Camisa de lino', 'Pantalón sastre'])
  })

  it('succeeds without a write on a product that was never archived, leaving the offer where it is', async () => {
    const { t, shopId } = await seeded()
    await liveOf(t, shopId)
    const caller = t.withIdentity(first)
    const created = await caller.mutation(create, camisa)
    await caller.mutation(activate, { productId: created.productId })
    const before = await rows(t)

    const again = await caller.mutation(restore, { productId: created.productId })

    expect(again).toEqual({ ...created, active: true, archivedAt: null })
    // Not one field moved, `updatedAt` included, and the product is still the offer: a restore of
    // something that is not archived is a request the screen may repeat, never a transition.
    expect(await rows(t)).toEqual(before)
    expect((await rows(t)).filter(row => row.active)).toHaveLength(1)
  })

  it('refuses another shop\'s product and leaves the row untouched', async () => {
    const { t } = await twoShops()
    const mine = await t.withIdentity(first).mutation(create, camisa)
    await t.withIdentity(first).mutation(archive, { productId: mine.productId })
    const before = await rows(t)

    expect(await rejection(() => t.withIdentity(second).mutation(restore, { productId: mine.productId })))
      .toEqual({ code: 'product-not-found', field: 'productId' })
    // S7: refused means nothing changed, so the row keeps its mark and the other shop's catalogue
    // did not gain a product.
    expect(await rows(t)).toEqual(before)
    expect(typeof (await t.withIdentity(first).query(catalogue, {}))[0].archivedAt).toBe('number')
    expect(await t.withIdentity(second).query(catalogue, {})).toEqual([])
  })

  it('refuses a product that does not exist and writes nothing', async () => {
    const { t } = await seeded()
    const created = await t.withIdentity(first).mutation(create, camisa)
    // A row that is gone: the screen may restore a product another session already removed.
    await t.run(async ctx => ctx.db.delete(created.productId))
    const before = await rows(t)

    expect(await rejection(() => t.withIdentity(first).mutation(restore, { productId: created.productId })))
      .toEqual({ code: 'product-not-found', field: 'productId' })
    expect(await rows(t)).toEqual(before)
  })
})

describe('the offer requires a live (S9, L13)', () => {
  it('refuses to offer a product when the shop has no transmission, and writes nothing', async () => {
    const { t } = await seeded()
    const caller = t.withIdentity(first)
    const created = await caller.mutation(create, camisa)
    const before = await rows(t)

    expect(await rejection(() => caller.mutation(activate, { productId: created.productId })))
      .toEqual({ code: 'product-live-required', field: 'productId' })
    // Refused before the first write: not the flag, not `updatedAt`, and not the list the column
    // reads. «Mientras no haya un live no puede haber un producto ofreciéndose» (L13).
    expect(await rows(t)).toEqual(before)
    expect(await caller.query(list, {})).toEqual([created])
  })

  it.each(notReading)('refuses to offer a product while the newest transmission is %s', async status => {
    const { t, shopId } = await seeded()
    await liveOf(t, shopId, status)
    const caller = t.withIdentity(first)
    const created = await caller.mutation(create, camisa)
    const before = await rows(t)

    // Only `connected` is a live: an attempt to read, and the four states in which the
    // transmission is over, are not one.
    expect(await rejection(() => caller.mutation(activate, { productId: created.productId })))
      .toEqual({ code: 'product-live-required', field: 'productId' })
    expect(await rows(t)).toEqual(before)
  })

  it('offers the product while a transmission is connected and reading, stepping the previous one down', async () => {
    const { t, shopId } = await seeded()
    await liveOf(t, shopId)
    const caller = t.withIdentity(first)
    const one = await caller.mutation(create, camisa)
    const two = await caller.mutation(create, pantalon)
    await caller.mutation(activate, { productId: one.productId })

    const activated = await caller.mutation(activate, { productId: two.productId })

    expect(activated).toMatchObject({ productId: two.productId, active: true })
    // One write, one offer: the previous product stepped down and the new one is the shop's only
    // active row.
    expect((await rows(t)).filter(row => row.active).map(row => row.name)).toEqual(['Pantalón sastre'])
    expect(await caller.query(list, {})).toEqual([
      { ...one, active: false },
      { ...two, active: true },
    ])
  })

  it('refuses once the live is over and leaves the standing offer where it is', async () => {
    const { t, shopId } = await seeded()
    const liveId = await liveOf(t, shopId)
    const caller = t.withIdentity(first)
    const one = await caller.mutation(create, camisa)
    const two = await caller.mutation(create, pantalon)
    await caller.mutation(activate, { productId: one.productId })
    // An ending is written by the transmission's own path (`liveIngestWrites`), which is the one
    // that also takes the offer away; here only the refusal is read, so the ending is represented
    // by the row it leaves behind. The offer standing against it is the data the one-off below
    // corrects, and the refusal must not be the thing that moves it.
    await t.run(async ctx => ctx.db.patch(liveId, { status: 'ended' as const }))
    const before = await rows(t)

    expect(await rejection(() => caller.mutation(activate, { productId: two.productId })))
      .toEqual({ code: 'product-live-required', field: 'productId' })
    expect(await rows(t)).toEqual(before)
  })
})

describe('the stale offer is corrected once (S9, L13)', () => {
  it('clears exactly the offers of shops with no live in progress', async () => {
    const { t, mine, theirs } = await twoShops()
    // A row written before the rule: offered, with no transmission of its shop at all.
    const stale = await stored(t, mine, camisa, { active: true, order: 0 })
    // The same shop's other product: in the catalogue, not offered, and not this correction's to
    // touch.
    const idle = await stored(t, mine, pantalon, { order: 1 })
    // Another shop's offer, which is legal because its transmission is connected and reading.
    await liveOf(t, theirs)
    const legal = await stored(t, theirs, { ...camisa, name: 'Cinturón de cuero' }, { active: true })

    const answer = await t.mutation(clearOffersWithoutLive, {})

    // One offer cleared, in one shop, and nothing else claimed.
    expect(answer).toEqual({ cleared: 1, shops: 1 })
    const after = await rows(t)
    const cleared = after.find(row => row._id === stale._id)
    expect(cleared).toMatchObject({
      shopId: mine,
      name: 'Camisa de lino',
      priceMinor: 8_990_000,
      currency: 'COP',
      quantity: 12,
      active: false,
    })
    // The correction is a real write on the offer, not a hidden reading: the row keeps everything
    // it said and records when the offer was taken away.
    expect(cleared?.updatedAt).toBeGreaterThan(stale.updatedAt)
    expect(cleared?.archivedAt).toBeUndefined()
    expect(after.find(row => row._id === idle._id)).toEqual(idle)
    expect(after.find(row => row._id === legal._id)).toEqual(legal)
    expect(after.filter(row => row.active).map(row => row._id)).toEqual([legal._id])
    // The screens read the corrected data, not a different truth derived from it.
    expect((await t.withIdentity(first).query(list, {})).map(row => [row.name, row.active])).toEqual([
      ['Camisa de lino', false],
      ['Pantalón sastre', false],
    ])
  })

  it('writes nothing when no shop is offering without a live', async () => {
    const { t, shopId } = await seeded()
    await liveOf(t, shopId)
    const offered = await stored(t, shopId, camisa, { active: true, order: 0 })
    await stored(t, shopId, pantalon, { order: 1 })
    const before = await rows(t)

    expect(await t.mutation(clearOffersWithoutLive, {})).toEqual({ cleared: 0, shops: 0 })
    // Not one field moved, `updatedAt` included: a correction with nothing to correct is not a
    // rewrite of the catalogue.
    expect(await rows(t)).toEqual(before)
    expect(before.filter(row => row.active).map(row => row._id)).toEqual([offered._id])
  })

  it('does not touch an archived product that carries no offer', async () => {
    const { t, mine } = await twoShops()
    const retired = await stored(t, mine, camisa, { order: 0 })
    await t.run(async ctx => ctx.db.patch(retired._id, { archivedAt: 5 }))
    const before = await rows(t)

    expect(await t.mutation(clearOffersWithoutLive, {})).toEqual({ cleared: 0, shops: 0 })
    expect(await rows(t)).toEqual(before)
  })
})