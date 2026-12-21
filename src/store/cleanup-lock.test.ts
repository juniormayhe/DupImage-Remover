import { describe, expect, it } from 'vitest'
import { useReviewStore } from './review-store'

describe('review store while deleting', () => {
  it('refuses marks and undo until the deletion ends', async () => {
    useReviewStore.setState({ deleting: true, focusId: 'x', undoStack: [] })
    await useReviewStore.getState().mark({ flag: 'pick' })
    await useReviewStore.getState().markMany([])
    await useReviewStore.getState().undo()
    expect(useReviewStore.getState().undoStack).toEqual([])
    useReviewStore.getState().setDeleting(false)
    expect(useReviewStore.getState().deleting).toBe(false)
  })
})
