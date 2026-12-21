import { AppWindow, FolderSearch } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { api } from '@/lib/api'
import { useT } from '@/lib/i18n'
import { notify } from '@/lib/notify'
import { isMac } from '@/lib/platform'
import { toCullError } from '@/lib/api/errors'

/**
 * Right-click on a large photo: the app's own menu (open the original in its
 * default app, show it in Finder) instead of the web view's, whose "Open
 * Image in New Window" does nothing in the app.
 */
export interface MenuExtra {
  key: string
  icon: ReactNode
  label: string
  onSelect: () => void
}

/** `extra`: items shown above Open / Show in Finder (e.g. "Keep this one instead" on a burst frame). */
export function PhotoContextMenu({
  projectId,
  photoId,
  extra = [],
  children,
}: {
  projectId: string | null
  photoId: string | null
  extra?: MenuExtra[]
  children: ReactNode
}) {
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
    ...extra.map((item) => ({ key: item.key, icon: item.icon, label: item.label, onClick: () => { setAt(null); item.onSelect() } })),
    { key: 'open', icon: <AppWindow className="size-4" />, label: t('loupe.openDefault'), onClick: () => run((p, id) => api().openPhoto(p, id)) },
    { key: 'reveal', icon: <FolderSearch className="size-4" />, label: isMac() ? t('loupe.showInFinder') : t('common.revealInExplorer'), onClick: () => run((p, id) => api().revealPhoto(p, id)) },
  ]

  return (
    <div
      className="contents"
      onContextMenu={(e) => {
        e.preventDefault()
        if (!projectId || !photoId) return
        // Kept inside the window.
        setAt({ x: Math.min(e.clientX, window.innerWidth - 248), y: Math.min(e.clientY, window.innerHeight - 48 - 40 * items.length) })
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
                onClick={item.onClick}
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
