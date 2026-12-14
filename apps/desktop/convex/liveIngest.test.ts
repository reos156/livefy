// @vitest-environment node
/// <reference types="vite/client" />
import { describe, expect, it } from 'vitest'
import { convexTest } from 'convex-test'
import { makeFunctionReference } from 'convex/server'
import schema from './schema'
import type { Id } from './_generated/dataModel'

const modules = { ...import.meta.glob('./**/*.ts'), './_generated/schema.ts': () => import('./schema') }

// T3 (issue #60): with the socket in Electron's main process, the renderer is what writes. The
// public half of that write is this module, and its whole contract is that the shop comes from the
// identity and never from the client: a batch is filed under the caller's shop or it is refused.
//
// The references are declared here because `_generated/api.d.ts` only gains `liveIngest` on a
// codegen/deploy run, and this change must not deploy.

type UserArg = {
  userId: string
  handle: string
  nickname: string
  avatarUrl?: string
  secUid?: string
  isAnonymous: boolean
  level?: number
}

type CommentArg = {
  messageUuid: string
  tiktokMsgId?: string
  user: UserArg
  text: string
  language?: string
  sentAt: number
  receivedAt: number
}

type EventArg = {
  type: string
  tiktokMsgId?: string
  user?: UserArg
  eventAt: number
  receivedAt: number
  payload: unknown
}

type AppendArgs = {
  liveId: Id<'lives'>
  // The outbox numbers a live's batches 1, 2, 3…; it is the only order the client can state.
  n: number
  comments: CommentArg[]
  events: EventArg[]
}

type AppendResult = {
  insertedComments: number
  duplicateComments: number
  insertedEvents: number
  nextSequence: number
}

const open = makeFunctionReference<'mutation', { roomId: string }, Id<'lives'>>('liveIngest:open')
const append = makeFunctionReference<'mutation', AppendArgs, AppendResult>('liveIngest:append')
// B (issue #60): the end of the live, said by the renderer once main reports the vendor announced
// it. It takes the transmission and nothing else — the shop comes from the identity.
const finish = makeFunctionReference<'mutation', { liveId: Id<'lives'> }, null>('liveIngest:finish')
// R3.7 (issue #69): the platform withdrew comments, so they are marked and never deleted. Same rule
// as its neighbours — the transmission is the caller's, the shop is never an argument.
const withdraw = makeFunctionReference<
  'mutation',
  { liveId: Id<'lives'>; deletedIds: string[] },
  { withdrawn: number }
>('liveIngest:withdraw')

const ISSUER = 'https://fixture.clerk.accounts.dev'
const operator = (subject: string) => ({ issuer: ISSUER, subject, tokenIdentifier: `${ISSUER}|${subject}` })
const first = operator('user_first')
const second = operator('user_second')

const ROOM = '7665123456789012345'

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

const user: UserArg = { userId: '100000000001', handle: 'synthetic_user_2', nickname: 'Synthetic User 2', isAnonymous: false }

const commentOf = (messageUuid: string, text: string, sentAt = 1_796_000_000_000): CommentArg => ({
  messageUuid,
  tiktokMsgId: `77${messageUuid.slice(0, 6)}`,
  user,
  text,
  language: 'un',
  sentAt,
  receivedAt: sentAt + 40,
})

const eventOf = (type: string, eventAt = 1_796_000_000_000): EventArg => ({
  type,
  eventAt,
  receivedAt: eventAt + 40,
  payload: { event: type, data: { type, action: type === 'social' ? 'share' : undefined } },
})

// A `roomUserSeq` frame as the vendor sends it: the audience count lives in `payload.data`, and it
// is the only place a transmission's `viewers` may come from (T4c). Asserting it here proves the
// public path derives the audience exactly as the internal writer does.
const roomUserSeqOf = (viewerCount: number, totalViewers?: number, eventAt = 1_796_000_000_000): EventArg => ({
  type: 'roomUserSeq',
  eventAt,
  receivedAt: eventAt + 40,
  payload: {
    event: 'roomUserSeq',
    data: { type: 'roomUserSeq', viewerCount, ...(totalViewers === undefined ? {} : { totalViewers }) },
  },
})

