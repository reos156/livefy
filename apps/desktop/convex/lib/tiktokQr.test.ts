// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  QR_TTL_MS,
  TIKTOK_API,
  TIKTOK_SCOPES,
  checkQrCode,
  exchangeCode,
  openSealedToken,
  readTikTokUser,
  refreshAccessToken,
  requestQrCode,
  sealRefreshToken,
} from './tiktokQr'
import type { TiktokCode, TiktokTransport } from './tiktokQr'

// Everything this module decides is measured through the transport it is given: no case here
// reaches the network, which is what makes every code below deterministic.
const KEY = 'client-key'
const SECRET = 'client-secret'
const TICKET = 'b'.repeat(32)
const QR_TOKEN = 'qr-token-93-characters-long-in-the-observed-response'
const SCAN_URL = `aweme://authorize?authType=1&client_key=${KEY}&client_ticket=tobefilled&scope=${TIKTOK_SCOPES}&token=${QR_TOKEN}`

type Reply = { status: number; body?: unknown } | { rejects: true }
type Request = { url: string; init: { method?: string; headers?: Record<string, string>; body?: string } }

function stub(...replies: Reply[]) {
  const requests: Request[] = []
  const transport: TiktokTransport = async (url, init) => {
    requests.push({ url, init })
    const reply = replies[requests.length - 1]
    if (reply === undefined) throw new Error(`unexpected request number ${requests.length}: ${url}`)
    if ('rejects' in reply) throw new Error('transport down')
    return {
      ok: reply.status >= 200 && reply.status < 300,
      status: reply.status,
      json: async () => reply.body ?? {},
    }
  }
  return { transport, requests }
}

// The form fields the caller posted, which is where the credentials have to live.
function formFields(request: Request): Record<string, string> {
  return Object.fromEntries(new URLSearchParams(request.init.body ?? ''))
}

const qrReply = (url = SCAN_URL, token = QR_TOKEN) => ({
  status: 200,
  body: { scan_qrcode_url: url, token },
})

const checked = (status: string, extra: Record<string, unknown> = {}) => ({
  status: 200,
  body: { status, ...extra },
})

const tokensReply = (overrides: Record<string, unknown> = {}) => ({
  status: 200,
  body: {
    access_token: 'access-1',
    expires_in: 86_400,
    refresh_token: 'refresh-1',
    refresh_expires_in: 31_536_000,
    open_id: 'open-1',
    scope: TIKTOK_SCOPES,
    token_type: 'Bearer',
    ...overrides,
  },
})

const userReply = (user: Record<string, unknown>, code = 'ok') => ({
  status: 200,
  body: { data: { user }, error: { code, message: '', log_id: 'log-1' } },
})

/**
 * A census of the closed set, checked by the compiler as well as by the test: adding a code to
 * `TiktokCode` fails `tsc -p convex` here until every code is listed, and the count below moves
 * with it. The screen translates codes, so nothing may appear without its sentence.
 */
const EVERY_CODE: Record<TiktokCode, true> = {
  'tiktok-not-configured': true,
  'tiktok-token-key-missing': true,
  'tiktok-qr-failed': true,
  'tiktok-qr-url-invalid': true,
  'tiktok-qr-expired': true,
  'tiktok-qr-used': true,
  'tiktok-check-failed': true,
  'tiktok-ticket-mismatch': true,
  'tiktok-code-missing': true,
  'tiktok-exchange-failed': true,
  'tiktok-scope-missing': true,
  'tiktok-token-invalid': true,
  'tiktok-access-revoked': true,
  'tiktok-unavailable': true,
}

describe('the closed set of failures', () => {
  it('has one code per cause and no code outside it', () => {
    expect(Object.keys(EVERY_CODE)).toHaveLength(14)
  })

  // The measured window, not a guess: created 20:48:09 and expired 20:51:12 against the sandbox.
  it('pins the measured 183-second life of a QR', () => {
    expect(QR_TTL_MS).toBe(183_000)
  })
})

