//! Saving disk space in a project's folder: convert PNG/TIFF/WebP/AVIF/SVG
//! photos to JPEG, and shrink photos in their own type (lower quality, fewer pixels).
//!
//! Every file is swapped safely, one at a time: the new JPEG is written next
//! to the original under a hidden temporary name, then the original goes to
//! the Trash (it can be put back) and the new file takes its place. A photo's
//! analysis and marks follow it, even when converting gives it a new name
//! (`IMG.png` → `IMG.jpg`). RAW and HEIF files are never touched; a shrunk
//! file that would not be smaller is left as it was.

use crate::cleanup::{inside, move_to_trash};
use crate::view::ProjectData;
use crate::{Engine, EngineError, Result};
use cull_decode::transcode::{has_transparency, reencode_as_jpeg, shrink_keeping_type, JpegOptions};
use cull_types::{FileKind, PhotoAsset, SourceFile};
use parking_lot::Mutex;
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::UNIX_EPOCH;

/// A PNG/TIFF photo that can become a JPEG.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConvertCandidate {
    pub photo_id: String,
    pub rel_path: String,
    pub kind: FileKind,
    pub size: u64,
    /// Has see-through pixels: JPEG cannot keep them.
    pub transparent: bool,
    /// A file with the JPEG's name already exists: it is skipped.
    pub conflict: bool,
}

/// A photo [`Engine::shrink_photos`] can work on: JPEG, PNG, TIFF, WebP or AVIF.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShrinkCandidate {
    pub photo_id: String,
    pub kind: FileKind,
    pub size: u64,
}

/// Kinds a shrink rewrites, each in its own type.
fn shrinkable(kind: FileKind) -> bool {
    matches!(kind, FileKind::Jpeg | FileKind::Png | FileKind::Tiff | FileKind::Webp | FileKind::Avif)
}

/// Extension of a shrunk file in the preview cache.
fn extension_of(kind: FileKind) -> &'static str {
    match kind {
        FileKind::Png => "png",
        FileKind::Tiff => "tif",
        FileKind::Webp => "webp",
        FileKind::Avif => "avif",
        _ => "jpg",
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConvertOptions {
    pub quality: u8,
    /// Colour laid under see-through pixels; `None` = skip those photos.
    pub matte: Option<[u8; 3]>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShrinkOptions {
    pub quality: u8,
    /// Longest side in pixels; 0 = keep the size.
    pub max_long_edge: u32,
}

/// One photo shrunk in memory, nothing written to the folder.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShrinkPreview {
    pub photo_id: String,
    pub original_url: String,
    pub preview_url: String,
    pub original_bytes: u64,
    pub new_bytes: u64,
    pub width: u32,
    pub height: u32,
    pub source_width: u32,
    pub source_height: u32,
}

/// A photo left as it was.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscodeFailure {
    pub rel_path: String,
    /// `exists` (a file with the new name is there), `transparent` (skipped
    /// on request), or `error`.
    pub reason: String,
    pub message: String,
}

/// What a conversion or a shrink did.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscodeResult {
    /// Photos rewritten (originals in the Trash).
    pub done: u32,
    /// Photos left as they were because the new file was not smaller.
    pub unchanged: u32,
    pub skipped: Vec<TranscodeFailure>,
    /// Size of the rewritten photos before and after.
    pub bytes_before: u64,
    pub bytes_after: u64,
    /// Stopped by the user before the end.
    pub cancelled: bool,
    pub project: ProjectData,
}

#[derive(Clone, Copy)]
enum Job {
    Convert(ConvertOptions),
    Shrink(ShrinkOptions),
}

enum Outcome {
    Done { before: u64, asset: PhotoAsset },
    Unchanged,
    Skipped(TranscodeFailure),
}

const PREVIEW_DIR: &str = "shrink-preview";

