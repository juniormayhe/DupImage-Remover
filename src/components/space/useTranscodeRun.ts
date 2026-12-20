import { useCallback, useState } from 'react'
import { api, toCullError } from '@/lib/api'
import type { TranscodeResult } from '@/lib/contract'
import { t } from '@/lib/i18n'
import { notify } from '@/lib/notify'
import { useAppStore } from '@/store/app-store'
import { useReviewStore } from '@/store/review-store'

export type RunState =
  | { phase: 'idle' }
  | { phase: 'running'; done: number; total: number; stopping: boolean }
  | { phase: 'done'; result: TranscodeResult }

/**
 * Runs a conversion or a shrink: marks are locked meanwhile (as during a
 * deletion), progress comes from `transcode-progress`, and the project is
 * reloaded at the end (new names, sizes).
 */
export function useTranscodeRun() {
  const [state, setState] = useState<RunState>({ phase: 'idle' })

  const run = useCallback(async (projectId: string, start: () => Promise<TranscodeResult>) => {
    setState({ phase: 'running', done: 0, total: 0, stopping: false })
    const off = api().on('transcode-progress', (p) => {
      if (p.projectId !== projectId) return
      setState((s) => (s.phase === 'running' ? { ...s, done: p.done, total: p.total } : s))
    })
    useReviewStore.getState().setDeleting(true)
    try {
      const result = await start()
      if (useReviewStore.getState().projectId === projectId) {
        useReviewStore.getState().load(result.project, { keepView: true })
        // Undo could point at photos whose files were replaced.
        useReviewStore.setState({ undoStack: [] })
      }
      setState({ phase: 'done', result })
    } catch (error) {
      notify({ title: t('errors.generic'), description: toCullError(error).message, tone: 'danger' })
      setState({ phase: 'idle' })
    } finally {
      off()
      useReviewStore.getState().setDeleting(false)
      void useAppStore.getState().refreshProjects()
    }
  }, [])

  const stop = useCallback((projectId: string) => {
    setState((s) => (s.phase === 'running' ? { ...s, stopping: true } : s))
    void api().cancelTranscode(projectId)
  }, [])

  const reset = useCallback(() => setState({ phase: 'idle' }), [])

  return { state, run, stop, reset }
}
