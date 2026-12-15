import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { readFileSync } from 'node:fs'
vi.mock('./platform/auth', () => ({
  useAuth: () => ({ isLoaded: true, isSignedIn: false }),
  isNativePlatform: () => true,
  AuthUi: () => <p>Official Clerk launchers</p>,
}))
const state = vi.hoisted(() => ({ isLoading: false, isAuthenticated: false, isRefreshing: false }))
const authHook = vi.hoisted(() => vi.fn())
const listeners = vi.hoisted(() => new Set<() => void>())
// What the backend answers, per query the renderer subscribes to. The stored shop stays
// `null` by default, which keeps an unconfigured operator on the wizard.
const data = vi.hoisted(() => ({
  shop: null as unknown,
  stats: undefined as unknown,
  categories: [] as unknown,
  paymentMethods: [] as unknown,
  dialCodes: [] as unknown,
  // P2 (issue #75): what `products:catalogue` answers for the catalogue screen. Empty by default,
  // because the route has to render for a shop that has not created anything yet.
  catalogue: [] as unknown,
  mutation: vi.fn(async () => null),
  // The two actions of the QR connection: this suite never reaches a live backend, and neither
  // call leaves the double below.
  startConnection: vi.fn(async () => ({ scanUrl: 'https://www.tiktok.com/login/qr?authType=1&client_ticket=ticket_1', expiresAt: Date.now() + 183_000 })),
  checkConnection: vi.fn(async () => ({ state: 'pending' as const })),
}))
vi.mock('convex/react', async () => {
  const { useReducer, useEffect } = await import('react')
  // The renderer subscribes with real function references; the name inside one is the only
  // stable key a mock can read without importing the module under test.
  const referenced = (ref: object) => {
    const [symbol] = Object.getOwnPropertySymbols(ref)
    return (ref as Record<symbol, string>)[symbol]
  }
  const answers: Record<string, () => unknown> = {
    'shops:current': () => data.shop,
    'dashboard:getDashboardStats': () => data.stats,
    'catalog:categories': () => data.categories,
    'catalog:paymentMethods': () => data.paymentMethods,
    'catalog:dialCodes': () => data.dialCodes,
    'products:catalogue': () => data.catalogue,
  }
  const actions: Record<string, () => unknown> = {
    'tiktok:startConnection': () => data.startConnection,
    'tiktok:checkConnection': () => data.checkConnection,
  }
  return { useConvexAuth: () => {
    authHook()
    const [, update] = useReducer(value => value + 1, 0)
    useEffect(() => { listeners.add(update); return () => { listeners.delete(update) } }, [])
    return state
  },
  // U2a-2 (issue #104): the rail no longer subscribes to the feed. It asks for one punctual page of the
  // record (S11) and subscribes to the live row (`liveFeed:watch`, absent from `answers`). This suite is
  // about routing, and its shop has no live, so the page it gets is the empty one.
  useConvex: () => ({ query: async () => ({ live: null, comments: [], timeline: [], hasMore: false }) }),
  useQuery: (ref: object) => answers[referenced(ref)]?.(),
  useMutation: () => data.mutation,
  // Each action answers its own contract; the connection is the screen's own business now that
  // the QR lives on the backend and no Clerk trip exists.
  useAction: (ref: object) => actions[referenced(ref)]?.() }
})

