use crate::domain::model::{GameMap, Tag};
use serde::Serialize;
use std::collections::BTreeMap;
use ts_rs::TS;

#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SettingsCatalog {
    #[ts(type = "number")]
    pub revision: u64,
    pub maps: Vec<GameMap>,
    pub tags: Vec<Tag>,
    #[ts(type = "Record<string, number>")]
    pub point_counts: BTreeMap<String, u32>,
    #[ts(type = "Record<string, number>")]
    pub framed_point_counts: BTreeMap<String, u32>,
    #[ts(type = "Record<string, number>")]
    pub tag_usage: BTreeMap<String, u32>,
}

#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SettingsPoint {
    pub id: String,
    pub name: String,
    pub count: u32,
    pub has_coord: bool,
}
