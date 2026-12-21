import { Button, Modal, ModalBody, ModalContent, Slider, Spinner } from '@heroui/react'
import { ChevronLeft, Minimize2 } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { api, toCullError } from '@/lib/api'
import type { FileKind, ShrinkCandidate, ShrinkOptions, ShrinkPreview } from '@/lib/contract'
import { cn } from '@/lib/cn'
import { formatBytes, formatNumber } from '@/lib/format'
import { useT } from '@/lib/i18n'
import { useAppStore } from '@/store/app-store'
import { useReviewStore } from '@/store/review-store'
import { TranscodeReport, TranscodeRunning } from './TranscodeProgress'
import { matchesKind, TypeStep, useSelectedIds, type KindChoice } from './TypeStep'
import { useTranscodeRun } from './useTranscodeRun'

/** Longest-side steps of the size slider; 0 keeps the size. */
export const SIZE_STEPS = [0, 1600, 2048, 3000, 4000, 6000] as const
const DEFAULT_QUALITY = 80
const DEFAULT_SIZE_STEP = 3
const SHRINK_KINDS: FileKind[] = ['jpeg', 'png', 'tiff', 'webp', 'avif']

/** Up to six photos spread over the list, for the preview. */
export function spreadSamples(ids: string[], max = 6): string[] {
  const n = ids.length
  const k = Math.min(max, n)
  return Array.from({ length: k }, (_, i) => ids[Math.floor((i * n) / k)])
}

export function ShrinkDialog() {
  const open = useAppStore((s) => s.dialog === 'shrink')
  const close = useAppStore((s) => s.closeDialog)
  const runner = useTranscodeRun()
  const busy = runner.state.phase === 'running'
  const dismiss = () => {
    if (busy) return
    runner.reset()
    close()
  }
  return (
    <Modal
      isOpen={open}
      onClose={dismiss}
      isDismissable={!busy}
      isKeyboardDismissDisabled={busy}
      hideCloseButton
      size="4xl"
      radius="lg"
      backdrop="blur"
      scrollBehavior="inside"
      classNames={{ base: 'glass-strong max-h-[calc(100vh-48px)] rounded-[28px] text-foreground', backdrop: 'bg-black/50' }}
    >
      <ModalContent>{() => <ShrinkContent runner={runner} onClose={dismiss} />}</ModalContent>
    </Modal>
  )
}

/** Same settings → same preview: kept for the session's dialog. */
const key = (id: string, o: ShrinkOptions) => `${id}|${o.quality}|${o.maxLongEdge}`

