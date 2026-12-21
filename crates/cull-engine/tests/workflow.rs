//! Whole-workflow test of the engine on a synthetic shoot, without models:
//! open → analyse → recompute → marks → export (XMP, copy, move, list) →
//! reopen. Runs in CI on every platform.

use cull_engine::cull_types::{CullSettings, Flag, Precision, Sensitivity};
use cull_engine::view::{
    CopySelectedOptions, ExportOptions, MarkPatch, MoveRejectedOptions, PerDecision, XmpExportOptions,
};
use cull_engine::{Engine, EngineConfig, EventSink};
use image::{Rgb, RgbImage};
use parking_lot::Mutex;
use std::path::Path;
use std::sync::Arc;

#[derive(Default)]
struct Recorder(Mutex<Vec<String>>);

impl EventSink for Recorder {
    fn emit(&self, event: &str, _payload: serde_json::Value) {
        self.0.lock().push(event.to_string());
    }
}

/// Textured, sharp scene (seeded so frames differ).
fn scene(seed: u32, w: u32, h: u32) -> RgbImage {
    RgbImage::from_fn(w, h, |x, y| {
        let v = ((x / 7 + y / 5 + seed) % 2) * 160 + ((x * 31 + y * 17 + seed * 13) % 60);
        Rgb([v as u8, (v / 2 + 40) as u8, (255 - v) as u8])
    })
}

/// Sharp concentric rings: unlike `scene`, never similar to the others.
fn rings(w: u32, h: u32) -> RgbImage {
    RgbImage::from_fn(w, h, |x, y| {
        let (dx, dy) = (x as i64 - w as i64 / 3, y as i64 - h as i64 / 2);
        let r = ((dx * dx + dy * dy) as f64).sqrt() as u32;
        let v = ((r / 9) % 2) * 170 + (y % 40);
        Rgb([(255 - v) as u8, v as u8, (v / 3 + 60) as u8])
    })
}

fn save(img: &RgbImage, path: &Path) {
    std::fs::write(path, cull_engine::cull_decode::encode_jpeg(img, 90)).unwrap();
}

/// A JPEG rated in the camera: `xmp:Rating` in an XMP packet (APP1).
fn save_rated(img: &RgbImage, path: &Path, rating: i8) {
    let jpeg = cull_engine::cull_decode::encode_jpeg(img, 90);
    let packet = format!(
        "<x:xmpmeta xmlns:x=\"adobe:ns:meta/\"><rdf:RDF xmlns:rdf=\"http://www.w3.org/1999/02/22-rdf-syntax-ns#\">\
         <rdf:Description rdf:about=\"\" xmlns:xmp=\"http://ns.adobe.com/xap/1.0/\" xmp:Rating=\"{rating}\"/>\
         </rdf:RDF></x:xmpmeta>"
    );
    let app1 = [b"http://ns.adobe.com/xap/1.0/\0".as_slice(), packet.as_bytes()].concat();
    let len = u16::try_from(app1.len() + 2).unwrap();
    let file = [&jpeg[..2], &[0xFF, 0xE1], &len.to_be_bytes(), &app1, &jpeg[2..]].concat();
    std::fs::write(path, file).unwrap();
}

/// Keeps the photos sent with `analysis-photo`.
#[derive(Default)]
struct PhotoEvents(Mutex<Vec<serde_json::Value>>);

impl EventSink for PhotoEvents {
    fn emit(&self, event: &str, payload: serde_json::Value) {
        if event == "analysis-photo" {
            self.0.lock().push(payload["photo"].clone());
        }
    }
}