/// Size and modification time as the folder scan reads them.
fn source_file(path: &Path, kind: FileKind) -> std::io::Result<SourceFile> {
    let meta = std::fs::metadata(path)?;
    let modified_ms = meta
        .modified()
        .ok()
        .map(|t| match t.duration_since(UNIX_EPOCH) {
            Ok(d) => d.as_millis() as i64,
            Err(e) => -(e.duration().as_millis() as i64),
        })
        .unwrap_or(0);
    Ok(SourceFile { path: path.to_path_buf(), kind, size: meta.len(), modified_ms })
}

/// Hidden temporary file next to `target`.
fn temp_path(target: &Path) -> PathBuf {
    let name = target.file_name().unwrap_or_default().to_string_lossy();
    target.with_file_name(format!(".{name}.dupimg-{}.tmp", std::process::id()))
}

/// Writes `bytes` to a hidden file next to `target`, flushed to disk, with the
/// modification time of `like` (Finder's date order stays the same).
fn write_temp(target: &Path, bytes: &[u8], like: &Path) -> std::io::Result<PathBuf> {
    use std::io::Write;
    let tmp = temp_path(target);
    let result = (|| {
        let mut f = std::fs::File::create(&tmp)?;
        f.write_all(bytes)?;
        if let Ok(t) = std::fs::metadata(like).and_then(|m| m.modified()) {
            f.set_modified(t)?;
        }
        f.sync_all()
    })();
    match result {
        Ok(()) => Ok(tmp),
        Err(e) => {
            let _ = std::fs::remove_file(&tmp);
            Err(e)
        }
    }
}

/// `IMG_1.png` → `IMG_1.jpg` (relative path with `/` separators).
fn jpeg_rel_path(rel: &str) -> String {
    let name_start = rel.rfind('/').map_or(0, |i| i + 1);
    match rel[name_start..].rfind('.') {
        Some(dot) => format!("{}.jpg", &rel[..name_start + dot]),
        None => format!("{rel}.jpg"),
    }
}

fn skipped(asset: &PhotoAsset, reason: &str, message: impl Into<String>) -> Outcome {
    Outcome::Skipped(TranscodeFailure {
        rel_path: asset.rel_path.clone(),
        reason: reason.into(),
        message: message.into(),
    })
}

impl Engine {
    fn assets_of(&self, project_id: &str) -> Result<Vec<PhotoAsset>> {
        Ok(self.state(project_id)?.lock().assets.clone())
    }

    /// PNG, TIFF, WebP, AVIF and SVG photos of the project, with what converting them needs
    /// to know (see-through pixels, a JPEG of the same name already there).
    pub fn convert_candidates(&self, project_id: &str) -> Result<Vec<ConvertCandidate>> {
        let assets = self.assets_of(project_id)?;
        Ok(assets
            .par_iter()
            .filter(|a| matches!(a.primary.kind, FileKind::Png | FileKind::Tiff | FileKind::Webp | FileKind::Avif | FileKind::Svg))
            .map(|a| {
                let transparent = has_transparency(&a.primary.path, a.primary.kind).unwrap_or(false);
                ConvertCandidate {
                    photo_id: a.id.clone(),
                    rel_path: a.rel_path.clone(),
                    kind: a.primary.kind,
                    size: a.primary.size,
                    transparent,
                    conflict: a.primary.path.with_extension("jpg").symlink_metadata().is_ok(),
                }
            })
            .collect())
    }

    /// JPEG, PNG, TIFF, WebP and AVIF photos of the project (a RAW's JPEG
    /// twin is not one: the RAW is the photo). Clears old previews.
    pub fn shrink_candidates(&self, project_id: &str) -> Result<Vec<ShrinkCandidate>> {
        let _ = std::fs::remove_dir_all(self.project_cache_dir(project_id).join(PREVIEW_DIR));
        Ok(self
            .assets_of(project_id)?
            .into_iter()
            .filter(|a| shrinkable(a.primary.kind))
            .map(|a| ShrinkCandidate { photo_id: a.id, kind: a.primary.kind, size: a.primary.size })
            .collect())
    }

