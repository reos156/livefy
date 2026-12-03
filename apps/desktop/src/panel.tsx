import { useCallback, useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { useAction, useQuery } from 'convex/react'
import { cn } from 'cn'
import {
  ChevronsLeftIcon,
  ChevronsRightIcon,
  LayoutDashboardIcon,
  LogOutIcon,
  MoonIcon,
  PackageIcon,
  ReceiptIcon,
  StoreIcon,
  SunIcon,
  UserRoundIcon,
  UsersIcon,
  type LucideIcon,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Separator } from '@/components/ui/separator'
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Table, TableBody, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { LogoutButton, useLogout } from './lib/session'
import type { IngestState } from './lib/ingest-bridge'
import { configFunctions, dashboardFunctions, liveFunctions, recheckFunctions, reconnectNotice, shopFunctions, type LiveConnection } from './lib/shop-api'
import { liveFeedFunctions } from './lib/live-feed'
import { WaitingScreen } from './components/waiting-screen'
import { connectionCopy, LiveChannelBar, LiveColumn, useLiveControl, type LiveControl } from './live'
// P1 (issue #74), T4: the Productos column lives in its own module now that it renders a catalogue
// instead of a placeholder. It draws itself with the panel's `Column`, so the pane stays the panel's.
import { ProductsColumn, liveInProgress } from './products'
import { Column } from './column'

// The project's tokens already answer to `.dark` on the document root, so the toggle owns
// that single class and reports its state through `aria-pressed`.
function useThemeToggle() {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains('dark'))
  function toggle() {
    const next = !dark
    document.documentElement.classList.toggle('dark', next)
    setDark(next)
  }
  return { dark, toggle }
}

// B5 (issue #96), S1: how long a failing reading keeps the rail retracted before the panel decides the
// live is gone. A socket that drops is not the end of a live — `failed` is the state main asks a fresh
// ticket from (`electron/main.cjs:203`) and the one the bridge re-arms from (`ingest-bridge.ts`,
// `ticketed()`) — so the rail cannot read the instantaneous status without flickering around every
// drop. It latches on the live and lets go here, when the failure never becomes a reading again: a
// refused mint, a reader that will not come back. Ten seconds outlasts a mint, a socket start and a
// re-attach on a bad network, and is short enough that a live that died for good does not leave the
// panel retracted and locked with nothing on screen to explain it.
const DEAD_READING_MS = 10_000

/**
 * Whether the rail is retracted, derived from the live the panel opened instead of from the socket.
 *
 * S1 (B5): the rail retracts when a live starts and lets go on `ended`, on `idle`, or when a failure
 * outlives `DEAD_READING_MS`. A drop, a retry, a `paused` buffer or a rejected write moves nothing:
 * those are the states a reading comes back from, and reading them literally retracted and expanded
 * the rail around every one of them.
 *
 * S6: this is deliberately not the gate that enables creating or offering. That one belongs to the
 * socket that is delivering, because a product offered over a reading that is not arriving has no
 * comment behind it.
 */
function useLiveRetraction(state: IngestState): boolean {
  const [retracted, setRetracted] = useState(() => liveInProgress(state))
  useEffect(() => {
    if (liveInProgress(state)) {
      setRetracted(true)
      return
    }
    if (state !== 'failed') {
      // `ended`, `idle` and `unsupported` are the states a live is over in, or never was on in.
      setRetracted(false)
      return
    }
    const timer = setTimeout(() => setRetracted(false), DEAD_READING_MS)
    return () => clearTimeout(timer)
  }, [state])
  return retracted
}

// S1/S4: the reason a destination carries while a live is being read. It is the whole sentence the
// operator reads — in the tooltip's one line, and in the item's description — because the rail is
// retracted during a live and the icon is the only thing left to name it.
const LIVE_LOCKED = 'No disponible durante el live'

// The grip's hint, verbatim from the native `title` this rail used to carry.
const RESIZE_HINT = 'Arrastrá o usá las flechas (16 px, Shift 48 px) para ajustar el ancho'

