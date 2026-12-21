/**
 * Contract between the DupImg Remover interface and its engine.
 *
 * The engine (Rust: `crates/cull-engine`, exposed by `src-tauri` as Tauri
 * commands, and by `dupimg-cull serve` over HTTP for development) implements
 * `CullApi`. JSON field names are camelCase, mirroring
 * `crates/cull-types/src/lib.rs`. Change both sides together.
 *
 * Transports (see `src/lib/api/`):
 * - Tauri:  `invoke(command, args)` + `listen(event)`;
 * - HTTP dev bridge: `POST {base}/invoke/{command}` with JSON body `args`,
 *   response JSON (`{ "error": { "code", "message" } }` with status >= 400 on
 *   failure); events as Server-Sent Events on `GET {base}/events`
 *   (`event:` = event name, `data:` = JSON payload);
 * - mock: in-memory fake engine for UI development and screenshots.
 *
 * Command names are snake_case (Rust side) — listed in `COMMANDS`.
 */

// ---------------------------------------------------------------------------
// Shared engine types (mirror cull-types)
// ---------------------------------------------------------------------------

export type FileKind = 'jpeg' | 'png' | 'tiff' | 'heif' | 'webp' | 'avif' | 'svg' | 'raw'
export type Verdict = 'keep' | 'maybe' | 'reject'
export type Reason =
  | 'blurry'
  | 'motionBlur'
  | 'subjectOutOfFocus'
  | 'eyesClosed'
  | 'underexposed'
  | 'overexposed'
  | 'duplicate'
  | 'exactDuplicate'
  | 'lowAesthetic'
export type GroupKind = 'burst' | 'similar' | 'exact'
export type Sensitivity = 'strict' | 'balanced' | 'lenient'
export type Flag = 'none' | 'pick' | 'reject'
export type ColorLabel = 'none' | 'red' | 'yellow' | 'green' | 'blue' | 'purple'
export type FinalDecision = 'selected' | 'toReview' | 'rejected'
/** `loading`: the models load, before the first photo. */
export type Stage = 'scanning' | 'loading' | 'analyzing' | 'grouping' | 'done'
export interface NormRect {
  x: number
  y: number
  w: number
  h: number
}

export interface ScoreBreakdown {
  focus: number
  exposure: number
  eyes: number | null
  aesthetic: number | null
  uniqueness: number
}

export interface Assessment {
  /** 0..100 */
  score: number
  verdict: Verdict
  reasons: Reason[]
  groupId: number | null
  /** 0 = best of its group */
  groupRank: number
  breakdown: ScoreBreakdown
}

/**
 * What the culling looks for: one switch per reason the engine gives (a
 * detection turned off never produces its reason). Per project, and the
 * app's defaults for new projects (`AppSettings.cull`). Older engines stored
 * `detectBlur` for the three kinds of blur and `detectExposure` for both
 * directions: the engine reads them into the split switches.
 */
export interface CullSettings {
  sensitivity: Sensitivity
  /** whole frame out of focus (`blurry`) */
  detectBlur: boolean
  /** camera shake or subject motion (`motionBlur`) */
  detectMotionBlur: boolean
  /** main face soft while something else is sharp (`subjectOutOfFocus`) */
  detectSubjectFocus: boolean
  /**
   * respect artistic blur (bokeh, shallow depth of field, blur on purpose):
   * blur only rejects a photo when nothing in it is sharp, clearly soft
   * photos go to review, and `subjectOutOfFocus` is not raised
   */
  artisticBlur: boolean
  detectEyesClosed: boolean
  detectUnderexposed: boolean
  detectOverexposed: boolean
  /**
   * keep only the best `keepPerGroup` frames of each burst or group of
   * similar shots, the others get `duplicate`; groups exist (and are stacked
   * in the review) either way
   */
  groupSimilar: boolean
  /** 1..5 */
  keepPerGroup: number
  /** reject copies of the same image (`exactDuplicate`) */
  detectExactDuplicates: boolean
  groupWindowS: number
  similarityThreshold: number
  sceneGapS: number
}