describe('requestQrCode — the URL TikTok returns is ours only once the ticket is ours', () => {
  it('posts the client key and the two scopes, then substitutes the ticket it was given', async () => {
    const { transport, requests } = stub(qrReply())
    const outcome = await requestQrCode({ clientKey: KEY, ticket: TICKET, transport })

    if (!outcome.ok) throw new Error(`expected a QR, got ${outcome.code}`)
    expect(outcome.token).toBe(QR_TOKEN)
    expect(outcome.scanUrl).toBe(SCAN_URL.replace('tobefilled', TICKET))
    // The placeholder is what proves the exchange is ours; leaving it would make someone else's
    // ticket the one TikTok confirms.
    expect(outcome.scanUrl).not.toContain('tobefilled')

    expect(requests).toHaveLength(1)
    expect(requests[0].url).toBe(`${TIKTOK_API}/oauth/get_qrcode/`)
    expect(requests[0].init.method).toBe('POST')
    expect(requests[0].init.headers?.['Content-Type']).toBe('application/x-www-form-urlencoded')
    expect(formFields(requests[0])).toEqual({ client_key: KEY, scope: TIKTOK_SCOPES })
  })

  it('refuses a URL whose placeholder is gone, because no ticket of ours would be confirmed', async () => {
    const foreign = SCAN_URL.replace('tobefilled', 'someone-else-ticket')
    const without = `aweme://authorize?authType=1&client_key=${KEY}&scope=${TIKTOK_SCOPES}`

    for (const url of [foreign, without]) {
      const { transport } = stub(qrReply(url))
      expect(await requestQrCode({ clientKey: KEY, ticket: TICKET, transport })).toEqual({
        ok: false,
        code: 'tiktok-qr-url-invalid',
      })
    }
  })

  it('reports the refusal when the app is not allowed the scopes it asked for', async () => {
    const { transport } = stub({ status: 200, body: { error: 'invalid_scope' } })
    expect(await requestQrCode({ clientKey: KEY, ticket: TICKET, transport })).toEqual({
      ok: false,
      code: 'tiktok-qr-failed',
    })
  })

  it('reports the refusal when TikTok answers with an error status', async () => {
    const { transport } = stub({ status: 401, body: { error: 'invalid_client' } })
    expect(await requestQrCode({ clientKey: KEY, ticket: TICKET, transport })).toEqual({
      ok: false,
      code: 'tiktok-qr-failed',
    })
  })

  it('separates an outage from a refusal, and reports an answer with no token as a refusal', async () => {
    const down = stub({ rejects: true })
    expect(await requestQrCode({ clientKey: KEY, ticket: TICKET, transport: down.transport })).toEqual({
      ok: false,
      code: 'tiktok-unavailable',
    })

    const empty = stub({ status: 200, body: { scan_qrcode_url: SCAN_URL } })
    expect(await requestQrCode({ clientKey: KEY, ticket: TICKET, transport: empty.transport })).toEqual({
      ok: false,
      code: 'tiktok-qr-failed',
    })
  })

  it('refuses before asking when the deployment has no client key', async () => {
    const { transport, requests } = stub()
    expect(await requestQrCode({ clientKey: '  ', ticket: TICKET, transport })).toEqual({
      ok: false,
      code: 'tiktok-not-configured',
    })
    expect(requests).toHaveLength(0)
  })
})

