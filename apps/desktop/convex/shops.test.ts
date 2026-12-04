// @vitest-environment node
/// <reference types="vite/client" />
import { describe, expect, it } from 'vitest'
import { convexTest } from 'convex-test'
import { makeFunctionReference } from 'convex/server'
import schema from './schema'

const modules = { ...import.meta.glob('./**/*.ts'), './_generated/schema.ts': () => import('./schema') }
const current = makeFunctionReference<'query'>('shops:current')
const completeWizard = makeFunctionReference<'mutation'>('shops:completeWizard')
const seedCatalog = makeFunctionReference<'mutation'>('catalog:seedCatalog')
// A verification is written by the QR flow, which lives in another module; this suite calls it to
// prove what a later read of the shop publishes.
const recordVerification = makeFunctionReference<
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

// S10/T9: the alta carries the anchor, and the reads that prove it are the overlay's own — the owner's
// setting read and the token-gated read the encoder composes. Declared as references because
// `_generated/api.d.ts` only gains them on a codegen/deploy run, and this change does not deploy.
const readAnchor = makeFunctionReference<'query', Record<string, never>, { anchor: string }>('overlay:anchor')
const issueOverlayToken = makeFunctionReference<'mutation', Record<string, never>, { token: string }>('overlay:token')
const overlayCurrent = makeFunctionReference<
  'query',
  { token?: string },
  { anchor: string; product: unknown }
>('overlay:current')

const ISSUER = 'https://fixture.clerk.accounts.dev'
const operator = (subject: string) => ({ issuer: ISSUER, subject, tokenIdentifier: `${ISSUER}|${subject}` })
const first = operator('user_first')
const second = operator('user_second')

const wizardInput = {
  name: 'Tienda Uno',
  description: 'Ropa urbana',
  categorySlugs: ['ropa-y-accesorios'],
  paymentMethodSlugs: ['nequi'],
  paymentData: [{ slug: 'nequi', value: '3001234567' }],
  whatsapp: { dialCode: '+57', number: '3001234567' },
}

// Both wallet methods capture a phone number and the savings account captures an
// account number, so every kind is reachable from the same fixture.
const everyMethod = ['nequi', 'llave-bre-b', 'daviplata', 'transferencia-ahorros']

// The catalogues are data, so every case starts from a seeded database: the backend
// validates against the rows, never against a list compiled into the function.
async function seeded() {
  const t = convexTest(schema, modules)
  await t.mutation(seedCatalog, {})
  return t
}

// The code and field are the contract the screen translates into operator copy.
async function rejection(run: () => Promise<unknown>) {
  try {
    await run()
  } catch (error) {
    return (error as { data?: unknown }).data
  }
  throw new Error('the backend accepted an invalid submission')
}

