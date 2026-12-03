import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { useMutation, useQuery } from 'convex/react'
import { ChevronUpIcon, PencilIcon } from 'lucide-react'
import { cn } from 'cn'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from '@/components/ui/input-group'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Column } from './column'
// S6 (issue #75): the column reads the live the panel already owns instead of keeping a second idea of
// what a live is. The import is a type only, so nothing of `live.tsx` is loaded by this module.
import type { LiveControl } from './live'
import type { IngestState } from './lib/ingest-bridge'
import {
  priceText,
  formatQuantity,
  lineupFunctions,
  pesosText,
  priceMinorFromPesos,
  productFailure,
  productFunctions,
  productMessage,
  productStateLabel,
  quantityFromText,
  quantityText,
  type ProductInput,
  type ProductView,
} from './lib/product-api'
import { shopFunctions } from './lib/shop-api'

// P1 (issue #74), T4: the Productos column of the panel. Direction 02 of `design/productos-columna`:
// the product on offer is a ficha — the object this column is about — and the rest of the list is a
// support list under it. The offer changes from a radio group, so a list too long to drag through
// still changes (S2). Dragging a row onto the ficha is the artboard's accelerator and is not
// implemented: the radio is the path today, and an accelerator would be added on top of it, never
// instead of it.
//
// P3 (issue #76), L3 — the human's words: «no todo el catalogo deberia mostrarse en el live sino desde
// el catalogo poder mover a una lista de productos para el live» and «quiero que cambiemos el boton de
// editar porque solo se puede editar desde el catalogo». So what the column paints comes from
// `lineup:current` (S2): the products of *this* live's list, in the list's own order, and nothing of
// the catalogue. With no live the list is empty and the column says so instead of falling back to the
// catalogue, which is what keeps the list from being decorative. Every row, count and offer below
// comes from that query, and `undefined` is a waiting state rather than an empty list (S1).
//
// The catalogue is still read, for one fact only: whether there is anything to build the list from.
// «No hay catálogo» and «no hay nada en la lista» are different sentences with different next steps
// (S5, S13), and the second one must not invite the operator to create a product the catalogue may
// already have plenty of.
//
// S3: editing belongs to the board, so the ficha keeps the way there — the same `onOpenProducts`
// callback the create gate already receives — instead of a form of its own.
//
// S6 (issue #75): the quick create is part of the live, not of the panel. The column asks the live
// control the panel mounted whether a transmission is connected and reading, and outside one the
// control is disabled with its reason and the way to the catalogue beside it.

// The copy S5 fixes, kept as constants so the column, the tests and the acceptance matrix name the
// same sentence.
const NO_OFFER_TITLE = 'Nada se está ofreciendo'
const NO_OFFER_HINT = 'Un live sin producto activo no avisa a los leads de ningún cambio.'
const NO_OFFER_ACTION = 'Crear el primer producto'
// S13: with products in the catalogue, what is missing is choosing one. The empty catalogue's
// invitation would be false here, so the ficha names the step that actually exists.
const NO_OFFER_CHOOSE = 'Elegí uno de la lista de abajo para volver a ofrecerlo: no hace falta crear otro producto.'
const EMPTY_CATALOGUE = 'Tu catálogo está vacío. Los productos viven en tu tienda y no dependen de TikTok Shop.'

// S6 (issue #75), the human's words: «dejar el crear productos de aqui … que solamente se active cuando
// se este en un live». L3 fixed what a live is — «sólo transmisión conectada y leyendo» — and that
// outside one the control is «deshabilitado con la explicación». The sentence is text in the column,
// not a tooltip: a disabled control cannot be focused to read one.
const CREATE_GATE_ID = 'product-create-gate'
const CREATE_GATE = 'Los productos se administran en el catálogo. Crear desde acá se activa cuando hay un live conectado y leyendo.'
const CREATE_GATE_ACTION = 'Ir al catálogo'

// P3 (issue #76), L3 — S2 and S3. With no list there is nothing to offer, and what builds it is the
// catalogue: the sentence says the step, and the action is the callback the create gate already
// receives, so the column still knows no route. It is deliberately not the create invitation: the
// catalogue may already have every product this live needs.
const EMPTY_LINEUP = 'La lista de este live está vacía: sumá productos desde el catálogo.'

// S1/S3 (T2.6): during a live the panel does not navigate, and the two doors the column still draws
// toward the catalogue obey the same rule as the rail. The reason is text in the column, not a tooltip:
// the door is disabled, so it cannot be focused to read one.
const NAVIGATION_GATE_ID = 'product-navigation-gate'
const NAVIGATION_GATE = 'Durante el live no se sale del panel: detené la lectura para ir al catálogo.'