// Sidebar structure, not a control: semantic HTML over the project's own tokens. The
// unreachable destinations stay visible and honestly disabled (no screen exists yet),
// and never link anywhere. Collapsed, the label leaves the DOM so the rail is icon-only
// and the accessible name comes from `aria-label`, which keeps every item reachable.
//
// `soon` and `locked` are two different reasons for an item not to open, and they are told apart on
// purpose: a destination that has no screen is a `disabled` button that says «pronto», while one that
// has a screen and cannot be reached during a live stays focusable — nothing takes its tab stop away —
// so the reason in its name is reachable from the keyboard, and no click reaches the host. Only the
// glyph is attenuated for the locked case: a dimmed button would dim its focus ring with it.
//
// The primitive's bubble explains the control instead of the native `title`, which the operator saw as
// a white OS box outside the theme. It opens on hover and on focus, which is the case that matters for
// a control that answers the keyboard while it refuses the pointer. `hint` is the one sentence a
// control owes when it explains itself: the reason it cannot be reached, or its own name while the rail
// is icon-only. Only the reason is also the description (`aria-describedby`), so the name names the
// destination and a screen reader says «Productos, no disponible durante el live» once; the bubble is
// the sighted surface of that same sentence. A `soon` item keeps no hint: its control is natively
// `disabled`, so no hover trigger could ever fire on it, and the «pronto» it paints states its reason.
function NavItem({ label, icon: Icon, current = false, soon = false, locked = false, collapsed = false, onClick }: {
  label: string
  icon: LucideIcon
  current?: boolean
  soon?: boolean
  locked?: boolean
  collapsed?: boolean
  onClick?: () => void
}) {
  const hintId = useId()
  // A locked destination draws no bubble at all (operator's call, after seeing them clipped): the
  // pointer already turns into a `not-allowed` cursor over it and the click is refused, so a bubble
  // repeated what the cursor said — and it was the one bubble that could never paint, because it
  // opened over the live's native view. The reason still reaches assistive tech through the
  // description below. The name hint stays for a collapsed rail with no live, where nothing covers
  // the bubble and the icons would otherwise be unlabelled.
  const hint = collapsed && !soon && !locked ? label : undefined
  const content = <>
    <Icon aria-hidden="true" className={cn('size-3.5 shrink-0', locked && 'opacity-55')} />
    {!collapsed && <span>{label}</span>}
    {soon && !collapsed && <span className="ml-auto text-[0.6rem] tracking-[0.04em] uppercase">pronto</span>}
  </>
  const item = <button
    type="button"
    aria-current={current ? 'page' : undefined}
    aria-disabled={soon || locked ? true : undefined}
    aria-label={collapsed || locked ? label : undefined}
    aria-describedby={locked ? hintId : undefined}
    disabled={soon}
    onClick={locked ? undefined : onClick}
    className={cn(
      'flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors',
      collapsed && 'justify-center px-0 py-2',
      current ? 'bg-muted font-semibold text-foreground' : 'text-muted-foreground',
      soon ? 'cursor-not-allowed opacity-55' : locked ? 'cursor-not-allowed' : 'hover:bg-muted hover:text-foreground',
    )}
  >{content}</button>

  return <li>
    {hint
      ? <Tooltip>
        <TooltipTrigger render={item} />
        {/* This bubble only exists when the rail is collapsed and nothing is locked, so it lands on
            the app's own bar. Nothing here opens over the live's native view: that layer wins over any
            DOM on top of it. */}
        <TooltipContent side="top" sideOffset={8}>{hint}</TooltipContent>
      </Tooltip>
      : item}
    {locked && <span id={hintId} className="sr-only">{LIVE_LOCKED}</span>}
  </li>
}

// The two destinations the sidebar knows about (P2, issue #75). Each shell states its own instead of
// reading the router, so the same sidebar is drawn by the panel and by the catalogue screen and the
// current item is a fact of the surface that mounts it.
type Destination = 'panel' | 'products'