export const DEFAULT_SETTINGS: CullSettings = {
  sensitivity: 'balanced',
  detectBlur: true,
  detectMotionBlur: true,
  detectSubjectFocus: true,
  artisticBlur: false,
  detectEyesClosed: true,
  detectUnderexposed: true,
  detectOverexposed: true,
  groupSimilar: true,
  keepPerGroup: 1,
  detectExactDuplicates: true,
  groupWindowS: 45,
  similarityThreshold: 0.9,
  sceneGapS: 900,
}

export interface UserMark {
  flag: Flag
  /** 0..5 */
  rating: number
  label: ColorLabel
}

export interface SimilarGroup {
  id: number
  kind: GroupKind
  /** best first */
  photoIds: string[]
}

export interface Scene {
  id: number
  startMs: number | null
  endMs: number | null
  photoIds: string[]
  /**
   * Optional name of the moment ("Cérémonie", "Cocktail"…), localised in the
   * app language. UI addition: the UI falls back to "Moment {n}" when absent.
   */
  label?: string | null
}

export interface Progress {
  stage: Stage
  done: number
  total: number
  current: string | null
  photosPerSecond: number
  etaMs: number | null
}

// ---------------------------------------------------------------------------
// UI-facing views (built by cull-engine)
// ---------------------------------------------------------------------------

export interface FaceView {
  bbox: NormRect
  confidence: number
  /** null when unknown */
  rightEyeOpen: number | null
  leftEyeOpen: number | null
  /** true = both eyes closed, null = unknown */
  eyesClosed: boolean | null
  /** 0..1 */
  sharpness: number | null
}

export interface ExifSummary {
  camera: string | null
  lens: string | null
  iso: number | null
  /** formatted: "1/250", "2\"" */
  shutter: string | null
  aperture: number | null
  focalLength: number | null
}

export interface PhotoView {
  id: string
  relPath: string
  fileName: string
  kind: FileKind
  hasRaw: boolean
  hasJpeg: boolean
  sizeBytes: number
  capturedAt: number | null
  /** upright source size */
  width: number | null
  height: number | null
  exif: ExifSummary
  /** URL usable in <img src> (asset protocol / http bridge), null until generated */
  thumbUrl: string | null
  status: 'pending' | 'analyzed' | 'error'
  error: string | null
  assessment: Assessment | null
  faces: FaceView[]
  mark: UserMark
  decision: FinalDecision
  sceneId: number | null
}

export interface DecisionCounts {
  selected: number
  toReview: number
  rejected: number
}

export interface ProjectSummary {
  id: string
  name: string
  rootPath: string
  photoCount: number
  rawCount: number
  /** Bytes on disk of every file of every photo (RAW, JPEG, sidecars). */
  totalBytes: number
  createdAt: number
  lastOpenedAt: number
  analyzedAt: number | null
  coverThumbUrl: string | null
  counts: DecisionCounts
  settings: CullSettings
  /** Precision of the last analysis, null before the first one. */
  precision: Precision | null
}

export interface ProjectData {
  project: ProjectSummary
  photos: PhotoView[]
  groups: SimilarGroup[]
  scenes: Scene[]
}

/** What `deleteRejected` did. */
export interface DeleteRejectedResult {
  /** photos moved to the Trash (with their twins and `.xmp`) */
  deleted: number
  /** relative paths of the photos left in place (a file could not be moved) */
  failed: string[]
  /** the project after the deletion */
  project: ProjectData
}

/** A PNG, TIFF, WebP, AVIF or SVG photo that can become a JPEG (`convertCandidates`). */
export interface ConvertCandidate {
  photoId: string
  relPath: string
  kind: FileKind
  size: number
  /** has see-through pixels: JPEG cannot keep them */
  transparent: boolean
  /** a file with the JPEG's name already exists: it is skipped */
  conflict: boolean
}

