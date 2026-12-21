import {
  DEFAULT_SETTINGS,
  type AnalysisSummary,
  type AppInfo,
  type AppSettings,
  type Assessment,
  type CullApi,
  type CullEvents,
  type CullSettings,
  type ExportOptions,
  type ExportReport,
  type PhotoView,
  type Precision,
  type ProjectData,
  type ProjectSummary,
  type TranscodeResult,
  type Reason,
  type Scene,
  type SimilarGroup,
  type Stage,
  type UpdateStatus,
  type UserMark,
} from '@/lib/contract'
import { countDecisions, EMPTY_MARK, finalDecision } from '@/lib/review/decision'
import { createRng, hashString } from '@/lib/procedural/random'
import { normalizeCriteria } from '@/lib/criteria'
import { detectLanguage, isLanguage } from '@/lib/i18n'
import { CullError } from '../errors'
import { assess, buildGroups, buildScenes, groupInfos } from './decide'
import {
  daysAgo,
  MOCK_APP_INFO,
  MOCK_PROJECTS,
  MOCK_SETTINGS,
  MOCK_UPDATE_NOTES,
  MOCK_UPDATE_VERSION,
  NEW_FOLDER,
  SCENE_LABELS,
  shootDay,
  type MockProjectDef,
} from './fixtures'
import { MockImages } from './images'
import { searchRecords } from './search'
import { mockStats, type MockRun } from './stats'
import { generateShoot, WEDDING_SCENES, type MockRecord } from './shoot'

export interface MockOptions {
  /** analysis speed multiplier */
  speed?: number
  /** render procedural previews (needs a DOM canvas) */
  thumbnails?: boolean
  /** persistence of settings between reloads */
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null
  /**
   * overrides (`?mockCount=5000`; `mockOffline=1`: the network unreachable;
   * `mockOnboarded=0`: first launch (welcome); `mockProjects=4`: number of
   * recent projects; `mockUpdate=available`: a newer version is published)
   */
  params?: URLSearchParams
  /** simulated latency of commands, ms */
  latency?: number
}

interface ProjectState {
  def: MockProjectDef
  createdAt: number
  lastOpenedAt: number
  records: MockRecord[] | null
  byId: Map<string, MockRecord>
  marks: Map<string, UserMark>
  assessments: Map<string, Assessment>
  analyzed: Set<string>
  analyzedAt: number | null
  precision: Precision | null
  settings: CullSettings
  groups: SimilarGroup[]
  scenes: Scene[]
  sceneOf: Map<string, number>
  thumbs: Map<string, string>
  cover: string | null
  stopAnalysis: (() => void) | null
  thumbsScheduled: boolean
}

type Handler<E extends keyof CullEvents> = (payload: CullEvents[E]) => void

const STORAGE_SETTINGS = 'dupimg:mock-settings'

function safeStorage(): Pick<Storage, 'getItem' | 'setItem'> | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

function navigatorOnline(): boolean {
  return typeof navigator === 'undefined' || navigator.onLine !== false
}

/**
 * In-memory fake engine: a believable DupImg Remover for UI development,
 * screenshots and tests. Deterministic shoots, streamed analysis and export.
 */
