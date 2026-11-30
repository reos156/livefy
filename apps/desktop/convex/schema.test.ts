// @vitest-environment node
import { describe, expect, it } from 'vitest'
import schema from './schema'

// The stored shape is the contract the screens and the migration read, so the test
// asserts the field names a document may carry instead of the values it holds.
function fieldNames(table: 'shops' | 'paymentMethods' | 'tiktokConnections') {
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
    ])
  })
})

describe('stored shapes the configuration screen depends on', () => {
  it('holds one datum per accepted payment method on the shop and no single Bre-B key', () => {
    expect(fieldNames('shops')).toEqual([
      'categorySlugs',
      'description',
      'name',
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
  // One row per shop, replaced by a new attempt and deleted when the attempt ends: the table is
  // staging, so it holds the QR token, our ticket and the window, and nothing about the owner.
  it('stores the pending QR keyed by shop and indexed that way', () => {
    expect(fieldNames('tiktokConnections')).toEqual(['expiresAt', 'shopId', 'startedAt', 'ticket', 'token'])
    const { indexes } = schema.tables.tiktokConnections as unknown as {
      indexes: { indexDescriptor: string; fields: string[] }[]
    }
    expect(indexes.map(index => index.indexDescriptor)).toEqual(['by_shop'])
    expect(indexes[0].fields).toEqual(['shopId'])
  })
})