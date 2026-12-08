import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { cn } from 'cn'
import { ChevronsDownIcon, ChevronsUpIcon, CircleCheckIcon, MessageSquareIcon, PowerIcon, RadioIcon, TriangleAlertIcon } from 'lucide-react'
import { useAction, useConvex, useMutation, useQuery } from 'convex/react'
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useLiveIngest, type LiveIngest } from './lib/ingest-client'
import { clockOf, initialOf, liveFeedFunctions, nameOf, railHistory, railTimeOf, timelineRows, transcriptPage, type RailRow, type RailUser, type TimelineItem } from './lib/live-feed'
import type { LiveFeed, LiveFeedCounter, LiveFeedWatch } from './lib/live-feed'
import { RAIL_PAGES_NONE, mergeRail, railCanPage, railFirstPage, railIdentity, railOlderPage, railStateFor, type RailPages } from './lib/live-rail'
import type { IngestFacts, IngestStatus } from './lib/ingest-bridge'
import { useLiveSurface } from './lib/live-surface'
import { LIVE_WITHOUT_PRODUCTS, lineupFunctions } from './lib/product-api'
import { liveStatusMessage } from './lib/shop-api'
import type { LiveConnection, LiveStatusView } from './lib/shop-api'

// Operator copy for the state the backend reports. `null` is not a state of its own:
// it means there is no live, which the operator reads as disconnected. The top bar badge
// and the live column header are the two places these states reach the screen.
export const connectionCopy: Record<LiveConnection, string> = {
  connected: 'Conectado',
  reconnecting: 'Reconectando',
  offline: 'Sin conexión',
  'suspended-risk': 'Suspendido',
  disconnected: 'Desconectado',
  ended: 'Finalizado',
}

// The handle rule the open button reads. The authoritative copy lives in the main process
// (`electron/live-surface.cjs`), which validates it before building the address and
// loading it; this copy only decides whether the button is enabled and which reason the
// operator reads. The renderer never builds or names a URL.
const CHANNEL_PATTERN = /^(?=.*[A-Za-z0-9])[A-Za-z0-9._]{2,24}$/
const CHANNEL_REASON_ID = 'live-channel-reason'
// G1 (issue #84): the refusal of an open with an empty list is the one answer that lives in the viewer
// instead of the strip, because it is what the operator sees where the live would be. The power control
// points at this id while the refusal is shown.
const LIVE_REFUSAL_ID = 'live-list-refusal'
const LIVE_REFUSAL_TITLE = 'El live no abrió: la lista del live está vacía'
// The channel belongs to the shop, so a missing or unusable one is a fact about the shop that
// nothing on this screen can change: both sentences state it instead of asking for a value.
const CHANNEL_MISSING = 'Esta tienda no tiene un canal de TikTok, así que el live no se puede abrir.'
// H2 (issue #49): declaring a channel does not prove it belongs to the shop. Until the owner
// authorises that account with TikTok, the panel cannot open a live it cannot vouch for.
const CHANNEL_UNVERIFIED = 'El canal de TikTok de la tienda no está verificado. Verificalo en la configuración de la tienda para abrir el live.'
// Said out loud while the workshop key is on, so a capture test never reads as a verified shop.
const TEST_MODE = 'Modo de pruebas: canal sin verificar'
// TikTok stopped accepting our access to the account, so the channel is no longer something the
// panel can vouch for. Opening anyway would show a live nobody verified.
const CHANNEL_RECONNECT = 'TikTok ya no acepta el acceso a la cuenta del canal. Reconectala en la configuración de la tienda para abrir el live.'
const CHANNEL_INVALID = 'El canal de la tienda no sirve: letras, números, punto y guion bajo, entre 2 y 24 caracteres.'
// The rectangle the guest paints over. The retract control points at it, and retracting it
// is what hides the guest instead of releasing it.
const LIVE_VIEWER_ID = 'live-viewer'
const LIVE_COMMENTS_ID = 'live-comments-title'
// The rows above the surface are the only content that needs an inset of its own: the frame
// they sit above has to reach the region's edges so the live covers it whole.
const STATUS_ROW = 'px-3 py-1.5 text-xs text-muted-foreground'

// The stored value is a handle, and the arroba the bar paints is decoration: a shop that saved
// it with one still hands main the handle alone, which is all `electron/live-surface.cjs`
// accepts.
function channelHandle(stored: string | null): string {
  return (stored ?? '').trim().replace(/^@/, '')
}

function channelProblem(
  handle: string,
  verifiedAt: number | null,
  allowUnverified: boolean,
  reconnectRequired: boolean,
): string | null {
  if (!handle) return CHANNEL_MISSING
  if (!CHANNEL_PATTERN.test(handle)) return CHANNEL_INVALID
  // A dead access is not a capture-test convenience: it means the link is gone, and the workshop
  // key does not lift it.
  if (reconnectRequired) return CHANNEL_RECONNECT
  // A verified channel is the only one this panel may open: the proof is what keeps the operator
  // from pointing the surface at another shop's live. The deployment key lifts that rule for the
  // capture tests, and nothing else does.
  if (verifiedAt === null && !allowUnverified) return CHANNEL_UNVERIFIED
  return null
}

