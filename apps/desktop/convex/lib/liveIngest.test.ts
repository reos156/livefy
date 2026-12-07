// @vitest-environment node
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  CLOSE_MEANINGS,
  MAX_ATTEMPTS,
  normalizeUser,
  normalizeFrame as normalizeFrameOf,
  classifyClose,
  backoffDelay,
  createIngestor as createIngestorOf,
} from './liveIngest'

// The reading is proven against the real capture, frame by frame: every expectation below is a
// statement about what the vendor actually sent, never about a shape this test invented. The
// module is pure — no socket, no timer, no key, no database — so the whole reading is verifiable
// with nothing but this file and the versioned fixture (S10), and no network was used to write it.
//
// The two wrappers below add no behaviour: they hand back the value the module returned, widened to
// `any`, because every assertion here branches on `kind` before reading a member and the suite was
// written against the untyped module whose behaviour these tests already froze. Rewriting those
// reads as narrowings would edit the assertions the proven suite carries.

const normalizeFrame = (raw: unknown, options?: { receivedAt?: number | string | null }): any =>
  normalizeFrameOf(raw, options)
const createIngestor = (options?: { now?: () => any; maxAttempts?: number; random?: () => number }): any =>
  createIngestorOf(options)

const fixture = JSON.parse(readFileSync(new URL('../../fixtures/tiktools/session.json', import.meta.url), 'utf8'))

const framesOf = (type: string) => fixture.frames.filter((frame: { event: string }) => frame.event === type)
const normalizeAll = (): { frame: any; value: any }[] =>
  fixture.frames.map((frame: any) => ({ frame, value: normalizeFrame(frame.payload, { receivedAt: frame.receivedAt }) }))
const comments = (): { frame: any; comment: any }[] =>
  normalizeAll()
    .filter(entry => entry.value.kind === 'comment')
    .map(entry => ({ frame: entry.frame, comment: entry.value.comment }))

// A copy of a real envelope with one field changed, so a case the capture happens not to carry
// (a masked identity, a gift, a follow) is still exercised on the vendor's own shape.
function derived(payload: any, mutate: (copy: any) => void) {
  const copy = JSON.parse(JSON.stringify(payload))
  mutate(copy)
  return copy
}

describe('every chat frame becomes a comment', () => {
  it('keeps one comment per chat frame, with the ids and times the vendor sent', () => {
    const chats = comments()

    expect(chats).toHaveLength(fixture.keptCounts.chat)
    expect(framesOf('chat')).toHaveLength(fixture.keptCounts.chat)

    for (const { frame, comment } of chats) {
      const { data } = frame.payload
      expect(comment.messageUuid).toBe(data.messageUuid)
      expect(comment.tiktokMsgId).toBe(String(data.msgId))
      expect(comment.sentAt).toBe(data.createTime ?? data.timestamp)
      expect(comment.receivedAt).toBe(frame.receivedAt)
      expect(comment.text).toBe(data.comment)
    }
  })

  it('keeps the emoji-only, emote-run and combining-character comments byte for byte', () => {
    const chats = comments()
    const matching = (pattern: RegExp) => chats.filter(({ comment }) => pattern.test(comment.text))

    const emojiOnly = matching(/^\p{Extended_Pictographic}\uFE0F?$/u)
    const emoteRuns = matching(/^(\[[a-z]+\])+$/)
    const combining = matching(/^@?\p{M}+$/u)

    // If the fixture ever drops one of these, the assertion below would pass over nothing.
    for (const group of [emojiOnly, emoteRuns, combining]) expect(group.length).toBeGreaterThan(0)

    for (const { frame, comment } of [...emojiOnly, ...emoteRuns, ...combining]) {
      const sent = frame.payload.data.comment
      expect(comment.text).toBe(sent)
      // Byte equality, not "looks the same": no trim, no NFC, no emoji collapsing.
      expect(Buffer.from(comment.text, 'utf8').equals(Buffer.from(sent, 'utf8'))).toBe(true)
      expect([...comment.text]).toHaveLength([...sent].length)
    }
  })

  it('carries the language when the vendor states one, and no key when it does not', () => {
    const chats = comments()
    const observed = new Set(chats.map(({ comment }) => comment.language))
    const sent = new Set(framesOf('chat').map((frame: any) => frame.payload.data.language))

    expect(observed).toEqual(sent)
    expect([...observed].sort()).toHaveLength(3)
    for (const { frame, comment } of chats) {
      expect(comment.language).toBe(frame.payload.data.language)
    }

    const chat = framesOf('chat')[0].payload
    const withoutLanguage = normalizeFrame(derived(chat, copy => delete copy.data.language))
    expect('language' in withoutLanguage.comment).toBe(false)
  })
})