    /// Shrinks one photo into the cache to show it beside the original.
    pub fn shrink_preview(&self, project_id: &str, photo_id: &str, opts: ShrinkOptions) -> Result<ShrinkPreview> {
        let asset = self
            .assets_of(project_id)?
            .into_iter()
            .find(|a| a.id == photo_id && shrinkable(a.primary.kind))
            .ok_or_else(|| EngineError::PhotoNotFound(photo_id.to_string()))?;
        let kind = asset.primary.kind;
        let out = shrink_keeping_type(
            &asset.primary.path,
            kind,
            &JpegOptions { quality: opts.quality, max_long_edge: opts.max_long_edge, matte: [255; 3] },
        )?;
        let path = self.project_cache_dir(project_id).join(PREVIEW_DIR).join(format!(
            "{photo_id}-q{}-e{}.{}",
            opts.quality,
            opts.max_long_edge,
            extension_of(kind)
        ));
        crate::pipeline::write_atomic(&path, &out.bytes)?;
        Ok(ShrinkPreview {
            photo_id: photo_id.to_string(),
            original_url: self.url_for(&asset.primary.path),
            preview_url: self.url_for(&path),
            original_bytes: asset.primary.size,
            new_bytes: out.bytes.len() as u64,
            width: out.width,
            height: out.height,
            source_width: out.source_width,
            source_height: out.source_height,
        })
    }

    /// Convert these PNG/TIFF photos to JPEG; originals go to the Trash.
    pub fn convert_to_jpeg(
        &self,
        project_id: &str,
        photo_ids: &[String],
        opts: ConvertOptions,
    ) -> Result<TranscodeResult> {
        self.run_transcode(project_id, photo_ids, Job::Convert(opts))
    }

    /// Shrink these photos in place, each in its own type; originals go to the Trash.
    pub fn shrink_photos(
        &self,
        project_id: &str,
        photo_ids: &[String],
        opts: ShrinkOptions,
    ) -> Result<TranscodeResult> {
        self.run_transcode(project_id, photo_ids, Job::Shrink(opts))
    }

    /// Stops a conversion or shrink after the photos being written.
    pub fn cancel_transcode(&self, project_id: &str) {
        if let Some(flag) = self.transcodes.lock().get(project_id) {
            flag.store(true, Ordering::SeqCst);
        }
    }

    fn run_transcode(&self, project_id: &str, photo_ids: &[String], job: Job) -> Result<TranscodeResult> {
        if self.job_running(project_id) {
            return Err(EngineError::AlreadyRunning);
        }
        let cancel = Arc::new(AtomicBool::new(false));
        {
            let mut running = self.transcodes.lock();
            if running.contains_key(project_id) {
                return Err(EngineError::AlreadyRunning);
            }
            running.insert(project_id.to_string(), cancel.clone());
        }
        struct Release<'a>(&'a Engine, &'a str);
        impl Drop for Release<'_> {
            fn drop(&mut self) {
                self.0.transcodes.lock().remove(self.1);
            }
        }
        let _release = Release(self, project_id);
        let _awake = crate::system::KeepAwake::new("DupImg Remover: rewriting photos");

        let row = self.project_row(project_id)?;
        let root = std::fs::canonicalize(&row.root_path)
            .map_err(|_| EngineError::FolderNotFound(row.root_path.display().to_string()))?;
        let wanted: HashSet<&str> = photo_ids.iter().map(String::as_str).collect();
        let assets: Vec<PhotoAsset> =
            self.assets_of(project_id)?.into_iter().filter(|a| wanted.contains(a.id.as_str())).collect();