#[test]
fn full_workflow_without_models() {
    let tmp = tempfile::tempdir().unwrap();
    let shoot = tmp.path().join("Mariage");
    std::fs::create_dir_all(&shoot).unwrap();
    for i in 0..4 {
        save(&scene(i * 7, 1200, 800), &shoot.join(format!("IMG_{i:04}.jpg")));
    }
    // An exact copy, a blurred frame and a black frame.
    std::fs::copy(shoot.join("IMG_0000.jpg"), shoot.join("IMG_0000-copy.jpg")).unwrap();
    let blurred = image::imageops::blur(&scene(99, 1200, 800), 3.0);
    save(&blurred, &shoot.join("IMG_0100.jpg"));
    save(&RgbImage::from_pixel(1200, 800, Rgb([3, 3, 3])), &shoot.join("IMG_0101.jpg"));
    // RAW + JPEG pair: the RAW is unreadable here, the analysis falls back
    // to its JPEG twin; the XMP goes next to the RAW.
    std::fs::write(shoot.join("IMG_0200.dng"), b"II*\0not a real raw").unwrap();
    save(&rings(1200, 800), &shoot.join("IMG_0200.jpg"));
    std::fs::write(shoot.join("notes.txt"), b"not a photo").unwrap();

    let events = Arc::new(Recorder::default());
    let engine = Engine::open(EngineConfig {
        data_dir: tmp.path().join("data"),
        cache_dir: tmp.path().join("data/cache"),
        models_dir: tmp.path().join("no-models"),
        pack_dir: None,
        url_mapper: Arc::new(|p: &Path| format!("file://{}", p.display())),
        events: events.clone(),
    })
    .unwrap();
    assert!(engine.models().is_none(), "no models: measures only");

    let project = engine.open_folder(&shoot, true).unwrap();
    assert_eq!(project.photo_count, 8);
    assert_eq!(project.raw_count, 1);

    let summary = engine.analyze_blocking(&project.id, CullSettings::default()).unwrap();
    assert_eq!((summary.analyzed, summary.failed), (8, 0));
    let names: Vec<String> = events.0.lock().clone();
    assert!(names.iter().any(|n| n == "analysis-photo"));
    assert_eq!(names.last().map(String::as_str), Some("analysis-done"));
    // The statistics count it, details included.
    let stats = engine.stats_overview().unwrap();
    assert_eq!((stats.photos, stats.shoots, stats.detail.is_some()), (8, 1, true));

    let data = engine.get_project(&project.id).unwrap();
    let by_name = |name: &str| data.photos.iter().find(|p| p.file_name == name).unwrap().clone();
    for p in &data.photos {
        assert!(p.thumb_url.is_some(), "thumbnail for {}", p.file_name);
        assert!(p.assessment.is_some());
    }
    let reasons = |name: &str| by_name(name).assessment.unwrap().reasons;
    use cull_engine::cull_types::{Reason, Verdict};
    let blur = by_name("IMG_0100.jpg").assessment.unwrap();
    assert!(
        blur.verdict != Verdict::Keep && blur.reasons.iter().any(|r| matches!(r, Reason::Blurry | Reason::MotionBlur)),
        "{blur:?}"
    );
    assert!(reasons("IMG_0101.jpg").contains(&Reason::Underexposed), "{:?}", reasons("IMG_0101.jpg"));
    // The exact copy and its original form one group: only one is kept.
    let copy = by_name("IMG_0000-copy.jpg").assessment.unwrap();
    let orig = by_name("IMG_0000.jpg").assessment.unwrap();
    assert!(copy.group_id.is_some() && copy.group_id == orig.group_id);
    assert_ne!(copy.verdict == Verdict::Keep, orig.verdict == Verdict::Keep);

    // Re-running is incremental: nothing left to analyse.
    let again = engine.analyze_blocking(&project.id, CullSettings::default()).unwrap();
    assert_eq!(again.analyzed, 8);
    assert_eq!(engine.get_project(&project.id).unwrap().project.precision, Some(Precision::Standard));

    // Maximum precision without the pack: the analysis runs in Standard,
    // the setting stays, the pack is absent and resumable from nothing.
    let patch = cull_engine::settings::SettingsPatch { precision: Some(Precision::Maximum), ..Default::default() };
    assert_eq!(engine.set_settings(patch).unwrap().precision, Precision::Maximum);
    let pack = engine.model_pack();
    assert_eq!(pack.state, cull_engine::modelpack::ModelPackState::Absent);
    assert!(pack.size_bytes > 700_000_000 && pack.disk_bytes == pack.size_bytes);
    let fallback = engine.analyze_blocking(&project.id, CullSettings::default()).unwrap();
    assert_eq!(fallback.precision, Precision::Standard);
    assert!(!engine.maximum_ready());
    assert_eq!(engine.remove_model_pack().unwrap().state, cull_engine::modelpack::ModelPackState::Absent);

    // Sensitivity changes are instant and persisted.
    let strict = CullSettings { sensitivity: Sensitivity::Strict, ..CullSettings::default() };
    let rec = engine.recompute(&project.id, strict.clone()).unwrap();
    assert_eq!(rec.project.settings.sensitivity, Sensitivity::Strict);

    // The photographer's flag wins over the AI.
    let blurred_id = by_name("IMG_0100.jpg").id;
    let views = engine
        .set_marks(
            &project.id,
            std::slice::from_ref(&blurred_id),
            MarkPatch { flag: Some(Flag::Pick), rating: Some(4), label: None },
        )
        .unwrap();
    assert_eq!(views[0].decision, cull_engine::cull_types::FinalDecision::Selected);
    let pair_id = by_name("IMG_0200.dng").id;
    engine
        .set_marks(
            &project.id,
            std::slice::from_ref(&pair_id),
            MarkPatch { flag: Some(Flag::Pick), rating: Some(5), label: None },
        )
        .unwrap();

    // Export everything, the selection into the shoot folder itself.
    let dest = shoot.join("Selection");
    let report = engine
        .export_project(
            &project.id,
            &ExportOptions {
                xmp: XmpExportOptions {
                    enabled: true,
                    rating: PerDecision { selected: 3, to_review: 2, rejected: -1 },
                    label: PerDecision {
                        selected: cull_engine::cull_types::ColorLabel::Green,
                        to_review: cull_engine::cull_types::ColorLabel::Yellow,
                        rejected: cull_engine::cull_types::ColorLabel::Red,
                    },
                    label_language: None,
                    keep_user_marks: true,
                },
                copy_selected: CopySelectedOptions {
                    enabled: true,
                    destination: Some(dest.to_string_lossy().into_owned()),
                    include_raw: true,
                    include_jpeg: true,
                    keep_structure: false,
                },
                move_rejected: MoveRejectedOptions { enabled: true, folder_name: "_Rejected".into() },
                file_list: true,
            },
        )
        .unwrap();
    assert!(report.errors.is_empty(), "{:?}", report.errors);
    // One sidecar: next to the RAW only, never next to the JPEGs.
    assert_eq!(report.xmp_written, 1);
    assert!(!shoot.join("IMG_0100.xmp").exists() && !dest.join("IMG_0100.xmp").exists());
    assert!(report.copied >= 2 && report.moved >= 1);

    // The picked pair carries the user's 5 stars, copied with both files.
    let xmp = std::fs::read_to_string(dest.join("IMG_0200.xmp")).unwrap();
    assert!(xmp.contains("Rating") && xmp.contains('5'), "{xmp}");
    assert!(dest.join("IMG_0200.dng").exists() && dest.join("IMG_0200.jpg").exists());
    assert!(dest.join("IMG_0100.jpg").exists());
    // Rejects moved next to their folder, originals never deleted.
    let rejects = shoot.join("_Rejected");
    assert!(rejects.join("IMG_0101.jpg").exists());
    let list = std::fs::read_to_string(report.file_list_path.unwrap()).unwrap();
    assert!(list.contains("IMG_0100"));

    // Reopening the folder keeps marks and imports neither the rejects nor
    // the copy of the selection.
    let reopened = engine.open_folder(&shoot, true).unwrap();
    assert_eq!(reopened.id, project.id);
    let data = engine.get_project(&project.id).unwrap();
    assert!(data.photos.iter().all(|p| !p.rel_path.starts_with("_Rejets") && !p.rel_path.starts_with("Selection")));
    assert!(dest.join(cull_engine::cull_decode::EXPORT_MARKER).exists());
    let picked = data.photos.iter().find(|p| p.id == blurred_id).unwrap();
    assert_eq!(picked.mark.rating, 4);
}