describe('shops.completeWizard — catalogue-backed shop configuration', () => {
  it('rejects anonymous callers on both functions', async () => {
    const t = await seeded()
    await expect(t.query(current, {})).rejects.toThrow('Unauthorized')
    await expect(t.mutation(completeWizard, wizardInput)).rejects.toThrow('Unauthorized')
  })

  it('creates one shop owned by the authenticated identity and returns the public view', async () => {
    const t = await seeded()
    const shop = await t.withIdentity(first).mutation(completeWizard, wizardInput)

    expect(shop).toMatchObject({
      name: 'Tienda Uno',
      description: 'Ropa urbana',
      categorySlugs: ['ropa-y-accesorios'],
      paymentMethodSlugs: ['nequi'],
      paymentData: [{ slug: 'nequi', value: '3001234567' }],
      whatsapp: { dialCode: '+57', number: '3001234567' },
      tiktokBotHandle: null,
      whatsappBotNumber: null,
    })
    // One datum per accepted method: the single Bre-B key is gone.
    expect(shop).not.toHaveProperty('breBKey')
    expect(typeof shop.shopId).toBe('string')
    const rows = await t.run(async ctx => ctx.db.query('shops').collect())
    expect(rows).toHaveLength(1)
    expect(rows[0].ownerId).toBe(first.tokenIdentifier)
  })

  it('trims the operator inputs and stores the WhatsApp number as digits', async () => {
    const t = await seeded()
    const shop = await t.withIdentity(first).mutation(completeWizard, {
      name: '  Tienda Uno  ',
      description: '  Ropa urbana  ',
      categorySlugs: [' ropa-y-accesorios ', 'calzado'],
      paymentMethodSlugs: [' nequi '],
      paymentData: [{ slug: ' nequi ', value: '  3001234567  ' }],
      whatsapp: { dialCode: '+57', number: ' 300-123 4567 ' },
    })

    expect(shop.name).toBe('Tienda Uno')
    expect(shop.description).toBe('Ropa urbana')
    expect(shop.categorySlugs).toEqual(['ropa-y-accesorios', 'calzado'])
    expect(shop.paymentMethodSlugs).toEqual(['nequi'])
    expect(shop.paymentData).toEqual([{ slug: 'nequi', value: '3001234567' }])
    expect(shop.whatsapp).toEqual({ dialCode: '+57', number: '3001234567' })
  })

  it('refuses a client-supplied shop or owner identity', async () => {
    const t = await seeded()
    const caller = t.withIdentity(first)
    const created = await caller.mutation(completeWizard, wizardInput)

    await expect(caller.mutation(completeWizard, { ...wizardInput, shopId: created.shopId })).rejects.toThrow()
    await expect(caller.mutation(completeWizard, { ...wizardInput, ownerId: second.tokenIdentifier })).rejects.toThrow()
    const rows = await t.run(async ctx => ctx.db.query('shops').collect())
    expect(rows).toHaveLength(1)
    expect(rows[0].ownerId).toBe(first.tokenIdentifier)
  })

  it.each([
    ['an unknown category', { categorySlugs: ['ropa-y-accesorios', 'juguetes'] }, { code: 'shop-category-unknown', field: 'categorySlugs' }],
    ['no category', { categorySlugs: [] }, { code: 'shop-categories-required', field: 'categorySlugs' }],
    ['an unknown payment method', { paymentMethodSlugs: ['efectivo'], paymentData: [{ slug: 'efectivo', value: '3001234567' }] }, { code: 'shop-payment-method-unknown', field: 'paymentMethodSlugs' }],
    ['no payment method', { paymentMethodSlugs: [], paymentData: [] }, { code: 'shop-payment-methods-required', field: 'paymentMethodSlugs' }],
    ['no payment datum at all', { paymentData: [] }, { code: 'shop-payment-data-required', field: 'paymentData' }],
    ['a method without its datum', { paymentMethodSlugs: ['nequi', 'daviplata'], paymentData: [{ slug: 'nequi', value: '3001234567' }] }, { code: 'shop-payment-data-required', field: 'paymentData' }],
    ['a datum for a method that is not selected', { paymentData: [{ slug: 'nequi', value: '3001234567' }, { slug: 'daviplata', value: '3001234568' }] }, { code: 'shop-payment-data-unexpected', field: 'paymentData' }],
    ['a duplicated datum slug', { paymentData: [{ slug: 'nequi', value: '3001234567' }, { slug: 'nequi', value: '3001234568' }] }, { code: 'shop-payment-data-duplicate', field: 'paymentData' }],
    ['a blank datum value', { paymentData: [{ slug: 'nequi', value: '   ' }] }, { code: 'shop-payment-data-invalid', field: 'paymentData' }],
    ['a phone datum with six digits', { paymentData: [{ slug: 'nequi', value: '300123' }] }, { code: 'shop-payment-data-invalid', field: 'paymentData' }],
    ['a phone datum with sixteen digits', { paymentData: [{ slug: 'nequi', value: '3'.repeat(16) }] }, { code: 'shop-payment-data-invalid', field: 'paymentData' }],
    ['a phone datum with letters', { paymentData: [{ slug: 'nequi', value: '300abc4567' }] }, { code: 'shop-payment-data-invalid', field: 'paymentData' }],
    ['a Daviplata number with six digits', { paymentMethodSlugs: ['daviplata'], paymentData: [{ slug: 'daviplata', value: '300123' }] }, { code: 'shop-payment-data-invalid', field: 'paymentData' }],
    ['a Bre-B key shorter than three characters', { paymentMethodSlugs: ['llave-bre-b'], paymentData: [{ slug: 'llave-bre-b', value: 'ab' }] }, { code: 'shop-payment-data-invalid', field: 'paymentData' }],
    ['a Bre-B key longer than forty characters', { paymentMethodSlugs: ['llave-bre-b'], paymentData: [{ slug: 'llave-bre-b', value: 'a'.repeat(41) }] }, { code: 'shop-payment-data-invalid', field: 'paymentData' }],
    ['a Bre-B key with unsupported characters', { paymentMethodSlugs: ['llave-bre-b'], paymentData: [{ slug: 'llave-bre-b', value: 'llave bre-b#' }] }, { code: 'shop-payment-data-invalid', field: 'paymentData' }],
    ['an account with four characters', { paymentMethodSlugs: ['transferencia-ahorros'], paymentData: [{ slug: 'transferencia-ahorros', value: '1234' }] }, { code: 'shop-payment-data-invalid', field: 'paymentData' }],
    ['an account with sixty-one characters', { paymentMethodSlugs: ['transferencia-ahorros'], paymentData: [{ slug: 'transferencia-ahorros', value: 'x'.repeat(61) }] }, { code: 'shop-payment-data-invalid', field: 'paymentData' }],
    ['an account with unsupported characters', { paymentMethodSlugs: ['transferencia-ahorros'], paymentData: [{ slug: 'transferencia-ahorros', value: 'Bancolombia 123/456' }] }, { code: 'shop-payment-data-invalid', field: 'paymentData' }],
    ['an unknown dial code', { whatsapp: { dialCode: '+999', number: '3001234567' } }, { code: 'shop-dial-code-unknown', field: 'dialCode' }],
    ['a WhatsApp number with fewer than seven digits', { whatsapp: { dialCode: '+57', number: '300 123' } }, { code: 'shop-whatsapp-invalid', field: 'number' }],
    ['a WhatsApp number with more than fifteen digits', { whatsapp: { dialCode: '+57', number: '1'.repeat(16) } }, { code: 'shop-whatsapp-invalid', field: 'number' }],
    ['a WhatsApp number with letters', { whatsapp: { dialCode: '+57', number: '300abc4567' } }, { code: 'shop-whatsapp-invalid', field: 'number' }],
    ['an empty WhatsApp number', { whatsapp: { dialCode: '+57', number: '' } }, { code: 'shop-whatsapp-invalid', field: 'number' }],
    ['a name beyond its bound', { name: 'x'.repeat(81) }, { code: 'shop-field-too-long', field: 'name' }],
    ['a description beyond its bound', { description: 'x'.repeat(501) }, { code: 'shop-field-too-long', field: 'description' }],
    // S2: the channel is the owner's declared handle, so it is validated with the same
    // rule the live surface accepts: no arroba, no hyphen, 2–24 of `[A-Za-z0-9._]` and at
    // least one letter or digit so `..` or `__` cannot pass as one.
    ['a channel with a hyphen', { tiktokBotHandle: 'balespi-import' }, { code: 'shop-tiktok-handle-invalid', field: 'tiktokBotHandle' }],
    ['a channel with one character', { tiktokBotHandle: '@a' }, { code: 'shop-tiktok-handle-invalid', field: 'tiktokBotHandle' }],
    ['a channel with twenty-five characters', { tiktokBotHandle: 'a'.repeat(25) }, { code: 'shop-tiktok-handle-invalid', field: 'tiktokBotHandle' }],
    ['a channel with no letter or digit', { tiktokBotHandle: '..' }, { code: 'shop-tiktok-handle-invalid', field: 'tiktokBotHandle' }],
    ['a channel with a space', { tiktokBotHandle: 'balespi import1' }, { code: 'shop-tiktok-handle-invalid', field: 'tiktokBotHandle' }],
    ['a channel with two arrobas', { tiktokBotHandle: '@@balespi.import1' }, { code: 'shop-tiktok-handle-invalid', field: 'tiktokBotHandle' }],
  ])('rejects %s and leaves the stored shop unchanged', async (_case, invalid, expected) => {
    const t = await seeded()
    const caller = t.withIdentity(first)
    const before = await caller.mutation(completeWizard, wizardInput)

    expect(await rejection(() => caller.mutation(completeWizard, { ...wizardInput, ...invalid }))).toEqual(expected)
    expect(await caller.query(current, {})).toEqual(before)
    expect(await t.run(async ctx => ctx.db.query('shops').collect())).toHaveLength(1)
  })

  it.each([
    ['more than ten categories', { categorySlugs: Array.from({ length: 11 }, () => 'otros') }],
    ['more than four payment methods', { paymentMethodSlugs: Array.from({ length: 5 }, () => 'nequi') }],
  ])('rejects %s and leaves the stored shop unchanged', async (_case, invalid) => {
    const t = await seeded()
    const caller = t.withIdentity(first)
    const before = await caller.mutation(completeWizard, wizardInput)

    expect(await rejection(() => caller.mutation(completeWizard, { ...wizardInput, ...invalid })))
      .toEqual({ code: 'shop-list-too-long', field: Object.keys(invalid)[0] })
    expect(await caller.query(current, {})).toEqual(before)
  })

  it('accepts the shortest datum of every kind', async () => {
    const t = await seeded()
    const shop = await t.withIdentity(first).mutation(completeWizard, {
      ...wizardInput,
      paymentMethodSlugs: everyMethod,
      paymentData: [
        { slug: 'nequi', value: '3001234' },
        { slug: 'llave-bre-b', value: 'a.b' },
        { slug: 'daviplata', value: '3001234' },
        { slug: 'transferencia-ahorros', value: '12345' },
      ],
    })

    expect(shop.paymentData).toEqual([
      { slug: 'nequi', value: '3001234' },
      { slug: 'llave-bre-b', value: 'a.b' },
      { slug: 'daviplata', value: '3001234' },
      { slug: 'transferencia-ahorros', value: '12345' },
    ])
  })

  it('accepts the longest datum of every kind', async () => {
    const t = await seeded()
    const key = `${'a_b-c.@'.repeat(6).slice(0, 39)}9`
    const account = `Bancolombia ${'1'.repeat(47)}#`
    expect(account).toHaveLength(60)

    const shop = await t.withIdentity(first).mutation(completeWizard, {
      ...wizardInput,
      paymentMethodSlugs: everyMethod,
      paymentData: [
        { slug: 'nequi', value: '1'.repeat(15) },
        { slug: 'llave-bre-b', value: key },
        { slug: 'daviplata', value: '1'.repeat(15) },
        { slug: 'transferencia-ahorros', value: account },
      ],
    })

    expect(shop.paymentData).toEqual([
      { slug: 'nequi', value: '1'.repeat(15) },
      { slug: 'llave-bre-b', value: key },
      { slug: 'daviplata', value: '1'.repeat(15) },
      { slug: 'transferencia-ahorros', value: account },
    ])
  })

  // S2/S5: the owner declares the account that broadcasts the live, and the value is
  // stored the way the panel reads it: trimmed and without one leading arroba, because
  // `electron/live-surface.cjs` refuses a handle that starts with `@`.
  it('stores the channel the owner declares, normalised the way the panel reads it', async () => {
    const t = await seeded()
    const caller = t.withIdentity(first)

    const created = await caller.mutation(completeWizard, { ...wizardInput, tiktokBotHandle: '  @balespi.import1  ' })
    expect(created.tiktokBotHandle).toBe('balespi.import1')
    let rows = await t.run(async ctx => ctx.db.query('shops').collect())
    expect(rows[0].tiktokBotHandle).toBe('balespi.import1')

    // An owner who types it without the arroba declares the same channel.
    const edited = await caller.mutation(completeWizard, { ...wizardInput, tiktokBotHandle: 'balespi.import1' })
    expect(edited.shopId).toBe(created.shopId)
    expect(edited.tiktokBotHandle).toBe('balespi.import1')
    rows = await t.run(async ctx => ctx.db.query('shops').collect())
    expect(rows).toHaveLength(1)
  })

  it('treats an empty channel as no channel and clears the one the shop had', async () => {
    const t = await seeded()
    const caller = t.withIdentity(first)
    await caller.mutation(completeWizard, { ...wizardInput, tiktokBotHandle: 'balespi.import1' })

    // Without a channel the shop still exists: the panel has a state for it, and the
    // schema keeps the field optional.
    expect((await caller.mutation(completeWizard, { ...wizardInput, tiktokBotHandle: '   ' })).tiktokBotHandle).toBeNull()
    const rows = await t.run(async ctx => ctx.db.query('shops').collect())
    expect(rows[0].tiktokBotHandle).toBeUndefined()
  })

  it('leaves the stored channel alone when the caller does not carry the field at all', async () => {
    const t = await seeded()
    const caller = t.withIdentity(first)
    await caller.mutation(completeWizard, { ...wizardInput, tiktokBotHandle: 'balespi.import1' })

    // Absent is not empty: a caller that predates the field (`convex/dashboard.test.ts` is one)
    // does not declare anything about the channel, so an edit must not wipe what the owner
    // declared. Only the explicit empty string clears it.
    const edited = await caller.mutation(completeWizard, { ...wizardInput, name: 'Tienda Dos' })
    expect(edited.name).toBe('Tienda Dos')
    expect(edited.tiktokBotHandle).toBe('balespi.import1')
    const rows = await t.run(async ctx => ctx.db.query('shops').collect())
    expect(rows).toHaveLength(1)
    expect(rows[0].tiktokBotHandle).toBe('balespi.import1')
  })

  it('counts a phone datum ignoring the spaces, dashes and dots it was typed with', async () => {
    const t = await seeded()
    const shop = await t.withIdentity(first).mutation(completeWizard, {
      ...wizardInput,
      paymentData: [{ slug: 'nequi', value: ' 300 508-9676. ' }],
    })

    // Only the surrounding space is trimmed: the separators are the operator's.
    expect(shop.paymentData).toEqual([{ slug: 'nequi', value: '300 508-9676.' }])
  })

  it('stores each datum only while its method stays selected', async () => {
    const t = await seeded()
    const caller = t.withIdentity(first)
    const withKey = await caller.mutation(completeWizard, {
      ...wizardInput,
      paymentMethodSlugs: ['llave-bre-b', 'nequi'],
      paymentData: [
        { slug: 'llave-bre-b', value: '  @livefy.tienda  ' },
        { slug: 'nequi', value: '3001234567' },
      ],
    })
    expect(withKey.paymentData).toEqual([
      { slug: 'llave-bre-b', value: '@livefy.tienda' },
      { slug: 'nequi', value: '3001234567' },
    ])

    const withoutKey = await caller.mutation(completeWizard, wizardInput)
    expect(withoutKey.paymentData).toEqual([{ slug: 'nequi', value: '3001234567' }])
    const rows = await t.run(async ctx => ctx.db.query('shops').collect())
    expect(rows[0].paymentData).toEqual([{ slug: 'nequi', value: '3001234567' }])
  })

  it('edits the existing shop instead of creating a second one', async () => {
    const t = await seeded()
    const caller = t.withIdentity(first)
    const created = await caller.mutation(completeWizard, wizardInput)
    const before = await t.run(async ctx => (await ctx.db.query('shops').collect())[0])
    // Real time must move on for `updatedAt` to prove the edit wrote the document.
    await new Promise(resolve => setTimeout(resolve, 5))
    const edited = await caller.mutation(completeWizard, {
      name: 'Tienda Dos',
      description: 'Ropa urbana y calzado',
      categorySlugs: ['ropa-y-accesorios', 'calzado'],
      paymentMethodSlugs: ['daviplata'],
      paymentData: [{ slug: 'daviplata', value: '3009998877' }],
      whatsapp: { dialCode: '+57', number: '3009998877' },
    })

    expect(edited.shopId).toBe(created.shopId)
    expect(edited.name).toBe('Tienda Dos')
    const rows = await t.run(async ctx => ctx.db.query('shops').collect())
    expect(rows).toHaveLength(1)
    // The first completion timestamp survives the edit; only `updatedAt` moves.
    expect(rows[0].wizardCompletedAt).toBe(before.wizardCompletedAt)
    expect(rows[0].updatedAt).toBeGreaterThan(before.updatedAt)
  })

  it('keeps each operator isolated on its own shop', async () => {
    const t = await seeded()
    const firstShop = await t.withIdentity(first).mutation(completeWizard, wizardInput)
    const secondShop = await t.withIdentity(second).mutation(completeWizard, { ...wizardInput, name: 'Tienda Dos' })

    expect(secondShop.shopId).not.toBe(firstShop.shopId)
    expect((await t.withIdentity(first).query(current, {}))?.name).toBe('Tienda Uno')
    expect((await t.withIdentity(second).query(current, {}))?.name).toBe('Tienda Dos')
  })

  it('returns null for an authenticated operator without a shop', async () => {
    const t = await seeded()
    expect(await t.withIdentity(first).query(current, {})).toBeNull()
  })
})