        let total = assets.len();
        let done = AtomicUsize::new(0);
        let outcomes = Mutex::new(Vec::with_capacity(total));
        let threads = std::thread::available_parallelism().map_or(2, |n| (n.get() / 2).max(1));
        let emit = |n: usize| {
            self.config
                .events
                .emit("transcode-progress", json!({ "projectId": project_id, "done": n, "total": total }));
        };
        emit(0);
        let work = || {
            assets.par_iter().for_each(|asset| {
                if cancel.load(Ordering::SeqCst) {
                    return;
                }
                let outcome = match job {
                    Job::Convert(o) => convert_one(&root, asset, o),
                    Job::Shrink(o) => shrink_one(&root, asset, o),
                };
                if let Outcome::Done { asset: new, .. } = &outcome {
                    let old = (asset.primary.size, asset.primary.modified_ms);
                    if let Err(e) = self.store.lock().replace_photo_file(project_id, &asset.id, old, new) {
                        log::warn!("could not record a rewritten photo: {e}");
                    }
                }
                outcomes.lock().push(outcome);
                emit(done.fetch_add(1, Ordering::SeqCst) + 1);
            })
        };
        // Half the cores: the computer stays usable meanwhile.
        match rayon::ThreadPoolBuilder::new().num_threads(threads).build() {
            Ok(pool) => pool.install(work),
            Err(_) => work(),
        }

        let mut result = (0u32, 0u32, Vec::new(), 0u64, 0u64);
        for o in outcomes.into_inner() {
            match o {
                Outcome::Done { before, asset } => {
                    result.0 += 1;
                    result.3 += before;
                    result.4 += asset.primary.size;
                }
                Outcome::Unchanged => result.1 += 1,
                Outcome::Skipped(s) => result.2.push(s),
            }
        }
        // Reload from the database: new names, ids and sizes.
        self.states.lock().remove(project_id);
        let project = self.get_project(project_id)?;
        Ok(TranscodeResult {
            done: result.0,
            unchanged: result.1,
            skipped: result.2,
            bytes_before: result.3,
            bytes_after: result.4,
            cancelled: cancel.load(Ordering::SeqCst),
            project,
        })
    }
}

fn convert_one(root: &Path, asset: &PhotoAsset, opts: ConvertOptions) -> Outcome {
    let src = &asset.primary;
    if !matches!(src.kind, FileKind::Png | FileKind::Tiff | FileKind::Webp | FileKind::Avif | FileKind::Svg) {
        return skipped(asset, "error", "not a PNG, TIFF, WebP, AVIF or SVG file");
    }
    if !inside(root, &src.path) {
        return skipped(asset, "error", "the file is outside the project folder");
    }
    let target = src.path.with_extension("jpg");
    if target.symlink_metadata().is_ok() {
        return skipped(asset, "exists", target.display().to_string());
    }
    let matte = match opts.matte {
        Some(m) => m,
        None => {
            if has_transparency(&src.path, src.kind).unwrap_or(true) {
                return skipped(asset, "transparent", "");
            }
            [255; 3]
        }
    };
    let encoded =
        match reencode_as_jpeg(&src.path, src.kind, &JpegOptions { quality: opts.quality, max_long_edge: 0, matte }) {
            Ok(e) => e,
            Err(e) => return skipped(asset, "error", e.to_string()),
        };
    let swap = || -> std::io::Result<SourceFile> {
        let tmp = write_temp(&target, &encoded.bytes, &src.path)?;
        // A link fails if the name was taken meanwhile: nothing is overwritten.
        let linked = std::fs::hard_link(&tmp, &target);
        let _ = std::fs::remove_file(&tmp);
        linked?;
        if let Err(e) = move_to_trash(&src.path) {
            let _ = std::fs::remove_file(&target);
            return Err(e);
        }
        source_file(&target, FileKind::Jpeg)
    };
    match swap() {
        Ok(primary) => {
            let rel_path = jpeg_rel_path(&asset.rel_path);
            let asset_new = PhotoAsset { id: cull_decode::asset_id(&rel_path), rel_path, primary, ..asset.clone() };
            Outcome::Done { before: src.size, asset: asset_new }
        }
        Err(e) => skipped(asset, "error", e.to_string()),
    }
}

