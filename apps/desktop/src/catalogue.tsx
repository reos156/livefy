import { useId, useState, type FormEvent } from 'react'
import { useMutation, useQuery } from 'convex/react'
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core'
import { sortableKeyboardCoordinates } from '@dnd-kit/sortable'
import { GripVerticalIcon, PlusIcon } from 'lucide-react'
import { cn } from 'cn'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from '@/components/ui/input-group'
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Spinner } from '@/components/ui/spinner'
import { Sidebar, useNarrowWorkspace } from './panel'
import { shopFunctions } from './lib/shop-api'
import {
  catalogueFailure,
  catalogueFunctions,
  formatQuantity,
  lineupFunctions,
  pesosText,
  priceMinorFromPesos,
  priceText,
  productFunctions,
  productMessage,
  quantityFromText,
  quantityText,
  type CatalogueProductView,
  type ProductInput,
} from './lib/product-api'

// P3 (issue #76), L2: the catalogue screen as the board the human chose
// (`design/lista-del-live/02-dos-carriles-oferta-fijada.html`). The catalogue administers and the
// live's list chooses, so the screen is two lanes read at once — everything the shop has on the
// left, «En este live» on the right with the offer pinned at the top of that lane instead of a
// column of its own. The catalogue is where a product is written, so «Editar» opens the editable
// detail in a sheet **over** the board: the operator never leaves the screen that is showing the
// list.
//
// Everything is read from `products:catalogue` (every row, archived included, with its archive mark)
// and `lineup:current` (the shop's list in order); a product is in the right lane when the lineup
// names it. `undefined` from either query is a wait and never an empty board.
//
// S8 (L12) gives that right lane two readings of one lane, because the list is prepared at the
// catalogue and each live adopts it: with a live being read it is «En este live»; with none it is the
// shop's **prepared list**, the one the next live will use. Assembling it is preparation and not
// transmission, so «Sumar al live», «Quitar del live», «Enviar todos» and the drag between the lanes
// work in both readings — what still needs a transmission is offering, which is putting a product on
// the air and not choosing it (S8.4).
//
// Every move has a button, because a drag is never the only path (L7): the pointer and the keyboard
// can both drag a card between the lanes with `@dnd-kit/core`, and each card carries the same four
// actions its drag would make — «Sumar al live», «Quitar del live», «Ofrecer» and «Dejar de ofrecer»
// — so a keyboard user who never picks up a card loses nothing.

// The copy the screen, its tests and the README name together.
const EMPTY_CATALOGUE = 'Tu catálogo está vacío. Los productos viven en tu tienda y no dependen de TikTok Shop.'
const EMPTY_CATALOGUE_ACTION = 'Crear el primer producto'
const ONLY_ARCHIVED = 'No tenés productos vigentes. Restaurá uno de los archivados para volver a tenerlo en el catálogo.'
const NEW_PRODUCT_NOTE = 'Un producto nuevo entra al catálogo y no se ofrece: sumalo al live desde el tablero cuando quieras ofrecerlo.'
const OFFER_NOTE = 'Ofrecer o dejar de ofrecer se decide en el tablero. Acá se edita el producto sin salir de la pantalla.'
const ARCHIVED_NOTE = 'Un producto archivado se conserva en tu catálogo y no se puede editar. Restauralo para volver a tenerlo vigente: vuelve sin ofrecerse.'
// S8.4: the offer is the one thing a transmission enables, so the slot keeps saying so — and it is the
// reason the disabled «Ofrecer» of a prepared card points to.
const NO_LIVE_OFFER = 'No hay un live en curso, así que nada se puede ofrecer: la oferta se fija arriba de este carril durante un live. Preparar la lista no necesita live.'
const OFFER_SLOT_EMPTY = 'Nada se está ofreciendo. Arrastrá una tarjeta de este carril acá, o usá «Ofrecer» en su tarjeta.'
const LIVE_LANE_EMPTY = 'La lista de este live está vacía: sumá productos desde el catálogo.'
// S8.3: what happens when the transmission ends is stated, not left to surprise: the list empties and
// is assembled again. The prepared reading keeps that sentence in the lane, next to the empty state.
const PREPARED_LANE_EMPTY = 'Tu lista preparada está vacía: sumá productos del catálogo y el próximo live arranca con ellos.'
const LIVE_NOTE = 'Arrastrá una tarjeta del catálogo a este carril para sumarla, o sacá una a la izquierda para dejarla fuera de este live. Cada tarjeta también tiene su botón.'
const PREPARED_NOTE = 'Esta es la lista preparada de tu tienda: el próximo live arranca con ella y la vacía cuando termina. Arrastrá una tarjeta del catálogo a este carril para sumarla, o sacá una a la izquierda para dejarla fuera. Cada tarjeta también tiene su botón.'
const DRAG_INSTRUCTIONS = 'Para mover una tarjeta, enfocá su manija y presioná espacio. Movete con las flechas y presioná espacio para soltarla; escape cancela. Cada tarjeta también tiene su botón.'

// The failure titles, one per transition, so a refusal says which write it was about.
const SAVE_FAILURE = 'No pudimos guardar el producto'
const ARCHIVE_FAILURE = 'No pudimos archivar el producto'
const RESTORE_FAILURE = 'No pudimos restaurar el producto'
const ADD_FAILURE = 'No pudimos sumar el producto al live'
const REMOVE_FAILURE = 'No pudimos quitar el producto del live'
const OFFER_FAILURE = 'No pudimos ofrecer el producto'
const WITHDRAW_FAILURE = 'No pudimos dejar de ofrecer el producto'
const SEND_FAILURE = 'No pudimos enviar el catálogo al live'
const SEND_PREPARED_FAILURE = 'No pudimos sumar el catálogo a tu lista preparada'

