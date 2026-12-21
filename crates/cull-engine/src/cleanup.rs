//! Cleaning a folder: move the rejected photos to the Trash, and rescan a
//! project from scratch.
//!
//! A photo is deleted only when its final decision is `rejected`: a photo the
//! photographer marked Keep (flag `pick`) is `selected` whatever the AI said,
//! so it is never touched; a photo still "to review" is never touched either.

use crate::view::ProjectData;
use crate::{Engine, EngineError, Result};
use cull_types::{final_decision, CullSettings, FinalDecision, PhotoAsset};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Arc;

/// What `delete_rejected` did.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteRejectedResult {
    /// Photos whose files all went to the Trash.
    pub deleted: u32,
    /// Photos left in place because one of their files could not be moved
    /// (relative path of the photo).
    pub failed: Vec<String>,
    /// The project after the deletion.
    pub project: ProjectData,
}

/// Every file of a photo: the analysed file, its twins (JPEG of a RAW…) and
/// its `.xmp` sidecar.
pub(crate) fn files_of(asset: &PhotoAsset) -> Vec<PathBuf> {
    let mut files = vec![asset.primary.path.clone()];
    files.extend(asset.companions.iter().map(|c| c.path.clone()));
    files.extend(asset.xmp_sidecar.clone());
    files.sort();
    files.dedup();
    files
}

/// `file` sits inside `root` (its folder resolved, the file itself not
/// followed, so a link inside the folder is trashed as a link).
pub(crate) fn inside(root: &Path, file: &Path) -> bool {
    let (Some(parent), Some(name)) = (file.parent(), file.file_name()) else { return false };
    match std::fs::canonicalize(parent) {
        Ok(dir) => dir.join(name).starts_with(root) && file.symlink_metadata().is_ok(),
        Err(_) => false,
    }
}

impl Engine {
    /// An analysis or conversion of this project, or any export, is
    /// under way.
    pub(crate) fn job_running(&self, project_id: &str) -> bool {
        self.is_running(project_id)
            || self.transcodes.lock().contains_key(project_id)
            || self.exports.load(std::sync::atomic::Ordering::SeqCst) > 0
    }

    /// Move to the Trash the photos the photographer saw as Rejected
    /// (`photo_ids`, sent by the interface) that are still Rejected now, and
    /// forget them. A photo marked Keep is never deleted, nor a file another
    /// photo still uses. Refused while an analysis, export or upload runs.
    pub fn delete_rejected(self: &Arc<Self>, project_id: &str, photo_ids: &[String]) -> Result<DeleteRejectedResult> {
        if self.job_running(project_id) {
            return Err(EngineError::AlreadyRunning);
        }
        let row = self.project_row(project_id)?;
        let root = std::fs::canonicalize(&row.root_path)
            .map_err(|_| EngineError::FolderNotFound(row.root_path.display().to_string()))?;
        let state = self.state(project_id)?;
        let wanted: HashSet<&str> = photo_ids.iter().map(String::as_str).collect();

        // Held until the photos are forgotten: no mark can change meanwhile.
        let st = state.lock();
        let rejected: Vec<&PhotoAsset> = st
            .assets
            .iter()
            .filter(|a| wanted.contains(a.id.as_str()))
            .filter(|a| {
                let ai = st.assessments.get(&a.id).map(|x| x.verdict);
                final_decision(ai, &st.marks.get(&a.id).copied().unwrap_or_default()) == FinalDecision::Rejected
            })
            .collect();
        let leaving: HashSet<&str> = rejected.iter().map(|a| a.id.as_str()).collect();
        // Files of every photo that stays: never trashed, even when a rejected
        // photo points at them too (a shared `.xmp`).
        let kept: HashSet<PathBuf> =
            st.assets.iter().filter(|a| !leaving.contains(a.id.as_str())).flat_map(files_of).collect();

        let mut gone = Vec::new();
        let mut failed = Vec::new();
        for asset in rejected {
            let files: Vec<PathBuf> =
                files_of(asset).into_iter().filter(|f| !kept.contains(f) && f.symlink_metadata().is_ok()).collect();
            if files.iter().any(|f| !inside(&root, f)) {
                log::warn!("not deleting a photo with a file outside its folder");
                failed.push(asset.rel_path.clone());
                continue;
            }
            let had_primary = files.contains(&asset.primary.path);
            let mut ok = true;
            for f in &files {
                if let Err(e) = move_to_trash(f) {
                    log::warn!("could not move a file to the Trash: {e}");
                    ok = false;
                }
            }
            // Forgotten once its analysed file went to the Trash, even if a
            // sidecar stayed behind.
            if had_primary && asset.primary.path.symlink_metadata().is_err() {
                gone.push(asset.id.clone());
            }
            if !ok {
                failed.push(asset.rel_path.clone());
            }
        }

        self.store.lock().forget_photos(project_id, &gone)?;
        // Released before `states` (`clear_cache` takes them the other way round).
        drop(st);
        // Reload from the database: counts, groups and scenes without them.
        self.states.lock().remove(project_id);
        let project = self.get_project(project_id)?;
        Ok(DeleteRejectedResult { deleted: gone.len() as u32, failed, project })
    }

