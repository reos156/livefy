import { defineSchema, defineTable } from 'convex/server'
import { v } from 'convex/values'

// Clerk owns accounts, credentials and sessions; Convex owns application data and
// authorization. `ownerId` is the server-validated `tokenIdentifier`, never a value
// a client can supply.
export default defineSchema({
  shops: defineTable({
    ownerId: v.string(),
    name: v.string(),
    description: v.string(),
    // Catalogue references, never free text: the screen offers the rows the app reads
    // from `categories` and `paymentMethods`, and the backend checks them on save.
    categorySlugs: v.array(v.string()),
    paymentMethodSlugs: v.array(v.string()),
    // One datum per accepted method (decision D-B): the slug names the method it belongs
    // to and the value is what the operator receives that payment through.
    paymentData: v.array(v.object({ slug: v.string(), value: v.string() })),
    // Mandatory contact number: the dial code is a `dialCodes` row and the number is
    // stored as digits only, both validated on save.
    whatsapp: v.object({ dialCode: v.string(), number: v.string() }),
    // The TikTok account that broadcasts this shop's live. It is declared by the owner in
    // the shop configuration (S2), so it is no longer platform-owned: the panel only reads
    // it and the live surface rejects a value that is not a handle. Absent means the shop
    // declared no channel. Ownership is not proven by declaring it: the H2 verification
    // authorises the account with TikTok and writes this field back, and that is what
    // restores the guarantee that the channel belongs to the shop.
    tiktokBotHandle: v.optional(v.string()),
    // Platform-owned: written outside this app and never accepted from the client, so an
    // operator cannot point the shop at a bot it does not own.
    whatsappBotNumber: v.optional(v.string()),
    wizardCompletedAt: v.number(),
    updatedAt: v.number(),
  }).index('by_owner', ['ownerId']),

  // The configuration catalogues are data, not code (S5): the screen reads them with
  // `catalog.ts` and the seed in `catalogSeed.ts` owns their values.
  categories: defineTable({
    slug: v.string(),
    label: v.string(),
    order: v.number(),
  })
    .index('by_slug', ['slug'])
    .index('by_order', ['order']),

  paymentMethods: defineTable({
    slug: v.string(),
    label: v.string(),
    description: v.string(),
    // The datum each method captures: the kind picks the validation rule and the label
    // and hint are the copy the screen shows around that method's input.
    dataKind: v.union(v.literal('phone'), v.literal('key'), v.literal('account')),
    dataLabel: v.string(),
    dataHint: v.string(),
    order: v.number(),
  })
    .index('by_slug', ['slug'])
    .index('by_order', ['order']),

  dialCodes: defineTable({
    iso2: v.string(),
    label: v.string(),
    dial: v.string(),
    order: v.number(),
  })
    .index('by_iso2', ['iso2'])
    .index('by_order', ['order']),
})