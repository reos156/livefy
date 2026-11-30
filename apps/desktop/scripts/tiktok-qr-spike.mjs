#!/usr/bin/env node
/**
 * Spike: proves TikTok's Login Kit QR flow end to end against the sandbox app, before any of
 * it is written into Convex.
 *
 * It does what the product will do, in the same order: ask for a QR, substitute our own
 * client_ticket, poll the status, validate the ticket, exchange the authorization code for
 * tokens and read /v2/user/info/ for the handle.
 *
 * It answers the two questions the docs left open: whether the token exchange demands a
 * redirect_uri for a QR-origin code, and whether user.info.profile really returns `username`
 * on this app.
 *
 * Nothing sensitive is printed: no client secret, no tokens. Run it from apps/desktop.
 */
import { randomBytes } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import qrcode from 'qrcode'

const CREDENTIALS = new URL('../../../docs/credentials_tiktok_developers.txt', import.meta.url)
const OUT_PNG = process.argv[2] ?? '/tmp/tiktok-qr.png'
const REDIRECT_URI = 'http://127.0.0.1:5173/oauth/tiktok/callback'
const SCOPES = 'user.info.basic,user.info.profile'
const POLL_INTERVAL_MS = 2500
const POLL_TIMEOUT_MS = 5 * 60 * 1000
const TRANSIENT = new Set(['server_error', 'temporarily_unavailable'])

function readSandboxCredentials() {
  const raw = readFileSync(CREDENTIALS, 'utf8').replace(/\r/g, '')
  const sandbox = raw.slice(raw.indexOf('Sandbox'))
  const value = (label, from = sandbox) => {
    const lines = from.split('\n')
    const index = lines.findIndex(line => line.trim().startsWith(label))
    if (index === -1) throw new Error(`no encontré "${label}" en las credenciales`)
    for (let i = index + 1; i < lines.length; i += 1) {
      const candidate = lines[i].trim()
      if (candidate.length > 0 && !candidate.startsWith('Client')) return candidate
    }
    throw new Error(`"${label}" sin valor`)
  }
  const key = value('Client key')
  const secretIndex = sandbox.split('\n').findIndex(line => line.trim() === 'Client secret')
  const secret = value('Client secret', sandbox.split('\n').slice(secretIndex).join('\n'))
  return { key, secret }
}

async function form(url, fields) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields),
  })
  const text = await response.text()
  let json
  try {
    json = JSON.parse(text)
  } catch {
    throw new Error(`respuesta no JSON (${response.status}): ${text.slice(0, 200)}`)
  }
  return { status: response.status, json }
}

function log(step, detail) {
  console.log(`${new Date().toISOString()} [${step}] ${detail}`)
}

const { key, secret } = readSandboxCredentials()
log('credenciales', `client key ${key.length} caracteres, secret ${secret.length} caracteres`)

const ticket = randomBytes(16).toString('hex')

const qr = await form('https://open.tiktokapis.com/v2/oauth/get_qrcode/', { client_key: key, scope: SCOPES })
if (qr.json.error) {
  log('get_qrcode', `FALLÓ: ${qr.json.error} — ${qr.json.error_description}`)
  process.exit(1)
}

const scanUrl = String(qr.json.scan_qrcode_url).replace('client_ticket=tobefilled', `client_ticket=${ticket}`)
const qrToken = qr.json.token
log('get_qrcode', `ok — ticket sustituido, token de ${String(qrToken).length} caracteres`)

await qrcode.toFile(OUT_PNG, scanUrl, { width: 560, margin: 1 })
log('qr', `imagen escrita en ${OUT_PNG}`)
// Also drawn in the terminal, so whoever runs this can scan it without waiting on anyone.
// `small` keeps one character per module; the URL is dense enough that the full block would wrap.
console.log(await qrcode.toString(scanUrl, { type: 'terminal', small: true, margin: 1 }))
log('qr', 'escaneá ahora: la ventana medida es de ~3 minutos')

