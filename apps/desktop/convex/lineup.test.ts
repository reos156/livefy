// @vitest-environment node
/// <reference types="vite/client" />
import { describe, expect, it } from 'vitest'
import { convexTest } from 'convex-test'
import { makeFunctionReference } from 'convex/server'
import schema from './schema'
import type { Id } from './_generated/dataModel'

const modules = { ...import.meta.glob('./**/*.ts'), './_generated/schema.ts': () => import('./schema') }

// P3 (issue #76), L1: the catalogue administers and the live's list chooses. The list belongs to one
// transmission (S1), it is what the panel's column paints (S2), and only what is in it can be
// offered (S4) — a list that does not gate the offer would be decoration. The references are
// declared here instead of read from `_generated/api.d.ts` because that file only gains this module
// on a codegen/deploy run, and this change must not deploy — the pattern `products.test.ts` uses.

// The shape the column reads (`productView` of `lib/products.ts`), not a second product shape.
type Product = {
  productId: Id<'products'>
  name: string
  description: string
  priceMinor: number
  currency: string
  quantity: number
  active: boolean
}

// `liveId` is `null` when no transmission of the shop is in progress, and then the list is empty: a
// list without a live is not a state the model can hold (S1).
type Lineup = { liveId: Id<'lives'> | null; items: Product[] }

type ProductInput = { name: string; description: string; priceMinor: number; quantity: number }

type LiveStatus = 'connected' | 'reconnecting' | 'offline' | 'suspended-risk' | 'disconnected' | 'ended'

const current = makeFunctionReference<'query', Record<string, never>, Lineup>('lineup:current')
const add = makeFunctionReference<'mutation', { productId: Id<'products'> }, Lineup>('lineup:add')
// The screen's bulk action: the whole catalogue in one click. It takes no arguments either — the
// shop and the live come from the identity and the stored rows, never from the caller.
const addAll = makeFunctionReference<'mutation', Record<string, never>, Lineup>('lineup:addAll')
const remove = makeFunctionReference<'mutation', { productId: Id<'products'> }, Lineup>('lineup:remove')

const create = makeFunctionReference<'mutation', ProductInput, Product>('products:create')
const activate = makeFunctionReference<'mutation', { productId: Id<'products'> }, Product>('products:activate')
const archive = makeFunctionReference<'mutation', { productId: Id<'products'> }, Product>('products:archive')
const list = makeFunctionReference<'query', Record<string, never>, Product[]>('products:list')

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

/**
 * A transmission of the shop. `startedAt` is the order `by_shop_started` reads, so the newest row is
 * the one the lineup resolves as «the live» — the same row `shopIsLive` answers about.
 */
async function liveOf(t: Test, shopId: Id<'shops'>, status: LiveStatus = 'connected', startedAt = 1_000) {
  return await t.run(async ctx =>
    ctx.db.insert('lives', {
      shopId,
      roomId: '7665123456789012345',
      channelHandle: 'balespi.import1',
      status,
      startedAt,
    }),
  )
}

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

/**
 * A catalogue row written by hand. It is the fixture the list cases need and the quick create
 * cannot give: `products:create` also lists the product while a live is running (S5), so a product
 * that is in the catalogue **without** being listed has to be written directly.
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

/** A list entry written by hand: the row a live nobody ended could not leave behind. */
async function listed(t: Test, liveId: Id<'lives'>, productId: Id<'products'>, order: number) {
  return await t.run(async ctx => ctx.db.insert('lineupItems', { liveId, productId, order }))
}

/** Every stored row of the lineup, which is what "nothing was written" is checked against (S1). */
const rowsOf = (t: Test) => t.run(async ctx => ctx.db.query('lineupItems').collect())

const productsOf = (t: Test) => t.run(async ctx => ctx.db.query('products').collect())

/** The table `lineupItems` keyed by the product, in stored order. */
const entries = async (t: Test) => (await rowsOf(t)).map(row => [row.productId, row.order] as const)