it('refuses an invalid channel and leaves the stored shop, its channel included, untouched', async () => {
  const t = await seeded()
  const caller = t.withIdentity(first)
  const before = await caller.mutation(completeWizard, { ...wizardInput, tiktokBotHandle: 'balespi.import1' })

  expect(await rejection(() => caller.mutation(completeWizard, {
    ...wizardInput,
    name: 'Tienda Dos',
    tiktokBotHandle: 'balespi-import',
  }))).toEqual({ code: 'shop-tiktok-handle-invalid', field: 'tiktokBotHandle' })

  // Nothing was written: not the refused handle, and not the name that travelled with it.
  expect(await caller.query(current, {})).toEqual(before)
  const rows = await t.run(async ctx => ctx.db.query('shops').collect())
  expect(rows).toHaveLength(1)
  expect(rows[0].name).toBe('Tienda Uno')
  expect(rows[0].tiktokBotHandle).toBe('balespi.import1')
})

describe('the currency of the shop (S11)', () => {
  // A shop stored before this field existed declared no currency, and the catalogue still has to
  // be priced in one: absent is read as `COP`, never as an error the operator has to clear first.
  it('reads the currency of a shop that never declared one as the default', async () => {
    const t = await seeded()

    const shop = await t.withIdentity(first).mutation(completeWizard, wizardInput)

    expect(shop.currency).toBe('COP')
    expect(await t.withIdentity(first).query(current, {})).toMatchObject({ currency: 'COP' })
    // The default is a reading and not a write: the row keeps the silence it was created with, so
    // a later change of the default is a change of what every undeclared shop means.
    const rows = await t.run(async ctx => ctx.db.query('shops').collect())
    expect(rows[0].currency).toBeUndefined()
  })

  it('stores a declared currency normalized to the code of the closed list', async () => {
    const t = await seeded()

    const shop = await t.withIdentity(first).mutation(completeWizard, { ...wizardInput, currency: ' mxn ' })

    expect(shop.currency).toBe('MXN')
    const rows = await t.run(async ctx => ctx.db.query('shops').collect())
    expect(rows[0].currency).toBe('MXN')
  })

  it('leaves the stored currency alone when a later completion omits it', async () => {
    const t = await seeded()
    const caller = t.withIdentity(first)
    await caller.mutation(completeWizard, { ...wizardInput, currency: 'BRL' })

    // The wizard's later completions carry no currency — the ordinary case is a screen that does
    // not send the field at all — and omitting it must not reset the shop to the default.
    const edited = await caller.mutation(completeWizard, { ...wizardInput, name: 'Tienda Dos' })

    expect(edited.currency).toBe('BRL')
    expect(edited.name).toBe('Tienda Dos')
    const rows = await t.run(async ctx => ctx.db.query('shops').collect())
    expect(rows[0].currency).toBe('BRL')
  })

  it('refuses a currency outside the closed list and writes nothing', async () => {
    const t = await seeded()
    const caller = t.withIdentity(first)
    const before = await caller.mutation(completeWizard, { ...wizardInput, currency: 'BRL' })
    const rowsBefore = await t.run(async ctx => ctx.db.query('shops').collect())

    // `EUR` and the three-letter code of a market this app does not serve, an empty value and prose
    // are all outside the list: the field is a code, not text.
    for (const currency of ['EUR', '   ', 'pesos']) {
      expect(await rejection(() => caller.mutation(completeWizard, {
        ...wizardInput,
        name: 'Tienda Dos',
        currency,
      }))).toEqual({ code: 'shop-currency-invalid', field: 'currency' })
    }

    // Nothing was written: not the refused currency, and not the name that travelled with it.
    expect(await caller.query(current, {})).toEqual(before)
    expect(await t.run(async ctx => ctx.db.query('shops').collect())).toEqual(rowsBefore)
  })
})

