import { useState, type FormEvent } from 'react'
import { useMutation, useQuery } from 'convex/react'
import { PlusIcon } from 'lucide-react'
import { cn } from 'cn'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from '@/components/ui/input-group'
import { Spinner } from '@/components/ui/spinner'
import { Sidebar, useNarrowWorkspace } from './panel'
import { shopFunctions } from './lib/shop-api'
import {
  catalogueFunctions,
  formatQuantity,
  pesosText,
  priceMinorFromPesos,
  priceText,
  productFailure,
  productFunctions,
  productMessage,
  productState,
  productStateLabel,
  quantityFromText,
  quantityText,
  type CatalogueProductView,
  type ProductInput,
  type ProductState,
} from './lib/product-api'

// P2 (issue #75), T3: the catalogue's own screen, in the direction the human chose
// (`design/productos-catalogo/03-lista-y-detalle.html`): the shop's products on the left, the chosen
// one's editable detail on the right. It is the place where the catalogue is administered — create,
// edit, archive, restore. Offering is **not** here (L7): what is on offer is decided in the live panel,
// so this screen reads the state and never changes it.
//
// Everything it renders comes from `products:catalogue`, which returns the shop's products including
// the archived ones; `undefined` is a wait and never an empty catalogue. The money is the product's
// own currency, which the backend resolved from the shop when the row was created, so the screen
// states it and never offers to change it.

// The copy S2/S3 fix, kept as constants so the screen, its tests and the README name one sentence.
const EMPTY_CATALOGUE = 'Tu catálogo está vacío. Los productos viven en tu tienda y no dependen de TikTok Shop.'
const EMPTY_CATALOGUE_ACTION = 'Crear el primer producto'
const ONLY_ARCHIVED = 'No tenés productos vigentes. Cambiá a «Archivados» y restaurá uno para volver a tenerlo en el catálogo.'
const NO_SELECTION = 'Elegí un producto de la lista, o creá uno nuevo.'
const NO_ARCHIVED = 'No hay productos archivados.'
// S4/L7: the screen never implies it decides the offer, and a new product is emphatically not on it.
const NEW_PRODUCT_NOTE = 'Un producto nuevo entra al catálogo y no se ofrece: eso se decide en el panel del live.'
const OFFER_NOTE = 'Ofrecer o dejar de ofrecer se decide en el panel del live. Acá se edita el producto.'
const ARCHIVED_NOTE = 'Un producto archivado se conserva en tu catálogo y no se puede editar. Restauralo para volver a tenerlo vigente: vuelve sin ofrecerse.'

// The failure titles, one per transition, so a refusal says which write it was about.
const SAVE_FAILURE = 'No pudimos guardar el producto'
const ARCHIVE_FAILURE = 'No pudimos archivar el producto'
const RESTORE_FAILURE = 'No pudimos restaurar el producto'

// L9: the master list has two views, never both at once. The archived rows used to sit behind a
// disclosure inside the catalogue; a list that says it is the catalogue cannot carry what was removed
// from it, so each product lives in the view it belongs to and the count says which one is being read.
type CatalogueView = 'catalogue' | 'archived'
const CATALOGUE_VIEW = 'En catálogo'
const ARCHIVED_VIEW = 'Archivados'
const VIEW_SWITCH_LABEL = 'Qué productos ver'
const LIST_LABEL = 'Productos de tu tienda'
const ARCHIVED_LIST_LABEL = 'Productos archivados'
const LIST_PANE_LABEL = 'Productos de la tienda'

// Ids the screen needs to point at: the title names the page, the detail's heading names the region,
// and `aria-controls` connects a row with the pane it opens.
const DETAIL_ID = 'catalogue-detail'
const DETAIL_TITLE_ID = 'catalogue-detail-title'
const NAME_ID = 'producto-nombre'
const DESCRIPTION_ID = 'producto-descripcion'
const PRICE_ID = 'producto-precio'
const QUANTITY_ID = 'producto-cantidad'

// The badge each state reads as. They say the state and nothing else: none of them is a control, and
// the offer's badge is the only one the screen can see but cannot change.
const STATE_BADGE: Record<ProductState, 'default' | 'outline' | 'secondary'> = {
  offering: 'default',
  catalogued: 'outline',
  archived: 'secondary',
}

/**
 * The catalogue screen. It mounts the panel's own sidebar (so both shells navigate the same way) and
 * owns the master-detail pair, the three catalogue transitions and the refusal they can answer with.
 */