// The live control is owned by the panel, not by the column: the channel that opens the live
// is the shop's, and the surface lifetime has to be the panel's, because the guest is a
// sibling of this document and only a panel unmount releases it. The hook returns that same
// object to the bar and to the column, so both read one state.
//
// T9 (issue #49): `open()` asks the server whether the account is broadcasting before it mounts
// anything, because TikTok's page for an account that is off air is «El LIVE finalizó» plus
// other shops' suggested lives. Only a confident `offline` keeps the viewer closed.
export function useLiveControl(
  channel: string | null,
  verifiedAt: number | null,
  allowUnverified: boolean,
  reconnectRequired: boolean,
  checkStatus: (args: Record<string, never>) => Promise<LiveStatusView>,
) {
  const live = useLiveSurface()
  // T7 (issue #60): the reading itself. The socket lives in the main process and its batches are
  // written from here, so the power control is what starts and stops it.
  const ingest = useLiveIngest()
  const { status } = live
  // The capture follows the power control: opening the live starts the socket in the main process
  // and closing it stops it. The transmission is still marked through Convex, because the rail's
  // «La lectura está detenida» reads it from there.
  const stopReading = useMutation(liveFeedFunctions.stopReading)
  // G1 (issue #84), S1/S2: what «hay productos» means — at least one product in the live's list, which
  // is the list the Productos column paints and not the shop's catalogue. `lineup:current` answers the
  // shop's prepared list with `liveId: null` while no live exists, which is exactly «the live's list»
  // before a live exists. Convex dedupes, so this is the same subscription the column already made.
  const lineup = useQuery(lineupFunctions.current)
  const hasProducts = (lineup?.items.length ?? 0) > 0
  // S1: the channel arrives from the shop record. There is no setter, because no path in
  // this screen may name a different live than the one the shop declares (S6: the operator's
  // own TikTok account never takes part either).
  const handle = channelHandle(channel)
  // The handle that actually opened the live, so a retry asks for the channel that failed
  // instead of whatever the shop holds once it changes.
  const [requested, setRequested] = useState<string | null>(null)
  const [opening, setOpening] = useState(false)
  // What the last check said, as the sentence the column paints: `null` while the account is
  // broadcasting or before anything was asked. Both the refusal and the "could not check" note
  // ride the same reason row the power control points at.
  const [notice, setNotice] = useState<string | null>(null)
  // The notice answers «¿se puede abrir ahora?», and that question belongs to the attempt: once the
  // viewer is not mounted — the live was closed, or it ended on its own — there is nothing left to
  // answer, and a sentence that stayed behind made the panel look like it never came back to the
  // state it opens with. It is not cleared on the attempt itself: a check that answered `offline`
  // never mounts, and its sentence is the whole explanation of why the live did not open.
  useEffect(() => {
    if (!status.mounted) setNotice(null)
  }, [status.mounted])
  // S1: the refusal of an open with an empty list. It is deliberately not `notice`: that one belongs
  // to the broadcast check, and a refusal hanging off it would outlive its own reason. This one is
  // born on the attempt and dies with the emptiness that produced it.
  const [refused, setRefused] = useState(false)
  const problem = channelProblem(handle, verifiedAt, allowUnverified, reconnectRequired)
  // The bar paints the account only while it is proven: an unverified handle is not this shop's
  // channel, so showing it would name an account the panel refuses to open.
  const verified = verifiedAt !== null
  // The bar names the account while it is proven, or while the workshop key is on and the panel
  // says so. Without either, naming it would present an unproven account as the shop's channel.
  const named = verified || allowUnverified
  // The shop's channel is the only way in, so the button stays inert until what it would
  // open is a channel main will accept.
  const canOpen = live.available && !problem && !status.mounted && !opening

  // S1/T1: the refusal is cleared by the fact that made it — the query answering items again — and by
  // nothing else, so it can never survive into a live that ended up mounted.
  useEffect(() => {
    if (hasProducts) setRefused(false)
  }, [hasProducts])

  async function open(): Promise<boolean> {
    if (!canOpen) return false
    // S1/S2: the control stays tappable on purpose — it is not a control switched off in silence — and
    // the refusal is the whole answer: no surface is mounted and no reading starts.
    //
    // A list that has not answered yet is not an empty list: `lineup` is `undefined` until the query
    // lands, and refusing there would name a motive nobody gave us. The attempt goes on and the
    // server, which reads the prepared list itself, stays the backstop of the rule.
    if (lineup !== undefined && !hasProducts) {
      setRefused(true)
      return false
    }
    setRefused(false)
    setOpening(true)
    try {
      const answer = await checkBroadcast()
      // The sentence for this answer: the fact that the account is off air, or the note that the
      // check itself could not be made. `live` clears it.
      setNotice(liveStatusMessage(answer))
      // A confident `offline` is the only answer that keeps the viewer closed. Everything else —
      // including every `unknown` reason — mounts exactly as it did before this check existed,
      // so an outage or an expired key never leaves the operator without the live.
      if (answer.state === 'offline') return false
      await live.mount(handle)
      setRequested(handle)
      return true
    } finally {
      setOpening(false)
    }
  }

  // The check is the server's: it reads the shop's channel from the stored shop and the TikTools
  // key from the deployment, and the renderer only receives the closed state. A check that throws
  // — an unreachable deployment, an action this build does not have yet — is the `unknown` state,
  // so it opens the viewer instead of taking the panel down with it.
  async function checkBroadcast(): Promise<LiveStatusView> {
    try {
      const answer = await checkStatus({})
      // Reading the answer inside the guard is deliberate: a deployment that lags this renderer
      // answers something this build cannot read, and that is an unknown check too.
      if (answer.state === 'live' || answer.state === 'offline') return answer
      return { state: 'unknown', reason: answer.reason }
    } catch {
      return { state: 'unknown', reason: 'failed' }
    }
  }

  // One action, not two: the same control opens the live and closes it. The bar's button asks
  // this what the live is doing now instead of keeping a second button for the other half.
  async function toggle() {
    if (status.mounted) {
      await live.unmount()
      // Behind the closed surface, like every other maintenance call on this screen: the power
      // control answers at once and the reading stops in the background. The socket is cut first —
      // nothing else arrives — and the transmission is marked stopped so the rail can say so.
      void ingest.stop()
      void stopReading({}).catch(() => undefined)
      return
    }
    const opened = await open()
    // Only a viewer that actually mounted starts a reading: a check that kept the surface closed
    // leaves nothing to read. The socket reads the same live the surface shows, and the server is
    // told the transmission is running.
    if (opened) void ingest.start()
  }

  return { ...live, handle, requested, opening, problem, notice, refused, canOpen, open, toggle, verified, named, ingest, testMode: allowUnverified && !verified }
}

export type LiveControl = ReturnType<typeof useLiveControl>

