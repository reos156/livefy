import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { CatalogueProductView } from './lib/product-api'
import { productMessage } from './lib/product-api'

// P2 (issue #75), T3: the catalogue screen. What is proven here is the screen's own promise — the
// waiting state before the query answers, the master list, the editable detail, the three states as
// readings, the archived view and its restore, the creation, the refusal that keeps what the
// operator typed, the keyboard and the narrow window. The visual result is the human's (S8).

const state = vi.hoisted(() => ({
  // What `products:catalogue` answers. `undefined` is the state before the query has answered, which
  // is a wait and never an empty catalogue.
  catalogue: undefined as unknown,
  // The shop's money, read for the price suffix of a product that does not exist yet.
  shop: { currency: 'COP' } as unknown,
  // Every write the screen makes, recorded the way the panel's suite records the column's: a test
  // proves the screen asked, not that a deployment ran it.
  creates: [] as Record<string, unknown>[],
  updates: [] as Record<string, unknown>[],
  archives: [] as string[],
  restores: [] as string[],
  // L7: offering is decided in the live panel. This screen may read the state and must never change
  // it, so any call recorded here is a failure.
  offers: [] as { call: string; productId: string }[],
  // The refusal the next write answers with, or `null` for a write that goes through.
  rejection: null as null | { on: 'create' | 'update' | 'archive' | 'restore'; code: string },
  // Holds a write open so the pending treatment can be read while it is in flight.
  hold: null as Promise<void> | null,
}))

vi.mock('convex/react', () => {
  // The renderer subscribes with real function references; the name inside one is the only stable
  // key a mock can read without importing the module under test.
  const referenced = (ref: object) => {
    const [symbol] = Object.getOwnPropertySymbols(ref)
    return (ref as Record<symbol, string>)[symbol]
  }
  const refused = (code: string) => Object.assign(new Error('rejected'), { data: { code } })
  const rows = () => (state.catalogue ?? []) as CatalogueProductView[]
  const byId = (productId: string) => rows().find(row => row.productId === productId) ?? null
  const patch = (productId: string, change: Partial<CatalogueProductView>) => {
    state.catalogue = rows().map(row => row.productId === productId ? { ...row, ...change } : row)
    return byId(productId)
  }
  return {
    useQuery: (ref: object) => {
      const name = referenced(ref)
      if (name === 'products:catalogue') return state.catalogue
      if (name === 'shops:current') return state.shop
      return undefined
    },
    useMutation: (ref: object) => async (args: Record<string, unknown>) => {
      const name = referenced(ref)
      const productId = String(args.productId ?? '')
      if (name === 'products:activate' || name === 'products:deactivate') {
        state.offers.push({ call: name, productId })
        return patch(productId, { active: name === 'products:activate' })
      }
      if (name === 'products:create') {
        state.creates.push(args)
        if (state.rejection?.on === 'create') throw refused(state.rejection.code)
        if (state.hold) await state.hold
        // P2, S4: a created product enters the catalogue and is not on offer.
        const created: CatalogueProductView = {
          productId: `p-${state.creates.length}`,
          name: String(args.name),
          description: String(args.description),
          priceMinor: Number(args.priceMinor),
          currency: 'COP',
          quantity: Number(args.quantity),
          active: false,
          archivedAt: null,
        }
        state.catalogue = [...rows(), created]
        return created
      }
      if (name === 'products:update') {
        state.updates.push(args)
        if (state.rejection?.on === 'update') throw refused(state.rejection.code)
        return patch(productId, {
          name: String(args.name),
          description: String(args.description),
          priceMinor: Number(args.priceMinor),
          quantity: Number(args.quantity),
        })
      }
      if (name === 'products:archive') {
        state.archives.push(productId)
        if (state.rejection?.on === 'archive') throw refused(state.rejection.code)
        return patch(productId, { active: false, archivedAt: 1_700_000_000_000 })
      }
      if (name === 'products:restore') {
        state.restores.push(productId)
        if (state.rejection?.on === 'restore') throw refused(state.rejection.code)
        return patch(productId, { active: false, archivedAt: null })
      }
      return null
    },
    useAction: () => async () => undefined,
  }
})