beforeEach(() => { vi.spyOn(window, 'scrollTo').mockImplementation(() => {}) })
import { AuthConfiguration } from './lib/auth'
import { createAppRouter } from './routes'
import type { CatalogCategory, CatalogDialCode, CatalogPaymentMethod, DashboardStats, ShopView } from './lib/shop-api'
afterEach(() => {
  cleanup(); vi.clearAllMocks(); vi.restoreAllMocks()
  Object.assign(state, { isLoading: false, isAuthenticated: false, isRefreshing: false })
  Object.assign(data, { shop: null, stats: undefined, categories: [], paymentMethods: [], dialCodes: [], catalogue: [] })
})
it('bootstraps memory navigation independently of Clerk hash and reloads publicly', async () => {
  const source = readFileSync('src/main.tsx', 'utf8')
  expect(source).toContain("createMemoryHistory({ initialEntries: ['/'] })")
  expect(source).not.toContain('createHashHistory')
  const hash = window.location.hash
  window.location.hash = '#/sign-in/reset-password'
  const history = createMemoryHistory({ initialEntries: ['/'] })
  history.push('/app')
  expect(window.location.hash).toBe('#/sign-in/reset-password')
  history.back()
  expect(history.location.pathname).toBe('/')
  expect(createMemoryHistory({ initialEntries: ['/'] }).location.pathname).toBe('/')
  window.location.hash = hash
})
function setup(path: string, configured = true) {
  const router = createAppRouter(createMemoryHistory({ initialEntries: [path] }))
  const view = render(<AuthConfiguration configured={configured}><RouterProvider router={router} /></AuthConfiguration>)
  return { router, ...view }
}
it('rejects anonymous direct navigation and provides a public return', async () => {
  const { router } = setup('/app')
  const required = await screen.findByText('Authentication required')
  // A real refusal stays fully visible; only transient waits are announced-only.
  expect(required.closest('.sr-only')).toBeNull()
  expect(screen.queryByRole('heading', { name: 'Configurá tu tienda' })).toBeNull()
  fireEvent.click(screen.getByRole('link', { name: 'Return to access' }))
  expect(await screen.findByRole('heading', { name: 'Livefy' })).toBeTruthy()
  expect(router.state.location.pathname).toBe('/')
})
it.each(['loading', 'refresh', 'unavailable'] as const)('blocks composed private route when %s', async mode => {
  Object.assign(state, { isAuthenticated: true, isLoading: mode === 'loading', isRefreshing: mode === 'refresh' })
  setup('/app', mode !== 'unavailable')
  const status = await screen.findByRole('status')
  if (mode === 'unavailable') {
    expect(await screen.findByText('Authentication unavailable')).toBeTruthy()
    expect(status.closest('.sr-only')).toBeNull()
    // A refusal is explained in text; it is not a silent wait.
    expect(screen.queryByTitle('Loading...')).toBeNull()
    // A refusal keeps the shell, the brand mark and the title.
    expect(await screen.findByRole('heading', { level: 1, name: 'Livefy' })).toBeTruthy()
    expect(screen.getByText('L').getAttribute('aria-hidden')).toBe('true')
  } else {
    expect(status.textContent).toBe('Checking backend access')
    expect(status.classList.contains('sr-only')).toBe(true)
    // The wait paints the ring alone: no title, no brand mark, no card around it.
    expect(screen.queryByRole('heading')).toBeNull()
    expect(screen.queryByText('L')).toBeNull()
    expect(screen.getByRole('main').querySelector('[data-slot="card"]')).toBeNull()
    expect(screen.getByRole('main').classList.contains('visual-shell')).toBe(true)
    // The sr-only status stays the only live region.
    expect(screen.getByTitle('Loading...').closest('svg')).not.toBeNull()
    expect(screen.getAllByRole('status')).toHaveLength(1)
  }
  expect(screen.queryByRole('heading', { name: 'Configurá tu tienda' })).toBeNull()
  if (mode === 'unavailable') expect(authHook).not.toHaveBeenCalled()
})
it('enters the app by itself on a confirmed session and removes private content on auth loss', async () => {
  state.isAuthenticated = true
  const { router } = setup('/')
  // No click and no intermediate screen: the confirmed session lands on the private app.
  expect(await screen.findByRole('heading', { name: 'Configurá tu tienda' })).toBeTruthy()
  expect(router.state.location.pathname).toBe('/app')
  // The way out lives inside the app now that the landing offers nothing.
  expect(await screen.findByRole('button', { name: 'Sign out' })).toBeTruthy()
  act(() => {
    state.isAuthenticated = false
    listeners.forEach(update => update())
  })
  expect(await screen.findByText('Authentication required')).toBeTruthy()
  expect(screen.queryByRole('heading', { name: 'Configurá tu tienda' })).toBeNull()
})
it('does not enter before backend confirmation', async () => {
  const { router } = setup('/')
  expect(await screen.findByText('Official Clerk launchers')).toBeTruthy()
  expect(router.state.location.pathname).toBe('/')
})

