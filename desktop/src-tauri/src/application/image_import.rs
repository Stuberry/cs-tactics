use crate::{application::AppError, domain::model::MediaRef};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Debug, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct PathImageInput { pub client_id: String, pub path: String }
#[derive(Debug, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct PathImageBatch { pub items: Vec<PathImageInput> }
#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ImageImportResult { pub client_id: String, pub media: Option<MediaRef>, pub error: Option<AppError> }