// S9.3 (L13), the human's words: «mientras no haya un live no puede haber un producto ofreciendose».
// The offer obeys the same reading the create gate obeys, and an offer control the backend would
// refuse is disabled with its reason as text in the column — never a tooltip, because a disabled
// control cannot be focused. The sentence also says what the ficha is showing meanwhile.
const OFFER_GATE_ID = 'product-offer-gate'
const OFFER_GATE = 'Ofrecer se activa cuando hay un live conectado y leyendo. Sin un live, ningún producto se está ofreciendo.'

// The offer group. Every radio of the column shares this name, which is what makes the browser treat
// them as one group: one tab stop, arrow keys inside it, and one selection (S2).
const OFFER_GROUP = 'producto-activo'
// The support list's heading names the list it heads.
const OTHERS_ID = 'column-products-others'

/**
 * S1: what counts as a live in progress — every ingest state that is not one of the four resting ones
 * (`lib/ingest-bridge.ts`). The rail, the panel's command to leave it, and the column's two doors to the
 * catalogue all read this one predicate, so the whole surface obeys one definition of «during a live»
 * instead of three readings of it.
 *
 * It is deliberately wider than `reading` below: `reading` means «the socket is delivering» and gates
 * what the live enables — creating, offering — while `connecting`, `reconnecting` and `paused` are a
 * live too, and walking away from one is what closed it before (S3).
 */
export function liveInProgress(state: IngestState): boolean {
  return state !== 'idle' && state !== 'ended' && state !== 'failed' && state !== 'unsupported'
}

/**
 * The Productos column: the ficha of what is on offer, the rest of the live's list below it, and the
 * inline form where a product is created. The panel draws the column itself (`Column`), so this file
 * only owns the column's content and the transitions behind it.
 */