// The code and field are the contract the screen translates into operator copy.
async function rejection(run: () => Promise<unknown>) {
  try {
    await run()
  } catch (error) {
    return (error as { data?: unknown }).data
  }
  throw new Error('the backend accepted a request it had to refuse')
}

// The transmission states that are not «connected and reading»: the attempt and the four endings of
// the one list in `lib/liveConnection` (`isOver`). None of them has a list to offer from.
const notReading: LiveStatus[] = ['reconnecting', 'offline', 'ended', 'disconnected', 'suspended-risk']

describe('lineup.current — the list belongs to one transmission (S1)', () => {
  it('answers no live and an empty list when the shop has no transmission at all', async () => {
    const { t } = await seeded()

    expect(await t.withIdentity(first).query(current, {})).toEqual({ liveId: null, items: [] })
  })

  it.each(notReading)('answers no live while the newest transmission is %s', async status => {
    const { t, shopId } = await seeded()
    const liveId = await liveOf(t, shopId, status)
    const product = await stored(t, shopId, camisa)
    // A row that a live being read would own: a transmission that is not happening has no list to
    // paint, so the answer names no live and offers nothing.
    await listed(t, liveId, product._id, 0)

    expect(await t.withIdentity(first).query(current, {})).toEqual({ liveId: null, items: [] })
  })

  it('reads the rows of the live in progress and never another transmission of the same shop', async () => {
    const { t, shopId } = await seeded()
    // A previous transmission of the same shop that still carries entries: rows are keyed by the
    // live, so a new one cannot inherit them even when an old row survives.
    const previous = await liveOf(t, shopId, 'ended', 1_000)
    const product = await stored(t, shopId, camisa)
    await listed(t, previous, product._id, 0)
    const liveId = await liveOf(t, shopId, 'connected', 2_000)

    // Structurally empty, not empty by convention: a new live starts with no rows of its own.
    expect(await t.withIdentity(first).query(current, {})).toEqual({ liveId, items: [] })

    const added = await t.withIdentity(first).mutation(add, { productId: product._id })

    expect(added).toEqual({ liveId, items: [expect.objectContaining({ name: 'Camisa de lino' })] })
    // The new entry is its own row; the previous live's row was neither read nor written.
    expect(await rowsOf(t)).toHaveLength(2)
    expect((await t.withIdentity(first).query(current, {})).items).toHaveLength(1)
  })

  it('paints the products of the list in their own order and in the column shape (S2)', async () => {
    const { t, shopId } = await seeded()
    const one = await stored(t, shopId, camisa, { order: 0 })
    const two = await stored(t, shopId, pantalon, { order: 1 })
    const liveId = await liveOf(t, shopId)
    const caller = t.withIdentity(first)

    await caller.mutation(add, { productId: two._id })
    await caller.mutation(add, { productId: one._id })

    // The list's order is its own, not the catalogue's presentation order: the second product was
    // listed first and is painted first, in the shape the panel already reads.
    expect(await caller.query(current, {})).toEqual({
      liveId,
      items: [
        { productId: two._id, name: 'Pantalón sastre', description: 'Talla 32, color negro', priceMinor: 12_500_000, currency: 'COP', quantity: 4, active: false },
        { productId: one._id, name: 'Camisa de lino', description: 'Talla M, color arena', priceMinor: 8_990_000, currency: 'COP', quantity: 12, active: false },
      ],
    })
  })

  it('rejects an anonymous caller', async () => {
    const { t, shopId } = await seeded()
    await liveOf(t, shopId)

    await expect(t.query(current, {})).rejects.toThrow(/Unauthorized|not authenticated/i)
  })

  it('reads only the calling shop\'s list', async () => {
    const { t, mine, theirs } = await twoShops()
    const myLive = await liveOf(t, mine)
    const theirLive = await liveOf(t, theirs)
    const myProduct = await stored(t, mine, camisa)
    const theirProduct = await stored(t, theirs, pantalon)
    await listed(t, myLive, myProduct._id, 0)
    await listed(t, theirLive, theirProduct._id, 0)

    expect((await t.withIdentity(first).query(current, {})).items.map(row => row.name))
      .toEqual(['Camisa de lino'])
    expect((await t.withIdentity(second).query(current, {})).items.map(row => row.name))
      .toEqual(['Pantalón sastre'])
  })
})

