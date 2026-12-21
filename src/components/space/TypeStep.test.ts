import { describe, expect, it } from 'vitest'
import { spreadSamples } from './ShrinkDialog'
import { matchesKind, pickKind } from './TypeStep'

describe('file type picker', () => {
  it('starts on All; a type narrows it, more types add up, none left means All again', () => {
    let c = pickKind('all', 'png')
    expect(c).toEqual(['png'])
    c = pickKind(c, 'webp')
    expect(c).toEqual(['png', 'webp'])
    expect(matchesKind(c, 'webp')).toBe(true)
    expect(matchesKind(c, 'jpeg')).toBe(false)
    c = pickKind(c, 'png')
    c = pickKind(c, 'webp')
    expect(c).toBe('all')
    expect(pickKind(['png'], 'all')).toBe('all')
    expect(matchesKind('all', 'avif')).toBe(true)
  })

  it('samples are spread over the photos to shrink', () => {
    expect(spreadSamples([])).toEqual([])
    expect(spreadSamples(['a', 'b'])).toEqual(['a', 'b'])
    const ids = Array.from({ length: 12 }, (_, i) => `p${i}`)
    expect(spreadSamples(ids)).toEqual(['p0', 'p2', 'p4', 'p6', 'p8', 'p10'])
  })
})
