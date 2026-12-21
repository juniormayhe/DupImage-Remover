import { Popover, PopoverContent, PopoverTrigger } from '@heroui/react'
import { Check } from 'lucide-react'
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { cn } from '@/lib/cn'
import { useT } from '@/lib/i18n'
import { hexToRgb, hsvToRgb, rgbToHex, rgbToHsv, type Hsv } from './colorMath'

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
  const [more, setMore] = useState(false)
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
        else setMore(false)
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
      <PopoverContent className={cn('items-stretch p-3', more ? 'w-[280px]' : 'w-[232px]')}>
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
        {more ? (
          <ColorPanel color={color} onPick={pick} />
        ) : (
          <button
            type="button"
            onClick={() => setMore(true)}
            className="focus-ring mt-3 w-full rounded-lg border border-white/15 py-1.5 text-[12px] hover:bg-white/[0.06]"
          >
            {t('space.matteMore')}
          </button>
        )}
      </PopoverContent>
    </Popover>
  )
}

/** Drag on an element; reports the pointer position as 0–1 fractions of its box. */
function useDrag(onMove: (x: number, y: number) => void) {
  return (e: ReactPointerEvent<HTMLDivElement>) => {
    const el = e.currentTarget
    el.setPointerCapture(e.pointerId)
    const report = (cx: number, cy: number) => {
      const r = el.getBoundingClientRect()
      onMove(Math.min(1, Math.max(0, (cx - r.left) / r.width)), Math.min(1, Math.max(0, (cy - r.top) / r.height)))
    }
    report(e.clientX, e.clientY)
    const move = (ev: PointerEvent) => report(ev.clientX, ev.clientY)
    const up = () => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
      el.removeEventListener('pointercancel', up)
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', up)
  }
}

function ColorPanel({ color, onPick }: { color: string; onPick: (hex: string) => void }) {
  const t = useT()
  // Keep HSV here so the hue survives greys and black, where RGB forgets it.
  const [hsv, setHsv] = useState<Hsv>(() => rgbToHsv(hexToRgb(color)))
  const own = useRef(color)
  useEffect(() => {
    if (color === own.current) return
    own.current = color
    setHsv(rgbToHsv(hexToRgb(color)))
  }, [color])

  const set = (next: Hsv) => {
    setHsv(next)
    const hex = rgbToHex(hsvToRgb(next))
    own.current = hex
    onPick(hex)
  }
  const shade = useDrag((x, y) => set({ ...hsv, s: x, v: 1 - y }))
  const hue = useDrag((x) => set({ ...hsv, h: x * 360 }))
  const rgb = hexToRgb(color)
  const pure = rgbToHex(hsvToRgb({ h: hsv.h, s: 1, v: 1 }))

  return (
    <div className="mt-3 flex flex-col gap-3">
      <div
        role="slider"
        tabIndex={0}
        aria-label={t('space.matteShade')}
        aria-valuetext={color.toUpperCase()}
        onPointerDown={shade}
        onKeyDown={(e) => {
          const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key]
          if (!d) return
          e.preventDefault()
          const step = e.shiftKey ? 0.1 : 0.02
          const [dx, dy] = [d[0] * step, d[1] * step]
          set({ ...hsv, s: Math.min(1, Math.max(0, hsv.s + dx)), v: Math.min(1, Math.max(0, hsv.v + dy)) })
        }}
        className="focus-ring relative h-36 cursor-crosshair touch-none rounded-lg"
        style={{ background: `linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, ${pure})` }}
      >
        <span
          className="pointer-events-none absolute size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_0_1px_rgba(0,0,0,.5)]"
          style={{ left: `${hsv.s * 100}%`, top: `${(1 - hsv.v) * 100}%`, background: color }}
        />
      </div>
      <div
        role="slider"
        tabIndex={0}
        aria-label={t('space.matteHue')}
        aria-valuemin={0}
        aria-valuemax={360}
        aria-valuenow={Math.round(hsv.h)}
        onPointerDown={hue}
        onKeyDown={(e) => {
          const d = e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : 0
          if (!d) return
          e.preventDefault()
          set({ ...hsv, h: (hsv.h + d * (e.shiftKey ? 30 : 5) + 360) % 360 })
        }}
        className="focus-ring relative h-3 cursor-pointer touch-none rounded-full"
        style={{ background: 'linear-gradient(to right,#f00,#ff0,#0f0,#0ff,#00f,#f0f,#f00)' }}
      >
        <span
          className="pointer-events-none absolute top-1/2 size-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_0_1px_rgba(0,0,0,.5)]"
          style={{ left: `${(hsv.h / 360) * 100}%`, background: pure }}
        />
      </div>
      <div className="grid grid-cols-3 gap-2">
        {(['R', 'G', 'B'] as const).map((ch, i) => (
          <label key={ch} className="flex items-center gap-1.5 text-[11px] text-default-500">
            {ch}
            <input
              type="number"
              min={0}
              max={255}
              value={rgb[i]}
              onChange={(e) => {
                const n = Number(e.target.value)
                if (!Number.isFinite(n)) return
                const next = [...rgb] as typeof rgb
                next[i] = Math.min(255, Math.max(0, Math.round(n)))
                const hex = rgbToHex(next)
                own.current = ''
                onPick(hex)
              }}
              className="h-7 w-full min-w-0 rounded-md border border-white/15 bg-black/30 px-1.5 font-mono text-[12px] text-foreground outline-none focus:border-[#8b7bf0]"
            />
          </label>
        ))}
      </div>
    </div>
  )
}