describe('lineup.add — the product goes last, once (S1)', () => {
  it('appends the product after the ones already listed', async () => {
    const { t, shopId } = await seeded()
    const one = await stored(t, shopId, camisa, { order: 0 })
    const two = await stored(t, shopId, pantalon, { order: 1 })
    const liveId = await liveOf(t, shopId)
    const caller = t.withIdentity(first)

    await caller.mutation(add, { productId: one._id })
    const answer = await caller.mutation(add, { productId: two._id })

    expect(answer.liveId).toBe(liveId)
    expect(answer.items.map(row => row.name)).toEqual(['Camisa de lino', 'Pantalón sastre'])
    expect(await entries(t)).toEqual([[one._id, 0], [two._id, 1]])
    // The list is its own thing: being in it does not write to the catalogue row.
    expect((await productsOf(t)).map(row => [row.name, row.active, row.order, row.updatedAt])).toEqual([
      ['Camisa de lino', false, 0, 1],
      ['Pantalón sastre', false, 1, 1],
    ])
  })

  it('succeeds without writing when the product is already in the list', async () => {
    const { t, shopId } = await seeded()
    const product = await stored(t, shopId, camisa)
    await liveOf(t, shopId)
    const caller = t.withIdentity(first)
    await caller.mutation(add, { productId: product._id })
    const before = await rowsOf(t)
    const productsBefore = await productsOf(t)

    const again = await caller.mutation(add, { productId: product._id })

    expect(again).toEqual({ liveId: expect.any(String), items: [expect.objectContaining({ name: 'Camisa de lino' })] })
    // Not one field moved: a repeated add is a re-delivered click, never a second entry.
    expect(await rowsOf(t)).toEqual(before)
    expect(await productsOf(t)).toEqual(productsBefore)
  })

  it('refuses with lineup-no-live when the shop has no live in progress, and writes nothing', async () => {
    const { t, shopId } = await seeded()
    const product = await stored(t, shopId, camisa)
    const before = await rowsOf(t)

    expect(await rejection(() => t.withIdentity(first).mutation(add, { productId: product._id })))
      .toEqual({ code: 'lineup-no-live', field: 'liveId' })
    // Refused before the first write: there is no live to own the entry (S1).
    expect(await rowsOf(t)).toEqual(before)
  })

  it('refuses with lineup-no-live once the live is over, and writes nothing', async () => {
    const { t, shopId } = await seeded()
    const liveId = await liveOf(t, shopId, 'connected')
    const product = await stored(t, shopId, camisa)
    await t.run(async ctx => ctx.db.patch(liveId, { status: 'ended' as const }))
    const before = await rowsOf(t)

    expect(await rejection(() => t.withIdentity(first).mutation(add, { productId: product._id })))
      .toEqual({ code: 'lineup-no-live', field: 'liveId' })
    expect(await rowsOf(t)).toEqual(before)
  })

  it('refuses another shop\'s product and a product that does not exist, writing nothing', async () => {
    const { t, mine, theirs } = await twoShops()
    await liveOf(t, mine)
    await liveOf(t, theirs)
    const theirProduct = await stored(t, theirs, pantalon)
    const missing = await stored(t, mine, camisa)
    await t.run(async ctx => ctx.db.delete(missing._id))
    const before = await rowsOf(t)

    expect(await rejection(() => t.withIdentity(first).mutation(add, { productId: theirProduct._id })))
      .toEqual({ code: 'product-not-found', field: 'productId' })
    expect(await rejection(() => t.withIdentity(first).mutation(add, { productId: missing._id })))
      .toEqual({ code: 'product-not-found', field: 'productId' })
    // Naming a product is the only thing a client can try, and a refusal must move nothing (S8).
    expect(await rowsOf(t)).toEqual(before)
  })

  it('rejects an anonymous caller and writes nothing', async () => {
    const { t, shopId } = await seeded()
    await liveOf(t, shopId)
    const product = await stored(t, shopId, camisa)

    await expect(t.mutation(add, { productId: product._id })).rejects.toThrow(/Unauthorized|not authenticated/i)
    expect(await rowsOf(t)).toEqual([])
  })
})

