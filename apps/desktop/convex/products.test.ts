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
  active: boolean
}

type ProductInput = { name: string; description: string; priceMinor: number; currency: string }

const list = makeFunctionReference<'query', Record<string, never>, Product[]>('products:list')
const create = makeFunctionReference<'mutation', ProductInput, Product>('products:create')
const update = makeFunctionReference<'mutation', ProductInput & { productId: Id<'products'> }, Product>('products:update')
const activate = makeFunctionReference<'mutation', { productId: Id<'products'> }, Product>('products:activate')
const deactivate = makeFunctionReference<'mutation', { productId: Id<'products'> }, Product>('products:deactivate')
const archive = makeFunctionReference<'mutation', { productId: Id<'products'> }, Product>('products:archive')

const ISSUER = 'https://fixture.clerk.accounts.dev'
const operator = (subject: string) => ({ issuer: ISSUER, subject, tokenIdentifier: `${ISSUER}|${subject}` })
const first = operator('user_first')
const second = operator('user_second')

type Test = ReturnType<typeof convexTest>

const shopRow = (ownerId: string) => ({
  ownerId,
  name: 'Tienda Uno',
  description: 'Ropa urbana',
  categorySlugs: ['ropa-y-accesorios'],
  paymentMethodSlugs: ['nequi'],
  paymentData: [{ slug: 'nequi', value: '3001234567' }],
  whatsapp: { dialCode: '+57', number: '3001234567' },
  wizardCompletedAt: 1,
  updatedAt: 1,
})

// One shop per operator, written the way the projection tests write them: the catalogue resolves
// its shop from the identity, so the fixture only has to put the rows there.
async function seeded() {
  const t: Test = convexTest(schema, modules)
  const shopId = await t.run(async ctx => ctx.db.insert('shops', shopRow(first.tokenIdentifier)))
  return { t, shopId }
}

async function twoShops() {
  const t: Test = convexTest(schema, modules)
  const mine = await t.run(async ctx => ctx.db.insert('shops', shopRow(first.tokenIdentifier)))
  const theirs = await t.run(async ctx => ctx.db.insert('shops', shopRow(second.tokenIdentifier)))
  return { t, mine, theirs }
}

// 89.900 COP, stored as the integer the backend keeps: prices are minor units, never a decimal a
// floating point could round (S7).
const camisa: ProductInput = {
  name: 'Camisa de lino',
  description: 'Talla M, color arena',
  priceMinor: 8_990_000,
  currency: 'COP',
}
const pantalon: ProductInput = {
  name: 'Pantalón sastre',
  description: 'Talla 32, color negro',
  priceMinor: 12_500_000,
  currency: 'COP',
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
    await expect(t.mutation(create, camisa)).rejects.toThrow('Unauthorized')
    await expect(t.mutation(update, { ...camisa, productId })).rejects.toThrow('Unauthorized')
    await expect(t.mutation(activate, { productId })).rejects.toThrow('Unauthorized')
    await expect(t.mutation(deactivate, { productId })).rejects.toThrow('Unauthorized')
    await expect(t.mutation(archive, { productId })).rejects.toThrow('Unauthorized')
  })

  it('lists only the calling shop\'s catalogue', async () => {
    const { t } = await twoShops()
    await t.withIdentity(first).mutation(create, camisa)
    await t.withIdentity(second).mutation(create, pantalon)

    expect((await t.withIdentity(first).query(list, {})).map(row => row.name)).toEqual(['Camisa de lino'])
    expect((await t.withIdentity(second).query(list, {})).map(row => row.name)).toEqual(['Pantalón sastre'])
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

  it('trims the operator input and stores the currency of the closed list', async () => {
    const { t } = await seeded()

    const created = await t.withIdentity(first).mutation(create, {
      name: '  Camisa de lino  ',
      description: '  Talla M, color arena  ',
      priceMinor: 8_990_000,
      currency: ' cop ',
    })

    expect(created).toMatchObject({
      name: 'Camisa de lino',
      description: 'Talla M, color arena',
      currency: 'COP',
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
    ['a currency outside the closed list', { currency: 'USD' }, { code: 'product-currency-invalid', field: 'currency' }],
    ['no currency', { currency: '   ' }, { code: 'product-currency-invalid', field: 'currency' }],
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
    expect(await rejection(() => caller.mutation(update, { ...camisa, productId: stored.productId, currency: 'EUR' })))
      .toEqual({ code: 'product-currency-invalid', field: 'currency' })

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
    const { t } = await seeded()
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
    const { t } = await twoShops()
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
    const { t } = await twoShops()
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
    const { t } = await seeded()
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