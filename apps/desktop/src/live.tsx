import { useEffect, useState } from 'react'
import { cn } from 'cn'
import { ChevronsDownIcon, ChevronsUpIcon, PowerIcon } from 'lucide-react'
import { Alert, AlertAction, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardHeader } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Spinner } from '@/components/ui/spinner'
import { useLiveSurface } from './lib/live-surface'
import type { LiveConnection } from './lib/shop-api'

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
// The rectangle the guest paints over. The retract control points at it, and retracting it
// is what hides the guest instead of releasing it.
const LIVE_VIEWER_ID = 'live-viewer'
const LIVE_COMMENTS_ID = 'live-comments-title'
// The rows above the surface are the only content that needs an inset of its own: the frame
// they sit above has to reach the region's edges so the live covers it whole.
const STATUS_ROW = 'px-3 py-1.5 text-xs text-muted-foreground'

function channelProblem(raw: string): string | null {
  const value = raw.trim()
  if (!value) return 'Escribí el handle del canal para abrir el live.'
  if (!CHANNEL_PATTERN.test(value)) {
    return 'Ese handle no sirve: letras, números, punto y guion bajo, entre 2 y 24 caracteres, sin la arroba.'
  }
  return null
}

// The live control is owned by the panel, not by the column: the field that opens the live
// lives in the top bar and the surface lifetime has to be the panel's, because the guest is
// a sibling of this document and only a panel unmount releases it. The hook returns that
// same object to the bar and to the column, so both read one state.
export function useLiveControl() {
  const live = useLiveSurface()
  const { status } = live
  // Session state, not persisted: the last handle typed survives while the panel stays
  // mounted, and the retry asks for the channel that actually failed.
  const [channel, setChannel] = useState('')
  const [requested, setRequested] = useState<string | null>(null)
  const [opening, setOpening] = useState(false)
  const handle = channel.trim()
  const problem = channelProblem(channel)
  // The field is the only way in, so the button stays inert until what it would open is a
  // channel main will accept.
  const canOpen = live.available && !problem && !status.mounted && !opening

  async function open() {
    if (!canOpen) return
    setOpening(true)
    try {
      await live.mount(handle)
      setRequested(handle)
    } finally {
      setOpening(false)
    }
  }

  // One action, not two: the same control opens the live and closes it. The bar's button asks
  // this what the live is doing now instead of keeping a second button for the other half.
  async function toggle() {
    if (status.mounted) {
      await live.unmount()
      return
    }
    await open()
  }

  return { ...live, channel, setChannel, handle, requested, opening, problem, canOpen, open, toggle }
}

export type LiveControl = ReturnType<typeof useLiveControl>

// The top bar group that opens the live. The column title already names the area, so the
// field's label is for assistive technology only and never takes a line of its own.
export function LiveChannelBar({ live }: { live: LiveControl }) {
  // Without the native surface there is nothing this field could open, so the bar keeps the
  // inert call to action and the column explains why.
  if (!live.available) {
    return <Button disabled aria-describedby="first-live-note">Conectá tu primer live</Button>
  }
  // The explanation only exists while there is one to give, so the field and the button
  // never point at an element that was not rendered.
  const reasonId = live.problem ? CHANNEL_REASON_ID : undefined
  // While a live is open the channel is a fact, not something to type: the field is replaced by
  // the handle that actually opened it, read at the same weight as the rest of the bar. Editing
  // it would do nothing anyway, because the surface is already mounted.
  const openedChannel = live.requested ?? live.handle
  return <div className="flex min-w-0 flex-wrap items-center gap-2">
    {live.status.mounted
      ? <p className="flex min-w-0 items-center gap-1.5">
        <span aria-hidden="true" className="text-muted-foreground">@</span>
        <span className="truncate font-medium text-foreground">{openedChannel}</span>
      </p>
      : <>
        <Label htmlFor="live-channel" className="sr-only">Canal de TikTok</Label>
        <div className="flex items-center gap-1.5">
          {/* The arroba is a fixed part of the address, never something the operator types. */}
          <span aria-hidden="true" className="text-muted-foreground">@</span>
          <Input
            id="live-channel"
            className="w-32 min-w-0 text-sm font-medium"
            value={live.channel}
            onChange={event => live.setChannel(event.target.value)}
            placeholder="handle"
            autoComplete="off"
            spellCheck={false}
            aria-describedby={reasonId}
            aria-invalid={live.problem && live.handle ? true : undefined}
          />
        </div>
      </>}
    {/* A power glyph instead of a label: it carries the same action in both states and the
        button reports which one it is doing. The name and the pressed state are what assistive
        technology reads, so the icon is never the only signal. */}
    <Button
      variant={live.status.mounted ? 'default' : 'outline'}
      size="icon"
      onClick={() => { void live.toggle() }}
      // Open needs a usable handle; closing never needs one.
      disabled={live.status.mounted ? false : !live.canOpen}
      aria-pressed={live.status.mounted}
      aria-label={live.status.mounted ? 'Cerrar el live' : 'Abrir el live'}
      title={live.status.mounted ? 'Cerrar el live' : 'Abrir el live'}
      aria-describedby={reasonId}
    >
      <PowerIcon aria-hidden="true" />
    </Button>
  </div>
}