describe('lineup.addAll — the whole catalogue in one click (S5)', () => {
  it('fills the list in the catalogue presentation order, after the entries already there', async () => {
    const { t, shopId } = await seeded()
    const one = await stored(t, shopId, camisa, { order: 0 })
    const two = await stored(t, shopId, pantalon, { order: 1 })
    const three = await stored(t, shopId, { ...camisa, name: 'Cinturón de cuero' }, { order: 2 })
    await liveOf(t, shopId)
    const caller = t.withIdentity(first)
    await caller.mutation(add, { productId: two._id })

    const answer = await caller.mutation(addAll, {})

    // The one already listed keeps its place at the front; the missing ones follow in the
    // catalogue's presentation order, which is the order the screen paints the other lane.
    expect(answer.items.map(row => row.name)).toEqual(['Pantalón sastre', 'Camisa de lino', 'Cinturón de cuero'])
    expect(await entries(t)).toEqual([[two._id, 0], [one._id, 1], [three._id, 2]])
    expect(answer).toEqual(await caller.query(current, {}))
  })

  it('succeeds without writing when nothing is missing from the list', async () => {
    const { t, shopId } = await seeded()
    await stored(t, shopId, camisa, { order: 0 })
    await stored(t, shopId, pantalon, { order: 1 })
    await liveOf(t, shopId)
    const caller = t.withIdentity(first)
    await caller.mutation(addAll, {})
    const before = await rowsOf(t)
    const productsBefore = await productsOf(t)

    const again = await caller.mutation(addAll, {})

    // A second click is a re-delivered request, never a second copy of the catalogue.
    expect(again.items.map(row => row.name)).toEqual(['Camisa de lino', 'Pantalón sastre'])
    expect(await rowsOf(t)).toEqual(before)
    expect(await productsOf(t)).toEqual(productsBefore)
  })

  it('refuses with lineup-no-live when the shop has no live in progress, and writes nothing', async () => {
    const { t, shopId } = await seeded()
    await stored(t, shopId, camisa, { order: 0 })
    await stored(t, shopId, pantalon, { order: 1 })
    const before = await rowsOf(t)

    // Refused before the first write: there is no live to own the entries (S1).
    expect(await rejection(() => t.withIdentity(first).mutation(addAll, {})))
      .toEqual({ code: 'lineup-no-live', field: 'liveId' })
    expect(await rowsOf(t)).toEqual(before)
  })

  it('fills only the calling shop\'s list and never touches a foreign catalogue', async () => {
    const { t, mine, theirs } = await twoShops()
    const myProduct = await stored(t, mine, camisa, { order: 0 })
    const theirProduct = await stored(t, theirs, pantalon, { order: 0 })
    await liveOf(t, mine)
    await liveOf(t, theirs)

    await t.withIdentity(first).mutation(addAll, {})

    // The shop scope is the identity's, so the bulk action cannot reach another catalogue.
    expect((await rowsOf(t)).map(row => [row.productId, row.order])).toEqual([[myProduct._id, 0]])
    expect((await t.withIdentity(second).query(current, {})).items).toEqual([])
    expect((await rowsOf(t)).map(row => row.productId)).not.toContain(theirProduct._id)
  })

  it('never lists an archived product', async () => {
    const { t, shopId } = await seeded()
    const kept = await stored(t, shopId, camisa, { order: 0 })
    const retired = await stored(t, shopId, pantalon, { order: 1 })
    const caller = t.withIdentity(first)
    await caller.mutation(archive, { productId: retired._id })
    await liveOf(t, shopId)

    const answer = await caller.mutation(addAll, {})

    // S9: an archived product is history and cannot be offered, so adding everything means adding
    // the living catalogue, not the rows it keeps for reading.
    expect(answer.items.map(row => row.name)).toEqual(['Camisa de lino'])
    expect(await entries(t)).toEqual([[kept._id, 0]])
  })

  it('rejects an anonymous caller and writes nothing', async () => {
    const { t, shopId } = await seeded()
    await stored(t, shopId, camisa, { order: 0 })
    await liveOf(t, shopId)

    await expect(t.mutation(addAll, {})).rejects.toThrow(/Unauthorized|not authenticated/i)
    expect(await rowsOf(t)).toEqual([])
  })
})

