import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useAction, useMutation, useQuery } from 'convex/react'
import { Outlet, useNavigate, useSearch } from '@tanstack/react-router'
import { WaitingScreen } from './components/waiting-screen'
import { TooltipProvider } from './components/ui/tooltip'
import { ShopWizard, type WizardStep } from './shop-wizard'
import { LogoutButton } from './lib/session'
import {
  catalogFunctions,
  overlayFunctions,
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
import type { OverlayAnchor } from './lib/overlay-anchors'
import { overlayLinkUrl, readOverlayBaseUrl, type OverlayLink } from './lib/overlay-url'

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
  // The shop the screen is about: `undefined` is the alta, where no row exists yet.
  const shopId = initial?.shopId
  // S7/T2: the overlay's position is the shop's setting and its own write. It is read here, next to
  // the shop, so the screen paints the stored value instead of a default it invented — and an absent
  // anchor still reads as «al pie», which is what the backend and the overlay page read too.
  //
  // S10: the read is skipped while there is no shop. The setting belongs to a shop, and the backend
  // answers that question for an owner without one with a refusal — which `useQuery` throws, inside the
  // very screen that creates the shop. In the alta the position is chosen and travels in the save, so
  // there is nothing to read.
  const overlayAnchor = useQuery(overlayFunctions.anchor, shopId === undefined ? 'skip' : {})
  const setOverlayAnchor = useMutation(overlayFunctions.setAnchor)
  // S1/T6: the address of the overlay page is the shell's loopback route plus the shop's token. The
  // token is issued on first read and rotated only on request, so the address the operator pasted
  // into the encoder keeps answering until they decide otherwise. Both live here, in the surface that
  // owns the backend, and the row paints the composed string it is handed.
  const issueOverlayToken = useMutation(overlayFunctions.token)
  const rotateOverlayToken = useMutation(overlayFunctions.rotateToken)
  const [overlayLink, setOverlayLink] = useState<OverlayLink>({ state: 'loading' })
  // The two calls are re-read from refs, so the read happens once per shop instead of once per render:
  // the hook hands back a new function identity on every one of them.
  const issueToken = useRef(issueOverlayToken)
  issueToken.current = issueOverlayToken
  const rotateToken = useRef(rotateOverlayToken)
  rotateToken.current = rotateOverlayToken
  // The route main is serving. It is kept beside the composed address because a rotation has to
  // rebuild the address without asking the shell again.
  const overlayBaseUrl = useRef<string | null>(null)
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

  // The position is written the moment the operator chooses it, because it is not part of the shop's
  // save. A refused write is left to throw: the wizard owns the sentence, and the position it paints
  // goes back to the stored one.
  async function saveOverlayAnchor(anchor: OverlayAnchor) {
    await setOverlayAnchor({ anchor })
  }

  // The address is asked for only when a shop exists: a first run has no overlay to serve, and the
  // token cannot even be issued without one, so asking would paint a failure on the screen that
  // creates the shop. A read that fails leaves the row saying so instead of an empty field.
  useEffect(() => {
    if (shopId === undefined) return
    let live = true
    void (async () => {
      try {
        const baseUrl = await readOverlayBaseUrl()
        const { token } = await issueToken.current({})
        if (!live) return
        overlayBaseUrl.current = baseUrl
        setOverlayLink({ state: 'ready', url: overlayLinkUrl(baseUrl, token) })
      } catch {
        if (live) setOverlayLink({ state: 'failed' })
      }
    })()
    return () => { live = false }
  }, [shopId])

  // A new address, on request only: rotating is how the previous one stops working, so it belongs to
  // the confirmation the row owns and never to a saved form. A refused rotation is left to throw, so
  // the screen can keep the address that still answers and say why.
  async function rotateOverlayLink(): Promise<string> {
    const baseUrl = overlayBaseUrl.current
    if (baseUrl === null) throw new Error('overlay-url-unavailable')
    const { token } = await rotateToken.current({})
    return overlayLinkUrl(baseUrl, token)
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
    overlayAnchor={overlayAnchor?.anchor}
    // A first run has no shop yet, so the position has no write of its own: the section is painted all the
    // same and the choice travels in the save that creates the shop (S10).
    onOverlayAnchorChange={initial ? saveOverlayAnchor : undefined}
    // The address exists because a shop exists: without one there is no token to read, so the section
    // is painted with the sentence that says when it will be generated instead of an empty field.
    overlayLink={initial ? overlayLink : undefined}
    onRotateOverlayLink={initial ? rotateOverlayLink : undefined}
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