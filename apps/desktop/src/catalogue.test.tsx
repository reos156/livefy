import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { CatalogueProductView, LineupView, ProductView } from './lib/product-api'
import { productMessage } from './lib/product-api'

// P3 (issue #76), L19: the catalogue screen as the direction the human chose out of
// `design/catalogo-transferencia/` — `02-tabla-con-seleccion.html`. One table with a checkbox, the
// product, its price, its units, its state and the two controls the product owns — the pencil that opens
// it and the archive icon that retires it (restore, once archived); a toolbar that searches and filters;
// a bulk bar that appears with the selection and is the only thing that moves products in and out of the
// list; and the live's list as a rail, where each entry carries its own way out and «Vaciar la lista»
// empties it whole. What is proven here is the screen's own promise: the waiting state before
// the queries answer, the rows and their readings, the selection and its actions,
// the editable detail, the refusals that keep the operator's place, the two empty readings and the
// narrow window. The visual result and the acceptance are the human's (S7).
//
// S8 (L12) gives the rail two readings of one list: «En este live» while a transmission is being read,
// «Lista live» while none is — the shop's list for the next live, which is exactly what the
// catalogue is for. Assembling it is preparation, so adding, removing and sending everything work in
// both readings; what still needs a transmission is offering, which this screen no longer does (L18):
// the panel owns it, and the rail states the gate.

// jsdom has no `PointerEvent`, and the checkbox primitive dispatches its activation as one — it
// constructs the click so the modifier keys survive. A `MouseEvent` under that name is all the
// primitive needs, and it keeps this suite proving the screen instead of the DOM polyfill.
if (typeof window !== 'undefined' && window.PointerEvent === undefined) {
  Object.defineProperty(window, 'PointerEvent', {
    value: class PointerEventPolyfill extends MouseEvent {},
    configurable: true,
    writable: true,
  })
}

const at = 1_700_000_000_000