type Test = ReturnType<typeof convexTest>

// Two shops with a channel each, and one transmission on the first shop's channel: everything an
// isolation case needs to try to reach the other shop's rows.
async function seeded() {
  const t = convexTest(schema, modules)
  const firstShop = await t.run(async ctx => ctx.db.insert('shops', shopRow(first.tokenIdentifier, 'balespi.import1')))
  const secondShop = await t.run(async ctx => ctx.db.insert('shops', shopRow(second.tokenIdentifier, 'otra.cuenta')))
  const liveId = await t.run(async ctx =>
    ctx.db.insert('lives', {
      shopId: firstShop,
      roomId: ROOM,
      channelHandle: 'balespi.import1',
      // A reading being attempted, which is what `open` produces before any frame arrives.
      status: 'reconnecting' as const,
      startedAt: 1_796_000_000_000,
    }),
  )
  return { t, firstShop, secondShop, liveId }
}

const livesOf = (t: Test) => t.run(async ctx => ctx.db.query('lives').collect())

const commentsOf = (t: Test, liveId: Id<'lives'>) =>
  t.run(async ctx =>
    (await ctx.db.query('liveComments').collect())
      .filter(row => row.liveId === liveId)
      .sort((left, right) => left.sentAt - right.sentAt),
  )

const eventsOf = (t: Test, liveId: Id<'lives'>) =>
  t.run(async ctx =>
    (await ctx.db.query('liveEvents').collect())
      .filter(row => row.liveId === liveId)
      .sort((left, right) => left.sequence - right.sequence),
  )

const liveOf = (t: Test, liveId: Id<'lives'>) => t.run(async ctx => ctx.db.get(liveId))

/**
 * V4 (issue #110): the numbers a batch brings are their own document.
 *
 * Read by scanning instead of by the `by_live` index: `type Test = ReturnType<typeof convexTest>`
 * loses the schema's data model, so an index read on a table this test knows and the harness's
 * generic does not is a type error. One document per live makes the scan exact anyway.
 */
const runtimeOf = (t: Test, liveId: Id<'lives'>) =>
  t.run(async ctx => {
    const rows = await ctx.db.query('liveRuntime').collect()
    return rows.find(row => row.liveId === liveId) ?? null
  })

/**
 * One product of the shop, prepared in its list (G1, issue #84): what a transmission needs before it
 * can be born, because `openTransmission` refuses a start with an empty list.
 */
async function preparedProduct(t: Test, shopId: Id<'shops'>, name = 'Camisa de lino') {
  const productId = await t.run(async ctx =>
    ctx.db.insert('products', {
      shopId,
      name,
      description: '',
      priceMinor: 8_990_000,
      currency: 'COP',
      quantity: 3,
      active: false,
      order: 0,
      createdAt: 1,
      updatedAt: 1,
    }),
  )
  await t.run(async ctx => ctx.db.insert('lineupItems', { shopId, productId, order: 0 }))
  return productId
}

// The code the screen paints: a refusal is a rejection with a payload, never a silent answer.
async function rejection(run: () => Promise<unknown>) {
  try {
    await run()
  } catch (error) {
    return (error as { data?: unknown }).data
  }
  throw new Error('the backend accepted a call it had to refuse')
}

