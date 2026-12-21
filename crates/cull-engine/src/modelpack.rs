//! The optional **Maximum** pack (`precision: 'maximum'`): verification
//! and loading of its models for the analyses that use them.
//!
//! The app cannot download it (its files were handed out by Pelli, the
//! service this app comes from) and always analyses in Standard precision.
//! The CLI reads a pack prepared in a folder (`--maximum-dir`, or
//! `<data dir>/models/maximum/`): at startup the files are checked against
//! the manifest compiled into the app, loaded once and run on reference
//! inputs (`cull_ml::MaximumModels::check`), then `ready`.
//!
//! States (`ModelPackState`): `absent`, `preparing`, `ready`, or `failed`
//! (`checkFailed`, `updateRequired`, `cancelled` when parts are on disk…).
//! A `checkFailed` is remembered with the files and the app version it
//! happened with, so the next launches do not prepare the same files again.

use crate::redact::redact;
use crate::{Engine, EngineError, Result};
use cull_ml::{MaximumModels, MaximumText, PackFile};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

/// kv key: files of the pack (name → size, modification time) after a
/// successful preparation. The pack is `ready` at startup when they still
/// match.
const READY_KEY: &str = "model_pack.maximum";
/// kv key: the preparation that failed its check ([`CheckFailure`]).
const FAILED_KEY: &str = "model_pack.maximum.failed";
/// Minimum time between two `model-pack` events while downloading.
const EMIT_EVERY: Duration = Duration::from_millis(250);
const APP_VERSION: &str = env!("CARGO_PKG_VERSION");

/// Every failure code of the pack.
pub const PACK_FAILURE_CODES: &[&str] =
    &["checkFailed", "checksum", "diskFull", "internal", "notFound", "offline", "plusRequired", "unsupported"];

/// State of the pack (contract `ModelPackState`).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum ModelPackState {
    Absent,
    #[serde(rename_all = "camelCase")]
    Downloading {
        received_bytes: u64,
        total_bytes: u64,
        bytes_per_second: Option<f64>,
    },
    Preparing {
        progress: f32,
    },
    Ready,
    #[serde(rename_all = "camelCase")]
    Failed {
        code: String,
        message: String,
        received_bytes: u64,
        total_bytes: u64,
    },
}

/// The pack as the UI sees it (contract `ModelPack`).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelPack {
    pub id: &'static str,
    /// Total download size.
    pub size_bytes: u64,
    /// Space used once installed: the files (the pack runs on the CPU, no
    /// compiled accelerator cache).
    pub disk_bytes: u64,
    /// Free space on the disk of the data folder, `None` when unknown.
    pub free_bytes: Option<u64>,
    pub state: ModelPackState,
}

/// Download and installation of the pack, owned by the [`Engine`].
pub(crate) struct PackManager {
    dir: PathBuf,
    files: Vec<PackFile>,
    state: Mutex<ModelPackState>,
    cancel: AtomicBool,
    worker: Mutex<Option<std::thread::JoinHandle<()>>>,
    last_emit: Mutex<Option<Instant>>,
    /// Loaded models (during analyses in Maximum precision).
    models: Mutex<Option<Arc<MaximumModels>>>,
    /// Loaded text tower (search of projects analysed in Maximum).
    text: Mutex<Option<Arc<MaximumText>>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
struct Stamp {
    size: u64,
    mtime_ns: u128,
}

/// A failed preparation, remembered so that the next launches do not run it
/// again on the same files.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CheckFailure {
    stamps: std::collections::BTreeMap<String, Stamp>,
    app_version: String,
    /// Manifest id of the failing model, when known.
    model: Option<String>,
    message: String,
}

fn stamp(path: &Path) -> Option<Stamp> {
    let m = std::fs::metadata(path).ok().filter(|m| m.is_file())?;
    let mtime_ns = m.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_nanos();
    Some(Stamp { size: m.len(), mtime_ns })
}

fn part_path(dir: &Path, f: &PackFile) -> PathBuf {
    dir.join(format!("{}.part", f.file))
}

impl PackManager {
    pub(crate) fn new(dir: PathBuf) -> PackManager {
        PackManager {
            dir,
            files: cull_ml::maximum_pack_files(),
            state: Mutex::new(ModelPackState::Absent),
            cancel: AtomicBool::new(false),
            worker: Mutex::new(None),
            last_emit: Mutex::new(None),
            models: Mutex::new(None),
            text: Mutex::new(None),
        }
    }

