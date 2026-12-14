// @vitest-environment node
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { projectEvent } from './liveTimeline'
import { normalizeUser } from './liveIngest'
import type { LiveUser } from './liveUser'

// T2 (issue #59, R3.4): the projection is proven against the real reading, frame by frame, never
// against a shape this test invented. `fixtures/tiktools/interactions.json` holds sanitized `gift`,
// `member` and `like` frames taken from a stored transmission, so the whole module is verifiable
// with this file and that fixture alone — no network, no key, no deployment (S4).
const fixture = JSON.parse(readFileSync(new URL('../../fixtures/tiktools/interactions.json', import.meta.url), 'utf8'))

type Frame = { receivedAt: number; event: string; payload: any }

const framesOf = (type: string): Frame[] => fixture.frames.filter((frame: Frame) => frame.event === type)

// A missing frame would make every `for` loop below pass over nothing, so the fixture is asked for
// its own contents before anything is measured.
const firstOf = (type: string): Frame => {
  const [frame] = framesOf(type)
  if (frame === undefined) throw new Error(`the fixture carries no ${type} frame`)
  return frame
}

/** A copy of a real envelope with one field changed, so a case the transmission lacks is still
 * exercised on the vendor's own shape rather than on one invented here. */
function derived(payload: any, mutate: (copy: any) => void) {
  const copy = JSON.parse(JSON.stringify(payload))
  mutate(copy)
  return copy
}

const project = (
  frame: Frame,
  overrides: Partial<{ id: string; type: string; payload: unknown; eventAt: number; user: LiveUser | null }> = {},
) =>
  projectEvent({
    id: overrides.id ?? 'row-1',
    type: overrides.type ?? frame.event,
    payload: overrides.payload ?? frame.payload,
    eventAt: overrides.eventAt ?? frame.receivedAt,
    // S4 (issue #103): the person arrives from the row's `user` column now, never from the payload.
    // A row of the fixture's frame holds exactly what the writer normalizes out of `data.user`, so
    // the default here is that normalized person; a case about the column itself overrides it.
    user: overrides.user === undefined ? normalizeUser((frame.payload as any)?.data?.user) : overrides.user,
  })

describe('the interactions fixture is worth testing against', () => {
  // R3.6 (issue #68): the `member` frame stays in the fixture although the rail stopped drawing it.
  // The fixture records what the vendor sends, and the vendor still sends a join — dropping it from
  // the fixture would hide the frame the projection now refuses, and the refusal would go untested.
  it('carries at least one gift, one member and one like frame, all of them sanitized', () => {
    expect(framesOf('gift').length).toBeGreaterThan(0)
    expect(framesOf('member').length).toBeGreaterThan(0)
    expect(framesOf('like').length).toBeGreaterThan(0)

    for (const frame of fixture.frames as Frame[]) {
      // A synthetic identity is the only identity a committed fixture may carry.
      expect(frame.payload.data.user.uniqueId).toMatch(/^synthetic_user_\d+$/)
    }
  })
})

describe('projectEvent — one real frame of each kind the timeline draws', () => {
  it('projects a gift with the name the vendor sent, its diamonds and how many were sent', () => {
    const frame = firstOf('gift')

    const item = project(frame, { id: 'event-gift' })

    expect(item).toMatchObject({
      kind: 'gift',
      id: 'event-gift',
      // S2: the name and the count are the minimum a gift row carries.
      giftName: frame.payload.data.giftName,
      at: frame.receivedAt,
    })
    expect((item as any).giftName.length).toBeGreaterThan(0)
    expect(typeof (item as any).diamondCount).toBe('number')
    expect(typeof (item as any).repeatCount).toBe('number')
    expect((item as any).user).toMatchObject({ handle: expect.stringMatching(/^synthetic_user_\d+$/) })
  })

  it('projects every real gift frame, because a transmission of gifts is all drawable', () => {
    for (const frame of framesOf('gift')) {
      expect(project(frame)).toMatchObject({ kind: 'gift' })
    }
  })

  // R3.6 (issue #68): a join is not something the operator can sell against, and the person who
  // joined said nothing — publishing their name exposes somebody who only walked in. The frame keeps
  // being stored; it just stops being a row the rail draws.
  it('projects no member frame at all, not even the real one that joins', () => {
    const frame = firstOf('member')

    // The frame still says somebody joined: it is the projection that stopped drawing it.
    expect(frame.payload.data.action).toBe('join')
    expect(project(frame, { id: 'event-member' })).toBeNull()
  })

  it('projects none of the member frames the fixture carries, which is why the rail has no join', () => {
    for (const frame of framesOf('member')) {
      expect(project(frame)).toBeNull()
    }
  })

  it('projects a like with the frame’s count and the running total', () => {
    const frame = firstOf('like')

    const item = project(frame, { id: 'event-like' })

    expect(item).toMatchObject({
      kind: 'like',
      id: 'event-like',
      at: frame.receivedAt,
      likeCount: frame.payload.data.likeCount,
      totalLikes: frame.payload.data.totalLikes,
    })
    expect(typeof (item as any).likeCount).toBe('number')
    expect(typeof (item as any).totalLikes).toBe('number')
  })
})