const started = Date.now()
let code = null
let lastStatus = null
let redirected = null

while (Date.now() - started < POLL_TIMEOUT_MS) {
  const status = await form('https://open.tiktokapis.com/v2/oauth/check_qrcode/', {
    client_key: key,
    client_secret: secret,
    token: qrToken,
  })
  if (status.json.error) {
    // TikTok answers `server_error` on a QR it just created; observed 5 seconds after
    // get_qrcode against the sandbox app. It is transient, so polling continues instead of
    // throwing away a scan the user may be completing right now.
    if (TRANSIENT.has(status.json.error)) {
      log('check_qrcode', `error transitorio (${status.json.error}), seguimos esperando`)
      await new Promise(resolve => setTimeout(resolve, POLL_INTERVAL_MS))
      continue
    }
    log('check_qrcode', `FALLÓ: ${status.json.error} — ${status.json.error_description}`)
    process.exit(1)
  }
  const current = status.json.status
  if (current !== lastStatus) {
    log('check_qrcode', `estado: ${current}`)
    lastStatus = current
  }
  if (current === 'confirmed') {
    // The docs name one key `code` and show another inside `redirect_uri`; accept both.
    if (status.json.client_ticket && status.json.client_ticket !== ticket) {
      log('check_qrcode', 'ABORTADO: el client_ticket devuelto no coincide con el nuestro')
      process.exit(1)
    }
    code = status.json.code ?? null
    redirected = status.json.redirect_uri ?? null
    if (!code && redirected) {
      try {
        code = new URL(redirected).searchParams.get('code')
      } catch {
        code = null
      }
    }
    break
  }
  if (current === 'expired' || current === 'utilised') break
  await new Promise(resolve => setTimeout(resolve, POLL_INTERVAL_MS))
}

if (!code) {
  log('autorización', `sin código (último estado: ${lastStatus})`)
  process.exit(1)
}
log('autorización', `código recibido (${code.length} caracteres)`)

const exchange = async fields =>
  form('https://open.tiktokapis.com/v2/oauth/token/', {
    client_key: key,
    client_secret: secret,
    code,
    grant_type: 'authorization_code',
    ...fields,
  })

let tokens = await exchange({})
if (tokens.json.error) {
  log('token', `sin redirect_uri: ${tokens.json.error} — ${tokens.json.error_description}`)
  const hinted = /redirect/i.test(`${tokens.json.error} ${tokens.json.error_description}`)
  if (!hinted) process.exit(1)
  log('token', `reintentando con redirect_uri=${REDIRECT_URI}`)
  tokens = await exchange({ redirect_uri: REDIRECT_URI })
  if (tokens.json.error) {
    log('token', `también falló: ${tokens.json.error} — ${tokens.json.error_description}`)
    process.exit(1)
  }
}

const { access_token: accessToken, refresh_token: refreshToken, scope, open_id: openId } = tokens.json
log('token', `ok — scope concedido: ${scope} | open_id: ${openId ? 'presente' : 'ausente'}`)
log('token', `access ${accessToken?.length ?? 0} caracteres, refresh ${refreshToken?.length ?? 0} caracteres`)

const info = await fetch('https://open.tiktokapis.com/v2/user/info/?fields=open_id,username,display_name', {
  headers: { Authorization: `Bearer ${accessToken}` },
})
const infoJson = await info.json()
if (infoJson.error && infoJson.error.code !== 'ok') {
  log('user/info', `FALLÓ: ${infoJson.error.code} — ${infoJson.error.message}`)
  process.exit(1)
}
const user = infoJson.data?.user ?? {}
log('user/info', `username: ${user.username ?? '(ausente)'} | display_name: ${user.display_name ?? '(ausente)'}`)
log('user/info', `open_id coincide con el token: ${user.open_id === openId}`)
log('resultado', 'flujo QR completo verificado')