describe('liveIngest.open — the transmission belongs to the caller', () => {
  it('refuses an anonymous caller and opens nothing', async () => {
    const t = convexTest(schema, modules)
    await t.run(async ctx => ctx.db.insert('shops', shopRow(first.tokenIdentifier, 'balespi.import1')))

    await expect(t.mutation(open, { roomId: ROOM })).rejects.toThrow(/Unauthorized|not authenticated/i)
    expect(await livesOf(t)).toHaveLength(0)
  })

  it('answers shop-not-found for a caller whose own shop does not exist', async () => {
    const t = convexTest(schema, modules)
    await t.run(async ctx => ctx.db.insert('shops', shopRow(second.tokenIdentifier, 'otra.cuenta')))

    expect(await rejection(() => t.withIdentity(first).mutation(open, { roomId: ROOM }))).toEqual({
      code: 'shop-not-found',
    })
    expect(await livesOf(t)).toHaveLength(0)
  })

  it('answers shop-channel-missing for a shop that declares no channel', async () => {
    const t = convexTest(schema, modules)
    await t.run(async ctx => ctx.db.insert('shops', shopRow(first.tokenIdentifier)))

    expect(await rejection(() => t.withIdentity(first).mutation(open, { roomId: ROOM }))).toEqual({
      code: 'shop-channel-missing',
    })
    expect(await livesOf(t)).toHaveLength(0)
  })

  it('opens the transmission of the caller’s shop and its stored channel', async () => {
    const { t, firstShop } = await seeded()

    const liveId = await t.withIdentity(first).mutation(open, { roomId: ROOM })

    const live = await liveOf(t, liveId)
    expect(live).toMatchObject({
      shopId: firstShop,
      roomId: ROOM,
      // The channel is the shop's own, never one the caller sent.
      channelHandle: 'balespi.import1',
      // A reading being attempted: the first batch is what will say it is connected.
      status: 'reconnecting',
    })
    expect(typeof live?.startedAt).toBe('number')
  })

  // S1/S7: the channel is read from the shop row, so there is no argument a client could use to
  // open a transmission on somebody else's live.
  it('accepts no channel from the caller', async () => {
    const { t } = await seeded()

    const withChannel = { roomId: ROOM, channelHandle: 'otra.cuenta' }
    await expect(t.withIdentity(first).mutation(open, withChannel)).rejects.toThrow()
    // The seeded transmission is the only one: the refused call opened nothing.
    expect(await livesOf(t)).toHaveLength(1)
  })

  // Two shops can watch the same room — it is the vendor's id, not ours — and each keeps its own
  // transmission with its own channel, because `openTransmission` filters by shop.
  it('gives two shops watching the same room two transmissions', async () => {
    const { t, firstShop, secondShop, liveId } = await seeded()
    // G1 (issue #84): la segunda tienda nace una transmisión, así que necesita su lista preparada.
    await preparedProduct(t, secondShop)

    const firstLive = await t.withIdentity(first).mutation(open, { roomId: ROOM })
    const secondLive = await t.withIdentity(second).mutation(open, { roomId: ROOM })

    // The first shop reopens the transmission it already had for that room — one live, one row —
    // and the second gets its own, because the room id is the vendor's and not the identity.
    expect(firstLive).toBe(liveId)
    expect(secondLive).not.toBe(firstLive)
    expect(await livesOf(t)).toHaveLength(2)
    expect((await liveOf(t, firstLive))?.shopId).toBe(firstShop)
    expect((await liveOf(t, firstLive))?.channelHandle).toBe('balespi.import1')
    expect((await liveOf(t, secondLive))?.shopId).toBe(secondShop)
    expect((await liveOf(t, secondLive))?.channelHandle).toBe('otra.cuenta')
    // Both are the same room, and that is not what tells them apart (S3).
    expect((await liveOf(t, secondLive))?.roomId).toBe(ROOM)
  })

  // G1 (issue #84), S3: la salvaguarda del servidor. Un live no nace sin ítems en la lista, y el
  // rechazo es un código estable que el renderer traduce como los demás — nunca un error genérico.
  // No queda fila: se rechaza antes del insert, así que no hay ningún live «como si estuviera leyendo».
  it('refuses the birth of a transmission with an empty list, and creates no row', async () => {
    const t = convexTest(schema, modules)
    await t.run(async ctx => ctx.db.insert('shops', shopRow(first.tokenIdentifier, 'balespi.import1')))

    expect(await rejection(() => t.withIdentity(first).mutation(open, { roomId: ROOM }))).toEqual({
      code: 'live-without-products',
    })
    expect(await livesOf(t)).toHaveLength(0)
  })

  // S3: y con la lista preparada el nacimiento sigue siendo el de siempre, así que el rechazo de
  // arriba no es una puerta cerrada.
  it('opens the transmission when the prepared list has a product', async () => {
    const t = convexTest(schema, modules)
    const shopId = await t.run(async ctx => ctx.db.insert('shops', shopRow(first.tokenIdentifier, 'balespi.import1')))
    await preparedProduct(t, shopId)

    const liveId = await t.withIdentity(first).mutation(open, { roomId: ROOM })

    expect((await liveOf(t, liveId))?.shopId).toBe(shopId)
    expect((await liveOf(t, liveId))?.status).toBe('reconnecting')
    expect(await livesOf(t)).toHaveLength(1)
  })

  // S4: la salvaguarda es de apertura y no de permanencia. Un live ya en curso se reabre igual aunque
  // la lista preparada esté vacía: vaciarla con el live abierto no puede cortar la reconexión ni la
  // segunda ventana.
  it('reopens a live already in progress with an empty prepared list', async () => {
    const { t, liveId } = await seeded()
    expect(await t.run(async ctx => ctx.db.query('lineupItems').collect())).toEqual([])

    expect(await t.withIdentity(first).mutation(open, { roomId: ROOM })).toBe(liveId)

    expect(await livesOf(t)).toHaveLength(1)
    expect((await liveOf(t, liveId))?.status).toBe('reconnecting')
  })
})