// The top bar group that opens the live. It states the shop's channel and never asks for one:
// the live the operator can open is the shop's own, so there is nothing to type here.
export function LiveChannelBar({ live }: { live: LiveControl }) {
  // Without the native surface there is nothing this channel could open, so the bar keeps the
  // inert call to action and the column explains why.
  if (!live.available) {
    return <Button disabled aria-describedby="first-live-note">Conectá tu primer live</Button>
  }
  // The explanation only exists while there is one to give, so the button never points at an
  // element that was not rendered. A blocking problem comes first: it is about the channel the
  // shop declares, and the check never ran in that case. G1 (issue #84): the refusal of an open with
  // an empty list is the answer to the click the operator just made, and it is painted inside the
  // viewer — the control describes that one while it is shown, so it says why it did not open and
  // never announces a second copy of the same motive from the strip.
  const reasonId = live.refused
    ? LIVE_REFUSAL_ID
    : live.problem ?? live.notice ? CHANNEL_REASON_ID : undefined
  // The channel that is open, or the one the shop declares while there is none. Both are the
  // shop's; the bar only ever reads it.
  const channel = live.requested ?? live.handle
  // The power control's hint is the primitive's bubble, never a native `title`: the OS box ignored the
  // theme. It repeats the name the button already carries, so it is not wired as a description — the
  // pressed state, the name and the click path stay the button's own.
  const powerLabel = live.status.mounted ? 'Cerrar el live' : 'Abrir el live'
  return <div className="flex min-w-0 flex-wrap items-center gap-2">
    {/* A shop with no channel has nothing to state here: the column carries the reason and the
        power control points at it, so the bar does not paint an empty arroba. */}
    {channel && live.named && <p className="flex min-w-0 items-center gap-1.5">
      {/* The arroba is a fixed part of the handle, never something the operator types. */}
      <span aria-hidden="true" className="text-muted-foreground">@</span>
      <span className="truncate font-medium text-foreground">{channel}</span>
    </p>}
    {/* The workshop key is announced, never implied: an unverified channel opened for a capture
        test must not read as a shop whose account was proven. */}
    {live.testMode && <p className="text-xs text-muted-foreground">{TEST_MODE}</p>}
    {/* A power glyph instead of a label: it carries the same action in both states and the
        button reports which one it is doing. The name and the pressed state are what assistive
        technology reads, so the icon is never the only signal. */}
    <Tooltip>
      <TooltipTrigger render={<Button
        variant={live.status.mounted ? 'default' : 'outline'}
        size="icon"
        onClick={() => { void live.toggle() }}
        // Open needs a usable handle; closing never needs one.
        disabled={live.status.mounted ? false : !live.canOpen}
        aria-pressed={live.status.mounted}
        aria-label={powerLabel}
        aria-describedby={reasonId}
      />}>
        <PowerIcon aria-hidden="true" />
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={8}>{powerLabel}</TooltipContent>
    </Tooltip>
  </div>
}