export function ProductsColumn({ live, onOpenProducts }: {
  // The live the panel mounted, not a copy of its state: the column asks it what the transmission is
  // doing whenever it repaints.
  live: LiveControl
  // The way to the catalogue, handed down by the panel exactly as the sidebar receives it. The column
  // knows no route, so the router stays at the edge that mounts the panel. It serves the create gate,
  // the empty list and the ficha's way to edit — one callback, not three mechanisms.
  onOpenProducts?: () => void
}) {
  // S2 (L3): the column paints the live's list, in the list's own order. Nothing of the catalogue is
  // drawn from this query's sibling below.
  const lineup = useQuery(lineupFunctions.current)
  // Read for one fact only (S5, S13): whether the catalogue is empty. It decides between «Crear el
  // primer producto» and «armá la lista en el catálogo», and no product of it is painted.
  const catalogue = useQuery(productFunctions.list)
  // S11: the catalogue's money belongs to the shop, so the form states it and never edits it.
  const shop = useQuery(shopFunctions.current)
  const create = useMutation(productFunctions.create)
  const update = useMutation(productFunctions.update)
  const activate = useMutation(productFunctions.activate)
  const deactivate = useMutation(productFunctions.deactivate)

  // S6: `live.ingest.status.state` is the reading's own state as the main process reports it — it turns
  // `reading` when the socket is open and frames are arriving — so it is the field that means
  // «connected and reading». A surface that is merely mounted (`live.status`) is prepared, not reading,
  // and a reading still `connecting`, `reconnecting` or `paused` is not one either.
  // S9.3: it is one signal for the whole transmission, so the quick create and the offer read the same
  // fact instead of two ideas of what a live is.
  const reading = live.ingest.status.state === 'reading'
  // S1/S3: the wider reading — a live the operator must not walk away from. It locks the two doors to
  // the catalogue, so the route does not change and nothing stops a reading in progress.
  const liveRunning = liveInProgress(live.ingest.status.state)

  // The open form. It creates, and it is the column's resting state when closed.
  const [formOpen, setFormOpen] = useState(false)
  // S2 (L7): the row whose fields are unfolded — «se despliegue hacia abajo del producto los campos a
  // editar y cuando le de guardar se retraiga». One at a time: two open editors would be two answers to
  // the same question, so the create form and a row take turns.
  const [editingId, setEditingId] = useState<string | null>(null)
  // The trigger of each row, so folding a block puts the keyboard back on the control that opened it
  // (S2: «sin perder foco»). The map is filled by the triggers themselves and never read as state.
  const triggers = useRef(new Map<string, HTMLButtonElement>())
  // The sentence the last refused write is told with. A write that went through clears it.
  const [failure, setFailure] = useState<string | null>(null)
  // The write in flight. Creating, saving a row and the ficha's offer share the state because they all
  // end by repainting the same list; the two saves are still told apart, so each form spins its own
  // control instead of one form's wait painting the other's button.
  const [pending, setPending] = useState<'save' | 'rowSave' | 'offer' | null>(null)

  /**
   * Runs one transition and turns its refusal into the sentence the operator reads. It answers
   * whether the write went through, which is the only thing the caller needs: a refusal leaves the
   * input and the list exactly as they were (S7).
   */
  async function attempt(kind: 'save' | 'rowSave' | 'offer', run: () => Promise<unknown>): Promise<boolean> {
    setPending(kind)
    // A new attempt supersedes the last refusal: the sentence above the form is about the write that
    // just failed, never about one the operator already moved on from.
    setFailure(null)
    try {
      await run()
      return true
    } catch (cause) {
      setFailure(productFailure(cause))
      return false
    } finally {
      setPending(null)
    }
  }

  async function save(input: ProductInput) {
    // S5: the backend sums a product created during a live to that live's list, and the column reads
    // the list again because it is the query it subscribes to — no cached copy to refresh here.
    const done = await attempt('save', () => create(input))
    // Only a save that went through closes the form: a refusal keeps every field the operator filled.
    if (done) setFormOpen(false)
  }

  /**
   * S2 (L7): a product that is not being offered is edited where it is — the fields unfold inside its
   * row and save folds them again. The write is the catalogue's own mutation (S6): one validation of
   * price, units and currency, one refusal sentence, one row in the database.
   */
  async function saveRow(product: ProductView, input: ProductInput) {
    const done = await attempt('rowSave', () => update({ productId: product.productId, ...input }))
    // A refusal keeps the block unfolded, with everything the operator typed; only a write that went
    // through folds it.
    if (done) closeRow(product.productId)
  }

  /**
   * Unfolds one row's fields. It does not fold the create form, and creating does not fold a row: two
   * editors on purpose, because the one that is not open is the one whose fields would be thrown away by
   * an unasked action. A row never opens a second row's block, which is what keeps the list readable.
   */
  function openRow(productId: string) {
    setFailure(null)
    setEditingId(productId)
  }

  /**
   * Folds the block and puts the focus back on the trigger of that row, whether the operator saved or
   * cancelled: the control that opened it is where they were, and the rows that moved are not in their
   * way. The trigger is not unmounted, so focusing it here survives the repaint that follows.
   */
  function closeRow(productId: string) {
    setEditingId(null)
    triggers.current.get(productId)?.focus()
  }

  async function choose(product: ProductView) {
    // S9.3: without a live reading nothing is offered, which is the same signal that disables the
    // radio. The guard is here as well as on the control so a radio reached some other way cannot ask
    // the backend for a refusal it already knows.
    if (!reading) return
    // Choosing the radio that is already checked is not a write nobody asked for.
    if (product.active) return
    await attempt('offer', () => activate({ productId: product.productId }))
  }

  async function stopOffering(product: ProductView) {
    // The other half of the same rule: an offer that cannot exist without a live is not ended from
    // here either, and «Dejar de ofrecer» carries the reason on screen.
    if (!reading) return
    await attempt('offer', () => deactivate({ productId: product.productId }))
  }

  const items = lineup?.items
  const active = items?.find(product => product.active) ?? null
  // Everything that is not the ficha is a row, chosen by identity and not by the flag: a list that
  // ever claimed two offers still shows every product instead of dropping one silently.
  const others = items === undefined || active === null
    ? (items ?? [])
    : items.filter(product => product.productId !== active.productId)
  const busy = pending !== null

  return <Column
    id="column-products"
    title="Productos"
    aside={<Button
      variant="outline"
      size="sm"
      // The form is already in the column when it is open; its own «Cancelar» closes it. A second
      // «Crear» next to an open create form would be two ways to ask for what is on screen.
      disabled={formOpen || !reading}
      aria-describedby={reading ? undefined : CREATE_GATE_ID}
      onClick={() => {
        setFailure(null)
        setFormOpen(true)
      }}
    >
      Crear
    </Button>}
  >
    {/* S6: the reason the quick create is inert. It keeps a sentence of its own except when the empty
        card already carries the same door (B1 correction, L15): with the list empty and a catalogue to
        go to, the card says the way and offers it, so printing both was one instruction twice. There
        the sentence stays in the DOM — screen-reader only — because the header's control points at it
        from `aria-describedby`. Every other state keeps the gate: with an empty catalogue the card
        invites creating, not visiting, and this link is the only way to the catalogue. */}
    {!reading && (active === null && (items?.length ?? 0) === 0 && (catalogue?.length ?? 0) > 0
      ? <p id={CREATE_GATE_ID} className="sr-only">{CREATE_GATE}</p>
      : <CreateGate blocked={liveRunning} onOpenProducts={onOpenProducts} />)}
    {/* S1/S3 (T2.6): the reason the two doors to the catalogue do not open during a live. It is one
        sentence in the column, not one per control, so both doors can point at it from wherever the
        empty list puts them. */}
    {liveRunning && <p id={NAVIGATION_GATE_ID} className="text-xs text-pretty text-muted-foreground">{NAVIGATION_GATE}</p>}

    {items === undefined || catalogue === undefined
      // S1: a query has not answered. This is not an empty list, so nothing below is drawn — the
      // Spinner announces the wait and no row is invented while it lasts. The catalogue is waited for
      // as well because the empty state cannot choose its sentence without it.
      ? <div className="flex min-h-40 flex-1 items-center justify-center gap-2 text-xs text-muted-foreground">
        <Spinner className="size-3.5" aria-label="Cargando la lista del live" />
        <p>Buscando la lista del live…</p>
      </div>
      : <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto pr-1">
        {/* The refusal of the last write. It states the code's sentence — which says whether asking
            again is safe — and it sits above whatever the operator was doing, so the form's fields and
            the list are still there to look at. */}
        {failure !== null && <Alert variant="destructive">
          <AlertTitle>{formOpen || editingId !== null ? 'No pudimos guardar el producto' : 'No pudimos cambiar la oferta'}</AlertTitle>
          <AlertDescription>{failure}</AlertDescription>
        </Alert>}

        {formOpen && <ProductForm
          label="Nuevo producto"
          idPrefix="producto"
          initial={null}
          // A shop that has not answered yet leaves the datum out instead of inventing a code (S11).
          currency={shop?.currency ?? null}
          saving={pending === 'save'}
          compact
          onAttempt={() => setFailure(null)}
          className="border-b border-border pb-2.5"
          onSubmit={input => { void save(input) }}
          footer={() => <div className="flex flex-wrap gap-1.5">
            {/* The project's pending idiom: Button + Spinner + disabled, and no `isPending` prop. */}
            <Button type="submit" size="sm" disabled={pending === 'save'} data-icon={pending === 'save' ? 'inline-start' : undefined}>
              {pending === 'save' && <Spinner data-icon="inline-start" />}
              {pending === 'save' ? 'Guardando…' : 'Guardar'}
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => {
              setFormOpen(false)
              setFailure(null)
            }}>Cancelar</Button>
          </div>}
        />}

        {/* S9.3 (L13): what the offer would need, stated once in the column so the ficha's radio, its
            «Dejar de ofrecer» and every radio of the list can point at it. It appears only when there
            is an offer to explain, which is to say only when the live's list has something in it. */}
        {!reading && items.length > 0 && <p id={OFFER_GATE_ID} className="text-xs text-pretty text-muted-foreground">{OFFER_GATE}</p>}

        {/* S2: one group for the whole column. The ficha carries the checked radio and every support
            row carries its own, so the offer changes from the keyboard as well as from the pointer. */}
        <fieldset className="m-0 flex min-h-0 min-w-0 flex-col gap-2.5 border-0 p-0">
          <legend className="sr-only">Producto activo</legend>
          {active === null
            ? <EmptyOffer
              catalogueEmpty={catalogue.length === 0}
              lineupEmpty={items.length === 0}
              formOpen={formOpen}
              // The ficha's invitation is the same quick create, so it obeys the same rule: blocked, and
              // pointing at the sentence the header's control points at.
              canCreate={reading}
              onCreate={() => {
                setFailure(null)
                setFormOpen(true)
              }}
              // S1/S3: the panel does not navigate during a live, and the empty list's door says so.
              blocked={liveRunning}
              onOpenProducts={onOpenProducts}
            />
            : <ActiveProduct
              product={active}
              busy={busy}
              reading={reading}
              onChoose={product => { void choose(product) }}
              onStop={product => { void stopOffering(product) }}
            />}

          {/* S2: the rest of the live's list, in its order. With an empty list there is no section to
              draw: the empty state above is already the whole story, and it says where the list is
              built. */}
          {items.length > 0 && <>
            <div className="flex items-baseline justify-between gap-2">
              <h3 id={OTHERS_ID} className="text-xs text-muted-foreground">Otros productos</h3>
              <span className="text-xs text-muted-foreground tabular-nums">{others.length}</span>
            </div>

            {others.length > 0 && <ul aria-labelledby={OTHERS_ID} className="flex flex-col border-t border-border">
              {others.map(product => <ProductRow
                key={product.productId}
                product={product}
                reading={reading}
                busy={busy}
                saving={pending === 'rowSave'}
                // A product keeps the currency it was created in (S11); the shop's is the fallback of a
                // product that arrived without one, never a choice the form offers.
                currency={product.currency ?? shop?.currency ?? null}
                editing={editingId === product.productId}
                triggerRef={element => {
                  if (element) triggers.current.set(product.productId, element)
                  else triggers.current.delete(product.productId)
                }}
                onChoose={row => { void choose(row) }}
                onToggle={row => editingId === row.productId ? closeRow(row.productId) : openRow(row.productId)}
                onSubmit={(row, input) => { void saveRow(row, input) }}
                onCancel={row => {
                  // Cancelling writes nothing, and it folds the block the way saving does: the operator
                  // is back on the trigger with the fields untouched.
                  setFailure(null)
                  closeRow(row.productId)
                }}
              />)}
            </ul>}
          </>}
        </fieldset>
      </div>}
  </Column>
}

