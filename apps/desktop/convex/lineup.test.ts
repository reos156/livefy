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
// offered (S4) — a list that does not gate the offer would be decoration.
//
// S8 (L12 of `odd/tasks/lista-del-live.md`) corrects the first of those: preparing the list is the
// catalogue's job and happens **before** the transmission, so a row can be the shop's prepared list
// with no live behind it. Only the offer still needs one. The two states of the table are what
// every case below says explicitly: a row with a `liveId` belongs to that transmission, a row without
// one is prepared for the next.
//
// The references are declared here instead of read from `_generated/api.d.ts` because that file only
// gains these modules on a codegen/deploy run, and this change must not deploy — the pattern
// `products.test.ts` uses.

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

// `liveId` is the transmission the entries belong to, or `null` when the list is the shop's prepared
// one — the list the next live will use (S8). Either way the answer has the same shape, which is what
// lets the screen paint one thing.
type Lineup = { liveId: Id<'lives'> | null; items: Product[] }

type ProductInput = { name: string; description: string; priceMinor: number; quantity: number }

type LiveStatus = 'connected' | 'reconnecting' | 'offline' | 'suspended-risk' | 'disconnected' | 'ended'

const current = makeFunctionReference<'query', Record<string, never>, Lineup>('lineup:current')
const add = makeFunctionReference<'mutation', { productId: Id<'products'> }, Lineup>('lineup:add')
// The screen's bulk action: the whole catalogue in one click. It takes no arguments either — the
// shop and the state come from the identity and the stored rows, never from the caller.
const addAll = makeFunctionReference<'mutation', Record<string, never>, Lineup>('lineup:addAll')
const remove = makeFunctionReference<'mutation', { productId: Id<'products'> }, Lineup>('lineup:remove')
// The rail's ↑/↓: one product, one place, one direction. It names no index on purpose — a position the
// client computed is a position that has already moved by the time the write lands.
const reorder = makeFunctionReference<
  'mutation',
  { productId: Id<'products'>; direction: 'up' | 'down' },
  Lineup
>('lineup:reorder')

const create = makeFunctionReference<'mutation', ProductInput, Product>('products:create')
const activate = makeFunctionReference<'mutation', { productId: Id<'products'> }, Product>('products:activate')
const archive = makeFunctionReference<'mutation', { productId: Id<'products'> }, Product>('products:archive')
const list = makeFunctionReference<'query', Record<string, never>, Product[]>('products:list')

// The transmission's own flow, so adoption (S8) is exercised the way it happens: the reading is
// opened, then the first batch that carries the handshake is what makes it a live.
const open = makeFunctionReference<'mutation', { roomId: string }, Id<'lives'>>('liveIngest:open')
const append = makeFunctionReference<
  'mutation',
  { liveId: Id<'lives'>; n: number; comments: never[]; events: never[] },
  { insertedComments: number; duplicateComments: number; insertedEvents: number; nextSequence: number }
>('liveIngest:append')
const finish = makeFunctionReference<'mutation', { liveId: Id<'lives'> }, null>('liveIngest:finish')

const ISSUER = 'https://fixture.clerk.accounts.dev'
const operator = (subject: string) => ({ issuer: ISSUER, subject, tokenIdentifier: `${ISSUER}|${subject}` })
const first = operator('user_first')
const second = operator('user_second')

const ROOM = '7665123456789012345'

type Test = ReturnType<typeof convexTest>

