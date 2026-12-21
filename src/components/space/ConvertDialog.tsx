import { Button, Modal, ModalBody, ModalContent, Slider, Spinner } from '@heroui/react'
import { ChevronLeft, FileImage, TriangleAlert } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { api, toCullError } from '@/lib/api'
import type { ConvertCandidate, FileKind } from '@/lib/contract'
import { cn } from '@/lib/cn'
import { formatBytes, formatNumber } from '@/lib/format'
import { useT } from '@/lib/i18n'
import { useAppStore } from '@/store/app-store'
import { useReviewStore } from '@/store/review-store'
import { TranscodeReport, TranscodeRunning } from './TranscodeProgress'
import { KIND_LABEL, matchesKind, TypeStep, useSelectedIds, type KindChoice } from './TypeStep'
import { useTranscodeRun } from './useTranscodeRun'

type Matte = 'skip' | 'white' | 'black' | 'color'

const CONVERT_KINDS: FileKind[] = ['png', 'tiff', 'webp', 'avif', 'svg']

function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

export function ConvertDialog() {
  const open = useAppStore((s) => s.dialog === 'convert')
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
      size="xl"
      radius="lg"
      backdrop="blur"
      classNames={{ base: 'glass-strong rounded-[28px] text-foreground', backdrop: 'bg-black/50' }}
    >
      <ModalContent>{() => <ConvertContent runner={runner} onClose={dismiss} />}</ModalContent>
    </Modal>
  )
}

function ConvertContent({ runner, onClose }: { runner: ReturnType<typeof useTranscodeRun>; onClose: () => void }) {
  const t = useT()
  const projectId = useReviewStore((s) => s.projectId)
  const [candidates, setCandidates] = useState<ConvertCandidate[] | null>(null)
  const [matte, setMatte] = useState<Matte>('skip')
  const [color, setColor] = useState('#808080')
  const [quality, setQuality] = useState(90)
  // Photos selected in the grid: only those. Otherwise first pick the file types.
  const selected = useSelectedIds()
  const [choice, setChoice] = useState<KindChoice>('all')
  const [step, setStep] = useState<'types' | 'settings'>(selected ? 'settings' : 'types')

  useEffect(() => {
    if (!projectId) return
    let live = true
    api()
      .convertCandidates(projectId)
      .then((c) => live && setCandidates(c))
      .catch((e) => {
        if (live) setCandidates([])
        console.warn(toCullError(e).message)
      })
    return () => {
      live = false
    }
  }, [projectId])

  // The photos this run is about: the selected ones, or the types picked.
  const pool = useMemo(
    () => (candidates ?? []).filter((c) => (selected ? selected.has(c.photoId) : matchesKind(choice, c.kind))),
    [candidates, selected, choice],
  )
  const usable = useMemo(() => pool.filter((c) => !c.conflict), [pool])
  const transparent = usable.filter((c) => c.transparent)
  const conflicts = pool.filter((c) => c.conflict).length
  const chosen = matte === 'skip' ? usable.filter((c) => !c.transparent) : usable
  const totalBytes = usable.reduce((t, c) => t + c.size, 0)
  const kinds = CONVERT_KINDS.map((k) => ({ n: usable.filter((c) => c.kind === k).length, label: KIND_LABEL[k] }))
    .filter((k) => k.n > 0)
    .map((k) => `${formatNumber(k.n)} ${k.label}`)
    .join(', ')

  if (runner.state.phase === 'running')
    return (
      <ModalBody className="p-7">
        <TranscodeRunning state={runner.state} onStop={() => projectId && runner.stop(projectId)} />
      </ModalBody>
    )
  if (runner.state.phase === 'done')
    return (
      <ModalBody className="p-7">
        <TranscodeReport result={runner.state.result} kind="convert" onClose={onClose} />
      </ModalBody>
    )

  if (step === 'types' && candidates && candidates.length > 0)
    return (
      <ModalBody className="gap-0 p-7">
        <TypeStep
          icon={<FileImage className="size-5" aria-hidden />}
          title={t('space.convertTypesTitle')}
          kinds={CONVERT_KINDS}
          items={candidates}
          choice={choice}
          onChoice={setChoice}
          onContinue={() => setStep('settings')}
          onCancel={onClose}
        />
      </ModalBody>
    )

  const start = () => {
    if (!projectId || chosen.length === 0) return
    const rgb: [number, number, number] | null =
      matte === 'skip' ? null : matte === 'white' ? [255, 255, 255] : matte === 'black' ? [0, 0, 0] : hexToRgb(color)
    void runner.run(projectId, () => api().convertToJpeg(projectId, chosen.map((c) => c.photoId), { quality, matte: rgb }))
  }

  return (
    <ModalBody className="gap-0 p-7">
      <div className="flex items-start gap-4">
        <span className="brand-fill flex size-11 shrink-0 items-center justify-center rounded-xl">
          <FileImage className="size-5" aria-hidden />
        </span>
        <div className="min-w-0">
          {candidates === null ? (
            <p className="flex items-center gap-2 pt-2 text-[15px]">
              <Spinner size="sm" /> {t('space.checking')}
            </p>
          ) : usable.length === 0 ? (
            <>
              <p className="text-[18px] font-semibold">{t(selected ? 'space.convertNoneSelected' : 'space.convertNone')}</p>
              <p className="mt-1 text-[13px] text-default-500">{t('space.convertNoneBody')}</p>
            </>
          ) : (
            <>
              <p className="text-[18px] font-semibold">{t('space.convertTitle', { count: usable.length })}</p>
              <p className="mt-1 text-[13px] text-default-500">{t('space.convertBody', { kinds, size: formatBytes(totalBytes) })}</p>
              {selected && <p className="mt-1 text-[13px] text-[#b9aefc]">{t('space.selectedOnly', { count: selected.size })}</p>}
            </>
          )}
        </div>
      </div>

      {transparent.length > 0 && (
        <div className="mt-5 rounded-2xl border border-warning/30 bg-warning/10 p-4">
          <p className="flex items-center gap-2 text-[13px] font-medium text-warning">
            <TriangleAlert className="size-4 shrink-0" aria-hidden />
            {t('space.transparentTitle', { count: transparent.length })}
          </p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {transparent.slice(0, 8).map((c) => (
              <Thumb key={c.photoId} id={c.photoId} />
            ))}
            {transparent.length > 8 && <span className="self-center text-[12px] text-default-500">+{transparent.length - 8}</span>}
          </div>
          <div role="radiogroup" className="mt-3 grid grid-cols-4 gap-2">
            <MatteOption value="skip" current={matte} onPick={setMatte} label={t('space.matteSkip')} sub={t('space.matteSkipBody')} />
            <MatteOption value="white" current={matte} onPick={setMatte} label={t('space.matteWhite')} swatch="#ffffff" />
            <MatteOption value="black" current={matte} onPick={setMatte} label={t('space.matteBlack')} swatch="#000000" />
            <MatteOption value="color" current={matte} onPick={setMatte} label={t('space.matteColor')} swatch={color}>
              <input
                type="color"
                aria-label={t('space.matteColor')}
                value={color}
                onChange={(e) => {
                  setColor(e.target.value)
                  setMatte('color')
                }}
                className="absolute inset-0 cursor-pointer opacity-0"
              />
            </MatteOption>
          </div>
        </div>
      )}

      {usable.length > 0 && (
        <Slider
          className="mt-5"
          size="sm"
          label={t('space.quality')}
          minValue={60}
          maxValue={100}
          step={1}
          value={quality}
          onChange={(v) => setQuality(Array.isArray(v) ? v[0] : v)}
        />
      )}
      {conflicts > 0 && <p className="mt-3 text-[12px] text-default-500">{t('space.conflicts', { count: conflicts })}</p>}
      {usable.length > 0 && <p className="mt-3 text-[12px] text-default-500">{t('space.trashNote')}</p>}

      <div className="mt-6 flex justify-end gap-2">
        {!selected && candidates && candidates.length > 0 && (
          <Button variant="light" radius="full" className="mr-auto" startContent={<ChevronLeft className="size-4" />} onPress={() => setStep('types')}>
            {t('space.back')}
          </Button>
        )}
        <Button variant="light" radius="full" onPress={onClose}>
          {t('space.cancel')}
        </Button>
        {usable.length > 0 && (
          <Button className="btn-brand" radius="full" isDisabled={chosen.length === 0} onPress={start}>
            {t('space.convertGo', { count: chosen.length })}
          </Button>
        )}
      </div>
    </ModalBody>
  )
}