// The sidebar is exported because the catalogue screen is a sibling of the panel, not a child of it:
// both draw the same navigation through this one component instead of a second copy of the item's
// semantics. `current` says which destination the shell is showing, and the item that is not current
// asks its host to navigate — the panel does not know any route (`onEditStore` already worked that
// way), so the router stays at the edge where it is mounted.
export function Sidebar({ collapsed, onToggleCollapsed, current, locked = false, onOpenPanel, onOpenStore, onOpenProducts }: {
  collapsed: boolean
  onToggleCollapsed: () => void
  current: Destination
  // S1: a live is being read, so the destinations this rail owns are inert and say why. The catalogue
  // screen draws the same rail without a live of its own, and there it is `false`.
  locked?: boolean
  onOpenPanel?: () => void
  onOpenStore: () => void
  onOpenProducts?: () => void
}) {
  // The rail control names itself in its `aria-label` and in the bubble the registry item draws: the
  // noun of the action is the sentence, and no native `title` states it outside the theme.
  const toggleLabel = collapsed ? 'Expandir barra lateral' : 'Contraer barra lateral'
  return <aside
    id="panel-sidebar"
    aria-label="Principal"
    className={cn('flex flex-col gap-1 border-r border-border bg-card py-3', collapsed ? 'px-1' : 'px-2.5')}
  >
    <div className={cn('flex items-center gap-2 pb-2', collapsed ? 'flex-col' : 'px-2')}>
      {!collapsed && <span className="visual-mark" aria-hidden="true">L</span>}
      {!collapsed && <strong className="text-sm font-semibold">Livefy</strong>}
      <Tooltip>
        <TooltipTrigger render={<Button
          variant="ghost"
          size="icon-xs"
          className={cn(!collapsed && 'ml-auto')}
          onClick={onToggleCollapsed}
          aria-expanded={!collapsed}
          aria-controls="panel-sidebar"
          aria-label={toggleLabel}
        />}>
          {collapsed ? <ChevronsRightIcon aria-hidden="true" /> : <ChevronsLeftIcon aria-hidden="true" />}
        </TooltipTrigger>
        <TooltipContent side="right" sideOffset={8}>{toggleLabel}</TooltipContent>
      </Tooltip>
    </div>
    <nav aria-label="Operación" className="flex flex-col gap-1">
      {!collapsed && <p className="px-2 text-[0.625rem] tracking-[0.06em] text-muted-foreground uppercase">Operación</p>}
      <ul className="flex flex-col gap-0.5">
        <NavItem
          label="Panel"
          icon={LayoutDashboardIcon}
          current={current === 'panel'}
          locked={locked}
          collapsed={collapsed}
          onClick={current === 'panel' ? undefined : onOpenPanel}
        />
        <NavItem label="Leads" icon={UsersIcon} soon collapsed={collapsed} />
        <NavItem label="Ventas" icon={ReceiptIcon} soon collapsed={collapsed} />
      </ul>
    </nav>
    <nav aria-label="Catálogo" className="flex flex-col gap-1">
      {!collapsed && <p className="px-2 text-[0.625rem] tracking-[0.06em] text-muted-foreground uppercase">Catálogo</p>}
      <ul className="flex flex-col gap-0.5">
        {/* S1: «Productos» stopped being a promise: it opens the catalogue screen, and it reads as the
            current item there. */}
        <NavItem
          label="Productos"
          icon={PackageIcon}
          current={current === 'products'}
          locked={locked}
          collapsed={collapsed}
          onClick={current === 'products' ? undefined : onOpenProducts}
        />
        <NavItem label="Tienda" icon={StoreIcon} locked={locked} collapsed={collapsed} onClick={onOpenStore} />
      </ul>
    </nav>
    <div className="flex-1" />
    {/* The existing sign-out keeps working in both widths; on the rail its label leaves
        the painted surface and an icon carries it, so the control still fits. */}
    <div className={cn('p-1', collapsed && 'flex justify-center')}>
      <div className={collapsed ? 'relative size-7 [&_button]:size-7 [&_button]:gap-0 [&_button]:p-0 [&_button]:text-[0px]' : undefined}>
        <LogoutButton />
        {collapsed && <LogOutIcon aria-hidden="true" className="pointer-events-none absolute inset-0 m-auto size-3.5 text-muted-foreground" />}
      </div>
    </div>
  </aside>
}

// The top bar's shop identity occupies the slot the dashboard kit reserves for a
// workspace switcher. One shop per operator today, so it is inert and says why instead
// of offering a dropdown with a single entry.
// One shop per operator, so this states which shop the panel is showing instead of
// pretending to switch between several.
function ShopIdentity({ name }: { name: string }) {
  return <p className="flex min-w-0 items-center gap-1.5 text-sm font-medium text-foreground">
    <StoreIcon aria-hidden="true" className="size-4 text-muted-foreground" />
    <span className="truncate">{name}</span>
  </p>
}

// The kit's account menu, with only the entries that exist. `Panel` closes the menu and
// stays, `Modo oscuro` runs the same theme toggle as the top bar, and `Log out` is the
// existing sign-out.
function UserMenu({ onToggleTheme }: { onToggleTheme: () => void }) {
  const logout = useLogout()
  return <DropdownMenu>
    <DropdownMenuTrigger render={<Button variant="ghost" size="icon" aria-label="Menú de la cuenta" />}>
      <UserRoundIcon aria-hidden="true" />
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end" className="min-w-40">
      <DropdownMenuGroup>
        <DropdownMenuItem>Panel</DropdownMenuItem>
        <DropdownMenuItem onClick={onToggleTheme}>Modo oscuro</DropdownMenuItem>
        <DropdownMenuItem disabled={!logout} onClick={logout}>Log out</DropdownMenuItem>
      </DropdownMenuGroup>
    </DropdownMenuContent>
  </DropdownMenu>
}

// One column of the workspace. It lives in `column.tsx` so a column module can draw itself through
// the same shell without importing the panel that mounts it.

