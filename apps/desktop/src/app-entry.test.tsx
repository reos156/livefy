import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'

// The stored shop and the catalogues the entry screen reads. A `null` shop is a
// first-run operator, which the screen must still take to the form.
const data = vi.hoisted(() => ({
  shop: null as unknown,
  categories: [] as unknown,
  paymentMethods: [] as unknown,
  dialCodes: [] as unknown,
  // The create-or-update mutation receives the wizard's payload, so the answers below can read exactly
  // what the screen sent.
  mutation: vi.fn(async (_payload: Record<string, unknown>) => null),
  // Every subscription the host opens, with the arguments it opened it with: a read the host must not
  // make — the position of a shop that does not exist yet — is observable only here.
  reads: [] as { name: string; args: unknown }[],
  // The two actions of the QR connection. Nothing in this suite reaches a live backend: the
  // first-run screen has no channel to verify, so neither is ever called here.
  startConnection: vi.fn(async () => ({ scanUrl: 'https://www.tiktok.com/login/qr', expiresAt: 0 })),
  checkConnection: vi.fn(async () => ({ state: 'pending' as const })),
}))
vi.mock('convex/react', async () => {
  // The renderer subscribes with real function references; the name inside one is the only
  // stable key a mock can read.
  const referenced = (ref: object) => {
    const [symbol] = Object.getOwnPropertySymbols(ref)
    return (ref as Record<symbol, string>)[symbol]
  }
  const answers: Record<string, () => unknown> = {
    'shops:current': () => data.shop,
    'catalog:categories': () => data.categories,
    'catalog:paymentMethods': () => data.paymentMethods,
    'catalog:dialCodes': () => data.dialCodes,
  }
  // Each action answers its own contract: the screen asks for one QR and then polls it, and a
  // double that confused the two would look like a screen that connects by itself.
  const actions: Record<string, () => unknown> = {
    'tiktok:startConnection': () => data.startConnection,
    'tiktok:checkConnection': () => data.checkConnection,
  }
  return {
    useQuery: (ref: object, args?: unknown) => {
      data.reads.push({ name: referenced(ref), args })
      return answers[referenced(ref)]?.()
    },
    useMutation: () => data.mutation,
    useAction: (ref: object) => actions[referenced(ref)]?.(),
  }
})

import { AppEntry } from './app-entry'
import type { CatalogCategory, CatalogDialCode, CatalogPaymentMethod } from './lib/shop-api'

const categories: CatalogCategory[] = [{ slug: 'ropa', label: 'Ropa' }]
const paymentMethods: CatalogPaymentMethod[] = [{
  slug: 'nequi',
  label: 'Nequi',
  description: 'Billetera · te llega al celular o por QR',
  dataKind: 'phone',
  dataLabel: 'Tu Nequi',
  dataHint: 'El número con el que recibís los pagos.',
}]
const dialCodes: CatalogDialCode[] = [{ iso2: 'CO', label: 'Colombia', dial: '+57' }]

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  window.history.replaceState({}, '', '/')
  Object.assign(data, { shop: null, categories: [], paymentMethods: [], dialCodes: [], reads: [] })
})


// The whole form, filled the way an operator fills it, up to the last step: since S10 the save lives on
// the fourth step, and Contacto is what hands the decision to it. The channel is mandatory, so step 1 does
// not open without it.
function fillToLastStep() {
  fireEvent.change(screen.getByLabelText('Nombre de la tienda'), { target: { value: 'Mundo Kawaii' } })
  fireEvent.change(screen.getByLabelText('Descripción'), { target: { value: 'Accesorios y papelería' } })
  fireEvent.change(screen.getByLabelText('Canal de TikTok de la tienda'), { target: { value: 'livefy_tienda_uno' } })
  fireEvent.click(screen.getByRole('button', { name: 'Ropa' }))
  fireEvent.click(screen.getByRole('button', { name: 'Continuar' }))
  fireEvent.click(screen.getByRole('button', { name: /nequi/i }))
  fireEvent.change(screen.getByLabelText('Tu Nequi'), { target: { value: '300 508 9676' } })
  fireEvent.click(screen.getByRole('button', { name: 'Continuar' }))
  fireEvent.change(screen.getByLabelText('Número de WhatsApp'), { target: { value: '3001234567' } })
  fireEvent.click(screen.getByRole('button', { name: 'Continuar' }))
}