// An operator with a stored shop: the panel opens, the wizard only opens when asked for.
const storedShop: ShopView = {
  shopId: 'shop_1',
  name: 'Mundo Kawaii',
  description: 'Accesorios y papelería',
  categorySlugs: ['accesorios'],
  paymentMethodSlugs: ['nequi'],
  paymentData: [{ slug: 'nequi', value: '3005089676' }],
  whatsapp: { dialCode: '+57', number: '3001234567' },
  // A saved shop always carries a channel now that step 1 requires one, so this fixture models
  // a shop the wizard can advance from.
  tiktokBotHandle: 'livefy_tienda_uno',
  tiktokDisplayName: null,
  tiktokVerifiedAt: null,
  whatsappBotNumber: null,
}
const categories: CatalogCategory[] = [{ slug: 'accesorios', label: 'Accesorios' }]
const paymentMethods: CatalogPaymentMethod[] = [{
  slug: 'nequi',
  label: 'Nequi',
  description: 'Billetera · te llega al celular o por QR',
  dataKind: 'phone',
  dataLabel: 'Tu Nequi',
  dataHint: 'El número con el que recibís los pagos.',
}]
const dialCodes: CatalogDialCode[] = [{ iso2: 'CO', label: 'Colombia', dial: '+57' }]
const dashboardStats: DashboardStats = {
  shopId: 'shop_1',
  shopName: 'Mundo Kawaii',
  liveConnection: null,
  metrics: { activeLives: 0, newLeads: 0, pendingLeads: 0, conversionRate: 0, estimatedSales: 0 },
  lives: [],
}
function withStoredShop() {
  state.isAuthenticated = true
  Object.assign(data, { shop: storedShop, stats: dashboardStats, categories, paymentMethods, dialCodes })
}

it('opens the store form from the panel and returns to it when the edit is saved', async () => {
  withStoredShop()
  const { router } = setup('/app')

  fireEvent.click(await screen.findByRole('button', { name: 'Tienda' }))

  expect(await screen.findByRole('heading', { name: 'Configurá tu tienda' })).toBeTruthy()
  // The form owns a path of its own, and it opens prefilled with the stored shop.
  expect(router.state.location.pathname).toBe('/app/store')
  expect((screen.getByLabelText('Nombre de la tienda') as HTMLInputElement).value).toBe('Mundo Kawaii')
  expect(screen.queryByRole('heading', { level: 2, name: 'Live de TikTok' })).toBeNull()
  // The edit form carries no session control: the panel that owns one is a step away.
  expect(screen.queryByRole('button', { name: 'Sign out' })).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: 'Continuar' }))
  expect(await screen.findByText('Paso 2 de 4')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Continuar' }))
  expect(await screen.findByText('Paso 3 de 4')).toBeTruthy()

  // S10: the save lives on the last step, so Contacto is one more hop away from it.
  fireEvent.click(screen.getByRole('button', { name: 'Continuar' }))
  expect(await screen.findByText('Paso 4 de 4')).toBeTruthy()

  fireEvent.click(screen.getByRole('button', { name: 'Guardar tienda' }))

  // Finishing the edit lands on the panel again, at its own path. The panel is probed by
  // its own column heading: the KPI row it used to carry is not painted any more.
  expect(await screen.findByRole('heading', { level: 2, name: 'Live de TikTok' })).toBeTruthy()
  expect(router.state.location.pathname).toBe('/app')
  expect(data.mutation).toHaveBeenCalledTimes(1)

  // The sidebar entry reaches the same surface.
  fireEvent.click(screen.getByRole('button', { name: 'Tienda' }))
  expect(await screen.findByText('Paso 1 de 4')).toBeTruthy()
  expect(router.state.location.pathname).toBe('/app/store')

  // Leaving the form without saving also returns to the panel.
  fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }))
  expect(await screen.findByRole('heading', { level: 2, name: 'Live de TikTok' })).toBeTruthy()
  expect(router.state.location.pathname).toBe('/app')
  expect(data.mutation).toHaveBeenCalledTimes(1)
})

// The human sees the edit bounce back to the panel on the way from step 2 to step 3, with
// nothing clicked but `Continuar`. This drives the real router through that exact move so a
// bounce inside the routed surface fails here instead of only in Electron.
it('keeps the store form and its step when the operator advances to the last one', async () => {
  withStoredShop()
  const { router } = setup('/app')

  fireEvent.click(await screen.findByRole('button', { name: 'Tienda' }))
  expect(await screen.findByText('Paso 1 de 4')).toBeTruthy()
  expect(router.state.location.href).toBe('/app/store?paso=1')

  // Step 1 is prefilled with the stored shop, so the gating is already satisfied.
  fireEvent.click(screen.getByRole('button', { name: 'Continuar' }))
  expect(await screen.findByText('Paso 2 de 4')).toBeTruthy()
  expect(router.state.location.href).toBe('/app/store?paso=2')
  // The stored datum answers step 2's gating, so the third step is one click away.
  expect((screen.getByLabelText('Tu Nequi') as HTMLInputElement).value).toBe('3005089676')

  fireEvent.click(screen.getByRole('button', { name: 'Continuar' }))
  expect(await screen.findByText('Paso 3 de 4')).toBeTruthy()

  // Still the form, on its own path and its third step; the panel did not take over.
  expect(screen.getByLabelText('Número de WhatsApp')).toBeTruthy()
  expect(screen.queryByRole('heading', { level: 2, name: 'Live de TikTok' })).toBeNull()
  expect(router.state.location.href).toBe('/app/store?paso=3')

  // Contacto opens the last step, and that step survives in the URL like the ones before it: a remount
  // re-reads it instead of falling back to the first one.
  fireEvent.click(screen.getByRole('button', { name: 'Continuar' }))
  expect(await screen.findByText('Paso 4 de 4')).toBeTruthy()
  expect(router.state.location.href).toBe('/app/store?paso=4')
  expect(screen.queryByRole('heading', { level: 2, name: 'Live de TikTok' })).toBeNull()
  // Advancing never saves: the save is what returns the operator to the panel.
  expect(data.mutation).not.toHaveBeenCalled()
})

