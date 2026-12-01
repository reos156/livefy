// @vitest-environment node
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { projectEvent } from './liveTimeline'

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

const project = (frame: Frame, overrides: Partial<{ id: string; type: string; payload: unknown; eventAt: number }> = {}) =>
  projectEvent({
    id: overrides.id ?? 'row-1',
    type: overrides.type ?? frame.event,
    payload: overrides.payload ?? frame.payload,
    eventAt: overrides.eventAt ?? frame.receivedAt,
  })

describe('the interactions fixture is worth testing against', () => {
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

  it('projects a member as somebody joining', () => {
    const frame = firstOf('member')

    const item = project(frame, { id: 'event-member' })

    expect(item).toMatchObject({ kind: 'member', id: 'event-member', at: frame.receivedAt })
    expect((item as any).user).toMatchObject({ handle: expect.stringMatching(/^synthetic_user_\d+$/) })
    // The real frame states its action; the projection keeps no field the row does not use.
    expect(frame.payload.data.action).toBe('join')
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

  it('drops a member whose action is a leave, because a departure is not somebody arriving', () => {
    const payload = derived(firstOf('member').payload, copy => {
      copy.data.action = 'leave'
    })

    expect(project(firstOf('member'), { payload })).toBeNull()
  })

  it('projects a member frame that states no action at all', () => {
    const frame = firstOf('member')
    const payload = derived(frame.payload, copy => {
      delete copy.data.action
    })

    expect(project(frame, { payload })).toMatchObject({ kind: 'member' })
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