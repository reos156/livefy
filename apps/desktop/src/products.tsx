import { useState, type FormEvent } from 'react'
import { useMutation, useQuery } from 'convex/react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { Column } from './column'
import {
  PRODUCT_CURRENCIES,
  formatPrice,
  pesosText,
  priceMinorFromPesos,
  productFailure,
  productFunctions,
  productMessage,
  type ProductInput,
  type ProductView,
} from './lib/product-api'

// P1 (issue #74), T4: the Productos column of the panel. Direction 02 of `design/productos-columna`:
// the product on offer is a ficha — the object this column is about — and the rest of the catalogue is
// a support list under it. The offer changes from a radio group, so a catalogue too long to drag
// through still changes (S2). Dragging a row onto the ficha is the artboard's accelerator and is not
// implemented: the radio is the path today, and an accelerator would be added on top of it, never
// instead of it.
//
// Everything the column renders comes from `products:list`: no row, no count and no offer is invented
// here, and `undefined` is a waiting state rather than an empty catalogue (S1, S5).

// The copy S5 fixes, kept as constants so the column, the tests and the acceptance matrix name the
// same sentence.
const NO_OFFER_TITLE = 'Nada se está ofreciendo'
const NO_OFFER_HINT = 'Un live sin producto activo no avisa a los leads de ningún cambio.'
const NO_OFFER_ACTION = 'Crear el primer producto'
const EMPTY_CATALOGUE = 'Tu catálogo está vacío. Los productos viven en tu tienda y no dependen de TikTok Shop.'

// The offer group. Every radio of the column shares this name, which is what makes the browser treat
// them as one group: one tab stop, arrow keys inside it, and one selection (S2).
const OFFER_GROUP = 'producto-activo'
// Ids the column needs to point at: the support list's heading names the list, and the form's fields
// carry the labels the operator reads.
const OTHERS_ID = 'column-products-others'
const NAME_ID = 'product-name'
const DESCRIPTION_ID = 'product-description'
const PRICE_ID = 'product-price'
const CURRENCY_ID = 'product-currency'
const CURRENCY_HINT_ID = 'product-currency-hint'

/**
 * The Productos column: the ficha of what is on offer, the rest of the catalogue below it, and the
 * inline form where a product is created or edited. The panel draws the column itself (`Column`), so
 * this file only owns the column's content and the three transitions behind it.
 */