function fillWholeForm() {
  fillToLastStep()
  fireEvent.click(screen.getByRole('button', { name: 'Guardar tienda' }))
}

describe('app entry — first run', () => {
  it('keeps an operator without a shop on the form instead of the panel', async () => {
    Object.assign(data, { categories, paymentMethods, dialCodes })
    render(<AppEntry />)

    expect(await screen.findByRole('heading', { name: 'Configurá tu tienda' })).toBeTruthy()
    expect(screen.getByText('Paso 1 de 4')).toBeTruthy()
    expect(screen.queryByRole('heading', { level: 1, name: 'Panel' })).toBeNull()
  })

  it('says the address is generated on save instead of painting an address to copy', async () => {
    // S10: in the alta the shop does not exist yet, so it has no token. The last step announces when the
    // address will exist instead of showing an empty field nobody could paste.
    Object.assign(data, { categories, paymentMethods, dialCodes })
    render(<AppEntry />)

    await screen.findByRole('heading', { name: 'Configurá tu tienda' })
    fillToLastStep()

    expect(screen.getByText('Paso 4 de 4')).toBeTruthy()
    const section = document.querySelector('[data-slot="overlay-link-section"]') as HTMLElement
    expect(within(section).getByRole('status').textContent)
      .toBe('La dirección se genera cuando guardes la tienda. En cuanto exista, aparece acá para copiarla.')
    expect(screen.queryByLabelText('Dirección para el codificador')).toBeNull()
    // Saving is still what the last step does: nothing of this step blocks it.
    expect(screen.getByRole('button', { name: 'Guardar tienda' })).toBeTruthy()
    expect(data.mutation).not.toHaveBeenCalled()
  })

  it('still saves the first shop through the create-or-update mutation', async () => {
    Object.assign(data, { categories, paymentMethods, dialCodes })
    render(<AppEntry />)

    await screen.findByRole('heading', { name: 'Configurá tu tienda' })
    fillWholeForm()

    expect(data.mutation).toHaveBeenCalledTimes(1)
    expect(data.mutation).toHaveBeenCalledWith({
      name: 'Mundo Kawaii',
      description: 'Accesorios y papelería',
      categorySlugs: ['ropa'],
      paymentMethodSlugs: ['nequi'],
      paymentData: [{ slug: 'nequi', value: '300 508 9676' }],
      whatsapp: { dialCode: '+57', number: '3001234567' },
      // The channel is mandatory, so the wizard never sends an empty one: a saved shop
      // always carries the account that broadcasts its live.
      tiktokBotHandle: 'livefy_tienda_uno',
      // S10: the alta is the ordinary path for a new shop, so the position it chose is created with
      // it. Untouched, that position is the foot — the same value the backend reads for silence.
      overlayAnchor: 'footer',
    })
  })

  it('offers «Producto en pantalla» in the alta and creates the shop with the position it chose', async () => {
    // S10: the two sections of the live are on step 4, and the alta renders both. The position is
    // chosen exactly as when editing; it travels in the save because there is no shop to hold it yet.
    Object.assign(data, { categories, paymentMethods, dialCodes })
    render(<AppEntry />)

    await screen.findByRole('heading', { name: 'Configurá tu tienda' })
    fillToLastStep()

    const anchorSection = document.querySelector('[data-slot="overlay-anchor-section"]') as HTMLElement
    expect(within(anchorSection).getByText('Producto en pantalla')).toBeTruthy()
    expect(within(anchorSection).getAllByRole('radio')).toHaveLength(4)

    fireEvent.click(screen.getByRole('radio', { name: 'Arriba al centro' }).closest('label') as HTMLElement)
    fireEvent.click(screen.getByRole('button', { name: 'Guardar tienda' }))

    expect(data.mutation).toHaveBeenCalledTimes(1)
    expect(data.mutation.mock.calls[0][0].overlayAnchor).toBe('top-center')
  })

  it('asks for no position before the shop that holds it exists', async () => {
    // The setting belongs to a shop: reading it in the alta would ask the backend for a shop that is not
    // there, and the answer would be a refusal painted over the screen that creates it.
    Object.assign(data, { categories, paymentMethods, dialCodes })
    render(<AppEntry />)

    await screen.findByRole('heading', { name: 'Configurá tu tienda' })

    const reads = data.reads.filter(read => read.name === 'overlay:anchor')
    expect(reads.length).toBeGreaterThan(0)
    expect(reads.every(read => read.args === 'skip')).toBe(true)
  })
})

