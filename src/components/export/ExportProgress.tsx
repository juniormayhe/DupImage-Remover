import { Button, Spinner } from '@heroui/react'
import { CircleCheck, FolderSearch, Info, TriangleAlert } from 'lucide-react'
import type { ReactNode } from 'react'
import { IconBox } from '@/components/ui/IconBox'
import { api } from '@/lib/api'
import { useT } from '@/lib/i18n'
import { isMac } from '@/lib/platform'
import { exportErrorText, useExportStore } from '@/store/export-store'

/** The export under way. */
export function ExportRunning() {
  const t = useT()
  return (
    <div className="flex flex-col items-center px-10 py-14 text-center" role="status" aria-live="polite">
      <Spinner color="current" className="text-[#5840f0] dark:text-[#a599f5]" />
      <p className="mt-5 text-base font-semibold text-foreground">{t('export.running')}</p>
      <p className="mt-1 text-sm text-default-500">{t('export.runningBody')}</p>
    </div>
  )
}

function Line({ children, tone = 'success' }: { children: ReactNode; tone?: 'success' | 'danger' }) {
  return (
    <li className="flex items-center gap-2.5 text-[13px] text-foreground">
      {tone === 'success' ? <CircleCheck className="size-4 shrink-0 text-success" aria-hidden /> : <TriangleAlert className="size-4 shrink-0 text-danger" aria-hidden />}
      {children}
    </li>
  )
}

export function ExportReportView() {
  const t = useT()
  const context = useExportStore((s) => s.context)
  const report = useExportStore((s) => s.report)
  const error = useExportStore((s) => s.error)
  const errorCode = useExportStore((s) => s.errorCode)
  const folder = context?.rejectsFolder ?? '_Rejected'

  return (
    <div className="px-8 py-8">
      <div className="flex flex-col items-center text-center">
        <IconBox icon={error ? TriangleAlert : CircleCheck} size="lg" tone={error ? 'warning' : 'success'} />
        <h2 className="mt-4 text-lg font-semibold text-foreground">{t('export.reportTitle')}</h2>
      </div>
      <ul className="mx-auto mt-6 max-w-md space-y-2.5 rounded-2xl border border-default-200/70 p-5 dark:border-white/[0.07]">
        {report && report.xmpWritten > 0 && <Line>{t('export.reportXmp', { count: report.xmpWritten })}</Line>}
        {report && report.copied > 0 && <Line>{t('export.reportCopied', { count: report.copied })}</Line>}
        {report && report.moved > 0 && (
          <Line>
            {t('export.reportMoved', { count: report.moved })} <span className="font-mono text-xs text-default-400">{folder}</span>
          </Line>
        )}
        {report?.fileListPath && <Line>{t('export.reportList')}</Line>}
        {report && report.errors.length > 0 && (
          <li>
            <Line tone="danger">{t('export.reportErrors', { count: report.errors.length })}</Line>
            <ul className="mt-1.5 max-h-24 space-y-0.5 overflow-y-auto pl-6 font-mono text-[11px] text-default-500">
              {report.errors.slice(0, 20).map((e) => (
                <li key={e.photoId} className="selectable truncate">
                  {e.message}
                </li>
              ))}
            </ul>
          </li>
        )}
        {error && <Line tone="danger">{exportErrorText(errorCode, error)}</Line>}
      </ul>
      {context?.xmp && report && report.xmpWritten > 0 && (
        <p className="mx-auto mt-4 flex max-w-md items-start gap-2 text-xs leading-snug text-default-500">
          <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          {t('export.lightroomHint')}
        </p>
      )}
      {context && (
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <Button variant="flat" startContent={<FolderSearch className="size-4" />} onPress={() => void api().revealInFolder(context.revealPath)}>
            {isMac() ? t('common.revealInFinder') : t('common.revealInExplorer')}
          </Button>
        </div>
      )}
    </div>
  )
}
