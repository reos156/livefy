import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { CatalogueProductView, LineupView, ProductView } from './lib/product-api'
import { productMessage } from './lib/product-api'

// P3 (issue #76), L2: the catalogue screen as a two-lane board — the catalogue on the left, the shop's
// list on the right with the offer pinned at the top — and the product's detail over the board in a
// sheet. What is proven here is the screen's own promise: the waiting state before the queries
// answer, the cards and their actions, the four moves between the lanes (with a button each, so
// dragging is never the only path), «Enviar todos», the editable detail, the three states as
// readings, the refusal that keeps the operator's place, the keyboard and the narrow window. The
// visual result and the acceptance are the human's (S7).
//
// S8 (L12) gives the right lane two readings of one lane: «En este live» while a transmission is being
// read, «Lista preparada» while none is — the shop's list for the next live, which is exactly what the
// catalogue is for. Assembling it is preparation, so adding, removing, sending everything and dragging
// work in both readings; what still needs a transmission is offering (S8.4).

const at = 1_700_000_000_000

const state = vi.hoisted(() => ({
  // What `products:catalogue` answers. `undefined` is the state before the query has answered, which
  // is a wait and never an empty board.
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
  offers: [] as { call: string; productId: string }[],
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
      if (name === 'products:activate' || name === 'products:deactivate') {
        state.offers.push({ call: name, productId })
        if (state.rejection?.on === (name === 'products:activate' ? 'activate' : 'deactivate')) {
          throw refused(state.rejection.code)
        }
        const on = name === 'products:activate'
        for (const row of rows()) if (on && row.active && row.productId !== productId) patch(row.productId, { active: false })
        return patch(productId, { active: on })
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

import { DROP_TARGETS, dropIntent, CatalogueScreen } from './catalogue'

// Intl groups the Colombian way with a non-breaking space; the assertions read it as an ordinary
// space so they fail on the number, not on the ICU version.
const plain = (value: string | null) => (value ?? '').replace(/\u00a0/g, ' ')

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

/** The live's list while `liveId` is the transmission in progress: nothing, by default. */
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
    offers: [],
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

/** The lane of everything the shop administers. */
function catalogueLane(): HTMLElement {
  return screen.getByRole('region', { name: 'Catálogo' })
}

/**
 * The right lane, with the offer pinned inside it. It is one lane with two readings (S8): «En este
 * live» while a live is being read, «Lista preparada» while none is, and neither is claimed while the
 * list is still being read.
 */
function liveLane(): HTMLElement {
  return screen.getByRole('region', { name: /(En este live|Lista preparada|La lista)/ })
}

/** The card of one product, found by the name it shows, inside the lane it belongs to. */
function card(lane: 'catálogo' | 'live', name: string): HTMLElement {
  return within(lane === 'catálogo' ? catalogueLane() : liveLane()).getByRole('article', { name })
}

/** The pinned offer slot, which is where the offered product lives. */
function offerSlot(): HTMLElement {
  return screen.getByRole('region', { name: 'Oferta fijada' })
}

/** The product's editable detail, over the board. */
function sheet(): HTMLElement {
  return screen.getByRole('dialog')
}

describe('tablero — la espera', () => {
  // S1: `undefined` is not empty. Nothing has answered yet, so nothing is invented — each lane says
  // it is reading instead of painting an empty catalogue or an empty live.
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
    expect(screen.queryByText(/Tu catálogo está vacío/)).toBeNull()
    expect(screen.queryByText(/La lista de este live está vacía/)).toBeNull()
    expect(screen.queryByText('Sin live en curso')).toBeNull()
    expect(screen.queryAllByRole('article')).toHaveLength(0)
    // Nothing can be sent before the list is known, and the button says nothing it cannot know.
    expect((within(catalogueLane()).getByRole('button', { name: 'Enviar todos' }) as HTMLButtonElement).disabled).toBe(true)
  })

  // The two queries are read by different lanes: the catalogue that arrived paints its cards while
  // the list is still being read, and the live's lane says it is waiting instead of claiming there
  // is no live.
  it('espera a la lista del live aunque el catálogo ya haya llegado', () => {
    state.catalogue = catalogue()
    state.lineup = undefined
    renderScreen()

    expect(card('catálogo', 'Faja moldeadora alta')).toBeTruthy()
    expect(screen.getByText('Buscando la lista del live…')).toBeTruthy()
    expect(plain(liveLane().textContent)).not.toContain('No hay un live en curso')
    expect(screen.queryByText('Sin live en curso')).toBeNull()
  })
})

describe('tablero — los carriles', () => {
  // S6: the catalogue and the live's list are read at the same time, one lane each. The left lane is
  // the catalogue — the whole catalogue, which is what the lane's count says — and the right lane is
  // the selection; a product that is in both reads the same membership chip in both, and only the
  // live's card carries the action that would take it out of the list.
  it('muestra el catálogo y la lista del live a la vez', () => {
    state.catalogue = catalogue()
    state.lineup = lineup(['p2'])
    renderScreen()

    expect(card('catálogo', 'Faja moldeadora alta')).toBeTruthy()
    expect(card('catálogo', 'Vestido midi satinado')).toBeTruthy()
    expect(card('catálogo', 'Blazer largo oversize')).toBeTruthy()
    expect(card('live', 'Vestido midi satinado')).toBeTruthy()

    // The lane header counts what each one holds, and the list says it empties with the live.
    expect(plain(within(catalogueLane()).getByText(/productos/).textContent)).toBe('2 productos · 1 archivado')
    expect(plain(within(liveLane()).getByText(/de 2/).textContent)).toBe('1 de 2 · se vacía al terminar')
  })

  // S6 and the artboard: price with its currency code and the state chip on the top row, the name,
  // the description, the units as a chip, then the actions behind a hairline.
  it('dibuja la tarjeta como el artboard', () => {
    state.catalogue = catalogue()
    state.lineup = lineup(['p2'])
    renderScreen()

    const one = card('catálogo', 'Faja moldeadora alta')
    expect(plain(within(one).getByText(/89\.900/).textContent)).toContain('COP')
    expect(plain(within(one).getByText('En catálogo').textContent)).toBe('En catálogo')
    expect(within(one).getByRole('heading', { name: 'Faja moldeadora alta' })).toBeTruthy()
    expect(within(one).getByText('Control suave, tallas S a XL')).toBeTruthy()
    expect(plain(within(one).getByText('24 unidades').textContent)).toBe('24 unidades')
    expect(within(one).getByRole('button', { name: /^Editar / })).toBeTruthy()
    expect(within(one).getByRole('button', { name: 'Archivar' })).toBeTruthy()
    expect(within(one).getByRole('button', { name: 'Sumar al live' })).toBeTruthy()

    // A product of this live reads its membership wherever it is drawn, and its catalogue card does
    // not offer an add the backend would answer with a no-op.
    const listedInCatalogue = card('catálogo', 'Vestido midi satinado')
    expect(plain(within(listedInCatalogue).getByText('En este live').textContent)).toBe('En este live')
    expect(within(listedInCatalogue).queryByRole('button', { name: 'Sumar al live' })).toBeNull()

    // The same card shape in the live lane, in its own state.
    const listedCard = card('live', 'Vestido midi satinado')
    expect(plain(within(listedCard).getByText('En este live').textContent)).toBe('En este live')
    expect(within(listedCard).getByRole('button', { name: 'Ofrecer' })).toBeTruthy()
  })

  // S6: the offer is not a column of its own — it is pinned above the live's lane, and it reads as
  // the one product the shop is offering.
  it('fija la oferta arriba del carril del live', () => {
    state.catalogue = offering('p1')
    state.lineup = lineup(['p1', 'p2'])
    renderScreen()

    const pinned = within(offerSlot()).getByRole('article', { name: 'Faja moldeadora alta' })
    expect(plain(within(pinned).getByText('En vivo').textContent)).toBe('En vivo')
    expect(within(pinned).getByRole('button', { name: 'Dejar de ofrecer' })).toBeTruthy()

    // The offered product is not repeated in the rest of the lane.
    const rest = within(liveLane()).getAllByRole('article')
    expect(rest).toHaveLength(2)
    expect(rest[1].textContent).toContain('Vestido midi satinado')
  })

  // S6/S8.4: what a transmission enables is offering, not choosing, so without a live the slot says
  // that instead of painting an offer nobody is watching — and the lane is the prepared list, not an
  // absence.
  it('sin live la oferta fija explica que no se puede ofrecer', () => {
    state.catalogue = offering('p1')
    state.lineup = lineup([], null)
    renderScreen()

    expect(plain(offerSlot().textContent)).toContain('No hay un live en curso')
    expect(within(liveLane()).queryByRole('list', { name: 'Productos de este live' })).toBeNull()
    expect(screen.queryByText(/Sin live no hay lista/)).toBeNull()
    expect(screen.getByRole('region', { name: 'Lista preparada' })).toBeTruthy()
  })

  // S3/L9: the archived products belong to the catalogue lane — they are the shop's history and the
  // way back — and they are never offerable.
  it('deja los archivados en el carril del catálogo y no los ofrece', () => {
    state.catalogue = catalogue()
    state.lineup = lineup([])
    renderScreen()

    const archived = card('catálogo', 'Blazer largo oversize')
    expect(plain(within(archived).getByText('Archivado').textContent)).toBe('Archivado')
    expect(within(archived).queryByRole('button', { name: 'Sumar al live' })).toBeNull()
    expect(within(archived).queryByRole('button', { name: 'Ofrecer' })).toBeNull()
    // Nothing to drag either: the move it would make is the one the backend refuses.
    expect(within(archived).queryByRole('button', { name: /Arrastrar/ })).toBeNull()
    // It is still reachable: the detail opens over the board and offers the way back.
    expect(within(archived).getByRole('button', { name: /^Editar / })).toBeTruthy()
    expect(within(archived).getByRole('button', { name: 'Restaurar' })).toBeTruthy()
  })

  it('dice que el catálogo está vacío y ofrece crear el primero', () => {
    state.catalogue = []
    state.lineup = lineup([])
    renderScreen()

    expect(screen.getByText(/Tu catálogo está vacío/)).toBeTruthy()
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
    expect(within(catalogueLane()).getByText(/No tenés productos vigentes/)).toBeTruthy()
  })
})

describe('tablero — los cuatro movimientos', () => {
  // S6: each move is a button, so a mouse and a keyboard both have a path that is not a drag.
  it('suma un producto del catálogo al live', async () => {
    state.catalogue = catalogue()
    state.lineup = lineup([])
    renderScreen()

    fireEvent.click(within(card('catálogo', 'Vestido midi satinado')).getByRole('button', { name: 'Sumar al live' }))
    await act(async () => {})

    expect(state.adds).toEqual(['p2'])
    expect(card('live', 'Vestido midi satinado')).toBeTruthy()
  })

  it('quita un producto del live sin sacarlo del catálogo', async () => {
    state.catalogue = catalogue()
    state.lineup = lineup(['p2'])
    renderScreen()

    fireEvent.click(within(card('live', 'Vestido midi satinado')).getByRole('button', { name: 'Quitar del live' }))
    await act(async () => {})

    expect(state.removes).toEqual(['p2'])
    expect(within(liveLane()).queryByRole('article', { name: 'Vestido midi satinado' })).toBeNull()
    expect(card('catálogo', 'Vestido midi satinado')).toBeTruthy()
  })

  it('ofrece un producto de la lista y lo fija arriba', async () => {
    state.catalogue = catalogue()
    state.lineup = lineup(['p2'])
    renderScreen()

    fireEvent.click(within(card('live', 'Vestido midi satinado')).getByRole('button', { name: 'Ofrecer' }))
    await act(async () => {})

    expect(state.offers).toEqual([{ call: 'products:activate', productId: 'p2' }])
    const pinned = within(offerSlot()).getByRole('article', { name: 'Vestido midi satinado' })
    expect(plain(within(pinned).getByText('En vivo').textContent)).toBe('En vivo')
  })

  it('deja de ofrecer sin sacar el producto de la lista', async () => {
    state.catalogue = offering('p1')
    state.lineup = lineup(['p1'])
    renderScreen()

    fireEvent.click(within(card('live', 'Faja moldeadora alta')).getByRole('button', { name: 'Dejar de ofrecer' }))
    await act(async () => {})

    expect(state.offers).toEqual([{ call: 'products:deactivate', productId: 'p1' }])
    // Still listed, and the slot is empty again.
    expect(within(liveLane()).getByRole('article', { name: 'Faja moldeadora alta' })).toBeTruthy()
    expect(within(offerSlot()).queryByRole('article')).toBeNull()
    expect(plain(offerSlot().textContent)).toContain('Nada se está ofreciendo')
  })

})

describe('tablero — arrastrar y soltar', () => {
  // S6: dragging is a second path, and the board decides what each drop means. The mapping is proven
  // here so a regression cannot turn a drop into a different write.
  it('traduce cada destino en su escritura', () => {
    const withLive = { live: true, canOffer: true }
    expect(dropIntent('catalogue', DROP_TARGETS.live, withLive)).toBe('add')
    expect(dropIntent('live', DROP_TARGETS.catalogue, withLive)).toBe('remove')
    expect(dropIntent('live', DROP_TARGETS.offer, withLive)).toBe('offer')
    // Dropping a card where it already is, or a catalogue card on the offer slot, is nothing: the
    // backend refuses an offer of a product that is not in the list, so the screen does not ask.
    expect(dropIntent('live', DROP_TARGETS.live, withLive)).toBeNull()
    expect(dropIntent('catalogue', DROP_TARGETS.catalogue, withLive)).toBeNull()
    expect(dropIntent('catalogue', DROP_TARGETS.offer, withLive)).toBeNull()
    // S8: assembling the list is preparation, so a catalogue card dropped in the lane still adds and a
    // listed card still goes back — with no live as well. What a transmission enables is the offer.
    const withoutLive = { live: false, canOffer: true }
    expect(dropIntent('catalogue', DROP_TARGETS.live, withoutLive)).toBe('add')
    expect(dropIntent('live', DROP_TARGETS.catalogue, withoutLive)).toBe('remove')
    expect(dropIntent('live', DROP_TARGETS.offer, withoutLive)).toBeNull()
    // A drop outside every lane writes nothing.
    expect(dropIntent('catalogue', null, withLive)).toBeNull()
    expect(dropIntent('catalogue', null, withoutLive)).toBeNull()
  })

  // The keyboard path of a drag: the handle is a real button, focused with the tab key, and dnd-kit's
  // instructions say how to pick up, move and drop.
  it('da a cada tarjeta una manija que el teclado puede usar', () => {
    state.catalogue = catalogue()
    state.lineup = lineup([])
    renderScreen()

    const grip = within(card('catálogo', 'Faja moldeadora alta')).getByRole('button', { name: 'Arrastrar Faja moldeadora alta' })
    expect(grip.tagName).toBe('BUTTON')
    expect(grip.getAttribute('tabindex')).toBe('0')
    expect(grip.getAttribute('aria-roledescription')).toBe('draggable')
    const instructions = document.getElementById(grip.getAttribute('aria-describedby') ?? '')
    expect(plain(instructions?.textContent ?? '')).toContain('espacio')

    // And the card keeps its button, so the drag is never the only way to move it.
    expect(within(card('catálogo', 'Faja moldeadora alta')).getByRole('button', { name: 'Sumar al live' })).toBeTruthy()
  })
})

describe('tablero — enviar todos', () => {
  // S6/L6: the block action of the catalogue lane fills the list with what is missing, and says what
  // it did instead of leaving the operator to count cards.
  it('suma lo que falta y dice cuántos sumó', async () => {
    state.catalogue = catalogue()
    state.lineup = lineup(['p2'])
    renderScreen()

    fireEvent.click(within(catalogueLane()).getByRole('button', { name: 'Enviar todos' }))
    await act(async () => {})

    expect(state.sends).toHaveLength(1)
    const report = screen.getByText('Sumamos 1 producto al live.')
    expect(report.getAttribute('role')).toBe('status')
    expect(within(liveLane()).getByRole('article', { name: 'Faja moldeadora alta' })).toBeTruthy()
  })

  it('dice que no faltaba nada cuando ya estaba todo', async () => {
    state.catalogue = catalogue()
    state.lineup = lineup(['p1', 'p2'])
    renderScreen()

    fireEvent.click(within(catalogueLane()).getByRole('button', { name: 'Enviar todos' }))
    await act(async () => {})

    expect(plain(screen.getByText('No faltaba nada: el live ya tenía todo el catálogo.').textContent)).toBe('No faltaba nada: el live ya tenía todo el catálogo.')
  })

})

describe('tablero — la lista se prepara sin live', () => {
  // S8/L12: el humano miraba el tablero sin live y leía una restricción que no tiene sentido, porque
  // la lista es justamente lo que se prepara en el catálogo antes del live. Sumar y quitar son
  // preparación, así que sin live están habilitados y llaman al backend.
  it('suma y quita sin live, porque la lista es la preparada', async () => {
    state.catalogue = catalogue()
    state.lineup = lineup([], null)
    renderScreen()

    const add = within(card('catálogo', 'Faja moldeadora alta')).getByRole('button', { name: 'Sumar al live' }) as HTMLButtonElement
    expect(add.disabled).toBe(false)
    // No queda ninguna razón de «no hay live» colgada del control.
    expect(add.getAttribute('aria-describedby') ?? '').not.toContain('catalogue-no-live-reason')

    fireEvent.click(add)
    await act(async () => {})
    expect(state.adds).toEqual(['p1'])
    // La tarjeta entra al carril derecho, que sin live es la lista preparada.
    expect(card('live', 'Faja moldeadora alta')).toBeTruthy()

    fireEvent.click(within(card('live', 'Faja moldeadora alta')).getByRole('button', { name: 'Quitar del live' }))
    await act(async () => {})
    expect(state.removes).toEqual(['p1'])
    expect(within(liveLane()).queryByRole('article', { name: 'Faja moldeadora alta' })).toBeNull()
  })

  // S8.1: «Enviar todos» es la acción de bloque con la que se arma la lista, así que sin live también
  // funciona, y su reporte nombra la lista que llenó en vez de un live que no existe.
  it('envía todo el catálogo sin live y dice cuántos sumó a la lista preparada', async () => {
    state.catalogue = catalogue()
    state.lineup = lineup(['p2'], null)
    renderScreen()

    const send = within(catalogueLane()).getByRole('button', { name: 'Enviar todos' }) as HTMLButtonElement
    expect(send.disabled).toBe(false)
    expect(send.getAttribute('aria-describedby')).toBeNull()

    fireEvent.click(send)
    await act(async () => {})

    expect(state.sends).toHaveLength(1)
    const report = screen.getByText('Sumamos 1 producto a tu lista preparada.')
    expect(report.getAttribute('role')).toBe('status')
    expect(card('live', 'Faja moldeadora alta')).toBeTruthy()
  })

  // S8.2: sin live el carril derecho no es un carril vacío de razón: es la lista preparada de la
  // tienda, la que el próximo live va a usar, y el encabezado lo dice.
  it('nombra el carril derecho como la lista preparada del próximo live', () => {
    state.catalogue = catalogue()
    state.lineup = lineup(['p2'], null)
    renderScreen()

    const lane = screen.getByRole('region', { name: 'Lista preparada' })
    expect(within(lane).getByRole('heading', { name: 'Lista preparada' })).toBeTruthy()
    expect(plain(lane.textContent)).toContain('1 de 2')
    expect(plain(lane.textContent)).toContain('lista preparada de tu tienda')
    // S8.3: lo que pasa al terminar el live se dice — la lista se vacía — en vez de insinuarse.
    expect(plain(lane.textContent)).toContain('el próximo live arranca con ella y la vacía cuando termina')
  })

  it('dice que la lista preparada está vacía sin decir que no hay lista', () => {
    state.catalogue = catalogue()
    state.lineup = lineup([], null)
    renderScreen()

    expect(screen.queryByText(/Sin live no hay lista/i)).toBeNull()
    expect(screen.getByText(/Tu lista preparada está vacía/)).toBeTruthy()
  })

  // S8.1: el arrastre tampoco es de la transmisión. La manija existe y soltar en el carril es «sumar»
  // con o sin live; jsdom no tiene layout, así que lo que se prueba es la manija y el mapeo del
  // destino, que es lo que decide la escritura (L11).
  it('deja arrastrar una tarjeta del catálogo al carril del live sin live', () => {
    state.catalogue = catalogue()
    state.lineup = lineup([], null)
    renderScreen()

    expect(within(card('catálogo', 'Faja moldeadora alta')).getByRole('button', { name: 'Arrastrar Faja moldeadora alta' })).toBeTruthy()
    expect(dropIntent('catalogue', DROP_TARGETS.live, { live: false, canOffer: true })).toBe('add')
  })

  // S8.4: ofrecer es lo único que necesita una transmisión. Sin live el control queda deshabilitado con
  // su razón legible, y soltar sobre la oferta fija no escribe nada.
  it('deja ofrecer deshabilitado con su razón y el destino de la oferta sin efecto', () => {
    state.catalogue = offering('p1')
    state.lineup = lineup(['p1', 'p2'], null)
    renderScreen()

    const offer = within(card('live', 'Vestido midi satinado')).getByRole('button', { name: 'Ofrecer' }) as HTMLButtonElement
    expect(offer.disabled).toBe(true)
    const [reasonId] = (offer.getAttribute('aria-describedby') ?? '').split(' ')
    expect(plain(document.getElementById(reasonId)?.textContent ?? '')).toContain('No hay un live en curso, así que nada se puede ofrecer')
    expect(dropIntent('live', DROP_TARGETS.offer, { live: false, canOffer: true })).toBeNull()
    // La oferta guardada en los datos no se pinta sin live: nadie la está viendo.
    expect(within(offerSlot()).queryByRole('article')).toBeNull()
  })
})

describe('tablero — el detalle sobre el tablero', () => {
  // S6/L7: editing stays in the catalogue, over the board and without leaving it.
  it('abre el detalle en una hoja sobre el tablero', () => {
    state.catalogue = catalogue()
    state.lineup = lineup([])
    renderScreen()

    fireEvent.click(within(card('catálogo', 'Vestido midi satinado')).getByRole('button', { name: /^Editar / }))

    const form = within(sheet()).getByRole('form', { name: 'Editar Vestido midi satinado' })
    expect((within(form).getByLabelText('Nombre') as HTMLInputElement).value).toBe('Vestido midi satinado')
    // The board is still painted behind the sheet: the operator never left it.
    expect(document.querySelector('[data-slot="catalogue-board"]')?.textContent).toContain('Faja moldeadora alta')
  })

  it('guarda el producto en unidades menores y repinta la tarjeta', async () => {
    state.catalogue = catalogue()
    state.lineup = lineup([])
    renderScreen()

    fireEvent.click(within(card('catálogo', 'Vestido midi satinado')).getByRole('button', { name: /^Editar / }))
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
    // The card repaints the stored row, behind the sheet that is still open on it.
    expect(plain(document.body.textContent)).toContain('$ 149.900 COP')
  })

  // S5: the money is stated where the amount is read — a suffix inside the field, not a control.
  it('muestra la moneda como sufijo dentro del campo de precio', () => {
    state.catalogue = catalogue()
    state.lineup = lineup([])
    renderScreen()

    fireEvent.click(within(card('catálogo', 'Vestido midi satinado')).getByRole('button', { name: /^Editar / }))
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

    fireEvent.click(within(card('catálogo', 'Vestido midi satinado')).getByRole('button', { name: /^Editar / }))
    const form = within(sheet()).getByRole('form', { name: 'Editar Vestido midi satinado' })
    fireEvent.change(within(form).getByLabelText('Nombre'), { target: { value: 'Otra cosa' } })
    fireEvent.change(within(form).getByLabelText('Cantidad'), { target: { value: '99' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Descartar cambios' }))

    expect((within(form).getByLabelText('Nombre') as HTMLInputElement).value).toBe('Vestido midi satinado')
    expect((within(form).getByLabelText('Cantidad') as HTMLInputElement).value).toBe('6')
    expect(state.updates).toEqual([])
  })

  // S3/L9: archiving keeps the row. It leaves the living catalogue for the archived ones, in the
  // same lane, and the sheet stays open on what was archived.
  it('archiva el producto elegido y lo deja entre los archivados', async () => {
    state.catalogue = catalogue()
    state.lineup = lineup([])
    renderScreen()

    fireEvent.click(within(card('catálogo', 'Faja moldeadora alta')).getByRole('button', { name: 'Archivar' }))
    await act(async () => {})

    expect(state.archives).toEqual(['p1'])
    const archived = card('catálogo', 'Faja moldeadora alta')
    expect(plain(within(archived).getByText('Archivado').textContent)).toBe('Archivado')
    expect(within(archived).queryByRole('button', { name: 'Sumar al live' })).toBeNull()
  })

  // S3: restoring is not offering. The row comes back to the living catalogue, still not on offer.
  it('restaura un archivado desde la tarjeta que lo conserva', async () => {
    state.catalogue = catalogue()
    state.lineup = lineup([])
    renderScreen()

    fireEvent.click(within(card('catálogo', 'Blazer largo oversize')).getByRole('button', { name: 'Restaurar' }))
    await act(async () => {})

    expect(state.restores).toEqual(['p3'])
    const restored = card('catálogo', 'Blazer largo oversize')
    expect(plain(within(restored).getByText('En catálogo').textContent)).toBe('En catálogo')
    expect(plain(restored.textContent)).not.toContain('En vivo')
    expect(state.offers).toEqual([])
  })

  // The backend refuses to edit an archived product (`product-archived`), so the screen does not
  // offer a save it knows will be refused; it says why and offers the transition that exists.
  it('no deja editar un producto archivado', () => {
    state.catalogue = catalogue()
    state.lineup = lineup([])
    renderScreen()

    fireEvent.click(within(card('catálogo', 'Blazer largo oversize')).getByRole('button', { name: /^Editar / }))
    const form = within(sheet()).getByRole('form', { name: 'Editar Blazer largo oversize' })
    expect((within(form).getByLabelText('Nombre') as HTMLInputElement).disabled).toBe(true)
    expect(within(form).queryByRole('button', { name: 'Guardar' })).toBeNull()
    expect(within(form).queryByRole('button', { name: 'Archivar' })).toBeNull()
    expect(within(sheet()).getByText(/no se puede editar/)).toBeTruthy()
  })

  // S4: creating opens the same form, empty, and the screen never implies the new product is on
  // offer — nor that it is already in this live's list.
  it('crea un producto que entra al catálogo y no al live', async () => {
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
    // It entered the catalogue, is not on offer, and is not in this live's list on its own (S5).
    expect(state.adds).toEqual([])
    expect(document.querySelector('[data-slot="catalogue-lane"]')?.textContent).toContain('Peluche Sencillo')
    expect(document.querySelector('[data-slot="lineup-lane"]')?.textContent ?? '').not.toContain('Peluche Sencillo')
    expect(document.querySelector('[data-slot="offer-slot"]')?.textContent ?? '').not.toContain('Peluche Sencillo')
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

describe('tablero — los rechazos', () => {
  // S7: a refusal paints the mapped sentence, keeps every field the operator filled and says
  // whether asking again is safe. The sentence is the backend's code, not a second wording.
  it('pinta la frase del código y conserva lo cargado', async () => {
    state.catalogue = catalogue()
    state.lineup = lineup([])
    state.rejection = { on: 'update', code: 'product-name-required' }
    renderScreen()

    fireEvent.click(within(card('catálogo', 'Vestido midi satinado')).getByRole('button', { name: /^Editar / }))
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
    expect(plain(document.body.textContent)).toContain('$ 159.900 COP')
  })

  // The product leaves the catalogue between the read and the click: the board maps that refusal and
  // keeps the card where it was, so the operator's place survives a refused write.
  it('pinta el rechazo de una escritura de la lista sin mover la tarjeta', async () => {
    state.catalogue = catalogue()
    state.lineup = lineup([])
    state.rejection = { on: 'add', code: 'product-not-found' }
    renderScreen()

    fireEvent.click(within(card('catálogo', 'Vestido midi satinado')).getByRole('button', { name: 'Sumar al live' }))
    await act(async () => {})

    const alert = screen.getByRole('alert')
    expect(alert.textContent).toContain(productMessage('product-not-found'))
    // The operator's place: both lanes are still there, and the card did not move.
    expect(card('catálogo', 'Vestido midi satinado')).toBeTruthy()
    expect(within(liveLane()).queryByRole('article', { name: 'Vestido midi satinado' })).toBeNull()
  })
})

describe('tablero — teclado y ventana angosta', () => {
  // S6: everything the mouse can do is a button the keyboard can reach, with a visible focus ring.
  it('da a cada acción de la tarjeta un botón con foco visible', () => {
    state.catalogue = catalogue()
    state.lineup = lineup(['p2'])
    renderScreen()

    // Each control names its product, so a lane of identical verbs is still unambiguous.
    for (const action of [/^Editar /, 'Archivar', 'Sumar al live']) {
      const button = within(card('catálogo', 'Faja moldeadora alta')).getByRole('button', { name: action })
      expect(button.tagName).toBe('BUTTON')
      // Focusable, and with the focus ring the primitives paint.
      button.focus()
      expect(document.activeElement).toBe(button)
      expect(button.className).toContain('focus-visible:ring-3')
    }
    for (const action of [/^Editar /, 'Archivar', 'Quitar del live']) {
      expect(within(card('live', 'Vestido midi satinado')).getByRole('button', { name: action })).toBeTruthy()
    }
  })

  // The artboard's tradeoff: this direction costs width. Below the panel's stacking breakpoint the
  // two lanes stack, catalogue first, and the page scrolls.
  it('apila los dos carriles bajo el ancho del panel', () => {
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
    // Both lanes are still there and still usable, not hidden behind a toggle.
    expect(card('catálogo', 'Faja moldeadora alta')).toBeTruthy()
    expect(card('live', 'Vestido midi satinado')).toBeTruthy()
  })
})