    fn total(&self) -> u64 {
        self.files.iter().map(|f| f.size).sum()
    }

    /// Bytes of the pack already on disk: complete files and parts.
    fn received(&self) -> u64 {
        self.files
            .iter()
            .map(|f| match stamp(&self.dir.join(&f.file)) {
                Some(s) if s.size == f.size => f.size,
                _ => stamp(&part_path(&self.dir, f)).map(|s| s.size.min(f.size)).unwrap_or(0),
            })
            .sum()
    }

    fn complete(&self) -> bool {
        self.files.iter().all(|f| stamp(&self.dir.join(&f.file)).is_some_and(|s| s.size == f.size))
    }

    fn stamps(&self) -> Option<std::collections::BTreeMap<String, Stamp>> {
        self.files.iter().map(|f| Some((f.file.clone(), stamp(&self.dir.join(&f.file))?))).collect()
    }

    fn is_ready(&self) -> bool {
        matches!(*self.state.lock(), ModelPackState::Ready)
    }

    /// Downloading or preparing.
    pub(crate) fn is_busy(&self) -> bool {
        matches!(*self.state.lock(), ModelPackState::Downloading { .. } | ModelPackState::Preparing { .. })
    }
}

/// Free space (bytes) on the disk holding `path` (or its nearest existing
/// parent).
pub fn free_space(path: &Path) -> Option<u64> {
    let mut p = path;
    while !p.exists() {
        p = p.parent()?;
    }
    free_space_of(p)
}

#[cfg(unix)]
// The `statvfs` field types differ between systems (u32 / u64).
#[allow(clippy::useless_conversion)]
fn free_space_of(path: &Path) -> Option<u64> {
    use std::os::unix::ffi::OsStrExt;
    let c = std::ffi::CString::new(path.as_os_str().as_bytes()).ok()?;
    let mut s: libc::statvfs = unsafe { std::mem::zeroed() };
    // SAFETY: valid NUL-terminated path and a zeroed out-struct.
    let rc = unsafe { libc::statvfs(c.as_ptr(), &mut s) };
    (rc == 0).then(|| u64::from(s.f_bavail) * u64::from(s.f_frsize))
}

#[cfg(windows)]
fn free_space_of(path: &Path) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
    let wide: Vec<u16> = path.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
    let mut free: u64 = 0;
    // SAFETY: NUL-terminated wide path; only the first out-pointer is used.
    let ok = unsafe { GetDiskFreeSpaceExW(wide.as_ptr(), &mut free, std::ptr::null_mut(), std::ptr::null_mut()) };
    (ok != 0).then_some(free)
}

#[cfg(not(any(unix, windows)))]
fn free_space_of(_path: &Path) -> Option<u64> {
    None
}

impl Engine {
    /// The pack as the UI sees it.
    pub fn model_pack(&self) -> ModelPack {
        let p = &self.pack;
        let size = p.total();
        ModelPack {
            id: "maximum",
            size_bytes: size,
            disk_bytes: size,
            free_bytes: free_space(&p.dir),
            state: p.state.lock().clone(),
        }
    }

    /// The pack is installed and its models load.
    pub fn maximum_ready(&self) -> bool {
        self.pack.is_ready()
    }

    fn set_pack_state(&self, state: ModelPackState, throttle: bool) {
        let p = &self.pack;
        {
            let mut s = p.state.lock();
            if *s == state {
                return;
            }
            *s = state;
        }
        let now = Instant::now();
        {
            let mut last = p.last_emit.lock();
            if throttle && last.is_some_and(|t| now.duration_since(t) < EMIT_EVERY) {
                return;
            }
            *last = Some(now);
        }
        if let Ok(v) = serde_json::to_value(self.model_pack()) {
            self.events().emit("model-pack", v);
        }
    }

    /// The pack failed at `stage` (`download`, `prepare`: loading and
    /// checking it after a download or at launch, `load`: loading it for an
    /// analysis), on the model `model` (manifest id) when known: state
    /// `failed`, and the `model_pack_failed` telemetry event (stage, code and
    /// model only: the message may hold a path) unless it is a pause.
    fn pack_failed_on(&self, stage: &str, code: &str, model: Option<&str>, message: String) {
        // Shown under "Details" for the photographer to copy, and logged: no
        // user name, no credential.
        let message = redact(&message);
        let (received, total) = (self.pack.received(), self.pack.total());
        log::warn!("Maximum pack: {stage}: {code} ({}): {message}", model.unwrap_or("-"));
        self.set_pack_state(
            ModelPackState::Failed { code: code.into(), message, received_bytes: received, total_bytes: total },
            false,
        );
    }