// The two lanes of the board, and what a drop targets.
const CATALOGUE_LANE = 'Catálogo'
// The right lane's three titles: the live's list, the shop's prepared one, and neither claim while the
// list is still being read (S8).
const LIVE_LANE = 'En este live'
const PREPARED_LANE = 'Lista preparada'
const WAITING_LANE = 'La lista'
const OFFER_SLOT = 'Oferta fijada'
const CATALOGUE_LIST = 'Productos del catálogo'
const LIVE_LIST = 'Productos de este live'
const OFFER_REASON_ID = 'catalogue-offer-reason'
const SEND_ALL = 'Enviar todos'
const OPEN_DETAIL_ID = 'catalogue-detail'

/**
 * The droppable ids the board reads. They are exported so the drop mapping can be proven without a
 * browser: a drag ends with one of these under the pointer and nothing else.
 */
export const DROP_TARGETS = {
  catalogue: 'catalogue-lane',
  live: 'lineup-lane',
  offer: 'offer-slot',
} as const

type CardLane = 'catalogue' | 'live'
type DropTarget = typeof DROP_TARGETS[keyof typeof DROP_TARGETS]
type PendingKey = 'save' | 'archive' | 'restore' | 'add' | 'remove' | 'offer' | 'withdraw' | 'addAll'
type Pending = { key: PendingKey; productId: string | null } | null

/** What one drop writes, or `null` when it writes nothing. */
export type DropIntent = 'add' | 'remove' | 'offer' | null

/**
 * The meaning of one drop. A card carries its lane, so a catalogue card dropped on the right lane is
 * «sumar», a card of that lane dropped back on the catalogue is «quitar», and a card of that lane
 * dropped on the offer slot is «ofrecer». Everything else writes nothing on purpose: the backend
 * refuses an offer of a product that is not in the list, so a catalogue card on the offer slot is not
 * a shortcut to two writes, and dropping a card on the lane it already belongs to is not a move.
 *
 * S8: assembling the list is preparation, so adding and removing do not depend on a live — the lane is
 * the live's list while one is being read and the shop's prepared one otherwise, and both take a
 * product. What a transmission enables is the offer, which is why only `offer` reads `live`.
 */
export function dropIntent(
  from: CardLane,
  target: string | null,
  { live, canOffer }: { live: boolean; canOffer: boolean },
): DropIntent {
  if (target === null) return null
  if (target === DROP_TARGETS.offer) return from === 'live' && live && canOffer ? 'offer' : null
  if (target === DROP_TARGETS.live) return from === 'catalogue' ? 'add' : null
  if (target === DROP_TARGETS.catalogue) return from === 'live' ? 'remove' : null
  return null
}

// The three states a card reads, plus the one only the live's lane has: listed for this live.
type CardState = 'on-air' | 'listed' | 'catalogued' | 'archived'

const STATE_LABEL: Record<CardState, string> = {
  'on-air': 'En vivo',
  listed: 'En este live',
  catalogued: 'En catálogo',
  archived: 'Archivado',
}

/**
 * The words one state is read as. S8: the same membership reads differently by transmission, because
 * «En este live» with no live in progress would name a live that is not happening — the list is the
 * shop's prepared one, and the chip says which list the product is in.
 */
function stateLabel(state: CardState, live: boolean): string {
  if (state === 'listed') return live ? 'En este live' : 'En la lista preparada'
  return STATE_LABEL[state]
}

const STATE_BADGE: Record<CardState, 'default' | 'outline' | 'secondary'> = {
  'on-air': 'default',
  listed: 'outline',
  catalogued: 'outline',
  archived: 'secondary',
}

const NAME_ID = 'producto-nombre'
const DESCRIPTION_ID = 'producto-descripcion'
const PRICE_ID = 'producto-precio'
const QUANTITY_ID = 'producto-cantidad'

/**
 * Which state one card is drawn in, from the row and from the live's list. The list wins over the
 * lane: the catalogue lane holds the whole catalogue, so a product that is also listed for this live
 * reads «En este live» there too instead of pretending it is only catalogued.
 */
function cardState(product: CatalogueProductView, live: boolean, inLineup: boolean): CardState {
  if (product.archivedAt !== null) return 'archived'
  // An offer cannot exist without a live (`products:clearOffersWithoutLive` corrects the data that
  // says otherwise), so a row that still carries the flag is read as what it is on this board.
  if (product.active && live) return 'on-air'
  return inLineup ? 'listed' : 'catalogued'
}

/**
 * The catalogue screen. It mounts the panel's own sidebar (so both shells navigate the same way) and
 * owns the board, the four moves between its lanes, the bulk send and the editable detail.
 */