describe('liveIngest.finish — the transmission says the live is over', () => {
  it('closes the caller’s transmission with the end of the stream, and touches nothing else', async () => {
    const { t, liveId } = await seeded()
    const before = await liveOf(t, liveId)
    const asked = Date.now()

    expect(await t.withIdentity(first).mutation(finish, { liveId })).toBeNull()

    const after = await liveOf(t, liveId)
    // The three fields the end of a live is written with, and not one line of the reading's own
    // record moved: closing a live is not a write about what it said.
    expect(after).toEqual({
      ...before,
      status: 'ended',
      endedAt: expect.any(Number),
      endReason: 'STREAM_END',
    })
    expect(after?.endedAt).toBeGreaterThanOrEqual(asked)
    expect(await t.run(async ctx => ctx.db.query('liveComments').collect())).toHaveLength(0)
  })

  it('refuses another shop’s transmission with live-not-found and leaves it untouched', async () => {
    const { t, liveId } = await seeded()
    const before = await liveOf(t, liveId)

    expect(await rejection(() => t.withIdentity(second).mutation(finish, { liveId }))).toEqual({
      code: 'live-not-found',
    })

    // Not ended, not re-stamped: the other shop's live is exactly as it was.
    expect(await liveOf(t, liveId)).toEqual(before)
    expect((await liveOf(t, liveId))?.status).toBe('reconnecting')
  })

  it('refuses a transmission that does not exist', async () => {
    const { t, liveId } = await seeded()
    await t.run(async ctx => ctx.db.delete(liveId))

    expect(await rejection(() => t.withIdentity(first).mutation(finish, { liveId }))).toEqual({
      code: 'live-not-found',
    })
  })

  it('refuses an anonymous caller and closes nothing', async () => {
    const { t, liveId } = await seeded()

    await expect(t.mutation(finish, { liveId })).rejects.toThrow(/Unauthorized|not authenticated/i)
    expect((await liveOf(t, liveId))?.status).toBe('reconnecting')
  })

  // S3/S7: the shop is the identity's, so no argument can name another one.
  it('accepts no shop from the client', async () => {
    const { t, liveId, secondShop } = await seeded()
    const extra = { shopId: secondShop }

    // The validator has no such argument: the extra field is rejected before the handler runs.
    await expect(t.withIdentity(first).mutation(finish, { liveId, ...extra })).rejects.toThrow()
    expect((await liveOf(t, liveId))?.status).toBe('reconnecting')
  })

  // S9 (L13): «mientras no haya un live no puede haber un producto ofreciéndose». The vendor
  // announcing the end is the ordinary ending, so this write is where the shop stops offering: the
  // offer is taken away in the same transaction that ends the transmission, never by a later job.
  it('leaves the shop offering nothing when the live is over, and touches nothing else', async () => {
    const { t, firstShop, liveId } = await seeded()
    await t.run(async ctx => ctx.db.patch(liveId, { status: 'connected' as const }))
    const offered = await t.run(async ctx =>
      ctx.db.insert('products', {
        shopId: firstShop,
        name: 'Camisa de lino',
        description: 'Talla M, color arena',
        priceMinor: 8_990_000,
        currency: 'COP',
        quantity: 12,
        active: true,
        order: 0,
        createdAt: 1,
        updatedAt: 1,
      }),
    )
    await t.run(async ctx =>
      ctx.db.insert('products', {
        shopId: firstShop,
        name: 'Pantalón sastre',
        description: 'Talla 32, color negro',
        priceMinor: 12_500_000,
        currency: 'COP',
        quantity: 4,
        active: false,
        order: 1,
        createdAt: 1,
        updatedAt: 1,
      }),
    )
    const before = await t.run(async ctx => ctx.db.query('products').collect())

    expect(await t.withIdentity(first).mutation(finish, { liveId })).toBeNull()

    const after = await t.run(async ctx => ctx.db.query('products').collect())
    // Zero offered products, and the offered row keeps everything it said: ending a live is not an
    // edit of the catalogue.
    expect(after.filter(row => row.active)).toEqual([])
    expect(after.find(row => row._id === offered)).toMatchObject({
      name: 'Camisa de lino',
      description: 'Talla M, color arena',
      priceMinor: 8_990_000,
      currency: 'COP',
      quantity: 12,
      active: false,
    })
    // S9.2: only the shop's offered product is this transition's business.
    expect(after.find(row => row.name === 'Pantalón sastre'))
      .toEqual(before.find(row => row.name === 'Pantalón sastre'))
  })

  // P3 (issue #76), S1: «se vacía cuando termina». The list of the live is emptied by the same write
  // that ends it — never by a later job — so a live that ended cannot leave entries behind for the
  // next one to inherit.
  it('empties the live’s list in the same write that ends it', async () => {
    const { t, firstShop, liveId } = await seeded()
    const product = await t.run(async ctx =>
      ctx.db.insert('products', {
        shopId: firstShop,
        name: 'Camisa de lino',
        description: 'Talla M, color arena',
        priceMinor: 8_990_000,
        currency: 'COP',
        quantity: 12,
        active: false,
        order: 0,
        createdAt: 1,
        updatedAt: 1,
      }),
    )
    await t.run(async ctx => ctx.db.insert('lineupItems', { shopId: firstShop, liveId, productId: product, order: 0 }))
    const before = await t.run(async ctx => ctx.db.query('lineupItems').collect())
    expect(before).toHaveLength(1)

    expect(await t.withIdentity(first).mutation(finish, { liveId })).toBeNull()

    // Zero entries for that live, and no prepared copy written in its place (S8): each live is
    // assembled again, and the catalogue row is untouched — emptying the list is not an edit of the
    // product.
    expect(await t.run(async ctx => ctx.db.query('lineupItems').collect())).toEqual([])
    expect(await t.run(async ctx => ctx.db.get(product))).toMatchObject({ name: 'Camisa de lino', quantity: 12 })
  })
})