#[test]
fn new_projects_start_from_the_default_criteria() {
    use cull_engine::cull_types::Reason;
    use cull_engine::settings::SettingsPatch;
    let tmp = tempfile::tempdir().unwrap();
    let shoot = tmp.path().join("Portraits");
    std::fs::create_dir_all(&shoot).unwrap();
    save(&scene(3, 1200, 800), &shoot.join("IMG_0001.jpg"));
    save(&rings(1200, 800), &shoot.join("IMG_0002.jpg"));
    std::fs::copy(shoot.join("IMG_0001.jpg"), shoot.join("IMG_0001-copy.jpg")).unwrap();
    let config = || EngineConfig {
        data_dir: tmp.path().join("data"),
        cache_dir: tmp.path().join("data/cache"),
        models_dir: tmp.path().join("no-models"),
        pack_dir: None,
        url_mapper: Arc::new(|p: &Path| format!("file://{}", p.display())),
        events: Arc::new(Recorder::default()),
    };
    let engine = Engine::open(config()).unwrap();
    assert_eq!(engine.get_settings().cull, CullSettings::default());

    let artistic = CullSettings { artistic_blur: true, detect_motion_blur: false, ..CullSettings::default() };
    let saved = engine.set_settings(SettingsPatch { cull: Some(artistic.clone()), ..Default::default() }).unwrap();
    assert_eq!(saved.cull, artistic);
    let project = engine.open_folder(&shoot, true).unwrap();
    assert_eq!(project.settings, artistic);

    // Not analysed yet: the project follows the defaults when they change.
    let strict = CullSettings { sensitivity: Sensitivity::Strict, ..artistic.clone() };
    engine.set_settings(SettingsPatch { cull: Some(strict.clone()), ..Default::default() }).unwrap();
    assert_eq!(engine.open_folder(&shoot, true).unwrap().settings, strict);

    // Once analysed, its own criteria stay.
    let own = CullSettings { detect_exact_duplicates: false, group_similar: false, ..CullSettings::default() };
    engine.analyze_blocking(&project.id, own.clone()).unwrap();
    engine.set_settings(SettingsPatch { cull: Some(CullSettings::default()), ..Default::default() }).unwrap();
    let reopened = engine.open_folder(&shoot, true).unwrap();
    assert_eq!(reopened.settings, own);
    let data = engine.get_project(&project.id).unwrap();
    assert!(data.photos.iter().all(|p| !p.assessment.as_ref().unwrap().reasons.contains(&Reason::ExactDuplicate)));
    // Grouping off: the copies are still stacked, and neither is set aside.
    let assessment = |name: &str| data.photos.iter().find(|p| p.file_name == name).unwrap().assessment.clone().unwrap();
    let (orig, copy) = (assessment("IMG_0001.jpg"), assessment("IMG_0001-copy.jpg"));
    assert!(orig.group_id.is_some() && orig.group_id == copy.group_id, "{:?}", data.groups);
    assert!(data.photos.iter().all(|p| !p.assessment.as_ref().unwrap().reasons.contains(&Reason::Duplicate)));
    // Exact copies detected again after a recompute.
    let data = engine.recompute(&project.id, CullSettings::default()).unwrap();
    let copies =
        data.photos.iter().filter(|p| p.assessment.as_ref().unwrap().reasons.contains(&Reason::ExactDuplicate));
    assert_eq!(copies.count(), 1);

    // The defaults survive a restart.
    engine.set_settings(SettingsPatch { cull: Some(strict.clone()), ..Default::default() }).unwrap();
    drop(engine);
    assert_eq!(Engine::open(config()).unwrap().get_settings().cull, strict);
}

