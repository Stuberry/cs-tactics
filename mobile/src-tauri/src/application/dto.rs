use crate::domain::model::*;
use serde::{Deserialize, Deserializer, Serialize};
use ts_rs::TS;

fn present<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    T::deserialize(deserializer).map(Some)
}
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub enum FieldOp<T> {
    Set { value: T },
    Clear {},
}
#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct RecipePatch {
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    #[ts(optional)]
    pub title: Option<FieldOp<String>>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    #[ts(optional)]
    pub kind: Option<FieldOp<Kind>>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    #[ts(optional)]
    pub side: Option<FieldOp<Side>>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    #[ts(optional)]
    pub technique: Option<FieldOp<Vec<String>>>,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub effects: Option<FieldOp<Vec<String>>>,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub technique_detail: Option<FieldOp<String>>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    #[ts(optional)]
    pub aim: Option<FieldOp<Aim>>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    #[ts(optional)]
    pub effect: Option<FieldOp<String>>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    #[ts(optional)]
    pub text: Option<FieldOp<String>>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    #[ts(optional)]
    pub notes: Option<FieldOp<String>>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    #[ts(optional)]
    pub source: Option<FieldOp<String>>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    #[ts(optional)]
    pub video: Option<FieldOp<VideoRef>>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    #[ts(optional)]
    pub attachments: Option<FieldOp<Vec<Attachment>>>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    #[ts(optional)]
    pub tags: Option<FieldOp<Vec<String>>>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    #[ts(optional)]
    pub status: Option<FieldOp<Status>>,
}
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(tag = "mode", rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub enum PositionIntent {
    Complete { coordinate: Coordinate },
    Incomplete { coordinate: IncompleteCoordinate },
    Clear {},
}
#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct LocationPatch {
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub position: Option<PositionIntent>,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub suggested_technique_tag_ids: Option<FieldOp<Vec<String>>>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    #[ts(optional)]
    pub name: Option<FieldOp<String>>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    #[ts(optional)]
    pub coordinate: Option<FieldOp<Coordinate>>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    #[ts(optional)]
    pub note: Option<FieldOp<String>>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    #[ts(optional)]
    pub effect: Option<FieldOp<String>>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    #[ts(optional)]
    pub attachments: Option<FieldOp<Vec<Attachment>>>,
}
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct NewLocation {
    pub id: String,
    pub name: String,
    pub coordinate: Option<Coordinate>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub incomplete_coordinate: Option<IncompleteCoordinate>,
    pub note: Option<String>,
    pub effect: Option<String>,
    pub attachments: Vec<Attachment>,
}
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(
    tag = "mode",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
#[ts(export)]
pub enum LocationIntent {
    Keep {},
    Clear {},
    Rebind {
        location_id: String,
    },
    Create {
        location: NewLocation,
    },
    EditShared {
        location_id: String,
        patch: LocationPatch,
    },
    MakeIndependent {
        location_id: String,
        new_location_id: String,
        patch: LocationPatch,
    },
}
#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct LocationIntents {
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    #[ts(optional)]
    pub stand: Option<LocationIntent>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    #[ts(optional)]
    pub land: Option<LocationIntent>,
}
// Standalone location commands require all envelope fields, including an explicit null coordinate.
fn required_option<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(deserializer)
}
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct CreateLocationInput {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub incomplete_coordinate: Option<IncompleteCoordinate>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub suggested_technique_tag_ids: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub attachments: Option<Vec<Attachment>>,
    #[ts(type = "number")]
    pub expected_revision: u64,
    pub id: String,
    pub map_id: String,
    pub name: String,
    #[serde(deserialize_with = "required_option")]
    pub coordinate: Option<Coordinate>,
    pub created_at: f64,
}
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct EditLocationInput {
    #[ts(type = "number")]
    pub expected_revision: u64,
    pub location_id: String,
    pub patch: LocationPatch,
    pub updated_at: f64,
}
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct EditLocationPreview {
    #[ts(type = "number")]
    pub base_revision: u64,
    pub affected_recipe_ids: Vec<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct DeleteLocationUnreferencedInput {
    #[ts(type = "number")]
    pub expected_revision: u64,
    pub location_id: String,
}
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct CreateMapInput {
    #[ts(type = "number")]
    pub expected_revision: u64,
    pub map: GameMap,
}
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct CreateRecipesInput {
    #[ts(type = "number")]
    pub expected_revision: u64,
    pub locations: Vec<Location>,
    pub recipes: Vec<Recipe>,
}
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(
    tag = "mode",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
#[ts(export)]
pub enum CreateLocationChoice {
    None {},
    Existing {
        location_id: String,
    },
    New {
        id: String,
        name: String,
        coordinate: Option<Coordinate>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        incomplete_coordinate: Option<IncompleteCoordinate>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        attachments: Option<Vec<Attachment>>,
    },
}
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct CreateRecipeInput {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub aim: Option<Aim>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub source: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub video: Option<VideoRef>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub effects: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub technique_detail: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub effect: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub tags: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub attachments: Option<Vec<Attachment>>,
    #[ts(type = "number")]
    pub expected_revision: u64,
    pub id: String,
    pub map_id: String,
    pub title: String,
    pub kind: Kind,
    pub side: Side,
    pub text: Option<String>,
    pub notes: Option<String>,
    pub status: Status,
    pub stand: CreateLocationChoice,
    pub land: CreateLocationChoice,
    pub created_at: f64,
}
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct LocationIdMapping {
    pub source_location_id: String,
    pub new_location_id: String,
}
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(
    tag = "mode",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
#[ts(export)]
pub enum CloneLocations {
    Shared {},
    Independent { mapping: Vec<LocationIdMapping> },
}
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct CloneRecipeInput {
    #[ts(type = "number")]
    pub expected_revision: u64,
    pub source_recipe_id: String,
    pub new_recipe_id: String,
    pub title: String,
    pub locations: CloneLocations,
    pub created_at: f64,
}
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct EditRecipeInput {
    #[ts(type = "number")]
    pub expected_revision: u64,
    pub recipe_id: String,
    pub patch: RecipePatch,
    pub locations: LocationIntents,
    pub updated_at: f64,
}
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct EditRecipePreview {
    #[ts(type = "number")]
    pub base_revision: u64,
    pub affected_recipe_ids: Vec<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct DeleteRecipeInput {
    #[ts(type = "number")]
    pub expected_revision: u64,
    pub recipe_id: String,
    pub group_membership: String,
    pub updated_at: f64,
}
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct MutationResult {
    #[ts(type = "number")]
    pub revision: u64,
    pub affected_recipe_ids: Vec<String>,
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn patch_distinguishes_missing_clear_and_rejects_null_or_unknown() {
        let missing: RecipePatch = serde_json::from_str("{}").unwrap();
        assert!(missing.notes.is_none());
        let clear: RecipePatch = serde_json::from_str(r#"{"notes":{"op":"clear"}}"#).unwrap();
        assert!(matches!(clear.notes, Some(FieldOp::Clear {})));
        assert!(serde_json::from_str::<RecipePatch>(r#"{"notes":null}"#).is_err());
        assert!(serde_json::from_str::<RecipePatch>(
            r#"{"notes":{"op":"set","value":"x","unexpected":1}}"#
        )
        .is_err());
        assert!(serde_json::from_str::<RecipePatch>(r#"{"unexpected":1}"#).is_err());
    }
    #[test]
    fn empty_variants_reject_unknown_fields_and_preserve_wire_shape() {
        use serde_json::json;

        for (wire, expected) in [
            (json!({"mode":"keep"}), LocationIntent::Keep {}),
            (json!({"mode":"clear"}), LocationIntent::Clear {}),
        ] {
            let decoded: LocationIntent = serde_json::from_value(wire.clone()).unwrap();
            assert_eq!(serde_json::to_value(decoded).unwrap(), wire);
            assert_eq!(serde_json::to_value(expected).unwrap(), wire);
        }
        assert!(serde_json::from_value::<LocationIntent>(json!({"mode":"keep","unexpected":true})).is_err());
        assert!(serde_json::from_value::<LocationIntent>(json!({"mode":"clear","unexpected":true})).is_err());

        let wire = json!({"op":"clear"});
        let decoded: FieldOp<String> = serde_json::from_value(wire.clone()).unwrap();
        assert!(matches!(decoded, FieldOp::Clear {}));
        assert_eq!(serde_json::to_value(FieldOp::<String>::Clear {}).unwrap(), wire);
        assert!(serde_json::from_value::<FieldOp<String>>(json!({"op":"clear","value":"unexpected"})).is_err());
    }
    #[test]
    fn javascript_revision_is_a_json_number() {
        let value = serde_json::to_value(CreateMapInput {
            expected_revision: 7,
            map: GameMap {
                id: "m".into(),
                name: "M".into(),
                reference_id: "r".into(),
                background: None, reference_width: None, reference_height: None,
            },
        })
        .unwrap();
        assert_eq!(value["expectedRevision"], 7);
        assert!(value["expectedRevision"].is_number());
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct CreateGroupInput {
    #[ts(type = "number")]
    pub expected_revision: u64,
    pub id: String, pub map_id: String, pub kind: GroupKind, pub name: String,
    pub side: Side, pub brief: Option<String>, pub members: Vec<GroupMember>, pub created_at: f64,
}
#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct GroupPatch {
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub name: Option<FieldOp<String>>,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub kind: Option<FieldOp<GroupKind>>,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub side: Option<FieldOp<Side>>,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub brief: Option<FieldOp<String>>,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub members: Option<FieldOp<Vec<GroupMember>>>,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub tags: Option<FieldOp<Vec<String>>>,
}
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct EditGroupInput {
    #[ts(type = "number")]
    pub expected_revision: u64,
    pub group_id: String, pub patch: GroupPatch, pub updated_at: f64,
}
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct DeleteGroupInput {
    #[ts(type = "number")]
    pub expected_revision: u64,
    pub group_id: String,
    pub parent_membership: ParentMembership,
    pub updated_at: f64,
}
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum ParentMembership { Reject, Remove }
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct GroupSelection { pub path: Vec<u32>, pub member_index: u32 }
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct GroupViewInput {
    #[ts(type = "number")]
    pub expected_revision: u64,
    pub group_id: String,
    pub selections: Vec<GroupSelection>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct CreateTechniqueTagInput {
    #[ts(type = "number")]
    pub expected_revision: u64,
    pub id: String,
    pub name: String,
}
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct RenameTechniqueTagInput {
    #[ts(type = "number")]
    pub expected_revision: u64,
    pub id: String,
    pub name: String,
}

/// Explicit classification of a replacement image's relationship to the reference system.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum BackgroundRelation { Unchanged, SameReference, NewReference }

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct EditMapInput {
    #[ts(type = "number")]
    pub expected_revision: u64,
    pub map: GameMap,
    pub background_relation: BackgroundRelation,
    pub confirm_reference_change: bool,
}
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EditMapPreview {
    #[ts(type = "number")]
    pub base_revision: u64,
    pub reference_change: bool,
    pub affected_location_ids: Vec<String>,
    pub affected_aim_recipe_ids: Vec<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct CreateTagInput {
    #[ts(type = "number")]
    pub expected_revision: u64,
    pub tag: Tag,
}
#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct TagPatch {
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub name: Option<FieldOp<String>>,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub color: Option<FieldOp<Option<String>>>,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub order: Option<FieldOp<Option<f64>>>,
}
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct EditTagInput {
    #[ts(type = "number")]
    pub expected_revision: u64,
    pub tag_id: String,
    pub patch: TagPatch,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct DeleteTagInput {
    #[ts(type = "number")]
    pub expected_revision: u64,
    pub tag_id: String,
    pub references: TagReferencePolicy,
    pub updated_at: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub expected_map_notes: Option<Vec<MapNoteTagReference>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum TagReferencePolicy { Reject, Remove }

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct PreviewDeleteTagInput {
    #[ts(type = "number")]
    pub expected_revision: u64,
    pub tag_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct DeleteTagPreview {
    #[ts(type = "number")]
    pub base_revision: u64,
    pub tag_id: String,
    pub affected_recipe_ids: Vec<String>,
    pub affected_group_ids: Vec<String>,
    pub affected_location_ids: Vec<String>,
    pub affected_map_notes: Vec<MapNoteTagReference>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct MapNoteTagReference {
    pub map_id: String,
    pub note_id: String,
}