/**
 * The product on offer: name, price, detail, the «En vivo» mark and its actions (S3). It is a Card
 * because it is the object the column is about — the one thing here that is not a row in a list — and
 * it carries the checked radio of the offer group. S9.3: it is also the one that says when there is no
 * offer, so an active row with no live reads as «En catálogo» and its offer control is inert.
 *
 * L3: it paints only the products of this live's list, so it is only here when the list has one. S2
 * (L7) took the last way to edit away from it: the product that is on the air has one action, the one
 * that takes it out of the air, and the products that are not on the air carry their own fields.
 */
function ActiveProduct({ product, busy, reading, onChoose, onStop }: {
  product: ProductView
  busy: boolean
  // Whether a live is connected and reading: the offer exists only then, and so does its mark.
  reading: boolean
  onChoose: (product: ProductView) => void
  onStop: (product: ProductView) => void
}) {
  return <Card role="group" aria-label="Producto que se está ofreciendo" size="sm" className="gap-2 px-3">
    <div className="flex items-center gap-2">
      {/* S9.3: «En vivo» is a fact about the transmission, not about the row, so without a live the
          card states the state the domain enforces — the product is in the catalogue — instead of
          painting an offer nobody is making. The same words the catalogue reads (S3). */}
      {reading
        ? <Badge className="h-5 px-2 text-[0.6875rem]">En vivo</Badge>
        : <Badge variant="outline" className="h-5 px-2 text-[0.6875rem]">{productStateLabel('catalogued')}</Badge>}
      <label className={cn('ml-auto flex items-center gap-1.5 text-[0.6875rem] font-medium', reading ? 'cursor-pointer' : 'cursor-not-allowed')}>
        <input
          type="radio"
          name={OFFER_GROUP}
          value={product.productId}
          checked={reading}
          disabled={!reading}
          aria-describedby={reading ? undefined : OFFER_GATE_ID}
          onChange={() => onChoose(product)}
          className="size-3.5 shrink-0 accent-foreground"
        />
        <span>Activo</span>
      </label>
    </div>
    <h3 className="text-base leading-snug font-medium break-words">{product.name}</h3>
    <p className="text-xl font-medium tabular-nums">{priceText(product.priceMinor, product.currency)}</p>
    {/* S12: the ficha says how many units are on hand, beside the price it is worth. */}
    <p className="text-xs text-muted-foreground tabular-nums">En stock: {formatQuantity(product.quantity)}</p>
    {/* The detail is optional in the catalogue, so an empty one is not a line with nothing in it. */}
    {product.description.length > 0 && <p className="text-xs text-pretty break-words text-muted-foreground">{product.description}</p>}
    <div className="flex flex-wrap gap-1.5 pt-0.5">
      {/* S9.3: the offer control stays on screen and says why it is inert. */}
      <Button
        variant="outline"
        size="sm"
        disabled={busy || !reading}
        aria-describedby={reading ? undefined : OFFER_GATE_ID}
        onClick={() => onStop(product)}
      >Dejar de ofrecer</Button>
    </div>
  </Card>
}

