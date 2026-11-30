// Pure half of the H2 channel verification (issue #49): the TikTok login-kit QR flow. It
// decides everything about one attempt and performs no Convex, database or environment work,
// so every failure it can produce is covered by a deterministic test with a stubbed transport.
//
// The chain is the one registered in `odd/tasks/live-channel-binding.md` (L33/L34): we ask
// TikTok for a QR, TikTok returns a URL that authorises this app on the owner's phone, the
// owner confirms there, and the code TikTok hands back is exchanged for the account's tokens.
// TikTok owns the account and the handle (S9); the declared channel is only what we compare it
// against.
//
// The values below are measured, not guessed: the sandbox answered `expired` 183 seconds after
// creating the QR, and `client_ticket=tobefilled` is the placeholder the returned scan URL
// carries for us to replace with a ticket of our own.

export const TIKTOK_API = 'https://open.tiktokapis.com/v2'
// `user.info.basic` returns the open_id and the display name; `user.info.profile` is the one
// that returns the handle. Asking for both is what makes S10 explicit: without the second scope
// the call succeeds and the handle is simply absent, which is a missing permission and not an
// account with no username.
export const TIKTOK_SCOPES = 'user.info.basic,user.info.profile'
/** The measured life of a QR: created 20:48:09, `expired` at 20:51:12 against the sandbox. */
export const QR_TTL_MS = 183_000

const USER_FIELDS = 'open_id,username,display_name'
const FORM_CONTENT_TYPE = 'application/x-www-form-urlencoded'
// The ticket placeholder TikTok returns in `scan_qrcode_url`. Leaving it in place would make
// somebody else's ticket the one TikTok confirms against our token.
const TICKET_PLACEHOLDER = 'client_ticket=tobefilled'
const SEAL_VERSION = 'v1'
const IV_BYTES = 12

/**
 * The closed set of failures this feature can tell the screen, one code per cause. The screen
 * owns the operator-facing copy, as it does for `shops`. `tiktok-qr-expired` and
 * `tiktok-qr-used` name the two states that end an attempt: `checkQrCode` reports the state and
 * the action turns it into the code the screen translates.
 */
export type TiktokCode =
  | 'tiktok-not-configured'
  | 'tiktok-token-key-missing'
  | 'tiktok-qr-failed'
  | 'tiktok-qr-url-invalid'
  | 'tiktok-qr-expired'
  | 'tiktok-qr-used'
  | 'tiktok-check-failed'
  | 'tiktok-ticket-mismatch'
  | 'tiktok-code-missing'
  | 'tiktok-exchange-failed'
  | 'tiktok-scope-missing'
  | 'tiktok-token-invalid'
  | 'tiktok-access-revoked'
  | 'tiktok-unavailable'

export type TiktokFailure = { ok: false; code: TiktokCode }

/**
 * Everything this module touches outside its arguments goes through here, which is what makes
 * every case deterministic: a test hands in a queue of replies, a deployment hands in `fetch`.
 */
export type TiktokTransport = (
  url: string,
  init: { method?: string; headers?: Record<string, string>; body?: string },
) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>

export type QrRequest = { ok: true; token: string; scanUrl: string } | TiktokFailure

/** `new` and `scanned` are the two states that are not finished yet; `expired` and `used` end
 * the attempt, and `confirmed` carries the code the exchange needs. */
export type QrCheck =
  | { ok: true; state: 'pending' }
  | { ok: true; state: 'scanned' }
  | { ok: true; state: 'expired' }
  | { ok: true; state: 'used' }
  | { ok: true; state: 'confirmed'; code: string }
  | TiktokFailure

export type TiktokTokens = {
  ok: true
  accessToken: string
  refreshToken: string
  expiresIn: number
  refreshExpiresIn: number
  openId: string
  scope: string
}

export type RotatedTokens = {
  ok: true
  accessToken: string
  refreshToken: string
  expiresIn: number
  refreshExpiresIn: number
}

export type TiktokUser = { ok: true; handle: string; openId: string; displayName: string }

export type SealedToken = { ok: true; sealed: string }

type Json = Record<string, unknown>

type FormReply =
  | { down: true }
  | { down: false; ok: boolean; status: number; payload: Json }

function objectOf(value: unknown): Json {
  return typeof value === 'object' && value !== null ? (value as Json) : {}
}

