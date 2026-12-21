import { cn } from '@/lib/cn'

/** DupImg Remover symbol: a broom (dark handle, blue bristles). */
export function AppMark({ className, size = 24 }: { className?: string; size?: number }) {
  return (
    <svg viewBox="96 0 320 512" width={(size * 320) / 512} height={size} aria-hidden className={cn('shrink-0', className)}>
      <rect x="249" y="8" width="58" height="222" rx="29" className="fill-[#3a4350] dark:fill-[#c3cad6]" />
      <path d="M244 220 H312 Q318 220 319 226 L322 256 H234 L237 226 Q238 220 244 220 Z" className="fill-[#3a4350] dark:fill-[#c3cad6]" />
      <path d="M200 256 H356 Q362 256 364 262 L376 310 H180 L192 262 Q194 256 200 256 Z" className="fill-[#3a4350] dark:fill-[#c3cad6]" />
      <path
        d="M176 343 H380 C388 395 389 440 381 482 C362 488 346 492 328 495 L324 412 C322 405 316 405 315 412 C311 448 305 478 297 501 C274 505 250 505 228 501 L233 410 C232 404 226 404 224 410 C217 444 205 474 192 497 C170 494 148 490 126 485 C150 445 170 395 176 343 Z"
        fill="#3064cc"
      />
    </svg>
  )
}

/** "DupImg Remover" lock-up: the broom, then the name. */
export function AppLogo({ className, size = 'md' }: { className?: string; size?: 'sm' | 'md' | 'lg' }) {
  const text = size === 'sm' ? 'text-[15px]' : size === 'lg' ? 'text-[30px]' : 'text-xl'
  const mark = size === 'sm' ? 22 : size === 'lg' ? 40 : 26
  return (
    <span className={cn('inline-flex items-center gap-1.5 text-foreground', className)} aria-label="DupImg Remover">
      <AppMark size={mark} className={size === 'sm' ? 'mr-0.5' : 'mr-1'} />
      <span className={cn('font-semibold leading-none tracking-tight', text)}>DupImg</span>
      <span className={cn('font-semibold leading-none tracking-tight text-[#3064cc] dark:text-[#7da2f0]', text)}>Remover</span>
    </span>
  )
}