describe('the person behind a comment', () => {
  it('maps the fixture identity without renaming or losing a field', () => {
    for (const { frame, comment } of comments()) {
      const user = frame.payload.data.user
      const expected: any = {
        userId: String(user.id),
        handle: String(user.uniqueId),
        nickname: String(user.nickname ?? ''),
        avatarUrl: user.avatarUrl ?? user.profilePictureUrl,
        secUid: user.secUid,
        isAnonymous: user.isAnonymous === true || user.enigmaInfo?.isEnigmaMaskOn === true,
      }
      if (typeof user.level === 'number' && Number.isFinite(user.level)) expected.level = user.level
      if (typeof user.followStatus === 'number' && Number.isFinite(user.followStatus)) {
        expected.followStatus = user.followStatus
      }
      expect(comment.user).toEqual(expected)
      expect(comment.user).toMatchObject({
        userId: String(user.id),
        handle: user.uniqueId,
        nickname: user.nickname,
      })
    }

    // The capture carries both optional fields on every comment, so they are covered rather
    // than merely allowed for.
    const every = comments()
    expect(every.length).toBeGreaterThan(0)
    for (const { frame } of every) {
      expect(typeof frame.payload.data.user.secUid).toBe('string')
      expect(frame.payload.data.user.secUid).not.toBe('')
      expect(typeof frame.payload.data.user.avatarUrl).toBe('string')
    }
  })

  it('reads an enigma-masked identity as anonymous and a plain one as not', () => {
    const chat = framesOf('chat').find((frame: any) => frame.payload.data.user.enigmaInfo !== undefined).payload
    expect(chat.data.user.enigmaInfo.isEnigmaMaskOn).toBe(false)

    const plain = normalizeFrame(chat, { receivedAt: null })
    expect(plain.comment.user.isAnonymous).toBe(false)

    const masked = derived(chat, copy => {
      copy.data.user.enigmaInfo.isEnigmaMaskOn = true
    })
    expect(normalizeFrame(masked, { receivedAt: null }).comment.user.isAnonymous).toBe(true)

    const flagged = derived(chat, copy => {
      copy.data.user.isAnonymous = true
    })
    expect(normalizeFrame(flagged, { receivedAt: null }).comment.user.isAnonymous).toBe(true)

    expect(normalizeUser({ id: 7, uniqueId: 'handle', isAnonymous: false })).toEqual({
      userId: '7',
      handle: 'handle',
      nickname: '',
      isAnonymous: false,
    })
  })

  it('carries the level the vendor states and nothing when it states none', () => {
    let stated = 0
    let silent = 0
    for (const { frame, comment } of comments()) {
      const { level } = frame.payload.data.user
      if (typeof level === 'number' && Number.isFinite(level)) {
        expect(comment.user.level).toBe(level)
        stated += 1
      } else {
        expect('level' in comment.user).toBe(false)
        silent += 1
      }
    }
    expect(stated).toBeGreaterThan(0)
    expect(silent).toBeGreaterThan(0)

    // `payGrade` is the other name the vendor uses for the same number.
    expect(normalizeUser({ id: '1', uniqueId: 'h', payGrade: 7 })?.level).toBe(7)
    expect(normalizeUser({ id: '1', uniqueId: 'h', level: 3, payGrade: 7 })?.level).toBe(3)
    expect(normalizeUser({ id: '1', uniqueId: 'h', payGrade: 'high' })).not.toHaveProperty('level')
  })

  it('omits the optional fields instead of writing undefined into them', () => {
    const bare = normalizeUser({ id: '1', uniqueId: 'handle' })
    expect(bare).toEqual({ userId: '1', handle: 'handle', nickname: '', isAnonymous: false })
    for (const key of ['avatarUrl', 'secUid', 'level']) expect(key in (bare as object)).toBe(false)

    // A user without a usable id or handle is not a person this module can name.
    expect(normalizeUser({ id: '', uniqueId: 'h' })).toBeNull()
    expect(normalizeUser({ id: '1', uniqueId: '' })).toBeNull()
    expect(normalizeUser({ id: '1' })).toBeNull()
    expect(normalizeUser({ uniqueId: 'h' })).toBeNull()
    expect(normalizeUser(null)).toBeNull()
    expect(normalizeUser('synthetic_user_1')).toBeNull()
    expect(normalizeUser([])).toBeNull()
  })
})