// A non-empty, trimmed string or nothing: an empty string from TikTok is silence, not a value.
function text(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length === 0 ? null : trimmed
}

function configured(value: string | undefined): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function seconds(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

async function bodyOf(response: { json(): Promise<unknown> }): Promise<Json> {
  try {
    return objectOf(await response.json())
  } catch {
    return {}
  }
}

/**
 * TikTok answers errors in two shapes: `{ error: 'invalid_scope' }` on the QR endpoints and
 * `{ error: { code, message, log_id } }` on the resource endpoints. Reading both here keeps
 * every caller from deciding which one it got.
 */
function errorCode(payload: Json): string {
  const direct = text(payload.error)
  if (direct !== null) return direct
  return text(objectOf(payload.error).code) ?? ''
}

function rejectionText(payload: Json): string {
  return [text(payload.error), text(payload.error_description), text(payload.message)]
    .filter((part): part is string => part !== null)
    .join(' ')
}

async function postForm(
  transport: TiktokTransport,
  path: string,
  fields: Record<string, string>,
): Promise<FormReply> {
  let response: { ok: boolean; status: number; json: () => Promise<unknown> }
  try {
    response = await transport(`${TIKTOK_API}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': FORM_CONTENT_TYPE },
      body: new URLSearchParams(fields).toString(),
    })
  } catch {
    // A rejected transport is an outage, never a decision by TikTok.
    return { down: true }
  }
  return { down: false, ok: response.ok, status: response.status, payload: await bodyOf(response) }
}

/**
 * Asks TikTok for a QR and returns the URL the owner scans with the ticket that proves the
 * confirmation is ours. `ticket` is generated by the caller and kept for the whole exchange.
 */
export async function requestQrCode(args: {
  clientKey: string | undefined
  ticket: string
  transport: TiktokTransport
}): Promise<QrRequest> {
  const { clientKey, ticket, transport } = args
  if (!configured(clientKey)) return { ok: false, code: 'tiktok-not-configured' }

  const reply = await postForm(transport, '/oauth/get_qrcode/', {
    client_key: clientKey.trim(),
    scope: TIKTOK_SCOPES,
  })
  if (reply.down) return { ok: false, code: 'tiktok-unavailable' }
  // A missing app scope answers `invalid_scope` with status 200, so the code is what separates
  // a refused app from a broken request; both are the same refusal for the operator.
  if (!reply.ok || errorCode(reply.payload) !== '') return { ok: false, code: 'tiktok-qr-failed' }

  const token = text(reply.payload.token)
  const url = text(reply.payload.scan_qrcode_url)
  // No token means nothing to poll; no URL means nothing to scan. Both are refusals, and the
  // second one is named apart because it is a shape we cannot use.
  if (token === null) return { ok: false, code: 'tiktok-qr-failed' }
  if (url === null) return { ok: false, code: 'tiktok-qr-url-invalid' }
  if (!url.includes(TICKET_PLACEHOLDER)) return { ok: false, code: 'tiktok-qr-url-invalid' }

  return {
    ok: true,
    token,
    scanUrl: url.replace(TICKET_PLACEHOLDER, `client_ticket=${encodeURIComponent(ticket)}`),
  }
}

function codeFromRedirect(redirectUri: unknown): string | null {
  const raw = text(redirectUri)
  if (raw === null) return null
  try {
    return text(new URL(raw).searchParams.get('code'))
  } catch {
    return null
  }
}

/**
 * Polls the QR. The ticket equality is what makes a `confirmed` answer ours: TikTok sends back
 * the ticket we put in the scan URL, and a different one means this confirmation belongs to a
 * QR nobody here generated.
 */
export async function checkQrCode(args: {
  clientKey: string | undefined
  clientSecret: string | undefined
  token: string
  ticket: string
  transport: TiktokTransport
}): Promise<QrCheck> {
  const { clientKey, clientSecret, token, ticket, transport } = args
  if (!configured(clientKey) || !configured(clientSecret)) {
    return { ok: false, code: 'tiktok-not-configured' }
  }

  const reply = await postForm(transport, '/oauth/check_qrcode/', {
    client_key: clientKey.trim(),
    // The secret never travels in a URL: TikTok reads it from the form body.
    client_secret: clientSecret.trim(),
    token,
  })
  if (reply.down) return { ok: false, code: 'tiktok-unavailable' }

  const payload = reply.payload
  // `server_error` arrives within seconds of creating the QR and is transient, so it is
  // reported as a check that could not answer: the caller retries the same QR instead of
  // throwing the attempt away.
  if (!reply.ok || errorCode(payload) !== '') return { ok: false, code: 'tiktok-check-failed' }

  switch (text(payload.status)) {
    case 'new':
      return { ok: true, state: 'pending' }
    case 'scanned':
      return { ok: true, state: 'scanned' }
    case 'expired':
      return { ok: true, state: 'expired' }
    // The docs spell it `utilised`; ours has always called the state `used`.
    case 'utilised':
    case 'used':
      return { ok: true, state: 'used' }
    case 'confirmed': {
      // Equality, not presence: a confirmation with no ticket is not ours either.
      if (text(payload.client_ticket) !== ticket) return { ok: false, code: 'tiktok-ticket-mismatch' }
      // TikTok may send the code directly or inside the redirect it would have used.
      const code = text(payload.code) ?? codeFromRedirect(payload.redirect_uri)
      if (code === null) return { ok: false, code: 'tiktok-code-missing' }
      return { ok: true, state: 'confirmed', code }
    }
    default:
      // A status we do not know is an answer we cannot act on, not a confirmation.
      return { ok: false, code: 'tiktok-check-failed' }
  }
}

type TokenReply =
  | { kind: 'ok'; payload: Json }
  | { kind: 'down' }
  | { kind: 'rejected'; status: number; namesRedirect: boolean }

async function requestTokens(
  transport: TiktokTransport,
  fields: Record<string, string>,
): Promise<TokenReply> {
  const reply = await postForm(transport, '/oauth/token/', fields)
  if (reply.down) return { kind: 'down' }
  const error = rejectionText(reply.payload)
  if (reply.ok && (error === '' || error === 'ok')) return { kind: 'ok', payload: reply.payload }
  return { kind: 'rejected', status: reply.status, namesRedirect: /redirect/i.test(error) }
}

/**
 * Exchanges the confirmed code for the account's tokens. TikTok may require the `redirect_uri`
 * the app declares, so the first attempt leaves it out and the second — exactly one — carries
 * it, but only when the rejection actually names a redirect.
 */
export async function exchangeCode(args: {
  clientKey: string | undefined
  clientSecret: string | undefined
  code: string
  redirectUri?: string | undefined
  transport: TiktokTransport
}): Promise<TiktokTokens | TiktokFailure> {
  const { clientKey, clientSecret, code, redirectUri, transport } = args
  if (!configured(clientKey) || !configured(clientSecret)) {
    return { ok: false, code: 'tiktok-not-configured' }
  }
  if (!configured(code)) return { ok: false, code: 'tiktok-exchange-failed' }

  const fields = {
    client_key: clientKey.trim(),
    client_secret: clientSecret.trim(),
    code: code.trim(),
    grant_type: 'authorization_code',
  }

  const first = await requestTokens(transport, fields)
  if (first.kind === 'down') return { ok: false, code: 'tiktok-unavailable' }
  if (first.kind === 'ok') return tokensOf(first.payload)

  if (!first.namesRedirect) return { ok: false, code: 'tiktok-exchange-failed' }
  // TikTok wants a redirect we were never configured with: that is a deployment gap and it is
  // named as one instead of looking like a rejected code.
  if (!configured(redirectUri)) return { ok: false, code: 'tiktok-not-configured' }

  const second = await requestTokens(transport, { ...fields, redirect_uri: redirectUri.trim() })
  if (second.kind === 'down') return { ok: false, code: 'tiktok-unavailable' }
  if (second.kind === 'ok') return tokensOf(second.payload)
  return { ok: false, code: 'tiktok-exchange-failed' }
}

function tokensOf(payload: Json): TiktokTokens | TiktokFailure {
  const accessToken = text(payload.access_token)
  const refreshToken = text(payload.refresh_token)
  const openId = text(payload.open_id)
  // Half a token set is not a token set: storing one without the other would leave the shop
  // with an account we can never read again.
  if (accessToken === null || refreshToken === null || openId === null) {
    return { ok: false, code: 'tiktok-exchange-failed' }
  }
  return {
    ok: true,
    accessToken,
    refreshToken,
    expiresIn: seconds(payload.expires_in),
    refreshExpiresIn: seconds(payload.refresh_expires_in),
    openId,
    scope: text(payload.scope) ?? '',
  }
}

/**
 * Refreshes an expired access token. TikTok rotates the refresh token on every use and the
 * previous one dies, so the caller must persist the pair this returns — `refreshToken` here is
 * the new one, never the one that was sent.
 */
export async function refreshAccessToken(args: {
  clientKey: string | undefined
  clientSecret: string | undefined
  refreshToken: string
  transport: TiktokTransport
}): Promise<RotatedTokens | TiktokFailure> {
  const { clientKey, clientSecret, refreshToken, transport } = args
  if (!configured(clientKey) || !configured(clientSecret)) {
    return { ok: false, code: 'tiktok-not-configured' }
  }
  // Nothing to rotate: the owner revoked the access or it was never stored.
  if (!configured(refreshToken)) return { ok: false, code: 'tiktok-access-revoked' }

  const reply = await requestTokens(transport, {
    client_key: clientKey.trim(),
    client_secret: clientSecret.trim(),
    grant_type: 'refresh_token',
    refresh_token: refreshToken.trim(),
  })
  if (reply.kind === 'down') return { ok: false, code: 'tiktok-unavailable' }
  if (reply.kind === 'rejected') {
    // A 5xx is TikTok failing to answer; a refusal of the token itself is the revocation.
    return { ok: false, code: reply.status >= 500 ? 'tiktok-unavailable' : 'tiktok-access-revoked' }
  }

  const accessToken = text(reply.payload.access_token)
  const rotated = text(reply.payload.refresh_token)
  if (accessToken === null || rotated === null) return { ok: false, code: 'tiktok-exchange-failed' }
  return {
    ok: true,
    accessToken,
    refreshToken: rotated,
    expiresIn: seconds(reply.payload.expires_in),
    refreshExpiresIn: seconds(reply.payload.refresh_expires_in),
  }
}

/**
 * Reads the account behind an access token. The handle is TikTok's, never a value the caller
 * supplied (S9), and the missing `user.info.profile` scope shows up here as an absent username
 * rather than as an error code — which is why silence about it is what S10 forbids.
 */
export async function readTikTokUser(args: {
  accessToken: string | undefined
  transport: TiktokTransport
}): Promise<TiktokUser | TiktokFailure> {
  const { accessToken, transport } = args
  if (!configured(accessToken)) return { ok: false, code: 'tiktok-token-invalid' }

  let response: { ok: boolean; status: number; json: () => Promise<unknown> }
  try {
    response = await transport(`${TIKTOK_API}/user/info/?fields=${USER_FIELDS}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${accessToken.trim()}` },
    })
  } catch {
    return { ok: false, code: 'tiktok-unavailable' }
  }

  const payload = await bodyOf(response)
  if (!response.ok) {
    const unauthorized = response.status === 401 || response.status === 403
    return { ok: false, code: unauthorized ? 'tiktok-token-invalid' : 'tiktok-unavailable' }
  }

  const error = errorCode(payload)
  if (error !== '' && error !== 'ok') {
    if (error.includes('scope')) return { ok: false, code: 'tiktok-scope-missing' }
    if (error.includes('access_token')) return { ok: false, code: 'tiktok-token-invalid' }
    return { ok: false, code: 'tiktok-unavailable' }
  }

  const user = objectOf(objectOf(payload.data).user)
  const handle = text(user.username)
  // `user.info.basic` is granted and `user.info.profile` is not: the call succeeds and the
  // handle is simply absent. Answering anything else here would look like a verified shop.
  if (handle === null) return { ok: false, code: 'tiktok-scope-missing' }
  const openId = text(user.open_id)
  // Without the anchor there is nothing stable to store next to the handle (S11), so this is
  // an answer we cannot use rather than an account.
  if (openId === null) return { ok: false, code: 'tiktok-unavailable' }

  // The name is not guaranteed. The screen paints the account as an identity, so a missing or
  // blank name falls back to the handle instead of leaving an empty label.
  return { ok: true, handle, openId, displayName: text(user.display_name) ?? handle }
}

function base64(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

// A base64 field of an envelope, or nothing. `atob` throws on anything that is not base64, and a
// damaged row is an answer this module reports instead of an exception it lets out. The buffer is
// spelled out because Web Crypto takes an `ArrayBuffer`-backed view, not one over shared memory.
function bytesOf(value: string): Uint8Array<ArrayBuffer> | null {
  try {
    const binary = atob(value)
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
    return bytes
  } catch {
    return null
  }
}

/**
 * Seals the refresh token so the database never holds it as it arrived. The envelope is
 * `v1.<iv>.<ciphertext>`, AES-GCM with the SHA-256 of `TIKTOK_TOKEN_KEY` as the key and a fresh
 * IV per seal; a reader needs the same key material to open it.
 */
export async function sealRefreshToken(args: {
  key: string | undefined
  plaintext: string
  /** The shop the token belongs to, with its TikTok account id: the envelope cannot be moved. */
  binding: string
}): Promise<SealedToken | TiktokFailure> {
  const { key, plaintext, binding } = args
  // Without the key there is no way to seal, and writing the token as it arrived is exactly
  // what this function exists to prevent.
  if (!configured(key)) return { ok: false, code: 'tiktok-token-key-missing' }

  try {
    const material = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key.trim()))
    const aes = await crypto.subtle.importKey('raw', material, 'AES-GCM', false, ['encrypt'])
    const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES))
    const ciphertext = await crypto.subtle.encrypt(
      // The binding travels as authenticated data, so an envelope copied into another shop's row
      // does not open: a sealed credential belongs to the shop it was sealed for.
      { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(binding) },
      aes,
      new TextEncoder().encode(plaintext),
    )
    return { ok: true, sealed: `${SEAL_VERSION}.${base64(iv)}.${base64(new Uint8Array(ciphertext))}` }
  } catch {
    // A runtime without Web Crypto cannot seal, so it cannot store a token either: that is a
    // deployment gap, not a token problem.
    return { ok: false, code: 'tiktok-not-configured' }
  }
}

/**
 * Opens what `sealRefreshToken` produced, and nothing else: the counterpart that gives the stored
 * envelope a reader. `binding` is the same `${shopId}:${openId}` the seal authenticated, so an
 * envelope copied into another shop's row does not open here — the token is the shop's, not the
 * database's.
 *
 * Nothing this function can meet throws at the caller. A wrong binding, a wrong key and a damaged
 * envelope are one closed refusal (`tiktok-token-invalid`), because AES-GCM cannot tell them
 * apart and guessing would be worse than saying the credential is unusable; a missing key is its
 * own code, because that one is the deployment's and not the token's.
 */
export async function openSealedToken(args: {
  key: string | undefined
  sealed: string
  binding: string
}): Promise<{ ok: true; plaintext: string } | TiktokFailure> {
  const { key, sealed, binding } = args
  if (!configured(key)) return { ok: false, code: 'tiktok-token-key-missing' }

  const parts = sealed.split('.')
  if (parts.length !== 3 || parts[0] !== SEAL_VERSION) return { ok: false, code: 'tiktok-token-invalid' }
  const iv = bytesOf(parts[1])
  const ciphertext = bytesOf(parts[2])
  if (iv === null || ciphertext === null || iv.length !== IV_BYTES || ciphertext.length === 0) {
    return { ok: false, code: 'tiktok-token-invalid' }
  }
  // A runtime without Web Crypto cannot open anything, and that is the deployment's gap: reporting
  // it as an unusable credential would flag the shop for reconnection over it.
  if (typeof crypto === 'undefined' || crypto.subtle === undefined) {
    return { ok: false, code: 'tiktok-not-configured' }
  }

  try {
    const material = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key.trim()))
    const aes = await crypto.subtle.importKey('raw', material, 'AES-GCM', false, ['decrypt'])
    const plaintext = new TextDecoder().decode(
      await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(binding) },
        aes,
        ciphertext,
      ),
    )
    // An envelope that opens to nothing is not a token: reporting it as one would hand the next
    // step an empty string to refresh with.
    if (plaintext.trim().length === 0) return { ok: false, code: 'tiktok-token-invalid' }
    return { ok: true, plaintext }
  } catch {
    return { ok: false, code: 'tiktok-token-invalid' }
  }
}