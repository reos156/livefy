import { describe, expect, it } from 'vitest'
import {
  catalogueFailure,
  formatPrice,
  LIVE_WITHOUT_PRODUCTS,
  liveStartRefusal,
  priceText,
  formatQuantity,
  lineupMessage,
  pesosText,
  priceMinorFromPesos,
  productFailure,
  productMessage,
  quantityFromText,
  quantityText,
} from './lib/product-api'

// P1 (issue #74), T4/T5: the two rules of the column that are not layout and not Convex — what a
// stored price reads like and what a refused write is told with. Both belong here instead of the
// panel's suite because neither needs a render: `panel.test.tsx` owns the column's behaviour.

// Intl groups the Colombian way with a non-breaking space after the symbol; the assertions read it
// as an ordinary space so they fail on the number, not on the ICU version.
const plain = (value: string) => value.replace(/\u00a0/g, ' ')

describe('products — the price the operator reads', () => {
  // S3: the ficha says the price, and it says it in pesos the operator recognises.
  it('formats minor units back into the pesos of the currency', () => {
    expect(plain(formatPrice(8_990_000, 'COP'))).toBe('$ 89.900')
    expect(plain(formatPrice(15_990_000, 'COP'))).toBe('$ 159.900')
  })

  // A price with cents is not rounded away: the operator reads what is stored.
  it('keeps the cents when the amount has them', () => {
    expect(plain(formatPrice(8_990_050, 'COP'))).toBe('$ 89.900,50')
  })

  // The symbol alone is not the money: `$` is COP, MXN and USD at once, so every price the screens
  // show carries its code at the end (S11).
  it('ends the price with the currency code', () => {
    expect(plain(priceText(2_500_000, 'COP'))).toBe('$ 25.000 COP')
    expect(plain(priceText(2_500_000, 'MXN'))).not.toBe(plain(priceText(2_500_000, 'COP')))
    expect(plain(priceText(2_500_000, 'COP'))).toMatch(/ COP$/)
  })

  // S7: the form states pesos and the wire carries integers in minor units.
  it('reads the pesos the operator types as integer minor units', () => {
    expect(priceMinorFromPesos('89.900')).toBe(8_990_000)
    expect(priceMinorFromPesos('89900')).toBe(8_990_000)
    expect(priceMinorFromPesos(' $ 1.234.567 ')).toBe(123_456_700)
    expect(priceMinorFromPesos('89.900,50')).toBe(8_990_050)
  })

  // A misread price is worse than a refusal: a decimal typed with a dot is not silently taken as
  // a different amount, and neither is an empty field or a zero.
  it('refuses what is not an amount of pesos', () => {
    for (const typed of ['', '   ', '0', 'abc', '8990.50', '89,9', '89.900,5', '-89.900']) {
      expect(priceMinorFromPesos(typed)).toBeNull()
    }
  })

  // Editing shows the stored price in the same notation the parser reads, so saving an untouched
  // form stores the same integer.
  it('round-trips a stored price through the text the form shows', () => {
    for (const minor of [1, 8_990_000, 8_990_050, 1_000_000_000]) {
      expect(pesosText(minor)).toBeTypeOf('string')
      expect(priceMinorFromPesos(pesosText(minor))).toBe(minor)
    }
  })
})

// S12: the units on hand are a count, not a price, so the notation has no cents and the reading
// names the unit. The bound is the backend's, mirrored here so the form can refuse before a round
// trip; the backend stays the authority.
describe('products — the units on hand', () => {
  it('reads a typed count as a whole number of units', () => {
    expect(quantityFromText('0')).toBe(0)
    expect(quantityFromText('12')).toBe(12)
    expect(quantityFromText('1.200')).toBe(1200)
    expect(quantityFromText(' 100000 ')).toBe(100_000)
  })

  // A fraction, a negative, a word and anything above the bound is not a count, so the form refuses
  // it instead of sending a number the backend would reject.
  it('refuses what is not a whole count within the bound', () => {
    for (const typed of ['', '   ', '1,5', '1.5', '-3', 'abc', '100.001']) {
      expect(quantityFromText(typed)).toBeNull()
    }
  })

  // Editing shows the stored count in the same notation the parser reads, so saving an untouched
  // form stores the same integer.
  it('round-trips a stored count through the text the form shows', () => {
    for (const units of [0, 1, 1_200, 100_000]) {
      expect(quantityText(units)).toBeTypeOf('string')
      expect(quantityFromText(quantityText(units))).toBe(units)
    }
  })

  // The ficha says how many units are on hand, with the singular written as one unit.
  it('names the units the ficha shows', () => {
    expect(plain(formatQuantity(0))).toBe('0 unidades')
    expect(plain(formatQuantity(1))).toBe('1 unidad')
    expect(plain(formatQuantity(12))).toBe('12 unidades')
    expect(plain(formatQuantity(100_000))).toBe('100.000 unidades')
  })
})