import { CatalogueScreen } from './catalogue'

// Intl groups the Colombian way with a non-breaking space; the assertions read it as an ordinary
// space so they fail on the number, not on the ICU version.
const plain = (value: string | null) => (value ?? '').replace(/\u00a0/g, ' ')

const at = 1_700_000_000_000

/** The catalogue a shop has once it uses the screen: one offer, one in the catalogue, one archived. */
function catalogue(): CatalogueProductView[] {
  return [
    {
      productId: 'p1',
      name: 'Faja moldeadora alta',
      description: 'Control suave, tallas S a XL',
      priceMinor: 8_990_000,
      currency: 'COP',
      quantity: 24,
      active: true,
      archivedAt: null,
    },
    { productId: 'p2', name: 'Vestido midi satinado', description: 'Negro y vino', priceMinor: 15_990_000, currency: 'COP', quantity: 6, active: false, archivedAt: null },
    { productId: 'p3', name: 'Blazer largo oversize', description: '', priceMinor: 18_990_000, currency: 'COP', quantity: 3, active: false, archivedAt: at },
  ]
}

afterEach(() => {
  cleanup()
  Object.assign(state, {
    catalogue: undefined,
    shop: { currency: 'COP' },
    creates: [],
    updates: [],
    archives: [],
    restores: [],
    offers: [],
    rejection: null,
    hold: null,
  })
  vi.unstubAllGlobals()
})

function renderScreen() {
  return render(<CatalogueScreen onOpenPanel={() => {}} onOpenStore={() => {}} />)
}

/** The list of products that are in the catalogue, which is the one the operator reads first. */
function currentList(): HTMLElement {
  return screen.getByRole('list', { name: 'Productos de tu tienda' })
}

function archivedList(): HTMLElement {
  return screen.getByRole('list', { name: 'Productos archivados' })
}

/** One row of the master list, found by the name it shows. */
function row(name: RegExp): HTMLButtonElement {
  return within(currentList()).getByRole('button', { name }) as HTMLButtonElement
}

/** The detail pane of the chosen product, found by the heading that names it. */
function detail(name: string): HTMLElement {
  return screen.getByRole('region', { name })
}

/** The list header's view switch: one button per view, `aria-pressed` says which one is on. */
function viewSwitch(): HTMLElement {
  return screen.getByRole('group', { name: 'Qué productos ver' })
}

/** Switches the master list to one of its two views, the way the operator does. */
function switchTo(view: 'En catálogo' | 'Archivados') {
  fireEvent.click(within(viewSwitch()).getByRole('button', { name: view }))
}

