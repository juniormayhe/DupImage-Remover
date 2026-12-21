import { AppWindow, FolderSearch } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { api } from '@/lib/api'
import { useT } from '@/lib/i18n'
import { notify } from '@/lib/notify'
import { toCullError } from '@/lib/api/errors'

/**
 * Right-click on a large photo: the app's own menu (open the original in its
 * default app, show it in Finder) instead of the web view's, whose "Open
 * Image in New Window" does nothing in the app.
 */
export function PhotoContextMenu({ projectId, photoId, children }: { projectId: string | null; photoId: string | null; children: ReactNode }) {
  const t = useT()
  const [at, setAt] = useState<{ x: number; y: number } | null>(null)

  useEffect(() => {
    if (!at) return
    const close = () => setAt(null)
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        close()
      }
    }
    window.addEventListener('pointerdown', close)
    window.addEventListener('blur', close)
    window.addEventListener('resize', close)
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('pointerdown', close)
      window.removeEventListener('blur', close)
      window.removeEventListener('resize', close)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [at])

  const run = (action: (projectId: string, photoId: string) => Promise<void>) => {
    setAt(null)
    if (!projectId || !photoId) return
    action(projectId, photoId).catch((error) => notify({ title: t('errors.generic'), description: toCullError(error).message, tone: 'danger' }))
  }

  const items = [
    { key: 'open', icon: <AppWindow className="size-4" />, label: t('loupe.openDefault'), action: (p: string, id: string) => api().openPhoto(p, id) },
    { key: 'reveal', icon: <FolderSearch className="size-4" />, label: t('loupe.showInFinder'), action: (p: string, id: string) => api().revealPhoto(p, id) },
  ]

  return (
    <div
      className="contents"
      onContextMenu={(e) => {
        e.preventDefault()
        if (!projectId || !photoId) return
        // Kept inside the window.
        setAt({ x: Math.min(e.clientX, window.innerWidth - 248), y: Math.min(e.clientY, window.innerHeight - 96) })
      }}
    >
      {children}
      {at &&
        createPortal(
          <div
            role="menu"
            className="fixed z-[100] w-60 rounded-xl border border-white/10 bg-[#1f1f22]/95 p-1 text-[13px] text-white shadow-2xl backdrop-blur-xl"
            style={{ left: at.x, top: at.y }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            {items.map((item) => (
              <button
                key={item.key}
                type="button"
                role="menuitem"
                onClick={() => run(item.action)}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-white/85 hover:bg-white/10 hover:text-white"
              >
                {item.icon}
                {item.label}
              </button>
            ))}
          </div>,
          document.body,
        )}
    </div>
  )
}
