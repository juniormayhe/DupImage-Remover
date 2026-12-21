import { describe, expect, it } from 'vitest'
import { sizeChange } from './TranscodeProgress'

describe('sizeChange', () => {
  it('reports saved bytes when files got smaller', () => {
    expect(sizeChange(1000, 400)).toEqual({ key: 'space.saved', bytes: 600 })
  })
  it('reports growth instead of 0 when JPEGs are bigger', () => {
    // Real case: 235,665-byte SVG became a 1,490,004-byte JPEG.
    expect(sizeChange(235_665, 1_490_004)).toEqual({ key: 'space.grew', bytes: 1_254_339 })
  })
  it('same size is 0 saved', () => {
    expect(sizeChange(500, 500)).toEqual({ key: 'space.saved', bytes: 0 })
  })
})
