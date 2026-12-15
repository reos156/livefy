// @vitest-environment node
import { describe, expect, it } from 'vitest'
import schema from './schema'

// The stored shape is the contract the screens and the migration read, so the test
// asserts the field names a document may carry instead of the values it holds.
function fieldNames(
  table:
    | 'shops'
    | 'paymentMethods'
    | 'tiktokConnections'
    | 'lives'
    | 'liveRuntime'
    | 'archiveFailures'
    | 'liveComments'
    | 'liveEvents'
    | 'channelAccounts'
    | 'products'
    | 'lineupItems',
) {
  const { fields } = schema.tables[table].validator as unknown as { fields: Record<string, unknown> }
  return Object.keys(fields).sort()
}

describe('Clerk-only application schema', () => {
  it('declares the shop table, its pending TikTok connection, the three catalogue tables and no legacy Convex Auth table', () => {
    expect(Object.keys(schema.tables)).toEqual([
      'shops',
      'tiktokConnections',
      'categories',
      'paymentMethods',
      'dialCodes',
      'lives',
      // V4 (issue #110): what a written batch changes, one document per transmission.
      'liveRuntime',
      // V6 (issue #116): the archive that could not be written, one document per transmission.
      'archiveFailures',
      'liveComments',
      'liveEvents',
      'products',
      'channelAccounts',
      'lineupItems',
    ])
  })
})

describe('stored shapes the configuration screen depends on', () => {
  it('holds one datum per accepted payment method on the shop and no single Bre-B key', () => {
    expect(fieldNames('shops')).toEqual([
      'categorySlugs',
      'currency',
      'description',
      'name',
      'overlayAnchor',
      'overlayToken',
      'ownerId',
      'paymentData',
      'paymentMethodSlugs',
      'tiktokBotHandle',
      'tiktokCheckedAt',
      'tiktokDisplayName',
      'tiktokOpenId',
      'tiktokReconnectRequired',
      'tiktokRefreshTokenSealed',
      'tiktokVerifiedAt',
      'tiktokVerifiedBy',
      'updatedAt',
      'whatsapp',
      'whatsappBotNumber',
      'wizardCompletedAt',
    ])
  })

  it('describes each payment method datum with its kind, label and hint', () => {
    expect(fieldNames('paymentMethods')).toEqual([
      'dataHint',
      'dataKind',
      'dataLabel',
      'description',
      'label',
      'order',
      'slug',
    ])
  })
})

describe('TikTok ownership verification (H2)', () => {
  // Existing shops were written before this verification existed, so every new field has to be
  // optional: a required one would reject every stored document on deploy, and there is no backfill.
  it('stores the open_id anchor and the verification audit as optional fields', () => {
    const { fields } = schema.tables.shops.validator as unknown as {
      fields: Record<string, { isOptional?: string } | undefined>
    }
    const optional = (name: string) => fields[name]?.isOptional === 'optional'

    expect(optional('tiktokDisplayName')).toBe(true)
    expect(optional('tiktokOpenId')).toBe(true)
    expect(optional('tiktokRefreshTokenSealed')).toBe(true)
    expect(optional('tiktokVerifiedAt')).toBe(true)
    expect(optional('tiktokVerifiedBy')).toBe(true)
  })
})

describe('the re-read of the connection (T10)', () => {
  // A shop that was never re-read is not a shop that needs to reconnect: both columns stay absent
  // until a read says something, and absent is what a healthy, unre-read shop looks like. They are
  // optional for the same reason as the audit — every stored shop predates them, and there is no
  // backfill.
  it('stores the reconnect flag and the last read as optional fields', () => {
    const { fields } = schema.tables.shops.validator as unknown as {
      fields: Record<string, { isOptional?: string } | undefined>
    }
    expect(fields.tiktokReconnectRequired?.isOptional).toBe('optional')
    expect(fields.tiktokCheckedAt?.isOptional).toBe('optional')
  })
})

describe('the attempt in flight (H2, QR flow)', () => {
  it('stores the pending QR keyed by shop and indexed that way', () => {
    expect(fieldNames('tiktokConnections')).toEqual(['expiresAt', 'shopId', 'startedAt', 'ticket', 'token'])
    const { indexes } = schema.tables.tiktokConnections as unknown as {
      indexes: { indexDescriptor: string; fields: string[] }[]
    }
    expect(indexes.map(index => index.indexDescriptor)).toEqual(['by_shop'])
    expect(indexes[0].fields).toEqual(['shopId'])
  })
})

