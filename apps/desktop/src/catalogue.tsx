import { useState, type FormEvent, type ReactNode } from 'react'
import { useMutation, useQuery } from 'convex/react'
import { ArchiveIcon, ArrowDownIcon, ArrowUpIcon, PencilIcon, PlusIcon, Undo2Icon, XIcon } from 'lucide-react'
import { cn } from 'cn'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from '@/components/ui/input-group'
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Spinner } from '@/components/ui/spinner'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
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

// P3 (issue #76), L19: the catalogue screen as the direction the human chose out of
// `design/catalogo-transferencia/` — the second artboard, `02-tabla-con-seleccion.html`. The two-lane
// card board was rejected for not scaling to a large catalogue (L17), and the per-product «Sumar Live»
// buttons for being one button too many (L18). What replaces it is one table: a checkbox, the product
// with its description, the price with its currency, the units, the state and, at the far right, the
// pencil that opens the product and the archive icon that retires it — an edit icon per product *does*
// make sense, the human said, and archiving from where the product is saves coming back to the table to
// mark it (their correction). Every move of the list belongs to the selection and the bar at the foot of
// the table, and the rail's own entries carry their way out so taking something out of the list never
// starts in the table either.
//
// The live's list is a rail on the right, because the catalogue administers and the list chooses. Its
// header names its reading (S8): «En este live» while a transmission is being read, «Lista preparada»
// while none is, and «La lista» while the query has not answered — a title is a claim, and a wait is
// not a fact about the shop. Its two arrows move one entry a place (L19) through `lineup:reorder`,
// which is a write: an order that only lives on screen is not an order, and this screen has already
// removed one control that pretended to save («Crear el primer producto» with products loaded).
//
// Everything is read from `products:catalogue` (every row, archived included, with its archive mark)
// and `lineup:current` (the shop's list in order); a product is in the rail when the lineup names it.
// `undefined` from either query is a wait and never an empty table or an empty rail.
//
// This screen never offers (L18/S3): the offer is the panel column's, and offering needs a live. What
// this screen states is the gate — the rail says nothing can be offered without a live — and the state
// column reads «En vivo» only while a live is being read.

// The copy the screen, its tests and the README name together.
const EMPTY_CATALOGUE = 'Tu catálogo está vacío. Los productos viven en tu tienda y no dependen de TikTok Shop.'
const EMPTY_CATALOGUE_ACTION = 'Crear el primer producto'
const ONLY_ARCHIVED = 'No tenés productos vigentes. Restaurá uno de los archivados para volver a tenerlo en el catálogo.'
const NEW_PRODUCT_NOTE = 'Un producto nuevo entra al catálogo y no se ofrece: marcalo en la tabla y sumalo a la lista cuando quieras.'
const OFFER_NOTE = 'Editar es del catálogo. Ofrecer se decide en el panel del live.'
const ARCHIVED_NOTE = 'Un producto archivado se conserva en tu catálogo y no se puede editar. Restauralo para volver a tenerlo vigente: vuelve sin ofrecerse.'
// L18/S8.4: the offer is the one thing a transmission enables, and the screen says so instead of
// offering. It is the copy the gate keeps, in the reading that is being shown.
const NO_LIVE_OFFER = 'No hay un live en curso, así que nada se puede ofrecer: la oferta se decide en el panel durante un live. Preparar la lista no necesita live.'
const LIVE_OFFER_NOTE = 'Ofrecer se decide en el panel del live: acá se arma la lista con la que ese live arrancó.'
// The two readings of the rail's empty state, and what happens when a transmission ends (S1, S8.3).
const LIVE_LANE_EMPTY = 'La lista de este live está vacía: marcá productos en la tabla y sumalos con la barra de acciones.'
const PREPARED_LANE_EMPTY = 'Tu lista preparada está vacía: sumá productos del catálogo y el próximo live arranca con ellos.'
const REORDER_HINT = 'Sobre la fila marcada, o la que tiene el foco.'
const NOTHING_TO_MOVE = 'Elegí un producto de la lista: marcá su fila en la tabla o enfocá su entrada en el riel.'
const LIVE_NOTE = 'La lista de este live, en su orden: marcá filas de la tabla y usá la barra de acciones para sumarlas o quitarlas.'
const PREPARED_NOTE = 'Esta es la lista preparada de tu tienda: el próximo live arranca con ella y la vacía cuando termina. Marcá filas de la tabla y usá la barra de acciones para sumarlas o quitarlas.'

// The failure titles, one per transition, so a refusal says which write it was about.
const SAVE_FAILURE = 'No pudimos guardar el producto'
const ARCHIVE_FAILURE = 'No pudimos archivar el producto'
const RESTORE_FAILURE = 'No pudimos restaurar el producto'
const ADD_FAILURE = 'No pudimos sumar el producto a la lista'
const REMOVE_FAILURE = 'No pudimos quitar el producto de la lista'
const SEND_FAILURE = 'No pudimos enviar el catálogo al live'
const SEND_PREPARED_FAILURE = 'No pudimos sumar el catálogo a tu lista preparada'
const REORDER_FAILURE = 'No pudimos mover el producto en la lista'