fn engine_in(dir: &Path) -> Arc<Engine> {
    Engine::open(EngineConfig {
        data_dir: dir.join("data"),
        cache_dir: dir.join("data/cache"),
        models_dir: dir.join("no-models"),
        pack_dir: None,
        url_mapper: Arc::new(|p: &Path| format!("file://{}", p.display())),
        events: Arc::new(Recorder::default()),
    })
    .unwrap()
}

#[test]
fn an_empty_reopening_keeps_the_project() {
    let tmp = tempfile::tempdir().unwrap();
    let shoot = tmp.path().join("Shoot");
    std::fs::create_dir_all(shoot.join("Card 1")).unwrap();
    save(&scene(1, 600, 400), &shoot.join("Card 1/IMG_0001.jpg"));
    let engine = engine_in(tmp.path());
    let project = engine.open_folder(&shoot, true).unwrap();
    let id = engine.get_project(&project.id).unwrap().photos[0].id.clone();
    let pick = MarkPatch { flag: Some(Flag::Pick), rating: Some(5), label: None };
    engine.set_marks(&project.id, std::slice::from_ref(&id), pick).unwrap();

    // Without its sub-folders, the folder has no photo: nothing is removed.
    let err = engine.open_folder(&shoot, false).unwrap_err();
    assert_eq!(err.code(), "noPhotos");
    assert_eq!(engine.list_projects().unwrap().len(), 1);
    let reopened = engine.open_folder(&shoot, true).unwrap();
    assert_eq!(reopened.id, project.id);
    let data = engine.get_project(&project.id).unwrap();
    assert_eq!(data.photos[0].mark.rating, 5);

    // A folder never opened and empty creates nothing.
    std::fs::create_dir_all(tmp.path().join("Empty")).unwrap();
    assert_eq!(engine.open_folder(&tmp.path().join("Empty"), true).unwrap_err().code(), "noPhotos");
    assert_eq!(engine.list_projects().unwrap().len(), 1);
}