describe('liveIngest.append — the batch is written under the caller’s shop', () => {
  it('writes the comments and the events, and moves the transmission to connected', async () => {
    const { t, liveId } = await seeded()

    const result = await t.withIdentity(first).mutation(append, {
      liveId,
      n: 1,
      comments: [commentOf('uuid-1', 'hola'), commentOf('uuid-2', '💗')],
      events: [eventOf('like'), eventOf('gift'), roomUserSeqOf(5_222, 11_600_446)],
    })

    expect(result).toEqual({ insertedComments: 2, duplicateComments: 0, insertedEvents: 3, nextSequence: 4 })

    const stored = await commentsOf(t, liveId)
    expect(stored.map(row => row.comment)).toEqual(['hola', '💗'])
    expect(stored.map(row => row.messageUuid)).toEqual(['uuid-1', 'uuid-2'])
    expect(stored.map(row => row.direction)).toEqual(['in', 'in'])

    expect((await eventsOf(t, liveId)).map(row => row.type)).toEqual(['like', 'gift', 'roomUserSeq'])

    // The same write as the internal batch: the counters by type, the audience from the frame the
    // wire sent, and the status a delivering socket reports. V4: the status is the row's, the numbers
    // are the runtime document's.
    expect(await liveOf(t, liveId)).toMatchObject({ status: 'connected' })
    expect(await runtimeOf(t, liveId)).toMatchObject({
      stats: { comments: 2, gifts: 1, likes: 1, members: 0, shares: 0 },
      viewers: { viewerCount: 5_222, totalViewers: 11_600_446 },
    })
  })

  it('refuses another shop’s transmission with live-not-found and writes nothing', async () => {
    const { t, liveId } = await seeded()

    expect(
      await rejection(() =>
        t.withIdentity(second).mutation(append, {
          liveId,
          n: 1,
          comments: [commentOf('uuid-1', 'no es mía')],
          events: [eventOf('like')],
        }),
      ),
    ).toEqual({ code: 'live-not-found' })

    expect(await commentsOf(t, liveId)).toHaveLength(0)
    expect(await eventsOf(t, liveId)).toHaveLength(0)
    // The transmission it tried to write to is untouched: no counters, no status.
    expect(await liveOf(t, liveId)).toMatchObject({ status: 'reconnecting' })
  })

  it('refuses a transmission that does not exist', async () => {
    const { t, liveId } = await seeded()
    await t.run(async ctx => ctx.db.delete(liveId))

    expect(
      await rejection(() => t.withIdentity(first).mutation(append, { liveId, n: 1, comments: [], events: [] })),
    ).toEqual({ code: 'live-not-found' })
  })

  // The replay the outbox makes possible: the same batch sent twice inserts nothing twice, because
  // it is the internal writer's de-duplication and not a second version of it.
  it('inserts nothing twice when the same batch is replayed', async () => {
    const { t, liveId } = await seeded()
    const batch = { liveId, n: 1, comments: [commentOf('uuid-1', 'hola'), commentOf('uuid-2', '💗')], events: [] }

    const written = await t.withIdentity(first).mutation(append, batch)
    const replay = await t.withIdentity(first).mutation(append, batch)

    expect(written).toEqual({ insertedComments: 2, duplicateComments: 0, insertedEvents: 0, nextSequence: 1 })
    expect(replay).toEqual({ insertedComments: 0, duplicateComments: 2, insertedEvents: 0, nextSequence: 1 })
    expect(await commentsOf(t, liveId)).toHaveLength(2)
    // A duplicate is not a comment that was said twice, so it does not move the counter (S5).
    expect((await runtimeOf(t, liveId))?.stats).toMatchObject({ comments: 2 })
  })

  // Nothing but the transmission and its own data crosses from the client: the shop is the
  // identity's and the channel is the shop's.
  it('accepts no shop, owner or channel from the client', async () => {
    const { t, firstShop, secondShop, liveId } = await seeded()

    for (const extra of [
      { shopId: secondShop },
      { channelHandle: 'otra.cuenta' },
      { ownerId: second.tokenIdentifier },
    ]) {
      await expect(
        t.withIdentity(first).mutation(append, { liveId, n: 1, comments: [], events: [], ...extra }),
      ).rejects.toThrow()
    }
    expect(await commentsOf(t, liveId)).toHaveLength(0)
    expect(firstShop).not.toBe(secondShop)
  })
})