/**
 * One product that is not on offer: its radio, its name and its price (S4), and — new with S2 (L7) — the
 * trigger that unfolds its fields inside the same row.
 *
 * The trigger is a sibling of the label and not a child of it: a button inside a label activates the
 * label's control, so the pencil would also pick the product for the offer. It carries `aria-expanded`,
 * the id of the block it unfolds (`aria-controls`) and a name that says which product it is about; open,
 * it reads «Contraer la edición de …» and the glyph turns into the chevron the artboard draws.
 */
function ProductRow({ product, reading, busy, saving, currency, editing, triggerRef, onChoose, onToggle, onSubmit, onCancel }: {
  product: ProductView
  reading: boolean
  busy: boolean
  saving: boolean
  // The code the price is stated in, as a suffix inside the field (S11, S6).
  currency: string | null
  // Whether this row's fields are unfolded (S2).
  editing: boolean
  triggerRef: (element: HTMLButtonElement | null) => void
  onChoose: (product: ProductView) => void
  onToggle: (product: ProductView) => void
  onSubmit: (product: ProductView, input: ProductInput) => void
  onCancel: (product: ProductView) => void
}) {
  const editorId = `product-row-${product.productId}`

  return <li
    data-slot="product-row"
    data-editing={editing ? '' : undefined}
    // S2 (L7): the row that is being edited does not float over the list — an inner 2 px bar and the same
    // surface as the rows around it, so it reads as part of the list that grew, not as a card on top.
    className={cn('border-b border-border last:border-b-0', editing && 'px-2 shadow-[inset_2px_0_0_var(--foreground)]')}
  >
    <div className="flex items-center gap-2 py-2">
      {/* Native radio: the group's tab stop, the arrow navigation and the pressed state are the browser's,
          and the label makes the whole row the target without taking the control out of the keyboard.
          S9.3: without a live reading the row's radio is disabled and points at the sentence that says
          why — the offer cannot start outside a live. */}
      <label className={cn('flex min-w-0 flex-1 items-center gap-2', reading ? 'cursor-pointer hover:bg-muted' : 'cursor-not-allowed')}>
        <input
          type="radio"
          name={OFFER_GROUP}
          value={product.productId}
          checked={false}
          disabled={!reading}
          aria-describedby={reading ? undefined : OFFER_GATE_ID}
          onChange={() => onChoose(product)}
          className="size-3.5 shrink-0 accent-foreground"
        />
        <span className="min-w-0 flex-1 truncate text-[0.8125rem]">{product.name}</span>
        <span className="shrink-0 text-[0.8125rem] tabular-nums">{priceText(product.priceMinor, product.currency)}</span>
      </label>
      <Tooltip>
        <TooltipTrigger render={<Button
          ref={triggerRef}
          variant="ghost"
          size="icon-sm"
          aria-expanded={editing}
          aria-controls={editorId}
          aria-label={editing ? `Contraer la edición de ${product.name}` : `Editar ${product.name}`}
          disabled={busy}
          onClick={() => onToggle(product)}
          className={cn(editing && 'bg-muted text-foreground')}
        />}>
          {editing ? <ChevronUpIcon aria-hidden="true" /> : <PencilIcon aria-hidden="true" />}
        </TooltipTrigger>
        {/* The short verb the native `title` used to carry, in the registry's bubble. It repeats what
            the name already says, so nothing is wired as a description. */}
        <TooltipContent side="top" sideOffset={8}>{editing ? 'Contraer' : 'Editar'}</TooltipContent>
      </Tooltip>
    </div>

    {/* S2 (L7): the fields unfold below the name/price line, inside this row and at its width. Nothing
        covers the panel: the rows below move down and the column scrolls if it has to. */}
    {editing && <div
      id={editorId}
      data-slot="product-row-editor"
      className="mt-1.5 border-t border-border pt-2.5"
    >
      {/* S6: the catalogue's own form, so price, units and currency are validated once. The block
          unfolds where the operator asked, so the keyboard follows it into the first field (S2). */}
      <ProductForm
        label={`Editar ${product.name}`}
        idPrefix={`producto-fila-${product.productId}`}
        initial={product}
        currency={currency}
        saving={saving}
        compact
        focusName
        onSubmit={input => onSubmit(product, input)}
        footer={() => <div className="flex items-center justify-between gap-2 pt-0.5">
          <Button type="button" variant="ghost" size="sm" onClick={() => onCancel(product)}>Cancelar</Button>
          <Button type="submit" size="sm" disabled={saving} data-icon={saving ? 'inline-start' : undefined}>
            {saving && <Spinner data-icon="inline-start" />}
            {saving ? 'Guardando…' : 'Guardar cambios'}
          </Button>
        </div>}
      />
    </div>}
  </li>
}