#[test]
fn an_unreadable_file_keeps_its_previous_analysis() {
    let tmp = tempfile::tempdir().unwrap();
    let shoot = tmp.path().join("Shoot");
    std::fs::create_dir_all(&shoot).unwrap();
    save(&scene(2, 600, 400), &shoot.join("IMG_0001.jpg"));
    save(&rings(600, 400), &shoot.join("IMG_0002.jpg"));
    let engine = engine_in(tmp.path());
    let project = engine.open_folder(&shoot, true).unwrap();
    assert_eq!(engine.analyze_blocking(&project.id, CullSettings::default()).unwrap().analyzed, 2);

    // The file can no longer be read (same size and date: nothing to
    // re-analyse) and its thumbnail is gone.
    let path = shoot.join("IMG_0001.jpg");
    let modified = std::fs::metadata(&path).unwrap().modified().unwrap();
    let len = std::fs::metadata(&path).unwrap().len() as usize;
    std::fs::write(&path, vec![0u8; len]).unwrap();
    std::fs::File::options().write(true).open(&path).unwrap().set_modified(modified).unwrap();
    engine.clear_cache().unwrap();

    let summary = engine.analyze_blocking(&project.id, CullSettings::default()).unwrap();
    assert_eq!((summary.analyzed, summary.failed), (2, 0));
    let data = engine.get_project(&project.id).unwrap();
    let photo = data.photos.iter().find(|p| p.file_name == "IMG_0001.jpg").unwrap();
    assert!(photo.assessment.is_some() && photo.error.is_none(), "{photo:?}");
}