// S8 names the six columns the lead table will carry. With no leads there is no row,
// so the header is the whole honest content: no placeholder rows.
const LEAD_COLUMNS = ['Handle', 'WhatsApp', 'Estado', 'Ítems', 'Total', 'Última']

function LeadsColumn({ count }: { count: number }) {
  return <Column
    id="column-leads"
    title="Leads"
    aside={<span className="text-xs text-muted-foreground">{`${count} en el live`}</span>}
  >
    <div className="overflow-x-auto">
      <Table>
        <TableHeader>
          <TableRow>
            {LEAD_COLUMNS.map(column => <TableHead key={column} className="px-1 text-[0.65rem] whitespace-nowrap">{column}</TableHead>)}
          </TableRow>
        </TableHeader>
        <TableBody />
      </Table>
    </div>
    <div className="flex min-h-40 flex-1 flex-col justify-center border border-dashed border-border p-4 text-center">
      <p className="text-xs font-medium text-foreground">Sin leads todavía</p>
      <p className="text-xs text-muted-foreground">Entran en tiempo real. El comprobante se valida o rechaza en esta columna.</p>
    </div>
  </Column>
}

// --- Reparto ajustable de las tres columnas -------------------------------------------
// Session state only: the widths live while the panel is mounted and are never persisted.
// The three columns and the two rails always add up to the width that was measured, which
// is what keeps a resize from leaving a horizontal overflow or a column of no width. Only the
// products/leads pair is adjustable; the first rail is a static boundary (see `Workspace`).
const COLUMN_MIN = [340, 240, 260] as const
// The width below which the three columns cannot all keep their minimum and still fill the
// row. It is the sum of the minimums plus the two rails, and it is what decides between the
// split and the stacked layout (see `useColumnWidths`).
const MIN_TOTAL = COLUMN_MIN[0] + COLUMN_MIN[1] + COLUMN_MIN[2]
const SEPARATOR_WIDTH = 10
const KEY_STEP = 16
const KEY_STEP_LARGE = 48
// The operator set these three numbers by hand, so they are the opening split, not a guess:
// the live column no longer opens as the widest, Leads does. All three stay above their
// minimums, and the products rail still adjusts the pair it splits for the session; the live
// column keeps this width because the guest is positioned from its rectangle.
const DEFAULT_WIDTHS: Widths = [400, 320, 544]
const NARROW_QUERY = '(max-width: 1100px)'
type Widths = [number, number, number]

// What shrinks when the workspace narrows is the slack above the three minimums, never the
// minimums themselves: fitting a column to 1 px left the tracks summing to the measured
// width while every number derived from them — the rails' ARIA, the keyboard step — was
// wrong. The proportions the operator chose are kept in the slack, so a split that was
// already fitted is returned unchanged.
function fitWidths(widths: Widths, budget: number): Widths {
  const total = widths[0] + widths[1] + widths[2]
  if (budget <= 0 || total <= 0) return widths
  // There is no honest three-column split below this width: it would have to break a
  // minimum or overflow the row sideways. The caller stacks instead.
  if (budget < MIN_TOTAL) return widths
  const slack = budget - MIN_TOTAL
  const extras: Widths = [
    Math.max(0, widths[0] - COLUMN_MIN[0]),
    Math.max(0, widths[1] - COLUMN_MIN[1]),
    Math.max(0, widths[2] - COLUMN_MIN[2]),
  ]
  const extraTotal = extras[0] + extras[1] + extras[2]
  // A set already sitting on its minimums has no proportion to keep, so the slack follows
  // the minimums themselves instead of dividing by zero.
  const share = extraTotal > 0 ? extras : [...COLUMN_MIN]
  const shareTotal = extraTotal > 0 ? extraTotal : MIN_TOTAL
  const fitted: Widths = [
    COLUMN_MIN[0] + Math.round(slack * share[0] / shareTotal),
    COLUMN_MIN[1] + Math.round(slack * share[1] / shareTotal),
    COLUMN_MIN[2] + Math.round(slack * share[2] / shareTotal),
  ]
  // Rounding is the only difference left. It lands on the column with the most room above
  // its minimum, which has at least one pixel of it whenever the residue is negative, so
  // the correction can never push a column under its minimum.
  const residue = budget - (fitted[0] + fitted[1] + fitted[2])
  if (residue !== 0) {
    let target: 0 | 1 | 2 = 0
    for (const index of [1, 2] as const) {
      if (fitted[index] - COLUMN_MIN[index] > fitted[target] - COLUMN_MIN[target]) target = index
    }
    fitted[target] += residue
  }
  return fitted
}

