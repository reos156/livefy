// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { TIKTOOLS_API, checkLive, mintSocketTicket, resolveLiveRoom } from './tiktools'
import type { TikToolsTransport } from './tiktools'

// Every answer this module gives is decided through the transport it is handed, so no case here
// reaches the network and each state below is deterministic.
const KEY = 'tiktools-key'
const HANDLE = 'mundokawaii.col'

type Reply = { status?: number; body?: unknown; rejects?: boolean; jsonThrows?: boolean }
type Request = { url: string; init: { method: string; headers: Record<string, string>; body: string } }

function stub(...replies: Reply[]) {
  const requests: Request[] = []
  const transport: TikToolsTransport = async (url, init) => {
    requests.push({ url, init })
    const reply = replies[requests.length - 1]
    if (reply === undefined) throw new Error(`unexpected request ${requests.length}: ${url}`)
    if (reply.rejects === true) throw new Error('transport down')
    const status = reply.status ?? 200
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => {
        if (reply.jsonThrows === true) throw new Error('not json')
        return reply.body ?? {}
      },
    }
  }
  return { transport, requests }
}

// The vendor's documented answer shape (https://tik.tools/docs, read 2026-11-29): one row per
// requested creator, `alive_status` being the field to trust.
const answer = (...rows: unknown[]) => ({ status_code: 0, data: rows })
const row = (aliveStatus: unknown, extra: Record<string, unknown> = {}) => ({
  unique_id: HANDLE,
  alive_status: aliveStatus,
  ...extra,
})

function ask(transport: TikToolsTransport, overrides: { key?: string | undefined; handle?: string } = {}) {
  return checkLive({ key: KEY, handle: HANDLE, fetchImpl: transport, ...overrides })
}

// The second question this endpoint answers (issue #58 amendment): not «is it on air» but «which
// room do we read». The request is the same one `checkLive` makes, so the cases below differ only
// in what the answer is read for.
function resolve(transport: TikToolsTransport, overrides: { key?: string | undefined; handle?: string } = {}) {
  return resolveLiveRoom({ key: KEY, handle: HANDLE, fetchImpl: transport, ...overrides })
}

describe('tiktools.checkLive — the exact request the vendor documents', () => {
  it('posts the shop handle as a unique_id, with the key in the header and not in the body', async () => {
    const { transport, requests } = stub({ body: answer(row('live')) })

    await ask(transport)

    expect(TIKTOOLS_API).toBe('https://api.tik.tools/webcast/bulk_live_check')
    expect(requests).toHaveLength(1)
    expect(requests[0].url).toBe('https://api.tik.tools/webcast/bulk_live_check')
    expect(requests[0].init.method).toBe('POST')
    expect(requests[0].init.headers['x-api-key']).toBe(KEY)
    expect(requests[0].init.headers['Content-Type']).toBe('application/json')
    expect(JSON.parse(requests[0].init.body)).toEqual({ unique_ids: [HANDLE] })
    // The secret never rides in the body or the URL: only the header carries it.
    expect(requests[0].init.body).not.toContain(KEY)
    expect(requests[0].url).not.toContain(KEY)
  })

  // The vendor takes usernames without the arroba, and a stored handle may keep one.
  it('asks about the bare username, and matches the row whatever casing TikTok answers', async () => {
    const { transport, requests } = stub({ body: answer(row('live')) })

    const result = await ask(transport, { handle: '  @MundoKawaii.col ' })

    expect(JSON.parse(requests[0].init.body)).toEqual({ unique_ids: ['MundoKawaii.col'] })
    expect(result).toEqual({ state: 'live' })
  })
})

