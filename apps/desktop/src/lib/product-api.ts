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
  // Units on hand (S12). The backend reads a product stored before the field existed as zero, so the
  // screen always has a count and never invents stock for a row that never declared any.
  quantity: number
  active: boolean
}

// P2 (issue #75), S3: the catalogue screen lists the archived products too, so its rows say which of
// the three states each one is in. It is the column's view plus the archive mark, published as a
// timestamp or `null` — an explicit "not archived" instead of an absent field, because the screen
// paints three states from it and absence would have to be guessed.
export type CatalogueProductView = ProductView & { archivedAt: number | null }

// The three states the catalogue reads. They are read and never chosen: offering is decided in the
// live panel (L7), so nothing here is a transition, only a datum the screen turns into words.
export type ProductState = 'offering' | 'catalogued' | 'archived'

/**
 * Which of the three states one row is in (S3). The archive mark wins: an archived product is history
 * even if a row written before archiving existed still carried `active`, and saying it is offered
 * would publish a settled product as if it were for sale.
 */
export function productState(product: { active: boolean; archivedAt?: number | null }): ProductState {
  if ((product.archivedAt ?? null) !== null) return 'archived'
  return product.active ? 'offering' : 'catalogued'
}

const stateCopy: Record<ProductState, string> = {
  offering: 'Ofreciéndose',
  catalogued: 'En catálogo',
  archived: 'Archivado',
}

/** The words one state is read as. One map, so the list and the detail cannot name it differently. */
export function productStateLabel(state: ProductState): string {
  return stateCopy[state]
}

// What the operator states about a product. `priceMinor` is an integer in minor units — 89.900 COP
// travels as `8990000` — because S7 forbids storing a price as a decimal, and `quantity` is the whole
// number of units on hand (S12). The currency is deliberately absent (S11): it belongs to the shop,
// so there is nothing about it a client could state that the backend would read.
export type ProductInput = {
  name: string
  description: string
  priceMinor: number
  quantity: number
}

// The closed set the backend refuses a catalogue write with. Typing the copy against it turns a
// renamed or new code into a typecheck failure instead of a silent generic sentence. Every member but
// the last lives in `convex/lib/products.ts`, which states each rule once; `product-on-offer` is
// spelled by `products:update` itself (B1, issue #82, S5) because it is a rule of the moment a product
// is being offered in, not of the product.
export type ProductCode =
  | 'product-name-required'
  | 'product-field-too-long'
  | 'product-price-invalid'
  | 'product-quantity-invalid'
  | 'product-not-found'
  | 'product-archived'
  // S9.1 (L13): the offer requires a live whose transmission is reading, so a write that asks for
  // one outside it is refused before anything is stored.
  | 'product-live-required'
  // B1 (issue #82), S5: the product on offer in the live being read cannot be edited; it has to be
  // taken off offer first. The backend enforces it even when the screen never sends the request.
  | 'product-on-offer'
  // G1 (issue #84), S3: the birth of a transmission is refused while the live's list is empty. It is
  // spelled by `convex/liveIngestWrites.openTransmission` and not by the catalogue's rules, so it joins
  // this closed set from outside `convex/lib/products.ts` like the code above.
  | 'live-without-products'

// `code` stays a plain string because the value arrives from the network; the lookup narrows it back
// to the closed set at runtime.
export type ProductValidationPayload = { code?: string; field?: string }

/**
 * The code `liveIngestWrites:openTransmission` refuses the birth of a live with (G1, issue #84, S3).
 * It travels like every other refusal — a `ConvexError` payload — so the renderer translates one
 * contract instead of reading a server sentence it was never meant to own.
 */
export const LIVE_WITHOUT_PRODUCTS_CODE = 'live-without-products'

/**
 * The sentence of that refusal (S5), and the one the viewer's alert paints (S1). It lives here, next
 * to the code map that translates it, because there is exactly one wording of this rule: the notice
 * inside the viewer and the refusal the reading's seam maps are the same words, never two copies.
 */
export const LIVE_WITHOUT_PRODUCTS = 'Sumá al menos un producto a la lista del live para poder abrirlo. Los productos del catálogo no cuentan hasta que estén en esa lista.'