describe('liveIngest.withdraw — a comment the platform withdrew is marked, not deleted', () => {
  // R3.7 (issue #69): TikTok retracts a comment and the rail must stop showing it. What it must not
  // do is erase the fact that the comment existed and that the platform withdrew it, so the write
  // is a timestamp on the row and every other field stays as it was read.
  it('marks the stored comment and leaves the row in place', async () => {
    const { t, liveId } = await seeded()
    await t.withIdentity(first).mutation(append, {
      liveId,
      n: 1,
      comments: [commentOf('uuid-1', 'hola'), commentOf('uuid-2', 'sigue ahí')],
      events: [],
    })
    const asked = Date.now()

    expect(await t.withIdentity(first).mutation(withdraw, { liveId, deletedIds: ['uuid-1'] })).toEqual({
      withdrawn: 1,
    })

    const stored = await commentsOf(t, liveId)
    // The row is still the row: two comments, both with their text, and only one marked.
    expect(stored.map(row => row.comment)).toEqual(['hola', 'sigue ahí'])
    expect(stored[0].deletedAt).toBeGreaterThanOrEqual(asked)
    expect(stored[1].deletedAt).toBeUndefined()
    // Nothing else about the transmission moved: a withdrawal is not a write about the reading.
    expect((await runtimeOf(t, liveId))?.stats).toMatchObject({ comments: 2 })
  })

  // A comment deleted before we stored it, or said before this transmission started, is not an
  // error the reading has to survive: it is a deletion of something we never had.
  it('answers zero for an id it never stored, and throws nothing', async () => {
    const { t, liveId } = await seeded()
    await t.withIdentity(first).mutation(append, {
      liveId,
      n: 1,
      comments: [commentOf('uuid-1', 'hola')],
      events: [],
    })

    expect(await t.withIdentity(first).mutation(withdraw, { liveId, deletedIds: ['no-existe'] })).toEqual({
      withdrawn: 0,
    })
    expect((await commentsOf(t, liveId)).map(row => row.deletedAt)).toEqual([undefined])
  })

  // The same rule `finish` and `append` keep: the shop is the identity's, so another shop's
  // transmission is refused instead of being marked by somebody who cannot read it.
  it('refuses another shop’s transmission with live-not-found and marks nothing', async () => {
    const { t, liveId } = await seeded()
    await t.withIdentity(first).mutation(append, {
      liveId,
      n: 1,
      comments: [commentOf('uuid-1', 'hola')],
      events: [],
    })

    expect(await rejection(() => t.withIdentity(second).mutation(withdraw, { liveId, deletedIds: ['uuid-1'] }))).toEqual({
      code: 'live-not-found',
    })
    expect((await commentsOf(t, liveId)).map(row => row.deletedAt)).toEqual([undefined])
  })

  // The vendor re-delivers frames, so the same deletion can arrive twice — in one batch or in two.
  // It is marked once, and the answer counts what was actually marked.
  it('marks the same id once when it arrives twice', async () => {
    const { t, liveId } = await seeded()
    await t.withIdentity(first).mutation(append, {
      liveId,
      n: 1,
      comments: [commentOf('uuid-1', 'hola')],
      events: [],
    })

    expect(await t.withIdentity(first).mutation(withdraw, { liveId, deletedIds: ['uuid-1', 'uuid-1'] })).toEqual({
      withdrawn: 1,
    })
    const markedAt = (await commentsOf(t, liveId))[0].deletedAt
    expect(await t.withIdentity(first).mutation(withdraw, { liveId, deletedIds: ['uuid-1'] })).toEqual({
      withdrawn: 0,
    })
    // The timestamp of the first withdrawal stands: the row records when the platform retracted it.
    expect((await commentsOf(t, liveId))[0].deletedAt).toBe(markedAt)
  })

  // The documented correlation is the comment's `messageUuid`, and the vendor's own message id is
  // the fallback for a row stored from a frame that carried no uuid (see `withdraw` in liveIngest).
  it('falls back to the vendor’s own message id when no uuid matches', async () => {
    const { t, liveId } = await seeded()
    await t.withIdentity(first).mutation(append, {
      liveId,
      n: 1,
      comments: [{ ...commentOf('uuid-1', 'hola'), tiktokMsgId: '7648470148944628496' }],
      events: [],
    })

    expect(
      await t.withIdentity(first).mutation(withdraw, { liveId, deletedIds: ['7648470148944628496'] }),
    ).toEqual({ withdrawn: 1 })
    expect((await commentsOf(t, liveId))[0].deletedAt).toEqual(expect.any(Number))
  })
})