export function CatalogueScreen({ onOpenPanel, onOpenStore }: {
  onOpenPanel: () => void
  onOpenStore: () => void
}) {
  const products = useQuery(catalogueFunctions.catalogue)
  const lineup = useQuery(lineupFunctions.current)
  // The shop's money, read for a product that does not exist yet: after creation the currency is the
  // product's own and the shop is never asked again (S5).
  const shop = useQuery(shopFunctions.current)

  const createProduct = useMutation(productFunctions.create)
  const updateProduct = useMutation(productFunctions.update)
  const archiveProduct = useMutation(catalogueFunctions.archive)
  const restoreProduct = useMutation(catalogueFunctions.restore)
  const addToLineup = useMutation(lineupFunctions.add)
  const sendLineup = useMutation(lineupFunctions.addAll)
  const removeFromLineup = useMutation(lineupFunctions.remove)
  const offerProduct = useMutation(productFunctions.activate)
  const withdrawProduct = useMutation(productFunctions.deactivate)

  // The shell's width belongs to the screen that draws it, the way the panel's does.
  const [collapsed, setCollapsed] = useState(false)
  const narrow = useNarrowWorkspace()
  // Which product the sheet is about, or the empty form of one that does not exist yet.
  const [editing, setEditing] = useState<{ kind: 'new' } | { kind: 'product'; productId: string } | null>(null)
  // The write in flight, with the product it is about, so each card paints its own pending state.
  const [pending, setPending] = useState<Pending>(null)
  // The refusal of the last write, with the transition it was about. A write that goes through
  // clears it, and a refusal keeps every field the operator filled (the form is not remounted).
  const [failure, setFailure] = useState<{ title: string; message: string } | null>(null)
  // What «Enviar todos» did, said once: the operator should not have to count cards to know.
  const [sent, setSent] = useState<string | null>(null)
  const busy = pending !== null

  const rows = products ?? []
  const currentProducts = rows.filter(product => product.archivedAt === null)
  const archivedProducts = rows.filter(product => product.archivedAt !== null)
  // The list names which products are in this live, in its own order; the catalogue row is what the
  // card paints, so both queries feed one card and the row stays the authority on the product.
  const listed = (lineup?.items ?? []).flatMap(item => {
    const row = rows.find(product => product.productId === item.productId)
    return row === undefined ? [] : [row]
  })
  // S1: `undefined` is a wait, and it is never an empty lane. The two queries are read by different
  // lanes, so each lane states its own wait instead of the screen hiding the one that already
  // answered: a catalogue that arrived paints its cards while the list is still being read.
  const catalogueWaiting = products === undefined
  const lineupWaiting = lineup === undefined
  const live = lineup !== undefined && lineup.liveId !== null
  // S6: the offer is pinned above the lane, and it is the product the backend says is being offered
  // — which, without a live, is nothing at all: the slot explains that instead of painting an offer
  // nobody is watching.
  const offered = live ? rows.find(product => product.active && product.archivedAt === null) ?? null : null
  // The pinned card is the offer; the rest of the list follows it, in the list's own order.
  const restOfLineup = listed.filter(product => product.productId !== offered?.productId)
  // The detail belongs to the catalogue lane: it is the row being edited, read from the query.
  const editingProduct = editing?.kind === 'product'
    ? rows.find(product => product.productId === editing.productId) ?? null
    : null
  const sheetOpen = editing !== null && (editing.kind === 'new' || editingProduct !== null)

  const sensors = useSensors(
    // The handle is the activator and a click on the card's buttons must stay a click, so a drag
    // only starts after a few pixels of movement.
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    // S6/L7: the same drag from the keyboard — space picks the card up, the arrows move it, space
    // drops it and escape cancels. The arrow keys jump to the droppable in that direction instead of
    // stepping across the board by pixels, which is what makes a lane-to-lane move one key press.
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )

  /**
   * Runs one transition and turns its refusal into the sentence the operator reads. It answers what
   * the write answered on success and `null` on a refusal, which is the only thing the caller needs:
   * a refusal leaves the board and the form exactly as they were (S7).
   */
  async function attempt<T>(
    key: PendingKey,
    productId: string | null,
    title: string,
    run: () => Promise<T>,
  ): Promise<T | null> {
    setPending({ key, productId })
    // A new attempt supersedes the last refusal and the last report: both are about a write the
    // operator already moved on from.
    setFailure(null)
    setSent(null)
    try {
      return await run()
    } catch (cause) {
      setFailure({ title, message: catalogueFailure(cause) })
      return null
    } finally {
      setPending(null)
    }
  }

  function openDetail(productId: string) {
    setFailure(null)
    setEditing({ kind: 'product', productId })
  }

  function startCreate() {
    setFailure(null)
    setEditing({ kind: 'new' })
  }

  async function save(input: ProductInput) {
    if (editing?.kind === 'new') {
      const created = await attempt('save', null, SAVE_FAILURE, () => createProduct(input))
      // A create that went through keeps the sheet open on the created product: a refusal keeps the
      // empty form with every field the operator filled.
      if (created !== null) setEditing({ kind: 'product', productId: created.productId })
      return
    }
    if (editingProduct === null) return
    await attempt('save', editingProduct.productId, SAVE_FAILURE, () => updateProduct({
      productId: editingProduct.productId,
      ...input,
    }))
  }

  async function archiveRow(product: CatalogueProductView) {
    await attempt('archive', product.productId, ARCHIVE_FAILURE, () => archiveProduct({ productId: product.productId }))
  }

  async function restoreRow(product: CatalogueProductView) {
    // Restoring is not offering: the row comes back into the catalogue and stays out of the offer.
    await attempt('restore', product.productId, RESTORE_FAILURE, () => restoreProduct({ productId: product.productId }))
  }

  async function addRow(product: CatalogueProductView) {
    await attempt('add', product.productId, ADD_FAILURE, () => addToLineup({ productId: product.productId }))
  }

  async function removeRow(product: CatalogueProductView) {
    await attempt('remove', product.productId, REMOVE_FAILURE, () => removeFromLineup({ productId: product.productId }))
  }

  async function offerRow(product: CatalogueProductView) {
    await attempt('offer', product.productId, OFFER_FAILURE, () => offerProduct({ productId: product.productId }))
  }

  async function withdrawRow(product: CatalogueProductView) {
    await attempt('withdraw', product.productId, WITHDRAW_FAILURE, () => withdrawProduct({ productId: product.productId }))
  }

  /**
   * «Enviar todos»: fills the shop's list with everything the catalogue has and the list is missing —
   * the live's list while one is being read, the prepared one otherwise (S8.1), which is the same
   * preparation one product at a time would do. The count is read from the answer and the list the
   * screen had, so the sentence says what the backend did instead of what the click hoped for, and it
   * names the list it filled: with no live there is no live to report about.
   */
  async function sendAll() {
    const before = lineup?.items.length ?? 0
    const after = await attempt('addAll', null, live ? SEND_FAILURE : SEND_PREPARED_FAILURE, () => sendLineup({}))
    if (after === null) return
    const added = Math.max(0, after.items.length - before)
    const count = added === 1 ? '1 producto' : `${added} productos`
    setSent(added === 0
      ? live
        ? 'No faltaba nada: el live ya tenía todo el catálogo.'
        : 'No faltaba nada: tu lista preparada ya tenía todo el catálogo.'
      : live
        ? `Sumamos ${count} al live.`
        : `Sumamos ${count} a tu lista preparada.`)
  }

  function handleDragEnd(event: DragEndEvent) {
    const from = event.active.data.current?.lane as CardLane | undefined
    const productId = event.active.data.current?.productId as string | undefined
    if (from === undefined || productId === undefined) return
    const product = rows.find(row => row.productId === productId)
    if (product === undefined) return
    const intent = dropIntent(from, event.over === null ? null : String(event.over.id), {
      live,
      canOffer: product.archivedAt === null,
    })
    if (intent === 'add') void addRow(product)
    if (intent === 'remove') void removeRow(product)
    if (intent === 'offer') void offerRow(product)
  }

  // The count of the catalogue lane says what the lane lists: the living catalogue and, when there
  // is any, the history it keeps beside it.
  const catalogueCount = archivedProducts.length === 0
    ? `${currentProducts.length} ${currentProducts.length === 1 ? 'producto' : 'productos'}`
    : `${currentProducts.length} productos · ${archivedProducts.length} ${archivedProducts.length === 1 ? 'archivado' : 'archivados'}`
  const liveCount = `${listed.length} de ${currentProducts.length}${live ? ' · se vacía al terminar' : ''}`
  // S8: the right lane's title is its reading — the live's list, the shop's prepared one, or neither
  // while the list is still being read, because a title is a claim and a wait is not a fact about the
  // shop.
  const laneTitle = lineupWaiting ? WAITING_LANE : live ? LIVE_LANE : PREPARED_LANE

  const sheetTitle = editing?.kind === 'new'
    ? 'Nuevo producto'
    : editingProduct?.name ?? 'Ningún producto elegido'
  const sheetNote = editing?.kind === 'new'
    ? NEW_PRODUCT_NOTE
    : editingProduct?.archivedAt != null
      ? ARCHIVED_NOTE
      : OFFER_NOTE
  const sheetPending: 'save' | 'archive' | 'restore' | null = pending === null
    ? null
    : pending.key === 'save' && pending.productId === (editingProduct?.productId ?? null)
      ? 'save'
      : pending.key === 'archive' && pending.productId === editingProduct?.productId
        ? 'archive'
        : pending.key === 'restore' && pending.productId === editingProduct?.productId
          ? 'restore'
          : null

  // The refusal is painted where the operator is looking: inside the sheet when it is open, above the
  // board when it is not, and in both cases without taking the operator out of the screen.
  const refusal = failure === null ? null : <Alert variant="destructive">
    <AlertTitle>{failure.title}</AlertTitle>
    <AlertDescription>{failure.message}</AlertDescription>
  </Alert>

  return <div className={cn(
    'grid bg-background text-foreground',
    collapsed ? 'grid-cols-[3.5rem_1fr]' : 'grid-cols-[13.75rem_1fr]',
    'min-h-svh',
  )}>
    <Sidebar
      collapsed={collapsed}
      onToggleCollapsed={() => setCollapsed(value => !value)}
      current="products"
      onOpenPanel={onOpenPanel}
      onOpenStore={onOpenStore}
    />
    <main aria-labelledby="catalogue-title" className="flex min-h-0 min-w-0 flex-col">
      {!sheetOpen && refusal !== null && <div className="px-4 pt-4">{refusal}</div>}

      <header className="flex flex-wrap items-baseline gap-2 px-4 pt-4">
        <h1 id="catalogue-title" className="text-base font-medium text-foreground">Productos</h1>
        {!lineupWaiting && <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
          <span className={cn('size-1.5 rounded-full', live ? 'bg-primary' : 'bg-muted-foreground')} aria-hidden="true" />
          {live ? 'Live en curso' : 'Sin live en curso'}
        </span>}
        <div className="ml-auto">
          <Button size="sm" disabled={editing?.kind === 'new'} onClick={startCreate} data-icon="inline-start">
            <PlusIcon aria-hidden="true" />
            Nuevo
          </Button>
        </div>
      </header>

      {/* The artboard's tradeoff, stated instead of hidden: this board costs width, so below the
          panel's stacking breakpoint the lanes stack — catalogue first, the live under it — and the
          document scrolls. */}
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        accessibility={{ screenReaderInstructions: { draggable: DRAG_INSTRUCTIONS } }}
        onDragEnd={handleDragEnd}
      >
        <div
          data-slot="catalogue-board"
          className={cn('grid items-start gap-4 px-4 pt-4 pb-5', narrow ? 'grid-cols-1' : 'grid-cols-2')}
        >
          <section aria-label={CATALOGUE_LANE} className="flex min-w-0 flex-col gap-2">
            <div className="flex flex-wrap items-baseline gap-2">
              <h2 className="text-[0.7rem] font-medium tracking-[0.05em] text-muted-foreground uppercase">Catálogo</h2>
              {!catalogueWaiting && <span className="text-xs text-muted-foreground tabular-nums">{catalogueCount}</span>}
              <Button
                size="sm"
                variant="outline"
                className="ml-auto"
                // S8.1: sending the whole catalogue fills the list, and the list exists with or without
                // a live — only a wait forbids it, because nothing is known yet.
                disabled={catalogueWaiting || lineupWaiting || pending?.key === 'addAll'}
                onClick={() => { void sendAll() }}
                data-icon={pending?.key === 'addAll' ? 'inline-start' : undefined}
              >
                {pending?.key === 'addAll' && <Spinner data-icon="inline-start" />}
                {SEND_ALL}
              </Button>
            </div>
            {sent !== null && <p role="status" className="text-xs text-pretty text-muted-foreground">{sent}</p>}

            <CatalogueLaneBody
              products={rows}
              inLineup={new Set(listed.map(product => product.productId))}
              currentCount={currentProducts.length}
              archivedCount={archivedProducts.length}
              waiting={catalogueWaiting}
              live={live}
              busy={busy}
              pending={pending}
              onEdit={openDetail}
              onArchive={product => { void archiveRow(product) }}
              onRestore={product => { void restoreRow(product) }}
              onAdd={product => { void addRow(product) }}
              onCreate={startCreate}
            />
          </section>

          <section aria-label={laneTitle} className="flex min-w-0 flex-col gap-2">
            <div className="flex flex-wrap items-baseline gap-2">
              <h2 className="text-[0.7rem] font-medium tracking-[0.05em] text-muted-foreground uppercase">{laneTitle}</h2>
              {!lineupWaiting && <span className="ml-auto text-xs text-muted-foreground tabular-nums">{liveCount}</span>}
            </div>

            {lineupWaiting
              // The list has not answered: it is not an empty list, and it is not «no live» either.
              ? <div className="flex items-center gap-2 border border-dashed border-border p-3 text-xs text-muted-foreground">
                <Spinner className="size-3.5" aria-label="Cargando la lista del live" />
                <p>Buscando la lista del live…</p>
              </div>
              : <>
                <OfferSlot
                  offered={offered}
                  live={live}
                  busy={busy}
                  pending={pending}
                  onEdit={openDetail}
                  onArchive={product => { void archiveRow(product) }}
                  onWithdraw={product => { void withdrawRow(product) }}
                  onRemove={product => { void removeRow(product) }}
                />

                <LineupLaneBody
                  products={restOfLineup}
                  live={live}
                  busy={busy}
                  pending={pending}
                  onEdit={openDetail}
                  onArchive={product => { void archiveRow(product) }}
                  onRemove={product => { void removeRow(product) }}
                  onOffer={product => { void offerRow(product) }}
                />

                <p className="text-xs text-pretty text-muted-foreground">{live ? LIVE_NOTE : PREPARED_NOTE}</p>
              </>}
          </section>
        </div>
      </DndContext>

      <Sheet open={sheetOpen} onOpenChange={open => { if (!open) setEditing(null) }}>
        {sheetOpen && <SheetContent
          // The id is what the cards' `aria-controls` names: the detail opens over the board, and the
          // control that opened it says which pane it belongs to.
          id={OPEN_DETAIL_ID}
          side="right"
          showCloseButton={false}
          className="w-full data-[side=right]:sm:max-w-md"
        >
          <SheetHeader>
            <SheetTitle>{sheetTitle}</SheetTitle>
            <SheetDescription>{sheetNote}</SheetDescription>
          </SheetHeader>
          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4">
            {refusal}
            <ProductDetailForm
              // A new form per product: opening another product must not inherit the text of the
              // previous one, which is what a stable key would do.
              key={editing?.kind === 'new' ? 'nuevo' : editingProduct?.productId}
              initial={editingProduct}
              // S5: an existing product states the currency it was recorded in; a new one inherits
              // the shop's, because that is where the backend resolves it.
              currency={editingProduct?.currency ?? shop?.currency ?? null}
              archived={editingProduct !== null && editingProduct.archivedAt !== null}
              pending={sheetPending}
              busy={busy}
              onSubmit={input => { void save(input) }}
              onArchive={() => { if (editingProduct !== null) void archiveRow(editingProduct) }}
              onRestore={() => { if (editingProduct !== null) void restoreRow(editingProduct) }}
            />
          </div>
          <SheetFooter>
            {/* The sheet's own way out, drawn with the registry's close primitive: a drawer an
                operator cannot leave with a button would be a trap, and its label is in Spanish. */}
            <SheetClose render={<Button type="button" variant="ghost" size="sm" />} disabled={busy}>Cerrar</SheetClose>
          </SheetFooter>
        </SheetContent>}
      </Sheet>
    </main>
  </div>
}