export interface ConvertOptions {
  /** 1–100 */
  quality: number
  /** colour laid under see-through pixels, `null` = skip those photos */
  matte: [number, number, number] | null
}

/** A JPEG, PNG, TIFF, WebP or AVIF photo `shrinkPhotos` can work on (a RAW's JPEG twin is not one). */
export interface ShrinkCandidate {
  photoId: string
  kind: FileKind
  size: number
}

export interface ShrinkOptions {
  /** 1–100 */
  quality: number
  /** longest side in pixels, 0 = keep the size (never enlarges) */
  maxLongEdge: number
}

/** One photo shrunk into the cache, nothing written to the folder. */
export interface ShrinkPreview {
  photoId: string
  originalUrl: string
  previewUrl: string
  originalBytes: number
  newBytes: number
  width: number
  height: number
  sourceWidth: number
  sourceHeight: number
}

export interface TranscodeFailure {
  relPath: string
  /** `exists`: a file with the new name is there; `transparent`: skipped on request; `error` */
  reason: 'exists' | 'transparent' | 'error'
  message: string
}

/** What `convertToJpeg` / `shrinkPhotos` did. */
export interface TranscodeResult {
  /** photos rewritten (originals in the Trash) */
  done: number
  /** photos left as they were: the new file was not smaller */
  unchanged: number
  skipped: TranscodeFailure[]
  /** size of the rewritten photos before and after */
  bytesBefore: number
  bytesAfter: number
  /** stopped before the end */
  cancelled: boolean
  project: ProjectData
}

export interface AnalysisSummary {
  projectId: string
  analyzed: number
  failed: number
  durationMs: number
  counts: DecisionCounts
  reasons: Partial<Record<Reason, number>>
  groups: number
  /** precision actually used */
  precision: Precision
}

export interface SearchHit {
  photoId: string
  /** cosine similarity, higher = better */
  score: number
}

// ---------------------------------------------------------------------------
// Statistics, computed by the engine on this computer and never sent
// ---------------------------------------------------------------------------

/**
 * Why a photo ended up rejected: the main reason the AI gave (its most
 * severe), `byYou` (rejected by the photographer, not by the AI) or `other`
 * (rejected by the AI on its score alone).
 */
export type RejectionKey = Reason | 'byYou' | 'other'

/** What the photographer did with the AI's verdicts. */
export interface AiChanges {
  /** photos the AI kept or rejected */
  calls: number
  /** rejected by the AI, kept by the photographer */
  rescued: number
  /** kept by the AI, rejected by the photographer */
  dropped: number
  /** photos the AI left to review */
  toReview: number
  /** of those, the ones the photographer kept or rejected */
  decided: number
}

export interface MonthStats {
  /** month of capture, "2026-07" (EXIF, read as UTC) */
  month: string
  photos: number
  selected: number
}

export interface CameraStats {
  name: string
  photos: number
  selected: number
}

/** Analyses in one precision, timed from the scan of the folder to the decisions. */
export interface SpeedStats {
  precision: Precision
  photos: number
  durationMs: number
}

export interface ShootStats {
  /** the project's id */
  id: string
  name: string
  /** capture time of its first photo (EXIF, read as UTC), else when the project was created */
  shotAt: number
  /** photos analysed */
  photos: number
  counts: DecisionCounts
  precision: Precision | null
}

export interface StatsDetail {
  /** final decisions of the photos analysed */
  counts: DecisionCounts
  rejections: Partial<Record<RejectionKey, number>>
  changes: AiChanges
  /** groups of similar shots (bursts, near-identical frames, copies) and the photos in them */
  groups: { count: number; photos: number }
  /** photos per month of capture, oldest first; photos without a date are left out */
  months: MonthStats[]
  /** the most used cameras (5 at most) */
  cameras: CameraStats[]
  /** measured speed, per precision used */
  speed: SpeedStats[]
  /** every shoot with a photo analysed, the latest first */
  shoots: ShootStats[]
}

