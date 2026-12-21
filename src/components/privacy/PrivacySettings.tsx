import { ShieldCheck } from 'lucide-react'
import { useT } from '@/lib/i18n'

/** Settings → Privacy: nothing leaves this computer. */
export function PrivacySettings() {
  const t = useT()
  return (
    <div>
      <h3 className="mb-2 text-lg font-semibold tracking-tight text-foreground">{t('settings.nav.privacy')}</h3>
      <div className="mt-3 flex items-center gap-3 rounded-2xl border border-success/20 bg-success/[0.06] px-4 py-3">
        <ShieldCheck className="size-5 shrink-0 text-success" aria-hidden />
        <p className="text-pretty text-[13px] font-medium leading-snug text-foreground">{t('settings.privacy.never')}</p>
      </div>
    </div>
  )
}