describe('reading a live (R3.1, issue #45)', () => {
  // S3: a comment is never an orphan. The transmission carries the shop and the TikTok room, and
  // both children hang from it, so "the comments of the 3pm live" is a question the database can
  // answer without a join through a string a client supplied.
  it('stores the transmission with its lifecycle, the room snapshot and its failure', () => {
    // V4 (issue #110): the counters and the audience are no longer columns of the transmission, so
    // this is what a query that reads `lives` pays for — facts that change in transitions.
    expect(fieldNames('lives')).toEqual([
      // V6 (issue #116): the pointer to the durable archive, absent until the three objects exist.
      'archivePrefix',
      'archivedAt',
      'channelHandle',
      'endReason',
      'endedAt',
      'failure',
      // V1 (issue #102): the retention sweep finished with this transmission.
      'purgedAt',
      'room',
      'roomId',
      'shopId',
      'startedAt',
      'status',
    ])
    const { indexes } = schema.tables.lives as unknown as {
      indexes: { indexDescriptor: string; fields: string[] }[]
    }
    expect(indexes.map(index => index.indexDescriptor)).toEqual([
      'by_shop_status',
      'by_room',
      'by_shop_started',
      // V1 (issue #102): the retention sweep's candidate range.
      'by_ended_at',
      // V1 (issue #118): the transmissions in reading, found by state alone by the idle sweep.
      'by_status',
    ])
  })

  // V4 (issue #110), S1/S6: everything a written batch changes, in one document per transmission,
  // reachable from the live alone. The counters are read by the panel; the audience and the last
  // frame are carried without a reader, because the history of a live cannot be re-read later.
  it('keeps what a batch changes in one document per transmission', () => {
    expect(fieldNames('liveRuntime')).toEqual(['lastEventAt', 'liveId', 'stats', 'viewers'])
    const { indexes } = schema.tables.liveRuntime as unknown as {
      indexes: { indexDescriptor: string; fields: string[] }[]
    }
    expect(indexes.map(index => index.indexDescriptor)).toEqual(['by_live'])
  })

  // V6 (issue #116), S6: one document per transmission whose archive could not be written, so a
  // panel can list them and `attempts` tells a transient failure from one that keeps happening.
  it('records the archives that could not be written, one per transmission', () => {
    expect(fieldNames('archiveFailures')).toEqual(['at', 'attempts', 'code', 'liveId', 'message', 'shopId'])
    const { indexes } = schema.tables.archiveFailures as unknown as {
      indexes: { indexDescriptor: string }[]
    }
    expect(indexes.map(index => index.indexDescriptor)).toEqual(['by_live'])
  })

  // S5: the transmission publishes the same six connection states the panel already distinguishes,
  // imported from one place so a seventh cannot appear on one side alone.
  it('publishes exactly the six connection states the panel distinguishes', () => {
    const { fields } = schema.tables.lives.validator as unknown as {
      fields: { status: { kind: string; members: { value: string }[] } }
    }
    expect(fields.status.kind).toBe('union')
    expect(fields.status.members.map(member => member.value)).toEqual([
      'connected',
      'reconnecting',
      'offline',
      'suspended-risk',
      'disconnected',
      'ended',
    ])
  })

  it('stores the normalized chat as its own row, keyed for de-duplication and for the rail', () => {
    expect(fieldNames('liveComments')).toEqual([
      'channelAccountId',
      'comment',
      'deletedAt',
      'delivery',
      'direction',
      'language',
      'liveId',
      'messageUuid',
      'receivedAt',
      'sentAt',
      'shopId',
      'tiktokMsgId',
      'user',
    ])
    const { indexes } = schema.tables.liveComments as unknown as {
      indexes: { indexDescriptor: string; fields: string[] }[]
    }
    expect(indexes.map(index => index.indexDescriptor)).toEqual([
      'by_live_time',
      'by_shop_time',
      'by_message',
    ])
    expect(indexes[2].fields).toEqual(['liveId', 'messageUuid'])
  })

  // R3.7 (issue #69): a comment the platform withdrew is kept and marked, never deleted, so the
  // field has to be optional — every row written before this change stands and carries no mark.
  it('marks a withdrawn comment with an optional timestamp instead of dropping the row', () => {
    const { fields } = schema.tables.liveComments.validator as unknown as {
      fields: Record<string, { isOptional?: string } | undefined>
    }

    expect(fields.deletedAt?.isOptional).toBe('optional')
  })

  // S2: every other type is recorded with its type, so a payload we never modelled is still
  // there to read later instead of being dropped at the socket.
  it('records every other event by type, with the frame it arrived in', () => {
    expect(fieldNames('liveEvents')).toEqual([
      'eventAt',
      'liveId',
      'payload',
      'receivedAt',
      'sequence',
      'shopId',
      'tiktokMsgId',
      'type',
      'user',
    ])
    const { indexes } = schema.tables.liveEvents as unknown as {
      indexes: { indexDescriptor: string; fields: string[] }[]
    }
    expect(indexes.map(index => index.indexDescriptor)).toEqual(['by_live_type', 'by_live_sequence'])
  })

  // The distinction the schema has to keep: a comment always has an author, an event does not —
  // half the captured types carry no person at all (roomUserSeq, ping, privilegeAdvance). Both use
  // the same validator under the same name, and the optionality says which is which.
  it('requires a user on a comment and allows its absence on an event', () => {
    const comment = schema.tables.liveComments.validator as unknown as {
      fields: { user: { isOptional?: string } }
    }
    const event = schema.tables.liveEvents.validator as unknown as {
      fields: { user: { isOptional?: string } }
    }
    // Convex encodes a required object field as `'required'`, not as an absent flag: the assertion
    // reads the same meaning as "not optional" without depending on which of the two it prints.
    expect(comment.fields.user.isOptional).toBe('required')
    expect(event.fields.user.isOptional).toBe('optional')
  })

  // S11 + S12: a comment has to say whether the shop said it or heard it, and the table is born
  // with the field already there, so there is nothing to backfill and no row can carry a silence
  // where the speaker belongs. `delivery` stays optional because a comment that was only read has
  // no send to describe — absence means "nobody tried to send this", not "sending failed".
  it('requires the direction of a comment and lists who could have spoken', () => {
    const { fields } = schema.tables.liveComments.validator as unknown as {
      fields: Record<string, { kind: string; members: { value: string }[]; isOptional?: string }>
    }
    // Convex reports a required validator of union kind as `required` and only `v.optional()` as
    // `optional`, so this is the absence of optionality, not a second way of spelling it.
    expect(fields.direction.isOptional).toBe('required')
    expect(fields.direction.kind).toBe('union')
    expect(fields.direction.members.map(member => member.value)).toEqual(['in', 'out'])
    expect(fields.delivery.isOptional).toBe('optional')
  })
})

