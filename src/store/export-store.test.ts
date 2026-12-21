import { beforeEach, describe, expect, it } from 'vitest'
import { setApi } from '@/lib/api'
import { CullError } from '@/lib/api/errors'
import { createMockApi } from '@/lib/api/mock'
import type { ExportOptions } from '@/lib/contract'
import { useExportStore } from './export-store'

const PROJECT = 'prj-lea-thomas'
const OPTIONS: ExportOptions = {
  xmp: { enabled: true, rating: { selected: 3, toReview: 0, rejected: -1 }, label: { selected: 'green', toReview: 'yellow', rejected: 'red' }, keepUserMarks: true },
  copySelected: { enabled: false, destination: null, includeRaw: true, includeJpeg: true, keepStructure: true },
  moveRejected: { enabled: true, folderName: '_Rejected' },
  fileList: false,
}
const CONTEXT = { revealPath: '/Users/camille/Photos', rejectsFolder: '_Rejected', xmp: true }

function setup() {
  const api = createMockApi({ thumbnails: false, storage: null, latency: 0, speed: 50, params: new URLSearchParams('mockNoPopups=1') })
  setApi(api)
  useExportStore.getState().reset()
  return api
}

describe('export store: export to disk', () => {
  beforeEach(() => {
    useExportStore.getState().reset()
  })

  it('writes the files, then reports what it did', async () => {
    setup()
    await useExportStore.getState().run(PROJECT, OPTIONS, CONTEXT)
    const s = useExportStore.getState()
    expect(s).toMatchObject({ phase: 'done', error: null, context: CONTEXT })
    expect(s.report?.xmpWritten).toBeGreaterThan(0)
    expect(s.report?.moved).toBeGreaterThan(0)
  })

  it('reports a failure in the photographer’s words', async () => {
    const api = setup()
    setApi({ ...api, exportProject: () => Promise.reject(new CullError('diskFull', 'No space left on device')) })
    await useExportStore.getState().run(PROJECT, OPTIONS, CONTEXT)
    expect(useExportStore.getState()).toMatchObject({ phase: 'done', errorCode: 'diskFull', report: null })
  })

  it('goes back to the options on reset', async () => {
    setup()
    await useExportStore.getState().run(PROJECT, OPTIONS, CONTEXT)
    useExportStore.getState().reset()
    expect(useExportStore.getState()).toMatchObject({ phase: 'configure', report: null, context: null })
  })
})
