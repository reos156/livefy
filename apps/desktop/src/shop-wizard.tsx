import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import QRCode from 'qrcode'
import { cn } from 'cn'
import { CheckIcon, CopyIcon } from 'lucide-react'
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Spinner } from '@/components/ui/spinner'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSet, FieldTitle } from '@/components/ui/field'
import { GuideEntry, GuideSheet, type GuideAddress } from './components/guide-sheet'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { VisualShell } from './components/visual-shell'
import { OverlayPreview } from './components/overlay-piece'
import {
  DEFAULT_OVERLAY_ANCHOR,
  overlayAnchorCopy,
  overlayAnchors,
  type OverlayAnchor,
} from './lib/overlay-anchors'
import {
  OVERLAY_LINK_COPY_ERROR,
  OVERLAY_LINK_READ_ERROR,
  OVERLAY_LINK_ROTATE_ERROR,
  copyOverlayLink,
  type OverlayLink,
} from './lib/overlay-url'
import {
  OVERLAY_ANCHOR_SAVE_ERROR,
  RECONNECT_ACTION,
  reconnectNotice,
  tiktokConnectionMessage,
  type CatalogCategory,
  type CatalogDialCode,
  type CatalogPaymentMethod,
  type ChannelCheck,
  type ChannelFailure,
  type ChannelStart,
  type ShopView,
  type TiktokCode,
  type WizardInput,
} from './lib/shop-api'