// Two neighbouring columns share one total: a separator only moves the line between them,
// so one gives exactly what the other takes and neither drops below its minimum. The live
// column is not part of any such pair: its width is fixed for the session.
function moveColumns(widths: Widths, index: 1, target: number): Widths {
  const pair = widths[index] + widths[index + 1]
  const lower = COLUMN_MIN[index]
  const upper = Math.max(lower, pair - COLUMN_MIN[index + 1])
  const next = Math.min(Math.max(Math.round(target), lower), upper)
  const moved: Widths = [...widths]
  moved[index] = next
  moved[index + 1] = Math.round(pair - next)
  return moved
}

function contentWidth(element: HTMLElement): number {
  const style = getComputedStyle(element)
  const padding = (['paddingLeft', 'paddingRight'] as const).reduce((total, key) => {
    const value = Number.parseFloat(style[key])
    return total + (Number.isFinite(value) ? value : 0)
  }, 0)
  const width = element.clientWidth - padding
  return Number.isFinite(width) && width > 0 ? width : 0
}

// The artboard's breakpoint, read from `matchMedia` instead of a CSS media query because
// the pixel widths are session state: below it the layout is one column and the rail and the
// separator have nothing to separate, so they leave the DOM instead of being drawn and hidden.
// It is exported because the catalogue screen is the same window: below this width it stacks its two
// panes, and one breakpoint read from two copies of the string is a breakpoint that drifts.
export function useNarrowWorkspace(): boolean {
  const read = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(NARROW_QUERY).matches
    : false
  const [narrow, setNarrow] = useState(read)
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return
    const query = window.matchMedia(NARROW_QUERY)
    const update = (event: MediaQueryListEvent) => setNarrow(event.matches)
    setNarrow(query.matches)
    if (typeof query.addEventListener === 'function') query.addEventListener('change', update)
    else if (typeof query.addListener === 'function') query.addListener(update)
    return () => {
      if (typeof query.removeEventListener === 'function') query.removeEventListener('change', update)
      else if (typeof query.removeListener === 'function') query.removeListener(update)
    }
  }, [])
  return narrow
}

// The grid is measured once it exists and again whenever it changes size: the sidebar
// collapsing, the window resizing, the operator dragging the products rail. jsdom reports no
// layout, so nothing happens there and the ARIA contract falls back to the default widths.
function useColumnWidths(narrow: boolean) {
  const grid = useRef<HTMLDivElement | null>(null)
  const observer = useRef<ResizeObserver | null>(null)
  const [widths, setWidths] = useState<Widths>(DEFAULT_WIDTHS)
  // Whether the measured width can hold the three minimums and both rails. When it cannot,
  // the workspace stacks instead of drawing a split it cannot honour: the alternatives are a
  // column under its minimum or a row that scrolls sideways, and S14 rules out both. The
  // stacked layout is the one the artboard already uses below its breakpoint, so the same
  // screen simply arrives a little earlier (a window just above 1100 px with the sidebar
  // expanded is the only real case).
  const [fits, setFits] = useState(true)

  const measure = useCallback(() => {
    if (narrow) return
    const element = grid.current
    if (!element) return
    const available = contentWidth(element)
    if (available <= 0) return
    const next = available - SEPARATOR_WIDTH * 2
    if (next <= 0) return
    setFits(next >= MIN_TOTAL)
    setWidths(current => {
      const fitted = fitWidths(current, next)
      return fitted[0] === current[0] && fitted[1] === current[1] && fitted[2] === current[2] ? current : fitted
    })
  }, [narrow])

  // The panel paints a waiting screen until the dashboard query resolves, so an effect that
  // reads this ref once can run before the grid exists and never observe it afterwards: the
  // columns then kept the opening split whatever the window did. A callback ref attaches the
  // observer the moment the grid appears, and measures right away.
  const gridRef = useCallback((element: HTMLDivElement | null) => {
    grid.current = element
    observer.current?.disconnect()
    observer.current = null
    if (!element) return
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const created = new ResizeObserver(measure)
    observer.current = created
    created.observe(element)
  }, [measure])

  useEffect(() => {
    window.addEventListener('resize', measure)
    return () => {
      observer.current?.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [measure])

  return {
    grid: gridRef,
    widths,
    fits,
    resize: (index: 1, target: number) => setWidths(current => moveColumns(current, index, target)),
  }
}

// The rail itself is the control, so it carries the window-splitter semantics: role,
// orientation, value and keyboard steps. No installed primitive splits a layout — the
// Separator primitive is a static divider — so it draws the line inside this rail and the
// rail owns the interaction. `aria-valuemin`/`aria-valuemax` are exactly the range the keys
// and the drag deliver (`moveColumns` clamps to the same pair), and the value always sits
// inside it, so a step is delivered in full until the bound rather than spent correcting a
// value that had drifted out of range. It is only the products/leads pair now: the live
// boundary is a static rail, so this separator is the one control the distribution has.
function ColumnSeparator({ index, label, width, min, max, onResize }: {
  index: 1
  label: string
  width: number
  min: number
  max: number
  onResize: (index: 1, target: number) => void
}) {
  const rail = useRef<HTMLDivElement | null>(null)
  const drag = useRef<{ x: number; width: number } | null>(null)
  const hintId = useId()

  // The grip said what it does in a native `title`; it says it in the primitive's bubble now, opened
  // from the rail's own focus stop as well as from the pointer. The sentence is also the rail's
  // description, so the keyboard reaches it without the bubble being the only place it lives.
  return <Tooltip>
    <TooltipTrigger render={<div
      ref={rail}
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={Math.max(min, max)}
      aria-valuenow={width}
      aria-valuetext={`${width} píxeles`}
      aria-describedby={hintId}
      className="group/separator relative flex w-2.5 touch-none cursor-col-resize items-center justify-center outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      onKeyDown={event => {
        const step = event.shiftKey ? KEY_STEP_LARGE : KEY_STEP
        if (event.key === 'ArrowLeft') {
          event.preventDefault()
          onResize(index, width - step)
        } else if (event.key === 'ArrowRight') {
          event.preventDefault()
          onResize(index, width + step)
        }
      }}
      onPointerDown={event => {
        drag.current = { x: event.clientX, width }
        rail.current?.setPointerCapture?.(event.pointerId)
        event.preventDefault()
      }}
      onPointerMove={event => {
        const start = drag.current
        if (!start) return
        onResize(index, start.width + (event.clientX - start.x))
      }}
      onPointerUp={() => { drag.current = null }}
      onPointerCancel={() => { drag.current = null }}
    >
      <Separator orientation="vertical" aria-hidden="true" className="absolute inset-y-1 left-1/2 -translate-x-1/2" />
      <span aria-hidden="true" className="relative flex h-11 w-4 flex-col items-center justify-center gap-1 rounded-full border border-border bg-card text-muted-foreground group-hover/separator:bg-muted">
        <span className="size-0.5 rounded-full bg-current" />
        <span className="size-0.5 rounded-full bg-current" />
        <span className="size-0.5 rounded-full bg-current" />
      </span>
      <span id={hintId} className="sr-only">{RESIZE_HINT}</span>
    </div>} />
    <TooltipContent side="right" sideOffset={8}>{RESIZE_HINT}</TooltipContent>
  </Tooltip>
}