/**
 * Statistics across every shoot of the library. `detail` is null when the
 * engine has none to give.
 */
export interface StatsOverview {
  /** photos analysed, in every shoot */
  photos: number
  /** shoots with at least one photo analysed */
  shoots: number
  /** date of the first of them, null without any */
  since: number | null
  detail: StatsDetail | null
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

export interface XmpExportOptions {
  enabled: boolean
  /** stars written per final decision (0..5, -1 = rejected) */
  rating: Record<FinalDecision, number>
  /** colour label written per final decision */
  label: Record<FinalDecision, ColorLabel>
  /**
   * language of the colour names written in `xmp:Label`: Lightroom Classic
   * shows a label in colour only when its name matches its Color Label Set,
   * whose names follow Lightroom's language. Absent: the app language.
   */
  labelLanguage?: Language
  /** user stars/labels/flags override the mapping when set */
  keepUserMarks: boolean
}

export interface ExportOptions {
  xmp: XmpExportOptions
  copySelected: {
    enabled: boolean
    destination: string | null
    /** include RAW and/or JPEG twin */
    includeRaw: boolean
    includeJpeg: boolean
    /** keep sub-folder structure */
    keepStructure: boolean
  }
  moveRejected: {
    enabled: boolean
    /** sub-folder created next to each rejected photo */
    folderName: string
  }
  /** write selected.txt (file names, comma separated, for Lightroom filter) */
  fileList: boolean
}

export interface ExportReport {
  xmpWritten: number
  copied: number
  moved: number
  fileListPath: string | null
  errors: { photoId: string; message: string }[]
}

// ---------------------------------------------------------------------------
// App
// ---------------------------------------------------------------------------

export type Language = 'en' | 'fr' | 'es' | 'de' | 'it' | 'pt' | 'nl' | 'pl' | 'sv'
export type Theme = 'system' | 'dark' | 'light'

export interface AppInfo {
  version: string
  platform: 'macos' | 'windows' | 'linux' | 'web'
  arch: string
  /**
   * "CoreML", "DirectML", "CUDA", "CPU": where the heavy model runs. "CPU" on
   * Apple Silicon (measured faster than CoreML there).
   */
  accelerator: string
  modelsReady: boolean
  capabilities: {
    faces: boolean
    eyes: boolean
    embeddings: boolean
    aesthetic: boolean
    textSearch: boolean
  }
  cpuThreads: number
  /** total memory of the computer in bytes, null when unknown */
  memoryBytes: number | null
  cpuCores: number
}

/**
 * Where the app's own updates stand. Answered by the desktop shell
 * (`src-tauri/src/updates.rs`), not the engine: release builds check a few
 * seconds after launch and every six hours. A background check only reports
 * news (a failure stays silent, offline included); `checkForUpdate` reports
 * its outcome.
 */
export type UpdateStatus =
  /** not checked yet */
  | { status: 'idle' }
  | { status: 'checking' }
  | { status: 'upToDate' }
  /**
   * `notes`: the release notes of that version (its CHANGELOG.md section,
   * Markdown), null when the release has none
   */
  | { status: 'available'; version: string; notes?: string | null }
  /** `progress` from 0 to 1, null while the size is unknown */
  | { status: 'downloading'; version: string; progress: number | null }
  /**
   * downloaded and verified: installs and restarts the app as soon as no job
   * is under way (analysis, export), `waiting` while one is
   */
  | { status: 'restarting'; version: string; waiting: boolean }
  /** `version`: the update that failed to install (it can be tried again); null when checking failed */
  | { status: 'failed'; code: UpdateErrorCode; message: string; version: string | null }
  /** a development build, or `DUPIMG_DISABLE_UPDATER=1` (packagers who update the app themselves) */
  | { status: 'disabled' }

/** `unsupported`: no update published for this kind of install; `signature`: not signed, not installed. */
export type UpdateErrorCode = 'offline' | 'unsupported' | 'signature' | 'internal'

/**
 * Precision an analysis ran in. The app always analyses in 'standard' (the
 * models shipped with it); 'maximum' only appears in projects and statistics
 * from older versions that had the optional Maximum pack.
 */
export type Precision = 'standard' | 'maximum'

export interface AppSettings {
  theme: Theme
  language: Language
  acceleration: 'auto' | 'cpu'
  /**
   * Analyse in the background: a few threads at a low priority (macOS
   * efficiency cores, below-normal priority on Windows) so the computer stays
   * fluid; false = every core at full priority (fastest).
   */
  background: boolean
  /** default criteria: every project opened for the first time starts from them */
  cull: CullSettings
  /** the welcome was finished once (first launch); default false */
  onboarded: boolean
  cacheDir: string
  cacheSizeBytes: number
}

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------

export interface CullApi {
  appInfo(): Promise<AppInfo>
  getSettings(): Promise<AppSettings>
  setSettings(patch: Partial<Omit<AppSettings, 'cacheDir' | 'cacheSizeBytes'>>): Promise<AppSettings>
  clearCache(): Promise<AppSettings>

