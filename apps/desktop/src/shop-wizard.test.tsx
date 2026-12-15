import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import QRCode from 'qrcode'
import { ShopWizard } from './shop-wizard'
import {
  tiktokConnectionMessage,
  type CatalogCategory,
  type CatalogDialCode,
  type CatalogPaymentMethod,
  type ChannelCheck,
  type ChannelStart,
  type ShopView,
  type TiktokCode,
} from './lib/shop-api'
import type { OverlayAnchor } from './lib/overlay-anchors'
import { guideCopyLines } from './lib/guide-transmission'

// The session control the operator sees belongs to the surface that hosts the wizard, so
// "the form paints no sign-out" is only observable through the screen the app renders.
const screenData = vi.hoisted(() => ({
  shop: null as unknown,
  categories: [] as unknown,
  paymentMethods: [] as unknown,
  dialCodes: [] as unknown,
  // S7: the anchor is its own read, so the host screen answers it separately from the shop.
  anchor: { anchor: 'footer' } as unknown,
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
    'overlay:anchor': () => screenData.anchor,
  }
  return {
    useQuery: (ref: object) => answers[referenced(ref)]?.(),
    useMutation: () => vi.fn(),
    // No session and no backend in this suite: the host is the screen under test, which
    // receives the two connection calls as props. The entry screen mounts them, and the
    // first-run case below never reaches either.
    useAction: () => vi.fn(),
  }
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
  // Nothing has read that account from TikTok in this fixture, so there is no name to show.
  tiktokDisplayName: null,
  tiktokVerifiedAt: null,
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
    expect(screen.getByText('Paso 1 de 4')).toBeTruthy()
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
    // The verification action the row reserved lives here now: the channel is proven by
    // authorising with TikTok, so that is the block's primary action.
    expect(within(row).getByRole('button', { name: 'Conectar con TikTok' })).toBeTruthy()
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
    // S10: the save lives on the last step now, which is the fourth.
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
    expect(screen.getByText('Paso 1 de 4')).toBeTruthy()
    expect(onSubmit).not.toHaveBeenCalled()

    // Changing the channel means replacing it: the replacement is what travels.
    fireEvent.change(input, { target: { value: '@otra_cuenta' } })
    next()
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
    expect(screen.getByText('Paso 1 de 4')).toBeTruthy()
    expect(onSubmit).not.toHaveBeenCalled()

    // Declaring it is what opens the step, and the message goes away with the value it
    // described.
    fireEvent.change(input, { target: { value: 'livefy_tienda_uno' } })
    expect(screen.queryByText(REQUIRED)).toBeNull()
    expect(input.getAttribute('aria-invalid')).toBeNull()
    next()
    expect(screen.getByText('Paso 2 de 4')).toBeTruthy()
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
    expect(screen.getByText('Paso 1 de 4')).toBeTruthy()
    expect(onSubmit).not.toHaveBeenCalled()

    // Correcting the value takes the verdict away: it described the value that failed.
    fireEvent.change(input, { target: { value: 'balespi.import' } })
    expect(screen.queryByText(INVALID)).toBeNull()
    expect(input.getAttribute('aria-invalid')).toBeNull()
  })
})

