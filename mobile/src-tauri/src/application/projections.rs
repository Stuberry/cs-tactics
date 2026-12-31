use super::references::ReferenceIndex;
use super::AppError;
use crate::domain::model::*;
use serde::{Deserialize, Serialize};
use ts_rs::TS;
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct RecipeView {
    pub recipe: Recipe,
    pub effective_effects: Vec<String>,
    pub stand: Option<Location>,
    pub land: Option<Location>,
}
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct LocationReference {
    pub recipe_id: String,
    pub role: String,
}
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct LocationReferences {
    pub location_id: String,
    pub references: Vec<LocationReference>,
}
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct WorkspaceView {
    pub map: GameMap,
    pub scene: super::scene::MapScene,
    pub locations: Vec<Location>,
    pub recipes: Vec<RecipeView>,
    pub groups: Vec<Group>,
    pub technique_tags: Vec<Tag>,
    pub tags: Vec<Tag>,
    pub selected_recipe: Option<RecipeView>,
    pub location_references: Vec<LocationReferences>,
}
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct LibraryState {
    #[ts(type = "number")]
    pub revision: u64,
    pub maps: Vec<GameMap>,
    pub workspace: Option<WorkspaceView>,
}
pub fn library_state(
    snapshot: &Snapshot,
    revision: u64,
    map_id: Option<String>,
    selected_id: Option<String>,
) -> Result<LibraryState, AppError> {
    let Some(map_id) = map_id else {
        if selected_id.is_some() {
            return Err(AppError::new("INVALID_INPUT", "Select map first"));
        }
        return Ok(LibraryState {
            revision,
            maps: snapshot.maps.clone(),
            workspace: None,
        });
    };
    let map = snapshot
        .maps
        .iter()
        .find(|m| m.id == map_id)
        .cloned()
        .ok_or_else(|| AppError::new("NOT_FOUND", "Map not found"))?;
    let locations: Vec<_> = snapshot
        .locations
        .iter()
        .filter(|l| l.map_id == map_id)
        .cloned()
        .collect();
    let index = ReferenceIndex::new(snapshot);
    let recipes: Vec<_> = snapshot
        .recipes
        .iter()
        .filter(|r| r.map_id == map_id)
        .map(|r| RecipeView {
            recipe: r.clone(),
            effective_effects: match &r.effects {
                Some(effects) if !effects.is_empty() => effects.clone(),
                _ => r.effect.as_ref().map(|s| s.trim()).filter(|s| !s.is_empty()).map(|s| vec![s.to_owned()]).unwrap_or_default(),
            },
            stand: r
                .stand_location_id
                .as_ref()
                .and_then(|id| index.location(id, &map_id))
                .cloned(),
            land: r
                .land_location_id
                .as_ref()
                .and_then(|id| index.location(id, &map_id))
                .cloned(),
        })
        .collect();
    let selected_recipe = if let Some(id) = selected_id {
        let source = snapshot
            .recipes
            .iter()
            .find(|r| r.id == id)
            .ok_or_else(|| AppError::new("NOT_FOUND", "Recipe not found"))?;
        if source.map_id != map_id {
            return Err(AppError::new("CROSS_MAP", "Recipe belongs to another map"));
        }
        recipes.iter().find(|r| r.recipe.id == id).cloned()
    } else {
        None
    };
    let location_references = locations
        .iter()
        .map(|l| LocationReferences {
            location_id: l.id.clone(),
            references: index
                .references(&l.id)
                .iter()
                .map(|(recipe_id, role)| LocationReference {
                    recipe_id: (*recipe_id).into(),
                    role: (*role).into(),
                })
                .collect(),
        })
        .collect();
    let scene = super::scene::build(&locations, &recipes.iter().map(|v| (&v.recipe, vec![])).collect::<Vec<_>>(), true);
    Ok(LibraryState {
        revision,
        maps: snapshot.maps.clone(),
        workspace: Some(WorkspaceView {
            scene,
            tags: snapshot.tags.clone(),
            technique_tags: snapshot.tags.iter().filter(|tag| tag.dimension == TagDimension::Technique).cloned().collect(),
            map,
            locations,
            recipes,
            groups: snapshot
                .groups
                .iter()
                .filter(|g| g.map_id == map_id)
                .cloned()
                .collect(),
            selected_recipe,
            location_references,
        }),
    })
}
