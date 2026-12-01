import { makeFunctionReference } from 'convex/server'

// P1 (issue #74), T4: the catalogue's contract with the renderer, beside the shop's for the same
// reason — the screen renders what the backend publishes, so the shape lives in one place and the
// column never invents a field. `convex/lib/products.ts` is the authority for every rule below; this
// file only reads it.

// One product as `products:list` answers it. `order` and `archivedAt` stay inside the backend: the
// list already arrives in presentation order and an archived row never reaches the column.
export type ProductView = {
  productId: string
  name: string
  description: string
  priceMinor: number
  currency: string
  active: boolean
}

// What the operator states about a product. `priceMinor` is an integer in minor units — 89.900 COP
// travels as `8990000` — because S7 forbids storing a price as a decimal.
export type ProductInput = {
  name: string
  description: string
  priceMinor: number
  currency: string
}

// The closed set `convex/lib/products.ts` refuses with. Typing the copy against it turns a renamed
// or new code into a typecheck failure instead of a silent generic sentence.
export type ProductCode =
  | 'product-name-required'
  | 'product-field-too-long'
  | 'product-price-invalid'
  | 'product-currency-invalid'
  | 'product-not-found'
  | 'product-archived'

// `code` stays a plain string because the value arrives from the network; the lookup narrows it back
// to the closed set at runtime.
export type ProductValidationPayload = { code?: string; field?: string }

// The closed list of `CURRENCIES` in `convex/lib/products.ts`, mirrored here because the backend
// publishes no catalogue query for it. A second currency is a change in both places, and the column
// stores the code, so nothing already saved needs a migration.
export const PRODUCT_CURRENCIES = ['COP'] as const
export type ProductCurrency = (typeof PRODUCT_CURRENCIES)[number]

// Every sentence says what happened, what it means for the catalogue, and whether asking again is
// safe: a refusal whose sentence leaves the operator pressing the button is not a refusal they can
// act on.
const copy: Record<ProductCode, string> = {
  'product-name-required': 'Poné un nombre al producto y volvé a intentar. Lo que cargaste sigue acá.',
  'product-field-too-long': 'Acortá ese dato: supera el largo que admite el catálogo. Lo demás que cargaste sigue acá.',
  'product-price-invalid': 'Ingresá el precio en pesos, mayor que cero (por ejemplo 89.900). Lo demás que cargaste sigue acá.',
  'product-currency-invalid': 'Elegí una moneda de la lista y volvé a intentar. Lo que cargaste sigue acá.',
  'product-not-found': 'Ese producto ya no está en tu catálogo, así que no se guardó nada. Volvé a abrir la ficha: reintentar el mismo guardado no lo va a recuperar.',
  'product-archived': 'Ese producto está archivado, así que no se puede editar ni ofrecer. Creá uno nuevo: reintentar no lo recupera.',
}

/** The sentence one refusal is told with. */
export function productMessage(code: ProductCode): string {
  return copy[code]
}

/** Turns a rejected mutation into the sentence the operator reads. */
export function productFailure(cause: unknown): string {
  const payload = (cause as { data?: ProductValidationPayload })?.data
  const code = payload?.code
  const known = code && Object.hasOwn(copy, code) ? copy[code as ProductCode] : undefined
  // Anything the backend did not name — a server error, a code this build does not know, a failure
  // with no payload at all — still answers with a sentence, and with one that says the typed input
  // survived: a rejected save that says nothing leaves the operator pressing the button and guessing.
  return known ?? 'No pudimos guardar el producto. No se perdió nada de lo que cargaste: probá de nuevo.'
}

/**
 * The price the operator reads: minor units back into the pesos of the currency, grouped the
 * Colombian way (`8990000` is `$ 89.900`). Cents appear only when the amount has them, so a
 * catalogue priced in whole pesos never shows a `,00` nobody typed. The currency is the backend's
 * closed list, so `Intl` is never asked for a code it cannot format.
 */
export function formatPrice(priceMinor: number, currency: string): string {
  const hasCents = Math.abs(priceMinor) % 100 !== 0
  const digits = hasCents ? 2 : 0
  return new Intl.NumberFormat('es-CO', {
    style: 'currency',
    currency,
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(priceMinor / 100)
}

// Pesos as the operator types them in Colombian notation: `.` groups thousands and `,` separates
// cents. Both are strict on purpose — a misread price is worse than a refusal, so `8990.50` (a dot
// doing a comma's job) is refused instead of being taken as a different amount.
const PESOS_TYPED = /^(\d{1,3}(?:\.\d{3})*|\d+)(?:,(\d{2}))?$/

/**
 * Reads what the operator typed as the integer minor units the mutation stores (S7). It answers
 * `null` when the text is not an amount of pesos — empty, zero, letters, or separators in the wrong
 * place — so the form can refuse without a round trip and without inventing a number.
 */
export function priceMinorFromPesos(typed: string): number | null {
  const text = typed.trim().replace(/^\$\s*/, '').replace(/\s/g, '')
  const match = PESOS_TYPED.exec(text)
  if (match === null) return null
  const pesos = Number(match[1].replace(/\./g, ''))
  if (!Number.isSafeInteger(pesos)) return null
  const cents = match[2] === undefined ? 0 : Number(match[2])
  const minor = pesos * 100 + cents
  return minor > 0 ? minor : null
}

/**
 * The stored price written the way `priceMinorFromPesos` reads it, so opening «Editar» and saving
 * without touching the field stores the same integer instead of a rounded one.
 */
export function pesosText(priceMinor: number): string {
  const pesos = Math.trunc(priceMinor / 100)
  const cents = priceMinor % 100
  const whole = new Intl.NumberFormat('es-CO', { maximumFractionDigits: 0 }).format(pesos)
  return cents === 0 ? whole : `${whole},${String(cents).padStart(2, '0')}`
}

// Typed references keep the renderer honest about the backend contract while `_generated/api` still
// lacks the module, which only its codegen run can add. `archive` is deliberately absent: the ficha
// offers «Dejar de ofrecer» and «Editar» (S3), and a reference nothing calls is a function the column
// pretends to have.
export const productFunctions = {
  list: makeFunctionReference<'query', Record<string, never>, ProductView[]>('products:list'),
  create: makeFunctionReference<'mutation', ProductInput, ProductView>('products:create'),
  update: makeFunctionReference<'mutation', ProductInput & { productId: string }, ProductView>('products:update'),
  activate: makeFunctionReference<'mutation', { productId: string }, ProductView>('products:activate'),
  deactivate: makeFunctionReference<'mutation', { productId: string }, ProductView>('products:deactivate'),
}