describe('lineup.remove — leaving the list (S1, S4)', () => {
  it('takes the product out of the list and leaves the catalogue row as it was', async () => {
    const { t, shopId } = await seeded()
    const one = await stored(t, shopId, camisa, { order: 0 })
    const two = await stored(t, shopId, pantalon, { order: 1 })
    await liveOf(t, shopId)
    const caller = t.withIdentity(first)
    await caller.mutation(add, { productId: one._id })
    await caller.mutation(add, { productId: two._id })
    const before = await productsOf(t)

    const after = await caller.mutation(remove, { productId: one._id })

    expect(after.items.map(row => row.name)).toEqual(['Pantalón sastre'])
    expect(await entries(t)).toEqual([[two._id, 1]])
    // Leaving the list is not editing the catalogue: the row keeps its name, its price and its
    // place.
    expect(await productsOf(t)).toEqual(before)
    expect((await caller.query(list, {})).map(row => row.name)).toEqual(['Camisa de lino', 'Pantalón sastre'])
  })

  it('stops offering the product it takes out, in the same mutation', async () => {
    const { t, shopId } = await seeded()
    const offered = await stored(t, shopId, camisa, { order: 0 })
    const idle = await stored(t, shopId, pantalon, { order: 1 })
    await liveOf(t, shopId)
    const caller = t.withIdentity(first)
    await caller.mutation(add, { productId: offered._id })
    await caller.mutation(add, { productId: idle._id })
    await caller.mutation(activate, { productId: offered._id })
    // The offer was made before this transition: pin its clock so the write this case is looking for
    // is visible against a fixed value instead of against another `Date.now()`, which two calls in
    // the same millisecond would tie.
    await t.run(async ctx => ctx.db.patch(offered._id, { updatedAt: 1 }))
    const before = await productsOf(t)

    await caller.mutation(remove, { productId: offered._id })

    // S4: what is not in the list cannot be offered, so the removal ends the offer it was making —
    // one transition, never a product offered from a list it is no longer in.
    const after = await productsOf(t)
    expect(after.filter(row => row.active)).toEqual([])
    const steppedDown = after.find(row => row._id === offered._id)
    expect(steppedDown).toMatchObject({ name: 'Camisa de lino', active: false })
    // The write is a real one: the row records when its offer was taken away.
    expect(steppedDown?.updatedAt).toBeGreaterThan(1)
    // The other row was not offered, so it is not this transition's business.
    expect(after.find(row => row._id === idle._id)).toEqual(before.find(row => row._id === idle._id))
    expect((await caller.query(current, {})).items.map(row => [row.name, row.active]))
      .toEqual([['Pantalón sastre', false]])
  })

  it('succeeds without a write when the product is not in the list', async () => {
    const { t, shopId } = await seeded()
    // A product offered without being listed can only be a row written before the rule (S4), which
    // is exactly the stored state this transition must not touch: the removal names a product the
    // list never held, so it is a click that already happened.
    const one = await stored(t, shopId, camisa, { order: 0 })
    const other = await stored(t, shopId, pantalon, { order: 1, active: true })
    await liveOf(t, shopId)
    const caller = t.withIdentity(first)
    await caller.mutation(add, { productId: one._id })
    const before = await rowsOf(t)
    const productsBefore = await productsOf(t)

    const answer = await caller.mutation(remove, { productId: other._id })

    // A click the list already honoured: the answer is the list as it is, and no row moved — the
    // offer of a product that was never listed stays exactly where it was.
    expect(answer.items.map(row => row.name)).toEqual(['Camisa de lino'])
    expect(await rowsOf(t)).toEqual(before)
    expect(await productsOf(t)).toEqual(productsBefore)
  })

  it('succeeds without a write when the shop has no live in progress', async () => {
    const { t, shopId } = await seeded()
    const product = await stored(t, shopId, camisa)
    const before = await rowsOf(t)

    expect(await t.withIdentity(first).mutation(remove, { productId: product._id }))
      .toEqual({ liveId: null, items: [] })
    expect(await rowsOf(t)).toEqual(before)
  })

  it('refuses another shop\'s product and leaves both lists untouched', async () => {
    const { t, mine, theirs } = await twoShops()
    await liveOf(t, mine)
    await liveOf(t, theirs)
    const myProduct = await stored(t, mine, camisa)
    const theirProduct = await stored(t, theirs, pantalon)
    await t.withIdentity(first).mutation(add, { productId: myProduct._id })
    await t.withIdentity(second).mutation(add, { productId: theirProduct._id })
    const before = await rowsOf(t)

    expect(await rejection(() => t.withIdentity(second).mutation(remove, { productId: myProduct._id })))
      .toEqual({ code: 'product-not-found', field: 'productId' })
    expect(await rowsOf(t)).toEqual(before)
    expect((await t.withIdentity(first).query(current, {})).items.map(row => row.name))
      .toEqual(['Camisa de lino'])
  })

  it('rejects an anonymous caller and writes nothing', async () => {
    const { t, shopId } = await seeded()
    const product = await stored(t, shopId, camisa)
    await liveOf(t, shopId)
    await t.withIdentity(first).mutation(add, { productId: product._id })

    await expect(t.mutation(remove, { productId: product._id })).rejects.toThrow(/Unauthorized|not authenticated/i)
    expect(await rowsOf(t)).toHaveLength(1)
  })
})