function ShrinkContent({ runner, onClose }: { runner: ReturnType<typeof useTranscodeRun>; onClose: () => void }) {
  const t = useT()
  const projectId = useReviewStore((s) => s.projectId)
  const photos = useReviewStore((s) => s.photos)
  const [all, setAll] = useState<ShrinkCandidate[] | null>(null)
  // Photos selected in the grid: only those. Otherwise first pick the file types.
  const selected = useSelectedIds()
  const [choice, setChoice] = useState<KindChoice>('all')
  const [stage, setStage] = useState<'types' | 'settings'>(selected ? 'settings' : 'types')
  const [sample, setSample] = useState(0)
  const [quality, setQuality] = useState(DEFAULT_QUALITY)
  const [step, setStep] = useState(DEFAULT_SIZE_STEP)
  const [scope, setScope] = useState<'all' | 'keep'>('all')
  const [actual, setActual] = useState(false)
  const [previews, setPreviews] = useState<Record<string, ShrinkPreview | 'error'>>({})
  // Settings the previews follow, a moment after the sliders stop.
  const [settled, setSettled] = useState<ShrinkOptions>({ quality: DEFAULT_QUALITY, maxLongEdge: SIZE_STEPS[DEFAULT_SIZE_STEP] })

  useEffect(() => {
    if (!projectId) return
    let live = true
    api()
      .shrinkCandidates(projectId)
      .then((c) => live && setAll(c))
      .catch((e) => {
        if (live) setAll([])
        console.warn(toCullError(e).message)
      })
    return () => {
      live = false
    }
  }, [projectId])

  // The photos this run is about: the selected ones, or the types picked.
  const cands = useMemo(() => {
    if (!all) return null
    const pool = all.filter((c) => (selected ? selected.has(c.photoId) : matchesKind(choice, c.kind)))
    const photoIds = pool.map((c) => c.photoId)
    return { photoIds, totalBytes: pool.reduce((s, c) => s + c.size, 0), samples: spreadSamples(photoIds) }
  }, [all, selected, choice])
  useEffect(() => setSample(0), [cands?.samples.length])

  useEffect(() => {
    const id = setTimeout(() => setSettled({ quality, maxLongEdge: SIZE_STEPS[step] }), 250)
    return () => clearTimeout(id)
  }, [quality, step])

  // Previews of every sample for the settled settings, the one on screen first.
  useEffect(() => {
    if (!projectId || !cands || cands.samples.length === 0) return
    let live = true
    const order = [cands.samples[sample], ...cands.samples.filter((_, i) => i !== sample)].filter(Boolean)
    void (async () => {
      for (const id of order) {
        const k = key(id, settled)
        if (!live) return
        if (previews[k]) continue
        try {
          const p = await api().shrinkPreview(projectId, id, settled)
          if (live) setPreviews((m) => ({ ...m, [k]: p }))
        } catch {
          if (live) setPreviews((m) => ({ ...m, [k]: 'error' }))
        }
      }
    })()
    return () => {
      live = false
    }
    // `previews` is read as a cache only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, cands, settled, sample])

  const ids = useMemo(() => {
    if (!cands) return []
    return scope === 'all' ? cands.photoIds : cands.photoIds.filter((id) => photos[id]?.decision === 'selected')
  }, [cands, scope, photos])
  const keepCount = useMemo(() => (cands ? cands.photoIds.filter((id) => photos[id]?.decision === 'selected').length : 0), [cands, photos])
  const bytesNow =
    cands && scope === 'all' ? cands.totalBytes : ids.reduce((s, id) => s + (photos[id]?.sizeBytes ?? 0), 0)

  // Ratio new/old measured on the samples (a photo never gets bigger).
  const done = (cands?.samples ?? []).map((id) => previews[key(id, settled)]).filter((p): p is ShrinkPreview => !!p && p !== 'error')
  const ratio = done.length > 0 ? done.reduce((s, p) => s + Math.min(p.newBytes, p.originalBytes), 0) / done.reduce((s, p) => s + p.originalBytes, 0) : null
  const bytesAfter = ratio === null ? null : Math.round(bytesNow * ratio)

  if (runner.state.phase === 'running')
    return (
      <ModalBody className="p-7">
        <TranscodeRunning state={runner.state} onStop={() => projectId && runner.stop(projectId)} />
      </ModalBody>
    )
  if (runner.state.phase === 'done')
    return (
      <ModalBody className="p-7">
        <TranscodeReport result={runner.state.result} kind="shrink" onClose={onClose} />
      </ModalBody>
    )

  const head = (
    <div className="flex items-start gap-4">
      <span className="brand-fill flex size-11 shrink-0 items-center justify-center rounded-xl">
        <Minimize2 className="size-5" aria-hidden />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-[18px] font-semibold">
          {cands && cands.photoIds.length === 0 ? t(selected ? 'space.shrinkNoneSelected' : 'space.shrinkNone') : t('space.shrinkTitle')}
        </p>
        {cands && cands.photoIds.length === 0 && <p className="mt-1 text-[13px] text-default-500">{t('space.shrinkNoneBody')}</p>}
        {selected && cands && cands.photoIds.length > 0 && (
          <p className="mt-1 text-[13px] text-[#b9aefc]">{t('space.selectedOnly', { count: selected.size })}</p>
        )}
      </div>
      {cands && cands.samples.length > 0 && (
        <span className="pt-1 text-[12px] text-default-500 tabular">{t('space.sample', { n: sample + 1, count: cands.samples.length })}</span>
      )}
    </div>
  )

  if (stage === 'types' && all && all.length > 0)
    return (
      <ModalBody className="gap-0 p-7">
        <TypeStep
          icon={<Minimize2 className="size-5" aria-hidden />}
          title={t('space.shrinkTypesTitle')}
          kinds={SHRINK_KINDS}
          items={all}
          choice={choice}
          onChoice={setChoice}
          onContinue={() => setStage('settings')}
          onCancel={onClose}
        />
      </ModalBody>
    )

  if (!cands)
    return (
      <ModalBody className="p-7">
        {head}
        <p className="mt-6 flex items-center gap-2 text-[14px] text-default-500">
          <Spinner size="sm" /> {t('space.checking')}
        </p>
      </ModalBody>
    )
  if (cands.photoIds.length === 0)
    return (
      <ModalBody className="p-7">
        {head}
        <div className="mt-6 flex justify-end">
          <Button variant="flat" radius="full" onPress={onClose}>
            {t('space.close')}
          </Button>
        </div>
      </ModalBody>
    )

  const current = previews[key(cands.samples[sample], settled)]
  const percent = bytesAfter === null || bytesNow === 0 ? null : Math.round((1 - bytesAfter / bytesNow) * 100)

  return (
    <ModalBody className="gap-0 p-7">
      {head}
      <Compare preview={current} actual={actual} />

      <div className="mt-3 flex items-center gap-1.5">
        {cands.samples.map((id, i) => (
          <button
            key={id}
            type="button"
            onClick={() => setSample(i)}
            aria-label={t('space.sample', { n: i + 1, count: cands.samples.length })}
            aria-current={i === sample}
            className={cn(
              'focus-ring photo-well h-10 w-14 overflow-hidden rounded-md transition-opacity',
              i === sample ? 'ring-2 ring-[#8b7bf0]' : 'opacity-60 hover:opacity-100',
            )}
          >
            {photos[id]?.thumbUrl && <img src={photos[id]?.thumbUrl ?? ''} alt="" className="h-full w-full object-cover" draggable={false} />}
          </button>
        ))}
        <SegmentedControl
          className="ml-auto"
          label={t('space.zoom')}
          size="sm"
          value={actual ? 'actual' : 'fit'}
          onChange={(v) => setActual(v === 'actual')}
          options={[
            { value: 'fit', label: t('space.fit') },
            { value: 'actual', label: t('space.actual') },
          ]}
        />
      </div>

      <div className="mt-5 grid grid-cols-2 gap-x-8 gap-y-1">
        <Slider
          size="sm"
          label={t('space.qualityShrink')}
          minValue={40}
          maxValue={100}
          step={1}
          value={quality}
          onChange={(v) => setQuality(Array.isArray(v) ? v[0] : v)}
        />
        <Slider
          size="sm"
          label={t('space.longestSide')}
          minValue={0}
          maxValue={SIZE_STEPS.length - 1}
          step={1}
          value={step}
          getValue={(v) => {
            const edge = SIZE_STEPS[Array.isArray(v) ? v[0] : v]
            return edge === 0 ? t('space.sizeOff') : `${formatNumber(edge)} px`
          }}
          onChange={(v) => setStep(Array.isArray(v) ? v[0] : v)}
        />
        <span />
        <p className="text-[12px] text-default-500">{t('space.keepsShape')}</p>
      </div>

      {!selected && (
      <div className="mt-5 flex flex-wrap items-center gap-3 text-[13px]">
        <span className="text-default-500">{t('space.applyTo')}</span>
        <SegmentedControl
          label={t('space.applyTo')}
          size="sm"
          value={scope}
          onChange={setScope}
          options={[
            { value: 'all', label: t('space.applyAll', { count: cands.photoIds.length }) },
            { value: 'keep', label: t('space.applyKeep', { count: keepCount }) },
          ]}
        />
      </div>
      )}

      <div className="mt-4 rounded-xl bg-success/10 px-4 py-3 text-[13px] text-success">
        {bytesAfter === null ? (
          <span className="flex items-center gap-2">
            <Spinner size="sm" color="success" /> {t('space.checking')}
          </span>
        ) : (
          <>
            <p className="font-medium">
              {t('space.estimate', { before: formatBytes(bytesNow), after: formatBytes(bytesAfter), percent: `${percent}%` })}
            </p>
            <p className="mt-0.5 text-default-500">{t('space.estimateNote')}</p>
          </>
        )}
      </div>
      <p className="mt-3 text-[12px] text-default-500">{t('space.trashNote')}</p>

      <div className="mt-6 flex justify-end gap-2">
        {!selected && (
          <Button variant="light" radius="full" className="mr-auto" startContent={<ChevronLeft className="size-4" />} onPress={() => setStage('types')}>
            {t('space.back')}
          </Button>
        )}
        <Button variant="light" radius="full" onPress={onClose}>
          {t('space.cancel')}
        </Button>
        <Button
          className="btn-brand"
          radius="full"
          isDisabled={ids.length === 0}
          onPress={() => {
            if (!projectId) return
            const opts = { quality, maxLongEdge: SIZE_STEPS[step] }
            void runner.run(projectId, () => api().shrinkPhotos(projectId, ids, opts))
          }}
        >
          {t('space.shrinkGo', { count: ids.length })}
        </Button>
      </div>
    </ModalBody>
  )
}

/**
 * Original and shrunk photo side by side. At 100% both show the original's
 * pixel scale (the shrunk one enlarged to match), the mouse moving over
 * either pane pans both together.
 */
function Compare({ preview, actual }: { preview: ShrinkPreview | 'error' | undefined; actual: boolean }) {
  const t = useT()
  const [focus, setFocus] = useState({ x: 0.5, y: 0.5 })
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null)
  const ready = preview && preview !== 'error' ? preview : null

  const imgStyle = (): React.CSSProperties =>
    actual && natural
      ? {
          position: 'absolute',
          width: natural.w,
          height: natural.h,
          maxWidth: 'none',
          left: `calc((100% - ${natural.w}px) * ${focus.x})`,
          top: `calc((100% - ${natural.h}px) * ${focus.y})`,
        }
      : { width: '100%', height: '100%', objectFit: 'contain' }

  const pane = (url: string | null, tag: string, onLoad?: (e: React.SyntheticEvent<HTMLImageElement>) => void) => (
    <div
      className="photo-well relative h-[min(300px,30vh)] overflow-hidden rounded-xl"
      onMouseMove={(e) => {
        if (!actual) return
        const r = e.currentTarget.getBoundingClientRect()
        setFocus({ x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height })
      }}
    >
      {url && <img src={url} alt="" draggable={false} onLoad={onLoad} style={imgStyle()} />}
      {!url && (
        <span className="absolute inset-0 flex items-center justify-center text-[13px] text-default-500">
          {preview === 'error' ? t('space.previewFailed') : <Spinner size="sm" />}
        </span>
      )}
      <span className="absolute left-2 top-2 rounded-md bg-black/60 px-2 py-0.5 text-[11px] text-white tabular">{tag}</span>
    </div>
  )

  const before = ready ? `${t('space.before')} · ${ready.sourceWidth}×${ready.sourceHeight} · ${formatBytes(ready.originalBytes)}` : t('space.before')
  const after = ready
    ? `${t('space.after')} · ${ready.width}×${ready.height} · ${formatBytes(Math.min(ready.newBytes, ready.originalBytes))}${
        ready.newBytes < ready.originalBytes ? ` (−${Math.round((1 - ready.newBytes / ready.originalBytes) * 100)}%)` : ''
      }`
    : t('space.after')

  return (
    <div className="mt-5 grid grid-cols-2 gap-2">
      {pane(ready?.originalUrl ?? null, before, (e) => setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight }))}
      {pane(ready?.previewUrl ?? null, after)}
    </div>
  )
}
