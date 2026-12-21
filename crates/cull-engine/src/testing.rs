//! Test helpers: an engine in a temporary folder, a recorder of events.

use crate::{Engine, EngineConfig, EventSink};
use parking_lot::Mutex;
use serde_json::Value;
use std::path::Path;
use std::sync::Arc;

/// An engine without models in `dir`.
pub(crate) fn test_engine(dir: &Path, events: Arc<dyn EventSink>) -> Arc<Engine> {
    Engine::open(EngineConfig {
        data_dir: dir.join("data"),
        cache_dir: dir.join("cache"),
        models_dir: dir.join("no-models"),
        pack_dir: None,
        url_mapper: Arc::new(|p: &Path| p.display().to_string()),
        events,
    })
    .unwrap()
}

/// Every event emitted.
#[derive(Default)]
pub(crate) struct Recorder(Mutex<Vec<(String, Value)>>);

impl Recorder {
    /// Payloads of the `name` events.
    pub(crate) fn named(&self, name: &str) -> Vec<Value> {
        self.0.lock().iter().filter(|(n, _)| n == name).map(|(_, v)| v.clone()).collect()
    }
}

impl EventSink for Recorder {
    fn emit(&self, event: &str, payload: Value) {
        self.0.lock().push((event.to_string(), payload));
    }
}
