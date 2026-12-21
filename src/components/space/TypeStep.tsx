import { Button } from '@heroui/react'
import type { ReactNode } from 'react'
import type { FileKind } from '@/lib/contract'
import { cn } from '@/lib/cn'
import { formatBytes, formatNumber } from '@/lib/format'
import { useT } from '@/lib/i18n'
import { useReviewStore } from '@/store/review-store'

export const KIND_LABEL: Record<FileKind, string> = {
  jpeg: 'JPEG',
  png: 'PNG',
  tiff: 'TIFF',
  webp: 'WebP',
  avif: 'AVIF',
  svg: 'SVG',
  heif: 'HEIC',
  raw: 'RAW',
}

/** `all`, or the kinds picked. */
export type KindChoice = 'all' | FileKind[]

export function pickKind(choice: KindChoice, kind: FileKind | 'all'): KindChoice {
  if (kind === 'all') return 'all'
  if (choice === 'all') return [kind]
  const next = choice.includes(kind) ? choice.filter((k) => k !== kind) : [...choice, kind]
  return next.length === 0 ? 'all' : next
}

export function matchesKind(choice: KindChoice, kind: FileKind): boolean {
  return choice === 'all' || choice.includes(kind)
}

/** The photos selected in the grid, or null when none is: then the whole album counts. */
export function useSelectedIds(): Set<string> | null {
  const selection = useReviewStore((s) => s.selection)
  const count = useReviewStore((s) => s.selectionCount)
  return count > 0 ? new Set(Object.keys(selection)) : null
}

interface Item {
  kind: FileKind
  size: number
}

/**
 * First step of Convert / Shrink when no photo is selected: which file types
 * of the album to work on. "All" is the default.
 */
export function TypeStep({
  icon,
  title,
  kinds,
  items,
  choice,
  onChoice,
  onContinue,
  onCancel,
}: {
  icon: ReactNode
  title: string
  kinds: FileKind[]
  items: Item[]
  choice: KindChoice
  onChoice: (c: KindChoice) => void
  onContinue: () => void
  onCancel: () => void
}) {
  const t = useT()
  const count = (k: FileKind | 'all') => items.filter((i) => k === 'all' || i.kind === k).length
  const chosen = items.filter((i) => matchesKind(choice, i.kind))
  const bytes = chosen.reduce((s, i) => s + i.size, 0)
  const chip = (k: FileKind | 'all', label: string) => {
    const n = count(k)
    const on = k === 'all' ? choice === 'all' : choice !== 'all' && choice.includes(k)
    return (
      <button
        key={k}
        type="button"
        role="checkbox"
        aria-checked={on}
        disabled={n === 0}
        onClick={() => onChoice(pickKind(choice, k))}
        className={cn(
          'focus-ring flex items-center gap-2 rounded-full border px-4 py-2 text-[14px] font-medium transition-colors',
          on ? 'border-[#8b7bf0] bg-[#8b7bf0]/20 text-white' : 'border-white/10 text-default-600 hover:bg-white/[0.06]',
          n === 0 && 'cursor-not-allowed opacity-40 hover:bg-transparent',
        )}
      >
        {label}
        <span className="text-[12px] text-default-500 tabular">{formatNumber(n)}</span>
      </button>
    )
  }
  return (
    <>
      <div className="flex items-start gap-4">
        <span className="brand-fill flex size-11 shrink-0 items-center justify-center rounded-xl">{icon}</span>
        <div className="min-w-0">
          <p className="text-[18px] font-semibold">{title}</p>
          <p className="mt-1 text-[13px] text-default-500">{t('space.typesBody')}</p>
        </div>
      </div>
      <div role="group" aria-label={title} className="mt-6 flex flex-wrap gap-2">
        {chip('all', t('space.typesAll'))}
        {kinds.map((k) => chip(k, KIND_LABEL[k]))}
      </div>
      <p className="mt-4 text-[13px] text-default-500">
        {t('space.typesPicked', { count: chosen.length, size: formatBytes(bytes) })}
      </p>
      <div className="mt-6 flex justify-end gap-2">
        <Button variant="light" radius="full" onPress={onCancel}>
          {t('space.cancel')}
        </Button>
        <Button className="btn-brand" radius="full" isDisabled={chosen.length === 0} onPress={onContinue}>
          {t('space.continue')}
        </Button>
      </div>
    </>
  )
}