    /// Forget everything measured and marked in a project and analyse its
    /// folder again from scratch, with `settings` when given (else the
    /// project's own criteria).
    pub fn rescan_project(self: &Arc<Self>, project_id: &str, settings: Option<CullSettings>) -> Result<()> {
        if self.job_running(project_id) {
            return Err(EngineError::AlreadyRunning);
        }
        let row = self.project_row(project_id)?;
        self.store.lock().reset_project(project_id)?;
        self.states.lock().remove(project_id);
        let dir = self.project_cache_dir(project_id);
        if dir.exists() {
            std::fs::remove_dir_all(&dir).map_err(|e| EngineError::io(&dir, e))?;
        }
        self.start_analysis(project_id, settings.unwrap_or(row.settings))
    }
}

/// Move one file to the Trash (macOS: the Finder's Trash, so it can be put
/// back).
#[cfg(all(target_os = "macos", not(test)))]
pub(crate) fn move_to_trash(path: &Path) -> std::io::Result<()> {
    use objc2_foundation::{NSFileManager, NSString, NSURL};
    let url = NSURL::fileURLWithPath(&NSString::from_str(&path.to_string_lossy()));
    NSFileManager::defaultManager()
        .trashItemAtURL_resultingItemURL_error(&url, None)
        .map_err(|e| std::io::Error::other(e.localizedDescription().to_string()))
}

/// Windows: the Recycle Bin, so it can be restored. Where a drive has no
/// Recycle Bin (some network or removable drives), Windows asks before
/// deleting for good (`FOF_WANTNUKEWARNING`) instead of doing it silently.
#[cfg(all(target_os = "windows", not(test)))]
pub(crate) fn move_to_trash(path: &Path) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::UI::Shell::{
        SHFileOperationW, FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_NOERRORUI, FOF_SILENT, FOF_WANTNUKEWARNING,
        FO_DELETE, SHFILEOPSTRUCTW,
    };
    // A full path (the shell resolves no relative one), ended by two NULs.
    let full = std::path::absolute(path)?;
    let mut from: Vec<u16> = full.as_os_str().encode_wide().collect();
    from.extend([0, 0]);
    let mut op = SHFILEOPSTRUCTW {
        hwnd: std::ptr::null_mut(),
        wFunc: FO_DELETE,
        pFrom: from.as_ptr(),
        pTo: std::ptr::null(),
        fFlags: (FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_WANTNUKEWARNING | FOF_SILENT | FOF_NOERRORUI) as u16,
        fAnyOperationsAborted: 0,
        hNameMappings: std::ptr::null_mut(),
        lpszProgressTitle: std::ptr::null(),
    };
    // SAFETY: `op` and `from` live for the whole call; `from` is double-NUL terminated.
    let code = unsafe { SHFileOperationW(&mut op) };
    if code != 0 {
        return Err(std::io::Error::other(format!("could not move to the Recycle Bin (error {code:#x})")));
    }
    if op.fAnyOperationsAborted != 0 {
        return Err(std::io::Error::new(std::io::ErrorKind::Interrupted, "moving to the Recycle Bin was cancelled"));
    }
    Ok(())
}

#[cfg(all(not(any(target_os = "macos", target_os = "windows")), not(test)))]
pub(crate) fn move_to_trash(_path: &Path) -> std::io::Result<()> {
    Err(std::io::Error::new(std::io::ErrorKind::Unsupported, "moving to the Trash is only supported on macOS and Windows"))
}

/// Tests never touch the real Trash: files go to `<temp>/dupimg-test-trash`.
#[cfg(test)]
pub(crate) fn move_to_trash(path: &Path) -> std::io::Result<()> {
    use std::sync::atomic::{AtomicUsize, Ordering};
    static N: AtomicUsize = AtomicUsize::new(0);
    let dir = std::env::temp_dir().join("dupimg-test-trash").join(format!(
        "{}-{}",
        std::process::id(),
        N.fetch_add(1, Ordering::SeqCst)
    ));
    std::fs::create_dir_all(&dir)?;
    std::fs::rename(path, dir.join(path.file_name().unwrap_or_default()))
}

#[cfg(test)]
mod tests {
    use crate::testing::{test_engine, Recorder};
    use crate::view::MarkPatch;
    use cull_types::Flag;
    use std::path::Path;
    use std::sync::Arc;

