import { Button, Progress } from '@heroui/react'
import { CircleCheck, CircleSlash, TriangleAlert } from 'lucide-react'
import type { TranscodeResult } from '@/lib/contract'
import { formatBytes, formatNumber } from '@/lib/format'
import { cn } from '@/lib/cn'
import { useT } from '@/lib/i18n'
import type { RunState } from './useTranscodeRun'

/** Photos being written, with a Stop button. */
export function TranscodeRunning({ state, onStop }: { state: Extract<RunState, { phase: 'running' }>; onStop: () => void }) {
  const t = useT()
  const value = state.total > 0 ? (state.done / state.total) * 100 : 0
  return (
    <div className="flex flex-col gap-4 py-2">
      <p className="text-[15px] font-semibold">{t('space.working', { done: formatNumber(state.done), total: formatNumber(state.total) })}</p>
      <Progress aria-label={t('space.working', { done: state.done, total: state.total })} value={value} size="md" color="primary" />
      <p className="text-[13px] text-default-500">{state.stopping ? t('space.stopping') : t('space.trashNote')}</p>
      <div className="flex justify-end">
        <Button variant="flat" radius="full" onPress={onStop} isDisabled={state.stopping}>
          {t('space.stop')}
        </Button>
      </div>
    </div>
  )
}

/** Saved or grew: JPEGs from WebP, AVIF or SVG are often bigger than the original. */
export function sizeChange(before: number, after: number): { key: 'space.saved' | 'space.grew'; bytes: number } {
  return after > before ? { key: 'space.grew', bytes: after - before } : { key: 'space.saved', bytes: before - after }
}

/** What was done, saved and left out. */
export function TranscodeReport({ result, kind, onClose }: { result: TranscodeResult; kind: 'convert' | 'shrink'; onClose: () => void }) {
  const t = useT()
  const change = sizeChange(result.bytesBefore, result.bytesAfter)
  const lines = result.skipped.slice(0, 5).map((s) => s.relPath)
  return (
    <div className="flex flex-col gap-3 py-2">
      <p className="flex items-center gap-2 text-[16px] font-semibold">
        <CircleCheck className="size-5 text-success" aria-hidden />
        {t(kind === 'convert' ? 'space.doneConvert' : 'space.doneShrink', { count: result.done })}
      </p>
      {result.done > 0 && (
        <p className={cn('text-[14px]', change.key === 'space.grew' ? 'text-warning' : 'text-default-600')}>
          {t(change.key, { size: formatBytes(change.bytes) })}{' '}
          <span className="text-default-500">
            ({formatBytes(result.bytesBefore)} → {formatBytes(result.bytesAfter)})
          </span>
        </p>
      )}
      {result.unchanged > 0 && (
        <p className="flex items-center gap-2 text-[13px] text-default-500">
          <CircleSlash className="size-4 shrink-0" aria-hidden />
          {t('space.unchanged', { count: result.unchanged })}
        </p>
      )}
      {result.skipped.length > 0 && (
        <div className="rounded-xl bg-warning/10 p-3 text-[13px] text-warning">
          <p className="flex items-center gap-2 font-medium">
            <TriangleAlert className="size-4 shrink-0" aria-hidden />
            {t('space.skipped', { count: result.skipped.length })}
          </p>
          <p className="mt-1 break-all text-default-500">
            {lines.join(', ')}
            {result.skipped.length > lines.length ? ' …' : ''}
          </p>
        </div>
      )}
      {result.cancelled && <p className="text-[13px] text-default-500">{t('space.stopped')}</p>}
      <div className="flex justify-end">
        <Button className="btn-brand" radius="full" onPress={onClose}>
          {t('space.close')}
        </Button>
      </div>
    </div>
  )
}