describe('tiktools.checkLive — the three states the vendor publishes', () => {
  it('answers live for a confident live row', async () => {
    const { transport } = stub({ body: answer(row('live')) })
    expect(await ask(transport)).toEqual({ state: 'live' })
  })

  it('answers offline for a confident offline row', async () => {
    const { transport } = stub({ body: answer(row('offline')) })
    expect(await ask(transport)).toEqual({ state: 'offline' })
  })

  it('treats an unchecked row as failed, never as offline', async () => {
    // The vendor's own words: `unknown` preserves the previous state. There is no previous state
    // here, so it cannot be read as "not broadcasting".
    for (const unchecked of [row('unknown', { reason: 'busy' }), row('unknown', { reason: 'timeout' })]) {
      const { transport } = stub({ body: answer(unchecked) })
      expect(await ask(transport)).toEqual({ state: 'unknown', reason: 'failed' })
    }
  })

  it('treats a partial failure on the row as failed', async () => {
    const { transport } = stub({
      body: { status_code: 0, partial_failure: true, data: [row('unknown', { check_failed: true })] },
    })
    expect(await ask(transport)).toEqual({ state: 'unknown', reason: 'failed' })
  })

  it('treats an alive_status this build does not know as failed', async () => {
    for (const unsure of ['LIVE', 'maybe', null, undefined]) {
      const { transport } = stub({ body: answer(row(unsure)) })
      expect(await ask(transport)).toEqual({ state: 'unknown', reason: 'failed' })
    }
  })
})

describe('tiktools.checkLive — a key it cannot use', () => {
  it('answers not-configured for a missing or blank key, without a request', async () => {
    for (const key of [undefined, '', '   ']) {
      const { transport, requests } = stub({ body: answer(row('live')) })
      expect(await ask(transport, { key })).toEqual({ state: 'unknown', reason: 'not-configured' })
      expect(requests).toHaveLength(0)
    }
  })

  // The shape an invalid key answers today, and the shape an expired one will answer later.
  it('answers unauthorized for status_code -1', async () => {
    const { transport } = stub({ body: { status_code: -1, error: 'Invalid API key' } })
    expect(await ask(transport)).toEqual({ state: 'unknown', reason: 'unauthorized' })
  })

  it('answers unauthorized for 401 and 403', async () => {
    for (const status of [401, 403]) {
      const { transport } = stub({ status, body: { message: 'no' } })
      expect(await ask(transport)).toEqual({ state: 'unknown', reason: 'unauthorized' })
    }
  })
})

describe('tiktools.checkLive — a check that could not answer', () => {
  it('answers failed when the transport rejects', async () => {
    const { transport } = stub({ rejects: true })
    expect(await ask(transport)).toEqual({ state: 'unknown', reason: 'failed' })
  })

  it('answers failed for a refused request', async () => {
    for (const status of [429, 500, 502, 503]) {
      const { transport } = stub({ status, body: { error: 'server_error' } })
      expect(await ask(transport)).toEqual({ state: 'unknown', reason: 'failed' })
    }
  })

  it('answers failed for a body that is not JSON', async () => {
    const { transport } = stub({ jsonThrows: true })
    expect(await ask(transport)).toEqual({ state: 'unknown', reason: 'failed' })
  })

  it('answers failed when the answer carries no row for the handle', async () => {
    for (const body of [
      { status_code: 0, data: [] },
      { status_code: 0 },
      { status_code: 0, data: [{ unique_id: 'otra.cuenta', alive_status: 'live' }] },
      { status_code: 0, data: 'not a list' },
      { status_code: 0, data: [null, 7] },
    ]) {
      const { transport } = stub({ body })
      expect(await ask(transport)).toEqual({ state: 'unknown', reason: 'failed' })
    }
  })

  it('answers failed without asking when the shop handle is empty', async () => {
    const { transport, requests } = stub({ body: answer(row('live')) })
    expect(await ask(transport, { handle: '   ' })).toEqual({ state: 'unknown', reason: 'failed' })
    expect(requests).toHaveLength(0)
  })

  // The caller opens the viewer on anything but a confident `offline`, so a thrown error here
  // would take the panel down with it: every hostile answer resolves instead.
  it('never throws, whatever the answer looks like', async () => {
    const hostile: Reply[] = [
      { rejects: true },
      { jsonThrows: true },
      { body: null },
      { body: 'nope' },
      { body: [] },
      { body: { status_code: 'zero', data: [row('live')] } },
      { body: { status_code: 7, data: [row('live')] } },
      { body: { data: [{ unique_id: 42, alive_status: 'live' }] } },
    ]
    const states = new Set(['live', 'offline', 'unknown'])
    for (const reply of hostile) {
      const { transport } = stub(reply)
      const result = await ask(transport)
      expect(states.has(result.state)).toBe(true)
    }
  })
})