// The live column is one card with two regions: the surface the guest paints over and the
// comments below it. Retracting moves the surface out of the layout without unmounting the
// guest, so the column can hand its height to the comments and give it back unchanged.
export function LiveColumn({ live, liveConnection }: {
  live: LiveControl
  liveConnection: LiveConnection | null
}) {
  const { status, report, setVisible } = live
  // Session state, not persisted: the operator retracts the surface for the session, and a
  // reopened panel starts with the live visible again.
  const [retracted, setRetracted] = useState(false)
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
    <Card className="min-h-0 w-full gap-0 overflow-hidden py-0">
      <CardHeader className="flex min-h-10 flex-row flex-wrap items-center gap-2 border-b border-border py-0">
        <h2 id="column-live" className="text-[0.7rem] font-medium tracking-[0.05em] text-muted-foreground uppercase">Live de TikTok</h2>
        {liveConnection !== null && <span className="text-xs text-muted-foreground">{connectionCopy[liveConnection]}</span>}
        <span className="flex-1" />
        <Button
          variant="ghost"
          size="icon-xs"
          aria-expanded={!retracted}
          aria-controls={LIVE_VIEWER_ID}
          aria-label={retracted ? 'Mostrar el live' : 'Retraer el live'}
          title={retracted ? 'Mostrar el live' : 'Retraer el live'}
          onClick={() => setRetracted(current => !current)}
        >
          {retracted ? <ChevronsUpIcon aria-hidden="true" /> : <ChevronsDownIcon aria-hidden="true" />}
        </Button>
      </CardHeader>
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
        className="flex min-h-0 grow basis-[70%] flex-col gap-2"
      >
        {/* The reason the button is inert is visible text and the button points at it, so the
            explanation is not carried by an attribute alone. These rows carry their own inset:
            the frame below stays flush with the region, because the guest covers it whole. */}
        {live.available
          ? live.problem && <p id={CHANNEL_REASON_ID} className={STATUS_ROW}>{live.problem}</p>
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
          {status.state === 'idle' && <div>
            <p className="text-xs font-medium text-foreground">Ningún live conectado</p>
            <p className="text-xs text-muted-foreground">Al conectar, el live se abre en una superficie aislada; la recepción de sus eventos —comentarios, regalos y espectadores— llega en la próxima etapa.</p>
          </div>}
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
        className="flex min-h-0 grow basis-[30%] flex-col gap-2 border-t border-border p-2.5"
      >
        <h3 id={LIVE_COMMENTS_ID} className="text-[0.7rem] font-medium tracking-[0.05em] text-muted-foreground uppercase">Comentarios</h3>
        {/* No floor of its own: a 30 % region cannot afford a fixed minimum height, so the
            empty state fills what the region owns and never overflows the card. */}
        <div className="flex min-h-0 flex-1 flex-col justify-center rounded-lg border border-dashed border-border bg-muted p-4 text-center">
          <p className="text-xs font-medium text-foreground">Sin comentarios todavía</p>
          <p className="text-xs text-muted-foreground">La lectura de comentarios llega en la próxima etapa.</p>
        </div>
      </div>
    </Card>
  </section>
}