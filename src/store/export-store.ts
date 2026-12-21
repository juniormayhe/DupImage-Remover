import { create } from 'zustand'
import type { ExportOptions, ExportReport } from '@/lib/contract'
import { api, toCullError } from '@/lib/api'
import { t } from '@/lib/i18n'
import { playSound } from '@/lib/sound'

export type ExportPhase = 'configure' | 'exporting' | 'done'

/** What the report needs from the export that ran, whatever project is open when it ends. */
export interface ExportContext {
  /** the folder "Reveal in Finder" opens */
  revealPath: string
  /** name of the rejects folder */
  rejectsFolder: string
  /** XMP sidecars were asked for (the Lightroom hint) */
  xmp: boolean
}

interface ExportState {
  projectId: string | null
  phase: ExportPhase
  context: ExportContext | null
  report: ExportReport | null
  error: string | null
  /** machine code of `error` (`diskFull`…) when known */
  errorCode: string | null
  run: (projectId: string, options: ExportOptions, context: ExportContext) => Promise<void>
  reset: () => void
}

const IDLE = {
  projectId: null,
  phase: 'configure' as const,
  context: null,
  report: null,
  error: null,
  errorCode: null,
}

/** An export failure in the photographer's words. */
export function exportErrorText(code: string | null, message: string | null): string {
  if (code === 'diskFull') return `${t('errors.diskFullTitle')}. ${t('errors.diskFull')}`
  const detail = message || code
  return detail ? `${t('errors.generic')}: ${detail}` : t('errors.generic')
}

export const useExportStore = create<ExportState>((set, get) => ({
  ...IDLE,

  run: async (projectId, options, context) => {
    set({ ...IDLE, projectId, context, phase: 'exporting' })
    try {
      const report = await api().exportProject(projectId, options)
      if (get().projectId !== projectId) return
      set({ report, phase: 'done' })
      playSound('exportDone')
    } catch (error) {
      const e = toCullError(error)
      set({ phase: 'done', error: e.message, errorCode: e.code })
    }
  },

  reset: () => set({ ...IDLE }),
}))
