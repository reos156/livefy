import { useState, type FormEvent } from 'react'
import { useMutation, useQuery } from 'convex/react'
import { cn } from 'cn'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from '@/components/ui/input-group'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { Column } from './column'
// S6 (issue #75): the column reads the live the panel already owns instead of keeping a second idea of
// what a live is. The import is a type only, so nothing of `live.tsx` is loaded by this module.
import type { LiveControl } from './live'
import {
  priceText,
  formatQuantity,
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
// the product on offer is a ficha — the object this column is about — and the rest of the catalogue is
// a support list under it. The offer changes from a radio group, so a catalogue too long to drag
// through still changes (S2). Dragging a row onto the ficha is the artboard's accelerator and is not
// implemented: the radio is the path today, and an accelerator would be added on top of it, never
// instead of it.
//
// Everything the column renders comes from `products:list`: no row, no count and no offer is invented
// here, and `undefined` is a waiting state rather than an empty catalogue (S1, S5). The one datum it
// reads elsewhere is the shop's currency (S11), which the form states as data and never edits.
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

// S9.3 (L13), the human's words: «mientras no haya un live no puede haber un producto ofreciendose».
// The offer obeys the same reading the create gate obeys, and an offer control the backend would
// refuse is disabled with its reason as text in the column — never a tooltip, because a disabled
// control cannot be focused. The sentence also says what the ficha is showing meanwhile.
const OFFER_GATE_ID = 'product-offer-gate'
const OFFER_GATE = 'Ofrecer se activa cuando hay un live conectado y leyendo. Sin un live, ningún producto se está ofreciendo.'

// The offer group. Every radio of the column shares this name, which is what makes the browser treat
// them as one group: one tab stop, arrow keys inside it, and one selection (S2).
const OFFER_GROUP = 'producto-activo'
// Ids the column needs to point at: the support list's heading names the list, and the form's fields
// carry the labels the operator reads.
const OTHERS_ID = 'column-products-others'
const NAME_ID = 'product-name'
const DESCRIPTION_ID = 'product-description'
const PRICE_ID = 'product-price'
const QUANTITY_ID = 'product-quantity'

/**
 * The Productos column: the ficha of what is on offer, the rest of the catalogue below it, and the
 * inline form where a product is created or edited. The panel draws the column itself (`Column`), so
 * this file only owns the column's content and the three transitions behind it.
 */
export function ProductsColumn({ live, onOpenProducts }: {
  // The live the panel mounted, not a copy of its state: the column asks it what the transmission is
  // doing whenever it repaints.
  live: LiveControl
  // The way to the catalogue, handed down by the panel exactly as the sidebar receives it. The column
  // knows no route, so the router stays at the edge that mounts the panel.
  onOpenProducts?: () => void
}) {
  const products = useQuery(productFunctions.list)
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

  // The open form: creating when the product is `null`, editing that product otherwise. `null` is the
  // catalogue with no form, which is the column's resting state.
  const [editing, setEditing] = useState<{ product: ProductView | null } | null>(null)
  // The sentence the last refused write is told with. A write that went through clears it.
  const [failure, setFailure] = useState<string | null>(null)
  // The write in flight. The form's save and the ficha's two actions share the state because they all
  // end by repainting the same catalogue.
  const [pending, setPending] = useState<'save' | 'offer' | null>(null)

  /**
   * Runs one transition and turns its refusal into the sentence the operator reads. It answers
   * whether the write went through, which is the only thing the caller needs: a refusal leaves the
   * input and the catalogue exactly as they were (S7).
   */
  async function attempt(kind: 'save' | 'offer', run: () => Promise<unknown>): Promise<boolean> {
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
    if (editing === null) return
    const target = editing.product
    const done = await attempt('save', () => target === null
      ? create(input)
      : update({ productId: target.productId, ...input }))
    // Only a save that went through closes the form: a refusal keeps every field the operator filled.
    if (done) setEditing(null)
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

  const active = products?.find(product => product.active) ?? null
  // Everything that is not the ficha is a row, chosen by identity and not by the flag: a list that
  // ever claimed two offers still shows every product instead of dropping one silently.
  const others = products === undefined || active === null
    ? (products ?? [])
    : products.filter(product => product.productId !== active.productId)
  const busy = pending !== null

  return <Column
    id="column-products"
    title="Productos"
    aside={<Button
      variant="outline"
      size="sm"
      // The form is already in the column when it is open; its own «Cancelar» closes it. A second
      // «Crear» next to an open create form would be two ways to ask for what is on screen.
      disabled={editing !== null || !reading}
      aria-describedby={reading ? undefined : CREATE_GATE_ID}
      onClick={() => {
        setFailure(null)
        setEditing({ product: null })
      }}
    >
      Crear
    </Button>}
  >
    {/* S6: the reason the quick create is inert, as the first row of the column so it reads directly
        under the control it explains, wherever the catalogue's own state has got to. */}
    {!reading && <CreateGate onOpenProducts={onOpenProducts} />}

    {products === undefined
      // S1: the query has not answered. This is not an empty catalogue, so nothing below is drawn —
      // the Spinner announces the wait and no row is invented while it lasts.
      ? <div className="flex min-h-40 flex-1 items-center justify-center gap-2 text-xs text-muted-foreground">
        <Spinner className="size-3.5" aria-label="Cargando tu catálogo" />
        <p>Buscando tu catálogo…</p>
      </div>
      : <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto pr-1">
        {/* The refusal of the last write. It states the code's sentence — which says whether asking
            again is safe — and it sits above whatever the operator was doing, so the form's fields and
            the catalogue are still there to look at. */}
        {failure !== null && <Alert variant="destructive">
          <AlertTitle>{editing === null ? 'No pudimos cambiar la oferta' : 'No pudimos guardar el producto'}</AlertTitle>
          <AlertDescription>{failure}</AlertDescription>
        </Alert>}

        {editing !== null && <ProductForm
          // A new form per target: opening «Editar» on another product must not inherit the previous
          // product's text, which is what a stable key would do.
          key={editing.product?.productId ?? 'nuevo'}
          initial={editing.product}
          // A shop that has not answered yet leaves the datum out instead of inventing a code; an
          // edit falls back to the code the product already stored, which the backend rewrote from
          // the shop on the last write (S11).
          currency={shop?.currency ?? editing.product?.currency ?? null}
          saving={pending === 'save'}
          onAttempt={() => setFailure(null)}
          onSubmit={input => { void save(input) }}
          onCancel={() => {
            setEditing(null)
            setFailure(null)
          }}
        />}

        {/* S9.3 (L13): what the offer would need, stated once in the column so the ficha's radio, its
            «Dejar de ofrecer» and every radio of the list can point at it. It appears only when there
            is an offer to explain. */}
        {!reading && products.length > 0 && <p id={OFFER_GATE_ID} className="text-xs text-pretty text-muted-foreground">{OFFER_GATE}</p>}

        {/* S2: one group for the whole column. The ficha carries the checked radio and every support
            row carries its own, so the offer changes from the keyboard as well as from the pointer. */}
        <fieldset className="m-0 flex min-h-0 min-w-0 flex-col gap-2.5 border-0 p-0">
          <legend className="sr-only">Producto activo</legend>
          {active === null
            ? <EmptyOffer
              catalogueEmpty={products.length === 0}
              formOpen={editing !== null}
              // The ficha's invitation is the same quick create, so it obeys the same rule: blocked, and
              // pointing at the sentence the header's control points at.
              canCreate={reading}
              onCreate={() => {
                setFailure(null)
                setEditing({ product: null })
              }}
            />
            : <ActiveProduct
              product={active}
              busy={busy}
              reading={reading}
              onChoose={product => { void choose(product) }}
              onStop={product => { void stopOffering(product) }}
              onEdit={product => {
                setFailure(null)
                setEditing({ product })
              }}
            />}

          <div className="flex items-baseline justify-between gap-2">
            <h3 id={OTHERS_ID} className="text-xs text-muted-foreground">Otros productos</h3>
            <span className="text-xs text-muted-foreground tabular-nums">{others.length}</span>
          </div>

          {others.length > 0
            ? <ul aria-labelledby={OTHERS_ID} className="flex flex-col border-t border-border">
              {others.map(product => <ProductRow
                key={product.productId}
                product={product}
                reading={reading}
                onChoose={row => { void choose(row) }}
              />)}
            </ul>
            // An empty catalogue and a catalogue with a single product are different facts: only the
            // first one gets the sentence that says where products live (S5).
            : products.length === 0 && <p className="text-xs text-pretty text-muted-foreground">{EMPTY_CATALOGUE}</p>}
        </fieldset>
      </div>}
  </Column>
}

/**
 * The product on offer: name, price, detail, the «En vivo» mark and its two actions (S3). It is a Card
 * because it is the object the column is about — the one thing here that is not a row in a list — and
 * it carries the checked radio of the offer group. S9.3: it is also the one that says when there is no
 * offer, so an active row with no live reads as «En catálogo» and its two offer controls are inert.
 */
function ActiveProduct({ product, busy, reading, onChoose, onStop, onEdit }: {
  product: ProductView
  busy: boolean
  // Whether a live is connected and reading: the offer exists only then, and so does its mark.
  reading: boolean
  onChoose: (product: ProductView) => void
  onStop: (product: ProductView) => void
  onEdit: (product: ProductView) => void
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
      {/* S9.3: the offer controls stay on screen and say why they are inert. «Editar» is not one of
          them: a product is edited in the catalogue with or without a live. */}
      <Button
        variant="outline"
        size="sm"
        disabled={busy || !reading}
        aria-describedby={reading ? undefined : OFFER_GATE_ID}
        onClick={() => onStop(product)}
      >Dejar de ofrecer</Button>
      <Button variant="ghost" size="sm" disabled={busy} onClick={() => onEdit(product)}>Editar</Button>
    </div>
  </Card>
}

/** One product that is not on offer: its radio, its name and its price (S4). */
function ProductRow({ product, reading, onChoose }: {
  product: ProductView
  reading: boolean
  onChoose: (product: ProductView) => void
}) {
  return <li className="border-b border-border last:border-b-0">
    {/* Native radio: the group's tab stop, the arrow navigation and the pressed state are the browser's,
        and the label makes the whole row the target without taking the control out of the keyboard.
        S9.3: without a live reading the row's radio is disabled and points at the sentence that says
        why — the offer cannot start outside a live. */}
    <label className={cn('flex items-center gap-2 py-2', reading ? 'cursor-pointer hover:bg-muted' : 'cursor-not-allowed')}>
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
  </li>
}

/** The place of the ficha when nothing is offered: what it costs, and the way to fix it (S5, S13). */
function EmptyOffer({ catalogueEmpty, formOpen, canCreate, onCreate }: {
  catalogueEmpty: boolean
  formOpen: boolean
  // Whether a live is connected and reading (S6). Outside one the invitation stays on screen, disabled,
  // because disappearing would hide the step the operator is looking for instead of explaining it.
  canCreate: boolean
  onCreate: () => void
}) {
  return <section aria-label="Sin producto activo" className="flex flex-col items-center gap-2 border border-dashed border-border p-4 text-center">
    <p className="text-xs font-medium text-foreground">{NO_OFFER_TITLE}</p>
    <p className="max-w-[34ch] text-xs text-pretty text-muted-foreground">{NO_OFFER_HINT}</p>
    {/* S13: creating is the answer only when there is nothing to choose and the form is closed — the
        form is what the action opens, so offering it next to an open form asks the same thing twice.
        With products in the catalogue the missing step is choosing one, and the action would lie. */}
    {catalogueEmpty
      ? !formOpen && <Button
        size="sm"
        disabled={!canCreate}
        aria-describedby={canCreate ? undefined : CREATE_GATE_ID}
        onClick={onCreate}
      >{NO_OFFER_ACTION}</Button>
      : <p className="max-w-[34ch] text-xs text-pretty text-muted-foreground">{NO_OFFER_CHOOSE}</p>}
  </section>
}

/**
 * Why the column's quick create is inert (S6): the sentence and the way to the place products are
 * administered. It points nowhere by itself — the callback is the same one the sidebar receives, so the
 * panel keeps being the only surface that knows a route — and the action is only drawn when there is one,
 * because a button that does nothing is worse than the sentence alone.
 */
function CreateGate({ onOpenProducts }: { onOpenProducts?: () => void }) {
  return <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-1 text-xs text-pretty text-muted-foreground">
    {/* The described text is the sentence alone: the way out is a control beside it, not part of what the
        disabled button reads as its description. */}
    <p id={CREATE_GATE_ID}>{CREATE_GATE}</p>
    {onOpenProducts !== undefined && <Button variant="link" size="xs" onClick={onOpenProducts}>{CREATE_GATE_ACTION}</Button>}
  </div>
}

/**
 * The inline form of the column: creating a product, or editing the one the ficha shows. It sends the
 * backend's own shape — the name as typed, the description as typed, the price as integer minor units
 * and the whole count of units on hand — and the backend stays the authority on every rule (S7, S12).
 * The price and the quantity are the two values the form must read for the wire, so text that is not an
 * amount of pesos or a whole count is refused here instead of travelling as `NaN`; the sentence is the
 * backend's code, not a second wording of the same rule. The currency is not on the wire at all (S11).
 */
function ProductForm({ initial, currency, saving, onAttempt, onSubmit, onCancel }: {
  initial: ProductView | null
  // The shop's code (S11), or `null` while the shop has not answered. It is stated, never edited.
  currency: string | null
  saving: boolean
  // Tells the column a new attempt started, so the refusal it is showing is not left next to a field
  // error about the attempt that replaced it.
  onAttempt: () => void
  onSubmit: (input: ProductInput) => void
  onCancel: () => void
}) {
  const [name, setName] = useState(initial?.name ?? '')
  const [description, setDescription] = useState(initial?.description ?? '')
  const [price, setPrice] = useState(initial === null ? '' : pesosText(initial.priceMinor))
  const [priceProblem, setPriceProblem] = useState<string | null>(null)
  // S12: a new product starts with no count typed, so the operator declares one instead of inheriting
  // a zero nobody chose; an edit starts from the stored count.
  const [quantity, setQuantity] = useState(initial === null ? '' : quantityText(initial.quantity))
  const [quantityProblem, setQuantityProblem] = useState<string | null>(null)

  function submit(event: FormEvent) {
    event.preventDefault()
    if (saving) return
    onAttempt()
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
    aria-label={initial === null ? 'Nuevo producto' : 'Editar producto'}
    className="flex flex-col gap-2.5 border-b border-border pb-2.5"
  >
    <FieldGroup className="gap-2.5">
      <Field>
        <FieldLabel htmlFor={NAME_ID}>Nombre</FieldLabel>
        <Input
          id={NAME_ID}
          value={name}
          autoComplete="off"
          onChange={event => setName(event.target.value)}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor={DESCRIPTION_ID}>Descripción</FieldLabel>
        <Input
          id={DESCRIPTION_ID}
          value={description}
          autoComplete="off"
          onChange={event => setDescription(event.target.value)}
        />
      </Field>
      <Field data-invalid={priceProblem !== null ? true : undefined}>
        <FieldLabel htmlFor={PRICE_ID}>Precio</FieldLabel>
        {/* S11: the money is stated where the amount is read, as a suffix inside the field, instead of
            a section of its own. It is text, not a control and not a disabled one pretending to be. */}
        <InputGroup>
          <InputGroupInput
            id={PRICE_ID}
            value={price}
            inputMode="decimal"
            autoComplete="off"
            placeholder="89.900"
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
        <FieldDescription>En pesos, sin decimales. Se guarda en unidades menores.</FieldDescription>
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
    <div className="flex flex-wrap gap-1.5">
      {/* The project's pending idiom: Button + Spinner + disabled, and no `isPending` prop. */}
      <Button type="submit" size="sm" disabled={saving} data-icon={saving ? 'inline-start' : undefined}>
        {saving && <Spinner data-icon="inline-start" />}
        {saving ? 'Guardando…' : 'Guardar'}
      </Button>
      <Button type="button" size="sm" variant="ghost" onClick={onCancel}>Cancelar</Button>
    </div>
  </form>
}