// The live column is one card with two regions: the surface the guest paints over and the
// comments below it. Retracting moves the surface out of the layout without unmounting the
// guest, so the column can hand its height to the comments and give it back unchanged.
export function LiveColumn({ live, liveConnection, onOpenProducts }: {
  live: LiveControl
  liveConnection: LiveConnection | null
  // G1 (issue #84): the way to the catalogue, handed down by the panel exactly as the sidebar and the
  // Productos column already receive it. The refusal's action reuses that one callback, so the live
  // column knows no route and no second navigation is invented here.
  onOpenProducts?: () => void
}) {
  const { status, report, setVisible } = live
  // Session state, not persisted: the operator retracts the surface for the session, and a
  // reopened panel starts with the live visible again.
  const [retracted, setRetracted] = useState(false)
  // The retract control's hint is the bubble the registry item draws, not the native `title` it used to
  // carry; it repeats the name, so nothing is described twice.
  const retractLabel = retracted ? 'Mostrar el live' : 'Retraer el live'
  // The informational answer lives in the empty viewer while the viewer is empty. Once it mounts
  // there is no empty state to hold it, so it moves to the strip rather than disappearing.
  const idleNotice = status.state === 'idle' ? null : live.notice
  // A retracted surface is hidden, not resized: main refuses a rectangle with no visible
  // area, so a 0×0 measurement would leave the guest painting over the comments at its last
  // rectangle. Expanding re-measures first and then shows the guest, so it reappears where
  // the columns put it. `status.mounted` is in the keys because a live opened while the
  // viewer is retracted has to be hidden as soon as it exists.
  useEffect(() => {
    if (retracted) {
      void setVisible(false)
      return
    }
    report()
    void setVisible(true)
  }, [retracted, status.mounted, report, setVisible])

  return <section aria-labelledby="column-live" className="flex min-h-0 min-w-0">
    <div className="flex min-h-0 w-full flex-col">
      <div className="flex min-h-10 flex-row flex-wrap items-center gap-2 border-b border-border">
        <h2 id="column-live" className="text-[0.7rem] font-medium tracking-[0.05em] text-muted-foreground uppercase">Live de TikTok</h2>
        {liveConnection !== null && <span className="text-xs text-muted-foreground">{connectionCopy[liveConnection]}</span>}
        <span className="flex-1" />
        <Tooltip>
          <TooltipTrigger render={<Button
            variant="ghost"
            size="icon-xs"
            aria-expanded={!retracted}
            aria-controls={LIVE_VIEWER_ID}
            aria-label={retractLabel}
            onClick={() => setRetracted(current => !current)}
          />}>
            {retracted ? <ChevronsUpIcon aria-hidden="true" /> : <ChevronsDownIcon aria-hidden="true" />}
          </TooltipTrigger>
          {/* Upward for the same reason as the rail: downward it lands on the live's native view
              and gets clipped; above the live's own header there is only the app's bar. */}
          <TooltipContent side="top" sideOffset={8}>{retractLabel}</TooltipContent>
        </Tooltip>
      </div>
      {/* Retracted, this region leaves the layout through the `hidden` attribute. The guest
          itself stays mounted and is taken off screen by main, not shrunk to nothing. The
          basis gives it 70 % of the column while both regions are visible; retracting leaves
          the whole column to the comments. No padding: the rectangle main positions the guest
          over is the frame below, so an inset here would only show as an uncovered band
          between the header and the live. */}
      <div
        id={LIVE_VIEWER_ID}
        role="region"
        aria-label="Superficie del live de TikTok"
        hidden={retracted}
        className="flex min-h-0 basis-0 grow-[70] flex-col gap-2"
      >
        {/* The reason the button is inert is visible text and the button points at it, so the
            explanation is not carried by an attribute alone. These rows carry their own inset:
            the frame below stays flush with the region, because the guest covers it whole. */}
        {/* The strip carries only what blocks the control, because the button points at it. The
            informational answer — «the account is not broadcasting» — belongs to the empty viewer
            instead: it explains what the operator is looking at, in the place they are looking. */}
        {live.available
          ? (live.problem ?? idleNotice) && <p id={CHANNEL_REASON_ID} className={STATUS_ROW}>{live.problem ?? idleNotice}</p>
          : <p id="first-live-note" className={STATUS_ROW}>La conexión de lives llega en la próxima etapa.</p>}
        {status.state === 'failed' && <Alert variant="destructive" role="alert" className="mx-3">
          <AlertDescription>{`TikTok no cargó: ${status.reason}. Revisá la conexión y reintentá.`}</AlertDescription>
          <AlertAction>
            <Button variant="outline" size="xs" onClick={() => { if (live.requested) void live.restart(live.requested) }}>Reintentar</Button>
          </AlertAction>
        </Alert>}
        {/* One status element: the spinner is decoration next to the sentence, not a second
            announcement of the same load. */}
        {status.state === 'loading' && <p role="status" className={cn('flex items-center gap-2', STATUS_ROW)}>
          <Spinner aria-hidden="true" role="presentation" /> Cargando TikTok…
        </p>}
        {/* The guest paints over this rectangle, so the empty state belongs to `idle` alone:
            during a load or after a failure it would contradict what the column just said. The
            viewer takes the rest of the region but keeps a floor, so a narrow column can never
            collapse it to nothing. This element is exactly what `report()` measures, so it
            reaches the region's edges: the guest then covers the whole viewer instead of the
            inset it used to paint inside. */}
        <div
          ref={live.frame}
          aria-busy={status.state === 'loading' || undefined}
          className="grid min-h-40 flex-1 place-items-center overflow-hidden border border-dashed border-border bg-muted p-4 text-center"
        >
          {/* G1 (issue #84), S1/S7: the attempt to open a live whose list is empty answers in the place
              the live would paint — the same dashed frame the guest covers when it mounts — with the
              motive, the step that fixes it and the way to that step. It comes before the check's own
              answer because it is the answer to the click the operator just made, and the two never
              paint together: one box, one sentence, one action. */}
          {status.state === 'idle' && (live.refused
            ? <Alert
              id={LIVE_REFUSAL_ID}
              role="alert"
              className="w-full items-start gap-y-1 border-warning/40 bg-warning/10 px-4 py-3"
            >
              {/* The same tokens as the answer below: only the icon, the border and the tint carry the
                  warning, and the title stays in the foreground so the box keeps being readable. */}
              <TriangleAlertIcon aria-hidden="true" className="text-warning" />
              <AlertTitle>{LIVE_REFUSAL_TITLE}</AlertTitle>
              {/* The one sentence of the rule (`LIVE_WITHOUT_PRODUCTS`), shared with the code the server
                  refuses with: the viewer never words it a second time. */}
              <AlertDescription>{LIVE_WITHOUT_PRODUCTS}</AlertDescription>
              {/* The action at the foot, as the artboard draws it. Only when the panel handed the way
                  there: a button that goes nowhere is worse than the sentence alone. */}
              {onOpenProducts !== undefined && <Button
                variant="outline"
                size="sm"
                className="col-span-full justify-self-center"
                onClick={onOpenProducts}
              >Ir al catálogo</Button>}
            </Alert>
            : live.notice
              ? <Alert
                role="status"
                className="w-full items-start gap-y-1 border-warning/40 bg-warning/10 px-4 py-3"
              >
                {/* Only the icon, the border and the tint carry the warning: the title stays in the
                    foreground and the description in muted, which is what keeps the box readable. */}
                {/* The warning triangle, not a prohibitory circle: the state is «nothing is on air»,
                    not «this is forbidden», and the shape has to say so before the words do. */}
                <TriangleAlertIcon aria-hidden="true" className="text-warning" />
                <AlertTitle>La cuenta no está transmitiendo</AlertTitle>
                <AlertDescription>{live.notice}</AlertDescription>
              </Alert>
              : <div>
                <p className="text-xs font-medium text-foreground">Ningún live conectado</p>
                <p className="text-xs text-muted-foreground">Al conectar, el live se abre en una superficie aislada; la recepción de sus eventos —comentarios, regalos y espectadores— llega en la próxima etapa.</p>
              </div>)}
        </div>
      </div>
      {/* No reader exists yet (the TikTools key answers 401), so the region states that
          instead of painting a feed, a count or a scroll control that would invent data. The
          basis is the other 30 % of the column: together with the viewer's 70 % it fills the
          card while both are visible, and it grows into the whole column when the viewer is
          retracted and leaves the flex line. */}
      <div
        role="region"
        aria-labelledby={LIVE_COMMENTS_ID}
        className="flex min-h-0 basis-0 grow-[30] flex-col pt-3"
      >
        <LiveComments ingest={live.ingest} onRetry={() => live.ingest.start()} />
      </div>
    </div>
  </section>
}
/** The shape every state without a list shares: one glyph, one sentence, and why it matters. */
function RailNote({ icon, title, children }: { icon: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="mt-2.5 flex min-h-0 flex-1 flex-col items-center justify-center gap-1.5 border border-dashed border-border p-4 text-center">
      <span className="text-muted-foreground" aria-hidden="true">{icon}</span>
      <p className="text-xs font-medium text-foreground">{title}</p>
      {children ? <p className="max-w-[34ch] text-xs text-muted-foreground">{children}</p> : null}
    </div>
  )
}

/** The avatar slot every row shares: a letter today, the TikTok picture when the CSP allows it. */
function RailAvatar({ user }: { user: RailUser | null }) {
  return (
    <span
      aria-hidden="true"
      className="grid size-6 place-items-center rounded-full border border-border bg-muted text-[0.625rem] font-bold text-muted-foreground uppercase"
    >
      {user === null ? '?' : initialOf(user)}
    </span>
  )
}

/** Who said it and when, the line every row starts with. */
function RailWho({ user, at }: { user: RailUser | null; at: number }) {
  return (
    <p className="flex items-baseline gap-1.5">
      <b className="truncate text-[0.72rem] font-semibold">{nameOf(user)}</b>
      <time dateTime={new Date(at).toISOString()} className="text-[0.625rem] text-muted-foreground tabular-nums">
        {clockOf(at)}
      </time>
    </p>
  )
}

/**
 * One row of the thread, drawn by its kind. A gift says what was sent and how many, and a run of
 * likes is one row rather than forty. A join is not a row (R3.6, issue #68).
 */