describe('the follow relation the vendor states', () => {
  // `payload.data.user.followStatus` arrives on the wire, and tik.tools/docs does not list it
  // (checked 2026-12-04), so the row records the number as it came and never interprets it. It is
  // modelled on the column on purpose: the writer trims `data.user` away, so a value that is not
  // copied here is lost, and an absent field means "not recorded" — never "does not follow".
  const withStatus = (followStatus: unknown) => normalizeUser({ id: '1', uniqueId: 'handle', followStatus })

  it('keeps a zero instead of reading it as absent', () => {
    const user = withStatus(0)
    expect(user).not.toBeNull()
    expect('followStatus' in (user as object)).toBe(true)
    expect(user?.followStatus).toBe(0)
  })

  it('keeps the other numbers the capture carries', () => {
    expect(withStatus(2)?.followStatus).toBe(2)
    expect(withStatus(1)?.followStatus).toBe(1)
    expect(withStatus(3)?.followStatus).toBe(3)
  })

  it('writes no key and invents no default when the frame states none', () => {
    const user = withStatus(undefined)
    expect('followStatus' in (user as object)).toBe(false)
    expect(user?.followStatus).toBeUndefined()

    // The same at the frame level, on the vendor's own envelope.
    const chat = framesOf('chat')[0].payload
    const silent = normalizeFrame(derived(chat, copy => delete copy.data.user.followStatus))
    expect('followStatus' in silent.comment.user).toBe(false)
  })

  it('ignores a value that is not a finite number instead of storing it', () => {
    for (const value of ['2', Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, null, {}, []]) {
      const user = withStatus(value)
      expect(user).not.toBeNull()
      expect('followStatus' in (user as object)).toBe(false)
    }

    const chat = framesOf('chat')[0].payload
    const quoted = normalizeFrame(derived(chat, copy => {
      copy.data.user.followStatus = '2'
    }))
    expect('followStatus' in quoted.comment.user).toBe(false)
  })

  it('keeps the follow status of an enigma-masked identity', () => {
    const chat = framesOf('chat').find((frame: any) => frame.payload.data.user.enigmaInfo !== undefined).payload
    const masked = derived(chat, copy => {
      copy.data.user.enigmaInfo.isEnigmaMaskOn = true
      copy.data.user.followStatus = 2
    })

    const { user } = normalizeFrame(masked, { receivedAt: null }).comment
    expect(user.isAnonymous).toBe(true)
    expect('followStatus' in user).toBe(true)
    expect(user.followStatus).toBe(2)

    // And the masked user with no follow status is still a masked user, not a dropped one.
    const bare = normalizeFrame(derived(masked, copy => delete copy.data.user.followStatus), { receivedAt: null })
    expect(bare.comment.user.isAnonymous).toBe(true)
    expect('followStatus' in bare.comment.user).toBe(false)
  })

  it('reads the capture\'s own zeros and non-zeros, on comments and on the events that name a person', () => {
    let zeros = 0
    for (const { frame } of comments()) {
      const stated = frame.payload.data.user.followStatus
      const { user } = normalizeFrame(frame.payload, { receivedAt: frame.receivedAt }).comment
      expect(user.followStatus).toBe(stated)
      if (stated === 0) zeros += 1
    }
    // Every chat frame of the capture states one, and most of them state zero: if zero were read
    // as absent, this count would be 0 and the assertion above would not even reach it.
    expect(zeros).toBeGreaterThan(0)

    const named = fixture.frames.filter(
      (frame: any) => frame.event !== 'chat' && frame.event !== 'roomInfo' && frame.payload.data?.user,
    )
    expect(named.length).toBeGreaterThan(0)
    for (const frame of named) {
      const value = normalizeFrame(frame.payload, { receivedAt: frame.receivedAt })
      expect(value.event.user.followStatus).toBe(frame.payload.data.user.followStatus)
    }
  })
})

