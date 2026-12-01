import { describe, expect, it } from 'vitest'
import {
  formatPrice,
  pesosText,
  priceMinorFromPesos,
  productFailure,
  productMessage,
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

describe('products — what a refused write is told with', () => {
  // The backend publishes a closed set of codes; the screen owns every sentence (S7).
  it('names the field that was refused, in the operator’s words', () => {
    expect(productMessage('product-name-required')).toMatch(/nombre/i)
    expect(productMessage('product-price-invalid')).toMatch(/precio/i)
    expect(productMessage('product-archived')).toMatch(/archivado/i)
    // Every sentence says whether asking again is safe: this one needs a fix first, the archived
    // one cannot be recovered at all.
    expect(productMessage('product-name-required')).toMatch(/volvé a intentar/i)
    expect(productMessage('product-archived')).toMatch(/reintentar no lo recupera/i)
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