// Every sentence says what happened, what it means for the catalogue, and whether asking again is
// safe: a refusal whose sentence leaves the operator pressing the button is not a refusal they can
// act on. The currency has no sentence of its own any more (S11): the shop owns it, so no write from
// this column can be refused for it.
const copy: Record<ProductCode, string> = {
  'product-name-required': 'Poné un nombre al producto y volvé a intentar. Lo que cargaste sigue acá.',
  'product-field-too-long': 'Acortá ese dato: supera el largo que admite el catálogo. Lo demás que cargaste sigue acá.',
  'product-price-invalid': 'Ingresá el precio en pesos, mayor que cero (por ejemplo 89.900). Lo demás que cargaste sigue acá.',
  'product-quantity-invalid': 'Ingresá la cantidad como un número entero de cero a 100000. Lo demás que cargaste sigue acá.',
  'product-not-found': 'Ese producto ya no está en tu catálogo, así que no se guardó nada. Volvé a abrir la ficha: reintentar el mismo guardado no lo va a recuperar.',
  'product-archived': 'Ese producto está archivado, así que no se puede editar ni ofrecer. Creá uno nuevo: reintentar no lo recupera.',
  // The offer does not depend on the product but on the transmission, so the sentence names the live
  // and not the row: nothing is wrong with the product, and retrying before a live reads changes
  // nothing either.
  'product-live-required': 'No hay un live conectado y leyendo, así que el producto no se ofreció y tu catálogo quedó igual. Ofrecer se activa durante un live: reintentar ahora no lo cambia.',
  // B1 (issue #82), S5: the refusal names the exit the operator has, «Dejar de ofrecer», and says the
  // untouched row is still there — the same shape as the other sentences in this map.
  'product-on-offer': 'No podés editar el producto que está en la oferta. Dejá de ofrecerlo y volvé a intentar.',
  // G1 (issue #84), S3: one sentence for the rule, exported above so the viewer's alert paints the
  // same words the refusal is translated with.
  'live-without-products': LIVE_WITHOUT_PRODUCTS,
}

/** The sentence one refusal is told with. */
export function productMessage(code: ProductCode): string {
  return copy[code]
}

/**
 * The sentence a refused start is told with (G1, issue #84, S3), or `null` when the rejection is
 * anything else. The reading's seam — the `open` callback of `lib/ingest-client.ts` — maps only this
 * one, so a missing channel, an unreachable deployment or a transmission the caller does not own keep
 * reaching the panel exactly as they did before.
 */
export function liveStartRefusal(cause: unknown): string | null {
  const code = (cause as { data?: ProductValidationPayload })?.data?.code
  return code === LIVE_WITHOUT_PRODUCTS_CODE ? LIVE_WITHOUT_PRODUCTS : null
}

