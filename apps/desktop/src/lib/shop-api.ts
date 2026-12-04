import { makeFunctionReference } from 'convex/server'
import type { OverlayAnchor } from './overlay-anchors'

// The shop document as the operator sees it. `_id` never crosses the boundary as a
// selectable value: the backend derives it from the authenticated identity.
export type ShopView = {
  shopId: string
  name: string
  description: string
  // S11: the money the shop prices its catalogue in, from the closed list `convex/lib/products.ts`
  // owns. It is optional here for the same reason as `tiktokReconnectRequired`: a deployment that
  // predates S11 does not publish it, and a missing code is something the screen reads as "not
  // answered yet" instead of inventing a currency. A stored shop always answers with a string.
  currency?: string
  categorySlugs: string[]
  paymentMethodSlugs: string[]
  // One datum per accepted method; the catalogue declares its kind, label and hint.
  paymentData: { slug: string; value: string }[]
  whatsapp: { dialCode: string; number: string }
  tiktokBotHandle: string | null
  // The name TikTok shows for the verified account; `null` while the channel is only declared.
  tiktokDisplayName: string | null
  // When the owner proved that channel is the shop's TikTok account (H2). `null` means declared
  // but not verified. The `open_id` anchor and the verifier's identity are not published here.
  tiktokVerifiedAt: number | null
  // Whether TikTok stopped accepting that account, as the app-open re-read found it (T10). It is a
  // notice, never a gate: the channel is still the last one proven, so the panel keeps opening it.
  // Optional because a deployment that predates the re-read does not publish the field at all, and
  // an absent flag means exactly what `false` does — there is nothing to reconnect.
  tiktokReconnectRequired?: boolean
  whatsappBotNumber: string | null
}

export type WizardInput = {
  name: string
  description: string
  categorySlugs: string[]
  paymentMethodSlugs: string[]
  paymentData: { slug: string; value: string }[]
  whatsapp: { dialCode: string; number: string }
  // The channel the owner declares (S2, S5): a handle without the arroba. The wizard cannot
  // save a shop without one, so it never sends an empty value, but the mutation still
  // accepts it from other callers as "clear the stored channel".
  tiktokBotHandle: string
  // S10: the position of the piece, sent by the alta only. The edit path writes it with its own
  // mutation the moment it is chosen, so its save omits the field and a later completion leaves the
  // stored position alone. Absent therefore means "this caller did not choose one", never "reset".
  overlayAnchor?: OverlayAnchor
}

// Catalogue rows as the backend publishes them: the screen renders whatever the
// database holds, so a new category or country is a data change, never a code change.
export type CatalogCategory = { slug: string; label: string }
// `dataKind` picks the validation rule; `dataLabel` and `dataHint` are the copy the screen
// renders above and below the input of that method.
export type CatalogPaymentMethod = {
  slug: string
  label: string
  description: string
  dataKind: 'phone' | 'key' | 'account'
  dataLabel: string
  dataHint: string
}
export type CatalogDialCode = { iso2: string; label: string; dial: string }

// S9: the panel must distinguish these six live states. `null` means the operator has
// no live at all, which is not one of them.
export type LiveConnection =
  | 'connected'
  | 'reconnecting'
  | 'offline'
  | 'suspended-risk'
  | 'disconnected'
  | 'ended'

export type DashboardMetrics = {
  activeLives: number
  newLeads: number
  pendingLeads: number
  // 0..1; the screen formats it as a percentage.
  conversionRate: number
  // Whole Colombian pesos.
  estimatedSales: number
}

// D-D: the five metrics are part of the contract before their sources exist, so the
// screen and the query keep this exact shape when R3 and R4 start filling it.
export type DashboardStats = {
  shopId: string
  shopName: string
  liveConnection: LiveConnection | null
  metrics: DashboardMetrics
  lives: Array<{ liveId: string; status: LiveConnection }>
}