/**
 * The place of the ficha when nothing is offered: what it costs, and the way to fix it (S5, S13). L3: it
 * is also where the empty list speaks, and the two emptinesses are different sentences — a catalogue
 * with nothing in it is a case for creating, a live with nothing in its list is a case for going to the
 * catalogue the operator already has.
 */
function EmptyOffer({ catalogueEmpty, lineupEmpty, formOpen, canCreate, blocked, onCreate, onOpenProducts }: {
  catalogueEmpty: boolean
  // Whether this live's list has nothing in it (S2). It is the fact that decides which sentence the
  // operator reads, and it is not the same fact as an empty catalogue.
  lineupEmpty: boolean
  formOpen: boolean
  // Whether a live is connected and reading (S6). Outside one the invitation stays on screen, disabled,
  // because disappearing would hide the step the operator is looking for instead of explaining it.
  canCreate: boolean
  // S1/S3 (T2.6): a live is in progress, so the panel does not navigate and this door says why.
  blocked: boolean
  onCreate: () => void
  // S3: the way to the catalogue, for the list that is still to be built.
  onOpenProducts?: () => void
}) {
  return <section aria-label="Sin producto activo" className="flex flex-col items-center gap-2 border border-dashed border-border p-4 text-center">
    <p className="text-xs font-medium text-foreground">{NO_OFFER_TITLE}</p>
    <p className="max-w-[34ch] text-xs text-pretty text-muted-foreground">{NO_OFFER_HINT}</p>
    {/* S2 (L3): an empty list is built from the catalogue, and that is the step — the way there is a
        control, not an instruction. It is told apart from the empty catalogue below, because inviting
        the operator to create a product they may already have would be the lie S13 refuses. */}
    {lineupEmpty
      ? catalogueEmpty
        // S5/S13: with no catalogue at all there is nothing to choose, so creating is the step that
        // exists. The form is what the action opens, so it is not offered next to the open form.
        ? <>
          <p className="max-w-[34ch] text-xs text-pretty text-muted-foreground">{EMPTY_CATALOGUE}</p>
          {!formOpen && <Button
            size="sm"
            disabled={!canCreate}
            aria-describedby={canCreate ? undefined : CREATE_GATE_ID}
            onClick={onCreate}
          >{NO_OFFER_ACTION}</Button>}
        </>
        // S2/S3: the catalogue has products and the live's list is empty, so the sentence names the
        // step and the control takes the operator there — except during a live, where leaving the panel
        // is what used to close it (S3): the door stays on screen, disabled, pointing at the reason.
        : <>
          <p className="max-w-[34ch] text-xs text-pretty text-muted-foreground">{EMPTY_LINEUP}</p>
          {/* B1 correction (L15): the step is a link, not a second button. The card is centred text with
              no other control, and a bordered button weighed more than the sentence it served. It wears
              the same name as the column's own door, so one place has one name. */}
          {onOpenProducts !== undefined && <Button
            variant="link"
            size="xs"
            disabled={blocked}
            aria-describedby={blocked ? NAVIGATION_GATE_ID : undefined}
            onClick={onOpenProducts}
          >{CREATE_GATE_ACTION}</Button>}
        </>
      // S13: the list has products and none is offered, so the missing step is choosing one of them.
      : <p className="max-w-[34ch] text-xs text-pretty text-muted-foreground">{NO_OFFER_CHOOSE}</p>}
  </section>
}