#[test]
fn camera_ratings_become_the_photographers_marks() {
    use cull_engine::cull_types::{final_decision, ColorLabel, FinalDecision, UserMark};
    let tmp = tempfile::tempdir().unwrap();
    let shoot = tmp.path().join("Shoot");
    std::fs::create_dir_all(&shoot).unwrap();
    save_rated(&scene(1, 600, 400), &shoot.join("IMG_0001.jpg"), 4);
    save_rated(&rings(600, 400), &shoot.join("IMG_0002.jpg"), -1);
    save_rated(&scene(40, 600, 400), &shoot.join("IMG_0003.jpg"), 0);
    save_rated(&scene(80, 600, 400), &shoot.join("IMG_0004.jpg"), 2);
    save(&scene(120, 600, 400), &shoot.join("IMG_0005.jpg"));
    // A RAW + JPEG pair (the RAW unreadable: its JPEG twin is analysed).
    std::fs::write(shoot.join("IMG_0006.dng"), b"II*\0not a real raw").unwrap();
    save_rated(&scene(160, 600, 400), &shoot.join("IMG_0006.jpg"), 3);
    let events = Arc::new(PhotoEvents::default());
    let config = || EngineConfig {
        data_dir: tmp.path().join("data"),
        cache_dir: tmp.path().join("data/cache"),
        models_dir: tmp.path().join("no-models"),
        pack_dir: None,
        url_mapper: Arc::new(|p: &Path| format!("file://{}", p.display())),
        events: events.clone(),
    };
    let engine = Engine::open(config()).unwrap();
    let project = engine.open_folder(&shoot, true).unwrap();
    let photos = |engine: &Engine| engine.get_project(&project.id).unwrap().photos;
    let id = |name: &str| photos(&engine).into_iter().find(|p| p.file_name == name).unwrap().id;
    let mark = |engine: &Engine, name: &str| photos(engine).into_iter().find(|p| p.file_name == name).unwrap().mark;

    // Marked before its analysis: the photographer's choice stays.
    let blue = MarkPatch { flag: None, rating: None, label: Some(ColorLabel::Blue) };
    engine.set_marks(&project.id, &[id("IMG_0004.jpg")], blue).unwrap();
    engine.analyze_blocking(&project.id, CullSettings::default()).unwrap();

    let stars = UserMark { rating: 4, ..UserMark::default() };
    assert_eq!(mark(&engine, "IMG_0001.jpg"), stars);
    assert_eq!(mark(&engine, "IMG_0002.jpg"), UserMark { flag: Flag::Reject, ..UserMark::default() });
    assert_eq!(mark(&engine, "IMG_0003.jpg"), UserMark::default());
    assert_eq!(mark(&engine, "IMG_0004.jpg"), UserMark { label: ColorLabel::Blue, ..UserMark::default() });
    assert_eq!(mark(&engine, "IMG_0005.jpg"), UserMark::default());
    // Stars leave the decision to the AI; a reject in the camera is a reject.
    for p in photos(&engine) {
        let ai = p.assessment.as_ref().map(|a| a.verdict);
        assert_eq!(p.decision, final_decision(ai, &p.mark), "{}", p.file_name);
    }
    let rejected = photos(&engine).into_iter().find(|p| p.file_name == "IMG_0002.jpg").unwrap();
    assert_eq!(rejected.decision, FinalDecision::Rejected);
    // Exported as the photographer's stars, whatever the decision maps to.
    assert_eq!(mark(&engine, "IMG_0006.dng").rating, 3);
    let xmp_only = ExportOptions {
        xmp: XmpExportOptions {
            enabled: true,
            rating: PerDecision { selected: 5, to_review: 5, rejected: 5 },
            label: PerDecision { selected: ColorLabel::None, to_review: ColorLabel::None, rejected: ColorLabel::None },
            label_language: None,
            keep_user_marks: true,
        },
        copy_selected: CopySelectedOptions {
            enabled: false,
            destination: None,
            include_raw: true,
            include_jpeg: true,
            keep_structure: false,
        },
        move_rejected: MoveRejectedOptions { enabled: false, folder_name: "_Rejected".into() },
        file_list: false,
    };
    assert_eq!(engine.export_project(&project.id, &xmp_only).unwrap().xmp_written, 1);
    let xmp = std::fs::read_to_string(shoot.join("IMG_0006.xmp")).unwrap();
    assert!(xmp.contains("xmp:Rating=\"3\"") && !xmp.contains("Rating=\"5\""), "{xmp}");
    // The grid gets them while the analysis runs.
    let sent = events.0.lock().iter().rev().find(|v| v["id"] == id("IMG_0001.jpg").as_str()).cloned().unwrap();
    assert_eq!(sent["mark"]["rating"], 4, "{sent}");

    // The photographer removes the stars: they never come back, through a
    // reopening, a new analysis of the photo or a restart.
    let unrated = MarkPatch { flag: None, rating: Some(0), label: None };
    engine.set_marks(&project.id, &[id("IMG_0001.jpg")], unrated).unwrap();
    engine.open_folder(&shoot, true).unwrap();
    engine.clear_cache().unwrap();
    assert_eq!(engine.analyze_blocking(&project.id, CullSettings::default()).unwrap().analyzed, 6);
    assert_eq!(mark(&engine, "IMG_0001.jpg"), UserMark::default());
    drop(engine);
    let engine = Engine::open(config()).unwrap();
    assert_eq!(mark(&engine, "IMG_0001.jpg"), UserMark::default());
    assert_eq!(mark(&engine, "IMG_0002.jpg").flag, Flag::Reject);
}