// Closed set the backend publishes. Typing the copy map against it turns a renamed or
// new code into a typecheck failure instead of a silent generic fallback.
export type ShopValidationCode =
  | 'shop-name-required'
  | 'shop-description-required'
  | 'shop-field-too-long'
  | 'shop-categories-required'
  | 'shop-payment-methods-required'
  | 'shop-list-too-long'
  | 'shop-category-unknown'
  | 'shop-payment-method-unknown'
  | 'shop-payment-data-required'
  | 'shop-payment-data-unexpected'
  | 'shop-payment-data-duplicate'
  | 'shop-payment-data-invalid'
  | 'shop-dial-code-unknown'
  | 'shop-whatsapp-invalid'
  | 'shop-tiktok-handle-invalid'
  | 'shop-not-found'

// `code` stays a plain string because the value arrives from the network; the lookup
// below narrows it back to the closed set at runtime.
export type ShopValidationPayload = { code?: string; field?: string }

// H2 (S3, S9, S10): the closed set the QR connection answers with. The first fourteen are the
// ones `convex/lib/tiktokQr.ts` closes; the last five are the ones `convex/tiktok.ts` adds
// because they are about the shop and not about TikTok. The screen owns every operator-facing
// sentence, and a code added on the backend breaks this type instead of falling back to a
// generic message.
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
  | 'shop-not-found'
  | 'shop-channel-missing'
  | 'tiktok-connection-missing'
  | 'shop-channel-changed'
  | 'tiktok-handle-mismatch'

// The two the backend marks retryable itself: TikTok could not answer yet, so the same QR keeps
// waiting instead of being thrown away. `tiktok-check-failed` is the `server_error` measured
// right after creating a QR; `tiktok-unavailable` is the network in between.
const RETRYABLE: ReadonlySet<TiktokCode> = new Set<TiktokCode>(['tiktok-check-failed', 'tiktok-unavailable'])

// T9 (issue #49): whether the shop's account is broadcasting, as `lives:checkStatus` answers it.
// `unknown` is not a refusal — it names why the check could not happen — and the viewer opens
// anyway, so an outage of TikTools or an expired key never leaves the operator without the live.
export type LiveStatusReason = 'not-configured' | 'unauthorized' | 'failed'
export type LiveStatusView =
  | { state: 'live' }
  | { state: 'offline' }
  | { state: 'unknown'; reason: LiveStatusReason }

// What one poll of `tiktok:checkConnection` answered while the QR waits. `pending` and `scanned`
// are the two states that keep the screen waiting; `verified` is the only finished one.
export type TiktokConnectionOutcome =
  | { state: 'pending' }
  | { state: 'scanned' }
  | { state: 'verified'; handle: string; displayName: string; verifiedAt: number }

// One attempt at connecting the channel, as far as the screen is concerned: no token and no
// `open_id`, and no handle unless TikTok's answer is what the screen has to name.
export type ChannelFailure = {
  ok: false
  code: TiktokCode
  // The two handles `tiktok-handle-mismatch` names: the account the owner scanned and the one
  // the shop declares.
  connected?: string
  declared?: string
  // Whether the screen keeps polling this same QR or paints the outcome.
  retryable: boolean
}

// Opening the QR: the URL the owner scans and the instant TikTok's window closes, measured at
// 183 seconds and handed over instead of assumed here.
export type ChannelStart = { ok: true; scanUrl: string; expiresAt: number } | ChannelFailure

export type ChannelCheck = { ok: true; outcome: TiktokConnectionOutcome } | ChannelFailure