    /// The remembered failed check, its message redacted again (one stored
    /// by an earlier build may hold a path).
    fn check_failure(&self) -> Option<CheckFailure> {
        let mut f: CheckFailure = self.kv_get(FAILED_KEY).ok().flatten().and_then(|j| serde_json::from_str(&j).ok())?;
        f.message = redact(&f.message);
        Some(f)
    }

    /// Files of an older pack this version no longer uses (1.1.0's int8
    /// DINOv2) still on disk.
    fn stale_pack_files_on_disk(&self) -> Vec<String> {
        cull_ml::stale_pack_files().into_iter().filter(|f| self.pack.dir.join(f).is_file()).collect()
    }

    /// Deletes them, and their parts: only once the pack that replaces them
    /// is ready (downloaded, verified and checked), so that until then the
    /// version that used them still finds them.
    fn remove_stale_pack_files(&self) {
        for file in cull_ml::stale_pack_files() {
            for name in [file.clone(), format!("{file}.part")] {
                let path = self.pack.dir.join(&name);
                if path.exists() {
                    match std::fs::remove_file(&path) {
                        Ok(()) => log::info!("Maximum pack: removed {name} (no longer used)"),
                        Err(e) => log::warn!("Maximum pack: cannot remove {name}: {}", redact(&e.to_string())),
                    }
                }
            }
        }
    }

    /// State of the pack found on disk when the engine opens: `ready` when
    /// its files are those prepared last time, `failed` (`checkFailed`) when
    /// this version of the app already failed to prepare them, `preparing`
    /// (in the background) when they are complete but were never prepared,
    /// `failed` (`updateRequired`) when an older pack is on disk and its new
    /// files are not (nothing downloads until the photographer asks), a
    /// resumable `failed`/`cancelled` when parts are on disk. Never deletes
    /// nor downloads anything.
    pub(crate) fn init_model_pack(self: &Arc<Self>) {
        let p = &self.pack;
        let older_pack = !self.stale_pack_files_on_disk().is_empty();
        let stored: Option<std::collections::BTreeMap<String, Stamp>> =
            self.kv_get(READY_KEY).ok().flatten().and_then(|j| serde_json::from_str(&j).ok());
        let state = if p.complete() {
            let stamps = p.stamps();
            let failure =
                self.check_failure().filter(|f| Some(&f.stamps) == stamps.as_ref() && f.app_version == APP_VERSION);
            if stored.is_some() && stored == stamps {
                self.remove_stale_pack_files();
                ModelPackState::Ready
            } else if let Some(f) = failure {
                ModelPackState::Failed {
                    code: "checkFailed".into(),
                    message: f.message,
                    received_bytes: p.total(),
                    total_bytes: p.total(),
                }
            } else {
                *p.state.lock() = ModelPackState::Preparing { progress: 0.0 };
                let engine = self.clone();
                self.spawn_pack_worker(move || engine.prepare_model_pack());
                return;
            }
        } else {
            let received = p.received();
            if older_pack {
                ModelPackState::Failed {
                    code: "updateRequired".into(),
                    message: "the Maximum pack of an older version needs new files".into(),
                    received_bytes: received,
                    total_bytes: p.total(),
                }
            } else if received > 0 {
                ModelPackState::Failed {
                    code: "cancelled".into(),
                    message: "download paused".into(),
                    received_bytes: received,
                    total_bytes: p.total(),
                }
            } else {
                ModelPackState::Absent
            }
        };
        *p.state.lock() = state;
    }

    fn spawn_pack_worker(&self, f: impl FnOnce() + Send + 'static) {
        let mut worker = self.pack.worker.lock();
        if worker.as_ref().is_some_and(|h| !h.is_finished()) {
            return;
        }
        let job = move || {
            let _awake = crate::system::KeepAwake::new("DupImg Remover: Maximum precision models");
            f()
        };
        match std::thread::Builder::new().name("model-pack".into()).spawn(job) {
            Ok(h) => *worker = Some(h),
            Err(e) => log::error!("cannot start the Maximum pack worker: {e}"),
        }
    }