describe('platform-owned bot number', () => {
  it('preserves the WhatsApp bot number the platform set and never takes it from the client', async () => {
    const t = await seeded()
    await t.run(async ctx => {
      await ctx.db.insert('shops', {
        ownerId: first.tokenIdentifier,
        name: 'Tienda Uno',
        description: 'Ropa urbana',
        categorySlugs: ['ropa-y-accesorios'],
        paymentMethodSlugs: ['nequi'],
        paymentData: [{ slug: 'nequi', value: '3001234567' }],
        whatsapp: { dialCode: '+57', number: '3001234567' },
        tiktokBotHandle: 'livefy_tienda_uno',
        whatsappBotNumber: '+57 300 400 0001',
        wizardCompletedAt: 1,
        updatedAt: 1,
      })
    })
    const caller = t.withIdentity(first)

    const shop = await caller.mutation(completeWizard, { ...wizardInput, name: 'Tienda Renombrada' })
    expect(shop.name).toBe('Tienda Renombrada')
    expect(shop.whatsappBotNumber).toBe('+57 300 400 0001')

    await expect(caller.mutation(completeWizard, { ...wizardInput, whatsappBotNumber: '3000000000' })).rejects.toThrow()
    const rows = await t.run(async ctx => ctx.db.query('shops').collect())
    expect(rows[0].whatsappBotNumber).toBe('+57 300 400 0001')
  })

  it('no longer keeps the channel the platform set when the owner declares another', async () => {
    const t = await seeded()
    await t.run(async ctx => {
      await ctx.db.insert('shops', {
        ownerId: first.tokenIdentifier,
        name: 'Tienda Uno',
        description: 'Ropa urbana',
        categorySlugs: ['ropa-y-accesorios'],
        paymentMethodSlugs: ['nequi'],
        paymentData: [{ slug: 'nequi', value: '3001234567' }],
        whatsapp: { dialCode: '+57', number: '3001234567' },
        tiktokBotHandle: '@livefy_tienda_uno',
        wizardCompletedAt: 1,
        updatedAt: 1,
      })
    })

    // S5 accepts this consequence in writing: `tiktokBotHandle` is the owner's now, so the
    // owner fixes the account of the bot too. The guarantee returns with the H2 verification.
    const shop = await t.withIdentity(first).mutation(completeWizard, { ...wizardInput, tiktokBotHandle: 'balespi.import1' })
    expect(shop.tiktokBotHandle).toBe('balespi.import1')
  })
})