describe('app entry — a rejected save', () => {
  it('says the save failed and that nothing was lost when the failure is not one it recognises', async () => {
    Object.assign(data, { categories, paymentMethods, dialCodes })
    // The shape Convex answered while the deployed function still validated against the
    // pre-T2 argument list: no validation code, only a server-side error.
    data.mutation.mockRejectedValueOnce(
      new Error('ArgumentValidationError: Object is missing the required field `tiktokBotHandle`'),
    )
    render(<AppEntry />)

    await screen.findByRole('heading', { name: 'Configurá tu tienda' })
    fillWholeForm()

    const alert = await screen.findByRole('alert')
    expect(within(alert).getByText('No pudimos guardar la tienda. No se perdió nada de lo que cargaste: probá de nuevo.')).toBeTruthy()
    // The server's raw message, and any stack behind it, never reaches the operator.
    expect(screen.queryByText(/ArgumentValidationError/)).toBeNull()
    // Nothing typed is lost: the save failed on the last step, and what the operator wrote is still on the
    // step it lives on, one «Atrás» away.
    expect(screen.getByText('Paso 4 de 4')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Atrás' }))
    expect(screen.getByText('Paso 3 de 4')).toBeTruthy()
    expect((screen.getByLabelText('Número de WhatsApp') as HTMLInputElement).value).toBe('3001234567')
    expect(data.mutation).toHaveBeenCalledTimes(1)
  })

  it('keeps its own sentence for a validation code it recognises', async () => {
    Object.assign(data, { categories, paymentMethods, dialCodes })
    data.mutation.mockRejectedValueOnce({ data: { code: 'shop-tiktok-handle-invalid' } })
    render(<AppEntry />)

    await screen.findByRole('heading', { name: 'Configurá tu tienda' })
    fillWholeForm()

    const alert = await screen.findByRole('alert')
    expect(within(alert).getByText('Usá entre 2 y 24 caracteres con letras, números, punto o guion bajo, y al menos una letra o número.')).toBeTruthy()
    // The generic fallback does not stand in for a sentence the backend already named.
    expect(screen.queryByText(/No se perdió nada de lo que cargaste/)).toBeNull()
  })
})

// The channel connection belongs to the backend actions now that TikTok's QR replaces the
// Clerk trip (decision L33). A mount that started one by itself would open a QR nobody asked
// for, so this is the guard the removed return effect left behind.
describe('app entry — the channel connection', () => {
  it('starts no connection on an ordinary mount', async () => {
    Object.assign(data, { categories, paymentMethods, dialCodes })
    render(<AppEntry />)

    expect(await screen.findByRole('heading', { name: 'Configurá tu tienda' })).toBeTruthy()
    // No QR is requested and nothing is polled until the owner asks to connect.
    expect(data.startConnection).not.toHaveBeenCalled()
    expect(data.checkConnection).not.toHaveBeenCalled()
  })
})