export function createMockApi(options: MockOptions = {}): CullApi {
  const params = options.params ?? (typeof location !== 'undefined' ? new URLSearchParams(location.search) : new URLSearchParams())
  const storage = options.storage === undefined ? safeStorage() : options.storage
  const speed = options.speed ?? (Number(params.get('mockSpeed')) || 1)
  const latency = options.latency ?? 120
  const images = new MockImages(options.thumbnails ?? (params.get('mockThumbs') === '0' ? false : undefined))
  const now = () => Date.now()
  // `?mockOffline=1`: the network unreachable (app updates).
  const offlineParam = params.get('mockOffline') === '1'
  const online = () => !offlineParam && navigatorOnline()

  // ---- events ----------------------------------------------------------------
  const handlers = new Map<keyof CullEvents, Set<Handler<keyof CullEvents>>>()
  function emit<E extends keyof CullEvents>(event: E, payload: CullEvents[E]): void {
    handlers.get(event)?.forEach((h) => {
      try {
        ;(h as Handler<E>)(payload)
      } catch (error) {
        console.error(`[mock] ${event} handler failed`, error)
      }
    })
  }
  const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
  const respond = async <T>(value: T | (() => T), ms = latency): Promise<T> => {
    if (ms > 0) await wait(ms)
    return typeof value === 'function' ? (value as () => T)() : value
  }

  // ---- persistent bits ----------------------------------------------------------
  const read = (key: string): string | null => {
    try {
      return storage?.getItem(key) ?? null
    } catch {
      return null
    }
  }
  const write = (key: string, value: string) => {
    try {
      storage?.setItem(key, value)
    } catch {
      /* private mode */
    }
  }

  let settings: AppSettings = { ...MOCK_SETTINGS }
  try {
    const saved = read(STORAGE_SETTINGS)
    if (saved) {
      const stored = JSON.parse(saved) as Partial<AppSettings>
      settings = { ...settings, ...stored, cull: normalizeCriteria(stored.cull ?? settings.cull) }
    }
  } catch {
    /* ignore */
  }
  const paramTheme = params.get('mockTheme')
  if (paramTheme === 'light' || paramTheme === 'dark' || paramTheme === 'system') settings.theme = paramTheme
  // In the browser preview, a first visit speaks the computer's language (the fixtures are French).
  if (typeof window !== 'undefined' && !read(STORAGE_SETTINGS)) settings.language = detectLanguage()
  const paramLang = params.get('mockLang')
  if (isLanguage(paramLang)) settings.language = paramLang
  const paramOnboarded = params.get('mockOnboarded')
  if (paramOnboarded === '0' || paramOnboarded === '1') settings.onboarded = paramOnboarded === '1'

  const appInfo: AppInfo =
    params.get('mockModels') === 'missing'
      ? { ...MOCK_APP_INFO, modelsReady: false, capabilities: { faces: true, eyes: false, embeddings: false, aesthetic: false, textSearch: false } }
      : { ...MOCK_APP_INFO, platform: typeof window !== 'undefined' ? 'macos' : 'web' }

  // ---- projects -------------------------------------------------------------------
  const projects = new Map<string, ProjectState>()
  /** Analyses that measured photos, for the statistics (forgotten with their project, like the engine's). */
  let runs: (MockRun & { projectId: string })[] = []
  const mockCount = Number(params.get('mockCount')) || null
  const projectLimit = Number(params.get('mockProjects'))

  function addProject(def: MockProjectDef): ProjectState {
    const state: ProjectState = {
      def,
      createdAt: daysAgo(def.openedDaysAgo + 2),
      lastOpenedAt: daysAgo(def.openedDaysAgo),
      records: null,
      byId: new Map(),
      marks: new Map(),
      assessments: new Map(),
      analyzed: new Set(),
      analyzedAt: def.analyzed ? daysAgo(def.analyzed.daysAgo) : null,
      precision: def.analyzed ? 'standard' : null,
      // Like the engine: a project never analysed starts from the defaults.
      settings: def.analyzed ? { ...DEFAULT_SETTINGS } : { ...settings.cull },
      groups: [],
      scenes: [],
      sceneOf: new Map(),
      thumbs: new Map(),
      cover: null,
      stopAnalysis: null,
      thumbsScheduled: false,
    }
    projects.set(def.id, state)
    if (def.analyzed) {
      // Its analysis, at the simulated Standard speed (19 photos/s, plus the scan).
      const jitter = createRng(def.seed * 17).range(0.92, 1.12)
      runs.push({ projectId: def.id, precision: 'standard', photos: def.count, durationMs: Math.round((def.count / 19) * 1000 * jitter + 1400) })
    }
    return state
  }
  ;(projectLimit > 0 ? MOCK_PROJECTS.slice(0, projectLimit) : projectLimit === 0 && params.has('mockProjects') ? [] : MOCK_PROJECTS).forEach(addProject)

  function sceneLabel(kind: MockRecord['sceneKind']): string {
    return SCENE_LABELS[settings.language]?.[kind] ?? SCENE_LABELS.en[kind]
  }

  function ensureRecords(ps: ProjectState): MockRecord[] {
    if (ps.records) return ps.records
    const records = generateShoot({
      seed: ps.def.seed,
      count: ps.def.count,
      day: shootDay(ps.def.shotDaysAgo),
      scenes: ps.def.scenes,
      twins: ps.def.twins,
    })
    ps.records = records
    ps.byId = new Map(records.map((r) => [r.id, r]))
    if (ps.def.analyzed) {
      records.forEach((r) => ps.analyzed.add(r.id))
      decideAll(ps)
      seedMarks(ps)
    }
    return records
  }

  /** The photographer already reviewed part of an analysed shoot. */
  function seedMarks(ps: ProjectState): void {
    const rng = createRng(ps.def.seed * 31)
    const turn = createRng(ps.def.seed * 53)
    const records = ps.records ?? []
    const reviewed = Math.floor(records.length * 0.35)
    for (let i = 0; i < reviewed; i++) {
      const r = records[i]
      const a = ps.assessments.get(r.id)
      if (!a) continue
      if (a.verdict === 'keep' && rng.chance(0.3)) ps.marks.set(r.id, { flag: 'pick', rating: rng.pick([3, 4, 4, 5]), label: 'none' })
      else if (a.verdict === 'maybe' && rng.chance(0.35)) ps.marks.set(r.id, { flag: rng.chance(0.55) ? 'pick' : 'reject', rating: 0, label: 'none' })
      else if (a.verdict === 'keep' && rng.chance(0.06)) ps.marks.set(r.id, { flag: 'none', rating: 0, label: rng.pick(['green', 'blue', 'yellow'] as const) })
      // Now and then, the photographer turns the AI around.
      else if (a.verdict === 'reject' && turn.chance(0.06)) ps.marks.set(r.id, { flag: 'pick', rating: 0, label: 'none' })
      else if (a.verdict === 'keep' && turn.chance(0.04)) ps.marks.set(r.id, { flag: 'reject', rating: 0, label: 'none' })
    }
  }

  function decideAll(ps: ProjectState): void {
    const records = (ps.records ?? []).filter((r) => ps.analyzed.has(r.id))
    ps.groups = buildGroups(records, ps.settings)
    const infos = groupInfos(ps.groups, ps.byId, ps.settings)
    records.forEach((r) => ps.assessments.set(r.id, assess(r, ps.settings, infos.get(r.id) ?? null)))
    ps.scenes = buildScenes(records, ps.settings, sceneLabel)
    ps.sceneOf = new Map()
    ps.scenes.forEach((s) => s.photoIds.forEach((id) => ps.sceneOf.set(id, s.id)))
  }

  const transcodeCancel = new Set<string>()

  /** Pretends to rewrite photos, one every few milliseconds, with progress. */
  async function fakeRewrite(
    ps: ProjectState,
    items: { id: string; relPath: string; size: number; skip: boolean; ratio: number }[],
  ): Promise<TranscodeResult> {
    const projectId = ps.def.id
    transcodeCancel.delete(projectId)
    const result: Omit<TranscodeResult, 'project'> = { done: 0, unchanged: 0, skipped: [], bytesBefore: 0, bytesAfter: 0, cancelled: false }
    emit('transcode-progress', { projectId, done: 0, total: items.length })
    for (const [i, it] of items.entries()) {
      if (transcodeCancel.has(projectId)) {
        result.cancelled = true
        break
      }
      await wait(Math.max(4, 1200 / Math.max(1, items.length)))
      if (it.skip) {
        result.skipped.push({ relPath: it.relPath, reason: 'transparent', message: '' })
      } else if (it.ratio >= 1) {
        result.unchanged += 1
      } else {
        result.done += 1
        result.bytesBefore += it.size
        const after = Math.round(it.size * it.ratio)
        result.bytesAfter += after
        const r = ps.byId.get(it.id)
        if (r) r.sizeBytes = after
      }
      emit('transcode-progress', { projectId, done: i + 1, total: items.length })
    }
    transcodeCancel.delete(projectId)
    return { ...result, project: data(ps) }
  }

  function view(ps: ProjectState, r: MockRecord): PhotoView {
    const analyzed = ps.analyzed.has(r.id)
    const assessment = analyzed ? (ps.assessments.get(r.id) ?? null) : null
    const mark = ps.marks.get(r.id) ?? EMPTY_MARK
    return {
      id: r.id,
      relPath: r.relPath,
      fileName: r.fileName,
      kind: r.kind,
      hasRaw: r.hasRaw,
      hasJpeg: r.hasJpeg,
      sizeBytes: r.sizeBytes,
      capturedAt: r.capturedAt,
      width: r.width,
      height: r.height,
      exif: r.exif,
      thumbUrl: ps.thumbs.get(r.id) ?? null,
      status: analyzed ? 'analyzed' : 'pending',
      error: null,
      assessment,
      faces: analyzed ? r.faces : [],
      mark,
      decision: finalDecision(assessment?.verdict, mark),
      sceneId: ps.sceneOf.get(r.id) ?? null,
    }
  }

  function thumbKey(ps: ProjectState, r: MockRecord): string {
    return `${ps.def.seed}:${r.shot.seed}`
  }

  async function coverOf(ps: ProjectState): Promise<string | null> {
    if (ps.cover) return ps.cover
    const records = ensureRecords(ps)
    const kinds = ['couple', 'ceremony', 'prep', 'groups'] as const
    const wanted = kinds.filter((k) => ps.def.scenes.includes(k))
    const kind = wanted[ps.def.seed % Math.max(1, wanted.length)] ?? ps.def.scenes[0]
    const clean = (r: MockRecord) =>
      r.sceneKind === kind && r.shot.people.length > 0 && r.m.focus > 0.75 && r.m.motion < 0.3 && Math.abs(r.m.exposureBias) < 0.15 && (r.m.eyes ?? 1) > 0.6
    const candidates = records.filter(clean)
    const pick = candidates.length ? candidates[Math.floor(candidates.length * 0.4)] : records[Math.floor(records.length / 3)]
    if (!pick) return null
    ps.cover = await images.thumb(thumbKey(ps, pick), pick.shot, true)
    return ps.cover
  }

  function summary(ps: ProjectState): ProjectSummary {
    const records = ensureRecords(ps)
    return {
      id: ps.def.id,
      name: ps.def.name,
      rootPath: ps.def.rootPath,
      photoCount: records.length,
      rawCount: records.filter((r) => r.hasRaw).length,
      totalBytes: records.reduce((sum, r) => sum + r.sizeBytes, 0),
      createdAt: ps.createdAt,
      lastOpenedAt: ps.lastOpenedAt,
      analyzedAt: ps.analyzedAt,
      coverThumbUrl: ps.cover,
      counts: countDecisions(records.map((r) => view(ps, r))),
      settings: ps.settings,
      precision: ps.precision,
    }
  }

  function data(ps: ProjectState): ProjectData {
    const records = ensureRecords(ps)
    return {
      project: summary(ps),
      photos: records.map((r) => view(ps, r)),
      groups: ps.groups,
      scenes: ps.scenes,
    }
  }

  function project(projectId: string): ProjectState {
    const ps = projects.get(projectId)
    if (!ps) throw new CullError('notFound', `Unknown project ${projectId}`)
    return ps
  }

  /** Background generation of the previews of an analysed shoot. */
  function scheduleThumbs(ps: ProjectState): void {
    if (ps.thumbsScheduled || !images.enabled) return
    ps.thumbsScheduled = true
    // What the stacked grid shows first: singletons and the best frame of each group.
    const lead = new Set(ps.groups.map((g) => g.photoIds[0]))
    const grouped = new Set(ps.groups.flatMap((g) => g.photoIds))
    const records = ensureRecords(ps)
      .filter((r) => ps.analyzed.has(r.id) && !ps.thumbs.has(r.id))
      .map((r, i) => ({ r, key: (lead.has(r.id) || !grouped.has(r.id) ? 0 : 1) * 1e6 + i }))
      .sort((a, b) => a.key - b.key)
      .map(({ r }) => r)
    let batch: PhotoView[] = []
    let timer: ReturnType<typeof setTimeout> | null = null
    const flush = () => {
      timer = null
      if (!batch.length) return
      emit('photos-updated', { projectId: ps.def.id, photos: batch })
      batch = []
    }
    records.forEach((r) => {
      void images.thumb(thumbKey(ps, r), r.shot).then((url) => {
        if (!url) return
        ps.thumbs.set(r.id, url)
        batch.push(view(ps, r))
        timer ??= setTimeout(flush, 140)
      })
    })
  }

  // ---- analysis ---------------------------------------------------------------------
  function runAnalysis(ps: ProjectState, cullSettings: CullSettings): void {
    const records = ensureRecords(ps)
    const projectId = ps.def.id
    const started = now()
    let stopped = false
    ps.stopAnalysis = () => {
      stopped = true
    }
    ps.settings = { ...cullSettings }
    ps.analyzed.clear()
    ps.assessments.clear()
    ps.groups = []
    ps.scenes = []
    ps.sceneOf = new Map()
    ps.analyzedAt = null
    const precision: Precision = 'standard'

    const total = records.length
    const rate = 19 * speed
    let done = 0
    let measuredRate = 0
    let lastTick = now()

    const progress = (stage: Stage, d: number, current: string | null) => {
      const remaining = stage === 'analyzing' ? total - d : 0
      emit('analysis-progress', {
        projectId,
        stage,
        done: d,
        total,
        current,
        photosPerSecond: Math.round(measuredRate * 10) / 10,
        etaMs: stage === 'analyzing' && measuredRate > 0 ? Math.round((remaining / measuredRate) * 1000 + 1500 / speed) : null,
      })
    }

    // Scanning: quick pass over the files.
    let scanned = 0
    const scan = () => {
      if (stopped) return
      scanned = Math.min(total, scanned + Math.ceil(total / 8))
      progress('scanning', scanned, records[scanned - 1]?.relPath ?? null)
      if (scanned < total) setTimeout(scan, 90 / speed)
      else setTimeout(analyze, 120 / speed)
    }

    let budget = 0
    const inflight: Promise<unknown>[] = []
    const analyze = () => {
      if (stopped) return
      const t = now()
      const dt = (t - lastTick) / 1000
      lastTick = t
      budget += rate * dt * (0.8 + Math.random() * 0.4)
      const n = Math.min(total - done, Math.floor(budget))
      budget -= n
      const batch = records.slice(done, done + n)
      done += n
      const instant = n / Math.max(dt, 0.001)
      measuredRate = measuredRate ? measuredRate * 0.85 + instant * 0.15 : rate
      inflight.push(Promise.all(
        batch.map(async (r) => {
          const url = await images.thumb(thumbKey(ps, r), r.shot, true)
          if (stopped) return
          if (url) ps.thumbs.set(r.id, url)
          ps.analyzed.add(r.id)
          ps.assessments.set(r.id, assess(r, ps.settings, null))
          emit('analysis-photo', { projectId, photo: view(ps, r) })
        }),
      ))
      progress('analyzing', done, records[done - 1]?.fileName ?? null)
      if (done < total) setTimeout(analyze, 110)
      else void Promise.all(inflight).then(() => setTimeout(group, 200 / speed))
    }

    let groupedSteps = 0
    const group = () => {
      if (stopped) return
      groupedSteps += 1
      progress('grouping', Math.min(total, Math.round((total * groupedSteps) / 6)), null)
      if (groupedSteps < 6) {
        setTimeout(group, 180 / speed)
        return
      }
      decideAll(ps)
      ps.analyzedAt = now()
      ps.precision = precision
      ps.stopAnalysis = null
      runs.push({ projectId, precision, photos: ps.analyzed.size, durationMs: now() - started })
      progress('done', total, null)
      const reasons: Partial<Record<Reason, number>> = {}
      ps.assessments.forEach((a) => a.reasons.forEach((reason) => (reasons[reason] = (reasons[reason] ?? 0) + 1)))
      const result: AnalysisSummary = {
        projectId,
        analyzed: ps.analyzed.size,
        failed: 0,
        durationMs: now() - started,
        counts: summary(ps).counts,
        reasons,
        groups: ps.groups.length,
        precision,
      }
      emit('analysis-done', result)
    }

    setTimeout(scan, 60)
  }

  // ---- app updates ------------------------------------------------------------------------
  // `?mockUpdate=available`: a newer version is published, found by the launch
  // check; `offline`: published, but its first download fails (a retry works);
  // `disabled`: a copy that never updates. Default: nothing new.
  const paramUpdate = params.get('mockUpdate')
  const published = paramUpdate === 'available' || paramUpdate === 'offline' ? MOCK_UPDATE_VERSION : null
  let failDownload = paramUpdate === 'offline'
  let updateStatus: UpdateStatus = paramUpdate === 'disabled' ? { status: 'disabled' } : { status: 'idle' }
  let exports = 0
  const setUpdate = (status: UpdateStatus) => {
    updateStatus = status
    emit('update-status', status)
  }
  /** Like `Engine::busy`: an analysis or an export under way. */
  const busy = () => exports > 0 || [...projects.values()].some((ps) => ps.stopAnalysis !== null)

  /** A check from the window reports its outcome; a background one only news. */
  function checkUpdate(manual: boolean): UpdateStatus {
    const { status } = updateStatus
    if (status === 'disabled' || status === 'downloading' || status === 'restarting') return updateStatus
    if (!online()) {
      if (manual) setUpdate({ status: 'failed', code: 'offline', message: 'No network', version: null })
    } else setUpdate(published ? { status: 'available', version: published, notes: MOCK_UPDATE_NOTES } : { status: 'upToDate' })
    return updateStatus
  }
  // The launch check (8 s after launch in the app).
  if (published) setTimeout(() => checkUpdate(false), 2500 / speed)

  function runUpdate(version: string): void {
    let progress = 0
    setUpdate({ status: 'downloading', version, progress })
    const restart = () => {
      if (busy()) {
        if (updateStatus.status !== 'restarting') setUpdate({ status: 'restarting', version, waiting: true })
        setTimeout(restart, 250)
        return
      }
      setUpdate({ status: 'restarting', version, waiting: false })
      // The app restarts on the new version: the page reloads, the update done.
      if (typeof location !== 'undefined') {
        const url = new URL(location.href)
        url.searchParams.delete('mockUpdate')
        setTimeout(() => location.replace(url), 1200)
      }
    }
    const tick = () => {
      // ~32 MB at ~12 MB/s, faster with ?mockSpeed.
      progress = Math.min(1, progress + 0.045 * speed * (0.6 + Math.random() * 0.8))
      if (!online() || (failDownload && progress >= 0.4)) {
        failDownload = false
        setUpdate({ status: 'failed', code: 'offline', message: 'No network', version })
        return
      }
      if (progress < 1) {
        setUpdate({ status: 'downloading', version, progress })
        setTimeout(tick, 120)
      } else restart()
    }
    setTimeout(tick, 120)
  }

  // ---- API --------------------------------------------------------------------------------
  const api: CullApi = {
    appInfo: () => respond(appInfo, 40),
    getSettings: () => respond(() => ({ ...settings }), 30),
    setSettings: (patch) =>
      respond(() => {
        settings = { ...settings, ...patch, ...(patch.cull ? { cull: { ...patch.cull, keepPerGroup: Math.min(5, Math.max(1, patch.cull.keepPerGroup)) } } : {}) }
        write(
          STORAGE_SETTINGS,
          JSON.stringify({
            theme: settings.theme,
            language: settings.language,
            acceleration: settings.acceleration,
            background: settings.background,
            cull: settings.cull,
            onboarded: settings.onboarded,
          }),
        )
        return { ...settings }
      }, 30),
    clearCache: () =>
      respond(() => {
        settings = { ...settings, cacheSizeBytes: 0 }
        return { ...settings }
      }, 700),

    pickFolder: () => respond(NEW_FOLDER.rootPath, 350),
    listProjects: async () => {
      await wait(latency)
      const list = [...projects.values()].sort((a, b) => b.lastOpenedAt - a.lastOpenedAt)
      await Promise.all(list.map(coverOf))
      return list.map(summary)
    },
    openFolder: async (path, recursive) => {
      await wait(500 / Math.max(1, speed / 2))
      const lower = path.toLowerCase()
      if (lower.includes('verrouill') || lower.includes('protected')) throw new CullError('permissionDenied', `Operation not permitted: ${path}`)
      if (lower.includes('vide') || lower.includes('empty')) throw new CullError('noPhotos', `No supported photo in ${path}`)
      const existing = [...projects.values()].find((p) => p.def.rootPath === path)
      if (existing) {
        existing.lastOpenedAt = now()
        // Never analysed: still a new project, it follows the current defaults.
        if (existing.analyzedAt === null && existing.analyzed.size === 0 && !existing.stopAnalysis) existing.settings = { ...settings.cull }
        return summary(existing)
      }
      const name = path.split(/[\\/]/).filter(Boolean).pop() ?? 'Nouveau dossier'
      const isNew = path === NEW_FOLDER.rootPath
      const count = mockCount ?? (isNew ? NEW_FOLDER.count : 600 + (hashString(path) % 900))
      const def: MockProjectDef = {
        id: `prj-${hashString(path).toString(36)}`,
        name: name.replace(/^\d{4}-\d{2}-\d{2}\s*/, ''),
        rootPath: path,
        count: recursive ? count : Math.round(count * 0.56),
        seed: isNew ? NEW_FOLDER.seed : hashString(path) % 10_000,
        scenes: WEDDING_SCENES,
        twins: true,
        shotDaysAgo: 2,
        openedDaysAgo: 0,
        analyzed: null,
      }
      const ps = addProject(def)
      ps.createdAt = now()
      ps.lastOpenedAt = now()
      void coverOf(ps)
      return summary(ps)
    },
    removeProject: (projectId) =>
      respond(() => {
        projects.get(projectId)?.stopAnalysis?.()
        projects.delete(projectId)
        runs = runs.filter((r) => r.projectId !== projectId)
      }),
    deleteRejected: (projectId, photoIds) =>
      respond(() => {
        const ps = project(projectId)
        const records = ensureRecords(ps)
        const wanted = new Set(photoIds)
        const gone = new Set(records.filter((r) => wanted.has(r.id) && view(ps, r).decision === 'rejected').map((r) => r.id))
        ps.records = records.filter((r) => !gone.has(r.id))
        ps.byId = new Map(ps.records.map((r) => [r.id, r]))
        for (const id of gone) {
          ps.marks.delete(id)
          ps.assessments.delete(id)
          ps.analyzed.delete(id)
          ps.thumbs.delete(id)
        }
        ps.def = { ...ps.def, count: ps.records.length }
        ps.groups = ps.groups.map((g) => ({ ...g, photoIds: g.photoIds.filter((id) => !gone.has(id)) })).filter((g) => g.photoIds.length > 1)
        ps.scenes = ps.scenes.map((s) => ({ ...s, photoIds: s.photoIds.filter((id) => !gone.has(id)) })).filter((s) => s.photoIds.length > 0)
        return { deleted: gone.size, failed: [], project: data(ps) }
      }, 300),
    rescanProject: (projectId, cullSettings) =>
      respond(() => {
        const ps = project(projectId)
        ps.stopAnalysis?.()
        ps.marks.clear()
        ps.assessments.clear()
        ps.analyzed.clear()
        ps.thumbs.clear()
        ps.groups = []
        ps.scenes = []
        ps.analyzedAt = null
        ps.precision = null
        ps.thumbsScheduled = false
        if (cullSettings) ps.settings = cullSettings
        runAnalysis(ps, normalizeCriteria(ps.settings))
      }, 80),
    // Disk-space tools. The fake shoot is RAW; a few photos act as PNG
    // screenshots (every 31st) and the JPEG ones (or, failing those, every
    // photo) as JPEGs, so the dialogs can be tried in a browser.
    convertCandidates: (projectId) =>
      respond(() =>
        ensureRecords(project(projectId))
          .filter((r) => r.kind === 'png' || r.kind === 'tiff' || r.index % 31 === 7)
          .map((r) => {
            // Some of every convertible type, for the type picker.
            const kind = r.kind === 'png' || r.kind === 'tiff' ? r.kind : (['png', 'webp', 'avif', 'svg'] as const)[r.index % 4]
            return {
            photoId: r.id,
            relPath: r.kind === 'png' || r.kind === 'tiff' ? r.relPath : r.relPath.replace(/\.[^./]+$/, `.${kind}`),
            kind,
            size: Math.round(r.sizeBytes * 0.9),
            transparent: r.index % 4 === 3,
            conflict: false,
            }
          }),
      400),
    convertToJpeg: async (projectId, photoIds, options) => {
      const ps = project(projectId)
      const all = await api.convertCandidates(projectId)
      const wanted = new Set(photoIds)
      const list = all.filter((c) => wanted.has(c.photoId))
      return fakeRewrite(ps, list.map((c) => ({ id: c.photoId, relPath: c.relPath, size: c.size, skip: c.transparent && !options.matte, ratio: 0.22 })))
    },
    shrinkCandidates: (projectId) =>
      respond(() => {
        const records = ensureRecords(project(projectId))
        const jpegs = records.filter((r) => r.kind === 'jpeg')
        const list = jpegs.length >= 6 ? jpegs : records
        // Mostly JPEG, with some of the other shrinkable types.
        return list.map((r) => ({
          photoId: r.id,
          kind: r.kind === 'jpeg' && r.index % 9 === 4 ? ('png' as const) : r.kind === 'jpeg' && r.index % 13 === 6 ? ('webp' as const) : ('jpeg' as const),
          size: r.sizeBytes,
        }))
      }, 150),
    shrinkPreview: async (projectId, photoId, options) => {
      const ps = project(projectId)
      const r = ps.byId.get(photoId)
      if (!r) throw new CullError('notFound', `Unknown photo ${photoId}`)
      const originalUrl = await images.largePreview(thumbKey(ps, r), r.shot)
      const long = Math.max(r.width, r.height)
      const edge = options.maxLongEdge > 0 ? Math.min(options.maxLongEdge, long) : long
      const scale = edge / long
      const width = Math.round(r.width * scale)
      const height = Math.round(r.height * scale)
      const previewUrl = await reencodeInBrowser(originalUrl, scale, options.quality)
      const newBytes = Math.round(r.sizeBytes * 0.55 * scale * scale * Math.pow(options.quality / 100, 2.2))
      return { photoId, originalUrl, previewUrl, originalBytes: r.sizeBytes, newBytes, width, height, sourceWidth: r.width, sourceHeight: r.height }
    },
    shrinkPhotos: async (projectId, photoIds, options) => {
      const ps = project(projectId)
      const wanted = new Set(photoIds)
      const long = (r: MockRecord) => Math.max(r.width, r.height)
      const items = ensureRecords(ps)
        .filter((r) => wanted.has(r.id))
        .map((r) => {
          const edge = options.maxLongEdge > 0 ? Math.min(options.maxLongEdge, long(r)) : long(r)
          const ratio = 0.55 * (edge / long(r)) ** 2 * Math.pow(options.quality / 100, 2.2)
          return { id: r.id, relPath: r.relPath, size: r.sizeBytes, skip: false, ratio: Math.min(1, ratio) }
        })
      return fakeRewrite(ps, items)
    },
    cancelTranscode: (projectId) =>
      respond(() => {
        transcodeCancel.add(projectId)
      }, 0),
    getProject: async (projectId) => {
      await wait(latency)
      const ps = project(projectId)
      ps.lastOpenedAt = now()
      const result = data(ps)
      if (ps.analyzedAt) scheduleThumbs(ps)
      return result
    },

    startAnalysis: (projectId, cullSettings) =>
      respond(() => {
        const ps = project(projectId)
        ps.stopAnalysis?.()
        runAnalysis(ps, normalizeCriteria(cullSettings ?? settings.cull))
      }, 80),
    cancelAnalysis: (projectId) =>
      respond(() => {
        const ps = project(projectId)
        ps.stopAnalysis?.()
        ps.stopAnalysis = null
      }, 60),
    recompute: (projectId, cullSettings) =>
      respond(() => {
        const ps = project(projectId)
        ps.settings = normalizeCriteria(cullSettings)
        ensureRecords(ps)
        decideAll(ps)
        return data(ps)
      }, 160),

    setMarks: (projectId, photoIds, patch) =>
      respond(() => {
        const ps = project(projectId)
        return photoIds.flatMap((id) => {
          const r = ps.byId.get(id)
          if (!r) return []
          ps.marks.set(id, { ...(ps.marks.get(id) ?? EMPTY_MARK), ...patch })
          return [view(ps, r)]
        })
      }, 40),
    largePreview: async (projectId, photoId) => {
      const ps = project(projectId)
      const r = ps.byId.get(photoId)
      if (!r) throw new CullError('notFound', `Unknown photo ${photoId}`)
      await wait(30)
      return images.largePreview(thumbKey(ps, r), r.shot)
    },
    search: (projectId, query) =>
      respond(() => {
        const ps = project(projectId)
        return searchRecords(ensureRecords(ps).filter((r) => ps.analyzed.has(r.id)), query)
      }, 320),
    statsOverview: () =>
      respond(() => {
        const shoots = [...projects.values()].map((ps) => ({
          id: ps.def.id,
          name: ps.def.name,
          createdAt: ps.createdAt,
          precision: ps.precision,
          photos: ensureRecords(ps).map((r) => view(ps, r)),
          groups: ps.groups,
        }))
        return mockStats(shoots, runs)
      }, 160),

    exportProject: async (projectId, exportOptions: ExportOptions): Promise<ExportReport> => {
      const ps = project(projectId)
      const views = ensureRecords(ps).map((r) => view(ps, r))
      exports += 1
      await wait(Math.min(2600, 700 + views.length * 1.2) / speed).finally(() => {
        exports -= 1
      })
      const selected = views.filter((v) => v.decision === 'selected')
      const rejected = views.filter((v) => v.decision === 'rejected')
      const perPhoto = (v: PhotoView) =>
        (exportOptions.copySelected.includeRaw && v.hasRaw ? 1 : 0) + (exportOptions.copySelected.includeJpeg && v.hasJpeg ? 1 : 0) || 1
      return {
        xmpWritten: exportOptions.xmp.enabled ? views.filter((v) => v.hasRaw).length : 0,
        copied: exportOptions.copySelected.enabled ? selected.reduce((n, v) => n + perPhoto(v), 0) : 0,
        moved: exportOptions.moveRejected.enabled ? rejected.length : 0,
        fileListPath: exportOptions.fileList ? `${ps.def.rootPath}/DupImg-selection.txt` : null,
        errors: [],
      }
    },
    revealInFolder: (path) => respond(() => console.info(`[mock] reveal ${path}`), 20),
    openPhoto: (projectId, photoId) => respond(() => console.info(`[mock] open ${projectId}/${photoId}`), 20),
    revealPhoto: (projectId, photoId) => respond(() => console.info(`[mock] reveal ${projectId}/${photoId}`), 20),
    openExternal: (url) =>
      respond(() => {
        if (typeof window !== 'undefined' && !params.has('mockNoPopups')) window.open(url, '_blank', 'noopener')
      }, 20),

    updateStatus: () => respond(() => updateStatus, 20),
    checkForUpdate: async () => {
      if (updateStatus.status !== 'disabled' && updateStatus.status !== 'downloading' && updateStatus.status !== 'restarting') setUpdate({ status: 'checking' })
      await wait(900 / speed)
      return checkUpdate(true)
    },
    installUpdate: () =>
      respond(() => {
        const version = updateStatus.status === 'available' || updateStatus.status === 'failed' ? updateStatus.version : null
        if (version) runUpdate(version)
      }, 40),

    on(event, handler) {
      let set = handlers.get(event)
      if (!set) {
        set = new Set()
        handlers.set(event, set)
      }
      const h = handler as Handler<keyof CullEvents>
      set.add(h)
      return () => set.delete(h)
    },
  }
  return api
}

/** The browser's own JPEG encoder at `quality`, `scale` of the image's size. */
async function reencodeInBrowser(url: string, scale: number, quality: number): Promise<string> {
  if (!url || typeof document === 'undefined') return url
  const img = new Image()
  img.src = url
  try {
    await img.decode()
  } catch {
    return url
  }
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(img.naturalWidth * Math.min(1, scale * 2.5)))
  canvas.height = Math.max(1, Math.round(img.naturalHeight * Math.min(1, scale * 2.5)))
  canvas.getContext('2d')?.drawImage(img, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL('image/jpeg', quality / 100)
}