describe('checkQrCode — the five states the QR can be in', () => {
  const check = (replies: Reply[]) => {
    const { transport, requests } = stub(...replies)
    return { result: checkQrCode({ clientKey: KEY, clientSecret: SECRET, token: QR_TOKEN, ticket: TICKET, transport }), requests }
  }

  it('polls with the client key, the secret and the QR token, never with the secret in a URL', async () => {
    const { result, requests } = check([checked('new')])
    expect(await result).toEqual({ ok: true, state: 'pending' })
    expect(requests[0].url).toBe(`${TIKTOK_API}/oauth/check_qrcode/`)
    expect(requests[0].url).not.toContain(SECRET)
    expect(formFields(requests[0])).toEqual({ client_key: KEY, client_secret: SECRET, token: QR_TOKEN })
  })

  it('maps new and scanned to the two states that are not finished yet', async () => {
    expect(await check([checked('new')]).result).toEqual({ ok: true, state: 'pending' })
    expect(await check([checked('scanned')]).result).toEqual({ ok: true, state: 'scanned' })
  })

  it('maps expired and utilised to the two states the owner restarts from', async () => {
    expect(await check([checked('expired')]).result).toEqual({ ok: true, state: 'expired' })
    // The docs write it `utilised`; the union names it `used`.
    expect(await check([checked('utilised')]).result).toEqual({ ok: true, state: 'used' })
  })

  it('takes the code from `code` when TikTok sends it there', async () => {
    const { result } = check([checked('confirmed', { code: 'auth-code-1', client_ticket: TICKET })])
    expect(await result).toEqual({ ok: true, state: 'confirmed', code: 'auth-code-1' })
  })

  it('takes the code out of `redirect_uri` when that is where TikTok sent it', async () => {
    const { result } = check([checked('confirmed', {
      client_ticket: TICKET,
      redirect_uri: 'livefy://renderer/oauth?code=auth-code-2&state=x',
    })])
    expect(await result).toEqual({ ok: true, state: 'confirmed', code: 'auth-code-2' })
  })

  it('refuses a confirmation whose ticket is not the one it generated', async () => {
    const { result, requests } = check([checked('confirmed', { code: 'auth-code-1', client_ticket: 'someone-else' })])
    expect(await result).toEqual({ ok: false, code: 'tiktok-ticket-mismatch' })
    // The refusal happens before any token exchange: the transport was asked exactly once.
    expect(requests).toHaveLength(1)
  })

  it('refuses a confirmation with no ticket at all: equality, not presence, is the check', async () => {
    const { result } = check([checked('confirmed', { code: 'auth-code-1' })])
    expect(await result).toEqual({ ok: false, code: 'tiktok-ticket-mismatch' })
  })

  it('reports a confirmation that carries no code in either place', async () => {
    const { result } = check([checked('confirmed', { client_ticket: TICKET })])
    expect(await result).toEqual({ ok: false, code: 'tiktok-code-missing' })
  })

  it('reports a check that could not answer, keeping that apart from an outage', async () => {
    const error = check([{ status: 200, body: { error: 'server_error' } }])
    expect(await error.result).toEqual({ ok: false, code: 'tiktok-check-failed' })

    const unknown = check([checked('walking')])
    expect(await unknown.result).toEqual({ ok: false, code: 'tiktok-check-failed' })

    const down = check([{ rejects: true }])
    expect(await down.result).toEqual({ ok: false, code: 'tiktok-unavailable' })
  })

  it('refuses before asking when either credential is missing', async () => {
    const { transport, requests } = stub()
    expect(await checkQrCode({ clientKey: KEY, clientSecret: ' ', token: QR_TOKEN, ticket: TICKET, transport })).toEqual({
      ok: false,
      code: 'tiktok-not-configured',
    })
    expect(requests).toHaveLength(0)
  })
})

describe('exchangeCode — one authorization code, two shapes TikTok accepts', () => {
  // `null` is the way to say "this deployment configured no redirect": passing `undefined`
  // would trigger the default parameter below and quietly configure one.
  const exchange = (replies: Reply[], configuredRedirect: string | null = 'livefy://renderer/oauth') => {
    const { transport, requests } = stub(...replies)
    const redirectUri = configuredRedirect ?? undefined
    return { result: exchangeCode({ clientKey: KEY, clientSecret: SECRET, code: 'auth-code-1', redirectUri, transport }), requests }
  }

  it('returns the tokens and the expiry TikTok reports, asking without a redirect first', async () => {
    const { result, requests } = exchange([tokensReply()])
    expect(await result).toEqual({
      ok: true,
      accessToken: 'access-1',
      refreshToken: 'refresh-1',
      expiresIn: 86_400,
      refreshExpiresIn: 31_536_000,
      openId: 'open-1',
      scope: TIKTOK_SCOPES,
    })
    expect(formFields(requests[0])).toEqual({
      client_key: KEY,
      client_secret: SECRET,
      code: 'auth-code-1',
      grant_type: 'authorization_code',
    })
  })

  it('retries once with the configured redirect only when TikTok names the redirect', async () => {
    const { result, requests } = exchange([
      { status: 400, body: { error: 'invalid_request', error_description: 'redirect_uri is missing' } },
      tokensReply(),
    ])
    expect((await result).ok).toBe(true)
    expect(requests).toHaveLength(2)
    expect(formFields(requests[0])).not.toHaveProperty('redirect_uri')
    expect(formFields(requests[1])).toMatchObject({
      grant_type: 'authorization_code',
      redirect_uri: 'livefy://renderer/oauth',
    })
  })

  it('does not retry when the rejection says nothing about a redirect', async () => {
    const { result, requests } = exchange([{ status: 400, body: { error: 'invalid_grant' } }])
    expect(await result).toEqual({ ok: false, code: 'tiktok-exchange-failed' })
    expect(requests).toHaveLength(1)
  })

  it('retries exactly once: a second redirect complaint is reported, not retried again', async () => {
    const rejected = { status: 400, body: { error: 'invalid_request', error_description: 'redirect_uri mismatch' } }
    const { result, requests } = exchange([rejected, rejected, tokensReply()])
    expect(await result).toEqual({ ok: false, code: 'tiktok-exchange-failed' })
    expect(requests).toHaveLength(2)
  })

  it('reports the deployment gap when the retry is needed and no redirect is configured', async () => {
    const { result, requests } = exchange(
      [{ status: 400, body: { error: 'invalid_request', error_description: 'redirect_uri is required' } }],
      null,
    )
    expect(await result).toEqual({ ok: false, code: 'tiktok-not-configured' })
    expect(requests).toHaveLength(1)
  })

  it('refuses an answer without a token instead of storing half a token set', async () => {
    const { result } = exchange([tokensReply({ access_token: undefined })])
    expect(await result).toEqual({ ok: false, code: 'tiktok-exchange-failed' })
  })

  it('reports an outage when the transport rejects', async () => {
    const { result } = exchange([{ rejects: true }])
    expect(await result).toEqual({ ok: false, code: 'tiktok-unavailable' })
  })
})

