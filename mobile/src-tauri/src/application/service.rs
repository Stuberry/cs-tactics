use super::{
    dto::*,
    ports::Repository,
    projections::{self, LibraryState},
    AppError,
};
use crate::domain::{model::*, rules::validate_snapshot};
const MAX_REVISION: u64 = 9_007_199_254_740_991;
fn err(code: &str, msg: &str) -> AppError {
    AppError::new(code, msg)
}
pub struct CoreService<R: Repository> {
    repository: R,
}
impl<R: Repository> CoreService<R> {
    pub fn new(repository: R) -> Self {
        Self { repository }
    }
    pub fn library_state(
        &self,
        map_id: Option<String>,
        selected_recipe_id: Option<String>,
    ) -> Result<LibraryState, AppError> {
        let state = self.repository.load_validated()?;
        if state.revision > MAX_REVISION {
            return Err(err("INVALID_INPUT", "Revision exceeds safe range"));
        }
        projections::library_state(&state.snapshot, state.revision, map_id, selected_recipe_id)
    }
    pub fn library_preferences(&self) -> Result<super::preferences::VersionedPreferences, AppError> { self.repository.load_preferences() }
    pub fn save_library_preferences(&self, input: super::preferences::SavePreferencesInput) -> Result<super::preferences::VersionedPreferences, AppError> { self.repository.save_preferences(input) }
    pub fn query_workspace(&self, filter: super::workspace_query::WorkspaceFilter) -> Result<super::workspace_query::WorkspaceQueryResult, AppError> {
        let state = self.repository.load_validated()?;
        if state.revision > MAX_REVISION { return Err(err("INVALID_INPUT", "Revision exceeds safe range")); }
        super::workspace_query::query(&state.snapshot, state.revision, &filter)
    }
    fn change(
        &self,
        expected: u64,
        action: impl FnOnce(&mut Snapshot) -> Result<Vec<String>, AppError>,
    ) -> Result<MutationResult, AppError> {
        self.change_with_commit(expected, action, |snapshot| self.repository.commit(expected, snapshot))
    }
    fn change_with_commit(
        &self,
        expected: u64,
        action: impl FnOnce(&mut Snapshot) -> Result<Vec<String>, AppError>,
        commit: impl FnOnce(&Snapshot) -> Result<super::ports::VersionedSnapshot, AppError>,
    ) -> Result<MutationResult, AppError> {
        if expected >= MAX_REVISION {
            return Err(err("INVALID_INPUT", "Invalid revision"));
        }
        let loaded = self.repository.load_validated()?;
        if loaded.revision != expected {
            return Err(err("CONFLICT", "Revision changed"));
        }
        let mut snapshot = loaded.snapshot.clone();
        let affected = action(&mut snapshot)?;
        validate_snapshot(&snapshot)?;
        let committed = commit(&snapshot)?;
        Ok(MutationResult {
            revision: committed.revision,
            affected_recipe_ids: affected,
        })
    }
    pub fn create_technique_tag(&self, input: CreateTechniqueTagInput) -> Result<MutationResult, AppError> {
        self.change(input.expected_revision, |s| {
            if input.name.trim().is_empty() { return Err(err("INVALID_INPUT", "Tag name is required")); }
            s.tags.push(Tag { id: input.id, name: input.name, dimension: TagDimension::Technique, color: None, order: None });
            Ok(vec![])
        })
    }
    pub fn rename_technique_tag(&self, input: RenameTechniqueTagInput) -> Result<MutationResult, AppError> {
        self.change(input.expected_revision, |s| {
            if input.name.trim().is_empty() { return Err(err("INVALID_INPUT", "Tag name is required")); }
            let tag = s.tags.iter_mut().find(|t| t.id == input.id && t.dimension == TagDimension::Technique)
                .ok_or_else(|| err("NOT_FOUND", "Technique tag not found"))?;
            tag.name = input.name;
            Ok(vec![])
        })
    }
    pub fn create_tag(&self, input: CreateTagInput) -> Result<MutationResult, AppError> {
        self.change(input.expected_revision, |s| {
            if input.tag.name.trim().is_empty() { return Err(err("INVALID_INPUT", "Tag name is required")); }
            s.tags.push(input.tag);
            Ok(vec![])
        })
    }
    pub fn edit_tag(&self, input: EditTagInput) -> Result<MutationResult, AppError> {
        self.change(input.expected_revision, |s| {
            let tag = s.tags.iter_mut().find(|tag| tag.id == input.tag_id).ok_or_else(|| err("NOT_FOUND", "Tag not found"))?;
            if let Some(op) = input.patch.name {
                match op { FieldOp::Set { value } if !value.trim().is_empty() => tag.name = value,
                    _ => return Err(err("INVALID_INPUT", "Tag name is required")) }
            }
            if let Some(op) = input.patch.color { tag.color = match op { FieldOp::Set { value } => Some(value), FieldOp::Clear {} => None }; }
            if let Some(op) = input.patch.order { tag.order = match op { FieldOp::Set { value } => Some(value), FieldOp::Clear {} => None }; }
            Ok(vec![])
        })
    }
    pub fn delete_tag(&self, input: DeleteTagInput) -> Result<MutationResult, AppError> {
        self.change_with_commit(
            input.expected_revision,
            |snapshot| super::tag_deletion::delete(snapshot, &input),
            |snapshot| self.repository.commit_tag_deletion(&input, snapshot),
        )
    }
    pub fn preview_delete_tag(&self, input: PreviewDeleteTagInput) -> Result<DeleteTagPreview, AppError> {
        let loaded = self.repository.load_validated()?;
        if loaded.revision > MAX_REVISION || input.expected_revision > MAX_REVISION {
            return Err(err("INVALID_INPUT", "Revision exceeds safe range"));
        }
        if loaded.revision != input.expected_revision { return Err(err("CONFLICT", "Revision changed")); }
        let mut preview = super::tag_deletion::preview(&loaded.snapshot, loaded.revision, &input.tag_id)?;
        preview.affected_map_notes = self.repository.map_note_tag_references(loaded.revision, &input.tag_id)?;
        Ok(preview)
    }
    pub fn create_group(&self, input: CreateGroupInput) -> Result<MutationResult, AppError> {
        self.change(input.expected_revision, |s| {
            s.groups.push(Group { id: input.id, map_id: input.map_id, kind: input.kind,
                name: input.name, side: input.side, brief: input.brief, members: input.members,
                tags: vec![], created_at: input.created_at, updated_at: input.created_at });
            Ok(vec![])
        })
    }
    pub fn edit_group(&self, input: EditGroupInput) -> Result<MutationResult, AppError> {
        self.change(input.expected_revision, |s| {
            let group = s.groups.iter_mut().find(|g| g.id == input.group_id)
                .ok_or_else(|| err("NOT_FOUND", "Group not found"))?;
            macro_rules! required { ($field:ident) => { if let Some(op) = input.patch.$field {
                match op { FieldOp::Set { value } => group.$field = value,
                    FieldOp::Clear {} => return Err(err("INVALID_INPUT", concat!("Cannot clear ", stringify!($field)))) }
            } }; }
            required!(name); required!(kind); required!(side); required!(members); required!(tags);
            if let Some(op) = input.patch.brief { group.brief = match op { FieldOp::Set { value } => Some(value), FieldOp::Clear {} => None }; }
            group.updated_at = input.updated_at;
            Ok(vec![])
        })
    }
    pub fn delete_group(&self, input: DeleteGroupInput) -> Result<MutationResult, AppError> {
        self.change(input.expected_revision, |s| {
            if !input.updated_at.is_finite() || input.updated_at < 0.0 { return Err(err("INVALID_INPUT", "Invalid time")); }
            if !s.groups.iter().any(|g| g.id == input.group_id) { return Err(err("NOT_FOUND", "Group not found")); }
            let used = s.groups.iter().any(|g| g.members.iter().any(|m| matches!(&m.target, GroupTarget::Group { id } if id == &input.group_id)));
            if used && matches!(input.parent_membership, ParentMembership::Reject) { return Err(err("IN_USE", "Group is referenced")); }
            for g in &mut s.groups {
                let len = g.members.len();
                g.members.retain(|m| !matches!(&m.target, GroupTarget::Group { id } if id == &input.group_id));
                if g.members.len() != len { g.updated_at = input.updated_at; }
            }
            s.groups.retain(|g| g.id != input.group_id);
            Ok(vec![])
        })
    }
    pub fn group_view(&self, input: GroupViewInput) -> Result<super::groups::GroupView, AppError> {
        let loaded = self.repository.load_validated()?;
        if loaded.revision != input.expected_revision { return Err(err("CONFLICT", "Revision changed")); }
        super::groups::view(&loaded.snapshot, loaded.revision, &input.group_id, &input.selections)
    }
    pub fn create_location(&self, input: CreateLocationInput) -> Result<MutationResult, AppError> {
        self.change(input.expected_revision, |s| {
            s.locations.push(Location {
                id: input.id, map_id: input.map_id, name: input.name,
                coordinate: input.coordinate, incomplete_coordinate: input.incomplete_coordinate, note: None, effect: None, attachments: input.attachments.unwrap_or_default(),
                suggested_technique_tag_ids: input.suggested_technique_tag_ids,
                created_at: input.created_at, updated_at: input.created_at,
            });
            Ok(vec![])
        })
    }
    pub fn preview_edit_location(&self, input: EditLocationInput) -> Result<EditLocationPreview, AppError> {
        let loaded = self.repository.load_validated()?;
        let plan = super::planning::plan_location_edit(&loaded, &input)?;
        Ok(EditLocationPreview { base_revision: plan.base_revision(), affected_recipe_ids: plan.affected_recipe_ids().to_vec() })
    }
    pub fn edit_location(&self, input: EditLocationInput) -> Result<MutationResult, AppError> {
        let loaded = self.repository.load_validated()?;
        let plan = super::planning::plan_location_edit(&loaded, &input)?;
        let committed = self.repository.commit(plan.base_revision(), plan.candidate())?;
        Ok(MutationResult { revision: committed.revision, affected_recipe_ids: plan.affected_recipe_ids().to_vec() })
    }
    pub fn delete_location_unreferenced(&self, input: DeleteLocationUnreferencedInput) -> Result<MutationResult, AppError> {
        self.change(input.expected_revision, |s| {
            if !s.locations.iter().any(|l| l.id == input.location_id) {
                return Err(err("NOT_FOUND", "Location not found"));
            }
            if !super::references::ReferenceIndex::new(s).references(&input.location_id).is_empty() {
                return Err(err("IN_USE", "Location is referenced"));
            }
            s.locations.retain(|l| l.id != input.location_id);
            Ok(vec![])
        })
    }
    fn map_edit_preview(snapshot: &Snapshot, revision: u64, input: &EditMapInput) -> Result<EditMapPreview, AppError> {
        let old = snapshot.maps.iter().find(|m| m.id == input.map.id)
            .ok_or_else(|| err("NOT_FOUND", "Map not found"))?;
        for (before, after) in [(&old.reference_width, &input.map.reference_width), (&old.reference_height, &input.map.reference_height)] {
            if before != after && after.as_ref().and_then(|v| *v).is_some_and(|v| !v.is_finite() || v <= 0.0) {
                return Err(err("INVALID_INPUT", "Changed reference dimensions must be positive"));
            }
        }
        // Preview validates exactly the candidate the save path can commit.
        let mut candidate = snapshot.clone();
        *candidate.maps.iter_mut().find(|m| m.id == input.map.id).unwrap() = input.map.clone();
        validate_snapshot(&candidate)?;
        let image_changed = old.background != input.map.background;
        let system_changed = old.reference_id != input.map.reference_id
            || old.reference_width != input.map.reference_width || old.reference_height != input.map.reference_height;
        match (&input.background_relation, image_changed) {
            (BackgroundRelation::Unchanged, false) | (BackgroundRelation::SameReference, true)
            | (BackgroundRelation::NewReference, true) => (),
            _ => return Err(err("INVALID_INPUT", "Classify the changed background")),
        }
        if matches!(input.background_relation, BackgroundRelation::SameReference)
            && old.reference_id != input.map.reference_id {
            return Err(err("INVALID_INPUT", "Same-reference image cannot change reference ID"));
        }
        if matches!(input.background_relation, BackgroundRelation::NewReference)
            && old.reference_id == input.map.reference_id {
            return Err(err("INVALID_INPUT", "A new reference requires a new reference ID"));
        }
        let reference_change = system_changed || matches!(input.background_relation, BackgroundRelation::NewReference);
        Ok(EditMapPreview { base_revision: revision, reference_change,
            affected_location_ids: snapshot.locations.iter().filter(|l| l.map_id == old.id && (l.coordinate.is_some() || l.incomplete_coordinate.is_some())).map(|l| l.id.clone()).collect(),
            affected_aim_recipe_ids: snapshot.recipes.iter().filter(|r| r.map_id == old.id && r.aim.as_ref().is_some_and(|a| a.coordinate.is_some() || a.incomplete_coordinate.is_some())).map(|r| r.id.clone()).collect(),
        })
    }
    pub fn preview_edit_map(&self, input: EditMapInput) -> Result<EditMapPreview, AppError> {
        let state = self.repository.load_validated()?;
        if state.revision != input.expected_revision { return Err(err("CONFLICT", "Revision changed")); }
        Self::map_edit_preview(&state.snapshot, state.revision, &input)
    }
    pub fn edit_map(&self, input: EditMapInput) -> Result<MutationResult, AppError> {
        self.change(input.expected_revision, |s| {
            let preview = Self::map_edit_preview(s, input.expected_revision, &input)?;
            if preview.reference_change && !input.confirm_reference_change {
                return Err(err("CONFIRMATION_REQUIRED", "Confirm the reference change and its coordinate impact"));
            }
            let map = s.maps.iter_mut().find(|m| m.id == input.map.id).unwrap();
            *map = input.map;
            Ok(preview.affected_aim_recipe_ids)
        })
    }
    pub fn create_map(&self, input: CreateMapInput) -> Result<MutationResult, AppError> {
        self.change(input.expected_revision, |s| {
            for dimension in [&input.map.reference_width, &input.map.reference_height].into_iter().flatten().flatten() {
                if !dimension.is_finite() || *dimension <= 0.0 {
                    return Err(err("INVALID_INPUT", "New reference dimensions must be positive"));
                }
            }
            s.maps.push(input.map);
            Ok(vec![])
        })
    }
    pub fn create_recipes(&self, input: CreateRecipesInput) -> Result<MutationResult, AppError> {
        self.change(input.expected_revision, |s| {
            if input.recipes.is_empty() {
                return Err(err("INVALID_INPUT", "Recipes required"));
            }
            for recipe in &input.recipes { super::evidence::validate_changed_video(None, recipe.video.as_ref())?; }
            let ids = input.recipes.iter().map(|r| r.id.clone()).collect();
            s.locations.extend(input.locations);
            s.recipes.extend(input.recipes);
            Ok(ids)
        })
    }
    pub fn create_recipe(&self, input: CreateRecipeInput) -> Result<MutationResult, AppError> {
        self.change(input.expected_revision, |s| {
            super::authoring::create_recipe(s, input)
        })
    }
    pub fn clone_recipe(&self, input: CloneRecipeInput) -> Result<MutationResult, AppError> {
        self.change(input.expected_revision, |s| {
            super::authoring::clone_recipe(s, input)
        })
    }
    pub fn delete_recipe(&self, input: DeleteRecipeInput) -> Result<MutationResult, AppError> {
        self.change(input.expected_revision, |s| {
            if !input.updated_at.is_finite() || input.updated_at < 0.0 {
                return Err(err("INVALID_INPUT", "Invalid time"));
            }
            if !s.recipes.iter().any(|r| r.id == input.recipe_id) {
                return Err(err("NOT_FOUND", "Recipe not found"));
            }
            if input.group_membership != "reject" && input.group_membership != "remove" {
                return Err(err("INVALID_INPUT", "Invalid deletion policy"));
            }
            let used = s.groups.iter().any(|g| {
                g.members
                    .iter()
                    .any(|m| matches!(&m.target, GroupTarget::Recipe{id} if id==&input.recipe_id))
            });
            if used && input.group_membership == "reject" {
                return Err(err("IN_USE", "Recipe is referenced"));
            }
            for g in &mut s.groups {
                let n = g.members.len();
                g.members.retain(
                    |m| !(matches!(&m.target, GroupTarget::Recipe{id} if id==&input.recipe_id)),
                );
                if n != g.members.len() {
                    g.updated_at = input.updated_at
                }
            }
            s.recipes.retain(|r| r.id != input.recipe_id);
            Ok(vec![input.recipe_id])
        })
    }
    pub fn preview_edit_recipe(
        &self,
        input: EditRecipeInput,
    ) -> Result<EditRecipePreview, AppError> {
        let loaded = self.repository.load_validated()?;
        let plan = super::planning::plan_recipe_edit(&loaded, &input)?;
        Ok(EditRecipePreview {
            base_revision: plan.base_revision(),
            affected_recipe_ids: plan.affected_recipe_ids().to_vec(),
        })
    }
    pub fn edit_recipe(&self, input: EditRecipeInput) -> Result<MutationResult, AppError> {
        let loaded = self.repository.load_validated()?;
        let plan = super::planning::plan_recipe_edit(&loaded, &input)?;
        let committed = self
            .repository
            .commit(plan.base_revision(), plan.candidate())?;
        Ok(MutationResult {
            revision: committed.revision,
            affected_recipe_ids: plan.affected_recipe_ids().to_vec(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::application::ports::VersionedSnapshot;
    use std::sync::Mutex;
    struct Memory(Mutex<VersionedSnapshot>);
    impl Repository for Memory {
        fn load(&self) -> Result<VersionedSnapshot, AppError> {
            Ok(self.0.lock().unwrap().clone())
        }
        fn commit(
            &self,
            expected: u64,
            snapshot: &Snapshot,
        ) -> Result<VersionedSnapshot, AppError> {
            let mut s = self.0.lock().unwrap();
            if s.revision != expected {
                return Err(err("CONFLICT", "stale"));
            }
            s.revision += 1;
            s.snapshot = snapshot.clone();
            Ok(s.clone())
        }
    }
    fn service() -> CoreService<Memory> {
        CoreService::new(Memory(Mutex::new(VersionedSnapshot {
            revision: 0,
            snapshot: Snapshot::default(),
        })))
    }
    #[test]
    fn reference_change_requires_confirmation_and_rechecks_revision() {
        let service = service();
        let map = GameMap { id: "m".into(), name: "Map".into(), reference_id: "r".into(), background: None, reference_width: None, reference_height: None };
        service.create_map(CreateMapInput { expected_revision: 0, map: map.clone() }).unwrap();
        let mut changed = map.clone(); changed.reference_width = Some(Some(512.0));
        let input = EditMapInput { expected_revision: 1, map: changed, background_relation: BackgroundRelation::Unchanged, confirm_reference_change: false };
        let preview = service.preview_edit_map(input.clone()).unwrap();
        assert!(preview.reference_change);
        assert_eq!(service.edit_map(input.clone()).unwrap_err().code, "CONFIRMATION_REQUIRED");
        let mut confirmed = input.clone(); confirmed.confirm_reference_change = true;
        service.edit_map(confirmed).unwrap();
        assert_eq!(service.edit_map(input).unwrap_err().code, "CONFLICT");
        let state = service.library_state(None, None).unwrap();
        assert_eq!(state.maps[0].reference_width, Some(Some(512.0)));
    }
    #[test]
    fn new_or_changed_dimensions_must_be_positive_but_legacy_values_survive() {
        let map = GameMap { id: "m".into(), name: "Map".into(), reference_id: "r".into(), background: None, reference_width: Some(Some(0.0)), reference_height: None };
        let empty = service();
        assert_eq!(empty.create_map(CreateMapInput { expected_revision: 0, map: map.clone() }).unwrap_err().code, "INVALID_INPUT");
        let mut snapshot = Snapshot::default(); snapshot.maps.push(map.clone());
        let legacy = CoreService::new(Memory(Mutex::new(VersionedSnapshot { revision: 2, snapshot })));
        let mut renamed = map; renamed.name = "Renamed".into();
        let input = EditMapInput { expected_revision: 2, map: renamed, background_relation: BackgroundRelation::Unchanged, confirm_reference_change: false };
        assert!(!legacy.preview_edit_map(input.clone()).unwrap().reference_change);
        legacy.edit_map(input).unwrap();
        let mut changed = legacy.library_state(None, None).unwrap().maps[0].clone();
        changed.reference_width = Some(Some(-1.0));
        let invalid = EditMapInput { expected_revision: 3, map: changed, background_relation: BackgroundRelation::Unchanged, confirm_reference_change: true };
        assert_eq!(legacy.preview_edit_map(invalid.clone()).unwrap_err().code, "INVALID_INPUT");
        assert_eq!(legacy.edit_map(invalid).unwrap_err().code, "INVALID_INPUT");
    }
    #[test]
    fn reference_preview_reports_locations_and_partial_aims() {
        let snapshot: Snapshot = serde_json::from_value(serde_json::json!({
            "schemaVersion":1, "maps":[{"id":"m","name":"Map","referenceId":"r","background":null}],
            "locations":[{"id":"l","mapId":"m","name":"L","coordinate":null,"incompleteCoordinate":{"x":0.1},"note":null,"effect":null,"attachments":[],"createdAt":1,"updatedAt":1}],
            "recipes":[{"id":"a","mapId":"m","title":"A","kind":"smoke","side":"T","standLocationId":null,"landLocationId":null,"technique":[],"aim":{"coordinate":null,"incompleteCoordinate":{"x":0.2}},"effect":null,"text":null,"notes":null,"source":null,"video":null,"attachments":[],"tags":[],"status":"new","createdAt":1,"updatedAt":1}], "tags":[], "groups":[]
        })).unwrap();
        let mut changed = snapshot.maps[0].clone(); changed.reference_id = "r2".into();
        let input = EditMapInput { expected_revision: 3, map: changed, background_relation: BackgroundRelation::Unchanged, confirm_reference_change: false };
        let result = CoreService::<Memory>::map_edit_preview(&snapshot, 3, &input).unwrap();
        assert!(result.reference_change);
        assert_eq!(result.affected_location_ids, vec!["l"]);
        assert_eq!(result.affected_aim_recipe_ids, vec!["a"]);
    }
    #[test]
    fn replacement_image_same_reference_keeps_reference_dimensions() {
        let service = service();
        let map = GameMap { id: "m".into(), name: "Map".into(), reference_id: "r".into(), background: None, reference_width: Some(Some(512.0)), reference_height: Some(Some(256.0)) };
        service.create_map(CreateMapInput { expected_revision: 0, map: map.clone() }).unwrap();
        let mut changed = map; changed.background = Some(MediaRef { hash: "a".into(), ext: "png".into(), w: 800, h: 600, bytes: 5 });
        let input = EditMapInput { expected_revision: 1, map: changed, background_relation: BackgroundRelation::SameReference, confirm_reference_change: false };
        assert!(!service.preview_edit_map(input.clone()).unwrap().reference_change);
        service.edit_map(input).unwrap();
        let map = &service.library_state(None, None).unwrap().maps[0];
        assert_eq!(map.reference_width, Some(Some(512.0)));
        assert_eq!(map.background.as_ref().unwrap().w, 800);
    }
    #[test]
    fn stale_creation_preserves_existing_state() {
        let service = service();
        let map = GameMap {
            id: "m".into(),
            name: "Map".into(),
            reference_id: "r".into(),
            background: None, reference_width: None, reference_height: None,
        };
        assert!(service
            .create_map(CreateMapInput {
                expected_revision: 0,
                map: map.clone()
            })
            .is_ok());
        let result = service.create_map(CreateMapInput {
            expected_revision: 0,
            map,
        });
        assert_eq!(result.unwrap_err().code, "CONFLICT");
        let state = service.library_state(None, None).unwrap();
        assert_eq!(state.revision, 1);
        assert_eq!(state.maps.len(), 1);
    }
    #[test]
    fn shared_edit_and_independent_clone_preserve_original_source_and_last_location() {
        let service = service();
        let map = GameMap {
            id: "m".into(),
            name: "M".into(),
            reference_id: "r".into(),
            background: None, reference_width: None, reference_height: None,
        };
        service
            .create_map(CreateMapInput {
                expected_revision: 0,
                map,
            })
            .unwrap();
        let location:Location=serde_json::from_value(serde_json::json!({"id":"l","mapId":"m","name":"original","coordinate":null,"note":null,"effect":null,"attachments":[],"createdAt":1,"updatedAt":1})).unwrap();
        let recipe:Recipe=serde_json::from_value(serde_json::json!({"id":"a","mapId":"m","title":"A","kind":"smoke","side":"T","standLocationId":"l","landLocationId":"l","technique":[],"aim":null,"effect":null,"text":null,"notes":null,"source":null,"video":null,"attachments":[],"tags":[],"status":"new","createdAt":1,"updatedAt":1})).unwrap();
        service
            .create_recipes(CreateRecipesInput {
                expected_revision: 1,
                locations: vec![location],
                recipes: vec![recipe],
            })
            .unwrap();
        let command:EditRecipeInput=serde_json::from_value(serde_json::json!({"expectedRevision":2,"recipeId":"a","patch":{},"locations":{"stand":{"mode":"editShared","locationId":"l","patch":{"name":{"op":"set","value":"shared"}}},"land":{"mode":"makeIndependent","locationId":"l","newLocationId":"copy","patch":{}}},"updatedAt":2})).unwrap();
        service.edit_recipe(command).unwrap();
        let view = service
            .library_state(Some("m".into()), Some("a".into()))
            .unwrap()
            .workspace
            .unwrap();
        assert_eq!(
            view.selected_recipe
                .as_ref()
                .unwrap()
                .stand
                .as_ref()
                .unwrap()
                .name,
            "shared"
        );
        assert_eq!(
            view.selected_recipe
                .as_ref()
                .unwrap()
                .land
                .as_ref()
                .unwrap()
                .name,
            "original"
        );
        service
            .delete_recipe(DeleteRecipeInput {
                expected_revision: 3,
                recipe_id: "a".into(),
                group_membership: "remove".into(),
                updated_at: 3.0,
            })
            .unwrap();
        assert_eq!(
            service
                .library_state(Some("m".into()), None)
                .unwrap()
                .workspace
                .unwrap()
                .locations
                .len(),
            2
        );
    }
}