describe('what is not a comment', () => {
  it('ignores the keepalive instead of storing it', () => {
    const pings = framesOf('ping')
    expect(pings).toHaveLength(fixture.keptCounts.ping)
    expect(pings.length).toBeGreaterThan(0)

    for (const frame of pings) {
      const fromObject = normalizeFrame(frame.payload, { receivedAt: frame.receivedAt })
      const fromWire = normalizeFrame(JSON.stringify(frame.payload), { receivedAt: frame.receivedAt })
      expect(fromObject).toEqual({ kind: 'ignored', type: 'ping', reason: 'keepalive' })
      expect(fromWire).toEqual(fromObject)
    }
  })

  it('records the person-less event types with no user key at all', () => {
    const personless = fixture.frames.filter(
      (frame: any) =>
        frame.event !== 'chat' &&
        frame.event !== 'roomInfo' &&
        frame.event !== 'ping' &&
        !(frame.payload.data && frame.payload.data.user),
    )
    expect([...new Set(personless.map((frame: any) => frame.event))].sort()).toEqual([
      'aiSummary',
      'gameServerFeature',
      'hotRoom',
      'privilegeAdvance',
      'roomUserSeq',
    ])

    for (const frame of personless) {
      const value = normalizeFrame(frame.payload, { receivedAt: frame.receivedAt })
      expect(value.kind).toBe('event')
      expect(value.event.type).toBe(frame.event)
      expect('user' in value.event).toBe(false)
    }
  })

  it('names the person on the events that carry one', () => {
    const withUser = fixture.frames.filter(
      (frame: any) => frame.event !== 'chat' && frame.event !== 'roomInfo' && frame.payload.data?.user,
    )
    expect(withUser.length).toBeGreaterThan(0)
    for (const frame of withUser) {
      const value = normalizeFrame(frame.payload, { receivedAt: frame.receivedAt })
      expect(value.event.user).toEqual(normalizeUser(frame.payload.data.user))
      expect(value.event.user.handle).toBe(frame.payload.data.user.uniqueId)
    }
  })
})

