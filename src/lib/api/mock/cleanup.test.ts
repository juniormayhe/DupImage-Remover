import { describe, expect, it } from 'vitest'
import { createMockApi } from './index'

function engine() {
  return createMockApi({ thumbnails: false, storage: null, latency: 0, speed: 60, params: new URLSearchParams() })
}

describe('mock cleanup', () => {
  it('moves only the sent photos that are still rejected, never one marked Keep', async () => {
    const api = engine()
    const before = await api.getProject('prj-lea-thomas')
    const rejected = before.photos.filter((p) => p.decision === 'rejected')
    expect(rejected.length).toBeGreaterThan(2)
    const [rescued, notSent, ...rest] = rejected
    // Marked Keep after the confirmation was shown.
    await api.setMarks('prj-lea-thomas', [rescued.id], { flag: 'pick' })
    const result = await api.deleteRejected('prj-lea-thomas', [rescued.id, ...rest.map((p) => p.id)])
    expect(result.deleted).toBe(rest.length)
    const left = new Set(result.project.photos.map((p) => p.id))
    expect(left.has(rescued.id)).toBe(true)
    expect(left.has(notSent.id)).toBe(true)
    expect(rest.some((p) => left.has(p.id))).toBe(false)
    expect(result.project.photos.every((p) => p.decision !== 'rejected' || p.id === notSent.id)).toBe(true)
    expect(result.project.project.photoCount).toBe(before.photos.length - rest.length)
  })

  it('rescans from scratch: marks forgotten, analysis runs again', async () => {
    const api = engine()
    const before = await api.getProject('prj-lea-thomas')
    await api.setMarks('prj-lea-thomas', [before.photos[0].id], { flag: 'reject' })
    const done = new Promise((resolve) => api.on('analysis-done', resolve))
    await api.rescanProject('prj-lea-thomas')
    await done
    const after = await api.getProject('prj-lea-thomas')
    expect(after.photos.length).toBe(before.photos.length)
    expect(after.photos.find((p) => p.id === before.photos[0].id)?.mark.flag).toBe('none')
  }, 20_000)
})