// Typed against the closed set for the same reason as `copy`: a new code must not become a
// silent generic sentence. The mismatch names both handles in the block itself, so its entry is
// the sentence for the case where the payload carries none.
const tiktokConnectionCopy: Record<TiktokCode, string> = {
  'tiktok-not-configured': 'Este entorno no tiene configuradas las credenciales de TikTok, así que no pudimos generar el código. El canal declarado no cambió.',
  'tiktok-token-key-missing': 'TikTok autorizó la cuenta, pero este entorno no tiene la llave para guardar el acceso, así que no guardamos nada. Avisá al equipo de Livefy: el canal declarado no cambió.',
  'tiktok-qr-failed': 'TikTok no nos dio un código para escanear. No se guardó nada: el canal sigue siendo el declarado.',
  'tiktok-qr-url-invalid': 'TikTok devolvió un código que no pudimos usar. No se guardó nada: probá de nuevo en un momento.',
  'tiktok-qr-expired': 'El código venció. Generá otro y escanealo con la app de TikTok: el canal declarado no cambió.',
  'tiktok-qr-used': 'Ese código ya se había usado. Generá otro para conectar la cuenta: el canal declarado no cambió.',
  'tiktok-check-failed': 'TikTok no nos respondió lo que esperábamos del código. Seguimos esperando el escaneo: no se guardó nada todavía.',
  'tiktok-ticket-mismatch': 'La confirmación que llegó no era de este código, así que la rechazamos. No se guardó nada: generá otro y volvé a escanear.',
  'tiktok-code-missing': 'TikTok confirmó el escaneo pero no nos entregó el código de la cuenta. No se guardó nada: generá otro y volvé a intentar.',
  'tiktok-exchange-failed': 'TikTok no nos dio el acceso a la cuenta que escaneaste. No se guardó nada: el canal declarado no cambió.',
  'tiktok-scope-missing': 'TikTok no dio el permiso de perfil (user.info.profile), y sin ese permiso no hay handle que leer. No se guardó nada: el canal sigue siendo el declarado.',
  'tiktok-token-invalid': 'TikTok no aceptó el acceso que nos dio para leer la cuenta. Reconectá la cuenta: el canal declarado no cambió.',
  'tiktok-access-revoked': 'TikTok ya no nos deja leer la cuenta conectada: el dueño la revocó o el acceso venció. Reconectala cuando puedas; el canal declarado no cambió.',
  'tiktok-unavailable': 'No pudimos hablar con TikTok ahora mismo. No se guardó nada: el canal sigue siendo el declarado y podés reintentar.',
  'shop-not-found': 'No encontramos tu tienda. Recargá la pantalla.',
  'shop-channel-missing': 'La tienda todavía no declara un canal. Escribí el handle y guardá la tienda antes de verificar.',
  'tiktok-connection-missing': 'No hay un código esperando respuesta. Generá uno nuevo y escanealo con la app de TikTok.',
  'shop-channel-changed': 'El canal de la tienda cambió mientras esperábamos el escaneo, así que no guardamos nada. Generá otro código con el canal guardado.',
  'tiktok-handle-mismatch': 'La cuenta que escaneaste no es la que declara la tienda, así que no guardamos nada.',
}

/** The sentence one failed attempt is told with. */
export function tiktokConnectionMessage(code: TiktokCode): string {
  return tiktokConnectionCopy[code]
}

// Typed against the closed set of reasons for the same reason as `copy`: a reason added on the
// backend must break this type instead of falling back to a generic sentence. None of the three
// blames the shop, because nothing about the shop is wrong — the check itself could not be made.
const liveCheckCopy: Record<LiveStatusReason, string> = {
  'not-configured': 'No pudimos comprobar si la cuenta está transmitiendo porque este entorno no tiene la llave de consulta. Abrimos el visor igual.',
  unauthorized: 'No pudimos comprobar si la cuenta está transmitiendo: TikTok no aceptó la llave de consulta. Abrimos el visor igual.',
  failed: 'No pudimos comprobar si la cuenta está transmitiendo ahora mismo. Abrimos el visor igual.',
}

// A confident `offline` is neither a failure of the shop nor something the operator broke: the
// account simply is not on air yet, so the sentence states the fact and names the next moment.
const NOT_BROADCASTING = 'La cuenta no está transmitiendo ahora mismo, así que el visor no se abre todavía. Cuando esté en vivo, abrí el visor.'

/**
 * The sentence the panel paints for one check, or `null` when the account is broadcasting and
 * there is nothing to say.
 */
export function liveStatusMessage(status: LiveStatusView): string | null {
  if (status.state === 'live') return null
  if (status.state === 'offline') return NOT_BROADCASTING
  return liveCheckCopy[status.reason]
}

function knownTiktokCode(code: string | undefined): TiktokCode | undefined {
  return code && Object.hasOwn(tiktokConnectionCopy, code) ? (code as TiktokCode) : undefined
}

/**
 * Turns a rejection of either connection action into the closed answer the screen paints. A
 * cause this build does not name is reported as an outage, never as something it cannot claim.
 */