/**
 * The catalogue lane: everything the shop has, living products first and the archived ones after
 * them, because the archive is the catalogue's history and not another screen (S3/L9). It is the
 * droppable that takes a product out of the live's list.
 */
function CatalogueLaneBody({ products, inLineup, currentCount, archivedCount, waiting, live, busy, pending, onEdit, onArchive, onRestore, onAdd, onCreate }: {
  products: CatalogueProductView[]
  // The products of this live's list: the whole catalogue is listed here, so each card has to know
  // whether it is also in the live before it offers to add itself.
  inLineup: Set<string>
  currentCount: number
  archivedCount: number
  waiting: boolean
  live: boolean
  busy: boolean
  pending: Pending
  onEdit: (productId: string) => void
  onArchive: (product: CatalogueProductView) => void
  onRestore: (product: CatalogueProductView) => void
  onAdd: (product: CatalogueProductView) => void
  onCreate: () => void
}) {
  const { setNodeRef, isOver } = useDroppable({ id: DROP_TARGETS.catalogue })

  return <div
    ref={setNodeRef}
    data-slot="catalogue-lane"
    className={cn('flex min-h-24 flex-col gap-2.5 rounded-xl', isOver && 'bg-muted/60')}
  >
    {waiting
      // S1: the catalogue has not answered. This is not an empty catalogue, so no card and no
      // empty-catalogue invitation is drawn; the lane says it is reading.
      ? <div className="flex items-center gap-2 border border-dashed border-border p-3 text-xs text-muted-foreground">
        <Spinner className="size-3.5" aria-label="Cargando tu catálogo" />
        <p>Buscando tu catálogo…</p>
      </div>
      : products.length === 0
        ? <div className="flex flex-col items-start gap-2 border border-dashed border-border p-3">
          <p className="text-xs text-pretty text-muted-foreground">{EMPTY_CATALOGUE}</p>
          <Button size="sm" onClick={onCreate}>{EMPTY_CATALOGUE_ACTION}</Button>
        </div>
        : <>
          {currentCount === 0 && archivedCount > 0
            // A catalogue whose products are all archived is not empty: what is missing is a restore,
            // and inviting the operator to create the first product would be false.
            && <p className="text-xs text-pretty text-muted-foreground">{ONLY_ARCHIVED}</p>}
          <ul aria-label={CATALOGUE_LIST} className="flex flex-col gap-2.5">
            {/* Living products first, then the archived ones: the catalogue lane keeps the history it
                owns, and an archived card is never offerable because it has no lane action to offer. */}
            {[...products.filter(product => product.archivedAt === null), ...products.filter(product => product.archivedAt !== null)]
              .map(product => <li key={product.productId}>
                <ProductCard
                  product={product}
                  lane="catalogue"
                  state={cardState(product, live, inLineup.has(product.productId))}
                  live={live}
                  busy={busy}
                  pending={pending}
                  onEdit={onEdit}
                  onArchive={onArchive}
                  onRestore={onRestore}
                  onAdd={onAdd}
                />
              </li>)}
          </ul>
        </>}
  </div>
}