describe('only what is in the list can be offered (S4)', () => {
  it('refuses a product that is not in the current list and writes nothing', async () => {
    const { t, shopId } = await seeded()
    await liveOf(t, shopId)
    const product = await stored(t, shopId, camisa)
    const before = await productsOf(t)
    const listedBefore = await rowsOf(t)

    expect(await rejection(() => t.withIdentity(first).mutation(activate, { productId: product._id })))
      .toEqual({ code: 'product-not-in-lineup', field: 'productId' })
    // S4: the refusal is what makes the list more than decoration, and a refusal moves nothing.
    expect(await productsOf(t)).toEqual(before)
    expect(await rowsOf(t)).toEqual(listedBefore)
  })

  it('refuses a product that was taken out of the list, even while the live goes on', async () => {
    const { t, shopId } = await seeded()
    const liveId = await liveOf(t, shopId)
    const product = await stored(t, shopId, camisa)
    const caller = t.withIdentity(first)
    await caller.mutation(add, { productId: product._id })
    await caller.mutation(remove, { productId: product._id })
    const before = await productsOf(t)

    expect(await rejection(() => caller.mutation(activate, { productId: product._id })))
      .toEqual({ code: 'product-not-in-lineup', field: 'productId' })
    expect(await productsOf(t)).toEqual(before)
    expect((await t.run(async ctx => ctx.db.get(liveId)))?.status).toBe('connected')
  })

  it('keeps the archive refusal first, exactly as before this change', async () => {
    const { t, shopId } = await seeded()
    await liveOf(t, shopId)
    const product = await stored(t, shopId, camisa)
    await t.withIdentity(first).mutation(archive, { productId: product._id })
    const before = await productsOf(t)

    // Archived wins over the list: the screen already translates this code for a row that is not in
    // the list either, and the new refusal must not shadow it.
    expect(await rejection(() => t.withIdentity(first).mutation(activate, { productId: product._id })))
      .toEqual({ code: 'product-archived', field: 'productId' })
    expect(await productsOf(t)).toEqual(before)
  })

  it('keeps the live refusal before the list one, and writes nothing', async () => {
    const { t, shopId } = await seeded()
    const product = await stored(t, shopId, camisa)
    const before = await productsOf(t)

    // No live and no list: the live refusal is the one the screen already translates (S9, L13), so
    // the new code never replaces it.
    expect(await rejection(() => t.withIdentity(first).mutation(activate, { productId: product._id })))
      .toEqual({ code: 'product-live-required', field: 'productId' })
    expect(await productsOf(t)).toEqual(before)
  })

  it('offers a product that is in the list and steps the previous one down', async () => {
    const { t, shopId } = await seeded()
    const one = await stored(t, shopId, camisa, { order: 0 })
    const two = await stored(t, shopId, pantalon, { order: 1 })
    await liveOf(t, shopId)
    const caller = t.withIdentity(first)
    await caller.mutation(add, { productId: one._id })
    await caller.mutation(add, { productId: two._id })

    const activated = await caller.mutation(activate, { productId: one._id })

    expect(activated).toMatchObject({ productId: one._id, active: true })
    expect((await productsOf(t)).filter(row => row.active).map(row => row.name)).toEqual(['Camisa de lino'])
    expect((await caller.query(current, {})).items.map(row => [row.name, row.active])).toEqual([
      ['Camisa de lino', true],
      ['Pantalón sastre', false],
    ])
  })
})