export function tiktokConnectionFailure(cause: unknown): ChannelFailure {
  const payload = (cause as {
    data?: { code?: string; connected?: string; declared?: string; retryable?: boolean }
  })?.data
  const code = knownTiktokCode(payload?.code) ?? 'tiktok-unavailable'
  return {
    ok: false,
    code,
    ...(payload?.connected === undefined ? {} : { connected: payload.connected }),
    ...(payload?.declared === undefined ? {} : { declared: payload.declared }),
    // The backend decides which failures keep the same QR alive; an outage it did not name is
    // one too, and a code this build does not know is never worth abandoning a scan for.
    retryable: payload?.retryable === true || RETRYABLE.has(code),
  }
}

// T10: the notice the screens paint when TikTok no longer accepts the verified account. The panel
// keeps opening the last live it proved and says so; the store is where the owner acts. The map is
// closed because a third surface has to decide which of these sentences it says instead of
// inventing a fourth wording.
export type ReconnectSurface = 'panel' | 'store'

const reconnectCopy: Record<ReconnectSurface, { title: string; body: string }> = {
  panel: {
    title: 'Hay que reconectar TikTok',
    body: 'TikTok ya no acepta el acceso a la cuenta del canal, así que el panel no abre el live. Reconectala en la configuración de la tienda para volver a abrirlo.',
  },
  store: {
    title: 'TikTok ya no acepta el acceso de la cuenta',
    body: 'El canal verificado sigue siendo este y su fecha no se pierde, pero Livefy ya no puede leer la cuenta, así que el panel no abre el live. Reconectala para volver a abrirlo con el respaldo de TikTok.',
  },
}

/** The sentence one surface gives the flag. */
export function reconnectNotice(where: ReconnectSurface): { title: string; body: string } {
  return reconnectCopy[where]
}

// The action the flagged block offers. It is the connect action the block already runs, so the
// label is shared instead of the store inventing a second way of doing the same thing.
export const RECONNECT_ACTION = 'Reconectar'

// Typed references keep the renderer honest about the backend contract while
// `_generated/api` still lacks the module, which only its codegen run can add.
export const shopFunctions = {
  current: makeFunctionReference<'query', Record<string, never>, ShopView | null>('shops:current'),
  completeWizard: makeFunctionReference<'mutation', WizardInput, ShopView>('shops:completeWizard'),
}

// O1 (issue #98), S7, T2: the position of the overlay is the shop's setting, and while the shop exists
// it is its own write rather than a field of the shop form — choosing a position persists immediately.
// S10 makes the alta the exception it has to be: with no shop there is nothing to write, so the choice
// travels in the creation save (`WizardInput.overlayAnchor`) and this pair stays the edit path's. The
// read answers `undefined` until the query does, which the screen paints as the default the backend
// reads too («al pie»).
export type OverlayAnchorView = { anchor: OverlayAnchor }
// S1/T6: the shop's overlay token, the half of the address that is the shop's own. `token` issues one
// the first time and answers the same value after, so the address the operator pasted keeps working;
// `rotateToken` is the only revocation there is.
export type OverlayTokenView = { token: string }
export const overlayFunctions = {
  anchor: makeFunctionReference<'query', Record<string, never>, OverlayAnchorView>('overlay:anchor'),
  setAnchor: makeFunctionReference<'mutation', { anchor: OverlayAnchor }, OverlayAnchorView>('overlay:setAnchor'),
  token: makeFunctionReference<'mutation', Record<string, never>, OverlayTokenView>('overlay:token'),
  rotateToken: makeFunctionReference<'mutation', Record<string, never>, OverlayTokenView>('overlay:rotateToken'),
}

/** The sentence the screen paints when the position could not be saved, whatever the cause was. */
export const OVERLAY_ANCHOR_SAVE_ERROR =
  'No pudimos guardar la posición del producto. Seguí con la que estaba: probá de nuevo.'