describe('tiktools.resolveLiveRoom — the room to read', () => {
  // The vendor answers `room_id` on every row (https://tik.tools/docs, read 2026-11-30): the live
  // row carries the room to open, and the offline row keeps the room that just ended.
  const ROOM = '7665123456789012345'

  it('answers the vendor room for a confident live, from the request checkLive makes', async () => {
    const { transport, requests } = stub({ body: answer(row('live', { room_id: ROOM })) })

    expect(await resolve(transport)).toEqual({ state: 'live', roomId: ROOM })
    // Same endpoint, same body, key in the header and never in the body or the URL.
    expect(requests).toHaveLength(1)
    expect(requests[0].url).toBe('https://api.tik.tools/webcast/bulk_live_check')
    expect(requests[0].init.method).toBe('POST')
    expect(requests[0].init.headers['x-api-key']).toBe(KEY)
    expect(JSON.parse(requests[0].init.body)).toEqual({ unique_ids: [HANDLE] })
    expect(requests[0].init.body).not.toContain(KEY)
  })

  it('answers the room of the row asked about, not the first row of the batch', async () => {
    const { transport } = stub({
      body: answer(row('live', { room_id: 'otro.cuenta', unique_id: 'otra.cuenta' }), row('live', { room_id: ROOM })),
    })

    expect(await resolve(transport)).toEqual({ state: 'live', roomId: ROOM })
  })

  // A live without a room cannot be read, and guessing one would read somebody else's live: the
  // whole answer is useless, never half of it.
  it('answers failed for a live without a usable room, and never guesses one', async () => {
    for (const room of [undefined, null, '', '   ', 7665123456789012345]) {
      const { transport } = stub({
        body: answer(row('live', room === undefined ? {} : { room_id: room })),
      })
      expect(await resolve(transport)).toEqual({ state: 'unknown', reason: 'failed' })
    }
  })

  it('answers offline for a confident offline row, whatever room it still carries', async () => {
    // The vendor leaves the ended room in the row. Offline is the answer: there is nothing to read.
    const { transport } = stub({ body: answer(row('offline', { room_id: ROOM })) })
    expect(await resolve(transport)).toEqual({ state: 'offline' })
  })

  it('answers not-configured for a missing or blank key, without a request', async () => {
    for (const key of [undefined, '', '   ']) {
      const { transport, requests } = stub({ body: answer(row('live', { room_id: ROOM })) })
      expect(await resolve(transport, { key })).toEqual({ state: 'unknown', reason: 'not-configured' })
      expect(requests).toHaveLength(0)
    }
  })

  // An unusable key is the refusal that is named apart: it is a deployment problem, not a
  // statement about the shop's channel.
  it('answers unauthorized for 401, 403 and status_code -1', async () => {
    for (const reply of [{ status: 401, body: { message: 'no' } }, { status: 403, body: { message: 'no' } }]) {
      const { transport } = stub(reply)
      expect(await resolve(transport)).toEqual({ state: 'unknown', reason: 'unauthorized' })
    }
    const { transport } = stub({ body: { status_code: -1, error: 'Invalid API key' } })
    expect(await resolve(transport)).toEqual({ state: 'unknown', reason: 'unauthorized' })
  })

  it('answers failed for a body that is not JSON', async () => {
    const { transport } = stub({ jsonThrows: true })
    expect(await resolve(transport)).toEqual({ state: 'unknown', reason: 'failed' })
  })

  it('answers failed when the transport rejects', async () => {
    const { transport } = stub({ rejects: true })
    expect(await resolve(transport)).toEqual({ state: 'unknown', reason: 'failed' })
  })

  // The action opens a transmission on this answer, so a thrown error would be a panel that never
  // reads: every hostile answer resolves to one of the closed states.
  it('never throws, whatever the answer looks like', async () => {
    const hostile: Reply[] = [
      { rejects: true },
      { jsonThrows: true },
      { body: null },
      { body: 'nope' },
      { body: [] },
      { body: answer() },
      { body: answer(row('unknown', { reason: 'timeout' })) },
      { body: { status_code: 0, data: [row('live', { room_id: ROOM, check_failed: true })] } },
      { status: 500, body: { error: 'server_error' } },
    ]
    const states = new Set(['live', 'offline', 'unknown'])
    for (const reply of hostile) {
      const { transport } = stub(reply)
      const result = await resolve(transport)
      expect(states.has(result.state)).toBe(true)
    }
  })
})

