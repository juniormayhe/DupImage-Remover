import { describe, expect, it } from 'vitest'
import { MATTE_PRESETS, parseHex } from './MatteColorPicker'

describe('parseHex', () => {
  it('accepts 6 and 3 digit hex, with or without #', () => {
    expect(parseHex('#F2F2F2')).toBe('#f2f2f2')
    expect(parseHex('f2f2f2')).toBe('#f2f2f2')
    expect(parseHex('#abc')).toBe('#aabbcc')
    expect(parseHex(' fff ')).toBe('#ffffff')
  })
  it('rejects anything else', () => {
    for (const bad of ['', '#', '#ff', '#ffff', '#gggggg', 'red', '#1234567']) expect(parseHex(bad)).toBeNull()
  })
  it('presets are valid lowercase hex', () => {
    for (const p of MATTE_PRESETS) expect(parseHex(p)).toBe(p)
  })
})