// The rail's three titles: the live's list, the shop's prepared one, and neither claim while the list
// is still being read (S8).
const LIVE_LANE = 'En este live'
const PREPARED_LANE = 'Lista preparada'
const WAITING_LANE = 'La lista'
const CATALOGUE_TABLE = 'Productos del catálogo'
const LIVE_LIST = 'Productos de este live'
const SEND_ALL = 'Enviar todos'
const OPEN_DETAIL_ID = 'catalogue-detail'
const BULK_BAR = 'Acciones sobre la selección'
// The arrows' copy: one hint while they work, one reason per disabled control when they do not.
const REORDER_HINT_ID = 'lineup-reorder-hint'
const REORDER_REASON_ID = 'lineup-reorder-reason'
const REORDER_UP_REASON_ID = 'lineup-reorder-up-reason'
const REORDER_DOWN_REASON_ID = 'lineup-reorder-down-reason'
// The rail's own way out of the list — emptying it whole — and the sentence it points at when it has
// nothing to empty. It is not «Limpiar»: that one clears the table's selection, and the two never share
// a word, visually or read aloud.
const CLEAR_LIST = 'Vaciar la lista'
const CLEAR_LIST_EMPTY = 'La lista está vacía: no hay nada que vaciar.'
const CLEAR_LIST_REASON_ID = 'lineup-clear-reason'

// The toolbar's three readings of one catalogue.
type Filter = 'todos' | 'lista' | 'archivados'

const FILTERS: { id: Filter; label: string }[] = [
  { id: 'todos', label: 'Todos' },
  { id: 'lista', label: 'En la lista' },
  { id: 'archivados', label: 'Archivados' },
]

const NO_MATCH = 'Ningún producto coincide con la búsqueda. Probá con otro nombre.'
const NO_LISTED = 'Todavía no hay productos en la lista: marcá uno en la tabla y sumalo con la barra de acciones.'
const NO_ARCHIVED = 'No tenés productos archivados.'

// The header cell the whole row of headings shares: it sticks to the top of the table's scroller and
// is painted with the muted token, so the rows scroll under it instead of through it.
const HEAD_CELL = 'sticky top-0 z-10 bg-muted text-xs font-medium tracking-[0.04em] text-muted-foreground uppercase'

type PendingKey =
  | 'save'
  | 'archive'
  | 'restore'
  | 'add'
  | 'remove'
  | 'addAll'
  | 'bulkAdd'
  | 'bulkRemove'
  | 'clearList'
  | 'reorder'
type Pending = { key: PendingKey; productId: string | null; direction?: 'up' | 'down' } | null

// The four states a row reads, plus the one only a product in the air has: on offer during a live.
type RowState = 'on-air' | 'listed' | 'catalogued' | 'archived'