describe('the verification audit on the public view', () => {
  // S11: the screen needs to know whether the channel was proven, and nothing more. The
  // `open_id` anchor and the identity that verified it are server-side facts.
  it('publishes when the channel was verified and keeps the anchor and the verifier out', async () => {
    const t = await seeded()
    await t.run(async ctx => {
      await ctx.db.insert('shops', {
        ownerId: first.tokenIdentifier,
        name: 'Tienda Uno',
        description: 'Ropa urbana',
        categorySlugs: ['ropa-y-accesorios'],
        paymentMethodSlugs: ['nequi'],
        paymentData: [{ slug: 'nequi', value: '3001234567' }],
        whatsapp: { dialCode: '+57', number: '3001234567' },
        tiktokBotHandle: 'balespi.import1',
        tiktokDisplayName: 'Balespi Import',
        tiktokOpenId: 'open-1',
        tiktokVerifiedAt: 1700000000000,
        tiktokVerifiedBy: first.tokenIdentifier,
        tiktokRefreshTokenSealed: 'v1.aXY=.Y2lwaGVydGV4dA==',
        wizardCompletedAt: 1,
        updatedAt: 1,
      })
    })

    const shop = await t.withIdentity(first).query(current, {})
    expect(shop?.tiktokVerifiedAt).toBe(1700000000000)
    // The name TikTok reports is what makes the account readable as an identity on the screen.
    expect(shop?.tiktokDisplayName).toBe('Balespi Import')
    expect(shop).not.toHaveProperty('tiktokOpenId')
    expect(shop).not.toHaveProperty('tiktokVerifiedBy')
    // The sealed refresh token is a server-side secret: nothing of it reaches the screen.
    expect(shop).not.toHaveProperty('tiktokRefreshTokenSealed')
  })

  it('reports a shop whose channel is declared but not verified as null', async () => {
    const t = await seeded()
    const shop = await t.withIdentity(first).mutation(completeWizard, { ...wizardInput, tiktokBotHandle: 'balespi.import1' })
    expect(shop.tiktokVerifiedAt).toBeNull()
    // Nothing has read that account from TikTok yet, so there is no name to show either.
    expect(shop.tiktokDisplayName).toBeNull()
  })
})
describe('a verification survives only the channel it proved', () => {
  // S11: the audit is about one account. Replacing or clearing the declared channel drops it,
  // because otherwise the screen paints "verificado" for a handle no verification ever read.
  async function verifiedShop(handle = 'balespi.import1') {
    const t = await seeded()
    await t.run(async ctx => {
      await ctx.db.insert('shops', {
        ...wizardInput,
        ownerId: first.tokenIdentifier,
        tiktokBotHandle: handle,
        tiktokDisplayName: 'Balespi Import',
        tiktokOpenId: 'open-1',
        tiktokVerifiedAt: 1700000000000,
        tiktokVerifiedBy: first.tokenIdentifier,
        // The sealed refresh token belongs to that same account, so it travels with the audit.
        tiktokRefreshTokenSealed: 'v1.aXY=.Y2lwaGVydGV4dA==',
        wizardCompletedAt: 1,
        updatedAt: 1,
      })
    })
    return t
  }

  it('clears the audit when the owner replaces the declared channel', async () => {
    const t = await verifiedShop()
    await t.withIdentity(first).mutation(completeWizard, { ...wizardInput, tiktokBotHandle: 'otra.cuenta' })

    const row = await t.run(async ctx => (await ctx.db.query('shops').collect())[0])
    expect(row.tiktokBotHandle).toBe('otra.cuenta')
    expect(row.tiktokVerifiedAt).toBeUndefined()
    expect(row.tiktokOpenId).toBeUndefined()
    expect(row.tiktokDisplayName).toBeUndefined()
    expect(row.tiktokVerifiedBy).toBeUndefined()
    // A token for the previous account must not outlive the channel it was verified for.
    expect(row.tiktokRefreshTokenSealed).toBeUndefined()
  })

  it('clears the audit when the channel is cleared', async () => {
    const t = await verifiedShop()
    await t.withIdentity(first).mutation(completeWizard, { ...wizardInput, tiktokBotHandle: '' })

    const shop = await t.withIdentity(first).query(current, {})
    expect(shop?.tiktokBotHandle).toBeNull()
    expect(shop?.tiktokVerifiedAt).toBeNull()
    expect(shop?.tiktokDisplayName).toBeNull()

    const row = await t.run(async ctx => (await ctx.db.query('shops').collect())[0])
    expect(row.tiktokRefreshTokenSealed).toBeUndefined()
  })

  it('keeps the audit when the same account is declared again with other casing', async () => {
    const t = await verifiedShop('Balespi.Import1')
    await t.withIdentity(first).mutation(completeWizard, { ...wizardInput, tiktokBotHandle: 'balespi.import1' })

    const row = await t.run(async ctx => (await ctx.db.query('shops').collect())[0])
    expect(row.tiktokVerifiedAt).toBe(1700000000000)
    expect(row.tiktokOpenId).toBe('open-1')
    // Same account, so the token it was verified with is still the right one.
    expect(row.tiktokRefreshTokenSealed).toBe('v1.aXY=.Y2lwaGVydGV4dA==')
  })
})