function RailRowView({ row }: { row: RailRow }) {
  if (row.kind === 'comment') {
    return (
      <li className="grid grid-cols-[1.5rem_minmax(0,1fr)] items-start gap-2">
        <RailAvatar user={row.user} />
        <div className="min-w-0">
          <RailWho user={row.user} at={row.at} />
          <p className="mt-px text-xs break-words">{row.text}</p>
        </div>
      </li>
    )
  }

  if (row.kind === 'gift') {
    return (
      <li className="grid grid-cols-[1.5rem_minmax(0,1fr)] items-start gap-2">
        <RailAvatar user={row.user} />
        <div className="min-w-0">
          <RailWho user={row.user} at={row.at} />
          <p className="mt-px flex flex-wrap items-baseline gap-1 text-xs break-words">
            <span className="text-muted-foreground">envió</span>
            <b className="font-semibold">{row.giftName}</b>
            <span className="text-muted-foreground tabular-nums">×{row.repeatCount}</span>
            {row.diamondCount === undefined ? null : (
              <span className="text-[0.625rem] text-muted-foreground tabular-nums">· {row.diamondCount} 💎</span>
            )}
          </p>
        </div>
      </li>
    )
  }

  const names = row.users.slice(0, 2).map(nameOf)
  const label =
    row.count === 1 && names.length === 1
      ? `${names[0]} dio me gusta`
      : names.length === 0
        ? `${row.count} me gusta`
        : `${names.join(' y ')}${row.count > names.length ? ` y ${row.count - names.length} más` : ''} dieron me gusta`
  return (
    <li className="grid grid-cols-[1.5rem_minmax(0,1fr)] items-start gap-2">
      <span
        aria-hidden="true"
        className="grid size-6 place-items-center rounded-full border border-border text-[0.6rem] text-muted-foreground"
      >
        ♥
      </span>
      <p className="text-xs text-muted-foreground">
        {label}
        <time dateTime={new Date(row.at).toISOString()} className="ml-1.5 text-[0.625rem] tabular-nums">
          {clockOf(row.at)}
        </time>
      </p>
    </li>
  )
}

/**
 * The newest rows of the live the rail draws: the same forty `liveFeed`'s page was cut to
 * (`convex/liveFeed.ts`'s `LIMIT`), so the window the operator knows did not change with the source.
 *
 * S19 (issue #104): it bounds the live's edge and not the history. The pages read backwards are drawn
 * above it — «el scroll agrega historia arriba» — and a row the operator walked back to is never cut
 * out from under them.
 */
const RAIL_LIMIT = 40

/**
 * S19/S21 (issue #104): how close to an edge a scroll counts as being at it. The top is a hair
 * tolerant so the older page is asked for before the operator reads a gap; «at the bottom» is a band
 * because a scroll position never lands on the exact pixel, and a following rail that missed it once
 * would stop following for the rest of the live.
 */
const RAIL_TOP = 2
const RAIL_BOTTOM = 24

/** S11 (issue #104): the record's fallback page, with the live it belongs to. */
type RecordPage = { liveId: string | null; rows: TimelineItem[]; more: boolean }

/**
 * The record's live row, as the states are read against it while this machine has no reading of its
 * own (S16). Only facts travel: `status` is not a state of the ingestor's vocabulary, and turning it
 * into one would be a second rule for the same six readings — the one `./live-rail` owns. What
 * matters here is the ending (`endedAt`/`endReason` are what tell a live the vendor finished from a
 * reading that was cut) and the counter the note prints.
 *
 * `failure` is deliberately left out: the record writes a failure with a string code and an English
 * `meaning`, while a reading writes it with the socket's numeric close and its attempts. Mapping one
 * onto the other would invent a close nobody reported.
 */
function recordFacts(
  witness: LiveFeedWatch | null | undefined,
  counter: LiveFeedCounter | null | undefined,
): IngestFacts {
  if (witness === undefined || witness === null) return {}
  const facts: IngestFacts = {}
  // V4 (issue #110), S3: the counter is a document of its own and it may still be loading, so it is
  // copied when it answers. Standing in a zero while it does would print a count the live never had.
  if (counter !== undefined && counter !== null) facts.comments = counter.comments
  if (witness.endedAt !== undefined) facts.endedAt = witness.endedAt
  if (witness.endReason !== undefined) facts.endReason = witness.endReason
  return facts
}

/**
 * The rail (R3.3, issue #58): what the reading actually heard, and the states that keep «no se pudo
 * leer» from ever looking like «no hay comentarios».
 *
 * Direction 01 of `design/riel-comentarios`: the state takes the region's whole area when there is
 * no list to show. The tradeoff is accepted on purpose — a failed reading hides the comments
 * already read — because the opposite mistake, reading old comments as if they were arriving, is
 * the one that costs the operator a customer.
 */