// T1 (issue #60): the main process holds the socket and never sees the master key, so the only
// thing it can be handed is a ticket the deployment minted. `mintSocketTicket` is that request
// (https://tik.tools/docs, read 2026-12-01):
//   POST https://api.tik.tools/authentication/jwt
//   x-api-key: <key>, Content-Type: application/json
//   { uniqueId, allowed_creators, max_websockets, expire_after }
//     -> { "status_code": 0, "data": { "token": "eyJ..." } }
// `allowed_creators` is not an option here: a JWT without it is account-wide, which reads every
// channel of the account in one token and spends the shared plan quota on a single live.
const JWT_API = 'https://api.tik.tools/authentication/jwt'
const EXPIRE_AFTER = 3600
// An opaque JWT: this module carries it and never decodes its claims, so its shape is irrelevant.
const TOKEN = 'eyJhbGciOiJIUzI1NiJ9.eyJ1bmlxdWVJZCI6Im11bmRva2F3YWlpLmNvbCJ9.c2lnbmF0dXJl'
const ticket = (token: unknown = TOKEN) => ({ status_code: 0, data: { token } })

function mint(
  transport: TikToolsTransport,
  overrides: { key?: string | undefined; handle?: string; expireAfter?: number } = {},
) {
  return mintSocketTicket({ key: KEY, handle: HANDLE, expireAfter: EXPIRE_AFTER, fetchImpl: transport, ...overrides })
}

describe('tiktools.mintSocketTicket — the exact request the vendor documents', () => {
  it('asks for a token scoped to the channel, to one socket and to a lifetime, and answers it', async () => {
    // The expiry is the one this process computed, so a fixed clock is what makes it readable.
    vi.useFakeTimers()
    vi.setSystemTime(1_700_000_000_000)
    try {
      const { transport, requests } = stub({ body: ticket() })

      expect(await mint(transport)).toEqual({ state: 'minted', token: TOKEN, expiresAt: 1_700_000_000_000 + 3_600_000 })

      expect(JWT_API).toBe('https://api.tik.tools/authentication/jwt')
      expect(requests).toHaveLength(1)
      expect(requests[0].url).toBe('https://api.tik.tools/authentication/jwt')
      expect(requests[0].init.method).toBe('POST')
      expect(requests[0].init.headers['x-api-key']).toBe(KEY)
      expect(requests[0].init.headers['Content-Type']).toBe('application/json')
      expect(JSON.parse(requests[0].init.body)).toEqual({
        uniqueId: HANDLE,
        allowed_creators: [HANDLE],
        max_websockets: 1,
        expire_after: EXPIRE_AFTER,
      })
      // The secret never rides in the body or the URL: only the header carries it.
      expect(requests[0].init.body).not.toContain(KEY)
      expect(requests[0].url).not.toContain(KEY)
    } finally {
      vi.useRealTimers()
    }
  })

  it('asks about the bare username, in both the channel field and the allowed creator', async () => {
    const { transport, requests } = stub({ body: ticket() })

    await mint(transport, { handle: '  @MundoKawaii.col ' })

    const body = JSON.parse(requests[0].init.body)
    expect(body.uniqueId).toBe('MundoKawaii.col')
    expect(body.allowed_creators).toEqual(['MundoKawaii.col'])
  })

  // The whole point of the ticket: one channel, one socket. An answer from the vendor cannot make
  // this module leave `allowed_creators` out, because such a token is the account's, not the live's.
  it('never mints without allowed_creators, for any handle', async () => {
    for (const handle of ['uno', '@dos', '  tres  ', 'con.espacios']) {
      const { transport, requests } = stub({ body: ticket() })

      await mint(transport, { handle })

      const body = JSON.parse(requests[0].init.body)
      expect(Array.isArray(body.allowed_creators)).toBe(true)
      expect(body.allowed_creators).toHaveLength(1)
      expect(body.max_websockets).toBe(1)
    }
  })
})