describe('every other type is recorded with its own type', () => {
  it('counts each kept type and treats roomInfo as the handshake', () => {
    const byType: Record<string, number> = {}
    const kinds: Record<string, number> = { handshake: 0, comment: 0, event: 0, ignored: 0 }
    for (const { value } of normalizeAll()) {
      kinds[value.kind] += 1
      if (value.kind === 'event') byType[value.event.type] = (byType[value.event.type] ?? 0) + 1
    }

    for (const [type, kept] of Object.entries(fixture.keptCounts)) {
      if (type === 'chat' || type === 'roomInfo' || type === 'ping') continue
      expect(byType[type]).toBe(kept)
    }
    expect(kinds).toEqual({
      handshake: fixture.keptCounts.roomInfo,
      comment: fixture.keptCounts.chat,
      event: fixture.frames.length - fixture.keptCounts.roomInfo - fixture.keptCounts.chat - fixture.keptCounts.ping,
      ignored: fixture.keptCounts.ping,
    })
  })

  it('leaves the vendor envelope untouched and reads the handshake apart', () => {
    for (const frame of fixture.frames) {
      const value = normalizeFrame(frame.payload, { receivedAt: frame.receivedAt })
      if (value.kind !== 'event') continue
      const { data } = frame.payload
      expect(value.event.payload).toBe(frame.payload)
      expect(value.event.eventAt).toBe(data.createTime ?? data.timestamp ?? frame.receivedAt)
      if (data.msgId !== undefined) expect(value.event.tiktokMsgId).toBe(String(data.msgId))
    }

    const roomInfo = framesOf('roomInfo')[0]
    expect(normalizeFrame(roomInfo.payload, { receivedAt: roomInfo.receivedAt })).toEqual({
      kind: 'handshake',
      roomId: roomInfo.payload.roomId,
      channelHandle: roomInfo.payload.uniqueId,
      connectedAt: roomInfo.payload.connectedAt,
    })
    expect(roomInfo.payload.roomId).toBe(fixture.roomId)

    // A handshake that states none of the optional fields still reads as a handshake.
    expect(normalizeFrame({ event: 'roomInfo' })).toEqual({
      kind: 'handshake',
      roomId: null,
      channelHandle: null,
      connectedAt: null,
    })
  })
})

describe('the readings S5 keeps apart', () => {
  it('names each close for what it is', () => {
    expect(classifyClose(4404)).toEqual({ status: 'offline', retry: false, reason: 'NOT_LIVE' })
    expect(classifyClose(4005)).toEqual({ status: 'ended', retry: false, reason: 'STREAM_END' })
    expect(classifyClose(4401)).toEqual({ status: 'suspended-risk', retry: false, reason: 'INVALID_AUTH' })
    expect(new Set([classifyClose(4404).status, classifyClose(4005).status, classifyClose(4401).status]).size).toBe(3)
  })

  it('reads a live session with no comments as connected, not as a failure', () => {
    const ingestor = createIngestor()
    const handshake = framesOf('roomInfo')[0]
    expect(ingestor.receive(handshake.payload, { receivedAt: handshake.receivedAt }).kind).toBe('handshake')

    const state = ingestor.state()
    expect(state.status).toBe('connected')
    expect(state.roomId).toBe(fixture.roomId)
    expect(state.attempts).toBe(0)
    expect(state).not.toHaveProperty('failure')
    expect(state).not.toHaveProperty('endedAt')
    expect(state).not.toHaveProperty('endReason')
    expect(ingestor.stats()).toEqual({ comments: 0, gifts: 0, likes: 0, members: 0, shares: 0 })
  })

  it('ends the session for a finished stream or a channel that is not live, without a failure', () => {
    const ending = createIngestor({ now: () => '2026-01-01T00:00:00.000Z' })
    expect(ending.closed(4005)).toEqual({
      status: 'ended',
      reason: 'STREAM_END',
      retry: false,
      attempts: 1,
      delayMs: null,
    })
    expect(ending.state()).toEqual({
      status: 'ended',
      endedAt: '2026-01-01T00:00:00.000Z',
      endReason: 'STREAM_END',
      attempts: 1,
    })

    const offline = createIngestor({ now: () => '2026-01-01T00:00:00.000Z' })
    expect(offline.closed(4404)).toEqual({
      status: 'offline',
      reason: 'NOT_LIVE',
      retry: false,
      attempts: 1,
      delayMs: null,
    })
    expect(offline.state()).toEqual({
      status: 'offline',
      endedAt: '2026-01-01T00:00:00.000Z',
      endReason: 'NOT_LIVE',
      attempts: 1,
    })

    // Three different readings of "there are no comments to read", none of them a failure.
    expect(new Set([offline.state().status, ending.state().status]).size).toBe(2)
    expect(ending.state()).not.toHaveProperty('failure')
    expect(offline.state()).not.toHaveProperty('failure')
    expect(ending.stats().comments).toBe(0)
    expect(offline.stats().comments).toBe(0)
  })

  it('records an invalid auth as a suspended risk that is not retried', () => {
    const ingestor = createIngestor()
    expect(ingestor.closed(4401, 'auth rejected')).toEqual({
      status: 'suspended-risk',
      reason: 'INVALID_AUTH',
      retry: false,
      attempts: 1,
      delayMs: null,
    })
    expect(ingestor.state().status).toBe('suspended-risk')
    expect(ingestor.state().failure).toMatchObject({
      reason: 'INVALID_AUTH',
      code: 4401,
      message: 'auth rejected',
    })
  })
})