describe('the quick create still works during a live (S5)', () => {
  it('leaves the new product in the catalogue and in the list of the live in progress', async () => {
    const { t, shopId } = await seeded()
    const liveId = await liveOf(t, shopId)
    const caller = t.withIdentity(first)

    const one = await caller.mutation(create, camisa)
    const two = await caller.mutation(create, pantalon)

    expect(await caller.query(list, {})).toEqual([one, two])
    // S5: creating during a live is not leaving the live to go and file the product elsewhere.
    expect(await caller.query(current, {})).toEqual({ liveId, items: [one, two] })
    expect(await entries(t)).toEqual([[one.productId, 0], [two.productId, 1]])
  })

  it('appends the created product after the ones already listed', async () => {
    const { t, shopId } = await seeded()
    const listed1 = await stored(t, shopId, camisa, { order: 0 })
    await liveOf(t, shopId)
    const caller = t.withIdentity(first)
    await caller.mutation(add, { productId: listed1._id })

    const created = await caller.mutation(create, pantalon)

    expect((await caller.query(current, {})).items.map(row => row.name))
      .toEqual(['Camisa de lino', 'Pantalón sastre'])
    expect(await entries(t)).toEqual([[listed1._id, 0], [created.productId, 1]])
  })

  it('only creates when no live is in progress', async () => {
    const { t } = await seeded()
    const caller = t.withIdentity(first)

    const created = await caller.mutation(create, camisa)

    expect(await caller.query(list, {})).toEqual([created])
    expect(await rowsOf(t)).toEqual([])
    expect(await caller.query(current, {})).toEqual({ liveId: null, items: [] })
  })

  it.each(notReading)('only creates while the newest transmission is %s', async status => {
    const { t, shopId } = await seeded()
    await liveOf(t, shopId, status)

    const created = await t.withIdentity(first).mutation(create, camisa)

    expect(created.name).toBe('Camisa de lino')
    expect(await rowsOf(t)).toEqual([])
  })
})