  /** native folder picker; null when cancelled */
  pickFolder(): Promise<string | null>
  listProjects(): Promise<ProjectSummary[]>
  /** scan the folder (creating the project or reusing the existing one) */
  openFolder(path: string, recursive: boolean): Promise<ProjectSummary>
  /** forget a project (deletes cached previews, never the photos) */
  removeProject(projectId: string): Promise<void>
  /** moves the given photos to the Trash when they are still Rejected (never one marked Keep) */
  deleteRejected(projectId: string, photoIds: string[]): Promise<DeleteRejectedResult>
  /** forgets analyses and marks, then analyses the folder again with `settings` (default: the project's) (progress via events) */
  rescanProject(projectId: string, settings?: CullSettings): Promise<void>
  /** PNG/TIFF photos and whether each has see-through pixels */
  convertCandidates(projectId: string): Promise<ConvertCandidate[]>
  /** converts to JPEG; originals go to the Trash; emits `transcode-progress` */
  convertToJpeg(projectId: string, photoIds: string[], options: ConvertOptions): Promise<TranscodeResult>
  shrinkCandidates(projectId: string): Promise<ShrinkCandidate[]>
  shrinkPreview(projectId: string, photoId: string, options: ShrinkOptions): Promise<ShrinkPreview>
  /** shrinks photos in place, each in its own type; originals go to the Trash; emits `transcode-progress` */
  shrinkPhotos(projectId: string, photoIds: string[], options: ShrinkOptions): Promise<TranscodeResult>
  /** stops a conversion or shrink after the photos being written */
  cancelTranscode(projectId: string): Promise<void>
  getProject(projectId: string): Promise<ProjectData>

  /** Returns immediately; progress via events. Never needs an account. */
  startAnalysis(projectId: string, settings: CullSettings): Promise<void>
  cancelAnalysis(projectId: string): Promise<void>
  /** re-run decisions on cached measures (instant, no re-analysis) */
  recompute(projectId: string, settings: CullSettings): Promise<ProjectData>

  setMarks(projectId: string, photoIds: string[], patch: Partial<UserMark>): Promise<PhotoView[]>
  /** large (2560 px) preview URL, generated on demand */
  largePreview(projectId: string, photoId: string): Promise<string>
  /** AI search, computed on this computer */
  search(projectId: string, query: string): Promise<SearchHit[]>
  /** statistics across every shoot, computed on this computer */
  statsOverview(): Promise<StatsOverview>

  exportProject(projectId: string, options: ExportOptions): Promise<ExportReport>
  revealInFolder(path: string): Promise<void>
  /** opens a photo's original file in its default app */
  openPhoto(projectId: string, photoId: string): Promise<void>
  /** shows a photo's original file in Finder */
  revealPhoto(projectId: string, photoId: string): Promise<void>
  openExternal(url: string): Promise<void>