describe('the publishing identity a shop broadcasts as (S11)', () => {
  // S11: the model has room for several identities per shop even while the operator uses one, so
  // adding the second one later is a row and not a migration. The credential is stored sealed and
  // the cooldown is what keeps two identities from being burned at once.
  it('stores one row per shop identity, sealed, with its own lifecycle', () => {
    expect(fieldNames('channelAccounts')).toEqual([
      'cooldownUntil',
      'credentialSealed',
      'label',
      'lastUsedAt',
      'sealedAt',
      'shopId',
      'status',
      'tiktokHandle',
      'tiktokUserId',
    ])
    const { indexes } = schema.tables.channelAccounts as unknown as {
      indexes: { indexDescriptor: string; fields: string[] }[]
    }
    expect(indexes.map(index => index.indexDescriptor)).toEqual(['by_shop', 'by_shop_status'])
  })

  it('distinguishes a working identity from an expired and a revoked one', () => {
    const { fields } = schema.tables.channelAccounts.validator as unknown as {
      fields: { status: { kind: string; members: { value: string }[] } }
    }
    expect(fields.status.kind).toBe('union')
    expect(fields.status.members.map(member => member.value)).toEqual(['active', 'expired', 'revoked'])
  })
})

describe('the shop\'s own catalogue (P1, issue #74)', () => {
  // S1 + S7 + S9: the column reads a name, a detail, a price in minor units and which product is
  // being offered, and the shop is the scope every query starts from — which is the index that
  // answers it. The archive is a column and not a deletion, so the row keeps everything it said.
  it('stores each product scoped to its shop, priced in minor units and marked when archived', () => {
    expect(fieldNames('products')).toEqual([
      'active',
      'archivedAt',
      'createdAt',
      'currency',
      'description',
      'name',
      'order',
      'priceMinor',
      'quantity',
      'shopId',
      'updatedAt',
    ])
    const { indexes } = schema.tables.products as unknown as {
      indexes: { indexDescriptor: string; fields: string[] }[]
    }
    expect(indexes.map(index => index.indexDescriptor)).toEqual(['by_shop_order', 'by_shop_active'])
    expect(indexes[0].fields).toEqual(['shopId', 'order'])
    expect(indexes[1].fields).toEqual(['shopId', 'active'])
  })

  // S9: taking a product out of the catalogue is a mark, so the field has to be optional — a live
  // product carries no mark, and that is what tells the two apart.
  it('marks an archived product with an optional timestamp instead of dropping the row', () => {
    const { fields } = schema.tables.products.validator as unknown as {
      fields: Record<string, { isOptional?: string } | undefined>
    }

    expect(fields.archivedAt?.isOptional).toBe('optional')
  })
})

