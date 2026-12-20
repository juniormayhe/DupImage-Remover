import { create } from 'zustand'
import { api } from '@/lib/api'
import type { PlusStatus } from '@/lib/contract'
import { NO_PLUS } from '@/lib/plus'

/**
 * The Plus status the engine reports, read only: the app no longer sells or
 * promotes Plus, so there is no dialog. Features the engine reserves for Plus
 * (Maximum precision, AI search, detailed statistics) stay hidden or inert
 * without it.
 */
export interface PlusState {
  status: PlusStatus
  /** the engine answered once, or the request failed: the app goes on */
  loaded: boolean
  /** a Plus status really arrived (an answer or a `plus` event) */
  answered: boolean
  load: () => Promise<void>
  /** engine event `plus`, and every answer that carries the status */
  onStatus: (status: PlusStatus) => void
  /** kept for callers that still ask for the old Plus dialog: does nothing */
  openDialog: (reason?: string) => void
}

export const usePlusStore = create<PlusState>((set) => ({
  status: NO_PLUS,
  loaded: false,
  answered: false,

  load: async () => {
    try {
      const status = await api().plusStatus()
      set({ status, loaded: true, answered: true })
    } catch {
      set({ loaded: true })
    }
  },

  onStatus: (status) => set({ status, loaded: true, answered: true }),

  openDialog: () => {},
}))
