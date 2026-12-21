import { describe, expect, it } from 'vitest'
import { hexToRgb, hsvToRgb, rgbToHex, rgbToHsv } from './colorMath'

describe('colorMath', () => {
  it('hex and rgb round trip', () => {
    expect(hexToRgb('#ee88cc')).toEqual([238, 136, 204])
    expect(rgbToHex([238, 136, 204])).toBe('#ee88cc')
    expect(rgbToHex([300, -4, 7.6])).toBe('#ff0008')
  })
  it('known hsv values', () => {
    expect(rgbToHsv([255, 0, 0])).toEqual({ h: 0, s: 1, v: 1 })
    expect(rgbToHsv([0, 0, 255])).toEqual({ h: 240, s: 1, v: 1 })
    expect(rgbToHsv([0, 0, 0])).toEqual({ h: 0, s: 0, v: 0 })
    expect(hsvToRgb({ h: 120, s: 1, v: 1 })).toEqual([0, 255, 0])
    expect(hsvToRgb({ h: 0, s: 0, v: 0.5 })).toEqual([128, 128, 128])
  })
  it('every color survives rgb to hsv and back', () => {
    for (let i = 0; i < 2000; i++) {
      const rgb: [number, number, number] = [(i * 37) % 256, (i * 91) % 256, (i * 13) % 256]
      expect(hsvToRgb(rgbToHsv(rgb))).toEqual(rgb)
    }
  })
})