describe('close codes', () => {
  it('classifies every code the vendor names by its own name', () => {
    for (const code of [4006, 4408, 4500, 4555, 4556, 1005, 1006]) {
      expect(classifyClose(code)).toEqual({
        status: 'reconnecting',
        retry: true,
        reason: CLOSE_MEANINGS[code],
      })
    }
    for (const code of [4401, 4403, 4429]) {
      expect(classifyClose(code)).toEqual({
        status: 'suspended-risk',
        retry: false,
        reason: CLOSE_MEANINGS[code],
      })
    }
    expect(classifyClose(1000)).toEqual({ status: 'disconnected', retry: false, reason: 'NORMAL' })
    expect(classifyClose(4400)).toEqual({ status: 'disconnected', retry: false, reason: 'INVALID_OPTIONS' })

    // 1005 is the code the real capture closed with: the client shutting its own socket down.
    expect(CLOSE_MEANINGS[1005]).toBe('NO_STATUS')
    expect(classifyClose(1005).retry).toBe(true)

    expect(classifyClose(1234)).toEqual({ status: 'reconnecting', retry: true, reason: 'UNKNOWN_1234' })
    expect(classifyClose('boom')).toEqual({ status: 'reconnecting', retry: true, reason: 'UNKNOWN_boom' })
    expect(classifyClose(undefined)).toEqual({ status: 'reconnecting', retry: true, reason: 'UNKNOWN_undefined' })

    // An open socket is not a close reading, so it is never one of the answers here.
    const statuses = [4005, 4404, 4401, 1000, 4400, 4006, 1234].map(code => classifyClose(code).status)
    expect(statuses).not.toContain('connected')
  })
})