fn shrink_one(root: &Path, asset: &PhotoAsset, opts: ShrinkOptions) -> Outcome {
    let src = &asset.primary;
    if !shrinkable(src.kind) {
        return skipped(asset, "error", "not a JPEG, PNG, TIFF, WebP or AVIF file");
    }
    if !inside(root, &src.path) {
        return skipped(asset, "error", "the file is outside the project folder");
    }
    let jpeg = JpegOptions { quality: opts.quality, max_long_edge: opts.max_long_edge, matte: [255; 3] };
    let encoded = match shrink_keeping_type(&src.path, src.kind, &jpeg) {
        Ok(e) => e,
        Err(e) => return skipped(asset, "error", e.to_string()),
    };
    let size_now = std::fs::metadata(&src.path).map(|m| m.len()).unwrap_or(src.size);
    if encoded.bytes.len() as u64 >= size_now {
        return Outcome::Unchanged;
    }
    let swap = || -> std::io::Result<SourceFile> {
        let tmp = write_temp(&src.path, &encoded.bytes, &src.path)?;
        if let Err(e) = move_to_trash(&src.path) {
            let _ = std::fs::remove_file(&tmp);
            return Err(e);
        }
        std::fs::rename(&tmp, &src.path)
            .map_err(|e| std::io::Error::new(e.kind(), format!("{e}; the new file is {}", tmp.display())))?;
        source_file(&src.path, src.kind)
    };
    match swap() {
        Ok(primary) => Outcome::Done { before: size_now, asset: PhotoAsset { primary, ..asset.clone() } },
        Err(e) => skipped(asset, "error", e.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::{test_engine, Recorder};
    use crate::view::MarkPatch;
    use cull_types::Flag;
    use image::{Rgb, RgbImage, Rgba, RgbaImage};

    fn photo(dir: &Path, name: &str, w: u32, h: u32) {
        let img =
            RgbImage::from_fn(w, h, |x, y| Rgb([(x * 7 % 255) as u8, (y * 5 % 255) as u8, ((x + y) % 255) as u8]));
        let path = dir.join(name);
        if name.ends_with(".jpg") {
            std::fs::write(path, cull_decode::encode_jpeg(&img, 98)).unwrap();
        } else {
            img.save(path).unwrap();
        }
    }

    fn see_through_png(dir: &Path, name: &str) {
        RgbaImage::from_fn(30, 20, |x, _| Rgba([200, 10, 10, if x < 5 { 0 } else { 255 }]))
            .save(dir.join(name))
            .unwrap();
    }

    fn setup() -> (tempfile::TempDir, Arc<Engine>, Arc<Recorder>, PathBuf) {
        let tmp = tempfile::tempdir().unwrap();
        let rec = Arc::new(Recorder::default());
        let engine = test_engine(tmp.path(), rec.clone());
        let shoot = tmp.path().join("shoot");
        std::fs::create_dir_all(&shoot).unwrap();
        (tmp, engine, rec, shoot)
    }

    fn id_of(engine: &Engine, project: &str, name: &str) -> String {
        engine.get_project(project).unwrap().photos.into_iter().find(|p| p.file_name == name).unwrap().id
    }

    #[test]
    fn converting_keeps_marks_and_trashes_the_original() {
        let (_tmp, engine, rec, shoot) = setup();
        photo(&shoot, "a.png", 40, 30);
        photo(&shoot, "b.tif", 40, 30);
        see_through_png(&shoot, "c.png");
        photo(&shoot, "d.png", 20, 20);
        photo(&shoot, "d.jpg", 20, 20);
        let project = engine.open_folder(&shoot, false).unwrap().id;
        let a = id_of(&engine, &project, "a.png");
        engine
            .set_marks(
                &project,
                std::slice::from_ref(&a),
                MarkPatch { flag: Some(Flag::Pick), rating: Some(4), label: None },
            )
            .unwrap();

        let candidates = engine.convert_candidates(&project).unwrap();
        assert_eq!(candidates.len(), 4);
        let c = |n: &str| candidates.iter().find(|x| x.rel_path == n).unwrap();
        assert!(c("c.png").transparent && !c("a.png").transparent);
        assert!(c("d.png").conflict && !c("a.png").conflict);

        let ids: Vec<String> = candidates.iter().map(|c| c.photo_id.clone()).collect();
        let r = engine.convert_to_jpeg(&project, &ids, ConvertOptions { quality: 90, matte: None }).unwrap();
        assert_eq!(r.done, 2);
        let reasons: Vec<&str> = r.skipped.iter().map(|s| s.reason.as_str()).collect();
        assert!(reasons.contains(&"transparent") && reasons.contains(&"exists"));
        assert!(shoot.join("a.jpg").exists() && !shoot.join("a.png").exists());
        assert!(shoot.join("b.jpg").exists() && !shoot.join("b.tif").exists());
        assert!(shoot.join("c.png").exists(), "skipped: it has see-through pixels");
        assert!(shoot.join("d.png").exists(), "skipped: d.jpg is there");
        assert!(std::fs::read_dir(&shoot).unwrap().all(|e| !e
            .unwrap()
            .file_name()
            .to_string_lossy()
            .ends_with(".tmp")));

        let data = engine.get_project(&project).unwrap();
        let a_jpg = data.photos.iter().find(|p| p.file_name == "a.jpg").unwrap();
        assert_eq!(a_jpg.mark.flag, Flag::Pick, "the mark followed the photo");
        assert_eq!(a_jpg.mark.rating, 4);
        assert!(!data.photos.iter().any(|p| p.file_name == "a.png"));
        assert_eq!(rec.named("transcode-progress").last().unwrap()["done"], 4);

        // With a matte, the see-through photo is converted too.
        let c_id = id_of(&engine, &project, "c.png");
        let r =
            engine.convert_to_jpeg(&project, &[c_id], ConvertOptions { quality: 90, matte: Some([0, 0, 0]) }).unwrap();
        assert_eq!(r.done, 1);
        let img = image::open(shoot.join("c.jpg")).unwrap().into_rgb8();
        assert!(img.get_pixel(1, 10).0.iter().all(|&v| v < 30), "black where it was see-through");
    }

    #[test]
    fn shrinking_rewrites_in_place_and_keeps_the_analysis_fresh() {
        let (_tmp, engine, _rec, shoot) = setup();
        photo(&shoot, "big.jpg", 800, 600);
        let project = engine.open_folder(&shoot, false).unwrap().id;
        let id = id_of(&engine, &project, "big.jpg");
        let before = std::fs::metadata(shoot.join("big.jpg")).unwrap();

        let cand: Vec<String> = engine.shrink_candidates(&project).unwrap().into_iter().map(|c| c.photo_id).collect();
        assert_eq!(cand, vec![id.clone()]);
        let opts = ShrinkOptions { quality: 70, max_long_edge: 400 };
        let preview = engine.shrink_preview(&project, &id, opts).unwrap();
        assert_eq!((preview.width, preview.height), (400, 300));
        assert!(preview.new_bytes < preview.original_bytes);
        assert_eq!(std::fs::metadata(shoot.join("big.jpg")).unwrap().len(), before.len(), "a preview writes nothing");

        let r = engine.shrink_photos(&project, &cand, opts).unwrap();
        assert_eq!((r.done, r.unchanged), (1, 0));
        let after = std::fs::metadata(shoot.join("big.jpg")).unwrap();
        assert!(after.len() < before.len());
        assert_eq!(after.modified().unwrap(), before.modified().unwrap(), "the date is kept");
        assert_eq!(image::open(shoot.join("big.jpg")).unwrap().into_rgb8().dimensions(), (400, 300));
        let data = engine.get_project(&project).unwrap();
        assert_eq!(data.photos.len(), 1);
        assert_eq!(data.photos[0].id, id);

        // Shrinking again with the same settings gains nothing: left as it is.
        let r =
            engine.shrink_photos(&project, &cand, ShrinkOptions { quality: 100, max_long_edge: 0 }).unwrap();
        assert_eq!((r.done, r.unchanged), (0, 1));
    }

    #[test]
    fn shrinking_a_png_keeps_it_a_png_with_its_transparency() {
        let (_tmp, engine, _rec, shoot) = setup();
        // Noise is big as a PNG: fewer pixels make it smaller.
        let mut seed = 7u32;
        let img = RgbaImage::from_fn(600, 400, |x, _| {
            seed = seed.wrapping_mul(1_103_515_245).wrapping_add(12_345);
            Rgba([(seed >> 16) as u8, (seed >> 8) as u8, seed as u8, if x < 100 { 0 } else { 255 }])
        });
        img.save(shoot.join("logo.png")).unwrap();
        let project = engine.open_folder(&shoot, false).unwrap().id;
        let cand = engine.shrink_candidates(&project).unwrap();
        assert_eq!(cand.len(), 1);
        assert_eq!(cand[0].kind, FileKind::Png);
        let before = std::fs::metadata(shoot.join("logo.png")).unwrap().len();

        let opts = ShrinkOptions { quality: 80, max_long_edge: 300 };
        let preview = engine.shrink_preview(&project, &cand[0].photo_id, opts).unwrap();
        assert!(preview.preview_url.contains(".png"), "{}", preview.preview_url);
        let r = engine.shrink_photos(&project, &[cand[0].photo_id.clone()], opts).unwrap();
        assert_eq!((r.done, r.unchanged), (1, 0));
        assert!(!shoot.join("logo.jpg").exists());
        let out = image::open(shoot.join("logo.png")).unwrap().into_rgba8();
        assert_eq!(out.dimensions(), (300, 200));
        assert_eq!(out.get_pixel(5, 5).0[3], 0, "still see-through");
        assert!(std::fs::metadata(shoot.join("logo.png")).unwrap().len() < before);
        assert_eq!(engine.get_project(&project).unwrap().photos[0].file_name, "logo.png");
    }

    #[test]
    fn an_svg_can_be_converted_but_not_shrunk() {
        let (_tmp, engine, _rec, shoot) = setup();
        std::fs::write(
            shoot.join("icon.svg"),
            r##"<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect width="100" height="100" fill="#d01010"/></svg>"##,
        )
        .unwrap();
        let project = engine.open_folder(&shoot, false).unwrap().id;
        assert!(engine.shrink_candidates(&project).unwrap().is_empty());
        let cand = engine.convert_candidates(&project).unwrap();
        assert_eq!(cand.len(), 1);
        assert_eq!(cand[0].kind, FileKind::Svg);
        assert!(cand[0].transparent, "the right half is empty");
        let r = engine
            .convert_to_jpeg(&project, &[cand[0].photo_id.clone()], ConvertOptions { quality: 90, matte: Some([255, 255, 255]) })
            .unwrap();
        assert_eq!(r.done, 1, "{:?}", r.skipped.first().map(|s| &s.message));
        let img = image::open(shoot.join("icon.jpg")).unwrap().into_rgb8();
        assert_eq!(img.dimensions(), (200, 100));
        let [r0, g0, _] = img.get_pixel(50, 50).0;
        assert!(r0 > 180 && g0 < 60, "red square kept");
        assert!(img.get_pixel(150, 50).0.iter().all(|&v| v > 240), "white where it was empty");
    }

    #[test]
    fn only_one_rewrite_at_a_time_and_none_during_an_export() {
        let (_tmp, engine, _rec, shoot) = setup();
        photo(&shoot, "a.jpg", 50, 50);
        let project = engine.open_folder(&shoot, false).unwrap().id;
        let ids: Vec<String> = engine.shrink_candidates(&project).unwrap().into_iter().map(|c| c.photo_id).collect();
        let _export = crate::Counted::new(&engine.exports);
        let opts = ShrinkOptions { quality: 50, max_long_edge: 0 };
        assert!(matches!(engine.shrink_photos(&project, &ids, opts), Err(EngineError::AlreadyRunning)));
    }

    #[test]
    fn new_names() {
        assert_eq!(jpeg_rel_path("a/b/IMG_1.PNG"), "a/b/IMG_1.jpg");
        assert_eq!(jpeg_rel_path("x.y/scan.tiff"), "x.y/scan.jpg");
        assert_eq!(jpeg_rel_path("noext"), "noext.jpg");
    }
}