/** Turns a rejected mutation into the sentence the operator reads. */
export function productFailure(cause: unknown): string {
  const payload = (cause as { data?: ProductValidationPayload })?.data
  const code = payload?.code
  // P3 (issue #76), L3: the column's writes can also be refused by the live's list — offering a product
  // that is not in it is the one it reaches (S4) — so both closed sets are translated here. `lineupCopy`
  // is declared below because the list is a later concern than the catalogue; it is read at call time,
  // which is after both maps exist.
  const known = code === undefined
    ? undefined
    : Object.hasOwn(copy, code)
      ? copy[code as ProductCode]
      : Object.hasOwn(lineupCopy, code) ? lineupCopy[code as LineupCode] : undefined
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

/**
 * A price as the screens show it: the formatted amount plus the currency code at the end. The symbol
 * alone is not the amount — `$` is COP, MXN and USD at once — and a price whose money cannot be read
 * from it is a number pretending to be money. The code travels with the product, never with the shop,
 * because a product keeps the currency it was created in.
 */
export function priceText(priceMinor: number, currency: string): string {
  return `${formatPrice(priceMinor, currency)} ${currency}`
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

// The bound `convex/lib/products.ts` refuses with `product-quantity-invalid`, mirrored here so the
// form can refuse a count that could never be stored before making the round trip. The backend stays
// the authority: this is a shorter path to the same refusal, never a second rule.
const MAX_QUANTITY = 100_000

// A count typed as whole units, grouped the Colombian way when the operator groups it (`1.200`). A
// comma is refused on purpose: it is a decimal separator, and stock is not fractional.
const QUANTITY_TYPED = /^(\d{1,3}(?:\.\d{3})*|\d+)$/

/**
 * Reads what the operator typed as the whole number of units on hand (S12). It answers `null` for
 * anything that is not a count — empty, a fraction, a negative, letters, or a value above the bound —
 * and `0` is a real answer: it says the shop has none of it (S12), which is a different fact from a
 * field the operator never filled.
 */
export function quantityFromText(typed: string): number | null {
  const text = typed.trim().replace(/\s/g, '')
  const match = QUANTITY_TYPED.exec(text)
  if (match === null) return null
  const units = Number(text.replace(/\./g, ''))
  if (!Number.isSafeInteger(units) || units < 0 || units > MAX_QUANTITY) return null
  return units
}

/**
 * The stored count written the way `quantityFromText` reads it, so opening «Editar» and saving an
 * untouched quantity stores the same integer.
 */
export function quantityText(quantity: number): string {
  return new Intl.NumberFormat('es-CO', { maximumFractionDigits: 0 }).format(quantity)
}

/**
 * The units on hand as the operator reads them (S12): grouped the Colombian way and with the singular
 * written as one unit. The count is a count, so no currency and no cents appear in it.
 */
export function formatQuantity(quantity: number): string {
  const units = quantityText(quantity)
  return quantity === 1 ? `${units} unidad` : `${units} unidades`
}

// Typed references keep the renderer honest about the backend contract while `_generated/api` still
// lacks the module, which only its codegen run can add. `archive` is deliberately absent: the ficha
// offers «Dejar de ofrecer» and nothing else — L3 took «Editar» out of the column, and `update` is the
// catalogue screen's call. B1 (issue #82) brought editing back to the column, but only for products
// that are not on offer, unfolded inside the row and through this same `update`: the backend is the
// one that refuses a product on offer, so no caller can talk it into a different rule. The catalogue
// screen's own pair of transitions lives in `catalogueFunctions` below, beside the query that reads
// the wider catalogue they act on.
export const productFunctions = {
  list: makeFunctionReference<'query', Record<string, never>, ProductView[]>('products:list'),
  create: makeFunctionReference<'mutation', ProductInput, ProductView>('products:create'),
  update: makeFunctionReference<'mutation', ProductInput & { productId: string }, ProductView>('products:update'),
  activate: makeFunctionReference<'mutation', { productId: string }, ProductView>('products:activate'),
  deactivate: makeFunctionReference<'mutation', { productId: string }, ProductView>('products:deactivate'),
}

/**
 * The catalogue screen's own three references (P2, T1). `catalogue` reads every product of the shop,
 * archived included; `archive` and `restore` are the mark and its removal. `create` and `update` are
 * the same two mutations the column already uses, so a product written from the screen and one
 * written from the live are one row with one set of rules — and neither is ever offered from here:
 * `activate`/`deactivate` are deliberately absent, because that decision belongs to the live panel
 * (S4, L7) and a reference this screen never calls would be a transition it looks able to make.
 */
export const catalogueFunctions = {
  catalogue: makeFunctionReference<'query', Record<string, never>, CatalogueProductView[]>('products:catalogue'),
  archive: makeFunctionReference<'mutation', { productId: string }, ProductView>('products:archive'),
  restore: makeFunctionReference<'mutation', { productId: string }, CatalogueProductView>('products:restore'),
}

/**
 * The list of the live in progress, as `convex/lineup.ts` answers it (P3, L2): the transmission the
 * entries belong to — or `null` when none is happening — and the products listed for it, in the
 * list's own order. `add` and `remove` put a product in and take it out, and `addAll` is «Enviar
 * todos»; all three answer the same view and are the backend's own shape, never a second one. The
 * catalogue screen chooses what enters the list and empties it, and reads it in the order it was
 * saved: there is no reordering write, because the backend no longer has one. Offering is not here on
 * purpose: it is `productFunctions.activate`/`deactivate`, the same two writes the panel uses,
 * because there is one offer per shop and not one per screen.
 */
export type LineupView = { liveId: string | null; items: ProductView[] }

export const lineupFunctions = {
  current: makeFunctionReference<'query', Record<string, never>, LineupView>('lineup:current'),
  add: makeFunctionReference<'mutation', { productId: string }, LineupView>('lineup:add'),
  addAll: makeFunctionReference<'mutation', Record<string, never>, LineupView>('lineup:addAll'),
  remove: makeFunctionReference<'mutation', { productId: string }, LineupView>('lineup:remove'),
}

/**
 * The refusal codes of the live's list (P3, issue #76). It is not a product rule but a rule of the list
 * itself, so it carries its own sentence instead of the catalogue's. S8 (L12) removed the other code
 * this set had — `lineup-no-live` — with the rule that produced it: assembling the list is what the
 * catalogue does before a transmission, so no write to the list is refused for the absence of a live.
 * The offer is the one rule this code still carries: offering a product that is not in the list is the
 * one transition it refuses, now that the list has no reordering write of its own.
 */
export type LineupCode = 'product-not-in-lineup'

const lineupCopy: Record<LineupCode, string> = {
  'product-not-in-lineup': 'Ese producto no está en la lista de este live, así que no se ofreció. Sumalo primero con «Sumar al live»: reintentar el mismo botón no lo va a ofrecer.',
}

/** The sentence one list refusal is told with. */
export function lineupMessage(code: LineupCode): string {
  return lineupCopy[code]
}

/**
 * The catalogue screen's mapper (P3, L2). The board makes both kinds of write — the catalogue's own
 * transitions and the live's list — so one refusal sentence has to read codes from both closed sets.
 * A code neither set knows still answers with a sentence, and with one that says the input survived.
 */
export function catalogueFailure(cause: unknown): string {
  const code = (cause as { data?: ProductValidationPayload })?.data?.code
  if (code !== undefined && Object.hasOwn(copy, code)) return copy[code as ProductCode]
  if (code !== undefined && Object.hasOwn(lineupCopy, code)) return lineupCopy[code as LineupCode]
  return 'No pudimos completar esa acción. No se perdió nada de lo que cargaste: probá de nuevo.'
}