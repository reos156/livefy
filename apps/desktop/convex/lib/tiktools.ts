// Pure half of T9 (issue #49): is the shop's account broadcasting right now? It decides
// everything about one check and performs no Convex, database or environment work, so every
// answer it can give is covered by a deterministic test with a stubbed transport.
//
// The contract is the vendor's, read at https://tik.tools/docs on 2026-11-29:
//   POST https://api.tik.tools/webcast/bulk_live_check
//   x-api-key: <key>, Content-Type: application/json
//   { "unique_ids": ["handle"] }  ->  { "status_code": 0, "data": [ { "unique_id", "alive_status", ... } ] }
// `alive_status` is the field the vendor says to trust: `live` is a confident live, `offline` a
// confident offline that is safe to close a LIVE state, and `unknown` a cycle the vendor could
// not check, which preserves the previous state. `/webcast/check_alive` is not used here: its GET
// form returns a signed request instead of a liveness result.

export const TIKTOOLS_API = 'https://api.tik.tools/webcast/bulk_live_check'

/**
 * The closed answer the panel opens the viewer with. `unknown` is the one that keeps the check
 * from becoming a block: it names why we could not ask, and the panel opens exactly as it did
 * before this check existed. Only a confident `offline` keeps the viewer closed.
 */
export type LiveStatus =
  | { state: 'live' }
  | { state: 'offline' }
  | { state: 'unknown'; reason: 'not-configured' | 'unauthorized' | 'failed' }

/**
 * Everything this module touches outside its arguments goes through here, which is what makes
 * every case deterministic: a test hands in a queue of replies, the action hands in `fetch`.
 */
export type TikToolsTransport = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string },
) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>

type Json = Record<string, unknown>

function objectOf(value: unknown): Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : {}
}

function configured(value: string | undefined): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

// The vendor takes usernames without the arroba, and a stored handle may keep one. The request
// carries the stored casing; only the comparison below ignores it, because TikTok's casing is
// not guaranteed and the handle is recorded exactly as TikTok reported it.
//
// Exported because the ticket action answers the same bare username the ticket was minted for: the
// socket URL and the `allowed_creators` claim cannot be allowed to disagree, so both come from one
// definition.
export function username(handle: string): string {
  return handle.trim().replace(/^@/, '')
}

function unknown(reason: 'not-configured' | 'unauthorized' | 'failed'): LiveStatus {
  return { state: 'unknown', reason }
}

/**
 * Asks the vendor whether `handle` is broadcasting. It never throws: every refusal, outage and
 * answer this build cannot read comes back as one of the closed states, because the caller opens
 * the viewer on anything but a confident `offline`.
 */
export async function checkLive(args: {
  key: string | undefined
  handle: string
  fetchImpl: TikToolsTransport
}): Promise<LiveStatus> {
  const { key, handle, fetchImpl } = args
  // No key means no question worth asking: the deployment is missing a secret, not the account.
  if (!configured(key)) return unknown('not-configured')

  const uniqueId = username(handle)
  // An empty handle is not a lookup: the vendor would answer about nobody, and there is nothing
  // here to name. The action refuses such a shop before reaching this module.
  if (uniqueId === '') return unknown('failed')

  let response: { ok: boolean; status: number; json: () => Promise<unknown> }
  try {
    response = await fetchImpl(TIKTOOLS_API, {
      method: 'POST',
      headers: { 'x-api-key': key.trim(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ unique_ids: [uniqueId] }),
    })
  } catch {
    // A rejected transport is an outage of ours or of theirs, never a statement about the account.
    return unknown('failed')
  }

  // An invalid or an expired key is the one refusal that is named apart from the rest: it is a
  // deployment problem the operator can report, and it answers `status_code: -1` in the body too.
  if (response.status === 401 || response.status === 403) return unknown('unauthorized')
  // Every other refusal — a 5xx, a rate limit, anything we did not expect — is an answer we
  // cannot read.
  if (!response.ok) return unknown('failed')

  let payload: Json
  try {
    payload = objectOf(await response.json())
  } catch {
    return unknown('failed')
  }

  if (payload.status_code === -1) return unknown('unauthorized')
  // The documented success code is 0. Any other number is a refusal, and a body without one is
  // read through its rows: the answer is only trusted for what it actually says.
  if (typeof payload.status_code === 'number' && payload.status_code !== 0) return unknown('failed')

  const rows = Array.isArray(payload.data) ? payload.data.map(objectOf) : []
  const row = rows.find(candidate =>
    typeof candidate.unique_id === 'string' && username(candidate.unique_id).toLowerCase() === uniqueId.toLowerCase(),
  )
  // No row for this handle is no answer about it: the viewer opens as it always did.
  if (row === undefined) return unknown('failed')
  // The vendor's own marker for a row it could not check. There is no previous state here to
  // preserve, so it is an unknown check and never an offline one.
  if (row.check_failed === true) return unknown('failed')

  switch (row.alive_status) {
    case 'live':
      return { state: 'live' }
    case 'offline':
      return { state: 'offline' }
    default:
      // `unknown` — or a value this build does not know — is never read as offline.
      return unknown('failed')
  }
}
/**
 * The room behind a live, for the reading (issue #58 amendment). A second reader of the same
 * endpoint, on purpose: `checkLive` answers a *state* for the screen and never looks at the room,
 * and this one answers the *room to read* and never publishes a state. Collapsing them would make
 * the screen's contract carry a field it never uses, and would make every screen decision depend on
 * a value only the reader needs.
 *
 * The defect it closes: the rail showed another channel's comments because the reading was started
 * with a handle chosen outside the app. Here the room comes from the vendor's answer about the
 * shop's own handle, and a live without a room is `failed` rather than a guess — reading a room
 * nobody resolved is how the wrong channel ends up on the rail.
 */
