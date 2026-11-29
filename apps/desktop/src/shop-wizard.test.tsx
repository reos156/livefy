import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { ShopWizard } from './shop-wizard'
import type { CatalogCategory, CatalogDialCode, CatalogPaymentMethod, ShopView } from './lib/shop-api'

// The session control the operator sees belongs to the surface that hosts the wizard, so
// "the form paints no sign-out" is only observable through the screen the app renders.
const screenData = vi.hoisted(() => ({
  shop: null as unknown,
  categories: [] as unknown,
  paymentMethods: [] as unknown,
  dialCodes: [] as unknown,
}))
vi.mock('convex/react', async () => {
  // The renderer subscribes with real function references; the name inside one is the only
  // stable key a mock can read.
  const referenced = (ref: object) => {
    const [symbol] = Object.getOwnPropertySymbols(ref)
    return (ref as Record<symbol, string>)[symbol]
  }
  const answers: Record<string, () => unknown> = {
    'shops:current': () => screenData.shop,
    'catalog:categories': () => screenData.categories,
    'catalog:paymentMethods': () => screenData.paymentMethods,
    'catalog:dialCodes': () => screenData.dialCodes,
  }
  return { useQuery: (ref: object) => answers[referenced(ref)]?.(), useMutation: () => vi.fn() }
})
import { AppEntry } from './app-entry'

const categories: CatalogCategory[] = [
  { slug: 'ropa', label: 'Ropa' },
  { slug: 'calzado', label: 'Calzado' },
  { slug: 'belleza', label: 'Belleza' },
]

const paymentMethods: CatalogPaymentMethod[] = [
  {
    slug: 'nequi',
    label: 'Nequi',
    description: 'Billetera · te llega al celular o por QR',
    dataKind: 'phone',
    dataLabel: 'Tu Nequi',
    dataHint: 'El número con el que recibís los pagos.',
  },
  {
    slug: 'llave-bre-b',
    label: 'Llave Bre-B',
    description: 'Transferencia inmediata, 24/7, entre bancos',
    dataKind: 'key',
    dataLabel: 'Tu llave Bre-B',
    dataHint: 'Celular, documento o llave alfanumérica.',
  },
  {
    slug: 'daviplata',
    label: 'Daviplata',
    description: 'Billetera · celular',
    dataKind: 'phone',
    dataLabel: 'Tu Daviplata',
    dataHint: 'El número con el que recibís los pagos.',
  },
  {
    slug: 'transferencia-ahorros',
    label: 'Transferencia a cuenta de ahorros',
    description: 'Bancolombia, Davivienda y otros',
    dataKind: 'account',
    dataLabel: 'Tu cuenta',
    dataHint: 'Banco y número de cuenta.',
  },
]

const dialCodes: CatalogDialCode[] = [
  { iso2: 'CO', label: 'Colombia', dial: '+57' },
  { iso2: 'AR', label: 'Argentina', dial: '+54' },
  { iso2: 'MX', label: 'México', dial: '+52' },
]

const shop: ShopView = {
  shopId: 'shop_1',
  name: 'Tienda Uno',
  description: 'Ropa urbana',
  categorySlugs: ['ropa'],
  paymentMethodSlugs: ['nequi'],
  paymentData: [{ slug: 'nequi', value: '3005089676' }],
  whatsapp: { dialCode: '+57', number: '3001234567' },
  tiktokBotHandle: '@livefy_tienda_uno',
  whatsappBotNumber: '3001234567',
}

afterEach(cleanup)

function renderWizard(props: Partial<Parameters<typeof ShopWizard>[0]> = {}) {
  const onSubmit = vi.fn()
  render(<ShopWizard categories={categories} paymentMethods={paymentMethods} dialCodes={dialCodes} onSubmit={onSubmit} {...props} />)
  return onSubmit
}

// The channel is mandatory since the wizard refuses to advance without it, so a complete
// first step declares one: a shop saved here always carries it.
const STEP_ONE_CHANNEL = 'livefy_tienda_uno'