describe('refreshAccessToken — the refresh token rotates and the old one dies', () => {
  const refresh = (replies: Reply[]) => {
    const { transport, requests } = stub(...replies)
    return { result: refreshAccessToken({ clientKey: KEY, clientSecret: SECRET, refreshToken: 'refresh-1', transport }), requests }
  }

  it('sends grant_type=refresh_token and returns the rotated pair, never the old one', async () => {
    const { result, requests } = refresh([tokensReply({ access_token: 'access-2', refresh_token: 'refresh-2' })])
    expect(await result).toEqual({
      ok: true,
      accessToken: 'access-2',
      refreshToken: 'refresh-2',
      expiresIn: 86_400,
      refreshExpiresIn: 31_536_000,
    })
    const outcome = await result
    if (!outcome.ok) throw new Error(`expected fresh tokens, got ${outcome.code}`)
    // Rotation: the pair the caller must persist is the new one, and the old one is gone.
    expect(outcome.refreshToken).toBe('refresh-2')
    expect(outcome.refreshToken).not.toBe('refresh-1')
    expect(formFields(requests[0])).toEqual({
      client_key: KEY,
      client_secret: SECRET,
      grant_type: 'refresh_token',
      refresh_token: 'refresh-1',
    })
  })

  it('reports a revoked authorization when TikTok refuses the refresh token', async () => {
    const { result } = refresh([{ status: 400, body: { error: 'invalid_grant', error_description: 'expired' } }])
    expect(await result).toEqual({ ok: false, code: 'tiktok-access-revoked' })
  })

  it('reports an outage, not a revocation, when TikTok itself is failing', async () => {
    const { result } = refresh([{ status: 503, body: { error: 'internal_error' } }])
    expect(await result).toEqual({ ok: false, code: 'tiktok-unavailable' })

    const down = refresh([{ rejects: true }])
    expect(await down.result).toEqual({ ok: false, code: 'tiktok-unavailable' })
  })

  it('refuses a rotation that came back without a new refresh token', async () => {
    const { result } = refresh([tokensReply({ refresh_token: undefined })])
    expect(await result).toEqual({ ok: false, code: 'tiktok-exchange-failed' })
  })

  it('reports a revoked authorization when there is no refresh token to send', async () => {
    const { transport, requests } = stub()
    expect(await refreshAccessToken({ clientKey: KEY, clientSecret: SECRET, refreshToken: '', transport })).toEqual({
      ok: false,
      code: 'tiktok-access-revoked',
    })
    expect(requests).toHaveLength(0)
  })
})

