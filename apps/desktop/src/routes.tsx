import { Alert, AlertDescription } from '@/components/ui/alert'
import { createRootRoute, createRoute, createRouter, Link, Outlet, useNavigate, type RouterHistory } from '@tanstack/react-router'
import { AppEntry, StoreSurface } from './app-entry'
import { Panel } from './panel'
import { CatalogueScreen } from './catalogue'
import { isWizardStep, type WizardStep } from './shop-wizard'
import { AccessLanding } from './access'
import { PrivateAccess } from './private-access'

// The panel and the catalogue are siblings, so each one is composed here: navigating between them is
// the router's business, and the screens themselves only ask the host that mounts them. That keeps the
// panel a component with no knowledge of any route, exactly as `onEditStore` already did.
function PanelRoute() {
  const navigate = useNavigate()
  return <Panel
    onEditStore={() => { void navigate({ to: '/app/store', search: { paso: 1 } }) }}
    onOpenProducts={() => { void navigate({ to: '/app/products' }) }}
  />
}

// P2 (issue #75), S1: the catalogue screen of the shop, sibling of the store form and of the panel.
function ProductsRoute() {
  const navigate = useNavigate()
  return <CatalogueScreen
    onOpenPanel={() => { void navigate({ to: '/app' }) }}
    onOpenStore={() => { void navigate({ to: '/app/store', search: { paso: 1 } }) }}
  />
}

function PublicAccess() {
  const navigate = useNavigate()
  return <AccessLanding onEnterApp={() => { void navigate({ to: '/app' }) }} />
}
function PrivateApp() {
  return <PrivateAccess rejected={<><Alert role="status"><AlertDescription>Authentication required</AlertDescription></Alert><Link to="/">Return to access</Link></>}>
    <AppEntry />
  </PrivateAccess>
}
// The store form is a child of the panel, and the step it is on travels in the search
// string. A transient remount therefore re-reads both from the URL: the panel keeps its own
// path (`/app`) and the form its own (`/app/store?paso=N`), never component memory alone.
function storeSearch(search: Record<string, unknown>): { paso: WizardStep } {
  const paso = Number(search.paso)
  // The steps are asked for, not listed: a fourth step added to the wizard travels in the URL like the
  // first three, instead of snapping a remount back to the beginning.
  return { paso: isWizardStep(paso) ? paso : 1 }
}
// The browser document keeps Clerk's hash routing while in-app routes live in a
// memory router that always boots at "/". A private deep link therefore only reaches
// the app as the hash `#/app`. Seed that route, then hand the hash back to Clerk's
// completion step so the public access surface can still mount afterwards.
function deepLinkPath(hash: string) {
  return hash === '#/app' ? '/app' : undefined
}
export function createAppRouter(history: RouterHistory) {
  const deepLink = history.location.pathname === '/' ? deepLinkPath(window.location.hash) : undefined
  if (deepLink) {
    history.replace(deepLink)
    try { window.history.replaceState(window.history.state, '', '#/') } catch { /* keep the deep link if the document forbids rewriting it */ }
  }
  const root = createRootRoute({ component: Outlet })
  const access = createRoute({ getParentRoute: () => root, path: '/', component: PublicAccess })
  const app = createRoute({ getParentRoute: () => root, path: '/app', component: PrivateApp })
  const panel = createRoute({ getParentRoute: () => app, path: '/', component: PanelRoute })
  const store = createRoute({
    getParentRoute: () => app,
    path: '/store',
    component: StoreSurface,
    validateSearch: storeSearch,
  })
  // S1: the catalogue has its own path under the panel, like the store form, so it is reachable by URL
  // and re-read from the URL instead of from a click that only lives in component memory.
  const products = createRoute({ getParentRoute: () => app, path: '/products', component: ProductsRoute })
  return createRouter({ routeTree: root.addChildren([access, app.addChildren([panel, store, products])]), history })
}

declare module '@tanstack/react-router' {
  interface Register { router: ReturnType<typeof createAppRouter> }
}