    /// Delete the pack (files, parts, loaded models): state `absent`. The
    /// precision setting stays as it is.
    pub fn remove_model_pack(&self) -> Result<ModelPack> {
        let p = &self.pack;
        p.cancel.store(true, Ordering::SeqCst);
        if let Some(h) = p.worker.lock().take() {
            let _ = h.join();
        }
        *p.models.lock() = None;
        *p.text.lock() = None;
        if p.dir.exists() {
            std::fs::remove_dir_all(&p.dir).map_err(|e| EngineError::io(&p.dir, e))?;
        }
        self.kv_delete(READY_KEY)?;
        self.kv_delete(FAILED_KEY)?;
        self.set_pack_state(ModelPackState::Absent, false);
        Ok(self.model_pack())
    }

    /// Load every model once and check its results (worker thread), then
    /// `ready`. A file that fails its checksum is deleted, so a new
    /// download fetches it again.
    fn prepare_model_pack(&self) {
        let p = &self.pack;
        self.set_pack_state(ModelPackState::Preparing { progress: 0.0 }, false);
        let opts = self.ml_options();
        let models = match MaximumModels::load(&p.dir, &opts) {
            Ok(m) => m,
            Err(e) => return self.pack_load_failed(e, "prepare"),
        };
        self.set_pack_state(ModelPackState::Preparing { progress: 0.5 }, false);
        let check = models.check(&|f| self.set_pack_state(ModelPackState::Preparing { progress: 0.5 + 0.5 * f }, true));
        drop(models);
        if let Err(e) = check {
            return self.pack_check_failed(e, "prepare");
        }
        let _ = self.kv_delete(FAILED_KEY);
        if let Some(stamps) = p.stamps() {
            if let Ok(j) = serde_json::to_string(&stamps) {
                let _ = self.kv_set(READY_KEY, &j);
            }
        }
        // The new pack works: the older one's files can go.
        self.remove_stale_pack_files();
        self.set_pack_state(ModelPackState::Ready, false);
    }

    fn pack_load_failed(&self, e: cull_ml::MlError, stage: &str) {
        let p = &self.pack;
        match &e {
            cull_ml::MlError::Checksum(file) => {
                let name = file.split(" (").next().unwrap_or(file);
                let model = p.files.iter().find(|f| f.file == name).map(|f| {
                    let _ = std::fs::remove_file(p.dir.join(&f.file));
                    f.id.as_str()
                });
                let _ = self.kv_delete(READY_KEY);
                self.pack_failed_on(stage, "checksum", model, e.to_string())
            }
            cull_ml::MlError::MissingModel(_) => {
                let _ = self.kv_delete(READY_KEY);
                self.pack_failed_on(stage, "notFound", None, e.to_string())
            }
            cull_ml::MlError::Pack { .. } => self.pack_check_failed(e, stage),
            _ => self.pack_failed_on(stage, "internal", None, e.to_string()),
        }
    }

    /// A model of the pack does not load or computes wrong results here:
    /// `checkFailed`, remembered for these files and this version of the app
    /// (see the module docs).
    fn pack_check_failed(&self, e: cull_ml::MlError, stage: &str) {
        let model = match &e {
            cull_ml::MlError::Pack { model, .. } => Some(model.clone()),
            _ => None,
        };
        // Stored, then shown again at the next launches: redacted first.
        let message = redact(&e.to_string());
        let _ = self.kv_delete(READY_KEY);
        if let Some(stamps) = self.pack.stamps() {
            let failure = CheckFailure {
                stamps,
                app_version: APP_VERSION.into(),
                model: model.clone(),
                message: message.clone(),
            };
            if let Ok(j) = serde_json::to_string(&failure) {
                let _ = self.kv_set(FAILED_KEY, &j);
            }
        }
        self.pack_failed_on(stage, "checkFailed", model.as_deref(), message)
    }

    /// The pack's models for an analysis in Maximum precision, loaded on
    /// first use; `None` when the pack is not ready or fails to load (the
    /// analysis then runs in Standard).
    pub(crate) fn maximum_models(&self) -> Option<Arc<MaximumModels>> {
        if !self.pack.is_ready() {
            return None;
        }
        let mut slot = self.pack.models.lock();
        if let Some(m) = slot.as_ref() {
            return Some(m.clone());
        }
        match MaximumModels::load(&self.pack.dir, &self.ml_options()) {
            Ok(m) => {
                let m = Arc::new(m);
                *slot = Some(m.clone());
                Some(m)
            }
            Err(e) => {
                drop(slot);
                self.pack_load_failed(e, "load");
                None
            }
        }
    }