describe('readTikTokUser — the handle, and the scope that returns it', () => {
  const read = (replies: Reply[], accessToken = 'access-1') => {
    const { transport, requests } = stub(...replies)
    return { result: readTikTokUser({ accessToken, transport }), requests }
  }

  it('asks for the three fields with the access token in the header', async () => {
    const { result, requests } = read([userReply({ open_id: 'open-1', username: 'balespi.import1', display_name: 'Balespi Import' })])
    expect(await result).toEqual({
      ok: true,
      handle: 'balespi.import1',
      openId: 'open-1',
      displayName: 'Balespi Import',
    })
    expect(requests[0].url).toBe(`${TIKTOK_API}/user/info/?fields=open_id,username,display_name`)
    expect(requests[0].init.headers?.Authorization).toBe('Bearer access-1')
  })

  it('treats either scope refusal as the missing profile scope', async () => {
    for (const code of ['scope_not_authorized', 'scope_permission_missed']) {
      const { result } = read([userReply({ open_id: 'open-1' }, code)])
      expect(await result).toEqual({ ok: false, code: 'tiktok-scope-missing' })
    }
  })

  it('reports the missing scope when TikTok says ok but returns no handle', async () => {
    // `user.info.basic` is granted and `user.info.profile` is not: the call succeeds and the
    // handle is simply absent. Silence there would look like a verified shop.
    const { result } = read([userReply({ open_id: 'open-1', display_name: 'Balespi Import' })])
    expect(await result).toEqual({ ok: false, code: 'tiktok-scope-missing' })
  })

  it('keeps an invalid access token apart from the scope and from an outage', async () => {
    const invalid = read([userReply({}, 'access_token_invalid')])
    expect(await invalid.result).toEqual({ ok: false, code: 'tiktok-token-invalid' })

    const unauthorized = read([{ status: 401, body: {} }])
    expect(await unauthorized.result).toEqual({ ok: false, code: 'tiktok-token-invalid' })

    const outage = read([{ status: 500, body: {} }])
    expect(await outage.result).toEqual({ ok: false, code: 'tiktok-unavailable' })

    const down = read([{ rejects: true }])
    expect(await down.result).toEqual({ ok: false, code: 'tiktok-unavailable' })
  })

  it('falls back to the handle when TikTok sends no display name', async () => {
    const missing = read([userReply({ open_id: 'open-1', username: 'balespi.import1' })])
    expect(await missing.result).toEqual({
      ok: true,
      handle: 'balespi.import1',
      openId: 'open-1',
      displayName: 'balespi.import1',
    })

    const blank = read([userReply({ open_id: 'open-1', username: 'balespi.import1', display_name: '   ' })])
    expect(await blank.result).toMatchObject({ ok: true, displayName: 'balespi.import1' })
  })

  it('refuses to read with no token at all', async () => {
    const { transport, requests } = stub()
    expect(await readTikTokUser({ accessToken: '', transport })).toEqual({ ok: false, code: 'tiktok-token-invalid' })
    expect(requests).toHaveLength(0)
  })
})

describe('sealRefreshToken — the refresh token is never written as it arrived', () => {
  const BINDING = 'shop-a:open-1'
  const KEY_MATERIAL = 'a-development-key-material-of-any-length'

  // The envelope is what a later reader has to be able to open, so the test opens it with Web
  // Crypto directly instead of trusting a shape: `v1.<iv>.<ciphertext>`, SHA-256 of the
  // configured key as the AES-GCM key.
  async function open(sealed: string, binding = BINDING, key = KEY_MATERIAL): Promise<string> {
    const [version, iv, ciphertext] = sealed.split('.')
    expect(version).toBe('v1')
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key))
    const aes = await crypto.subtle.importKey('raw', digest, 'AES-GCM', false, ['decrypt'])
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', additionalData: new TextEncoder().encode(binding), iv: Uint8Array.from(atob(iv), char => char.charCodeAt(0)) },
      aes,
      Uint8Array.from(atob(ciphertext), char => char.charCodeAt(0)),
    )
    return new TextDecoder().decode(plain)
  }

  it('seals with AES-GCM and hands back something that opens with the same key', async () => {
    const outcome = await sealRefreshToken({ key: KEY_MATERIAL, plaintext: 'refresh-1', binding: BINDING })
    if (!outcome.ok) throw new Error(`expected a sealed token, got ${outcome.code}`)
    expect(outcome.sealed).not.toContain('refresh-1')
    expect(outcome.sealed.startsWith('v1.')).toBe(true)
    expect(await open(outcome.sealed)).toBe('refresh-1')
  })

  // A sealed credential belongs to the shop it was sealed for: copying the envelope into another
  // shop's row must not hand that shop working access.
  it('binds the envelope to its shop, so it does not open under another one', async () => {
    const outcome = await sealRefreshToken({ key: KEY_MATERIAL, plaintext: 'refresh-1', binding: BINDING })
    if (!outcome.ok) throw new Error(`expected a sealed token, got ${outcome.code}`)

    expect(await open(outcome.sealed, BINDING)).toBe('refresh-1')
    await expect(open(outcome.sealed, 'shop-b:open-2')).rejects.toThrow()
  })

  it('uses a fresh IV per seal, so the same token never produces the same ciphertext', async () => {
    const first = await sealRefreshToken({ key: KEY_MATERIAL, plaintext: 'refresh-1', binding: BINDING })
    const second = await sealRefreshToken({ key: KEY_MATERIAL, plaintext: 'refresh-1', binding: BINDING })
    if (!first.ok || !second.ok) throw new Error('expected two sealed tokens')
    expect(first.sealed).not.toBe(second.sealed)
    expect(await open(second.sealed)).toBe('refresh-1')
  })

  it('refuses to seal without a key rather than writing the token as it arrived', async () => {
    for (const key of [undefined, '', '   ']) {
      expect(await sealRefreshToken({ key, plaintext: 'refresh-1', binding: BINDING })).toEqual({
        ok: false,
        code: 'tiktok-token-key-missing',
      })
    }
  })
})

