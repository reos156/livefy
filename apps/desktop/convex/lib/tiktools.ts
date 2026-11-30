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
function username(handle: string): string {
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