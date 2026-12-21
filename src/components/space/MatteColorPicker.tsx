import { Popover, PopoverContent, PopoverTrigger } from '@heroui/react'
import { Check } from 'lucide-react'
import { useRef, useState } from 'react'
import { cn } from '@/lib/cn'
import { useT } from '@/lib/i18n'

export const MATTE_PRESETS = ['#ffffff', '#f2f2f2', '#d9d9d9', '#f5efe6', '#e8f0f8', '#808080', '#333333', '#000000']

/** "#abc", "abc", "#aabbcc" or "aabbcc" → "#aabbcc"; anything else → null. */
export function parseHex(input: string): string | null {
  const s = input.trim().replace(/^#/, '').toLowerCase()
  if (/^[0-9a-f]{3}$/.test(s)) return `#${s[0]}${s[0]}${s[1]}${s[1]}${s[2]}${s[2]}`
  if (/^[0-9a-f]{6}$/.test(s)) return `#${s}`
  return null
}

export function MatteColorPicker({
  color,
  on,
  label,
  onPick,
}: {
  color: string
  on: boolean
  label: string
  onPick: (hex: string) => void
}) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState(color)
  const native = useRef<HTMLInputElement>(null)
  const valid = parseHex(draft) !== null

  const pick = (hex: string) => {
    setDraft(hex)
    onPick(hex)
  }

  return (
    <Popover
      placement="top"
      isOpen={open}
      onOpenChange={(o) => {
        setOpen(o)
        if (o) setDraft(color)
      }}
      offset={8}
      radius="lg"
    >
      <PopoverTrigger>
        <button
          type="button"
          role="radio"
          aria-checked={on}
          aria-haspopup="dialog"
          onClick={() => onPick(color)}
          className={cn(
            'focus-ring relative rounded-xl border px-3 py-2 text-left text-[13px] transition-colors',
            on ? 'border-[#8b7bf0] bg-[#8b7bf0]/15' : 'border-white/10 hover:bg-white/[0.05]',
          )}
        >
          <span className="flex items-center gap-1.5 font-medium">
            <span className="size-3 shrink-0 rounded-[3px] border border-white/30" style={{ background: color }} />
            {label}
          </span>
          <span className="mt-0.5 block font-mono text-[11px] text-default-500">{color.toUpperCase()}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-[232px] items-stretch p-3">
        <div className="grid grid-cols-4 gap-2" role="listbox" aria-label={label}>
          {MATTE_PRESETS.map((hex) => (
            <button
              key={hex}
              type="button"
              role="option"
              aria-selected={hex === color}
              aria-label={hex.toUpperCase()}
              title={hex.toUpperCase()}
              onClick={() => pick(hex)}
              className={cn(
                'focus-ring grid h-9 place-items-center rounded-lg border',
                hex === color ? 'border-[#8b7bf0] ring-2 ring-[#8b7bf0]/50' : 'border-white/20',
              )}
              style={{ background: hex }}
            >
              {hex === color && <Check className="size-4 text-[#8b7bf0] drop-shadow" aria-hidden />}
            </button>
          ))}
        </div>
        <label className="mt-3 block text-[11px] text-default-500">
          {t('space.matteHex')}
          <span className="mt-1 flex items-center gap-2">
            <span className="size-7 shrink-0 rounded-md border border-white/30" style={{ background: parseHex(draft) ?? color }} />
            <input
              value={draft}
              spellCheck={false}
              maxLength={7}
              aria-invalid={!valid}
              onChange={(e) => {
                setDraft(e.target.value)
                const hex = parseHex(e.target.value)
                if (hex) onPick(hex)
              }}
              onBlur={() => setDraft(parseHex(draft) ?? color)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && valid) setOpen(false)
              }}
              placeholder="#F2F2F2"
              className={cn(
                'h-7 w-full rounded-md border bg-black/30 px-2 font-mono text-[13px] text-foreground outline-none',
                valid ? 'border-white/15 focus:border-[#8b7bf0]' : 'border-danger',
              )}
            />
          </span>
        </label>
        <button
          type="button"
          onClick={() => native.current?.click()}
          className="focus-ring mt-3 w-full rounded-lg border border-white/15 py-1.5 text-[12px] hover:bg-white/[0.06]"
        >
          {t('space.matteMore')}
        </button>
        <input
          ref={native}
          type="color"
          tabIndex={-1}
          aria-hidden
          value={color}
          onChange={(e) => pick(e.target.value)}
          className="pointer-events-none absolute size-0 opacity-0"
        />
      </PopoverContent>
    </Popover>
  )
}