describe('the re-read of the connection on the public view (T10)', () => {
  // The screens get one fact: whether the shop has to reconnect. `null` would be a third state
  // nobody can act on, so the view answers `false` for a healthy shop — and for one that was never
  // re-read, which is not a shop that needs anything.
  const CHECKED_AT = 1700000005000

  async function flaggedShop() {
    const t = await seeded()
    await t.run(async ctx => {
      await ctx.db.insert('shops', {
        ...wizardInput,
        ownerId: first.tokenIdentifier,
        tiktokBotHandle: 'balespi.import1',
        tiktokDisplayName: 'Balespi Import',
        tiktokOpenId: 'open-1',
        tiktokVerifiedAt: 1700000000000,
        tiktokVerifiedBy: first.tokenIdentifier,
        tiktokRefreshTokenSealed: 'v1.aXY=.Y2lwaGVydGV4dA==',
        tiktokCheckedAt: CHECKED_AT,
        tiktokReconnectRequired: true,
        wizardCompletedAt: 1,
        updatedAt: 1,
      })
    })
    return t
  }

  it('answers false for a shop that was never re-read', async () => {
    const t = await seeded()
    const shop = await t.withIdentity(first).mutation(completeWizard, { ...wizardInput, tiktokBotHandle: 'balespi.import1' })
    expect(shop.tiktokReconnectRequired).toBe(false)
  })

  it('publishes the flag the last read set, and nothing about the read itself', async () => {
    const shop = await (await flaggedShop()).withIdentity(first).query(current, {})
    expect(shop?.tiktokReconnectRequired).toBe(true)
    // The date of the read and the sealed credential behind it stay server-side.
    expect(shop).not.toHaveProperty('tiktokCheckedAt')
    expect(shop).not.toHaveProperty('tiktokRefreshTokenSealed')
  })

  // The verification write does not carry this column, so what stops a fresh proof from reading as
  // a shop that still needs to reconnect is the order of the two facts: TikTok authorising the
  // account again is later than the read that found it unreachable, and the finding is history.
  // The finding belongs to the account it was about: replacing the channel drops it with the rest
  // of the audit, instead of asking the owner to reconnect the account they just replaced.
  it('drops the finding when the owner replaces the channel it was about', async () => {
    const t = await flaggedShop()
    await t.withIdentity(first).mutation(completeWizard, { ...wizardInput, tiktokBotHandle: 'otra.cuenta' })

    const row = await t.run(async ctx => (await ctx.db.query('shops').collect())[0])
    expect(row.tiktokReconnectRequired).toBeUndefined()
    expect(row.tiktokCheckedAt).toBeUndefined()
    expect((await t.withIdentity(first).query(current, {}))?.tiktokReconnectRequired).toBe(false)
  })

  it('stops publishing the flag once a new verification proves the account again', async () => {
    const t = await flaggedShop()
    await t.mutation(recordVerification, {
      ownerId: first.tokenIdentifier,
      handle: 'balespi.import1',
      openId: 'open-1',
      displayName: 'Balespi Import',
      verifiedAt: CHECKED_AT + 1,
      refreshTokenSealed: 'v1.bXY=.bmV3Y2lwaGVy',
      token: 'qr-token-1',
    })

    const shop = await t.withIdentity(first).query(current, {})
    expect(shop?.tiktokReconnectRequired).toBe(false)
    // The proof that just happened is the one the screen paints, with its own date.
    expect(shop?.tiktokVerifiedAt).toBe(CHECKED_AT + 1)
  })
})