describe('shop wizard — la cuenta de TikTok y su verificación', () => {
  const CHANNEL = 'Canal de TikTok de la tienda'
  // One fixed moment, so the countdown, the audit date and the mocked clock agree.
  const NOW = new Date(2026, 10, 29, 14, 32).getTime()
  const VERIFIED = `Verificado el ${new Date(NOW).toLocaleDateString('es-CO', { day: 'numeric', month: 'short', year: 'numeric' })} · verificó el dueño de la tienda`
  // What the backend hands back: the URL the owner scans and the instant the window closes.
  // The 183 seconds are TikTok's own, measured against the sandbox (L34).
  const SCAN_URL = 'https://www.tiktok.com/login/qr?authType=1&client_ticket=ticket_1'
  const WINDOW_MS = 183_000
  const COUNTDOWN = 'Te quedan 3:03 para escanearlo.'

  // The block itself, as the operator reads it: the group the field declares.
  function account() {
    return screen.getByRole('group', { name: CHANNEL })
  }

  function scanImage() {
    return account().querySelector('[data-slot="shop-channel-qr"]') as HTMLImageElement | null
  }

  // Both actions are the host's; here they are the closed answers the block paints. Nothing in
  // this suite reaches a backend or a network.
  function renderChannel(
    answers: { start?: () => Promise<ChannelStart>; check?: () => Promise<ChannelCheck> } = {},
    props: Partial<Parameters<typeof ShopWizard>[0]> = {},
  ) {
    const start = vi.fn(answers.start ?? (async (): Promise<ChannelStart> => ({ ok: true, scanUrl: SCAN_URL, expiresAt: NOW + WINDOW_MS })))
    const check = vi.fn(answers.check ?? (async (): Promise<ChannelCheck> => ({ ok: true, outcome: { state: 'pending' } })))
    const onSubmit = renderWizard({ initial: shop, startChannelConnection: start, checkChannelConnection: check, ...props })
    return { start, check, onSubmit }
  }

  async function clickConnect(name = 'Conectar con TikTok') {
    fireEvent.click(screen.getByRole('button', { name }))
    await flush()
  }

  // Fake timers everywhere: the poll and the countdown are the behaviour under test, so the
  // suite advances time instead of waiting for it.
  async function flush() {
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
  }

  async function advance(ms: number) {
    await act(async () => { await vi.advanceTimersByTimeAsync(ms) })
  }

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('reads an unverified channel as an account, with connecting as its primary action', () => {
    renderChannel()

    const block = account()
    expect(within(block).getByText('@livefy_tienda_uno')).toBeTruthy()
    expect(within(block).getByText('Sin verificar')).toBeTruthy()
    // The portrait is the account's first letter, never an image that could fail to load.
    const portrait = block.querySelector('[data-slot="shop-channel-portrait"]') as HTMLElement
    expect(portrait.textContent).toBe('L')
    expect(portrait.getAttribute('aria-hidden')).toBe('true')
    expect(block.querySelector('img')).toBeNull()
    // Connecting is the block's primary action; «Cambiar» stays available as the secondary one.
    const connect = within(block).getByRole('button', { name: 'Conectar con TikTok' })
    expect(connect.className).toContain('bg-primary')
    expect(within(block).getByRole('button', { name: 'Cambiar' })).toBeTruthy()
  })

  it('never starts a second poll while one is still in flight', async () => {
    // Overlapping polls let a slower answer repaint the block after a real verification: TikTok
    // answers `utilised` once the code is consumed. One poll in flight at a time is what keeps
    // the answer that verified from being overwritten.
    let resolveFirst: (answer: ChannelCheck) => void = () => undefined
    const first = new Promise<ChannelCheck>(resolve => { resolveFirst = resolve })
    const { check } = renderChannel({ check: () => first })

    await clickConnect()
    await advance(3000)
    await advance(3000)

    expect(check).toHaveBeenCalledTimes(1)

    await act(async () => {
      resolveFirst({ ok: true, outcome: { state: 'verified', handle: 'livefy_tienda_uno', displayName: 'Livefy Tienda Uno', verifiedAt: NOW } })
      await Promise.resolve()
    })
    expect(within(account()).getByText('Verificado')).toBeTruthy()
  })

  it('refuses to verify while the declared handle has unsaved changes', async () => {
    // Found by using the app: the backend compares against the channel the shop stored, never the
    // form, so verifying before saving answered «no coincide» naming the handle the owner had just
    // replaced. The action is disabled until the change is saved, and the row says why.
    renderChannel({}, { initial: { ...shop, tiktokBotHandle: 'livefy_tienda_uno' } })

    fireEvent.click(within(account()).getByRole('button', { name: 'Cambiar' }))
    const input = screen.getByRole('textbox', { name: CHANNEL })
    fireEvent.change(input, { target: { value: 'otra.cuenta' } })
    fireEvent.blur(input)

    const connect = within(account()).getByRole('button', { name: 'Conectar con TikTok' }) as HTMLButtonElement
    expect(connect.disabled).toBe(true)
    expect(within(account()).getByText(/Guardá la tienda para verificar esta cuenta/)).toBeTruthy()
  })

  it('enables the verification again once the field names the stored channel', () => {
    renderChannel({}, { initial: { ...shop, tiktokBotHandle: 'livefy_tienda_uno' } })

    fireEvent.click(within(account()).getByRole('button', { name: 'Cambiar' }))
    const input = screen.getByRole('textbox', { name: CHANNEL })
    fireEvent.change(input, { target: { value: 'OTRA.cuenta' } })
    fireEvent.blur(input)
    expect((within(account()).getByRole('button', { name: 'Conectar con TikTok' }) as HTMLButtonElement).disabled).toBe(true)

    fireEvent.click(within(account()).getByRole('button', { name: 'Cambiar' }))
    fireEvent.change(screen.getByRole('textbox', { name: CHANNEL }), { target: { value: 'livefy_tienda_uno' } })
    fireEvent.blur(screen.getByRole('textbox', { name: CHANNEL }))

    expect((within(account()).getByRole('button', { name: 'Conectar con TikTok' }) as HTMLButtonElement).disabled).toBe(false)
    expect(within(account()).queryByText(/Guardá la tienda para verificar esta cuenta/)).toBeNull()
  })

  it('shows the account as an identity once TikTok confirms it, with its audit line', () => {
    renderChannel({}, {
      initial: { ...shop, tiktokDisplayName: 'Livefy Tienda Uno', tiktokVerifiedAt: NOW },
    })

    const block = account()
    expect(within(block).getByText('@livefy_tienda_uno')).toBeTruthy()
    expect(within(block).getByText('Livefy Tienda Uno')).toBeTruthy()
    expect(within(block).getByText('Verificado')).toBeTruthy()
    expect(within(block).getByText(VERIFIED)).toBeTruthy()
    // The name lives on the portrait too, as the account's first letter.
    expect((block.querySelector('[data-slot="shop-channel-portrait"]') as HTMLElement).textContent).toBe('L')
  })

  it('collapses the field into the account when the handle is left, unverified', () => {
    // Agreed with the human: leaving the field is finishing the edit, so the channel becomes the
    // account the block shows — without a verification, because none happened.
    renderChannel({}, { initial: { ...shop, tiktokBotHandle: null } })

    const input = screen.getByRole('textbox', { name: CHANNEL })
    fireEvent.change(input, { target: { value: 'mundokawaii.col' } })
    fireEvent.blur(input)

    const block = account()
    expect(within(block).getByText('@mundokawaii.col')).toBeTruthy()
    expect(within(block).getByText('Sin verificar')).toBeTruthy()
    expect(within(block).queryByText(VERIFIED)).toBeNull()
    expect(within(block).getByRole('button', { name: 'Conectar con TikTok' })).toBeTruthy()
    expect(screen.queryByRole('textbox', { name: CHANNEL })).toBeNull()
  })

  it('keeps the field open when it is left empty, because a shop cannot lose its channel', () => {
    renderChannel({}, { initial: { ...shop, tiktokBotHandle: null } })

    const input = screen.getByRole('textbox', { name: CHANNEL })
    fireEvent.change(input, { target: { value: '   ' } })
    fireEvent.blur(input)

    expect(screen.getByRole('textbox', { name: CHANNEL })).toBeTruthy()
    expect(screen.getByText('Ingresá el canal de TikTok de la tienda.', { selector: '#shop-channel-error' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Conectar con TikTok' })).toBeNull()
  })

  it('keeps the field open when it is left with a handle the backend would refuse', () => {
    renderChannel({}, { initial: { ...shop, tiktokBotHandle: null } })

    const input = screen.getByRole('textbox', { name: CHANNEL })
    fireEvent.change(input, { target: { value: 'balespi-import' } })
    fireEvent.blur(input)

    expect(screen.getByRole('textbox', { name: CHANNEL })).toBeTruthy()
    expect(screen.getByText('Usá entre 2 y 24 caracteres con letras, números, punto o guion bajo, y al menos una letra o número.', { selector: '#shop-channel-error' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Conectar con TikTok' })).toBeNull()
  })

  it('stops claiming the previous verification once the handle names another account', () => {
    renderChannel({}, {
      initial: { ...shop, tiktokDisplayName: 'Livefy Tienda Uno', tiktokVerifiedAt: NOW },
    })

    fireEvent.click(within(account()).getByRole('button', { name: 'Cambiar' }))
    const input = screen.getByRole('textbox', { name: CHANNEL })
    fireEvent.change(input, { target: { value: 'otra.cuenta' } })
    fireEvent.blur(input)

    const block = account()
    expect(within(block).getByText('@otra.cuenta')).toBeTruthy()
    expect(within(block).getByText('Sin verificar')).toBeTruthy()
    expect(within(block).queryByText(VERIFIED)).toBeNull()
    expect(within(block).queryByText('Verificado')).toBeNull()
  })

  it('keeps the confirmed name when the stored handle carries TikTok’s own casing', () => {
    // The verification writes TikTok's casing back, and the form still holds the one that was
    // typed: the account is the same one, so its name is still the one to show.
    renderChannel({}, {
      initial: {
        ...shop,
        tiktokBotHandle: 'Livefy_Tienda_Uno',
        tiktokDisplayName: 'Livefy Tienda Uno',
        tiktokVerifiedAt: NOW,
      },
    })

    expect(within(account()).getByText('Livefy Tienda Uno')).toBeTruthy()
  })

  it('keeps the account readable while the code is being asked for', async () => {
    let answer!: (started: ChannelStart) => void
    renderChannel({ start: () => new Promise<ChannelStart>(resolve => { answer = resolve }) })

    fireEvent.click(screen.getByRole('button', { name: 'Conectar con TikTok' }))
    await flush()

    const waiting = screen.getByRole('button', { name: /esperando a tiktok/i })
    expect((waiting as HTMLButtonElement).disabled).toBe(true)
    expect(waiting.querySelector('[data-slot="spinner"]')).not.toBeNull()
    // The account does not vanish while it is being connected, and no QR is claimed yet.
    expect(within(account()).getByText('@livefy_tienda_uno')).toBeTruthy()
    expect(within(account()).getByText('Autorizando')).toBeTruthy()
    expect(scanImage()).toBeNull()

    await act(async () => {
      answer({ ok: true, scanUrl: SCAN_URL, expiresAt: NOW + WINDOW_MS })
      await vi.advanceTimersByTimeAsync(0)
    })

    expect(within(account()).getByText('Esperando escaneo')).toBeTruthy()
  })

  it('opens the QR inside the block, drawn from the URL the backend returned, and counts its window', async () => {
    const { start } = renderChannel()

    await clickConnect()

    // The action takes no arguments: the shop and the channel come from the session (S7, S8).
    expect(start).toHaveBeenCalledTimes(1)
    expect(start.mock.calls[0]).toHaveLength(0)

    const image = scanImage() as HTMLImageElement
    expect(image.tagName).toBe('IMG')
    expect(image.getAttribute('alt')).toContain('QR')
    // The same code the renderer draws, from exactly the URL that arrived: an image that was not
    // derived from `scanUrl` would not match this byte for byte.
    const svg = await QRCode.toString(SCAN_URL, { type: 'svg', margin: 1 })
    expect(image.getAttribute('src')).toBe(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`)
    expect(within(account()).getByText('Escaneá este código con la app de TikTok')).toBeTruthy()
    expect(within(account()).getByText(COUNTDOWN)).toBeTruthy()
    expect(within(account()).getByText('Esperando escaneo')).toBeTruthy()

    // The countdown comes from TikTok's own `expiresAt`, not from a duration assumed here.
    await advance(1000)
    expect(within(account()).getByText('Te quedan 3:02 para escanearlo.')).toBeTruthy()
  })

  it('polls while waiting and stops the timer on the verified outcome', async () => {
    const check = vi.fn()
      .mockResolvedValueOnce({ ok: true, outcome: { state: 'scanned' } })
      .mockResolvedValueOnce({
        ok: true,
        outcome: { state: 'verified', handle: 'livefy_tienda_uno', displayName: 'Livefy Tienda Uno', verifiedAt: NOW },
      })
    renderChannel({ check })

    await clickConnect()
    // Nothing is polled before the first interval: opening the QR is not a poll.
    expect(check).not.toHaveBeenCalled()

    await advance(2500)
    expect(check).toHaveBeenCalledTimes(1)
    // The scan reached TikTok and the phone is confirming: still the same QR, said out loud.
    expect(within(account()).getByText('Confirmá en TikTok')).toBeTruthy()
    expect(within(account()).getByText('Escaneaste el código: confirmá en TikTok')).toBeTruthy()
    expect(scanImage()).not.toBeNull()

    await advance(2500)
    expect(check).toHaveBeenCalledTimes(2)
    expect(within(account()).getByText('Verificado')).toBeTruthy()
    expect(within(account()).getByText(VERIFIED)).toBeTruthy()
    // The QR and its window are gone with the wait.
    expect(scanImage()).toBeNull()

    // A terminal outcome clears the timer: nothing keeps polling a connection that finished.
    await advance(30_000)
    expect(check).toHaveBeenCalledTimes(2)
  })

  it('keeps the same QR alive on the two codes the backend marks retryable', async () => {
    const check = vi.fn()
      .mockResolvedValueOnce({ ok: false, code: 'tiktok-check-failed', retryable: true })
      .mockResolvedValueOnce({ ok: false, code: 'tiktok-unavailable', retryable: true })
      .mockResolvedValue({
        ok: true,
        outcome: { state: 'verified', handle: 'livefy_tienda_uno', displayName: 'Livefy Tienda Uno', verifiedAt: NOW },
      })
    renderChannel({ check })

    await clickConnect()

    await advance(2500)
    expect(check).toHaveBeenCalledTimes(1)
    // TikTok could not answer yet, so the screen neither abandons the scan nor accuses anyone.
    expect(within(account()).getByText('Esperando escaneo')).toBeTruthy()
    expect(scanImage()).not.toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()

    await advance(2500)
    expect(check).toHaveBeenCalledTimes(2)
    expect(scanImage()).not.toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()

    await advance(2500)
    expect(within(account()).getByText('Verificado')).toBeTruthy()
  })

  it('clears the poll when the screen goes away', async () => {
    const start = vi.fn(async () => ({ ok: true as const, scanUrl: SCAN_URL, expiresAt: NOW + WINDOW_MS }))
    const check = vi.fn(async (): Promise<ChannelCheck> => ({ ok: true, outcome: { state: 'pending' } }))
    const { unmount } = render(
      <ShopWizard
        initial={shop}
        categories={categories}
        paymentMethods={paymentMethods}
        dialCodes={dialCodes}
        onSubmit={vi.fn()}
        startChannelConnection={start}
        checkChannelConnection={check}
      />,
    )

    await clickConnect()
    expect(scanImage()).not.toBeNull()

    unmount()
    await advance(30_000)

    // Unmounting without anything else is the ordinary way this screen ends: no timer survives it.
    expect(check).not.toHaveBeenCalled()
  })

  it('stops at the code the backend answered as expired and offers a new one', async () => {
    const check = vi.fn(async (): Promise<ChannelCheck> => ({ ok: false, code: 'tiktok-qr-expired', retryable: false }))
    // The second attempt is a different code: a new ticket, never the expired one on screen.
    const NEXT_URL = 'https://www.tiktok.com/login/qr?authType=1&client_ticket=ticket_2'
    const start = vi.fn()
      .mockImplementationOnce(async (): Promise<ChannelStart> => ({ ok: true, scanUrl: SCAN_URL, expiresAt: NOW + WINDOW_MS }))
      .mockImplementationOnce(async (): Promise<ChannelStart> => ({ ok: true, scanUrl: NEXT_URL, expiresAt: NOW + WINDOW_MS }))
    renderChannel({ start, check })

    await clickConnect()
    const first = (scanImage() as HTMLImageElement).getAttribute('src')
    await advance(2500)

    const alert = screen.getByRole('alert')
    expect(within(alert).getByText(tiktokConnectionMessage('tiktok-qr-expired'))).toBeTruthy()
    expect(within(account()).getByText('Venció el código')).toBeTruthy()
    // The dead QR is gone and the way forward is a new one, not a retry of the same code.
    expect(scanImage()).toBeNull()
    expect(within(account()).getByRole('button', { name: 'Generar otro' })).toBeTruthy()

    await clickConnect('Generar otro')

    expect(start).toHaveBeenCalledTimes(2)
    expect(scanImage()).not.toBeNull()
    // The new code is the new URL's, not the expired one still in memory.
    const second = (scanImage() as HTMLImageElement).getAttribute('src')
    const svg = await QRCode.toString(NEXT_URL, { type: 'svg', margin: 1 })
    expect(second).toBe(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`)
    expect(second).not.toBe(first)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('ends the wait on its own when the measured window runs out', async () => {
    // TikTok never answers and the QR ages out: the screen does not count below zero or wait
    // forever, because the backend's own instant is past.
    renderChannel()

    await clickConnect()
    await advance(WINDOW_MS)

    expect(within(account()).getByText('Venció el código')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Generar otro' })).toBeTruthy()
    expect(scanImage()).toBeNull()
  })

  it('names both handles when the connected account is not the declared channel, and changes nothing', async () => {
    const { onSubmit } = renderChannel({
      check: async () => ({ ok: false, code: 'tiktok-handle-mismatch', connected: 'otra.cuenta', declared: 'livefy_tienda_uno', retryable: false }),
    })

    await clickConnect()
    await advance(2500)

    const alert = screen.getByRole('alert')
    expect(within(alert).getByText('La tienda declara @livefy_tienda_uno')).toBeTruthy()
    expect(within(alert).getByText(/@otra\.cuenta/)).toBeTruthy()
    // The conflict is visible and nothing else moved: the declared channel is still the value the
    // block shows, the badge says the accounts do not match, and no save was emitted.
    expect(within(account()).getByText('@livefy_tienda_uno')).toBeTruthy()
    expect(within(account()).getByText('No coincide')).toBeTruthy()
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('paints the missing profile permission as a destructive reason and claims no verification', async () => {
    renderChannel({ check: async () => ({ ok: false, code: 'tiktok-scope-missing', retryable: false }) })

    await clickConnect()
    await advance(2500)

    const alert = screen.getByRole('alert')
    expect(within(alert).getByText('TikTok no dio el permiso de perfil')).toBeTruthy()
    expect(within(alert).getByText(tiktokConnectionMessage('tiktok-scope-missing'))).toBeTruthy()
    // Nothing was proven, so the badge goes back to unverified and the action is a retry.
    expect(within(account()).getByText('Sin verificar')).toBeTruthy()
    expect(within(account()).getByRole('button', { name: 'Reintentar' })).toBeTruthy()
  })

  it.each([
    ['tiktok-not-configured', 'Reconectar'],
    ['tiktok-qr-failed', 'Reintentar'],
    ['tiktok-qr-url-invalid', 'Reconectar'],
    ['tiktok-token-key-missing', 'Reconectar'],
  ] as const)('paints the reason when the QR cannot even be asked for (%s)', async (code, action) => {
    renderChannel({ start: async () => ({ ok: false, code, retryable: false }) })

    await clickConnect()

    const alert = screen.getByRole('alert')
    expect(within(alert).getByText(tiktokConnectionMessage(code))).toBeTruthy()
    // No code was handed out, so none is drawn and nothing was verified.
    expect(scanImage()).toBeNull()
    expect(within(account()).getByText('Sin verificar')).toBeTruthy()
    expect(within(account()).getByRole('button', { name: action })).toBeTruthy()
  })

  it('keeps a proven account and its audit when TikTok stops answering for it', async () => {
    renderChannel(
      { check: async () => ({ ok: false, code: 'tiktok-access-revoked', retryable: false }) },
      { initial: { ...shop, tiktokDisplayName: 'Livefy Tienda Uno', tiktokVerifiedAt: NOW } },
    )

    await clickConnect('Reconectar')
    await advance(2500)

    screen.getByRole('alert')
    // The verification did happen, so its date stays; only the state changes.
    expect(within(account()).getByText('Hay que reconectar')).toBeTruthy()
    expect(within(account()).getByText(VERIFIED)).toBeTruthy()
    expect(within(account()).getByText('@livefy_tienda_uno')).toBeTruthy()
  })

  it('leaves the declared handle and the saved shop untouched when the attempt fails', async () => {
    const { onSubmit } = renderChannel({ check: async () => ({ ok: false, code: 'tiktok-unavailable', retryable: false }) })

    await clickConnect()
    await advance(2500)
    screen.getByRole('alert')

    expect(within(account()).getByText('@livefy_tienda_uno')).toBeTruthy()
    expect(onSubmit).not.toHaveBeenCalled()
    // Editing still opens on the stored value: the failed attempt rewrote nothing.
    fireEvent.click(screen.getByRole('button', { name: 'Cambiar' }))
    expect((screen.getByLabelText(CHANNEL) as HTMLInputElement).value).toBe('livefy_tienda_uno')
  })

  it('opens the field T2 already had, so declaring by hand stays an explicit path', () => {
    renderChannel()

    fireEvent.click(screen.getByRole('button', { name: 'Escribí el handle y verificalo después' }))

    const input = screen.getByLabelText(CHANNEL) as HTMLInputElement
    expect(input.value).toBe('livefy_tienda_uno')
    expect(document.activeElement).toBe(input)
    expect(screen.queryByRole('button', { name: 'Conectar con TikTok' })).toBeNull()
  })

  it('never blocks «Continuar» on a channel that is not verified', () => {
    const { onSubmit } = renderChannel()

    expect(within(account()).getByText('Sin verificar')).toBeTruthy()

    next()

    expect(screen.getByText('Paso 2 de 4')).toBeTruthy()
    expect(onSubmit).not.toHaveBeenCalled()
  })
})

// Every code the backend can answer with has its own sentence, and no two share one: the map is
// closed and typed, so a code without copy breaks the typecheck instead of reaching the operator
// as a generic message.
describe('shop wizard — la copia de la conexión', () => {
  const sentences: Array<[TiktokCode, string]> = [
    ['tiktok-not-configured', 'Este entorno no tiene configuradas las credenciales de TikTok, así que no pudimos generar el código. El canal declarado no cambió.'],
    ['tiktok-token-key-missing', 'TikTok autorizó la cuenta, pero este entorno no tiene la llave para guardar el acceso, así que no guardamos nada. Avisá al equipo de Livefy: el canal declarado no cambió.'],
    ['tiktok-qr-failed', 'TikTok no nos dio un código para escanear. No se guardó nada: el canal sigue siendo el declarado.'],
    ['tiktok-qr-url-invalid', 'TikTok devolvió un código que no pudimos usar. No se guardó nada: probá de nuevo en un momento.'],
    ['tiktok-qr-expired', 'El código venció. Generá otro y escanealo con la app de TikTok: el canal declarado no cambió.'],
    ['tiktok-qr-used', 'Ese código ya se había usado. Generá otro para conectar la cuenta: el canal declarado no cambió.'],
    ['tiktok-check-failed', 'TikTok no nos respondió lo que esperábamos del código. Seguimos esperando el escaneo: no se guardó nada todavía.'],
    ['tiktok-ticket-mismatch', 'La confirmación que llegó no era de este código, así que la rechazamos. No se guardó nada: generá otro y volvé a escanear.'],
    ['tiktok-code-missing', 'TikTok confirmó el escaneo pero no nos entregó el código de la cuenta. No se guardó nada: generá otro y volvé a intentar.'],
    ['tiktok-exchange-failed', 'TikTok no nos dio el acceso a la cuenta que escaneaste. No se guardó nada: el canal declarado no cambió.'],
    ['tiktok-scope-missing', 'TikTok no dio el permiso de perfil (user.info.profile), y sin ese permiso no hay handle que leer. No se guardó nada: el canal sigue siendo el declarado.'],
    ['tiktok-token-invalid', 'TikTok no aceptó el acceso que nos dio para leer la cuenta. Reconectá la cuenta: el canal declarado no cambió.'],
    ['tiktok-access-revoked', 'TikTok ya no nos deja leer la cuenta conectada: el dueño la revocó o el acceso venció. Reconectala cuando puedas; el canal declarado no cambió.'],
    ['tiktok-unavailable', 'No pudimos hablar con TikTok ahora mismo. No se guardó nada: el canal sigue siendo el declarado y podés reintentar.'],
    ['shop-not-found', 'No encontramos tu tienda. Recargá la pantalla.'],
    ['shop-channel-missing', 'La tienda todavía no declara un canal. Escribí el handle y guardá la tienda antes de verificar.'],
    ['tiktok-connection-missing', 'No hay un código esperando respuesta. Generá uno nuevo y escanealo con la app de TikTok.'],
    ['shop-channel-changed', 'El canal de la tienda cambió mientras esperábamos el escaneo, así que no guardamos nada. Generá otro código con el canal guardado.'],
    ['tiktok-handle-mismatch', 'La cuenta que escaneaste no es la que declara la tienda, así que no guardamos nada.'],
  ]

  it.each(sentences)('gives %s its own sentence', (code, sentence) => {
    expect(tiktokConnectionMessage(code)).toBe(sentence)
  })

  it('never repeats a sentence across two codes', () => {
    expect(new Set(sentences.map(([, sentence]) => sentence)).size).toBe(sentences.length)
  })
})

describe('shop wizard — step 2 · Cómo te pagan', () => {
  it('blocks advancing without a payment method', () => {
    const onSubmit = renderWizard()
    fillStoreStep()
    next()

    next()

    expect(verdict(screen.getByRole('button', { name: /nequi/i }), 'Elegí al menos un medio de pago.')).toBeTruthy()
    expect(screen.getByText('Paso 2 de 4')).toBeTruthy()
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

    expect(screen.getByText('Paso 3 de 4')).toBeTruthy()
  })

  it('blocks step 2 while a selected method has no datum', () => {
    renderWizard()
    fillStoreStep()
    next()

    choosePayment(/nequi/i)
    next()

    expect(verdict(screen.getByLabelText('Tu Nequi'), 'Ingresá el dato de Nequi.')).toBeTruthy()
    expect(screen.getByText('Paso 2 de 4')).toBeTruthy()
  })

  it('reveals the Bre-B key and refuses to advance without it', () => {
    renderWizard()
    fillStoreStep()
    next()

    choosePayment(/llave bre-b/i)
    expect(screen.getByLabelText('Tu llave Bre-B')).toBeTruthy()
    next()

    expect(verdict(screen.getByLabelText('Tu llave Bre-B'), 'Ingresá el dato de Llave Bre-B.')).toBeTruthy()
    expect(screen.getByText('Paso 2 de 4')).toBeTruthy()
  })

  it('rejects a Bre-B key shorter than three characters and accepts the boundary', () => {
    renderWizard()
    fillStoreStep()
    next()

    choosePayment(/llave bre-b/i)
    fireEvent.change(screen.getByLabelText('Tu llave Bre-B'), { target: { value: 'ab' } })
    next()

    expect(verdict(screen.getByLabelText('Tu llave Bre-B'), 'Revisá la llave: usá entre 3 y 40 caracteres, sin espacios.')).toBeTruthy()
    expect(screen.getByText('Paso 2 de 4')).toBeTruthy()

    fireEvent.change(screen.getByLabelText('Tu llave Bre-B'), { target: { value: 'abc' } })
    next()

    expect(screen.getByText('Paso 3 de 4')).toBeTruthy()
  })

  it('rejects a phone datum outside its digit range and accepts the boundary', () => {
    renderWizard()
    fillStoreStep()
    next()

    choosePayment(/nequi/i)
    fireEvent.change(screen.getByLabelText('Tu Nequi'), { target: { value: '123456' } })
    next()

    expect(verdict(screen.getByLabelText('Tu Nequi'), 'Usá entre 7 y 15 dígitos.')).toBeTruthy()
    expect(screen.getByText('Paso 2 de 4')).toBeTruthy()

    fireEvent.change(screen.getByLabelText('Tu Nequi'), { target: { value: '1234567' } })
    next()

    expect(screen.getByText('Paso 3 de 4')).toBeTruthy()
  })

  it('rejects an account datum outside its length and accepts the boundary', () => {
    renderWizard()
    fillStoreStep()
    next()

    choosePayment(/transferencia a cuenta de ahorros/i)
    fireEvent.change(screen.getByLabelText('Tu cuenta'), { target: { value: '1234' } })
    next()

    expect(verdict(screen.getByLabelText('Tu cuenta'), 'Revisá la cuenta: usá entre 5 y 60 caracteres con letras, números, espacios y ".-#".')).toBeTruthy()
    expect(screen.getByText('Paso 2 de 4')).toBeTruthy()

    fireEvent.change(screen.getByLabelText('Tu cuenta'), { target: { value: '12345' } })
    next()

    expect(screen.getByText('Paso 3 de 4')).toBeTruthy()
  })
})

describe('shop wizard — step 3 · Contacto', () => {
  it('blocks the way to the save without a valid WhatsApp number', () => {
    const onSubmit = renderWizard()
    fillStoreStep()
    next()
    choosePayment(/nequi/i)
    fireEvent.change(screen.getByLabelText('Tu Nequi'), { target: { value: '3005089676' } })
    next()

    // S10: the save is on the last step, so Contacto is what guards the way to it. A number this step
    // refuses never reaches the step that saves.
    expect(screen.queryByRole('button', { name: 'Guardar tienda' })).toBeNull()
    next()
    expect(verdict(screen.getByLabelText('Número de WhatsApp'), 'Ingresá un WhatsApp de contacto: entre 7 y 15 dígitos.')).toBeTruthy()

    fireEvent.change(screen.getByLabelText('Número de WhatsApp'), { target: { value: '123' } })
    next()

    expect(verdict(screen.getByLabelText('Número de WhatsApp'), 'Ingresá un WhatsApp de contacto: entre 7 y 15 dígitos.')).toBeTruthy()
    expect(screen.getByText('Paso 3 de 4')).toBeTruthy()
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
    // The last step is the one that saves (S10).
    next()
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
      // S10: this screen is the alta, so the position it never touched travels with the shop it creates:
      // «al pie», the same value the backend reads for a shop that declared none.
      overlayAnchor: 'footer',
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
    // The last step is the one that saves (S10).
    next()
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
      overlayAnchor: 'footer',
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

    // The step guards the way to the save, and it says why it does not open.
    next()
    expect(verdict(screen.getByLabelText('Número de WhatsApp'), 'Ingresá un WhatsApp de contacto: entre 7 y 15 dígitos.')).toBeTruthy()

    // The message describes the value that failed; a corrected number must not keep it.
    fireEvent.change(screen.getByLabelText('Número de WhatsApp'), { target: { value: '3005089676' } })
    expect(screen.queryByText('Ingresá un WhatsApp de contacto: entre 7 y 15 dígitos.')).toBeNull()
    expect(screen.getByLabelText('Número de WhatsApp').getAttribute('aria-invalid')).toBeNull()

    // Corrected, the way to the last step opens.
    next()
    expect(screen.getByText('Paso 4 de 4')).toBeTruthy()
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
    expect(screen.getByText('Paso 3 de 4')).toBeTruthy()
    expect(screen.queryByText(/300 400 0001/)).toBeNull()
  })
})

// S10 (issue #98, T9): the two sections of the live left step 1 and became a step of their own — the
// fourth, after Contacto. The indicator counts the array's steps, the save travels to the last step, and
// the step declares no field, so it never blocks: an untouched step is a saved shop at the foot.
describe('shop wizard — paso 4 · Cómo se ve tu live', () => {
  const LEGEND = 'Cómo se ve tu live'
  const LEAD = 'Qué ve el seguidor mientras ofrecés un producto. Se puede cambiar cuando quieras; nada de esto es obligatorio.'
  const PRODUCTO = 'Producto en pantalla'
  const DIRECCION = 'Dirección para conectar tu programa'
  const GENERATED = 'La dirección se genera cuando guardes la tienda. En cuanto exista, aparece acá para copiarla.'

  function anchorSection() {
    return document.querySelector('[data-slot="overlay-anchor-section"]') as HTMLElement | null
  }

  function linkSection() {
    return document.querySelector('[data-slot="overlay-link-section"]') as HTMLElement | null
  }

  // A shop that already exists: the position it stored, its address, and the two writes the host owns.
  // The store is held here so "untouched" can be read as the value that stayed in it.
  function renderExisting(props: Partial<Parameters<typeof ShopWizard>[0]> = {}) {
    const stored: { anchor: OverlayAnchor } = { anchor: 'footer' }
    const save = vi.fn(async (anchor: OverlayAnchor) => { stored.anchor = anchor })
    const onSubmit = renderWizard({
      initial: shop,
      overlayAnchor: stored.anchor,
      onOverlayAnchorChange: save,
      overlayLink: { state: 'ready', url: 'http://127.0.0.1:4391/overlay?token=9f2c' },
      onRotateOverlayLink: vi.fn(async () => 'http://127.0.0.1:4391/overlay?token=a71e'),
      ...props,
    })
    return { onSubmit, save, stored }
  }

  // The count is the array's, never a literal: the sentence, the bar and the label list all read it from
  // the same place, so a fifth step cannot leave «de 4» behind in one of them.
  it('counts the steps it offers in every place that says how many there are', () => {
    renderWizard()

    expect(screen.getByText('Paso 1 de 4')).toBeTruthy()
    const bar = screen.getByRole('progressbar')
    expect(bar.getAttribute('aria-valuemax')).toBe('4')
    expect(bar.getAttribute('aria-valuetext')).toBe('Paso 1 de 4 · Tu tienda')
    const labels = screen.getByRole('list', { name: 'Pasos de la configuración' }).querySelectorAll('li')
    expect([...labels].map(item => item.textContent)).toEqual([
      '1 · Tu tienda',
      '2 · Cómo te pagan',
      '3 · Contacto',
      '4 · Cómo se ve tu live',
    ])
  })

  it('paints both sections on step 4 and neither of them on step 1', () => {
    renderExisting()

    // Step 1 is what it was before the move: the shop's identity, none of the live's settings.
    expect(anchorSection()).toBeNull()
    expect(linkSection()).toBeNull()

    next()
    next()
    next()

    expect(screen.getByText('Paso 4 de 4')).toBeTruthy()
    expect(screen.getByRole('heading', { level: 2, name: LEGEND })).toBeTruthy()
    expect(screen.getByText(LEAD)).toBeTruthy()
    // The two sections are the step's own legends, named the way the operator reads them.
    expect(anchorSection()?.querySelector('[data-slot="field-legend"]')?.textContent).toBe(PRODUCTO)
    expect(linkSection()?.querySelector('[data-slot="field-legend"]')?.textContent).toBe(DIRECCION)
  })

  it('advances from Contacto and saves from step 4, which is now the last one', () => {
    const { onSubmit } = renderExisting()

    // The save is not on any earlier step: Contacto hands the last step the decision.
    for (const position of ['Paso 1 de 4', 'Paso 2 de 4', 'Paso 3 de 4']) {
      expect(screen.getByText(position)).toBeTruthy()
      expect(screen.queryByRole('button', { name: 'Guardar tienda' })).toBeNull()
      next()
    }

    expect(screen.getByText('Paso 4 de 4')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Atrás' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Guardar tienda' }))

    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ name: 'Tienda Uno', tiktokBotHandle: 'livefy_tienda_uno' })
  })

  it('never blocks the save, and a step left untouched keeps the position at the foot', () => {
    const { onSubmit, save, stored } = renderExisting()
    next()
    next()
    next()

    // Nothing on this step is required: the hint reassures instead of naming a requirement, and the
    // position opens on the one the backend reads when a shop declared none.
    expect(hintText('Podés editarlo después.')).toBeTruthy()
    expect(screen.getByRole('radio', { name: 'Al pie' }).getAttribute('aria-checked')).toBe('true')

    fireEvent.click(screen.getByRole('button', { name: 'Guardar tienda' }))

    // The save is the shop's, not the position's: an untouched step writes no setting and stays at the
    // foot, which is what the overlay page reads for a shop that never declared one.
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(save).not.toHaveBeenCalled()
    expect(stored.anchor).toBe('footer')
    expect(Object.hasOwn(onSubmit.mock.calls[0][0], 'overlayAnchor')).toBe(false)
    expect(screen.getByText('Paso 4 de 4')).toBeTruthy()
  })

  // The name the sections carry in code and in the README is the technical identifier; it is not copy.
  it('never says «overlay» in the copy the operator reads', () => {
    renderExisting()
    next()
    next()
    next()

    for (const section of [anchorSection(), linkSection()]) {
      expect((section as HTMLElement).textContent ?? '').not.toMatch(/overlay/i)
    }
    // The address itself carries the word in its path — it is a URL, not a sentence.
    expect((document.querySelector('form') as HTMLElement).textContent ?? '').not.toMatch(/overlay/i)
  })

  // The alta: the shop does not exist yet, so the last step has no token and no address to copy.
  it('says the address is generated on save in the alta, instead of painting an empty field', () => {
    renderWizard({ initial: null })
    fillStoreStep()
    next()
    choosePayment(/nequi/i)
    fireEvent.change(screen.getByLabelText('Tu Nequi'), { target: { value: '3005089676' } })
    next()
    fireEvent.change(screen.getByLabelText('Número de WhatsApp'), { target: { value: '3001234567' } })
    next()

    const group = linkSection() as HTMLElement
    expect(within(group).getByRole('status').textContent).toBe(GENERATED)
    expect(screen.queryByLabelText('Dirección para el codificador')).toBeNull()
    expect(within(group).queryByRole('button', { name: 'Copiar' })).toBeNull()
    // The step still saves: the address is a fact of the shop the save is about to create.
    expect(screen.getByRole('button', { name: 'Guardar tienda' })).toBeTruthy()
  })
})

// S10 (issue #98, T9): in the alta the shop does not exist yet, so the position cannot be written the
// moment it is chosen — it is held by the screen and travels in the save that creates the shop. The
// section, the four rows, the picture and the copy are the ones the edit path paints: what changes is
// only who stores the choice.
describe('shop wizard — el alta elige la posición que la tienda guarda', () => {
  const DESCRIPTION = 'Dónde aparece el producto que estás ofreciendo, dentro del live que ven tus seguidores.'
  const NOTE = 'El producto en pantalla se agrega al programa con el que transmitís como una fuente más y se ajusta al tamaño del video. No se arrastra ni se agranda: la posición la decide esta elección.'
  const OPTIONS = ['Al pie', 'Arriba al centro', 'Arriba a la izquierda', 'Arriba a la derecha']

  function section() {
    const found = document.querySelector('[data-slot="overlay-anchor-section"]') as HTMLElement | null
    if (!found) throw new Error('el alta no pinta la sección «Producto en pantalla»')
    return found
  }

  function preview() {
    return section().querySelector('[data-slot="overlay-anchor-preview"]') as HTMLElement
  }

  function radio(name: string) {
    return screen.getByRole('radio', { name }) as HTMLElement
  }

  // The row is a label and the browser forwards its click to the primitive's own input, which is the
  // user path this suite exercises for the edit screen too.
  function choose(name: string) {
    fireEvent.click(radio(name).closest('label') as HTMLElement)
  }

  // A first run, walked the way an operator walks it: the shop does not exist until the last step saves.
  function renderAlta() {
    const onSubmit = vi.fn()
    render(<ShopWizard
      initial={null}
      categories={categories}
      paymentMethods={paymentMethods}
      dialCodes={dialCodes}
      onSubmit={onSubmit}
    />)
    fillStoreStep()
    next()
    choosePayment(/nequi/i)
    fireEvent.change(screen.getByLabelText('Tu Nequi'), { target: { value: '3005089676' } })
    next()
    fireEvent.change(screen.getByLabelText('Número de WhatsApp'), { target: { value: '3001234567' } })
    next()
    return onSubmit
  }

  it('paints «Producto en pantalla» exactly as the edit path does, with the four positions', () => {
    renderAlta()

    expect(screen.getByText('Paso 4 de 4')).toBeTruthy()
    const group = section()
    expect(within(group).getByText('Producto en pantalla')).toBeTruthy()
    expect(within(group).getByText(DESCRIPTION)).toBeTruthy()
    expect(within(group).getByText(NOTE)).toBeTruthy()
    for (const name of OPTIONS) expect(within(group).getByText(name)).toBeTruthy()
    expect(within(group).getAllByRole('radio')).toHaveLength(4)
    // Nothing is chosen yet, so the picture sits where a shop that declared no anchor is read: at the foot.
    expect(radio('Al pie').getAttribute('aria-checked')).toBe('true')
    expect(preview().getAttribute('data-anchor')).toBe('footer')
  })

  it('sends the position the alta chose in the save that creates the shop', () => {
    const onSubmit = renderAlta()

    choose('Arriba a la izquierda')

    // There is no shop to hold the setting, so nothing is written yet and nothing claims to be: the
    // choice is the screen's until the save exists.
    expect(radio('Arriba a la izquierda').getAttribute('aria-checked')).toBe('true')
    expect(preview().getAttribute('data-anchor')).toBe('top-left')
    expect(within(section()).queryByRole('status')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Guardar tienda' }))

    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ overlayAnchor: 'top-left' })
  })

  it('sends «al pie» when the alta touches nothing, so the new shop is stored at the foot', () => {
    const onSubmit = renderAlta()

    fireEvent.click(screen.getByRole('button', { name: 'Guardar tienda' }))

    // An untouched step is still a choice: the alta says which position it is creating the shop with,
    // instead of leaving the backend to interpret a silence the operator never expressed.
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ overlayAnchor: 'footer' })
  })

  it('keeps the address sentence of the alta while the position is chosen', () => {
    renderAlta()

    // Both sections are on the step, and the missing half is still only the address: the position was
    // just chosen and saved with the shop.
    const link = document.querySelector('[data-slot="overlay-link-section"]') as HTMLElement
    expect(within(link).getByRole('status').textContent)
      .toBe('La dirección se genera cuando guardes la tienda. En cuanto exista, aparece acá para copiarla.')
    expect(screen.queryByLabelText('Dirección para el codificador')).toBeNull()

    choose('Arriba al centro')

    expect(within(link).getByRole('status').textContent)
      .toBe('La dirección se genera cuando guardes la tienda. En cuanto exista, aparece acá para copiarla.')
    expect(screen.queryByLabelText('Dirección para el codificador')).toBeNull()
  })
})

describe('shop wizard — progress', () => {
  it('announces the current step and moves the marker as the operator advances', () => {
    renderWizard()
    fillStoreStep()

    expect(screen.getByText('Paso 1 de 4')).toBeTruthy()
    expect(screen.getByText('1 · Tu tienda').closest('li')?.getAttribute('aria-current')).toBe('step')

    next()

    expect(screen.getByText('Paso 2 de 4')).toBeTruthy()
    expect(screen.getByText('2 · Cómo te pagan').closest('li')?.getAttribute('aria-current')).toBe('step')
    expect(screen.getByText('1 · Tu tienda').closest('li')?.getAttribute('aria-current')).toBeNull()

    choosePayment(/nequi/i)
    fireEvent.change(screen.getByLabelText('Tu Nequi'), { target: { value: '3005089676' } })
    next()

    expect(screen.getByText('Paso 3 de 4')).toBeTruthy()
    expect(screen.getByText('3 · Contacto').closest('li')?.getAttribute('aria-current')).toBe('step')

    fireEvent.change(screen.getByLabelText('Número de WhatsApp'), { target: { value: '3001234567' } })
    next()

    // The last step is the fourth, and the label list names it.
    expect(screen.getByText('Paso 4 de 4')).toBeTruthy()
    expect(screen.getByText('4 · Cómo se ve tu live').closest('li')?.getAttribute('aria-current')).toBe('step')
    expect(screen.getByText('3 · Contacto').closest('li')?.getAttribute('aria-current')).toBeNull()
  })
})

describe('shop wizard — pending submission', () => {
  it('disables the save control and paints the ring while the mutation runs', () => {
    const onSubmit = renderWizard({ initial: shop, pending: true })
    next()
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
    expect(bar.getAttribute('aria-valuemax')).toBe('4')

    fillStoreStep()
    next()

    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('2')
    expect(screen.getByText('Paso 2 de 4')).toBeTruthy()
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
describe('the declared channel becomes the account block as soon as the step is left', () => {
  // Found by using the app: the owner declared the channel, advanced to step 2 and saved, and the
  // block that shows the account only appeared after reopening the configuration, because the
  // field kept the state it mounted with.
  it('closes the field and shows the account when the first step is left', () => {
    // The rest of the step is already valid, so declaring the channel is the only thing left.
    renderWizard({ initial: { ...shop, tiktokBotHandle: null } })

    fireEvent.change(screen.getByLabelText('Canal de TikTok de la tienda'), { target: { value: STEP_ONE_CHANNEL } })
    next()
    expect(screen.getByText('Paso 2 de 4')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Atrás' }))

    expect(screen.getByRole('button', { name: 'Conectar con TikTok' })).toBeTruthy()
    // The block labels its group with the same words, so the assertion is about the input.
    expect(screen.queryByRole('textbox', { name: 'Canal de TikTok de la tienda' })).toBeNull()
    expect(screen.getByText(`@${STEP_ONE_CHANNEL}`)).toBeTruthy()
  })

  it('keeps the field open while the handle is still empty', () => {
    renderWizard({ initial: { ...shop, tiktokBotHandle: null } })

    // An empty handle blocks the step, so the field cannot close and the block cannot appear.
    next()

    expect(screen.getByRole('textbox', { name: 'Canal de TikTok de la tienda' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Conectar con TikTok' })).toBeNull()
  })
})

// T10 (issue #49): the app-open re-read finds that TikTok no longer accepts the account, and the
// shop stores that finding. The store is where the owner can act on it, so this is where the
// notice lives — with the proof it does not delete.
describe('shop wizard — la cuenta que hay que reconectar', () => {
  const CHANNEL = 'Canal de TikTok de la tienda'
  const NOW = new Date(2026, 10, 29, 14, 32).getTime()
  const VERIFIED = `Verificado el ${new Date(NOW).toLocaleDateString('es-CO', { day: 'numeric', month: 'short', year: 'numeric' })} · verificó el dueño de la tienda`
  const SCAN_URL = 'https://www.tiktok.com/login/qr?authType=1&client_ticket=ticket_1'

  // The account as it was proven, plus the finding of the last read: TikTok refuses the access.
  const flagged: ShopView = {
    ...shop,
    tiktokDisplayName: 'Livefy Tienda Uno',
    tiktokVerifiedAt: NOW,
    tiktokReconnectRequired: true,
  }

  function account() {
    return screen.getByRole('group', { name: CHANNEL })
  }

  function notice() {
    return account().querySelector('[data-slot="shop-channel-reconnect"]') as HTMLElement | null
  }

  function renderFlagged(props: Partial<Parameters<typeof ShopWizard>[0]> = {}) {
    const start = vi.fn(async (): Promise<ChannelStart> => ({ ok: true, scanUrl: SCAN_URL, expiresAt: NOW + 183_000 }))
    const check = vi.fn(async (): Promise<ChannelCheck> => ({ ok: true, outcome: { state: 'pending' } }))
    renderWizard({ initial: flagged, startChannelConnection: start, checkChannelConnection: check, ...props })
    return { start, check }
  }

  async function flush() {
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
  }

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('says TikTok no longer accepts the access and keeps the verified handle and its date', () => {
    renderFlagged()

    const block = account()
    const shown = notice()
    expect(shown).not.toBeNull()
    expect(within(shown as HTMLElement).getByText('TikTok ya no acepta el acceso de la cuenta')).toBeTruthy()
    // Destructive, because the fact is that the connection is broken and not that it is pending.
    expect((shown as HTMLElement).querySelector('[data-slot="alert"]')?.className ?? '').toContain('destructive')

    // The proof is dated, not deleted: the channel and the moment it was verified stay.
    expect(within(block).getByText('@livefy_tienda_uno')).toBeTruthy()
    expect(within(block).getByText(VERIFIED)).toBeTruthy()
    // What changed is the state, so the badge says it instead of claiming «Verificado».
    expect(within(block).queryByText('Verificado')).toBeNull()
    expect(within(block).getByText('Hay que reconectar')).toBeTruthy()
  })

  it('offers «Reconectar» running the connect action the block already has', async () => {
    const { start } = renderFlagged()

    fireEvent.click(within(notice() as HTMLElement).getByRole('button', { name: 'Reconectar' }))
    await flush()

    // One action, not a second path: the same backend action the QR uses.
    expect(start).toHaveBeenCalledTimes(1)
    expect(account().querySelector('[data-slot="shop-channel-qr"]')).not.toBeNull()
    // While the new QR waits, the notice stops asking: the owner is already answering it.
    expect(notice()).toBeNull()
    expect(within(account()).getByText('Esperando escaneo')).toBeTruthy()
  })

  it('stops saying it once the account is verified again', async () => {
    const { check } = renderFlagged()
    check.mockResolvedValue({
      ok: true,
      outcome: { state: 'verified', handle: 'livefy_tienda_uno', displayName: 'Livefy Tienda Uno', verifiedAt: NOW },
    })

    fireEvent.click(within(notice() as HTMLElement).getByRole('button', { name: 'Reconectar' }))
    await flush()
    await act(async () => { await vi.advanceTimersByTimeAsync(2500) })

    // TikTok accepted the account again, so the notice and its badge are history.
    expect(notice()).toBeNull()
    expect(within(account()).getByText('Verificado')).toBeTruthy()
    expect(within(account()).getByText(VERIFIED)).toBeTruthy()
  })
})

// T2 (issue #98, S7, S9): where the overlay piece sits is the shop's setting, and the screen that
// edits it shows a picture of the live with the piece drawn in place. The picture and the real overlay
// come from one component, so the assertions read the piece through the screen the operator sees.
describe('shop wizard — posición del overlay', () => {
  const SECTION = 'Producto en pantalla'
  const DESCRIPTION = 'Dónde aparece el producto que estás ofreciendo, dentro del live que ven tus seguidores.'
  const FOOTER_NOTE = 'El producto en pantalla se agrega al programa con el que transmitís como una fuente más y se ajusta al tamaño del video. No se arrastra ni se agranda: la posición la decide esta elección.'
  // The four anchors S7 approves, in the order the menu offers them, each naming where it sits.
  const OPTIONS: Array<[OverlayAnchor, string, string]> = [
    ['footer', 'Al pie', 'Cerca del pulgar, lejos de la cabecera.'],
    ['top-center', 'Arriba al centro', 'Franja alta, sin tapar producto ni cara.'],
    ['top-left', 'Arriba a la izquierda', 'Alineada con el bloque de quien transmite.'],
    ['top-right', 'Arriba a la derecha', 'La zona de fondo más limpia del live.'],
  ]

  function section() {
    return document.querySelector('[data-slot="overlay-anchor-section"]') as HTMLElement | null
  }

  function preview() {
    const found = section()?.querySelector('[data-slot="overlay-anchor-preview"]') as HTMLElement | null
    if (!found) throw new Error('la sección de posición no pinta la vista grande')
    return found
  }

  function radio(name: string) {
    return screen.getByRole('radio', { name }) as HTMLElement
  }

  // The operator clicks the row, and the row is a label: the browser forwards that click to the
  // primitive's own input. Clicking the radio itself would also be a user path, but its handler
  // dispatches a PointerEvent and jsdom does not implement that constructor — the row is what the
  // screen offers and what this suite exercises.
  function choose(name: string) {
    fireEvent.click(radio(name).closest('label') as HTMLElement)
  }

  function checked() {
    return screen.getAllByRole('radio').filter(item => item.getAttribute('aria-checked') === 'true')
  }

  // The host owns the backend, so the save is the closed answer this suite answers with. It also
  // holds what was stored, which is what a re-read of the screen reads back.
  // S10: the section lives on the fourth step now, so the surface is mounted on the step it belongs to
  // instead of walking the first three to reach it.
  function renderPosition(props: Partial<Parameters<typeof ShopWizard>[0]> = {}) {
    const stored: { anchor: OverlayAnchor } = { anchor: props.overlayAnchor ?? 'footer' }
    const save = vi.fn(async (anchor: OverlayAnchor) => { stored.anchor = anchor })
    const rendered = render(
      <ShopWizard
        initial={shop}
        categories={categories}
        paymentMethods={paymentMethods}
        dialCodes={dialCodes}
        step={4}
        onSubmit={vi.fn()}
        overlayAnchor={stored.anchor}
        onOverlayAnchorChange={save}
        {...props}
      />,
    )
    return { save, stored, ...rendered }
  }

  it('paints the section with the four approved positions and no other', () => {
    renderPosition()

    const group = section() as HTMLElement
    expect(within(group).getByText(SECTION)).toBeTruthy()
    expect(within(group).getByText(DESCRIPTION)).toBeTruthy()
    // Each row names the position and where it sits: the row is not a colour swatch. The radio is
    // announced by the position alone, with that sentence as its description.
    for (const [, name, where] of OPTIONS) {
      expect(within(group).getByText(name)).toBeTruthy()
      expect(within(group).getByText(where)).toBeTruthy()
      const item = radio(name)
      expect(document.getElementById(item.getAttribute('aria-describedby') ?? '')?.textContent).toBe(where)
    }
    // S7 closes the list: a fifth anchor is not offered anywhere.
    expect(within(group).getAllByRole('radio')).toHaveLength(4)
    expect(within(group).getByText(FOOTER_NOTE)).toBeTruthy()
  })

  it('reads an absent anchor as «Al pie», which is the position the piece was drawn in first', () => {
    renderPosition({ overlayAnchor: undefined })

    expect(radio('Al pie').getAttribute('aria-checked')).toBe('true')
    expect(checked()).toHaveLength(1)
    expect(preview().getAttribute('data-anchor')).toBe('footer')
  })

  it('persists the chosen position and survives a re-read of the screen', async () => {
    const { save, stored, unmount } = renderPosition()

    expect(radio('Al pie').getAttribute('aria-checked')).toBe('true')
    choose('Arriba al centro')
    await act(async () => { await Promise.resolve() })

    // The choice is what the mutation receives, and the picture follows it immediately.
    expect(save).toHaveBeenCalledTimes(1)
    expect(save).toHaveBeenCalledWith('top-center')
    expect(stored.anchor).toBe('top-center')
    expect(preview().getAttribute('data-anchor')).toBe('top-center')

    // Re-reading the screen reads what was stored, not the state the last mount kept.
    unmount()
    renderPosition({ overlayAnchor: stored.anchor })

    expect(radio('Arriba al centro').getAttribute('aria-checked')).toBe('true')
    expect(radio('Al pie').getAttribute('aria-checked')).toBe('false')
    expect(preview().getAttribute('data-anchor')).toBe('top-center')
  })

  it('round-trips the four anchors, one at a time', async () => {
    const { save, stored } = renderPosition()

    // «Al pie» is where a shop starts, so the round trip visits it last: every step is a change.
    for (const [anchor, name] of [...OPTIONS.slice(1), OPTIONS[0]]) {
      choose(name)
      await act(async () => { await Promise.resolve() })

      expect(stored.anchor).toBe(anchor)
      expect(save).toHaveBeenLastCalledWith(anchor)
      expect(radio(name).getAttribute('aria-checked')).toBe('true')
      // One selection, always: the four rows are one closed choice, not four switches.
      expect(checked()).toHaveLength(1)
      expect(preview().getAttribute('data-anchor')).toBe(anchor)
    }
    expect(save).toHaveBeenCalledTimes(OPTIONS.length)

    // Choosing the position that is already stored is not a write: it changed nothing.
    choose(OPTIONS[0][1])
    await act(async () => { await Promise.resolve() })
    expect(save).toHaveBeenCalledTimes(OPTIONS.length)
  })

  it('draws the big picture and the row thumbnails from the same piece, at the same geometry', () => {
    renderPosition({ overlayAnchor: 'top-right' })

    // The row that is chosen, the big view and the micro-thumbnail are the same drawing: the stage is
    // the 1080 × 1920 canvas in all of them, scaled by the frame that holds it.
    const big = preview().querySelector('[data-slot="overlay-piece"]') as HTMLElement
    const rowThumb = section()?.querySelector('[data-anchor="top-right"] [data-slot="overlay-anchor-thumb"] [data-slot="overlay-piece"]') as HTMLElement
    expect(big.getAttribute('data-anchor')).toBe('top-right')
    expect(rowThumb.getAttribute('data-anchor')).toBe('top-right')
    expect(big.textContent).toContain('Ofreciendo ahora')
    expect(rowThumb.textContent).toContain('Ofreciendo ahora')

    const stage = (piece: HTMLElement) => piece.closest('[data-slot="overlay-stage"]') as HTMLElement
    for (const piece of [big, rowThumb]) {
      expect(stage(piece).style.width).toBe('1080px')
      expect(stage(piece).style.height).toBe('1920px')
    }
  })

  it('paints the reason when the position cannot be saved, and keeps the one that was stored', async () => {
    const save = vi.fn(async () => { throw new Error('offline') })
    render(
      <ShopWizard
        initial={shop}
        categories={categories}
        paymentMethods={paymentMethods}
        dialCodes={dialCodes}
        step={4}
        onSubmit={vi.fn()}
        overlayAnchor="footer"
        onOverlayAnchorChange={save}
      />,
    )

    choose('Arriba a la izquierda')
    await act(async () => { await Promise.resolve() })

    expect(within(section() as HTMLElement).getByRole('alert')).toBeTruthy()
    expect(screen.getByText('No pudimos guardar la posición del producto. Seguí con la que estaba: probá de nuevo.')).toBeTruthy()
    // Nothing was stored, so the screen stops claiming the position that failed.
    expect(radio('Al pie').getAttribute('aria-checked')).toBe('true')
    expect(preview().getAttribute('data-anchor')).toBe('footer')
  })

  it('keeps the position out of the shop save: leaving the step never depends on it', () => {
    const save = vi.fn(async () => {})
    const onSubmit = renderWizard({ initial: shop, overlayAnchor: 'footer', onOverlayAnchorChange: save })

    // The setting is its own write, so the wizard's save is what it was before: the position is not a
    // requirement of any step, choosing none never blocks advancing, and it never travels in the
    // shop's payload.
    next()
    expect(screen.getByText('Paso 2 de 4')).toBeTruthy()
    next()
    next()
    fireEvent.click(screen.getByRole('button', { name: 'Guardar tienda' }))

    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(save).not.toHaveBeenCalled()
    expect(Object.hasOwn(onSubmit.mock.calls[0][0], 'overlayAnchor')).toBe(false)
  })
})

// T6 (issue #98, S1): the address of the overlay is the one thing the operator carries out of the
// app — it is pasted into the encoder, which composes the page over the video. It carries the shop's
// token, so the screen that shows it says what it is, the copy goes through the shell (the panel
// grants the renderer no permission), and a new address is generated only after a confirmation,
// because rotating it silently breaks the source already pasted.
describe('shop wizard — dirección del overlay', () => {
  const BASE = 'http://127.0.0.1:4391/overlay'
  const TOKEN = '9f2c4b6a'.repeat(8)
  const ADDRESS = `${BASE}?token=${TOKEN}`
  const ROTATED = 'a71e0d53'.repeat(8)
  const SECTION = 'Dirección para conectar tu programa'
  const DESCRIPTION = 'Pegá esta dirección como fuente en el programa con el que transmitís el live.'
  const WARNING = 'Es una llave: quien tenga esta dirección ve lo que ofrece esta tienda en el live. No la compartas ni la muestres en pantalla.'
  const READ_ERROR = 'No pudimos leer la dirección. Cerrá y volvé a abrir la configuración para intentarlo de nuevo.'
  const COPY_ERROR = 'No pudimos copiar la dirección. Copiala a mano: seleccioná el texto y pegala en el codificador.'
  const ROTATE_ERROR = 'No pudimos generar una dirección nueva. La que ya tenías sigue siendo la que funciona.'
  const CONFIRM_TITLE = '¿Generar una dirección nueva?'
  const CONFIRM_BODY = 'La dirección que ya pegaste en el codificador deja de funcionar y el producto deja de verse en el live hasta que pegues la nueva.'

  function section() {
    return document.querySelector('[data-slot="overlay-link-section"]') as HTMLElement | null
  }

  // The address itself, as the operator reads it: the whole string, token included, because the
  // encoder is pasted exactly that.
  function addressField() {
    return screen.queryByLabelText('Dirección para el codificador') as HTMLInputElement | null
  }

  // The shell's clipboard, which is the path the packaged app has: the panel's permission handler
  // refuses `navigator.clipboard`, so the write crosses the bridge instead.
  function stubClipboard(write = vi.fn(async () => {})) {
    window.livefyOverlayCopy = { write }
    return write
  }

  afterEach(() => { delete window.livefyOverlayCopy })

  function renderLink(props: Partial<Parameters<typeof ShopWizard>[0]> = {}) {
    const rotate = vi.fn(async () => `${BASE}?token=${ROTATED}`)
    render(<ShopWizard
      initial={shop}
      categories={categories}
      paymentMethods={paymentMethods}
      dialCodes={dialCodes}
      step={4}
      onSubmit={vi.fn()}
      overlayLink={{ state: 'ready', url: ADDRESS }}
      onRotateOverlayLink={rotate}
      {...props}
    />)
    return { rotate }
  }

  it('shows the address with its token, says what it is, and copies exactly that', async () => {
    const write = stubClipboard()
    renderLink()

    const group = section() as HTMLElement
    expect(within(group).getByText(SECTION)).toBeTruthy()
    expect(within(group).getByText(DESCRIPTION)).toBeTruthy()
    expect(addressField()?.value).toBe(ADDRESS)
    // It is a credential, and the row says so before it is pasted anywhere.
    expect(within(group).getByText(WARNING)).toBeTruthy()

    fireEvent.click(within(group).getByRole('button', { name: 'Copiar' }))
    await act(async () => { await Promise.resolve() })

    expect(write).toHaveBeenCalledTimes(1)
    expect(write).toHaveBeenCalledWith(ADDRESS)
    // The copy is confirmed where the operator looked, so nobody pastes an empty clipboard.
    expect(within(group).getByRole('status').textContent).toBe('Copiada')
  })

  it('says the copy failed instead of claiming a copy that did not happen', async () => {
    stubClipboard(vi.fn(async () => { throw new Error('denied') }))
    renderLink()

    fireEvent.click(screen.getByRole('button', { name: 'Copiar' }))
    await act(async () => { await Promise.resolve() })

    expect(screen.getByText(COPY_ERROR)).toBeTruthy()
    expect(screen.queryByText('Copiada')).toBeNull()
    // The address is still on screen to copy by hand: the failure never removes the only copy.
    expect(addressField()?.value).toBe(ADDRESS)
  })

  it('says the read failed instead of painting an empty field', () => {
    renderLink({ overlayLink: { state: 'failed' } })

    const group = section() as HTMLElement
    expect(within(group).getByText(READ_ERROR)).toBeTruthy()
    expect(addressField()).toBeNull()
    expect(within(group).queryByRole('button', { name: 'Copiar' })).toBeNull()
  })

  it('says it is reading the address while the bridge has not answered yet', () => {
    renderLink({ overlayLink: { state: 'loading' } })

    expect(within(section() as HTMLElement).getByRole('status').textContent).toBe('Leyendo la dirección…')
    expect(addressField()).toBeNull()
  })

  it('asks before regenerating, and shows the new address only once it is confirmed', async () => {
    const write = stubClipboard()
    const { rotate } = renderLink()

    fireEvent.click(screen.getByRole('button', { name: 'Generar una dirección nueva' }))

    // The confirmation is the whole point: a rotated key breaks the source already pasted.
    expect(screen.getByText(CONFIRM_TITLE)).toBeTruthy()
    expect(screen.getByText(CONFIRM_BODY)).toBeTruthy()
    expect(rotate).not.toHaveBeenCalled()
    expect(addressField()?.value).toBe(ADDRESS)

    fireEvent.click(screen.getByRole('button', { name: 'Sí, generar' }))
    await act(async () => { await Promise.resolve() })

    expect(rotate).toHaveBeenCalledTimes(1)
    expect(addressField()?.value).toBe(`${BASE}?token=${ROTATED}`)
    expect(screen.queryByText(CONFIRM_TITLE)).toBeNull()
    // Nothing is copied behind the operator's back: the new address is on screen to copy.
    expect(write).not.toHaveBeenCalled()
  })

  it('leaves the address alone when the regeneration is declined', () => {
    const { rotate } = renderLink()

    fireEvent.click(screen.getByRole('button', { name: 'Generar una dirección nueva' }))
    fireEvent.click(screen.getByRole('button', { name: 'Dejarla como está' }))

    expect(rotate).not.toHaveBeenCalled()
    expect(addressField()?.value).toBe(ADDRESS)
    expect(screen.queryByText(CONFIRM_TITLE)).toBeNull()
  })

  it('keeps the address that works when the rotation fails, and says why', async () => {
    const rotate = vi.fn(async () => { throw new Error('offline') })
    renderLink({ onRotateOverlayLink: rotate })

    fireEvent.click(screen.getByRole('button', { name: 'Generar una dirección nueva' }))
    fireEvent.click(screen.getByRole('button', { name: 'Sí, generar' }))
    await act(async () => { await Promise.resolve() })

    expect(rotate).toHaveBeenCalledTimes(1)
    expect(screen.getByText(ROTATE_ERROR)).toBeTruthy()
    // The old address is the one that still answers, so it is the one on screen.
    expect(addressField()?.value).toBe(ADDRESS)
  })

  it('offers no address for a shop that does not exist yet, and says when it will exist', async () => {
    // The row is a fact of a shop: a first run has no overlay to copy, and asking the backend for a
    // token it cannot issue would paint a failure on the screen that creates the shop. S10: instead of
    // an empty field, the block says the address is generated when the shop is saved.
    renderWizard({ initial: null, step: 4 })

    const group = section() as HTMLElement
    expect(group).toBeTruthy()
    expect(within(group).getByRole('status').textContent)
      .toBe('La dirección se genera cuando guardes la tienda. En cuanto exista, aparece acá para copiarla.')
    expect(addressField()).toBeNull()
    expect(within(group).queryByRole('button', { name: 'Copiar' })).toBeNull()
    expect(within(group).queryByRole('button', { name: 'Generar una dirección nueva' })).toBeNull()
  })

  it('keeps the first run of the app on its first step, where neither section of the live is painted', async () => {
    render(<AppEntry />)

    await screen.findByRole('heading', { name: 'Configurá tu tienda' })
    expect(section()).toBeNull()
    expect(document.querySelector('[data-slot="overlay-anchor-section"]')).toBeNull()
  })
})

// E2 (issue #101), S1–S4: the streaming guide. It is reached from step 4 and drawn over it, because the
// operator brought a question about the program they encode with, not a wish to leave the form. Two
// audiences, one panel: the camera is the phone (LIVE Studio, Cast) or the PC (OBS), and each path says
// what to see and what to do when something else appears — the two measured traps included.
// The copy rule this suite guards is the one that already cost a defect: «overlay» never reaches the
// screen, and it survives only inside the technical address the operator pastes.
describe('shop wizard — guía de transmisión', () => {
  const ADDRESS = 'http://127.0.0.1:4391/overlay?token=9f2c4b6a'
  const TITLE = 'Cómo conectar el producto en pantalla'
  const ENTRY = 'Abrir la guía'
  const ADDRESS_LABEL = 'Dirección de tu tienda'

  /** One run of whitespace, so a sentence split by an emphasised span still reads as one string. */
  function plain(text: string | null | undefined) {
    return (text ?? '').replace(/\s+/g, ' ').trim()
  }

  function renderGuide(props: Partial<Parameters<typeof ShopWizard>[0]> = {}) {
    const save = vi.fn(async () => {})
    render(<ShopWizard
      initial={shop}
      categories={categories}
      paymentMethods={paymentMethods}
      dialCodes={dialCodes}
      step={4}
      onSubmit={vi.fn()}
      overlayAnchor="footer"
      onOverlayAnchorChange={save}
      overlayLink={{ state: 'ready', url: ADDRESS }}
      onRotateOverlayLink={vi.fn(async () => ADDRESS)}
      {...props}
    />)
    return { save }
  }

  function entry() {
    return screen.getByRole('button', { name: ENTRY })
  }

  function panel() {
    return screen.getByRole('dialog')
  }

  /** One step of the open path, read whole: its title, what you see, and its «si ves otra cosa». */
  function step(title: RegExp) {
    const trigger = within(panel()).getByRole('button', { name: title })
    return { trigger, item: trigger.closest('[data-slot="accordion-item"]') as HTMLElement }
  }

  afterEach(() => { delete window.livefyOverlayCopy })

  it('abre el panel de 400 px sobre el paso 4, sin salir de la configuración', async () => {
    renderGuide()

    const opener = entry()
    const stepHeading = screen.getByRole('heading', { name: 'Cómo se ve tu live' })
    expect(opener.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('dialog')).toBeNull()

    fireEvent.click(opener)
    await act(async () => {})

    const sheet = panel()
    expect(opener.getAttribute('aria-expanded')).toBe('true')
    expect(within(sheet).getByRole('heading', { name: TITLE })).toBeTruthy()
    // The step is still behind the panel — mounted, not left — and only the modal's aria-hidden says it
    // is not the surface being read: the guide never leaves the form it was opened from.
    expect(stepHeading.isConnected).toBe(true)
    expect(plain(stepHeading.textContent)).toBe('Cómo se ve tu live')
    // 400 px is the width the chosen direction fixes for the panel.
    expect(sheet.className).toContain('data-[side=right]:w-[25rem]')
  })

  it('muestra la dirección de la tienda adentro del panel y la copia por el puente del shell', async () => {
    const write = vi.fn(async () => {})
    window.livefyOverlayCopy = { write }
    renderGuide()
    fireEvent.click(entry())
    await act(async () => {})

    const field = within(panel()).getByLabelText(ADDRESS_LABEL) as HTMLInputElement
    expect(field.value).toBe(ADDRESS)

    fireEvent.click(within(panel()).getByRole('button', { name: 'Copiar' }))
    await act(async () => { await Promise.resolve() })

    // The same bridge step 4 uses: the panel grants the renderer no clipboard of its own.
    expect(write).toHaveBeenCalledWith(ADDRESS)
    expect(plain(panel().querySelector('[data-slot="guide-address-copied"]')?.textContent)).toBe('Copiada')
  })

  it('cambia de camino con las pestañas, un camino por vez', async () => {
    renderGuide()
    fireEvent.click(entry())
    await act(async () => {})

    expect(within(panel()).getByText(/La cámara es el celular/)).toBeTruthy()

    fireEvent.click(within(panel()).getByRole('tab', { name: 'Desde la PC' }))
    await act(async () => {})

    expect(within(panel()).getByText(/La cámara es la de la PC/)).toBeTruthy()
    // One path at a time: the other one is not behind a scroll, it is not there.
    expect(within(panel()).queryByText(/La cámara es el celular/)).toBeNull()
  })

  it('despliega un paso del camino en el acordeón', async () => {
    renderGuide()
    fireEvent.click(entry())
    await act(async () => {})

    const { trigger, item } = step(/Transmití con la cuenta de la tienda/)
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(plain(item.textContent)).not.toContain('Sin acceso LIVE')

    fireEvent.click(trigger)
    await act(async () => {})

    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    expect(plain(item.textContent)).toContain('Sin acceso LIVE, la cuenta no puede transmitir')
  })

  it('escribe los dos hechos incómodos como pasos con su «si ves otra cosa»', async () => {
    renderGuide()
    fireEvent.click(entry())
    await act(async () => {})

    // Measured trap 1 (L2): LIVE Studio's validator refuses the loopback literal before loading
    // anything, and the public name that resolves to loopback is what passes.
    const trap = step(/Agregá una fuente Link con la dirección/)
    expect(trap.trigger.getAttribute('aria-expanded')).toBe('true')
    const trapText = plain(trap.item.textContent)
    expect(trapText).toContain('Si ves otra cosa')
    expect(trapText).toContain('Introduce una URL válida')
    expect(trapText).toContain('Añadir enlace')
    expect(trapText).toContain('127.0.0.1.nip.io')
    // The name is not ours, and the step says so instead of letting a third party's change read as a defect.
    expect(trapText).toContain('no es nuestro')

    // Measured trap 2 (L2): the source is born small, and what looks like a broken piece is a crop.
    const size = step(/Llevá la fuente a 1080 × 1920/)
    fireEvent.click(size.trigger)
    await act(async () => {})

    const sizeText = plain(size.item.textContent)
    expect(sizeText).toContain('Si ves otra cosa')
    expect(sizeText).toContain('~302 × 342 px')
    expect(sizeText).toContain('1080 × 1920')
  })

  it('dice que sin una PC que codifique no hay producto en pantalla', async () => {
    renderGuide()
    fireEvent.click(entry())
    await act(async () => {})

    const alert = panel().querySelector('[data-slot="guide-alert"]') as HTMLElement
    // The two sentences the operator has to read before choosing a path, and the reason S4 exists.
    expect(plain(alert.textContent)).toContain('Sin una PC que codifique, no hay producto en pantalla.')
    expect(plain(alert.textContent)).toContain('Desde el celular solo, el live sale igual y la oferta de tu tienda no aparece.')
  })

  it('cierra y vuelve al paso 4 con la posición que ya estaba elegida', async () => {
    const { save } = renderGuide()

    // The row is the label, as the screen offers it: clicking the radio itself dispatches a
    // PointerEvent jsdom does not implement, and the operator clicks the row anyway.
    fireEvent.click(screen.getByRole('radio', { name: 'Arriba a la derecha' }).closest('label') as HTMLElement)
    await act(async () => { await Promise.resolve() })
    expect(save).toHaveBeenCalledWith('top-right')

    fireEvent.click(entry())
    await act(async () => {})
    fireEvent.click(within(panel()).getByRole('button', { name: 'Volver al paso 4' }))
    await act(async () => {})

    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByRole('heading', { name: 'Cómo se ve tu live' })).toBeTruthy()
    // The form never unmounted, so the position is the one that was chosen, not the stored default.
    expect(screen.getByRole('radio', { name: 'Arriba a la derecha' }).getAttribute('aria-checked')).toBe('true')
  })

  it('no deja la palabra «overlay» en la copia de la guía', async () => {
    // The whole content of both paths, opened steps or not: a closed step still has copy, and the rule is
    // about the copy. `overlay` survives only inside the technical address.
    expect(guideCopyLines().join(' ').toLowerCase()).not.toContain('overlay')

    renderGuide()
    fireEvent.click(entry())
    await act(async () => {})

    const visible = plain((panel().textContent ?? '').replace(/http:\/\/\S+/g, ''))
    expect(visible.toLowerCase()).not.toContain('overlay')
  })
})