    /// Free the pack's models (after an analysis): ~1-2 GB of memory.
    pub(crate) fn release_maximum_models(&self) {
        *self.pack.models.lock() = None;
    }

    /// The CLIP L/14 text tower for searching a project analysed in Maximum
    /// precision, loaded on first use and kept.
    pub(crate) fn maximum_text(&self) -> Option<Arc<MaximumText>> {
        if !self.pack.is_ready() {
            return None;
        }
        let mut slot = self.pack.text.lock();
        if let Some(t) = slot.as_ref() {
            return Some(t.clone());
        }
        match MaximumText::load(&self.pack.dir, &self.ml_options()) {
            Ok(t) => {
                let t = Arc::new(t);
                *slot = Some(t.clone());
                Some(t)
            }
            Err(e) => {
                log::warn!("Maximum pack text tower: {}", redact(&e.to_string()));
                None
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn states_serialise_as_the_contract() {
        let v = serde_json::to_value(ModelPackState::Downloading {
            received_bytes: 5,
            total_bytes: 9,
            bytes_per_second: None,
        })
        .unwrap();
        assert_eq!(
            v,
            serde_json::json!({ "status": "downloading", "receivedBytes": 5, "totalBytes": 9, "bytesPerSecond": null })
        );
        let v = serde_json::to_value(ModelPackState::Failed {
            code: "cancelled".into(),
            message: "m".into(),
            received_bytes: 1,
            total_bytes: 2,
        })
        .unwrap();
        assert_eq!(
            v,
            serde_json::json!({ "status": "failed", "code": "cancelled", "message": "m", "receivedBytes": 1, "totalBytes": 2 })
        );
        assert_eq!(serde_json::to_value(ModelPackState::Preparing { progress: 0.5 }).unwrap()["progress"], 0.5);
        assert_eq!(serde_json::to_value(ModelPackState::Absent).unwrap(), serde_json::json!({ "status": "absent" }));
        let pack =
            ModelPack { id: "maximum", size_bytes: 3, disk_bytes: 3, free_bytes: None, state: ModelPackState::Ready };
        let v = serde_json::to_value(pack).unwrap();
        assert_eq!(
            v,
            serde_json::json!({ "id": "maximum", "sizeBytes": 3, "diskBytes": 3, "freeBytes": null, "state": { "status": "ready" } })
        );
    }

    #[test]
    fn free_space_is_known_here() {
        assert!(free_space(&std::env::temp_dir().join("does/not/exist")).is_some_and(|b| b > 0));
    }

    #[test]
    fn pack_files_come_from_the_manifest() {
        let p = PackManager::new(PathBuf::from("/tmp/x/models/maximum"));
        assert_eq!(p.files.len(), 5);
        assert!(p.total() > 700_000_000);
        assert!(p.dir.ends_with("models/maximum"));
    }

    fn engine_with(files: Vec<PackFile>) -> (tempfile::TempDir, Arc<Engine>) {
        let tmp = tempfile::tempdir().unwrap();
        let mut engine = Engine::open(crate::EngineConfig {
            data_dir: tmp.path().join("data"),
            cache_dir: tmp.path().join("cache"),
            models_dir: tmp.path().join("no-models"),
            pack_dir: None,
            url_mapper: Arc::new(|p: &Path| p.display().to_string()),
            events: Arc::new(crate::NullSink),
        })
        .unwrap();
        let e = Arc::get_mut(&mut engine).expect("no other reference yet");
        e.pack.files = files;
        std::fs::create_dir_all(&e.pack.dir).unwrap();
        (tmp, engine)
    }

    #[test]
    fn the_engine_is_busy_while_a_job_runs() {
        let (_tmp, engine) = engine_with(vec![]);
        assert!(!engine.busy());
        for state in [
            ModelPackState::Preparing { progress: 0.5 },
        ] {
            *engine.pack.state.lock() = state;
            assert!(engine.busy());
        }
        *engine.pack.state.lock() = ModelPackState::Ready;
        assert!(!engine.busy());
        {
            let _export = crate::Counted::new(&engine.exports);
            assert!(engine.busy());
        }
        assert!(!engine.busy());
        for jobs in [&engine.running] {
            jobs.lock().insert("p".into(), Arc::new(AtomicBool::new(false)));
            assert!(engine.busy());
            drop(crate::Running(jobs, "p"));
            assert!(!engine.busy());
        }
    }
}
