use crate::domain::model::MediaRef;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CleanupPreview {
    pub token: String,
    #[ts(type = "number")]
    pub revision: u64,
    pub candidates: Vec<MediaRef>,
}
#[derive(Debug, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct CleanupInput {
    pub token: String,
    pub hashes: Vec<String>,
}
#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CleanupResult {
    pub deleted: Vec<String>,
    pub failed: Vec<CleanupFailure>,
}
#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CleanupFailure {
    pub hash: String,
    pub error: crate::application::AppError,
}

#[derive(Debug, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct CopyV1LibraryInput {
    pub source_path: String,
    pub target_path: String,
    pub source_writers_stopped: bool,
    pub preview_token: String,
}
#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CopyV1LibraryResult {
    pub target_path: String,
    #[ts(type = "number")]
    pub revision: u64,
    pub file_count: usize,
}

#[derive(Debug, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct PreviewCopyV1Input { pub source_path: String, pub source_writers_stopped: bool }
#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PreviewCopyV1Result {
    pub token: String,
    #[ts(type = "number")]
    pub revision: u64,
    pub file_count: usize,
    #[ts(type = "number")]
    pub total_bytes: u64,
    pub has_legacy_extras: bool,
    pub excluded_paths: Vec<String>,
}

#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Capability { pub available: bool, pub reason: Option<String> }
#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct LibraryInfo {
    pub path: String,
    pub version: u8,
    pub cleanup: Capability,
    pub complete_backup: Capability,
}
#[derive(Debug, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct OpenLibraryInput { pub path: String, #[serde(default)] pub remember: bool }
#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OpenLibraryResult { pub target_path: String, pub launch_status: crate::application::RestoreLaunchStatus, pub launch_error: Option<String> }