/** The offer of this live, held at the top of its lane: the one card a drop here offers. */
function OfferSlot({ offered, live, busy, pending, onEdit, onArchive, onRemove, onWithdraw }: {
  offered: CatalogueProductView | null
  live: boolean
  busy: boolean
  pending: Pending
  onEdit: (productId: string) => void
  onArchive: (product: CatalogueProductView) => void
  onRemove: (product: CatalogueProductView) => void
  onWithdraw: (product: CatalogueProductView) => void
}) {
  // S8.4: offering is what needs a transmission, so without one the slot is not a drop target at all
  // and its sentence is the reason the prepared lane's «Ofrecer» controls point to.
  const { setNodeRef, isOver } = useDroppable({ id: DROP_TARGETS.offer, disabled: !live })

  return <section
    ref={setNodeRef}
    aria-label={OFFER_SLOT}
    data-slot="offer-slot"
    className={cn(
      'flex flex-col gap-2 rounded-xl border border-dashed border-border p-2',
      offered !== null && 'border-solid bg-muted/40',
      isOver && 'border-ring bg-accent/40',
    )}
  >
    {offered === null
      ? <p id={live ? undefined : OFFER_REASON_ID} className="px-1 py-2 text-xs text-pretty text-muted-foreground">{live ? OFFER_SLOT_EMPTY : NO_LIVE_OFFER}</p>
      : <ul aria-label="Producto en vivo">
        <li>
          <ProductCard
            product={offered}
            lane="live"
            state="on-air"
            live={live}
            busy={busy}
            pending={pending}
            pinned
            onEdit={onEdit}
            onArchive={onArchive}
            onRemove={onRemove}
            onWithdraw={onWithdraw}
          />
        </li>
      </ul>}
  </section>
}

