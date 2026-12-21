//! Command dispatcher: one entry point for every command of
//! `src/lib/contract.ts`, shared by the Tauri shell and the HTTP dev bridge.
//! Arguments are the camelCase JSON object the UI sends.

use crate::settings::SettingsPatch;
use crate::view::{ExportOptions, MarkPatch};
use crate::{Engine, EngineError, Result};
use cull_types::CullSettings;
use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::Arc;

/// What only the host can do (native dialogs, OS integration).
pub trait Host: Send + Sync {
    fn pick_folder(&self) -> Option<PathBuf>;
    fn reveal(&self, path: &Path) -> Result<()>;
    fn open_external(&self, url: &str) -> Result<()>;
    /// Opens a file in its default app (Preview for a photo, unless the user chose another).
    fn open_path(&self, _path: &Path) -> Result<()> {
        Err(EngineError::Failed { code: "unsupported".into(), message: "opening files is not supported here".into() })
    }
    /// `macos`, `windows`, `linux`, `web`.
    fn platform(&self) -> &'static str {
        crate::system::platform()
    }
    fn app_version(&self) -> String {
        env!("CARGO_PKG_VERSION").to_string()
    }
    /// Called with every folder whose files the UI may display (project
    /// roots), so the host can extend its file-serving scope.
    fn allow_directory(&self, _dir: &Path) {}
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Capabilities {
    faces: bool,
    eyes: bool,
    embeddings: bool,
    aesthetic: bool,
    text_search: bool,
    /// The Maximum pack is installed and its models load.
    maximum: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct AppInfo {
    version: String,
    platform: &'static str,
    arch: &'static str,
    accelerator: String,
    models_ready: bool,
    capabilities: Capabilities,
    cpu_threads: usize,
    /// Total memory of the computer (bytes), `null` when unknown.
    memory_bytes: Option<u64>,
    cpu_cores: usize,
}

fn arg<T: DeserializeOwned>(args: &Value, name: &str) -> Result<T> {
    let v = args.get(name).cloned().unwrap_or(Value::Null);
    serde_json::from_value(v)
        .map_err(|e| EngineError::Failed { code: "invalidArgument".into(), message: format!("{name}: {e}") })
}

fn ok<T: Serialize>(v: T) -> Result<Value> {
    Ok(serde_json::to_value(v)?)
}

/// Only web links (and e-mail) are opened in the browser.
fn check_external(url: &str) -> Result<()> {
    if url.starts_with("https://") || url.starts_with("http://") || url.starts_with("mailto:") {
        Ok(())
    } else {
        Err(EngineError::Failed { code: "invalidArgument".into(), message: "url scheme".into() })
    }
}

/// Run one command. Blocking: hosts call it from a worker thread.
pub fn dispatch(engine: &Arc<Engine>, host: &dyn Host, command: &str, args: &Value) -> Result<Value> {
    match command {
        "app_info" => {
            let (caps, _err) = engine.models_status();
            ok(AppInfo {
                version: host.app_version(),
                platform: host.platform(),
                arch: std::env::consts::ARCH,
                accelerator: engine.models().map(|m| m.accelerator()).unwrap_or_else(|| "CPU".into()),
                models_ready: caps.faces,
                capabilities: Capabilities {
                    faces: caps.faces,
                    eyes: caps.eyes,
                    embeddings: caps.embeddings,
                    aesthetic: caps.aesthetic,
                    text_search: caps.text_search,
                    maximum: engine.maximum_ready(),
                },
                cpu_threads: engine.worker_threads(),
                memory_bytes: crate::system::total_memory_bytes(),
                cpu_cores: crate::system::cpu_cores(),
            })
        }
        "get_settings" => ok(engine.get_settings()),
        "set_settings" => {
            let patch: SettingsPatch = arg(args, "patch")?;
            ok(engine.set_settings(patch)?)
        }
        "clear_cache" => {
            engine.clear_cache()?;
            ok(engine.get_settings())
        }

        "pick_folder" => ok(host.pick_folder().map(|p| p.to_string_lossy().into_owned())),
        "list_projects" => {
            let projects = engine.list_projects()?;
            for p in &projects {
                host.allow_directory(Path::new(&p.root_path));
            }
            ok(projects)
        }
        "open_folder" => {
            let path: String = arg(args, "path")?;
            let recursive: bool = arg::<Option<bool>>(args, "recursive")?.unwrap_or(true);
            let summary = engine.open_folder(Path::new(&path), recursive)?;
            host.allow_directory(Path::new(&summary.root_path));
            ok(summary)
        }
        "delete_rejected" => {
            ok(engine.delete_rejected(&arg::<String>(args, "projectId")?, &arg::<Vec<String>>(args, "photoIds")?)?)
        }
        "convert_candidates" => ok(engine.convert_candidates(&arg::<String>(args, "projectId")?)?),
        "convert_to_jpeg" => ok(engine.convert_to_jpeg(
            &arg::<String>(args, "projectId")?,
            &arg::<Vec<String>>(args, "photoIds")?,
            arg(args, "options")?,
        )?),
        "shrink_candidates" => ok(engine.shrink_candidates(&arg::<String>(args, "projectId")?)?),
        "shrink_preview" => ok(engine.shrink_preview(
            &arg::<String>(args, "projectId")?,
            &arg::<String>(args, "photoId")?,
            arg(args, "options")?,
        )?),
        "shrink_photos" => ok(engine.shrink_photos(
            &arg::<String>(args, "projectId")?,
            &arg::<Vec<String>>(args, "photoIds")?,
            arg(args, "options")?,
        )?),
        "cancel_transcode" => {
            engine.cancel_transcode(&arg::<String>(args, "projectId")?);
            ok(())
        }
        "rescan_project" => {
            engine.rescan_project(&arg::<String>(args, "projectId")?, arg::<Option<CullSettings>>(args, "settings")?)?;
            ok(())
        }
        "remove_project" => {
            engine.remove_project(&arg::<String>(args, "projectId")?)?;
            Ok(Value::Null)
        }
        "get_project" => {
            let data = engine.get_project(&arg::<String>(args, "projectId")?)?;
            host.allow_directory(Path::new(&data.project.root_path));
            ok(data)
        }

        "start_analysis" => {
            let project_id: String = arg(args, "projectId")?;
            let settings = match arg::<Option<CullSettings>>(args, "settings")? {
                Some(s) => s,
                None => engine.settings.read().cull.clone(),
            };
            engine.start_analysis(&project_id, settings)?;
            Ok(Value::Null)
        }
        "cancel_analysis" => {
            engine.cancel_analysis(&arg::<String>(args, "projectId")?);
            Ok(Value::Null)
        }
        "recompute" => {
            let settings: CullSettings = arg(args, "settings")?;
            ok(engine.recompute(&arg::<String>(args, "projectId")?, settings)?)
        }
        "set_marks" => {
            let ids: Vec<String> = arg(args, "photoIds")?;
            let patch: MarkPatch = arg(args, "patch")?;
            ok(engine.set_marks(&arg::<String>(args, "projectId")?, &ids, patch)?)
        }
        "large_preview" => {
            ok(engine.large_preview(&arg::<String>(args, "projectId")?, &arg::<String>(args, "photoId")?)?)
        }
        "search" => ok(engine.search(&arg::<String>(args, "projectId")?, &arg::<String>(args, "query")?)?),
        "stats_overview" => ok(engine.stats_overview()?),

        "export_project" => {
            let options: ExportOptions = arg(args, "options")?;
            if let Some(dest) = &options.copy_selected.destination {
                host.allow_directory(Path::new(dest));
            }
            ok(engine.export_project(&arg::<String>(args, "projectId")?, &options)?)
        }
        "open_photo" => {
            let path = engine.photo_path(&arg::<String>(args, "projectId")?, &arg::<String>(args, "photoId")?)?;
            host.open_path(&path)?;
            Ok(Value::Null)
        }
        "reveal_photo" => {
            let path = engine.photo_path(&arg::<String>(args, "projectId")?, &arg::<String>(args, "photoId")?)?;
            host.reveal(&path)?;
            Ok(Value::Null)
        }
        "reveal_in_folder" => {
            host.reveal(Path::new(&arg::<String>(args, "path")?))?;
            Ok(Value::Null)
        }
        "open_external" => {
            let url: String = arg(args, "url")?;
            check_external(&url)?;
            host.open_external(&url)?;
            Ok(Value::Null)
        }
        other => Err(EngineError::Failed { code: "unknownCommand".into(), message: other.to_string() }),
    }
}

/// `{ "code", "message" }` error payload of the contract.
pub fn error_json(e: &EngineError) -> Value {
    json!({ "code": e.code(), "message": e.to_string() })
}
