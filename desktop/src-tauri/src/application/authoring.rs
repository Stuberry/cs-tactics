//! Pure construction of complete authoring operations on a candidate snapshot.
use super::{dto::*, AppError};
use crate::domain::model::*;
use std::collections::{HashMap, HashSet};

fn invalid(message: &str) -> AppError {
    AppError::new("INVALID_INPUT", message)
}
fn check_time(time: f64) -> Result<(), AppError> {
    if !time.is_finite() || time < 0.0 {
        return Err(invalid("Invalid time"));
    }
    Ok(())
}
pub(super) fn create_recipe(
    snapshot: &mut Snapshot,
    input: CreateRecipeInput,
) -> Result<Vec<String>, AppError> {
    check_time(input.created_at)?;
    super::evidence::validate_changed_video(None, input.video.as_ref())?;
    fn resolve(
        choice: CreateLocationChoice,
        map: &str,
        time: f64,
        added: &mut Vec<Location>,
    ) -> Option<String> {
        match choice {
            CreateLocationChoice::None {} => None,
            CreateLocationChoice::Existing { location_id } => Some(location_id),
            CreateLocationChoice::New {
                id,
                name,
                coordinate,
                incomplete_coordinate,
                attachments,
            } => {
                added.push(Location {
                    id: id.clone(),
                    map_id: map.into(),
                    name,
                    coordinate,
                    incomplete_coordinate,
                    note: None,
                    effect: None,
                    attachments: attachments.unwrap_or_default(),
                    suggested_technique_tag_ids: None,
                    created_at: time,
                    updated_at: time,
                });
                Some(id)
            }
        }
    }
    let mut locations = Vec::new();
    let stand = resolve(input.stand, &input.map_id, input.created_at, &mut locations);
    let land = resolve(input.land, &input.map_id, input.created_at, &mut locations);
    let id = input.id;
    snapshot.locations.extend(locations);
    snapshot.recipes.push(Recipe {
        id: id.clone(),
        map_id: input.map_id,
        title: input.title,
        kind: input.kind,
        side: input.side,
        stand_location_id: stand,
        land_location_id: land,
        technique: vec![],
        technique_detail: input.technique_detail,
        effects: input.effects,
        aim: input.aim,
        effect: input.effect,
        text: input.text,
        notes: input.notes,
        source: input.source,
        video: input.video,
        attachments: input.attachments.unwrap_or_default(),
        tags: input.tags.unwrap_or_default(),
        status: input.status,
        created_at: input.created_at,
        updated_at: input.created_at,
    });
    Ok(vec![id])
}
pub(super) fn clone_recipe(
    snapshot: &mut Snapshot,
    input: CloneRecipeInput,
) -> Result<Vec<String>, AppError> {
    check_time(input.created_at)?;
    let mut recipe = snapshot
        .recipes
        .iter()
        .find(|r| r.id == input.source_recipe_id)
        .cloned()
        .ok_or_else(|| AppError::new("NOT_FOUND", "Recipe not found"))?;
    if let CloneLocations::Independent { mapping } = input.locations {
        let source_ids: HashSet<String> = [&recipe.stand_location_id, &recipe.land_location_id]
            .into_iter()
            .flatten()
            .cloned()
            .collect();
        let mut replacements = HashMap::new();
        let mut new_ids = HashSet::new();
        for entry in mapping {
            if !source_ids.contains(&entry.source_location_id)
                || !new_ids.insert(entry.new_location_id.clone())
                || replacements
                    .insert(entry.source_location_id, entry.new_location_id)
                    .is_some()
            {
                return Err(invalid("Invalid location mapping"));
            }
        }
        if replacements.len() != source_ids.len() {
            return Err(invalid("Incomplete location mapping"));
        }
        let mut copies = Vec::new();
        for source in &snapshot.locations {
            if let Some(new_id) = replacements.get(&source.id) {
                let mut copy = source.clone();
                copy.id = new_id.clone();
                copy.created_at = input.created_at;
                copy.updated_at = input.created_at;
                copies.push(copy);
            }
        }
        recipe.stand_location_id = recipe.stand_location_id.map(|id| replacements[&id].clone());
        recipe.land_location_id = recipe.land_location_id.map(|id| replacements[&id].clone());
        snapshot.locations.extend(copies);
    }
    recipe.id = input.new_recipe_id;
    recipe.title = input.title;
    recipe.created_at = input.created_at;
    recipe.updated_at = input.created_at;
    let id = recipe.id.clone();
    snapshot.recipes.push(recipe);
    Ok(vec![id])
}
