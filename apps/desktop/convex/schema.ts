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
    // Stable TikTok identity of the account verified for this shop (H2). The handle above can be
    // renamed by whoever owns that account; `open_id` cannot, so it is the anchor that survives a
    // rename and the value the backend reads back from TikTok. Written only by the verification.
    tiktokOpenId: v.optional(v.string()),
    // The name TikTok shows for that account, stored with the handle so the screen can read the
    // channel as an identity and not as a bare string. It arrives with `user.info.basic`, the same
    // grant the verification already needs, and is written only by the verification; a shop that
    // was never verified has no name, which is a different fact from having an empty one.
    tiktokDisplayName: v.optional(v.string()),
    // Audit of that verification: when it happened and which account performed it, stored as the
    // owner's `tokenIdentifier` and never as a client-supplied value. Absent means the declared
    // channel has not been proven to belong to the shop yet; it does not mean the shop has none.
    tiktokVerifiedAt: v.optional(v.number()),
    tiktokVerifiedBy: v.optional(v.string()),
    // The refresh token TikTok rotates on every use, stored only as the sealed envelope
    // `v1.<iv>.<ciphertext>` that `lib/tiktokQr.ts` produces (AES-GCM, key derived from
    // `TIKTOK_TOKEN_KEY`). It never leaves the server and is cleared together with the audit when
    // the channel it belongs to changes: a token for the previous account must not survive it.
    tiktokRefreshTokenSealed: v.optional(v.string()),
    // The last time the app asked TikTok whether that account is still reachable, which is what
    // keeps the re-read to once every 24 hours. Absent means nobody ever asked, so a healthy shop
    // that was never re-read carries no date — the same distinction the audit makes.
    tiktokCheckedAt: v.optional(v.number()),
    // Set by that read when TikTok no longer accepts the account (`invalid_grant`, or an envelope
    // that does not open under its own binding), and cleared by the next successful one. Absent
    // and `false` mean the same thing to the screens: there is nothing to reconnect. It is not a
    // gate — the channel is still the last one proven, and the panel keeps opening it.
    tiktokReconnectRequired: v.optional(v.boolean()),
    // Platform-owned: written outside this app and never accepted from the client, so an
    // operator cannot point the shop at a bot it does not own.
    whatsappBotNumber: v.optional(v.string()),
    wizardCompletedAt: v.number(),
    updatedAt: v.number(),
  }).index('by_owner', ['ownerId']),

  // One pending QR confirmation per shop (H2, issue #49). It is a staging row, not a record of
  // anything: the attempt lives here between `startConnection` and the poll that confirms it, and
  // it disappears on success and on every outcome that cannot be retried. `ticket` is ours — it is
  // the value substituted for TikTok's `tobefilled` placeholder and the only proof that a
  // confirmation belongs to this attempt.
  tiktokConnections: defineTable({
    shopId: v.id('shops'),
    // The QR token `get_qrcode` returned, which is what `check_qrcode` is polled with.
    token: v.string(),
    ticket: v.string(),
    startedAt: v.number(),
    // `startedAt` plus the measured 183-second life, so a poll never waits on a dead QR.
    expiresAt: v.number(),
  }).index('by_shop', ['shopId']),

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