const shopRow = (ownerId: string) => ({
  ownerId,
  name: 'Tienda Uno',
  description: 'Ropa urbana',
  categorySlugs: ['ropa-y-accesorios'],
  paymentMethodSlugs: ['nequi'],
  paymentData: [{ slug: 'nequi', value: '3001234567' }],
  whatsapp: { dialCode: '+57', number: '3001234567' },
  // The channel the reading is opened for; `liveIngest:open` refuses a shop that declares none.
  tiktokBotHandle: 'balespi.import1',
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
 * the one the lineup resolves as «the live» — the same row `currentLive` answers about.
 */
async function liveOf(t: Test, shopId: Id<'shops'>, status: LiveStatus = 'connected', startedAt = 1_000) {
  return await t.run(async ctx =>
    ctx.db.insert('lives', {
      shopId,
      roomId: ROOM,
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

/** An entry of one transmission's list, written by hand (S1). */
async function listed(t: Test, shopId: Id<'shops'>, liveId: Id<'lives'>, productId: Id<'products'>, order: number) {
  return await t.run(async ctx => ctx.db.insert('lineupItems', { shopId, liveId, productId, order }))
}

/** A prepared entry: the shop's list for the next transmission, with no live behind it (S8). */
async function prepared(t: Test, shopId: Id<'shops'>, productId: Id<'products'>, order: number) {
  return await t.run(async ctx => ctx.db.insert('lineupItems', { shopId, productId, order }))
}

/** Every stored row of the lineup, which is what "nothing was written" is checked against. */
const rowsOf = (t: Test) => t.run(async ctx => ctx.db.query('lineupItems').collect())

const productsOf = (t: Test) => t.run(async ctx => ctx.db.query('products').collect())

/** The table `lineupItems` keyed by the product, in stored order. */
const entries = async (t: Test) => (await rowsOf(t)).map(row => [row.productId, row.order] as const)

/**
 * The stored position of every row, keyed by the product's name and the list it belongs to. The raw
 * table comes back in insertion order, so a case about a swap would otherwise be asserting the order
 * rows were created in; this reads the positions themselves, which is what a move changes.
 */
const positionsOf = async (t: Test) => {
  const lineupRows = await rowsOf(t)
  const nameOf = new Map((await productsOf(t)).map(product => [product._id, product.name]))
  return Object.fromEntries(lineupRows.map(row => [
    `${nameOf.get(row.productId)} · ${row.liveId === undefined ? 'preparada' : 'live'}`,
    row.order,
  ]))
}

/**
 * The two states of S8, told apart: `[productId, liveId or null, order]`. A `null` in the middle is
 * a prepared row, and it is what "the row survived the ending" is proven with.
 */
const states = async (t: Test) =>
  (await rowsOf(t)).map(row => [row.productId, row.liveId ?? null, row.order] as const)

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
// the one list in `lib/liveConnection` (`isOver`). None of them is a live happening, so the list the
// shop reads in them is the prepared one (S8).
const notReading: LiveStatus[] = ['reconnecting', 'offline', 'ended', 'disconnected', 'suspended-risk']

describe('lineup.current — the live’s list, or the prepared list (S1, S8)', () => {
  it('answers no live and an empty list when the shop has neither a transmission nor a prepared list', async () => {
    const { t } = await seeded()

    expect(await t.withIdentity(first).query(current, {})).toEqual({ liveId: null, items: [] })
  })

  it('answers no live and the prepared list the catalogue assembled (S8)', async () => {
    const { t, shopId } = await seeded()
    const one = await stored(t, shopId, camisa, { order: 0 })
    const two = await stored(t, shopId, pantalon, { order: 1 })
    // Prepared by hand in the order the operator chose, which is not the catalogue's: the list has
    // its own order and the prepared list is a list like any other.
    await prepared(t, shopId, two._id, 0)
    await prepared(t, shopId, one._id, 1)

    expect(await t.withIdentity(first).query(current, {})).toEqual({
      liveId: null,
      items: [expect.objectContaining({ name: 'Pantalón sastre' }), expect.objectContaining({ name: 'Camisa de lino' })],
    })
  })

  it.each(notReading)(
    'answers the prepared list and no live while the newest transmission is %s',
    async status => {
      const { t, shopId } = await seeded()
      const liveId = await liveOf(t, shopId, status)
      const old = await stored(t, shopId, camisa, { order: 0 })
      const next = await stored(t, shopId, pantalon, { order: 1 })
      // A row of a transmission that is not happening is not painted — the prepared list is — and
      // nothing deletes it either: only the write that ends a live empties that live's list.
      await listed(t, shopId, liveId, old._id, 0)
      await prepared(t, shopId, next._id, 0)

      expect(await t.withIdentity(first).query(current, {})).toEqual({
        liveId: null,
        items: [expect.objectContaining({ name: 'Pantalón sastre' })],
      })
      expect(await rowsOf(t)).toHaveLength(2)
    },
  )

  it('reads the rows of the live in progress and never another transmission of the same shop', async () => {
    const { t, shopId } = await seeded()
    // A previous transmission of the same shop that still carries entries: rows are keyed by the
    // live, so a new one cannot inherit them even when an old row survives.
    const previous = await liveOf(t, shopId, 'ended', 1_000)
    const product = await stored(t, shopId, camisa)
    await listed(t, shopId, previous, product._id, 0)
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

  it('reads only the calling shop’s list, in both states', async () => {
    const { t, mine, theirs } = await twoShops()
    const myProduct = await stored(t, mine, camisa)
    const theirProduct = await stored(t, theirs, pantalon)
    // Both shops prepared a list before any transmission.
    await prepared(t, mine, myProduct._id, 0)
    await prepared(t, theirs, theirProduct._id, 0)

    expect((await t.withIdentity(first).query(current, {})).items.map(row => row.name))
      .toEqual(['Camisa de lino'])
    expect((await t.withIdentity(second).query(current, {})).items.map(row => row.name))
      .toEqual(['Pantalón sastre'])

    // And while both are broadcasting, each reads the list of its own live.
    const myLive = await liveOf(t, mine)
    const theirLive = await liveOf(t, theirs)
    await t.run(async ctx => {
      for (const row of await ctx.db.query('lineupItems').collect()) {
        await ctx.db.patch(row._id, { liveId: row.shopId === mine ? myLive : theirLive })
      }
    })

    expect((await t.withIdentity(first).query(current, {})).liveId).toBe(myLive)
    expect((await t.withIdentity(second).query(current, {})).liveId).toBe(theirLive)
  })
})

describe('lineup.add — the product goes last, once (S1, S8)', () => {
  it('appends the product after the ones already in the live’s list', async () => {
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
    expect(await states(t)).toEqual([[one._id, liveId, 0], [two._id, liveId, 1]])
    // The list is its own thing: being in it does not write to the catalogue row.
    expect((await productsOf(t)).map(row => [row.name, row.active, row.order, row.updatedAt])).toEqual([
      ['Camisa de lino', false, 0, 1],
      ['Pantalón sastre', false, 1, 1],
    ])
  })

  it('prepares the list when no live is in progress, scoped to the shop and without a live', async () => {
    const { t, shopId } = await seeded()
    const product = await stored(t, shopId, camisa)
    const before = await productsOf(t)

    // S8: assembling the list is preparation, so it works with the shop offline and the row it
    // writes is the prepared one — present `shopId`, absent `liveId`.
    expect(await t.withIdentity(first).mutation(add, { productId: product._id })).toEqual({
      liveId: null,
      items: [expect.objectContaining({ name: 'Camisa de lino' })],
    })
    expect(await states(t)).toEqual([[product._id, null, 0]])
    // Preparing a list is not editing the catalogue.
    expect(await productsOf(t)).toEqual(before)
  })

  it('appends after the prepared rows already there when the live is over', async () => {
    const { t, shopId } = await seeded()
    const liveId = await liveOf(t, shopId, 'connected')
    const one = await stored(t, shopId, camisa, { order: 0 })
    const two = await stored(t, shopId, pantalon, { order: 1 })
    const caller = t.withIdentity(first)
    await t.run(async ctx => ctx.db.patch(liveId, { status: 'ended' as const }))
    // A prepared row written before the field existed must keep its place: the position is the
    // stored floor plus one, never the count of rows.
    await prepared(t, shopId, one._id, 4)

    const answer = await caller.mutation(add, { productId: two._id })

    expect(answer.liveId).toBeNull()
    expect(answer.items.map(row => row.name)).toEqual(['Camisa de lino', 'Pantalón sastre'])
    expect(await states(t)).toEqual([[one._id, null, 4], [two._id, null, 5]])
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

  it('succeeds without writing when the prepared list already holds the product', async () => {
    const { t, shopId } = await seeded()
    const product = await stored(t, shopId, camisa)
    await prepared(t, shopId, product._id, 0)
    const before = await rowsOf(t)

    const answer = await t.withIdentity(first).mutation(add, { productId: product._id })

    // One entry per product per shop per state (S8): preparing it twice is still one row.
    expect(answer.items).toHaveLength(1)
    expect(await rowsOf(t)).toEqual(before)
  })

  it('refuses another shop’s product and a product that does not exist, in both states', async () => {
    const { t, mine, theirs } = await twoShops()
    const theirProduct = await stored(t, theirs, pantalon)
    const missing = await stored(t, mine, camisa)
    await t.run(async ctx => ctx.db.delete(missing._id))
    const before = await rowsOf(t)
    const productsBefore = await productsOf(t)

    // No live in progress: naming another shop's product is refused by ownership, not by state.
    expect(await rejection(() => t.withIdentity(first).mutation(add, { productId: theirProduct._id })))
      .toEqual({ code: 'product-not-found', field: 'productId' })
    expect(await rejection(() => t.withIdentity(first).mutation(add, { productId: missing._id })))
      .toEqual({ code: 'product-not-found', field: 'productId' })

    // And with a live in progress, exactly the same.
    await liveOf(t, mine)
    await liveOf(t, theirs)
    expect(await rejection(() => t.withIdentity(first).mutation(add, { productId: theirProduct._id })))
      .toEqual({ code: 'product-not-found', field: 'productId' })
    expect(await rejection(() => t.withIdentity(first).mutation(add, { productId: missing._id })))
      .toEqual({ code: 'product-not-found', field: 'productId' })
    // Naming a product is the only thing a client can try, and a refusal must move nothing (S8).
    expect(await rowsOf(t)).toEqual(before)
    expect(await productsOf(t)).toEqual(productsBefore)
  })

  it('rejects an anonymous caller and writes nothing', async () => {
    const { t, shopId } = await seeded()
    const product = await stored(t, shopId, camisa)

    await expect(t.mutation(add, { productId: product._id })).rejects.toThrow(/Unauthorized|not authenticated/i)
    expect(await rowsOf(t)).toEqual([])
  })
})

describe('lineup.addAll — the whole catalogue in one click (S5, S8)', () => {
  it('fills the live’s list in the catalogue presentation order, after the entries already there', async () => {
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

  it('fills the prepared list when no live is in progress, and pressing it twice writes nothing', async () => {
    const { t, shopId } = await seeded()
    const one = await stored(t, shopId, camisa, { order: 0 })
    const two = await stored(t, shopId, pantalon, { order: 1 })
    const caller = t.withIdentity(first)

    // S8: «Enviar todos» is preparation too, so it works without a transmission.
    const answer = await caller.mutation(addAll, {})

    expect(answer.liveId).toBeNull()
    expect(answer.items.map(row => row.name)).toEqual(['Camisa de lino', 'Pantalón sastre'])
    expect(await states(t)).toEqual([[one._id, null, 0], [two._id, null, 1]])

    const before = await rowsOf(t)
    expect(await caller.mutation(addAll, {})).toEqual(answer)
    expect(await rowsOf(t)).toEqual(before)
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

  it('fills only the calling shop’s list and never touches a foreign catalogue', async () => {
    const { t, mine, theirs } = await twoShops()
    const myProduct = await stored(t, mine, camisa, { order: 0 })
    const theirProduct = await stored(t, theirs, pantalon, { order: 0 })

    await t.withIdentity(first).mutation(addAll, {})

    // No live in progress either side: the shop scope is the identity's, so the bulk action cannot
    // reach another catalogue and cannot reach another shop's prepared list (S8).
    expect(await states(t)).toEqual([[myProduct._id, null, 0]])
    expect((await t.withIdentity(second).query(current, {})).items).toEqual([])
    expect((await rowsOf(t)).map(row => row.productId)).not.toContain(theirProduct._id)
  })

  it('never lists an archived product', async () => {
    const { t, shopId } = await seeded()
    const kept = await stored(t, shopId, camisa, { order: 0 })
    const retired = await stored(t, shopId, pantalon, { order: 1 })
    const caller = t.withIdentity(first)
    await caller.mutation(archive, { productId: retired._id })

    const answer = await caller.mutation(addAll, {})

    // S9: an archived product is history and cannot be offered, so adding everything means adding
    // the living catalogue, not the rows it keeps for reading.
    expect(answer.items.map(row => row.name)).toEqual(['Camisa de lino'])
    expect(await states(t)).toEqual([[kept._id, null, 0]])
  })

  it('rejects an anonymous caller and writes nothing', async () => {
    const { t, shopId } = await seeded()
    await stored(t, shopId, camisa, { order: 0 })

    await expect(t.mutation(addAll, {})).rejects.toThrow(/Unauthorized|not authenticated/i)
    expect(await rowsOf(t)).toEqual([])
  })
})

describe('lineup.remove — leaving the list (S1, S4, S8)', () => {
  it('takes the product out of the live’s list and leaves the catalogue row as it was', async () => {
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

  it('takes the product out of the prepared list and leaves the rest of it standing', async () => {
    const { t, shopId } = await seeded()
    const one = await stored(t, shopId, camisa, { order: 0 })
    const two = await stored(t, shopId, pantalon, { order: 1 })
    const caller = t.withIdentity(first)
    await caller.mutation(add, { productId: one._id })
    await caller.mutation(add, { productId: two._id })

    const after = await caller.mutation(remove, { productId: one._id })

    // S8: what is prepared can be unprepared — the list is assembled and corrected before the live,
    // not only during it.
    expect(after.liveId).toBeNull()
    expect(after.items.map(row => row.name)).toEqual(['Pantalón sastre'])
    expect(await states(t)).toEqual([[two._id, null, 1]])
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

  it('succeeds without a write when the prepared list does not hold the product', async () => {
    const { t, shopId } = await seeded()
    const product = await stored(t, shopId, camisa)
    const before = await rowsOf(t)

    // No live and no prepared entry: there is nothing to take out, and that is the answer the screen
    // already asked for — never a refusal, because removing is idempotent by design.
    expect(await t.withIdentity(first).mutation(remove, { productId: product._id }))
      .toEqual({ liveId: null, items: [] })
    expect(await rowsOf(t)).toEqual(before)
  })

  it('refuses another shop’s product in both states and leaves both lists untouched', async () => {
    const { t, mine, theirs } = await twoShops()
    const myProduct = await stored(t, mine, camisa)
    const theirProduct = await stored(t, theirs, pantalon)
    // Both lists exist as prepared ones first.
    await t.withIdentity(first).mutation(add, { productId: myProduct._id })
    await t.withIdentity(second).mutation(add, { productId: theirProduct._id })
    const preparedBefore = await rowsOf(t)
    const productsBefore = await productsOf(t)

    expect(await rejection(() => t.withIdentity(second).mutation(remove, { productId: myProduct._id })))
      .toEqual({ code: 'product-not-found', field: 'productId' })
    expect(await rowsOf(t)).toEqual(preparedBefore)
    expect(await productsOf(t)).toEqual(productsBefore)

    // And with a live in progress on both sides, the same refusal.
    await liveOf(t, mine)
    await liveOf(t, theirs)
    expect(await rejection(() => t.withIdentity(second).mutation(remove, { productId: myProduct._id })))
      .toEqual({ code: 'product-not-found', field: 'productId' })
    expect(await rowsOf(t)).toEqual(preparedBefore)
    expect(await productsOf(t)).toEqual(productsBefore)
    // Both lists are still the prepared ones of their shops: nothing was removed and nothing was
    // adopted, because no reading was ever opened.
    expect((await states(t)).map(row => row[1])).toEqual([null, null])
  })

  it('rejects an anonymous caller and writes nothing', async () => {
    const { t, shopId } = await seeded()
    const product = await stored(t, shopId, camisa)
    await t.withIdentity(first).mutation(add, { productId: product._id })

    await expect(t.mutation(remove, { productId: product._id })).rejects.toThrow(/Unauthorized|not authenticated/i)
    expect(await rowsOf(t)).toHaveLength(1)
  })
})

describe('lineup.reorder — one place, one direction (L19)', () => {
  // The list has its own order (S1) and until now it was whatever the adds produced. The rail's ↑/↓
  // exchange a product with its neighbour, and only those two rows move.
  it('moves a product up one place by exchanging it with its neighbour, and answers the new list', async () => {
    const { t, shopId } = await seeded()
    const one = await stored(t, shopId, camisa, { order: 0 })
    const two = await stored(t, shopId, pantalon, { order: 1 })
    const three = await stored(t, shopId, { ...camisa, name: 'Cinturón de cuero' }, { order: 2 })
    const caller = t.withIdentity(first)
    await caller.mutation(addAll, {})
    expect(await entries(t)).toEqual([[one._id, 0], [two._id, 1], [three._id, 2]])

    const answer = await caller.mutation(reorder, { productId: three._id, direction: 'up' })

    // The view comes back in the new order, which is what the rail paints.
    expect(answer.liveId).toBeNull()
    expect(answer.items.map(row => row.name)).toEqual(['Camisa de lino', 'Cinturón de cuero', 'Pantalón sastre'])
    expect(answer).toEqual(await caller.query(current, {}))
    // Two stored positions were exchanged: nothing was deleted and nothing was re-inserted.
    expect(await positionsOf(t)).toEqual({
      'Camisa de lino · preparada': 0,
      'Cinturón de cuero · preparada': 1,
      'Pantalón sastre · preparada': 2,
    })
  })

  it('moves a product down one place by exchanging it with its neighbour', async () => {
    const { t, shopId } = await seeded()
    const one = await stored(t, shopId, camisa, { order: 0 })
    const two = await stored(t, shopId, pantalon, { order: 1 })
    const three = await stored(t, shopId, { ...camisa, name: 'Cinturón de cuero' }, { order: 2 })
    const caller = t.withIdentity(first)
    await caller.mutation(addAll, {})

    const answer = await caller.mutation(reorder, { productId: one._id, direction: 'down' })

    expect(answer.items.map(row => row.name)).toEqual(['Pantalón sastre', 'Camisa de lino', 'Cinturón de cuero'])
    expect(await positionsOf(t)).toEqual({
      'Pantalón sastre · preparada': 0,
      'Camisa de lino · preparada': 1,
      'Cinturón de cuero · preparada': 2,
    })
  })

  // The edge is a success that writes nothing: the operator pressed a control the screen should have
  // disabled, and the stored rows stay byte for byte what they were.
  it('succeeds without writing when the first product asks to go up', async () => {
    const { t, shopId } = await seeded()
    const one = await stored(t, shopId, camisa, { order: 0 })
    const two = await stored(t, shopId, pantalon, { order: 1 })
    const caller = t.withIdentity(first)
    await caller.mutation(addAll, {})
    const before = await rowsOf(t)
    const productsBefore = await productsOf(t)

    const answer = await caller.mutation(reorder, { productId: one._id, direction: 'up' })

    expect(answer).toEqual(await caller.query(current, {}))
    expect(answer.items.map(row => row.name)).toEqual(['Camisa de lino', 'Pantalón sastre'])
    expect(await rowsOf(t)).toEqual(before)
    expect(await productsOf(t)).toEqual(productsBefore)
  })

  it('succeeds without writing when the last product asks to go down', async () => {
    const { t, shopId } = await seeded()
    const one = await stored(t, shopId, camisa, { order: 0 })
    const two = await stored(t, shopId, pantalon, { order: 1 })
    const caller = t.withIdentity(first)
    await caller.mutation(addAll, {})
    const before = await rowsOf(t)

    const answer = await caller.mutation(reorder, { productId: two._id, direction: 'down' })

    expect(answer.items.map(row => row.name)).toEqual(['Camisa de lino', 'Pantalón sastre'])
    expect(await rowsOf(t)).toEqual(before)
  })

  it('refuses a product that is not in the list, without writing anything', async () => {
    const { t, shopId } = await seeded()
    const listedOne = await stored(t, shopId, camisa, { order: 0 })
    const never = await stored(t, shopId, pantalon, { order: 1 })
    await liveOf(t, shopId)
    const caller = t.withIdentity(first)
    await caller.mutation(add, { productId: listedOne._id })
    const before = await rowsOf(t)
    const productsBefore = await productsOf(t)

    // The product exists in the catalogue and is not in this list: the refusal names the list, not
    // the product, because the product is perfectly fine.
    expect(await rejection(() => caller.mutation(reorder, { productId: never._id, direction: 'up' })))
      .toEqual({ code: 'product-not-in-lineup', field: 'productId' })
    expect(await rowsOf(t)).toEqual(before)
    expect(await productsOf(t)).toEqual(productsBefore)
  })

  // The state follows `currentLive`, exactly like every other write of the list (S8): with a live
  // being read the move is the live's, and a prepared row is not an entry of it.
  it('moves the live’s list while a live is being read, and leaves the prepared rows alone', async () => {
    const { t, shopId } = await seeded()
    const liveId = await liveOf(t, shopId)
    const one = await stored(t, shopId, camisa, { order: 0 })
    const two = await stored(t, shopId, pantalon, { order: 1 })
    const waiting = await stored(t, shopId, { ...camisa, name: 'Cinturón de cuero' }, { order: 2 })
    await prepared(t, shopId, waiting._id, 0)
    const caller = t.withIdentity(first)
    await caller.mutation(add, { productId: one._id })
    await caller.mutation(add, { productId: two._id })

    const answer = await caller.mutation(reorder, { productId: two._id, direction: 'up' })

    expect(answer.liveId).toBe(liveId)
    expect(answer.items.map(row => row.name)).toEqual(['Pantalón sastre', 'Camisa de lino'])
    // The two live rows exchanged positions; the prepared row kept its own.
    expect(await positionsOf(t)).toEqual({
      'Cinturón de cuero · preparada': 0,
      'Pantalón sastre · live': 0,
      'Camisa de lino · live': 1,
    })
  })

  it('moves the prepared list when no live is in progress, and leaves a live’s rows alone', async () => {
    const { t, shopId } = await seeded()
    const ended = await liveOf(t, shopId, 'ended', 1_000)
    const one = await stored(t, shopId, camisa, { order: 0 })
    const two = await stored(t, shopId, pantalon, { order: 1 })
    // A row of a transmission that is over: it is not the list the shop reads (S8), so it is not the
    // one a move touches.
    await listed(t, shopId, ended, one._id, 0)
    await prepared(t, shopId, one._id, 0)
    await prepared(t, shopId, two._id, 1)
    const caller = t.withIdentity(first)

    const answer = await caller.mutation(reorder, { productId: two._id, direction: 'up' })

    expect(answer.liveId).toBeNull()
    expect(answer.items.map(row => row.name)).toEqual(['Pantalón sastre', 'Camisa de lino'])
    expect(await positionsOf(t)).toEqual({
      'Camisa de lino · live': 0,
      'Camisa de lino · preparada': 1,
      'Pantalón sastre · preparada': 0,
    })
  })

  it('refuses another shop’s product and writes nothing', async () => {
    const { t, mine, theirs } = await twoShops()
    const myProduct = await stored(t, mine, camisa, { order: 0 })
    const theirProduct = await stored(t, theirs, pantalon, { order: 0 })
    await t.withIdentity(first).mutation(add, { productId: myProduct._id })
    await t.withIdentity(second).mutation(add, { productId: theirProduct._id })
    const before = await rowsOf(t)

    expect(await rejection(() => t.withIdentity(first).mutation(reorder, { productId: theirProduct._id, direction: 'up' })))
      .toEqual({ code: 'product-not-found', field: 'productId' })
    expect(await rowsOf(t)).toEqual(before)
  })

  it('rejects an anonymous caller and writes nothing', async () => {
    const { t, shopId } = await seeded()
    const one = await stored(t, shopId, camisa, { order: 0 })
    const two = await stored(t, shopId, pantalon, { order: 1 })
    await t.withIdentity(first).mutation(add, { productId: one._id })
    await t.withIdentity(first).mutation(add, { productId: two._id })
    const before = await rowsOf(t)

    await expect(t.mutation(reorder, { productId: two._id, direction: 'up' }))
      .rejects.toThrow(/Unauthorized|not authenticated/i)
    expect(await rowsOf(t)).toEqual(before)
  })
})

describe('only what is in the live’s list can be offered (S4)', () => {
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

  it('refuses a product that is only prepared, even while a live is in progress', async () => {
    const { t, shopId } = await seeded()
    await liveOf(t, shopId)
    const product = await stored(t, shopId, camisa)
    // A prepared row of a shop that is broadcasting: the state the model does not produce, written
    // by hand because it is exactly what the membership check must not accept (S8 4).
    await prepared(t, shopId, product._id, 0)
    const before = await productsOf(t)
    const listedBefore = await rowsOf(t)

    expect(await rejection(() => t.withIdentity(first).mutation(activate, { productId: product._id })))
      .toEqual({ code: 'product-not-in-lineup', field: 'productId' })
    // Choosing it is not offering it: the prepared row is not the live's, so the refusal stands and
    // nothing is written — neither the catalogue nor the list.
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

  it('keeps the live refusal before the list one, even for a prepared product', async () => {
    const { t, shopId } = await seeded()
    const product = await stored(t, shopId, camisa)
    // Prepared and not offered: S8 keeps the offer tied to a transmission, so the refusal is the
    // live one the screen already translates (S9, L13) — never the list one.
    await prepared(t, shopId, product._id, 0)
    const before = await productsOf(t)
    const listedBefore = await rowsOf(t)

    expect(await rejection(() => t.withIdentity(first).mutation(activate, { productId: product._id })))
      .toEqual({ code: 'product-live-required', field: 'productId' })
    expect(await productsOf(t)).toEqual(before)
    // The prepared row is not touched either: offering it needs a live, and there is none.
    expect(await rowsOf(t)).toEqual(listedBefore)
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
    expect(await states(t)).toEqual([[one.productId, liveId, 0], [two.productId, liveId, 1]])
  })

  it('appends the created product after the ones already listed', async () => {
    const { t, shopId } = await seeded()
    const listed1 = await stored(t, shopId, camisa, { order: 0 })
    const liveId = await liveOf(t, shopId)
    const caller = t.withIdentity(first)
    await caller.mutation(add, { productId: listed1._id })

    const created = await caller.mutation(create, pantalon)

    expect((await caller.query(current, {})).items.map(row => row.name))
      .toEqual(['Camisa de lino', 'Pantalón sastre'])
    expect(await states(t)).toEqual([[listed1._id, liveId, 0], [created.productId, liveId, 1]])
  })

  it('only creates when no live is in progress', async () => {
    const { t } = await seeded()
    const caller = t.withIdentity(first)

    const created = await caller.mutation(create, camisa)

    // The quick create is the live's shortcut (S5): without a transmission it creates the product
    // and nothing else — the prepared list is assembled by moving products into it.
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

describe('a live starting adopts the prepared list (S8)', () => {
  it('turns the shop’s prepared rows into the live’s list in the write that opens the reading', async () => {
    const { t, shopId } = await seeded()
    const one = await stored(t, shopId, camisa, { order: 0 })
    const two = await stored(t, shopId, pantalon, { order: 1 })
    const caller = t.withIdentity(first)
    // The catalogue prepared the list before the transmission: the operator's real order of work.
    await caller.mutation(add, { productId: two._id })
    await caller.mutation(add, { productId: one._id })

    // Opening the reading is not yet a live: the socket has said nothing, so `currentLive` answers
    // no and the screen keeps painting the prepared list — the operator never sees it vanish.
    const liveId = await caller.mutation(open, { roomId: ROOM })
    expect(await caller.query(current, {})).toEqual({
      liveId: null,
      items: [expect.objectContaining({ name: 'Pantalón sastre' }), expect.objectContaining({ name: 'Camisa de lino' })],
    })

    // The first batch that carries the handshake is what makes it a live being read, and the same
    // write is what adopts the prepared rows.
    await caller.mutation(append, { liveId, n: 1, comments: [], events: [] })

    expect(await caller.query(current, {})).toEqual({
      liveId,
      items: [expect.objectContaining({ name: 'Pantalón sastre' }), expect.objectContaining({ name: 'Camisa de lino' })],
    })
    // The prepared rows are gone as such: they are the live's rows now, in the same order, and no
    // row is left without a live behind it.
    expect(await states(t)).toEqual([[two._id, liveId, 0], [one._id, liveId, 1]])
  })

  it('adopts the prepared rows after the ones the transmission already holds', async () => {
    const { t, shopId } = await seeded()
    const listed1 = await stored(t, shopId, camisa, { order: 0 })
    const next = await stored(t, shopId, pantalon, { order: 1 })
    // A live that is being attempted again keeps what it already listed, and the prepared row is
    // appended after it — never at its own position, which would collide with the stored order.
    const liveId = await liveOf(t, shopId, 'reconnecting')
    const caller = t.withIdentity(first)
    await listed(t, shopId, liveId, listed1._id, 0)
    await prepared(t, shopId, next._id, 0)

    await caller.mutation(append, { liveId, n: 1, comments: [], events: [] })

    expect(await states(t)).toEqual([[listed1._id, liveId, 0], [next._id, liveId, 1]])
  })

  it('adopts only the shop’s own prepared rows and leaves another shop’s list alone', async () => {
    const { t, mine, theirs } = await twoShops()
    const myProduct = await stored(t, mine, camisa, { order: 0 })
    const theirProduct = await stored(t, theirs, pantalon, { order: 0 })
    await t.withIdentity(first).mutation(add, { productId: myProduct._id })
    await t.withIdentity(second).mutation(add, { productId: theirProduct._id })

    const liveId = await t.withIdentity(first).mutation(open, { roomId: ROOM })
    await t.withIdentity(first).mutation(append, { liveId, n: 1, comments: [], events: [] })

    // Adoption is the shop's, derived from the identity: the other shop keeps its prepared list for
    // the live it has not started.
    const liveOfProduct = new Map((await states(t)).map(row => [row[0], row[1]]))
    expect(liveOfProduct.get(myProduct._id)).toBe(liveId)
    expect(liveOfProduct.get(theirProduct._id)).toBeNull()
    expect(await t.withIdentity(second).query(current, {})).toEqual({
      liveId: null,
      items: [expect.objectContaining({ name: 'Pantalón sastre' })],
    })
  })
})

describe('a live that ends takes its list and writes no prepared copy (S1, S8)', () => {
  it('deletes the live’s rows on the write that ends it, and leaves the shop with nothing prepared', async () => {
    const { t, shopId } = await seeded()
    const product = await stored(t, shopId, camisa)
    const caller = t.withIdentity(first)
    await caller.mutation(add, { productId: product._id })
    const liveId = await caller.mutation(open, { roomId: ROOM })
    await caller.mutation(append, { liveId, n: 1, comments: [], events: [] })
    expect(await states(t)).toEqual([[product._id, liveId, 0]])

    await caller.mutation(finish, { liveId })

    // «Se vacía cuando termina» (S1): the live's list is emptied, and what it held is not turned
    // into the next live's prepared list — each live is assembled again (S8 3).
    expect(await rowsOf(t)).toEqual([])
    expect(await caller.query(current, {})).toEqual({ liveId: null, items: [] })

    // And the catalogue can prepare the next one straight away.
    await caller.mutation(add, { productId: product._id })
    expect(await states(t)).toEqual([[product._id, null, 0]])
  })
})