// Same bounds and rules the mutation enforces; here they only spare a round trip and
// point at the step that blocks, never replace the server's verdict.
const MAX_NAME = 80
const MAX_DESCRIPTION = 500
const MAX_CATEGORIES = 10
const MAX_PAYMENT_METHODS = 4
// Per-kind datum rules, mirrored from the mutation: the server stays authoritative and
// these only spare a round trip and point at the step that blocks.
const PHONE_SEPARATORS = /[\s.-]/g
const PHONE_DIGITS = /^[0-9]{7,15}$/
const KEY_VALUE = /^[A-Za-z0-9._@-]{3,40}$/
const ACCOUNT_VALUE = /^[\p{L}0-9 .#-]{5,60}$/u
const WHATSAPP_SEPARATORS = /[\s-]/g
const WHATSAPP_DIGITS = /^[0-9]{7,15}$/
const COLOMBIA_DIAL_CODE = '+57'

// The channel rule the mutation enforces, and the one `electron/live-surface.cjs` accepts
// before it loads anything: letters, digits, dot and underscore, 2–24 characters, at least
// one letter or digit. Mirrored here only to spare a round trip.
const TIKTOK_HANDLE = /^(?=.*[A-Za-z0-9])[A-Za-z0-9._]{2,24}$/
const TIKTOK_HANDLE_MESSAGE = 'Usá entre 2 y 24 caracteres con letras, números, punto o guion bajo, y al menos una letra o número.'
// The channel is mandatory: without one the live panel cannot open anything, so a shop
// saved through the wizard always carries it.
const TIKTOK_HANDLE_REQUIRED = 'Ingresá el canal de TikTok de la tienda.'
const CHANNEL_LABEL = 'Canal de TikTok de la tienda'
const CHANNEL_HINT = 'La cuenta que transmite el live de esta tienda.'
// The empty state says why the field matters, because a shop without a channel cannot open
// its live; the declared one only has to name the datum.
const CHANNEL_EMPTY_HINT = 'La cuenta que transmite el live de esta tienda, no tu cuenta personal. Sin declararla, el panel del live no puede abrir nada.'

// The reason a connected account that is not the declared one changes nothing.
const CHANNEL_MISMATCH_REASON = 'Conectaste otra cuenta, así que no guardamos nada. Conectá la cuenta correcta o cambiá el canal declarado.'
// TikTok can only answer the same QR for its own window (measured: 183 seconds, L34), so the
// screen polls well inside it and keeps polling on the two transient answers.
const POLL_INTERVAL_MS = 2500

// S7/T2: the position of the overlay, said the way the chosen direction says it — what the setting is
// for, and the fact that the streamer fits the source to the canvas instead of dragging the piece.
const OVERLAY_SECTION_DESCRIPTION = 'Dónde aparece el producto que estás ofreciendo, dentro del live que ven tus seguidores.'
const OVERLAY_SECTION_NOTE = 'El producto en pantalla se agrega al programa con el que transmitís como una fuente más y se ajusta al tamaño del video. No se arrastra ni se agranda: la posición la decide esta elección.'
// The two frames the miniature is shown in: the big view where the price is judged, and the row's
// thumbnail, which only locates. Both are the same 1080 × 1920 drawing scaled by the transform.
const OVERLAY_PREVIEW_SIZE = { width: 200, height: 356 }
const OVERLAY_THUMB_SIZE = { width: 44, height: 78 }

// S1/T6: the address the operator pastes into the encoder, said as what it is. It carries the shop's
// token, so it is a key and not a link to share: whoever holds it sees what this shop is offering in
// the live, and the only way to annul it is to generate a new one.
const OVERLAY_LINK_DESCRIPTION = 'Pegá esta dirección como fuente en el programa con el que transmitís el live.'
const OVERLAY_LINK_WARNING = 'Es una llave: quien tenga esta dirección ve lo que ofrece esta tienda en el live. No la compartas ni la muestres en pantalla.'
const OVERLAY_LINK_ROTATE_HINT = 'Generar una dirección nueva es la única forma de anular la que ya compartiste.'
const OVERLAY_LINK_CONFIRM_TITLE = '¿Generar una dirección nueva?'
const OVERLAY_LINK_CONFIRM_BODY = 'La dirección que ya pegaste en el codificador deja de funcionar y el producto deja de verse en el live hasta que pegues la nueva.'
// S10: the alta has no shop, so it has no token and no address. The block says when the address will
// exist instead of painting a field the operator could not paste anywhere yet.
const OVERLAY_LINK_FIRST_RUN = 'La dirección se genera cuando guardes la tienda. En cuanto exista, aparece acá para copiarla.'
// The state of the read itself, said once: step 4 and the guide panel are two places the same address is
// read from, and neither may claim a value the shell has not answered yet.
const OVERLAY_LINK_READING = 'Leyendo la dirección…'
const OVERLAY_LINK_ROTATE = 'Generar una dirección nueva'
const OVERLAY_LINK_CONFIRM = 'Sí, generar'
const OVERLAY_LINK_DECLINE = 'Dejarla como está'

// One attempt at connecting the declared channel, as the block paints it. The stored
// verification is a different fact and lives on the shop: this is only what the last attempt
// produced.
type ChannelAttempt =
  | { kind: 'idle' }
  // The QR is being requested from the backend, which is a round trip to TikTok.
  | { kind: 'starting' }
  // The QR is on screen and waiting for the owner's phone. `secondsLeft` comes from the
  // backend's own `expiresAt`, never from a duration assumed here.
  | { kind: 'waiting'; scanUrl: string; expiresAt: number; secondsLeft: number; scanned: boolean }
  | { kind: 'failed'; code: TiktokCode; connected?: string; declared?: string; retryable: boolean }

// The audit date in the app's Spanish, without a timezone the operator did not choose: the
// stored value is a moment, the sentence names the day it happened.
function verificationDate(ms: number): string {
  return new Date(ms).toLocaleDateString('es-CO', { day: 'numeric', month: 'short', year: 'numeric' })
}

// The seconds left in the QR window, counted from the instant the backend measured.
function secondsUntil(instant: number): number {
  return Math.max(0, Math.ceil((instant - Date.now()) / 1000))
}

// Minutes and seconds, so a window of 183 seconds reads as one number that shrinks visibly.
function remainingTime(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

function failedAttempt(failure: ChannelFailure): ChannelAttempt {
  return {
    kind: 'failed',
    code: failure.code,
    retryable: failure.retryable,
    ...(failure.connected === undefined ? {} : { connected: failure.connected }),
    ...(failure.declared === undefined ? {} : { declared: failure.declared }),
  }
}

// The badge says what is true right now, and never claims a verification that did not happen:
// a proven account that TikTok stopped accepting is a thing to reconnect, not a verified one.
// The date of the proof is a different fact and survives the finding (T10).
function channelBadge(attempt: ChannelAttempt, verifiedAt: number | null, reconnectRequired: boolean): { label: string; variant: 'default' | 'outline' | 'destructive' } {
  if (attempt.kind === 'starting') return { label: 'Autorizando', variant: 'outline' }
  if (attempt.kind === 'waiting') {
    return { label: attempt.scanned ? 'Confirmá en TikTok' : 'Esperando escaneo', variant: 'outline' }
  }
  if (attempt.kind === 'failed') {
    if (attempt.code === 'tiktok-handle-mismatch') return { label: 'No coincide', variant: 'destructive' }
    if (attempt.code === 'tiktok-qr-expired' || attempt.code === 'tiktok-qr-used') {
      return { label: 'Venció el código', variant: 'outline' }
    }
    if (attempt.code === 'tiktok-access-revoked' || attempt.code === 'tiktok-token-invalid') {
      return { label: 'Hay que reconectar', variant: 'destructive' }
    }
  }
  if (verifiedAt !== null) {
    return reconnectRequired
      ? { label: 'Hay que reconectar', variant: 'destructive' }
      : { label: 'Verificado', variant: 'default' }
  }
  return { label: 'Sin verificar', variant: 'outline' }
}

// What the connect action says in each state. A verified channel keeps the action: TikTok can
// revoke what it granted, and the screen has to offer the way back without pretending it never
// happened. Only the states that end a QR ask for a new one.
function connectLabel(attempt: ChannelAttempt, verifiedAt: number | null): string {
  if (attempt.kind === 'starting' || attempt.kind === 'waiting') return 'Esperando a TikTok'
  if (attempt.kind === 'failed') {
    if (
      attempt.code === 'tiktok-qr-expired' ||
      attempt.code === 'tiktok-qr-used' ||
      attempt.code === 'tiktok-connection-missing'
    ) return 'Generar otro'
    if (attempt.retryable || attempt.code === 'tiktok-scope-missing' || attempt.code === 'tiktok-qr-failed') {
      return 'Reintentar'
    }
    return 'Reconectar'
  }
  return verifiedAt !== null ? 'Reconectar' : 'Conectar con TikTok'
}

// The stored value is a handle, and the arroba is decoration: the panel strips one leading
// `@` and the surrounding spaces before it names the channel, and the live surface refuses
// a handle that still starts with one. The form reads and writes the value the same way, so
// one shop cannot be stored in two shapes.
function declaredHandle(value: string | null | undefined): string {
  return (value ?? '').trim().replace(/^@/, '')
}

/**
 * The QR itself. `qrcode` draws it as SVG, so no canvas is involved and the same code serves
 * the packaged shell and jsdom; the image travels as a data URL, which the CSP already allows
 * for images. `null` means there is nothing to draw — yet, or any more.
 */
function useScanImage(scanUrl: string | null): string | null {
  const [image, setImage] = useState<string | null>(null)
  useEffect(() => {
    // A new QR must never be drawn with the previous one's code: a stale ticket is a code that
    // belongs to an attempt the backend no longer keeps.
    setImage(null)
    if (scanUrl === null) return
    let live = true
    void QRCode.toString(scanUrl, { type: 'svg', margin: 1 })
      .then(svg => {
        if (!live) return
        setImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`)
      })
      // A QR this renderer cannot draw is a screen that cannot connect, so it is painted as no
      // code at all instead of an empty rectangle: the copy around it already asks to retry.
      .catch(() => { if (live) setImage(null) })
    return () => { live = false }
  }, [scanUrl])
  return image
}

// One rule per catalogue datum kind, so a new method reuses the rule its `dataKind` names.
const DATUM_RULES: Record<CatalogPaymentMethod['dataKind'], { valid: (value: string) => boolean; message: string }> = {
  phone: {
    valid: value => PHONE_DIGITS.test(value.replace(PHONE_SEPARATORS, '')),
    message: 'Usá entre 7 y 15 dígitos.',
  },
  key: {
    valid: value => KEY_VALUE.test(value),
    message: 'Revisá la llave: usá entre 3 y 40 caracteres, sin espacios.',
  },
  account: {
    valid: value => ACCOUNT_VALUE.test(value),
    message: 'Revisá la cuenta: usá entre 5 y 60 caracteres con letras, números, espacios y ".-#".',
  },
}

const STEPS = [
  { number: 1, label: 'Tu tienda' },
  { number: 2, label: 'Cómo te pagan' },
  { number: 3, label: 'Contacto' },
  // S10: the two settings of the live got a step of their own, after Contacto, because they are not data
  // of the shop's identity: while the shop exists each one writes itself when it is chosen, and in the alta
  // both travel in the save. Being the last step is what makes it the one that saves.
  { number: 4, label: 'Cómo se ve tu live' },
] as const

type Step = (typeof STEPS)[number]['number']

// How many steps there are, read from the array in every place that says it: the sentence, the bar's
// label, its value and its filled share. Spelling the number is how «de 3» survived a fourth step.
const STEP_COUNT = STEPS.length
const LAST_STEP: Step = STEPS[STEP_COUNT - 1].number
// The step is the only piece of wizard navigation a caller can own. When it lives in the
// URL, a transient remount re-reads it instead of falling back to the first step.
export type WizardStep = Step

/**
 * The step a number names, read from the steps themselves. The route keeps the step in the URL, and a
 * literal list there is the same drift this screen just paid for: the fourth step would fall back to
 * the first on every remount.
 */
export function isWizardStep(value: number): value is WizardStep {
  return STEPS.some(item => item.number === value)
}

const STEP_LEADS: Record<Step, string> = {
  1: 'Cómo te van a encontrar. Elegí lo que mejor describe lo que vendés.',
  2: 'Marcá los medios que aceptás y cargá el dato de cada uno. Al menos uno.',
  3: 'Tu WhatsApp de contacto, para coordinar la entrega.',
  4: 'Qué ve el seguidor mientras ofrecés un producto. Se puede cambiar cuando quieras; nada de esto es obligatorio.',
}

type Form = {
  name: string
  description: string
  categorySlugs: string[]
  // The channel as the owner typed it: normalised when it is read and when it is sent.
  tiktokHandle: string
  paymentMethodSlugs: string[]
  // Keyed by payment-method slug: each accepted method owns exactly one datum.
  paymentData: Record<string, string>
  dialCode: string
  whatsappNumber: string
}

// A datum verdict belongs to its method, so its key carries the slug next to the step fields.
type DatumField = `paymentData:${string}`
type ErrorKey = Exclude<keyof Form, 'paymentData'> | DatumField
type Errors = Partial<Record<ErrorKey, string>>

function datumField(slug: string): DatumField {
  return `paymentData:${slug}`
}

const STEP_FIELDS: Record<Step, Exclude<keyof Form, 'paymentData'>[]> = {
  1: ['name', 'description', 'categorySlugs', 'tiktokHandle'],
  2: ['paymentMethodSlugs'],
  3: ['dialCode', 'whatsappNumber'],
  // The last step declares no field of the shop's form: both of its settings are their own write while a
  // shop exists, and the only one that travels in the save — the position, in the alta — is never a
  // requirement, because the default is a position the operator already chose by not choosing.
  4: [],
}

function initialForm(initial: ShopView | null | undefined): Form {
  return {
    name: initial?.name ?? '',
    description: initial?.description ?? '',
    categorySlugs: initial?.categorySlugs ?? [],
    tiktokHandle: declaredHandle(initial?.tiktokBotHandle),
    paymentMethodSlugs: initial?.paymentMethodSlugs ?? [],
    paymentData: Object.fromEntries((initial?.paymentData ?? []).map(entry => [entry.slug, entry.value])),
    dialCode: initial?.whatsapp.dialCode ?? COLOMBIA_DIAL_CODE,
    whatsappNumber: initial?.whatsapp.number ?? '',
  }
}

// The catalogue declares which datum each method captures, so every selected method
// reveals its own field instead of a single hard-coded one.
function selectedMethods(form: Form, paymentMethods: CatalogPaymentMethod[]) {
  return paymentMethods.filter(method => form.paymentMethodSlugs.includes(method.slug))
}

function validateStore(form: Form): Errors {
  const errors: Errors = {}
  const name = form.name.trim()
  if (!name) errors.name = 'Ingresá el nombre de la tienda.'
  else if (name.length > MAX_NAME) errors.name = 'El nombre es demasiado largo.'

  const description = form.description.trim()
  if (!description) errors.description = 'Ingresá una descripción.'
  else if (description.length > MAX_DESCRIPTION) errors.description = 'La descripción es demasiado larga.'

  if (form.categorySlugs.length === 0) errors.categorySlugs = 'Elegí al menos una categoría.'
  else if (form.categorySlugs.length > MAX_CATEGORIES) errors.categorySlugs = 'Quitá alguna: la lista es demasiado larga.'

  // The channel is mandatory (T2): a shop without one exists in practice — a legacy shop
  // that never declared it — but it cannot be saved again until it declares one, because
  // the live panel has nothing to open otherwise. Replacing a declared channel still
  // works; emptying it does not, so the wizard never sends an empty one.
  const handle = declaredHandle(form.tiktokHandle)
  if (handle.length === 0) errors.tiktokHandle = TIKTOK_HANDLE_REQUIRED
  else if (!TIKTOK_HANDLE.test(handle)) errors.tiktokHandle = TIKTOK_HANDLE_MESSAGE
  return errors
}

function validatePayments(form: Form, paymentMethods: CatalogPaymentMethod[]): Errors {
  const errors: Errors = {}
  if (form.paymentMethodSlugs.length === 0) errors.paymentMethodSlugs = 'Elegí al menos un medio de pago.'
  else if (form.paymentMethodSlugs.length > MAX_PAYMENT_METHODS) errors.paymentMethodSlugs = 'Quitá alguno: la lista es demasiado larga.'

  // Every selected method needs its own datum; its kind decides the rule.
  for (const method of selectedMethods(form, paymentMethods)) {
    const value = (form.paymentData[method.slug] ?? '').trim()
    if (value.length === 0) errors[datumField(method.slug)] = `Ingresá el dato de ${method.label}.`
    else if (!DATUM_RULES[method.dataKind].valid(value)) errors[datumField(method.slug)] = DATUM_RULES[method.dataKind].message
  }
  return errors
}

function validateContact(form: Form, dialCodes: CatalogDialCode[]): Errors {
  const errors: Errors = {}
  if (!dialCodes.some(dial => dial.dial === form.dialCode)) errors.dialCode = 'Elegí un indicativo de la lista.'
  // The backend stores digits only, so the screen accepts spaces and dashes and strips them.
  const digits = form.whatsappNumber.replace(WHATSAPP_SEPARATORS, '')
  if (!WHATSAPP_DIGITS.test(digits)) errors.whatsappNumber = 'Ingresá un WhatsApp de contacto: entre 7 y 15 dígitos.'
  return errors
}

function validateStep(step: Step, form: Form, paymentMethods: CatalogPaymentMethod[], dialCodes: CatalogDialCode[]): Errors {
  if (step === 1) return validateStore(form)
  if (step === 2) return validatePayments(form, paymentMethods)
  if (step === 3) return validateContact(form, dialCodes)
  // S10: the step of the live never blocks. Its two settings are never required — in the edit they write
  // themselves as they are chosen, and in the alta the position travels in the save with the default the
  // operator left in place — so entering it with nothing chosen is a shop that stays at «al pie», which is
  // what the backend and the overlay page read too.
  return {}
}

const STEP_COMPLETE_HINT = 'Podés editarlo después.'

// The footer sentence is the first rule the step itself reports, so it cannot drift from
// the validation the advance runs and never asks for something the step does not enforce.
// A complete step reassures instead of inventing a requirement.
function stepHint(step: Step, form: Form, paymentMethods: CatalogPaymentMethod[], dialCodes: CatalogDialCode[]): string {
  const blocking = Object.values(validateStep(step, form, paymentMethods, dialCodes))
  return blocking[0] ?? STEP_COMPLETE_HINT
}

function toInput(form: Form, paymentMethods: CatalogPaymentMethod[], overlayAnchor?: OverlayAnchor): WizardInput {
  return {
    name: form.name.trim(),
    description: form.description.trim(),
    categorySlugs: form.categorySlugs,
    paymentMethodSlugs: form.paymentMethodSlugs,
    // Exactly one datum per selected method and none for an unselected one: the server
    // rejects a value that outlives the method it belongs to.
    paymentData: selectedMethods(form, paymentMethods).map(method => ({
      slug: method.slug,
      value: (form.paymentData[method.slug] ?? '').trim(),
    })),
    whatsapp: { dialCode: form.dialCode, number: form.whatsappNumber.replace(WHATSAPP_SEPARATORS, '') },
    // A shop cannot be saved without a channel, so the wizard never sends an empty one:
    // the mutation still accepts it from other callers, that is the backend's contract.
    tiktokBotHandle: declaredHandle(form.tiktokHandle),
    // S10: only the alta carries the position, because only the alta has no shop to write it to on its
    // own. The edit path omits the key, so its save cannot overwrite a setting that owns its own write.
    ...(overlayAnchor === undefined ? {} : { overlayAnchor }),
  }
}

function StepProgress({ step }: { step: Step }) {
  const current = STEPS[step - 1]
  // One sentence, read by the announcement and by both of the bar's labels, so the four places that say
  // how many steps there are cannot disagree.
  const position = `Paso ${step} de ${STEP_COUNT} · ${current.label}`
  return <div className="flex flex-col gap-3">
    {/* Announced on every change: the bar alone says nothing to a screen reader. */}
    <p aria-live="polite" className="text-sm text-muted-foreground">{`Paso ${step} de ${STEP_COUNT}`}</p>
    {/* One continuous bar whose filled share is the step over the number of steps. The value travels as
        `aria-valuenow`/`aria-valuetext`, so the progress is announced instead of read from
        the colour, and the label carries the completed/current distinction. */}
    <div
      role="progressbar"
      aria-label={position}
      aria-valuetext={position}
      aria-valuemin={1}
      aria-valuemax={STEP_COUNT}
      aria-valuenow={step}
      className="h-1.5 w-full overflow-hidden rounded-full bg-border"
    >
      <div aria-hidden="true" className="h-full rounded-full bg-primary" style={{ width: `${(step / STEP_COUNT) * 100}%` }} />
    </div>
    <ol aria-label="Pasos de la configuración" className="flex gap-2">
      {STEPS.map(item => <li
        key={item.number}
        aria-current={item.number === step ? 'step' : undefined}
        className="flex-1 text-xs text-muted-foreground"
      >{`${item.number} · ${item.label}`}</li>)}
    </ol>
  </div>
}

export function ShopWizard({ initial, categories, paymentMethods, dialCodes, step: ownedStep, onStepChange, onCancel, pending = false, error, footer, onSubmit, startChannelConnection, checkChannelConnection, overlayAnchor, onOverlayAnchorChange, overlayLink, onRotateOverlayLink }: {
  initial?: ShopView | null
  categories: CatalogCategory[]
  paymentMethods: CatalogPaymentMethod[]
  dialCodes: CatalogDialCode[]
  step?: WizardStep
  onStepChange?: (step: WizardStep) => void
  // The screen that hosts the wizard owns where cancelling lands; without it the wizard
  // paints no cancel control, so a first run has nothing to cancel.
  onCancel?: () => void
  pending?: boolean
  error?: string | null
  footer?: ReactNode
  onSubmit: (input: WizardInput) => void
  // The host owns the session and the two backend actions, so this screen renders (and its
  // tests run) without a live session or a backend. Their answers are already the closed
  // outcome the block paints; neither throws past the host.
  startChannelConnection?: () => Promise<ChannelStart>
  checkChannelConnection?: () => Promise<ChannelCheck>
  // S7/T2: the anchor the shop stored and the write that persists a new one. Same division as the QR
  // pair — the host owns the backend — and a host without a shop passes no write, because there is nothing
  // to write the position on yet; S10 makes that the alta, where the choice travels in the save instead.
  overlayAnchor?: OverlayAnchor
  onOverlayAnchorChange?: (anchor: OverlayAnchor) => Promise<void>
  // S1/T6: the address of the overlay page and the only write that changes it. Same division as the
  // QR pair — the host owns the backend and the shell — and a host without a shop passes neither,
  // because a first run has no overlay to copy and no token that could be issued.
  overlayLink?: OverlayLink
  onRotateOverlayLink?: () => Promise<string>
}) {
  const [form, setForm] = useState<Form>(() => initialForm(initial))
  const [internalStep, setInternalStep] = useState<Step>(1)
  const step = ownedStep ?? internalStep
  const [errors, setErrors] = useState<Errors>({})
  // Editing the channel is a decision, not the state the field opens in: a shop that already
  // declared one reads it as a value, and only a shop without a channel sees the field open.
  const [editingChannel, setEditingChannel] = useState(() => declaredHandle(initial?.tiktokBotHandle).length === 0)
  // Set by «Cambiar» so the opening field receives the cursor; a first run does not steal it,
  // because then the field is not the result of an action.
  const focusChannel = useRef(false)
  const channel = declaredHandle(form.tiktokHandle)
  const channelOpen = editingChannel || channel.length === 0
  // What the last attempt at connecting produced, and the verification the shop already carries.
  // Two facts: an attempt can fail while the stored verification still stands.
  const [channelAttempt, setChannelAttempt] = useState<ChannelAttempt>({ kind: 'idle' })
  const [verifiedAt, setVerifiedAt] = useState<number | null>(() => initial?.tiktokVerifiedAt ?? null)
  // T10: the last read of the connection found that TikTok no longer accepts the account. It is
  // the shop's fact, so it starts from the record; verifying again clears it here, because the
  // owner should not have to reopen the screen to stop reading that they must reconnect.
  const [reconnectRequired, setReconnectRequired] = useState(() => initial?.tiktokReconnectRequired === true)
  // S7/T2: the position of the overlay. The screen paints the anchor it read and keeps the choice it
  // just made while the write runs, so the picture follows the click; a refused write puts back the one
  // that was stored, because a position nobody stored must never be the one on screen.
  const [anchor, setAnchor] = useState<OverlayAnchor>(() => overlayAnchor ?? DEFAULT_OVERLAY_ANCHOR)
  const [anchorPending, setAnchorPending] = useState(false)
  const [anchorError, setAnchorError] = useState<string | null>(null)
  // S1/T6: the row's own facts. The last copy is reported where the operator looked, and the address
  // this screen generated is kept apart from the one it read, because a rotation that fails must leave
  // the previous address on screen — it is still the one that answers.
  const [copyState, setCopyState] = useState<'idle' | 'done' | 'failed'>('idle')
  // S1/T2/T3: the guide opens over step 4, so the step never unmounts and the position, the address and
  // the form stay exactly as they were while the operator reads.
  const [guideOpen, setGuideOpen] = useState(false)
  const [confirmingRotate, setConfirmingRotate] = useState(false)
  const [rotating, setRotating] = useState(false)
  const [rotateError, setRotateError] = useState<string | null>(null)
  const [rotatedUrl, setRotatedUrl] = useState<string | null>(null)
  const overlayUrl = rotatedUrl ?? (overlayLink?.state === 'ready' ? overlayLink.url : null)
  // The address as the guide's panel paints it. The panel sits on top of the very row that shows it, so
  // it carries the same fact and the same two silences: a shop that does not exist yet has no address to
  // copy, and a read that has not answered paints a sentence instead of an empty field.
  const guideAddress: GuideAddress = onRotateOverlayLink === undefined
    ? { state: 'absent', message: OVERLAY_LINK_FIRST_RUN }
    : overlayUrl !== null
      ? { state: 'ready', url: overlayUrl }
      : overlayLink?.state === 'failed'
        ? { state: 'failed', message: OVERLAY_LINK_READ_ERROR }
        : { state: 'reading', message: OVERLAY_LINK_READING }
  // The QR on screen, or nothing: the poll and the countdown both hang off it, so one attempt
  // owns exactly one timer of each.
  const waitingScan = channelAttempt.kind === 'waiting' ? channelAttempt.scanUrl : null
  const scanImage = useScanImage(waitingScan)
  const checkLatest = useRef(checkChannelConnection)
  checkLatest.current = checkChannelConnection
  // The name TikTok confirmed describes the account the shop stored; while the owner is replacing
  // the handle it describes another account, so it stops being painted. The comparison ignores
  // casing because the stored handle becomes TikTok's own casing, which is not the one typed.
  const storedHandle = declaredHandle(initial?.tiktokBotHandle)
  // The verification describes the account it proved, so it stops painting the moment the field
  // names another one — before the save, which is where the backend enforces the same rule on
  // write. Without this the block claimed «Verificado» over a handle no verification ever read.
  const channelVerified = verifiedAt !== null && channel.toLowerCase() === storedHandle.toLowerCase()
  const verifiedOn = channelVerified ? verifiedAt : null
  const confirmedName = channelVerified ? (initial?.tiktokDisplayName ?? '').trim() : ''
  // A name equal to the handle adds nothing: the block would print the same account twice.
  const displayName = confirmedName.toLowerCase() === channel.toLowerCase() ? '' : confirmedName
  const portraitLetter = ((confirmedName || channel).charAt(0) || '?').toUpperCase()
  const badge = channelBadge(channelAttempt, verifiedOn, reconnectRequired)
  const connect = connectLabel(channelAttempt, verifiedOn)
  // The reconnect notice is the block's action while it is there: keeping the connect button next
  // to it would be two buttons with the same name doing the same thing. Any attempt in flight owns
  // the block instead, because the owner is already answering it.
  // The backend verifies against the channel the shop stored, never the form, so an unsaved change
  // makes the action answer «no coincide» naming the handle the owner just replaced. The action is
  // therefore closed until the change is saved, and the row says why.
  const channelUnsaved = channel.length > 0 && channel.toLowerCase() !== storedHandle.toLowerCase()
  const reconnectVisible = reconnectRequired && channelAttempt.kind === 'idle' && !channelUnsaved

  // Every move reports itself, so an owning caller (the URL) can record it. The internal
  // state keeps the wizard working unchanged for callers that own nothing.
  function goTo(next: Step) {
    setInternalStep(next)
    onStepChange?.(next)
  }

  function update<K extends Exclude<keyof Form, 'paymentData'>>(key: K, value: Form[K]) {
    setForm(current => ({ ...current, [key]: value }))
    // A verdict describes the value that failed. Once the operator edits that value the
    // message is stale, so it goes away instead of accusing a valid entry.
    setErrors(current => {
      if (current[key] === undefined) return current
      const nextErrors = { ...current }
      delete nextErrors[key]
      return nextErrors
    })
  }

  // Each datum lives and is cleared on its own: correcting Nequi never clears the
  // verdict of the Bre-B key.
  function updateDatum(slug: string, value: string) {
    setForm(current => ({ ...current, paymentData: { ...current.paymentData, [slug]: value } }))
    setErrors(current => {
      const field = datumField(slug)
      if (current[field] === undefined) return current
      const nextErrors = { ...current }
      delete nextErrors[field]
      return nextErrors
    })
  }

  function toggleInList(key: 'categorySlugs' | 'paymentMethodSlugs', slug: string) {
    setForm(current => ({
      ...current,
      [key]: current[key].includes(slug) ? current[key].filter(item => item !== slug) : [...current[key], slug],
    }))
    // The datum belongs to the payment method, so its verdict is stale as soon as that
    // method's selection changes.
    setErrors(current => {
      const nextErrors = { ...current }
      delete nextErrors[key]
      if (key === 'paymentMethodSlugs') delete nextErrors[datumField(slug)]
      return nextErrors
    })
  }

  function applyStepErrors(found: Errors) {
    setErrors(current => {
      const nextErrors = { ...current }
      for (const field of STEP_FIELDS[step]) delete nextErrors[field]
      if (step === 2) {
        for (const key of Object.keys(nextErrors) as ErrorKey[]) {
          if (key.startsWith('paymentData:')) delete nextErrors[key]
        }
      }
      return { ...nextErrors, ...found }
    })
  }

  // Leaving the field is finishing the edit (agreed with the human): a valid handle becomes the
  // account the block shows, unverified, because no verification happened yet. An empty or invalid
  // one keeps the field open with its message — collapsing would present as declared something the
  // backend refuses, and a shop cannot be left showing an account it does not have.
  function commitChannel() {
    const typed = declaredHandle(form.tiktokHandle)
    if (typed.length === 0) {
      setErrors(previous => ({ ...previous, tiktokHandle: TIKTOK_HANDLE_REQUIRED }))
      return
    }
    if (!TIKTOK_HANDLE.test(typed)) {
      setErrors(previous => ({ ...previous, tiktokHandle: TIKTOK_HANDLE_MESSAGE }))
      return
    }
    setErrors(previous => {
      const next = { ...previous }
      delete next.tiktokHandle
      return next
    })
    setEditingChannel(false)
  }

  function advance() {
    const found = validateStep(step, form, paymentMethods, dialCodes)
    applyStepErrors(found)
    if (Object.keys(found).length > 0) return
    // Leaving the first step with a valid handle ends the declaration: the channel becomes the
    // value the block shows, and the block is what offers the verification. Found by using the
    // app: the owner declared the channel, advanced, saved, and the account block only appeared
    // after reopening the configuration, because the field kept the state it mounted with.
    if (step === 1 && channel.length > 0) setEditingChannel(false)
    if (step < LAST_STEP) goTo((step + 1) as Step)
  }

  function back() {
    if (step > 1) goTo((step - 1) as Step)
  }

  // Opening the QR is one backend action; while it waits, the poll above is the other. Nothing
  // here touches the form, so a failed attempt leaves the declared handle exactly as the owner
  // left it and never saves the shop.
  async function connectChannel() {
    if (!startChannelConnection || channelAttempt.kind === 'starting' || channelAttempt.kind === 'waiting') return
    setChannelAttempt({ kind: 'starting' })
    try {
      const started = await startChannelConnection()
      if (!started.ok) {
        setChannelAttempt(failedAttempt(started))
        return
      }
      setChannelAttempt({
        kind: 'waiting',
        scanUrl: started.scanUrl,
        expiresAt: started.expiresAt,
        secondsLeft: secondsUntil(started.expiresAt),
        scanned: false,
      })
    } catch {
      // A host that rejects instead of answering is an outage, never a verification.
      setChannelAttempt({ kind: 'failed', code: 'tiktok-unavailable', retryable: true })
    }
  }

  // The stored anchor is the truth, so a re-read that answers a different value is the one painted: the
  // screen never keeps a choice the database does not hold.
  useEffect(() => {
    if (overlayAnchor === undefined) return
    setAnchor(overlayAnchor)
  }, [overlayAnchor])

  // The window is TikTok's own. Past it the same QR can only be answered `expired`, so the
  // screen says so and offers a new one instead of counting below zero.
  useEffect(() => {
    if (waitingScan === null) return
    const timer = setInterval(() => {
      setChannelAttempt(current => {
        if (current.kind !== 'waiting') return current
        const secondsLeft = secondsUntil(current.expiresAt)
        if (secondsLeft === 0) {
          return { kind: 'failed', code: 'tiktok-qr-expired', retryable: false }
        }
        return { ...current, secondsLeft }
      })
    }, 1000)
    return () => { clearInterval(timer) }
  }, [waitingScan])

  // The poll lives exactly as long as the QR it polls: a new QR replaces the timer, and every
  // terminal answer, every restart and the unmount clear it. The two retryable codes keep the
  // same QR alive, because TikTok is measured to answer `server_error` moments after creating
  // one while the owner may already be scanning it.
  useEffect(() => {
    if (waitingScan === null) return
    let live = true
    // One poll in flight at a time. Overlapping polls made a slower answer able to overwrite the
    // one that had already verified — TikTok answers `utilised` once the code is consumed, so the
    // second answer could repaint the block as expired right after a real verification.
    let running = false
    const timer = setInterval(() => {
      const check = checkLatest.current
      if (!check || running) return
      running = true
      void (async () => {
        let answer: ChannelCheck
        try {
          answer = await check()
        } catch {
          // A host that rejects instead of answering is an outage, and an outage is one of the
          // answers that keep the scan in progress.
          answer = { ok: false, code: 'tiktok-unavailable', retryable: true }
        }
        if (!live) return
        if (answer.ok) {
          if (answer.outcome.state === 'verified') {
            setVerifiedAt(answer.outcome.verifiedAt)
            setReconnectRequired(false)
            setChannelAttempt({ kind: 'idle' })
            return
          }
          const scanned = answer.outcome.state === 'scanned'
          setChannelAttempt(current => (
            current.kind === 'waiting' && current.scanUrl === waitingScan ? { ...current, scanned } : current
          ))
          return
        }
        if (answer.retryable) return
        setChannelAttempt(failedAttempt(answer))
      })().finally(() => {
        running = false
      })
    }, POLL_INTERVAL_MS)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [waitingScan])

  // Choosing a position is the whole action: it persists at once, without a save button, because it is
  // its own setting and not part of the shop's form. Until the write answers, the group is closed to a
  // second choice, so two writes can never race for the same anchor.
  //
  // S10: the alta has no shop, so the host passes no write — there is nothing to store the position on
  // yet. The choice is then the screen's, kept so the save that creates the shop carries it, and no
  // pending state is claimed for a write that is not happening.
  async function chooseAnchor(next: OverlayAnchor) {
    if (anchorPending || next === anchor) return
    if (!onOverlayAnchorChange) {
      setAnchor(next)
      return
    }
    const previous = anchor
    setAnchor(next)
    setAnchorError(null)
    setAnchorPending(true)
    try {
      await onOverlayAnchorChange(next)
    } catch {
      // The sentence says what happened and what still stands: the position did not change.
      setAnchor(previous)
      setAnchorError(OVERLAY_ANCHOR_SAVE_ERROR)
    } finally {
      setAnchorPending(false)
    }
  }

  // Copying is the shell's write, and the answer is reported either way: a copy that silently failed
  // leaves the operator pasting an old clipboard into the encoder.
  async function copyLink(url: string) {
    try {
      await copyOverlayLink(url)
      setCopyState('done')
    } catch {
      setCopyState('failed')
    }
  }

  // A new address is only ever generated from the confirmation: rotating breaks the source already
  // pasted into the encoder, so it cannot be a single click that looks like the copy beside it.
  async function regenerateLink() {
    if (!onRotateOverlayLink || rotating) return
    setRotating(true)
    setRotateError(null)
    try {
      setRotatedUrl(await onRotateOverlayLink())
      setCopyState('idle')
    } catch {
      setRotateError(OVERLAY_LINK_ROTATE_ERROR)
    } finally {
      setRotating(false)
      setConfirmingRotate(false)
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending) return
    // Every step's verdict, read from the array: the save lives on the last step but it answers for all
    // of them, so a step that blocks is the one the operator is sent back to.
    const foundByStep = Object.fromEntries(
      STEPS.map(item => [item.number, validateStep(item.number, form, paymentMethods, dialCodes)]),
    ) as Record<Step, Errors>
    setErrors(Object.assign({}, ...Object.values(foundByStep)))
    const blocking = STEPS.find(item => Object.keys(foundByStep[item.number]).length > 0)
    if (blocking) {
      goTo(blocking.number)
      return
    }
    // S10: the alta creates the shop, so the position it chose travels in this same write — untouched,
    // that is «al pie», the value the backend reads for a shop that declared none. Every host that owns
    // a shop passes the setting's own write instead, and then the key is absent.
    onSubmit(toInput(form, paymentMethods, onOverlayAnchorChange ? undefined : anchor))
  }

  return <VisualShell title="Configurá tu tienda" wide>
    <form noValidate onSubmit={submit} className="flex flex-col gap-5">
      <StepProgress step={step} />

      {error && <Alert role="alert"><AlertDescription>{error}</AlertDescription></Alert>}

      <div className="flex flex-col gap-1">
        <h2>{STEPS[step - 1].label}</h2>
        <p>{STEP_LEADS[step]}</p>
      </div>

      {step === 1 && <FieldGroup>
        <Field data-invalid={errors.name ? true : undefined}>
          <FieldLabel htmlFor="shop-name">Nombre de la tienda</FieldLabel>
          <Input
            id="shop-name"
            value={form.name}
            aria-invalid={errors.name ? true : undefined}
            onChange={event => update('name', event.target.value)}
          />
          {errors.name && <FieldError>{errors.name}</FieldError>}
        </Field>
        <Field data-invalid={errors.description ? true : undefined}>
          <FieldLabel htmlFor="shop-description">Descripción</FieldLabel>
          <Input
            id="shop-description"
            value={form.description}
            aria-invalid={errors.description ? true : undefined}
            onChange={event => update('description', event.target.value)}
          />
          {errors.description && <FieldError>{errors.description}</FieldError>}
        </Field>
        {/* The channel is a datum of the shop (S2): declared here, read by the live panel,
            never typed on the panel. A declared value is shown as data with «Cambiar» next
            to it, so editing it is an explicit decision. */}
        {channelOpen ? <Field data-invalid={errors.tiktokHandle ? true : undefined}>
          <FieldLabel htmlFor="shop-channel">{CHANNEL_LABEL}</FieldLabel>
          <Input
            id="shop-channel"
            ref={node => {
              if (!node || !focusChannel.current) return
              focusChannel.current = false
              node.focus()
            }}
            value={form.tiktokHandle}
            aria-invalid={errors.tiktokHandle ? true : undefined}
            aria-describedby={errors.tiktokHandle ? 'shop-channel-hint shop-channel-error' : 'shop-channel-hint'}
            onChange={event => update('tiktokHandle', event.target.value)}
            onBlur={commitChannel}
          />
          <FieldDescription id="shop-channel-hint">{channel ? CHANNEL_HINT : CHANNEL_EMPTY_HINT}</FieldDescription>
          {errors.tiktokHandle && <FieldError id="shop-channel-error">{errors.tiktokHandle}</FieldError>}
        </Field> : <Field aria-labelledby="shop-channel-label">
          <FieldTitle id="shop-channel-label">{CHANNEL_LABEL}</FieldTitle>
          {/* The channel reads as the account it is (artboard 03): the portrait, the handle, the
              name TikTok reports and the state of its verification, with connecting as the
              primary action and «Cambiar» as the secondary one. */}
          <div
            data-slot="shop-channel-account"
            data-state={badge.label.toLowerCase().replaceAll(' ', '-')}
            className="flex flex-wrap items-center gap-3 rounded-lg border bg-popover p-3"
          >
            {/* First letter of the name, never an image: there is no portrait to load and a
                broken one would read as a missing account. */}
            <span
              data-slot="shop-channel-portrait"
              aria-hidden="true"
              className="grid size-10 flex-none place-items-center rounded-full bg-foreground text-base font-semibold text-background"
            >{portraitLetter}</span>
            <div className="flex min-w-0 flex-1 basis-48 flex-col gap-0.5">
              <p data-slot="shop-channel-value" className="min-w-0 font-medium break-words">{`@${channel}`}</p>
              <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                {displayName && <>
                  <span data-slot="shop-channel-display-name">{displayName}</span>
                  <span aria-hidden="true">·</span>
                </>}
                <Badge data-slot="shop-channel-state" variant={badge.variant}>{badge.label}</Badge>
              </div>
              {verifiedOn !== null && <p data-slot="shop-channel-audit" className="text-xs text-muted-foreground">
                {`Verificado el ${verificationDate(verifiedOn)} · verificó el dueño de la tienda`}
              </p>}
            </div>
            <div data-slot="shop-channel-actions" className="flex flex-none flex-wrap items-center gap-2">
              {!reconnectVisible && <Button
                type="button"
                variant={verifiedOn === null || channelAttempt.kind === 'failed' ? 'default' : 'outline'}
                size="sm"
                disabled={channelUnsaved || channelAttempt.kind === 'starting' || channelAttempt.kind === 'waiting'}
                data-icon={channelAttempt.kind === 'starting' || channelAttempt.kind === 'waiting' ? 'inline-start' : undefined}
                onClick={() => { void connectChannel() }}
              >
                {(channelAttempt.kind === 'starting' || channelAttempt.kind === 'waiting') && <Spinner data-icon="inline-start" />}
                {connect}
              </Button>}
              {channelUnsaved && <p
                data-slot="shop-channel-unsaved"
                className="w-full text-xs text-muted-foreground"
              >{`Guardá la tienda para verificar esta cuenta: la verificación compara contra el canal guardado, que todavía es @${storedHandle || 'ninguno'}.`}</p>}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  focusChannel.current = true
                  setEditingChannel(true)
                  setChannelAttempt({ kind: 'idle' })
                }}
              >Cambiar</Button>
            </div>
            {/* T10: TikTok stopped accepting the account the shop proved. Said as what happened —
                the proof is dated and it is not deleted — with the same connect action the block
                already has, because reconnecting is the only thing that repairs it. */}
            {reconnectVisible && <div data-slot="shop-channel-reconnect" className="w-full">
              <Alert variant="destructive">
                <AlertTitle>{reconnectNotice('store').title}</AlertTitle>
                <AlertDescription>{reconnectNotice('store').body}</AlertDescription>
                <AlertAction>
                  <Button type="button" variant="outline" size="xs" onClick={() => { void connectChannel() }}>
                    {RECONNECT_ACTION}
                  </Button>
                </AlertAction>
              </Alert>
            </div>}
            {/* The QR opens inside the account block, not in another surface: the owner scans it
                with the TikTok app and the window is the backend's own (measured at 183 s). */}
            {channelAttempt.kind === 'waiting' && <div
              data-slot="shop-channel-connect"
              className="flex w-full flex-wrap items-start gap-3 border-t pt-3"
            >
              {scanImage && <img
                data-slot="shop-channel-qr"
                src={scanImage}
                alt="Código QR para conectar la cuenta de TikTok de la tienda"
                width={128}
                height={128}
                className="size-32 flex-none rounded-md bg-background p-1"
              />}
              <div className="flex min-w-0 flex-1 basis-48 flex-col gap-0.5">
                <p className="font-medium">
                  {channelAttempt.scanned
                    ? 'Escaneaste el código: confirmá en TikTok'
                    : 'Escaneá este código con la app de TikTok'}
                </p>
                <p className="text-xs text-muted-foreground">
                  Desde tu perfil de TikTok, escaneá el código y confirmá la autorización.
                </p>
                <p data-slot="shop-channel-countdown" className="text-xs text-muted-foreground">
                  {`Te quedan ${remainingTime(channelAttempt.secondsLeft)} para escanearlo.`}
                </p>
              </div>
            </div>}
          </div>
          {/* Declaring by hand stays an explicit, secondary path: it opens the field T2 already
              had, and the shop can advance with an unverified channel. */}
          <p data-slot="shop-channel-fallback" className="text-xs text-muted-foreground">
            {'¿La cuenta no es esta? '}
            <Button
              type="button"
              variant="link"
              size="xs"
              onClick={() => {
                focusChannel.current = true
                setEditingChannel(true)
                setChannelAttempt({ kind: 'idle' })
              }}
            >Escribí el handle y verificalo después</Button>
          </p>
          {channelAttempt.kind === 'failed' && (channelAttempt.code === 'tiktok-handle-mismatch'
            // Both handles, because the conflict is the whole answer: what the shop declares and
            // what the owner just scanned. Nothing was stored, so the declared one is still the
            // handle above.
            ? <Alert variant="destructive">
              <AlertTitle>{`La tienda declara @${channelAttempt.declared ?? channel}`}</AlertTitle>
              <AlertDescription>{channelAttempt.connected
                ? `Conectaste @${channelAttempt.connected}, que no es la cuenta de la tienda. ${CHANNEL_MISMATCH_REASON}`
                : tiktokConnectionMessage(channelAttempt.code)}</AlertDescription>
            </Alert>
            : <Alert variant={channelAttempt.code === 'tiktok-scope-missing' ? 'destructive' : 'default'}>
              {channelAttempt.code === 'tiktok-scope-missing' && <AlertTitle>TikTok no dio el permiso de perfil</AlertTitle>}
              <AlertDescription>{tiktokConnectionMessage(channelAttempt.code)}</AlertDescription>
            </Alert>)}
          <FieldDescription>{CHANNEL_HINT}</FieldDescription>
        </Field>}
        <FieldSet>
          <FieldLegend>Categorías</FieldLegend>
          <FieldDescription>Qué vendés. Podés elegir más de una.</FieldDescription>
          <Field
            data-invalid={errors.categorySlugs ? true : undefined}
            aria-invalid={errors.categorySlugs ? true : undefined}
          >
            <div className="flex flex-wrap gap-2">
              {categories.map(category => {
                const selected = form.categorySlugs.includes(category.slug)
                return <Button
                  key={category.slug}
                  type="button"
                  size="sm"
                  variant={selected ? 'default' : 'outline'}
                  aria-pressed={selected}
                  onClick={() => toggleInList('categorySlugs', category.slug)}
                >
                  {category.label}
                </Button>
              })}
            </div>
            {errors.categorySlugs && <FieldError>{errors.categorySlugs}</FieldError>}
          </Field>
        </FieldSet>
      </FieldGroup>}

      {/* S10/T9: the two settings of the live are a step of their own now — the fourth, after Contacto —
          because they are not data of the shop's identity: while the shop exists each one writes itself the
          moment it is chosen, and in the alta the position travels in the save that creates it while only
          the address is still waiting for a shop. The step therefore declares no field and never blocks;
          what it does add is the save, because it is now the last one. */}
      {step === 4 && <FieldGroup>
        {/* S7/T2: where the piece sits, shown as a picture of the live instead of described in words. The
            big view and every row's thumbnail are the same 1080 × 1920 drawing scaled by a transform, and
            the overlay page draws that same component, so the help cannot drift from what the encoder
            composes. The setting is written the moment it is chosen, so it has no control of its own in
            the wizard's footer. */}
        {/* S10: the section is the same in the alta and in the edit. In the alta it has no write of its
            own — the shop does not exist — so the choice is held and the save carries it. */}
        <FieldSet data-slot="overlay-anchor-section">
          <FieldLegend id="overlay-anchor-title">Producto en pantalla</FieldLegend>
          <FieldDescription>{OVERLAY_SECTION_DESCRIPTION}</FieldDescription>
          <div className="flex flex-wrap items-start gap-6">
            <OverlayPreview anchor={anchor} {...OVERLAY_PREVIEW_SIZE} />
            <RadioGroup
              aria-labelledby="overlay-anchor-title"
              value={anchor}
              onValueChange={value => {
                // The group offers exactly the four approved anchors; anything else is not a decision
                // this screen can report.
                if (!(overlayAnchors as readonly string[]).includes(value)) return
                void chooseAnchor(value as OverlayAnchor)
              }}
              disabled={anchorPending}
              className="min-w-0 flex-1 basis-64 gap-2.5"
            >
              {overlayAnchors.map(value => {
                const { name, where } = overlayAnchorCopy[value]
                const selected = value === anchor
                const nameId = `overlay-anchor-name-${value}`
                const whereId = `overlay-anchor-where-${value}`
                return <label
                  key={value}
                  data-slot="overlay-anchor-row"
                  data-anchor={value}
                  data-selected={selected ? true : undefined}
                  className={cn(
                    'flex cursor-pointer items-center gap-3 rounded-md border bg-card p-2.5 pr-3',
                    selected ? 'border-foreground ring-1 ring-foreground' : 'border-border hover:bg-muted',
                  )}
                >
                  <span data-slot="overlay-anchor-thumb" className="flex-none">
                    <OverlayPreview anchor={value} frame="thumb" {...OVERLAY_THUMB_SIZE} />
                  </span>
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span id={nameId} className="text-sm leading-snug font-medium">{name}</span>
                    <span id={whereId} className="text-xs leading-snug text-muted-foreground">{where}</span>
                  </span>
                  {/* The primitive carries the choice, and its name is the position itself while the
                      sentence under it is the description: the radio is announced as «Al pie», not as
                      the thumbnail next to it. The check beside it is what makes the choice readable on
                      a light card, where `--primary` on `--card` is 1.17:1 and lime alone says nothing. */}
                  <RadioGroupItem
                    value={value}
                    aria-labelledby={nameId}
                    aria-describedby={whereId}
                    className="ml-auto"
                  />
                  {selected && <CheckIcon
                    data-slot="overlay-anchor-check"
                    aria-hidden="true"
                    className="size-4 flex-none text-foreground"
                  />}
                </label>
              })}
            </RadioGroup>
          </div>
          {anchorPending && <p role="status" className="flex items-center gap-1.5 text-sm text-muted-foreground">
            <Spinner />
            Guardando…
          </p>}
          {anchorError && <Alert role="alert"><AlertDescription>{anchorError}</AlertDescription></Alert>}
          {/* S1/T3: the guide is reached from here, next to the setting it explains, and it opens over
              this step: no route, no lost form, and nothing it needs left behind the panel. */}
          <GuideEntry open={guideOpen} onOpen={() => setGuideOpen(true)} />
          <p className="border-t pt-4 text-xs leading-normal text-muted-foreground">{OVERLAY_SECTION_NOTE}</p>
        </FieldSet>
        {/* S1/T6: the address the operator carries out of the app, next to the position because both are
            facts of the overlay the shop declares. It is a credential and it is treated as one: the row
            says what it is, the copy is the shell's write, and a new address is generated only behind a
            confirmation, because a rotated token silently breaks the source already pasted. */}
        <FieldSet data-slot="overlay-link-section">
          <FieldLegend>Dirección para conectar tu programa</FieldLegend>
          <FieldDescription>{OVERLAY_LINK_DESCRIPTION}</FieldDescription>
          {/* S10: in the alta the shop does not exist yet, so there is no token and no address to paint. The
              host passes no rotation action until a shop exists, and the block says when the address will
              exist instead of showing an empty field nobody could paste into the encoder. */}
          {onRotateOverlayLink === undefined
            ? <p role="status" data-slot="overlay-link-generated" className="text-sm text-muted-foreground">{OVERLAY_LINK_FIRST_RUN}</p>
            : overlayUrl !== null
            ? <>
              <Field>
                <FieldLabel htmlFor="overlay-link-url">Dirección para el codificador</FieldLabel>
                <div className="flex flex-wrap items-start gap-2">
                  <Input
                    id="overlay-link-url"
                    readOnly
                    value={overlayUrl}
                    // A read-only field is a value to carry away, not a form entry: focusing it selects the
                    // whole address, which is the manual path when the clipboard refuses the copy.
                    onFocus={event => { event.currentTarget.select() }}
                    className="font-mono text-xs"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    data-icon="inline-start"
                    onClick={() => { void copyLink(overlayUrl) }}
                  >
                    <CopyIcon data-icon="inline-start" />
                    Copiar
                  </Button>
                </div>
                {copyState === 'done' && <p
                  role="status"
                  data-slot="overlay-link-copied"
                  className="flex items-center gap-1.5 text-sm text-muted-foreground"
                >
                  <CheckIcon aria-hidden="true" className="size-4" />
                  Copiada
                </p>}
              </Field>
              {copyState === 'failed' && <Alert role="alert">
                <AlertDescription>{OVERLAY_LINK_COPY_ERROR}</AlertDescription>
              </Alert>}
              <p data-slot="overlay-link-warning" className="text-xs leading-normal text-muted-foreground">
                {OVERLAY_LINK_WARNING}
              </p>
              {confirmingRotate
                ? <Alert>
                  <AlertTitle>{OVERLAY_LINK_CONFIRM_TITLE}</AlertTitle>
                  <AlertDescription>{OVERLAY_LINK_CONFIRM_BODY}</AlertDescription>
                  <AlertAction>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        disabled={rotating}
                        onClick={() => setConfirmingRotate(false)}
                      >{OVERLAY_LINK_DECLINE}</Button>
                      <Button
                        type="button"
                        size="xs"
                        disabled={rotating}
                        data-icon={rotating ? 'inline-start' : undefined}
                        onClick={() => { void regenerateLink() }}
                      >
                        {rotating && <Spinner data-icon="inline-start" />}
                        {rotating ? 'Generando…' : OVERLAY_LINK_CONFIRM}
                      </Button>
                    </div>
                  </AlertAction>
                </Alert>
                : <>
                  <p data-slot="overlay-link-rotate-hint" className="text-xs leading-normal text-muted-foreground">
                    {OVERLAY_LINK_ROTATE_HINT}
                  </p>
                  <div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setRotateError(null)
                        setConfirmingRotate(true)
                      }}
                    >{OVERLAY_LINK_ROTATE}</Button>
                  </div>
                </>}
              {rotateError && <Alert role="alert"><AlertDescription>{rotateError}</AlertDescription></Alert>}
            </>
            // Two states of one read, and neither is an empty field: while the shell has not answered
            // the row says it is reading, and a read that failed says so and offers nothing to copy. The
            // failure is the state of this section — it is there from the first paint — so it is announced
            // as a status: an alert role belongs to the answer of an action the operator just took.
            : overlayLink?.state === 'failed'
              ? <Alert role="status"><AlertDescription>{OVERLAY_LINK_READ_ERROR}</AlertDescription></Alert>
              : <p role="status" className="flex items-center gap-1.5 text-sm text-muted-foreground">
                {/* The row is what announces the wait; the spinner is the drawing of it, and the
                    primitive already carries a status role of its own. */}
                <Spinner aria-hidden="true" />
                {OVERLAY_LINK_READING}
              </p>}
        </FieldSet>
        {/* S1/S2/S4: the guide itself, drawn in a portal over this step. It is mounted here, where the
            entry row is, and closing it returns to the form underneath with nothing changed. */}
        <GuideSheet open={guideOpen} onOpenChange={setGuideOpen} address={guideAddress} />
      </FieldGroup>}

      {step === 2 && <FieldGroup>
        <FieldSet>
          {/* The step lead above already says what this group offers: repeating it here
              reads the same sentence twice. */}
          <FieldLegend>Medios de pago</FieldLegend>
          <Field
            data-invalid={errors.paymentMethodSlugs ? true : undefined}
            aria-invalid={errors.paymentMethodSlugs ? true : undefined}
          >
            {/* One card per method, two per row once the wizard is wide enough and one
                when it is not: the container query follows the form's own width. */}
            <div className="grid grid-cols-1 items-start gap-3 @sm/field-group:grid-cols-2">
              {paymentMethods.map(method => {
                const selected = form.paymentMethodSlugs.includes(method.slug)
                const field = datumField(method.slug)
                const datumError = errors[field]
                const inputId = `payment-datum-${method.slug}`
                const hintId = `${inputId}-hint`
                const errorId = `${inputId}-error`
                // The datum opens inside the method's own card: there is no separate section
                // and no shared field, so the operator sees which method each value belongs to.
                // `min-w-0` lets the column shrink below the label's min-content width, and
                // the label itself wraps instead of the card of another column paying for it.
                return <div
                  key={method.slug}
                  data-slot="payment-method"
                  data-selected={selected || undefined}
                  className={cn('min-w-0 rounded-xl border', selected ? 'border-primary ring-1 ring-primary' : 'border-border')}
                >
                  <Button
                    type="button"
                    aria-pressed={selected}
                    variant="ghost"
                    // The primitive keeps button copy on one line; a catalogue label is prose
                    // that has to wrap inside its own card.
                    className="h-auto w-full flex-col items-start gap-0.5 rounded-xl px-3.5 py-3 text-left whitespace-normal break-words"
                    onClick={() => toggleInList('paymentMethodSlugs', method.slug)}
                  >
                    <span className="min-w-0 font-medium">{method.label}</span>
                    <span className="min-w-0 text-xs font-normal text-muted-foreground">{method.description}</span>
                  </Button>
                  {selected && <Field data-invalid={datumError ? true : undefined} className="min-w-0 px-3.5 pb-3.5">
                    <FieldLabel htmlFor={inputId}>{method.dataLabel}</FieldLabel>
                    <Input
                      id={inputId}
                      inputMode={method.dataKind === 'phone' ? 'tel' : undefined}
                      value={form.paymentData[method.slug] ?? ''}
                      aria-invalid={datumError ? true : undefined}
                      aria-describedby={datumError ? `${hintId} ${errorId}` : hintId}
                      onChange={event => updateDatum(method.slug, event.target.value)}
                    />
                    <FieldDescription id={hintId}>{method.dataHint}</FieldDescription>
                    {datumError && <FieldError id={errorId}>{datumError}</FieldError>}
                  </Field>}
                </div>
              })}
            </div>
            {errors.paymentMethodSlugs && <FieldError>{errors.paymentMethodSlugs}</FieldError>}
          </Field>
        </FieldSet>
      </FieldGroup>}

      {step === 3 && <FieldGroup>
        <Field data-invalid={errors.dialCode ? true : undefined}>
          <FieldLabel htmlFor="whatsapp-dial">Indicativo</FieldLabel>
          <Select
            value={form.dialCode}
            items={dialCodes.map(dial => ({ value: dial.dial, label: `${dial.dial} · ${dial.label}` }))}
            onValueChange={value => {
              if (typeof value === 'string') update('dialCode', value)
            }}
          >
            <SelectTrigger id="whatsapp-dial" className="w-full" aria-invalid={errors.dialCode ? true : undefined}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {dialCodes.map(dial => <SelectItem key={dial.iso2} value={dial.dial}>{`${dial.dial} · ${dial.label}`}</SelectItem>)}
              </SelectGroup>
            </SelectContent>
          </Select>
          {errors.dialCode && <FieldError>{errors.dialCode}</FieldError>}
        </Field>
        <Field data-invalid={errors.whatsappNumber ? true : undefined}>
          <FieldLabel htmlFor="whatsapp-number">Número de WhatsApp</FieldLabel>
          <Input
            id="whatsapp-number"
            inputMode="tel"
            value={form.whatsappNumber}
            aria-invalid={errors.whatsappNumber ? true : undefined}
            onChange={event => update('whatsappNumber', event.target.value)}
          />
          <FieldDescription>Te escriben ahí para coordinar la entrega.</FieldDescription>
          {errors.whatsappNumber && <FieldError>{errors.whatsappNumber}</FieldError>}
        </Field>
      </FieldGroup>}

      {/* Every control of the form lives here, on one row inside the card: back and
          cancel on the left, what the step still needs in the middle, the primary action
          on the right. */}
      <div data-slot="wizard-footer" className="flex flex-wrap items-center gap-2 border-t pt-4">
        {step > 1 && <Button type="button" variant="outline" onClick={back}>Atrás</Button>}
        {onCancel && <Button type="button" variant="ghost" onClick={onCancel}>Cancelar</Button>}
        <p data-slot="wizard-hint" className="min-w-0 flex-1 text-sm text-muted-foreground">
          {stepHint(step, form, paymentMethods, dialCodes)}
        </p>
        {/* Distinct keys on purpose. Sharing a position made React reuse the pressed node, so
            the `type=button` the operator clicked became the `type=submit` of the last step
            mid-dispatch; the browser then ran that node's activation behaviour and submitted
            the form, saving the shop and bouncing to the panel from step 2. */}
        {step < LAST_STEP
          ? <Button key="advance" type="button" onClick={advance}>Continuar</Button>
          : <Button key="save" type="submit" disabled={pending} data-icon={pending ? 'inline-start' : undefined}>
            {pending && <Spinner data-icon="inline-start" />}
            {pending ? 'Guardando…' : 'Guardar tienda'}
          </Button>}
      </div>
    </form>
    {/* Outside the form on purpose: a caller-supplied control that omits
        `type="button"` defaults to a submit button, and would then save the shop. */}
    {footer && <div className="flex items-center gap-2">{footer}</div>}
  </VisualShell>
}