describe('catálogo — la espera y el catálogo vacío', () => {
  // S1: `undefined` is not empty. Nothing has answered yet, so nothing is invented.
  it('anuncia la espera mientras la consulta no responde', () => {
    state.catalogue = undefined
    renderScreen()

    expect(screen.getByRole('status').getAttribute('aria-label')).toBe('Cargando tu catálogo')
    expect(screen.getByText('Buscando tu catálogo…')).toBeTruthy()
    // Neither an empty catalogue nor a row: the wait is not a fact about the shop.
    expect(screen.queryByText(/Tu catálogo está vacío/)).toBeNull()
    expect(screen.queryByRole('list', { name: 'Productos de tu tienda' })).toBeNull()
  })

  it('dice que el catálogo está vacío y ofrece crear el primero', () => {
    state.catalogue = []
    renderScreen()

    expect(screen.getByText(/Tu catálogo está vacío/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Crear el primer producto' }))

    // The same detail form, in its empty state: the name is what a new product owes first.
    const form = detail('Nuevo producto')
    expect((within(form).getByLabelText('Nombre') as HTMLInputElement).value).toBe('')
    expect(state.creates).toEqual([])
  })

  // A catalogue whose products are all archived is not an empty catalogue: what is missing is a
  // restore, and saying "creá el primero" here would be false.
  it('no llama vacío a un catálogo que sólo tiene archivados', () => {
    state.catalogue = catalogue().map(product => ({ ...product, active: false, archivedAt: at }))
    renderScreen()

    expect(screen.queryByText(/Tu catálogo está vacío/)).toBeNull()
    expect(screen.getByText(/No tenés productos vigentes/)).toBeTruthy()
  })
})

describe('catálogo — la lista maestra', () => {
  // S2/S5: name, price with its currency code at the end, and the state of each product.
  it('muestra nombre, precio con su moneda y estado de cada producto', () => {
    state.catalogue = catalogue()
    renderScreen()

    const rows = within(currentList()).getAllByRole('listitem')
    expect(rows).toHaveLength(2)
    expect(plain(rows[0].textContent)).toContain('Faja moldeadora alta')
    expect(plain(rows[0].textContent)).toContain('$ 89.900 COP')
    expect(plain(rows[0].textContent)).toContain('Ofreciéndose')
    expect(plain(rows[1].textContent)).toContain('Vestido midi satinado')
    expect(plain(rows[1].textContent)).toContain('$ 159.900 COP')
    expect(plain(rows[1].textContent)).toContain('En catálogo')
    // S2: the quantity is visible in the list.
    expect(plain(rows[0].textContent)).toContain('24 unidades')
  })

  // L7/L8: the three states are read, never chosen. The only transitions here are the catalogue's
  // own — create, edit, archive, restore — so offering has no control and never reaches the backend.
  it('lee los tres estados y no ofrece ni deja de ofrecer', () => {
    state.catalogue = catalogue()
    renderScreen()

    fireEvent.click(row(/Vestido midi satinado/))
    const chosen = detail('Vestido midi satinado')
    expect(plain(within(chosen).getByText('En catálogo').textContent)).toBe('En catálogo')

    fireEvent.click(row(/Faja moldeadora alta/))
    const offered = detail('Faja moldeadora alta')
    expect(plain(within(offered).getByText('Ofreciéndose').textContent)).toBe('Ofreciéndose')

    // No control anywhere offers, stops offering or disables the catalogue without saying why.
    expect(screen.queryByRole('button', { name: /Ofrecer|Dejar de ofrecer|Activar|Desactivar/i })).toBeNull()
    expect(state.offers).toEqual([])
    expect(screen.queryByText(/No está a la venta/)).toBeNull()
  })
})

describe('catálogo — el detalle editable', () => {
  // S2/S5: editing is the main act, and it happens in the open — no dialog, no second screen.
  it('edita el producto elegido y guarda en unidades menores', async () => {
    state.catalogue = catalogue()
    renderScreen()

    fireEvent.click(row(/Vestido midi satinado/))
    const form = detail('Vestido midi satinado')
    expect((within(form).getByLabelText('Nombre') as HTMLInputElement).value).toBe('Vestido midi satinado')
    expect((within(form).getByLabelText('Descripción') as HTMLInputElement).value).toBe('Negro y vino')
    expect((within(form).getByLabelText('Cantidad') as HTMLInputElement).value).toBe('6')

    fireEvent.change(within(form).getByLabelText('Nombre'), { target: { value: 'Vestido midi' } })
    fireEvent.change(within(form).getByLabelText('Precio'), { target: { value: '149.900' } })
    fireEvent.change(within(form).getByLabelText('Cantidad'), { target: { value: '4' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Guardar' }))
    await act(async () => {})

    expect(state.updates).toEqual([{
      productId: 'p2',
      name: 'Vestido midi',
      description: 'Negro y vino',
      priceMinor: 14_990_000,
      quantity: 4,
    }])
    // The list repaints the stored row instead of the text that was typed.
    expect(plain(row(/^Vestido midi/).textContent)).toContain('$ 149.900 COP')
  })

  // S5: the money is stated where the amount is read — a suffix inside the field, not a control.
  it('muestra la moneda como sufijo dentro del campo de precio', () => {
    state.catalogue = catalogue()
    renderScreen()

    fireEvent.click(row(/Vestido midi satinado/))
    const form = detail('Vestido midi satinado')
    const group = form.querySelector('[data-slot="input-group"]') as HTMLElement
    expect(group).toBeTruthy()
    expect(plain(group.textContent)).toContain('COP')
    // It is a suffix of the price field, and there is no field or selector of its own.
    expect(group.querySelector('input')?.id).toBe((within(form).getByLabelText('Precio') as HTMLInputElement).id)
    expect(within(form).queryByRole('combobox')).toBeNull()
  })

  it('descarta los cambios y vuelve a lo guardado sin escribir nada', () => {
    state.catalogue = catalogue()
    renderScreen()

    fireEvent.click(row(/Vestido midi satinado/))
    const form = detail('Vestido midi satinado')
    fireEvent.change(within(form).getByLabelText('Nombre'), { target: { value: 'Otra cosa' } })
    fireEvent.change(within(form).getByLabelText('Cantidad'), { target: { value: '99' } })

    fireEvent.click(within(form).getByRole('button', { name: 'Descartar cambios' }))

    expect((within(form).getByLabelText('Nombre') as HTMLInputElement).value).toBe('Vestido midi satinado')
    expect((within(form).getByLabelText('Cantidad') as HTMLInputElement).value).toBe('6')
    expect(state.updates).toEqual([])
  })

  // S3/L9: archiving keeps the row. It leaves the catalogue and the archived view opens so the
  // product the operator just archived does not vanish without trace.
  it('archiva el producto elegido y lo deja en la vista de archivados', async () => {
    state.catalogue = catalogue()
    renderScreen()

    fireEvent.click(row(/Faja moldeadora alta/))
    fireEvent.click(within(detail('Faja moldeadora alta')).getByRole('button', { name: 'Archivar' }))
    await act(async () => {})

    expect(state.archives).toEqual(['p1'])
    // The row left the catalogue: the view of the catalogue is no longer the one on screen.
    expect(screen.queryByRole('list', { name: 'Productos de tu tienda' })).toBeNull()
    expect(within(viewSwitch()).getByRole('button', { name: 'Archivados' }).getAttribute('aria-pressed')).toBe('true')
    const archived = within(archivedList()).getByRole('button', { name: /Faja moldeadora alta/ })
    expect(plain(archived.textContent)).toContain('Archivado')
    // Restoring is the only way back, and it is the same screen.
    expect(within(detail('Faja moldeadora alta')).getByRole('button', { name: 'Restaurar' })).toBeTruthy()
  })
})

describe('catálogo — el conmutador de vistas', () => {
  // L9: the switch replaces the disclosure. One view lists the catalogue, the other the archived
  // products; the living list never carries what was removed from it, and neither does the reverse.
  it('muestra sólo los vigentes en una vista y sólo los archivados en la otra', () => {
    state.catalogue = catalogue()
    renderScreen()

    expect(within(currentList()).getAllByRole('listitem')).toHaveLength(2)
    // The archived product is not inline among the living catalogue.
    expect(screen.queryByText('Blazer largo oversize')).toBeNull()
    expect(screen.queryByRole('list', { name: 'Productos archivados' })).toBeNull()

    switchTo('Archivados')

    // La vista de archivados no convive con la lista vigente.
    expect(screen.queryByRole('list', { name: 'Productos de tu tienda' })).toBeNull()
    const archived = within(archivedList()).getAllByRole('listitem')
    expect(archived).toHaveLength(1)
    expect(plain(archived[0].textContent)).toContain('Blazer largo oversize')
    expect(screen.queryByText('Faja moldeadora alta')).toBeNull()

    switchTo('En catálogo')

    expect(within(currentList()).getAllByRole('listitem')).toHaveLength(2)
    expect(screen.queryByText('Blazer largo oversize')).toBeNull()
  })

  // L9: the count belongs to what is listed, not to the whole table.
  it('el conteo sigue a la vista que se está leyendo', () => {
    state.catalogue = [...catalogue(), {
      productId: 'p4',
      name: 'Botines de cuero',
      description: '',
      priceMinor: 21_990_000,
      currency: 'COP',
      quantity: 2,
      active: false,
      archivedAt: at,
    }]
    renderScreen()

    // Four products in the table, two in the catalogue being read.
    expect(screen.getByText('2 en catálogo')).toBeTruthy()

    switchTo('Archivados')

    expect(screen.getByText('2 archivados')).toBeTruthy()
    expect(screen.queryByText('2 en catálogo')).toBeNull()
  })

  it('dice que no hay archivados en su propia vista', () => {
    state.catalogue = catalogue().map(product => ({ ...product, archivedAt: null }))
    renderScreen()

    switchTo('Archivados')

    expect(screen.getByText('No hay productos archivados.')).toBeTruthy()
    expect(screen.queryByRole('list', { name: 'Productos archivados' })).toBeNull()
  })
})

describe('catálogo — los archivados', () => {
  // S3: the archived products are reachable in the same screen and restore without rewriting the row.
  it('restaura un archivado y lo devuelve a la vista del catálogo', async () => {
    state.catalogue = catalogue()
    renderScreen()

    switchTo('Archivados')
    const archived = within(archivedList()).getByRole('button', { name: /Blazer largo oversize/ })
    expect(plain(archived.textContent)).toContain('Archivado')
    expect(plain(archived.textContent)).toContain('$ 189.900 COP')

    fireEvent.click(archived)
    fireEvent.click(within(detail('Blazer largo oversize')).getByRole('button', { name: 'Restaurar' }))
    await act(async () => {})

    expect(state.restores).toEqual(['p3'])
    // Back in the catalogue, in its own view, and **not** on offer (S3): restoring is not activating.
    expect(screen.queryByRole('list', { name: 'Productos archivados' })).toBeNull()
    expect(within(viewSwitch()).getByRole('button', { name: 'En catálogo' }).getAttribute('aria-pressed')).toBe('true')
    const restored = row(/Blazer largo oversize/)
    expect(plain(restored.textContent)).toContain('En catálogo')
    expect(plain(restored.textContent)).not.toContain('Ofreciéndose')
    expect(state.offers).toEqual([])
  })

  // The backend refuses to edit an archived product (`product-archived`), so the screen does not
  // offer a save it knows will be refused; it says why and offers the transition that exists.
  it('no deja editar un producto archivado', () => {
    state.catalogue = catalogue()
    renderScreen()

    switchTo('Archivados')
    fireEvent.click(within(archivedList()).getByRole('button', { name: /Blazer largo oversize/ }))

    const form = detail('Blazer largo oversize')
    expect((within(form).getByLabelText('Nombre') as HTMLInputElement).disabled).toBe(true)
    expect(within(form).queryByRole('button', { name: 'Guardar' })).toBeNull()
    expect(within(form).queryByRole('button', { name: 'Archivar' })).toBeNull()
    expect(within(form).getByText(/no se puede editar/)).toBeTruthy()
  })
})

describe('catálogo — crear', () => {
  // L9: the create action keeps its behaviour and moves into the master list's header, where it is
  // the primary action next to the view switch.
  it('tiene «Nuevo producto» como acción primaria de la cabecera de la lista', () => {
    state.catalogue = catalogue()
    renderScreen()

    const pane = screen.getByRole('region', { name: 'Productos de la tienda' })
    // The count sits with the title, and the toolbar under it carries the switch and the action.
    expect(within(pane).getByRole('heading', { level: 1, name: 'Productos' })).toBeTruthy()
    expect(within(pane).getByText('2 en catálogo')).toBeTruthy()
    expect(within(pane).getByRole('group', { name: 'Qué productos ver' })).toBeTruthy()

    const create = within(pane).getByRole('button', { name: 'Nuevo producto' })
    // The primary variant, not a link or a ghost: it is the action of the list.
    expect(create.className).toContain('bg-primary')

    fireEvent.click(create)
    expect(detail('Nuevo producto')).toBeTruthy()
    expect(state.creates).toEqual([])
  })

  // S4: creating opens the same form, empty, and the screen never implies the new product is on
  // offer — ordering of what is offered belongs to the live panel.
  it('abre el mismo formulario vacío y crea un producto que no se ofrece', async () => {
    state.catalogue = catalogue()
    renderScreen()

    fireEvent.click(screen.getByRole('button', { name: 'Nuevo producto' }))
    const form = detail('Nuevo producto')
    expect((within(form).getByLabelText('Nombre') as HTMLInputElement).value).toBe('')
    expect(plain(form.textContent)).toContain('no se ofrece')
    expect(plain(form.textContent)).not.toContain('Ofreciéndose')

    fireEvent.change(within(form).getByLabelText('Nombre'), { target: { value: 'Peluche Sencillo' } })
    fireEvent.change(within(form).getByLabelText('Precio'), { target: { value: '35.000' } })
    fireEvent.change(within(form).getByLabelText('Cantidad'), { target: { value: '40' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Guardar' }))
    await act(async () => {})

    expect(state.creates).toEqual([{
      name: 'Peluche Sencillo',
      description: '',
      priceMinor: 3_500_000,
      quantity: 40,
    }])
    // The created product opens in the detail and reads «En catálogo», never «Ofreciéndose».
    const created = detail('Peluche Sencillo')
    expect(plain(within(created).getByText('En catálogo').textContent)).toBe('En catálogo')
    expect(plain(created.textContent)).not.toContain('Ofreciéndose')
    expect(plain(row(/Peluche Sencillo/).textContent)).toContain('En catálogo')
  })

  // The project's pending idiom: Button + Spinner + disabled, and no `isPending` prop.
  it('deshabilita el guardado con su Spinner mientras escribe', async () => {
    state.catalogue = []
    let release = () => {}
    state.hold = new Promise<void>(resolve => { release = resolve })
    renderScreen()

    fireEvent.click(screen.getByRole('button', { name: 'Crear el primer producto' }))
    const form = detail('Nuevo producto')
    fireEvent.change(within(form).getByLabelText('Nombre'), { target: { value: 'Peluche Sencillo' } })
    fireEvent.change(within(form).getByLabelText('Precio'), { target: { value: '35.000' } })
    fireEvent.change(within(form).getByLabelText('Cantidad'), { target: { value: '40' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Guardar' }))
    await act(async () => {})

    const saving = within(form).getByRole('button', { name: /Guardando/ }) as HTMLButtonElement
    expect(saving.disabled).toBe(true)
    expect(saving.getAttribute('data-icon')).toBe('inline-start')
    expect(saving.querySelector('[data-slot="spinner"]')).toBeTruthy()

    release()
    await act(async () => {})
    expect(within(detail('Peluche Sencillo')).getByRole('button', { name: 'Guardar' })).toBeTruthy()
  })
})

describe('catálogo — los rechazos', () => {
  // S7: a refusal paints the mapped sentence, keeps every field the operator filled and says
  // whether asking again is safe. The sentence is the backend's code, not a second wording.
  it('pinta la frase del código, conserva lo cargado y dice si reintentar es seguro', async () => {
    state.catalogue = catalogue()
    state.rejection = { on: 'update', code: 'product-name-required' }
    renderScreen()

    fireEvent.click(row(/Vestido midi satinado/))
    const form = detail('Vestido midi satinado')
    fireEvent.change(within(form).getByLabelText('Nombre'), { target: { value: 'Vestido' } })
    fireEvent.change(within(form).getByLabelText('Cantidad'), { target: { value: '9' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Guardar' }))
    await act(async () => {})

    const alert = screen.getByRole('alert')
    expect(alert.textContent).toContain(productMessage('product-name-required'))
    expect(alert.textContent).toMatch(/volvé a intentar/i)
    // Nothing the operator typed is lost, and the row keeps the stored value.
    expect((within(form).getByLabelText('Nombre') as HTMLInputElement).value).toBe('Vestido')
    expect((within(form).getByLabelText('Cantidad') as HTMLInputElement).value).toBe('9')
    expect(plain(row(/Vestido midi satinado/).textContent)).toContain('$ 159.900 COP')
  })

  it('pinta el rechazo del alta sin perder los campos', async () => {
    state.catalogue = []
    state.rejection = { on: 'create', code: 'product-field-too-long' }
    renderScreen()

    fireEvent.click(screen.getByRole('button', { name: 'Crear el primer producto' }))
    const form = detail('Nuevo producto')
    fireEvent.change(within(form).getByLabelText('Nombre'), { target: { value: 'Peluche Sencillo' } })
    fireEvent.change(within(form).getByLabelText('Precio'), { target: { value: '35.000' } })
    fireEvent.change(within(form).getByLabelText('Cantidad'), { target: { value: '40' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Guardar' }))
    await act(async () => {})

    const alert = screen.getByRole('alert')
    expect(alert.textContent).toContain(productMessage('product-field-too-long'))
    expect((within(form).getByLabelText('Nombre') as HTMLInputElement).value).toBe('Peluche Sencillo')
    expect((within(form).getByLabelText('Precio') as HTMLInputElement).value).toBe('35.000')
    // The refusal wrote nothing: the catalogue is still the empty one.
    expect(screen.queryByRole('list', { name: 'Productos de tu tienda' })).toBeNull()
  })
})

describe('catálogo — teclado y ventana angosta', () => {
  // S2: the list is reachable and selectable without a mouse, and choosing a product does not take
  // the focus away from the list and into the form the operator just opened.
  it('elige con el teclado sin llevarse el foco al formulario', () => {
    state.catalogue = catalogue()
    renderScreen()

    const chosen = row(/Vestido midi satinado/)
    expect(chosen.tagName).toBe('BUTTON')
    expect(chosen.getAttribute('tabindex')).toBeNull()
    // Focus is visible: the row paints the same ring the primitives paint.
    expect(chosen.className).toContain('focus-visible:ring-3')

    chosen.focus()
    expect(document.activeElement).toBe(chosen)
    fireEvent.click(chosen)

    // The selection painted the detail and left the focus where the operator was.
    expect(detail('Vestido midi satinado')).toBeTruthy()
    expect(document.activeElement).toBe(chosen)
    expect(document.activeElement).not.toBe(within(detail('Vestido midi satinado')).getByLabelText('Nombre'))
  })

  // The artboard's tradeoff: this direction costs width. Below the panel's stacking breakpoint the
  // two panes stack, list above detail, and the page scrolls.
  it('apila las dos columnas bajo el ancho del panel', () => {
    vi.stubGlobal('matchMedia', (media: string) => ({
      matches: true,
      media,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }))
    state.catalogue = catalogue()
    renderScreen()

    const panes = document.querySelector('[data-slot="catalogue-panes"]') as HTMLElement
    expect(panes.className.split(/\s+/)).toContain('grid-cols-1')
    // Both panes are still there and still usable, not hidden behind a toggle.
    expect(currentList()).toBeTruthy()
    expect(within(detail('Faja moldeadora alta')).getByLabelText('Nombre')).toBeTruthy()
  })
})