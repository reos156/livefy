import { makeFunctionReference } from 'convex/server'

// The shop document as the operator sees it. `_id` never crosses the boundary as a
// selectable value: the backend derives it from the authenticated identity.
export type ShopView = {
  shopId: string
  name: string
  description: string
  categorySlugs: string[]
  paymentMethodSlugs: string[]
  // One datum per accepted method; the catalogue declares its kind, label and hint.
  paymentData: { slug: string; value: string }[]
  whatsapp: { dialCode: string; number: string }
  tiktokBotHandle: string | null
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

// Typed references keep the renderer honest about the backend contract while
// `_generated/api` still lacks the module, which only its codegen run can add.
export const shopFunctions = {
  current: makeFunctionReference<'query', Record<string, never>, ShopView | null>('shops:current'),
  completeWizard: makeFunctionReference<'mutation', WizardInput, ShopView>('shops:completeWizard'),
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