const state = vi.hoisted(() => ({
  // What `products:catalogue` answers. `undefined` is the state before the query has answered, which
  // is a wait and never an empty table.
  catalogue: undefined as unknown,
  // What `lineup:current` answers. `undefined` is also a wait: an empty list is not the same fact as
  // a list nobody has read yet.
  lineup: undefined as unknown,
  // The shop's money, read for the price suffix of a product that does not exist yet.
  shop: { currency: 'COP' } as unknown,
  // Every write the screen makes, recorded the way the panel's suite records the column's: a test
  // proves the screen asked, not that a deployment ran it.
  adds: [] as string[],
  removes: [] as string[],
  sends: [] as Record<string, never>[],
  creates: [] as Record<string, unknown>[],
  updates: [] as Record<string, unknown>[],
  archives: [] as string[],
  restores: [] as string[],
  // The refusal the next write answers with, or `null` for a write that goes through.
  rejection: null as null | { on: string; code: string },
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
  const viewOf = (productId: string): ProductView => {
    const row = byId(productId)!
    return {
      productId: row.productId,
      name: row.name,
      description: row.description,
      priceMinor: row.priceMinor,
      currency: row.currency,
      quantity: row.quantity,
      active: row.active,
    }
  }
  const patch = (productId: string, change: Partial<CatalogueProductView>) => {
    state.catalogue = rows().map(row => row.productId === productId ? { ...row, ...change } : row)
    return byId(productId)
  }
  const lineup = () => state.lineup as LineupView | undefined
  const listed = () => (lineup()?.items ?? []).map(item => item.productId)
  const setListed = (ids: string[]) => {
    state.lineup = { liveId: lineup()?.liveId ?? null, items: ids.map(viewOf) }
  }
  return {
    useQuery: (ref: object) => {
      const name = referenced(ref)
      if (name === 'products:catalogue') return state.catalogue
      if (name === 'lineup:current') return state.lineup
      if (name === 'shops:current') return state.shop
      return undefined
    },
    useMutation: (ref: object) => async (args: Record<string, unknown> = {}) => {
      const name = referenced(ref)
      const productId = String(args.productId ?? '')
      if (name === 'lineup:add') {
        state.adds.push(productId)
        if (state.rejection?.on === 'add') throw refused(state.rejection.code)
        if (state.hold) await state.hold
        if (!listed().includes(productId)) setListed([...listed(), productId])
        return lineup()
      }
      if (name === 'lineup:addAll') {
        state.sends.push({})
        if (state.rejection?.on === 'addAll') throw refused(state.rejection.code)
        const missing = rows()
          .filter(row => row.archivedAt === null && !listed().includes(row.productId))
          .map(row => row.productId)
        setListed([...listed(), ...missing])
        return lineup()
      }
      if (name === 'lineup:remove') {
        state.removes.push(productId)
        if (state.rejection?.on === 'remove') throw refused(state.rejection.code)
        setListed(listed().filter(id => id !== productId))
        // The backend stops offering a product it takes out of the list (S4).
        if (byId(productId)?.active === true) patch(productId, { active: false })
        return lineup()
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
        return patch(productId, { active: false, archivedAt: at })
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

/** The catalogue a shop has once it uses the screen: two living products and one archived. */
function catalogue(): CatalogueProductView[] {
  return [
    {
      productId: 'p1',
      name: 'Faja moldeadora alta',
      description: 'Control suave, tallas S a XL',
      priceMinor: 8_990_000,
      currency: 'COP',
      quantity: 24,
      active: false,
      archivedAt: null,
    },
    { productId: 'p2', name: 'Vestido midi satinado', description: 'Negro y vino', priceMinor: 15_990_000, currency: 'COP', quantity: 6, active: false, archivedAt: null },
    { productId: 'p3', name: 'Blazer largo oversize', description: '', priceMinor: 18_990_000, currency: 'COP', quantity: 3, active: false, archivedAt: at },
  ]
}

/** The same catalogue with one product being offered: what a live with an offer reads. */
function offering(productId: string): CatalogueProductView[] {
  return catalogue().map(product => ({ ...product, active: product.productId === productId }))
}

/** The list while `liveId` is the transmission in progress: nothing, by default. */
function lineup(ids: string[] = [], liveId: string | null = 'live1'): LineupView {
  const rows = catalogue()
  return {
    liveId,
    items: ids.map(id => {
      const row = rows.find(product => product.productId === id)!
      return {
        productId: row.productId,
        name: row.name,
        description: row.description,
        priceMinor: row.priceMinor,
        currency: row.currency,
        quantity: row.quantity,
        active: row.active,
      }
    }),
  }
}

afterEach(() => {
  cleanup()
  Object.assign(state, {
    catalogue: undefined,
    lineup: undefined,
    shop: { currency: 'COP' },
    adds: [],
    removes: [],
    sends: [],
    creates: [],
    updates: [],
    archives: [],
    restores: [],
    rejection: null,
    hold: null,
  })
  vi.unstubAllGlobals()
})

function renderScreen() {
  return render(<CatalogueScreen onOpenPanel={() => {}} onOpenStore={() => {}} />)
}

/** The table of everything the shop administers. */
function table(): HTMLElement {
  return screen.getByRole('table', { name: 'Productos del catálogo' })
}

/** One product's row, found by the name it shows. */
function row(name: string): HTMLElement {
  const found = within(table()).getAllByRole('row').filter(candidate => plain(candidate.textContent).includes(name))
  if (found.length !== 1) throw new Error(`esperaba una fila para «${name}», encontré ${found.length}`)
  return found[0]
}

/** The product's own checkbox, the only handle the list's moves have. */
function check(name: string): HTMLElement {
  return within(row(name)).getByRole('checkbox', { name: `Seleccionar ${name}` })
}

/** The bar that exists only while something is marked. */
function bulkBar(): HTMLElement {
  return screen.getByRole('group', { name: 'Acciones sobre la selección' })
}

/**
 * A double click the way a browser delivers it: the two clicks and the `dblclick` after them. The
 * screen must ignore the row for the clicks and act once on the double click, and a control of the row
 * has to keep doing its own thing instead of sending the product as well.
 */
function doubleClick(target: HTMLElement) {
  fireEvent.click(target)
  fireEvent.click(target)
  fireEvent.doubleClick(target)
}

/**
 * The rail, with its three readings (S8): «En este live» while a live is being read, «Lista
 * preparada» while none is, and neither is claimed while the list is still being read.
 */
function rail(): HTMLElement {
  return screen.getByRole('region', { name: /(En este live|Lista live|La lista)/ })
}

/** The rail's entries in the order it paints them, without their place number. */
function railOrder(): string[] {
  const list = within(rail()).getByRole('list', { name: 'Productos de este live' })
  return within(list).getAllByRole('listitem').map(entry => plain(entry.textContent).replace(/^\d+/, ''))
}

/** One entry of the rail, found by the name it shows. */
function railEntry(name: string): HTMLElement {
  const found = within(within(rail()).getByRole('list', { name: 'Productos de este live' }))
    .getAllByRole('listitem')
    .filter(entry => plain(entry.textContent).includes(name))
  if (found.length !== 1) throw new Error(`esperaba una entrada para «${name}», encontré ${found.length}`)
  return found[0]
}

/** The reason a disabled control points at, read the way a screen reader would. */
function reasonOf(control: HTMLElement): string {
  const [id] = (control.getAttribute('aria-describedby') ?? '').split(' ')
  return plain(document.getElementById(id)?.textContent ?? '')
}

/** The product's editable detail, over the table. */
function sheet(): HTMLElement {
  return screen.getByRole('dialog')
}

describe('catálogo — la espera', () => {
  // S1: `undefined` is not empty. Nothing has answered yet, so nothing is invented — each part of the
  // screen says it is reading instead of painting an empty catalogue or an empty list.
  it('anuncia la espera mientras las consultas no responden', () => {
    state.catalogue = undefined
    state.lineup = undefined
    renderScreen()

    const waits = screen.getAllByRole('status').map(node => node.getAttribute('aria-label'))
    expect(waits).toContain('Cargando tu catálogo')
    expect(waits).toContain('Cargando la lista del live')
    expect(screen.getByText('Buscando tu catálogo…')).toBeTruthy()
    expect(screen.getByText('Buscando la lista del live…')).toBeTruthy()
    // Neither an empty catalogue, nor an empty list, nor a claim about the live.
    expect(screen.queryByRole('table')).toBeNull()
    expect(screen.queryByText(/Tu catálogo está vacío/)).toBeNull()
    expect(screen.queryByText(/La lista de este live está vacía/)).toBeNull()
    expect(screen.queryByText('Sin live en curso')).toBeNull()
    // Nothing is offered to act on before the list is known: no rows, and therefore no selection bar.
    expect(screen.queryByRole('region', { name: 'Acciones sobre la selección' })).toBeNull()
  })

  // The two queries are read by different parts: the catalogue that arrived paints its rows while the
  // list is still being read, and the rail says it is waiting instead of claiming there is no live.
  it('espera a la lista del live aunque el catálogo ya haya llegado', () => {
    state.catalogue = catalogue()
    state.lineup = undefined
    renderScreen()

    expect(row('Faja moldeadora alta')).toBeTruthy()
    expect(screen.getByText('Buscando la lista del live…')).toBeTruthy()
    expect(screen.queryByText('Sin live en curso')).toBeNull()
    expect(screen.getByRole('region', { name: 'La lista' })).toBeTruthy()
  })
})

describe('catálogo — la tabla', () => {
  // L17/L19: one table instead of lanes, and each row says what a product is: its name with the
  // description under it, its price with its currency code, its units and its state.
  it('lista una fila por producto con precio, unidades y estado', () => {
    state.catalogue = catalogue()
    state.lineup = lineup(['p2'])
    renderScreen()

    const headings = within(table()).getAllByRole('columnheader').map(node => plain(node.textContent))
    expect(headings).toContain('Producto')
    expect(headings).toContain('Precio')
    expect(headings).toContain('Unidades')
    expect(headings).toContain('Estado')

    const one = row('Faja moldeadora alta')
    expect(within(one).getByText('Control suave, tallas S a XL')).toBeTruthy()
    expect(plain(within(one).getByText(/89\.900/).textContent)).toContain('COP')
    expect(plain(within(one).getByText('24 unidades').textContent)).toBe('24 unidades')
    expect(within(one).getByText('En catálogo')).toBeTruthy()

    // The list's membership is read on the row too, and it follows the rail's reading.
    expect(within(row('Vestido midi satinado')).getByText('En este live')).toBeTruthy()
    expect(within(row('Blazer largo oversize')).getByText('Archivado')).toBeTruthy()

    // The living products first, the archive after them: the history is not another screen.
    const order = within(table()).getAllByRole('row').slice(1).map(node => plain(node.textContent))
    expect(order[0]).toContain('Faja moldeadora alta')
    expect(order[1]).toContain('Vestido midi satinado')
    expect(order[2]).toContain('Blazer largo oversize')
  })

  // L18 keeps the list's moves out of the row — the human rejected «Sumar Live» on every product — but
  // editing and archiving are a product's own thing, and the human asked for the archive on the row so
  // taking something out of the catalogue does not start by marking it in the table.
  it('da a cada fila el lápiz y el ícono de archivar, y ningún control más', () => {
    state.catalogue = catalogue()
    state.lineup = lineup([])
    renderScreen()

    const living = within(row('Faja moldeadora alta')).getAllByRole('button')
    expect(living.map(button => button.getAttribute('aria-label'))).toEqual([
      'Editar Faja moldeadora alta',
      'Archivar Faja moldeadora alta',
    ])
    expect(plain(row('Faja moldeadora alta').textContent)).not.toMatch(/Sumar|Quitar|Ofrecer/)

    // In an archived row the archive becomes the way back: it is the state the product is already in.
    const archived = within(row('Blazer largo oversize')).getAllByRole('button')
    expect(archived.map(button => button.getAttribute('aria-label'))).toEqual([
      'Editar Blazer largo oversize',
      'Restaurar Blazer largo oversize',
    ])
  })

  // The table scrolls and its header stays: the heading cells are the sticky ones, inside the one
  // scroller of the card.
  it('mantiene el encabezado fijo en una tabla que scrollea', () => {
    state.catalogue = catalogue()
    state.lineup = lineup([])
    renderScreen()

    for (const heading of within(table()).getAllByRole('columnheader')) {
      expect(heading.className).toContain('sticky')
      expect(heading.className).toContain('top-0')
    }
    const card = document.querySelector('[data-slot="catalogue-table"]') as HTMLElement
    expect(card.querySelector('.overflow-auto')).toBeTruthy()
  })
})

describe('catálogo — la barra de herramientas', () => {
  // L17: with many products the search is what makes the catalogue usable, and the count says what is
  // being listed out of the whole.
  it('busca por nombre y cuenta lo que lista con el total', () => {
    state.catalogue = catalogue()
    state.lineup = lineup([])
    renderScreen()

    expect(plain(screen.getByText('3 de 3 productos').textContent)).toBe('3 de 3 productos')

    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar productos' }), { target: { value: 'faja' } })
    expect(within(table()).getAllByRole('row').slice(1)).toHaveLength(1)
    expect(row('Faja moldeadora alta')).toBeTruthy()
    expect(plain(screen.getByText('1 de 3 productos').textContent)).toBe('1 de 3 productos')
  })

  // The three chips are one reading each, and the one that is applied says so.
  it('filtra por «En la lista» y por «Archivados»', () => {
    state.catalogue = catalogue()
    state.lineup = lineup(['p2'])
    renderScreen()

    const chips = screen.getByRole('group', { name: 'Filtrar' })
    const todos = within(chips).getByRole('button', { name: 'Todos' })
    expect(todos.getAttribute('aria-pressed')).toBe('true')

    fireEvent.click(within(chips).getByRole('button', { name: 'En la lista' }))
    expect(within(chips).getByRole('button', { name: 'En la lista' }).getAttribute('aria-pressed')).toBe('true')
    expect(within(table()).getAllByRole('row').slice(1)).toHaveLength(1)
    expect(row('Vestido midi satinado')).toBeTruthy()

    fireEvent.click(within(chips).getByRole('button', { name: 'Archivados' }))
    expect(within(table()).getAllByRole('row').slice(1)).toHaveLength(1)
    expect(row('Blazer largo oversize')).toBeTruthy()

    fireEvent.click(within(chips).getByRole('button', { name: 'Todos' }))
    expect(within(table()).getAllByRole('row').slice(1)).toHaveLength(3)
  })

  // The human's correction: «Nuevo» is not glued to the filters. It and the count travel together to the
  // right — with air off the chips and the count still last — instead of the button sitting after them.
  it('cierra la columna de la tabla con «Nuevo» y pone el conteo sobre el riel', () => {
    state.catalogue = catalogue()
    state.lineup = lineup([])
    renderScreen()

    const filters = screen.getByRole('group', { name: 'Filtrar' })
    const nuevo = screen.getByRole('button', { name: 'Nuevo' })
    const count = screen.getByText('3 de 3 productos')

    // In this order: the filters, «Nuevo», and the count last.
    expect(filters.compareDocumentPosition(nuevo) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(nuevo.compareDocumentPosition(count) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // «Nuevo» ends the table's column on its own, pushed away from the chips, and the count lives in
    // the rail's column — the row above the content shares the content's grid.
    expect(nuevo.className).toContain('ml-auto')
    expect(nuevo.parentElement).not.toBe(count.parentElement)
    expect(count.className).toContain('text-right')
  })

  // A search that finds nothing is not an empty catalogue, and it says which of the two it is.
  it('dice que la búsqueda no encontró nada', () => {
    state.catalogue = catalogue()
    state.lineup = lineup([])
    renderScreen()

    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar productos' }), { target: { value: 'zzz' } })

    expect(screen.getByText(/Ningún producto coincide con la búsqueda/)).toBeTruthy()
    expect(screen.queryByText(/Tu catálogo está vacío/)).toBeNull()
    expect(screen.queryAllByRole('row')).toHaveLength(2)
  })
})

describe('catálogo — la selección', () => {
  // L18: nothing acts on a product without it being marked, so the bar is not there until it is.
  it('no muestra la barra de acciones sin selección', () => {
    state.catalogue = catalogue()
    state.lineup = lineup([])
    renderScreen()

    expect(screen.queryByRole('group', { name: 'Acciones sobre la selección' })).toBeNull()
  })

  // The bar says how many are marked and what it can do with them: what is already in the list cannot
  // be added again, and the label says how many it would actually move.
  it('marca filas y la barra dice cuántas y qué puede hacer', () => {
    state.catalogue = catalogue()
    state.lineup = lineup(['p2'])
    renderScreen()

    fireEvent.click(check('Faja moldeadora alta'))
    fireEvent.click(check('Vestido midi satinado'))

    const bar = bulkBar()
    expect(within(bar).getByText('2 seleccionados')).toBeTruthy()
    expect((within(bar).getByRole('button', { name: 'Enviar 1 al live' }) as HTMLButtonElement).disabled).toBe(false)
    // Removing lives on each rail entry now, so the bar never carries a count of what it can take out.
    expect(within(bar).queryByRole('button', { name: /^Quitar \d+ de la lista$/ })).toBeNull()
    expect(within(bar).getByRole('button', { name: 'Limpiar' })).toBeTruthy()

    // One product marked: the singular is written as one.
    fireEvent.click(check('Vestido midi satinado'))
    expect(within(bulkBar()).getByText('1 seleccionado')).toBeTruthy()
  })

  it('suma los seleccionados a la lista en el orden en que se marcaron', async () => {
    state.catalogue = catalogue()
    state.lineup = lineup([])
    renderScreen()

    fireEvent.click(check('Vestido midi satinado'))
    fireEvent.click(check('Faja moldeadora alta'))
    fireEvent.click(within(bulkBar()).getByRole('button', { name: 'Enviar 2 al live' }))
    await act(async () => {})

    expect(state.adds).toEqual(['p2', 'p1'])
    expect(plain(rail().textContent)).toContain('2 de 2')
  })

  it('saca de la lista desde el riel sin sacarlo del catálogo', async () => {
    state.catalogue = catalogue()
    state.lineup = lineup(['p1', 'p2'])
    renderScreen()

    fireEvent.click(check('Vestido midi satinado'))
    expect(within(bulkBar()).queryByRole('button', { name: /^Quitar \d+ de la lista$/ })).toBeNull()

    fireEvent.click(within(railEntry('Vestido midi satinado')).getByRole('button', { name: 'Quitar Vestido midi satinado de la lista' }))
    await act(async () => {})

    expect(state.removes).toEqual(['p2'])
    expect(row('Vestido midi satinado')).toBeTruthy()
    expect(within(rail()).queryByText('Vestido midi satinado')).toBeNull()
  })

  // The bar is the list's, not the catalogue's: it moves marked products in and out of the list and
  // clears the mark. Archiving moved to the row, where the product is.
  it('la barra no ofrece «Archivar» ni «Restaurar»', () => {
    state.catalogue = catalogue()
    state.lineup = lineup([])
    renderScreen()

    fireEvent.click(check('Faja moldeadora alta'))
    fireEvent.click(check('Blazer largo oversize'))

    const bar = bulkBar()
    expect(within(bar).queryByRole('button', { name: 'Archivar' })).toBeNull()
    expect(within(bar).queryByRole('button', { name: 'Restaurar' })).toBeNull()
    expect(within(bar).getByRole('button', { name: /^Enviar \d+ al live$/ })).toBeTruthy()
    expect(within(bar).queryByRole('button', { name: /^Quitar \d+ de la lista$/ })).toBeNull()
    expect(within(bar).getByRole('button', { name: 'Limpiar' })).toBeTruthy()
  })

  it('limpia la selección y con ella la barra', () => {
    state.catalogue = catalogue()
    state.lineup = lineup([])
    renderScreen()

    fireEvent.click(check('Faja moldeadora alta'))
    fireEvent.click(within(bulkBar()).getByRole('button', { name: 'Limpiar' }))

    expect(screen.queryByRole('group', { name: 'Acciones sobre la selección' })).toBeNull()
    expect(check('Faja moldeadora alta').getAttribute('aria-checked')).toBe('false')
  })

  // The heading's checkbox is what makes a large catalogue work: one click marks everything the table
  // is listing, and a partial mark reads as partial instead of pretending either extreme.
  it('selecciona todo lo visible con la casilla del encabezado', () => {
    state.catalogue = catalogue()
    state.lineup = lineup([])
    renderScreen()

    const all = screen.getByRole('checkbox', { name: 'Seleccionar todos los productos' })
    fireEvent.click(check('Faja moldeadora alta'))
    expect(all.getAttribute('aria-checked')).toBe('mixed')

    fireEvent.click(all)
    expect(within(bulkBar()).getByText('3 seleccionados')).toBeTruthy()
    expect(all.getAttribute('aria-checked')).toBe('true')

    fireEvent.click(all)
    expect(screen.queryByRole('group', { name: 'Acciones sobre la selección' })).toBeNull()
  })

  // The project's pending idiom: Button + Spinner + disabled, and no `isPending` prop.
  it('deshabilita la acción en bloque con su Spinner mientras escribe', async () => {
    state.catalogue = catalogue()
    state.lineup = lineup([])
    let release = () => {}
    state.hold = new Promise<void>(resolve => { release = resolve })
    renderScreen()

    fireEvent.click(check('Faja moldeadora alta'))
    fireEvent.click(within(bulkBar()).getByRole('button', { name: 'Enviar 1 al live' }))
    await act(async () => {})

    const adding = within(bulkBar()).getByRole('button', { name: /Enviar 1 al live/ }) as HTMLButtonElement
    expect(adding.disabled).toBe(true)
    expect(adding.getAttribute('data-icon')).toBe('inline-start')
    expect(adding.querySelector('[data-slot="spinner"]')).toBeTruthy()

    release()
    await act(async () => {})
    expect(plain(rail().textContent)).toContain('1 de 2')
  })
})

describe('catálogo — archivar y restaurar desde la fila', () => {
  // Archiving is reversible and the human asked for it without a confirmation step: the row writes and
  // the table reads the new state, with the archived row among the history below the living ones.
  it('archiva desde la fila sin pedir confirmación y la fila pasa a archivada', async () => {
    state.catalogue = catalogue()
    state.lineup = lineup([])
    renderScreen()

    fireEvent.click(within(row('Faja moldeadora alta')).getByRole('button', { name: 'Archivar Faja moldeadora alta' }))
    await act(async () => {})

    expect(state.archives).toEqual(['p1'])
    expect(within(row('Faja moldeadora alta')).getByText('Archivado')).toBeTruthy()
    // The rest of the catalogue is untouched by one product's archive.
    expect(within(row('Vestido midi satinado')).getByText('En catálogo')).toBeTruthy()
    // The row that is now history offers the way back.
    expect(within(row('Faja moldeadora alta')).getByRole('button', { name: 'Restaurar Faja moldeadora alta' })).toBeTruthy()
  })

  it('restaura un archivado desde su propia fila', async () => {
    state.catalogue = catalogue()
    state.lineup = lineup([])
    renderScreen()

    fireEvent.click(within(row('Blazer largo oversize')).getByRole('button', { name: 'Restaurar Blazer largo oversize' }))
    await act(async () => {})

    expect(state.restores).toEqual(['p3'])
    expect(within(row('Blazer largo oversize')).getByText('En catálogo')).toBeTruthy()
    expect(within(row('Blazer largo oversize')).getByRole('button', { name: 'Archivar Blazer largo oversize' })).toBeTruthy()
  })

  // Every icon is one of a column of equal icons, so the product is part of the name read aloud.
  it('nombra cada ícono con el producto que toca', () => {
    state.catalogue = catalogue()
    state.lineup = lineup(['p2'])
    renderScreen()

    for (const name of ['Editar', 'Archivar']) {
      expect(within(row('Faja moldeadora alta')).getByRole('button', { name: `${name} Faja moldeadora alta` })).toBeTruthy()
    }
    expect(within(row('Blazer largo oversize')).getByRole('button', { name: 'Restaurar Blazer largo oversize' })).toBeTruthy()
    expect(within(railEntry('Vestido midi satinado')).getByRole('button', { name: 'Quitar Vestido midi satinado de la lista' })).toBeTruthy()
  })
})

describe('catálogo — el doble clic envía al live', () => {
  // The human's request: the row itself is a shortcut. A double click on a product sends it to the
  // list with the same write the bar's «Enviar N al live» makes for a marked row, one product at a
  // time and with the same refusal path.
  it('envía la fila al live con doble clic', async () => {
    state.catalogue = catalogue()
    state.lineup = lineup([])
    renderScreen()

    doubleClick(row('Faja moldeadora alta'))
    await act(async () => {})

    expect(state.adds).toEqual(['p1'])
    expect(plain(rail().textContent)).toContain('Faja moldeadora alta')
    expect(within(row('Faja moldeadora alta')).getByText('En este live')).toBeTruthy()
  })

  // The backend already treats a second add as a no-op. The screen does not even make the write: a
  // product that is in the list has nothing to send.
  it('no envía un producto que ya está en la lista', async () => {
    state.catalogue = catalogue()
    state.lineup = lineup(['p2'])
    renderScreen()

    doubleClick(row('Vestido midi satinado'))
    await act(async () => {})

    expect(state.adds).toEqual([])
    expect(plain(rail().textContent)).toContain('1 de 2')
  })

  // An archived product is history: it is read, never listed.
  it('no envía un producto archivado', async () => {
    state.catalogue = catalogue()
    state.lineup = lineup([])
    renderScreen()

    doubleClick(row('Blazer largo oversize'))
    await act(async () => {})

    expect(state.adds).toEqual([])
    expect(plain(rail().textContent)).toContain('La lista de este live está vacía')
  })

  // The row's controls are the row's business. A double click that lands on the pencil, on the archive
  // icon or on the checkbox has already done what the operator asked, and sending the product as well
  // would be a second, unasked write: opening the detail and listing the product in one gesture is
  // exactly the defect this rule exists for.
  it('no envía cuando el doble clic nace en un control de la fila', async () => {
    state.catalogue = catalogue()
    state.lineup = lineup([])
    renderScreen()

    doubleClick(within(row('Vestido midi satinado')).getByRole('button', { name: 'Editar Vestido midi satinado' }))
    expect(within(sheet()).getByRole('form', { name: 'Editar Vestido midi satinado' })).toBeTruthy()
    expect(state.adds).toEqual([])

    fireEvent.click(within(sheet()).getByRole('button', { name: 'Cerrar' }))
    await act(async () => {})

    doubleClick(check('Faja moldeadora alta'))
    // The checkbox is the keyboard's own way in, with the bar: the row does not add a write on top of it.
    expect(state.adds).toEqual([])
    expect(within(row('Faja moldeadora alta')).getByText('En catálogo')).toBeTruthy()

    doubleClick(within(row('Faja moldeadora alta')).getByRole('button', { name: 'Archivar Faja moldeadora alta' }))
    await act(async () => {})

    expect(state.archives).toEqual(['p1'])
    expect(state.adds).toEqual([])
  })

  // The shortcut travels through the screen's one pending state, so a second double click while the
  // first send is in flight does not enqueue a second write.
  it('no encola dos envíos con un doble clic repetido', async () => {
    state.catalogue = catalogue()
    state.lineup = lineup([])
    let release = () => {}
    state.hold = new Promise<void>(resolve => { release = resolve })
    renderScreen()

    doubleClick(row('Faja moldeadora alta'))
    await act(async () => {})
    doubleClick(row('Faja moldeadora alta'))
    await act(async () => {})

    expect(state.adds).toEqual(['p1'])

    release()
    await act(async () => {})
    expect(state.adds).toEqual(['p1'])
    expect(plain(rail().textContent)).toContain('1 de 2')
  })

  // S7: a refusal is the same one the bar paints — the mapped sentence of the backend's code, above the
  // table, with the table and the row exactly where the operator left them.
  it('mapea el rechazo del envío sin sacar al operador', async () => {
    state.catalogue = catalogue()
    state.lineup = lineup([])
    state.rejection = { on: 'add', code: 'product-not-found' }
    renderScreen()

    doubleClick(row('Faja moldeadora alta'))
    await act(async () => {})

    const alert = screen.getByRole('alert')
    expect(alert.textContent).toContain(productMessage('product-not-found'))
    expect(alert.textContent).toContain('No pudimos sumar el producto a la lista')
    // The operator's place: the row is still there, still catalogued, and the rail did not grow.
    expect(within(row('Faja moldeadora alta')).getByText('En catálogo')).toBeTruthy()
    expect(plain(rail().textContent)).not.toContain('Faja moldeadora alta')
  })
})

describe('catálogo — el riel', () => {
  // S6/S8: the rail is the list, in its own order, and its header says which list it is.
  it('nombra el riel como la lista del live, en su orden', () => {
    state.catalogue = catalogue()
    state.lineup = lineup(['p2', 'p1'])
    renderScreen()

    const section = screen.getByRole('region', { name: 'En este live' })
    expect(within(section).getByRole('heading', { name: 'En este live' })).toBeTruthy()
    expect(plain(section.textContent)).toContain('2 de 2 · se vacía al terminar')

    const entries = within(within(section).getByRole('list', { name: 'Productos de este live' })).getAllByRole('listitem')
    expect(entries.map(node => plain(node.textContent))).toEqual(['1Vestido midi satinado', '2Faja moldeadora alta'])
  })

  // S8.2: without a live the rail is the shop's prepared list, the one the next live will use, and it
  // says what happens when that live ends (S8.3) instead of leaving it to surprise.
  it('sin live el riel es la lista live y dice qué pasa al terminar', () => {
    state.catalogue = catalogue()
    state.lineup = lineup(['p2'], null)
    renderScreen()

    const section = screen.getByRole('region', { name: 'Lista live' })
    expect(within(section).getByRole('heading', { name: 'Lista live' })).toBeTruthy()
    expect(plain(section.textContent)).toContain('1 de 2')
    expect(plain(section.textContent)).toContain('el próximo live arranca con ella y la vacía cuando termina')
    // The membership follows the reading: without a live, «En este live» would name a live that is not
    // happening.
    expect(within(row('Vestido midi satinado')).getByText('En la lista live')).toBeTruthy()
  })

  it('dice que la lista está vacía sin decir que no hay lista', () => {
    state.catalogue = catalogue()
    state.lineup = lineup([], null)
    renderScreen()

    expect(screen.queryByText(/Sin live no hay lista/i)).toBeNull()
    expect(screen.getByText(/Tu lista live está vacía/)).toBeTruthy()

    cleanup()
    state.lineup = lineup([])
    renderScreen()
    expect(screen.getByText(/La lista de este live está vacía/)).toBeTruthy()
  })

  // L18/S8.4: the screen never offers — the panel does — and what it keeps is the gate: without a live
  // nothing can be offered, and preparing the list does not need one.
  it('no ofrece y dice que sin live nada se puede ofrecer', () => {
    state.catalogue = offering('p1')
    state.lineup = lineup(['p1'], null)
    renderScreen()

    expect(screen.queryByRole('button', { name: /Ofrecer/ })).toBeNull()
    expect(screen.queryByRole('region', { name: 'Oferta fijada' })).toBeNull()
    expect(plain(rail().textContent)).toContain('No hay un live en curso, así que nada se puede ofrecer')
    expect(plain(rail().textContent)).toContain('Preparar la lista no necesita live.')
    // The offer stored in the data is not read as one without a live: nobody is watching it.
    expect(within(row('Faja moldeadora alta')).queryByText('En vivo')).toBeNull()
  })

  it('lee «En vivo» sólo cuando un live leyendo tiene el producto en oferta', () => {
    state.catalogue = offering('p1')
    state.lineup = lineup(['p1'])
    renderScreen()

    expect(within(row('Faja moldeadora alta')).getByText('En vivo')).toBeTruthy()
    expect(plain(rail().textContent)).toContain('1 de 2')
  })
})

describe('catálogo — sacar productos desde el riel', () => {
  // The human's correction: taking something out of the list used to mean going back to the table,
  // marking the row and using the bar. The entry now carries its own way out, and the selection is
  // none of its business.
  it('quita una entrada desde el riel sin tocar la selección', async () => {
    state.catalogue = catalogue()
    state.lineup = lineup(['p1', 'p2'])
    renderScreen()

    fireEvent.click(check('Faja moldeadora alta'))
    fireEvent.click(within(railEntry('Vestido midi satinado')).getByRole('button', { name: 'Quitar Vestido midi satinado de la lista' }))
    await act(async () => {})

    expect(state.removes).toEqual(['p2'])
    expect(railOrder()).toEqual(['Faja moldeadora alta'])
    // The mark is the table's, and leaving the list does not rewrite it.
    expect(check('Faja moldeadora alta').getAttribute('aria-checked')).toBe('true')
    // Out of the list, still in the catalogue.
    expect(row('Vestido midi satinado')).toBeTruthy()
  })

  // «Vaciar la lista» empties the list the rail is reading — every entry it names, in their order — and
  // never the catalogue. It is not «Limpiar»: that one clears the table's selection.
  it('vacía la lista sin tocar el catálogo', async () => {
    state.catalogue = catalogue()
    state.lineup = lineup(['p2', 'p1'])
    renderScreen()

    fireEvent.click(within(rail()).getByRole('button', { name: 'Vaciar la lista' }))
    await act(async () => {})

    expect(state.removes).toEqual(['p2', 'p1'])
    expect(within(table()).getAllByRole('row').slice(1)).toHaveLength(3)
    expect(screen.getByText(/La lista de este live está vacía/)).toBeTruthy()
  })

  it('deja vaciar sólo lo que la lista tiene, y dice por qué cuando no tiene nada', () => {
    state.catalogue = catalogue()
    state.lineup = lineup([], null)
    renderScreen()

    const clear = within(rail()).getByRole('button', { name: 'Vaciar la lista' }) as HTMLButtonElement
    expect(clear.disabled).toBe(true)
    // L29: the empty-list sentence is gone; the control is simply off, with its name still saying what it does.
    expect(reasonOf(clear)).toBe('')
    // The rail is empty, so there is also no entry to take out.
    expect(within(rail()).queryByRole('button', { name: /^Quitar / })).toBeNull()
  })
})

describe('catálogo — el detalle sobre la tabla', () => {
  // The human's reference for the detail is the sheet that already existed: it is not redesigned, and
  // the pencil on the row is what opens it, over the table instead of away from it.
  it('abre el detalle desde el lápiz de la fila, sobre la tabla', () => {
    state.catalogue = catalogue()
    state.lineup = lineup([])
    renderScreen()

    fireEvent.click(within(row('Vestido midi satinado')).getByRole('button', { name: 'Editar Vestido midi satinado' }))

    const form = within(sheet()).getByRole('form', { name: 'Editar Vestido midi satinado' })
    expect((within(form).getByLabelText('Nombre') as HTMLInputElement).value).toBe('Vestido midi satinado')
    // The table is still painted behind the sheet — the sheet makes it inert for the accessibility
    // tree, so it is read from the DOM — and the operator never left it.
    expect(plain(document.querySelector('[data-slot="catalogue-table"]')?.textContent ?? '')).toContain('Faja moldeadora alta')
  })

  // Closing the sheet puts the operator back where they were: the row that opened it, not the top of
  // the screen.
  it('devuelve el foco a la fila que abrió la hoja', async () => {
    state.catalogue = catalogue()
    state.lineup = lineup([])
    renderScreen()

    const pencil = within(row('Vestido midi satinado')).getByRole('button', { name: 'Editar Vestido midi satinado' }) as HTMLButtonElement
    pencil.focus()
    fireEvent.click(pencil)
    expect(sheet()).toBeTruthy()

    fireEvent.click(within(sheet()).getByRole('button', { name: 'Cerrar' }))
    await act(async () => {})

    expect(within(row('Vestido midi satinado')).getByRole('button', { name: 'Editar Vestido midi satinado' })).toBe(document.activeElement)
  })

  it('guarda el producto en unidades menores y repinta la fila', async () => {
    state.catalogue = catalogue()
    state.lineup = lineup([])
    renderScreen()

    fireEvent.click(within(row('Vestido midi satinado')).getByRole('button', { name: 'Editar Vestido midi satinado' }))
    const form = within(sheet()).getByRole('form', { name: 'Editar Vestido midi satinado' })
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
    expect(plain(document.querySelector('[data-slot="catalogue-table"]')?.textContent ?? '')).toContain('$ 149.900 COP')
  })

  // S5: the money is stated where the amount is read — a suffix inside the field, not a control.
  it('muestra la moneda como sufijo dentro del campo de precio', () => {
    state.catalogue = catalogue()
    state.lineup = lineup([])
    renderScreen()

    fireEvent.click(within(row('Vestido midi satinado')).getByRole('button', { name: 'Editar Vestido midi satinado' }))
    const form = within(sheet()).getByRole('form', { name: 'Editar Vestido midi satinado' })
    const group = form.querySelector('[data-slot="input-group"]') as HTMLElement
    expect(group).toBeTruthy()
    expect(plain(group.textContent)).toContain('COP')
    expect(group.querySelector('input')?.id).toBe((within(form).getByLabelText('Precio') as HTMLInputElement).id)
    expect(within(form).queryByRole('combobox')).toBeNull()
  })

  it('descarta los cambios y vuelve a lo guardado sin escribir nada', () => {
    state.catalogue = catalogue()
    state.lineup = lineup([])
    renderScreen()

    fireEvent.click(within(row('Vestido midi satinado')).getByRole('button', { name: 'Editar Vestido midi satinado' }))
    const form = within(sheet()).getByRole('form', { name: 'Editar Vestido midi satinado' })
    fireEvent.change(within(form).getByLabelText('Nombre'), { target: { value: 'Otra cosa' } })
    fireEvent.change(within(form).getByLabelText('Cantidad'), { target: { value: '99' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Descartar cambios' }))

    expect((within(form).getByLabelText('Nombre') as HTMLInputElement).value).toBe('Vestido midi satinado')
    expect((within(form).getByLabelText('Cantidad') as HTMLInputElement).value).toBe('6')
    expect(state.updates).toEqual([])
  })

  // The backend refuses to edit an archived product (`product-archived`), so the screen does not
  // offer a save it knows will be refused; it says why and offers the transition that exists.
  it('no deja editar un producto archivado', () => {
    state.catalogue = catalogue()
    state.lineup = lineup([])
    renderScreen()

    fireEvent.click(within(row('Blazer largo oversize')).getByRole('button', { name: 'Editar Blazer largo oversize' }))
    const form = within(sheet()).getByRole('form', { name: 'Editar Blazer largo oversize' })
    expect((within(form).getByLabelText('Nombre') as HTMLInputElement).disabled).toBe(true)
    expect(within(form).queryByRole('button', { name: 'Guardar' })).toBeNull()
    expect(within(form).queryByRole('button', { name: 'Archivar' })).toBeNull()
    expect(within(sheet()).getByText(/no se puede editar/)).toBeTruthy()
  })

  // S5: creating opens the same form, empty, and the screen never implies the new product is already
  // in the list.
  it('crea un producto que entra al catálogo y no a la lista', async () => {
    state.catalogue = catalogue()
    state.lineup = lineup([])
    renderScreen()

    fireEvent.click(screen.getByRole('button', { name: 'Nuevo' }))
    const form = within(sheet()).getByRole('form', { name: 'Nuevo producto' })
    expect((within(form).getByLabelText('Nombre') as HTMLInputElement).value).toBe('')
    expect(plain(sheet().textContent)).toContain('no se ofrece')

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
    // It entered the catalogue and is not in the list on its own (S5).
    expect(state.adds).toEqual([])
    expect(plain(document.querySelector('[data-slot="catalogue-table"]')?.textContent ?? '')).toContain('Peluche Sencillo')
    expect(plain(document.querySelector('[data-slot="lineup-rail"]')?.textContent ?? '')).not.toContain('Peluche Sencillo')
  })

  // The project's pending idiom: Button + Spinner + disabled, and no `isPending` prop.
  it('deshabilita el guardado con su Spinner mientras escribe', async () => {
    state.catalogue = []
    state.lineup = lineup([])
    let release = () => {}
    state.hold = new Promise<void>(resolve => { release = resolve })
    renderScreen()

    fireEvent.click(screen.getByRole('button', { name: 'Crear el primer producto' }))
    const form = within(sheet()).getByRole('form', { name: 'Nuevo producto' })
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
    expect(within(sheet()).getByRole('form', { name: 'Editar Peluche Sencillo' })).toBeTruthy()
  })
})

describe('catálogo — los rechazos', () => {
  // S7: a refusal paints the mapped sentence, keeps every field the operator filled and says whether
  // asking again is safe. The sentence is the backend's code, not a second wording.
  it('pinta la frase del código y conserva lo cargado', async () => {
    state.catalogue = catalogue()
    state.lineup = lineup([])
    state.rejection = { on: 'update', code: 'product-name-required' }
    renderScreen()

    fireEvent.click(within(row('Vestido midi satinado')).getByRole('button', { name: 'Editar Vestido midi satinado' }))
    const form = within(sheet()).getByRole('form', { name: 'Editar Vestido midi satinado' })
    fireEvent.change(within(form).getByLabelText('Nombre'), { target: { value: 'Vestido' } })
    fireEvent.change(within(form).getByLabelText('Cantidad'), { target: { value: '9' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Guardar' }))
    await act(async () => {})

    const alert = screen.getByRole('alert')
    expect(alert.textContent).toContain(productMessage('product-name-required'))
    expect(alert.textContent).toMatch(/volvé a intentar/i)
    expect((within(form).getByLabelText('Nombre') as HTMLInputElement).value).toBe('Vestido')
    expect((within(form).getByLabelText('Cantidad') as HTMLInputElement).value).toBe('9')
    // The stored row is unchanged behind the sheet: the refusal wrote nothing.
    expect(plain(document.querySelector('[data-slot="catalogue-table"]')?.textContent ?? '')).toContain('$ 159.900 COP')
  })

  // A refused bulk write keeps the table, the selection and the operator's place: the alert says which
  // product it was about and nothing else changes.
  it('pinta el rechazo de una acción en bloque sin mover la tabla', async () => {
    state.catalogue = catalogue()
    state.lineup = lineup([])
    state.rejection = { on: 'add', code: 'product-not-found' }
    renderScreen()

    fireEvent.click(check('Vestido midi satinado'))
    fireEvent.click(within(bulkBar()).getByRole('button', { name: 'Enviar 1 al live' }))
    await act(async () => {})

    const alert = screen.getByRole('alert')
    expect(alert.textContent).toContain(productMessage('product-not-found'))
    // The operator's place: the table is still there, the row did not move, and the selection stands.
    expect(row('Vestido midi satinado')).toBeTruthy()
    expect(within(bulkBar()).getByText('1 seleccionado')).toBeTruthy()
    expect(plain(rail().textContent)).not.toContain('Vestido midi satinado')
  })
})

describe('catálogo — vacíos y archivados', () => {
  it('dice que el catálogo está vacío y ofrece crear el primero', () => {
    state.catalogue = []
    state.lineup = lineup([])
    renderScreen()

    expect(screen.getByText(/Tu catálogo está vacío/)).toBeTruthy()
    expect(screen.queryByRole('table')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Crear el primer producto' }))

    expect(within(sheet()).getByRole('form', { name: 'Nuevo producto' })).toBeTruthy()
    expect(state.creates).toEqual([])
  })

  // A catalogue whose products are all archived is not an empty catalogue: what is missing is a
  // restore, and saying "creá el primero" here would be false.
  it('no llama vacío a un catálogo que sólo tiene archivados', () => {
    state.catalogue = catalogue().map(product => ({ ...product, active: false, archivedAt: at }))
    state.lineup = lineup([])
    renderScreen()

    expect(screen.queryByText(/Tu catálogo está vacío/)).toBeNull()
    expect(screen.getByText(/No tenés productos vigentes/)).toBeTruthy()
    expect(within(table()).getAllByRole('row').slice(1)).toHaveLength(3)
  })

  // An archived product is history: it is read, never added to the list — the bulk bar says so by
  // counting it out of «Sumar».
  it('no deja sumar un archivado a la lista', () => {
    state.catalogue = catalogue()
    state.lineup = lineup([])
    renderScreen()

    fireEvent.click(check('Blazer largo oversize'))

    expect((within(bulkBar()).getByRole('button', { name: 'Enviar 0 al live' }) as HTMLButtonElement).disabled).toBe(true)
    expect(within(bulkBar()).queryByRole('button', { name: 'Archivar' })).toBeNull()
    expect(within(bulkBar()).queryByRole('button', { name: 'Restaurar' })).toBeNull()
  })
})

describe('catálogo — enviar todos', () => {
  // L6: the block action fills the list with what is missing, and says what it did instead of leaving
  // the operator to count rows.
  // L28: «Enviar todos» se fue. Marcar todo y enviar hace lo mismo sin un segundo camino que explique
  // el mismo resultado con otras palabras, y el conteo de la barra ya dice cuántos va a mover.
  it('envía al live lo que se marca, con la casilla del encabezado', async () => {
    state.catalogue = catalogue()
    state.lineup = lineup(['p2'])
    renderScreen()

    fireEvent.click(screen.getByRole('checkbox', { name: 'Seleccionar todos los productos' }))
    fireEvent.click(within(bulkBar()).getByRole('button', { name: 'Enviar 1 al live' }))
    await act(async () => {})

    expect(state.adds).toEqual(['p1'])
    expect(plain(rail().textContent)).toContain('Faja moldeadora alta')
  })

  // Y sin live el mismo botón nombra el live igual, porque la lista es la del próximo.
  it('sin live envía a la lista del próximo', async () => {
    state.catalogue = catalogue()
    state.lineup = lineup(['p2'], null)
    renderScreen()

    fireEvent.click(check('Faja moldeadora alta'))
    fireEvent.click(within(bulkBar()).getByRole('button', { name: 'Enviar 1 al live' }))
    await act(async () => {})

    expect(state.adds).toEqual(['p1'])
  })
})

describe('catálogo — el riel no reordena', () => {
  // The human's correction: the list is read in the order it was saved and the rail promises nothing
  // else. What it does is choose what enters the list, take one entry out and empty it whole.
  it('no ofrece flechas y lee la lista en el orden en que se guardó', () => {
    state.catalogue = catalogue()
    state.lineup = lineup(['p2', 'p1'])
    renderScreen()

    // No control of the rail moves an entry, under any name.
    expect(within(rail()).queryByRole('button', { name: /subir|bajar|mover/i })).toBeNull()
    expect(within(rail()).getAllByRole('button')
      .map(button => button.getAttribute('aria-label') ?? plain(button.textContent)))
      .toEqual([
        'Quitar Vestido midi satinado de la lista',
        'Quitar Faja moldeadora alta de la lista',
        'Vaciar la lista',
      ])
    // The order is the list's own, and no sentence promises to change it.
    expect(railOrder()).toEqual(['Vestido midi satinado', 'Faja moldeadora alta'])
    expect(plain(rail().textContent)).not.toMatch(/flecha|↑|↓|mové|mover/i)
  })

  // What the rail still writes: one `lineup:remove` per product, quitar and vaciar. Nothing reorders.
  it('quita y vacía sin pedirle a la lista que cambie de orden', async () => {
    state.catalogue = catalogue()
    state.lineup = lineup(['p2', 'p1'])
    renderScreen()

    fireEvent.click(within(railEntry('Faja moldeadora alta')).getByRole('button', { name: 'Quitar Faja moldeadora alta de la lista' }))
    await act(async () => {})
    expect(railOrder()).toEqual(['Vestido midi satinado'])

    fireEvent.click(within(rail()).getByRole('button', { name: 'Vaciar la lista' }))
    await act(async () => {})

    expect(state.removes).toEqual(['p1', 'p2'])
    expect(screen.getByText(/La lista de este live está vacía/)).toBeTruthy()
    // The catalogue is untouched by either write.
    expect(within(table()).getAllByRole('row').slice(1)).toHaveLength(3)
  })
})

describe('catálogo — teclado y ventana angosta', () => {
  // Everything the mouse can mark is a native control the keyboard reaches, with the focus ring the
  // primitives paint.
  it('da a la selección y al lápiz controles con foco visible', () => {
    state.catalogue = catalogue()
    state.lineup = lineup([])
    renderScreen()

    const box = check('Faja moldeadora alta')
    expect(box.getAttribute('role')).toBe('checkbox')
    box.focus()
    expect(box.className).toContain('focus-visible:ring-3')

    fireEvent.click(box)
    for (const name of ['Enviar 1 al live', 'Limpiar']) {
      const button = within(bulkBar()).getByRole('button', { name })
      button.focus()
      expect(document.activeElement).toBe(button)
      expect(button.className).toContain('focus-visible:ring-3')
    }

    const pencil = within(row('Vestido midi satinado')).getByRole('button', { name: 'Editar Vestido midi satinado' })
    pencil.focus()
    expect(document.activeElement).toBe(pencil)
    expect(pencil.className).toContain('focus-visible:ring-3')

    const archive = within(row('Vestido midi satinado')).getByRole('button', { name: 'Archivar Vestido midi satinado' })
    archive.focus()
    expect(document.activeElement).toBe(archive)
    expect(archive.className).toContain('focus-visible:ring-3')
  })

  // The artboard's tradeoff: this direction costs width. Below the panel's stacking breakpoint the
  // table and the rail stack, the table first, and the page scrolls.
  it('apila la tabla y el riel bajo el ancho del panel', () => {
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
    state.lineup = lineup(['p2'])
    renderScreen()

    const board = document.querySelector('[data-slot="catalogue-board"]') as HTMLElement
    expect(board.className.split(/\s+/)).toContain('grid-cols-1')
    // Both parts are still there and still usable, not hidden behind a toggle.
    expect(row('Faja moldeadora alta')).toBeTruthy()
    expect(within(rail()).getByText('Vestido midi satinado')).toBeTruthy()
  })
})