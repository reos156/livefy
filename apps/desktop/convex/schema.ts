import { defineSchema, defineTable } from 'convex/server'
import { v } from 'convex/values'
import { liveConnection } from './lib/liveConnection'
import { liveUser } from './lib/liveUser'

// Clerk owns accounts, credentials and sessions; Convex owns application data and
// authorization. `ownerId` is the server-validated `tokenIdentifier`, never a value
// a client can supply.
export default defineSchema({
  shops: defineTable({
    ownerId: v.string(),
    name: v.string(),
    description: v.string(),
    // S11: the currency this shop prices its own catalogue in, from the closed list of
    // `lib/products.ts`. The money is the shop's, so the code is too: the operator declares it while
    // configuring the shop and the products column only reads it, which is why a product can never
    // be priced in a currency its shop does not trade in. Optional because every shop stored before
    // this change declared none, and absence is a fact with a meaning — nobody declared one, and
    // the code reads `COP` — not a row that has to be migrated before the field can exist.
    currency: v.optional(v.string()),
    // O1 (issue #98), S7: where the overlay piece sits, from the four anchors the operator approved.
    // Optional for the same reason as the currency and with the same meaning: every shop stored
    // before this setting existed declared no position, and absence reads as «al pie»
    // (`lib/overlay.ts`) instead of a row that has to be migrated. The list is closed here because a
    // fifth position is a drawing nobody asked for, not a value to accept and ignore.
    overlayAnchor: v.optional(
      v.union(v.literal('footer'), v.literal('top-center'), v.literal('top-left'), v.literal('top-right')),
    ),
    // O1, S1: the capability that gates the public overlay read. Whoever holds it reads this shop's
    // offered product and nothing else, so it is 32 bytes of the platform's CSPRNG in hex — never a
    // counter, an id in disguise or a value derived from the shop — and it is never published: the
    // owner reads and rotates it through `overlay.ts`, no shop view carries it, and no log prints it.
    // Optional because a shop that never opened its overlay was never issued one, which is not a
    // shop without a URL but a shop whose URL nobody asked for yet.
    overlayToken: v.optional(v.string()),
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
  }).index('by_owner', ['ownerId'])
    // O1, S1: the public overlay read resolves the shop from the token alone, so the token has to be
    // an indexed key instead of a table scan filtered in memory. A shop that was never issued one
    // carries no value here and no lookup can reach it.
    .index('by_overlay_token', ['overlayToken']),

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

  // R3.1 (issue #45): a TikTok LIVE is a row, not a socket. The socket is gone in minutes and the
  // operator asks about the transmission hours later, so everything read from it is stored against
  // this document and the comments and events below hang from it (S3).
  lives: defineTable({
    shopId: v.id('shops'),
    // The vendor's room id, kept as a string because TikTok's ids exceed 2^53 — as a number two
    // neighbouring rooms would round onto the same value — and because the dashboard already
    // publishes this same value to the screen as `liveId`, which is a string there.
    roomId: v.string(),
    // The channel that was read, as declared on the shop's configuration.
    channelHandle: v.string(),
    // S5: the six connection states, imported from `lib/liveConnection` so the transmission and the
    // panel projection cannot drift into different names. "Could not read" and "no comments" are
    // one of these states plus an empty comment list, never a state of their own.
    status: liveConnection,
    startedAt: v.number(),
    // Absent while the live is still being read, and absent on a transmission whose end was never
    // observed: it means "nobody saw the end", not "it is still running now".
    endedAt: v.optional(v.number()),
    // Why the read stopped — the socket close code or the reason the vendor gave, kept as text
    // because the wire reasons are not a set we own.
    endReason: v.optional(v.string()),
    // The `roomInfo` snapshot: the handshake carries it once and the screenshot-worth facts (title,
    // cover, owner, when it started and finished) are unrecoverable from TikTok afterwards. Absent
    // means the handshake never carried it, so the live is modelled without its room metadata.
    room: v.optional(
      v.object({
        title: v.string(),
        coverUrl: v.optional(v.string()),
        ownerHandle: v.optional(v.string()),
        createTime: v.optional(v.number()),
        finishTime: v.optional(v.number()),
        durationSeconds: v.optional(v.number()),
      }),
    ),
    // Why the read failed (transport error, rejected key, plan gate). Absent means this
    // transmission did not fail — which is what keeps "no se pudo leer" distinct from "no hay
    // comentarios" (S5): a failure is a row here, an empty comment list is not.
    failure: v.optional(
      v.object({
        code: v.string(),
        meaning: v.string(),
        at: v.number(),
      }),
    ),
    // V6 (issue #116), S4: the durable archive of a closed transmission. Written by the archive
    // action only after the three objects reached R2, and read by the purge of #102 as the licence
    // to delete anything. Absent means «nobody archived this live», never «it is archived».
    // `archivePrefix` is kept so a reader never rebuilds the key from the shop and the live.
    archivedAt: v.optional(v.number()),
    archivePrefix: v.optional(v.string()),
    // V1 (issue #102): the retention sweep already finished with this transmission and only the
    // rail's floor is left. It exists to keep the sweep moving — a purged live still has its
    // `endedAt`, so without this marker it would stay a candidate and the sweep would look at it
    // forever instead of advancing to the next one (S5).
    purgedAt: v.optional(v.number()),
  })
    .index('by_shop_status', ['shopId', 'status'])
    .index('by_room', ['roomId'])
    .index('by_shop_started', ['shopId', 'startedAt'])
    // The retention sweep's candidate range (S1). An optional field, so a transmission whose end was
    // never observed is absent from this index and can never be swept by accident.
    .index('by_ended_at', ['endedAt'])
    // V1 (issue #118), S8: the idle sweep asks for the transmissions in reading and nothing else.
    // `by_shop_status` cannot answer that without a shop, and the sweep has no shop: it walks the
    // whole deployment for the reads that died, which is why the state alone is the key.
    .index('by_status', ['status']),

  // V4 (issue #110): what a written batch changes lives here, one document per transmission, and not
  // on the row above. Convex invalidates a query **by document**, not by field: while the counters
  // and the audience were columns of `lives`, every query that read the transmission —
  // `liveFeed.watch`, `lineup.current` — re-ran once per batch for the whole length of a live, even
  // though each of them answers with facts that change twice in a life. With this split the
  // transmission's row is written on transitions and this one on every batch, so only whoever shows
  // a counter pays for it.
  liveRuntime: defineTable({
    // The transmission these numbers belong to. One document per live, and the writer keeps it that
    // way: the batch upserts through this index, so a second copy is never created.
    liveId: v.id('lives'),
    // Counters per event type, kept live so a dashboard reads one document instead of scanning
    // `liveEvents`. Absent means nothing was counted yet; a type that never happened stays at zero
    // rather than being missing.
    stats: v.optional(
      v.object({
        comments: v.number(),
        gifts: v.number(),
        likes: v.number(),
        members: v.number(),
        shares: v.number(),
      }),
    ),
    // The last `roomUserSeq` reading. Optional because the vendor sends it on a cadence of its own
    // and a live that was joined between two of them was observed with no viewer count at all.
    //
    // V4 (S6): carried here without a reader — nothing shows the audience today. It is kept because
    // the history of a live is the one thing that cannot be re-read from TikTok afterwards, and
    // because the price of keeping it is one number in a document nobody subscribes to.
    viewers: v.optional(
      v.object({
        viewerCount: v.number(),
        totalViewers: v.optional(v.number()),
      }),
    ),
    // The last frame of any type (S6): also carried with no reader. The signal the comment used to
    // promise — telling a stalled socket from a quiet live by comparing this with the clock — lives
    // in the renderer instead (`DEAD_READING_MS`, `useLiveRetraction`), over what the local ingestor
    // reports, which is closer to the socket than this stored copy can ever be.
    lastEventAt: v.optional(v.number()),
  }).index('by_live', ['liveId']),

  // V6 (issue #116), S6: an archive that could not be written. One document per transmission — a
  // panel can list them without the table growing with every attempt — and `attempts` is what tells
  // a transient failure from one that keeps happening. A successful archive deletes the document.
  archiveFailures: defineTable({
    liveId: v.id('lives'),
    shopId: v.id('shops'),
    at: v.number(),
    code: v.string(),
    message: v.string(),
    attempts: v.number(),
  }).index('by_live', ['liveId']),

  // The normalized `chat` event (S2): one row per comment said or read, carrying the shop and the
  // transmission it belongs to (S3), so "the comments of the 3pm live" needs no join through a
  // client-supplied string.
  liveComments: defineTable({
    shopId: v.id('shops'),
    liveId: v.id('lives'),
    // Our de-duplication key: the vendor re-delivers frames on reconnect, and this is the value the
    // index below pairs with the transmission to make a second insert of the same comment cheap to
    // detect.
    messageUuid: v.string(),
    // The vendor's own message id, kept beside ours because it is what the vendor recognises when a
    // delivery has to be traced back. Absent on a frame that carried none.
    tiktokMsgId: v.optional(v.string()),
    // S12: the person who said it, under the same validator and the same name as on `liveEvents`.
    // Required here on purpose — a comment without its author is a row that lies about who spoke.
    user: liveUser,
    comment: v.string(),
    // The language the vendor tagged the text with. Absent means it sent none, which is not the
    // same fact as an unknown language.
    language: v.optional(v.string()),
    // When the vendor says it was said, and when we received the frame. Both are kept because they
    // differ by latency, and ordering the rail by one while debugging the other is impossible with
    // only one of them.
    sentAt: v.number(),
    receivedAt: v.number(),
    // R3.7 (issue #69): the platform withdrew this comment — TikTok moderation, its own author or a
    // report — and the rail stops showing it. Absent means the comment stands; a timestamp means the
    // platform retracted it. The row is kept on purpose: deleting it would erase the fact that the
    // comment existed and that the platform took it down, which is the record an operator asks for
    // afterwards. Whatever hides a marked row reads this field; nothing writes a deletion of a row.
    deletedAt: v.optional(v.number()),
    // S11/S12: who spoke. Required because this table is born with the field and has no rows to
    // backfill, and because a comment row that does not say whether the shop or the audience said
    // it is a lie once replies exist. `in` is the audience, `out` is the shop.
    direction: v.union(v.literal('in'), v.literal('out')),
    // What happened to an outbound comment: the send state, the vendor's id for what we sent, how it
    // was confirmed and the failure code when there was one. Optional because a comment we only
    // read has no send to describe — absent means "nobody tried to send this", not "the send
    // failed".
    delivery: v.optional(
      v.object({
        status: v.union(v.literal('sent'), v.literal('failed'), v.literal('pending')),
        msgId: v.optional(v.string()),
        confirmedVia: v.optional(v.string()),
        code: v.optional(v.string()),
      }),
    ),
    // Which publishing identity said it. Optional because an inbound comment was said by a person
    // in the audience, not by an account of ours; absent on those means "not ours to name".
    channelAccountId: v.optional(v.id('channelAccounts')),
  })
    .index('by_live_time', ['liveId', 'sentAt'])
    .index('by_shop_time', ['shopId', 'sentAt'])
    .index('by_message', ['liveId', 'messageUuid']),

  // Everything that is not a comment (S2). The vendor's wire carries far more types than the issue
  // named — gifts, likes, members, viewer sequences, keepalives — and dropping them at the socket
  // would discard data we can no longer ask for once the live is over.
  liveEvents: defineTable({
    shopId: v.id('shops'),
    liveId: v.id('lives'),
    // The vendor's event type, stored as the string it arrived as rather than a union of the ones we
    // know: an unmodelled type has to be recordable, or the promise of "recorded with its type"
    // only holds for the types we already guessed.
    type: v.string(),
    // Position of the frame within the session, which is the only ordering the wire offers and the
    // only way to replay a session in the order it happened.
    sequence: v.number(),
    tiktokMsgId: v.optional(v.string()),
    // S12: the same validator as on a comment, optional here because half the captured types carry
    // no person at all (viewer sequences, keepalives, privilege advances). Absent means the frame
    // named nobody.
    user: v.optional(liveUser),
    eventAt: v.number(),
    receivedAt: v.number(),
    // The frame as it arrived, unmodelled on purpose: this is the field that makes a type we never
    // normalized still readable later, and normalizing it here would defeat that.
    payload: v.any(),
  })
    .index('by_live_type', ['liveId', 'type'])
    .index('by_live_sequence', ['liveId', 'sequence']),

  // P1 (issue #74): the shop's own catalogue, which fills the panel's Productos column. It is ours
  // because Colombia has no TikTok Shop and the vendor's reconciliation endpoint is PRO+ (L5), so no
  // part of this table depends on that vendor. A row hangs from the shop the same way `lives` and
  // `channelAccounts` do — the shop is resolved from the authenticated identity and never from an
  // argument, which is what keeps one shop's catalogue out of another's reach (S8).
  products: defineTable({
    shopId: v.id('shops'),
    name: v.string(),
    // The detail the ficha shows (S3). Empty is a legal value: S7 requires a name, and a product
    // whose operator wrote no detail is a product, not a rejected one.
    description: v.string(),
    // The price as an integer in minor units, never a decimal: 89.900 COP is `8990000`. A floating
    // point price is a number that cannot be added up, and `lib/products.ts` is the boundary that
    // bounds it (S7).
    priceMinor: v.number(),
    // The currency this product is priced in, inherited from its shop on every write and never
    // stated by a client (S11). Stored per row rather than read through the shop so an archived
    // product keeps the money it was priced in and a read of the catalogue is one document; the code
    // is the closed list of `lib/products.ts`.
    currency: v.string(),
    // S12: the units on hand. Optional for one reason only — a product stored before this field
    // existed has to stay readable. Absence means "stored before this field existed, no stock
    // recorded", which the view maps to zero; every write path sets it, so a new or edited row
    // always carries a number, and zero there is a different fact from no field at all.
    quantity: v.optional(v.number()),
    // The offer (S6): at most one row per shop is `true`, and activating one steps the previous one
    // down in the same mutation. `false` is the ordinary state of a product that is in the catalogue
    // without being offered, so every flag being false is a legal catalogue — the one whose ficha
    // says nothing is being offered.
    active: v.boolean(),
    // Presentation order in the column. The server assigns it on insert — appended after the last
    // row stored — so the operator never sends a position, exactly as `order` on the configuration
    // catalogues is not the client's to choose.
    order: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
    // S9: taking a product out of the catalogue is this mark and never a deletion, so the row and
    // what it said survive it. Absent means the product is current; a timestamp is what distinguishes
    // a retired row from a vigente one.
    archivedAt: v.optional(v.number()),
  })
    .index('by_shop_order', ['shopId', 'order'])
    .index('by_shop_active', ['shopId', 'active']),

  // S11: the identities a shop broadcasts as. One is used today, but the model already holds
  // several so a second account is a row and not a migration, and so a comment can name which one
  // said it. Nothing here sends yet — the scope excludes replying — but the shape is the one a send
  // would need.
  channelAccounts: defineTable({
    shopId: v.id('shops'),
    // The operator's own name for the identity, so two accounts of the same handle stay
    // distinguishable in the panel.
    label: v.string(),
    // Handle and numeric id as read back from TikTok. Both optional because an identity is useful
    // the moment its credential is sealed, before a read has confirmed who it is.
    tiktokHandle: v.optional(v.string()),
    tiktokUserId: v.optional(v.string()),
    // The sealed TikTok session cookie: the `v1.<iv>.<ciphertext>` AES-GCM envelope
    // `lib/tiktokQr.ts` produces, never the plaintext. It is a third-party secret, not ours: it
    // authenticates as a real person's TikTok account, and enabling replies sends it to TikTools'
    // servers to be used from their address. That is a trust boundary the operator accepts when
    // replies are enabled, and it is why the value is sealed at rest here.
    credentialSealed: v.string(),
    sealedAt: v.number(),
    // The identity's own lifecycle, distinct from a transmission's: an account that expired has to
    // be reconnected, while one that was revoked must not be retried at all.
    status: v.union(v.literal('active'), v.literal('expired'), v.literal('revoked')),
    // Set when TikTok answers that this identity has been used too much, so the next attempt waits
    // instead of burning the account. Absent means no cooldown is in force.
    cooldownUntil: v.optional(v.number()),
    // The last time it spoke or was read, which is what picks the identity to use and what makes a
    // stale one visible. Absent means it was never used.
    lastUsedAt: v.optional(v.number()),
  })
    .index('by_shop', ['shopId'])
    .index('by_shop_status', ['shopId', 'status']),

  // P3 (issue #76), S1, S8 (L12): the products this shop is preparing for a live, and the ones a live
  // is selling, in their own order. One table for the list in its two states, told apart by `liveId`:
  //   - **prepared** — no `liveId`. The list the catalogue assembles before the transmission: «en el
  //     catálogo preparamos la lista de los productos para el live».
  //   - **of a live** — the `liveId` of the transmission it belongs to. It starts as the prepared list
  //     adopted by the write that opens the reading, and it is emptied by the write that ends that
  //     live: «cada transmisión tiene su propia lista, arranca vacía y se vacía cuando termina».
  //
  // The shop is stored on every row (S8, reverting L8) because a prepared row has no live to deduce it
  // from; it is resolved once at the boundary from the authenticated identity, so it cannot disagree
  // with the live's `shopId` in a way this app produces.
  //
  // A row is an entry, not a copy (S2): the product stays the catalogue's, with its name, its price
  // and its stock in exactly one place, and this table only says that the shop prepared it or that a
  // live offers it, and in which position.
  lineupItems: defineTable({
    shopId: v.id('shops'),
    // Absent means prepared — belonging to no transmission yet. Present is the live whose list this
    // row is, and the ending of that live is what deletes it.
    liveId: v.optional(v.id('lives')),
    productId: v.id('products'),
    // The order the column paints. The server assigns it on insert — appended after the last entry of
    // that state — so the operator never sends a position, exactly as `order` on the catalogue is not
    // the client's to choose. It is the list's order, not the catalogue's.
    order: v.number(),
  })
    // The shop's whole list in order, which is how the prepared rows are read: the index applies the
    // order and the missing `liveId` is what selects the state.
    .index('by_shop_order', ['shopId', 'order'])
    // One entry per product per shop per state: the pair is what a second add is recognised by, what a
    // removal reads, and what the offer checks to tell a row of this live from a merely prepared one.
    .index('by_shop_product', ['shopId', 'productId'])
    // One transmission's list in order, which is what the panel paints and what an ending deletes.
    // A prepared row carries no `liveId`, so it belongs to no live's list and no ending can reach it.
    .index('by_live_order', ['liveId', 'order']),
})