describe('backoff with a cap (S6)', () => {
  it('doubles from one second and refuses to hand out a sixth delay', () => {
    expect([1, 2, 3, 4, 5].map(attempt => backoffDelay(attempt))).toEqual([1000, 2000, 4000, 8000, 16000])
    expect(backoffDelay(MAX_ATTEMPTS)).toBe(16000)
    expect(backoffDelay(MAX_ATTEMPTS + 1)).toBeNull()
    expect(MAX_ATTEMPTS).toBe(5)

    // Jitter widens the same attempt by ±20% of its nominal delay, deterministically.
    expect(backoffDelay(1, { random: () => 1 })).toBe(1200)
    expect(backoffDelay(1, { random: () => 0 })).toBe(800)
    expect(backoffDelay(2, { random: () => 0.75 })).toBe(2200)
    // The cap holds even when the jitter would push past it.
    expect(backoffDelay(5, { random: () => 1, cap: 10000 })).toBe(10000)
  })

  it('stops reconnecting at the cap instead of looping forever', () => {
    const ingestor = createIngestor()
    const outcomes = [0, 1, 2, 3, 4].map(() => ingestor.closed(4006))

    // Five closes inside the budget, each with its own delay: 1s, 2s, 4s, 8s, 16s.
    expect(outcomes.map((outcome: any) => outcome.attempts)).toEqual([1, 2, 3, 4, 5])
    expect(outcomes.map((outcome: any) => outcome.delayMs)).toEqual([1000, 2000, 4000, 8000, 16000])
    expect(outcomes.every((outcome: any) => outcome.status === 'reconnecting' && outcome.retry)).toBe(true)
    expect(ingestor.state().status).toBe('reconnecting')

    // The close after the budget is the one that ends it, and it says why.
    expect(ingestor.closed(4006)).toEqual({
      status: 'disconnected',
      reason: 'NO_MESSAGES_TIMEOUT',
      retry: false,
      attempts: MAX_ATTEMPTS + 1,
      delayMs: null,
    })

    const state = ingestor.state()
    expect(state.status).toBe('disconnected')
    expect(state.attempts).toBe(MAX_ATTEMPTS + 1)
    expect(state.failure).toMatchObject({ reason: 'NO_MESSAGES_TIMEOUT', code: 4006 })

    // The loop is over: no further delay is ever asked for, and the state stays visible.
    expect(ingestor.closed(4006).delayMs).toBeNull()
    expect(ingestor.state().status).toBe('disconnected')
    expect(ingestor.state().attempts).toBe(MAX_ATTEMPTS + 1)
  })
})

describe('it never throws', () => {
  const inputs = [
    null,
    undefined,
    '',
    'not json',
    '[]',
    '{}',
    [],
    0,
    true,
    { event: 42 },
    { event: 'chat' },
    { event: 'chat', data: {} },
    { event: 'chat', data: { msgId: 1 } },
    { event: 'nope', data: 'x' },
    { event: 'ping' },
  ]

  it('returns a value or an ignored for any input at all', () => {
    for (const input of inputs) {
      let value: any
      expect(() => {
        value = normalizeFrame(input)
      }).not.toThrow()
      expect(['handshake', 'comment', 'event', 'ignored']).toContain(value.kind)
    }
    expect(normalizeFrame('not json')).toEqual({ kind: 'ignored', type: null, reason: 'unparsed' })
    expect(normalizeFrame('{}')).toEqual({ kind: 'ignored', type: null, reason: 'unparsed' })
    expect(normalizeFrame('[]')).toEqual({ kind: 'ignored', type: null, reason: 'unparsed' })
    expect(normalizeFrame(undefined)).toEqual({ kind: 'ignored', type: null, reason: 'unparsed' })
  })

  it('ignores a chat it cannot read instead of inventing a comment', () => {
    const chat = framesOf('chat')[0].payload
    const receivedAt = framesOf('chat')[0].receivedAt

    expect(normalizeFrame(derived(chat, copy => delete copy.data.user), { receivedAt })).toEqual({
      kind: 'ignored',
      type: 'chat',
      reason: 'unparsed',
    })
    expect(
      normalizeFrame(
        derived(chat, copy => {
          copy.data.user = { nickname: 'no identity' }
        }),
        { receivedAt },
      ),
    ).toEqual({ kind: 'ignored', type: 'chat', reason: 'unparsed' })
    expect(normalizeFrame(derived(chat, copy => delete copy.data.comment), { receivedAt })).toEqual({
      kind: 'ignored',
      type: 'chat',
      reason: 'unparsed',
    })
    // Without the client uuid the wire id still names the message (covered below); with neither
    // there is nothing to deduplicate against, so it is not a comment.
    expect(
      normalizeFrame(
        derived(chat, copy => {
          delete copy.data.messageUuid
          delete copy.data.msgId
        }),
        { receivedAt },
      ),
    ).toEqual({ kind: 'ignored', type: 'chat', reason: 'no-message-id' })
  })

  it('falls back to the wire ids and the receive time the frame came without', () => {
    const chat = framesOf('chat')[0].payload

    const withoutUuid = derived(chat, copy => delete copy.data.messageUuid)
    const fromMsgId = normalizeFrame(withoutUuid)
    expect(fromMsgId.comment.messageUuid).toBe(String(chat.data.msgId))

    const withoutIds = derived(chat, copy => {
      delete copy.data.messageUuid
      delete copy.data.msgId
    })
    expect(normalizeFrame(withoutIds)).toEqual({ kind: 'ignored', type: 'chat', reason: 'no-message-id' })

    const withoutTimes = derived(chat, copy => {
      delete copy.data.createTime
      delete copy.data.timestamp
    })
    const receivedAt = '2026-01-01T00:00:00.000Z'
    expect(normalizeFrame(withoutTimes, { receivedAt }).comment.sentAt).toBe(receivedAt)

    // An empty comment is a comment: the vendor sent it, so it is kept as such.
    const empty = derived(chat, copy => {
      copy.data.comment = ''
    })
    expect(normalizeFrame(empty, { receivedAt }).comment.text).toBe('')
  })
})