export function CatalogueScreen({ onOpenPanel, onOpenStore }: {
  onOpenPanel: () => void
  onOpenStore: () => void
}) {
  const products = useQuery(catalogueFunctions.catalogue)
  // The shop's money, read for a product that does not exist yet: after creation the currency is the
  // product's own and the shop is never asked again (S5).
  const shop = useQuery(shopFunctions.current)
  const create = useMutation(productFunctions.create)
  const update = useMutation(productFunctions.update)
  const archive = useMutation(catalogueFunctions.archive)
  const restore = useMutation(catalogueFunctions.restore)

  // The shell's width belongs to the screen that draws it, the way the panel's does.
  const [collapsed, setCollapsed] = useState(false)
  const narrow = useNarrowWorkspace()
  // Which product the detail is about. `null` is "the operator has not chosen": the first vigente
  // product opens, which is what makes the screen useful on its first paint instead of a list with an
  // empty pane next to it.
  const [chosenId, setChosenId] = useState<string | null>(null)
  // The detail may also be the empty form of a product that does not exist yet.
  const [creating, setCreating] = useState(false)
  // S3/L9: the archived products are in the same screen, in their own view. The catalogue opens by
  // default, because the living catalogue is what the operator works on.
  const [view, setView] = useState<CatalogueView>('catalogue')
  // The refusal of the last write, with the transition it was about. A write that goes through clears
  // it, and a refusal keeps every field the operator filled (the form is not remounted).
  const [failure, setFailure] = useState<{ title: string; message: string } | null>(null)
  const [pending, setPending] = useState<'save' | 'archive' | 'restore' | null>(null)
  const busy = pending !== null

  const currentProducts = (products ?? []).filter(product => product.archivedAt === null)
  const archivedProducts = (products ?? []).filter(product => product.archivedAt !== null)
  // What the open view lists, and therefore what the header counts.
  const listed = view === 'archived' ? archivedProducts : currentProducts
  // The detail belongs to the list on screen: a row that is not in the open view cannot be the one it
  // shows. Switching views keeps the last choice if it is still listed and otherwise opens the first
  // row of the view, which is what makes each view useful on its first paint.
  const chosen = creating
    ? null
    : listed.find(product => product.productId === chosenId) ?? listed[0] ?? null
  // L9: «5 en catálogo», not the size of the whole table: the count says what is being listed.
  const countText = view === 'archived'
    ? (archivedProducts.length === 1 ? '1 archivado' : `${archivedProducts.length} archivados`)
    : `${currentProducts.length} en catálogo`

  /**
   * Runs one transition and turns its refusal into the sentence the operator reads. It answers the
   * stored row on success and `null` on a refusal, which is the only thing the caller needs: a refusal
   * leaves the input and the catalogue exactly as they were (S7).
   */
  async function attempt<T>(kind: 'save' | 'archive' | 'restore', title: string, run: () => Promise<T>): Promise<T | null> {
    setPending(kind)
    // A new attempt supersedes the last refusal: the sentence is about the write in flight, never about
    // one the operator already moved on from.
    setFailure(null)
    try {
      return await run()
    } catch (cause) {
      setFailure({ title, message: productFailure(cause) })
      return null
    } finally {
      setPending(null)
    }
  }

  function startCreate() {
    setFailure(null)
    // A product that does not exist yet belongs to the catalogue, so the form opens over that view.
    setView('catalogue')
    setCreating(true)
  }

  function choose(productId: string) {
    setFailure(null)
    setCreating(false)
    setChosenId(productId)
  }

  async function save(input: ProductInput) {
    if (creating) {
      const created = await attempt('save', SAVE_FAILURE, () => create(input))
      // Only a create that went through leaves the empty form: a refusal keeps every field. The
      // created product lands in the catalogue view, which is where the operator looks for it.
      if (created !== null) {
        setCreating(false)
        setView('catalogue')
        setChosenId(created.productId)
      }
      return
    }
    if (chosen === null) return
    await attempt('save', SAVE_FAILURE, () => update({ productId: chosen.productId, ...input }))
  }

  async function archiveChosen() {
    if (chosen === null) return
    const archived = await attempt('archive', ARCHIVE_FAILURE, () => archive({ productId: chosen.productId }))
    // Archiving takes the row out of the living catalogue: the archived view opens so the product the
    // operator just archived does not disappear from the screen that archived it.
    if (archived !== null) setView('archived')
  }

  async function restoreChosen() {
    if (chosen === null) return
    const restored = await attempt('restore', RESTORE_FAILURE, () => restore({ productId: chosen.productId }))
    // Restoring is not offering: the row comes back into the catalogue — the view switches with it,
    // because a restored product that stayed in the archived list would look like it was not back —
    // and stays out of the offer.
    if (restored !== null) {
      setView('catalogue')
      setChosenId(restored.productId)
    }
  }

  const detailTitle = creating ? 'Nuevo producto' : chosen?.name ?? 'Ningún producto elegido'

  return <div className={cn(
    'grid bg-background text-foreground',
    collapsed ? 'grid-cols-[3.5rem_1fr]' : 'grid-cols-[13.75rem_1fr]',
    // The catalogue is a page, not a viewport-sized pane: the document scrolls it, which is the same
    // thing the panel does once it stacks.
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
      {/* The refusal of the last write sits above both panes: the sentence says whether asking again
          is safe, and the list and the form are still there to look at. */}
      {failure !== null && <div className="px-4 pt-4">
        <Alert variant="destructive">
          <AlertTitle>{failure.title}</AlertTitle>
          <AlertDescription>{failure.message}</AlertDescription>
        </Alert>
      </div>}

      {/* The artboard's tradeoff, stated instead of hidden: this direction costs width, so below the
          panel's stacking breakpoint the two panes become one column, list first, and the document
          scrolls. The list keeps a bounded height there so the detail stays within reach. */}
      <div
        data-slot="catalogue-panes"
        className={cn('grid items-start gap-x-6 gap-y-4 px-4 pt-4 pb-5', narrow ? 'grid-cols-1' : 'grid-cols-[22rem_minmax(0,1fr)]')}
      >
        <section aria-label={LIST_PANE_LABEL} className="flex min-w-0 flex-col gap-2">
          {/* L9: the master list's header is two rows — the title with the count of what is listed,
              then the view switch and «Nuevo producto» as the primary action. */}
          <div className="flex items-baseline gap-2">
            <h1 id="catalogue-title" className="text-base font-medium text-foreground">Productos</h1>
            {products !== undefined && <span className="ml-auto text-xs text-muted-foreground tabular-nums">{countText}</span>}
          </div>
          <div className="flex flex-wrap items-center gap-1.5 border-b border-border pb-2">
            {/* A small exclusive option set, drawn with the primitive the project already uses for
                one (the shop wizard's chips): two `Button`s, the chosen one `default` and the other
                `outline`, with `aria-pressed` saying which view is on. No hand-made control. */}
            <div role="group" aria-label={VIEW_SWITCH_LABEL} className="flex items-center gap-1">
              <Button
                size="sm"
                variant={view === 'catalogue' ? 'default' : 'outline'}
                aria-pressed={view === 'catalogue'}
                onClick={() => setView('catalogue')}
              >
                {CATALOGUE_VIEW}
              </Button>
              <Button
                size="sm"
                variant={view === 'archived' ? 'default' : 'outline'}
                aria-pressed={view === 'archived'}
                onClick={() => setView('archived')}
              >
                {ARCHIVED_VIEW}
              </Button>
            </div>
            {/* The form is already open when it is open; its own actions close it. A second «Nuevo
                producto» next to it would ask for what is on screen twice. */}
            <Button size="sm" className="ml-auto" disabled={creating} onClick={startCreate}>
              <PlusIcon aria-hidden="true" />
              Nuevo producto
            </Button>
          </div>

          <div className={cn('flex min-w-0 flex-col gap-2', narrow && 'max-h-[min(45svh,22rem)] overflow-y-auto pr-1')}>
            {products === undefined
              // S1: the query has not answered. This is not an empty catalogue, so no row and no
              // empty-catalogue invitation is drawn; the pane beside this one carries the wait.
              ? null
              : view === 'archived'
                // S3: the archived rows live in their own view, which is what makes restoring one
                // possible at all and keeps them out of the list that says it is the catalogue.
                ? (archivedProducts.length > 0
                  ? <ul aria-label={ARCHIVED_LIST_LABEL} className="flex flex-col border-t border-border">
                    {archivedProducts.map(product => <ProductRow
                      key={product.productId}
                      product={product}
                      chosen={product.productId === chosen?.productId}
                      onChoose={choose}
                    />)}
                  </ul>
                  : <p className="border border-dashed border-border p-3 text-xs text-pretty text-muted-foreground">{NO_ARCHIVED}</p>)
                : (currentProducts.length > 0
                  ? <ul aria-label={LIST_LABEL} className="flex flex-col border-t border-border">
                    {currentProducts.map(product => <ProductRow
                      key={product.productId}
                      product={product}
                      chosen={product.productId === chosen?.productId}
                      onChoose={choose}
                    />)}
                  </ul>
                  : (archivedProducts.length > 0
                    // A catalogue whose products are all archived is not empty: what is missing is a
                    // restore, and inviting the operator to create the first product would be false.
                    ? <p className="border border-dashed border-border p-3 text-xs text-pretty text-muted-foreground">{ONLY_ARCHIVED}</p>
                    : <div className="flex flex-col items-start gap-2 border border-dashed border-border p-3">
                      <p className="text-xs text-pretty text-muted-foreground">{EMPTY_CATALOGUE}</p>
                      {!creating && <Button size="sm" onClick={startCreate}>{EMPTY_CATALOGUE_ACTION}</Button>}
                    </div>))}
          </div>
        </section>

        {products === undefined
          // The wait is not a fact about the shop, and it is not the detail of any product either.
          // One status for the whole screen: it sits where the detail would be and says so.
          ? <div className="flex items-center justify-center gap-2 py-16 text-xs text-muted-foreground">
            <Spinner className="size-3.5" aria-label="Cargando tu catálogo" />
            <p>Buscando tu catálogo…</p>
          </div>
          : <section id={DETAIL_ID} aria-labelledby={DETAIL_TITLE_ID} className="flex min-w-0 flex-col gap-3">
            <div className="flex items-start gap-2">
              <div className="min-w-0">
                <h2 id={DETAIL_TITLE_ID} className="text-base leading-snug font-medium break-words">{detailTitle}</h2>
                {chosen !== null && <p className="text-xs text-muted-foreground tabular-nums">
                  {priceText(chosen.priceMinor, chosen.currency)}{' · '}{formatQuantity(chosen.quantity)}
                </p>}
              </div>
              {/* L8: the state is information. It sits beside the name as a label, and the screen
                  offers nothing to change it. */}
              {chosen !== null && <div className="ml-auto shrink-0">
                <Badge variant={STATE_BADGE[productState(chosen)]}>{productStateLabel(productState(chosen))}</Badge>
              </div>}
            </div>

            {chosen === null && !creating
              ? <p className="border border-dashed border-border p-4 text-xs text-pretty text-muted-foreground">{NO_SELECTION}</p>
              : <ProductDetailForm
                // A new form per product: opening another product must not inherit the text of the
                // previous one, which is what a stable key would do.
                key={creating ? 'nuevo' : chosen?.productId}
                initial={chosen}
                // S5: an existing product states the currency it was recorded in; a new one inherits
                // the shop's, because that is where the backend resolves it.
                currency={chosen?.currency ?? shop?.currency ?? null}
                archived={chosen !== null && chosen.archivedAt !== null}
                pending={pending}
                busy={busy}
                onSubmit={input => { void save(input) }}
                onArchive={() => { void archiveChosen() }}
                onRestore={() => { void restoreChosen() }}
              />}
          </section>}
      </div>
    </main>
  </div>
}

/**
 * One row of the master list: the name, the price as the operator reads it and the state (S2, S5). It
 * is a native button — the same choice the sidebar's items make — so the list is one tab stop per
 * product, `Enter`/`Space` select, focus is visible and choosing a row never moves the focus into the
 * form it opens. `aria-current` is what says which product the detail is about.
 */
function ProductRow({ product, chosen, onChoose }: {
  product: CatalogueProductView
  chosen: boolean
  onChoose: (productId: string) => void
}) {
  const state = productState(product)
  return <li className="border-b border-border last:border-b-0">
    <button
      type="button"
      aria-current={chosen ? 'true' : undefined}
      aria-controls={DETAIL_ID}
      onClick={() => onChoose(product.productId)}
      className={cn(
        'grid w-full grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-2 px-2 py-2 text-left transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/50',
        chosen ? 'bg-accent text-accent-foreground' : 'hover:bg-muted',
      )}
    >
      <span className="min-w-0 truncate text-[0.8125rem] font-medium">{product.name}</span>
      <span className="shrink-0 text-[0.8125rem] tabular-nums">{priceText(product.priceMinor, product.currency)}</span>
      <span className={cn('col-span-2 text-xs tabular-nums', chosen ? 'text-accent-foreground' : 'text-muted-foreground')}>
        {productStateLabel(state)}{' · '}{formatQuantity(product.quantity)}
      </span>
    </button>
  </li>
}

/**
 * The editable detail of the chosen product, and the empty form of one that does not exist yet. It
 * sends the backend's own shape — name, description, the price as integer minor units and the whole
 * count of units on hand — and the backend stays the authority on every rule. The price and the
 * count are read for the wire here, so text that is not an amount of pesos or a whole count is refused
 * before it travels as `NaN`; the sentence is the backend's code, not a second wording of the rule.
 *
 * An archived product is drawn read-only: the backend refuses to edit it (`product-archived`), so the
 * screen does not offer a save it knows will be refused — it offers the transition that exists.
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
    // Both fields are checked before either sentence is painted, so a form with two problems tells the
    // operator about both instead of fixing one to discover the other.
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
        {/* S5: the money is stated where the amount is read, as a suffix inside the field, instead of a
            section of its own. It is text, not a control and not a disabled one pretending to be. */}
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

    <p className="text-xs text-pretty text-muted-foreground">
      {archived ? ARCHIVED_NOTE : initial === null ? NEW_PRODUCT_NOTE : OFFER_NOTE}
    </p>
  </form>
}