/**
 * The list itself, after the offer. S8: it is one lane with two readings — this live's list while a
 * transmission is being read, the shop's prepared one otherwise — so it accepts a drop and paints an
 * empty state in both, and only the empty state's words change with the reading.
 */
function LineupLaneBody({ products, live, busy, pending, onEdit, onArchive, onRemove, onOffer }: {
  products: CatalogueProductView[]
  live: boolean
  busy: boolean
  pending: Pending
  onEdit: (productId: string) => void
  onArchive: (product: CatalogueProductView) => void
  onRemove: (product: CatalogueProductView) => void
  onOffer: (product: CatalogueProductView) => void
}) {
  const { setNodeRef, isOver } = useDroppable({ id: DROP_TARGETS.live })

  return <div
    ref={setNodeRef}
    data-slot="lineup-lane"
    className={cn('flex min-h-24 flex-col gap-2.5 rounded-xl', isOver && 'bg-muted/60')}
  >
    {products.length === 0
      ? <p className="border border-dashed border-border p-3 text-xs text-pretty text-muted-foreground">{live ? LIVE_LANE_EMPTY : PREPARED_LANE_EMPTY}</p>
      : <ul aria-label={LIVE_LIST} className="flex flex-col gap-2.5">
          {products.map(product => <li key={product.productId}>
            <ProductCard
              product={product}
              lane="live"
              state={cardState(product, live, true)}
              live={live}
              busy={busy}
              pending={pending}
              onEdit={onEdit}
              onArchive={onArchive}
              onRemove={onRemove}
              onOffer={onOffer}
            />
          </li>)}
        </ul>}
  </div>
}

/**
 * One card, the same shape in both lanes: price with its currency code and the state chip on the top
 * row, the name, the description, the units as a chip, and the actions behind a hairline. The grip is
 * the drag affordance and a real button, so the keyboard sensor has something to focus; «Editar» and
 * «Archivar» are the catalogue's, and the action on the right is the one the card's lane owns.
 */