function Workspace({ shopName, leadCount, narrow, live, liveConnection, onOpenProducts }: {
  shopName: string
  leadCount: number
  narrow: boolean
  live: LiveControl
  liveConnection: LiveConnection | null
  // S6 (issue #75): the Productos column sends the operator to the catalogue while no live is reading,
  // through the same host callback the sidebar already uses.
  onOpenProducts?: () => void
}) {
  const columns = useColumnWidths(narrow)
  // One column below the artboard breakpoint, and one column when the measured width cannot
  // hold all three minimums: the split would have to break a minimum or overflow the row, so
  // the workspace stacks at that size and returns to the split as soon as it fits again.
  const stacked = narrow || !columns.fits
  const template = `${columns.widths[0]}px ${SEPARATOR_WIDTH}px ${columns.widths[1]}px ${SEPARATOR_WIDTH}px minmax(0, 1fr)`

  return <main aria-labelledby="workspace-title" className="min-h-0 flex-1">
    <h1 id="workspace-title" className="sr-only">{`Panel de ${shopName}`}</h1>
    <div
      ref={columns.grid}
      data-slot="workspace"
      className={cn(
        'grid px-4 pt-5 pb-4',
        narrow ? 'grid-cols-1 gap-2.5 overflow-y-auto'
          // Stacked by measurement: the panel still owns a viewport-sized height, so the grid
          // is the scroller that keeps the stacked columns reachable.
          : stacked ? 'h-full min-h-0 grid-cols-1 gap-2.5 overflow-y-auto'
            : 'h-full min-h-0 items-stretch',
      )}
      style={stacked ? undefined : ({ gridTemplateColumns: template } as CSSProperties)}
    >
      <LiveColumn live={live} liveConnection={liveConnection} onOpenProducts={onOpenProducts} />
      {/* The live column keeps its width: the guest is positioned from that column's
          rectangle, so a drag under it would leave the view painted at the old geometry. The
          rail is a boundary now, not a control — the same 10 px track, drawing the same line,
          with no role, no focus stop, no resize cursor and no grip to grab. */}
      {!stacked && <div aria-hidden="true" className="flex items-center justify-center py-1">
        <Separator orientation="vertical" />
      </div>}
      <ProductsColumn live={live} onOpenProducts={onOpenProducts} />
      {!stacked && <ColumnSeparator
        index={1}
        label="Ancho de la columna Productos"
        width={columns.widths[1]}
        min={COLUMN_MIN[1]}
        max={columns.widths[1] + columns.widths[2] - COLUMN_MIN[2]}
        onResize={columns.resize}
      />}
      <LeadsColumn count={leadCount} />
    </div>
  </main>
}