// Currently unused by the producer path: the reading no longer rotates windows, so nothing asks
// mid-session whether a room is still on the air. Kept because it is a pure, tested capability a
// later liveness check would use, and because the renderer's ticket path resolves the same row.
export type LiveRoom =
  | { state: 'live'; roomId: string }
  | { state: 'offline' }
  | { state: 'unknown'; reason: 'not-configured' | 'unauthorized' | 'failed' }

function cannotRead(reason: 'not-configured' | 'unauthorized' | 'failed'): LiveRoom {
  return { state: 'unknown', reason }
}

// TikTok's room ids exceed 2^53, so the vendor sends them as strings and this build keeps them as
// strings: a number here would round two neighbouring rooms onto the same value. A blank one is no
// room at all.
function roomOf(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const roomId = value.trim()
  return roomId === '' ? null : roomId
}

/**
 * Asks the vendor which room `handle` is broadcasting in. It never throws: the caller opens a
 * transmission on a `live` answer and does nothing at all on the other two, so an outage is a
 * refusal to read and not a failed action.
 */
export async function resolveLiveRoom(args: {
  key: string | undefined
  handle: string
  fetchImpl: TikToolsTransport
}): Promise<LiveRoom> {
  const { key, handle, fetchImpl } = args
  // No key means no question worth asking: the deployment is missing a secret, not the account.
  if (!configured(key)) return cannotRead('not-configured')

  const uniqueId = username(handle)
  // An empty handle is not a lookup: the vendor would answer about nobody, and there is no room to
  // read. The action refuses such a shop before reaching this module.
  if (uniqueId === '') return cannotRead('failed')

  let response: { ok: boolean; status: number; json: () => Promise<unknown> }
  try {
    response = await fetchImpl(TIKTOOLS_API, {
      method: 'POST',
      headers: { 'x-api-key': key.trim(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ unique_ids: [uniqueId] }),
    })
  } catch {
    // A rejected transport is an outage, never a statement about the channel.
    return cannotRead('failed')
  }

  // An invalid or an expired key is named apart from every other refusal: it is a deployment
  // problem the operator can report, and it answers `status_code: -1` in the body too.
  if (response.status === 401 || response.status === 403) return cannotRead('unauthorized')
  if (!response.ok) return cannotRead('failed')

  let payload: Json
  try {
    payload = objectOf(await response.json())
  } catch {
    return cannotRead('failed')
  }

  if (payload.status_code === -1) return cannotRead('unauthorized')
  // The documented success code is 0; a body without one is read through its rows, so the answer is
  // only trusted for what it actually says.
  if (typeof payload.status_code === 'number' && payload.status_code !== 0) return cannotRead('failed')

  const rows = Array.isArray(payload.data) ? payload.data.map(objectOf) : []
  const row = rows.find(candidate =>
    typeof candidate.unique_id === 'string' && username(candidate.unique_id).toLowerCase() === uniqueId.toLowerCase(),
  )
  // No row for this handle is no answer about it, and no room to read.
  if (row === undefined) return cannotRead('failed')
  // A row the vendor could not check says nothing about the room: there is no previous room here to
  // preserve, so it is a check that could not answer.
  if (row.check_failed === true) return cannotRead('failed')

  // Offline is read before the room is looked at: the vendor leaves the ended room in the row, and
  // reading it would reopen a transmission for a live that is over.
  if (row.alive_status === 'offline') return { state: 'offline' }
  if (row.alive_status !== 'live') return cannotRead('failed')

  // A live the vendor cannot name a room for cannot be read, and guessing a room reads somebody
  // else's live — the exact failure this module exists to prevent.
  const roomId = roomOf(row.room_id)
  if (roomId === null) return cannotRead('failed')
  return { state: 'live', roomId }
}