describe('products — what a refused write is told with', () => {
  // The backend publishes a closed set of codes; the screen owns every sentence (S7).
  it('names the field that was refused, in the operator’s words', () => {
    expect(productMessage('product-name-required')).toMatch(/nombre/i)
    expect(productMessage('product-price-invalid')).toMatch(/precio/i)
    expect(productMessage('product-quantity-invalid')).toMatch(/cantidad/i)
    expect(productMessage('product-archived')).toMatch(/archivado/i)
    // Every sentence says whether asking again is safe: this one needs a fix first, the archived
    // one cannot be recovered at all.
    expect(productMessage('product-name-required')).toMatch(/volvé a intentar/i)
    expect(productMessage('product-archived')).toMatch(/reintentar no lo recupera/i)
  })

  // S9.1 (L13): the backend refuses an offer when no transmission is reading, and the operator needs
  // that in their own words — including that asking again right now changes nothing.
  it('translates the refusal of an offer with no live behind it', () => {
    const message = productMessage('product-live-required')
    expect(message).toMatch(/live conectado y leyendo/i)
    expect(message).toMatch(/reintentar ahora no/i)
    // It travels like every other code: the payload becomes the sentence, never the fallback.
    const cause = Object.assign(new Error('rejected'), { data: { code: 'product-live-required' } })
    expect(productFailure(cause)).toBe(message)
  })

  it('turns a rejection payload into the sentence of its code', () => {
    const cause = Object.assign(new Error('rejected'), {
      data: { code: 'product-field-too-long', field: 'name' },
    })
    expect(productFailure(cause)).toBe(productMessage('product-field-too-long'))
  })

  // A code this build does not know, a server error, or a failure with no payload at all still
  // answers with a sentence — and with one that says the typed input is not lost.
  it('falls back to a sentence that keeps the input safe for an unknown cause', () => {
    for (const cause of [new Error('boom'), { data: { code: 'product-who-knows' } }, null, undefined]) {
      const message = productFailure(cause)
      expect(message).toMatch(/No pudimos guardar el producto/)
      expect(message).toMatch(/probá de nuevo/i)
    }
  })
})

// P3 (issue #76), L3: the column's writes can be refused with the live's list code too — the one it can
// actually reach is offering a product that is not in this live's list (S4) — so the column's mapper
// translates it instead of reading as the generic fallback. S8 (L12) removed the other code the list
// once published: preparing the list needs no live, so `lineup-no-live` is not a refusal the backend
// can raise any more and neither mapper keeps a sentence for it.
describe('products — the refusals of the live’s list', () => {
  it('translates the code the list still publishes in the operator’s words', () => {
    // S4: the sentence names what is missing and the step that fixes it.
    expect(lineupMessage('product-not-in-lineup')).toMatch(/no está en la lista de este live/i)
    expect(lineupMessage('product-not-in-lineup')).toMatch(/Sumalo primero/i)
  })

  it('tells a refused offer of a product outside the list with that sentence', () => {
    const cause = Object.assign(new Error('rejected'), { data: { code: 'product-not-in-lineup' } })
    expect(productFailure(cause)).toBe(lineupMessage('product-not-in-lineup'))
  })

  // G1 (issue #84), S3: the start of the reading is refused when the live's list is empty, and the
  // code travels like every other refusal. The sentence is exported and shared (S5): the viewer's
  // alert and this map paint one sentence, never two copies of it.
  it('maps the refusal of a live with an empty list to the sentence the viewer paints', () => {
    const cause = Object.assign(new Error('rejected'), { data: { code: 'live-without-products' } })
    expect(productMessage('live-without-products')).toBe(LIVE_WITHOUT_PRODUCTS)
    expect(productFailure(cause)).toBe(LIVE_WITHOUT_PRODUCTS)
    // S5: the sentence names the step that fixes it, and says the catalogue is not that step.
    expect(LIVE_WITHOUT_PRODUCTS).toMatch(/sumá al menos un producto a la lista del live/i)
    expect(LIVE_WITHOUT_PRODUCTS).toMatch(/catálogo no cuentan/i)
  })

  // S3: the reading's own seam — `liveIngest:open` — maps only this refusal. Every other cause is the
  // error it always was, so a missing channel or a broken deployment never reads as an empty list.
  it('maps only the empty-list refusal at the reading’s seam', () => {
    expect(liveStartRefusal({ data: { code: 'live-without-products' } })).toBe(LIVE_WITHOUT_PRODUCTS)
    for (const other of [
      { data: { code: 'shop-channel-missing' } },
      { data: { code: 'live-not-found' } },
      new Error('the deployment could not answer'),
      null,
      undefined,
    ]) expect(liveStartRefusal(other)).toBeNull()
  })

  // S8 (L12): adding to the list stopped refusing for having no live, and the code that said so left
  // the backend with the rule. A stale deployment that still sent it reads as the unknown failure
  // the mappers already answer — which says the input survived — instead of naming a rule that does
  // not exist any more.
  it('no longer names a list refusal for having no live', () => {
    const cause = Object.assign(new Error('rejected'), { data: { code: 'lineup-no-live' } })
    expect(productFailure(cause)).toMatch(/No pudimos guardar el producto/)
    expect(productFailure(cause)).toMatch(/probá de nuevo/i)
    expect(catalogueFailure(cause)).toMatch(/No pudimos completar esa acción/)
  })
})