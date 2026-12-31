use serde::Serialize;
use ts_rs::TS;

#[derive(Debug, Serialize, TS)]
#[ts(export)]
pub struct LibraryIdentity {
    pub product: String,
    pub contract_version: u32,
}

pub fn library_identity() -> LibraryIdentity {
    LibraryIdentity {
        product: "cs-tactics".into(),
        contract_version: 1,
    }
}
pub mod legacy_review;
pub mod legacy_execution;
pub mod legacy_mapping;
pub mod ports;
pub mod media_cleanup;
pub mod library_settings;
pub mod image_import;
pub mod map_tools;

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, ts_rs::TS, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct AppError {
    pub code: String,
    pub message: String,
    pub path: Option<String>,
}
impl AppError {
    pub fn new(code: &str, message: &str) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
            path: None,
        }
    }
}
mod authoring;
pub(crate) mod tag_deletion;
mod evidence;
pub mod groups;
pub mod scene;
pub mod dto;
pub mod planning;
pub mod projections;
pub mod workspace_query;
pub mod preferences;
mod references;
pub mod service;

impl From<crate::domain::DomainError> for AppError {
    fn from(error: crate::domain::DomainError) -> Self {
        Self {
            code: error.code,
            message: error.message,
            path: error.path,
        }
    }
}

#[derive(Debug, serde::Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct RestoreLibraryInput {
    pub backup_path: String,
    pub parent_path: String,
    pub folder_name: String,
    pub open_after_restore: bool,
}

#[derive(Debug, serde::Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct RestoreLibraryResult {
    pub target_path: String,
    #[ts(type = "number")]
    pub revision: u64,
    pub launch_status: RestoreLaunchStatus,
    pub launch_error: Option<String>,
    pub warning: Option<String>,
}

#[derive(Debug, serde::Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum RestoreLaunchStatus {
    NotRequested,
    Requested,
    Failed,
}