/**
 * The third thing this deployment asks the vendor for (T1, issue #60): a ticket the main process
 * can hold a socket with, so the master key never leaves the deployment. The contract, read at
 * https://tik.tools/docs on 2026-12-01:
 *
 *   POST https://api.tik.tools/authentication/jwt
 *   x-api-key: <key>, Content-Type: application/json
 *   { uniqueId, allowed_creators: [handle], max_websockets: 1, expire_after: <seconds> }
 *     -> { "status_code": 0, "data": { "token": "eyJ..." } }
 *
 * `allowed_creators` and `max_websockets` are not options here. A JWT without `allowed_creators` is
 * account-wide — every channel of the account readable with one token — and the plan's socket quota
 * is shared by every client, so a ticket that is not scoped to this channel and this one socket is
 * exactly the thing this function exists to prevent.
 */
export const TIKTOOLS_JWT_API = 'https://api.tik.tools/authentication/jwt'

/**
 * What the ticket request answered. `minted` is the token and the expiry this deployment computed;
 * `unknown` names why there is no ticket and carries no half of one, because a token without a
 * lifetime is a socket the main process cannot schedule a reconnect for.
 */
export type SocketTicket =
  | { state: 'minted'; token: string; expiresAt: number }
  | { state: 'unknown'; reason: 'not-configured' | 'unauthorized' | 'failed' }

function unminted(reason: 'not-configured' | 'unauthorized' | 'failed'): SocketTicket {
  return { state: 'unknown', reason }
}

/**
 * Asks the vendor for a ticket scoped to `handle`, one socket and `expireAfter` seconds. It never
 * throws: the action turns any refusal into one closed code, so an outage is a live that cannot be
 * read and not a failed request.
 */
export async function mintSocketTicket(args: {
  key: string | undefined
  handle: string
  expireAfter: number
  fetchImpl: TikToolsTransport
}): Promise<SocketTicket> {
  const { key, handle, expireAfter, fetchImpl } = args
  // No key means no ticket worth asking for: the deployment is missing a secret, not the account.
  if (!configured(key)) return unminted('not-configured')

  const uniqueId = username(handle)
  // An empty handle names nobody, and a ticket minted for nobody would be a socket to nowhere.
  if (uniqueId === '') return unminted('failed')

  let response: { ok: boolean; status: number; json: () => Promise<unknown> }
  try {
    response = await fetchImpl(TIKTOOLS_JWT_API, {
      method: 'POST',
      headers: { 'x-api-key': key.trim(), 'Content-Type': 'application/json' },
      // One channel and one socket, always. There is no path through this function that mints an
      // account-wide ticket: `allowed_creators` carries this handle and nothing else.
      body: JSON.stringify({
        uniqueId,
        allowed_creators: [uniqueId],
        max_websockets: 1,
        expire_after: expireAfter,
      }),
    })
  } catch {
    // A rejected transport is an outage of ours or of theirs, never a statement about the channel.
    return unminted('failed')
  }

  // An invalid or an expired key is the refusal named apart from the rest: it is a deployment
  // problem the operator can report, and it answers `status_code: -1` in the body too.
  if (response.status === 401 || response.status === 403) return unminted('unauthorized')
  if (!response.ok) return unminted('failed')

  let payload: Json
  try {
    payload = objectOf(await response.json())
  } catch {
    return unminted('failed')
  }

  if (payload.status_code === -1) return unminted('unauthorized')
  // The documented success code is 0. Any other number is a refusal, and a body without one is read
  // through the token it carries.
  if (typeof payload.status_code === 'number' && payload.status_code !== 0) return unminted('failed')

  const data = objectOf(payload.data)
  const token = typeof data.token === 'string' ? data.token.trim() : ''
  // No token is no ticket. Sending half of one to the main process would open a socket the vendor
  // refuses, which looks like a broken live instead of a missing ticket.
  if (token === '') return unminted('failed')

  // The token's own `exp` is inside the opaque JWT and this module does not decode it: the lifetime
  // the deployment requested is the one it can schedule a reconnect against.
  return { state: 'minted', token, expiresAt: Date.now() + expireAfter * 1000 }
}