function LiveComments({ ingest, onRetry }: { ingest: LiveIngest; onRetry: () => Promise<unknown> }) {
  // S14/S15 (issue #104): the thread is this machine's now. The first page is the live's own local
  // transcript (S10), the record answers it only when the disk cannot (S11), and everything that
  // arrives while the panel is open is pushed by the bridge (S15). Exactly one subscription is left
  // — `watch`, one row — because a reading that ended somewhere else is a fact the local stream
  // cannot know (B3, issue #96).
  const convex = useConvex()
  // The client, read through a ref so the callbacks below keep one identity: `convex` may hand back
  // a different object on a render, and an effect that depended on it would reset the thread — and
  // then reset it again on the render that reset caused.
  const client = useRef(convex)
  client.current = convex
  const status = ingest.status
  const session = status.session
  // Following is the default: the operator wants the newest message, not the oldest. The chip turns
  // it off so someone reading back is not dragged to the bottom on every arrival.
  const [follow, setFollow] = useState(true)
  const [retrying, setRetrying] = useState(false)
  const [retryFailed, setRetryFailed] = useState(false)
  const list = useRef<HTMLUListElement | null>(null)

  // S15: the queue the stream pushes. It is neither a window nor a history: what arrives is appended
  // and the merge decides what the rail shows. Nothing is buffered for a listener that arrives late,
  // so a mount draws its own first page and then everything from that moment on.
  //
  // S3: the retracted comments arrive with it as the set published so far, and the merge hides the
  // rows they name — in the page and in the tail, so a comment stored before the withdrawal cannot
  // survive on screen just because this mount never saw the frame that retracted it.
  const [tail, setTail] = useState<TimelineItem[]>([])
  const [withdrawn, setWithdrawn] = useState<string[]>([])
  // S19: one older page in flight at a time, and the height the list had before it arrived so the
  // operator's row does not move under their eyes.
  const asking = useRef(false)
  const heightBefore = useRef<number | null>(null)
  // Which session the history belongs to, read after an await to tell a page of this live from one
  // that landed after the mount moved on.
  const readingSession = useRef<string | undefined>(session)
  readingSession.current = session
  const subscribe = ingest.subscribe
  useEffect(() => subscribe(update => {
    setTail(current => [...current, ...update.rows.map(row => row.item)])
    setWithdrawn(update.withdrawn)
  }), [subscribe])

  // S10/S11/S19: the history. `pages` is what this machine's transcript answered — the first page and
  // every older one the operator walked back to — `page` is the record's fallback, asked for once per
  // mount and only when the disk cannot answer, and `answered` is whether the question is settled at
  // all. Until it is, the rail says it is looking, exactly as it did while `feed` was `undefined`; it
  // never claims «no hay vivo» about a question nobody answered.
  const [pages, setPages] = useState<RailPages>(RAIL_PAGES_NONE)
  const [page, setPage] = useState<RecordPage | null>(null)
  const [answered, setAnswered] = useState(false)
  const record = useRef<Promise<RecordPage | null> | null>(null)
  const askRecord = useCallback(async (): Promise<RecordPage | null> => {
    // One read per mount (S14): a second look — a session that appeared after the mount — reuses the
    // answer instead of asking again, and a write never asks at all.
    record.current ??= client.current.query(liveFeedFunctions.feed, {}).then(
      (answer: LiveFeed | null) => answer === null
        ? null
        : { liveId: answer.live?.liveId ?? null, rows: answer.timeline, more: answer.hasMore },
      // A page that could not be read is not «no history»: it is no answer, and the rail keeps
      // looking instead of claiming something about the shop.
      () => null,
    )
    return await record.current
  }, [])

  useEffect(() => {
    let alive = true
    // The thread belongs to the session that reads it: a new session is a new live, and nothing the
    // previous one left is this live's thread — including how far back it had been read.
    setPages(RAIL_PAGES_NONE)
    setTail([])
    setWithdrawn([])
    setAnswered(false)
    void (async () => {
      if (session !== undefined) {
        const answer = await transcriptPage(session)
        if (!alive) return
        const rows = railHistory(answer?.frames ?? [])
        // A page with rows is the whole first page: the record is not read at all (S11).
        if (answer !== null && rows.length > 0) {
          // S19: the cursor the page ended on is where the page before it starts, so the rail keeps
          // it instead of the frames' positions.
          setPages(railFirstPage({ rows, next: answer.next }))
          setAnswered(true)
          return
        }
      }
      // S11: this machine does not hold the live — one an earlier session read, one read elsewhere,
      // or one that has not written an acknowledged frame yet — so the record answers the page, once.
      const fallback = await askRecord()
      if (!alive || fallback === null) return
      setPage(fallback)
      // S22: the record's page is one page. `liveFeed:feed` takes no cursor, so a history built from
      // it is not pageable and the rail never asks the disk for a page of a live it does not hold:
      // it says it cannot go further back, here and in `railCanPage`, instead of leaving it silent.
      setPages(RAIL_PAGES_NONE)
      setAnswered(true)
    })()
    return () => { alive = false }
  }, [session, askRecord])

  // The record's page belongs to the live it was fetched for (S11): a session reading another live
  // does not inherit it. With no session there is nothing to compare against, and it is the only
  // history this mount has.
  const inherited = page === null
    ? []
    : session === undefined || (page.liveId !== null && page.liveId === status.roomId)
      ? page.rows
      : []

  // A transmission left `connected` by a run that ended without the power control — the app closed
  // from a terminal, the machine crashed — is not a reading, and the rail would present its old
  // comments as if they were arriving. It reads the same status the rail renders: the dashboard's
  // own `liveConnection` is always null and would never have fired.
  //
  // S7 (T4): what licenses closing it is main having no reader, never this renderer's hook. The
  // hook starts at `idle` on every mount, so a panel remounted while a reading runs —
  // `private-access.tsx` unmounts it whenever `useConvexAuth` reports `isLoading || isRefreshing` —
  // used to read as «nobody is reading» and closed the operator's live with no click at all.
  const stopStale = useMutation(liveFeedFunctions.stopReading)
  const healed = useRef(false)
  // S14/B3 (issue #104): the one subscription left, and it carries no rows. `watch` is the record's
  // live row — a few hundred bytes that re-runs only when that row changes — and it is read here for
  // the same three questions `feed` used to answer: is a live happening, is this window's socket
  // stale, and did the reading end somewhere this window did not see.
  const witness = useQuery(liveFeedFunctions.watch)
  const witnessStatus = witness?.status
  // V4 (issue #110), S3: the counter this window shows when it is not reading the live itself. It is
  // the one panel subscription a written batch re-runs, so it is not even subscribed while a local
  // session exists: the bridge publishes that number (`IngestFacts.comments`) and this one would be
  // a second copy of the same fact, paid for every ~10 s.
  const counter = useQuery(
    liveFeedFunctions.counter,
    session === undefined ? {} : ('skip' as const),
  )
  const readersOf = ingest.readers

  // B3 (S1): the live ends somewhere else — another window on the same shop, another machine
  // against the same Convex — and the record says so while this window's socket keeps reading it.
  // The rail already paints the end; what was missing is this window letting go of the socket it
  // still holds, which nothing else closes: the reader only ends itself on a `streamEnd` frame, on
  // the vendor's close, or on the power control. `disconnected` is the rail's «stopped» — the
  // reading was cut and did not come back — so the same rule covers both without a seventh state.
  //
  // The transmission is deliberately left alone: its end is already written in the record, and
  // marking it again would invent a stop nobody asked for. A bridge that was remounted after the
  // reading started owns no session, so this is a no-op there instead of a blind close.
  //
  // The claim is per end and not per mount: the release belongs to the transition into the end, so
  // a mount that begins on a live already over spends nothing, and the live the operator opens
  // later in that same mount is still let go when it ends.
  const lastWitnessStatus = useRef<string | undefined>(undefined)
  const stopIngest = ingest.stop
  useEffect(() => {
    if (witnessStatus === undefined) return
    const previous = lastWitnessStatus.current
    lastWitnessStatus.current = witnessStatus
    if (witnessStatus !== 'ended' && witnessStatus !== 'disconnected') return
    if (previous === 'ended' || previous === 'disconnected') return
    void stopIngest().catch(() => undefined)
  }, [witnessStatus, stopIngest])

  // S2 (B4): a panel that mounted over a reading main never stopped adopts it instead of ignoring
  // it — `private-access.tsx` unmounts the panel while `useConvexAuth` reports `isLoading ||
  // isRefreshing`, and main keeps the socket and the outbox. A remounted panel that owns nothing
  // used to drop every batch and leave main blocked on a `deliver` nobody was going to acknowledge.
  //
  // S7: the trigger lives here and not in `useLiveIngest`, because the record is what says whether
  // a live is happening and this is the one component where that and the reading are visible
  // together. Adoption is due only while the record names a live that is happening (`connected`,
  // `reconnecting`): never on `ended`/`disconnected`/`offline`/`failed`, because a live that is
  // over must not be reopened, and never while the record has not answered — undecided is a wait,
  // not a no. The rule stays «the record names a happening live» and not «the record is not at the
  // end»: an `open` publishes `connecting` at once while the record only catches up after the
  // handshake and the attach, so a record one step behind must not stop the reading the operator
  // just opened — that is B1's defect, and the transition rule above keeps its shape untouched for
  // the same reason.
  //
  // S3: exactly one own entry, or nothing. No answer (`null` is «unknown», never «none»), no own
  // entry, or several own ones: this window cannot tell which reading the panel was showing, and
  // choosing blindly would attach it to the wrong live. `mine` is main matching the owner to this
  // window (S1). Claimed once per mount, like the heal above.
  const adopted = useRef(false)
  const adopt = ingest.resume
  const happening = witnessStatus === 'connected' || witnessStatus === 'reconnecting'
  useEffect(() => {
    if (!happening || adopted.current) return
    adopted.current = true
    void (async () => {
      const readers = await readersOf()
      if (readers === null) return
      const own = readers.filter(entry => entry.mine === true)
      if (own.length !== 1) return
      await adopt(own[0].session, own[0].liveId)
    })()
  }, [happening, adopt, readersOf])

  useEffect(() => {
    if (healed.current) return
    if (witnessStatus !== 'connected' && witnessStatus !== 'reconnecting') return
    // Claimed before the look, so one mount heals a transmission at most once even if the record
    // flaps back to `connected` before the answer arrives.
    healed.current = true
    void (async () => {
      const readers = await readersOf()
      // `null` is an unknown answer — no shell, a main process older than this build, a call that
      // failed — and the baseline is to leave the transmission alone. Only a list main actually
      // answered may say nobody is reading, and a reader anywhere in it is a live reading.
      if (readers === null || readers.length > 0) return
      await stopStale({}).catch(() => undefined)
    })()
  }, [witnessStatus, stopStale, readersOf])

  // S16: the six readings, from what the ingestor says plus whether a stored thread exists. While
  // this machine has no reading of its own, the record's live row is what they are read against:
  // it is the only place the ending of a live read elsewhere is written.
  const facts = session === undefined ? recordFacts(witness, counter) : {}
  const view: IngestStatus = { ...status, ...facts }
  const state = session === undefined && !answered ? 'loading' : railStateFor({ status: view, hasHistory: pages.rows.length > 0 || inherited.length > 0 })
  // S19/S21 (issue #104): two windows, not one cut. The rows the stream pushed are drawn as the newest
  // forty — the same window at the live's edge the rail drew when the record answered it, and the
  // bound that keeps a long live from growing without end — and the history read backwards is drawn on
  // top of them **without a cut**. Cutting the thread as a whole would drop the oldest row of the page
  // the operator just asked for, and the live would then be reachable only in holes (criterion 9).
  const stored = [...pages.rows, ...inherited]
  const arriving = tail.slice(-RAIL_LIMIT)
  const thread = mergeRail({ history: stored, tail: arriving, withdrawn, limit: stored.length + arriving.length })
  const rows = timelineRows(thread)
  // S21 (issue #104): the newest row the window draws, as its own identity — not the number of rows.
  // With the full forty drawn, an arrival changes which row is last and never the count, and
  // following has to move with the row or it stops following exactly when the live is busiest.
  const newest = thread.at(-1)
  const newestKey = newest === undefined ? null : railIdentity(newest)
  const total = view.comments ?? 0
  // The note that promises history left to read: the transcript named the cursor the older page
  // starts at, or the record says it holds pages this build cannot page (S22).
  const more = railCanPage(pages) || (inherited.length > 0 && page !== null && page.more)
  const startedAt = railTimeOf(view.startedAt)
  const endedAt = railTimeOf(view.endedAt)
  const failure = view.failure
  const failedAt = failure === undefined ? null : railTimeOf(failure.at)
  // «La lectura está detenida» is our own stop saying so, and it is the pair the writers publish —
  // `idle` with the ingestor's clean-close reason (`NORMAL`), or the record's `STOPPED` — never the
  // string alone: a vendor 1000 close is also `NORMAL`, and «alguien la detuvo» would be false.
  const stoppedByHand = view.state === 'idle' && (view.endReason === 'NORMAL' || view.endReason === 'STOPPED')

  useEffect(() => {
    if (!follow) return
    const element = list.current
    if (element !== null) element.scrollTop = element.scrollHeight
  }, [follow, newestKey])

  // S22 (issue #104): the page arrived above the operator, so the height it added is added to their
  // position too. Without this the view jumps to the oldest row of the page they just asked for,
  // which reads as a repaint under their fingers — the flicker this load must not have. Measured
  // around the render that appended the rows, and only when a page actually brought some.
  useLayoutEffect(() => {
    const before = heightBefore.current
    heightBefore.current = null
    const element = list.current
    if (before === null || element === null) return
    element.scrollTop += element.scrollHeight - before
  }, [pages.rows.length])

  // S19 (issue #104): the page before the first one the rail holds. The cursor is the one the page
  // before it ended on — main's exclusive position of the oldest row loaded — and the rows it brings
  // join the history the merge already reads, so a frame that is also in the tail stays one row.
  async function olderPage(): Promise<void> {
    // No session to ask, a history that cannot be paged (S22) or one that reached the beginning of
    // the live (S20), and a page already on its way: four reasons to send no second request.
    if (session === undefined || !railCanPage(pages) || asking.current) return
    const cursor = pages.next
    asking.current = true
    try {
      const answer = await transcriptPage(session, cursor)
      // The mount moved to another live while the page was on its way: these rows belong to a thread
      // this rail no longer draws, and the effect above already reset the history for the new one.
      if (readingSession.current !== session) return
      if (answer === null) {
        // Nothing reached a page at all — a preload older than this renderer, a read that failed —
        // and asking again on the next scroll would fail exactly the same way. The history stops
        // being pageable; what it already holds is drawn as it was.
        setPages(current => ({ ...current, next: null, pageable: false }))
        return
      }
      const older = railHistory(answer.frames)
      if (older.length > 0 && list.current !== null) heightBefore.current = list.current.scrollHeight
      setPages(current => railOlderPage(current, { rows: older, next: answer.next }))
    } finally {
      asking.current = false
    }
  }

  // S19/S21 (issue #104): where the operator is decides the two things a scroll does here.
  //   - At the top edge, the page before this one is asked for, so the live can be walked back to its
  //     first comment (criterion 8). Asked for and not waited for: the list never blocks on a page.
  //   - Away from the bottom, following stops. A row that arrives while somebody reads history must
  //     not carry them to the end (criterion 10), and the «Seguir» chip is that state: the signal
  //     this rail respects, painted where the operator already looks instead of kept invisibly.
  function scrolled(): void {
    const element = list.current
    if (element === null) return
    setFollow(element.scrollHeight - element.scrollTop - element.clientHeight <= RAIL_BOTTOM)
    if (element.scrollTop <= RAIL_TOP) void olderPage()
  }

  async function retry() {
    setRetrying(true)
    setRetryFailed(false)
    try {
      // The reading lives in the main process now, so a retry is a new socket, not a Convex
      // action: the Convex producer is no longer the thing that reads.
      await onRetry()
    } catch {
      setRetryFailed(true)
    } finally {
      setRetrying(false)
    }
  }

  return (
    <>
      <div className="flex items-center gap-2 border-b border-border pb-2">
        <h3 id={LIVE_COMMENTS_ID} className="text-[0.7rem] font-medium tracking-[0.05em] text-muted-foreground uppercase">
          Comentarios
        </h3>
        {state === 'reading' && total > 0 ? (
          <span className="text-[0.7rem] text-muted-foreground tabular-nums">{total} leídos</span>
        ) : null}
        <span className="flex-1" />
        {state === 'reading' && rows.length > 0 ? (
          <Button
            type="button"
            size="sm"
            variant={follow ? 'secondary' : 'ghost'}
            aria-pressed={follow}
            onClick={() => setFollow(value => !value)}
          >
            Seguir
          </Button>
        ) : null}
      </div>

      {state === 'loading' ? (
        <div className="mt-2.5 flex min-h-0 flex-1 items-center justify-center gap-2 text-xs text-muted-foreground">
          <Spinner className="size-3.5" />
          Buscando la lectura…
        </div>
      ) : state === 'reading' ? (
        rows.length === 0 ? (
          <RailNote icon={<MessageSquareIcon className="size-4" />} title="Todavía no hay comentarios">
            {startedAt === null ? 'Los que lleguen aparecen acá.' : `Estamos leyendo desde las ${clockOf(startedAt)}. Los que lleguen aparecen acá.`}
          </RailNote>
        ) : (
          <>
            <ul
              ref={list}
              role="log"
              aria-live="polite"
              aria-label="Comentarios del live"
              onScroll={scrolled}
              className="mt-2.5 flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto pr-1"
            >
              {rows.map(row => (
                <RailRowView key={row.id} row={row} />
              ))}
            </ul>
            {more ? (
              <p className="mt-1 text-[0.65rem] text-muted-foreground">
                Se muestran los últimos {rows.length} de {total}.
              </p>
            ) : null}
          </>
        )
      ) : state === 'no-live' ? (
        <RailNote icon={<RadioIcon className="size-4" />} title="La tienda no está transmitiendo">
          Cuando empieces un live, los comentarios aparecen acá solos.
        </RailNote>
      ) : state === 'ended' ? (
        <RailNote
          icon={<CircleCheckIcon className="size-4" />}
          title={endedAt === null ? 'El live terminó' : `El live terminó a las ${clockOf(endedAt)}`}
        >
          {total === 0 ? 'No se guardó ningún comentario.' : `Se guardaron los ${total} comentarios. Ya no entran nuevos.`}
        </RailNote>
      ) : state === 'stopped' ? (
        <RailNote
          icon={<RadioIcon className="size-4" />}
          title={stoppedByHand ? 'La lectura está detenida' : 'La lectura se detuvo'}
        >
          {stoppedByHand
            ? 'Nadie falló: alguien la detuvo. Los comentarios leídos quedan guardados.'
            : 'La conexión se cerró y no volvió. Los comentarios leídos quedan guardados.'}
        </RailNote>
      ) : (
        <div className="mt-2.5 flex min-h-0 flex-1 flex-col items-center justify-center gap-1.5 border border-dashed border-border p-4 text-center">
          <TriangleAlertIcon className="size-4 text-warning" aria-hidden="true" />
          <p className="text-xs font-medium text-foreground">No pudimos leer los comentarios</p>
          <p className="max-w-[34ch] text-xs text-muted-foreground">No es que no haya: es que la lectura se cortó.</p>
          {failure === undefined ? null : (
            <p className="text-[0.65rem] text-warning">
              {failure.message ?? failure.reason}{failedAt === null ? null : ` · ${clockOf(failedAt)}`}
            </p>
          )}
          <Button type="button" size="sm" variant="outline" disabled={retrying} onClick={() => void retry()}>
            {retrying ? <Spinner className="size-3.5" data-icon="inline-start" /> : null}
            Reintentar
          </Button>
          {retryFailed ? <p className="text-[0.65rem] text-muted-foreground">No se pudo reintentar. Probá de nuevo en un momento.</p> : null}
        </div>
      )}
    </>
  )
}
