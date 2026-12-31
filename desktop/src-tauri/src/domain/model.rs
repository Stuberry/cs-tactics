use serde::{Deserialize, Deserializer, Serialize};

// Preserve a missing property separately from an explicit JSON null.
fn present_nullable<'de, D, T>(d: D) -> Result<Option<Option<T>>, D::Error>
where D: Deserializer<'de>, T: Deserialize<'de> {
    Option::<T>::deserialize(d).map(Some)
}
use ts_rs::TS;

#[derive(Debug, Clone, Serialize, Deserialize, TS, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum Kind {
    Smoke,
    Flash,
    Molotov,
    He,
    Decoy,
    Other,
}
#[derive(Debug, Clone, Serialize, Deserialize, TS, PartialEq, Eq)]
#[ts(export)]
pub enum Side {
    T,
    CT,
    #[serde(rename = "both")]
    Both,
}
#[derive(Debug, Clone, Serialize, Deserialize, TS, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum Status {
    New,
    Learning,
    Mastered,
}
#[derive(Debug, Clone, Serialize, Deserialize, TS, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum GroupKind {
    Variant,
    Combo,
}
#[derive(Debug, Clone, Serialize, Deserialize, TS, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum TagDimension {
    Nature,
    Area,
    Technique,
    Custom,
}
#[derive(Debug, Clone, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct Coordinate {
    pub x: f64,
    pub y: f64,
}
#[derive(Debug, Clone, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct MediaRef {
    pub hash: String,
    pub ext: String,
    #[ts(type = "number")]
    pub w: u64,
    #[ts(type = "number")]
    pub h: u64,
    #[ts(type = "number")]
    pub bytes: u64,
}
#[derive(Debug, Clone, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct Attachment {
    pub media: MediaRef,
    pub purpose: String,
    pub label: Option<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct VideoRef {
    pub kind: String,
    pub url: Option<String>,
    pub file: Option<String>,
    pub start: Option<f64>,
    pub end: Option<f64>,
    pub title: Option<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct GameMap {
    pub id: String,
    pub name: String,
    pub reference_id: String,
    pub background: Option<MediaRef>,
    #[serde(default, deserialize_with = "present_nullable", skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number | null")]
    pub reference_width: Option<Option<f64>>,
    #[serde(default, deserialize_with = "present_nullable", skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number | null")]
    pub reference_height: Option<Option<f64>>,
}
#[derive(Debug, Clone, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct Location {
    pub id: String,
    pub map_id: String,
    pub name: String,
    pub coordinate: Option<Coordinate>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub incomplete_coordinate: Option<IncompleteCoordinate>,
    pub note: Option<String>,
    pub effect: Option<String>,
    pub attachments: Vec<Attachment>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub suggested_technique_tag_ids: Option<Vec<String>>,
    pub created_at: f64,
    pub updated_at: f64,
}
#[derive(Debug, Clone, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct Aim {
    #[serde(default, deserialize_with = "present_nullable", skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "string | null")]
    pub text: Option<Option<String>>,
    pub coordinate: Option<Coordinate>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub incomplete_coordinate: Option<IncompleteCoordinate>,
    #[serde(default, deserialize_with = "present_nullable", skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "string | null")]
    pub note: Option<Option<String>>,
    #[serde(default, deserialize_with = "present_nullable", skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "string | null")]
    pub effect: Option<Option<String>>,
    #[serde(default, deserialize_with = "present_nullable", skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub image: Option<Option<MediaRef>>,
    #[serde(default, deserialize_with = "present_nullable", skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "string | null")]
    pub pid: Option<Option<String>>,
}
/// Incomplete axes retain missing/null values. Complete coordinates use `coordinate`, never both.
#[derive(Debug, Clone, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct IncompleteCoordinate {
    #[serde(default, deserialize_with = "present_nullable", skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number | null")]
    pub x: Option<Option<f64>>,
    #[serde(default, deserialize_with = "present_nullable", skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number | null")]
    pub y: Option<Option<f64>>,
}
#[derive(Debug, Clone, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct Recipe {
    pub id: String,
    pub map_id: String,
    pub title: String,
    pub kind: Kind,
    pub side: Side,
    pub stand_location_id: Option<String>,
    pub land_location_id: Option<String>,
    pub technique: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub technique_detail: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub effects: Option<Vec<String>>,
    pub aim: Option<Aim>,
    pub effect: Option<String>,
    pub text: Option<String>,
    pub notes: Option<String>,
    pub source: Option<String>,
    pub video: Option<VideoRef>,
    pub attachments: Vec<Attachment>,
    pub tags: Vec<String>,
    pub status: Status,
    pub created_at: f64,
    pub updated_at: f64,
}
#[derive(Debug, Clone, Serialize, Deserialize, TS, PartialEq)]
#[serde(tag = "type", rename_all = "lowercase", deny_unknown_fields)]
#[ts(export)]
pub enum GroupTarget {
    Recipe { id: String },
    Group { id: String },
}
#[derive(Debug, Clone, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct GroupMember {
    pub target: GroupTarget,
    pub order: f64,
    pub label: Option<String>,
    pub note: Option<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct Group {
    pub id: String,
    pub map_id: String,
    pub kind: GroupKind,
    pub name: String,
    pub side: Side,
    pub brief: Option<String>,
    pub members: Vec<GroupMember>,
    pub tags: Vec<String>,
    pub created_at: f64,
    pub updated_at: f64,
}
#[derive(Debug, Clone, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct Tag {
    pub id: String,
    pub name: String,
    pub dimension: TagDimension,
    #[serde(default, deserialize_with = "present_nullable", skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "string | null")]
    pub color: Option<Option<String>>,
    #[serde(default, deserialize_with = "present_nullable", skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number | null")]
    pub order: Option<Option<f64>>,
}
#[derive(Debug, Clone, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct Snapshot {
    pub schema_version: u32,
    pub maps: Vec<GameMap>,
    pub tags: Vec<Tag>,
    pub locations: Vec<Location>,
    pub recipes: Vec<Recipe>,
    pub groups: Vec<Group>,
}
impl Default for Snapshot {
    fn default() -> Self {
        Self {
            schema_version: 1,
            maps: vec![],
            tags: vec![],
            locations: vec![],
            recipes: vec![],
            groups: vec![],
        }
    }
}

#[cfg(test)]
mod aim_presence_tests {
    use super::*;
    #[test]
    fn aim_missing_null_and_partial_axes_round_trip() {
        let wire = serde_json::json!({"text": null, "coordinate": null, "incompleteCoordinate": {"x": 0.25, "y": null}, "note": null});
        let aim: Aim = serde_json::from_value(wire.clone()).unwrap();
        assert_eq!(aim.text, Some(None));
        assert_eq!(aim.effect, None);
        assert_eq!(serde_json::to_value(aim).unwrap(), wire);
        let missing: Aim = serde_json::from_value(serde_json::json!({"coordinate": null})).unwrap();
        assert!(serde_json::to_value(missing).unwrap().get("text").is_none());
    }
}