describe('the live\'s list, prepared before the transmission (P3, issue #76; S8)', () => {
  // S8: the shop is on every row, because a prepared row has no live to reach it through, and the
  // live is kept only when the row belongs to one. The order is the list's own, not the catalogue's,
  // and the three indexes are the three questions the module asks: the shop's whole list in order,
  // the entries of one product in one shop (one per state), and one transmission's list in order.
  it('keys each entry by its shop, its live when it has one, and its own order', () => {
    expect(fieldNames('lineupItems')).toEqual(['liveId', 'order', 'productId', 'shopId'])
    const { indexes } = schema.tables.lineupItems as unknown as {
      indexes: { indexDescriptor: string; fields: string[] }[]
    }
    expect(indexes.map(index => index.indexDescriptor)).toEqual([
      'by_shop_order',
      'by_shop_product',
      'by_live_order',
    ])
    expect(indexes[0].fields).toEqual(['shopId', 'order'])
    expect(indexes[1].fields).toEqual(['shopId', 'productId'])
    expect(indexes[2].fields).toEqual(['liveId', 'order'])
  })

  // S8: the shop is required — a prepared row has no live to deduce it from — and the live is
  // optional, because «preparada» is exactly the state of belonging to no transmission yet. Absence
  // is a fact with a meaning, not a row waiting for a migration.
  it('requires the shop on every entry, keeps the live optional and carries no archive mark', () => {
    const { fields } = schema.tables.lineupItems.validator as unknown as {
      fields: Record<string, { kind?: string; isOptional?: string } | undefined>
    }

    expect(fields.shopId?.isOptional).toBe('required')
    expect(fields.liveId?.isOptional).toBe('optional')
    expect(fields.productId?.isOptional).toBe('required')
    expect(fields.order?.isOptional).toBe('required')
  })
})

describe('the currency of the shop and the units on hand of a product (S11, S12)', () => {
  // S11: the shop owns the currency and the product inherits it. Optional because every shop
  // stored before this change declared none; absent is a fact with a meaning — nobody declared it,
  // which the code reads as `COP` — and not a row that has to be migrated before the field can
  // exist. The closed list is enforced at the boundary, so the column stays a plain string.
  it('stores the currency on the shop as an optional field', () => {
    const { fields } = schema.tables.shops.validator as unknown as {
      fields: Record<string, { kind?: string; isOptional?: string } | undefined>
    }

    expect(fields.currency?.isOptional).toBe('optional')
    expect(fields.currency?.kind).toBe('string')
  })

  // S12: optional only so a product written before the field existed stays readable. Absence means
  // "stored before this field existed, no stock recorded", never "zero units": the view maps it to
  // zero and every write path sets the column, so the distinction only ever shows on an old row.
  it('stores the units on hand on the product as an optional field', () => {
    const { fields } = schema.tables.products.validator as unknown as {
      fields: Record<string, { kind?: string; isOptional?: string } | undefined>
    }

    expect(fields.quantity?.isOptional).toBe('optional')
    // Convex spells `v.number()` as `float64` on the encoding it publishes, so this is the validator
    // of a number and not of a string a screen would have to parse.
    expect(fields.quantity?.kind).toBe('float64')
  })
})

describe('the overlay of the live (O1, issue #98; S1, S7)', () => {
  // S7: the position is a setting of the shop and exactly four values are approved. Optional for the
  // same reason as the currency: every shop stored before this setting existed declared no anchor,
  // and absence reads as «al pie» instead of being a row that has to be migrated first.
  it('stores the anchor as an optional choice of the four approved positions', () => {
    const { fields } = schema.tables.shops.validator as unknown as {
      fields: Record<
        string,
        { kind?: string; isOptional?: string; members?: { value: string }[] } | undefined
      >
    }

    expect(fields.overlayAnchor?.isOptional).toBe('optional')
    expect(fields.overlayAnchor?.kind).toBe('union')
    expect(fields.overlayAnchor?.members?.map(member => member.value)).toEqual([
      'footer',
      'top-center',
      'top-left',
      'top-right',
    ])
  })

  // S1: the token is a capability, so it is stored on the shop and it is the key the public read
  // resolves the shop by — never a value scanned out of the table in memory, and never published.
  it('stores the token on the shop and indexes it for the public read', () => {
    const { fields } = schema.tables.shops.validator as unknown as {
      fields: Record<string, { kind?: string; isOptional?: string } | undefined>
    }
    const { indexes } = schema.tables.shops as unknown as {
      indexes: { indexDescriptor: string; fields: string[] }[]
    }

    expect(fields.overlayToken?.isOptional).toBe('optional')
    expect(fields.overlayToken?.kind).toBe('string')
    const byToken = indexes.find(index => index.indexDescriptor === 'by_overlay_token')
    expect(byToken?.fields).toEqual(['overlayToken'])
  })
})