    fn write_jpeg(path: &Path, shade: u8) {
        let img = image::RgbImage::from_fn(64, 48, |x, y| image::Rgb([shade, (x % 255) as u8, (y % 255) as u8]));
        std::fs::write(path, cull_decode::encode_jpeg(&img, 85)).unwrap();
    }

    fn all_ids(engine: &crate::Engine, project: &str) -> Vec<String> {
        engine.get_project(project).unwrap().photos.into_iter().map(|p| p.id).collect()
    }

    fn flag(engine: &crate::Engine, project: &str, ids: &[String], f: Flag) {
        engine.set_marks(project, ids, MarkPatch { flag: Some(f), rating: None, label: None }).unwrap();
    }

    #[test]
    fn only_rejected_photos_go_to_the_trash() {
        let tmp = tempfile::tempdir().unwrap();
        let engine = test_engine(tmp.path(), Arc::new(Recorder::default()));
        let shoot = tmp.path().join("shoot");
        std::fs::create_dir_all(&shoot).unwrap();
        for (i, name) in ["a", "b", "c", "d"].iter().enumerate() {
            write_jpeg(&shoot.join(format!("{name}.jpg")), 40 * i as u8);
        }
        std::fs::write(shoot.join("a.xmp"), "<x:xmpmeta/>").unwrap();
        let outside = tmp.path().join("outside.jpg");
        write_jpeg(&outside, 9);

        let project = engine.open_folder(&shoot, false).unwrap();
        let data = engine.get_project(&project.id).unwrap();
        let id = |stem: &str| data.photos.iter().find(|p| p.file_name.starts_with(stem)).unwrap().id.clone();
        flag(&engine, &project.id, &[id("a"), id("b")], Flag::Reject);
        flag(&engine, &project.id, &[id("c")], Flag::Pick);
        // `d` stays "to review" (no analysis, no mark).

        let result = engine.delete_rejected(&project.id, &all_ids(&engine, &project.id)).unwrap();
        assert_eq!(result.deleted, 2);
        assert!(result.failed.is_empty());
        assert!(!shoot.join("a.jpg").exists() && !shoot.join("b.jpg").exists());
        assert!(!shoot.join("a.xmp").exists(), "the sidecar goes with its photo");
        assert!(shoot.join("c.jpg").exists(), "Keep is never deleted");
        assert!(shoot.join("d.jpg").exists(), "to review is never deleted");
        assert!(outside.exists());
        assert_eq!(result.project.photos.len(), 2);
        assert_eq!(result.project.project.counts.rejected, 0);

        // Nothing rejected left: nothing more is deleted.
        assert_eq!(engine.delete_rejected(&project.id, &all_ids(&engine, &project.id)).unwrap().deleted, 0);
        let left: Vec<_> = engine.get_project(&project.id).unwrap().photos.into_iter().map(|p| p.file_name).collect();
        assert_eq!(left.len(), 2);
    }

    #[test]
    fn keep_wins_over_reject() {
        let tmp = tempfile::tempdir().unwrap();
        let engine = test_engine(tmp.path(), Arc::new(Recorder::default()));
        let shoot = tmp.path().join("shoot");
        std::fs::create_dir_all(&shoot).unwrap();
        write_jpeg(&shoot.join("a.jpg"), 10);
        let project = engine.open_folder(&shoot, false).unwrap();
        let a = engine.get_project(&project.id).unwrap().photos[0].id.clone();
        flag(&engine, &project.id, std::slice::from_ref(&a), Flag::Reject);
        flag(&engine, &project.id, &[a], Flag::Pick);
        assert_eq!(engine.delete_rejected(&project.id, &all_ids(&engine, &project.id)).unwrap().deleted, 0);
        assert!(shoot.join("a.jpg").exists());
    }

    /// The interface saw `a` Rejected, then it was marked Keep before the
    /// engine ran: it stays. `b` is Rejected but was not shown: it stays too.
    #[test]
    fn only_photos_still_rejected_and_sent_are_deleted() {
        let tmp = tempfile::tempdir().unwrap();
        let engine = test_engine(tmp.path(), Arc::new(Recorder::default()));
        let shoot = tmp.path().join("shoot");
        std::fs::create_dir_all(&shoot).unwrap();
        for (i, name) in ["a", "b", "c"].iter().enumerate() {
            write_jpeg(&shoot.join(format!("{name}.jpg")), 50 * i as u8);
        }
        let project = engine.open_folder(&shoot, false).unwrap();
        let data = engine.get_project(&project.id).unwrap();
        let id = |stem: &str| data.photos.iter().find(|p| p.file_name.starts_with(stem)).unwrap().id.clone();
        flag(&engine, &project.id, &[id("a"), id("b"), id("c")], Flag::Reject);
        flag(&engine, &project.id, &[id("a")], Flag::Pick);
        let result = engine.delete_rejected(&project.id, &[id("a"), id("c")]).unwrap();
        assert_eq!(result.deleted, 1);
        assert!(shoot.join("a.jpg").exists(), "marked Keep after it was shown");
        assert!(shoot.join("b.jpg").exists(), "not in the list the photographer confirmed");
        assert!(!shoot.join("c.jpg").exists());
    }