function fillStoreStep() {
  fireEvent.change(screen.getByLabelText('Nombre de la tienda'), { target: { value: 'Tienda Uno' } })
  fireEvent.change(screen.getByLabelText('Descripción'), { target: { value: 'Ropa urbana' } })
  fireEvent.change(screen.getByLabelText('Canal de TikTok de la tienda'), { target: { value: STEP_ONE_CHANNEL } })
  fireEvent.click(screen.getByRole('button', { name: 'Ropa' }))
}

function next() {
  fireEvent.click(screen.getByRole('button', { name: 'Continuar' }))
}

function choosePayment(name: RegExp | string) {
  fireEvent.click(screen.getByRole('button', { name }))
}

// The footer hint repeats the first rule the step still breaks, so the same sentence can
// sit next to its control and in the footer. This reads the verdict next to the control
// it accuses.
function verdict(control: HTMLElement, message: string) {
  const field = control.closest('[data-slot="field"]') as HTMLElement
  return within(field).getByText(message)
}

// …and this reads the one sentence the footer derives from those same rules.
function hintText(message: string) {
  const hint = document.querySelector('[data-slot="wizard-hint"]') as HTMLElement
  return within(hint).getByText(message)
}

describe('shop wizard — step 1 · Tu tienda', () => {
  it('blocks advancing until a name, a description and one category are there', () => {
    const onSubmit = renderWizard()

    next()

    expect(verdict(screen.getByLabelText('Nombre de la tienda'), 'Ingresá el nombre de la tienda.')).toBeTruthy()
    expect(screen.getByText('Ingresá una descripción.')).toBeTruthy()
    expect(screen.getByText('Elegí al menos una categoría.')).toBeTruthy()
    expect(screen.getByText('Paso 1 de 3')).toBeTruthy()
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('marks the invalid control for assistive technology, not only by colour', () => {
    renderWizard()

    next()

    const name = screen.getByLabelText('Nombre de la tienda')
    expect(name.getAttribute('aria-invalid')).toBe('true')
    expect(name.closest('[data-slot="field"]')?.getAttribute('data-invalid')).toBe('true')
  })

  it('offers the catalogue categories as a chosen set, never as free text', () => {
    renderWizard()

    const ropa = screen.getByRole('button', { name: 'Ropa' })
    expect(ropa.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(ropa)
    expect(ropa.getAttribute('aria-pressed')).toBe('true')
    expect(screen.queryByRole('textbox', { name: /categoría 1/i })).toBeNull()
  })
})

describe('shop wizard — canal de TikTok de la tienda', () => {
  const CHANNEL = 'Canal de TikTok de la tienda'
  const INVALID = 'Usá entre 2 y 24 caracteres con letras, números, punto o guion bajo, y al menos una letra o número.'
  const REQUIRED = 'Ingresá el canal de TikTok de la tienda.'

  it('shows a declared channel as a value row with «Cambiar», never as a field', () => {
    renderWizard({ initial: shop })

    const row = screen.getByRole('group', { name: CHANNEL })
    // The channel is read as the datum the live panel will use, arroba included as
    // decoration: the stored value never keeps it.
    expect(within(row).getByText('@livefy_tienda_uno')).toBeTruthy()
    expect(within(row).getByText('La cuenta que transmite el live de esta tienda.')).toBeTruthy()
    expect(within(row).queryByRole('textbox')).toBeNull()
    expect(screen.queryByRole('textbox', { name: CHANNEL })).toBeNull()
    // Editing is a decision the owner takes, not the state the field opens in.
    expect(within(row).getByRole('button', { name: 'Cambiar' })).toBeTruthy()
    // The row reserves the place of the verification action (T3) without offering it.
    expect(within(row).queryByRole('button', { name: /conectar con tiktok/i })).toBeNull()
  })

  it('opens the field unasked when the shop has no channel', () => {
    renderWizard({ initial: { ...shop, tiktokBotHandle: null } })

    const input = screen.getByLabelText(CHANNEL) as HTMLInputElement
    expect(input.value).toBe('')
    expect(input.getAttribute('aria-invalid')).toBeNull()
    expect(screen.getByText(/no tu cuenta personal/)).toBeTruthy()
    // Nothing to change: the value row and its action are not painted.
    expect(screen.queryByRole('button', { name: 'Cambiar' })).toBeNull()
    expect(screen.queryByText(/pendiente de asignación/i)).toBeNull()
  })

  it('opens the field with the channel inside it when «Cambiar» is pressed', () => {
    renderWizard({ initial: shop })

    fireEvent.click(screen.getByRole('button', { name: 'Cambiar' }))

    const input = screen.getByLabelText(CHANNEL) as HTMLInputElement
    // One leading arroba is stripped, the way the panel reads the stored value.
    expect(input.value).toBe('livefy_tienda_uno')
    expect(document.activeElement).toBe(input)
  })

  it('sends the channel the owner declared, normalised the way the panel reads it', () => {
    const onSubmit = renderWizard({ initial: { ...shop, tiktokBotHandle: null } })

    fireEvent.change(screen.getByLabelText(CHANNEL), { target: { value: '  @balespi.import1  ' } })
    next()
    next()
    fireEvent.click(screen.getByRole('button', { name: 'Guardar tienda' }))

    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(onSubmit.mock.calls[0][0].tiktokBotHandle).toBe('balespi.import1')
  })

  it('no longer lets the owner clear the channel: emptying it is refused and changing it means replacing it', () => {
    const onSubmit = renderWizard({ initial: shop })

    fireEvent.click(screen.getByRole('button', { name: 'Cambiar' }))
    const input = screen.getByLabelText(CHANNEL) as HTMLInputElement
    fireEvent.change(input, { target: { value: '' } })
    next()

    // The channel is mandatory, so emptying the field of a shop that had one is refused
    // with the reason instead of being stored as "this shop has no channel".
    expect(verdict(input, REQUIRED)).toBeTruthy()
    expect(screen.getByText('Paso 1 de 3')).toBeTruthy()
    expect(onSubmit).not.toHaveBeenCalled()

    // Changing the channel means replacing it: the replacement is what travels.
    fireEvent.change(input, { target: { value: '@otra_cuenta' } })
    next()
    next()
    fireEvent.click(screen.getByRole('button', { name: 'Guardar tienda' }))

    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(onSubmit.mock.calls[0][0].tiktokBotHandle).toBe('otra_cuenta')
  })

  it('refuses to advance past step 1 while a shop without a channel still has none', () => {
    const onSubmit = renderWizard({ initial: { ...shop, tiktokBotHandle: null } })

    next()

    const input = screen.getByLabelText(CHANNEL) as HTMLInputElement
    // The block is visible twice over: next to the field it accuses and in the footer
    // hint, which derives from the same rule.
    expect(verdict(input, REQUIRED)).toBeTruthy()
    expect(hintText(REQUIRED)).toBeTruthy()
    expect(input.getAttribute('aria-invalid')).toBe('true')
    expect(input.closest('[data-slot="field"]')?.getAttribute('data-invalid')).toBe('true')
    expect(screen.getByText('Paso 1 de 3')).toBeTruthy()
    expect(onSubmit).not.toHaveBeenCalled()

    // Declaring it is what opens the step, and the message goes away with the value it
    // described.
    fireEvent.change(input, { target: { value: 'livefy_tienda_uno' } })
    expect(screen.queryByText(REQUIRED)).toBeNull()
    expect(input.getAttribute('aria-invalid')).toBeNull()
    next()
    expect(screen.getByText('Paso 2 de 3')).toBeTruthy()
  })

  it('refuses an invalid channel with the reason and never advances', () => {
    const onSubmit = renderWizard({ initial: shop })

    fireEvent.click(screen.getByRole('button', { name: 'Cambiar' }))
    const input = screen.getByLabelText(CHANNEL) as HTMLInputElement
    fireEvent.change(input, { target: { value: 'balespi-import' } })
    next()

    expect(verdict(input, INVALID)).toBeTruthy()
    expect(input.getAttribute('aria-invalid')).toBe('true')
    expect(input.closest('[data-slot="field"]')?.getAttribute('data-invalid')).toBe('true')
    expect(screen.getByText('Paso 1 de 3')).toBeTruthy()
    expect(onSubmit).not.toHaveBeenCalled()

    // Correcting the value takes the verdict away: it described the value that failed.
    fireEvent.change(input, { target: { value: 'balespi.import' } })
    expect(screen.queryByText(INVALID)).toBeNull()
    expect(input.getAttribute('aria-invalid')).toBeNull()
  })
})

describe('shop wizard — step 2 · Cómo te pagan', () => {
  it('blocks advancing without a payment method', () => {
    const onSubmit = renderWizard()
    fillStoreStep()
    next()

    next()

    expect(verdict(screen.getByRole('button', { name: /nequi/i }), 'Elegí al menos un medio de pago.')).toBeTruthy()
    expect(screen.getByText('Paso 2 de 3')).toBeTruthy()
    // One instruction, read once: the step lead says it and the group does not repeat it.
    expect(screen.getAllByText('Marcá los medios que aceptás y cargá el dato de cada uno. Al menos uno.')).toHaveLength(1)
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('reveals the datum of a selected method inside its own card and not the one of an unselected method', () => {
    renderWizard()
    fillStoreStep()
    next()

    // One card per catalogue method, in a two-column grid that folds to one column
    // when the wizard is narrow.
    const cards = document.querySelectorAll('[data-slot="payment-method"]')
    expect(cards.length).toBe(paymentMethods.length)
    const grid = cards[0].parentElement
    expect(grid?.className).toContain('grid')
    expect(grid?.className).toContain('grid-cols-2')

    choosePayment(/nequi/i)

    // The datum opens inside the card of the method it belongs to, labelled and
    // hinted by the catalogue.
    const nequi = screen.getByRole('button', { name: /nequi/i })
    expect(nequi.getAttribute('aria-pressed')).toBe('true')
    const nequiCard = nequi.closest('[data-slot="payment-method"]') as HTMLElement
    expect(nequiCard.getAttribute('data-selected')).toBe('true')
    expect(within(nequiCard).getByLabelText('Tu Nequi')).toBeTruthy()
    expect(within(nequiCard).getByText('El número con el que recibís los pagos.')).toBeTruthy()

    // An unselected method stays a closed card: no label, no field.
    expect(screen.queryByLabelText('Tu llave Bre-B')).toBeNull()
    expect(screen.queryByLabelText('Tu cuenta')).toBeNull()
    const breB = screen.getByRole('button', { name: /llave bre-b/i })
    expect(breB.getAttribute('aria-pressed')).toBe('false')
    expect(within(breB.closest('[data-slot="payment-method"]') as HTMLElement).queryByRole('textbox')).toBeNull()

    fireEvent.change(screen.getByLabelText('Tu Nequi'), { target: { value: '3005089676' } })
    next()

    expect(screen.getByText('Paso 3 de 3')).toBeTruthy()
  })

  it('blocks step 2 while a selected method has no datum', () => {
    renderWizard()
    fillStoreStep()
    next()

    choosePayment(/nequi/i)
    next()

    expect(verdict(screen.getByLabelText('Tu Nequi'), 'Ingresá el dato de Nequi.')).toBeTruthy()
    expect(screen.getByText('Paso 2 de 3')).toBeTruthy()
  })

  it('reveals the Bre-B key and refuses to advance without it', () => {
    renderWizard()
    fillStoreStep()
    next()

    choosePayment(/llave bre-b/i)
    expect(screen.getByLabelText('Tu llave Bre-B')).toBeTruthy()
    next()

    expect(verdict(screen.getByLabelText('Tu llave Bre-B'), 'Ingresá el dato de Llave Bre-B.')).toBeTruthy()
    expect(screen.getByText('Paso 2 de 3')).toBeTruthy()
  })

  it('rejects a Bre-B key shorter than three characters and accepts the boundary', () => {
    renderWizard()
    fillStoreStep()
    next()

    choosePayment(/llave bre-b/i)
    fireEvent.change(screen.getByLabelText('Tu llave Bre-B'), { target: { value: 'ab' } })
    next()

    expect(verdict(screen.getByLabelText('Tu llave Bre-B'), 'Revisá la llave: usá entre 3 y 40 caracteres, sin espacios.')).toBeTruthy()
    expect(screen.getByText('Paso 2 de 3')).toBeTruthy()

    fireEvent.change(screen.getByLabelText('Tu llave Bre-B'), { target: { value: 'abc' } })
    next()

    expect(screen.getByText('Paso 3 de 3')).toBeTruthy()
  })

  it('rejects a phone datum outside its digit range and accepts the boundary', () => {
    renderWizard()
    fillStoreStep()
    next()

    choosePayment(/nequi/i)
    fireEvent.change(screen.getByLabelText('Tu Nequi'), { target: { value: '123456' } })
    next()

    expect(verdict(screen.getByLabelText('Tu Nequi'), 'Usá entre 7 y 15 dígitos.')).toBeTruthy()
    expect(screen.getByText('Paso 2 de 3')).toBeTruthy()

    fireEvent.change(screen.getByLabelText('Tu Nequi'), { target: { value: '1234567' } })
    next()

    expect(screen.getByText('Paso 3 de 3')).toBeTruthy()
  })

  it('rejects an account datum outside its length and accepts the boundary', () => {
    renderWizard()
    fillStoreStep()
    next()

    choosePayment(/transferencia a cuenta de ahorros/i)
    fireEvent.change(screen.getByLabelText('Tu cuenta'), { target: { value: '1234' } })
    next()

    expect(verdict(screen.getByLabelText('Tu cuenta'), 'Revisá la cuenta: usá entre 5 y 60 caracteres con letras, números, espacios y ".-#".')).toBeTruthy()
    expect(screen.getByText('Paso 2 de 3')).toBeTruthy()

    fireEvent.change(screen.getByLabelText('Tu cuenta'), { target: { value: '12345' } })
    next()

    expect(screen.getByText('Paso 3 de 3')).toBeTruthy()
  })
})

describe('shop wizard — step 3 · Contacto', () => {
  it('blocks saving without a valid WhatsApp number', () => {
    const onSubmit = renderWizard()
    fillStoreStep()
    next()
    choosePayment(/nequi/i)
    fireEvent.change(screen.getByLabelText('Tu Nequi'), { target: { value: '3005089676' } })
    next()

    fireEvent.click(screen.getByRole('button', { name: 'Guardar tienda' }))
    expect(verdict(screen.getByLabelText('Número de WhatsApp'), 'Ingresá un WhatsApp de contacto: entre 7 y 15 dígitos.')).toBeTruthy()

    fireEvent.change(screen.getByLabelText('Número de WhatsApp'), { target: { value: '123' } })
    fireEvent.click(screen.getByRole('button', { name: 'Guardar tienda' }))

    expect(verdict(screen.getByLabelText('Número de WhatsApp'), 'Ingresá un WhatsApp de contacto: entre 7 y 15 dígitos.')).toBeTruthy()
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('submits the assembled payload with the chosen dial code', () => {
    const onSubmit = renderWizard()
    fillStoreStep()
    next()
    choosePayment(/llave bre-b/i)
    fireEvent.change(screen.getByLabelText('Tu llave Bre-B'), { target: { value: 'valentina.lopez' } })
    next()

    // Colombia is the default, so the operator only types the number…
    expect(screen.getByLabelText('Indicativo').textContent).toContain('+57')
    // …and picking another country is what the payload then carries.
    fireEvent.click(screen.getByLabelText('Indicativo'))
    const argentina = screen.getByRole('option', { name: '+54 · Argentina' })
    fireEvent.pointerDown(argentina)
    fireEvent.click(argentina)
    expect(screen.getByLabelText('Indicativo').textContent).toContain('+54')

    fireEvent.change(screen.getByLabelText('Número de WhatsApp'), { target: { value: '11 4000-0001' } })
    fireEvent.click(screen.getByRole('button', { name: 'Guardar tienda' }))

    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(onSubmit).toHaveBeenCalledWith({
      name: 'Tienda Uno',
      description: 'Ropa urbana',
      categorySlugs: ['ropa'],
      paymentMethodSlugs: ['llave-bre-b'],
      paymentData: [{ slug: 'llave-bre-b', value: 'valentina.lopez' }],
      whatsapp: { dialCode: '+54', number: '1140000001' },
      tiktokBotHandle: STEP_ONE_CHANNEL,
    })
    expect(Object.hasOwn(onSubmit.mock.calls[0][0], 'breBKey')).toBe(false)
  })

  it('sends a datum for exactly the selected methods', () => {
    const onSubmit = renderWizard()
    fillStoreStep()
    next()

    choosePayment(/nequi/i)
    choosePayment(/llave bre-b/i)
    fireEvent.change(screen.getByLabelText('Tu Nequi'), { target: { value: '300 508 9676' } })
    fireEvent.change(screen.getByLabelText('Tu llave Bre-B'), { target: { value: 'valentina.lopez' } })
    next()

    fireEvent.change(screen.getByLabelText('Número de WhatsApp'), { target: { value: '3001234567' } })
    fireEvent.click(screen.getByRole('button', { name: 'Guardar tienda' }))

    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(onSubmit).toHaveBeenCalledWith({
      name: 'Tienda Uno',
      description: 'Ropa urbana',
      categorySlugs: ['ropa'],
      paymentMethodSlugs: ['nequi', 'llave-bre-b'],
      paymentData: [
        { slug: 'nequi', value: '300 508 9676' },
        { slug: 'llave-bre-b', value: 'valentina.lopez' },
      ],
      whatsapp: { dialCode: '+57', number: '3001234567' },
      tiktokBotHandle: STEP_ONE_CHANNEL,
    })
    expect(Object.hasOwn(onSubmit.mock.calls[0][0], 'breBKey')).toBe(false)
  })

  it('enters the step without accusing an untouched number', () => {
    renderWizard({ initial: { ...shop, whatsapp: { dialCode: '+57', number: '' } } })
    next()
    next()

    // Nothing typed yet: the step opens without a verdict on the field. The footer hint
    // still names the requirement, because the step genuinely needs it.
    const number = screen.getByLabelText('Número de WhatsApp')
    expect(within(number.closest('[data-slot="field"]') as HTMLElement).queryByText('Ingresá un WhatsApp de contacto: entre 7 y 15 dígitos.')).toBeNull()
    expect(number.getAttribute('aria-invalid')).toBeNull()
  })

  it('clears the verdict as soon as the operator corrects the value', () => {
    renderWizard({ initial: { ...shop, whatsapp: { dialCode: '+57', number: '' } } })
    next()
    next()

    fireEvent.click(screen.getByRole('button', { name: 'Guardar tienda' }))
    expect(verdict(screen.getByLabelText('Número de WhatsApp'), 'Ingresá un WhatsApp de contacto: entre 7 y 15 dígitos.')).toBeTruthy()

    // The message describes the value that failed; a corrected number must not keep it.
    fireEvent.change(screen.getByLabelText('Número de WhatsApp'), { target: { value: '3005089676' } })
    expect(screen.queryByText('Ingresá un WhatsApp de contacto: entre 7 y 15 dígitos.')).toBeNull()
    expect(screen.getByLabelText('Número de WhatsApp').getAttribute('aria-invalid')).toBeNull()
  })

  it('shows no platform-owned bot identifier: the channel is the owner’s and the WhatsApp bot number is not on this screen', () => {
    renderWizard({
      initial: { ...shop, tiktokBotHandle: null, whatsappBotNumber: '+57 300 400 0001' },
    })
    // `tiktokBotHandle` is the owner's declared channel now, so the screen carries a field
    // for it; the platform no longer fills it in, which is why the old placeholder cannot
    // come back.
    const channel = screen.getByLabelText('Canal de TikTok de la tienda')
    expect(channel).toBeTruthy()
    expect(screen.queryByText(/bot tiktok/i)).toBeNull()
    expect(screen.queryByText(/pendiente de asignación/i)).toBeNull()

    // The channel is mandatory, so the step only opens once it is declared.
    fireEvent.change(channel, { target: { value: 'livefy_tienda_uno' } })

    // `whatsappBotNumber` stays platform-owned and is not part of anything the operator
    // configures, so it never appears on any step.
    next()
    next()
    expect(screen.getByText('Paso 3 de 3')).toBeTruthy()
    expect(screen.queryByText(/300 400 0001/)).toBeNull()
  })
})

describe('shop wizard — progress', () => {
  it('announces the current step and moves the marker as the operator advances', () => {
    renderWizard()
    fillStoreStep()

    expect(screen.getByText('Paso 1 de 3')).toBeTruthy()
    expect(screen.getByText('1 · Tu tienda').closest('li')?.getAttribute('aria-current')).toBe('step')

    next()

    expect(screen.getByText('Paso 2 de 3')).toBeTruthy()
    expect(screen.getByText('2 · Cómo te pagan').closest('li')?.getAttribute('aria-current')).toBe('step')
    expect(screen.getByText('1 · Tu tienda').closest('li')?.getAttribute('aria-current')).toBeNull()

    choosePayment(/nequi/i)
    fireEvent.change(screen.getByLabelText('Tu Nequi'), { target: { value: '3005089676' } })
    next()

    expect(screen.getByText('Paso 3 de 3')).toBeTruthy()
    expect(screen.getByText('3 · Contacto').closest('li')?.getAttribute('aria-current')).toBe('step')
  })
})

describe('shop wizard — pending submission', () => {
  it('disables the save control and paints the ring while the mutation runs', () => {
    const onSubmit = renderWizard({ initial: shop, pending: true })
    next()
    next()

    const submit = screen.getByRole('button', { name: /Guardar tienda|Guardando/ })
    expect((submit as HTMLButtonElement).disabled).toBe(true)
    expect(submit.querySelector('[data-slot="spinner"]')).not.toBeNull()
    fireEvent.click(submit)
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('surfaces the submission failure the caller reports', () => {
    renderWizard({ initial: shop, error: 'No pudimos guardar la tienda. No se perdió nada de lo que cargaste: probá de nuevo.' })

    const alert = screen.getByRole('alert')
    expect(within(alert).getByText('No pudimos guardar la tienda. No se perdió nada de lo que cargaste: probá de nuevo.')).toBeTruthy()
  })
})

describe('shop wizard — footer controls', () => {
  it('does not submit the form when a footer control is clicked', () => {
    const onSubmit = renderWizard({ initial: shop, footer: <button>Sign out</button> })
    next()
    next()

    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))

    expect(onSubmit).not.toHaveBeenCalled()
  })
})

describe('shop wizard — progress bar', () => {
  it('exposes the current step of one continuous bar, announced and not by colour alone', () => {
    renderWizard()

    // One bar for the whole wizard: the segments are gone, the value is the step.
    const bar = screen.getByRole('progressbar')
    expect(screen.getAllByRole('progressbar')).toHaveLength(1)
    expect(bar.getAttribute('aria-valuenow')).toBe('1')
    expect(bar.getAttribute('aria-valuemin')).toBe('1')
    expect(bar.getAttribute('aria-valuemax')).toBe('3')

    fillStoreStep()
    next()

    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('2')
    expect(screen.getByText('Paso 2 de 3')).toBeTruthy()
  })
})

describe('shop wizard — footer hint', () => {
  it('names the requirement the step still misses, from its own rules, and reassures once met', () => {
    renderWizard()

    // An empty step 1: the hint is the first rule that step enforces.
    expect(hintText('Ingresá el nombre de la tienda.')).toBeTruthy()

    fillStoreStep()
    expect(hintText('Podés editarlo después.')).toBeTruthy()

    next()

    // Step 2 without methods says exactly what its own validation reports.
    expect(hintText('Elegí al menos un medio de pago.')).toBeTruthy()

    choosePayment(/nequi/i)
    expect(hintText('Ingresá el dato de Nequi.')).toBeTruthy()

    fireEvent.change(screen.getByLabelText('Tu Nequi'), { target: { value: '3005089676' } })
    expect(hintText('Podés editarlo después.')).toBeTruthy()
  })
})

describe('shop wizard — cancel', () => {
  it('keeps Cancelar inside the card and never lets it submit', () => {
    const onCancel = vi.fn()
    const onSubmit = renderWizard({ initial: shop, onCancel })

    const cancel = screen.getByRole('button', { name: 'Cancelar' })
    expect(cancel.getAttribute('type')).toBe('button')
    expect(cancel.closest('[data-slot="card"]')).not.toBeNull()

    fireEvent.click(cancel)

    expect(onCancel).toHaveBeenCalledTimes(1)
    expect(onSubmit).not.toHaveBeenCalled()
  })
})

describe('store screen — session control', () => {
  it('keeps the session control on a first run, where no panel owns one', async () => {
    // The edit surface drops it because the panel has it; that claim belongs to the routed
    // test, which owns a router. Here the only observable case is the first run.
    render(<AppEntry />)

    await screen.findByRole('heading', { name: 'Configurá tu tienda' })
    expect(screen.getByRole('button', { name: /sign out/i })).toBeTruthy()
  })
})