function Thumb({ id }: { id: string }) {
  const url = useReviewStore((s) => s.photos[id]?.thumbUrl ?? null)
  return (
    <span
      className="h-9 w-12 overflow-hidden rounded-md border border-white/10"
      style={{ background: 'repeating-conic-gradient(#cccccc 0 25%, #ffffff 0 50%) 0 0/10px 10px' }}
    >
      {url && <img src={url} alt="" className="h-full w-full object-cover" draggable={false} />}
    </span>
  )
}

function MatteOption({
  value,
  current,
  onPick,
  label,
  sub,
  swatch,
  children,
}: {
  value: Matte
  current: Matte
  onPick: (m: Matte) => void
  label: string
  sub?: string
  swatch?: string
  children?: React.ReactNode
}) {
  const on = value === current
  return (
    <button
      type="button"
      role="radio"
      aria-checked={on}
      onClick={() => onPick(value)}
      className={cn(
        'focus-ring relative rounded-xl border px-3 py-2 text-left text-[13px] transition-colors',
        on ? 'border-[#8b7bf0] bg-[#8b7bf0]/15' : 'border-white/10 hover:bg-white/[0.05]',
      )}
    >
      <span className="flex items-center gap-1.5 font-medium">
        {swatch && <span className="size-3 shrink-0 rounded-[3px] border border-white/30" style={{ background: swatch }} />}
        {label}
      </span>
      {sub && <span className="mt-0.5 block text-[11px] text-default-500">{sub}</span>}
      {children}
    </button>
  )
}