  updateStatus(): Promise<UpdateStatus>
  /** checks now and resolves with the outcome, failures included */
  checkForUpdate(): Promise<UpdateStatus>
  /**
   * Installs the update found by the last check: returns immediately,
   * progress via `update-status` events (download, wait for the jobs under
   * way, restart). Does nothing without one.
   */
  installUpdate(): Promise<void>

  on<E extends keyof CullEvents>(event: E, handler: (payload: CullEvents[E]) => void): () => void
}

export interface CullEvents {
  'analysis-progress': Progress & { projectId: string }
  /** a photo finished (streamed so the grid fills in live) */
  'analysis-photo': { projectId: string; photo: PhotoView }
  'analysis-done': AnalysisSummary
  'analysis-error': { projectId: string; code: string; message: string }
  /** a conversion or shrink went one photo further */
  'transcode-progress': { projectId: string; done: number; total: number }
  /**
   * UI addition: photos changed outside an analysis (preview generated after
   * a scan, marks changed elsewhere…). The UI upserts them by id.
   */
  'photos-updated': { projectId: string; photos: PhotoView[] }
  /** every change of the app's updates, at most ~8 per second while downloading */
  'update-status': UpdateStatus
}

/**
 * UI addition: error codes the interface handles specifically (the `code` of
 * HTTP bridge errors, of Tauri command errors `{ code, message }` and of
 * `analysis-error` events). Any other code is shown with its message.
 */
export type ErrorCode =
  /** the OS refused access to the folder (macOS privacy, Windows ACL) */
  | 'permissionDenied'
  /** folder or file does not exist anymore */
  | 'notFound'
  /** the folder holds no supported photo */
  | 'noPhotos'
  /** AI models missing or corrupted (local analysis degraded) */
  | 'modelsMissing'
  /** the engine could not be reached (HTTP development bridge) */
  | 'offline'
  /** not enough free disk space (export) */
  | 'diskFull'
  /** operation cancelled by the user */
  | 'cancelled'
  | 'internal'

/** CullApi method → engine command name */
export const COMMANDS = {
  appInfo: 'app_info',
  getSettings: 'get_settings',
  setSettings: 'set_settings',
  clearCache: 'clear_cache',
  pickFolder: 'pick_folder',
  listProjects: 'list_projects',
  openFolder: 'open_folder',
  removeProject: 'remove_project',
  deleteRejected: 'delete_rejected',
  rescanProject: 'rescan_project',
  convertCandidates: 'convert_candidates',
  convertToJpeg: 'convert_to_jpeg',
  shrinkCandidates: 'shrink_candidates',
  shrinkPreview: 'shrink_preview',
  shrinkPhotos: 'shrink_photos',
  cancelTranscode: 'cancel_transcode',
  getProject: 'get_project',
  startAnalysis: 'start_analysis',
  cancelAnalysis: 'cancel_analysis',
  recompute: 'recompute',
  setMarks: 'set_marks',
  largePreview: 'large_preview',
  search: 'search',
  statsOverview: 'stats_overview',
  exportProject: 'export_project',
  revealInFolder: 'reveal_in_folder',
  openPhoto: 'open_photo',
  revealPhoto: 'reveal_photo',
  openExternal: 'open_external',
  updateStatus: 'update_status',
  checkForUpdate: 'check_for_update',
  installUpdate: 'install_update',
} as const satisfies Record<Exclude<keyof CullApi, 'on'>, string>

/**
 * Command arguments are sent as an object whose keys are the camelCase
 * parameter names above, e.g. `set_marks` ← `{ projectId, photoIds, patch }`,
 * `open_folder` ← `{ path, recursive }`, `start_analysis` ←
 * `{ projectId, settings }`. (Tauri converts camelCase argument keys
 * to the Rust snake_case parameters.)
 */
export type CommandName = (typeof COMMANDS)[keyof typeof COMMANDS]
