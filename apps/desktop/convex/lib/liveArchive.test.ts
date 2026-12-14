// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  ARCHIVE_FORMAT_VERSION,
  archiveKeysOf,
  archiveMeta,
  archivePrefixOf,
  commentLine,
  eventLine,
  jsonlBody,
  liveStamp,
} from './liveArchive'
import type { Doc } from '../_generated/dataModel'

// V6 (issue #116), S2/S3: the format is a promise to a pipeline that will read these files without
// Convex in front of it, so it is tested as text — not as "a file got written".

const comment = (overrides: Partial<Doc<'liveComments'>> = {}): Doc<'liveComments'> =>
  ({
    _id: 'kx7comment',
    _creationTime: 1_796_000_000_000,
    shopId: 'k173shop',
    liveId: 'm17cs live',
    direction: 'in',
    messageUuid: 'uuid-1',
    user: { userId: '7541', handle: 'nancysaturno200', nickname: 'Nancy Saturno', isAnonymous: false },
    comment: 'hola',
    sentAt: 1_796_000_000_100,
    receivedAt: 1_796_000_000_140,
    ...overrides,
  }) as unknown as Doc<'liveComments'>

const event = (overrides: Partial<Doc<'liveEvents'>> = {}): Doc<'liveEvents'> =>
  ({
    _id: 'kx7event',
    _creationTime: 1_796_000_000_000,
    shopId: 'k173shop',
    liveId: 'm17cs live',
    type: 'gift',
    sequence: 42,
    eventAt: 1_796_000_000_100,
    receivedAt: 1_796_000_000_140,
    payload: { event: 'gift', data: { giftName: 'Rosa', diamondCount: 5 } },
    ...overrides,
  }) as unknown as Doc<'liveEvents'>

describe('the prefix — a key a person can read (S1, ajuste del 2026-12-13)', () => {
  // 2026-12-13 22:31:11 UTC = 17:31:11 in Bogotá, which is the clock the operator reads.
  const startedAt = Date.UTC(2026, 11, 13, 22, 31, 11)

  it('names the shop by its id and the live by when it started', () => {
    expect(archivePrefixOf('k173', startedAt)).toBe('shop=k173/live=20261213173111/')
    expect(archiveKeysOf('shop=k173/live=20261213173111/')).toEqual({
      meta: 'shop=k173/live=20261213173111/meta.json',
      comments: 'shop=k173/live=20261213173111/comments.jsonl.gz',
      events: 'shop=k173/live=20261213173111/events.jsonl.gz',
    })
  })

  it('reads the live in the operator clock, fixed UTC-5, and keeps the epoch in the meta', () => {
    expect(liveStamp(Date.UTC(2026, 11, 13, 22, 31, 11))).toBe('20261213173111')
    // Same instant, midnight UTC: the segment is the previous evening in Bogotá.
    expect(liveStamp(Date.UTC(2026, 11, 14, 3, 0, 0))).toBe('20261213220000')
  })
})

describe('archiveMeta — the manifest (S2)', () => {
  const live = {
    roomId: '7717',
    channelHandle: 'balespi.import1',
    status: 'disconnected' as const,
    startedAt: 1_796_000_000_000,
    endedAt: 1_796_000_297_000,
    endReason: 'STOPPED',
  }

  it('carries the version, the shop, the live, the counters and the counts', () => {
    const meta = archiveMeta({
      shopId: 'k173',
      liveId: 'm17cs-live',
      shopHandle: 'balespi.import1',
      live,
      runtime: { stats: { comments: 3, gifts: 1, likes: 0, members: 2, shares: 0 } },
      archivedAt: 1_796_000_300_000,
      comments: 3,
      events: 9,
    })

    expect(meta).toEqual({
      formatVersion: ARCHIVE_FORMAT_VERSION,
      archivedAt: 1_796_000_300_000,
      shop: { id: 'k173', handle: 'balespi.import1' },
      live: {
        id: 'm17cs-live',
        roomId: '7717',
        channelHandle: 'balespi.import1',
        status: 'disconnected',
        startedAt: 1_796_000_000_000,
        endedAt: 1_796_000_297_000,
        endReason: 'STOPPED',
      },
      runtime: { stats: { comments: 3, gifts: 1, likes: 0, members: 2, shares: 0 } },
      counts: { comments: 3, events: 9 },
    })
  })

  it('omits what the row never carried instead of writing a null (S2)', () => {
    const meta = archiveMeta({
      shopId: 'k173',
      liveId: 'm17cs-live',
      shopHandle: undefined,
      live: { ...live, endedAt: undefined, endReason: undefined },
      runtime: null,
      archivedAt: 1,
      comments: 0,
      events: 0,
    })

    expect(meta.shop).toEqual({ id: 'k173' })
    expect(meta.live).not.toHaveProperty('endedAt')
    expect(meta.live).not.toHaveProperty('endReason')
    expect(meta.runtime).toEqual({})
  })
})

describe('the lines of the two streams (S2, S3)', () => {
  it('writes a comment with the schema names and the id as a string', () => {
    const parsed = JSON.parse(commentLine(comment()))

    expect(parsed).toEqual({
      id: 'kx7comment',
      liveId: 'm17cs live',
      shopId: 'k173shop',
      direction: 'in',
      messageUuid: 'uuid-1',
      user: { userId: '7541', handle: 'nancysaturno200', nickname: 'Nancy Saturno', isAnonymous: false },
      comment: 'hola',
      sentAt: 1_796_000_000_100,
      receivedAt: 1_796_000_000_140,
    })
    // Absent columns are absent, not null.
    for (const absent of ['tiktokMsgId', 'language', 'deletedAt', 'delivery', 'channelAccountId']) {
      expect(parsed).not.toHaveProperty(absent)
    }
  })

  it('keeps a withdrawn comment marked rather than dropping it', () => {
    expect(JSON.parse(commentLine(comment({ deletedAt: 1_796_000_000_500 }))).deletedAt).toBe(
      1_796_000_000_500,
    )
  })

  it('writes an event with payload nested, never stringified', () => {
    const parsed = JSON.parse(eventLine(event()))

    expect(parsed.sequence).toBe(42)
    expect(parsed.type).toBe('gift')
    expect(parsed.payload).toEqual({ event: 'gift', data: { giftName: 'Rosa', diamondCount: 5 } })
    // Nested means a query can reach it by path: `payload.data.giftName`.
    expect(parsed.payload.data.giftName).toBe('Rosa')
    expect(typeof parsed.payload).toBe('object')
  })

  it('omits the user of a frame that named nobody', () => {
    expect(JSON.parse(eventLine(event({ user: undefined })))).not.toHaveProperty('user')
  })
})

describe('jsonlBody — one object per line (S2)', () => {
  it('terminates every line, including the last', () => {
    expect(jsonlBody(['{"a":1}', '{"b":2}'])).toBe('{"a":1}\n{"b":2}\n')
  })

  it('writes an empty file for a live that recorded nothing, not a missing one', () => {
    expect(jsonlBody([])).toBe('')
  })
})