const STATE_LABEL: Record<RowState, string> = {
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
function stateLabel(state: RowState, live: boolean): string {
  if (state === 'listed') return live ? 'En este live' : 'En la lista preparada'
  return STATE_LABEL[state]
}

const STATE_BADGE: Record<RowState, 'default' | 'outline' | 'secondary'> = {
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
 * Which state one row is drawn in, from the row and from the list. The archive mark wins — an archived
 * product is history even if a row written before archiving still carried `active` — then the offer,
 * which needs a live to be an offer anyone is watching (S8.4).
 */
function rowState(product: CatalogueProductView, live: boolean, inLineup: boolean): RowState {
  if (product.archivedAt !== null) return 'archived'
  if (product.active && live) return 'on-air'
  return inLineup ? 'listed' : 'catalogued'
}

/** The count the toolbar states: what is listed, with the total it is listed out of. */
function counted(visible: number, total: number): string {
  return `${visible} de ${total} ${total === 1 ? 'producto' : 'productos'}`
}

function selectedCount(count: number): string {
  return count === 1 ? '1 seleccionado' : `${count} seleccionados`
}

// The rail's reasons. A disabled control cannot be focused, so each one points at the sentence that
// explains it: what to do when nothing is chosen, why a group is not a move, and where the two edges
// are. The product is named because a rail of names is what the operator is reading.
function oneAtATime(count: number): string {
  return `Mové un producto por vez: hay ${count} marcados en la lista.`
}

function alreadyFirst(name: string): string {
  return `«${name}» ya está primero en la lista.`
}

function alreadyLast(name: string): string {
  return `«${name}» ya está último en la lista.`
}

function onlyEntry(name: string): string {
  return `«${name}» es el único producto de la lista.`
}

/**
 * The catalogue screen. It mounts the panel's own sidebar (so both shells navigate the same way) and
 * owns the table, its selection, the rail of the live's list and the editable detail.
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
  const reorderLineup = useMutation(lineupFunctions.reorder)

  // The shell's width belongs to the screen that draws it, the way the panel's does.
  const [collapsed, setCollapsed] = useState(false)
  const narrow = useNarrowWorkspace()
  // Which product the sheet is about, or the empty form of one that does not exist yet.
  const [editing, setEditing] = useState<{ kind: 'new' } | { kind: 'product'; productId: string } | null>(null)
  // The write in flight, with the product it is about, so each control paints its own pending state.
  const [pending, setPending] = useState<Pending>(null)
  // The refusal of the last write, with the transition it was about. A write that goes through
  // clears it, and a refusal keeps every field the operator filled (the form is not remounted).
  const [failure, setFailure] = useState<{ title: string; message: string } | null>(null)
  // What «Enviar todos» did, said once: the operator should not have to count rows to know.
  const [sent, setSent] = useState<string | null>(null)
  // What the operator marked, in the order they marked it: the bulk bar is what acts on a product, so
  // this is the screen's whole notion of "the chosen ones".
  const [chosen, setChosen] = useState<string[]>([])
  // The table's two filters. The search is by name and the chips narrow the catalogue; both are
  // readings of the same rows, never a second query.
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<Filter>('todos')
  // The rail entry the keyboard is on: with nothing marked, it is what the arrows move. It is cleared
  // when focus leaves the rail, so a stale row is never the target of a click.
  const [focusedEntry, setFocusedEntry] = useState<string | null>(null)
  const busy = pending !== null

  const rows = products ?? []
  const currentProducts = rows.filter(product => product.archivedAt === null)
  // The list names which products it holds, in its own order; the catalogue row is what the table and
  // the rail paint, so both queries feed one row and the query stays the authority on the product.
  const listed = (lineup?.items ?? []).flatMap(item => {
    const row = rows.find(product => product.productId === item.productId)
    return row === undefined ? [] : [row]
  })
  const listedIds = new Set(listed.map(product => product.productId))
  // S1: `undefined` is a wait, and it is never an empty table or an empty rail. The two queries are
  // read by different parts of the screen, so each states its own wait instead of hiding the one that
  // already answered: a catalogue that arrived paints its rows while the list is still being read.
  const catalogueWaiting = products === undefined
  const lineupWaiting = lineup === undefined
  const live = lineup !== undefined && lineup.liveId !== null

  // The rail's title is its reading — the live's list, the shop's prepared one, or neither while the
  // list is still being read, because a title is a claim and a wait is not a fact about the shop.
  const laneTitle = lineupWaiting ? WAITING_LANE : live ? LIVE_LANE : PREPARED_LANE
  const liveCount = `${listed.length} de ${currentProducts.length}${live ? ' · se vacía al terminar' : ''}`

  // The table's rows: what the search and the chip let through, the living products first and the
  // archive after them, because the archive is the catalogue's history and not another screen (L9).
  const byId = new Map(rows.map(product => [product.productId, product]))
  const needle = search.trim().toLocaleLowerCase('es')
  const passing = rows.filter(product => {
    if (needle !== '' && !product.name.toLocaleLowerCase('es').includes(needle)) return false
    if (filter === 'lista') return listedIds.has(product.productId)
    if (filter === 'archivados') return product.archivedAt !== null
    return true
  })
  const visible = [
    ...passing.filter(product => product.archivedAt === null),
    ...passing.filter(product => product.archivedAt !== null),
  ]
  const visibleIds = visible.map(product => product.productId)

  // The selection, resolved against the rows: a product the catalogue no longer has stops counting
  // without a second state to keep in sync.
  const chosenRows = chosen.flatMap(productId => {
    const row = byId.get(productId)
    return row === undefined ? [] : [row]
  })
  const chosenIds = new Set(chosen)
  const chosenVisible = visibleIds.filter(productId => chosenIds.has(productId))
  const allVisible = visibleIds.length > 0 && chosenVisible.length === visibleIds.length
  const someVisible = chosenVisible.length > 0 && !allVisible
  // What each bulk action can act on. A label states its own count, so a selection that mixes
  // archived and living products never promises a write the backend would refuse.
  const addable = chosenRows.filter(product => product.archivedAt === null && !listedIds.has(product.productId))
  const removable = chosenRows.filter(product => listedIds.has(product.productId))
  // What the rail's arrows can act on: the marked products that are in the list. A marked product of
  // the catalogue alone has no place in the list to move.
  const markedRail = chosenRows.filter(product => listedIds.has(product.productId))

  // The detail belongs to the catalogue: it is the row being edited, read from the query.
  const editingProduct = editing?.kind === 'product'
    ? rows.find(product => product.productId === editing.productId) ?? null
    : null
  const sheetOpen = editing !== null && (editing.kind === 'new' || editingProduct !== null)

  /**
   * Runs one transition and turns its refusal into the sentence the operator reads. It answers what
   * the write answered on success and `null` on a refusal, which is the only thing the caller needs:
   * a refusal leaves the table, the rail and the form exactly as they were.
   */
  async function attempt<T>(
    key: PendingKey,
    productId: string | null,
    title: string,
    run: () => Promise<T>,
    direction?: 'up' | 'down',
  ): Promise<T | null> {
    setPending({ key, productId, direction })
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

  /**
   * One bulk action is one write per product, in the order the operator marked them — that order is
   * what the list will be read in. The first refusal stops the run so the operator reads which product
   * it was about instead of watching the rest of the batch fail behind it.
   */
  async function actOn(
    targets: CatalogueProductView[],
    key: PendingKey,
    title: string,
    run: (product: CatalogueProductView) => Promise<unknown>,
  ) {
    for (const product of targets) {
      const written = await attempt(key, product.productId, title, () => run(product))
      if (written === null) return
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

  function mark(productId: string, marked: boolean) {
    setChosen(previous => marked
      ? previous.includes(productId) ? previous : [...previous, productId]
      : previous.filter(id => id !== productId))
  }

  function markVisible(marked: boolean) {
    setChosen(previous => marked
      ? [...previous, ...visibleIds.filter(productId => !previous.includes(productId))]
      : previous.filter(productId => !visibleIds.includes(productId)))
  }

  /**
   * The rail's ↑/↓: one product, one place, one write. The product and the direction travel — never a
   * position, because a position the screen computed has already moved by the time the mutation lands.
   */
  async function moveRail(productId: string, direction: 'up' | 'down') {
    await attempt('reorder', productId, REORDER_FAILURE, () => reorderLineup({ productId, direction }), direction)
  }

  /**
   * Taking one entry out of the list from the rail, and emptying the list whole. Both are the same write
   * the bar's «Quitar» makes, one product per mutation and in the list's own order, and neither asks for
   * confirmation: what leaves the list is still in the catalogue.
   */
  async function removeEntry(productId: string) {
    await attempt('remove', productId, REMOVE_FAILURE, () => removeFromLineup({ productId }))
  }

  async function clearList() {
    await actOn(listed, 'clearList', REMOVE_FAILURE, product => removeFromLineup({ productId: product.productId }))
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
  // table when it is not, and in both cases without taking the operator out of the screen.
  const refusal = failure === null ? null : <Alert variant="destructive">
    <AlertTitle>{failure.title}</AlertTitle>
    <AlertDescription>{failure.message}</AlertDescription>
  </Alert>

  const waiting = (label: string, line: string) => <div className="flex items-center gap-2 p-3 text-xs text-muted-foreground">
    <Spinner className="size-3.5" aria-label={label} />
    <p>{line}</p>
  </div>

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
        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          <Button
            size="sm"
            variant="outline"
            // S8.1: sending the whole catalogue fills the list, and the list exists with or without
            // a live — only a wait forbids it, because nothing is known yet.
            disabled={catalogueWaiting || lineupWaiting || pending?.key === 'addAll'}
            onClick={() => { void sendAll() }}
            data-icon={pending?.key === 'addAll' ? 'inline-start' : undefined}
          >
            {pending?.key === 'addAll' && <Spinner data-icon="inline-start" />}
            {SEND_ALL}
          </Button>
          <Button size="sm" disabled={editing?.kind === 'new'} onClick={startCreate} data-icon="inline-start">
            <PlusIcon aria-hidden="true" />
            Nuevo
          </Button>
        </div>
      </header>

      {sent !== null && <p role="status" className="px-4 pt-2 text-xs text-pretty text-muted-foreground">{sent}</p>}

      <div className="flex flex-wrap items-center gap-2 px-4 pt-3">
        <Input
          type="search"
          aria-label="Buscar productos"
          placeholder="Buscar por nombre…"
          autoComplete="off"
          className="w-full sm:w-80"
          value={search}
          onChange={event => setSearch(event.target.value)}
        />
        <div role="group" aria-label="Filtrar" className="flex flex-wrap items-center gap-1.5">
          {FILTERS.map(entry => <Button
            key={entry.id}
            size="sm"
            // The chip that is on is the chip that is applied, and `aria-pressed` says so without a
            // second visual language for the same fact.
            variant={filter === entry.id ? 'default' : 'outline'}
            aria-pressed={filter === entry.id}
            onClick={() => setFilter(entry.id)}
          >
            {entry.label}
          </Button>)}
        </div>
        {!catalogueWaiting && <span className="ml-auto text-xs text-muted-foreground tabular-nums">
          {counted(visible.length, rows.length)}
        </span>}
      </div>

      {/* The artboard's tradeoff, stated instead of hidden: the table and the rail need width, so below
          the panel's stacking breakpoint they stack — the table first, the rail under it — and the
          document scrolls. */}
      <div
        data-slot="catalogue-board"
        className={cn(
          'grid min-h-0 flex-1 items-start gap-4 px-4 pt-3 pb-5',
          narrow ? 'grid-cols-1' : 'grid-cols-[minmax(0,1fr)_20rem]',
        )}
      >
        <CatalogueTable
          rows={rows}
          visible={visible}
          live={live}
          waiting={catalogueWaiting}
          lineupIds={listedIds}
          chosenIds={chosenIds}
          allVisible={allVisible}
          someVisible={someVisible}
          busy={busy}
          pending={pending}
          chosen={chosenRows.length}
          addable={addable.length}
          removable={removable.length}
          noResults={needle !== '' ? NO_MATCH : filter === 'lista' ? NO_LISTED : filter === 'archivados' ? NO_ARCHIVED : NO_MATCH}
          waitingBox={waiting}
          onMark={mark}
          onMarkVisible={markVisible}
          onCreate={startCreate}
          onEdit={openDetail}
          onClear={() => setChosen([])}
          onBulkAdd={() => { void actOn(addable, 'bulkAdd', ADD_FAILURE, product => addToLineup({ productId: product.productId })) }}
          onBulkRemove={() => { void actOn(removable, 'bulkRemove', REMOVE_FAILURE, product => removeFromLineup({ productId: product.productId })) }}
          onArchive={productId => { void attempt('archive', productId, ARCHIVE_FAILURE, () => archiveProduct({ productId })) }}
          onRestore={productId => { void attempt('restore', productId, RESTORE_FAILURE, () => restoreProduct({ productId })) }}
        />

        <LineupRail
          title={laneTitle}
          live={live}
          waiting={lineupWaiting}
          count={liveCount}
          products={listed}
          marked={markedRail}
          focused={focusedEntry}
          pending={pending}
          onFocusEntry={setFocusedEntry}
          onMove={(productId, direction) => { void moveRail(productId, direction) }}
          onRemoveEntry={productId => { void removeEntry(productId) }}
          onClearList={() => { void clearList() }}
          waitingBox={waiting}
        />
      </div>

      <Sheet open={sheetOpen} onOpenChange={open => { if (!open) setEditing(null) }}>
        {sheetOpen && <SheetContent
          // The id is what the row's pencil names: the detail opens over the table, so the control
          // that opened it says which pane it belongs to.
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
              onArchive={() => {
                if (editingProduct !== null) void actOn([editingProduct], 'archive', ARCHIVE_FAILURE, product => archiveProduct({ productId: product.productId }))
              }}
              onRestore={() => {
                if (editingProduct !== null) void actOn([editingProduct], 'restore', RESTORE_FAILURE, product => restoreProduct({ productId: product.productId }))
              }}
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
 * The catalogue as one table: a checkbox, the product with its description, the price with its
 * currency code, the units, the state, and the two controls a product owns — the pencil that opens it
 * and the archive icon that retires it, which reads as restore once the product is archived. It scrolls
 * under a header that stays put.
 *
 * Moving the list — sumar, quitar — stays in the selection bar at the foot, which exists only while
 * something is marked (L18). Archiving left that bar for the row: it is about the product, not about a
 * mark, and it is reversible without asking.
 */
function CatalogueTable({ rows, visible, live, waiting, lineupIds, chosenIds, allVisible, someVisible, busy, pending, chosen, addable, removable, noResults, waitingBox, onMark, onMarkVisible, onCreate, onEdit, onClear, onBulkAdd, onBulkRemove, onArchive, onRestore }: {
  rows: CatalogueProductView[]
  visible: CatalogueProductView[]
  live: boolean
  waiting: boolean
  lineupIds: Set<string>
  chosenIds: Set<string>
  allVisible: boolean
  someVisible: boolean
  busy: boolean
  pending: Pending
  chosen: number
  addable: number
  removable: number
  noResults: string
  waitingBox: (label: string, line: string) => ReactNode
  onMark: (productId: string, marked: boolean) => void
  onMarkVisible: (marked: boolean) => void
  onCreate: () => void
  onEdit: (productId: string) => void
  onClear: () => void
  onBulkAdd: () => void
  onBulkRemove: () => void
  onArchive: (productId: string) => void
  onRestore: (productId: string) => void
}) {
  const bulk = (key: PendingKey) => pending?.key === key

  return <div
    data-slot="catalogue-table"
    className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-border"
  >
    {waiting
      // S1: the catalogue has not answered. This is not an empty catalogue, so no row and no
      // empty-catalogue invitation is drawn; the table says it is reading.
      ? waitingBox('Cargando tu catálogo', 'Buscando tu catálogo…')
      : rows.length === 0
        ? <div className="flex flex-col items-start gap-2 p-3">
          <p className="text-xs text-pretty text-muted-foreground">{EMPTY_CATALOGUE}</p>
          <Button size="sm" onClick={onCreate}>{EMPTY_CATALOGUE_ACTION}</Button>
        </div>
        : <>
          {rows.every(product => product.archivedAt !== null)
            // A catalogue whose products are all archived is not empty: what is missing is a restore,
            // and inviting the operator to create the first product would be false.
            && <p className="px-4 pt-3 text-xs text-pretty text-muted-foreground">{ONLY_ARCHIVED}</p>}
          {/* One scroller, and the header sticks to it. The registry's table draws its own wrapper
              with `overflow-x-auto`, which would be a second scrollport the sticky header would hang
              from, so that wrapper is told to leave the scrolling to this one. */}
          <div className="min-h-0 flex-1 overflow-auto [&_[data-slot=table-container]]:overflow-visible">
            <Table aria-label={CATALOGUE_TABLE}>
              <TableHeader>
                <TableRow>
                  <TableHead className={cn(HEAD_CELL, 'w-10')}>
                    <Checkbox
                      aria-label="Seleccionar todos los productos"
                      checked={allVisible}
                      indeterminate={someVisible}
                      disabled={visible.length === 0}
                      onCheckedChange={marked => onMarkVisible(marked)}
                    />
                  </TableHead>
                  <TableHead className={HEAD_CELL}>Producto</TableHead>
                  <TableHead className={cn(HEAD_CELL, 'text-right')}>Precio</TableHead>
                  <TableHead className={cn(HEAD_CELL, 'text-right')}>Unidades</TableHead>
                  <TableHead className={HEAD_CELL}>Estado</TableHead>
                  <TableHead className={cn(HEAD_CELL, 'w-20')}>
                    <span className="sr-only">Acciones</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visible.length === 0
                  ? <TableRow>
                    <TableCell colSpan={6} className="whitespace-normal">
                      <p className="text-xs text-pretty text-muted-foreground">{noResults}</p>
                    </TableCell>
                  </TableRow>
                  : visible.map(product => <ProductRow
                    key={product.productId}
                    product={product}
                    state={rowState(product, live, lineupIds.has(product.productId))}
                    live={live}
                    chosen={chosenIds.has(product.productId)}
                    busy={busy}
                    pending={pending}
                    onMark={onMark}
                    onEdit={onEdit}
                    onArchive={onArchive}
                    onRestore={onRestore}
                  />)}
              </TableBody>
            </Table>
          </div>

          {chosen > 0 && <div
            data-slot="bulk-bar"
            role="group"
            aria-label={BULK_BAR}
            className="mt-auto flex flex-wrap items-center gap-2 border-t border-border bg-card px-3 py-2"
          >
            <span className="text-sm font-medium tabular-nums">{selectedCount(chosen)}</span>
            <div className="ml-auto flex flex-wrap items-center gap-1.5">
              <Button
                size="sm"
                disabled={busy || addable === 0}
                onClick={onBulkAdd}
                data-icon={bulk('bulkAdd') ? 'inline-start' : undefined}
              >
                {bulk('bulkAdd') && <Spinner data-icon="inline-start" />}
                {`Sumar ${addable} a la lista`}
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={busy || removable === 0}
                onClick={onBulkRemove}
                data-icon={bulk('bulkRemove') ? 'inline-start' : undefined}
              >
                {bulk('bulkRemove') && <Spinner data-icon="inline-start" />}
                {`Quitar ${removable} de la lista`}
              </Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={onClear}>Limpiar</Button>
            </div>
          </div>}
        </>}
  </div>
}

/**
 * One row of the table. It keeps the two controls a product owns — the pencil that opens it and the
 * archive icon, which restores an archived product instead of archiving it again — and both name the
 * product they are about: a column of identical icons is still unambiguous read aloud, which is what
 * `aria-label` is for. Archiving asks nothing: it is undone by the restore the same row then offers.
 */
function ProductRow({ product, state, live, chosen, busy, pending, onMark, onEdit, onArchive, onRestore }: {
  product: CatalogueProductView
  state: RowState
  live: boolean
  chosen: boolean
  busy: boolean
  pending: Pending
  onMark: (productId: string, marked: boolean) => void
  onEdit: (productId: string) => void
  onArchive: (productId: string) => void
  onRestore: (productId: string) => void
}) {
  const archived = product.archivedAt !== null
  const archiving = pending?.key === 'archive' && pending.productId === product.productId
  const restoring = pending?.key === 'restore' && pending.productId === product.productId

  return <TableRow data-slot="catalogue-row" data-state={chosen ? 'selected' : undefined}>
    <TableCell>
      <Checkbox
        aria-label={`Seleccionar ${product.name}`}
        checked={chosen}
        onCheckedChange={marked => onMark(product.productId, marked)}
      />
    </TableCell>
    <TableCell className="max-w-0 whitespace-normal">
      <span className="block truncate text-sm font-medium">{product.name}</span>
      {product.description !== '' && <span className="block text-xs text-muted-foreground">{product.description}</span>}
    </TableCell>
    {/* The money travels with the product, code included: `$` alone is COP, MXN and USD at once. */}
    <TableCell className="text-right tabular-nums">{priceText(product.priceMinor, product.currency)}</TableCell>
    <TableCell className="text-right tabular-nums">{formatQuantity(product.quantity)}</TableCell>
    <TableCell><Badge variant={STATE_BADGE[state]}>{stateLabel(state, live)}</Badge></TableCell>
    <TableCell>
      <div className="flex items-center justify-end gap-1">
        <Button
          variant="ghost"
          size="icon"
          disabled={busy}
          aria-label={`Editar ${product.name}`}
          aria-controls={OPEN_DETAIL_ID}
          onClick={() => onEdit(product.productId)}
        >
          <PencilIcon aria-hidden="true" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          disabled={busy}
          aria-label={`${archived ? 'Restaurar' : 'Archivar'} ${product.name}`}
          onClick={() => archived ? onRestore(product.productId) : onArchive(product.productId)}
        >
          {archiving || restoring
            ? <Spinner className="size-3.5" aria-label={archived ? 'Restaurando el producto' : 'Archivando el producto'} />
            : archived ? <Undo2Icon aria-hidden="true" /> : <ArchiveIcon aria-hidden="true" />}
        </Button>
      </div>
    </TableCell>
  </TableRow>
}

/**
 * The live's list as a rail: its reading in the header, its count, its products in their order with each
 * entry carrying its own way out of the list, the two arrows that move one of them a place, «Vaciar la
 * lista» to empty it whole, and what that reading means. S8: the same rail is the live's list while a
 * transmission is being read and the shop's prepared one otherwise, so only its words change.
 *
 * The arrows act on the marked product, or on the entry the keyboard is on when nothing is marked
 * (L19). A disabled control cannot be focused, so each one points with `aria-describedby` at the
 * sentence that says why: nothing chosen, a group marked instead of one product, an edge, or a list with
 * nothing left to empty. The entries themselves are tab stops — «la fila es alcanzable» — and the arrow
 * keys are deliberately left to the browser, so reaching the rail never costs the page its scroll.
 */
function LineupRail({ title, live, waiting, count, products, marked, focused, pending, onFocusEntry, onMove, onRemoveEntry, onClearList, waitingBox }: {
  title: string
  live: boolean
  waiting: boolean
  count: string
  products: CatalogueProductView[]
  // The marked products that are in this list: the arrows' candidates.
  marked: CatalogueProductView[]
  focused: string | null
  pending: Pending
  onFocusEntry: (productId: string | null) => void
  onMove: (productId: string, direction: 'up' | 'down') => void
  onRemoveEntry: (productId: string) => void
  onClearList: () => void
  waitingBox: (label: string, line: string) => ReactNode
}) {
  // One marked product wins; with none, the entry that has the focus is the one the arrows move.
  const target = marked.length === 1
    ? marked[0]
    : marked.length === 0
      ? products.find(product => product.productId === focused) ?? null
      : null
  const at = target === null ? -1 : products.findIndex(product => product.productId === target.productId)

  let sharedReason: string | null = null
  let upReason: string | null = null
  let downReason: string | null = null
  if (marked.length > 1) {
    // Moving a group is not a move, and choosing one of them for the operator would be a guess.
    sharedReason = oneAtATime(marked.length)
  } else if (target === null || at === -1) {
    sharedReason = NOTHING_TO_MOVE
  } else if (products.length === 1) {
    sharedReason = onlyEntry(target.name)
  } else if (at === 0) {
    upReason = alreadyFirst(target.name)
  } else if (at === products.length - 1) {
    downReason = alreadyLast(target.name)
  }

  const busy = pending !== null
  const moving = pending?.key === 'reorder' ? pending.direction ?? null : null
  // Emptying the list is the same write per product the bar's «Quitar» makes, and it says which one it
  // is writing instead of spinning the two arrows.
  const clearing = pending?.key === 'clearList'
  const empty = products.length === 0
  // A disabled arrow points at the sentence that explains it; an enabled one points at the hint that
  // says what it will move (a disabled control cannot be focused, so the hint is of no use there).
  const upDescription = sharedReason !== null
    ? REORDER_REASON_ID
    : upReason === null ? REORDER_HINT_ID : REORDER_UP_REASON_ID
  const downDescription = sharedReason !== null
    ? REORDER_REASON_ID
    : downReason === null ? REORDER_HINT_ID : REORDER_DOWN_REASON_ID

  return <section
    aria-label={title}
    data-slot="lineup-rail"
    className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-border"
    onBlur={event => {
      // Leaving the rail clears the target; moving between its own parts (a row, the arrows) does not.
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) onFocusEntry(null)
    }}
  >
    <div className="flex items-baseline gap-2 px-3 pt-3">
      <h2 className="text-[0.7rem] font-medium tracking-[0.05em] text-muted-foreground uppercase">{title}</h2>
      {!waiting && <span className="ml-auto text-xs text-muted-foreground tabular-nums">{count}</span>}
    </div>

    {waiting
      // The list has not answered: it is not an empty list, and it is not «no live» either.
      ? waitingBox('Cargando la lista del live', 'Buscando la lista del live…')
      : <>
        {products.length === 0
          ? <p className="mx-3 mt-2 border border-dashed border-border p-3 text-xs text-pretty text-muted-foreground">
            {live ? LIVE_LANE_EMPTY : PREPARED_LANE_EMPTY}
          </p>
          : <ul aria-label={LIVE_LIST} className="mt-2 flex min-h-0 flex-1 flex-col gap-0.5 overflow-auto px-1.5">
            {products.map((product, index) => <li
              key={product.productId}
              data-slot="lineup-entry"
              tabIndex={0}
              // The entry is a tab stop so the arrows can act on what the keyboard is on, and its ring
              // is the primitives' own — semantic tokens, no second focus language.
              className="flex items-center gap-2 rounded-lg px-2 py-1.5 outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
              onFocus={() => onFocusEntry(product.productId)}
            >
              <span className="w-4 text-xs text-muted-foreground tabular-nums">{index + 1}</span>
              <span className="min-w-0 flex-1 truncate text-sm">{product.name}</span>
              {/* The entry's own way out of the list: taking a product out is about this entry, so it
                  does not start by marking its row in the table and reaching for the bar. */}
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={`Quitar ${product.name} de la lista`}
                disabled={busy}
                onClick={() => onRemoveEntry(product.productId)}
              >
                {pending?.key === 'remove' && pending.productId === product.productId
                  ? <Spinner className="size-3.5" aria-label="Quitando el producto de la lista" />
                  : <XIcon aria-hidden="true" />}
              </Button>
            </li>)}
          </ul>}
        <div className="mt-auto flex flex-col gap-1.5 px-3 pt-3 pb-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              variant="outline"
              size="icon-sm"
              aria-label="Subir en la lista"
              aria-describedby={upDescription}
              disabled={busy || sharedReason !== null || upReason !== null}
              onClick={() => { if (target !== null) onMove(target.productId, 'up') }}
            >
              {moving === 'up'
                ? <Spinner className="size-3.5" aria-label="Subiendo el producto" />
                : <ArrowUpIcon aria-hidden="true" />}
            </Button>
            <Button
              variant="outline"
              size="icon-sm"
              aria-label="Bajar en la lista"
              aria-describedby={downDescription}
              disabled={busy || sharedReason !== null || downReason !== null}
              onClick={() => { if (target !== null) onMove(target.productId, 'down') }}
            >
              {moving === 'down'
                ? <Spinner className="size-3.5" aria-label="Bajando el producto" />
                : <ArrowDownIcon aria-hidden="true" />}
            </Button>
            <span id={REORDER_HINT_ID} className="text-xs text-pretty text-muted-foreground">{REORDER_HINT}</span>
            {/* «Vaciar la lista» is the rail's own way out, and it sits at the far end of the arrows so it
                reads as an action of the rail instead of a line of text. «Limpiar» is the table's
                selection: different words for different things, both on screen at once. Emptying needs no
                confirmation — the catalogue keeps every product and the list comes back with «Sumar». */}
            <Button
              variant="default"
              size="sm"
              className="ml-auto"
              aria-describedby={empty ? CLEAR_LIST_REASON_ID : undefined}
              disabled={busy || empty}
              onClick={onClearList}
              data-icon={clearing ? 'inline-start' : undefined}
            >
              {clearing && <Spinner data-icon="inline-start" />}
              {CLEAR_LIST}
            </Button>
          </div>
          {sharedReason !== null && <p id={REORDER_REASON_ID} className="text-xs text-pretty text-muted-foreground">{sharedReason}</p>}
          {sharedReason === null && upReason !== null && <p id={REORDER_UP_REASON_ID} className="text-xs text-pretty text-muted-foreground">{upReason}</p>}
          {sharedReason === null && downReason !== null && <p id={REORDER_DOWN_REASON_ID} className="text-xs text-pretty text-muted-foreground">{downReason}</p>}
          {empty && <p id={CLEAR_LIST_REASON_ID} className="text-xs text-pretty text-muted-foreground">{CLEAR_LIST_EMPTY}</p>}
          <p className="text-xs text-pretty text-muted-foreground">{live ? LIVE_NOTE : PREPARED_NOTE}</p>
          <p className="text-xs text-pretty text-muted-foreground">{live ? LIVE_OFFER_NOTE : NO_LIVE_OFFER}</p>
        </div>
      </>}
  </section>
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