describe('openSealedToken — the counterpart of the seal', () => {
  const BINDING = 'shop-a:open-1'
  const KEY_MATERIAL = 'a-development-key-material-of-any-length'
  const OTHER_KEY = 'another-key-material-of-any-length'

  async function sealed(binding = BINDING, plaintext = 'refresh-1', key = KEY_MATERIAL): Promise<string> {
    const outcome = await sealRefreshToken({ key, plaintext, binding })
    if (!outcome.ok) throw new Error(`expected a sealed token, got ${outcome.code}`)
    return outcome.sealed
  }

  it('opens what the seal produced, so a stored token has a reader', async () => {
    const envelope = await sealed()
    expect(await openSealedToken({ key: KEY_MATERIAL, sealed: envelope, binding: BINDING })).toEqual({
      ok: true,
      plaintext: 'refresh-1',
    })
  })

  // The envelope carries the shop and its `open_id` as authenticated data, so a row copied into
  // another shop does not hand that shop working access.
  it('refuses an envelope moved to another binding instead of throwing', async () => {
    const envelope = await sealed()
    expect(await openSealedToken({ key: KEY_MATERIAL, sealed: envelope, binding: 'shop-b:open-2' })).toEqual({
      ok: false,
      code: 'tiktok-token-invalid',
    })
  })

  it('refuses an envelope under another key instead of throwing', async () => {
    const envelope = await sealed()
    expect(await openSealedToken({ key: OTHER_KEY, sealed: envelope, binding: BINDING })).toEqual({
      ok: false,
      code: 'tiktok-token-invalid',
    })
  })

  // Every one of these would throw somewhere inside `atob`/`subtle`; the reader answers all of
  // them with the same closed failure, so a damaged row is a code and never an exception.
  it('refuses a malformed envelope instead of throwing', async () => {
    for (const envelope of ['', 'v1', 'v1.', 'v1.aXY=', 'v1.aXY=.', 'not-an-envelope', 'v2.aXY=.Y2lwaGVy', 'v1.!!!.!!!', 'v1.aXY=.!!']) {
      expect(await openSealedToken({ key: KEY_MATERIAL, sealed: envelope, binding: BINDING })).toEqual({
        ok: false,
        code: 'tiktok-token-invalid',
      })
    }
  })

  it('refuses to open without a key, because there is nothing to open with', async () => {
    const envelope = await sealed()
    for (const key of [undefined, '', '   ']) {
      expect(await openSealedToken({ key, sealed: envelope, binding: BINDING })).toEqual({
        ok: false,
        code: 'tiktok-token-key-missing',
      })
    }
  })

  // A runtime without Web Crypto cannot open anything, and that is not the token's fault: it is
  // the one failure here that must not flag a shop for reconnection.
  it('reports a missing crypto runtime as a deployment gap, not as a bad credential', async () => {
    const envelope = await sealed()
    vi.stubGlobal('crypto', {})
    try {
      expect(await openSealedToken({ key: KEY_MATERIAL, sealed: envelope, binding: BINDING })).toEqual({
        ok: false,
        code: 'tiktok-not-configured',
      })
    } finally {
      vi.unstubAllGlobals()
    }
  })
})