/**
 * Why the column's quick create is inert (S6): the sentence and the way to the place products are
 * administered. It points nowhere by itself — the callback is the same one the sidebar receives, so the
 * panel keeps being the only surface that knows a route — and the action is only drawn when there is one,
 * because a button that does nothing is worse than the sentence alone.
 *
 * S1/S3 (T2.6): during a live the panel does not navigate, so the door is inert and points at the
 * sentence that says why.
 */
function CreateGate({ blocked, onOpenProducts }: { blocked: boolean; onOpenProducts?: () => void }) {
  return <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-1 text-xs text-pretty text-muted-foreground">
    {/* The described text is the sentence alone: the way out is a control beside it, not part of what the
        disabled button reads as its description. */}
    <p id={CREATE_GATE_ID}>{CREATE_GATE}</p>
    {onOpenProducts !== undefined && <Button
      variant="link"
      size="xs"
      disabled={blocked}
      aria-describedby={blocked ? NAVIGATION_GATE_ID : undefined}
      onClick={onOpenProducts}
    >{CREATE_GATE_ACTION}</Button>}
  </div>
}

/**
 * The four fields of a product, and the reading of them for the wire — shared by the catalogue's detail
 * sheet and the column's row editor (S6, T2.5). Price, units and currency are validated once here and
 * once in `lib/product-api`: a second form would be a second wording of the same rule, and the two
 * screens would drift the first time one of them moved.
 *
 * It sends the backend's own shape — the name as typed, the description as typed, the price as integer
 * minor units and the whole count of units on hand — and the backend stays the authority on every rule
 * (S7, S12). Text that is not an amount of pesos or a whole count is refused here instead of travelling
 * as `NaN`; the sentence is the backend's code, not a second wording of it. The currency is not on the
 * wire at all (S11).
 *
 * The buttons are the caller's (`footer`): the sheet saves, discards and archives on a product, while the
 * row saves with «Guardar cambios» and folds, and each one names its own actions.
 *
 * It lives in this module because the catalogue screen already reads the column's pieces through the
 * panel, and this module reads none of theirs: one more file for the form would have to be threaded
 * through both to stay acyclic.
 */