describe('the session it reports', () => {
  it('counts the whole capture, each type under its own name', () => {
    const ingestor = createIngestor()
    for (const frame of fixture.frames) ingestor.receive(frame.payload, { receivedAt: frame.receivedAt })

    expect(framesOf('social').every((frame: any) => frame.payload.data.action === 'share')).toBe(true)
    expect(ingestor.stats()).toEqual({
      comments: fixture.keptCounts.chat,
      gifts: fixture.keptCounts.gift ?? 0,
      likes: fixture.keptCounts.like,
      members: fixture.keptCounts.member,
      shares: fixture.keptCounts.social,
    })
  })

  it('counts a gift under its own name and a social action only when it is a share', () => {
    const like = framesOf('like')[0].payload
    const gift = derived(like, copy => {
      copy.event = 'gift'
      copy.data.type = 'gift'
      copy.data.giftName = 'Rose'
    })

    const ingestor = createIngestor()
    expect(ingestor.receive(gift, { receivedAt: like.data.createTime }).event.type).toBe('gift')
    expect(ingestor.stats()).toEqual({ comments: 0, gifts: 1, likes: 0, members: 0, shares: 0 })

    const social = framesOf('social')[0].payload
    const follow = derived(social, copy => {
      copy.data.action = 'follow'
    })
    ingestor.receive(follow, { receivedAt: social.data.createTime })
    expect(ingestor.stats().shares).toBe(0)
  })

  it('tracks the handshake, the last frame and a deliberate stop', () => {
    const stoppedAt = '2026-01-01T00:00:00.000Z'
    const ingestor = createIngestor({ now: () => stoppedAt })
    const handshake = framesOf('roomInfo')[0]
    const chat = framesOf('chat')[0]

    ingestor.receive(handshake.payload, { receivedAt: handshake.receivedAt })
    expect(ingestor.state()).toMatchObject({
      status: 'connected',
      roomId: fixture.roomId,
      startedAt: handshake.payload.connectedAt ?? handshake.receivedAt,
      lastEventAt: handshake.receivedAt,
    })

    // A frame it ignores is not an event: the clock of the reading does not move for it.
    expect(ingestor.receive('not json')).toBeNull()
    expect(ingestor.state().lastEventAt).toBe(handshake.receivedAt)
    expect(ingestor.receive({ event: 'ping' })).toBeNull()
    expect(ingestor.state().lastEventAt).toBe(handshake.receivedAt)

    ingestor.receive(chat.payload, { receivedAt: chat.receivedAt })
    expect(ingestor.state().lastEventAt).toBe(chat.receivedAt)

    // Nobody failed, so a stop is a stop and not a failure.
    const stopped = ingestor.stopped()
    expect(stopped.status).toBe('disconnected')
    expect(stopped.endedAt).toBe(stoppedAt)
    expect('failure' in stopped).toBe(false)
    expect(ingestor.state()).not.toHaveProperty('failure')
    expect(ingestor.stats().comments).toBe(1)
  })
})