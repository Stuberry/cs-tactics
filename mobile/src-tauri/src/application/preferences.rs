use serde::{Deserialize, Serialize};
use ts_rs::TS;
use crate::domain::model::{Kind, Side, Status};
use super::AppError;

fn present<'de, D, T>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where D: serde::Deserializer<'de>, T: Deserialize<'de> { Option::<T>::deserialize(deserializer).map(Some) }

#[derive(Debug, Clone, Serialize, Deserialize, TS, PartialEq, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct SavedFilter {
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")] #[ts(optional, type = "string | null")] pub map_id: Option<Option<String>>,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")] #[ts(optional, type = "Array<import(\"./Kind\").Kind> | null")] pub kinds: Option<Option<Vec<Kind>>>,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")] #[ts(optional, type = "Array<import(\"./Side\").Side> | null")] pub sides: Option<Option<Vec<Side>>>,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")] #[ts(optional, type = "Array<string> | null")] pub tag_ids: Option<Option<Vec<String>>>,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")] #[ts(optional, type = "string | null")] pub group_id: Option<Option<String>>,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")] #[ts(optional, type = "Array<import(\"./Status\").Status> | null")] pub statuses: Option<Option<Vec<Status>>>,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")] #[ts(optional, type = "string | null")] pub q: Option<Option<String>>,
}
#[derive(Debug, Clone, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct SavedView { pub id: String, pub name: String, pub filter: SavedFilter }
#[derive(Debug, Clone, Serialize, Deserialize, TS, PartialEq, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct LibraryPreferences {
    pub active_map_id: Option<String>, pub collapsed: Vec<String>, pub maps_collapsed: bool, pub saved_views: Vec<SavedView>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub image_import_mode: Option<ImageImportMode>,
}
#[derive(Debug, Clone, Copy, Serialize, Deserialize, TS, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum ImageImportMode { #[default] Webp, Original }
#[derive(Debug, Clone, Serialize, Deserialize, TS, PartialEq, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct VersionedPreferences { #[ts(type = "number")] pub revision: u64, pub preferences: LibraryPreferences }
#[derive(Debug, Clone, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct SavePreferencesInput { #[ts(type = "number")] pub expected_revision: u64, pub preferences: LibraryPreferences }

pub fn validate(p: &LibraryPreferences) -> Result<(), AppError> {
    let mut ids = std::collections::HashSet::new();
    for view in &p.saved_views {
        if view.id.trim().is_empty() || view.name.trim().is_empty() || !ids.insert(&view.id) {
            return Err(AppError::new("INVALID_INPUT", "Saved views require unique IDs and nonempty names"));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn saved_filter_round_trips_absent_null_and_order() {
        let source = r#"{"mapId":null,"tagIds":["b","a"],"q":""}"#;
        let parsed: SavedFilter = serde_json::from_str(source).unwrap();
        assert_eq!(parsed.map_id, Some(None));
        assert_eq!(parsed.group_id, None);
        assert_eq!(serde_json::to_value(parsed).unwrap(), serde_json::from_str::<serde_json::Value>(source).unwrap());
    }
    #[test]
    fn duplicate_saved_view_ids_are_rejected() {
        let view = SavedView { id: "v".into(), name: "View".into(), filter: SavedFilter::default() };
        let p = LibraryPreferences { saved_views: vec![view.clone(), view], ..Default::default() };
        assert!(validate(&p).is_err());
    }
}