// O1 (issue #98), S10/T9: the position of the piece is chosen in the same alta that creates the shop,
// so it travels with the write that creates it instead of waiting for a shop to exist and be edited.
// The four values are the closed union of `convex/lib/overlay.ts` — the same validator the anchor's own
// write uses — so a fifth position is refused before anything is stored, never coerced to the foot.
const anchors = ['footer', 'top-center', 'top-left', 'top-right'] as const

describe('the anchor travels with the alta that creates the shop (S10)', () => {
  it('persists the anchor the alta chose, and both reads answer it', async () => {
    const t = await seeded()
    const caller = t.withIdentity(first)

    await caller.mutation(completeWizard, { ...wizardInput, overlayAnchor: 'top-center' })

    // The owner's read is what the configuration screen paints when it is opened again.
    expect(await caller.query(readAnchor, {})).toEqual({ anchor: 'top-center' })
    // The public read the encoder composes answers the same value: the alta cannot leave the page at
    // the foot while the shop says otherwise, and it does not need a second write to agree.
    const { token } = await caller.mutation(issueOverlayToken, {})
    expect(await t.query(overlayCurrent, { token })).toMatchObject({ anchor: 'top-center', product: null })
  })

  it.each(anchors)('stores the anchor %s chosen before the shop existed', async anchor => {
    const t = await seeded()
    const caller = t.withIdentity(first)

    await caller.mutation(completeWizard, { ...wizardInput, overlayAnchor: anchor })

    const rows = await t.run(async ctx => ctx.db.query('shops').collect())
    expect(rows[0].overlayAnchor).toBe(anchor)
    expect(await caller.query(readAnchor, {})).toEqual({ anchor })
  })

  it('stores nothing when the alta declares no anchor, which reads as «al pie»', async () => {
    const t = await seeded()
    const caller = t.withIdentity(first)

    await caller.mutation(completeWizard, wizardInput)

    // Absent is silence and not a write: the default is a reading, the same one a shop stored before
    // the setting existed receives.
    expect(await caller.query(readAnchor, {})).toEqual({ anchor: 'footer' })
    const rows = await t.run(async ctx => ctx.db.query('shops').collect())
    expect(rows[0].overlayAnchor).toBeUndefined()
  })

  it('refuses an anchor outside the four and creates no shop at all', async () => {
    const t = await seeded()
    const caller = t.withIdentity(first)

    // S7 closes the list: the creation write takes the union and nothing else. A text field here would
    // let a fifth position in, and the page would have no drawing to compose.
    await expect(
      caller.mutation(completeWizard, { ...wizardInput, overlayAnchor: 'bottom-left' as unknown as 'footer' }),
    ).rejects.toThrow()

    // Nothing was written: the refusal is the argument's, before any row exists.
    expect(await caller.query(current, {})).toBeNull()
    expect(await t.run(async ctx => ctx.db.query('shops').collect())).toHaveLength(0)
  })

  it('leaves the stored anchor alone when a later completion of the wizard omits it', async () => {
    const t = await seeded()
    const caller = t.withIdentity(first)
    await caller.mutation(completeWizard, { ...wizardInput, overlayAnchor: 'top-right' })

    // The edit path writes the position with its own mutation the moment it is chosen, so its save
    // carries no anchor — and that save must not reset the shop to the default.
    const edited = await caller.mutation(completeWizard, { ...wizardInput, name: 'Tienda Dos' })

    expect(edited.name).toBe('Tienda Dos')
    expect(await caller.query(readAnchor, {})).toEqual({ anchor: 'top-right' })
    const rows = await t.run(async ctx => ctx.db.query('shops').collect())
    expect(rows[0].overlayAnchor).toBe('top-right')
  })
})