function ProductCard({ product, lane, state, live, busy, pending, pinned = false, onEdit, onArchive, onRestore, onAdd, onRemove, onOffer, onWithdraw }: {
  product: CatalogueProductView
  lane: CardLane
  state: CardState
  live: boolean
  busy: boolean
  pending: Pending
  pinned?: boolean
  onEdit: (productId: string) => void
  onArchive: (product: CatalogueProductView) => void
  onRestore?: (product: CatalogueProductView) => void
  onAdd?: (product: CatalogueProductView) => void
  onRemove?: (product: CatalogueProductView) => void
  onOffer?: (product: CatalogueProductView) => void
  onWithdraw?: (product: CatalogueProductView) => void
}) {
  const titleId = useId()
  const archived = product.archivedAt !== null
  // «Sumar al live» is offered only when the product is not in the list already: the backend answers
  // an add of a listed product with a no-op, and a button that writes nothing would be a lie.
  const addable = state === 'catalogued'
  // What a drag of this card could do at all: a card of the right lane can always go back to the
  // catalogue, and a catalogue card can be dragged whenever it can be added — an archived product is
  // not offerable and a listed one is already there, but preparing the list needs no live (S8).
  const draggable = lane === 'live' || addable
  const { setNodeRef, setActivatorNodeRef, attributes, listeners, isDragging } = useDraggable({
    id: `${lane}:${product.productId}`,
    data: { lane, productId: product.productId },
    disabled: !draggable,
  })

  const acting = (key: PendingKey) => pending?.key === key && pending.productId === product.productId

  return <article
    ref={setNodeRef}
    aria-labelledby={titleId}
    data-slot="product-card"
    className={cn(
      'flex flex-col gap-1.5 rounded-xl border border-border bg-card p-3 transition-colors',
      pinned && 'ring-2 ring-foreground',
      isDragging && 'opacity-60',
    )}
  >
    <div className="flex items-center gap-2">
      {draggable && <Button
        ref={setActivatorNodeRef}
        variant="ghost"
        size="icon-xs"
        {...attributes}
        {...listeners}
        aria-label={`Arrastrar ${product.name}`}
      >
        <GripVerticalIcon aria-hidden="true" />
      </Button>}
      {/* The money travels with the product, code included: `$` alone is COP, MXN and USD at once. */}
      <span className="text-xs text-muted-foreground tabular-nums">{priceText(product.priceMinor, product.currency)}</span>
      <Badge variant={STATE_BADGE[state]} className="ml-auto">{stateLabel(state, live)}</Badge>
    </div>

    <h3 id={titleId} className="text-[0.9375rem] leading-snug font-medium break-words">{product.name}</h3>
    {product.description !== '' && <p className="text-xs text-pretty text-muted-foreground">{product.description}</p>}
    <div className="flex flex-wrap gap-1.5">
      <Badge variant="secondary">{formatQuantity(product.quantity)}</Badge>
    </div>

    <div className="mt-0.5 flex flex-wrap items-center gap-1 border-t border-border pt-2">
      {/* «Editar» opens the product, so it names it: «Editar» alone, repeated down a lane, says which
          action but not which card. The other controls keep their verb as the accessible name and
          are described by the card's heading, so the product is read with them too. */}
      <Button
        size="sm"
        variant="ghost"
        disabled={busy}
        aria-controls={OPEN_DETAIL_ID}
        aria-label={`Editar ${product.name}`}
        onClick={() => onEdit(product.productId)}
      >
        Editar
      </Button>
      {!archived && <Button
        size="sm"
        variant="ghost"
        disabled={busy}
        aria-describedby={titleId}
        onClick={() => onArchive(product)}
        data-icon={acting('archive') ? 'inline-start' : undefined}
      >
        {acting('archive') && <Spinner data-icon="inline-start" />}
        Archivar
      </Button>}
      {/* The lane's own action on the right. An archived card keeps the way back instead of an
          action it could not complete. */}
      <div className="ml-auto flex flex-wrap items-center gap-1">
        {lane === 'catalogue' && archived && onRestore !== undefined && <Button
          size="sm"
          variant="outline"
          disabled={busy}
          aria-describedby={titleId}
          onClick={() => onRestore(product)}
          data-icon={acting('restore') ? 'inline-start' : undefined}
        >
          {acting('restore') && <Spinner data-icon="inline-start" />}
          Restaurar
        </Button>}
        {lane === 'catalogue' && addable && onAdd !== undefined && <Button
          size="sm"
          variant="outline"
          disabled={busy}
          aria-describedby={titleId}
          onClick={() => onAdd(product)}
          data-icon={acting('add') ? 'inline-start' : undefined}
        >
          {acting('add') && <Spinner data-icon="inline-start" />}
          Sumar al live
        </Button>}
        {pinned && onWithdraw !== undefined && <Button
          size="sm"
          variant="outline"
          disabled={busy}
          aria-describedby={titleId}
          onClick={() => onWithdraw(product)}
          data-icon={acting('withdraw') ? 'inline-start' : undefined}
        >
          {acting('withdraw') && <Spinner data-icon="inline-start" />}
          Dejar de ofrecer
        </Button>}
        {lane === 'live' && onRemove !== undefined && <Button
          size="sm"
          variant="ghost"
          disabled={busy}
          aria-describedby={titleId}
          onClick={() => onRemove(product)}
          data-icon={acting('remove') ? 'inline-start' : undefined}
        >
          {acting('remove') && <Spinner data-icon="inline-start" />}
          Quitar del live
        </Button>}
        {lane === 'live' && !pinned && !archived && onOffer !== undefined && <Button
          size="sm"
          variant="outline"
          // S8.4: offering a product of the prepared list is the one move that needs a transmission, so
          // the control is disabled and says why — in words the keyboard can reach too.
          disabled={busy || !live}
          aria-describedby={!live ? `${OFFER_REASON_ID} ${titleId}` : titleId}
          onClick={() => onOffer(product)}
          data-icon={acting('offer') ? 'inline-start' : undefined}
        >
          {acting('offer') && <Spinner data-icon="inline-start" />}
          Ofrecer
        </Button>}
      </div>
    </div>
  </article>
}

/**
 * The editable detail of the chosen product, and the empty form of one that does not exist yet. It
 * sends the backend's own shape — name, description, the price as integer minor units and the whole
 * count of units on hand — and the backend stays the authority on every rule. The price and the
 * count are read for the wire here, so text that is not an amount of pesos or a whole count is
 * refused before it travels as `NaN`; the sentence is the backend's code, not a second wording of
 * the rule.
 *
 * An archived product is drawn read-only: the backend refuses to edit it (`product-archived`), so
 * the screen does not offer a save it knows will be refused — it offers the transition that exists.
 */