// H2: the two actions of TikTok's own QR flow (decision L33). The arguments are empty on
// purpose: the caller, the shop and the handle all come from the authenticated identity and
// the stored shop (S7, S8), and the QR attempt is the one the backend keeps for that shop.
export const tiktokFunctions = {
  startConnection: makeFunctionReference<'action', Record<string, never>, { scanUrl: string; expiresAt: number }>(
    'tiktok:startConnection',
  ),
  checkConnection: makeFunctionReference<'action', Record<string, never>, TiktokConnectionOutcome>(
    'tiktok:checkConnection',
  ),
}

// T9: the check has no arguments for the same reason the QR pair has none. The caller, the shop
// and its channel come from the authenticated identity and the stored shop (S1, S7), and the
// TikTools key never leaves the deployment.
export const liveFunctions = {
  checkStatus: makeFunctionReference<'action', Record<string, never>, LiveStatusView>('lives:checkStatus'),
}

// T10: the app-open re-read of the connection. Empty arguments for the same reason as the rest of
// the feature — the shop comes from the identity — and the answer is only whether this call asked
// TikTok, never anything about the account: the fact worth painting lives on the shop.
export type RecheckResult = { checked: boolean }
export const recheckFunctions = {
  recheck: makeFunctionReference<'action', Record<string, never>, RecheckResult>('recheck:recheck'),
}

// Deployment switches, read from the server so no client can turn one on.
export type LiveGate = { allowUnverifiedChannel: boolean }
export const configFunctions = {
  liveGate: makeFunctionReference<'query', Record<string, never>, LiveGate>('config:liveGate'),
}

export const catalogFunctions = {
  categories: makeFunctionReference<'query', Record<string, never>, CatalogCategory[]>('catalog:categories'),
  paymentMethods: makeFunctionReference<'query', Record<string, never>, CatalogPaymentMethod[]>('catalog:paymentMethods'),
  dialCodes: makeFunctionReference<'query', Record<string, never>, CatalogDialCode[]>('catalog:dialCodes'),
}

// The empty argument object is the contract: the shop comes from the identity, so the
// client has no identifier to send (S3).
export const dashboardFunctions = {
  getDashboardStats: makeFunctionReference<'query', Record<string, never>, DashboardStats>('dashboard:getDashboardStats'),
}

const copy: Record<ShopValidationCode, string> = {
  'shop-name-required': 'Ingresá el nombre de la tienda.',
  'shop-description-required': 'Ingresá una descripción.',
  'shop-field-too-long': 'Ese dato es demasiado largo.',
  'shop-categories-required': 'Elegí al menos una categoría.',
  'shop-payment-methods-required': 'Elegí al menos un medio de pago.',
  'shop-list-too-long': 'Quitá algún ítem: la lista es demasiado larga.',
  'shop-category-unknown': 'Esa categoría ya no está disponible. Recargá la pantalla.',
  'shop-payment-method-unknown': 'Ese medio de pago ya no está disponible. Recargá la pantalla.',
  'shop-payment-data-required': 'Cargá el dato de cada medio de pago que aceptás.',
  'shop-payment-data-unexpected': 'Quitá el dato de un medio que no elegiste y volvé a intentar.',
  'shop-payment-data-duplicate': 'Hay un dato repetido. Recargá la pantalla.',
  'shop-payment-data-invalid': 'Revisá el dato de tus medios de pago.',
  'shop-dial-code-unknown': 'Elegí un indicativo de la lista.',
  'shop-whatsapp-invalid': 'Ingresá un WhatsApp de contacto: entre 7 y 15 dígitos.',
  'shop-tiktok-handle-invalid': 'Usá entre 2 y 24 caracteres con letras, números, punto o guion bajo, y al menos una letra o número.',
  'shop-not-found': 'No encontramos tu tienda. Recargá la pantalla.',
}

/** Turns a backend validation code into the sentence the operator reads. */
export function shopErrorMessage(cause: unknown): string {
  const payload = (cause as { data?: ShopValidationPayload })?.data
  const code = payload?.code
  const known = code && Object.hasOwn(copy, code) ? copy[code as ShopValidationCode] : undefined
  // Anything the backend did not name — a server error, a code this build does not know, a
  // failure with no payload at all — still answers with a sentence. A rejected save that
  // says nothing leaves the operator pressing the button and guessing.
  return known ?? 'No pudimos guardar la tienda. No se perdió nada de lo que cargaste: probá de nuevo.'
}
