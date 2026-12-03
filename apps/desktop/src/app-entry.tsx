import { useState, type ReactNode } from 'react'
import { useAction, useMutation, useQuery } from 'convex/react'
import { Outlet, useNavigate, useSearch } from '@tanstack/react-router'
import { WaitingScreen } from './components/waiting-screen'
import { TooltipProvider } from './components/ui/tooltip'
import { ShopWizard, type WizardStep } from './shop-wizard'
import { LogoutButton } from './lib/session'
import {
  catalogFunctions,
  shopErrorMessage,
  shopFunctions,
  tiktokConnectionFailure,
  tiktokFunctions,
  type CatalogCategory,
  type CatalogDialCode,
  type CatalogPaymentMethod,
  type ChannelCheck,
  type ChannelStart,
  type ShopView,
  type WizardInput,
} from './lib/shop-api'

type ShopScreen = {
  // `null` is a first-run operator: no shop exists yet, and the wizard is the screen.
  shop: ShopView | null
  categories: CatalogCategory[]
  paymentMethods: CatalogPaymentMethod[]
  dialCodes: CatalogDialCode[]
}

// The catalogues the form offers, read once per surface. Painting the form before they
// arrive would show an empty category set the operator could not complete.
function useShopScreen(): ShopScreen | undefined {
  const shop = useQuery(shopFunctions.current)
  const categoryRows = useQuery(catalogFunctions.categories)
  const paymentMethodRows = useQuery(catalogFunctions.paymentMethods)
  const dialCodeRows = useQuery(catalogFunctions.dialCodes)
  if (
    shop === undefined ||
    categoryRows === undefined ||
    paymentMethodRows === undefined ||
    dialCodeRows === undefined
  ) return undefined
  // A catalogue that resolved without rows answers `null` from the hook; the screen
  // still renders so the operator is never stuck on a loading cue that cannot end.
  return {
    shop,
    categories: categoryRows ?? [],
    paymentMethods: paymentMethodRows ?? [],
    dialCodes: dialCodeRows ?? [],
  }
}

// The form itself. It owns the submission — the same create-or-update mutation serves the
// first completion and every later edit — while the surface that hosts it owns navigation.
function StoreForm({ screen, initial, step, onStepChange, onCancel, onSaved, footer }: {
  screen: ShopScreen
  initial: ShopView | null
  step?: WizardStep
  onStepChange?: (step: WizardStep) => void
  onCancel?: () => void
  onSaved?: () => void
  footer?: ReactNode
}) {
  const completeWizard = useMutation(shopFunctions.completeWizard)
  // H2 (S3): the QR lives on the backend, and the two actions are the whole conversation with
  // it. Neither the access token nor the `open_id` comes back here, and no argument names a
  // user, a shop or a handle: the caller and the channel come from the session and the stored
  // shop (S7, S8).
  const startConnection = useAction(tiktokFunctions.startConnection)
  const checkConnection = useAction(tiktokFunctions.checkConnection)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Every outcome reaches the operator: a save that fails for a reason this screen does
  // not recognise still paints the generic sentence, and `try` covers a failure thrown
  // before the promise exists as well as a rejected one.
  async function submit(input: WizardInput) {
    setPending(true)
    setError(null)
    try {
      await completeWizard(input)
      onSaved?.()
    } catch (cause) {
      setError(shopErrorMessage(cause))
    } finally {
      setPending(false)
    }
  }

  // The wizard owns the QR on screen and the polling; this surface only owns the two calls.
  // Every failure becomes a closed code the block translates, so the wizard never sees a
  // thrown error or a promise it has to interpret.
  async function startChannelConnection(): Promise<ChannelStart> {
    try {
      const { scanUrl, expiresAt } = await startConnection({})
      return { ok: true, scanUrl, expiresAt }
    } catch (cause) {
      return tiktokConnectionFailure(cause)
    }
  }

  async function checkChannelConnection(): Promise<ChannelCheck> {
    try {
      return { ok: true, outcome: await checkConnection({}) }
    } catch (cause) {
      return tiktokConnectionFailure(cause)
    }
  }

  return <ShopWizard
    initial={initial}
    categories={screen.categories}
    paymentMethods={screen.paymentMethods}
    dialCodes={screen.dialCodes}
    step={step}
    onStepChange={onStepChange}
    onCancel={onCancel}
    pending={pending}
    error={error}
    onSubmit={submit}
    startChannelConnection={startChannelConnection}
    checkChannelConnection={checkChannelConnection}
    footer={footer}
  />
}

export function AppEntry() {
  const screen = useShopScreen()
  if (!screen) return <WaitingScreen label="Cargando tu tienda" />
  // S12/D3: no shop keeps the operator in the wizard, whatever path they arrived on. A
  // first run has no panel to cancel back to, and the form deliberately carries no
  // session control — except here, where the panel that owns one does not exist yet and
  // removing it would leave a brand-new operator with no way to close the session.
  if (screen.shop === null) return <StoreForm screen={screen} initial={null} footer={<LogoutButton />} />
  // S12/D2: a configured shop lands on the routed surface. The choice of panel or form
  // lives in the URL, so a transient remount re-reads it instead of a lost `useState`.
  // The whole authenticated app draws the registry bubble, not only the panel: the catalogue mounts
  // the same product rows and the same rail, and without a provider here those triggers fall back to
  // the primitive's own hover delay, so one control would answer at two speeds depending on the
  // screen. The panel keeps its own provider because it is also mounted on its own in tests.
  return <TooltipProvider>
    <Outlet />
  </TooltipProvider>
}

// The store form has its own path under the panel. Entering it is what says the operator is
// editing, and the step travels in the search string, so neither survives only in memory.
export function StoreSurface() {
  const screen = useShopScreen()
  const { paso } = useSearch({ from: '/app/store' })
  const navigate = useNavigate()
  if (!screen) return <WaitingScreen label="Cargando tu tienda" />
  function backToPanel() {
    void navigate({ to: '/app' })
  }
  return <StoreForm
    screen={screen}
    initial={screen.shop}
    step={paso}
    onStepChange={step => { void navigate({ to: '/app/store', search: { paso: step }, replace: true }) }}
    onCancel={backToPanel}
    onSaved={backToPanel}
  />
}