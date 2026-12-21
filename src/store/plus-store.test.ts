import { beforeEach, describe, expect, it, vi } from 'vitest'
import { setApi } from '@/lib/api'
import { createMockApi } from '@/lib/api/mock'
import { MOCK_SETTINGS } from '@/lib/api/mock/fixtures'
import type { CullApi } from '@/lib/contract'
import { NO_PLUS } from '@/lib/plus'
import { useAppStore } from './app-store'
import { usePackStore } from './pack-store'
import { usePlusStore } from './plus-store'
import { useReviewStore } from './review-store'

/** The mock engine, its `plus` events routed to the store as the app does. */
function setup(params: string): CullApi {
  const api = createMockApi({ thumbnails: false, storage: null, latency: 0, params: new URLSearchParams(`mockNoPopups=1&${params}`) })
  setApi(api)
  api.on('plus', (status) => usePlusStore.getState().onStatus(status))
  usePlusStore.setState({ status: NO_PLUS, loaded: false, answered: false })
  useAppStore.setState({ settings: { ...MOCK_SETTINGS }, auth: { status: 'signedOut' } })
  return api
}

describe('Plus store', () => {
  beforeEach(() => vi.restoreAllMocks())

  it('reads the Plus status the engine reports', async () => {
    setup('mockPlus=active')
    await usePlusStore.getState().load()
    expect(usePlusStore.getState()).toMatchObject({ loaded: true, answered: true })
    expect(usePlusStore.getState().status.active).toBe(true)

    setup('mockPlus=none')
    await usePlusStore.getState().load()
    expect(usePlusStore.getState().status.active).toBe(false)
  })

  it('Maximum and AI search stay inert for the free version, with no upsell', async () => {
    setup('mockPlus=none')
    await usePackStore.getState().load()
    await usePackStore.getState().choose('maximum')
    expect(useAppStore.getState().settings?.precision).toBe('standard')

    const api = setup('mockPlus=none')
    useReviewStore.getState().reset()
    useReviewStore.getState().load(await api.getProject('prj-lea-thomas'))
    await useReviewStore.getState().runSearch('mariée')
    expect(useReviewStore.getState().search.status).toBe('idle')
  })
})

describe('telemetry and the welcome', () => {
  it('finishing the welcome saves onboarded and the statistics choice in one change', async () => {
    const api = setup('mockOnboarded=0')
    useAppStore.setState({ settings: await api.getSettings() })
    const spy = vi.spyOn(api, 'setSettings')
    useAppStore.getState().finishOnboarding(false)
    await vi.waitFor(() => expect(useAppStore.getState().settings).toMatchObject({ onboarded: true, telemetry: false }))
    expect(spy).toHaveBeenCalledTimes(1)
    expect(spy).toHaveBeenCalledWith({ onboarded: true, telemetry: false })
    expect(useAppStore.getState().screen).toBe('home')
  })

  it('a replay of the welcome changes nothing when the choice stays the same', async () => {
    const api = setup('')
    useAppStore.setState({ settings: await api.getSettings() })
    const spy = vi.spyOn(api, 'setSettings')
    useAppStore.getState().finishOnboarding(false)
    expect(spy).not.toHaveBeenCalled()
  })
})