#[test]
fn sidecars_speak_lightrooms_language_and_carry_its_flags() {
    use cull_engine::cull_types::{ColorLabel, FinalDecision, LabelLanguage};
    use cull_engine::settings::SettingsPatch;
    let tmp = tempfile::tempdir().unwrap();
    let shoot = tmp.path().join("Shoot");
    std::fs::create_dir_all(&shoot).unwrap();
    // Three RAW + JPEG pairs (the RAWs unreadable: their twins are analysed).
    for (i, img) in [scene(1, 600, 400), rings(600, 400), scene(50, 600, 400)].iter().enumerate() {
        std::fs::write(shoot.join(format!("IMG_030{i}.dng")), b"II*\0not a real raw").unwrap();
        save(img, &shoot.join(format!("IMG_030{i}.jpg")));
    }
    // The third already has Lightroom's sidecar: a custom label, rejected.
    let lightroom = "<x:xmpmeta xmlns:x=\"adobe:ns:meta/\">\n <rdf:RDF xmlns:rdf=\"http://www.w3.org/1999/02/22-rdf-syntax-ns#\">\n  <rdf:Description rdf:about=\"\"\n    xmlns:xmp=\"http://ns.adobe.com/xap/1.0/\"\n    xmlns:xmpDM=\"http://ns.adobe.com/xmp/1.0/DynamicMedia/\"\n   xmp:Label=\"Client pick\"\n   xmpDM:pick=\"-1\"\n   xmpDM:good=\"false\"/>\n </rdf:RDF>\n</x:xmpmeta>\n";
    std::fs::write(shoot.join("IMG_0302.xmp"), lightroom).unwrap();

    let engine = engine_in(tmp.path());
    engine.set_settings(SettingsPatch { language: Some("fr".into()), ..Default::default() }).unwrap();
    let project = engine.open_folder(&shoot, true).unwrap();
    engine.analyze_blocking(&project.id, CullSettings::default()).unwrap();
    let id = |name: &str| {
        engine.get_project(&project.id).unwrap().photos.into_iter().find(|p| p.file_name == name).unwrap().id
    };
    let flag = |name: &str, flag| {
        let patch = MarkPatch { flag: Some(flag), rating: None, label: None };
        engine.set_marks(&project.id, &[id(name)], patch).unwrap();
    };
    flag("IMG_0300.dng", Flag::Pick);
    flag("IMG_0301.dng", Flag::Reject);
    flag("IMG_0302.dng", Flag::Pick);
    let mut options: ExportOptions = serde_json::from_value(serde_json::json!({
        "xmp": { "enabled": true, "rating": { "selected": 3, "toReview": 0, "rejected": -1 },
                 "label": { "selected": "green", "toReview": "yellow", "rejected": "red" }, "keepUserMarks": true },
        "copySelected": { "enabled": false, "destination": null, "includeRaw": true, "includeJpeg": true,
                          "keepStructure": false },
        "moveRejected": { "enabled": false, "folderName": "_Rejected" },
        "fileList": false
    }))
    .unwrap();
    assert_eq!(options.xmp.label_language, None, "options saved by the first versions still load");
    let export = |options: &ExportOptions| {
        let report = engine.export_project(&project.id, options).unwrap();
        assert!(report.errors.is_empty(), "{:?}", report.errors);
        assert_eq!(report.xmp_written, 3);
    };
    let read = |name: &str| std::fs::read_to_string(shoot.join(name)).unwrap();

    // No language in the options: the app's, French.
    export(&options);
    let picked = read("IMG_0300.xmp");
    for part in
        ["xmp:Rating=\"3\"", "xmp:Label=\"Vert\"", "pelli:Label=\"green\"", "xmpDM:pick=\"1\"", "xmpDM:good=\"true\""]
    {
        assert!(picked.contains(part), "{part}: {picked}");
    }
    assert!(picked.contains("xmlns:xmpDM=\"http://ns.adobe.com/xmp/1.0/DynamicMedia/\""), "{picked}");
    let rejected = read("IMG_0301.xmp");
    for part in [
        "xmp:Rating=\"-1\"",
        "xmp:Label=\"Rouge\"",
        "xmpDM:pick=\"-1\"",
        "xmpDM:good=\"false\"",
        "pelli:Flag=\"reject\"",
    ] {
        assert!(rejected.contains(part), "{part}: {rejected}");
    }
    // The photographer's own flag in the app wins over Lightroom's; their
    // label from Lightroom stays.
    let third = read("IMG_0302.xmp");
    assert!(third.contains("xmp:Label=\"Client pick\"") && third.contains("xmpDM:pick=\"1\""), "{third}");
    assert_eq!(third.matches("xmlns:xmpDM").count(), 1, "{third}");

    // Another language: the app's names are replaced, the photographer's stay.
    options.xmp.label_language = Some(LabelLanguage::De);
    export(&options);
    assert!(read("IMG_0300.xmp").contains("xmp:Label=\"Grün\""));
    assert!(read("IMG_0301.xmp").contains("xmp:Label=\"Rot\""));
    assert!(read("IMG_0302.xmp").contains("xmp:Label=\"Client pick\""));

    // Unflagged in the app: the decision is the AI's again, and so is the flag.
    let unflag = MarkPatch { flag: Some(Flag::None), rating: None, label: None };
    engine.set_marks(&project.id, &[id("IMG_0300.dng")], unflag).unwrap();
    export(&options);
    let data = engine.get_project(&project.id).unwrap();
    let decision = data.photos.iter().find(|p| p.file_name == "IMG_0300.dng").unwrap().decision;
    let (pick, label) = match decision {
        FinalDecision::Selected => ("1", ColorLabel::Green),
        FinalDecision::ToReview => ("0", ColorLabel::Yellow),
        FinalDecision::Rejected => ("-1", ColorLabel::Red),
    };
    let after = read("IMG_0300.xmp");
    assert!(after.contains(&format!("xmpDM:pick=\"{pick}\"")), "{decision:?}: {after}");
    let name = label.name_in(LabelLanguage::De).unwrap();
    assert!(after.contains(&format!("xmp:Label=\"{name}\"")), "{after}");
    assert!(!after.contains("pelli:Flag"), "{after}");
}
