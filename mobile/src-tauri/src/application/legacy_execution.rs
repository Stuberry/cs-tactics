use serde::{Deserialize,Serialize};
use ts_rs::TS;
#[derive(Deserialize,TS)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
#[ts(export)]
pub struct ExecuteLegacyInput { pub token:String, pub target_path:String, pub source_writers_stopped:bool }
#[derive(Debug,Serialize,TS)]
#[serde(rename_all="camelCase")]
#[ts(export)]
pub struct ExecuteLegacyResult {pub target_path:String,pub maps:usize,pub tags:usize,pub points:usize,pub lineups:usize,pub groups:usize,pub files:usize}
#[derive(Deserialize,TS)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
#[ts(export)]
pub struct SourceRecordsInput { pub offset:usize }
#[derive(Debug,Serialize,TS)]
#[serde(rename_all="camelCase")]
#[ts(export)]
pub struct SourceRecord {pub record_index:usize,pub path:String,pub presence:String,pub status:String,pub raw_preview:Option<String>,pub raw_truncated:bool,pub raw_bytes:usize}
#[derive(Debug,Serialize,TS)]
#[serde(rename_all="camelCase")]
#[ts(export)]
pub struct SourceRecordsResult {pub total:usize,pub offset:usize,pub records:Vec<SourceRecord>}

#[derive(Deserialize,TS)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
#[ts(export)]
pub struct SourceRecordValueInput {pub record_index:usize,pub byte_offset:usize}
#[derive(Debug,Serialize,TS)]
#[serde(rename_all="camelCase")]
#[ts(export)]
pub struct SourceRecordValueResult {pub presence:String,pub chunk:Option<String>,pub total_bytes:usize,pub next_offset:Option<usize>}