function ProductDetailForm({ initial, currency, archived, pending, busy, onSubmit, onArchive, onRestore }: {
  initial: CatalogueProductView | null
  // The code the price is stated in, or `null` while nothing has answered it.
  currency: string | null
  archived: boolean
  pending: 'save' | 'archive' | 'restore' | null
  busy: boolean
  onSubmit: (input: ProductInput) => void
  onArchive: () => void
  onRestore: () => void
}) {
  const [name, setName] = useState(initial?.name ?? '')
  const [description, setDescription] = useState(initial?.description ?? '')
  const [price, setPrice] = useState(initial === null ? '' : pesosText(initial.priceMinor))
  const [priceProblem, setPriceProblem] = useState<string | null>(null)
  // A new product starts with no count typed, so the operator declares one instead of inheriting a
  // zero nobody chose; an edit starts from the stored count.
  const [quantity, setQuantity] = useState(initial === null ? '' : quantityText(initial.quantity))
  const [quantityProblem, setQuantityProblem] = useState<string | null>(null)

  const saving = pending === 'save'

  function discard() {
    setName(initial?.name ?? '')
    setDescription(initial?.description ?? '')
    setPrice(initial === null ? '' : pesosText(initial.priceMinor))
    setQuantity(initial === null ? '' : quantityText(initial.quantity))
    setPriceProblem(null)
    setQuantityProblem(null)
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    if (saving || archived) return
    const priceMinor = priceMinorFromPesos(price)
    const units = quantityFromText(quantity)
    // Both fields are checked before either sentence is painted, so a form with two problems tells
    // the operator about both instead of fixing one to discover the other.
    setPriceProblem(priceMinor === null ? productMessage('product-price-invalid') : null)
    setQuantityProblem(units === null ? productMessage('product-quantity-invalid') : null)
    if (priceMinor === null || units === null) return
    onSubmit({ name, description, priceMinor, quantity: units })
  }

  return <form
    onSubmit={submit}
    aria-label={initial === null ? 'Nuevo producto' : `Editar ${initial.name}`}
    className="flex min-w-0 flex-col gap-3"
  >
    <FieldGroup className="gap-3">
      <Field>
        <FieldLabel htmlFor={NAME_ID}>Nombre</FieldLabel>
        <Input
          id={NAME_ID}
          value={name}
          autoComplete="off"
          disabled={archived}
          onChange={event => setName(event.target.value)}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor={DESCRIPTION_ID}>Descripción</FieldLabel>
        <Input
          id={DESCRIPTION_ID}
          value={description}
          autoComplete="off"
          disabled={archived}
          onChange={event => setDescription(event.target.value)}
        />
      </Field>
      <Field data-invalid={priceProblem !== null ? true : undefined}>
        <FieldLabel htmlFor={PRICE_ID}>Precio</FieldLabel>
        {/* S5: the money is stated where the amount is read, as a suffix inside the field, instead of
            a section of its own. It is text, not a control and not a disabled one pretending to be. */}
        <InputGroup>
          <InputGroupInput
            id={PRICE_ID}
            value={price}
            inputMode="decimal"
            autoComplete="off"
            placeholder="89.900"
            disabled={archived}
            aria-invalid={priceProblem !== null || undefined}
            onChange={event => {
              setPrice(event.target.value)
              setPriceProblem(null)
            }}
          />
          {currency !== null && <InputGroupAddon align="inline-end">
            <InputGroupText className="tabular-nums">{currency}</InputGroupText>
          </InputGroupAddon>}
        </InputGroup>
        <FieldDescription>En pesos, sin decimales. La moneda la define tu tienda.</FieldDescription>
        <FieldError>{priceProblem}</FieldError>
      </Field>
      <Field data-invalid={quantityProblem !== null ? true : undefined}>
        <FieldLabel htmlFor={QUANTITY_ID}>Cantidad</FieldLabel>
        <Input
          id={QUANTITY_ID}
          value={quantity}
          inputMode="numeric"
          autoComplete="off"
          placeholder="0"
          disabled={archived}
          aria-invalid={quantityProblem !== null || undefined}
          onChange={event => {
            setQuantity(event.target.value)
            setQuantityProblem(null)
          }}
        />
        <FieldDescription>Unidades en mano: un número entero, cero o más.</FieldDescription>
        <FieldError>{quantityProblem}</FieldError>
      </Field>
    </FieldGroup>

    <div className="flex flex-wrap items-center gap-1.5 border-t border-border pt-3">
      {/* The project's pending idiom: Button + Spinner + disabled, and no `isPending` prop. */}
      {archived
        ? <Button type="button" size="sm" disabled={busy} onClick={onRestore} data-icon={pending === 'restore' ? 'inline-start' : undefined}>
          {pending === 'restore' && <Spinner data-icon="inline-start" />}
          {pending === 'restore' ? 'Restaurando…' : 'Restaurar'}
        </Button>
        : <>
          <Button type="submit" size="sm" disabled={saving} data-icon={saving ? 'inline-start' : undefined}>
            {saving && <Spinner data-icon="inline-start" />}
            {saving ? 'Guardando…' : 'Guardar'}
          </Button>
          <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={discard}>Descartar cambios</Button>
          {/* Archiving is a catalogue action, not a sale: it is offered only for a row that exists. */}
          {initial !== null && <Button
            type="button"
            size="sm"
            variant="destructive"
            className="ml-auto"
            disabled={busy}
            onClick={onArchive}
            data-icon={pending === 'archive' ? 'inline-start' : undefined}
          >
            {pending === 'archive' && <Spinner data-icon="inline-start" />}
            {pending === 'archive' ? 'Archivando…' : 'Archivar'}
          </Button>}
        </>}
    </div>
  </form>
}