export function Panel({ onEditStore, onOpenProducts }: { onEditStore: () => void; onOpenProducts?: () => void }) {
  const stats = useQuery(dashboardFunctions.getDashboardStats)
  // S1: the live's channel is a datum of the shop, not of this screen. The panel reads the
  // same shop record the entry screen already subscribes to, so the channel comes from one
  // source and no operator input can name a different one.
  const shop = useQuery(shopFunctions.current)
  // Read from the server: the renderer cannot turn the workshop key on by itself.
  const gate = useQuery(configFunctions.liveGate)
  // T9: whether the shop's account is broadcasting is a server question — the TikTools key is a
  // deployment secret — so the control is handed the action and only ever receives its state.
  const checkStatus = useAction(liveFunctions.checkStatus)
  // T10: the re-read of that connection, fired once when the app opens for this shop. It rotates
  // the refresh token on the backend, so it runs behind the painted panel and never on this path.
  const recheck = useAction(recheckFunctions.recheck)
  const recheckLatest = useRef(recheck)
  recheckLatest.current = recheck
  useEffect(() => {
    // Fire and forget, deliberately: no await on the render path, no spinner and no gate. A
    // rejection is swallowed because this is a maintenance read — an unreachable deployment, a
    // module it does not have yet — and none of that is a reason to break the panel.
    void (async () => {
      try {
        await recheckLatest.current({})
      } catch {
        // Nothing to say and nothing to retry here: the next open asks again.
      }
    })()
  }, [])
  // R3.3 amendment: the reading has to be the live the viewer opens, so the app starts it instead
  // of a command with a handle typed by hand. The action refuses on its own when the channel is
  // off the air or a reading already runs, so this is safe to fire on every open, and it fires
  // behind the painted panel like the re-read above.
  //
  // It waits for the same three facts the viewer uses: reading a channel the viewer refuses to open
  // would put another account's comments on the rail, which is the confusion this whole amendment
  // exists to end.
  const channelReadable =
    (shop?.tiktokBotHandle ?? '').length > 0 &&
    (shop?.tiktokVerifiedAt != null || gate?.allowUnverifiedChannel === true)
  // The reading starts with the power control and nowhere else: it opens a socket in the main
  // process, so a panel that merely mounted has nothing to start and no viewer to read for. The
  // Convex producer this used to call is no longer the thing that reads.
  const [collapsed, setCollapsed] = useState(false)
  const { dark, toggle: toggleTheme } = useThemeToggle()
  const narrow = useNarrowWorkspace()
  // The live control belongs to the panel: the top bar opens the live and the guest's
  // release is tied to the panel unmounting, so both read one instance of it.
  const live = useLiveControl(shop?.tiktokBotHandle ?? null, shop?.tiktokVerifiedAt ?? null, gate?.allowUnverifiedChannel === true, shop?.tiktokReconnectRequired === true, checkStatus)
  // S1 (B5, issue #96): what «the live the panel opened is still on» means. The rail's width and its
  // lock are one fact, so they read one value, and that value survives the states a reading comes back
  // from — a dropped socket, a refused mint, a rejected append — instead of collapsing and expanding
  // around each of them. It is deliberately not the gate the column's offer reads (S6).
  const reading = useLiveRetraction(live.ingest.status.state)
  // S1: the width the screen draws is derived — a live retracts the rail — while the operator's own
  // choice stays in `collapsed`, untouched. Stopping the live therefore restores exactly the rail they
  // had chosen, and the toggle below keeps writing that same one value.
  const railCollapsed = collapsed || reading
  // The guest is positioned from the rectangle the live column reports, and `ResizeObserver`
  // only sees size changes: collapsing or expanding the sidebar moves the column by the
  // sidebar's width without changing the column's own width, so the toggle has to re-report
  // or the guest keeps painting at the origin it had. A live retracting the rail moves it too.
  useEffect(() => { live.report() }, [live.report, railCollapsed])
  // The shop and the dashboard arrive from two queries, and the live channel comes from the
  // first: painting the panel before the shop resolves would show a shop with no channel for a
  // moment, which is a state the operator would read as a fact.
  if (stats === undefined || shop === undefined) return <WaitingScreen label="Cargando tu panel" />
  // The dashboard query still carries `metrics`; the panel stopped painting them and only
  // reads the live connection and the leads it already had.
  const { liveConnection } = stats
  // The badge reports the live the operator is watching: the surface, when one is open, and
  // the state the backend reports otherwise. Deriving it only from the backend left it on
  // "Desconectado" with a live playing next to it.
  const liveState = live.status.mounted
    ? live.status.state === 'ready'
      ? 'Conectado'
      : live.status.state === 'failed' ? 'Error' : 'Conectando'
    : liveConnection ? connectionCopy[liveConnection] : 'Desconectado'
  // The dot is the brand green while the live is up and red while it is not. Lime cannot carry
  // a state alone on a light card (1.17:1 against it), so the label next to it always says the
  // same thing in words; the dot is the accent, never the only signal.
  const liveDot = liveState === 'Conectado'
    ? 'bg-primary'
    : liveState === 'Desconectado' || liveState === 'Error' ? 'bg-destructive' : 'bg-muted-foreground'
  const themeLabel = dark ? 'Cambiar a tema claro' : 'Cambiar a tema oscuro'
  // One provider over the panel's tooltips: the rail's items, the rail control, the theme and the
  // products rail all draw the same registry bubble, and the group is what makes moving from one to
  // the next instant instead of waiting out the primitive's delay again.
  return <TooltipProvider>
    <div className={cn(
      'grid bg-background text-foreground',
      railCollapsed ? 'grid-cols-[3.5rem_1fr]' : 'grid-cols-[13.75rem_1fr]',
      // The workspace is exactly the viewport when it is side by side: that is what gives
      // the live column a bounded height for its viewer. Stacked, the page scrolls instead.
      narrow ? 'min-h-svh' : 'h-svh overflow-hidden',
    )}>
      <Sidebar
        collapsed={railCollapsed}
        onToggleCollapsed={() => setCollapsed(current => !current)}
        current="panel"
        locked={reading}
        onOpenStore={onEditStore}
        onOpenProducts={onOpenProducts}
      />
      <div className="flex min-h-0 min-w-0 flex-col">
        {/* One type size for the whole bar: the shop name, the handle, the state and the actions
            all read at `text-sm` and the same weight, instead of a `text-xs` badge and an arroba
            left at the root size. */}
        <header className="flex flex-wrap items-center gap-2.5 border-b border-border bg-card px-4 py-2 text-sm">
          <ShopIdentity name={stats.shopName} />
          <Separator orientation="vertical" aria-hidden="true" />
          {/* The channel the shop declares, read at the same weight as the rest of the bar. It
              states what the live will open and never offers a field: that is what keeps the
              live of one shop out of another shop's panel. The column below keeps the surface it
              opens. */}
          <LiveChannelBar live={live} />
          {/* T10: TikTok stopped accepting the verified account, so the power control next to this
              notice is closed (the human's call after seeing the flag live: a channel the panel can no
              longer vouch for is not a live it should open). The notice says who fixes it and where. */}
          {shop?.tiktokReconnectRequired === true && <p
            data-slot="channel-reconnect"
            className="min-w-0 text-xs text-pretty text-destructive"
          >
            <strong className="font-semibold">{reconnectNotice('panel').title}</strong>{'. '}{reconnectNotice('panel').body}
          </p>}
          <span className="flex-1" />
          {/* Frameless on purpose: the state is a label, not a control, so it sits in the bar like
              the shop name instead of reading as one more button. */}
          <Badge variant="ghost" className="h-6 gap-1.5 px-1 text-sm hover:bg-transparent hover:text-foreground">
            <span aria-hidden="true" className={cn('size-2 rounded-full', liveDot)} />
            {liveState}
          </Badge>
          <Tooltip>
            <TooltipTrigger render={<Button
              variant="ghost"
              size="icon"
              aria-pressed={dark}
              aria-label={themeLabel}
              onClick={toggleTheme}
            />}>
              {dark ? <SunIcon aria-hidden="true" /> : <MoonIcon aria-hidden="true" />}
            </TooltipTrigger>
            <TooltipContent side="bottom" sideOffset={8}>{themeLabel}</TooltipContent>
          </Tooltip>
          <UserMenu onToggleTheme={toggleTheme} />
        </header>
        <Workspace
          shopName={stats.shopName}
          leadCount={stats.lives.length}
          narrow={narrow}
          live={live}
          liveConnection={liveConnection}
          onOpenProducts={onOpenProducts}
        />
      </div>
    </div>
  </TooltipProvider>
}