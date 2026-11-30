import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'

// The stored shop and the catalogues the entry screen reads. A `null` shop is a
// first-run operator, which the screen must still take to the form.
const data = vi.hoisted(() => ({
  shop: null as unknown,
  categories: [] as unknown,
  paymentMethods: [] as unknown,
  dialCodes: [] as unknown,
  mutation: vi.fn(async () => null),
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
    useQuery: (ref: object) => answers[referenced(ref)]?.(),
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
  Object.assign(data, { shop: null, categories: [], paymentMethods: [], dialCodes: [] })
})


// The whole form, filled the way an operator fills it, up to the save control of step 3.
// The channel is mandatory, so step 1 does not open without it.
function fillWholeForm() {
  fireEvent.change(screen.getByLabelText('Nombre de la tienda'), { target: { value: 'Mundo Kawaii' } })
  fireEvent.change(screen.getByLabelText('Descripción'), { target: { value: 'Accesorios y papelería' } })
  fireEvent.change(screen.getByLabelText('Canal de TikTok de la tienda'), { target: { value: 'livefy_tienda_uno' } })
  fireEvent.click(screen.getByRole('button', { name: 'Ropa' }))
  fireEvent.click(screen.getByRole('button', { name: 'Continuar' }))
  fireEvent.click(screen.getByRole('button', { name: /nequi/i }))
  fireEvent.change(screen.getByLabelText('Tu Nequi'), { target: { value: '300 508 9676' } })
  fireEvent.click(screen.getByRole('button', { name: 'Continuar' }))
  fireEvent.change(screen.getByLabelText('Número de WhatsApp'), { target: { value: '3001234567' } })
  fireEvent.click(screen.getByRole('button', { name: 'Guardar tienda' }))
}

describe('app entry — first run', () => {
  it('keeps an operator without a shop on the form instead of the panel', async () => {
    Object.assign(data, { categories, paymentMethods, dialCodes })
    render(<AppEntry />)

    expect(await screen.findByRole('heading', { name: 'Configurá tu tienda' })).toBeTruthy()
    expect(screen.getByText('Paso 1 de 3')).toBeTruthy()
    expect(screen.queryByRole('heading', { level: 1, name: 'Panel' })).toBeNull()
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
    })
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
    // Nothing typed is lost: the screen keeps what the operator wrote, on the step that saves.
    expect(screen.getByText('Paso 3 de 3')).toBeTruthy()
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
