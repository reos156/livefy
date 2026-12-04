import { ConvexError, v } from 'convex/values'
import { mutation, query } from './_generated/server'
import type { MutationCtx } from './_generated/server'
import type { Doc } from './_generated/dataModel'
import { requireUser } from './lib/requireUser'
// S11: the shop declares the currency its catalogue is priced in, so the shop writes the code and
// the product reads it. The closed list lives in `lib/products.ts` — where it was born as the rule
// of the price (S7) — and both modules read it from there instead of keeping two copies that can
// drift, which is the only way a shop can end up trading in a currency no price can be formatted in.
import { currencyCode, shopCurrency, type Currency } from './lib/products'
// S10: the anchor the alta creates the shop with is the same closed union the anchor's own write
// stores and the overlay page publishes — `convex/lib/overlay.ts` — never a second list that could
// grow a fifth position the page has no drawing for.
import { overlayAnchor as overlayAnchorValue } from './lib/overlay'

// Bounds keep one shop document predictable and small. Categories and payment methods
// are catalogue references now, so the backend checks each slug exists instead of
// accepting free text.
const MAX_NAME = 80
const MAX_DESCRIPTION = 500
const MAX_CATEGORIES = 10
const MAX_PAYMENT_METHODS = 4

// Every accepted method carries exactly one datum, and its kind decides the rule: a
// wallet captures a phone number, Bre-B a key and a savings account an account number.
const PHONE_SEPARATORS = /[\s.-]/g
const PHONE_DIGITS = /^[0-9]{7,15}$/
const KEY_VALUE = /^[A-Za-z0-9._@-]{3,40}$/
// Letters (accented included), digits, spaces and `.` `-` `#`: enough for
// "Bancolombia 123-456789-00" and no room for a value that cannot be an account.
const ACCOUNT_VALUE = /^[\p{L}0-9 .#-]{5,60}$/u

// The contact WhatsApp is mandatory; only its digits are stored, next to the dial code
// the operator chose from the `dialCodes` catalogue.
const WHATSAPP_SEPARATORS = /[\s-]/g
const WHATSAPP_DIGITS = /^[0-9]{7,15}$/

// The channel the shop declares (S2, S5). The rule is the one the live surface accepts, so
// a stored handle is always one the panel can open: letters, digits, dot and underscore,
// 2–24 characters, and at least one letter or digit so `..` cannot pass as a channel.
const TIKTOK_HANDLE = /^(?=.*[A-Za-z0-9])[A-Za-z0-9._]{2,24}$/

type ValidationCode =
  | 'shop-name-required'
  | 'shop-description-required'
  | 'shop-field-too-long'
  | 'shop-categories-required'
  | 'shop-payment-methods-required'
  | 'shop-list-too-long'
  | 'shop-category-unknown'
  | 'shop-payment-method-unknown'
  | 'shop-payment-data-required'
  | 'shop-payment-data-unexpected'
  | 'shop-payment-data-duplicate'
  | 'shop-payment-data-invalid'
  | 'shop-dial-code-unknown'
  | 'shop-whatsapp-invalid'
  | 'shop-tiktok-handle-invalid'
  | 'shop-currency-invalid'

// A stable code per failure instead of prose: the screen owns the operator-facing copy.
function invalid(code: ValidationCode, field: string): never {
  throw new ConvexError({ code, field })
}

function requiredText(value: string, code: ValidationCode, field: string, max: number) {
  const text = value.trim()
  if (text.length === 0) invalid(code, field)
  if (text.length > max) invalid('shop-field-too-long', field)
  return text
}

// Reading the catalogue instead of a constant is what lets the app change its options
// without a deploy (S5); a slug the table does not hold is rejected, not stored.
async function knownCategories(ctx: MutationCtx, values: string[]) {
  if (values.length === 0) invalid('shop-categories-required', 'categorySlugs')
  if (values.length > MAX_CATEGORIES) invalid('shop-list-too-long', 'categorySlugs')
  const slugs = values.map(value => value.trim())
  for (const slug of slugs) {
    const row = await ctx.db
      .query('categories')
      .withIndex('by_slug', q => q.eq('slug', slug))
      .first()
    if (!row) invalid('shop-category-unknown', 'categorySlugs')
  }
  return slugs
}

// The catalogue rows, not just their slugs: the datum of each method is validated
// against the kind the row declares.
async function knownPaymentMethods(ctx: MutationCtx, values: string[]) {
  if (values.length === 0) invalid('shop-payment-methods-required', 'paymentMethodSlugs')
  if (values.length > MAX_PAYMENT_METHODS) invalid('shop-list-too-long', 'paymentMethodSlugs')
  const slugs = values.map(value => value.trim())
  const rows: Doc<'paymentMethods'>[] = []
  for (const slug of slugs) {
    const row = await ctx.db
      .query('paymentMethods')
      .withIndex('by_slug', q => q.eq('slug', slug))
      .first()
    if (!row) invalid('shop-payment-method-unknown', 'paymentMethodSlugs')
    rows.push(row)
  }
  return rows
}

function validDatum(kind: Doc<'paymentMethods'>['dataKind'], value: string) {
  if (kind === 'phone') return PHONE_DIGITS.test(value.replace(PHONE_SEPARATORS, ''))
  if (kind === 'key') return KEY_VALUE.test(value)
  return ACCOUNT_VALUE.test(value)
}

// Exactly one datum per accepted method and none for a method that is not selected, so
// a value cannot outlive the method it belongs to and cannot arrive without one. Each
// failure has its own code: the screen tells the operator which of the three it is.
function validPaymentData(selected: Doc<'paymentMethods'>[], data: { slug: string; value: string }[]) {
  const kinds = new Map(selected.map(row => [row.slug, row.dataKind]))
  const seen = new Set<string>()
  const accepted: { slug: string; value: string }[] = []
  for (const entry of data) {
    const slug = entry.slug.trim()
    const kind = kinds.get(slug)
    if (kind === undefined) invalid('shop-payment-data-unexpected', 'paymentData')
    if (seen.has(slug)) invalid('shop-payment-data-duplicate', 'paymentData')
    seen.add(slug)
    const value = entry.value.trim()
    if (!validDatum(kind, value)) invalid('shop-payment-data-invalid', 'paymentData')
    accepted.push({ slug, value })
  }
  for (const row of selected) {
    if (!seen.has(row.slug)) invalid('shop-payment-data-required', 'paymentData')
  }
  return accepted
}

async function validWhatsapp(ctx: MutationCtx, whatsapp: { dialCode: string; number: string }) {
  const dial = await ctx.db
    .query('dialCodes')
    .filter(q => q.eq(q.field('dial'), whatsapp.dialCode))
    .first()
  if (!dial) invalid('shop-dial-code-unknown', 'dialCode')
  const digits = whatsapp.number.replace(WHATSAPP_SEPARATORS, '')
  if (!WHATSAPP_DIGITS.test(digits)) invalid('shop-whatsapp-invalid', 'number')
  // The stored dial code is the catalogue one, so the pair can always be rebuilt.
  return { dialCode: dial.dial, number: digits }
}

// The owner declares the account that broadcasts the live, and it is stored the way the
// panel reads it (the same normalisation `panel.tsx`/`live.tsx` run): trimmed and without
// one leading arroba, which `electron/live-surface.cjs` refuses.
// Three outcomes, and they are not the same one:
// - `undefined`: the caller did not carry the field, so it declares nothing about the channel
//   and the stored value is left alone,
// - `null`: the caller sent an empty value, which is the explicit way to say the shop has no
//   channel — a legal state the panel paints,
// - a handle: validated with the live surface rule, or refused before anything is written.
function declaredChannel(value: string | undefined): string | null | undefined {
  if (value === undefined) return undefined
  const handle = value.trim().replace(/^@/, '')
  if (handle.length === 0) return null
  if (!TIKTOK_HANDLE.test(handle)) invalid('shop-tiktok-handle-invalid', 'tiktokBotHandle')
  return handle
}

// The currency the shop prices its catalogue in (S11). `undefined` means the caller did not carry the
// field, so the stored code is left alone — the same first two outcomes `declaredChannel`
// distinguishes, and deliberately no third: there is no empty value that can mean "no currency", so
// the only ways to fail are a code outside the closed list and an empty string.
function declaredCurrency(value: string | undefined): Currency | undefined {
  if (value === undefined) return undefined
  const code = currencyCode(value)
  if (code === null) invalid('shop-currency-invalid', 'currency')
  return code
}

const whatsappView = v.object({ dialCode: v.string(), number: v.string() })
const paymentDataView = v.array(v.object({ slug: v.string(), value: v.string() }))

const shopView = v.object({
  shopId: v.id('shops'),
  name: v.string(),
  description: v.string(),
  // S11: the code the shop's catalogue is priced in. Never `null`, because the screen formats every
  // price with it and a shop that declared none is read as the default instead of as unformattable.
  currency: v.string(),
  categorySlugs: v.array(v.string()),
  paymentMethodSlugs: v.array(v.string()),
  paymentData: paymentDataView,
  whatsapp: whatsappView,
  tiktokBotHandle: v.union(v.string(), v.null()),
  // The name TikTok shows for the verified account; `null` while the channel is only declared,
  // which is why the screen labels the account with the handle in that state.
  tiktokDisplayName: v.union(v.string(), v.null()),
  // When the channel was proven against the owner's TikTok account; `null` means it was declared
  // but not verified yet. The `open_id` anchor and the identity that verified it stay server-side:
  // the screen only needs to know whether it happened, and only the owner can do it.
  tiktokVerifiedAt: v.union(v.number(), v.null()),
  // Whether TikTok stopped accepting that account, as the last re-read found it (T10). `false` is
  // both "the access is fine" and "nobody looked yet", which the screen treats the same way: it
  // only offers to reconnect when this is true.
  tiktokReconnectRequired: v.boolean(),
  whatsappBotNumber: v.union(v.string(), v.null()),
})

// The flag says one thing: the last read found that TikTok no longer accepts the account. A
// verification that happened after that read proves the account again, so the finding is history
// — and the verification write does not carry this column, which is why the order of the two facts
// is what decides what the screen is told. Strictly older means the read is still the latest word
// about the account.
function reconnectRequired(shop: Doc<'shops'>): boolean {
  if (shop.tiktokReconnectRequired !== true) return false
  if (shop.tiktokCheckedAt === undefined) return true
  return shop.tiktokCheckedAt >= (shop.tiktokVerifiedAt ?? 0)
}

function toView(shop: Doc<'shops'>) {
  return {
    shopId: shop._id,
    name: shop.name,
    description: shop.description,
    currency: shopCurrency(shop),
    categorySlugs: shop.categorySlugs,
    paymentMethodSlugs: shop.paymentMethodSlugs,
    paymentData: shop.paymentData,
    whatsapp: shop.whatsapp,
    tiktokBotHandle: shop.tiktokBotHandle ?? null,
    tiktokDisplayName: shop.tiktokDisplayName ?? null,
    tiktokVerifiedAt: shop.tiktokVerifiedAt ?? null,
    tiktokReconnectRequired: reconnectRequired(shop),
    whatsappBotNumber: shop.whatsappBotNumber ?? null,
  }
}

// One shop per authenticated operator: every read starts from `requireUser`, so a
// client can never name the shop it wants to read.
export const current = query({
  args: {},
  returns: v.union(shopView, v.null()),
  handler: async ctx => {
    const ownerId = await requireUser(ctx)
    const owner = await ctx.db
      .query('shops')
      .withIndex('by_owner', q => q.eq('ownerId', ownerId))
      .first()
    return owner ? toView(owner) : null
  },
})

// Create-or-update: the first completion creates the shop, and every later call edits
// it, which is what lets the operator change the information afterwards.
export const completeWizard = mutation({
  args: {
    name: v.string(),
    description: v.string(),
    categorySlugs: v.array(v.string()),
    paymentMethodSlugs: v.array(v.string()),
    paymentData: paymentDataView,
    whatsapp: whatsappView,
    // Optional so a caller that predates the field still completes. Omitting it says nothing
    // about the channel and leaves the stored one alone; an empty value is what clears it.
    tiktokBotHandle: v.optional(v.string()),
    // Optional for the same reason (S11): omitting it says nothing about the currency and leaves the
    // stored one alone, which is how a later completion of the wizard cannot reset the shop's money.
    // Unlike the channel there is no way to clear it — a shop always trades in some currency, so an
    // empty value is refused instead of being read as "none".
    currency: v.optional(v.string()),
    // S10: the position of the piece is chosen in the same alta that creates the shop, so it travels
    // in this write instead of needing a shop to exist first and be edited. The validator is the union
    // of `lib/overlay.ts`: a fifth position is refused before the handler runs, never coerced to the
    // foot. Omitting it keeps the meaning it always had — silence, read as «al pie» — which is what
    // lets a later completion of the wizard leave the stored position alone.
    overlayAnchor: v.optional(overlayAnchorValue),
  },
  returns: shopView,
  handler: async (ctx, args) => {
    const ownerId = await requireUser(ctx)
    const name = requiredText(args.name, 'shop-name-required', 'name', MAX_NAME)
    const description = requiredText(args.description, 'shop-description-required', 'description', MAX_DESCRIPTION)
    const categorySlugs = await knownCategories(ctx, args.categorySlugs)
    const paymentMethodRows = await knownPaymentMethods(ctx, args.paymentMethodSlugs)
    const paymentMethodSlugs = paymentMethodRows.map(row => row.slug)
    const paymentData = validPaymentData(paymentMethodRows, args.paymentData)
    const whatsapp = await validWhatsapp(ctx, args.whatsapp)
    // Everything is validated before the write, so a refused channel leaves the stored shop
    // exactly as it was, name included.
    const declared = declaredChannel(args.tiktokBotHandle)
    const currency = declaredCurrency(args.currency)

    const existing = await ctx.db
      .query('shops')
      .withIndex('by_owner', q => q.eq('ownerId', ownerId))
      .first()

    const now = Date.now()
    // A proof is about the account it proved, so replacing or clearing the channel drops the
    // audit with it. Without this the screen paints "verificado" for a handle no verification
    // ever read, carrying the previous account's name and date. Compared case-insensitively
    // because TikTok owns the casing of a handle and the stored value came from TikTok. The
    // sealed refresh token goes with them: it belongs to the account that was verified, and a
    // later refresh must never reach a different account than the one the shop declares.
    const channelReplaced = declared !== undefined &&
      (declared ?? '').toLowerCase() !== (existing?.tiktokBotHandle ?? '').toLowerCase()
    const clearedAudit = channelReplaced
      ? {
          tiktokOpenId: undefined,
          tiktokDisplayName: undefined,
          tiktokVerifiedAt: undefined,
          tiktokVerifiedBy: undefined,
          tiktokRefreshTokenSealed: undefined,
          // The re-read's finding is about that same account (T10): what TikTok did or did not
          // accept for the previous channel says nothing about the one being declared now, and
          // leaving it behind would ask the owner to reconnect an account they just replaced.
          tiktokReconnectRequired: undefined,
          tiktokCheckedAt: undefined,
        }
      : {}
    // Ownership invariant: `ownerId` is server-derived and written only when the shop is
    // created, never on an edit. The platform-owned WhatsApp bot number is absent from these
    // arguments too, so no later completion can rewrite it. The channel is not: the owner
    // declares it (S2, S5), so the column is written only when the caller carried the field —
    // absent leaves it untouched and an empty value clears it.
    const operatorFields = {
      name,
      description,
      categorySlugs,
      paymentMethodSlugs,
      paymentData,
      whatsapp,
      ...(declared === undefined ? {} : { tiktokBotHandle: declared ?? undefined }),
      ...(currency === undefined ? {} : { currency }),
      // S10: written only when the alta carried it, so the same mutation keeps serving the edit path —
      // whose screen writes the position with its own mutation the moment it is chosen — without
      // resetting a stored position to the default. The value arrives already inside the union.
      ...(args.overlayAnchor === undefined ? {} : { overlayAnchor: args.overlayAnchor }),
      ...clearedAudit,
      updatedAt: now,
    }

    const shopId = existing
      ? (await ctx.db.patch(existing._id, operatorFields), existing._id)
      : await ctx.db.insert('shops', { ...operatorFields, ownerId, wizardCompletedAt: now })

    const saved = await ctx.db.get(shopId)
    if (!saved) throw new ConvexError({ code: 'shop-not-found', field: 'shopId' })
    return toView(saved)
  },
})