export function ProductForm({ label, idPrefix, initial, currency, className, saving = false, readOnly = false, compact = false, focusName = false, onAttempt, onSubmit, footer }: {
  // The form's accessible name: the sheet names the product it edits, the row names the one it unfolds.
  label: string
  // The prefix of the field ids, so two forms on one screen never share one.
  idPrefix: string
  // The stored product the fields open on, or `null` for the empty form of one that does not exist yet.
  initial: ProductInput | null
  // The code the price is stated in (S11), or `null` while nothing has answered it.
  currency: string | null
  className?: string
  saving?: boolean
  // An archived product cannot be edited (`product-archived`), so its fields are drawn read-only and the
  // caller offers the transition that does exist.
  readOnly?: boolean
  // The row unfolding inside a list keeps the tighter stack the artboard draws; the sheet gives its
  // fields the room of a pane of its own.
  compact?: boolean
  // The block unfolded where the operator asked, so the keyboard follows it into the first field (T2.3).
  focusName?: boolean
  // Tells the caller a new attempt started, so a refusal it is showing is not left beside a field error
  // about the attempt that replaced it.
  onAttempt?: () => void
  onSubmit: (input: ProductInput) => void
  footer: (helpers: { reset: () => void }) => ReactNode
}) {
  const [name, setName] = useState(initial?.name ?? '')
  const [description, setDescription] = useState(initial?.description ?? '')
  const [price, setPrice] = useState(initial === null ? '' : pesosText(initial.priceMinor))
  const [priceProblem, setPriceProblem] = useState<string | null>(null)
  // A new product starts with no count typed, so the operator declares one instead of inheriting a zero
  // nobody chose; an edit starts from the stored count.
  const [quantity, setQuantity] = useState(initial === null ? '' : quantityText(initial.quantity))
  const [quantityProblem, setQuantityProblem] = useState<string | null>(null)
  const nameRef = useRef<HTMLInputElement | null>(null)
  // T2.3 (S2): a block that unfolds inside a row puts the keyboard in the first field, which is where the
  // operator asked to be — not on the trigger that just pushed half the column down.
  useEffect(() => {
    if (focusName) nameRef.current?.focus()
  }, [focusName])

  const nameId = `${idPrefix}-nombre`
  const descriptionId = `${idPrefix}-descripcion`
  const priceId = `${idPrefix}-precio`
  const quantityId = `${idPrefix}-cantidad`

  /** Puts every field back on the stored product, and the two refusals with it. */
  function reset() {
    setName(initial?.name ?? '')
    setDescription(initial?.description ?? '')
    setPrice(initial === null ? '' : pesosText(initial.priceMinor))
    setQuantity(initial === null ? '' : quantityText(initial.quantity))
    setPriceProblem(null)
    setQuantityProblem(null)
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    if (saving || readOnly) return
    onAttempt?.()
    const priceMinor = priceMinorFromPesos(price)
    const units = quantityFromText(quantity)
    // Both fields are checked before either sentence is painted, so a form with two problems tells
    // the operator about both instead of fixing one to discover the other.
    setPriceProblem(priceMinor === null ? productMessage('product-price-invalid') : null)
    setQuantityProblem(units === null ? productMessage('product-quantity-invalid') : null)
    if (priceMinor === null || units === null) return
    // No currency on the wire (S11): the shop is the only source of it.
    onSubmit({ name, description, priceMinor, quantity: units })
  }

  return <form
    onSubmit={submit}
    aria-label={label}
    className={cn('flex min-w-0 flex-col gap-3', className)}
  >
    <FieldGroup className={compact ? 'gap-2' : 'gap-3'}>
      <Field>
        <FieldLabel htmlFor={nameId}>Nombre</FieldLabel>
        <Input
          ref={nameRef}
          id={nameId}
          value={name}
          autoComplete="off"
          disabled={readOnly}
          onChange={event => setName(event.target.value)}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor={descriptionId}>Descripción</FieldLabel>
        <Input
          id={descriptionId}
          value={description}
          autoComplete="off"
          disabled={readOnly}
          onChange={event => setDescription(event.target.value)}
        />
      </Field>
      <Field data-invalid={priceProblem !== null ? true : undefined}>
        <FieldLabel htmlFor={priceId}>Precio</FieldLabel>
        {/* S11: the money is stated where the amount is read, as a suffix inside the field, instead of
            a section of its own. It is text, not a control and not a disabled one pretending to be. */}
        <InputGroup>
          <InputGroupInput
            id={priceId}
            value={price}
            inputMode="decimal"
            autoComplete="off"
            placeholder="89.900"
            disabled={readOnly}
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
        {/* S4: the help text the approved artboard fixes, in both places the form is drawn. */}
        <FieldDescription>En pesos, sin decimales. La moneda la define tu tienda.</FieldDescription>
        <FieldError>{priceProblem}</FieldError>
      </Field>
      <Field data-invalid={quantityProblem !== null ? true : undefined}>
        <FieldLabel htmlFor={quantityId}>Cantidad</FieldLabel>
        <Input
          id={quantityId}
          value={quantity}
          inputMode="numeric"
          autoComplete="off"
          placeholder="0"
          disabled={readOnly}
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
    {footer({ reset })}
  </form>
}
