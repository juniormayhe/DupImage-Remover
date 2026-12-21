import { describe, expect, it } from 'vitest'
import { setApi } from '@/lib/api'
import { createMockApi } from '@/lib/api/mock'
import { MOCK_SETTINGS } from '@/lib/api/mock/fixtures'
import { useAnalysisStore } from './analysis-store'
import { useAppStore } from './app-store'
import { useReviewStore } from './review-store'

const PROJECT = 'prj-lea-thomas'

describe('rescan from scratch', () => {
  it('asks for the criteria, then the review shows every photo of the album', async () => {
    const api = createMockApi({ thumbnails: false, storage: null, latency: 0, speed: 60, params: new URLSearchParams('mockNoPopups=1') })
    setApi(api)
    api.on('analysis-done', (s) => useAnalysisStore.getState().onDone(s))
    useAppStore.setState({ settings: { ...MOCK_SETTINGS } })
    const before = await api.getProject(PROJECT)

    await useAppStore.getState().rescan(before.project)
    // The criteria dialog first, nothing started yet.
    expect(useAppStore.getState()).toMatchObject({ dialog: 'preAnalysis', pendingRescan: true })
    expect(useAnalysisStore.getState().running).toBe(false)

    const done = new Promise((resolve) => api.on('analysis-done', resolve))
    await useAppStore.getState().confirmAnalysis(before.project.settings, false)
    expect(useAppStore.getState().pendingRescan).toBe(false)
    await done

    useAppStore.getState().reviewResults()
    await new Promise((r) => setTimeout(r, 50))
    while (useAppStore.getState().loadingProject) await new Promise((r) => setTimeout(r, 20))
    const review = useReviewStore.getState()
    expect(review.projectId).toBe(PROJECT)
    expect(Object.keys(review.photos).length).toBe(before.photos.length)
    const c = review.tabCounts
    expect(c.selected + c.toReview + c.rejected).toBe(before.photos.length)
  }, 30_000)
})