    /// A rejected photo never takes a file a kept photo still uses.
    #[test]
    fn a_shared_sidecar_stays_with_the_kept_photo() {
        let tmp = tempfile::tempdir().unwrap();
        let engine = test_engine(tmp.path(), Arc::new(Recorder::default()));
        let shoot = tmp.path().join("shoot");
        std::fs::create_dir_all(&shoot).unwrap();
        write_jpeg(&shoot.join("a.jpg"), 10);
        write_jpeg(&shoot.join("b.jpg"), 200);
        let xmp = shoot.join("shared.xmp");
        std::fs::write(&xmp, "<x:xmpmeta/>").unwrap();
        let project = engine.open_folder(&shoot, false).unwrap();
        let ids = all_ids(&engine, &project.id);
        {
            let state = engine.state(&project.id).unwrap();
            let mut st = state.lock();
            for a in st.assets.iter_mut() {
                a.xmp_sidecar = Some(shoot.canonicalize().unwrap().join("shared.xmp"));
            }
        }
        let a =
            engine.get_project(&project.id).unwrap().photos.into_iter().find(|p| p.file_name == "a.jpg").unwrap().id;
        let b: Vec<String> = ids.iter().filter(|i| **i != a).cloned().collect();
        flag(&engine, &project.id, std::slice::from_ref(&a), Flag::Reject);
        flag(&engine, &project.id, &b, Flag::Pick);
        assert_eq!(engine.delete_rejected(&project.id, &ids).unwrap().deleted, 1);
        assert!(!shoot.join("a.jpg").exists());
        assert!(xmp.exists(), "still used by the kept photo");
        assert!(shoot.join("b.jpg").exists());
    }

    #[test]
    fn nothing_runs_during_an_export() {
        let tmp = tempfile::tempdir().unwrap();
        let engine = test_engine(tmp.path(), Arc::new(Recorder::default()));
        let shoot = tmp.path().join("shoot");
        std::fs::create_dir_all(&shoot).unwrap();
        write_jpeg(&shoot.join("a.jpg"), 10);
        let project = engine.open_folder(&shoot, false).unwrap();
        let ids = all_ids(&engine, &project.id);
        flag(&engine, &project.id, &ids, Flag::Reject);
        engine.exports.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        assert!(matches!(engine.delete_rejected(&project.id, &ids), Err(crate::EngineError::AlreadyRunning)));
        assert!(matches!(engine.rescan_project(&project.id, None), Err(crate::EngineError::AlreadyRunning)));
        assert!(shoot.join("a.jpg").exists());
        engine.exports.fetch_sub(1, std::sync::atomic::Ordering::SeqCst);
        // Clearing the cache right after a deletion never hangs.
        assert_eq!(engine.delete_rejected(&project.id, &ids).unwrap().deleted, 1);
        engine.clear_cache().unwrap();
    }

    #[test]
    fn rescan_forgets_marks_and_starts_again() {
        let tmp = tempfile::tempdir().unwrap();
        let events = Arc::new(Recorder::default());
        let engine = test_engine(tmp.path(), events.clone());
        let shoot = tmp.path().join("shoot");
        std::fs::create_dir_all(&shoot).unwrap();
        write_jpeg(&shoot.join("a.jpg"), 10);
        write_jpeg(&shoot.join("b.jpg"), 90);
        let project = engine.open_folder(&shoot, false).unwrap();
        let ids: Vec<String> = engine.get_project(&project.id).unwrap().photos.into_iter().map(|p| p.id).collect();
        flag(&engine, &project.id, &ids, Flag::Reject);
        assert_eq!(engine.get_project(&project.id).unwrap().project.counts.rejected, 2);

        engine.rescan_project(&project.id, None).unwrap();
        let t = std::time::Instant::now();
        while engine.is_running(&project.id) && t.elapsed() < std::time::Duration::from_secs(60) {
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        let data = engine.get_project(&project.id).unwrap();
        assert_eq!(data.photos.len(), 2, "the folder is scanned again");
        assert!(data.photos.iter().all(|p| p.mark.flag == Flag::None), "marks are forgotten");
        assert!(shoot.join("a.jpg").exists() && shoot.join("b.jpg").exists(), "rescan never deletes");
    }
}