it('keeps the store form and its step through a transient backend refresh', async () => {
  withStoredShop()
  const { router } = setup('/app')

  fireEvent.click(await screen.findByRole('button', { name: 'Tienda' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Continuar' }))
  expect(await screen.findByText('Paso 2 de 4')).toBeTruthy()
  // Changing step never saves: whatever the form loses now was lost to a remount.
  expect(data.mutation).not.toHaveBeenCalled()

  act(() => {
    state.isRefreshing = true
    listeners.forEach(update => update())
  })
  expect(screen.getByRole('status').textContent).toBe('Checking backend access')

  act(() => {
    state.isRefreshing = false
    listeners.forEach(update => update())
  })

  // Nothing was saved, so whatever the form lost, it lost to the remount.
  expect(data.mutation).not.toHaveBeenCalled()
  // The refresh is transient: the surface and the step it was on survive it.
  expect(screen.queryByRole('heading', { level: 2, name: 'Live de TikTok' })).toBeNull()
  expect(await screen.findByText('Paso 2 de 4')).toBeTruthy()
  expect(router.state.location.pathname).toBe('/app/store')
  expect(data.mutation).not.toHaveBeenCalled()
})

// The connection itself lives on the routed surface: the form threads the two backend actions
// into the wizard, so this drives the real form instead of a component in isolation. The QR only
// opens for a shop that already declares a channel, which is what the stored shop is.
it('opens the shop channel QR through the backend action and never saves the shop', async () => {
  withStoredShop()
  const { router } = setup('/app')

  fireEvent.click(await screen.findByRole('button', { name: 'Tienda' }))
  expect(await screen.findByText('Paso 1 de 4')).toBeTruthy()

  fireEvent.click(screen.getByRole('button', { name: 'Conectar con TikTok' }))

  // The action takes no arguments at all: the caller and the channel come from the session and
  // the stored shop (S7, S8), never from this screen.
  await waitFor(() => expect(data.startConnection).toHaveBeenCalledTimes(1))
  expect(data.startConnection).toHaveBeenCalledWith({})

  // The QR is painted inside the channel block, from the URL the backend returned.
  const block = await screen.findByRole('group', { name: 'Canal de TikTok de la tienda' })
  // Drawing the code is asynchronous: the image exists once the QR has been rendered.
  await waitFor(() => expect(block.querySelector('[data-slot="shop-channel-qr"]')).not.toBeNull())
  const image = block.querySelector('[data-slot="shop-channel-qr"]') as HTMLImageElement
  expect(image.tagName).toBe('IMG')
  expect(image.getAttribute('src')?.startsWith('data:image/svg+xml')).toBe(true)
  // Connecting is not saving: the store form stays open and nothing was written from here.
  expect(data.mutation).not.toHaveBeenCalled()
  expect(router.state.location.pathname).toBe('/app/store')
})

it('paints the backend reason when the QR cannot be opened, and never claims a verification', async () => {
  withStoredShop()
  // The shape ConvexError travels in: the closed code inside `data`.
  data.startConnection.mockRejectedValueOnce({ data: { code: 'tiktok-not-configured' } })
  setup('/app')

  fireEvent.click(await screen.findByRole('button', { name: 'Tienda' }))
  expect(await screen.findByText('Paso 1 de 4')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Conectar con TikTok' }))

  const alert = await screen.findByRole('alert')
  expect(alert.textContent).toContain('Este entorno no tiene configuradas las credenciales de TikTok')
  // No code was handed out, so none is drawn and nothing was verified or saved.
  expect(screen.getByRole('group', { name: 'Canal de TikTok de la tienda' }).querySelector('[data-slot="shop-channel-qr"]')).toBeNull()
  expect(screen.queryByText('Verificado')).toBeNull()
  expect(data.mutation).not.toHaveBeenCalled()
  expect(data.checkConnection).not.toHaveBeenCalled()
})

it('reports the outage where it happened instead of leaving the screen waiting', async () => {
  withStoredShop()
  data.startConnection.mockRejectedValueOnce(new Error('Failed to fetch'))
  setup('/app')

  fireEvent.click(await screen.findByRole('button', { name: 'Tienda' }))
  expect(await screen.findByText('Paso 1 de 4')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Conectar con TikTok' }))

  const alert = await screen.findByRole('alert')
  // A failure this build cannot name is an outage, never a verification.
  expect(alert.textContent).toContain('No pudimos hablar con TikTok ahora mismo.')
  expect(screen.queryByText('Verificado')).toBeNull()
})

// P2 (issue #75), T2: «Productos» stops being a promise. It is a route of its own, a sibling of the
// store form, with its own deep link, so it is reachable by URL and re-read from the URL instead of
// from a click that only exists in component memory.
const catalogueRows = [
  {
    productId: 'p1',
    name: 'Faja moldeadora alta',
    description: 'Control suave, tallas S a XL',
    priceMinor: 8_990_000,
    currency: 'COP',
    quantity: 24,
    active: true,
    archivedAt: null,
  },
]

it('opens the catalogue from the sidebar item and marks it as the current destination', async () => {
  withStoredShop()
  data.catalogue = catalogueRows
  const { router } = setup('/app')

  fireEvent.click(await screen.findByRole('button', { name: 'Productos' }))

  // Its own path, next to `/app/store`, and the screen the shop's catalogue is read on.
  expect(router.state.location.pathname).toBe('/app/products')
  expect(await screen.findByRole('heading', { level: 1, name: 'Productos' })).toBeTruthy()
  // The card names two controls after its product — the drag handle and «Editar» — so the assertion
  // names the one it is about instead of matching both (S8: the handle exists with no live too).
  expect(await screen.findByRole('button', { name: 'Editar Faja moldeadora alta' })).toBeTruthy()

  const sidebar = screen.getByRole('complementary', { name: 'Principal' })
  expect(within(sidebar).getByRole('button', { name: 'Productos' }).getAttribute('aria-current')).toBe('page')
  expect(within(sidebar).getByRole('button', { name: 'Panel' }).getAttribute('aria-current')).toBeNull()

  // Back to the panel, where «Panel» is the current destination again.
  fireEvent.click(within(sidebar).getByRole('button', { name: 'Panel' }))
  expect(await screen.findByRole('heading', { level: 2, name: 'Live de TikTok' })).toBeTruthy()
  expect(router.state.location.pathname).toBe('/app')
})

it('reaches the catalogue by its own deep link and keeps it through a transient refresh', async () => {
  withStoredShop()
  data.catalogue = catalogueRows
  const { router } = setup('/app/products')

  // A private deep link renders the screen directly: the route is part of the tree, not a state the
  // panel had to set first.
  expect(router.state.location.pathname).toBe('/app/products')
  expect(await screen.findByRole('heading', { level: 1, name: 'Productos' })).toBeTruthy()

  act(() => {
    state.isRefreshing = true
    listeners.forEach(update => update())
  })
  expect(screen.getByRole('status').textContent).toBe('Checking backend access')

  act(() => {
    state.isRefreshing = false
    listeners.forEach(update => update())
  })

  // The refresh is transient: the catalogue screen and the path it lives on survive it, exactly as
  // the store form and its step do.
  expect(await screen.findByRole('heading', { level: 1, name: 'Productos' })).toBeTruthy()
  expect(router.state.location.pathname).toBe('/app/products')
  expect(screen.queryByRole('heading', { level: 2, name: 'Live de TikTok' })).toBeNull()
})

// The store form reopens from the catalogue: leaving the catalogue for a stored datum is the same
// hand-off the panel already makes, and it must not land on a route that lost the shop.
it('opens the store form from the catalogue and returns to the panel', async () => {
  withStoredShop()
  const { router } = setup('/app/products')

  const sidebar = await screen.findByRole('complementary', { name: 'Principal' })
  fireEvent.click(within(sidebar).getByRole('button', { name: 'Tienda' }))

  expect(await screen.findByText('Paso 1 de 4')).toBeTruthy()
  expect(router.state.location.pathname).toBe('/app/store')

  fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }))
  expect(await screen.findByRole('heading', { level: 2, name: 'Live de TikTok' })).toBeTruthy()
  expect(router.state.location.pathname).toBe('/app')
})