export function ProductsColumn() {
  const products = useQuery(productFunctions.list)
  const create = useMutation(productFunctions.create)
  const update = useMutation(productFunctions.update)
  const activate = useMutation(productFunctions.activate)
  const deactivate = useMutation(productFunctions.deactivate)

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
    // Choosing the radio that is already checked is not a write nobody asked for.
    if (product.active) return
    await attempt('offer', () => activate({ productId: product.productId }))
  }

  async function stopOffering(product: ProductView) {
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
      disabled={editing !== null}
      onClick={() => {
        setFailure(null)
        setEditing({ product: null })
      }}
    >
      Crear
    </Button>}
  >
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
          saving={pending === 'save'}
          onAttempt={() => setFailure(null)}
          onSubmit={input => { void save(input) }}
          onCancel={() => {
            setEditing(null)
            setFailure(null)
          }}
        />}

        {/* S2: one group for the whole column. The ficha carries the checked radio and every support
            row carries its own, so the offer changes from the keyboard as well as from the pointer. */}
        <fieldset className="m-0 flex min-h-0 min-w-0 flex-col gap-2.5 border-0 p-0">
          <legend className="sr-only">Producto activo</legend>
          {active === null
            ? <EmptyOffer onCreate={() => {
              setFailure(null)
              setEditing({ product: null })
            }} />
            : <ActiveProduct
              product={active}
              busy={busy}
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
 * it carries the checked radio of the offer group.
 */
function ActiveProduct({ product, busy, onChoose, onStop, onEdit }: {
  product: ProductView
  busy: boolean
  onChoose: (product: ProductView) => void
  onStop: (product: ProductView) => void
  onEdit: (product: ProductView) => void
}) {
  return <Card role="group" aria-label="Producto que se está ofreciendo" size="sm" className="gap-2 px-3">
    <div className="flex items-center gap-2">
      <Badge className="h-5 px-2 text-[0.6875rem]">En vivo</Badge>
      <label className="ml-auto flex cursor-pointer items-center gap-1.5 text-[0.6875rem] font-medium">
        <input
          type="radio"
          name={OFFER_GROUP}
          value={product.productId}
          checked
          onChange={() => onChoose(product)}
          className="size-3.5 shrink-0 accent-foreground"
        />
        <span>Activo</span>
      </label>
    </div>
    <h3 className="text-base leading-snug font-medium break-words">{product.name}</h3>
    <p className="text-xl font-medium tabular-nums">{formatPrice(product.priceMinor, product.currency)}</p>
    {/* The detail is optional in the catalogue, so an empty one is not a line with nothing in it. */}
    {product.description.length > 0 && <p className="text-xs text-pretty break-words text-muted-foreground">{product.description}</p>}
    <div className="flex flex-wrap gap-1.5 pt-0.5">
      <Button variant="outline" size="sm" disabled={busy} onClick={() => onStop(product)}>Dejar de ofrecer</Button>
      <Button variant="ghost" size="sm" disabled={busy} onClick={() => onEdit(product)}>Editar</Button>
    </div>
  </Card>
}

/** One product that is not on offer: its radio, its name and its price (S4). */
function ProductRow({ product, onChoose }: { product: ProductView; onChoose: (product: ProductView) => void }) {
  return <li className="border-b border-border last:border-b-0">
    {/* Native radio: the group's tab stop, the arrow navigation and the pressed state are the browser's,
        and the label makes the whole row the target without taking the control out of the keyboard. */}
    <label className="flex cursor-pointer items-center gap-2 py-2 hover:bg-muted">
      <input
        type="radio"
        name={OFFER_GROUP}
        value={product.productId}
        checked={false}
        onChange={() => onChoose(product)}
        className="size-3.5 shrink-0 accent-foreground"
      />
      <span className="min-w-0 flex-1 truncate text-[0.8125rem]">{product.name}</span>
      <span className="shrink-0 text-[0.8125rem] tabular-nums">{formatPrice(product.priceMinor, product.currency)}</span>
    </label>
  </li>
}

/** The place of the ficha when nothing is offered: what it costs, and the way to fix it (S5). */
function EmptyOffer({ onCreate }: { onCreate: () => void }) {
  return <section aria-label="Sin producto activo" className="flex flex-col items-center gap-2 border border-dashed border-border p-4 text-center">
    <p className="text-xs font-medium text-foreground">{NO_OFFER_TITLE}</p>
    <p className="max-w-[34ch] text-xs text-pretty text-muted-foreground">{NO_OFFER_HINT}</p>
    <Button size="sm" onClick={onCreate}>{NO_OFFER_ACTION}</Button>
  </section>
}

/**
 * The inline form of the column: creating a product, or editing the one the ficha shows. It sends the
 * backend's own shape — the name as typed, the description as typed and the price as integer minor
 * units — and the backend stays the authority on every rule (S7). The price is the one value the form
 * must read for the wire, so text that is not an amount of pesos is refused here instead of travelling
 * as `NaN`; the sentence is the backend's code, not a second wording of the same rule.
 */
function ProductForm({ initial, saving, onAttempt, onSubmit, onCancel }: {
  initial: ProductView | null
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
  // The closed list has one code today, and an edit keeps the product's own.
  const currency = initial?.currency ?? PRODUCT_CURRENCIES[0]

  function submit(event: FormEvent) {
    event.preventDefault()
    if (saving) return
    onAttempt()
    const priceMinor = priceMinorFromPesos(price)
    if (priceMinor === null) {
      setPriceProblem(productMessage('product-price-invalid'))
      return
    }
    setPriceProblem(null)
    onSubmit({ name, description, priceMinor, currency })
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
        <Input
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
        <FieldDescription>En pesos, sin decimales. Se guarda en unidades menores.</FieldDescription>
        <FieldError>{priceProblem}</FieldError>
      </Field>
      <Field>
        <FieldLabel htmlFor={CURRENCY_ID}>Moneda</FieldLabel>
        {/* Stated, not chosen: the catalogue's closed list has one code, so a select would be a control
            with a single answer. A second currency turns this into a choice. */}
        <Input id={CURRENCY_ID} value={currency} readOnly aria-describedby={CURRENCY_HINT_ID} />
        <FieldDescription id={CURRENCY_HINT_ID}>La tienda vende en pesos colombianos; por ahora es la única moneda del catálogo.</FieldDescription>
      </Field>
    </FieldGroup>
    <div className="flex flex-wrap gap-1.5">
      {/* The project's pending idiom: Button + Spinner + disabled, and no `isPending` prop. */}
      <Button type="submit" size="sm" disabled={saving} data-icon={saving ? 'inline-start' : undefined}>
        {saving && <Spinner data-icon="inline-start" />}
        {saving ? 'Guardando…' : 'Guardar producto'}
      </Button>
      <Button type="button" size="sm" variant="ghost" onClick={onCancel}>Cancelar</Button>
    </div>
  </form>
}