describe('projectEvent — a frame that cannot carry its kind’s minimum fact', () => {
  it('drops a gift with no name instead of drawing an empty row', () => {
    const payload = derived(firstOf('gift').payload, copy => {
      delete copy.data.giftName
    })

    expect(project(firstOf('gift'), { payload })).toBeNull()
  })

  it('drops a gift whose name is blank, which is the same as no name', () => {
    const payload = derived(firstOf('gift').payload, copy => {
      copy.data.giftName = '   '
    })

    expect(project(firstOf('gift'), { payload })).toBeNull()
  })

  it('drops a gift whose repeat count is not a number, keeping it one gift', () => {
    const frame = firstOf('gift')
    const payload = derived(frame.payload, copy => {
      copy.data.repeatCount = undefined
    })

    expect(project(frame, { payload })).toMatchObject({ repeatCount: 1 })
  })

  it('drops a member frame whatever its data says, because no join is drawn any more', () => {
    const frame = firstOf('member')
    // A departure was never a row, an arrival is one no longer, and a build that sends no `action`
    // says nothing the type does not already say.
    const leaving = derived(frame.payload, copy => {
      copy.data.action = 'leave'
    })
    const joining = derived(frame.payload, copy => {
      copy.data.action = 'join'
    })
    const silent = derived(frame.payload, copy => {
      delete copy.data.action
    })

    expect(project(frame, { payload: leaving })).toBeNull()
    expect(project(frame, { payload: joining })).toBeNull()
    expect(project(frame, { payload: silent })).toBeNull()
  })
})

// S4 (issue #103): the person is the row's, not the frame's. `liveEvents.user` already carried the
// normalized person for every frame that named one (the writer normalized `data.user` into it), and
// `payload.data.user` was a second copy of the same fact — so the projection reads the column.
describe('projectEvent — the person of a row comes from the column (S4)', () => {
  it('draws the row’s user on a frame the trim left without one', () => {
    const frame = firstOf('gift')
    // A row as the writer stores it now: `data.user` is gone and the person survives in the column.
    const trimmed = derived(frame.payload, copy => {
      delete copy.data.user
      delete copy.data.extras
    })

    const item = project(frame, { id: 'event-gift', payload: trimmed, user: normalizeUser(frame.payload.data.user) })

    expect(item).toMatchObject({
      kind: 'gift',
      id: 'event-gift',
      at: frame.receivedAt,
      giftName: frame.payload.data.giftName,
      user: { handle: frame.payload.data.user.uniqueId },
    })
  })

  it('draws the row’s user and not the one an old-shape frame still names', () => {
    const frame = firstOf('like')

    // The frame still carries its person, which is what the projection used to read. The column is
    // the answer now, so a row with nobody in it draws nobody — and the like is still drawn.
    const item = project(frame, { payload: frame.payload, user: null })

    expect(item).toMatchObject({ kind: 'like', user: null, likeCount: frame.payload.data.likeCount })
  })

  it('keeps both counters of a trimmed like row that names nobody', () => {
    const frame = firstOf('like')
    const trimmed = derived(frame.payload, copy => {
      delete copy.data.user
    })

    const item = project(frame, { payload: trimmed, user: null })

    expect(item).toEqual({
      kind: 'like',
      id: 'row-1',
      at: frame.receivedAt,
      user: null,
      likeCount: frame.payload.data.likeCount,
      totalLikes: frame.payload.data.totalLikes,
    })
  })

  it('still drops a gift with no name although the row carries a user', () => {
    const frame = firstOf('gift')
    const payload = derived(frame.payload, copy => {
      delete copy.data.giftName
    })

    expect(project(frame, { payload, user: normalizeUser(frame.payload.data.user) })).toBeNull()
  })
})

describe('projectEvent — the types the timeline does not draw (S5)', () => {
  it('drops a type the module never modelled, on a real payload', () => {
    const frame = firstOf('like')

    // `privilegeAdvance` is one of the hundred-plus types the reading stores and the rail skips.
    expect(project(frame, { type: 'privilegeAdvance' })).toBeNull()
    expect(project(frame, { type: 'roomUserSeq' })).toBeNull()
    expect(project(frame, { type: 'chat' })).toBeNull()
  })

  it('drops a modelled type whose frame carries no data, and never throws on it', () => {
    expect(project(firstOf('gift'), { payload: { event: 'gift' } })).toBeNull()
    expect(project(firstOf('gift'), { payload: { event: 'gift', data: null } })).toBeNull()
    expect(project(firstOf('gift'), { payload: 'not an envelope' })).toBeNull()
  })
})

describe('projectEvent — the row is placed on the frame’s own clock', () => {
  it('uses the event time it is given, not a time inside the payload', () => {
    const frame = firstOf('gift')
    const ownTime = frame.payload.data.createTime

    const moved = project(frame, { eventAt: ownTime + 5_000 })

    expect((moved as any).at).toBe(ownTime + 5_000)
    expect((moved as any).at).not.toBe(ownTime)
  })
})