describe('tiktools.mintSocketTicket — a ticket it could not mint', () => {
  it('answers not-configured for a missing or blank key, without a request', async () => {
    for (const key of [undefined, '', '   ']) {
      const { transport, requests } = stub({ body: ticket() })
      expect(await mint(transport, { key })).toEqual({ state: 'unknown', reason: 'not-configured' })
      expect(requests).toHaveLength(0)
    }
  })

  it('answers unauthorized for 401, 403 and status_code -1', async () => {
    for (const status of [401, 403]) {
      const { transport } = stub({ status, body: { message: 'no' } })
      expect(await mint(transport)).toEqual({ state: 'unknown', reason: 'unauthorized' })
    }
    const { transport } = stub({ body: { status_code: -1, error: 'Invalid API key' } })
    expect(await mint(transport)).toEqual({ state: 'unknown', reason: 'unauthorized' })
  })

  it('answers failed when the transport rejects', async () => {
    const { transport } = stub({ rejects: true })
    expect(await mint(transport)).toEqual({ state: 'unknown', reason: 'failed' })
  })

  it('answers failed for a refused request', async () => {
    for (const status of [400, 429, 500, 503]) {
      const { transport } = stub({ status, body: { error: 'server_error' } })
      expect(await mint(transport)).toEqual({ state: 'unknown', reason: 'failed' })
    }
  })

  it('answers failed for a body that is not JSON', async () => {
    const { transport } = stub({ jsonThrows: true })
    expect(await mint(transport)).toEqual({ state: 'unknown', reason: 'failed' })
  })

  // A ticket without a token is not a ticket: half of one sent to the main process is a socket that
  // opens with nothing to authenticate it.
  it('answers failed when the answer carries no usable token', async () => {
    for (const body of [
      { status_code: 0 },
      { status_code: 0, data: {} },
      { status_code: 0, data: null },
      { status_code: 0, data: { token: '' } },
      { status_code: 0, data: { token: '   ' } },
      { status_code: 0, data: { token: 42 } },
      { status_code: 0, data: { token: null } },
      { status_code: 0, data: 'data.token' },
      { status_code: 7, data: { token: TOKEN } },
    ]) {
      const { transport } = stub({ body })
      expect(await mint(transport)).toEqual({ state: 'unknown', reason: 'failed' })
    }
  })

  it('answers failed for an empty handle, without asking about nobody', async () => {
    const { transport, requests } = stub({ body: ticket() })

    expect(await mint(transport, { handle: '   ' })).toEqual({ state: 'unknown', reason: 'failed' })
    expect(requests).toHaveLength(0)
  })

  // The caller hands the ticket to the main process and never wraps it: every refusal resolves.
  it('never throws, whatever the answer looks like', async () => {
    const hostile: Reply[] = [
      { rejects: true },
      { jsonThrows: true },
      { body: null },
      { body: 'nope' },
      { body: [] },
      { body: { status_code: 'zero', data: { token: TOKEN } } },
      { body: { data: { token: TOKEN } } },
      { status: 500, body: { error: 'server_error' } },
    ]
    for (const reply of hostile) {
      const { transport } = stub(reply)
      const result = await mint(transport)
      expect(['minted', 'unknown']).toContain(result.state)
      if (result.state === 'minted') expect(result.token).toBe(TOKEN)
    }
  })
})